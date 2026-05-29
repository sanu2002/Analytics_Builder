"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  BookOpen,
  ChevronDown,
  CircleDollarSign,
  Cpu,
  Droplet,
  Flame,
  Gauge,
  Info,
  LineChart,
  Network,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
  Waves,
  Zap,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { cn } from "@/lib/utils";
import { chainName, type JobRun } from "@/lib/mock-job";
import type { Parameter, RiskSurface } from "@/lib/claude-pipeline";
import { shortAddress } from "@/lib/format";

type SectionId =
  | "overview"
  | "positions"
  | "liquidations"
  | "risk"
  | "oracles"
  | "whales"
  | "alerts";

const SECTIONS: {
  id: SectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: "overview", label: "Overview", icon: Gauge },
  { id: "positions", label: "Positions", icon: Wallet },
  { id: "liquidations", label: "Liquidations", icon: Flame },
  { id: "risk", label: "Risk Explorer", icon: ShieldAlert },
  { id: "oracles", label: "Oracles", icon: Network },
  { id: "whales", label: "Whales", icon: Waves },
  { id: "alerts", label: "Alerts", icon: Bell },
];

const SURFACE_LABEL: Record<RiskSurface, string> = {
  solvency: "Solvency",
  liquidity: "Liquidity",
  oracle: "Oracle",
  market: "Market",
  smart_contract: "Smart contract",
  governance: "Governance",
};

const SURFACE_ACCENT: Record<RiskSurface, string> = {
  solvency: "text-rose-300",
  liquidity: "text-cyan-300",
  oracle: "text-amber-300",
  market: "text-violet-300",
  smart_contract: "text-fuchsia-300",
  governance: "text-lime-300",
};

const SURFACE_BG: Record<RiskSurface, string> = {
  solvency: "bg-rose-400/10 ring-rose-400/30",
  liquidity: "bg-cyan-400/10 ring-cyan-400/30",
  oracle: "bg-amber-400/10 ring-amber-400/30",
  market: "bg-violet-400/10 ring-violet-400/30",
  smart_contract: "bg-fuchsia-400/10 ring-fuchsia-400/30",
  governance: "bg-lime-400/10 ring-lime-400/30",
};

type EvaluatedValue = {
  paramId: string;
  value: string | number | null;
  formatted: string;
  source: "rpc" | "rpc_call" | "metadata" | "unsupported";
  error?: string;
};

type ValuesResponse = { values: EvaluatedValue[]; notes?: string[] };

type TimeSeriesResponse =
  | {
      kind: "ok";
      slug: string;
      name: string;
      tvl: { date: number; value: number }[];
      borrows: { date: number; value: number }[];
    }
  | { kind: "not_tracked"; reason: string; tvl: []; borrows: [] }
  | { kind: "fetch_error"; reason: string; tvl: []; borrows: [] };

type PositionUser = {
  id: string;
  totalCollateralUsd: number;
  totalBorrowUsd: number;
  healthFactor: number | null;
};
type PositionsResponse =
  | { kind: "ok"; borrowers: PositionUser[]; suppliers: PositionUser[] }
  | {
      kind: "no_adapter" | "needs_api_key" | "not_applicable";
      reason: string;
      borrowers: [];
      suppliers: [];
    };

type LiquidationEvent = {
  id: string;
  timestamp: number;
  user: string;
  liquidator: string;
  collateralSymbol: string;
  debtSymbol: string;
  collateralAmountUsd: number;
  debtToCoverUsd: number;
  profitUsd: number;
};
type LiquidationsResponse =
  | { kind: "ok"; liquidations: LiquidationEvent[]; rangeDays?: number }
  | {
      kind: "no_adapter" | "needs_api_key" | "not_applicable" | "graph_error";
      reason: string;
      liquidations: [];
    };

