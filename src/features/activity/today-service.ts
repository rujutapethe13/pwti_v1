import "server-only";

import { createServiceClient } from "@/lib/supabase/server";
import { isClientColumn, isStatusColumn } from "@/features/client-360/constants";
import { normalizeClientKey } from "@/features/client-360/live-job-scope";
import { resolveCellDisplayText } from "@/features/client-360/search-service";
import type { WorkspaceMini } from "@/lib/workspace-access";
import { isDateLikeValue, valueMatchesDay } from "./date-matching";
import type {
  ActivityColumnDiagnostic,
  ActivityDateColumn,
  TodayActivityBreakdown,
  TodayActivityJob,
  TodayActivityResponse,
} from "./today-types";

const BUSINESS_TIME_ZONE = "Asia/Kolkata";
const PAGE_SIZE = 1000;
const CACHE_TTL_MS = 300_000;
const DATE_LIKE_COLUMN_TYPES = new Set([
  "date",
  "datetime",
  "timestamp",
  "timeline",
  "date_range",
  "range",
  "due",
  "due_date",
  "deadline",
]);

interface RawColumnRow {
  id: string;
  board_id: string;
  label: string;
  type: string | null;
}

interface ActivityBoardRow {
  id: string;
  name: string;
  organization_id: string;
  workspace_id: string | null;
}

interface CellValueRow {
  record_id: string;
  column_id: string;
  value: unknown;
  value_text: string | null;
}

interface CacheEntry {
  data: ActivityColumnScan;
  timestamp: number;
}

interface ActivityColumnScan {
  columns: ActivityDateColumn[];
  diagnostics: ActivityColumnDiagnostic;
  boards: ActivityBoardRow[];
  rawColumns: RawColumnRow[];
}

const columnCache = new Map<string, CacheEntry>();
const todayCache = new Map<string, { data: TodayActivityResponse; timestamp: number }>();

function makeColumnCacheKey(
  accessibleWorkspaces: WorkspaceMini[],
  requestedWorkspaceId: string,
): string {
  const wsIds = accessibleWorkspaces
    .map((workspace) =>
      `${normalizeWorkspaceId(workspace.organizationId)}:${normalizeWorkspaceId(workspace.id)}`,
    )
    .sort()
    .join(",");
  return `${wsIds}|${normalizeWorkspaceId(requestedWorkspaceId)}`;
}

function makeTodayCacheKey(
  accessibleWorkspaces: WorkspaceMini[],
  requestedWorkspaceId: string,
  requestedColumnIds: string[],
): string {
  const columnIds = [...requestedColumnIds].map(normalizeWorkspaceId).sort().join(",");
  return `${makeColumnCacheKey(accessibleWorkspaces, requestedWorkspaceId)}|${columnIds}`;
}

