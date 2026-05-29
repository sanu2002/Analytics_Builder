// Parse a Claude-emitted `source` string into a structured CallSite that the
// generic evaluator can execute. The input is free-form natural-language-ish
// text grounded in Solidity syntax, e.g.:
//
//   "Pool.getReservesList()"
//   "PoolDataProvider.getReserveData(asset).liquidityIndex"
//   "Pool.getReserveData(asset).totalAToken at 0x87870Bca..."
//   "IERC20(aToken).totalSupply()"
//   "AaveOracle.getAssetPrice(asset)"
//   "Vault.totalAssets()"
//   "Strategy.getPosition(user).healthFactor"
//   "ChainID metadata"
//   "eth_getBalance"
//
// The parser is intentionally lenient — anything it can't structure is returned
// as `null`, and the caller falls back to coarser pattern-matching.

export type SourceArg =
  | { kind: "literal"; value: string; type: "address" | "uint" | "bool" }
  | { kind: "abstract"; name: string };

export type CallSite = {
  /** The contract identifier as written in the source string (e.g. "Pool", "PoolDataProvider"). */
  contractName: string;
  /** If the source casts an address (e.g. `IERC20(aToken)`), the cast interface name. */
  cast?: string;
  /** If the source casts, the address-of-cast expression — either a literal or abstract. */
  castArg?: SourceArg;
  /** The function being called. */
  functionName: string;
  /** Parsed arguments to the function. */
  args: SourceArg[];
  /** Tuple-field or array path after the call (e.g. ['liquidityIndex'] for `.liquidityIndex`). */
  path: string[];
  /** Trailing literal address (e.g. `… at 0xABC…`) used to disambiguate which contract instance. */
  atAddress?: string;
};

const ADDRESS_LITERAL = /^0x[a-fA-F0-9]{40}$/;
const UINT_LITERAL = /^\d+(_\d+)*$/;

function classifyArg(token: string): SourceArg {
  const trimmed = token.trim();
  if (ADDRESS_LITERAL.test(trimmed)) {
    return { kind: "literal", value: trimmed.toLowerCase(), type: "address" };
  }
  if (UINT_LITERAL.test(trimmed)) {
    return { kind: "literal", value: trimmed.replace(/_/g, ""), type: "uint" };
  }
  if (trimmed === "true" || trimmed === "false") {
    return { kind: "literal", value: trimmed, type: "bool" };
  }
  // Strip leading underscores, common in Solidity arg conventions.
  return { kind: "abstract", name: trimmed.replace(/^_+/, "") };
}

function splitArgs(inside: string): string[] {
  // Comma-split that respects parens. Most argument lists are simple but
  // protect against nested calls just in case.
  const out: string[] = [];
  let depth = 0;
  let buf = "";
  for (const ch of inside) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      if (buf.trim()) out.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/**
 * Parse `source` into a CallSite. Returns null on anything the parser doesn't
 * recognize — the caller should fall back to coarser matching.
 */
export function parseSource(source: string): CallSite | null {
  let s = source.trim();
  // Strip a trailing "at 0x..." hint and remember it.
  let atAddress: string | undefined;
  const atMatch = s.match(/\bat\s+(0x[a-fA-F0-9]{40})\b/);
  if (atMatch) {
    atAddress = atMatch[1].toLowerCase();
    s = s.slice(0, atMatch.index).trim();
  }

  // Match: ContractOrCastExpr "." functionName "(" args ")" optionalPath
  // ContractOrCastExpr is either a bare identifier ("Pool") or a cast
  // expression like "IERC20(0xabc...)" / "IERC20(aToken)".

  // Try cast form first.
  let m = s.match(
    /^([A-Za-z_][A-Za-z0-9_]*)\(\s*([^()]+?)\s*\)\.([A-Za-z_][A-Za-z0-9_]*)\(([^()]*)\)(.*)$/
  );
  if (m) {
    const [, cast, castInside, functionName, argsInside, rest] = m;
    return {
      contractName: cast,
      cast,
      castArg: classifyArg(castInside),
      functionName,
      args: splitArgs(argsInside).map(classifyArg),
      path: parsePath(rest),
      atAddress,
    };
  }

  // Bare form: ContractName.functionName(args)optionalPath
  m = s.match(
    /^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\(([^()]*)\)(.*)$/
  );
  if (m) {
    const [, contractName, functionName, argsInside, rest] = m;
    return {
      contractName,
      functionName,
      args: splitArgs(argsInside).map(classifyArg),
      path: parsePath(rest),
      atAddress,
    };
  }

  // Bare zero-arg without parens: "Vault.totalAssets" — rare but be permissive.
  m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)(.*)$/);
  if (m) {
    const [, contractName, functionName, rest] = m;
    return {
      contractName,
      functionName,
      args: [],
      path: parsePath(rest),
      atAddress,
    };
  }

  return null;
}

function parsePath(rest: string): string[] {
  if (!rest) return [];
  const out: string[] = [];
  // Match ".identifier" segments. Stop at non-identifier characters.
  const re = /\.([A-Za-z_][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest)) !== null) {
    out.push(m[1]);
  }
  return out;
}

// ─── Convenience predicates ─────────────────────────────────────────────────

export function hasUnresolvableArg(call: CallSite): boolean {
  return call.args.some(
    (a) => a.kind === "abstract" && /^(user|owner|account|holder|borrower|lender)$/i.test(a.name)
  );
}

export function isZeroArg(call: CallSite): boolean {
  return call.args.length === 0;
}

export function allArgsLiteral(call: CallSite): boolean {
  return call.args.every((a) => a.kind === "literal");
}