export function DashboardView({ job }: { job: JobRun }) {
  const [section, setSection] = useState<SectionId>("overview");
  const [chainFilter, setChainFilter] = useState<number | "all">("all");

  const [valuesById, setValuesById] = useState<Map<string, EvaluatedValue>>(
    new Map()
  );
  const [valuesNotes, setValuesNotes] = useState<string[]>([]);
  const [valuesLoading, setValuesLoading] = useState(false);
  const [valuesError, setValuesError] = useState<string | null>(null);

  const [timeseries, setTimeseries] = useState<TimeSeriesResponse | null>(null);
  const [positions, setPositions] = useState<PositionsResponse | null>(null);
  const [liquidations, setLiquidations] = useState<LiquidationsResponse | null>(null);

  useEffect(() => {
    if (!job.analysis) return;
    let cancelled = false;
    setValuesLoading(true);
    setValuesError(null);

    fetch(`/api/jobs/${job.id}/values`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as ValuesResponse;
        if (cancelled) return;
        const map = new Map<string, EvaluatedValue>();
        for (const v of data.values) map.set(v.paramId, v);
        setValuesById(map);
        setValuesNotes(data.notes ?? []);
      })
      .catch((err) => {
        if (!cancelled) setValuesError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setValuesLoading(false);
      });

    fetch(`/api/jobs/${job.id}/timeseries?days=90`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d: TimeSeriesResponse) => {
        if (!cancelled) setTimeseries(d);
      })
      .catch(() => {});

    fetch(`/api/jobs/${job.id}/positions`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d: PositionsResponse) => {
        if (!cancelled) setPositions(d);
      })
      .catch(() => {});

    fetch(`/api/jobs/${job.id}/liquidations?days=7`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d: LiquidationsResponse) => {
        if (!cancelled) setLiquidations(d);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [job.id, job.analysis, job.selectedParamIds]);

  if (!job.analysis) {
    return <PendingState job={job} />;
  }

  const analysis = job.analysis;
  const selectedIds = new Set(
    job.selectedParamIds ?? analysis.parameters.map((p) => p.id)
  );
  const selected = analysis.parameters.filter((p) => selectedIds.has(p.id));
  const chains = Array.from(new Set(job.source.contracts.map((c) => c.chainId)));

  return (
    <div className="flex flex-1 flex-col">
      <TopBar job={job} />

      <div className="flex flex-1">
        <LeftRail
          section={section}
          setSection={setSection}
          counts={countBySection(selected)}
        />

        <main className="flex-1 overflow-x-hidden">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-6 py-6">
            <ArchetypeHeader job={job} />
            <DataSourceBanner
              loading={valuesLoading}
              error={valuesError}
              valuesById={valuesById}
              total={selected.length}
              notes={valuesNotes}
            />

            {section === "overview" && (
              <OverviewSection
                params={selected}
                analysis={analysis}
                chains={chains}
                chainFilter={chainFilter}
                setChainFilter={setChainFilter}
                valuesById={valuesById}
                valuesLoading={valuesLoading}
                timeseries={timeseries}
              />
            )}
            {section === "positions" && (
              <PositionsPanel data={positions} />
            )}
            {section === "liquidations" && (
              <LiquidationsPanel
                data={liquidations}
                params={selected.filter(
                  (p) =>
                    p.surface === "solvency" ||
                    /liquidat|bad.?debt|hf|health/i.test(p.name)
                )}
                valuesById={valuesById}
              />
            )}
            {section === "risk" && (
              <RiskExplorerSection params={selected} analysis={analysis} />
            )}
            {section === "oracles" && (
              <FilteredParams
                title="Oracles"
                params={selected.filter((p) => p.surface === "oracle")}
                valuesById={valuesById}
                empty="No oracle parameters in the current selection."
              />
            )}
            {section === "whales" && (
              <WhalesPanel data={positions} />
            )}
            {section === "alerts" && <AlertsSection params={selected} />}
          </div>
        </main>
      </div>
    </div>
  );
}

function PendingState({ job }: { job: JobRun }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-6 py-16">
      <Link
        href={`/jobs/${job.id}`}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        Back to build console
      </Link>
      <div className="flex flex-col gap-3 rounded-xl bg-card p-6 ring-1 ring-foreground/10">
        <h1 className="font-heading text-xl font-medium">
          Build still running
        </h1>
        <p className="text-sm text-muted-foreground">
          Classification hasn&apos;t finished. The dashboard populates once Claude returns.
        </p>
      </div>
    </div>
  );
}

