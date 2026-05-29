// Given a parsed CallSite with abstract args (e.g. `asset`, `market`, `pool`),
// search the user's contract ABIs for an enumeration getter that returns the
// set of candidate values. The classic example: `asset` in Aave V3 lending
// parameters is enumerated by `Pool.getReservesList() returns address[]`.
//
// This is intentionally heuristic — Claude's source strings don't say "this
// arg comes from getReservesList". We pattern-match on common conventions
// across DeFi:
//
//   • asset / reserve / underlying / token  →  *List / *Tokens / get*s
//   • market / cToken / pair                →  allMarkets / getPools / pairs
//   • pool / vault / strategy               →  allPools / vaults / strategies
//
// Returned values are always `string[]` of addresses; downstream the
// evaluator builds one multicall per (function × enumerated address).

import { ethers } from "ethers";
import type { SourceArg } from "./source-parser";

export type ContractWithAbi = {
  name: string;
  chainId: number;
  address: string;
  abi: unknown[];
};

export type EnumerationResult =
  | { ok: true; values: string[]; via: { contract: string; fn: string } }
  | { ok: false; reason: string };

// Map of arg names → list of candidate enumeration function names. Lowercased.
// First match wins.
const ENUM_HEURISTICS: Record<string, string[]> = {
  asset: [
    "getreserveslist",
    "getallreservestokens",
    "getreservesdata",
    "getreserves",
  ],
  reserve: ["getreserveslist", "getreserves"],
  underlying: ["getreserveslist", "getallreservestokens"],
  token: ["getreserveslist", "getallreservestokens", "tokens", "alltokens"],
  market: ["allmarkets", "getmarkets", "getallmarkets"],
  ctoken: ["allmarkets", "getmarkets"],
  pair: ["allpairs", "getpairs"],
  pool: ["allpools", "getpools", "getallpools"],
  vault: ["allvaults", "getvaults", "getallvaults"],
  strategy: ["allstrategies", "getstrategies"],
};

function abiFunctionLookup(
  abi: unknown[],
  fnName: string
): { name: string; inputs: { type: string }[]; outputs: { type: string }[] } | undefined {
  const lower = fnName.toLowerCase();
  for (const item of abi) {
    if (typeof item !== "object" || item === null) continue;
    const f = item as {
      type?: string;
      name?: string;
      inputs?: { type: string; name?: string }[];
      outputs?: { type: string; name?: string }[];
    };
    if (f.type !== "function" || !f.name) continue;
    if (f.name.toLowerCase() !== lower) continue;
    return {
      name: f.name,
      inputs: f.inputs ?? [],
      outputs: f.outputs ?? [],
    };
  }
  return undefined;
}

function returnsAddressArray(
  outputs: { type: string }[]
): { kind: "address-array" } | { kind: "tuple-array"; index: number } | null {
  if (outputs.length !== 1) return null;
  const t = outputs[0].type;
  if (t === "address[]") return { kind: "address-array" };
  // tuple[]: assume the first field is the address (e.g. Aave's
  // `getAllReservesTokens() returns (TokenData[])` where TokenData =
  // (string symbol, address tokenAddress) — symbol is field 0, address field 1).
  // We'll handle that with a small post-decode hint, but generically
  // accept any tuple[].
  if (/^tuple(\[\])?$/.test(t) || /\)\[\]$/.test(t)) {
    return { kind: "tuple-array", index: -1 }; // index resolved at decode time
  }
  return null;
}

/**
 * Try to enumerate values for the given abstract arg by scanning every
 * contract's ABI for a matching enumeration getter and invoking it.
 *
 * `contracts` should already have ABIs attached (either user-uploaded,
 * Etherscan-fetched, or bundled).
 */
export async function enumerateAbstractArg(
  argName: string,
  contracts: ContractWithAbi[],
  provider: ethers.Provider
): Promise<EnumerationResult> {
  const lower = argName.toLowerCase();
  const candidates = ENUM_HEURISTICS[lower];
  if (!candidates) {
    return {
      ok: false,
      reason: `no enumeration heuristic for arg '${argName}'`,
    };
  }

  for (const contract of contracts) {
    if (contract.abi.length === 0) continue;
    for (const candidate of candidates) {
      const fn = abiFunctionLookup(contract.abi, candidate);
      if (!fn) continue;
      if (fn.inputs.length !== 0) continue; // enumeration getters take no args
      const returnShape = returnsAddressArray(fn.outputs);
      if (!returnShape) continue;

      // Found a candidate. Call it.
      try {
        const c = new ethers.Contract(
          contract.address,
          contract.abi as ethers.InterfaceAbi,
          provider
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const raw = await (c as any)[fn.name]();
        const addrs = decodeAddressList(raw, returnShape);
        if (addrs.length === 0) {
          // Function returned an empty list — try the next candidate.
          continue;
        }
        return {
          ok: true,
          values: addrs,
          via: { contract: contract.name, fn: fn.name },
        };
      } catch {
        // Try the next candidate.
        continue;
      }
    }
  }

  return {
    ok: false,
    reason: `no enumeration getter found for '${argName}' on any contract`,
  };
}

function decodeAddressList(
  raw: unknown,
  shape: { kind: "address-array" } | { kind: "tuple-array"; index: number }
): string[] {
  if (!Array.isArray(raw)) return [];
  if (shape.kind === "address-array") {
    return raw
      .map((r) => (typeof r === "string" ? r : null))
      .filter((r): r is string => r !== null && /^0x[a-fA-F0-9]{40}$/.test(r));
  }
  // tuple[] — inspect first row to find the address field.
  if (raw.length === 0) return [];
  const first = raw[0] as unknown[];
  if (!Array.isArray(first)) return [];
  let addressIndex = -1;
  for (let i = 0; i < first.length; i++) {
    if (typeof first[i] === "string" && /^0x[a-fA-F0-9]{40}$/.test(first[i] as string)) {
      addressIndex = i;
      break;
    }
  }
  if (addressIndex < 0) return [];
  const out: string[] = [];
  for (const row of raw) {
    if (!Array.isArray(row)) continue;
    const v = row[addressIndex];
    if (typeof v === "string") out.push(v);
  }
  return out;
}

export function isAbstractUserArg(arg: SourceArg): boolean {
  return (
    arg.kind === "abstract" &&
    /^(user|owner|account|holder|borrower|lender|recipient|sender)$/i.test(arg.name)
  );
}
