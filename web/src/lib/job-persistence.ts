// Durable persistence for JobRun via Vercel Blob.
//
// Why: on Vercel, serverless function instances spin up and tear down
// frequently. The in-memory `globalThis.__jobStore` only survives within
// a single warm instance — a navigation to /dashboard/<id> often hits a
// cold instance and returns notFound() even though the job completed.
//
// Solution: write each JobRun to Blob at major phase boundaries (cheap,
// ~3 writes per pipeline). On lookup, fall through to Blob if the
// in-memory cache misses.
//
// Note: the bundle Buffer lives in CreateJobInput, NOT in JobRun, so the
// persisted JSON stays small (~10–50 KB).

import { put, list } from "@vercel/blob";
import type { JobRun } from "./mock-job";

const PATH_PREFIX = "jobs/";

function pathFor(id: string): string {
  return `${PATH_PREFIX}${id}.json`;
}

function isBlobConfigured(): boolean {
  return !!process.env.BLOB_READ_WRITE_TOKEN;
}

/**
 * Persist a JobRun to Blob. Fire-and-forget from the pipeline so a slow
 * Blob write doesn't stall the build. The in-memory store is the source
 * of truth during execution; this is the durable snapshot.
 */
export async function persistJob(job: JobRun): Promise<void> {
  if (!isBlobConfigured()) return;
  try {
    await put(pathFor(job.id), JSON.stringify(job), {
      access: "public",
      contentType: "application/json",
      // No random suffix — we want a deterministic URL per job ID so we
      // can overwrite as the job progresses.
      addRandomSuffix: false,
      // allowOverwrite: needed when the job is updated repeatedly.
      allowOverwrite: true,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[job-persistence] persist ${job.id} failed:`, (err as Error).message);
  }
}

/**
 * Load a JobRun from Blob. Returns null if Blob is not configured, the
 * job doesn't exist, or the read fails.
 */
export async function loadPersistedJob(id: string): Promise<JobRun | null> {
  if (!isBlobConfigured()) return null;
  try {
    // Vercel Blob doesn't expose a direct "get by path" — we list with
    // prefix and find the exact match. With addRandomSuffix: false, the
    // path is deterministic and the list returns at most one entry.
    const { blobs } = await list({ prefix: pathFor(id), limit: 1 });
    if (blobs.length === 0) return null;
    const res = await fetch(blobs[0].url, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as JobRun;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[job-persistence] load ${id} failed:`, (err as Error).message);
    return null;
  }
}
