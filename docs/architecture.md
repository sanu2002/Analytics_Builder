# Architecture

Analytics Builder is a single Next.js app with **no protocol-specific code in the core engine**. The pipeline is:

1. **Tiered Claude classifier** (Haiku → Sonnet → Opus) extracts risk parameters from any submitted Solidity/Vyper bundle.
2. **Generic evaluator** parses each parameter's `source` string, resolves the target contract + ABI (via uploaded artifacts OR Etherscan fetch), resolves abstract args via enumeration heuristics, and executes batched reads via Multicall3.
3. **Generic external clients** (DefiLlama by-name, Etherscan ABI fetcher) provide time-series + missing ABIs for any protocol the user submits.
4. **Optional per-protocol adapters** under `web/src/lib/known-protocols/<name>/` can override anything when richer integration (e.g. subgraph-backed positions) is wanted. None ship by default.

Storage is in-memory (`globalThis.__jobStore` + `globalThis.__analysisCache` + `globalThis.__etherscanAbiCache`). Vercel Blob is used for bundle uploads above ~3.5 MB to bypass the serverless function body limit.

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

## Generic evaluator (no protocol assumptions)

[`evaluator.ts`](../web/src/lib/evaluator.ts) is a thin dispatcher to [`generic-evaluator.ts`](../web/src/lib/generic-evaluator.ts). The generic evaluator processes each parameter through these stages:

### 1. Parse the `source` string ([`source-parser.ts`](../web/src/lib/source-parser.ts))

Claude returns parameter sources as free-form-ish Solidity expressions. The parser turns them into a `CallSite` AST:

```ts
type CallSite = {
  contractName: string;        // "Pool" / "PoolDataProvider" / "IERC20"
  cast?: string;               // for IERC20(addr).fn() form
  castArg?: SourceArg;
  functionName: string;        // "getReserveData" / "totalAssets"
  args: SourceArg[];           // each: literal | abstract({name})
  path: string[];              // [".liquidityIndex"] for struct-field access
  atAddress?: string;          // optional trailing 'at 0x…' hint
};
```

Supported shapes:
- `Contract.fn()` — zero-arg.
- `Contract.fn(arg1, arg2)` — args (literals or abstract names).
- `Contract.fn(asset).field` — struct field access.
- `IERC20(address).fn()` — cast form.
- `Contract.fn(asset) at 0x123…` — explicit address hint.

Anything the parser can't structure returns `null`; the parameter is surfaced as `unsupported` with the original source string for debugging.

### 2. Resolve the contract

`findContract` matches by, in order:
1. The trailing `at 0x…` address override.
2. Cast-form address if literal.
3. Exact case-insensitive name match (`Pool` → `{name: "Pool"}`).
4. Substring match for graceful handling of `IPool` vs `Pool` / `LendingPool`.

### 3. Resolve the ABI ([`external/etherscan.ts`](../web/src/lib/external/etherscan.ts))

If the matched `ContractEntry` arrived with `abi: []` (the user uploaded source only, not artifacts), the evaluator calls Etherscan v2 with `ETHERSCAN_API_KEY` to fetch the verified ABI. Result is cached in-process for 24h per `(chainId, address)`. Works for any verified contract on any Etherscan-supported chain — no per-protocol bundling required.

If the contract isn't verified or no key is configured, the tile shows `—` with a clear reason in the dashboard banner notes.

### 4. Resolve abstract args ([`arg-resolver.ts`](../web/src/lib/arg-resolver.ts))

When a `CallSite` has an abstract arg like `asset` / `pool` / `market` / `vault`, the resolver scans every contract's ABI for an enumeration getter:

