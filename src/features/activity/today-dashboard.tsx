"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  Activity,
  Building2,
  CalendarDays,
  Check,
  ChevronRight,
  RefreshCw,
  Users,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/shared/skeleton";
import { WorkspaceScopeSelect } from "@/components/shared/workspace-scope-select";
import { boardItemHref } from "@/features/boards/engine/record-deep-link";
import { useUser } from "@/lib/user-context";
import { useWorkspace } from "@/lib/workspace-context";
import { cn } from "@/lib/utils";
import { useWorkspaceScope } from "@/features/workspaces/use-workspace-scope";
import type {
  ActivityDateColumn,
  TodayActivityBreakdown,
  TodayActivityJob,
} from "./today-types";
import { useTodayActivity } from "./use-today-activity";

const STORAGE_KEY_PREFIX = "pwti_activity_today_columns_v1";

type FilterType = "workspace" | "board" | "client";
type ActiveFilters = Partial<Record<FilterType, { id: string; label: string }>>;

function defaultColumnSelection(columns: ActivityDateColumn[]): string[] {
  const preferred = columns.filter((column) => /received|due/i.test(column.name));
  const detected = columns.filter((column) => column.detected);
  return (preferred.length ? preferred : detected.length ? detected : columns)
    .map((column) => column.key);
}

function getClientGroupId(job: TodayActivityJob): string {
  if (job.clientId) return job.clientId;
  if (job.clientName) {
    return `name:${job.clientName.trim().replace(/\s+/g, " ").toLocaleLowerCase()}`;
  }
  return "__no_client__";
}

function statusPriority(status: string | null): number {
  if (!status) return 1;
  if (/complete|done|upload|deliver|closed/i.test(status)) return 2;
  return 0;
}

function sortJobs(jobs: TodayActivityJob[]): TodayActivityJob[] {
  return [...jobs].sort(
    (a, b) =>
      statusPriority(a.status) - statusPriority(b.status) ||
      (a.dueAt ?? "").localeCompare(b.dueAt ?? "") ||
      a.name.localeCompare(b.name),
  );
}

function formatToday(day: string): string {
  const date = new Date(`${day}T12:00:00+05:30`);
  return `Today: ${new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "short",
    day: "2-digit",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(date)}`;
}

function KpiSkeleton() {
  return (
    <Card className="p-5">
      <Skeleton.Base className="h-4 w-28" />
      <Skeleton.Base className="mt-4 h-8 w-20" />
      <Skeleton.Base className="mt-3 h-3 w-36" />
    </Card>
  );
}

function BreakdownSkeleton() {
  return (
    <Card className="border-border/60 p-5 shadow-none sm:p-6">
      <Skeleton.Base className="h-5 w-32" />
      <div className="mt-6 space-y-4">
        {Array.from({ length: 4 }, (_, row) => (
          <Skeleton.Base key={row} className="h-5 w-full" />
        ))}
      </div>
    </Card>
  );
}

