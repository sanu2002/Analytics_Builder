import { ethers } from "ethers";
import {
  AAVE_V3_MAINNET,
  AAVE_ORACLE_ABI,
  ERC20_ABI,
  POOL_ABI,
  POOL_DATA_PROVIDER_ABI,
} from "./known-abis/aave-v3";
import { multicall } from "./multicall";
import type { Parameter } from "./claude-pipeline";
import type { EvaluatedValue } from "./evaluator";

// Aave V3 returns rates in ray (1e27) and oracle prices in 1e8 (USD).
const RAY = 10n ** 27n;
const USD_DECIMALS = 8n;
const USD_UNIT = 10n ** USD_DECIMALS;

const POOL_DATA_PROVIDER_IFACE = new ethers.Interface(POOL_DATA_PROVIDER_ABI);
const AAVE_ORACLE_IFACE = new ethers.Interface(AAVE_ORACLE_ABI);
const ERC20_IFACE = new ethers.Interface(ERC20_ABI);

type ReserveData = {
  asset: string;
  symbol: string;
  decimals: bigint;
  // From getReserveData (PoolDataProvider) — scalar shape.
  unbacked: bigint;
  accruedToTreasuryScaled: bigint;
  totalAToken: bigint;
  totalVariableDebt: bigint;
  liquidityRate: bigint; // ray
  variableBorrowRate: bigint; // ray
  liquidityIndex: bigint;
  variableBorrowIndex: bigint;
  lastUpdateTimestamp: bigint;
  // From getReserveConfigurationData (basis points where applicable).
  ltvBps: bigint;
  liquidationThresholdBps: bigint;
  liquidationBonusBps: bigint;
  reserveFactorBps: bigint;
  // From getReserveCaps (whole token units, NOT scaled by decimals).
  supplyCap: bigint;
  borrowCap: bigint;
  liquidationProtocolFeeBps: bigint;
  // Oracle.
  priceUsd: bigint; // 1e8
  // Derived.
  totalATokenUsd: bigint;       // totalAToken / 10^decimals * priceUsd
  totalVariableDebtUsd: bigint; // same
  supplyCapUsd: bigint;          // supplyCap * priceUsd
  borrowCapUsd: bigint;          // borrowCap * priceUsd
};

export type AaveV3Snapshot = {
  reserves: ReserveData[];
  // Pre-computed aggregates (USD with 8 decimals, rates in ray).
  tvlUsd: bigint;
  totalVariableDebtUsd: bigint;
  utilizationBps: bigint; // 0–10000
  weightedSupplyApyRay: bigint;
  weightedBorrowApyRay: bigint;
  fetchedAt: number;
};

let cachedSnapshot: { at: number; snapshot: AaveV3Snapshot } | null = null;
const SNAPSHOT_TTL_MS = 30_000;

/**
 * Pull a fresh Aave V3 snapshot from mainnet via multicall3.
 * Cached in-process for SNAPSHOT_TTL_MS to avoid hammering the RPC on
 * tab refreshes — the dashboard polls /values on mount.
 */
