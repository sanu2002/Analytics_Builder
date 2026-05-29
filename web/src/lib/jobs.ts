import { MOCK_JOB, type JobRun } from "./mock-job";
import { lookupStoredJob } from "./job-store";

/**
 * Async job lookup with durable fallback. Tries the in-memory store first
 * (hot path on warm Vercel instances), then falls back to Vercel Blob
 * (cold-start safe). Synthesizes the demo job when id === "demo-aave-v3".
 */
export async function lookupJob(id: string): Promise<JobRun | null> {
  const stored = await lookupStoredJob(id);
  if (stored) return stored;
  if (id === "demo-aave-v3") return { ...MOCK_JOB, id };
  return null;
}
