import "server-only";

import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import { stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TempBackupFile } from "./types";

export const BACKUP_SCHEMA_VERSION = 1;

export interface BoardWorkbookInput {
  board: Record<string, unknown>;
  columns: Array<Record<string, unknown>>;
  groups: Array<Record<string, unknown>>;
  records: Array<Record<string, unknown>>;
  cellValues: Array<Record<string, unknown>>;
  members: Array<Record<string, unknown>>;
  comments: Array<Record<string, unknown>>;
  activity: Array<Record<string, unknown>>;
  exportedAt: string;
}

export interface WorkspaceWorkbookInput {
  workspace: Record<string, unknown>;
  members: Array<Record<string, unknown>>;
  boards: Array<Record<string, unknown>>;
  counts: Record<string, number>;
  exportedAt: string;
}

export interface BoardWorkbookStreamInput {
  board: Record<string, unknown>;
  columns: Array<Record<string, unknown>>;
  groups: Array<Record<string, unknown>>;
  records: AsyncIterable<{ record: Record<string, unknown>; fields: Map<string, unknown> }>;
  members: AsyncIterable<Record<string, unknown>>;
  activity: AsyncIterable<Record<string, unknown>>;
  exportedAt: string;
}

function toCellValue(value: unknown): ExcelJS.CellValue {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value;
  if (typeof value === "object") return JSON.stringify(value);
  return value as ExcelJS.CellValue;
}

function addDataSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  rows: Array<Record<string, unknown>>,
  preferredHeaders?: string[],
): void {
  const headers = preferredHeaders ?? Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  sheet.addRow(headers);
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  header.alignment = { vertical: "middle" };

  for (const row of rows) {
    sheet.addRow(headers.map((key) => toCellValue(row[key])));
  }

  for (let index = 0; index < headers.length; index += 1) {
    const headerName = headers[index] ?? "";
    const maxLength = Math.max(
      headerName.length,
      ...rows.slice(0, 1000).map((row) => {
        const value = row[headerName];
        return value == null ? 0 : String(value).length;
      }),
    );
    const column = sheet.getColumn(index + 1);
    column.width = Math.min(48, Math.max(12, maxLength + 2));
    if (/date|created|updated|exported|time/i.test(headerName)) {
      column.numFmt = "yyyy-mm-dd hh:mm";
    }
  }
}

function toWorkbookValue(value: unknown, key: string): unknown {
  if (typeof value === "string" && /date|created|updated|exported|time/i.test(key)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return value;
}

function itemHeadersFor(columns: Array<Record<string, unknown>>): string[] {
  return [
    "ID",
    "Item",
    "Status",
    "Assignee",
    "Start date",
    "Due date",
    "Priority",
    "Tags",
    "Group",
    "Created at",
    "Updated at",
    ...columns
      .map((column) => String(column.label ?? column.key ?? column.id))
      .filter((header) => !["status", "assignee", "start date", "due date", "priority", "tags"].includes(header.toLowerCase())),
  ];
}

function itemRowFor(
  record: Record<string, unknown>,
  fields: Map<string, unknown>,
  columns: Array<Record<string, unknown>>,
  groups: Map<string, string>,
  headers: string[],
): Record<string, unknown> {
  const valuesByLabel = new Map<string, unknown>();
  for (const column of columns) {
    const label = String(column.label ?? column.key ?? column.id);
    valuesByLabel.set(label.toLowerCase(), fields.get(String(column.id)));
  }
  const fieldValue = (hint: RegExp) => {
    for (const [label, value] of valuesByLabel) if (hint.test(label)) return value;
    return "";
  };
  const row: Record<string, unknown> = {
    ID: record.id,
    Item: record.title,
    Status: record.status ?? fieldValue(/status|state/),
    Assignee: fieldValue(/assignee|owner|assigned to|person/),
    "Start date": fieldValue(/start|receive|created date/),
    "Due date": fieldValue(/due|deadline|delivery/),
    Priority: fieldValue(/priority/),
    Tags: fieldValue(/tags?/),
    Group: groups.get(String(record.group_id ?? "")) ?? record.group_id ?? "",
    "Created at": record.created_at,
    "Updated at": record.updated_at,
  };
  for (const column of columns) {
    const label = String(column.label ?? column.key ?? column.id);
    if (headers.includes(label)) continue;
    row[label] = fields.get(String(column.id));
  }
  for (const key of Object.keys(row)) row[key] = toWorkbookValue(row[key], key);
  return row;
}

function makeStreamingSheet(
  workbook: ExcelJS.stream.xlsx.WorkbookWriter,
  name: string,
  headers: string[],
) {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const widths = headers.map((header) => Math.min(48, Math.max(12, header.length + 2)));
  headers.forEach((header, index) => {
    if (/date|created|updated|exported|time/i.test(header)) {
      sheet.getColumn(index + 1).numFmt = "yyyy-mm-dd hh:mm";
    }
  });
  const header = sheet.addRow(headers);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  header.commit();

  return {
    add(row: Record<string, unknown>) {
      const values = headers.map((key) => toCellValue(row[key]));
      values.forEach((value, index) => {
        widths[index] = Math.min(48, Math.max(widths[index], String(value ?? "").length + 2));
      });
      sheet.addRow(values).commit();
    },
    commit() {
      widths.forEach((width, index) => {
        sheet.getColumn(index + 1).width = width;
      });
      sheet.commit();
    },
  };
}

export async function writeBoardWorkbookToTemp(
  input: BoardWorkbookStreamInput,
): Promise<TempBackupFile> {
  const path = join(tmpdir(), `powerweave-backup-${randomUUID()}.xlsx`);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: path,
    useStyles: true,
    useSharedStrings: false,
  });
  workbook.creator = "PowerWeave Studio OS";
  workbook.created = new Date(input.exportedAt);

  try {
    const columns = [...input.columns].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
    const groups = new Map(input.groups.map((group) => [String(group.id), String(group.name ?? "")]));
    const headers = itemHeadersFor(columns);
    const items = makeStreamingSheet(workbook, "Items - Tasks", headers);
    for await (const { record, fields } of input.records) {
      items.add(itemRowFor(record, fields, columns, groups, headers));
    }
    items.commit();

    const columnGroups = makeStreamingSheet(workbook, "Columns - Groups", [
      "kind", "id", "key", "label", "type", "name", "color", "sort_order", "status",
    ]);
    for (const column of columns) columnGroups.add({ kind: "column", ...column });
    for (const group of input.groups) columnGroups.add({ kind: "group", ...group });
    columnGroups.commit();

    const members = makeStreamingSheet(workbook, "Members", ["user_id", "full_name", "email", "role", "can_edit"]);
    for await (const member of input.members) members.add(member);
    members.commit();

    makeStreamingSheet(workbook, "Comments", ["id", "record_id", "actor_user_id", "body", "created_at"]).commit();

    const activity = makeStreamingSheet(workbook, "Activity", [
      "id", "action", "actor_user_id", "record_id", "payload", "created_at",
    ]);
    for await (const row of input.activity) activity.add(row);
    activity.commit();

    const meta = makeStreamingSheet(workbook, "Meta", ["key", "value"]);
    meta.add({ key: "board_id", value: input.board.id });
    meta.add({ key: "name", value: input.board.name });
    meta.add({ key: "exported_at", value: input.exportedAt });
    meta.add({ key: "schema_version", value: BACKUP_SCHEMA_VERSION });
    meta.commit();
    await workbook.commit();
    const file = await stat(path);
    return { kind: "temp-file", path, size: file.size };
  } catch (error) {
    await unlink(path).catch(() => undefined);
    throw error;
  }
}

