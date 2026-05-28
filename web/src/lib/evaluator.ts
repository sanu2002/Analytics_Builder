import { ethers } from "ethers";
import type { Parameter } from "./claude-pipeline";
import { rpcFor } from "./rpc";
import { chainName } from "./mock-job";
import { aaveRoleForAddress, knownAbiFor } from "./known-abis/aave-v3";
import { loadAaveV3Snapshot, resolveLendingParam, type AaveV3Snapshot } from "./lending-evaluator";

export type EvaluatedValue = {
  paramId: string;
  value: string | number | null;
  formatted: string;
  source: "rpc" | "rpc_call" | "metadata" | "unsupported";
  error?: string;
};

type ContractEntry = {
  name: string;
  chainId: number;
  address: string;
  abi: unknown[];
};

const ADDRESS_REGEX = /0x[a-fA-F0-9]{40}/;

function findContract(
  contracts: ContractEntry[],
  hint: string
): ContractEntry | undefined {
  // Try by name match first
  const byName = contracts.find((c) =>
    new RegExp(`\\b${c.name}\\b`).test(hint)
  );
  if (byName) return byName;
  // Try by address in the hint
  const addrMatch = hint.match(ADDRESS_REGEX);
  if (addrMatch) {
    return contracts.find(
      (c) => c.address.toLowerCase() === addrMatch[0].toLowerCase()
    );
  }
  return undefined;
}

function findFunctionInAbi(
  abi: unknown[],
  fnName: string
): { name: string; inputs: unknown[]; outputs: unknown[] } | undefined {
  for (const item of abi) {
    if (typeof item !== "object" || item === null) continue;
    const fn = item as { type?: string; name?: string; inputs?: unknown[]; outputs?: unknown[] };
    if (fn.type === "function" && fn.name === fnName) {
      return {
        name: fn.name,
        inputs: fn.inputs ?? [],
        outputs: fn.outputs ?? [],
      };
    }
  }
  return undefined;
}

function formatValue(value: unknown, unit: Parameter["unit"]): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "bigint") {
    if (unit === "USD") {
      const eth = Number(value) / 1e18;
      return `$${eth.toLocaleString(undefined, { maximumFractionDigits: 4 })}`;
    }
    return value.toString();
  }
  if (typeof value === "number") {
    if (unit === "%") return `${value.toFixed(2)}%`;
    if (unit === "x") return `${value.toFixed(2)}x`;
    return value.toLocaleString();
  }
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return `[${value.length} items]`;
  return String(value);
}

