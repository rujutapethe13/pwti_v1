"use client";

import * as React from "react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { getClientAnalyticsAction } from "./actions";
import type { ClientAnalytics } from "./types";
import { normalizeAnalyticsStatus } from "./status-mapping";
import { boardItemHref } from "@/features/boards/engine/record-deep-link";
import { OverviewDrilldownPanel } from "@/features/overview/overview-drilldown-panel";
import type { OverviewDrilldownItem, OverviewDrilldownPayload } from "@/features/overview/overview-drilldown-service";
import { normalizeJobType } from "@/features/overview/volume-breakdown";
import { ChevronRight, Download, ExternalLink, Search, X } from "lucide-react";
import { isJobTypeCellEmpty, splitJobTypes } from "./job-type-mix";
import { exportToCsv } from "./export";

export interface NextBestActionItem {
  id: string;
  title: string;
  reason: string;
  jobs: Array<{ recordId: string; boardId: string; title: string; boardName: string; batchId: string }>;
}

interface Props {
  clientId?: string | null;
  clientName?: string;
  selectedBoardIds?: string[] | null;
  nextBestActions?: NextBestActionItem[];
}

const COLORS = ["#2F6B3F", "#4B54B5", "#B8456B", "#2A8C82", "#B7791F", "#C9C7BC"];
const STATUS_COLORS: Record<string, string> = {
  Done: "#2F6B3F",
  "In progress": "#B7791F",
  "Not started": "#8B8D87",
  "No status": "#4B54B5",
};

function sliceColor(index: number, label: string): string {
  if (index < COLORS.length) return COLORS[index];
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = (hash << 5) - hash + label.charCodeAt(i);
    hash = hash & hash;
  }
  const hue = ((Math.abs(hash) * 0.618033988749895) % 1) * 360;
  return `hsl(${hue.toFixed(0)}, 70%, 55%)`;
}

function Card({ title, description, empty, ariaLabel, children, footnotes, details }: {
  title: string; description: string; empty?: boolean; ariaLabel: string;
  children: React.ReactNode; footnotes?: React.ReactNode;
  details?: InlineAnalyticsDetailsProps | null;
}) {
  return (
    <section aria-label={ariaLabel} className="min-h-[340px] rounded-[16px] border border-[#E3E1D8] bg-white p-[22px] text-[#1B1F1A] dark:border-white/10 dark:bg-zinc-950">
      <h3 className="text-[16px] font-semibold leading-5">{title}</h3>
      <p className="mt-1 min-h-[20px] text-[13px] text-[#5E6259]">{description}</p>
      <div className="mt-3 h-[230px]">
        {empty ? <div className="flex h-full items-center justify-center text-[13px] text-[#5E6259]">No data for this client in the selected boards</div> : children}
      </div>
      {footnotes && <div className="mt-2 text-[11px] text-[#5E6259]">{footnotes}</div>}
      {details && <InlineAnalyticsDetails {...details} />}
    </section>
  );
}

interface InlineAnalyticsDetailsProps {
  open: boolean;
  title: string;
  data: OverviewDrilldownPayload;
  items: OverviewDrilldownItem[];
  onClose: () => void;
  countUnit?: string;
  className?: string;
}

type KpiKey = "total" | "done" | "inProgress" | "notStarted" | "noStatus" | "skus" | "boards" | "turnaround";
type KpiGroupBy = "board" | "status" | "type" | "none";

interface KpiBoardRow {
  boardId: string;
  boardName: string;
  boardSlug: string | null;
  jobCount: number;
  latestReceived: string | null;
  recordId: string | null;
}