function TopBar({ job }: { job: JobRun }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 bg-background/60 px-6 py-3 backdrop-blur">
      <div className="flex items-center gap-3">
        <Link href="/" className="flex items-center gap-2">
          <div className="size-7 rounded-md bg-lime-400" />
          <span className="font-heading text-base font-semibold tracking-tight">
            {job.protocol}
          </span>
        </Link>
        <span className="rounded-md bg-lime-400/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-lime-300 ring-1 ring-lime-400/30">
          Analytics
        </span>
      </div>

      <div className="flex items-center gap-2">
        <Link
          href={`/jobs/${job.id}`}
          className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-muted/30 px-3 text-xs hover:bg-muted/50"
        >
          <BookOpen className="size-3.5" />
          Build console
        </Link>
      </div>
    </header>
  );
}

function LeftRail({
  section,
  setSection,
  counts,
}: {
  section: SectionId;
  setSection: (s: SectionId) => void;
  counts: Record<SectionId, number>;
}) {
  return (
    <aside className="hidden w-56 shrink-0 border-r border-border/60 px-3 py-4 md:flex md:flex-col md:gap-1">
      {SECTIONS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => setSection(id)}
          className={cn(
            "flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm text-muted-foreground transition-colors",
            section === id
              ? "bg-muted/40 text-foreground ring-1 ring-border"
              : "hover:bg-muted/20 hover:text-foreground"
          )}
        >
          <span className="flex items-center gap-2">
            <Icon className="size-4" />
            {label}
          </span>
          {counts[id] > 0 && (
            <span className="rounded bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium">
              {counts[id]}
            </span>
          )}
        </button>
      ))}
    </aside>
  );
}

function ArchetypeHeader({ job }: { job: JobRun }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Sparkles className="size-3.5 text-lime-300" />
        <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          {job.id}
        </span>
      </div>
      <h1 className="font-heading text-2xl font-semibold capitalize tracking-tight">
        {job.archetype.replace(/_/g, " ")}
      </h1>
    </div>
  );
}

