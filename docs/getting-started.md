# Getting Started

## Prerequisites

- **Node.js 20.18+** (required by Next.js 16 + Turbopack)
- **Anthropic API key** with Claude Opus 4.7 access — get one at [console.anthropic.com](https://console.anthropic.com)
- **~$5 of API credit** for testing (one Aave V3 analysis ≈ $2-3; smaller protocols ≈ $0.05-1.00)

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
2. **Archetype classification** — Claude Opus 4.7 (adaptive thinking, cached system prompt) runs here. Takes ~30 seconds for a small contract, up to a few minutes for large bundles like Aave V3.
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

Mainnets: Ethereum, Optimism, BNB Chain, Gnosis, Polygon, zkSync Era, Mantle, Base, Arbitrum, Linea, Blast, Scroll.
Testnets: Sepolia, Optimism Sepolia, Base Sepolia, Arbitrum Sepolia, Polygon Amoy.

See [`web/src/lib/chains.ts`](../web/src/lib/chains.ts) for IDs and [`web/src/lib/rpc.ts`](../web/src/lib/rpc.ts) for the public RPC endpoints.

## Troubleshooting

### Build phase fails at "Archetype classification"

Open the failure card or check the **Logs** tab. The exact error from Claude is surfaced.

| Error (or substring) | Fix |
|---|---|
| `credit_balance_too_low` | Top up at [console.anthropic.com](https://console.anthropic.com) → Billing |
| `invalid_api_key` / `authentication_error` | Check `.env.local` for typos; ensure you restarted `next dev` after editing |
| `model_not_found` | Your API key doesn't have Opus 4.7 access — request via Anthropic |
| `ANTHROPIC_API_KEY is not set` | The env var didn't load; confirm the file is `web/.env.local` and restart dev |
| `Could not find any .sol or .vy sources in the bundle` | Your ZIP has no Solidity/Vyper files after excluding `test/`, `script/`, `mock/`, `lib/forge-std`, `lib/openzeppelin`, `node_modules`, `cache`, `broadcast`. Make sure `src/` or `contracts/` is included. |

### Upload rejected at submit (before classification)

If you see `No ABIs or Solidity sources found in the bundle`, the pre-flight ZIP scan ran but found nothing recognizable. Zip from a built Foundry (`out/` present) or Hardhat (`artifacts/contracts/` present) project, or include the `.sol` files directly under `src/` or `contracts/`.

### Dashboard shows all `—`

- Did you upload a single `.sol` file? Then no ABIs are available; only ETH balance / bytecode hash / chain ID metadata will read live.
- Did the contract you listed match a name in the ZIP? Add a row whose name matches a `<Name>.json` artifact under `out/` (Foundry) or `artifacts/contracts/<…>/<Name>.json` (Hardhat).
- Is your contract on a chain the RPC registry doesn't cover? Check [`web/src/lib/rpc.ts`](../web/src/lib/rpc.ts) and add an entry (or override via the `DEFAULT_RPC_*` env vars).