function TableSkeleton() {
  return (
    <Card className="border-border/60 shadow-none">
      <div className="px-5 pt-5 sm:px-6">
        <Skeleton.Base className="h-5 w-20" />
      </div>
      <CardContent className="p-0 pt-4">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead className="border-y bg-muted/30">
              <tr>
                <th className="px-4 py-3" /><th className="hidden px-4 py-3 md:table-cell" /><th className="hidden px-4 py-3 md:table-cell" /><th className="w-8 px-3 py-3" />
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 5 }, (_, row) => (
                <Skeleton.TableRow key={row} cols={4} />
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function BreakdownCard({
  title,
  icon: Icon,
  items,
  activeFilters,
  filterType,
  onSelect,
}: {
  title: string;
  icon: typeof Building2;
  items: TodayActivityBreakdown[];
  activeFilters: ActiveFilters;
  filterType: FilterType;
  onSelect: (item: TodayActivityBreakdown) => void;
}) {
  const max = Math.max(1, ...items.map((item) => item.jobs));
  return (
    <Card className="border-border/60 p-5 shadow-none sm:p-6">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
        {title}
      </h2>
      <div className="mt-5 space-y-3">
        {items.length ? items.map((item) => {
          const selected = activeFilters[filterType]?.id === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={selected}
              aria-label={`Filter jobs by ${title === "By board" ? "board" : "client"} ${item.name}: ${item.jobs} jobs`}
              onClick={() => onSelect(item)}
              className={cn(
                "focus-visible:ring-ring flex w-full items-center gap-3 rounded-md p-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-2",
                selected ? "bg-primary/10 text-primary" : "hover:bg-muted/70",
              )}
            >
              <span className="w-28 shrink-0 truncate font-medium sm:w-36">
                <span className="block truncate">{item.name}</span>
                {filterType === "board" && item.workspaceName ? (
                  <span className="block truncate text-xs font-normal text-muted-foreground">
                    {item.workspaceName}
                  </span>
                ) : null}
              </span>
              <span className="bg-muted h-2 min-w-0 flex-1 overflow-hidden rounded-full">
                <span
                  className={cn("block h-full rounded-full", selected ? "bg-primary" : "bg-primary/60")}
                  style={{ width: `${Math.max(4, (item.jobs / max) * 100)}%` }}
                />
              </span>
              <span className="w-10 shrink-0 text-right tabular-nums text-muted-foreground">
                {item.jobs}
              </span>
            </button>
          );
        }) : (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <span className="text-xl font-bold tabular-nums">0</span>
              <span className="bg-muted h-2 min-w-0 flex-1 overflow-hidden rounded-full">
                <span className="block h-full rounded-full bg-primary/60" style={{ width: "0%" }} />
              </span>
              <span className="w-10 shrink-0 text-right tabular-nums text-muted-foreground">0</span>
            </div>
            <p className="text-sm text-muted-foreground">No matching jobs today.</p>
          </div>
        )}
      </div>
    </Card>
  );
}

function JobRow({
  job,
  onOpen,
  showWorkspace,
}: {
  job: TodayActivityJob;
  onOpen: () => void;
  showWorkspace: boolean;
}) {
  const jobHref = boardItemHref(job.boardSlug, job.boardId, [job.id]);
  const clientHref = `/client-360?client=${encodeURIComponent(job.clientId || job.clientName || "")}`;
  const boardHref = `/${encodeURIComponent(job.boardSlug || job.boardId)}`;
  const clientLink = job.clientName ? (
    <Link
      href={clientHref}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => event.stopPropagation()}
      className="hover:text-primary hover:underline"
    >
      {job.clientName}
    </Link>
  ) : (
    <span>No client</span>
  );

  return (
    <>
      <tr
        role="link"
        tabIndex={0}
        aria-label={`Open job ${job.name} on ${job.boardName}`}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a")) return;
          onOpen();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onOpen();
          }
        }}
        className="group cursor-pointer border-b last:border-0 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <td className="px-4 py-3 align-top">
          <Link className="font-medium hover:text-primary hover:underline" href={jobHref}>
            {job.name}
          </Link>
          <div className="mt-1 hidden text-xs text-muted-foreground md:block">
            {clientLink}
            <span className="mx-1.5">·</span>
            {showWorkspace ? (
              <>
                <Link
                  href={`/workspaces/${encodeURIComponent(job.workspaceId)}/overview`}
                  onClick={(event: MouseEvent<HTMLAnchorElement>) => event.stopPropagation()}
                  className="hover:text-primary hover:underline"
                >
                  {job.workspaceName}
                </Link>
                <span className="mx-1.5">·</span>
              </>
            ) : null}
            <Link
              href={boardHref}
              onClick={(event: MouseEvent<HTMLAnchorElement>) => event.stopPropagation()}
              className="hover:text-primary hover:underline"
            >
              {job.boardName}
            </Link>
          </div>
          <div className="mt-1 space-y-1 text-xs text-muted-foreground md:hidden">
            <Badge variant="secondary">{job.status || "Unspecified"}</Badge>
            <div className="truncate">
              {clientLink}
              <span className="mx-1.5">·</span>
              {showWorkspace ? (
                <>
                  <Link
                    href={`/workspaces/${encodeURIComponent(job.workspaceId)}/overview`}
                    onClick={(event: MouseEvent<HTMLAnchorElement>) => event.stopPropagation()}
                    className="hover:text-primary hover:underline"
                  >
                    {job.workspaceName}
                  </Link>
                  <span className="mx-1.5">·</span>
                </>
              ) : null}
              <Link
                href={boardHref}
                onClick={(event: MouseEvent<HTMLAnchorElement>) => event.stopPropagation()}
                className="hover:text-primary hover:underline"
              >
                {job.boardName}
              </Link>
            </div>
            <div className="flex flex-wrap gap-1">
              <span className="sr-only">Matched on</span>
              {job.matchedColumns.map((column) => (
                <Badge key={column.id} variant="outline" className="font-normal">
                  {column.label}
                </Badge>
              ))}
            </div>
          </div>
        </td>
        <td className="hidden px-4 py-3 align-top md:table-cell">
          <Badge variant="secondary">{job.status || "Unspecified"}</Badge>
        </td>
        <td className="hidden px-4 py-3 align-top md:table-cell">
          <div className="flex flex-wrap gap-1">
            {job.matchedColumns.map((column) => (
              <Badge key={column.id} variant="outline" className="font-normal">
                {column.label}
              </Badge>
            ))}
          </div>
        </td>
        <td className="w-8 px-3 py-3 text-right align-top text-muted-foreground">
          <ChevronRight className="inline size-4" aria-hidden="true" />
        </td>
      </tr>
    </>
  );
}

