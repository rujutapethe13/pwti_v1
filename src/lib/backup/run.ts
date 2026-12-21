import "server-only";

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { createServiceClient } from "@/lib/supabase/server";
import { buildWorkspaceSummaryWorkbook, workbookToBuffer, BACKUP_SCHEMA_VERSION, writeBoardWorkbookToTemp } from "./excel";
import { OneDriveDestination } from "./destination";
import { refreshAccessToken } from "./graph";
import { sanitizeBackupName } from "./names";
import { selectBackupFoldersForDeletion } from "./retention";
import type { TempBackupFile } from "./types";

const PAGE_SIZE = 1000;
const DEFAULT_RETENTION = 14;
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface BackupRunRow {
  id: string;
  workspace_id: string;
  trigger_type: "manual" | "cron";
  status: "running" | "success" | "partial" | "failed" | "interrupted";
  board_ids: string[];
  current_board_index: number;
  folder_path: string;
  retention_count: number;
  started_at: string;
  completed_at: string | null;
  heartbeat_at?: string;
  error_details: unknown[];
}

export const RESUMABLE_STATUSES: BackupRunRow["status"][] = ["failed", "partial", "interrupted"];

export function isResumableStatus(status: BackupRunRow["status"]): boolean {
  return RESUMABLE_STATUSES.includes(status);
}

export function shouldCaptureBackupView(
  status: unknown,
  viewMode: "pending" | "resume" | "failed-only",
): boolean {
  return (status === "pending" && viewMode !== "failed-only")
    || (status === "failed" && viewMode !== "pending");
}

interface BackupBoardView {
  id: string;
  name: string;
  type: string;
}

async function hash(content: Buffer | TempBackupFile): Promise<string> {
  const digest = createHash("sha256");
  if (Buffer.isBuffer(content)) return digest.update(content).digest("hex");
  for await (const chunk of createReadStream(content.path)) digest.update(chunk);
  return digest.digest("hex");
}

function contentSize(content: Buffer | TempBackupFile): number {
  return Buffer.isBuffer(content) ? content.length : content.size;
}

function dateFolder(now = new Date()): string {
  return now.toISOString().slice(0, 16).replace("T", "_").replace(":", "");
}

function folderSegments(run: BackupRunRow): string[] {
  return run.folder_path.split("/").filter(Boolean);
}

async function uniqueBoardName(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  runId: string,
  boardId: string,
  name: string,
): Promise<string> {
  const safeName = sanitizeBackupName(name);
  const { data, error } = await supabase.from("backup_files")
    .select("board_id")
    .eq("run_id", runId)
    .eq("file_path", `boards/${safeName}.xlsx`)
    .maybeSingle();
  if (error) throw new Error(`Could not check duplicate board names: ${error.message}`);
  return data && data.board_id !== boardId ? `${safeName}-${boardId.slice(0, 8)}` : safeName;
}