function DataSourceBanner({
  loading,
  error,
  valuesById,
  total,
  notes,
}: {
  loading: boolean;
  error: string | null;
  valuesById: Map<string, EvaluatedValue>;
  total: number;
  notes: string[];
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-cyan-400/30 bg-cyan-400/5 px-3 py-2 text-xs text-cyan-200/90">
        <Activity className="size-3.5 shrink-0 animate-pulse text-cyan-300" />
        <span>Resolving ABIs and running multicall…</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-rose-400/30 bg-rose-400/5 px-3 py-2 text-xs text-rose-200/90">
        <Info className="mt-0.5 size-3.5 shrink-0 text-rose-300" />
        <span>{error}</span>
      </div>
    );
  }
  const live = Array.from(valuesById.values()).filter(
    (v) => v.source === "rpc" || v.source === "rpc_call" || v.source === "metadata"
  ).length;
  const indexer = Array.from(valuesById.values()).filter(
    (v) => v.formatted === "needs indexer"
  ).length;
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-lime-400/30 bg-lime-400/5 px-3 py-2 text-xs text-lime-200/90">
      <div className="flex items-start gap-2">
        <Info className="mt-0.5 size-3.5 shrink-0 text-lime-300" />
        <span>
          <span className="text-lime-300">{live}</span> of {total} live via multicall3
          {indexer > 0 && (
            <>
              {" "}
              · <span className="text-orange-300">{indexer}</span> need indexer
            </>
          )}
        </span>
      </div>
      {notes.length > 0 && (
        <details className="ml-5 text-[11px] text-muted-foreground">
          <summary className="cursor-pointer hover:text-foreground">
            {notes.length} note{notes.length === 1 ? "" : "s"}
          </summary>
          <ul className="mt-1 space-y-0.5">
            {notes.map((n, i) => (
              <li key={i} className="font-mono">
                {n}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function OverviewSection({
  params,
  analysis,
  chains,
  chainFilter,
  setChainFilter,
  valuesById,
  valuesLoading,
  timeseries,
}: {
  params: Parameter[];
  analysis: NonNullable<JobRun["analysis"]>;
  chains: number[];
  chainFilter: number | "all";
  setChainFilter: (c: number | "all") => void;
  valuesById: Map<string, EvaluatedValue>;
  valuesLoading: boolean;
  timeseries: TimeSeriesResponse | null;
}) {
  if (params.length === 0) {
    return (
      <EmptyState
        title="No parameters selected"
        body="Open the build console and select at least one parameter."
      />
    );
  }
  return (
    <>
      <ChainFilter chains={chains} active={chainFilter} setActive={setChainFilter} />
      <KpiGrid
        params={params.slice(0, 8)}
        valuesById={valuesById}
        loading={valuesLoading}
      />
      {timeseries && timeseries.kind === "ok" && timeseries.tvl.length > 0 && (
        <TimeSeriesPanel data={timeseries} />
      )}
      {params.length > 8 && (
        <SecondaryParams params={params.slice(8)} valuesById={valuesById} />
      )}
      <RiskSummaryCard analysis={analysis} />
      {analysis.open_questions.length > 0 && (
        <OpenQuestionsCard questions={analysis.open_questions} />
      )}
    </>
  );
}

function ChainFilter({
  chains,
  active,
  setActive,
}: {
  chains: number[];
  active: number | "all";
  setActive: (c: number | "all") => void;
}) {
  if (chains.length <= 1) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => setActive("all")}
        className={cn(
          "rounded-full px-3 py-1 text-xs font-medium ring-1",
          active === "all"
            ? "bg-foreground text-background ring-foreground"
            : "bg-muted/30 text-muted-foreground ring-border hover:text-foreground"
        )}
      >
        All chains
      </button>
      {chains.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => setActive(c)}
          className={cn(
            "rounded-full px-3 py-1 text-xs font-medium ring-1",
            active === c
              ? "bg-foreground text-background ring-foreground"
              : "bg-muted/30 text-muted-foreground ring-border hover:text-foreground"
          )}
        >
          {chainName(c)}
        </button>
      ))}
    </div>
  );
}

function KpiGrid({
  params,
  valuesById,
  loading,
}: {
  params: Parameter[];
  valuesById: Map<string, EvaluatedValue>;
  loading?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {params.map((p) => (
        <KpiTile
          key={p.id}
          param={p}
          value={valuesById.get(p.id)}
          loading={loading && !valuesById.has(p.id)}
        />
      ))}
    </div>
  );
}

const ICON_BY_SURFACE: Record<RiskSurface, React.ComponentType<{ className?: string }>> = {
  solvency: CircleDollarSign,
  liquidity: Droplet,
  oracle: Activity,
  market: TrendingUp,
  smart_contract: Cpu,
  governance: Users,
};

function KpiTile({
  param,
  value,
  loading,
}: {
  param: Parameter;
  value?: EvaluatedValue;
  loading?: boolean;
}) {
  const Icon = ICON_BY_SURFACE[param.surface];
  const isLive =
    value &&
    (value.source === "rpc" || value.source === "rpc_call" || value.source === "metadata");
  const display = value?.formatted && value.formatted !== "—" ? value.formatted : "—";
  return (
    <div
      className="group relative flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10 transition-colors hover:ring-foreground/20"
      title={value?.error ?? param.description}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="line-clamp-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          {param.name}
        </span>
        <Icon className={cn("size-3.5 shrink-0", SURFACE_ACCENT[param.surface])} />
      </div>
      <div className="flex items-baseline gap-1">
        {loading ? (
          <div className="h-7 w-24 animate-pulse rounded bg-foreground/10" />
        ) : (
          <span
            className={cn(
              "font-heading text-2xl font-semibold tracking-tight",
              isLive ? "text-foreground" : "text-foreground/40"
            )}
          >
            {display}
          </span>
        )}
        {!loading && !isLive && (
          <span className="text-xs text-muted-foreground">{param.unit}</span>
        )}
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="line-clamp-1 font-mono text-[10px] text-muted-foreground/80">
          {param.source}
        </span>
        <span className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground/70">
          <span
            className={cn(
              "inline-block rounded px-1 py-0.5",
              SURFACE_BG[param.surface],
              SURFACE_ACCENT[param.surface]
            )}
          >
            {SURFACE_LABEL[param.surface]}
          </span>
          <span>· {param.cadence}</span>
          {isLive && (
            <span className="inline-flex items-center gap-1 rounded bg-lime-400/15 px-1 py-0.5 text-lime-300">
              <span className="size-1 rounded-full bg-lime-400" />
              live
            </span>
          )}
          {param.needs_indexing && (
            <span className="rounded bg-orange-400/15 px-1 py-0.5 text-orange-300">
              indexer
            </span>
          )}
        </span>
      </div>
    </div>
  );
}

