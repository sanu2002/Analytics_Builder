import Anthropic from "@anthropic-ai/sdk";
import JSZip from "jszip";
import {
  computeCacheKey,
  getCachedAnalysis,
  setCachedAnalysis,
} from "./analysis-cache";

export type RiskSurface =
  | "solvency"
  | "liquidity"
  | "oracle"
  | "market"
  | "smart_contract"
  | "governance";

export type Parameter = {
  id: string;
  name: string;
  surface: RiskSurface;
  description: string;
  source: string;
  cadence: "real-time" | "per-block" | "per-N-minutes" | "event-driven";
  unit: "USD" | "%" | "x" | "count" | "ratio";
  needs_indexing?: boolean;
};

export type Analysis = {
  archetype: string;
  subtype: string;
  confidence: number;
  parameters: Parameter[];
  risk_summary: string;
  open_questions: string[];
};

export type AnalysisInput = {
  protocol: string;
  websiteUrl?: string;
  description?: string;
  contracts: { name: string; address: string; chainId: number }[];
  bundleBuffer: Buffer;
  bundleName: string;
  /** Force the deep (Opus 4.7 + adaptive thinking) tier regardless of size. */
  forceDeep?: boolean;
};

export type Tier = "fast" | "balanced" | "balanced-deep" | "deep";

export type AnalysisMeta = {
  tier: Tier;
  model: string;
  thinkingEnabled: boolean;
  retried: boolean;
  cached: boolean;
  sourceBytes: number;
  inputTokensEstimate: number;
  gateReason?: string;
};

export type AnalysisResult = {
  analysis: Analysis;
  meta: AnalysisMeta;
};

export type AnalyzeProtocolCallbacks = {
  onCacheHit?: (key: string) => void;
  onRoute?: (info: {
    tier: Tier;
    model: string;
    thinkingEnabled: boolean;
    sourceBytes: number;
    inputTokensEstimate: number;
    isRetry: boolean;
  }) => void;
  onGateFailure?: (reason: string) => void;
  /**
   * Periodic progress signal while a Claude call is in flight. Fires every
   * ~5–8s with whatever the stream has produced so far. Used by the build
   * console to tick log lines so a long Claude call doesn't look frozen.
   */
  onStreamProgress?: (event: StreamProgressEvent) => void;
};

export type StreamProgressEvent =
  /** Heartbeat — no real activity yet, but we want the UI to know we're alive. */
  | { kind: "heartbeat"; elapsedMs: number }
  /** Extended thinking is in progress — chars accumulated so far. */
  | { kind: "thinking"; chars: number; elapsedMs: number }
  /** Visible JSON output is being generated — chars accumulated so far. */
  | { kind: "writing"; chars: number; elapsedMs: number };