async function pagedRows(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  table: string,
  column: string,
  value: string,
  orderColumn = "id",
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from(table)
      .select("*")
      .eq(column, value)
      .order(orderColumn, { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not read ${table} page ${Math.floor(from / PAGE_SIZE) + 1}: ${error.message}`);
    rows.push(...(data as Array<Record<string, unknown>> ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

async function workspaceMembers(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  workspaceId: string,
): Promise<Array<Record<string, unknown>>> {
  const memberships = await pagedRows(supabase, "workspace_members", "workspace_id", workspaceId, "user_id");
  const userIds = memberships.map((member) => String(member.user_id ?? "")).filter(Boolean);
  const profiles: Array<Record<string, unknown>> = [];
  for (let from = 0; from < userIds.length; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, full_name, email, avatar_url")
      .in("id", userIds.slice(from, from + PAGE_SIZE));
    if (error) throw new Error(`Could not read workspace member profiles: ${error.message}`);
    profiles.push(...(data as Array<Record<string, unknown>> ?? []));
  }
  const profilesById = new Map(profiles.map((profile) => [String(profile.id), profile]));
  return memberships.map((member) => ({
    ...profilesById.get(String(member.user_id)) ?? {},
    user_id: member.user_id,
    role: member.is_owner === true ? "owner" : member.role,
    can_edit: member.can_edit,
  }));
}

async function* streamRows(
  rows: Array<Record<string, unknown>>,
): AsyncGenerator<Record<string, unknown>> {
  for (const row of rows) yield row;
}

async function* streamBoardRecords(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  boardId: string,
): AsyncGenerator<{ record: Record<string, unknown>; fields: Map<string, unknown> }> {
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.from("records")
      .select("*")
      .eq("board_id", boardId)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not read records page ${Math.floor(from / PAGE_SIZE) + 1}: ${error.message}`);
    const records = data as Array<Record<string, unknown>> ?? [];
    if (!records.length) break;

    const fieldsByRecord = new Map<string, Map<string, unknown>>();
    const recordIds = records.map((record) => String(record.id));
    for (let cellFrom = 0; ; cellFrom += PAGE_SIZE) {
      const { data: cellRows, error: cellError } = await supabase.from("cell_values")
        .select("id, record_id, column_id, value, value_text")
        .eq("board_id", boardId)
        .in("record_id", recordIds)
        .order("id", { ascending: true })
        .range(cellFrom, cellFrom + PAGE_SIZE - 1);
      if (cellError) throw new Error(`Could not read cell values for records page: ${cellError.message}`);
      for (const cell of cellRows ?? []) {
        const recordId = String(cell.record_id);
        const fields = fieldsByRecord.get(recordId) ?? new Map<string, unknown>();
        fields.set(String(cell.column_id), cell.value ?? cell.value_text ?? "");
        fieldsByRecord.set(recordId, fields);
      }
      if (!cellRows || cellRows.length < PAGE_SIZE) break;
    }

    for (const record of records) {
      yield {
        record,
        fields: fieldsByRecord.get(String(record.id)) ?? new Map<string, unknown>(),
      };
    }
    if (records.length < PAGE_SIZE) break;
  }
}