export async function loadAaveV3Snapshot(
  provider: ethers.Provider
): Promise<AaveV3Snapshot> {
  const now = Date.now();
  if (cachedSnapshot && now - cachedSnapshot.at < SNAPSHOT_TTL_MS) {
    return cachedSnapshot.snapshot;
  }

  // 1. Enumerate reserves.
  const pool = new ethers.Contract(AAVE_V3_MAINNET.Pool, POOL_ABI, provider);
  const reservesList: string[] = await pool.getReservesList();

  // 2. Multicall: per-asset reserveData + configData + caps + protocolFee
  //    + symbol + decimals + oracle price.
  const calls = reservesList.flatMap((asset) => [
    {
      target: AAVE_V3_MAINNET.PoolDataProvider,
      iface: POOL_DATA_PROVIDER_IFACE,
      fn: "getReserveData",
      args: [asset],
    },
    {
      target: AAVE_V3_MAINNET.PoolDataProvider,
      iface: POOL_DATA_PROVIDER_IFACE,
      fn: "getReserveConfigurationData",
      args: [asset],
    },
    {
      target: AAVE_V3_MAINNET.PoolDataProvider,
      iface: POOL_DATA_PROVIDER_IFACE,
      fn: "getReserveCaps",
      args: [asset],
    },
    {
      target: AAVE_V3_MAINNET.PoolDataProvider,
      iface: POOL_DATA_PROVIDER_IFACE,
      fn: "getLiquidationProtocolFee",
      args: [asset],
    },
    {
      target: asset,
      iface: ERC20_IFACE,
      fn: "symbol",
      args: [],
    },
    {
      target: asset,
      iface: ERC20_IFACE,
      fn: "decimals",
      args: [],
    },
    {
      target: AAVE_V3_MAINNET.AaveOracle,
      iface: AAVE_ORACLE_IFACE,
      fn: "getAssetPrice",
      args: [asset],
    },
  ]);

  const results = await multicall(provider, calls);

  const reserves: ReserveData[] = [];
  const PER_ASSET = 7;
  for (let i = 0; i < reservesList.length; i++) {
    const asset = reservesList[i];
    const base = i * PER_ASSET;
    const rd = results[base];
    const cd = results[base + 1];
    const caps = results[base + 2];
    const fee = results[base + 3];
    const sym = results[base + 4];
    const dec = results[base + 5];
    const price = results[base + 6];

    if (!rd.success || !cd.success || !price.success) continue;

    const rdVal = rd.value as readonly [
      bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint
    ];
    const cdVal = cd.value as readonly [
      bigint, bigint, bigint, bigint, bigint, boolean, boolean, boolean, boolean, boolean
    ];
    const capsVal = caps.success
      ? (caps.value as readonly [bigint, bigint])
      : ([0n, 0n] as const);
    const feeVal = fee.success ? (fee.value as bigint) : 0n;
    const symVal = sym.success ? (sym.value as string) : asset.slice(0, 6);
    const decVal = dec.success ? BigInt(dec.value as number) : 18n;
    const priceVal = price.value as bigint;

    const reserveDecimalsUnit = 10n ** decVal;
    const totalAToken = rdVal[2];
    const totalVariableDebt = rdVal[4];
    const totalATokenUsd = (totalAToken * priceVal) / reserveDecimalsUnit;
    const totalVariableDebtUsd = (totalVariableDebt * priceVal) / reserveDecimalsUnit;
    const supplyCap = capsVal[1];
    const borrowCap = capsVal[0];
    // Caps are in whole tokens (no decimals applied). Convert to USD.
    const supplyCapUsd = supplyCap * priceVal;
    const borrowCapUsd = borrowCap * priceVal;

    reserves.push({
      asset,
      symbol: symVal,
      decimals: decVal,
      unbacked: rdVal[0],
      accruedToTreasuryScaled: rdVal[1],
      totalAToken,
      totalVariableDebt,
      liquidityRate: rdVal[5],
      variableBorrowRate: rdVal[6],
      liquidityIndex: rdVal[9],
      variableBorrowIndex: rdVal[10],
      lastUpdateTimestamp: rdVal[11],
      ltvBps: cdVal[1],
      liquidationThresholdBps: cdVal[2],
      liquidationBonusBps: cdVal[3],
      reserveFactorBps: cdVal[4],
      supplyCap,
      borrowCap,
      liquidationProtocolFeeBps: feeVal,
      priceUsd: priceVal,
      totalATokenUsd,
      totalVariableDebtUsd,
      supplyCapUsd,
      borrowCapUsd,
    });
  }

  // 3. Aggregate.
  let tvlUsd = 0n;
  let totalVariableDebtUsd = 0n;
  let weightedSupplyNum = 0n;
  let weightedBorrowNum = 0n;
  for (const r of reserves) {
    tvlUsd += r.totalATokenUsd;
    totalVariableDebtUsd += r.totalVariableDebtUsd;
    // weight by USD supplied (TVL) and USD borrowed
    weightedSupplyNum += r.liquidityRate * r.totalATokenUsd;
    weightedBorrowNum += r.variableBorrowRate * r.totalVariableDebtUsd;
  }
  const weightedSupplyApyRay = tvlUsd > 0n ? weightedSupplyNum / tvlUsd : 0n;
  const weightedBorrowApyRay =
    totalVariableDebtUsd > 0n ? weightedBorrowNum / totalVariableDebtUsd : 0n;
  const utilizationBps =
    tvlUsd > 0n ? (totalVariableDebtUsd * 10_000n) / tvlUsd : 0n;

  const snapshot: AaveV3Snapshot = {
    reserves,
    tvlUsd,
    totalVariableDebtUsd,
    utilizationBps,
    weightedSupplyApyRay,
    weightedBorrowApyRay,
    fetchedAt: now,
  };
  cachedSnapshot = { at: now, snapshot };
  return snapshot;
}

// ─── Formatting helpers ─────────────────────────────────────────────────────

function formatUsd(amount8: bigint): string {
  // amount8 is in USD with 8 decimals.
  const dollars = Number(amount8) / Number(USD_UNIT);
  if (dollars >= 1e9) return `$${(dollars / 1e9).toFixed(2)}B`;
  if (dollars >= 1e6) return `$${(dollars / 1e6).toFixed(2)}M`;
  if (dollars >= 1e3) return `$${(dollars / 1e3).toFixed(2)}K`;
  return `$${dollars.toFixed(2)}`;
}