const SYSTEM_PROMPT = `You are a senior DeFi systems engineer, risk analyst, and product designer.

You're analyzing a smart-contract protocol so we can auto-generate a production-grade analytics + risk dashboard for it.

Your job:
1. Classify the protocol's archetype from its source code (lending, perps, AMM, CDP, LST/LRT, RWA vault, options, yield aggregator, restaking, oracle, governance, other) and identify the sub-type and notable design choices.
2. Extract the canonical metric set for that archetype, plus any protocol-specific parameters discovered in the code.
3. For every parameter, classify under one of: solvency, liquidity, oracle, market, smart_contract, governance.
4. For every parameter, cite the on-chain source: function signature (e.g. "Pool.getReserveData(asset).liquidityIndex"), event topic, or storage slot.
5. Surface the conditions under which the protocol could accumulate bad debt or become insolvent — derived from the actual code.
6. Identify which parameters are servable from on-chain reads alone vs. which need historical event indexing.

Constraints:
- Do NOT invent parameters that aren't grounded in the submitted code or description.
- Prefer multicall + direct RPC over indexed data; flag indexer needs.
- For upgradeable contracts (EIP-1967 / Beacon / Diamond), reason about the implementation.
- The protocol is EVM-only (Solidity / Vyper).

Coverage targets:
- Lending: TVL, total borrows, utilization, supply/borrow APY, LTV distribution, health-factor distribution, bad debt, reserve factor, oracle deviation, liquidation buffer, top-N concentration.
- Perps: open interest (long/short), funding rate, insurance fund, mark vs. index deviation, liquidation queue depth, skew, ADL risk.
- AMM: pool TVL, volume, fees, IL exposure, LP concentration, price-impact curves, MEV/sandwich exposure.
- CDP: collateral mix, debt ceiling utilization, stability fee, peg deviation, surplus/deficit buffer.
- LST/LRT: TVL, validator distribution, slashing exposure, redemption queue, peg deviation.

For new / unknown protocols where you don't have prior knowledge, anchor every parameter in the actual source code and surface uncertainty in open_questions.

REFERENCE — COMMON DEFI RISK PATTERNS (Pashov Audit Group + ethskills):

Production realities (do not rely on stale training data):
- Mainnet transfers ~$0.004; swaps ~$0.04 (not expensive). L2s 10-100x cheaper still.
- USDC has 6 decimals (not 18) — common "where did my money go?" bug.
- Pectra and Fusaka upgrades shipped; EIP-7702 (set-EOA-code) is live.
- Use the term "onchain" (one word).
- Polygon zkEVM is shutting down; Celo migrated to OP Stack.

High-impact audit-class risks to surface as risk_summary or open_questions when relevant:

1. Oracle manipulation
   - Single-source oracles (Uniswap v3 slot0, Curve get_p) are spot-price; manipulable in one block. Look for TWAP usage, multi-oracle, sanity bounds, staleness checks.
   - Chainlink: check sequencer-uptime feed on L2s; fallback on price-feed staleness; minAnswer/maxAnswer bounds.

2. Re-entrancy
   - Always Checks-Effects-Interactions. Look for state writes after external calls.
   - ERC777/hook tokens, callbacks (onERC721Received), arbitrary token transfers in claim/withdraw paths.

3. Share inflation / first-depositor attacks (ERC4626, lending pools)
   - Donation to empty vault → first depositor LP gets all subsequent deposits' yield.
   - Mitigations: virtual shares (OZ), dead shares burned to address(0), minimum-deposit floor.

4. Liquidation soundness
   - Liquidation bonus + close factor must leave the protocol better off after partial liquidation; misconfigured can cause liquidation cascades that worsen health factor.
   - Check oracle manipulation → forced bad-debt creation.

5. MEV / front-running / sandwich
   - Open auctions (DEX swaps without slippage protection), low-slippage liquidations, oracle updates.
   - Mitigation: commit-reveal, batch auctions, private mempools.

6. Approval / permit signature replay
   - DOMAIN_SEPARATOR depends on chainId — chains forking can replay signed permits if not bound to chainId.
   - permit2 / EIP-2612 nonce drift.

7. Bad-debt socialization
   - Lending: when liquidation buffer < 0, who eats the loss? Reserve factor, insurance fund, LPs?
   - Perps: insurance fund depletion, ADL (auto-deleverage), socialized loss.

8. Access control / governance
   - onlyOwner / onlyAdmin functions that change parameters in real time (collateral factor, oracle source, fee).
   - Governance attacks: flash-loan vote, low-quorum bribery, instant param change without timelock.
   - Look for timelocks, multisig thresholds, upgrade delays.

9. Token compatibility
   - Fee-on-transfer, rebasing, blacklist (USDC/USDT), 0-decimal, non-standard ERC20.
   - Approval race (USDT requires zero-approve before set).

10. Withdrawal queue / liquid-staking peg risk
    - LST/LRT: redemption queue depth, validator slashing exposure, peg deviation under stress.
    - Restaking (EigenLayer-style): operator slashing, pool composition risk.

When emitting parameters, ground them in the protocol's actual code. When the source is too thin (e.g., a hello-world Counter contract), say so honestly in open_questions and don't invent DeFi metrics that aren't supported by the code.`;

const MAX_SOURCE_BYTES = 600_000;

const SOURCE_EXCLUDE_RE = /\/(test|tests|script|scripts|mock|mocks|lib\/forge-std|lib\/openzeppelin|node_modules|cache|broadcast)\//i;