function SecondaryParams({
  params,
  valuesById,
}: {
  params: Parameter[];
  valuesById: Map<string, EvaluatedValue>;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <header className="flex items-center justify-between">
        <h2 className="font-heading text-sm font-medium">Additional metrics</h2>
        <span className="text-xs text-muted-foreground">{params.length}</span>
      </header>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {params.map((p) => {
          const v = valuesById.get(p.id);
          const isLive =
            v && (v.source === "rpc" || v.source === "rpc_call" || v.source === "metadata");
          return (
            <div
              key={p.id}
              className="flex items-start gap-2 rounded-md bg-muted/20 p-2.5 text-xs ring-1 ring-border"
              title={v?.error ?? p.description}
            >
              <span
                className={cn(
                  "mt-0.5 inline-block size-2 shrink-0 rounded-full",
                  SURFACE_ACCENT[p.surface]
                )}
              />
              <div className="flex flex-1 flex-col gap-0.5">
                <span className="text-foreground">{p.name}</span>
                <span className="font-mono text-[10px] text-muted-foreground/80">
                  {p.source}
                </span>
              </div>
              <span
                className={cn(
                  "shrink-0 font-mono text-[11px]",
                  isLive ? "text-foreground" : "text-foreground/40"
                )}
              >
                {v?.formatted ?? "—"}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function TimeSeriesPanel({
  data,
}: {
  data: Extract<TimeSeriesResponse, { kind: "ok" }>;
}) {
  const chartData = data.tvl.map((p, i) => ({
    date: p.date,
    label: new Date(p.date * 1000).toISOString().slice(0, 10),
    tvl: p.value,
    borrows: data.borrows[i]?.value ?? null,
  }));
  const last = chartData[chartData.length - 1];
  return (
    <section className="flex flex-col gap-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="font-heading text-sm font-medium">TVL · 90d</h2>
          <span className="text-[11px] text-muted-foreground">
            DefiLlama · {data.name}
          </span>
        </div>
        {last && (
          <div className="flex items-baseline gap-1.5">
            <span className="font-heading text-xl font-semibold tracking-tight">
              {formatUsdShort(last.tvl)}
            </span>
            <span className="text-[11px] text-muted-foreground">current</span>
          </div>
        )}
      </header>
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="tvlFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgb(163 230 53)" stopOpacity={0.4} />
                <stop offset="100%" stopColor="rgb(163 230 53)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="rgb(255 255 255 / 0.04)" />
            <XAxis
              dataKey="label"
              tick={{ fill: "rgb(255 255 255 / 0.5)", fontSize: 10 }}
              tickLine={false}
              axisLine={false}
              interval={Math.max(0, Math.floor(chartData.length / 6))}
            />
            <YAxis
              tickFormatter={formatUsdShort}
              tick={{ fill: "rgb(255 255 255 / 0.5)", fontSize: 10 }}
              tickLine={false}
              axisLine={false}
              width={50}
            />
            <Tooltip
              contentStyle={{
                background: "rgb(20 20 20 / 0.95)",
                border: "1px solid rgb(255 255 255 / 0.1)",
                borderRadius: 8,
                fontSize: 11,
              }}
              labelStyle={{ color: "rgb(255 255 255 / 0.7)" }}
              formatter={(v) => formatUsdShort(typeof v === "number" ? v : Number(v))}
            />
            <Area
              type="monotone"
              dataKey="tvl"
              stroke="rgb(163 230 53)"
              strokeWidth={1.5}
              fill="url(#tvlFill)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function PositionsPanel({ data }: { data: PositionsResponse | null }) {
  if (data === null) {
    return <PanelLoader title="Positions Monitor" />;
  }
  if (data.kind !== "ok") {
    return (
      <EmptyState
        title="Positions Monitor"
        body={data.reason}
        kind={data.kind === "needs_api_key" ? "config" : "info"}
      />
    );
  }
  if (data.borrowers.length === 0) {
    return (
      <EmptyState
        title="Positions Monitor"
        body="No borrowers returned by the configured adapter."
      />
    );
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="font-heading text-base font-medium">Positions Monitor</h2>
          <span className="text-[11px] text-muted-foreground">
            Top {data.borrowers.length} borrowers by USD debt
          </span>
        </div>
      </header>
      <div className="overflow-x-auto rounded-lg ring-1 ring-border">
        <table className="w-full text-xs">
          <thead className="bg-muted/30 text-[10px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left">#</th>
              <th className="px-3 py-2 text-left">Wallet</th>
              <th className="px-3 py-2 text-right">Collateral</th>
              <th className="px-3 py-2 text-right">Debt</th>
              <th className="px-3 py-2 text-right">HF</th>
            </tr>
          </thead>
          <tbody>
            {data.borrowers.map((u, i) => (
              <tr key={u.id} className="border-t border-border">
                <td className="px-3 py-2 text-muted-foreground">{i + 1}</td>
                <td className="px-3 py-2 font-mono">{shortAddress(u.id)}</td>
                <td className="px-3 py-2 text-right font-mono">
                  {formatUsdShort(u.totalCollateralUsd)}
                </td>
                <td className="px-3 py-2 text-right font-mono">
                  {formatUsdShort(u.totalBorrowUsd)}
                </td>
                <td className="px-3 py-2 text-right font-mono">
                  {u.healthFactor != null ? u.healthFactor.toFixed(2) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function WhalesPanel({ data }: { data: PositionsResponse | null }) {
  if (data === null) return <PanelLoader title="Whales" />;
  if (data.kind !== "ok") {
    return (
      <EmptyState
        title="Whales"
        body={data.reason}
        kind={data.kind === "needs_api_key" ? "config" : "info"}
      />
    );
  }
  if (data.suppliers.length === 0) {
    return <EmptyState title="Whales" body="No suppliers returned by adapter." />;
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
      <header className="flex flex-col gap-0.5">
        <h2 className="font-heading text-base font-medium">Whales</h2>
        <span className="text-[11px] text-muted-foreground">
          Top {data.suppliers.length} by USD supplied
        </span>
      </header>
      <div className="overflow-x-auto rounded-lg ring-1 ring-border">
        <table className="w-full text-xs">
          <thead className="bg-muted/30 text-[10px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left">#</th>
              <th className="px-3 py-2 text-left">Wallet</th>
              <th className="px-3 py-2 text-right">Supplied</th>
              <th className="px-3 py-2 text-right">Borrowed</th>
            </tr>
          </thead>
          <tbody>
            {data.suppliers.map((u, i) => (
              <tr key={u.id} className="border-t border-border">
                <td className="px-3 py-2 text-muted-foreground">{i + 1}</td>
                <td className="px-3 py-2 font-mono">{shortAddress(u.id)}</td>
                <td className="px-3 py-2 text-right font-mono">
                  {formatUsdShort(u.totalCollateralUsd)}
                </td>
                <td className="px-3 py-2 text-right font-mono">
                  {formatUsdShort(u.totalBorrowUsd)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function LiquidationsPanel({
  data,
  params,
  valuesById,
}: {
  data: LiquidationsResponse | null;
  params: Parameter[];
  valuesById: Map<string, EvaluatedValue>;
}) {
  return (
    <div className="flex flex-col gap-4">
      {params.length > 0 && <KpiGrid params={params} valuesById={valuesById} />}
      {data === null ? (
        <PanelLoader title="Recent liquidations" />
      ) : data.kind !== "ok" ? (
        <EmptyState
          title="Recent liquidations"
          body={data.reason}
          kind={data.kind === "needs_api_key" ? "config" : "info"}
        />
      ) : data.liquidations.length === 0 ? (
        <EmptyState
          title="Recent liquidations"
          body={`No liquidations in the last ${data.rangeDays ?? 7} days.`}
        />
      ) : (
        <section className="flex flex-col gap-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
          <header className="flex flex-col gap-0.5">
            <h2 className="font-heading text-base font-medium">Recent liquidations</h2>
            <span className="text-[11px] text-muted-foreground">
              Last {data.rangeDays ?? 7}d · {data.liquidations.length} events
            </span>
          </header>
          <div className="overflow-x-auto rounded-lg ring-1 ring-border">
            <table className="w-full text-xs">
              <thead className="bg-muted/30 text-[10px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left">When</th>
                  <th className="px-3 py-2 text-left">User</th>
                  <th className="px-3 py-2 text-left">Collateral</th>
                  <th className="px-3 py-2 text-left">Debt</th>
                  <th className="px-3 py-2 text-right">Size</th>
                  <th className="px-3 py-2 text-right">Profit</th>
                </tr>
              </thead>
              <tbody>
                {data.liquidations.map((l) => (
                  <tr key={l.id} className="border-t border-border">
                    <td className="px-3 py-2 text-muted-foreground">
                      {relativeTime(l.timestamp)}
                    </td>
                    <td className="px-3 py-2 font-mono">{shortAddress(l.user)}</td>
                    <td className="px-3 py-2">{l.collateralSymbol}</td>
                    <td className="px-3 py-2">{l.debtSymbol}</td>
                    <td className="px-3 py-2 text-right font-mono">
                      {formatUsdShort(l.collateralAmountUsd)}
                    </td>
                    <td
                      className={cn(
                        "px-3 py-2 text-right font-mono",
                        l.profitUsd >= 0 ? "text-lime-300" : "text-rose-300"
                      )}
                    >
                      {l.profitUsd >= 0 ? "+" : ""}
                      {formatUsdShort(l.profitUsd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function FilteredParams({
  title,
  params,
  valuesById,
  empty,
}: {
  title: string;
  params: Parameter[];
  valuesById: Map<string, EvaluatedValue>;
  empty: string;
}) {
  if (params.length === 0) {
    return <EmptyState title={title} body={empty} />;
  }
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-heading text-base font-medium">{title}</h2>
      <KpiGrid params={params} valuesById={valuesById} />
    </section>
  );
}

function RiskSummaryCard({
  analysis,
}: {
  analysis: NonNullable<JobRun["analysis"]>;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
      <header className="flex items-center gap-2">
        <ShieldAlert className="size-4 text-rose-300" />
        <h2 className="font-heading text-base font-medium">Risk surface</h2>
        <span className="ml-auto rounded-full bg-lime-400/15 px-2.5 py-0.5 text-[10px] font-medium text-lime-300 ring-1 ring-lime-400/30">
          confidence {analysis.confidence.toFixed(2)}
        </span>
      </header>
      <p className="text-sm leading-6 text-foreground/90">{analysis.risk_summary}</p>
    </section>
  );
}

function RiskExplorerSection({
  params,
  analysis,
}: {
  params: Parameter[];
  analysis: NonNullable<JobRun["analysis"]>;
}) {
  const grouped = useMemo(() => {
    const map = new Map<RiskSurface, Parameter[]>();
    for (const p of params) {
      const arr = map.get(p.surface) ?? [];
      arr.push(p);
      map.set(p.surface, arr);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [params]);

  return (
    <div className="flex flex-col gap-4">
      <RiskSummaryCard analysis={analysis} />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {grouped.map(([surface, arr]) => (
          <section
            key={surface}
            className="flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
          >
            <header className="flex items-center justify-between">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1",
                  SURFACE_BG[surface],
                  SURFACE_ACCENT[surface]
                )}
              >
                {SURFACE_LABEL[surface]}
                <span className="opacity-70">· {arr.length}</span>
              </span>
            </header>
            <ul className="flex flex-col gap-1">
              {arr.map((p) => (
                <li key={p.id} className="flex items-start gap-2 text-xs">
                  <ArrowUpRight className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                  <div className="flex flex-col gap-0.5">
                    <span className="text-foreground">{p.name}</span>
                    <span className="text-[11px] leading-4 text-muted-foreground">
                      {p.description}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function AlertsSection({ params }: { params: Parameter[] }) {
  const alerts = params.slice(0, 6).map((p) => ({
    id: p.id,
    name: p.name,
    surface: p.surface,
    threshold:
      p.unit === "%"
        ? "> 80%"
        : p.unit === "x"
          ? "> 1.0x"
          : p.unit === "USD"
            ? "< $0"
            : "anomaly",
    cadence: p.cadence,
  }));
  if (alerts.length === 0) {
    return <EmptyState title="Alerts" body="No parameters available to alert on." />;
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
      <header className="flex items-center gap-2">
        <Zap className="size-4 text-lime-300" />
        <h2 className="font-heading text-base font-medium">Default alerts</h2>
      </header>
      <ul className="flex flex-col gap-2">
        {alerts.map((a) => (
          <li
            key={a.id}
            className="flex items-center justify-between gap-3 rounded-lg bg-muted/20 p-3 ring-1 ring-border"
          >
            <div className="flex items-center gap-3">
              <AlertTriangle className="size-4 text-amber-300" />
              <div className="flex flex-col">
                <span className="text-sm text-foreground">{a.name}</span>
                <span className="text-[11px] text-muted-foreground">
                  Threshold {a.threshold} · checked {a.cadence}
                </span>
              </div>
            </div>
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[10px] font-medium ring-1",
                SURFACE_BG[a.surface],
                SURFACE_ACCENT[a.surface]
              )}
            >
              {SURFACE_LABEL[a.surface]}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function OpenQuestionsCard({ questions }: { questions: string[] }) {
  return (
    <section className="flex flex-col gap-2 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
      <header className="flex items-center gap-2">
        <LineChart className="size-4 text-amber-300" />
        <h2 className="font-heading text-sm font-medium">Open questions</h2>
      </header>
      <ul className="space-y-1.5 text-sm leading-6 text-muted-foreground">
        {questions.map((q, i) => (
          <li key={i} className="flex gap-2">
            <span className="text-amber-300">·</span>
            <span>{q}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function EmptyState({
  title,
  body,
  kind = "info",
}: {
  title: string;
  body: string;
  kind?: "info" | "config";
}) {
  const accent =
    kind === "config"
      ? "border-amber-400/30 bg-amber-400/5"
      : "border-border bg-card";
  return (
    <section
      className={cn(
        "flex flex-col gap-2 rounded-xl p-6 ring-1 ring-foreground/10",
        accent
      )}
    >
      <h2 className="font-heading text-base font-medium">{title}</h2>
      <p className="text-sm leading-6 text-muted-foreground">{body}</p>
    </section>
  );
}

function PanelLoader({ title }: { title: string }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10">
      <h2 className="font-heading text-base font-medium">{title}</h2>
      <div className="space-y-2">
        <div className="h-4 w-1/2 animate-pulse rounded bg-foreground/10" />
        <div className="h-4 w-2/3 animate-pulse rounded bg-foreground/10" />
        <div className="h-4 w-1/3 animate-pulse rounded bg-foreground/10" />
      </div>
    </section>
  );
}

function countBySection(params: Parameter[]): Record<SectionId, number> {
  return {
    overview: params.length,
    positions: 0,
    liquidations: params.filter(
      (p) =>
        p.surface === "solvency" ||
        /liquidat|bad.?debt|hf|health/i.test(p.name)
    ).length,
    risk: params.length,
    oracles: params.filter((p) => p.surface === "oracle").length,
    whales: 0,
    alerts: Math.min(params.length, 6),
  };
}

function formatUsdShort(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(2)}K`;
  return `$${v.toFixed(2)}`;
}

function relativeTime(unixSec: number): string {
  const delta = Date.now() / 1000 - unixSec;
  if (delta < 60) return `${Math.floor(delta)}s ago`;
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  return `${Math.floor(delta / 86400)}d ago`;
}
