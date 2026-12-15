import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { getLiveJobScope, effectiveClientLabel, isCompletedUploaded, isJobReceivedInRange, completedUploadedJobs, type LiveJobRow } from "@/features/client-360/live-job-scope";
import { fetchDataBounds } from "@/features/overview/data-bounds";
import {
  EMPTY_COVERAGE,
  narrowAllTimeRange,
  priorPeriod,
  type RangeCoverage,
  type ResolvedTimeRange,
} from "@/features/overview/time-range";
import {
  buildStatCards,
  normalizeClientName,
  type BusiestClient,
  type PeriodAggregate,
  type PeriodComparison,
  type StatCardsResult,
} from "@/features/overview/stat-cards";

export interface OverviewStatCardsOptions {
  organizationId: string;
  range: ResolvedTimeRange;
  workspaceIds?: string[] | null;
  boardIds?: string[] | null;
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

function computeCoverage(jobs: LiveJobRow[], from: string, to: string): RangeCoverage {
  let datedRows = 0;
  let inRange = 0;
  let beforeRange = 0;
  let afterRange = 0;
  let undated = 0;
  let earliest: string | null = null;
  let latest: string | null = null;
  for (const job of jobs) {
    if (!job.received_date) {
      undated += 1;
      continue;
    }
    datedRows += 1;
    const d = job.received_date;
    if (earliest == null || d < earliest) earliest = d;
    if (latest == null || d > latest) latest = d;
    if (d >= from && d <= to) inRange += 1;
    else if (d < from) beforeRange += 1;
    else afterRange += 1;
  }
  return { totalRows: jobs.length, datedRows, inRange, beforeRange, afterRange, undated, earliest, latest };
}

function aggregateWindow(
  jobs: LiveJobRow[],
  from: string,
  to: string,
  completedScope?: LiveJobRow[] | null,
): PeriodAggregate {
  const receivedInWindow = jobs.filter((j) => isJobReceivedInRange(j, from, to));
  const clients = new Set<string>();
  const boards = new Set<string>();
  const clientCounts = new Map<string, { clientId: string; name: string | null; count: number }>();
  let turnaroundSum = 0;
  let turnaroundSample = 0;

  for (const job of receivedInWindow) {
    boards.add(job.board_id);
    const clientLabel = effectiveClientLabel(job);
    const clientId = job.client_id ?? (job.client_unmatched ? `unmatched:${job.client_raw ?? job.record_id}` : null);
    if (clientId) {
      clients.add(clientId);
      const existing = clientCounts.get(clientId);
      if (existing) existing.count += 1;
      else clientCounts.set(clientId, { clientId, name: normalizeClientName(clientLabel), count: 1 });
    }
    if (isCompletedUploaded(job) && job.upload_date && job.received_date) {
      const diff = daysBetween(job.received_date, job.upload_date);
      if (diff >= 0) {
        turnaroundSum += diff;
        turnaroundSample += 1;
      }
    }
  }

  const busiestClient: BusiestClient | null = [...clientCounts.values()].sort((a, b) => b.count - a.count || (a.name ?? "").localeCompare(b.name ?? ""))[0] ?? null;

  // Completed is strictly upload-date driven, and only from boards that map an
  // upload date column. `completedScope` defaults to all jobs when omitted.
  const scopeForCompleted = completedScope ?? jobs;
  const completedUploaded = completedUploadedJobs(scopeForCompleted, from, to);
  const jobsCompleted = completedUploaded.length;
  const completedByStatus = receivedInWindow.filter((j) => j.status_class === "completed" || isCompletedUploaded(j)).length;
  const completedDateAvailable = scopeForCompleted.some((j) => j.upload_date != null);

  return {
    recordsInWindow: receivedInWindow.length,
    jobsReceived: receivedInWindow.length,
    clientsActive: clients.size,
    boardsTouched: boards.size,
    completedByStatus,
    jobsCompleted,
    receivedTimestamps: receivedInWindow.length,
    completedTimestamps: jobsCompleted,
    turnaroundSample,
    turnaroundAvgDays: turnaroundSample > 0 ? Number((turnaroundSum / turnaroundSample).toFixed(1)) : null,
    completedDateAvailable,
    busiestClient,
  };
}

export async function fetchOverviewStatCards(
  _supabase: SupabaseClient,
  { organizationId, range, workspaceIds = null, boardIds = null }: OverviewStatCardsOptions,
): Promise<StatCardsResult & { generatedAt: string; todayIST: string; boardsWithoutUploadMapping: Array<{ board_id: string; board_name: string }>; boardsWithoutUploadDate: Array<{ board_id: string; board_name: string }>; boardUploadColumns: Array<{ board_id: string; board_name: string; column_label: string; source: "mapping" | "label" }>; missingReceivedDateCount: number; unlinkedReferenceCount: number }> {
  const scope = await getLiveJobScope(organizationId);
  const allowedWorkspaces = workspaceIds === null ? null : new Set(workspaceIds);
  let jobs = scope.jobs;
  if (allowedWorkspaces) {
    jobs = jobs.filter((job) => job.workspace_id && allowedWorkspaces.has(job.workspace_id));
  }
  if (boardIds && boardIds.length > 0) {
    const allowed = new Set(boardIds);
    jobs = jobs.filter((j) => allowed.has(j.board_id));
  }

  // Boards with no effective upload column (neither an explicit mapping nor a
  // label match) never contribute to the Completed count; they are listed in
  // the footnote instead. Boards whose upload date is resolved by label still
  // count, so Completed, Turnaround, and the jobs table agree.
  const unmappedBoards = new Set(scope.boardsWithoutUploadDate.map((b) => b.board_id));
  const mappedJobs = jobs.filter((j) => !unmappedBoards.has(j.board_id));

  const bounds = await fetchDataBounds(_supabase, organizationId, workspaceIds);
  const window = narrowAllTimeRange(range, bounds);
  const prior = priorPeriod(window);

  const current = aggregateWindow(jobs, window.from, window.to, mappedJobs);
  const priorAgg = aggregateWindow(jobs, prior.from, prior.to, mappedJobs);
  const currentTopClientPriorCount = current.busiestClient
    ? jobs.filter((j) => isJobReceivedInRange(j, prior.from, prior.to) && (j.client_id ?? (j.client_unmatched ? `unmatched:${j.client_raw ?? j.record_id}` : null)) === current.busiestClient!.clientId).length
    : 0;

  const comparison: PeriodComparison = { current, prior: priorAgg, currentTopClientPriorCount };
  const coverage = computeCoverage(jobs, window.from, window.to);
  const cards = buildStatCards(comparison, {
    id: window.id,
    label: window.label,
    from: window.from,
    to: window.to,
    days: window.days,
    priorFrom: prior.from,
    priorTo: prior.to,
  }, coverage);

  const allowedBoardIds = new Set(jobs.map((job) => job.board_id));
  return {
    ...cards,
    generatedAt: scope.generatedAt,
    todayIST: scope.todayIST,
    boardsWithoutUploadMapping: scope.boardsWithoutUploadMapping.filter((board) => allowedBoardIds.has(board.board_id)),
    boardsWithoutUploadDate: scope.boardsWithoutUploadDate.filter((board) => allowedBoardIds.has(board.board_id)),
    boardUploadColumns: scope.boardsWithUploadDate.filter((board) => allowedBoardIds.has(board.board_id)),
    missingReceivedDateCount: scope.missingReceivedDate.filter((row) => allowedBoardIds.has(row.board_id)).length,
    unlinkedReferenceCount: scope.unlinkedReferences.filter((row) => allowedBoardIds.has(row.board_id)).length,
  };
}