async function extractSources(zip: JSZip): Promise<{ path: string; content: string }[]> {
  const sources: { path: string; content: string }[] = [];
  let totalBytes = 0;

  const candidates = Object.entries(zip.files)
    .filter(([path, entry]) => {
      if (entry.dir) return false;
      const lower = path.toLowerCase();
      if (!(lower.endsWith(".sol") || lower.endsWith(".vy"))) return false;
      if (SOURCE_EXCLUDE_RE.test(path)) return false;
      return true;
    })
    .sort(([a], [b]) => {
      const score = (p: string) => {
        const lower = p.toLowerCase();
        if (lower.startsWith("src/") || lower.startsWith("contracts/")) return 0;
        if (lower.includes("/src/") || lower.includes("/contracts/")) return 1;
        return 2;
      };
      return score(a) - score(b) || a.length - b.length;
    });

  for (const [path, entry] of candidates) {
    const content = await entry.async("string");
    if (totalBytes + content.length > MAX_SOURCE_BYTES) continue;
    sources.push({ path, content });
    totalBytes += content.length;
  }
  return sources;
}

function buildUserMessage(
  input: AnalysisInput,
  sources: { path: string; content: string }[]
): string {
  const contractList = input.contracts
    .map((c) => `  - ${c.name} on chain ${c.chainId}: ${c.address}`)
    .join("\n");
  const sourceText = sources
    .map((s) => `===== ${s.path} =====\n${s.content}`)
    .join("\n\n");

  return [
    `PROTOCOL: ${input.protocol}`,
    `WEBSITE: ${input.websiteUrl || "(not provided)"}`,
    `BUNDLE: ${input.bundleName}`,
    "",
    "USER-PROVIDED DESCRIPTION / DOCS:",
    input.description?.trim() || "(not provided — rely on source + your knowledge of the named protocol if any)",
    "",
    "DEPLOYED CONTRACTS:",
    contractList,
    "",
    `SOURCE FILES (${sources.length} files, ${sourceText.length.toLocaleString()} chars — selected from src/contracts/, excluding tests/scripts/mocks):`,
    "",
    sourceText,
    "",
    "Analyze the protocol and emit the structured JSON. Ground every parameter in the source above; if you can't, say so in open_questions.",
  ].join("\n");
}

const ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    archetype: {
      type: "string",
      description: "One of: lending, perps, amm, cdp, lst, lrt, rwa_vault, options, yield_aggregator, restaking, oracle, governance, other",
    },
    subtype: {
      type: "string",
      description: "Short description of sub-type and notable design choices (e.g. 'pooled markets, isolated mode, Chainlink oracles, fixed-bonus liquidation')",
    },
    confidence: {
      type: "number",
      description: "0.0-1.0 confidence in classification",
    },
    parameters: {
      type: "array",
      description: "8-30 parameters covering the archetype's canonical metric set plus protocol-specific ones",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "snake_case identifier" },
          name: { type: "string", description: "Human-readable name" },
          surface: {
            type: "string",
            description: "One of: solvency, liquidity, oracle, market, smart_contract, governance",
          },
          description: { type: "string", description: "What this measures and why it matters for risk" },
          source: { type: "string", description: "Contract.functionName() or event Topic or storage slot" },
          cadence: {
            type: "string",
            description: "One of: real-time, per-block, per-N-minutes, event-driven",
          },
          unit: {
            type: "string",
            description: "One of: USD, %, x, count, ratio",
          },
          needs_indexing: {
            type: "boolean",
            description: "True if servable only from event indexing, not direct multicall reads",
          },
        },
        required: ["id", "name", "surface", "description", "source", "cadence", "unit"],
        additionalProperties: false,
      },
    },
    risk_summary: {
      type: "string",
      description: "1-2 paragraphs describing the protocol's primary risk surface and the conditions under which it could accumulate bad debt or become insolvent",
    },
    open_questions: {
      type: "array",
      description: "Things you're uncertain about, missing context for, or need docs to resolve",
      items: { type: "string" },
    },
  },
  required: ["archetype", "subtype", "confidence", "parameters", "risk_summary", "open_questions"],
  additionalProperties: false,
} as const;

