import { NextResponse } from "next/server";
import { lookupJob } from "@/lib/jobs";

export const runtime = "nodejs";

// Positions are inherently per-protocol-and-per-archetype: there is no
// generic on-chain function `getAllUsers()` for any DeFi protocol. Live
// positions require either:
//   1. A subgraph (The Graph) with per-user position state, OR
//   2. An event scanner that aggregates Supply/Borrow/Withdraw/Repay events.
//
// Both are protocol-specific. This route returns a clean "no adapter
// registered" response that the dashboard renders as a clear, honest empty
// state rather than fake numbers. Per-protocol adapters can be added under
// web/src/lib/known-protocols/<name>/positions.ts and opt-in here later.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const job = await lookupJob(id);
  if (!job) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({
    kind: "no_adapter",
    reason:
      "Per-wallet positions require either a subgraph (The Graph) or an event-scanner adapter for this protocol. No adapter is registered for it yet.",
    protocol: job.protocol,
    borrowers: [],
    suppliers: [],
  });
}
