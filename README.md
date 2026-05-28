# Analytics Builder

Auto-dashboards for any on-chain DeFi protocol. Submit your contracts, ABIs, and brand → get a production-grade, on-brand risk and analytics dashboard wired live to your contracts via ethers.js — no indexer, no glue code.

> **EVM-only.** Solidity / Vyper. Ethereum mainnet + L2s (Arbitrum, Optimism, Base, Polygon, BNB, Scroll, zkSync, Linea, Blast, Mantle) + Sepolia testnets.

## How it works

1. **Submit** — Drop a zipped Foundry / Hardhat project (or a single `.sol` file), enter deployed contract addresses + chain IDs, pick a brand mode.
2. **Classify** — A **tiered Claude pipeline** routes each submission by size: Haiku 4.5 for trivial contracts, Sonnet 4.6 for typical protocols, Sonnet+adaptive-thinking for large bundles, with **automatic Opus 4.7 escalation** if a quality gate fails (low confidence, too few parameters, unclear sources). Identifies the protocol archetype: lending, perps, AMM, CDP, LST/LRT, RWA vault, options, etc.
3. **Extract** — Claude derives the canonical metric set for that archetype plus protocol-specific parameters, classified by risk surface (solvency / liquidity / oracle / market / smart-contract / governance).
4. **Pick** — You review the extracted parameters in the build console and check off the ones you want surfaced on the dashboard.
5. **Render** — A live dashboard reads on-chain values via ethers.js v6 + public RPCs (no API keys needed), shows real numbers (not placeholders) for each parameter that's servable from direct reads, and flags anything that needs event indexing.

**Result-level dedup**: identical submissions (same source + protocol + contracts + description) are SHA-256 hashed and served from an in-process cache, so re-running the same bundle is free.

See [docs/getting-started.md](./docs/getting-started.md) for setup.

## Quick start

```bash
cd web
npm install
cp .env.local.example .env.local        # add ANTHROPIC_API_KEY
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), then `/submit` to upload a project.

## Stack

- **Next.js 16** (App Router, Turbopack, React 19, server components)
- **Tailwind 4** + shadcn (base-nova style, neutral + lime accent)
- **Anthropic SDK** (Haiku 4.5 / Sonnet 4.6 / Opus 4.7 tiered routing with prompt caching + structured outputs + quality-gated retry)
- **ethers.js v6** for live on-chain reads
- **JSZip** for project bundle scanning
- **base-ui/react** primitives, **lucide-react** icons, **sonner** toasts

## Documentation

- [Getting Started](./docs/getting-started.md)
- [Architecture](./docs/architecture.md)
- [API Reference](./docs/api-reference.md)
- [Cost & Scaling](./docs/cost-and-scaling.md)

## Releases

See [CHANGELOG.md](./CHANGELOG.md) and [RELEASE_NOTES.md](./RELEASE_NOTES.md).

## License

MIT