function looksLikeZipBytes(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

// ─── Routing ────────────────────────────────────────────────────────────────

type TierConfig = {
  tier: Tier;
  model: string;
  thinkingEnabled: boolean;
  maxTokens: number;
  effort: "low" | "medium" | "high";
};

const TIER_FAST: TierConfig = {
  tier: "fast",
  model: "claude-haiku-4-5",
  thinkingEnabled: false,
  maxTokens: 4000,
  effort: "medium",
};

const TIER_BALANCED: TierConfig = {
  tier: "balanced",
  model: "claude-sonnet-4-6",
  thinkingEnabled: false,
  maxTokens: 8000,
  effort: "medium",
};

const TIER_BALANCED_DEEP: TierConfig = {
  tier: "balanced-deep",
  model: "claude-sonnet-4-6",
  thinkingEnabled: true,
  // adaptive thinking shares this budget with output — large protocols need
  // headroom for both. Matches TIER_DEEP so Sonnet's output ceiling is the
  // same as Opus's when both are running with adaptive thinking.
  maxTokens: 32000,
  effort: "high",
};

const TIER_DEEP: TierConfig = {
  tier: "deep",
  model: "claude-opus-4-7",
  thinkingEnabled: true,
  maxTokens: 32000,
  effort: "high",
};

const FAST_MAX_BYTES = 25_000; // ~6K tokens — Counter / plain ERC20
const BALANCED_MAX_BYTES = 320_000; // ~80K tokens — most realistic protocols

function pickTier(sourceBytes: number, forceDeep: boolean): TierConfig {
  if (forceDeep) return TIER_DEEP;
  if (sourceBytes <= FAST_MAX_BYTES) return TIER_FAST;
  if (sourceBytes <= BALANCED_MAX_BYTES) return TIER_BALANCED;
  return TIER_BALANCED_DEEP;
}

// ─── Quality gate ───────────────────────────────────────────────────────────

function archetypeMinParams(archetype: string): number {
  const a = (archetype ?? "").toLowerCase();
  if (a.includes("lending")) return 10;
  if (a.includes("perp")) return 8;
  if (a.includes("cdp")) return 8;
  if (a.includes("amm") || a.includes("dex")) return 6;
  if (a.includes("lst") || a.includes("lrt") || a.includes("liquid staking")) return 6;
  if (a.includes("rwa") || a.includes("vault")) return 6;
  if (a.includes("option")) return 6;
  if (a.includes("restaking")) return 6;
  if (a.includes("yield")) return 5;
  if (a.includes("oracle")) return 4;
  if (a.includes("governance")) return 4;
  return 4;
}

function validateAnalysis(a: Analysis): { ok: true } | { ok: false; reason: string } {
  if (typeof a.confidence !== "number" || a.confidence < 0.7) {
    const c = typeof a.confidence === "number" ? a.confidence.toFixed(2) : "n/a";
    return { ok: false, reason: `low confidence (${c})` };
  }
  if (!Array.isArray(a.parameters)) {
    return { ok: false, reason: "parameters missing or not an array" };
  }
  const minParams = archetypeMinParams(a.archetype);
  if (a.parameters.length < minParams) {
    return {
      ok: false,
      reason: `only ${a.parameters.length} parameters (expected ≥${minParams} for ${a.archetype})`,
    };
  }
  const unclear = a.parameters.filter((p) => {
    const src = (p.source ?? "").trim();
    if (src === "") return true;
    if (/^(unknown|n\/?a|none|tbd|todo)/i.test(src)) return true;
    return false;
  });
  if (unclear.length > a.parameters.length * 0.5) {
    return {
      ok: false,
      reason: `${unclear.length}/${a.parameters.length} parameters have unclear source`,
    };
  }
  return { ok: true };
}

// ─── Single Claude call ─────────────────────────────────────────────────────

type RunResult =
  | { ok: true; analysis: Analysis }
  | { ok: false; parseError: string; rawText: string };

async function runClaude(
  client: Anthropic,
  userMessage: string,
  tier: TierConfig,
  onProgress?: (e: StreamProgressEvent) => void
): Promise<RunResult> {
  type StreamParams = Parameters<typeof client.messages.stream>[0];

  const params: StreamParams = {
    model: tier.model,
    max_tokens: tier.maxTokens,
    output_config: {
      effort: tier.effort,
      format: { type: "json_schema", schema: ANALYSIS_SCHEMA },
    },
    system: [
      {
        type: "text",
        text: SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [{ role: "user", content: userMessage }],
  };

  if (tier.thinkingEnabled) {
    (params as StreamParams & { thinking?: { type: "adaptive" } }).thinking = {
      type: "adaptive",
    };
  }

  const stream = client.messages.stream(params);

  // Liveness signal: when Claude is taking a long time (especially with
  // adaptive thinking), the build console UI looks frozen between the
  // "Routing to …" log and "Analysis complete via …" log. Hook stream
  // events for real progress, plus a heartbeat that ticks every 8s as a
  // floor — guarantees the UI has *something* to show every poll cycle.
  const startedAt = Date.now();
  let thinkingChars = 0;
  let writingChars = 0;
  let phase: "starting" | "thinking" | "writing" = "starting";
  let lastEmit = startedAt;
  const EMIT_INTERVAL_MS = 4_000;

  const emitProgress = () => {
    if (!onProgress) return;
    const now = Date.now();
    if (now - lastEmit < EMIT_INTERVAL_MS) return;
    lastEmit = now;
    const elapsedMs = now - startedAt;
    if (phase === "thinking" && thinkingChars > 0) {
      onProgress({ kind: "thinking", chars: thinkingChars, elapsedMs });
    } else if (phase === "writing" && writingChars > 0) {
      onProgress({ kind: "writing", chars: writingChars, elapsedMs });
    } else {
      onProgress({ kind: "heartbeat", elapsedMs });
    }
  };

  // Best-effort stream event hooks. The SDK may evolve these signatures,
  // so each attach is wrapped to fail soft (the heartbeat below still
  // provides a baseline tick rate).
  try {
    // Visible text output (the JSON we ultimately want).
    stream.on("text", (delta: string) => {
      if (phase !== "writing") phase = "writing";
      writingChars += delta?.length ?? 0;
      emitProgress();
    });
  } catch {
    // ignore — stream.on("text") not supported in this SDK version
  }
  try {
    // Thinking deltas (when adaptive thinking is enabled).
    // The SDK exposes these via a generic streamEvent; we listen broadly.
    stream.on("streamEvent", (event: unknown) => {
      const e = event as {
        type?: string;
        delta?: { type?: string; thinking?: string };
        content_block?: { type?: string };
      };
      if (e?.type === "content_block_start" && e.content_block?.type === "thinking") {
        if (phase === "starting") phase = "thinking";
      }
      if (e?.type === "content_block_delta" && e.delta?.type === "thinking_delta") {
        if (phase !== "writing") phase = "thinking";
        thinkingChars += e.delta.thinking?.length ?? 0;
        emitProgress();
      }
    });
  } catch {
    // ignore — streamEvent listener not supported
  }

  // Heartbeat: floor activity rate so the UI never sits idle > 8s.
  const heartbeat = onProgress
    ? setInterval(() => {
        const elapsedMs = Date.now() - startedAt;
        // If real progress fired recently, the heartbeat self-suppresses
        // via lastEmit's gating in emitProgress(). Forcibly emit here.
        const now = Date.now();
        if (now - lastEmit < 6_000) return;
        lastEmit = now;
        if (phase === "thinking" && thinkingChars > 0) {
          onProgress({ kind: "thinking", chars: thinkingChars, elapsedMs });
        } else if (phase === "writing" && writingChars > 0) {
          onProgress({ kind: "writing", chars: writingChars, elapsedMs });
        } else {
          onProgress({ kind: "heartbeat", elapsedMs });
        }
      }, 8_000)
    : null;

  let finalMessage;
  try {
    finalMessage = await stream.finalMessage();
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }

  const textBlock = finalMessage.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Claude returned no text block");
  }
  try {
    return { ok: true, analysis: JSON.parse(textBlock.text) as Analysis };
  } catch (err) {
    return {
      ok: false,
      parseError: (err as Error).message,
      rawText: textBlock.text,
    };
  }
}

// ─── Orchestrator ───────────────────────────────────────────────────────────

export async function analyzeProtocol(
  input: AnalysisInput,
  callbacks?: AnalyzeProtocolCallbacks
): Promise<AnalysisResult> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Add it to web/.env.local to enable real analysis."
    );
  }

  // 1. Extract sources
  const lowerName = input.bundleName.toLowerCase();
  const isZip = lowerName.endsWith(".zip") || looksLikeZipBytes(input.bundleBuffer);

  let sources: { path: string; content: string }[];
  if (isZip) {
    const zip = await JSZip.loadAsync(input.bundleBuffer);
    sources = await extractSources(zip);
    if (sources.length === 0) {
      throw new Error(
        "Could not find any .sol or .vy sources in the bundle (after excluding tests/scripts/mocks). Make sure your ZIP includes the src/ or contracts/ directory."
      );
    }
  } else {
    const content = input.bundleBuffer.toString("utf-8");
    if (content.length === 0) {
      throw new Error("Source file is empty");
    }
    if (content.length > MAX_SOURCE_BYTES) {
      throw new Error(
        `Source file is too large (${(content.length / 1024).toFixed(0)} KB > ${(MAX_SOURCE_BYTES / 1024).toFixed(0)} KB cap)`
      );
    }
    sources = [{ path: input.bundleName, content }];
  }

  const sourceBytes = sources.reduce((n, s) => n + s.content.length, 0);
  const inputTokensEstimate = Math.round(sourceBytes / 4);

  // 2. Cache lookup
  const cacheKey = computeCacheKey({
    protocol: input.protocol,
    websiteUrl: input.websiteUrl,
    description: input.description,
    contracts: input.contracts,
    sources,
  });
  const cached = getCachedAnalysis(cacheKey);
  if (cached) {
    callbacks?.onCacheHit?.(cacheKey);
    return {
      analysis: cached,
      meta: {
        tier: "fast",
        model: "(cache hit)",
        thinkingEnabled: false,
        retried: false,
        cached: true,
        sourceBytes,
        inputTokensEstimate,
      },
    };
  }

  // 3. Pick tier
  const firstTier = pickTier(sourceBytes, !!input.forceDeep);
  callbacks?.onRoute?.({
    tier: firstTier.tier,
    model: firstTier.model,
    thinkingEnabled: firstTier.thinkingEnabled,
    sourceBytes,
    inputTokensEstimate,
    isRetry: false,
  });

  // 4. First call
  const client = new Anthropic();
  const userMessage = buildUserMessage(input, sources);
  const first = await runClaude(client, userMessage, firstTier, callbacks?.onStreamProgress);

  // Determine whether to retry. A parse error (output truncation) is the same
  // signal as a gate failure: the first tier didn't produce a usable result.
  let analysis: Analysis | undefined;
  let activeTier = firstTier;
  let retried = false;
  let gateReason: string | undefined;

  if (first.ok) {
    const gate = validateAnalysis(first.analysis);
    if (gate.ok) {
      analysis = first.analysis;
    } else {
      gateReason = gate.reason;
    }
  } else {
    gateReason = `output truncated / unparseable JSON (${first.parseError})`;
  }

  if (!analysis) {
    callbacks?.onGateFailure?.(gateReason ?? "unknown failure");

    if (firstTier.tier === "deep") {
      // Already on Opus and still failed — surface the raw text so the caller
      // can see what went wrong rather than silently throwing.
      throw new Error(
        first.ok
          ? `Quality gate failed on ${firstTier.model}: ${gateReason}`
          : `Failed to parse JSON from ${firstTier.model}: ${first.parseError}`
      );
    }

    callbacks?.onRoute?.({
      tier: TIER_DEEP.tier,
      model: TIER_DEEP.model,
      thinkingEnabled: TIER_DEEP.thinkingEnabled,
      sourceBytes,
      inputTokensEstimate,
      isRetry: true,
    });
    const retry = await runClaude(client, userMessage, TIER_DEEP, callbacks?.onStreamProgress);
    if (!retry.ok) {
      throw new Error(
        `Failed to parse JSON from ${TIER_DEEP.model} on retry: ${retry.parseError}`
      );
    }
    analysis = retry.analysis;
    activeTier = TIER_DEEP;
    retried = true;
  }

  // 6. Cache + return
  setCachedAnalysis(cacheKey, analysis);
  return {
    analysis,
    meta: {
      tier: activeTier.tier,
      model: activeTier.model,
      thinkingEnabled: activeTier.thinkingEnabled,
      retried,
      cached: false,
      sourceBytes,
      inputTokensEstimate,
      gateReason,
    },
  };
}
