// Generic Etherscan ABI fetcher — works for any verified contract on any
// Etherscan-supported chain. Falls back gracefully when no API key is set or
// when the contract isn't verified.
//
// Etherscan moved to a unified v2 API with a single key across all chains:
//   https://docs.etherscan.io/etherscan-v2/getting-started

const ETHERSCAN_V2 = "https://api.etherscan.io/v2/api";

type AbiResponse = {
  status: string; // "1" on success, "0" on error
  message: string;
  result: string; // JSON-encoded ABI string on success, error description on failure
};

// In-memory cache so repeated /values polls don't hammer Etherscan.
declare global {
  // eslint-disable-next-line no-var
  var __etherscanAbiCache: Map<string, AbiCacheEntry> | undefined;
}
type AbiCacheEntry =
  | { at: number; ok: true; abi: unknown[] }
  | { at: number; ok: false; reason: string };

const cache = (globalThis.__etherscanAbiCache ??= new Map<string, AbiCacheEntry>());
const TTL_MS = 24 * 60 * 60 * 1000; // ABIs don't change for verified contracts

export type FetchAbiResult =
  | { ok: true; abi: unknown[] }
  | {
      ok: false;
      reason:
        | "no_api_key"
        | "not_verified"
        | "rate_limited"
        | "request_failed"
        | "invalid_response";
      detail?: string;
    };

/**
 * Fetch the verified-source ABI for `address` on `chainId` from Etherscan.
 *
 * Requires `ETHERSCAN_API_KEY` in the environment. Without it, every call
 * returns `{ ok: false, reason: "no_api_key" }` and the caller falls back
 * to whatever bundled / uploaded ABI it has.
 *
 * Cached in-process for 24h per (chainId, address) pair.
 */
export async function fetchAbi(
  chainId: number,
  address: string
): Promise<FetchAbiResult> {
  const key = `${chainId}:${address.toLowerCase()}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < TTL_MS) {
    return cached.ok
      ? { ok: true, abi: cached.abi }
      : { ok: false, reason: "not_verified", detail: cached.reason };
  }

  const apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      reason: "no_api_key",
      detail:
        "Set ETHERSCAN_API_KEY (free from etherscan.io) to fetch ABIs for verified contracts automatically.",
    };
  }

  const url = new URL(ETHERSCAN_V2);
  url.searchParams.set("chainid", String(chainId));
  url.searchParams.set("module", "contract");
  url.searchParams.set("action", "getabi");
  url.searchParams.set("address", address);
  url.searchParams.set("apikey", apiKey);

  let res: Response;
  try {
    res = await fetch(url.toString(), { cache: "no-store" });
  } catch (err) {
    return { ok: false, reason: "request_failed", detail: (err as Error).message };
  }
  if (!res.ok) {
    return { ok: false, reason: "request_failed", detail: `HTTP ${res.status}` };
  }
  const json = (await res.json()) as AbiResponse;
  if (json.status !== "1") {
    const lower = (json.result ?? "").toLowerCase();
    if (lower.includes("rate limit") || lower.includes("max calls per sec")) {
      return { ok: false, reason: "rate_limited", detail: json.result };
    }
    // Most commonly: "Contract source code not verified".
    cache.set(key, { at: Date.now(), ok: false, reason: json.result ?? json.message });
    return {
      ok: false,
      reason: "not_verified",
      detail: json.result ?? json.message,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json.result);
  } catch (err) {
    return {
      ok: false,
      reason: "invalid_response",
      detail: `ABI JSON parse failed: ${(err as Error).message}`,
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      reason: "invalid_response",
      detail: "ABI response was not a JSON array",
    };
  }

  cache.set(key, { at: Date.now(), ok: true, abi: parsed });
  return { ok: true, abi: parsed };
}

export function isEtherscanConfigured(): boolean {
  return !!process.env.ETHERSCAN_API_KEY;
}