function normalizeWorkspaceId(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function getCachedColumns(key: string): ActivityColumnScan | null {
  const entry = columnCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
    columnCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCachedColumns(key: string, data: ActivityColumnScan): void {
  if (data.columns.length > 0) {
    columnCache.set(key, { data, timestamp: Date.now() });
  } else {
    columnCache.delete(key);
  }
}

async function fetchAll<T>(
  queryForPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await queryForPage(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

function todayInBusinessTimeZone(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function dueSortValue(value: unknown, valueText: string | null): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    const item = value as Record<string, unknown>;
    const candidate = item.date ?? item.start ?? item.value;
    if (typeof candidate === "string") return candidate;
  }
  return valueText?.trim() || null;
}

function isDateLikeColumnType(type: string | null | undefined): boolean {
  const normalized = String(type ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return DATE_LIKE_COLUMN_TYPES.has(normalized);
}

function groupDateColumns(
  rows: RawColumnRow[],
  detectedColumnIds: Set<string>,
): ActivityDateColumn[] {
  const grouped = new Map<string, ActivityDateColumn>();
  const boardIdsByKey = new Map<string, Set<string>>();
  const typesByKey = new Map<string, Set<string>>();
  for (const row of rows) {
    const label = String(row.label ?? "").trim().replace(/\s+/g, " ");
    if (!label) continue;
    const id = normalizeLabel(label);
    const group = grouped.get(id) ?? {
      id,
      key: id,
      name: label,
      label,
      columnIds: [],
      type: "",
      boardCount: 0,
      detected: false,
    };
    group.columnIds.push(String(row.id));
    group.detected ||= detectedColumnIds.has(String(row.id));
    grouped.set(id, group);
    const boardIds = boardIdsByKey.get(id) ?? new Set<string>();
    boardIds.add(String(row.board_id));
    boardIdsByKey.set(id, boardIds);
    const types = typesByKey.get(id) ?? new Set<string>();
    types.add(String(row.type || "untyped"));
    typesByKey.set(id, types);
  }
  return [...grouped.values()]
    .map((column) => ({
      ...column,
      columnIds: [...new Set(column.columnIds)],
      type: [...(typesByKey.get(column.key) ?? [])].sort().join(", "),
      boardCount: boardIdsByKey.get(column.key)?.size ?? 0,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function clientGroupKey(job: Pick<TodayActivityJob, "clientId" | "clientName">): string {
  if (job.clientId) return job.clientId;
  if (job.clientName) return `name:${normalizeLabel(job.clientName)}`;
  return "__no_client__";
}

function sortBreakdown(rows: TodayActivityBreakdown[]): TodayActivityBreakdown[] {
  return rows.sort((a, b) => b.jobs - a.jobs || a.name.localeCompare(b.name));
}

function selectWorkspaces(
  accessibleWorkspaces: WorkspaceMini[],
  requestedWorkspaceId: string,
): WorkspaceMini[] {
  if (normalizeWorkspaceId(requestedWorkspaceId) === "all") return accessibleWorkspaces;
  const requested = normalizeWorkspaceId(requestedWorkspaceId);
  return accessibleWorkspaces.filter((workspace) => normalizeWorkspaceId(workspace.id) === requested);
}

function isNonEmpty(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  return value !== null && value !== undefined && value !== "";
}

function cellValue(cell: CellValueRow | undefined): unknown {
  if (!cell) return null;
  return !isNonEmpty(cell.value) ? cell.value_text : cell.value;
}

export async function fetchActivityColumns(
  accessibleWorkspaces: WorkspaceMini[],
  requestedWorkspaceId: string,
  bypassCache = false,
): Promise<ActivityColumnScan> {
  const cacheKey = makeColumnCacheKey(accessibleWorkspaces, requestedWorkspaceId);
  if (!bypassCache) {
    const cached = getCachedColumns(cacheKey);
    if (cached) return cached;
  }

  const selectedWorkspaces = selectWorkspaces(accessibleWorkspaces, requestedWorkspaceId);
  const workspacesByOrg = new Map<string, WorkspaceMini[]>();
  for (const workspace of selectedWorkspaces) {
    const orgWorkspaces = workspacesByOrg.get(workspace.organizationId) ?? [];
    orgWorkspaces.push(workspace);
    workspacesByOrg.set(workspace.organizationId, orgWorkspaces);
  }
  const supabase = await createServiceClient();
  const boardRows = (await Promise.all(
    [...workspacesByOrg.entries()].map(async ([organizationId]) =>
      fetchAll<ActivityBoardRow>((from, to) =>
        supabase
          .from("boards")
          .select("id,name,organization_id,workspace_id")
          .eq("organization_id", organizationId)
          .neq("status", "archived")
          .range(from, to),
      ),
    ),
  )).flat();
  const permittedWorkspaceIds = new Set(selectedWorkspaces.map((workspace) => normalizeWorkspaceId(workspace.id)));
  const boards = boardRows.filter((board) =>
    board.workspace_id && permittedWorkspaceIds.has(normalizeWorkspaceId(board.workspace_id)),
  );
  const boardIdsByOrg = new Map<string, string[]>();
  for (const board of boards) {
    const ids = boardIdsByOrg.get(board.organization_id) ?? [];
    ids.push(board.id);
    boardIdsByOrg.set(board.organization_id, ids);
  }
  const rawColumns = (await Promise.all(
    [...boardIdsByOrg.values()].map((boardIds) =>
      fetchAll<RawColumnRow>((from, to) =>
        supabase
          .from("columns")
          .select("id,board_id,label,type")
          .in("board_id", boardIds)
          .is("deleted_at", null)
          .range(from, to),
      ),
    ),
  )).flat();

  const typedBoardIds = new Set<string>();
  const detectedColumnIds = new Set<string>();
  for (const column of rawColumns) {
    if (isDateLikeColumnType(column.type)) typedBoardIds.add(column.board_id);
  }

  const untypedBoards = boards.filter((board) => !typedBoardIds.has(board.id));
  const sampleRecordsByBoard = new Map<string, string[]>();
  await Promise.all(untypedBoards.map(async (board) => {
    const { data, error } = await supabase
      .from("records")
      .select("id")
      .eq("board_id", board.id)
      .order("created_at", { ascending: true })
      .limit(50);
    if (error) throw new Error(error.message);
    sampleRecordsByBoard.set(board.id, (data ?? []).map((record) => String(record.id)));
  }));
  const sampledRecordIds = [...new Set([...sampleRecordsByBoard.values()].flat())];
  const untypedColumnIds = rawColumns
    .filter((column) => untypedBoards.some((board) => board.id === column.board_id))
    .map((column) => column.id);
  const sampleCells = sampledRecordIds.length && untypedColumnIds.length
    ? await fetchAll<CellValueRow>((from, to) =>
      supabase
        .from("cell_values")
        .select("record_id,column_id,value,value_text")
        .in("record_id", sampledRecordIds)
        .in("column_id", untypedColumnIds)
        .range(from, to),
    )
    : [];
  const cellsByRecordAndColumn = new Map<string, CellValueRow>();
  for (const cell of sampleCells) {
    cellsByRecordAndColumn.set(`${cell.record_id}:${cell.column_id}`, cell);
  }
  const detectionRates = new Map<string, { valid: number; nonEmpty: number }>();
  for (const column of rawColumns) {
    if (typedBoardIds.has(column.board_id)) continue;
    const records = sampleRecordsByBoard.get(column.board_id) ?? [];
    let valid = 0;
    let nonEmpty = 0;
    for (const recordId of records) {
      const value = cellValue(cellsByRecordAndColumn.get(`${recordId}:${column.id}`));
      if (!isNonEmpty(value)) continue;
      nonEmpty += 1;
      if (isDateLikeValue(value)) valid += 1;
    }
    detectionRates.set(column.id, { valid, nonEmpty });
    if (nonEmpty > 0 && valid / nonEmpty >= 0.8) detectedColumnIds.add(column.id);
  }

  const acceptedColumns = rawColumns.filter((column) =>
    isDateLikeColumnType(column.type) || detectedColumnIds.has(column.id),
  );
  const boardNameById = new Map(boards.map((board) => [board.id, board.name]));
  const rawDiagnostics = rawColumns.map((column) => {
    const typed = isDateLikeColumnType(column.type);
    const rate = detectionRates.get(column.id);
    const detected = detectedColumnIds.has(column.id);
    const reason = typed
      ? `accepted: date-like type "${column.type}"`
      : detected
        ? `accepted: ${rate?.valid}/${rate?.nonEmpty} sampled values parse as dates`
        : typedBoardIds.has(column.board_id)
          ? "rejected: this board already has typed date columns"
          : `rejected: ${rate?.valid ?? 0}/${rate?.nonEmpty ?? 0} sampled values parse as dates (80% required)`;
    return {
      boardId: column.board_id,
      boardName: boardNameById.get(column.board_id) ?? "Board",
      id: column.id,
      name: column.label,
      type: column.type ?? "untyped",
      detected,
      reason,
    };
  });
  const scan: ActivityColumnScan = {
    columns: groupDateColumns(acceptedColumns, detectedColumnIds),
    diagnostics: {
      boardCount: boards.length,
      workspaceCount: selectedWorkspaces.length,
      workspaceIds: selectedWorkspaces.map((workspace) => workspace.id),
      typesSeen: [...new Set(rawColumns.map((column) => column.type || "untyped"))].sort(),
      rawColumns: rawDiagnostics,
    },
    boards,
    rawColumns: acceptedColumns,
  };
  setCachedColumns(cacheKey, scan);
  return scan;
}


interface MatchedRecordRow {
  id: string;
  board_id: string;
  workspace_id: string | null;
  title: string | null;
}

interface MatchedBoardRow {
  id: string;
  name: string;
  slug: string | null;
  status: string | null;
  workspace_id: string | null;
  organization_id: string;
}

interface FullColumnRow {
  id: string;
  board_id: string;
  label: string;
  type: string | null;
  settings: Record<string, unknown> | null;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

function isoDayOffset(today: string, offsetDays: number): string {
  const [year, month, day] = today.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offsetDays));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * Builds a PostgREST `or` filter that is a superset of the cells whose value
 * falls on `today` (Asia/Kolkata), covering every format `valueMatchesDay`
 * accepts: ISO dates/timestamps (including JSON ranges containing them),
 * localized DD-MM-YYYY / MM/DD/YYYY strings, and epoch seconds/ms stored as
 * text. Neighbouring ISO days are included so UTC timestamps whose IST day is
 * today still match. Exact day verification stays in JS via `valueMatchesDay`,
 * so false positives from this pre-filter are harmless.
 */
function buildTodayCandidateFilter(today: string): string {
  const conditions = new Set<string>();
  for (const offset of [-1, 0, 1]) {
    const iso = isoDayOffset(today, offset);
    conditions.add(`value_text.ilike.*${iso}*`);
  }

  const [yearStr, monthStr, dayStr] = today.split("-");
  const day = Number(dayStr);
  const month = Number(monthStr);
  for (const [first, second] of [[day, month], [month, day]] as const) {
    for (const separator of ["-", "/", "."]) {
      for (const [padFirst, padSecond] of [[2, 2], [1, 1], [2, 1], [1, 2]] as const) {
        const a = String(first).padStart(padFirst, "0");
        const b = String(second).padStart(padSecond, "0");
        conditions.add(`value_text.eq.${a}${separator}${b}${separator}${yearStr}`);
      }
    }
  }

  const startMs = Date.UTC(Number(yearStr), month - 1, day) - (5 * 60 + 30) * 60 * 1000;
  const endMs = startMs + 24 * 60 * 60 * 1000 - 1;
  conditions.add(
    `and(value_text.gte.${Math.floor(startMs / 1000)},value_text.lte.${Math.floor(endMs / 1000)})`,
  );
  conditions.add(`and(value_text.gte.${startMs},value_text.lte.${endMs})`);

  return [...conditions].join(",");
}

function extractCellText(cell: CellValueRow | undefined): string | null {
  if (!cell) return null;
  if (cell.value_text != null && String(cell.value_text).trim()) {
    return String(cell.value_text).trim();
  }
  const value = cell.value;
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => extractCellText({ record_id: cell.record_id, column_id: cell.column_id, value: entry, value_text: null }))
      .filter(Boolean);
    return parts.length ? parts.join(", ") : null;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of ["label", "name", "text", "title", "value", "displayName", "option"]) {
      const candidate = obj[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
      if (typeof candidate === "number") return String(candidate);
    }
  }
  return null;
}

function buildTodayResult(
  today: string,
  requestedWorkspaceId: string,
  dateColumns: ActivityDateColumn[],
  matchingJobs: TodayActivityJob[],
): TodayActivityResponse {
  const boardsById = new Map<string, TodayActivityBreakdown>();
  const workspacesById = new Map<string, TodayActivityBreakdown>();
  const clientsById = new Map<string, TodayActivityBreakdown>();
  const distinctClients = new Set<string>();
  for (const job of matchingJobs) {
    const board = boardsById.get(job.boardId) ?? {
      id: job.boardId,
      name: job.boardName,
      jobs: 0,
    };
    board.jobs += 1;
    board.workspaceId = job.workspaceId;
    board.workspaceName = job.workspaceName;
    boardsById.set(job.boardId, board);

    const workspace = workspacesById.get(job.workspaceId) ?? {
      id: job.workspaceId,
      name: job.workspaceName,
      jobs: 0,
    };
    workspace.jobs += 1;
    workspacesById.set(job.workspaceId, workspace);

    const groupId = clientGroupKey(job);
    const client = clientsById.get(groupId) ?? {
      id: groupId,
      name: job.clientName ?? "No client",
      jobs: 0,
      clientId: job.clientId,
    };
    client.jobs += 1;
    clientsById.set(groupId, client);
    if (groupId !== "__no_client__") distinctClients.add(groupId);
  }

  const byClient = sortBreakdown([...clientsById.values()]);
  const busiest = byClient.find((client) => client.id !== "__no_client__");
  return {
    today,
    scope: requestedWorkspaceId === "all"
      ? { type: "all" }
      : { type: "workspace", workspaceId: requestedWorkspaceId },
    dateColumns,
    jobs: matchingJobs,
    totals: {
      jobs: matchingJobs.length,
      workspaces: workspacesById.size,
      boards: boardsById.size,
      clients: distinctClients.size,
    },
    byWorkspace: sortBreakdown([...workspacesById.values()]),
    byBoard: sortBreakdown([...boardsById.values()]),
    byClient,
    busiestClient: busiest
      ? { id: busiest.id, name: busiest.name, jobs: busiest.jobs }
      : null,
  };
}

export async function fetchTodayActivity(
  accessibleWorkspaces: WorkspaceMini[],
  requestedWorkspaceId: string,
  requestedColumnIds: string[],
): Promise<TodayActivityResponse> {
  const cacheKey = makeTodayCacheKey(accessibleWorkspaces, requestedWorkspaceId, requestedColumnIds);
  const cached = todayCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < 30_000) return cached.data;
  if (cached) todayCache.delete(cacheKey);

  const selectedWorkspaces = selectWorkspaces(accessibleWorkspaces, requestedWorkspaceId);
  const permittedWorkspaceIds = new Set(
    selectedWorkspaces.map((workspace) => normalizeWorkspaceId(workspace.id)),
  );
  const workspaceNameById = new Map(
    selectedWorkspaces.map((workspace) => [normalizeWorkspaceId(workspace.id), workspace.name]),
  );

  const columnScan = await fetchActivityColumns(accessibleWorkspaces, requestedWorkspaceId);
  const boardIds = [...new Set(columnScan.boards.map((board) => board.id))];
  const dateColumns = columnScan.columns;
  const requested = new Set(requestedColumnIds.map(normalizeWorkspaceId));
  const selectedGroups = dateColumns.filter((column) =>
    requested.has(normalizeWorkspaceId(column.key)) ||
    requested.has(normalizeWorkspaceId(column.id)) ||
    column.columnIds.some((id) => requested.has(normalizeWorkspaceId(id))),
  );
  const selectedIds = new Set(selectedGroups.flatMap((column) => column.columnIds));
  const columns = columnScan.rawColumns;
  const columnById = new Map(columns.map((column) => [column.id, column]));
  const today = todayInBusinessTimeZone();

  const finish = (matchingJobs: TodayActivityJob[]): TodayActivityResponse => {
    const result = buildTodayResult(today, requestedWorkspaceId, dateColumns, matchingJobs);
    todayCache.set(cacheKey, { data: result, timestamp: Date.now() });
    return result;
  };

  if (boardIds.length === 0 || selectedIds.size === 0) return finish([]);

  const supabase = await createServiceClient();

  // Candidate-first fetch: instead of scanning every record in every board
  // (via the full live job scope) and then every selected date cell, ask the
  // database for only the cells that could fall on today, verify them exactly
  // in JS, and hydrate just those records.
  const candidateCells = await fetchAll<CellValueRow>((from, to) =>
    supabase
      .from("cell_values")
      .select("record_id,column_id,value,value_text")
      .in("board_id", boardIds)
      .in("column_id", [...selectedIds])
      .or(buildTodayCandidateFilter(today))
      .range(from, to),
  );

  const matchedRecordGroups = new Map<string, Map<string, string>>();
  for (const cell of candidateCells) {
    if (!valueMatchesDay(cellValue(cell), today)) continue;
    const metadata = columnById.get(cell.column_id);
    if (!metadata) continue;
    const groups = matchedRecordGroups.get(cell.record_id) ?? new Map<string, string>();
    groups.set(normalizeLabel(metadata.label), metadata.label);
    matchedRecordGroups.set(cell.record_id, groups);
  }
  const matchedRecordIds = [...matchedRecordGroups.keys()];
  if (matchedRecordIds.length === 0) return finish([]);

  const recordRows = (
    await Promise.all(
      chunkArray(matchedRecordIds, 200).map((ids) =>
        fetchAll<MatchedRecordRow>((from, to) =>
          supabase
            .from("records")
            .select("id,board_id,workspace_id,title")
            .in("id", ids)
            .eq("status", "active")
            .is("archived_at", null)
            .range(from, to),
        ),
      ),
    )
  ).flat();
  const recordById = new Map(recordRows.map((record) => [String(record.id), record]));

  const matchedBoardIds = [...new Set(recordRows.map((record) => String(record.board_id)))];
  const boardRows = matchedBoardIds.length
    ? await fetchAll<MatchedBoardRow>((from, to) =>
      supabase
        .from("boards")
        .select("id,name,slug,status,workspace_id,organization_id")
        .in("id", matchedBoardIds)
        .range(from, to),
    )
    : [];
  const boardById = new Map(
    boardRows
      .filter((board) => String(board.status ?? "") === "active")
      .map((board) => [String(board.id), board]),
  );

  const survivingRecords = matchedRecordIds
    .map((recordId) => recordById.get(recordId))
    .filter((record): record is MatchedRecordRow => {
      if (!record) return false;
      const board = boardById.get(String(record.board_id));
      if (!board) return false;
      const workspaceId = record.workspace_id ?? board.workspace_id;
      return !!workspaceId && permittedWorkspaceIds.has(normalizeWorkspaceId(workspaceId));
    });
  if (survivingRecords.length === 0) return finish([]);

  const survivingBoardIds = [...new Set(survivingRecords.map((record) => String(record.board_id)))];
  const boardColumns = await fetchAll<FullColumnRow>((from, to) =>
    supabase
      .from("columns")
      .select("id,board_id,label,type,settings")
      .in("board_id", survivingBoardIds)
      .is("deleted_at", null)
      .range(from, to),
  );

  const clientColumnIdByBoard = new Map<string, string>();
  const statusColumnByBoard = new Map<string, FullColumnRow>();
  const columnsByBoard = new Map<string, FullColumnRow[]>();
  for (const column of boardColumns) {
    const list = columnsByBoard.get(String(column.board_id)) ?? [];
    list.push(column);
    columnsByBoard.set(String(column.board_id), list);
  }
  for (const [boardId, cols] of columnsByBoard) {
    const asIsClientInput = (column: FullColumnRow) => ({
      label: String(column.label ?? ""),
      type: String(column.type ?? ""),
      settings: (column.settings ?? undefined) as Record<string, unknown> | undefined,
    });
    const clientCandidates = cols.filter((column) => isClientColumn(asIsClientInput(column)));
    const hinted = (clientCandidates.length ? clientCandidates : cols.filter((column) =>
      /client|customer|account|company|brand/i.test(String(column.label ?? "")),
    )).find((column) => /client|customer|account|company|brand/i.test(String(column.label ?? "")));
    const clientColumn = hinted ?? clientCandidates[0];
    if (clientColumn) clientColumnIdByBoard.set(boardId, String(clientColumn.id));

    const statusCandidates = cols
      .filter((column) => isStatusColumn(asIsClientInput(column)))
      .sort((a, b) =>
        Number(String(b.label).trim().toLowerCase() === "status") -
          Number(String(a.label).trim().toLowerCase() === "status") ||
        normalizeLabel(String(a.label)).localeCompare(normalizeLabel(String(b.label))) ||
        String(a.id).localeCompare(String(b.id)),
      );
    if (statusCandidates[0]) statusColumnByBoard.set(boardId, statusCandidates[0]);
  }

  const extraColumnIds = [
    ...new Set([
      ...clientColumnIdByBoard.values(),
      ...[...statusColumnByBoard.values()].map((column) => String(column.id)),
    ]),
  ];
  const cellColumnIds = [...selectedIds, ...extraColumnIds.filter((id) => !selectedIds.has(id))];
  const survivingRecordIds = survivingRecords.map((record) => String(record.id));
  const allCells = (
    await Promise.all(
      chunkArray(survivingRecordIds, 200).map((ids) =>
        fetchAll<CellValueRow>((from, to) =>
          supabase
            .from("cell_values")
            .select("record_id,column_id,value,value_text")
            .in("record_id", ids)
            .in("column_id", cellColumnIds)
            .range(from, to),
        ),
      ),
    )
  ).flat();
  const cellsByRecord = new Map<string, Map<string, CellValueRow>>();
  for (const cell of allCells) {
    const byColumn = cellsByRecord.get(cell.record_id) ?? new Map<string, CellValueRow>();
    byColumn.set(cell.column_id, cell);
    cellsByRecord.set(cell.record_id, byColumn);
  }

  const organizationIds = [
    ...new Set(
      survivingRecords
        .map((record) => boardById.get(String(record.board_id))?.organization_id)
        .filter((id): id is string => !!id),
    ),
  ];
  const aliasByOrg = new Map<string, Map<string, { client_id: string; canonical_name: string }>>();
  await Promise.all(
    organizationIds.map(async (organizationId) => {
      const [aliasRes, clientRes] = await Promise.all([
        supabase
          .from("client_360_client_aliases")
          .select("client_id,alias_text")
          .eq("organization_id", organizationId),
        supabase
          .from("client_360_clients")
          .select("id,canonical_name,needs_confirmation,merged_into_client_id")
          .eq("organization_id", organizationId),
      ]);
      let clientsData = clientRes.data as Array<Record<string, unknown>> | null;
      if (clientRes.error && /merged_into_client_id/i.test(clientRes.error.message ?? "")) {
        const fallback = await supabase
          .from("client_360_clients")
          .select("id,canonical_name,needs_confirmation")
          .eq("organization_id", organizationId);
        clientsData = fallback.data as Array<Record<string, unknown>> | null;
      }
      const clientById = new Map(
        (clientsData ?? [])
          .filter((client) => client.merged_into_client_id == null)
          .map((client) => [String(client.id), String(client.canonical_name ?? "")]),
      );
      const aliasMap = new Map<string, { client_id: string; canonical_name: string }>();
      for (const alias of aliasRes.data ?? []) {
        const key = normalizeClientKey(String(alias.alias_text ?? ""));
        if (!key || aliasMap.has(key)) continue;
        const canonical = clientById.get(String(alias.client_id));
        if (canonical === undefined) continue;
        aliasMap.set(key, { client_id: String(alias.client_id), canonical_name: canonical });
      }
      aliasByOrg.set(organizationId, aliasMap);
    }),
  );

  const matchingJobs: TodayActivityJob[] = [];
  const seenRecords = new Set<string>();
  for (const job of survivingRecords) {
    const recordId = String(job.id);
    if (seenRecords.has(recordId)) continue;
    seenRecords.add(recordId);
    const board = boardById.get(String(job.board_id));
    if (!board) continue;
    const byColumn = cellsByRecord.get(recordId) ?? new Map<string, CellValueRow>();

    let matchedGroups = matchedRecordGroups.get(recordId);
    if (!matchedGroups) {
      matchedGroups = new Map<string, string>();
      for (const [columnId, cell] of byColumn) {
        if (!selectedIds.has(columnId) || !valueMatchesDay(cellValue(cell), today)) continue;
        const metadata = columnById.get(columnId);
        if (metadata) matchedGroups.set(normalizeLabel(metadata.label), metadata.label);
      }
    }
    if (matchedGroups.size === 0) continue;

    const clientColumnId = clientColumnIdByBoard.get(String(job.board_id));
    const clientRaw = extractCellText(
      clientColumnId ? byColumn.get(clientColumnId) : undefined,
    );
    const aliasMap = aliasByOrg.get(String(board.organization_id));
    const aliasMatch = clientRaw ? aliasMap?.get(normalizeClientKey(clientRaw)) : undefined;
    const clientName = aliasMatch?.canonical_name ?? clientRaw ?? null;

    const statusColumn = statusColumnByBoard.get(String(job.board_id));
    const statusCell = statusColumn ? byColumn.get(String(statusColumn.id)) : undefined;
    const status = statusCell
      ? resolveCellDisplayText(
          (statusColumn?.settings ?? {}) as Record<string, unknown>,
          statusCell.value,
          statusCell.value_text,
        ).trim() || null
      : null;

    const dueColumn = [...byColumn.entries()].find(([columnId]) => {
      if (!selectedIds.has(columnId)) return false;
      const label = columnById.get(columnId)?.label ?? "";
      return /due|deadline/i.test(label);
    });
    const dueAt = dueColumn
      ? dueSortValue(dueColumn[1].value, dueColumn[1].value_text)
      : null;

    const workspaceId = job.workspace_id ?? board.workspace_id ?? "";
    matchingJobs.push({
      id: recordId,
      name: job.title ?? "Untitled",
      clientId: aliasMatch?.client_id ?? null,
      clientName,
      workspaceId: String(workspaceId),
      workspaceName: workspaceNameById.get(normalizeWorkspaceId(workspaceId)) ?? "Workspace",
      boardId: String(job.board_id),
      boardName: board.name,
      boardSlug: board.slug ?? null,
      status,
      matchedColumns: [...matchedGroups.entries()]
        .map(([id, label]) => ({ id, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      dueAt,
    });
  }

  return finish(matchingJobs);
}