| Abstract arg | Candidate getters |
|---|---|
| `asset` / `reserve` | `getReservesList`, `getAllReservesTokens`, `getReserves` |
| `market` / `cToken` | `allMarkets`, `getMarkets`, `getAllMarkets` |
| `pool` | `allPools`, `getPools`, `getAllPools` |
| `vault` | `allVaults`, `getVaults` |
| `strategy` | `allStrategies`, `getStrategies` |
| `pair` | `allPairs`, `getPairs` |
| `user` / `owner` / `borrower` | **not resolvable** — needs indexer, surfaces `arg unresolvable` |

Each candidate must:
- Take zero arguments.
- Return `address[]` OR `tuple[]` where one field is an `address` (e.g. Aave's `(string symbol, address tokenAddress)[]`).

First match wins. Returns a list of addresses; the evaluator runs one multicall entry per address.

### 5. Execute via Multicall3 ([`multicall.ts`](../web/src/lib/multicall.ts))

All resolved calls batch into a single `Multicall3.aggregate3` round-trip. Each call carries its own `ethers.Interface` for encode/decode. Per-call `allowFailure: true` means individual reverts don't blow up the batch — they come back as `{ success: false }` rows and the aggregator skips them.

Multicall3 is at `0xcA11bde05977b3631167028862bE2a173976CA11` on every chain the app supports (Ethereum, Base, Polygon, Sepolia, Base Sepolia).

### 6. Aggregate per parameter intent

The aggregator picks one of four kinds based on the parameter's `name` + `description` + `unit`:

| Kind | When | Behavior |
|---|---|---|
| `single` | one result | use it as-is |
| `sum` | name matches `total \| aggregate \| tvl \| borrows \| locked \| deposited`; or unit is `USD` / `count` | bigint sum across results |
| `weighted-avg` | name matches `average \| avg \| mean \| weighted`; or unit is `%` | equal-weight bigint average |
| `list` | name matches `per-X \| each \| by Y` | first 3 + `… +N` summary; full array in `value` for a future table view |

Format helpers detect ray (1e27, Aave-style rates), basis points (1e4, configuration values), and USD-scaled integers heuristically. Future work: per-parameter explicit `decimals` hint from Claude.

## External data clients

| Client | Purpose | Auth | Cache |
|---|---|---|---|
| [`external/etherscan.ts`](../web/src/lib/external/etherscan.ts) | Fetch verified ABI for any address on any supported chain | `ETHERSCAN_API_KEY` | 24h in-memory per (chainId, address) |
| [`external/defillama.ts`](../web/src/lib/external/defillama.ts) | Look up a protocol by the user-typed name → TVL/borrows time-series | none (public) | 5m for protocol data, 1h for slug list |

The dashboard's time-series chart calls DefiLlama via `/api/jobs/[id]/timeseries`, which resolves the slug from `job.protocol` (the name the user typed in the submit form). This works for ~3000 protocols DefiLlama tracks without any per-protocol code.

## Optional per-protocol adapters

The `web/src/lib/known-protocols/` directory is empty by default. Future per-protocol overlays (e.g. an Aave V3 subgraph adapter for live positions) drop in as:

```
web/src/lib/known-protocols/
  aave-v3/
    addresses.ts       (canonical mainnet addresses)
    subgraph.ts        (The Graph queries — positions, liquidations)
    adapter.ts         (wires into /api/jobs/[id]/positions+liquidations)
  uniswap-v3/
    …
```

These are opt-in — the dashboard works for any protocol without them.

## Vercel Blob upload

For ZIPs ≥ 3.5 MB ([`submit-form.tsx`](../web/src/app/submit/submit-form.tsx) threshold), the browser uploads directly to Vercel Blob via [`/api/upload-url`](../web/src/app/api/upload-url/route.ts), then submits the resulting URL to `/api/jobs`. Bypasses the 4.5 MB Hobby function body limit. Smaller files use multipart so local dev works without `BLOB_READ_WRITE_TOKEN`.

[`evaluator.ts`](../web/src/lib/evaluator.ts) takes the selected `Parameter[]` and the per-contract `AbiEntry[]` and returns `{ values: EvaluatedValue[], notes: string[] }`.

### Archetype fast-path (lending → Aave V3)

When the archetype contains `lending` AND any contract address matches a canonical Aave V3 mainnet deployment (see [`known-abis/aave-v3.ts`](../web/src/lib/known-abis/aave-v3.ts)), the evaluator pre-loads a single **`AaveV3Snapshot`** via [`lending-evaluator.ts`](../web/src/lib/lending-evaluator.ts) and resolves every parameter against it. This replaces the narrow zero-arg-only call path with real **multicall3** batched reads.

Snapshot pipeline ([`lending-evaluator.ts:loadAaveV3Snapshot`](../web/src/lib/lending-evaluator.ts)):

1. **Enumerate reserves** — `Pool.getReservesList()` → `address[]` (~15 assets on mainnet).
2. **Multicall3 batch** — for each asset, fetch in one round-trip:
   - `PoolDataProvider.getReserveData(asset)` (unbacked, accrued-to-treasury, totalAToken, totalVariableDebt, liquidityRate, variableBorrowRate, indices, last-update)
   - `PoolDataProvider.getReserveConfigurationData(asset)` (LTV, liquidation threshold/bonus, reserve factor, flags)
   - `PoolDataProvider.getReserveCaps(asset)` (supplyCap, borrowCap)
   - `PoolDataProvider.getLiquidationProtocolFee(asset)`
   - `IERC20(asset).symbol()` + `decimals()`
   - `AaveOracle.getAssetPrice(asset)` (USD with 8 decimals)
3. **Aggregate** — TVL = Σ `totalAToken * priceUsd / 10^decimals`; total variable debt likewise; utilization = totalDebt / TVL; weighted APYs use USD-supplied / USD-borrowed as weights.
4. **In-process cache** — snapshot is held for 30s to absorb dashboard re-renders without re-hitting the RPC.

### Parameter resolution

For each `Parameter`, in order:

1. `needs_indexing === true` → return `unsupported` with `"needs indexer"`.
2. **Lending fast-path:** if a snapshot is loaded, run `resolveLendingParam(param, snapshot)`. This regex-matches `param.source` / `param.name` / `param.id` against a table of resolvers (TVL, total borrows, utilization, supply APY, borrow APY, reserve deficit, accrued treasury, reserve factor, LTV, liquidation threshold/bonus/protocol-fee, supply/borrow cap utilization, oracle price, feed timestamp). Match → real number formatted in USD / %.
3. **Generic path:** find the contract by name or address in `param.source`, look up its RPC, then pattern-match for `chain id` metadata, `eth_getBalance`, `eth_getCode`/keccak, or `fn()` with the function in the ABI and zero inputs.
4. **Bundled ABI fallback:** if the user's `contractAbis` entry has an empty ABI but the address is a known canonical (Aave V3 mainnet), use the bundled ABI from `known-abis/aave-v3.ts`.
5. Anything else → `unsupported` with `"source pattern not recognized"`.

Function arguments are now handled by the generic argument resolver (see step 4 above) — abstract args like `asset` / `pool` / `market` are enumerated by scanning ABIs for matching getters. Per-user args (`user`, `owner`, `borrower`) still need indexer infrastructure and surface as `unresolvable`.

## RPC layer

[`rpc.ts`](../web/src/lib/rpc.ts) is a `Record<number, string>` of public endpoints. The submit form's chain dropdown is driven by [`chains.ts`](../web/src/lib/chains.ts) and the two lists must stay in sync — adding a chain means adding an entry to both.

## What's not here

- No database, no persistence, no auth.
- No job queue — the pipeline runs in the same Node process as the HTTP request handler (`void runPipeline(id, input)` is fire-and-forget at [job-store.ts:170](../web/src/lib/job-store.ts#L170)).
- No streaming UI for Claude's response — the SDK streams internally but the build console polls a finalized state.
- No brand auto-extract — phase 5 is a placeholder that always emits the neutral default theme.
