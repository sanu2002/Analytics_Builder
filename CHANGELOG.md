# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Protocol-agnostic generic evaluator** — no protocol hardcoding anywhere.
  - [`source-parser.ts`](web/src/lib/source-parser.ts) parses Claude-emitted `source` strings (`Contract.fn(args).path`) into a structured AST. Handles bare calls, casts (`IERC20(addr).fn()`), zero-arg / literal-arg / abstract-arg, struct-field paths, and `at 0x…` address hints.
  - [`arg-resolver.ts`](web/src/lib/arg-resolver.ts) resolves abstract args like `asset`, `pool`, `market`, `vault` by scanning every contract's ABI for enumeration getters (`getReservesList`, `allMarkets`, `getPools`, …). Returns address arrays, supports both `address[]` and `tuple[]` return shapes.
  - [`generic-evaluator.ts`](web/src/lib/generic-evaluator.ts) orchestrates: ABI discovery → parse → resolve args → multicall3 batch → aggregate. Aggregation kind (single / sum / weighted-avg / list) is inferred from the parameter's name/description/unit — no per-protocol rules.
  - [`external/etherscan.ts`](web/src/lib/external/etherscan.ts) fetches verified ABIs at runtime for any contract on any Etherscan-supported chain. Cached 24h per (chainId, address). Solves the "uploaded ZIP has 0 ABIs" problem **for every verified protocol** — not just Aave.
  - [`external/defillama.ts`](web/src/lib/external/defillama.ts) resolves a user-typed protocol name (e.g. "Aave V3", "Uniswap V3", "Morpho") to a DefiLlama slug, then pulls TVL + borrows time-series. Works for ~3000 protocols out of the box, no protocol-specific code.