async function evaluateOne(
  param: Parameter,
  contracts: ContractEntry[],
  ctx: { aaveSnapshot?: AaveV3Snapshot; provider?: ethers.Provider }
): Promise<EvaluatedValue> {
  if (param.needs_indexing) {
    return {
      paramId: param.id,
      value: null,
      formatted: "needs indexer",
      source: "unsupported",
    };
  }

  // ─── Aave V3 lending fast-path ─────────────────────────────────────────
  // If the analysis is lending AND we recognise an Aave V3 canonical address,
  // resolve against the pre-loaded snapshot instead of going through the
  // narrow zero-arg-function evaluator (which can't handle parameters that
  // need an `asset` argument).
  if (ctx.aaveSnapshot) {
    const resolved = resolveLendingParam(param, ctx.aaveSnapshot);
    if (resolved) return resolved;
  }

  const contract = findContract(contracts, param.source);
  if (!contract) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: "no matching contract",
    };
  }

  const rpcUrl = rpcFor(contract.chainId);
  if (!rpcUrl) {
    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: `no public RPC for chain ${contract.chainId}`,
    };
  }

  // Reuse the shared provider when we have one — keeps the RPC connection warm.
  const provider = ctx.provider ?? new ethers.JsonRpcProvider(rpcUrl);

  // If the user uploaded a source-only bundle (no ABIs) but pointed at a
  // canonical address we recognise, use the bundled ABI.
  const known = knownAbiFor(contract.address);
  const effectiveAbi: unknown[] =
    contract.abi.length > 0
      ? contract.abi
      : known
        ? [...known]
        : [];

  try {
    // Pattern: chain ID metadata
    if (/chain\s*id|deployment\s*chain|chain\s*metadata/i.test(param.source)) {
      return {
        paramId: param.id,
        value: contract.chainId,
        formatted: `${chainName(contract.chainId)} (${contract.chainId})`,
        source: "metadata",
      };
    }

    // Pattern: ETH balance (eth_getBalance)
    if (/eth_getBalance|getBalance/i.test(param.source)) {
      const bal = await provider.getBalance(contract.address);
      return {
        paramId: param.id,
        value: bal.toString(),
        formatted: `${ethers.formatEther(bal)} ETH`,
        source: "rpc",
      };
    }

    // Pattern: bytecode hash
    if (/eth_getCode|bytecode|keccak/i.test(param.source)) {
      const code = await provider.getCode(contract.address);
      if (!code || code === "0x") {
        return {
          paramId: param.id,
          value: null,
          formatted: "no bytecode",
          source: "rpc",
        };
      }
      const hash = ethers.keccak256(code);
      return {
        paramId: param.id,
        value: hash,
        formatted: `${hash.slice(0, 10)}…${hash.slice(-6)}`,
        source: "rpc",
      };
    }

    // Pattern: ContractName.fnName() — function call with no args
    if (effectiveAbi.length > 0) {
      const fnMatch = param.source.match(/(\w+)\s*\(\s*\)/);
      if (fnMatch) {
        const fnName = fnMatch[1];
        const fn = findFunctionInAbi(effectiveAbi, fnName);
        if (fn && fn.inputs.length === 0) {
          const c = new ethers.Contract(
            contract.address,
            effectiveAbi as ethers.InterfaceAbi,
            provider
          );
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const result = await (c as any)[fnName]();
          return {
            paramId: param.id,
            value: typeof result === "bigint" ? result.toString() : String(result),
            formatted: formatValue(result, param.unit),
            source: "rpc_call",
          };
        }
      }
    }

    return {
      paramId: param.id,
      value: null,
      formatted: "—",
      source: "unsupported",
      error: "source pattern not recognized",
    };
  } catch (err) {
    return {
      paramId: param.id,
      value: null,
      formatted: "rpc error",
      source: "unsupported",
      error: (err as Error).message,
    };
  }
}

function detectAaveV3Mainnet(contracts: ContractEntry[]): boolean {
  return contracts.some(
    (c) => c.chainId === 1 && aaveRoleForAddress(c.address) !== undefined
  );
}

export async function evaluateParameters(
  params: Parameter[],
  contracts: ContractEntry[],
  opts: { archetype?: string } = {}
): Promise<EvaluatedValue[]> {
  const archetype = (opts.archetype ?? "").toLowerCase();
  const isLending = archetype.includes("lending");
  const isAaveV3 = detectAaveV3Mainnet(contracts);

  // Pre-load the Aave V3 snapshot once per /values request when we detect
  // the canonical mainnet deployment. resolveLendingParam looks the values
  // up locally — no further RPC during per-param evaluation.
  let aaveSnapshot: AaveV3Snapshot | undefined;
  let sharedProvider: ethers.Provider | undefined;
  if (isLending && isAaveV3) {
    const rpcUrl = rpcFor(1);
    if (rpcUrl) {
      sharedProvider = new ethers.JsonRpcProvider(rpcUrl);
      try {
        aaveSnapshot = await loadAaveV3Snapshot(sharedProvider);
      } catch (err) {
        // Leave snapshot undefined — every param will hit the fallback path
        // and surface the error individually rather than the request 500ing.
        // eslint-disable-next-line no-console
        console.warn("[evaluator] Aave V3 snapshot failed:", (err as Error).message);
      }
    }
  }

  const ctx = { aaveSnapshot, provider: sharedProvider };
  return Promise.all(params.map((p) => evaluateOne(p, contracts, ctx)));
}