export function TodayActivityDashboard() {
  const router = useRouter();
  const { user, loading: userLoading } = useUser();
  const { activeWorkspaceId } = useWorkspace();
  const {
    scopeId,
    workspaces: scopeWorkspaces,
    loading: workspacesLoading,
    initialized: scopeInitialized,
    invalidScope,
    setWorkspaceScope,
  } = useWorkspaceScope();
  const [selectedColumnIds, setSelectedColumnIds] = useState<string[] | null>(null);
  const [preferenceLoaded, setPreferenceLoaded] = useState(false);
  const [activeFilters, setActiveFilters] = useState<ActiveFilters>({});
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [firstRenderedAt] = useState(Date.now());
  const selectionScopeRef = useRef(scopeId);
  const loadedPreferenceScopeRef = useRef<string | null>(null);
  const {
    data,
    loading,
    error,
    retry,
    rescanColumns,
    columns,
    columnsLoading,
    columnDiagnostics,
    workspaces,
  } = useTodayActivity(selectedColumnIds, scopeId);

  useEffect(() => setActiveFilters({}), [scopeId]);

  useEffect(() => {
    if (selectionScopeRef.current === scopeId) return;
    selectionScopeRef.current = scopeId;
    loadedPreferenceScopeRef.current = null;
    setSelectedColumnIds(null);
    setPreferenceLoaded(false);
    setShowDiagnostics(false);
  }, [scopeId]);

  useEffect(() => {
    if (columnsLoading || preferenceLoaded || userLoading) return;
    let selection: string[] | null = null;
    try {
      const saved = window.localStorage.getItem(
        `${STORAGE_KEY_PREFIX}:${user?.id ?? "guest"}:${scopeId}`,
      );
      if (saved !== null) {
        const parsed: unknown = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) {
          const available = new Set(columns.map((column) => column.key));
          selection = parsed.filter((key) => available.has(key));
          if (parsed.length > 0 && selection.length === 0) selection = null;
        }
      }
    } catch {
      selection = null;
    }
    setSelectedColumnIds(selection ?? defaultColumnSelection(columns));
    loadedPreferenceScopeRef.current = scopeId;
    setPreferenceLoaded(true);
  }, [columns, columnsLoading, preferenceLoaded, scopeId, user?.id, userLoading]);

  useEffect(() => {
    if (
      selectedColumnIds === null ||
      !preferenceLoaded ||
      loadedPreferenceScopeRef.current !== scopeId
    ) return;
    try {
      window.localStorage.setItem(
        `${STORAGE_KEY_PREFIX}:${user?.id ?? "guest"}:${scopeId}`,
        JSON.stringify(selectedColumnIds),
      );
    } catch {
      // Storage may be disabled by the browser; the current selection still works.
    }
  }, [preferenceLoaded, scopeId, selectedColumnIds, user?.id]);

  const toggleColumn = useCallback((columnId: string) => {
    setSelectedColumnIds((current) => {
      const selected = current ?? [];
      return selected.includes(columnId)
        ? selected.filter((id) => id !== columnId)
        : [...selected, columnId];
    });
    setActiveFilters({});
  }, []);

  const jobs = useMemo(() => {
    const allJobs = sortJobs(data?.jobs ?? []);
    let filtered = allJobs;
    const workspaceFilter = activeFilters.workspace;
    if (workspaceFilter) filtered = filtered.filter((job) => job.workspaceId === workspaceFilter.id);
    const boardFilter = activeFilters.board;
    if (boardFilter) filtered = filtered.filter((job) => job.boardId === boardFilter.id);
    const clientFilter = activeFilters.client;
    if (clientFilter?.id === "__others__") {
      const topClientIds = new Set(
        (data?.byClient ?? [])
          .filter((client) => client.id !== "__no_client__")
          .slice(0, 5)
          .map((client) => client.id),
      );
      filtered = filtered.filter(
        (job) => job.clientName !== null && !topClientIds.has(getClientGroupId(job)),
      );
    } else if (clientFilter) {
      filtered = filtered.filter((job) => getClientGroupId(job) === clientFilter.id);
    }
    return filtered;
  }, [activeFilters, data]);

  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [activeFilters, data?.jobs, selectedColumnIds]);
  const pageSize = 50;
  const pageCount = Math.max(1, Math.ceil(jobs.length / pageSize));
  const pagedJobs = jobs.slice(page * pageSize, (page + 1) * pageSize);

  const clientBars = useMemo(() => {
    const clients = (data?.byClient ?? []).filter((client) => client.id !== "__no_client__");
    const top = clients.slice(0, 5);
    const rest = clients.slice(5);
    const output = [...top];
    if (rest.length) {
      output.push({
        id: "__others__",
        name: `Others (${rest.length})`,
        jobs: rest.reduce((total, client) => total + client.jobs, 0),
      });
    }
    const noClient = data?.byClient.find((client) => client.id === "__no_client__");
    if (noClient) output.push(noClient);
    return output;
  }, [data?.byClient]);

  const selectedColumnCount = columns.filter((column) =>
    selectedColumnIds?.includes(column.key),
  ).length;

  const toggleFilter = (type: FilterType, next: { id: string; label: string }) => {
    setActiveFilters((current) => {
      const updated = { ...current };
      if (updated[type]?.id === next.id) delete updated[type];
      else updated[type] = next;
      return updated;
    });
  };
  const clearFilters = () => setActiveFilters({});

  // Skeletons only on the very first load, and only for 1.5 seconds. After
  // that (or on any refetch) real values or zeros render while pending.
  const withinFirstLoadWindow = Date.now() - firstRenderedAt < 1500;
  const showFullSkeleton = loading && !data && withinFirstLoadWindow;
  const showKpiSkeleton = loading && !data?.totals && withinFirstLoadWindow;
  const showBreakdownSkeleton = loading && !data?.byBoard && withinFirstLoadWindow;
  const showTableSkeleton = loading && data?.jobs === undefined && withinFirstLoadWindow;

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-5 px-6 py-6 lg:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex w-full min-w-0 flex-1 flex-col gap-3 sm:w-auto sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">
                {formatToday(data?.today ?? new Intl.DateTimeFormat("en-CA", {
                  timeZone: "Asia/Kolkata",
                  year: "numeric",
                  month: "2-digit",
                  day: "2-digit",
                }).format(new Date()))}
              </h1>
              <Badge className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-600">
                <span className="size-1.5 rounded-full bg-white" aria-hidden="true" />
                Live
              </Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">Jobs active today across your boards</p>
          </div>
          <WorkspaceScopeSelect
            value={scopeId}
            workspaces={workspaces.length ? workspaces : scopeWorkspaces}
            loading={workspacesLoading || !scopeInitialized}
            onChange={(workspaceId) => {
              setActiveFilters({});
              setWorkspaceScope(workspaceId);
            }}
          />
        </div>
        <Button
          variant="outline"
          size="icon"
          aria-label="Refresh today's activity"
          onClick={() => void retry()}
        >
          <RefreshCw className="size-4" aria-hidden="true" />
        </Button>
      </header>
      {invalidScope ? (
        <p role="status" className="text-sm text-muted-foreground">
          That workspace is unavailable. Showing all accessible workspaces.
        </p>
      ) : null}

      <Card className="border-border/60 shadow-none">
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
                Date columns that count as today
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">A job appears when any selected date matches today.</p>
            </div>
            <div className="flex gap-3 text-sm">
              <button
                type="button"
                className="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  setSelectedColumnIds(columns.map((column) => column.key));
                  setActiveFilters({});
                }}
              >
                Select all
              </button>
              <button
                type="button"
                disabled={columnsLoading}
                className="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                onClick={rescanColumns}
              >
                Rescan columns
              </button>
              <button
                type="button"
                className="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  setSelectedColumnIds([]);
                  setActiveFilters({});
                }}
              >
                Clear
              </button>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {columns.map((column) => {
              const selected = selectedColumnIds?.includes(column.key) ?? false;
              return (
                <button
                  key={column.key}
                  type="button"
                  aria-pressed={selected}
                  title={`${column.boardCount} ${column.boardCount === 1 ? "board" : "boards"}${column.detected ? " · detected from values" : ""}`}
                  aria-label={`${column.name}, used on ${column.boardCount} ${column.boardCount === 1 ? "board" : "boards"}${column.detected ? ", detected" : ""}`}
                  onClick={() => toggleColumn(column.key)}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-accent",
                  )}
                >
                  {selected && <Check className="size-3.5" aria-hidden="true" />}
                  {column.name}
                </button>
              );
            })}
            {!columns.length && !columnsLoading && !loading && !error && (
              <div className="text-sm text-muted-foreground">
                <p>
                  Checked {columnDiagnostics.boardCount} boards in {columnDiagnostics.workspaceCount} workspaces and found no date columns.
                </p>
                <p className="mt-1">
                  Column types seen: {columnDiagnostics.typesSeen.length
                    ? columnDiagnostics.typesSeen.join(", ")
                    : "none"}.
                </p>
                {process.env.NODE_ENV !== "production" ? (
                  <>
                    <button
                      type="button"
                      className="mt-1 text-primary underline-offset-4 hover:underline"
                      onClick={() => setShowDiagnostics((open) => !open)}
                    >
                      {showDiagnostics ? "Hide diagnostics" : "Show diagnostics"}
                    </button>
                    {showDiagnostics ? (
                      <ul className="mt-2 max-h-60 space-y-1 overflow-auto font-mono text-xs">
                        {(columnDiagnostics.rawColumns ?? []).map((column) => (
                          <li key={`${column.boardId}:${column.id}`}>
                            {column.boardName}: {column.name} ({column.type}) — {column.reason}
                          </li>
                        ))}
                        {!columnDiagnostics.rawColumns?.length ? (
                          <li>No raw columns were returned.</li>
                        ) : null}
                      </ul>
                    ) : null}
                  </>
                ) : null}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {showFullSkeleton ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5" aria-label="Loading KPIs">
            {Array.from({ length: 5 }, (_, index) => <KpiSkeleton key={index} />)}
          </div>
          <div className="grid gap-5 lg:grid-cols-3" aria-label="Loading breakdowns">
            {Array.from({ length: 3 }, (_, index) => <BreakdownSkeleton key={index} />)}
          </div>
          <TableSkeleton />
        </>
      ) : (
        <>
          {error && (
            <Card className="border-destructive/40 shadow-none">
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-5">
                <p role="alert" className="text-sm text-destructive">{error}</p>
                <Button variant="outline" size="sm" onClick={() => void retry()}>Retry</Button>
              </CardContent>
            </Card>
          )}
          {data && columns.length === 0 ? null : (
            <>
              {selectedColumnCount === 0 && preferenceLoaded && (
                <Card className="border-border/60 shadow-none">
                  <CardContent className="p-8 text-center text-sm text-muted-foreground">
                    Select at least one date column to see today&apos;s activity.
                  </CardContent>
                </Card>
              )}
              <>
          <section aria-label="Today's activity totals" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            {showKpiSkeleton ? (
              Array.from({ length: 5 }, (_, index) => <KpiSkeleton key={index} />)
            ) : (
              <>
                <KpiCard
                  title="Jobs today"
                  value={data?.totals.jobs ?? 0}
                  detail={`Across ${selectedColumnCount} date columns`}
                  icon={Activity}
                  onClick={clearFilters}
                />
                {scopeId === "all" ? (
                  <KpiCard
                    title="Workspaces active"
                    value={data?.totals.workspaces ?? 0}
                    detail="Workspaces with matching jobs"
                    icon={Building2}
                    onClick={() => {
                      const currentWorkspace = data?.byWorkspace.find(
                        (workspace) => workspace.id === activeWorkspaceId,
                      );
                      if (currentWorkspace) {
                        toggleFilter("workspace", {
                          id: currentWorkspace.id,
                          label: currentWorkspace.name,
                        });
                        return;
                      }
                      document.getElementById("today-by-workspace")?.scrollIntoView({
                        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
                          ? "auto"
                          : "smooth",
                        block: "center",
                      });
                    }}
                  />
                ) : null}
                <KpiCard
                  title="Boards touched"
                  value={data?.totals.boards ?? 0}
                  detail="Boards with matching jobs"
                  icon={Building2}
                  onClick={clearFilters}
                />
                <KpiCard
                  title="Clients active"
                  value={data?.totals.clients ?? 0}
                  detail="Distinct clients with matches"
                  icon={Users}
                  onClick={clearFilters}
                />
                <KpiCard
                  title="Busiest client"
                  value={data?.busiestClient?.name ?? "—"}
                  detail={`${data?.busiestClient?.jobs ?? 0} jobs`}
                  icon={Users}
                  onClick={() => {
                    const busiest = data?.busiestClient;
                    if (busiest) toggleFilter("client", { id: busiest.id, label: busiest.name });
                  }}
                />
              </>
            )}
          </section>

          <section aria-label="Activity breakdowns" className="grid gap-5 lg:grid-cols-3">
            {scopeId === "all" ? (
              <div id="today-by-workspace">
                {showBreakdownSkeleton ? <BreakdownSkeleton /> : (
                  <BreakdownCard
                    title="By workspace"
                    icon={Building2}
                    items={data?.byWorkspace ?? []}
                    activeFilters={activeFilters}
                    filterType="workspace"
                    onSelect={(item) => toggleFilter("workspace", { id: item.id, label: item.name })}
                  />
                )}
              </div>
            ) : null}
            {showBreakdownSkeleton ? <BreakdownSkeleton /> : (
              <BreakdownCard
                title="By board"
                icon={Building2}
                items={data?.byBoard ?? []}
                activeFilters={activeFilters}
                filterType="board"
                onSelect={(item) => toggleFilter("board", { id: item.id, label: item.name })}
              />
            )}
            {showBreakdownSkeleton ? <BreakdownSkeleton /> : (
              <BreakdownCard
                title="By client"
                icon={Users}
                items={clientBars}
                activeFilters={activeFilters}
                filterType="client"
                onSelect={(item) => toggleFilter("client", { id: item.id, label: item.name })}
              />
            )}
          </section>

          <Card className="border-border/60 shadow-none">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 sm:px-6">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-base font-semibold">Jobs</h2>
                {Object.entries(activeFilters).length > 0 && (
                  <span className="text-sm text-muted-foreground">
                    {Object.entries(activeFilters).map(([type, filter], index) => (
                      <span key={type}>
                        {index > 0 ? " · " : ""}
                        {type}: <span className="font-medium text-foreground">{filter?.label}</span>
                      </span>
                    ))}
                  </span>
                )}
              </div>
              {Object.entries(activeFilters).length > 0 && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="text-sm text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Clear filter
                </button>
              )}
            </div>
            <CardContent className="p-0 pt-4">
              {showTableSkeleton ? (
                <TableSkeleton />
              ) : !data?.jobs.length ? (
                <div className="px-5 py-10 text-center sm:px-6">
                  <p className="font-medium">
                    No jobs have today in the selected date columns
                    {scopeId !== "all" ? ` in ${workspaces.find((workspace) => workspace.id === scopeId)?.name ?? "this workspace"}` : ""}.
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">Try adding more date columns or switch to All workspaces.</p>
                </div>
              ) : !jobs.length ? (
                <p className="px-5 py-10 text-center text-sm text-muted-foreground">No jobs match this filter.</p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead className="border-y bg-muted/30 text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th scope="col" className="px-4 py-3 font-medium">Job / Client / Board</th>
                          <th scope="col" className="hidden px-4 py-3 font-medium md:table-cell">Status</th>
                          <th scope="col" className="hidden px-4 py-3 font-medium md:table-cell">Matched on</th>
                          <th scope="col" className="w-8 px-3 py-3"><span className="sr-only">Open</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedJobs.map((job) => (
                          <JobRow
                            key={`${job.boardId}:${job.id}`}
                            job={job}
                            showWorkspace={scopeId === "all"}
                            onOpen={() => router.push(boardItemHref(job.boardSlug, job.boardId, [job.id]))}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {pageCount > 1 && (
                    <div className="flex items-center justify-between border-t px-5 py-3 text-sm">
                      <span className="text-muted-foreground">
                        Showing {page * pageSize + 1}–{Math.min((page + 1) * pageSize, jobs.length)} of {jobs.length}
                      </span>
                      <div className="flex gap-2">
                        <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((value) => value - 1)}>Previous</Button>
                        <Button variant="outline" size="sm" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => value + 1)}>Next</Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
            </>
            </>
          )}
        </>
      )}
    </div>
  );
}

function KpiCard({
  title,
  value,
  detail,
  icon: Icon,
  onClick,
}: {
  title: string;
  value: string | number;
  detail: string;
  icon: typeof Activity;
  onClick: () => void;
}) {
  return (
    <Card className="border-border/60 p-0 shadow-none">
      <button
        type="button"
        onClick={onClick}
        className="focus-visible:ring-ring w-full rounded-lg p-5 text-left outline-none transition-colors hover:bg-muted/30 focus-visible:ring-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-muted-foreground">{title}</span>
          <Icon className="size-4 text-primary" aria-hidden="true" />
        </div>
        <div className="mt-3 truncate text-2xl font-semibold tracking-tight">{value}</div>
        <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
      </button>
    </Card>
  );
}
