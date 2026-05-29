// Generic, protocol-agnostic evaluator. Given Claude's parameters + the
// user's contracts (with ABIs uploaded, fetched from Etherscan, or both),
// execute each parameter's `source` via:
//
//   1. Parse the source into a CallSite AST.
//   2. Resolve the target contract by name (or `at 0x...` hint).
//   3. Resolve the ABI:
//      a. User-uploaded ABI on the matched ContractEntry (preferred).
//      b. Etherscan ABI fetch if ETHERSCAN_API_KEY is configured.
//   4. Resolve abstract args via enumeration heuristics (asset/pool/market/...).
//   5. Execute via multicall3 (batched).
//   6. Aggregate per parameter intent (TVL = sum, average = weighted-mean,
//      per-entity = surface table).
//
// No protocol-specific code in this file. The only things hardcoded here
// are the conventions every EVM lending/AMM/perp protocol shares.

import { ethers } from "ethers";
import { multicall, type MulticallCall } from "./multicall";
import { fetchAbi } from "./external/etherscan";
import { enumerateAbstractArg, isAbstractUserArg, type ContractWithAbi } from "./arg-resolver";
import { parseSource, type CallSite, type SourceArg } from "./source-parser";
import { rpcFor } from "./rpc";
import type { Parameter } from "./claude-pipeline";
import type { EvaluatedValue } from "./evaluator";

type ContractEntry = {
  name: string;
  chainId: number;
  address: string;
  abi: unknown[];
};

const ADDRESS_LITERAL = /^0x[a-fA-F0-9]{40}$/;
const BASE_PROVIDER_CACHE = new Map<number, ethers.JsonRpcProvider>();

function providerFor(chainId: number): ethers.JsonRpcProvider | undefined {
  let p = BASE_PROVIDER_CACHE.get(chainId);
  if (p) return p;
  const url = rpcFor(chainId);
  if (!url) return undefined;
  p = new ethers.JsonRpcProvider(url);
  BASE_PROVIDER_CACHE.set(chainId, p);
  return p;
}

// ─── ABI enrichment ─────────────────────────────────────────────────────────

/**
 * For every contract that arrived with abi.length === 0, try to fetch its
 * ABI from Etherscan (or wherever else). Returns an enriched list — the
 * shape is preserved, just the `abi` field may have been filled in.
 *
 * Results are cached per-process by etherscan.ts; calling this on every
 * /values request is cheap.
 */
async function enrichAbis(contracts: ContractEntry[]): Promise<{
  enriched: ContractWithAbi[];
  notes: string[];
}> {
  const notes: string[] = [];
  const enriched: ContractWithAbi[] = [];
  for (const c of contracts) {
    if (c.abi.length > 0) {
      enriched.push({ ...c, abi: c.abi });
      continue;
    }
    const res = await fetchAbi(c.chainId, c.address);
    if (res.ok) {
      enriched.push({ ...c, abi: res.abi });
    } else {
      notes.push(
        `${c.name} (${c.address.slice(0, 8)}…): ABI ${res.reason}${res.detail ? ` — ${res.detail}` : ""}`
      );
      enriched.push({ ...c, abi: [] });
    }
  }
  return { enriched, notes };
}

// ─── Contract lookup ────────────────────────────────────────────────────────

function findContract(
  call: CallSite,
  contracts: ContractWithAbi[]
): ContractWithAbi | undefined {
  // Highest priority: explicit `at 0x...` address override.
  if (call.atAddress) {
    const m = contracts.find(
      (c) => c.address.toLowerCase() === call.atAddress
    );
    if (m) return m;
  }

  // Cast form: IERC20(addrLiteral).fn() — use the cast address if literal.
  if (call.cast && call.castArg && call.castArg.kind === "literal" && call.castArg.type === "address") {
    const addr = call.castArg.value;
    // We may not have a ContractEntry for this address (it's a runtime
    // discovery like an aToken). Synthesize one if not present — the caller
    // is responsible for ensuring the abi is available either by upload or
    // by having the cast interface registered. For now, prefer an entry
    // with the cast name (e.g. "IERC20") if one exists, else fall back
    // to a registered address match.
    const byAddr = contracts.find((c) => c.address.toLowerCase() === addr);
    if (byAddr) return byAddr;
    // Fall through to name-only match below.
  }

  // Name match. Prefer exact (case-insensitive), then substring.
  const lower = call.contractName.toLowerCase();
  const exact = contracts.find((c) => c.name.toLowerCase() === lower);
  if (exact) return exact;
  const sub = contracts.find(
    (c) => c.name.toLowerCase().includes(lower) || lower.includes(c.name.toLowerCase())
  );
  return sub;
}

