import { NextResponse } from "next/server";
import { lookupJob } from "@/lib/jobs";
import {
  resolveProtocolSlug,
  fetchProtocolTimeSeries,
  lastNDays,
} from "@/lib/external/defillama";

export const runtime = "nodejs";
// DefiLlama refreshes hourly; cache at the edge for 5 minutes.
export const revalidate = 300;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const job = await lookupJob(id);
  if (!job) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(req.url);
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days") ?? 90)));

  // Generic lookup by the user-typed protocol name. Works for any of the
  // ~3000 protocols DefiLlama tracks; falls back cleanly for new protocols.
  const slugRes = await resolveProtocolSlug(job.protocol);
  if (!slugRes.ok) {
    return NextResponse.json({
      kind: "not_tracked",
      reason: slugRes.reason,
      protocol: job.protocol,
      tvl: [],
      borrows: [],
    });
  }

  try {
    const series = await fetchProtocolTimeSeries(slugRes.entry.slug);
    return NextResponse.json({
      kind: "ok",
      slug: series.slug,
      name: series.name,
      category: series.category,
      rangeDays: days,
      tvl: lastNDays(series.tvlUsd, days),
      borrows: lastNDays(series.borrowsUsd, days),
      source: "defillama",
    });
  } catch (err) {
    return NextResponse.json({
      kind: "fetch_error",
      reason: (err as Error).message,
      slug: slugRes.entry.slug,
      tvl: [],
      borrows: [],
    });
  }
}
