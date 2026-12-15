import { unlink } from "node:fs/promises";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it } from "vitest";
import { buildBoardWorkbook, workbookToBuffer, writeBoardWorkbookToTemp } from "@/lib/backup/excel";
import { decryptRefreshToken, encryptRefreshToken } from "@/lib/backup/crypto";
import { sanitizeBackupName } from "@/lib/backup/names";
import { selectBackupFoldersForDeletion } from "@/lib/backup/retention";
import {
  assertBackupEnvironment,
  getMicrosoftOAuthEnvironment,
  missingBackupEnvironment,
} from "@/lib/backup/env";

describe("backup helpers", () => {
  beforeEach(() => {
    process.env.BACKUP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  });

  it("sanitizes OneDrive folder names and uses a fallback for empty names", () => {
    expect(sanitizeBackupName(" client:/production? ")).toBe("clientproduction");
    expect(sanitizeBackupName("...")).toBe("untitled");
  });

  it("keeps the newest N folders and leaves the input order untouched", () => {
    const folders = [
      { id: "old", name: "2026-01-01_0000", lastModifiedDateTime: "2026-01-01T00:00:00Z" },
      { id: "new", name: "2026-01-03_0000", lastModifiedDateTime: "2026-01-03T00:00:00Z" },
      { id: "middle", name: "2026-01-02_0000", lastModifiedDateTime: "2026-01-02T00:00:00Z" },
    ];
    expect(selectBackupFoldersForDeletion(folders, 2).map((folder) => folder.id)).toEqual(["old"]);
    expect(folders.map((folder) => folder.id)).toEqual(["old", "new", "middle"]);
  });

  it("encrypts refresh tokens with authenticated encryption and rejects tampering", () => {
    const encrypted = encryptRefreshToken("refresh-token-value");
    expect(encrypted).not.toContain("refresh-token-value");
    expect(decryptRefreshToken(encrypted)).toBe("refresh-token-value");
    expect(() => decryptRefreshToken(`${encrypted.slice(0, -2)}aa`)).toThrow();
  });

  it("reports missing backup environment variables by name only", () => {
    const names = [
      "MS_CLIENT_ID",
      "MS_CLIENT_SECRET",
      "MS_TENANT_ID",
      "MS_REDIRECT_URI",
      "CRON_SECRET",
      "BACKUP_ENCRYPTION_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
    ];
    const saved = new Map(names.map((name) => [name, process.env[name]]));
    try {
      for (const name of names) delete process.env[name];
      process.env.MS_CLIENT_ID = "  ";
      expect(missingBackupEnvironment()).toEqual(names);
      expect(() => assertBackupEnvironment()).toThrow(/MS_CLIENT_ID, MS_CLIENT_SECRET/);

      for (const name of names) process.env[name] = "x";
      expect(missingBackupEnvironment()).toEqual([]);
      expect(() => assertBackupEnvironment()).not.toThrow();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("accepts the common tenant and flags blank or quoted Microsoft OAuth values", () => {
    const names = ["MS_CLIENT_ID", "MS_CLIENT_SECRET", "MS_TENANT_ID", "MS_REDIRECT_URI"];
    const saved = new Map(names.map((name) => [name, process.env[name]]));
    try {
      process.env.MS_CLIENT_ID = " client-id ";
      process.env.MS_CLIENT_SECRET = " client-secret ";
      process.env.MS_TENANT_ID = "common";
      process.env.MS_REDIRECT_URI = " https://example.test/callback ";
      expect(getMicrosoftOAuthEnvironment().missing).toEqual([]);
      expect(getMicrosoftOAuthEnvironment().values.MS_TENANT_ID).toBe("common");

      process.env.MS_CLIENT_SECRET = '"client-secret"';
      process.env.MS_REDIRECT_URI = " ";
      expect(getMicrosoftOAuthEnvironment().missing).toEqual(["MS_CLIENT_SECRET", "MS_REDIRECT_URI"]);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("generates a styled workbook with the required board sheets and metadata", async () => {
    const workbook = buildBoardWorkbook({
      board: { id: "board-1", name: "Studio" },
      columns: [{ id: "priority-id", label: "Priority", sort_order: 0 }],
      groups: [{ id: "group-1", name: "In progress" }],
      records: [{
        id: "item-1",
        title: "Retouch",
        status: "active",
        group_id: "group-1",
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-02T00:00:00.000Z",
      }],
      cellValues: [{ record_id: "item-1", column_id: "priority-id", value: "High" }],
      members: [{ name: "Ada", email: "ada@example.test", role: "admin" }],
      comments: [],
      activity: [{ action: "record.create" }],
      exportedAt: "2026-12-02T00:00:00.000Z",
    });

    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      "Items - Tasks",
      "Columns - Groups",
      "Members",
      "Comments",
      "Activity",
      "Meta",
    ]);
    expect(workbook.getWorksheet("Items - Tasks")?.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(workbook.getWorksheet("Items - Tasks")?.getRow(1).font.bold).toBe(true);
    expect(workbook.getWorksheet("Items - Tasks")?.getRow(2).getCell(7).value).toBe("High");
    expect(workbook.getWorksheet("Meta")?.getRow(2).getCell(2).value).toBe("board-1");

    const buffer = await workbookToBuffer(workbook);
    expect(buffer.subarray(0, 2).toString()).toBe("PK");
  });

  it("streams large-board workbook rows to a temporary file", async () => {
    async function* records() {
      yield { record: { id: "item-2", title: "Proof", status: "done" }, fields: new Map<string, unknown>() };
    }

    const file = await writeBoardWorkbookToTemp({
      board: { id: "board-2", name: "Streaming" },
      columns: [],
      groups: [],
      records: records(),
      members: (async function* () { yield { full_name: "Grace" }; })(),
      activity: (async function* () { yield { action: "record.update" }; })(),
      exportedAt: "2026-12-02T00:00:00.000Z",
    });
    try {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(file.path);
      expect(file.size).toBeGreaterThan(0);
      expect(workbook.getWorksheet("Items - Tasks")?.getRow(2).getCell(2).value).toBe("Proof");
      expect(workbook.getWorksheet("Members")?.getRow(2).getCell(2).value).toBe("Grace");
    } finally {
      await unlink(file.path);
    }
  });
});
