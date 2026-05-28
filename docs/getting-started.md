# Getting Started

## Prerequisites

- **Node.js 20.18+** (required by Next.js 16 + Turbopack)
- **Anthropic API key** with Claude Haiku 4.5 + Sonnet 4.6 + Opus 4.7 access — get one at [console.anthropic.com](https://console.anthropic.com). The tiered pipeline auto-selects between them based on source size and quality gate; Opus is only used as the retry tier (or via `forceDeep`).
- **~$2 of API credit** is plenty for testing the new tiered pipeline:
  - Counter / plain ERC20 (≤ 25 KB source) → Haiku 4.5, **≈ $0.05** per analysis
  - Typical protocol (Uniswap v2 / mid-size lending) → Sonnet 4.6 with thinking off, **≈ $0.25**
  - Large protocol (Aave-class, > 320 KB source) → Sonnet 4.6 with adaptive thinking, **≈ $0.80**
  - Opus 4.7 retry (when the quality gate fails on the first response) → **+ $1.50–$3.75**
  - Re-running an identical bundle (same protocol + sources + contracts + description) → **$0** (SHA-256 dedup cache hit)

## Local setup

```bash
git clone https://github.com/<you>/analytics-builder.git
cd analytics-builder/web
npm install
```

Copy the env template and fill in your key:

```bash
cp .env.example .env.local
```

Then edit `web/.env.local`:

```ini
ANTHROPIC_API_KEY=sk-ant-api03-xxxxxxxxxxxxxxxxxxxx
```

`.env.example` also ships with `ANTHROPIC_MODEL` and `DEFAULT_RPC_*` overrides. The defaults work for everything in this guide — leave them as-is unless you have your own RPC endpoints.

> No quotes around the value. No trailing newline. Restart `next dev` after editing.

Then:

```bash
npm run dev
```

Visit [http://localhost:3000](http://localhost:3000).

## Submit your first protocol

1. Go to `/submit`.
2. Enter a **Protocol name** (required).
3. Add at least one **Contract row** — name + `0x…` address + chain (Sepolia is a good test chain because public RPCs are free and fast).
4. Drop a `.zip` of a Foundry/Hardhat project, OR a single `.sol` / `.vy` file.
5. Choose brand mode (or just pick `Use defaults`).
6. Click **Start build**.

You'll be redirected to `/jobs/<id>` — the build console.

## Watch the build

The build console polls every 700ms and updates phases live:

1. **Parsing & ABI resolution** — flips green in ~600ms.
2. **Archetype classification** — The tiered Claude pipeline runs here. The log stream tells you exactly what happened:
   - `Hashing sources and checking cache…` — computes a SHA-256 over the bundle + protocol + contracts + description.
   - `Cache hit (…) — reusing prior analysis (no API call)` — identical to a previous submission; returns in ~10ms.
   - `Routing to claude-haiku-4-5 [fast, no thinking] — 12.3 KB source / ~3,072 tokens` — Haiku tier, takes ~5–10 seconds.
   - `Routing to claude-sonnet-4-6 [balanced, no thinking] — 87.4 KB source / ~22,000 tokens` — Sonnet tier, ~15–25 seconds.
   - `Routing to claude-sonnet-4-6 [balanced-deep, adaptive thinking] — 412 KB source / ~105,000 tokens` — Sonnet with thinking for large bundles, ~60–90 seconds.
   - `Quality gate failed: low confidence (0.55)` then `Retrying on claude-opus-4-7 [deep, adaptive thinking] …` — automatic Opus escalation when the first-tier response is weak; adds ~60–120 seconds and bumps cost to the Opus tier for that run.
3. **Parameter & risk-surface extraction** — flips green when Claude returns (the classification call also emits the parameter list).
4. **Fetch-plan generation** — derived from Claude's output, ~400ms.
5. **Brand extraction & token emission** — currently emits the neutral default theme (auto-extract is deferred).
6. **Layout & dashboard rendering** — preps the dashboard config and defaults all parameters to selected.

When the status pill flips **Completed**, scroll down to see the **Select parameters for the dashboard** panel.

## Pick parameters and open the dashboard

- All extracted parameters are selected by default.
- Untick anything you don't want surfaced.
- Click **Save selection** then **Open dashboard**.

The dashboard at `/dashboard/<id>`:
- Reads on-chain values via public RPCs (no API key needed)
- Shows the data-source banner: *"N of M parameters reading live via public RPC + ethers.js"*
- Tiles with the `live` badge are real on-chain reads; tiles showing `—` are parameters the evaluator can't yet handle (function arguments, aggregations, indexed events).

## Supported chains

Ethereum mainnet only in this phase, while we stabilise the end-to-end live-data flow. Re-expansion to L2s + testnets is a later phase.

See [`web/src/lib/chains.ts`](../web/src/lib/chains.ts) for the active list and [`web/src/lib/rpc.ts`](../web/src/lib/rpc.ts) for the RPC endpoint. Adding a chain later means adding an entry to both files.

## Aave V3 fast-path

If you submit an Aave V3 deployment on Ethereum mainnet — recognised by the canonical addresses in [`web/src/lib/known-abis/aave-v3.ts`](../web/src/lib/known-abis/aave-v3.ts) — the dashboard renders **real numbers without you needing to upload compiled ABIs**:

- The submit-time ZIP scan can show `0 ABIs` (you uploaded the source repo directly, not a Foundry/Hardhat build output). The evaluator falls back to bundled minimal ABIs for the canonical Pool / PoolDataProvider / AaveOracle addresses.
- One [Multicall3](https://github.com/mds1/multicall) round-trip fetches per-reserve data for all assets the Pool has listed (~15 on mainnet).
- Aggregates (TVL, total borrows, utilization, weighted supply/borrow APYs) are computed in USD using AaveOracle prices.
- The snapshot is cached in-process for 30 seconds so repeated dashboard renders don't hammer the RPC.

For other lending protocols (or other archetypes), the generic per-parameter evaluator still runs, but parameters that need function arguments will surface as `—` until a matching archetype fast-path is added to the codebase.

## Troubleshooting

### Build phase fails at "Archetype classification"

Open the failure card or check the **Logs** tab. The exact error from Claude is surfaced.

| Error (or substring) | Fix |
|---|---|
| `credit_balance_too_low` | Top up at [console.anthropic.com](https://console.anthropic.com) → Billing |
| `invalid_api_key` / `authentication_error` | Check `.env.local` for typos; ensure you restarted `next dev` after editing |
| `model_not_found` | Your API key doesn't have one of the tier models (Haiku 4.5, Sonnet 4.6, or Opus 4.7) — request via Anthropic, or temporarily edit the tier table in [`claude-pipeline.ts`](../web/src/lib/claude-pipeline.ts) to point at a model you do have access to |
| `ANTHROPIC_API_KEY is not set` | The env var didn't load; confirm the file is `web/.env.local` and restart dev |
| `Could not find any .sol or .vy sources in the bundle` | Your ZIP has no Solidity/Vyper files after excluding `test/`, `script/`, `mock/`, `lib/forge-std`, `lib/openzeppelin`, `node_modules`, `cache`, `broadcast`. Make sure `src/` or `contracts/` is included. |

### Upload rejected at submit (before classification)

If you see `No ABIs or Solidity sources found in the bundle`, the pre-flight ZIP scan ran but found nothing recognizable. Zip from a built Foundry (`out/` present) or Hardhat (`artifacts/contracts/` present) project, or include the `.sol` files directly under `src/` or `contracts/`.

### Dashboard shows all `—`

- Did you upload a single `.sol` file? Then no ABIs are available; only ETH balance / bytecode hash / chain ID metadata will read live.
- Did the contract you listed match a name in the ZIP? Add a row whose name matches a `<Name>.json` artifact under `out/` (Foundry) or `artifacts/contracts/<…>/<Name>.json` (Hardhat).
- Is your contract on a chain the RPC registry doesn't cover? Check [`web/src/lib/rpc.ts`](../web/src/lib/rpc.ts) and add an entry (or override via the `DEFAULT_RPC_*` env vars).
