# Architecture

Analytics Builder is a single Next.js app. There's no separate backend, no database, no queue — just App Router routes, an in-memory job store, a **tiered Claude pipeline (Haiku → Sonnet → Opus) with a quality gate and SHA-256 dedup cache**, and ethers.js for on-chain reads.

## High-level flow

```
/submit (form)
    │  POST multipart/form-data
    ▼
/api/jobs ──── scans ZIP, extracts ABIs, creates Job, kicks off runPipeline()
    │  redirect
    ▼
/jobs/[id] (build console) ──── polls GET /api/jobs/[id] every 700ms
    │  user picks parameters, POST /api/jobs/[id]/select
    ▼
/dashboard/[id] ──── GET /api/jobs/[id]/values evaluates params via ethers.js
```

Everything happens inside one Node process.

## Frontend (App Router)

| Route | File | Role |
|---|---|---|
| `/` | [web/src/app/page.tsx](../web/src/app/page.tsx) | Landing |
| `/submit` | [web/src/app/submit/](../web/src/app/submit/) | Multipart form (protocol, contracts, ZIP, brand mode) |
| `/jobs/[id]` | [web/src/app/jobs/[id]/](../web/src/app/jobs/[id]/) | Build console — polls job state, shows phases + logs, hosts parameter selection |
| `/dashboard/[id]` | [web/src/app/dashboard/[id]/](../web/src/app/dashboard/[id]/) | Generated dashboard — calls `/values` once, renders by section |