function KpiDetailsPanel({
  id,
  title,
  jobs,
  boardRows,
  avgTurnaroundDays,
  onClose,
}: {
  id: KpiKey;
  title: string;
  jobs: ClientAnalytics["jobs"];
  boardRows: KpiBoardRow[];
  avgTurnaroundDays: number | null;
  onClose: () => void;
}) {
  const [search, setSearch] = React.useState("");
  const [groupBy, setGroupBy] = React.useState<KpiGroupBy>("board");
  const [statusFilter, setStatusFilter] = React.useState<"all" | "done" | "open">("all");
  const isJobList = id !== "boards" && id !== "skus";
  const skuTotal = jobs.reduce((sum, job) => sum + (job.skuCount ?? 0), 0);
  const turnaroundValue = (job: ClientAnalytics["jobs"][number]) => {
    if (!job.receivedDate || !job.uploadDate) return null;
    const received = Date.parse(`${job.receivedDate}T00:00:00Z`);
    const uploaded = Date.parse(`${job.uploadDate}T00:00:00Z`);
    return Number.isFinite(received) && Number.isFinite(uploaded) && uploaded >= received
      ? Math.round((uploaded - received) / 86400000)
      : null;
  };
  const includedTurnaround = id === "turnaround" ? jobs.filter((job) => turnaroundValue(job) !== null) : [];
  const excludedTurnaround = id === "turnaround" ? jobs.filter((job) => turnaroundValue(job) === null) : [];
  const visibleJobs = jobs.filter((job) => {
    const status = normalizeAnalyticsStatus(job.status);
    if (statusFilter === "done" && status !== "Done") return false;
    if (statusFilter === "open" && status === "Done") return false;
    if (!search.trim()) return true;
    return [job.title, job.client, job.boardName, job.jobType, status, job.receivedDate, job.uploadDate]
      .filter(Boolean).join(" ").toLowerCase().includes(search.trim().toLowerCase());
  });
  const visibleJobIds = new Set(visibleJobs.map((job) => job.recordId));
  const visibleIncludedTurnaround = includedTurnaround.filter((job) => visibleJobIds.has(job.recordId));
  const visibleExcludedTurnaround = excludedTurnaround.filter((job) => visibleJobIds.has(job.recordId));
  const groupedJobs = new Map<string, ClientAnalytics["jobs"]>();
  for (const job of visibleJobs) {
    const key = groupBy === "board" ? job.boardName
      : groupBy === "status" ? normalizeAnalyticsStatus(job.status)
        : groupBy === "type" ? job.jobType || "No type"
          : "All jobs";
    groupedJobs.set(key, [...(groupedJobs.get(key) ?? []), job]);
  }
  const allClientsSame = jobs.length > 0 && jobs.every((job) => job.client?.trim().toLowerCase() === jobs[0].client?.trim().toLowerCase());
  const desktopJobGridClass = allClientsSame
    ? "min-[900px]:grid-cols-[minmax(110px,2fr)_minmax(100px,1.4fr)_68px_82px_85px_102px_100px_64px]"
    : "min-[900px]:grid-cols-[minmax(110px,2fr)_minmax(100px,1.4fr)_minmax(70px,1.2fr)_68px_82px_85px_102px_100px_64px]";
  const csvJobs = (rows: ClientAnalytics["jobs"]) => rows.map((job) => ({
    "Job / Item": job.title,
    Client: job.client ?? "",
    Board: job.boardName,
    Type: job.jobType ?? "",
    Status: normalizeAnalyticsStatus(job.status),
    Received: job.receivedDate ?? "",
    "Uploaded / Due": job.uploadDate ? `Uploaded ${job.uploadDate}` : job.dueDate ? `Due ${job.dueDate}` : "Not uploaded",
    "Turnaround (days)": turnaroundValue(job) ?? "",
    SKUs: job.skuCount ?? 0,
    Open: boardItemHref(job.boardSlug, job.boardId, [job.recordId]),
  }));
  const exportRows = () => {
    if (id === "boards") {
      exportToCsv(
        ["Board", "Job count", "Latest received"],
        boardRows.map((board) => ({ Board: board.boardName, "Job count": board.jobCount, "Latest received": board.latestReceived ?? "" })),
        "client-360-boards.csv",
      );
      return;
    }
    if (id === "skus") {
      exportToCsv(["Job / Item", "Client", "Board", "SKUs"], csvJobs(jobs), "client-360-skus.csv");
      return;
    }
    exportToCsv(
      ["Job / Item", "Client", "Board", "Type", "Status", "Received", "Uploaded / Due", "Turnaround (days)", "SKUs", "Open"],
      csvJobs(id === "turnaround" ? [...includedTurnaround, ...excludedTurnaround] : visibleJobs),
      `client-360-${id}.csv`,
    );
  };
  const openHref = (job: ClientAnalytics["jobs"][number]) => boardItemHref(job.boardSlug, job.boardId, [job.recordId]);
  const displayedCount = id === "skus"
    ? `${skuTotal} SKUs · ${jobs.length} jobs`
    : id === "boards"
      ? `${boardRows.length} ${boardRows.length === 1 ? "board" : "boards"}`
      : id === "turnaround"
        ? `${includedTurnaround.length} included · ${excludedTurnaround.length} excluded`
        : `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}`;

  const renderJob = (job: ClientAnalytics["jobs"][number]) => {
    const status = normalizeAnalyticsStatus(job.status);
    const days = turnaroundValue(job);
    return (
      <div key={job.recordId} role="row" className={`grid grid-cols-2 gap-x-3 gap-y-2 border-b border-[#E3E1D8] px-3 py-3 text-[11px] dark:border-white/10 ${desktopJobGridClass} min-[900px]:items-center`}>
        <div role="cell" className="min-w-0 break-words font-medium" title={job.title}><span className="mr-1 text-[9px] font-normal text-[#5E6259] min-[900px]:hidden">Job</span>{job.title}</div>
        {!allClientsSame && <div role="cell" className="min-w-0 break-words text-[#5E6259]"><span className="mr-1 text-[9px] min-[900px]:hidden">Client</span>{job.client || "—"}</div>}
        <div role="cell" className="min-w-0 break-words"><span className="mr-1 text-[9px] text-[#5E6259] min-[900px]:hidden">Board</span>{job.boardName}</div>
        <div role="cell" className="min-w-0 break-words"><span className="mr-1 text-[9px] text-[#5E6259] min-[900px]:hidden">Type</span>{job.jobType || "—"}</div>
        <div role="cell"><span className="mr-1 text-[9px] text-[#5E6259] min-[900px]:hidden">Status</span><span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] ${status === "Done" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : status === "No status" ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300"}`}>{status}</span>
          {status === "No status" && <div className="mt-1 text-[10px] text-[#5E6259]">Source status cell is empty</div>}
        </div>
        <div role="cell" className="break-words tabular-nums"><span className="mr-1 text-[9px] text-[#5E6259] min-[900px]:hidden">Received</span>{job.receivedDate ?? "—"}</div>
        <div role="cell" className="break-words tabular-nums"><span className="mr-1 text-[9px] text-[#5E6259] min-[900px]:hidden">Uploaded / Due</span>{job.uploadDate ? `Uploaded ${job.uploadDate}` : job.dueDate ? `Due ${job.dueDate}` : "Not uploaded"}</div>
        <div role="cell" className="break-words"><span className="mr-1 text-[9px] text-[#5E6259] min-[900px]:hidden">Turnaround</span>{days === null ? (!job.receivedDate ? "No received date" : !job.uploadDate ? "No upload date" : "Invalid dates") : <span className="inline-flex rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">{days}d</span>}</div>
        <div role="cell" className="min-[900px]:text-right">
          <span className="mr-1 text-[9px] text-[#5E6259] min-[900px]:hidden">Open</span>
          <a href={openHref(job)} className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded border border-[#E3E1D8] bg-white px-2 text-[10px] font-medium dark:border-white/15 dark:bg-zinc-900">
            Open <ExternalLink className="size-3" />
          </a>
        </div>
      </div>
    );
  };

  return (
    <section role="region" aria-label={`${title} details`} className="overflow-hidden rounded-lg border border-[#E3E1D8] bg-white text-[#1B1F1A] dark:border-white/10 dark:bg-zinc-950 dark:text-white">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E3E1D8] bg-[#2F6B3F]/5 px-4 py-3 dark:border-white/10">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          <span className="rounded-full bg-[#2F6B3F]/10 px-2 py-1 text-[11px] font-medium text-[#2F6B3F]">{displayedCount}</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={exportRows} className="inline-flex h-8 items-center gap-1 rounded border border-[#E3E1D8] px-2 text-xs dark:border-white/15"><Download className="size-3.5" />Export CSV</button>
          <button type="button" onClick={onClose} aria-label="Close details panel" className="grid size-8 place-items-center rounded hover:bg-black/5 dark:hover:bg-white/10"><X className="size-4" /></button>
        </div>
      </header>

      {isJobList && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[#E3E1D8] px-3 py-2 dark:border-white/10">
          <label className="relative min-w-[180px] flex-1">
            <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[#5E6259]" />
            <input aria-label="Search jobs" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search jobs..." className="h-8 w-full rounded border border-[#E3E1D8] bg-transparent pl-7 pr-2 text-xs dark:border-white/15" />
          </label>
          <label className="flex items-center gap-1 text-xs">Group by
            <select aria-label="Group by" value={groupBy} onChange={(event) => setGroupBy(event.target.value as KpiGroupBy)} className="h-8 rounded border border-[#E3E1D8] bg-transparent px-2 dark:border-white/15">
              <option value="board">Board</option><option value="status">Status</option><option value="type">Type</option><option value="none">None</option>
            </select>
          </label>
          {(["all", "done", "open"] as const).map((filter) => (
            <button key={filter} type="button" aria-pressed={statusFilter === filter} onClick={() => setStatusFilter(filter)} className={`rounded-full border px-2.5 py-1 text-[10px] ${statusFilter === filter ? "border-[#2F6B3F] bg-[#2F6B3F] text-white" : "border-[#E3E1D8] text-[#5E6259] dark:border-white/15"}`}>
              {filter === "all" ? "All jobs" : filter === "done" ? "Completed / Uploaded" : "Open jobs"}
            </button>
          ))}
        </div>
      )}

      {id === "boards" ? (
        <div className="max-h-[300px] overflow-y-auto">
          <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,1fr)_90px_130px_70px] gap-2 border-b border-[#E3E1D8] bg-[#F6F5F1] px-3 py-2 text-[10px] font-semibold uppercase dark:border-white/10 dark:bg-zinc-900"><span>Board</span><span>Jobs</span><span>Latest received</span><span>Open</span></div>
          {boardRows.map((board) => (
            <div key={board.boardId} role="row" className="grid grid-cols-[minmax(0,1fr)_90px_130px_70px] items-center gap-2 border-b border-[#E3E1D8] px-3 py-2 text-xs dark:border-white/10">
              <span className="break-words">{board.boardName}</span><span>{board.jobCount}</span><span>{board.latestReceived ?? "—"}</span>
              <a href={board.recordId ? boardItemHref(board.boardSlug, board.boardId, [board.recordId]) : `/${encodeURIComponent(board.boardSlug || board.boardId)}`} className="inline-flex items-center gap-1 underline">Open <ExternalLink className="size-3" /></a>
            </div>
          ))}
        </div>
      ) : id === "skus" ? (
        <div className="max-h-[300px] overflow-y-auto">
          <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_90px] gap-2 border-b border-[#E3E1D8] bg-[#F6F5F1] px-3 py-2 text-[10px] font-semibold uppercase dark:border-white/10 dark:bg-zinc-900"><span>Job / Item</span><span>Board</span><span>SKUs</span></div>
          {jobs.map((job) => <div key={job.recordId} role="row" className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_90px] gap-2 border-b border-[#E3E1D8] px-3 py-2 text-xs dark:border-white/10"><span className="break-words">{job.title}</span><span className="break-words">{job.boardName}</span><span>{job.skuCount ?? 0}</span></div>)}
          <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_90px] gap-2 bg-[#2F6B3F]/5 px-3 py-2 text-xs font-semibold"><span>Total</span><span>{jobs.length} jobs</span><span>{skuTotal}</span></div>
        </div>
      ) : id === "turnaround" ? (
        <div className="max-h-[300px] overflow-y-auto">
          <p className="border-b border-[#E3E1D8] px-3 py-2 text-xs dark:border-white/10">Average: {avgTurnaroundDays === null ? "—" : `${avgTurnaroundDays.toFixed(1)}d`} · {includedTurnaround.length} jobs included</p>
          <div className={`sticky top-0 z-10 hidden gap-x-2 border-b border-[#E3E1D8] bg-white px-3 py-2 text-[10px] font-semibold uppercase dark:border-white/10 dark:bg-zinc-950 ${desktopJobGridClass} min-[900px]:grid`}>
            <span>Job / Item</span>{!allClientsSame && <span>Client</span>}<span>Board</span><span>Type</span><span>Status</span><span>Received</span><span>Uploaded / Due</span><span>Turnaround / Badge</span><span>Open</span>
          </div>
          <h4 className="bg-[#2F6B3F]/5 px-3 py-2 text-xs font-semibold">Included in average ({visibleIncludedTurnaround.length})</h4>
          {visibleIncludedTurnaround.map(renderJob)}
          <h4 className="bg-amber-500/10 px-3 py-2 text-xs font-semibold">Excluded ({visibleExcludedTurnaround.length})</h4>
          {visibleExcludedTurnaround.map(renderJob)}
        </div>
      ) : visibleJobs.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-[#5E6259]">{id === "inProgress" && jobs.length === 0 ? "No jobs in progress right now" : "No matching jobs."}</p>
      ) : (
        <div className="max-h-[300px] overflow-y-auto">
          <div className={`sticky top-0 z-10 hidden gap-x-2 border-b border-[#E3E1D8] bg-white px-3 py-2 text-[10px] font-semibold uppercase dark:border-white/10 dark:bg-zinc-950 ${desktopJobGridClass} min-[900px]:grid`}>
            <span>Job / Item</span>{!allClientsSame && <span>Client</span>}<span>Board</span><span>Type</span><span>Status</span><span>Received</span><span>Uploaded / Due</span><span>Turnaround / Badge</span><span>Open</span>
          </div>
          {[...groupedJobs.entries()].map(([groupName, groupJobs]) => (
            <React.Fragment key={groupName}>
              {groupBy !== "none" && <h4 className="border-b border-[#E3E1D8] bg-[#F6F5F1] px-3 py-1.5 text-xs font-semibold dark:border-white/10 dark:bg-zinc-900">{groupName} · {groupJobs.length}</h4>}
              {groupJobs.map(renderJob)}
            </React.Fragment>
          ))}
        </div>
      )}
    </section>
  );
}

function InlineAnalyticsDetails({
  open,
  title,
  data,
  items,
  onClose,
  countUnit = "jobs",
  className,
}: InlineAnalyticsDetailsProps) {
  const itemKey = JSON.stringify(items.map((item) => [
    item.item_id, item.job_name, item.board_name, item.job_type, item.status,
    item.received_at, item.completed_date, item.detail_note,
  ]));
  const [shown, setShown] = React.useState<{ title: string; data: OverviewDrilldownPayload; items: OverviewDrilldownItem[]; onClose: () => void; itemKey: string; countUnit: string } | null>({ title, data, items, onClose, itemKey, countUnit });
  const [animatedOpen, setAnimatedOpen] = React.useState(false);
  const panelRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => setAnimatedOpen(open), [open]);

  React.useEffect(() => {
    if (open && (!shown || shown.title !== title || shown.itemKey !== itemKey || shown.countUnit !== countUnit)) {
      setShown({ title, data, items, onClose, itemKey, countUnit });
    }
  }, [countUnit, data, itemKey, items, onClose, open, shown, title]);

  React.useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(() => setShown(null), 210);
    return () => window.clearTimeout(timer);
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel || panel.getBoundingClientRect().bottom <= window.innerHeight) return;
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      panel.scrollIntoView?.({ block: "end", behavior: reducedMotion ? "auto" : "smooth" });
    }, 210);
    return () => window.clearTimeout(timer);
  }, [open]);

  return (
    <div
      ref={panelRef}
      aria-hidden={!open}
      inert={!open}
      className={`overflow-hidden transition-[max-height,opacity] duration-200 ease-in-out motion-reduce:transition-none ${animatedOpen ? "mt-3 max-h-[900px] opacity-100" : "max-h-0 opacity-0"} ${className ?? ""}`}
    >
      {shown && (
        <OverviewDrilldownPanel
          data={{ ...shown.data, periodItems: shown.items, completedItems: shown.items.filter((item) => item.is_finished) }}
          activeTarget="boardsTouched"
          inline
          title={shown.title}
          countUnit={shown.countUnit}
          onClose={shown.onClose}
        />
      )}
    </div>
  );
}

