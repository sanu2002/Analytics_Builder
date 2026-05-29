// Top-level value evaluator. Protocol-agnostic: every parameter goes through
// the generic AST-based evaluator (parse source → resolve contract + ABI →
// resolve args via enumeration heuristics → multicall → aggregate).
//
// There is no protocol-specific dispatch in this file. Optional per-protocol
// adapters can live under web/src/lib/known-protocols/<name>/ and be wired
// into the API routes as opt-in overlays — they are not the foundation.

import type { Parameter } from "./claude-pipeline";
import {
  buildEvaluationContext,
  evaluateGeneric,
} from "./generic-evaluator";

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

export type EvaluateResult = {
  values: EvaluatedValue[];
  // Diagnostic notes the UI surfaces in the data-source banner — e.g.
  // "Pool: ABI not_verified" so the user knows why a tile is dashed.
  notes: string[];
};

export async function evaluateParameters(
  params: Parameter[],
  contracts: ContractEntry[]
): Promise<EvaluateResult> {
  const ctx = await buildEvaluationContext(contracts);
  const values = await Promise.all(params.map((p) => evaluateGeneric(p, ctx)));
  return { values, notes: ctx.notes };
}