async function* streamBoardActivity(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  boardId: string,
): AsyncGenerator<Record<string, unknown>> {
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.from("activity_logs")
      .select("*")
      .eq("board_id", boardId)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not read activity page ${Math.floor(from / PAGE_SIZE) + 1}: ${error.message}`);
    for (const row of data as Array<Record<string, unknown>> ?? []) yield row;
    if (!data || data.length < PAGE_SIZE) break;
  }
}

async function addFileRecord(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  run: BackupRunRow,
  file: {
    boardId?: string;
    viewId?: string;
    type: "summary" | "manifest" | "board" | "view";
    path: string;
    content?: Buffer | TempBackupFile;
    status: "pending" | "success" | "failed" | "skipped";
    error?: string;
  },
): Promise<void> {
  const fileSize = file.content ? contentSize(file.content) : 0;
  const sha256 = file.content ? await hash(file.content) : null;
  const { error } = await supabase.from("backup_files").upsert({
    run_id: run.id,
    workspace_id: run.workspace_id,
    board_id: file.boardId ?? null,
    view_id: file.viewId ?? null,
    file_type: file.type,
    file_path: file.path,
    file_size: fileSize,
    sha256,
    status: file.status,
    error_details: file.error ?? null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "run_id,file_path" });
  if (error) throw new Error(`Could not record backup file ${file.path}: ${error.message}`);
}

async function uploadAndRecord(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  destination: OneDriveDestination,
  run: BackupRunRow,
  relativePath: string,
  content: Buffer | TempBackupFile,
  type: "summary" | "manifest" | "board",
  boardId?: string,
): Promise<void> {
  try {
    const segments = relativePath.split("/");
    await destination.upload([...folderSegments(run), ...segments.slice(0, -1)], segments[segments.length - 1], content, type === "board" || type === "summary"
      ? XLSX_TYPE
      : "application/json");
    await addFileRecord(supabase, run, {
      boardId,
      type,
      path: relativePath,
      content,
      status: "success",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "OneDrive upload failed";
    await addFileRecord(supabase, run, { boardId, type, path: relativePath, content, status: "failed", error: message });
    throw error;
  }
}

export async function createBackupRun(
  workspaceId: string,
  startedBy: string | null,
  triggerType: "manual" | "cron",
): Promise<BackupRunRow> {
  const supabase = await createServiceClient();
  const { data: workspace, error: workspaceError } = await supabase
    .from("workspaces")
    .select("id, name")
    .eq("id", workspaceId)
    .maybeSingle();
  if (workspaceError || !workspace) throw new Error(`Could not load workspace: ${workspaceError?.message ?? "not found"}`);

  const { data: activeRun, error: activeRunError } = await supabase
    .from("backup_runs")
    .select("id, started_at, status")
    .eq("workspace_id", workspaceId)
    .eq("status", "running")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (activeRunError) throw new Error(`Could not check for an active backup: ${activeRunError.message}`);
  if (activeRun) {
    throw new Error(
      `A backup is already running for this workspace (started ${new Date(String(activeRun.started_at)).toLocaleString()}). Wait for it to finish or resume it instead.`,
    );
  }

  const boardIds: string[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("boards")
      .select("id")
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not list workspace boards: ${error.message}`);
    boardIds.push(...(data ?? []).map((board) => String(board.id)));
    if (!data || data.length < PAGE_SIZE) break;
  }

  const folderPath = [
    "PowerWeaveBackups",
    sanitizeBackupName(String(workspace.name)),
    dateFolder(),
  ].join("/");
  const { data: run, error } = await supabase
    .from("backup_runs")
    .insert({
      workspace_id: workspaceId,
      started_by: startedBy,
      trigger_type: triggerType,
      board_ids: boardIds,
      folder_path: folderPath,
      retention_count: DEFAULT_RETENTION,
      heartbeat_at: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (error || !run) throw new Error(`Could not create backup run: ${error?.message ?? "unknown error"}`);

  const result = run as BackupRunRow;
  try {
    const token = await refreshAccessToken(workspaceId);
    const destination = new OneDriveDestination(token);
    await destination.ensureFolder(folderSegments(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not prepare OneDrive folder";
    const { error: updateError } = await supabase.from("backup_runs").update({
      status: "failed",
      completed_at: new Date().toISOString(),
      error_details: [{ error: message }],
    }).eq("id", result.id);
    if (updateError) throw new Error(`${message}; could not record failed run: ${updateError.message}`);
    throw error;
  }
  return result;
}

async function exportBoard(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  run: BackupRunRow,
  boardId: string,
): Promise<{ board: Record<string, unknown>; views: BackupBoardView[] }> {
  const { data: board, error: boardError } = await supabase
    .from("boards")
    .select("*")
    .eq("id", boardId)
    .eq("workspace_id", run.workspace_id)
    .maybeSingle();
  if (boardError || !board) throw new Error(`Could not read board ${boardId}: ${boardError?.message ?? "not found"}`);

  const [columns, groups, views, members] = await Promise.all([
    pagedRows(supabase, "columns", "board_id", boardId),
    pagedRows(supabase, "groups", "board_id", boardId),
    pagedRows(supabase, "views", "board_id", boardId),
    workspaceMembers(supabase, run.workspace_id),
  ]);
  const boardName = await uniqueBoardName(supabase, run.id, boardId, String(board.name));
  const exportedAt = new Date().toISOString();
  const workbookFile = await writeBoardWorkbookToTemp({
    board,
    columns,
    groups,
    records: streamBoardRecords(supabase, boardId),
    members: streamRows(members),
    activity: streamBoardActivity(supabase, boardId),
    exportedAt,
  });
  try {
    const relativePath = `boards/${boardName}.xlsx`;
    const token = await refreshAccessToken(run.workspace_id);
    const destination = new OneDriveDestination(token);
    await uploadAndRecord(supabase, destination, run, relativePath, workbookFile, "board", boardId);
  } finally {
    await unlink(workbookFile.path);
  }

  const viewList = views.map((view) => ({
    id: String(view.id),
    name: String(view.name ?? view.type ?? "View"),
    type: String(view.type ?? "table"),
  }));
  const seenViewPaths = new Set<string>();
  for (const view of viewList) {
    const base = sanitizeBackupName(view.name);
    const path = `views/${boardName}/${base}.png`;
    const uniquePath = seenViewPaths.has(path)
      ? `views/${boardName}/${base}-${view.id.slice(0, 8)}.png`
      : path;
    seenViewPaths.add(path);
    await addFileRecord(supabase, run, {
      boardId,
      viewId: view.id,
      type: "view",
      path: uniquePath,
      status: run.trigger_type === "cron" ? "skipped" : "pending",
      error: run.trigger_type === "cron" ? "Skipped (needs browser)" : undefined,
    });
  }
  return { board, views: viewList };
}

async function advanceBackupBoard(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  run: BackupRunRow,
): Promise<BackupRunRow> {
  const nextIndex = run.current_board_index + 1;
  const { error } = await supabase.from("backup_runs")
    .update({ current_board_index: nextIndex, heartbeat_at: new Date().toISOString() })
    .eq("id", run.id);
  if (error) throw new Error(`Could not advance backup progress: ${error.message}`);
  return { ...run, current_board_index: nextIndex, heartbeat_at: new Date().toISOString() };
}

async function heartbeatRun(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  run: BackupRunRow,
): Promise<BackupRunRow> {
  const now = new Date().toISOString();
  const { error } = await supabase.from("backup_runs")
    .update({ heartbeat_at: now })
    .eq("id", run.id);
  if (error) throw new Error(`Could not record backup heartbeat: ${error.message}`);
  return { ...run, heartbeat_at: now };
}

export async function processNextBackupBoard(
  runId: string,
  viewMode: "pending" | "resume" | "failed-only" = "pending",
): Promise<{
  done: boolean;
  board?: { id: string; name: string; slug: string; views: BackupBoardView[] };
}> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase.from("backup_runs").select("*").eq("id", runId).maybeSingle();
  if (error || !data) throw new Error(`Could not load backup run: ${error?.message ?? "not found"}`);
  let run = data as BackupRunRow;

  while (run.current_board_index < run.board_ids.length) {
    const boardId = run.board_ids[run.current_board_index];
    if (run.trigger_type === "manual") {
      const { data: boardFile, error: boardFileError } = await supabase.from("backup_files")
        .select("status")
        .eq("run_id", run.id)
        .eq("board_id", boardId)
        .eq("file_type", "board")
        .maybeSingle();
      if (boardFileError) throw new Error(`Could not inspect board progress: ${boardFileError.message}`);
      if (boardFile?.status === "success") {
        const { data: board, error: boardError } = await supabase.from("boards")
          .select("name, slug")
          .eq("id", boardId)
          .eq("workspace_id", run.workspace_id)
          .maybeSingle();
        if (boardError || !board) throw new Error(`Could not resume board ${boardId}: ${boardError?.message ?? "not found"}`);
        const views = (await pagedRows(supabase, "views", "board_id", boardId)).map((view) => ({
          id: String(view.id),
          name: String(view.name ?? view.type ?? "View"),
          type: String(view.type ?? "table"),
        }));
        const fileRows = await pagedRows(supabase, "backup_files", "run_id", run.id);
        const boardFiles = fileRows.filter((file) => file.board_id === boardId && file.file_type === "view");
        const boardName = await uniqueBoardName(supabase, run.id, boardId, String(board.name));
        const existingByView = new Map(boardFiles.map((file) => [String(file.view_id), file]));
        const seenPaths = new Set(boardFiles.map((file) => String(file.file_path)));
        const viewsToCapture: BackupBoardView[] = [];

        for (const [index, view] of views.entries()) {
          let file = existingByView.get(view.id);
          if (!file && viewMode === "failed-only") continue;
          if (!file) {
            const base = sanitizeBackupName(view.name);
            const standardPath = `views/${boardName}/${base}.png`;
            const path = seenPaths.has(standardPath)
              ? `views/${boardName}/${base}-${view.id.slice(0, 8)}.png`
              : standardPath;
            seenPaths.add(path);
            await addFileRecord(supabase, run, {
              boardId,
              viewId: view.id,
              type: "view",
              path,
              status: "pending",
            });
            file = { view_id: view.id, status: "pending" };
          }
          if (shouldCaptureBackupView(file.status, viewMode)) viewsToCapture.push(view);
        }

        if (viewsToCapture.length) {
          run = await heartbeatRun(supabase, run);
          return {
            done: false,
            board: { id: boardId, name: String(board.name), slug: String(board.slug), views: viewsToCapture },
          };
        }
        run = await advanceBackupBoard(supabase, run);
        continue;
      }
      if (viewMode === "failed-only") {
        run = await advanceBackupBoard(supabase, run);
        continue;
      }
    }

  try {
    const exported = await exportBoard(supabase, run, boardId);
    if (run.trigger_type === "cron") run = await advanceBackupBoard(supabase, run);
    run = await heartbeatRun(supabase, run);
    return {
      done: false,
      board: {
        id: boardId,
        name: String(exported.board.name),
        slug: String(exported.board.slug),
        views: exported.views,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Board export failed";
    const { data: boardFile, error: boardFileError } = await supabase.from("backup_files")
      .select("id")
      .eq("run_id", run.id)
      .eq("board_id", boardId)
      .eq("file_type", "board")
      .maybeSingle();
    if (boardFileError) throw new Error(`Board export failed (${message}); could not inspect file state: ${boardFileError.message}`);
    if (!boardFile) {
      await addFileRecord(supabase, run, {
        boardId,
        type: "board",
        path: `boards/${boardId}.xlsx`,
        status: "failed",
        error: message,
      });
    } else {
      await addFileRecord(supabase, run, {
        boardId,
        type: "view",
        path: `views/${boardId}/export-error.txt`,
        status: "failed",
        error: message,
      });
    }
    await advanceBackupBoard(supabase, run);
    return { done: false, board: { id: boardId, name: boardId, slug: "", views: [] } };
  }
  }

  run = await heartbeatRun(supabase, run);
  await finalizeBackupRun(run);
  return { done: true };
}

async function exactCount(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  table: string,
  workspaceId: string,
): Promise<number> {
  const { count, error } = await supabase.from(table).select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId);
  if (error) throw new Error(`Could not count ${table}: ${error.message}`);
  return count ?? 0;
}

async function finalizeBackupRun(run: BackupRunRow): Promise<void> {
  const supabase = await createServiceClient();
  const { data: workspace, error: workspaceError } = await supabase
    .from("workspaces")
    .select("id, name, slug, description")
    .eq("id", run.workspace_id)
    .single();
  if (workspaceError) throw new Error(`Could not read workspace for summary: ${workspaceError.message}`);

  const [members, recordsCount, groupsCount, columnsCount] = await Promise.all([
    workspaceMembers(supabase, run.workspace_id),
    exactCount(supabase, "records", run.workspace_id),
    exactCount(supabase, "groups", run.workspace_id),
    exactCount(supabase, "columns", run.workspace_id),
  ]);
  const boards: Array<Record<string, unknown>> = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.from("boards")
      .select("id, name, slug, status, created_at")
      .eq("workspace_id", run.workspace_id)
      .order("name")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not list boards for summary: ${error.message}`);
    boards.push(...(data as Array<Record<string, unknown>> ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  const summary = buildWorkspaceSummaryWorkbook({
    workspace,
    members,
    boards,
    counts: { boards: boards.length, members: members.length, records: recordsCount, groups: groupsCount, columns: columnsCount },
    exportedAt: new Date().toISOString(),
  });
  const token = await refreshAccessToken(run.workspace_id);
  const destination = new OneDriveDestination(token);
  await uploadAndRecord(supabase, destination, run, "workspace-summary.xlsx", await workbookToBuffer(summary), "summary");

  const initialFileRows = await pagedRows(supabase, "backup_files", "run_id", run.id);
  for (const file of initialFileRows ?? []) {
    if (file.status !== "pending") continue;
    const { error: pendingError } = await supabase.from("backup_files").update({
      status: "failed",
      error_details: "Upload was not completed before the backup finished",
      updated_at: new Date().toISOString(),
    }).eq("run_id", run.id).eq("file_path", file.file_path);
    if (pendingError) throw new Error(`Could not mark incomplete screenshot: ${pendingError.message}`);
  }
  const fileRows = await pagedRows(supabase, "backup_files", "run_id", run.id);
  fileRows.sort((a, b) => String(a.file_path).localeCompare(String(b.file_path)));
  const manifest = {
    schema_version: BACKUP_SCHEMA_VERSION,
    app_version: process.env.npm_package_version ?? "0.1.0",
    workspace_id: workspace.id,
    workspace_name: workspace.name,
    exported_at: new Date().toISOString(),
    files: (fileRows ?? []).map((file) => ({
      path: file.file_path,
      size: Number(file.file_size ?? 0),
      sha256: file.sha256,
      status: file.status,
      error: file.error_details,
    })),
  };
  await uploadAndRecord(
    supabase,
    destination,
    run,
    "manifest.json",
    Buffer.from(JSON.stringify(manifest, null, 2)),
    "manifest",
  );

  const errorDetails = (fileRows ?? [])
    .filter((file) => file.status === "failed" || file.status === "skipped")
    .map((file) => ({ file: file.file_path, status: file.status, error: file.error_details }));
  let retentionError: string | null = null;
  try {
    const workspaceFolder = folderSegments(run).slice(0, 2);
    const backups = await destination.listFolders(workspaceFolder);
    const obsolete = selectBackupFoldersForDeletion(backups, run.retention_count || DEFAULT_RETENTION);
    for (const folder of obsolete) await destination.deleteItem(folder.id);
  } catch (error) {
    retentionError = error instanceof Error ? error.message : "Retention cleanup failed";
    errorDetails.push({ file: "retention", status: "failed", error: retentionError });
  }

  const statuses = (fileRows ?? []).map((file) => String(file.status));
  const finalStatus = statuses.includes("failed") || statuses.includes("skipped") || retentionError
    ? statuses.every((status) => status !== "success") ? "failed" : "partial"
    : "success";
  const folderUrl = await destination.folderUrl(folderSegments(run));
  const { data: folder, error: folderError } = await supabase
    .from("backup_runs")
    .select("onedrive_url")
    .eq("id", run.id)
    .maybeSingle();
  if (folderError) throw new Error(`Could not update backup run: ${folderError.message}`);
  const { error: updateError } = await supabase.from("backup_runs").update({
    status: finalStatus,
    completed_at: new Date().toISOString(),
    error_details: errorDetails,
    onedrive_url:     folderUrl || folder?.onedrive_url,
  }).eq("id", run.id);
  if (updateError) throw new Error(`Could not complete backup run: ${updateError.message}`);
}

export async function markStaleRunsInterrupted(workspaceId: string | null = null, maxIdleMinutes = 120): Promise<number> {
  const supabase = await createServiceClient();
  const cutoff = new Date(Date.now() - maxIdleMinutes * 60 * 1000).toISOString();
  let query = supabase.from("backup_runs")
    .select("id, workspace_id, started_at, heartbeat_at, status, error_details")
    .eq("status", "running")
    .or(`heartbeat_at.lt.${cutoff},and(heartbeat_at.is.null,started_at.lt.${cutoff})`)
    .order("started_at", { ascending: true });
  if (workspaceId) query = query.eq("workspace_id", workspaceId);
  const { data: stale, error } = await query;
  if (error) throw new Error(`Could not find stale backup runs: ${error.message}`);
  let removed = 0;
  for (const run of stale ?? []) {
    const runRow = run as unknown as BackupRunRow;
    const lastBeat = runRow.heartbeat_at ?? runRow.started_at;
    const { error: updateError } = await supabase.from("backup_runs")
      .update({
        status: "interrupted",
        completed_at: new Date().toISOString(),
        heartbeat_at: null,
        error_details: [
          ...(Array.isArray(runRow.error_details) ? runRow.error_details : []),
          { error: `Backup interrupted: no heartbeat since ${new Date(lastBeat).toLocaleString()} (idle ${maxIdleMinutes} minutes)` },
        ],
      })
      .eq("id", runRow.id)
      .eq("status", "running");
    if (updateError) throw new Error(`Could not mark stale run ${runRow.id} as interrupted: ${updateError.message}`);
    removed += 1;
  }
  return removed;
}

export async function recordUploadedView(
  runId: string,
  boardId: string,
  viewId: string,
  fileId: string,
): Promise<void> {
  const supabase = await createServiceClient();
  const { data: run, error: runError } = await supabase.from("backup_runs").select("*").eq("id", runId).maybeSingle();
  if (runError || !run) throw new Error(`Could not load backup run: ${runError?.message ?? "not found"}`);
  const runRow = run as BackupRunRow;
  const { data: file, error: fileError } = await supabase.from("backup_files").select("*")
    .eq("id", fileId).eq("run_id", runId).eq("board_id", boardId).eq("view_id", viewId).maybeSingle();
  if (fileError || !file) throw new Error(`Could not load pending view upload: ${fileError?.message ?? "not found"}`);
  if (file.status !== "pending" || !file.storage_path) throw new Error("View upload is not pending");

  try {
    const { data: object, error: downloadError } = await supabase.storage
      .from("backup-temp")
      .download(String(file.storage_path));
    if (downloadError || !object) throw new Error(`Could not read temporary view: ${downloadError?.message ?? "not found"}`);
    const content = Buffer.from(await object.arrayBuffer());
    const token = await refreshAccessToken(runRow.workspace_id);
    const destination = new OneDriveDestination(token);
    const filePath = String(file.file_path);
    const segments = filePath.split("/");
    await destination.upload(
      [...folderSegments(runRow), ...segments.slice(0, -1)],
      segments[segments.length - 1],
      content,
      "image/png",
    );
    const { error: removeError } = await supabase.storage.from("backup-temp").remove([String(file.storage_path)]);
    if (removeError) throw new Error(`View uploaded but temporary object cleanup failed: ${removeError.message}`);
    const { error: updateError } = await supabase.from("backup_files").update({
      status: "success",
      file_size: content.length,
      sha256: hash(content),
      storage_path: null,
      updated_at: new Date().toISOString(),
    }).eq("id", fileId);
    if (updateError) throw new Error(`Could not record uploaded view: ${updateError.message}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "View upload failed";
    await supabase.from("backup_files").update({
      status: "failed",
      error_details: message,
      updated_at: new Date().toISOString(),
    }).eq("id", fileId);
    throw error;
  }
}

export async function markViewUploadFailed(
  runId: string,
  boardId: string,
  viewId: string,
  fileId: string,
  message: string,
): Promise<void> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase.from("backup_files").update({
    status: "failed",
    error_details: message.slice(0, 1000),
    updated_at: new Date().toISOString(),
  }).eq("id", fileId).eq("run_id", runId).eq("board_id", boardId).eq("view_id", viewId).eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (error) throw new Error(`Could not record view failure: ${error.message}`);
  if (!data) throw new Error("Pending view upload was not found");
}

export async function createViewUpload(
  runId: string,
  boardId: string,
  viewId: string,
): Promise<{ fileId: string; path: string; token: string }> {
  const supabase = await createServiceClient();
  const { data: run, error: runError } = await supabase.from("backup_runs").select("*").eq("id", runId).maybeSingle();
  if (runError || !run) throw new Error(`Could not load backup run: ${runError?.message ?? "not found"}`);
  const runRow = run as BackupRunRow;
  if (runRow.status !== "running" || runRow.trigger_type !== "manual") throw new Error("This run cannot accept browser screenshots");
  if (!runRow.board_ids.includes(boardId)) throw new Error("Board is not part of this backup run");

  const { data: board, error: boardError } = await supabase.from("boards").select("name").eq("id", boardId).single();
  const { data: view, error: viewError } = await supabase.from("views").select("name").eq("id", viewId).eq("board_id", boardId).single();
  if (boardError || !board || viewError || !view) throw new Error("Board view was not found");

  const boardName = await uniqueBoardName(supabase, runId, boardId, String(board.name));
  const viewName = sanitizeBackupName(String(view.name));
  let filePath = `views/${boardName}/${viewName}.png`;
  const { data: existingPath, error: existingPathError } = await supabase.from("backup_files")
    .select("view_id")
    .eq("run_id", runId)
    .eq("file_path", filePath)
    .maybeSingle();
  if (existingPathError) throw new Error(`Could not check screenshot path: ${existingPathError.message}`);
  if (existingPath && existingPath.view_id !== viewId) {
    filePath = `views/${boardName}/${viewName}-${viewId.slice(0, 8)}.png`;
  }
  const storagePath = `${runId}/${boardId}/${viewId}.png`;
  const { data: file, error: fileError } = await supabase.from("backup_files").upsert({
    run_id: runId,
    workspace_id: runRow.workspace_id,
    board_id: boardId,
    view_id: viewId,
    file_type: "view",
    file_path: filePath,
    storage_path: storagePath,
    status: "pending",
    updated_at: new Date().toISOString(),
  }, { onConflict: "run_id,file_path" }).select("id").single();
  if (fileError || !file) throw new Error(`Could not record screenshot upload: ${fileError?.message ?? "unknown error"}`);

  const { data: signed, error: signedError } = await supabase.storage
    .from("backup-temp")
    .createSignedUploadUrl(storagePath, { upsert: true });
  if (signedError || !signed) throw new Error(`Could not issue temporary upload URL: ${signedError?.message ?? "unknown error"}`);
  return { fileId: String(file.id), path: storagePath, token: signed.token };
}

export async function backupConnectionStatus(workspaceId: string): Promise<{
  connected: boolean;
  needsReconnect: boolean;
  email: string | null;
}> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase.from("backup_connections")
    .select("status, onedrive_email").eq("workspace_id", workspaceId).maybeSingle();
  if (error) throw new Error(`Could not load backup connection: ${error.message}`);
  return {
    connected: data?.status === "connected",
    needsReconnect: data?.status === "needs_reconnect",
    email: data?.onedrive_email ?? null,
  };
}