export function buildBoardWorkbook(input: BoardWorkbookInput): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PowerWeave Studio OS";
  workbook.created = new Date(input.exportedAt);

  const columns = [...input.columns].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
  const groups = new Map(input.groups.map((group) => [String(group.id), String(group.name ?? "")]));
  const recordValues = new Map<string, Map<string, unknown>>();
  for (const cell of input.cellValues) {
    const recordId = String(cell.record_id ?? "");
    const fields = recordValues.get(recordId) ?? new Map<string, unknown>();
    fields.set(String(cell.column_id ?? ""), cell.value ?? cell.value_text ?? "");
    recordValues.set(recordId, fields);
  }

  const itemHeaders = itemHeadersFor(columns);
  const itemRows = input.records.map((record) => itemRowFor(
    record,
    recordValues.get(String(record.id)) ?? new Map<string, unknown>(),
    columns,
    groups,
    itemHeaders,
  ));
  addDataSheet(workbook, "Items - Tasks", itemRows, itemHeaders);
  addDataSheet(workbook, "Columns - Groups", [
    ...columns.map((column) => ({ kind: "column", ...column })),
    ...input.groups.map((group) => ({ kind: "group", ...group })),
  ], ["kind", "id", "key", "label", "type", "name", "color", "sort_order", "status"]);
  addDataSheet(workbook, "Members", input.members, ["user_id", "full_name", "email", "role", "can_edit"]);
  addDataSheet(workbook, "Comments", input.comments, ["id", "record_id", "actor_user_id", "body", "created_at"]);
  addDataSheet(workbook, "Activity", input.activity, ["id", "action", "actor_user_id", "record_id", "payload", "created_at"]);
  addDataSheet(workbook, "Meta", [
    { key: "board_id", value: input.board.id },
    { key: "name", value: input.board.name },
    { key: "exported_at", value: input.exportedAt },
    { key: "schema_version", value: BACKUP_SCHEMA_VERSION },
  ]);
  return workbook;
}

export function buildWorkspaceSummaryWorkbook(input: WorkspaceWorkbookInput): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  addDataSheet(workbook, "Workspace", [
    { key: "id", value: input.workspace.id },
    { key: "name", value: input.workspace.name },
    { key: "slug", value: input.workspace.slug },
    { key: "exported_at", value: input.exportedAt },
    { key: "schema_version", value: BACKUP_SCHEMA_VERSION },
  ]);
  addDataSheet(workbook, "Members", input.members, ["user_id", "full_name", "email", "role", "can_edit"]);
  addDataSheet(workbook, "Boards", input.boards, ["id", "name", "slug", "status", "created_at"]);
  addDataSheet(workbook, "Counts", Object.entries(input.counts).map(([key, value]) => ({ key, value })), ["key", "value"]);
  return workbook;
}

export async function workbookToBuffer(workbook: ExcelJS.Workbook): Promise<Buffer> {
  const output = await workbook.xlsx.writeBuffer();
  return Buffer.from(output);
}
