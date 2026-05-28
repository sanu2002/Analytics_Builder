import crypto from "crypto";
import type { Analysis } from "./claude-pipeline";

declare global {
  var __analysisCache: Map<string, Analysis> | undefined;
}

const MAX_ENTRIES = 50;
const cache = (globalThis.__analysisCache ??= new Map<string, Analysis>());

export type CacheKeyInput = {
  protocol: string;
  websiteUrl?: string;
  description?: string;
  contracts: { name: string; address: string; chainId: number }[];
  sources: { path: string; content: string }[];
};

export function computeCacheKey(input: CacheKeyInput): string {
  const h = crypto.createHash("sha256");
  const nul = "\0";

  h.update("protocol:");
  h.update(input.protocol.trim().toLowerCase());
  h.update(nul);

  h.update("website:");
  h.update((input.websiteUrl ?? "").trim().toLowerCase());
  h.update(nul);

  h.update("description:");
  h.update((input.description ?? "").trim());
  h.update(nul);

  h.update("contracts:");
  const sortedContracts = [...input.contracts].sort((a, b) => {
    return (
      a.chainId - b.chainId ||
      a.address.toLowerCase().localeCompare(b.address.toLowerCase())
    );
  });
  for (const c of sortedContracts) {
    h.update(c.name);
    h.update(nul);
    h.update(c.address.toLowerCase());
    h.update(nul);
    h.update(String(c.chainId));
    h.update(nul);
  }

  h.update("sources:");
  const sortedSources = [...input.sources].sort((a, b) =>
    a.path.localeCompare(b.path)
  );
  for (const s of sortedSources) {
    h.update(s.path);
    h.update(nul);
    h.update(s.content);
    h.update(nul);
  }

  return h.digest("hex");
}

export function getCachedAnalysis(key: string): Analysis | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  // touch for recency (Map preserves insertion order → re-set bumps to most-recent)
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

export function setCachedAnalysis(key: string, analysis: Analysis): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, analysis);
}
