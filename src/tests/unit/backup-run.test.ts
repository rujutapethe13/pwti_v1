import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isResumableStatus,
  markStaleRunsInterrupted,
  RESUMABLE_STATUSES,
  createBackupRun,
  shouldCaptureBackupView,
} from "@/lib/backup/run";

const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
const queue: Array<{ data?: unknown; error?: unknown }> = [];

function makeBuilder() {
  const builder: Record<string, unknown> = {};
  for (const m of [
    "select",
    "insert",
    "update",
    "upsert",
    "eq",
    "or",
    "order",
    "limit",
    "in",
    "not",
    "lt",
    "range",
    "maybeSingle",
    "single",
  ]) {
    builder[m] = ((...args: unknown[]) => {
      calls.push({ table: (builder as any).__table, method: m, args });
      return builder;
    }) as unknown;
  }
  builder.then = (resolve: (value: unknown) => void) => {
    resolve(queue.shift() ?? { data: null, error: null });
  };
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => ({
    from: (table: string) => {
      const b = makeBuilder();
      (b as any).__table = table;
      return b;
    },
  }),
}));

describe("backup run status model", () => {
  it("treats failed, partial and interrupted runs as resumable", () => {
    expect(RESUMABLE_STATUSES).toEqual(["failed", "partial", "interrupted"]);
    expect(isResumableStatus("failed")).toBe(true);
    expect(isResumableStatus("partial")).toBe(true);
    expect(isResumableStatus("interrupted")).toBe(true);
    expect(isResumableStatus("running")).toBe(false);
    expect(isResumableStatus("success")).toBe(false);
  });

  it("retries only failed views when requested", () => {
    expect(shouldCaptureBackupView("failed", "failed-only")).toBe(true);
    expect(shouldCaptureBackupView("pending", "failed-only")).toBe(false);
    expect(shouldCaptureBackupView("success", "failed-only")).toBe(false);
    expect(shouldCaptureBackupView("failed", "resume")).toBe(true);
    expect(shouldCaptureBackupView("pending", "resume")).toBe(true);
    expect(shouldCaptureBackupView("failed", "pending")).toBe(false);
  });
});

describe("markStaleRunsInterrupted", () => {
  beforeEach(() => {
    calls.length = 0;
    queue.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("marks idle running runs as interrupted", async () => {
    const old = new Date(Date.now() - 150 * 60 * 1000).toISOString();
    queue.push(
      { data: [{ id: "run-stale", workspace_id: "ws-1", started_at: old, heartbeat_at: old, status: "running", error_details: [] }], error: null },
      { error: null },
    );
    const interrupted = await markStaleRunsInterrupted(null, 120);
    expect(interrupted).toBe(1);
    const updateCall = calls.find((c) => c.method === "update");
    if (!updateCall) throw new Error("Expected an update for the stale run");
    expect(updateCall.args[0]).toMatchObject({ status: "interrupted", heartbeat_at: null });
    expect(updateCall.args[0]).toHaveProperty("error_details");
  });

  it("returns zero when no running runs are idle", async () => {
    queue.push({ data: [], error: null });
    const interrupted = await markStaleRunsInterrupted(null, 120);
    expect(interrupted).toBe(0);
  });
});

describe("createBackupRun concurrency guard", () => {
  beforeEach(() => {
    calls.length = 0;
    queue.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses to start a backup while a running run exists for the workspace", async () => {
    const started = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    queue.push(
      { data: { id: "ws-1", name: "Studio" }, error: null },
      { data: { id: "run-active", workspace_id: "ws-1", started_at: started, status: "running" }, error: null },
    );
    await expect(createBackupRun("ws-1", "user-1", "manual")).rejects.toThrow(/already running/i);
  });
});
