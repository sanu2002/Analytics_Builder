// Generic DefiLlama client — works for any protocol DefiLlama tracks
// (~3000+ as of writing). No API key required, public endpoints.
//
// Two-step flow:
//   1. resolveProtocolSlug(name) — turn the user-typed protocol name into a
//      DefiLlama slug (e.g. "Aave V3" -> "aave-v3", "Uniswap V3" -> "uniswap-v3").
//   2. fetchProtocolTimeSeries(slug) — pull TVL/borrows history.
//
// Both calls cached in-process to absorb dashboard re-mounts.

export type TimeSeriesPoint = { date: number; value: number };

export type ProtocolListEntry = {
  slug: string;
  name: string;
  symbol?: string;
  category?: string;
  tvl?: number;
  chains?: string[];
};

export type ProtocolTimeSeries = {
  slug: string;
  name: string;
  category?: string;
  chain?: string;
  tvlUsd: TimeSeriesPoint[];
  borrowsUsd: TimeSeriesPoint[];
  fetchedAt: number;
};

declare global {
  // eslint-disable-next-line no-var
  var __defillamaSlugCache: { at: number; list: ProtocolListEntry[] } | undefined;
  // eslint-disable-next-line no-var
  var __defillamaProtoCache: Map<string, { at: number; data: ProtocolTimeSeries }> | undefined;
}

const SLUG_TTL_MS = 60 * 60 * 1000;
const PROTO_TTL_MS = 5 * 60 * 1000;

const slugCache = (() => globalThis.__defillamaSlugCache)();
const protoCache = (globalThis.__defillamaProtoCache ??= new Map());

let slugListing: { at: number; list: ProtocolListEntry[] } | undefined = slugCache;

async function fetchProtocolList(): Promise<ProtocolListEntry[]> {
  if (slugListing && Date.now() - slugListing.at < SLUG_TTL_MS) {
    return slugListing.list;
  }
  const res = await fetch("https://api.llama.fi/protocols", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`DefiLlama /protocols → HTTP ${res.status}`);
  }
  const json = (await res.json()) as Array<{
    slug: string;
    name: string;
    symbol?: string;
    category?: string;
    tvl?: number;
    chains?: string[];
  }>;
  const list: ProtocolListEntry[] = json.map((p) => ({
    slug: p.slug,
    name: p.name,
    symbol: p.symbol,
    category: p.category,
    tvl: p.tvl,
    chains: p.chains,
  }));
  slugListing = { at: Date.now(), list };
  globalThis.__defillamaSlugCache = slugListing;
  return list;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Map a free-text protocol name (whatever the user typed in /submit) to a
 * DefiLlama slug. Tries exact slug, exact name, normalized name, then
 * substring match in that order.
 */
export async function resolveProtocolSlug(
  name: string
): Promise<{ ok: true; entry: ProtocolListEntry } | { ok: false; reason: string }> {
  const list = await fetchProtocolList();
  const target = normalize(name);

  // 1. Exact slug match.
  const bySlug = list.find((p) => p.slug === name.toLowerCase());
  if (bySlug) return { ok: true, entry: bySlug };

  // 2. Exact normalized name.
  const byName = list.find((p) => normalize(p.name) === target);
  if (byName) return { ok: true, entry: byName };

  // 3. Normalized slug (e.g., "aave v3" -> "aave-v3").
  const slugified = target.replace(/\s+/g, "-");
  const bySlugified = list.find((p) => p.slug === slugified);
  if (bySlugified) return { ok: true, entry: bySlugified };

  // 4. Substring — pick the largest-TVL match to break ties.
  const candidates = list
    .filter((p) => normalize(p.name).includes(target) || p.slug.includes(slugified))
    .sort((a, b) => (b.tvl ?? 0) - (a.tvl ?? 0));
  if (candidates.length > 0) return { ok: true, entry: candidates[0] };

  return {
    ok: false,
    reason: `'${name}' not found in DefiLlama's protocol list (~${list.length} protocols). Spelling may differ; check defillama.com for the exact name.`,
  };
}

type LlamaProtocolResponse = {
  name: string;
  category?: string;
  chains?: string[];
  tvl?: { date: number; totalLiquidityUSD: number }[];
  chainTvls?: Record<
    string,
    { tvl?: { date: number; totalLiquidityUSD: number }[] }
  >;
};

/**
 * Pull a protocol's TVL + borrows time-series. Prefers Ethereum-chain
 * series when present; falls back to the protocol-wide aggregate.
 */
export async function fetchProtocolTimeSeries(
  slug: string,
  preferredChain = "Ethereum"
): Promise<ProtocolTimeSeries> {
  const hit = protoCache.get(slug);
  if (hit && Date.now() - hit.at < PROTO_TTL_MS) return hit.data;

  const res = await fetch(`https://api.llama.fi/protocol/${slug}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`DefiLlama /protocol/${slug} → HTTP ${res.status}`);
  }
  const proto = (await res.json()) as LlamaProtocolResponse;

  const chainTvls = proto.chainTvls ?? {};
  const tvlChain = chainTvls[preferredChain];
  const borrowChain = chainTvls[`${preferredChain}-borrowed`];

  const tvlSeries = (tvlChain?.tvl ?? proto.tvl ?? []).map((p) => ({
    date: p.date,
    value: p.totalLiquidityUSD,
  }));
  const borrowSeries = (borrowChain?.tvl ?? []).map((p) => ({
    date: p.date,
    value: p.totalLiquidityUSD,
  }));

  const data: ProtocolTimeSeries = {
    slug,
    name: proto.name,
    category: proto.category,
    chain: preferredChain,
    tvlUsd: tvlSeries,
    borrowsUsd: borrowSeries,
    fetchedAt: Date.now(),
  };
  protoCache.set(slug, { at: Date.now(), data });
  return data;
}

export function lastNDays(
  series: TimeSeriesPoint[],
  days: number
): TimeSeriesPoint[] {
  if (series.length === 0) return [];
  const cutoff = series[series.length - 1].date - days * 86_400;
  return series.filter((p) => p.date >= cutoff);
}
