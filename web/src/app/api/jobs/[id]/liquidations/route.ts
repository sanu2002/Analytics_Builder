import { NextResponse } from "next/server";
import { lookupJob } from "@/lib/jobs";

export const runtime = "nodejs";

// Liquidations history is per-protocol: it depends on the protocol's event
// signature (LiquidationCall in Aave, AbsorbCollateral in Compound V3, etc.)
// and a queryFilter sweep over historical blocks. No generic equivalent
// exists across all DeFi archetypes. This route returns a clean
// "no adapter registered" response — per-protocol overlays opt in later.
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
      "Liquidation history requires either a subgraph or an event-scanner adapter for this protocol's specific event signatures. No adapter is registered for it yet.",
    protocol: job.protocol,
    liquidations: [],
  });
}