function formatRayApy(ray: bigint): string {
  // Convert a ray-encoded rate (1 + linearly-compounded interest) to APY %.
  // Aave returns the rate itself in ray (not 1 + r). So percent = ray / 1e25.
  const bps = Number((ray * 10_000n) / RAY);
  return `${(bps / 100).toFixed(2)}%`;
}

function formatBps(bps: bigint): string {
  return `${(Number(bps) / 100).toFixed(2)}%`;
}

function formatTimestamp(seconds: bigint): string {
  if (seconds === 0n) return "—";
  const d = new Date(Number(seconds) * 1000);
  const now = Date.now();
  const delta = (now - d.getTime()) / 1000;
  if (delta < 60) return `${Math.floor(delta)}s ago`;
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  return d.toISOString().slice(0, 10);
}

// ─── Parameter resolver ─────────────────────────────────────────────────────
// Maps a Claude-emitted Parameter (whose `source` is text like
// "PoolDataProvider.getATokenTotalSupply(asset)") to a computed value from
// the Aave V3 snapshot. The match key is the SOURCE string — it's far more
// deterministic than IDs/names which vary run-to-run.

type Resolver = (snap: AaveV3Snapshot) => Pick<EvaluatedValue, "value" | "formatted">;

const RESOLVERS: { match: RegExp; resolve: Resolver }[] = [
  // ─── TVL ─────────────────────────────────────────────────────────────────
  {
    match: /(getATokenTotalSupply|aToken\.totalSupply|total.*aToken|totalSupplied|reserve.*total.*value.*locked|\btvl\b)/i,
    resolve: (s) => ({
      value: s.tvlUsd.toString(),
      formatted: formatUsd(s.tvlUsd),
    }),
  },
  // ─── Total variable borrows ─────────────────────────────────────────────
  {
    match: /(getTotalDebt|totalVariableDebt|totalBorrows|variable.*borrows|total.*debt)/i,
    resolve: (s) => ({
      value: s.totalVariableDebtUsd.toString(),
      formatted: formatUsd(s.totalVariableDebtUsd),
    }),
  },
  // ─── Utilization ────────────────────────────────────────────────────────
  {
    match: /(utilization|utilisation|\busage\b)/i,
    resolve: (s) => ({
      value: Number(s.utilizationBps) / 100,
      formatted: `${(Number(s.utilizationBps) / 100).toFixed(2)}%`,
    }),
  },
  // ─── Supply APY ─────────────────────────────────────────────────────────
  {
    match: /(currentLiquidityRate|supply.*apy|supply.*rate|liquidity.*rate)/i,
    resolve: (s) => ({
      value: formatRayApy(s.weightedSupplyApyRay),
      formatted: formatRayApy(s.weightedSupplyApyRay),
    }),
  },
  // ─── Variable borrow APY ────────────────────────────────────────────────
  {
    match: /(currentVariableBorrowRate|variable.*borrow.*apy|variable.*borrow.*rate|borrow.*apy)/i,
    resolve: (s) => ({
      value: formatRayApy(s.weightedBorrowApyRay),
      formatted: formatRayApy(s.weightedBorrowApyRay),
    }),
  },
  // ─── Reserve deficit / bad debt ─────────────────────────────────────────
  {
    match: /(getReserveDeficit|reserve.*deficit|bad.*debt|unbacked)/i,
    resolve: (s) => {
      // Treat aggregate unbacked across reserves as a proxy for deficit when
      // the dedicated PoolConfigurator deficit getter is not in our minimal ABI.
      let unbackedUsd = 0n;
      for (const r of s.reserves) {
        const unit = 10n ** r.decimals;
        unbackedUsd += (r.unbacked * r.priceUsd) / unit;
      }
      return {
        value: unbackedUsd.toString(),
        formatted: formatUsd(unbackedUsd),
      };
    },
  },
  // ─── Accrued to treasury ────────────────────────────────────────────────
  {
    match: /(accruedToTreasury|treasury)/i,
    resolve: (s) => {
      let accruedUsd = 0n;
      for (const r of s.reserves) {
        const unit = 10n ** r.decimals;
        accruedUsd += (r.accruedToTreasuryScaled * r.priceUsd) / unit;
      }
      return {
        value: accruedUsd.toString(),
        formatted: formatUsd(accruedUsd),
      };
    },
  },
  // ─── Reserve factor (TVL-weighted average) ──────────────────────────────
  {
    match: /(reserve.*factor)/i,
    resolve: (s) => {
      let num = 0n;
      for (const r of s.reserves) num += r.reserveFactorBps * r.totalATokenUsd;
      const avg = s.tvlUsd > 0n ? num / s.tvlUsd : 0n;
      return { value: Number(avg) / 100, formatted: formatBps(avg) };
    },
  },
  // ─── LTV per reserve (TVL-weighted average) ─────────────────────────────
  {
    match: /(loan.?to.?value|\bltv\b)/i,
    resolve: (s) => {
      let num = 0n;
      for (const r of s.reserves) num += r.ltvBps * r.totalATokenUsd;
      const avg = s.tvlUsd > 0n ? num / s.tvlUsd : 0n;
      return { value: Number(avg) / 100, formatted: formatBps(avg) };
    },
  },
  // ─── Liquidation threshold (TVL-weighted) ───────────────────────────────
  {
    match: /(liquidation.*threshold)/i,
    resolve: (s) => {
      let num = 0n;
      for (const r of s.reserves)
        num += r.liquidationThresholdBps * r.totalATokenUsd;
      const avg = s.tvlUsd > 0n ? num / s.tvlUsd : 0n;
      return { value: Number(avg) / 100, formatted: formatBps(avg) };
    },
  },
  // ─── Liquidation bonus (TVL-weighted) ───────────────────────────────────
  {
    match: /(liquidation.*bonus)/i,
    resolve: (s) => {
      let num = 0n;
      for (const r of s.reserves)
        num += r.liquidationBonusBps * r.totalATokenUsd;
      const avg = s.tvlUsd > 0n ? num / s.tvlUsd : 0n;
      // Aave V3 stores liq bonus as e.g. 10500 (= 5% bonus over par). Show that delta.
      const bonusOverPar = avg > 10_000n ? avg - 10_000n : 0n;
      return {
        value: Number(bonusOverPar) / 100,
        formatted: formatBps(bonusOverPar),
      };
    },
  },
  // ─── Liquidation protocol fee (TVL-weighted) ────────────────────────────
  {
    match: /(liquidationProtocolFee|liquidation.*protocol.*fee)/i,
    resolve: (s) => {
      let num = 0n;
      for (const r of s.reserves)
        num += r.liquidationProtocolFeeBps * r.totalATokenUsd;
      const avg = s.tvlUsd > 0n ? num / s.tvlUsd : 0n;
      return { value: Number(avg) / 100, formatted: formatBps(avg) };
    },
  },
  // ─── Supply cap utilization (TVL-weighted) ──────────────────────────────
  {
    match: /(supply.*cap.*utilization)/i,
    resolve: (s) => {
      let totalCap = 0n;
      for (const r of s.reserves) totalCap += r.supplyCapUsd;
      const util = totalCap > 0n ? (s.tvlUsd * 10_000n) / totalCap : 0n;
      return { value: Number(util) / 100, formatted: formatBps(util) };
    },
  },
  // ─── Borrow cap utilization (TVL-weighted) ──────────────────────────────
  {
    match: /(borrow.*cap.*utilization)/i,
    resolve: (s) => {
      let totalCap = 0n;
      for (const r of s.reserves) totalCap += r.borrowCapUsd;
      const util =
        totalCap > 0n ? (s.totalVariableDebtUsd * 10_000n) / totalCap : 0n;
      return { value: Number(util) / 100, formatted: formatBps(util) };
    },
  },
  // ─── Asset oracle price (show WETH as representative if present, else first) ─
  {
    match: /(getAssetPrice|asset.*oracle.*price|oracle.*price)/i,
    resolve: (s) => {
      const weth =
        s.reserves.find((r) => r.symbol.toUpperCase() === "WETH") ??
        s.reserves[0];
      if (!weth) return { value: null, formatted: "—" };
      const dollars = Number(weth.priceUsd) / Number(USD_UNIT);
      return {
        value: weth.priceUsd.toString(),
        formatted: `$${dollars.toLocaleString(undefined, { maximumFractionDigits: 2 })} (${weth.symbol})`,
      };
    },
  },
  // ─── Chainlink feed last update (most-recent across reserves) ───────────
  {
    match: /(lastUpdateTimestamp|chainlink.*feed.*last.*update|feed.*timestamp|updatedAt)/i,
    resolve: (s) => {
      let latest = 0n;
      for (const r of s.reserves) {
        if (r.lastUpdateTimestamp > latest) latest = r.lastUpdateTimestamp;
      }
      return { value: latest.toString(), formatted: formatTimestamp(latest) };
    },
  },
  // ─── Virtual underlying balance (per-reserve aTokenTotalSupply already covered by TVL) ─
  // We surface a per-reserve breakdown by leaving this unmatched; the
  // fallback message tells the user it would render in a per-reserve table.
];

export function resolveLendingParam(
  param: Parameter,
  snap: AaveV3Snapshot
): EvaluatedValue | undefined {
  for (const r of RESOLVERS) {
    if (r.match.test(param.source) || r.match.test(param.name) || r.match.test(param.id)) {
      const { value, formatted } = r.resolve(snap);
      return { paramId: param.id, value, formatted, source: "rpc_call" };
    }
  }
  return undefined;
}