export function Client360AnalyticsDashboard(props: Props) {
  const clientId = props.clientId ?? null;
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [data, setData] = React.useState<ClientAnalytics | null>(null);
  const [retryKey, setRetryKey] = React.useState(0);
  const [boardFilter, setBoardFilter] = React.useState<string[] | null>(props.selectedBoardIds ?? null);
  const [metric, setMetric] = React.useState<"jobs" | "skus">("jobs");
  const [expandedStatus, setExpandedStatus] = React.useState<string | null>(null);
  const [expandedType, setExpandedType] = React.useState<string | null>(null);
  const [openKpi, setOpenKpi] = React.useState<KpiKey | null>(null);
  const [expandedBoardSegment, setExpandedBoardSegment] = React.useState<{ boardId: string; status: string } | null>(null);
  const [expandedThroughputMonth, setExpandedThroughputMonth] = React.useState<string | null>(null);
  const [expandedActions, setExpandedActions] = React.useState<Set<string>>(() => new Set());
  const [kpiColumns, setKpiColumns] = React.useState(2);
  const expansionToggleRef = React.useRef<{ focus: () => void } | null>(null);
  const [hoveredSegment, setHoveredSegment] = React.useState<string | null>(null);
  const [boardSort, setBoardSort] = React.useState<"date" | "count">("date");

  const closeAllExpansions = React.useCallback(() => {
    setExpandedStatus(null);
    setExpandedType(null);
    setOpenKpi(null);
    setExpandedBoardSegment(null);
    setExpandedThroughputMonth(null);
    setExpandedActions(new Set());
    expansionToggleRef.current?.focus();
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(
        expandedStatus || expandedType || openKpi || expandedBoardSegment ||
        expandedThroughputMonth || expandedActions.size
      )) return;
      event.preventDefault();
      closeAllExpansions();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeAllExpansions, expandedActions, expandedBoardSegment, openKpi, expandedStatus, expandedThroughputMonth, expandedType]);

  React.useEffect(() => { setBoardFilter(props.selectedBoardIds ?? null); }, [props.selectedBoardIds]);

  React.useEffect(() => {
    const updateColumns = () => setKpiColumns(window.innerWidth >= 1536 ? 8 : window.innerWidth >= 768 ? 4 : 2);
    updateColumns();
    window.addEventListener("resize", updateColumns);
    return () => window.removeEventListener("resize", updateColumns);
  }, []);

  React.useEffect(() => {
    if (!clientId) { setData(null); setError(null); setLoading(false); return; }
    let cancelled = false;
    setLoading(true); setError(null);
    getClientAnalyticsAction({ clientId, boardIds: boardFilter })
      .then((result) => { if (!cancelled) { setData(result.error ? null : result.data); setError(result.error); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [clientId, boardFilter, retryKey]);

  if (!clientId) return <div className="rounded-[16px] border border-[#E3E1D8] bg-white p-[22px] text-[#5E6259]">Select a client to view their profile</div>;

  if (loading && !data) return (
    <div aria-label="Loading analytics" className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(min(100%,520px),1fr))]">
      {Array.from({ length: 7 }).map((_, i) => <div key={i} className="h-[340px] animate-pulse rounded-[16px] border border-[#E3E1D8] bg-white dark:bg-zinc-950" />)}
    </div>
  );
  if (error) return <div className="rounded-[16px] border border-[#E3E1D8] bg-white p-6"><p className="text-[#5E6259]">{error}</p><button className="mt-3 h-11 rounded-md bg-[#2F6B3F] px-4 text-white" onClick={() => setRetryKey((v) => v + 1)}>Retry</button></div>;

  const d = data ?? ({ kpis: { totalJobs: 0, inProgress: 0, done: 0, notStarted: 0, noStatus: 0, totalSkus: 0, totalImages: 0, avgTurnaroundDays: null, turnaroundUsed: 0, turnaroundExcluded: 0, shareOfStudioVolume: 0 }, statusBreakdown: [], jobTypeMix: [], jobs: [], jobsByBoard: [], skuByMonth: [], receivedVsCompletedByMonth: [], turnaroundByMonth: [], studioAvgTurnaroundDays: null, workloadByOwner: [], recentJobs: [], coverage: { withoutReceivedDate: 0, withoutUploadDate: 0 }, boardsContributing: [] } as ClientAnalytics);
  const k = d.kpis;
  const statusTotal = d.statusBreakdown.reduce((n, x) => n + x.count, 0);
  const throughput = d.receivedVsCompletedByMonth.map((x) => ({ month: x.month, jobs: x.received, skus: d.skuByMonth.find((s) => s.month === x.month)?.skus ?? 0 }));
  const boardOptions = d.jobsByBoard;
  const trendFootnote = (d.coverage.withoutReceivedDate > 0 || d.coverage.withoutUploadDate > 0)
    ? `${d.coverage.withoutReceivedDate} job(s) have no received date and ${d.coverage.withoutUploadDate} have no upload date; excluded from the received/completed monthly summary`
    : null;
  const throughputFootnote = d.coverage.withoutReceivedDate > 0
    ? `${d.coverage.withoutReceivedDate} job(s) have no received date; excluded from monthly totals`
    : null;
  const turnaroundFootnote = (d.coverage.withoutReceivedDate > 0 || d.coverage.withoutUploadDate > 0)
    ? "Jobs missing a received or upload date are excluded from turnaround"
    : null;
  const typeKey = (value: string) => (normalizeJobType(value) || value.trim()).toLowerCase();
  const jobTypeTotal = d.jobTypeMix.reduce((n, x) => n + x.count, 0);
  const multiTypeFootnote = jobTypeTotal > k.totalJobs ? "Some jobs have multiple types, so type counts can exceed Total jobs." : null;

  const chartTooltip = (active: boolean, payload: Array<{ payload?: unknown }> | undefined, kind: "status" | "type" | "throughput" | "owner") => {
    const rawSlice = payload?.[0]?.payload;
    if (!active || !rawSlice || typeof rawSlice !== "object") return null;
    const slice = rawSlice as Record<string, unknown>;
    const label = kind === "status" ? String(slice.status ?? "") : kind === "type" ? String(slice.jobType ?? "No value") : kind === "owner" ? String(slice.owner ?? "Unassigned") : String(slice.month ?? "");
    const count = Number(slice.count ?? slice[metric]) || 0;
    const total = kind === "status" ? k.totalJobs : kind === "type" ? jobTypeTotal : kind === "owner" ? d.workloadByOwner.reduce((sum, row) => sum + row.count, 0) : throughput.reduce((sum, row) => sum + row[metric], 0);
    const title = kind === "status" ? `Status: ${label}` : kind === "type" ? `Job type: ${label}` : kind === "owner" ? `Owner: ${label}` : `${metric === "jobs" ? "Jobs" : "SKUs"}: ${label}`;
    return (
      <div role="tooltip" className="rounded-md border border-[#E3E1D8] bg-white p-2 text-[12px] text-[#1B1F1A] shadow-md dark:border-white/10 dark:bg-zinc-900 dark:text-white">
        <div className="font-semibold">{title}</div>
        <div className="mt-1 text-[#5E6259]">{count} {kind === "throughput" && metric === "skus" ? "SKUs" : "jobs"} · {total ? Math.round((count / total) * 100) : 0}% of {total}</div>
      </div>
    );
  };

  const drilldownToday = new Date().toISOString().slice(0, 10);
  const drilldownDates = d.jobs.flatMap((job) => [job.receivedDate, job.uploadDate].filter((date): date is string => !!date)).sort();
  const drilldownItems: OverviewDrilldownItem[] = d.jobs.map((job) => {
    const status = normalizeAnalyticsStatus(job.status);
    const receivedTime = job.receivedDate ? Date.parse(`${job.receivedDate}T00:00:00Z`) : NaN;
    const uploadTime = job.uploadDate ? Date.parse(`${job.uploadDate}T00:00:00Z`) : NaN;
    const turnaround = Number.isFinite(receivedTime) && Number.isFinite(uploadTime) && uploadTime >= receivedTime
      ? Math.round((uploadTime - receivedTime) / 86400000)
      : null;
    return {
      item_id: job.recordId, job_name: job.title, client: job.client, workspace_id: "", workspace_name: "Workspace",
      board_id: job.boardId, board_slug: job.boardSlug, board_name: job.boardName, group_name: null,
      job_type: job.jobType, status: status === "No status" ? null : status, assignee_name: null,
      received_at: job.receivedDate, completed_date: job.uploadDate, turnaround_days: turnaround, due_date: job.dueDate,
      days_from_today: null, bucket: "No due date", priority: null, detail_note: null, sku_volume: job.skuCount ?? 1,
      is_finished: status === "Done", assigned_to_me: false, client_unmatched: false, client_raw: job.client,
      client_column_label: null,
    };
  });
  const itemsById = new Map(drilldownItems.map((item) => [item.item_id, item]));
  const itemsForJobs = (jobs: ClientAnalytics["jobs"]) => jobs.flatMap((job) => {
    const item = itemsById.get(job.recordId);
    return item ? [item] : [];
  });
  const drilldownPayload: OverviewDrilldownPayload = {
    range: { id: "client-jobs", label: "Client jobs", from: drilldownDates[0] ?? drilldownToday, to: drilldownDates[drilldownDates.length - 1] ?? drilldownToday, days: 1 },
    today: drilldownToday, periodItems: drilldownItems, todayItems: [], overdueItems: [], upcomingItems: [],
    boardsWithoutDueDate: [], boardsWithCompletionDate: [], boardsWithoutUploadDate: [], boardsWithoutUploadMapping: [],
    missingReceivedDate: [], unmatchedClients: [], aliasConflicts: [], completedItems: drilldownItems.filter((job) => job.is_finished),
    resolvedSummary: {
      jobsReceived: drilldownItems.length, jobsCompleted: drilldownItems.filter((job) => job.is_finished).length,
      clientsActive: 1, priorClientsActive: 0, boardsTouched: new Set(drilldownItems.map((job) => job.board_id)).size,
      busiestClient: null, turnaroundAvgDays: k.avgTurnaroundDays, turnaroundSample: k.turnaroundUsed, turnaroundExcluded: k.turnaroundExcluded,
      completedWithUpload: 0, completedReconciliation: { total: 0, receivedInPeriod: 0, receivedEarlier: 0, noReceivedDate: 0 },
      priorJobsReceived: 0, priorJobsCompleted: 0, priorBoardsTouched: 0, priorTurnaroundAvgDays: null, priorTurnaroundSample: 0,
      jobTypeSlices: [],
    },
    generatedAt: new Date().toISOString(),
  };
  const detailItemsForStatus = (status: string) => itemsForJobs(d.jobs.filter((job) => normalizeAnalyticsStatus(job.status) === status));
  const detailItemsForType = (type: string) => itemsForJobs(d.jobs.filter((job) =>
    type === "No value"
      ? isJobTypeCellEmpty(job.jobType)
      : !isJobTypeCellEmpty(job.jobType) &&
        (splitJobTypes(job.jobType).length ? splitJobTypes(job.jobType) : [job.jobType?.trim() ?? ""])
        .some((part) => typeKey(part) === typeKey(type)),
  ));
  const detailProps = (title: string, items: OverviewDrilldownItem[], close: () => void, open: boolean, countUnit = "jobs"): InlineAnalyticsDetailsProps => ({
    open,
    title: `${title} · ${items.length} ${items.length === 1 ? countUnit.replace(/s$/, "") : countUnit}`,
    data: drilldownPayload,
    items,
    countUnit,
    onClose: close,
  });
  const sortedBoards = [...d.jobsByBoard].sort((a, b) => boardSort === "date"
    ? (a.sortDate ?? "").localeCompare(b.sortDate ?? "") || a.boardName.localeCompare(b.boardName)
    : b.volume - a.volume || a.boardName.localeCompare(b.boardName));
  const jobsForStatus = (status: KpiKey) => d.jobs.filter((job) => {
    const normalized = normalizeAnalyticsStatus(job.status);
    return status === "done" ? normalized === "Done"
      : status === "inProgress" ? normalized === "In progress"
        : status === "notStarted" ? normalized === "Not started"
          : status === "noStatus" ? normalized === "No status"
            : true;
  });
  const boardKpiRows: KpiBoardRow[] = d.jobsByBoard.map((board) => {
    const boardJobs = d.jobs.filter((job) => job.boardId === board.boardId);
    return {
      boardId: board.boardId,
      boardName: board.boardName,
      boardSlug: boardJobs[0]?.boardSlug ?? null,
      jobCount: boardJobs.length,
      latestReceived: boardJobs.map((job) => job.receivedDate).filter((date): date is string => !!date).sort().at(-1) ?? null,
      recordId: boardJobs[0]?.recordId ?? null,
    };
  });
  const totalSkuCount = d.jobs.reduce((sum, job) => sum + (job.skuCount ?? 0), 0);
  const kpiCards: Array<{ id: KpiKey; label: string; value: string; subtitle: string; jobs: ClientAnalytics["jobs"] }> = [
    { id: "total", label: "Total jobs", value: String(d.jobs.length), subtitle: "All active jobs", jobs: d.jobs },
    { id: "done", label: "Done", value: String(jobsForStatus("done").length), subtitle: `${d.jobs.length ? Math.round(jobsForStatus("done").length / d.jobs.length * 100) : 0}% of jobs`, jobs: jobsForStatus("done") },
    { id: "inProgress", label: "In progress", value: String(jobsForStatus("inProgress").length), subtitle: "Active work", jobs: jobsForStatus("inProgress") },
    { id: "notStarted", label: "Not started", value: String(jobsForStatus("notStarted").length), subtitle: "Waiting to begin", jobs: jobsForStatus("notStarted") },
    { id: "noStatus", label: "No status", value: String(jobsForStatus("noStatus").length), subtitle: "Source status cell is empty", jobs: jobsForStatus("noStatus") },
    { id: "skus", label: "Total SKUs", value: String(totalSkuCount), subtitle: "Processed assets", jobs: d.jobs },
    { id: "boards", label: "Boards", value: String(boardKpiRows.length), subtitle: "Contributing boards", jobs: d.jobs },
    { id: "turnaround", label: "Avg turnaround", value: k.avgTurnaroundDays == null ? "—" : `${k.avgTurnaroundDays.toFixed(1)}d`, subtitle: k.avgTurnaroundDays == null ? (k.turnaroundExcluded ? `${k.turnaroundExcluded} job(s) excluded (missing/invalid dates)` : "Needs received + upload dates") : `Received to upload · ${k.turnaroundUsed} of ${d.jobs.length} jobs${k.turnaroundExcluded ? ` · ${k.turnaroundExcluded} excluded` : ""}`, jobs: d.jobs },
  ];
  const closeAndFocusToggle = (close: () => void) => {
    close();
    window.requestAnimationFrame(() => expansionToggleRef.current?.focus());
  };
  const openKpiCard = kpiCards.find((card) => card.id === openKpi) ?? null;
  const openKpiIndex = openKpiCard ? kpiCards.indexOf(openKpiCard) : -1;
  const openKpiRowEnd = openKpiIndex < 0
    ? -1
    : Math.min(kpiCards.length - 1, Math.floor(openKpiIndex / kpiColumns) * kpiColumns + kpiColumns - 1);

  return (
    <div className="space-y-5 bg-[#F6F5F1] dark:bg-zinc-950" style={{ "--accent": "#2F6B3F", "--muted": "#5E6259" } as React.CSSProperties}>
      <div className="flex flex-wrap gap-2" aria-label="Boards filter">
        <button className={`h-9 rounded-full border px-3 text-[13px] ${boardFilter === null ? "border-[#2F6B3F] bg-[#2F6B3F] text-white" : "border-[#E3E1D8] bg-white text-[#1B1F1A]"}`} onClick={() => setBoardFilter(null)}>All boards</button>
        {boardOptions.map((b) => (
          <button key={b.boardId} className={`h-9 rounded-full border px-3 text-[13px] ${boardFilter?.includes(b.boardId) ? "border-[#2F6B3F] bg-[#2F6B3F] text-white" : "border-[#E3E1D8] bg-white text-[#1B1F1A]"}`}
            onClick={() => setBoardFilter((prev) => prev === null ? [b.boardId] : prev.includes(b.boardId) ? (prev.filter((id) => id !== b.boardId).length ? prev.filter((id) => id !== b.boardId) : null) : [...prev, b.boardId])}>{b.boardName}</button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8" aria-label="Client analytics KPIs">
        {kpiCards.map((card, index) => {
          const expanded = openKpi === card.id;
          return (
            <React.Fragment key={card.id}>
              <div className={`min-h-[126px] rounded-[16px] border p-4 transition-colors dark:bg-zinc-950 ${expanded ? "border-[#2F6B3F] bg-[#2F6B3F]/[0.06] dark:border-[#4A8B5C]" : "border-[#E3E1D8] bg-white dark:border-white/10"}`}>
                <div className="flex items-start justify-between gap-1">
                  <div className="text-[11px] font-semibold uppercase text-[#5E6259]">{card.label}</div>
                  <button
                    ref={(element) => { if (element && expanded) expansionToggleRef.current = element; }}
                    type="button"
                    aria-expanded={expanded}
                    aria-controls="client-360-kpi-details"
                    aria-label={`${expanded ? "Hide" : "Details"} ${card.label}`}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-[10px] text-[#2F6B3F] hover:bg-[#2F6B3F]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2F6B3F]"
                    onClick={(event) => {
                      expansionToggleRef.current = event.currentTarget;
                      setOpenKpi(expanded ? null : card.id);
                    }}
                  >
                    {expanded ? "Hide" : "Details"}
                    <ChevronRight className={`size-3 transition-transform motion-reduce:transition-none ${expanded ? "-rotate-90" : "rotate-90"}`} />
                  </button>
                </div>
                <div className="mt-2 text-[40px] leading-none" style={{ fontFamily: "var(--font-dm-serif), Georgia, serif" }}>{card.value}</div>
                <div className="mt-2 text-[13px] text-[#5E6259]">{card.subtitle}</div>
              </div>
              {index === openKpiRowEnd && openKpiCard && (
                <div id="client-360-kpi-details" className="relative col-span-full" style={{
                  "--caret-2": `${((openKpiIndex % 2) + 0.5) * 50}%`,
                  "--caret-4": `${((openKpiIndex % 4) + 0.5) * 25}%`,
                  "--caret-8": `${((openKpiIndex % 8) + 0.5) * 12.5}%`,
                } as React.CSSProperties}>
                  <span aria-hidden="true" className="absolute top-1 z-10 size-3 -translate-y-1/2 rotate-45 border-l border-t border-[#E3E1D8] bg-white dark:border-white/10 dark:bg-zinc-950 left-[var(--caret-2)] md:left-[var(--caret-4)] 2xl:left-[var(--caret-8)]" />
                  <KpiDetailsPanel
                    key={openKpiCard.id}
                    id={openKpiCard.id}
                    title={openKpiCard.label}
                    jobs={openKpiCard.jobs}
                    boardRows={boardKpiRows}
                    avgTurnaroundDays={k.avgTurnaroundDays}
                    onClose={() => closeAndFocusToggle(() => setOpenKpi(null))}
                  />
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      <section className="rounded-[16px] border border-[#E3E1D8] bg-white p-[22px] dark:border-white/10 dark:bg-zinc-950">
        <h2 className="text-[16px] font-semibold">Next Best Actions</h2>
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
          {(props.nextBestActions ?? []).length ? props.nextBestActions!.map((action) => (
            <div key={action.id} className="rounded-lg border border-[#E3E1D8] p-3 dark:border-white/10">
              <div className="flex items-start justify-between gap-2">
                <a
                  href={action.jobs.length ? boardItemHref(d.jobs.find((job) => job.recordId === action.jobs[0].recordId)?.boardSlug, action.jobs[0].boardId, action.jobs.map((job) => job.recordId)) : undefined}
                  aria-label={`Open ${action.jobs[0]?.boardName ?? action.title}, job not yet done`}
                  tabIndex={action.jobs.length ? 0 : -1}
                  className="min-w-0 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2F6B3F]"
                >
                  <div className="text-[13px] font-semibold">{action.title}</div>
                  <div className="mt-1 text-[12px] text-[#5E6259]">{action.reason}</div>
                </a>
                <button
                  type="button"
                  aria-expanded={expandedActions.has(action.id)}
                  onClick={(event) => {
                    expansionToggleRef.current = event.currentTarget;
                    setExpandedActions((current) => {
                      const next = new Set(current);
                      if (next.has(action.id)) next.delete(action.id);
                      else next.add(action.id);
                      return next;
                    });
                  }}
                  className="shrink-0 rounded px-1 text-[10px] text-[#2F6B3F] hover:bg-[#2F6B3F]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2F6B3F]"
                >
                  {expandedActions.has(action.id) ? "Hide ⌃" : "Details ⌄"}
                </button>
              </div>
              <div aria-hidden={!expandedActions.has(action.id)} inert={!expandedActions.has(action.id)} className={`grid transition-[grid-template-rows,opacity] duration-200 motion-reduce:transition-none ${expandedActions.has(action.id) ? "mt-2 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                <ul className="min-h-0 overflow-hidden text-[11px] text-[#5E6259]">
                  {action.jobs.map((pending) => {
                    const job = d.jobs.find((candidate) => candidate.recordId === pending.recordId);
                    return <li key={pending.recordId} className="py-1">{pending.title} · {normalizeAnalyticsStatus(job?.status)} · {job?.jobType || "No value"}</li>;
                  })}
                </ul>
              </div>
            </div>
          )) : <div className="col-span-full text-[13px] text-[#5E6259]">No next best actions.</div>}
        </div>
      </section>

      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 520px), 1fr))" }}>
        <Card title="Jobs by board" description="Completed and remaining jobs per board" ariaLabel={`Jobs by board: ${d.jobsByBoard.map((x) => `${x.boardName}: ${x.done} done, ${x.inProgress} in progress, ${x.notStarted} not started, ${x.noStatus} no status`).join("; ")}`} empty={!d.jobsByBoard.length}
          details={detailProps(
            `${expandedBoardSegment?.status ?? ""} · ${d.jobsByBoard.find((board) => board.boardId === expandedBoardSegment?.boardId)?.boardName ?? ""}`,
            expandedBoardSegment ? itemsForJobs(d.jobs.filter((job) => job.boardId === expandedBoardSegment.boardId && normalizeAnalyticsStatus(job.status) === expandedBoardSegment.status)) : [],
            () => closeAndFocusToggle(() => setExpandedBoardSegment(null)),
            !!expandedBoardSegment,
          )}
          footnotes={<div className="space-y-1">
            <div>Received {d.receivedVsCompletedByMonth.reduce((n, x) => n + x.received, 0)}, completed {d.receivedVsCompletedByMonth.reduce((n, x) => n + x.completed, 0)}.</div>
            {trendFootnote && <div>{trendFootnote}</div>}
          </div>}>
          <div className="flex h-full flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2 text-[10px]">
                {Object.entries(STATUS_COLORS).map(([label, color]) => <span key={label} className="inline-flex items-center gap-1"><i className="size-2 rounded-sm" style={{ backgroundColor: color }} />{label}</span>)}
              </div>
              <button type="button" className="rounded border border-[#E3E1D8] px-2 py-1 text-[11px]" aria-pressed={boardSort === "count"} onClick={() => setBoardSort((sort) => sort === "date" ? "count" : "date")}>
                Sort: {boardSort === "date" ? "date" : "job count"}
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
              {sortedBoards.map((board) => {
                const pending = board.inProgress + board.notStarted + board.noStatus;
                const segments = [
                  { status: "Done", count: board.done },
                  { status: "In progress", count: board.inProgress },
                  { status: "Not started", count: board.notStarted },
                  { status: "No status", count: board.noStatus },
                ];
                return (
                  <div key={board.boardId} className="grid grid-cols-[minmax(90px,130px)_1fr_28px] items-center gap-2 text-[11px]">
                    <span className="truncate" title={board.boardName}>{board.boardName}</span>
                    <span className={`whitespace-nowrap text-[10px] ${pending ? "text-orange-700 dark:text-orange-300" : "text-green-700 dark:text-green-300"}`} aria-label={pending ? `${pending} jobs pending or without status on ${board.boardName}` : `All jobs done on ${board.boardName}`} title={pending ? `${pending} pending` : "All jobs done"}>
                      {pending ? `↓ ${pending} pending` : "✓ ↑ all done"}
                    </span>
                    <span className="text-right font-semibold tabular-nums">{board.volume}</span>
                    <div className="col-span-3 flex h-5 overflow-visible rounded bg-[#F0F0EC] dark:bg-zinc-800">
                      {segments.filter((segment) => segment.count > 0).map((segment) => {
                        const segmentKey = `board:${board.boardId}:${segment.status}`;
                        const percentage = board.volume ? Math.round(segment.count / board.volume * 100) : 0;
                        const dimmed = hoveredSegment !== null && hoveredSegment !== segmentKey;
                        const isExpanded = expandedBoardSegment?.boardId === board.boardId && expandedBoardSegment.status === segment.status;
                        return (
                          <button key={segment.status} type="button"
                            className="group relative h-full min-w-0 transition-opacity focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-black dark:focus-visible:outline-white"
                            style={{ width: `${segment.count / board.volume * 100}%`, backgroundColor: STATUS_COLORS[segment.status], opacity: dimmed ? 0.45 : 1 }}
                            aria-label={`Board: ${board.boardName} · ${segment.status}, ${segment.count} jobs · ${percentage}% of ${board.volume}`}
                            aria-expanded={isExpanded}
                            onClick={(event) => {
                              expansionToggleRef.current = event.currentTarget;
                              setExpandedBoardSegment(isExpanded ? null : { boardId: board.boardId, status: segment.status });
                            }}
                            onMouseEnter={() => setHoveredSegment(segmentKey)} onMouseLeave={() => setHoveredSegment(null)}
                            onFocus={() => setHoveredSegment(segmentKey)} onBlur={() => setHoveredSegment(null)}>
                            <span role="tooltip" className="pointer-events-none absolute bottom-full left-0 z-30 mb-1 hidden min-w-max rounded border border-[#E3E1D8] bg-white px-2 py-1 text-left text-[11px] text-[#1B1F1A] shadow-md group-hover:block group-focus:block dark:border-white/10 dark:bg-zinc-900 dark:text-white">
                              Board: {board.boardName} · {segment.status}<br />{segment.count} jobs · {percentage}% of {board.volume}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Card>

        <Card title="Monthly production throughput" description="Jobs or SKUs per month" ariaLabel={`Monthly production throughput. ${throughput.map((x)=>`${x.month} ${metric} ${x[metric]}`).join("; ")}`}
          details={detailProps(
            expandedThroughputMonth ? `${expandedThroughputMonth} throughput` : "Monthly throughput",
            expandedThroughputMonth ? itemsForJobs(d.jobs.filter((job) =>
              job.receivedDate?.slice(0, 7) === expandedThroughputMonth && (metric === "jobs" || (job.skuCount ?? 0) > 0),
            )) : [],
            () => closeAndFocusToggle(() => setExpandedThroughputMonth(null)),
            !!expandedThroughputMonth,
          )}
          footnotes={throughputFootnote ? <div className="text-[11px] text-[#5E6259]">{throughputFootnote}</div> : null}>
          <div className="relative h-full">
            <div className="absolute z-10">
              <button className={`h-9 rounded-l-md border px-3 ${metric==="jobs"?"bg-[#2F6B3F] text-white":"bg-white"}`} onClick={()=>setMetric("jobs")}>Jobs</button>
              <button className={`h-9 rounded-r-md border px-3 ${metric==="skus"?"bg-[#2F6B3F] text-white":"bg-white"}`} onClick={()=>setMetric("skus")}>SKUs</button>
            </div>
            <div className="h-full pt-10"><ResponsiveContainer width="100%" height="100%"><BarChart accessibilityLayer data={throughput}><CartesianGrid stroke="#E3E1D8" strokeDasharray="3 3" /><XAxis dataKey="month" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip content={(props: { active?: boolean; payload?: Array<{ payload?: unknown }> }) => chartTooltip(!!props.active, props.payload, "throughput")} /><Bar dataKey={metric} fill={metric==="jobs"?"#2F6B3F":"#4B54B5"} label={{ position:"top", fill:"#1B1F1A", fontSize:11 }} onMouseEnter={(item) => setHoveredSegment(`throughput:${String(item.month)}`)} onMouseLeave={() => setHoveredSegment(null)}>{throughput.map((item) => <Cell key={item.month} fillOpacity={hoveredSegment && hoveredSegment !== `throughput:${item.month}` ? 0.45 : 1} tabIndex={0} role="button" aria-expanded={expandedThroughputMonth === item.month} aria-label={`${metric} ${item.month}: ${item[metric]}`} onClick={(event: React.MouseEvent<SVGElement>) => {
              expansionToggleRef.current = event.currentTarget;
              setExpandedThroughputMonth((month) => month === item.month ? null : item.month);
            }} onKeyDown={(event: React.KeyboardEvent<SVGElement>) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                expansionToggleRef.current = event.currentTarget;
                setExpandedThroughputMonth((month) => month === item.month ? null : item.month);
              }
            }} onFocus={(event: React.FocusEvent<SVGElement>) => {
              expansionToggleRef.current = event.currentTarget;
              setHoveredSegment(`throughput:${item.month}`);
            }} onBlur={() => setHoveredSegment(null)} />)}</Bar></BarChart></ResponsiveContainer></div>
          </div>
        </Card>

        <Card title="Status breakdown" description={`${statusTotal} jobs`} ariaLabel={`Status breakdown: ${d.statusBreakdown.map((x)=>`${x.status==="Other"?"No status":x.status} ${x.count}`).join("; ")}`} empty={!d.statusBreakdown.length}
          details={detailProps(expandedStatus ?? "", expandedStatus ? detailItemsForStatus(expandedStatus) : [], () => closeAndFocusToggle(() => setExpandedStatus(null)), !!expandedStatus)}>
          <div className="flex h-full items-center">
            <div className="relative h-full w-[55%]">
              <ResponsiveContainer width="100%" height="100%"><PieChart accessibilityLayer>
                <Pie data={d.statusBreakdown.map((x) => ({ ...x, status: x.status === "Other" ? "No status" : x.status }))} dataKey="count" nameKey="status" innerRadius={58} outerRadius={85}>
                  {d.statusBreakdown.map((slice) => {
                    const status = slice.status === "Other" ? "No status" : slice.status;
                    const segmentKey = `status:${status}`;
                    return <Cell key={status} fill={STATUS_COLORS[status] ?? "#4B54B5"} fillOpacity={hoveredSegment && hoveredSegment !== segmentKey ? 0.45 : 1} tabIndex={0} role="button" aria-expanded={expandedStatus === status} aria-label={`Status: ${status}, ${slice.count} jobs · ${k.totalJobs ? Math.round(slice.count / k.totalJobs * 100) : 0}% of ${k.totalJobs}`} onClick={(event: React.MouseEvent<SVGElement>) => {
                      expansionToggleRef.current = event.currentTarget;
                      setExpandedStatus((current) => current === status ? null : status);
                    }} onKeyDown={(event: React.KeyboardEvent<SVGElement>) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        expansionToggleRef.current = event.currentTarget;
                        setExpandedStatus((current) => current === status ? null : status);
                      }
                    }} onMouseEnter={() => setHoveredSegment(segmentKey)} onMouseLeave={() => setHoveredSegment(null)} onFocus={(event: React.FocusEvent<SVGElement>) => {
                      expansionToggleRef.current = event.currentTarget;
                      setHoveredSegment(segmentKey);
                    }} onBlur={() => setHoveredSegment(null)} />;
                  })}
                </Pie>
                <Tooltip content={(props: { active?: boolean; payload?: Array<{ payload?: unknown }> }) => chartTooltip(!!props.active, props.payload, "status")} />
              </PieChart></ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[28px] font-semibold">{statusTotal}</div>
            </div>
            <div className="max-h-[220px] w-[45%] space-y-1 overflow-y-auto pr-1">
              {d.statusBreakdown.map((slice) => {
                const status = slice.status === "Other" ? "No status" : slice.status;
                const expanded = expandedStatus === status;
                return <button key={status} type="button" aria-expanded={expanded} onClick={(event) => {
                  expansionToggleRef.current = event.currentTarget;
                  setExpandedStatus(expanded ? null : status);
                }} className="flex w-full items-center justify-between gap-1 rounded px-1 py-1 text-left text-[11px] hover:bg-black/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2F6B3F] dark:hover:bg-white/5">
                  <span className="flex min-w-0 items-center gap-1"><ChevronRight className={`size-3 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`} /><i className="size-2 shrink-0 rounded-full" style={{ backgroundColor: STATUS_COLORS[status] }} /><span className="truncate">{status}</span></span>
                  <b className="shrink-0">{slice.count} · {k.totalJobs ? Math.round(slice.count / k.totalJobs * 100) : 0}%</b>
                </button>;
              })}
            </div>
          </div>
        </Card>

        <Card title="Job type mix" description="Distribution by job type" ariaLabel={`Job type mix: ${d.jobTypeMix.map((x)=>`${x.jobType||"No value"} ${x.count}`).join("; ")}`} empty={!d.jobTypeMix.length} footnotes={multiTypeFootnote}
          details={detailProps(expandedType ?? "", expandedType ? detailItemsForType(expandedType) : [], () => closeAndFocusToggle(() => setExpandedType(null)), !!expandedType)}>
          <div className="flex h-full items-center">
            <div className="h-full w-[55%]"><ResponsiveContainer width="100%" height="100%"><PieChart accessibilityLayer>
              <Pie data={d.jobTypeMix} dataKey="count" nameKey="jobType" innerRadius={58} outerRadius={85}>
                {d.jobTypeMix.map((slice, index) => {
                  const label = slice.jobType || "No value";
                  const segmentKey = `type:${label}`;
                  return <Cell key={label} fill={sliceColor(index, label)} fillOpacity={hoveredSegment && hoveredSegment !== segmentKey ? 0.45 : 1} tabIndex={0} role="button" aria-expanded={expandedType === label} aria-label={`Job type: ${label}, ${slice.count} jobs · ${jobTypeTotal ? Math.round(slice.count / jobTypeTotal * 100) : 0}% of ${jobTypeTotal}`} onClick={(event: React.MouseEvent<SVGElement>) => {
                    expansionToggleRef.current = event.currentTarget;
                    setExpandedType((current) => current === label ? null : label);
                  }} onKeyDown={(event: React.KeyboardEvent<SVGElement>) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      expansionToggleRef.current = event.currentTarget;
                      setExpandedType((current) => current === label ? null : label);
                    }
                  }} onMouseEnter={() => setHoveredSegment(segmentKey)} onMouseLeave={() => setHoveredSegment(null)} onFocus={(event: React.FocusEvent<SVGElement>) => {
                    expansionToggleRef.current = event.currentTarget;
                    setHoveredSegment(segmentKey);
                  }} onBlur={() => setHoveredSegment(null)} />;
                })}
              </Pie>
              <Tooltip content={(props: { active?: boolean; payload?: Array<{ payload?: unknown }> }) => chartTooltip(!!props.active, props.payload, "type")} />
            </PieChart></ResponsiveContainer></div>
            <div className="max-h-[210px] w-[45%] space-y-1 overflow-y-auto pr-1">
              {d.jobTypeMix.map((slice, index) => {
                const label = slice.jobType || "No value";
                const expanded = expandedType === label;
                return <button key={label} type="button" aria-expanded={expanded} onClick={(event) => {
                  expansionToggleRef.current = event.currentTarget;
                  setExpandedType(expanded ? null : label);
                }} className="flex w-full items-center justify-between gap-1 rounded px-1 py-1 text-left text-[11px] hover:bg-black/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2F6B3F] dark:hover:bg-white/5">
                  <span className="flex min-w-0 items-center gap-1"><ChevronRight className={`size-3 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`} /><i className="size-2 shrink-0 rounded-full" style={{ backgroundColor: sliceColor(index, label) }} /><span className="min-w-0 truncate">{label}{label === "No value" && <small className="ml-1 block text-[9px] text-[#5E6259]">Source cell is empty</small>}</span></span>
                  <b className="shrink-0">{slice.count} · {jobTypeTotal ? Math.round(slice.count / jobTypeTotal * 100) : 0}%</b>
                </button>;
              })}
            </div>
          </div>
        </Card>
        <Card title="Avg turnaround by month" description="Client and studio average" ariaLabel={`Average turnaround by month: ${d.turnaroundByMonth.map((x)=>`${x.month} ${x.avgDays??"no data"} days`).join("; ")}; studio average ${d.studioAvgTurnaroundDays??"no data"} days`} empty={!d.turnaroundByMonth.length} footnotes={turnaroundFootnote ? <div className="text-[11px] text-[#5E6259]">{turnaroundFootnote}</div> : null}>
          <ResponsiveContainer width="100%" height="100%"><LineChart data={d.turnaroundByMonth}><CartesianGrid stroke="#E3E1D8" strokeDasharray="3 3" /><XAxis dataKey="month" tick={{fontSize:11}} /><YAxis tick={{fontSize:11}} /><Tooltip /><Line type="monotone" dataKey="avgDays" connectNulls={false} stroke="#2F6B3F" strokeWidth={2} name={`Client ${d.turnaroundByMonth.at(-1)?.avgDays?.toFixed(1)??""}`} /><Line type="monotone" dataKey={() => d.studioAvgTurnaroundDays} stroke="#4B54B5" strokeDasharray="2 4" name={`Studio ${d.studioAvgTurnaroundDays?.toFixed(1)??"—"}d`} /></LineChart></ResponsiveContainer>
        </Card>

        <Card title="Workload by owner" description="Jobs by assigned owner" ariaLabel={`Workload by owner: ${d.workloadByOwner.map((x)=>`${x.owner||"Unassigned"} ${x.count}`).join("; ")}`} empty={!d.workloadByOwner.length}>
          <ResponsiveContainer width="100%" height="100%"><BarChart accessibilityLayer layout="vertical" data={d.workloadByOwner}><CartesianGrid stroke="#E3E1D8" horizontal={false} /><XAxis type="number" allowDecimals={false} tick={{fontSize:11}} /><YAxis type="category" dataKey="owner" width={120} tick={{fontSize:11}} /><Tooltip content={(props: { active?: boolean; payload?: Array<{ payload?: unknown }> }) => chartTooltip(!!props.active, props.payload, "owner")} /><Bar dataKey="count" name="Jobs" fill="#4B54B5" label={{position:"right",fill:"#1B1F1A",fontSize:11}}>{d.workloadByOwner.map((owner) => <Cell key={owner.owner} fillOpacity={hoveredSegment && hoveredSegment !== `owner:${owner.owner}` ? 0.45 : 1} tabIndex={0} aria-label={`Owner: ${owner.owner}, ${owner.count} jobs`} onFocus={() => setHoveredSegment(`owner:${owner.owner}`)} onBlur={() => setHoveredSegment(null)} onMouseEnter={() => setHoveredSegment(`owner:${owner.owner}`)} onMouseLeave={() => setHoveredSegment(null)} />)}</Bar></BarChart></ResponsiveContainer>
        </Card>
      </div>

      <section className="rounded-[16px] border border-[#E3E1D8] bg-white p-[22px] dark:border-white/10 dark:bg-zinc-950">
        <div className="flex items-center justify-between"><div><h2 className="text-[16px] font-semibold">Recent jobs</h2><p className="mt-1 text-[13px] text-[#5E6259]">Latest 10 jobs</p></div></div>
        <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-[13px]"><thead className="border-b border-[#E3E1D8] text-[11px] uppercase text-[#5E6259]"><tr><th className="py-3">Job</th><th>Board</th><th>Job type</th><th>Latest activity</th><th>Status</th></tr></thead><tbody>{d.recentJobs.length ? d.recentJobs.map((job, index) => {
          const target = d.jobs.find((candidate) => candidate.title === job.name && candidate.boardName === job.board);
          return <tr key={`${job.name}-${index}`} className="border-b border-[#E3E1D8]">
            <td className="py-3 font-medium">{target ? <a className="underline-offset-2 hover:underline" href={boardItemHref(target.boardSlug, target.boardId, [target.recordId])}>{job.name}</a> : job.name}</td>
            <td>{job.board}</td><td>{job.jobType || "No value"}</td><td>{job.uploadDate || job.receivedDate || "—"}</td>
            <td><span className="rounded-full bg-[#E9F0EA] px-2 py-1 text-[#2F6B3F]">{normalizeAnalyticsStatus(job.status)}</span></td>
          </tr>;
        }) : <tr><td colSpan={5} className="py-8 text-center text-[#5E6259]">No data for this client in the selected boards</td></tr>}</tbody></table></div>
      </section>
    </div>
  );
}

export default Client360AnalyticsDashboard;