export async function disconnectBackup(workspaceId: string): Promise<void> {
  const supabase = await createServiceClient();
  const { error } = await supabase.from("backup_connections").delete().eq("workspace_id", workspaceId);
  if (error) throw new Error(`Could not disconnect OneDrive: ${error.message}`);
}

export async function recordConnection(input: {
  workspaceId: string;
  userId: string;
  refreshTokenEncrypted: string;
  onedriveUserId: string;
  onedriveEmail: string | null;
}): Promise<void> {
  const supabase = await createServiceClient();
  const { error } = await supabase.from("backup_connections").upsert({
    workspace_id: input.workspaceId,
    connected_by: input.userId,
    refresh_token_encrypted: input.refreshTokenEncrypted,
    onedrive_user_id: input.onedriveUserId,
    onedrive_email: input.onedriveEmail,
    status: "connected",
    updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) throw new Error(`Could not save OneDrive connection: ${error.message}`);
}

export async function cleanupOldTemporaryFiles(): Promise<number> {
  const supabase = await createServiceClient();
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const expired: Array<Record<string, unknown>> = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.from("backup_files")
      .select("id, storage_path, created_at")
      .in("status", ["pending", "failed"])
      .not("storage_path", "is", null)
      .lt("created_at", cutoff)
      .order("created_at", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not list orphaned backup uploads: ${error.message}`);
    expired.push(...(data as Array<Record<string, unknown>> ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  let removed = 0;
  for (const file of expired) {
    const path = String(file.storage_path);
    const { error: removeError } = await supabase.storage.from("backup-temp").remove([path]);
    if (removeError) throw new Error(`Could not remove orphaned backup upload ${path}: ${removeError.message}`);
    const { error: updateError } = await supabase.from("backup_files").update({
      status: "failed",
      storage_path: null,
      error_details: "Temporary upload expired after 24 hours",
      updated_at: new Date().toISOString(),
    }).eq("id", file.id);
    if (updateError) throw new Error(`Could not mark orphaned upload: ${updateError.message}`);
    removed += 1;
  }
  return removed;
}