- **Vercel Blob direct upload** for ZIPs > 3.5 MB, bypassing the 4.5 MB Hobby function body limit. New `/api/upload-url` route mints a one-time client token; the browser PUTs directly to Blob storage; `/api/jobs` accepts either `bundleUrl` (Blob mode) or `bundle` (multipart fallback). Locally, files < 3.5 MB still use multipart so no Vercel Blob setup is required for dev.
- **Professional dashboard** ([`dashboard-view.tsx`](web/src/app/dashboard/[id]/dashboard-view.tsx)):
  - Real TVL time-series chart in Overview (recharts area chart, DefiLlama-backed, hidden when the protocol isn't tracked).
  - Positions Monitor + Whales panels backed by `/api/jobs/[id]/positions` (renders honest "no adapter registered" when per-protocol subgraph adapter isn't installed).
  - Liquidations panel backed by `/api/jobs/[id]/liquidations` with real event table + KPI tiles for liquidation-related parameters.
  - Loading skeletons replacing the previous "—" placeholder text; clear `EmptyState` component for adapter-missing / config-missing cases.
  - Removed all placeholder prose ("awaiting wiring", "Click any row to expand", fake legend) — every visible element is now backed by real data or a clear, honest empty state.

### Changed
- **`evaluator.ts` is now a thin dispatcher** to `generic-evaluator.ts` — no archetype-specific code, no canonical-address detection. The Aave V3 reference implementation (`lending-evaluator.ts`, `known-abis/aave-v3.ts`, `known-protocols/aave-v3/`) was deleted; everything now flows through the generic engine.
- **Chains** re-expanded from Ethereum-only to **Ethereum / Base / Polygon mainnets + Sepolia + Base Sepolia** for new-protocol testnet deploys ([chains.ts](web/src/lib/chains.ts), [rpc.ts](web/src/lib/rpc.ts)).
- **`/api/jobs/[id]/values`** returns `{ values, notes }` — notes surface missing-ABI / Etherscan-not-configured reasons to the dashboard banner, so the user can see *why* a tile is `—`.
- **`/api/jobs/[id]/timeseries`** is now generic: resolves DefiLlama by the user-typed protocol name; works for any tracked protocol.
- **`/api/jobs/[id]/positions`** + **`/liquidations`** return `kind: "no_adapter"` with a clear reason — to be wired by future per-protocol adapters under `web/src/lib/known-protocols/<name>/`.

### Added (earlier in this release)
- **Live Aave V3 dashboard end-to-end on Ethereum mainnet** ([`lending-evaluator.ts`](web/src/lib/lending-evaluator.ts), [`known-abis/aave-v3.ts`](web/src/lib/known-abis/aave-v3.ts), [`multicall.ts`](web/src/lib/multicall.ts)).
  - Bundled minimal ABIs for Aave V3 canonical mainnet addresses (Pool, PoolDataProvider, AaveOracle). Dashboard renders real numbers even when the submitted ZIP has zero compiled artifacts.
  - Multicall3 helper for batched read-only RPC calls (`0xcA11bde05977b3631167028862bE2a173976CA11`).
  - Lending archetype fast-path: one multicall fetches per-reserve data for every listed asset (~15 on mainnet); aggregates TVL, total variable debt, utilization, and TVL-weighted supply/borrow APYs in USD via AaveOracle prices.
  - 30-second in-process snapshot cache so dashboard re-renders don't hammer the RPC.
  - Parameter resolver matches Claude-emitted `source` / `name` / `id` strings against the snapshot for: TVL, total borrows, utilization, supply/borrow APY, reserve deficit, accrued-to-treasury, reserve factor, LTV, liquidation threshold/bonus/protocol fee, supply/borrow cap utilization, asset oracle price, Chainlink feed timestamp.
- **Tiered Claude pipeline with quality-gated retry and SHA-256 dedup cache** ([`claude-pipeline.ts`](web/src/lib/claude-pipeline.ts), [`analysis-cache.ts`](web/src/lib/analysis-cache.ts)).
  - Routes by source size: Haiku 4.5 (≤ 25 KB), Sonnet 4.6 (25 KB – 320 KB, no thinking), Sonnet 4.6 + adaptive thinking (> 320 KB).
  - Quality gate validates `confidence ≥ 0.7`, archetype-specific parameter count minimums, and ≥ 50% parameters with a clear source. On failure, **auto-retries on Opus 4.7 with adaptive thinking** — no quality regression vs. the previous Opus-only setup on cases that need Opus.
  - Result-level dedup: identical submissions (same protocol + sources + contracts + description, hashed with SHA-256) are served from an in-process LRU cache (bounded 50, on `globalThis.__analysisCache`). Re-running the same bundle costs $0.
  - `analyzeProtocol` now returns `{ analysis, meta }` and accepts `AnalyzeProtocolCallbacks` (`onCacheHit`, `onRoute`, `onGateFailure`) — the build console uses these to surface live routing/cache/retry events in the log stream.
  - New optional `forceDeep` flag on `AnalysisInput` skips routing and uses the Opus 4.7 deep tier (reserved for a future "Deep analysis" UI toggle).
  - Average cost per analysis drops ~5× on typical protocols (Opus-only baseline → tiered) while preserving Opus output on jobs that fail the gate. See [getting-started.md](docs/getting-started.md) and [architecture.md](docs/architecture.md) for the routing table and gate criteria.
- Single `.sol` / `.vy` upload support (in addition to `.zip` project bundles).
- `(i)` info tooltip on the Project source section explaining the ZIP vs single-file tradeoff.
- Live on-chain value evaluator — reads ETH balance, deployed bytecode hash, chain ID metadata, and ABI-described state vars via public RPCs.
- Public RPC URL registry for 12 mainnets + 5 Sepolia-family testnets.
- ABI extraction from Foundry `out/` and Hardhat `artifacts/contracts/` into the JobRun.
- Pashov Audit Group + ethskills risk patterns folded into Claude system prompt (cached).
- Parameter-selection UI on the build console after analysis completes, grouped by 6 risk surfaces, with per-group select-all and a save endpoint.
- Polling on the build console (`/api/jobs/[id]` every 700ms) so phases flip live.
- Dashboard renderer (`/dashboard/[id]`) with top bar, 7-section left rail, KPI tile grid, risk surface card, positions monitor, alerts.

### Changed
- Form: Project bundle section now accepts `.zip`, `.sol`, `.vy`.
- Dashboard tiles show `live` badge when value comes from RPC; uppercase muted label, display-weight value, source line, surface badge + cadence.
- Build console renamed phases to use `BUILD` terminology, added run-selector pill, status pill (Running with pulsing dot / Completed / Failed), tab badges, terminal-style log stream.
- Excluded leftover `playwright.config.ts` and `example.spec.ts` from the TypeScript build until `@playwright/test` is installed.

### Fixed
- Turbopack root warning by pinning `turbopack.root` to `web/` in `next.config.ts`.
- "Bundle scanned" toast in the submit form now reflects the actual scan layout (`single-source` for raw `.sol` uploads).

### Changed (this release)
- Trimmed [`chains.ts`](web/src/lib/chains.ts) + [`rpc.ts`](web/src/lib/rpc.ts) to **Ethereum mainnet only** for this phase. L2s + testnets will be re-added once the lending fast-path is stable.
- `evaluateParameters` now accepts an `archetype` argument; the values route ([`api/jobs/[id]/values/route.ts`](web/src/app/api/jobs/[id]/values/route.ts)) passes `job.analysis.archetype` through so archetype-specific fast-paths can be selected.
- `tsconfig.target` bumped from `ES2017` → `ES2020` so we can use native BigInt literals (`10n ** 27n`) in the lending math.

## [0.1.0] - 2026-04-30

### Added
- Initial release. Multi-step submission form, Claude-driven classification + parameter extraction, build console, mock dashboard renderer.
