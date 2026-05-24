# Analytics Builder

Auto-dashboards for any on-chain DeFi protocol. Submit your contracts, ABIs, and brand → get a production-grade, on-brand risk and analytics dashboard wired live to your contracts via ethers.js — no indexer, no glue code.

> **EVM-only.** Solidity / Vyper. Ethereum mainnet + L2s (Arbitrum, Optimism, Base, Polygon, BNB, Scroll, zkSync, Linea, Blast, Mantle) + Sepolia testnets.

## How it works

1. **Submit** — Drop a zipped Foundry / Hardhat project (or a single `.sol` file), enter deployed contract addresses + chain IDs, pick a brand mode.
2. **Classify** — Claude Opus 4.7 (with adaptive thinking + cached system prompt) reads your source and identifies the protocol archetype: lending, perps, AMM, CDP, LST/LRT, RWA vault, options, etc.
3. **Extract** — Claude derives the canonical metric set for that archetype plus protocol-specific parameters, classified by risk surface (solvency / liquidity / oracle / market / smart-contract / governance).
4. **Pick** — You review the extracted parameters in the build console and check off the ones you want surfaced on the dashboard.
5. **Render** — A live dashboard reads on-chain values via ethers.js v6 + public RPCs (no API keys needed), shows real numbers (not placeholders) for each parameter that's servable from direct reads, and flags anything that needs event indexing.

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
- **Anthropic SDK** (Claude Opus 4.7 with prompt caching + structured outputs)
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
