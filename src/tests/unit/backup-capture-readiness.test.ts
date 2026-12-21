import { describe, expect, it } from "vitest";
import { formatBackupCaptureDiagnostics, isBackupCaptureReady } from "@/lib/backup/capture-readiness";

describe("backup view capture readiness", () => {
  it.each(["table", "dashboard"])("accepts a rendered %s view only when board and view match", (viewType) => {
    const state = {
      boardId: "board-1",
      viewId: "view-1",
      viewType,
      ready: true,
      width: 1600,
      height: 1100,
    };
    const expected = { boardId: "board-1", viewId: "view-1", viewType };

    expect(isBackupCaptureReady(state, expected)).toBe(true);
    expect(isBackupCaptureReady({ ...state, boardId: "other-board" }, expected)).toBe(false);
    expect(isBackupCaptureReady({ ...state, viewId: "other-view" }, expected)).toBe(false);
    expect(isBackupCaptureReady({ ...state, viewType: "other" }, expected)).toBe(false);
    expect(isBackupCaptureReady({ ...state, width: 0 }, expected)).toBe(false);
    expect(isBackupCaptureReady({ ...state, height: 0 }, expected)).toBe(false);
  });

  it("formats timeout diagnostics with signal IDs, dimensions, and browser failures", () => {
    const message = formatBackupCaptureDiagnostics({
      stage: "ready_timeout",
      documentLoaded: true,
      rootFound: true,
      expected: { boardId: "board-1", viewId: "view-1", viewType: "table" },
      observed: { boardId: "board-1", viewId: "view-old", viewType: "table", ready: true },
      readySignalSent: true,
      readySignalReceived: true,
      readySignalIdsMatch: false,
      readySignal: { boardId: "board-1", viewId: "view-old", viewType: "table" },
      width: 0,
      height: 1100,
      iframeWidth: 1600,
      iframeHeight: 1100,
      consoleErrors: ["render failed"],
      networkErrors: ["HTTP 500 /api/board"],
    });

    expect(message).toContain('"readySignalIdsMatch":false');
    expect(message).toContain('"readySignal":{"boardId":"board-1","viewId":"view-old","viewType":"table"}');
    expect(message).toContain('"viewId":"view-old"');
    expect(message).toContain('"width":0');
    expect(message).toContain('"consoleErrors":["render failed"]');
    expect(message).toContain('"networkErrors":["HTTP 500 /api/board"]');
  });
});