// ─── Resolve concrete args from abstract ones ───────────────────────────────

type ConcreteArgList = unknown[];

async function resolveArgs(
  call: CallSite,
  contracts: ContractWithAbi[],
  provider: ethers.Provider
): Promise<
  | { ok: true; argSets: ConcreteArgList[]; enumeratedBy?: { name: string; values: string[]; via: { contract: string; fn: string } } }
  | { ok: false; reason: string }
> {
  // No args → single empty set.
  if (call.args.length === 0) return { ok: true, argSets: [[]] };

  // All literals → single concrete set.
  if (call.args.every((a) => a.kind === "literal")) {
    return { ok: true, argSets: [call.args.map(literalToValue)] };
  }

  // At least one abstract arg.
  // Refuse user-shaped args (they need indexer support to enumerate).
  const userArg = call.args.find(isAbstractUserArg);
  if (userArg && userArg.kind === "abstract") {
    return {
      ok: false,
      reason: `arg '${userArg.name}' needs per-user enumeration (indexer-only)`,
    };
  }

  // Find the abstract arg to enumerate.
  const abstractArg = call.args.find((a) => a.kind === "abstract");
  if (!abstractArg || abstractArg.kind !== "abstract") {
    return { ok: false, reason: "no enumerable arg found" };
  }

  const otherAbstract = call.args.filter(
    (a) => a !== abstractArg && a.kind === "abstract"
  );
  if (otherAbstract.length > 0) {
    return {
      ok: false,
      reason: `multiple abstract args not supported in this phase: ${otherAbstract
        .map((a) => (a.kind === "abstract" ? a.name : ""))
        .join(", ")}`,
    };
  }

  const enumeration = await enumerateAbstractArg(
    abstractArg.name,
    contracts,
    provider
  );
  if (!enumeration.ok) return { ok: false, reason: enumeration.reason };

  // Build one arg-set per enumerated value.
  const argSets: ConcreteArgList[] = enumeration.values.map((v) => {
    return call.args.map((a) => {
      if (a === abstractArg) return v;
      if (a.kind === "literal") return literalToValue(a);
      return v; // shouldn't reach here given the multiple-abstract guard above
    });
  });

  return {
    ok: true,
    argSets,
    enumeratedBy: {
      name: abstractArg.name,
      values: enumeration.values,
      via: enumeration.via,
    },
  };
}

function literalToValue(a: SourceArg & { kind: "literal" }): unknown {
  if (a.type === "uint") return BigInt(a.value);
  if (a.type === "bool") return a.value === "true";
  return a.value;
}

// ─── Multicall executor + ABI introspection ────────────────────────────────

