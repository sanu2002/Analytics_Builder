# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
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

## [0.1.0] - 2026-04-30

### Added
- Initial release. Multi-step submission form, Claude-driven classification + parameter extraction, build console, mock dashboard renderer.