The build console is a client component that polls every 700ms while `job.status === "running"` ([build-console.tsx:71](../web/src/app/jobs/[id]/build-console.tsx#L71)).

## API surface

All routes are Node runtime (`export const runtime = "nodejs"`).

| Method + path | File | Purpose |
|---|---|---|
| `POST /api/jobs` | [route.ts](../web/src/app/api/jobs/route.ts) | Accept submission, scan ZIP, extract ABIs, create job, kick off pipeline. Returns `{ id, scan }`. |
| `GET /api/jobs/[id]` | [[id]/route.ts](../web/src/app/api/jobs/[id]/route.ts) | Return current `JobRun`. Used by build console poll. |
| `POST /api/jobs/[id]/select` | [select/route.ts](../web/src/app/api/jobs/[id]/select/route.ts) | Persist `selectedParamIds`. Body: `{ paramIds: string[] }`. |
| `GET /api/jobs/[id]/values` | [values/route.ts](../web/src/app/api/jobs/[id]/values/route.ts) | Evaluate selected parameters against on-chain. Returns `{ values: EvaluatedValue[] }`. |

## Job store

In-memory `Map<string, JobRun>` pinned to `globalThis.__jobStore` so HMR doesn't lose state ([job-store.ts:6-9](../web/src/lib/job-store.ts#L6-L9)). The analysis-result cache in [`analysis-cache.ts`](../web/src/lib/analysis-cache.ts) is a separate `Map` on `globalThis.__analysisCache` (bounded to 50, LRU).

Consequences:
- **Single-process only.** No horizontal scaling, no sticky-session load balancer.
- **Process restart loses everything** (including the dedup cache). Build a real job in dev, restart `next dev`, and you'll get 404 on the dashboard URL and the next identical submission will re-bill.
- **No persistence.** Storage is intentional — this is a thin shim for the analysis pipeline, not a production job runner. A future PR can move the cache to Vercel KV / Postgres so dedup survives restarts and multi-instance.

The `demo-aave-v3` ID is a static `MOCK_JOB` ([mock-job.ts:75](../web/src/lib/mock-job.ts#L75)) served by `lookupJob()` so the dashboard demo works without running the pipeline.

## Pipeline phases

`runPipeline()` in [job-store.ts:174](../web/src/lib/job-store.ts#L174) walks six phases. Only phase 2 does real work — the other delays exist to give the build-console UI something to animate.

| Phase | Real work? | Timing |
|---|---|---|
| `parsing` | No (already done at submit time) | 600ms sleep |
| `classification` | **Yes — tiered Claude call (Haiku / Sonnet / Opus) + quality gate + optional Opus retry** | Claude latency (~5–15s Haiku/Sonnet, ~30–90s with thinking, ~120s on Opus retry) |
| `extraction` | No (uses the same Claude response) | 400ms sleep |
| `fetch_plan` | No (counts `needs_indexing` params) | 400ms sleep |
| `branding` | No (auto-extract deferred; emits neutral default) | 800ms sleep |
| `rendering` | No (persists analysis + defaults all params selected) | 600ms sleep |

Failure in phase 2 marks the current phase as `failed`, sets `job.status = "failed"`, and surfaces the raw error in the build console's failure card.

## Claude integration — tiered routing pipeline

[`claude-pipeline.ts`](../web/src/lib/claude-pipeline.ts) is no longer a single Opus call. It implements:

```
extract sources ──► SHA-256 cache check ──► pick tier ──► call Claude
                              │                                  │
                              ▼ hit                              ▼
                       return cached                       validate (gate)
                                                                 │
                                                  pass ◄─────────┴─────────► fail
                                                    │                         │
                                                    ▼                         ▼
                                              cache + return         retry on Opus 4.7
                                                                              │
                                                                              ▼
                                                                       cache + return
```

### Tier selection ([claude-pipeline.ts](../web/src/lib/claude-pipeline.ts))

Routing is by uncompressed source byte total (post-exclusion):

| Tier | Model | Thinking | `max_tokens` | When |
|---|---|---|---|---|
| `fast` | `claude-haiku-4-5` | off | 4 000 | ≤ 25 KB source (Counter, plain ERC20) |
| `balanced` | `claude-sonnet-4-6` | off | 8 000 | 25 KB – 320 KB (~80K input tokens) |
| `balanced-deep` | `claude-sonnet-4-6` | adaptive | 12 000 | > 320 KB |
| `deep` | `claude-opus-4-7` | adaptive | 16 000 | `forceDeep: true` from caller, OR retry after gate failure |

### Quality gate

A first-tier response is validated against:
- `confidence ≥ 0.7`
- Parameter count ≥ archetype minimum (lending=10, perps=8, CDP=8, AMM/LST/RWA/options/restaking=6, yield=5, oracle/governance/other=4)
- Fewer than 50% of parameters have an empty or `unknown/n-a/none/tbd` source

If any check fails *and* we weren't already on Opus, the pipeline **auto-retries on `claude-opus-4-7` with adaptive thinking** and returns that result. The retry reason is surfaced via the `onGateFailure` callback so the build console logs it.

### Result-level dedup

[`analysis-cache.ts`](../web/src/lib/analysis-cache.ts) keys analyses by SHA-256 of:
- protocol name (lowercased, trimmed)
- website URL (lowercased, trimmed)
- description (trimmed)
- contracts (sorted by chain + address, normalized)
- sources (sorted by path; full content hashed)

In-process `Map` bounded to 50 entries with LRU eviction, pinned to `globalThis.__analysisCache` so HMR doesn't lose it. **Re-running an identical bundle costs $0 and returns in milliseconds.**

### Caller surface

```ts
const result = await analyzeProtocol(input, {
  onCacheHit:    (key)  => …,
  onRoute:       (info) => …,  // { tier, model, thinkingEnabled, sourceBytes, … , isRetry }
  onGateFailure: (reason) => …,
});
// result.analysis  → the Analysis object
// result.meta      → { tier, model, thinkingEnabled, retried, cached, sourceBytes, inputTokensEstimate, gateReason? }
```

### Stable wiring

- **Prompt caching:** system prompt marked `cache_control: { type: "ephemeral" }` on every tier — the system prompt is ~3 KB of DeFi context + audit risk reference, and the cache hit dominates cost on repeat runs.
- **Structured output:** JSON Schema (`ANALYSIS_SCHEMA`); `effort` is `medium` on `balanced`/`fast`, `high` on the deep tiers.
- **Source cap:** `MAX_SOURCE_BYTES = 600_000`. Files are sorted by path priority (`src/`, `contracts/` first) and truncated when the cap is hit.
- **Exclusion regex:** `test/`, `tests/`, `script/`, `scripts/`, `mock/`, `mocks/`, `lib/forge-std/`, `lib/openzeppelin/`, `node_modules/`, `cache/`, `broadcast/`.

The response is a single `Analysis` object containing `archetype`, `subtype`, `confidence`, `parameters[]`, `risk_summary`, `open_questions[]`.

## ABI extraction

[`abi-extract.ts`](../web/src/lib/abi-extract.ts) walks the uploaded ZIP and matches `<Name>.json` artifacts to the contract names entered in the form.

Recognized layouts:
- **Foundry:** `out/<File>.sol/<Name>.json` — full artifact, ABI under `.abi`.
- **Hardhat:** `artifacts/contracts/<File>.sol/<Name>.json` — same shape.
- **Root JSON:** a top-level ABI array (`[{ type: "function", … }]`) or a JSON object with an `abi` field.

Match key: the `name` field on each contract row in `/submit` must equal the JSON file's basename (minus `.json`). If you submit a contract row called `Pool`, the extractor looks for `Pool.json`.

If no ABI is found, the entry is kept with an empty `abi: []` — the evaluator will still serve metadata-only patterns (ETH balance, bytecode, chain ID) but can't call functions.

## Evaluator

[`evaluator.ts`](../web/src/lib/evaluator.ts) takes the selected `Parameter[]` and the per-contract `AbiEntry[]` and returns `EvaluatedValue[]`.

Resolution order for each parameter:
1. `needs_indexing === true` → return `unsupported` with `"needs indexer"`.
2. Find the contract by name (matched against `param.source`) or by `0x…` address embedded in the source string. No match → `unsupported`.
3. Look up the RPC URL for that contract's chain via [`rpc.ts`](../web/src/lib/rpc.ts). No RPC → `unsupported`.
4. Pattern match `param.source`:
   - `chain id|deployment chain|chain metadata` → metadata response, no RPC call.
   - `eth_getBalance|getBalance` → `provider.getBalance(address)`.
   - `eth_getCode|bytecode|keccak` → `provider.getCode(address)` + `keccak256()`.
   - `(\w+)\s*\(\s*\)` with the function in the ABI and zero inputs → `ethers.Contract.<fn>()`.
5. Anything else → `unsupported` with `"source pattern not recognized"`.

This is intentionally narrow. Function arguments, aggregations across calls, and event-derived metrics return `—` and are flagged for an indexer (see `open_questions` in the Claude response).

## RPC layer

[`rpc.ts`](../web/src/lib/rpc.ts) is a `Record<number, string>` of public endpoints. The submit form's chain dropdown is driven by [`chains.ts`](../web/src/lib/chains.ts) and the two lists must stay in sync — adding a chain means adding an entry to both.

Defaults can be overridden by `DEFAULT_RPC_*` env vars (see `.env.example`), but the registry in `rpc.ts` is what the evaluator actually reads — the env-var override path isn't wired through to the runtime evaluator yet.

## What's not here

- No database, no persistence, no auth.
- No job queue — the pipeline runs in the same Node process as the HTTP request handler (`void runPipeline(id, input)` is fire-and-forget at [job-store.ts:170](../web/src/lib/job-store.ts#L170)).
- No streaming UI for Claude's response — the SDK streams internally but the build console polls a finalized state.
- No brand auto-extract — phase 5 is a placeholder that always emits the neutral default theme.