function findFunction(
  abi: unknown[],
  fnName: string
): {
  name: string;
  inputs: { name?: string; type: string }[];
  outputs: { name?: string; type: string }[];
} | undefined {
  const lower = fnName.toLowerCase();
  for (const item of abi) {
    if (typeof item !== "object" || item === null) continue;
    const f = item as {
      type?: string;
      name?: string;
      inputs?: { name?: string; type: string }[];
      outputs?: { name?: string; type: string }[];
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

// Walk the return value down the parsed path (e.g. `.liquidityIndex` on a
// struct result). The decoded value is either a scalar (for single-output
// functions) or a Result for multi-output / tuple. We descend by named field
// when available, otherwise by index match against the output declaration.
function descend(
  value: unknown,
  outputs: { name?: string; type: string }[],
  path: string[]
): unknown {
  if (path.length === 0) return value;
  if (outputs.length === 0) return value;

  // If outputs has multiple top-level fields, value is a Result-like with
  // named accessors; ethers v6 returns these. If single output is a tuple,
  // value is the tuple.
  let current = value;
  let currentOutputs = outputs;
  for (const seg of path) {
    if (currentOutputs.length === 0) return current;
    // Try named lookup.
    const idx = currentOutputs.findIndex((o) => o.name === seg);
    if (idx < 0) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const next = (current as any)[idx] ?? (current as any)[seg];
    current = next;
    // We don't have nested tuple metadata here; subsequent path segments
    // will just try index/name on whatever `current` is.
    currentOutputs = [];
  }
  return current;
}

// ─── Aggregation per parameter intent ──────────────────────────────────────

type AggregationKind = "single" | "sum" | "weighted-avg" | "list";

function pickAggregation(param: Parameter, results: unknown[]): AggregationKind {
  if (results.length <= 1) return "single";
  // Heuristics from name + description.
  const text = `${param.name} ${param.description ?? ""}`.toLowerCase();
  if (/(total|aggregate|tvl|borrows?|locked|deposit(ed)?)/.test(text)) return "sum";
  if (/(average|avg|mean|weighted)/.test(text)) return "weighted-avg";
  if (/(per[-\s]?(reserve|asset|market|pool|vault)|each|by [a-z]+)/.test(text)) return "list";
  // Single-percent rates etc. that come from an enumeration are best shown
  // as the weighted average across reserves; default to that for % units,
  // and sum for USD/count.
  if (param.unit === "%") return "weighted-avg";
  if (param.unit === "USD" || param.unit === "count") return "sum";
  return "single";
}

function toBigIntSafe(v: unknown): bigint | null {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && /^-?\d+$/.test(v)) return BigInt(v);
  return null;
}

function formatBig(value: bigint, unit: Parameter["unit"]): string {
  if (unit === "USD") {
    // Heuristic: many DeFi protocols return USD in 1e8 (Aave oracle),
    // tokens in their own decimals, or 1e18 for ETH-denominated. Without
    // unit-decimal metadata we render the raw integer with B/M/K
    // suffixing assuming 1e18 wei-like scale; this is approximate but
    // honest. Future improvement: per-parameter `decimals` hint from
    // Claude or auto-detected from ABI output.
    const f = Number(value) / 1e18;
    if (Number.isFinite(f)) {
      if (f >= 1e9) return `$${(f / 1e9).toFixed(2)}B`;
      if (f >= 1e6) return `$${(f / 1e6).toFixed(2)}M`;
      if (f >= 1e3) return `$${(f / 1e3).toFixed(2)}K`;
      return `$${f.toFixed(2)}`;
    }
  }
  if (unit === "%") {
    // Aave-style ray (1e27) vs basis-points (1e4) — without metadata we
    // detect by magnitude.
    const n = Number(value);
    if (n > 1e24) return `${(n / 1e25).toFixed(2)}%`; // ray
    if (n > 1e3) return `${(n / 100).toFixed(2)}%`; // bps
    return `${n.toFixed(2)}%`;
  }
  return value.toString();
}

// ─── Main evaluation routine ────────────────────────────────────────────────

export type GenericEvaluationContext = {
  contracts: ContractEntry[];
  notes: string[]; // surfaced to UI for debugging missing ABIs etc.
};

export async function buildEvaluationContext(
  contracts: ContractEntry[]
): Promise<GenericEvaluationContext> {
  const { enriched, notes } = await enrichAbis(contracts);
  return { contracts: enriched, notes };
}

export async function evaluateGeneric(
  param: Parameter,
  ctx: GenericEvaluationContext
): Promise<EvaluatedValue> {
  if (param.needs_indexing) {
    return {
      paramId: param.id,
      value: null,
      formatted: "needs indexer",
      source: "unsupported",
    };
  }

  const call = parseSource(param.source);
  if (!call) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: `couldn't parse source: '${param.source}'`,
    };
  }

  const contract = findContract(call, ctx.contracts);
  if (!contract) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: `no contract named '${call.contractName}' in submission`,
    };
  }

  if (contract.abi.length === 0) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: `${contract.name} has no ABI (upload built artifacts or set ETHERSCAN_API_KEY)`,
    };
  }

  const fn = findFunction(contract.abi, call.functionName);
  if (!fn) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: `${contract.name} ABI has no function '${call.functionName}'`,
    };
  }

  const provider = providerFor(contract.chainId);
  if (!provider) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: `no public RPC for chain ${contract.chainId}`,
    };
  }

  // Resolve arguments.
  const argRes = await resolveArgs(call, ctx.contracts, provider);
  if (!argRes.ok) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: argRes.reason,
    };
  }

  // Build multicall — one call per arg-set.
  const iface = new ethers.Interface(contract.abi as ethers.InterfaceAbi);
  const calls: MulticallCall[] = argRes.argSets.map((argSet) => ({
    target: contract.address,
    iface,
    fn: fn.name,
    args: argSet,
  }));

  let results: { success: boolean; value?: unknown }[];
  try {
    const raw = await multicall(provider, calls);
    results = raw.map((r) => (r.success ? { success: true, value: r.value } : { success: false }));
  } catch (err) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: `multicall failed: ${(err as Error).message}`,
    };
  }

  const usableValues = results
    .filter((r) => r.success)
    .map((r) => descend(r.value, fn.outputs, call.path));

  if (usableValues.length === 0) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: "all calls reverted",
    };
  }

  // Aggregate.
  const kind = pickAggregation(param, usableValues);
  if (kind === "single") {
    const v = usableValues[0];
    const big = toBigIntSafe(v);
    if (big !== null) {
      return {
        paramId: param.id,
        value: big.toString(),
        formatted: formatBig(big, param.unit),
        source: "rpc_call",
      };
    }
    return {
      paramId: param.id,
      value: typeof v === "string" ? v : v == null ? null : String(v),
      formatted: v == null ? "—" : String(v),
      source: "rpc_call",
    };
  }

  if (kind === "sum") {
    let sum = 0n;
    let n = 0;
    for (const v of usableValues) {
      const b = toBigIntSafe(v);
      if (b !== null) {
        sum += b;
        n++;
      }
    }
    if (n === 0) {
      return {
        paramId: param.id,
        value: null,
        formatted: "—",
        source: "unsupported",
        error: "no numeric results to sum",
      };
    }
    return {
      paramId: param.id,
      value: sum.toString(),
      formatted: formatBig(sum, param.unit),
      source: "rpc_call",
    };
  }

  if (kind === "weighted-avg") {
    // Equal-weight average if we have no weighting context.
    let total = 0n;
    let count = 0n;
    for (const v of usableValues) {
      const b = toBigIntSafe(v);
      if (b !== null) {
        total += b;
        count += 1n;
      }
    }
    if (count === 0n) {
      return {
        paramId: param.id,
        value: null,
        formatted: "—",
        source: "unsupported",
        error: "no numeric results to average",
      };
    }
    const avg = total / count;
    return {
      paramId: param.id,
      value: avg.toString(),
      formatted: formatBig(avg, param.unit),
      source: "rpc_call",
    };
  }

  // kind === "list" — collapse to a "first N + …" string for the tile, the
  // full list can be expanded in a follow-up table panel.
  const head = usableValues.slice(0, 3).map((v) => {
    const b = toBigIntSafe(v);
    return b !== null ? formatBig(b, param.unit) : String(v);
  });
  return {
    paramId: param.id,
    value: JSON.stringify(usableValues.map((v) => (typeof v === "bigint" ? v.toString() : v))),
    formatted: `${head.join(", ")}${usableValues.length > 3 ? ` … +${usableValues.length - 3}` : ""}`,
    source: "rpc_call",
  };
}
