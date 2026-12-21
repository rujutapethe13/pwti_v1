"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ExternalLink, HardDriveDownload, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { captureBackupView } from "@/lib/backup/capture";
import { formatBackupCaptureDiagnostics, isBackupCaptureReady, type BackupCaptureDiagnostics } from "@/lib/backup/capture-readiness";
import { supabase } from "@/lib/supabase/client";

interface BackupFile {
  file_path: string;
  file_size: number;
  status: "pending" | "success" | "failed" | "skipped";
  error_details: string | null;
}

interface BackupRun {
  id: string;
  status: "running" | "success" | "partial" | "failed" | "interrupted";
  trigger_type: "manual" | "cron";
  started_at: string;
  completed_at: string | null;
  onedrive_url: string | null;
  boardCount: number;
  boardIndex: number;
  size: number;
  files: BackupFile[];
}

interface Connection {
  connected: boolean;
  needsReconnect: boolean;
  email: string | null;
}

interface BackupSettingsProps {
  workspaceId: string;
  workspaceName: string;
}

interface BackupView {
  id: string;
  name: string;
  type: string;
}

interface BoardProgress {
  id: string;
  name: string;
  slug: string;
  views: BackupView[];
}

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusLabel(status: BackupRun["status"]): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

type CaptureStage = "signing" | "navigating" | "document_loaded" | "ready_signal_received" | "view_ready" | "capturing" | "uploading" | "committing" | "completed";

function logCaptureStage(
  stage: CaptureStage | "failed",
  viewType: string,
  startedAt: number,
  error?: unknown,
  failedAt?: CaptureStage,
): void {
  const errorName = error instanceof Error ? error.name : error ? "UnknownError" : undefined;
  console.info("[backup:view]", {
    stage,
    viewType,
    elapsedMs: Date.now() - startedAt,
    ...(failedAt ? { failedAt } : {}),
    ...(errorName ? { error: errorName } : {}),
  });
}

async function waitForView(
  iframe: HTMLIFrameElement,
  url: string,
  expected: { boardId: string; viewId: string; viewType: string },
  report: (stage: "navigating" | "document_loaded" | "ready_signal_received" | "view_ready", diagnostics: BackupCaptureDiagnostics) => void,
): Promise<HTMLElement> {
  return new Promise((resolve, reject) => {
    const readyDeadline = Date.now() + 75_000;
    const settleDeadline = Date.now() + 90_000;
    let readySince: number | null = null;
    let documentLoaded = false;
    let rootFound = false;
    let readySignalReceived = false;
    let readySignalIdsMatch: boolean | null = null;
    let readySignal: BackupCaptureDiagnostics["readySignal"] = null;
    let observed = { boardId: "", viewId: "", viewType: "", ready: false };
    let width = 0;
    let height = 0;
    const consoleErrors: string[] = [];
    const networkErrors: string[] = [];
    const diagnostics = (stage: string): BackupCaptureDiagnostics => ({
      stage,
      documentLoaded,
      rootFound,
      expected,
      observed,
      readySignalSent: observed.ready,
      readySignalReceived,
      readySignalIdsMatch,
      readySignal,
      width,
      height,
      iframeWidth: iframe.getBoundingClientRect().width,
      iframeHeight: iframe.getBoundingClientRect().height,
      consoleErrors: consoleErrors.slice(-5),
      networkErrors: networkErrors.slice(-5),
    });
    const addBounded = (items: string[], value: string) => {
      if (value && !items.includes(value)) items.push(value.slice(0, 240));
      if (items.length > 10) items.shift();
    };
    const safeText = (values: unknown[]) => values.map((value) => {
      const text = value instanceof Error ? `${value.name}: ${value.message}` : String(value);
      return text.replace(/https?:\/\/[^\s"'<>]+/g, (rawUrl) => {
        try {
          const parsed = new URL(rawUrl);
          return `${parsed.origin}${parsed.pathname}`;
        } catch {
          return "[url]";
        }
      });
    }).join(" ").slice(0, 240);
    let frameWindow: (Window & typeof globalThis) | null = null;
    let originalConsoleError: typeof console.error | null = null;
    const onFrameError = (event: Event) => {
      const errorEvent = event as ErrorEvent;
      addBounded(consoleErrors, errorEvent.message || "frame error");
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      addBounded(consoleErrors, `unhandledrejection: ${safeText([event.reason])}`);
    };
    const onResourceError = (event: Event) => {
      const target = event.target;
      if (!frameWindow || !(target instanceof frameWindow.Element)) return;
      const resource = target as Element & { src?: string; href?: string };
      const rawUrl = resource.getAttribute("src") || resource.getAttribute("href") || target.tagName;
      addBounded(networkErrors, `resource error: ${safeText([rawUrl])}`);
    };
    const onReadySignal = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.origin !== window.location.origin) return;
      const signal = event.data as { type?: string; boardId?: string; viewId?: string; viewType?: string };
      if (signal?.type !== "powerweave:backup-view-ready") return;
      readySignalReceived = true;
      readySignal = {
        boardId: signal.boardId ?? "",
        viewId: signal.viewId ?? "",
        viewType: signal.viewType ?? "",
      };
      readySignalIdsMatch = signal.boardId === expected.boardId
        && signal.viewId === expected.viewId
        && signal.viewType?.toLowerCase() === expected.viewType.toLowerCase();
      report("ready_signal_received", diagnostics("ready_signal_received"));
    };
    const cleanup = () => {
      window.clearInterval(timer);
      iframe.removeEventListener("load", onLoad);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("message", onReadySignal);
      frameWindow?.removeEventListener("error", onFrameError);
      frameWindow?.removeEventListener("unhandledrejection", onUnhandledRejection);
      iframe.contentDocument?.removeEventListener("error", onResourceError, true);
      if (frameWindow && originalConsoleError) frameWindow.console.error = originalConsoleError;
    };
    const onLoad = () => {
      documentLoaded = true;
      frameWindow = iframe.contentWindow as (Window & typeof globalThis) | null;
      if (frameWindow) {
        frameWindow.addEventListener("error", onFrameError);
        frameWindow.addEventListener("unhandledrejection", onUnhandledRejection);
        originalConsoleError = frameWindow.console.error;
        frameWindow.console.error = (...args) => {
          addBounded(consoleErrors, safeText(args));
          originalConsoleError?.apply(frameWindow?.console, args);
        };
        iframe.contentDocument?.addEventListener("error", onResourceError, true);
      }
      report("document_loaded", diagnostics("document_loaded"));
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") return;
      cleanup();
      reject(new Error(`Backup tab is in the background; keep it visible to capture this view ${formatBackupCaptureDiagnostics(diagnostics("visibility_hidden"))}`));
    };
    const timer = window.setInterval(() => {
      try {
        const document = iframe.contentDocument;
        const root = document?.querySelector<HTMLElement>("[data-backup-capture-root]");
        const bounds = root?.getBoundingClientRect();
        rootFound = !!root;
        width = bounds?.width ?? 0;
        height = bounds?.height ?? 0;
        observed = {
          boardId: root?.dataset.backupBoardId ?? "",
          viewId: root?.dataset.backupViewId ?? "",
          viewType: root?.dataset.backupViewType ?? "",
          ready: root?.dataset.backupViewReady === "true",
        };
        const signal = frameWindow?.performance.getEntriesByType("resource")
          .filter((entry) => Number((entry as PerformanceResourceTiming & { responseStatus?: number }).responseStatus) >= 400)
          .map((entry) => {
            const resource = new URL(entry.name, window.location.origin);
            const status = Number((entry as PerformanceResourceTiming & { responseStatus?: number }).responseStatus);
            return `HTTP ${status} ${resource.origin}${resource.pathname}`;
          }) ?? [];
        signal.forEach((entry) => addBounded(networkErrors, entry));
        const ready = root && bounds && isBackupCaptureReady({
          ...observed,
          width,
          height,
        }, expected);
        if (root && ready) {
          if (readySince === null) readySince = Date.now();
          if (Date.now() - readySince >= 8_000) {
            cleanup();
            report("view_ready", diagnostics("view_ready"));
            resolve(root);
            return;
          }
        } else {
          readySince = null;
        }
      } catch {
        if (documentLoaded) {
          cleanup();
          reject(new Error(`Could not access the loaded board view ${formatBackupCaptureDiagnostics(diagnostics("frame_access_error"))}`));
          return;
        }
      }
      if (Date.now() >= settleDeadline) {
        cleanup();
        reject(new Error(`Timed out waiting for the requested board view to become ready ${formatBackupCaptureDiagnostics(diagnostics("settle_timeout"))}`));
      } else if (Date.now() >= readyDeadline && readySince === null) {
        cleanup();
        reject(new Error(`Timed out waiting for the requested board view to become ready ${formatBackupCaptureDiagnostics(diagnostics("ready_timeout"))}`));
      }
    }, 250);
    iframe.addEventListener("load", onLoad);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("message", onReadySignal);
    frameWindow = iframe.contentWindow as (Window & typeof globalThis) | null;
    frameWindow?.addEventListener("error", onFrameError);
    frameWindow?.addEventListener("unhandledrejection", onUnhandledRejection);
    if (document.visibilityState !== "visible") {
      onVisibilityChange();
      return;
    }
    report("navigating", diagnostics("navigating"));
    iframe.src = url;
  });
}

export function BackupSettings({ workspaceId, workspaceName }: BackupSettingsProps) {
  const [connection, setConnection] = useState<Connection>({ connected: false, needsReconnect: false, email: null });
  const [history, setHistory] = useState<BackupRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, label: "" });
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const loadData = useCallback(async () => {
    // Mark runs that lost their client (closed tab, refresh, server timeout) as
    // interrupted so they surface as resumable instead of stuck on "Running".
    await fetch(`/api/backup/runs/mark-stale-interrupted`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId }),
    }).catch(() => undefined);
    const response = await fetch(`/api/backup/runs?workspaceId=${encodeURIComponent(workspaceId)}`, {
      cache: "no-store",
    });
    const data = await responseJson<{ history: BackupRun[]; connection: Connection }>(response);
    setHistory(data.history);
    setConnection(data.connection);
  }, [workspaceId]);

  useEffect(() => {
    void loadData()
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "Could not load backup settings"))
      .finally(() => setLoading(false));
  }, [loadData]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("connected") === "1") {
      toast.success("OneDrive connected for this workspace.");
      void loadData();
    }
    const error = params.get("backupError");
    if (error) toast.error(error);
  }, [loadData]);

  const captureAndUploadView = async (runId: string, board: BoardProgress, view: BackupView) => {
    const startedAt = Date.now();
    let stage: CaptureStage = "signing";
    logCaptureStage(stage, view.type, startedAt);
    let signed: { fileId: string; path: string; token: string } | null = null;
    try {
      const signResponse = await fetch("/api/backup/uploads/sign", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId, boardId: board.id, viewId: view.id }),
      });
      signed = await responseJson<{ fileId: string; path: string; token: string }>(signResponse);

      const iframe = iframeRef.current;
      if (!iframe) throw new Error("Board preview is unavailable");
      const url = new URL(`/${encodeURIComponent(board.slug)}`, window.location.origin);
      url.searchParams.set("backupCapture", "1");
      url.searchParams.set("backupView", view.id);
      stage = "navigating";
      const element = await waitForView(iframe, url.toString(), {
        boardId: board.id,
        viewId: view.id,
        viewType: view.type,
      }, (nextStage, diagnostics) => {
        stage = nextStage;
        logCaptureStage(stage, view.type, startedAt);
        if (nextStage === "ready_signal_received") {
          console.info("[backup:view:readiness]", diagnostics);
        }
      });
      if (document.visibilityState !== "visible") {
        throw new Error("Backup tab is in the background; keep it visible to capture this view");
      }
      stage = "capturing";
      logCaptureStage(stage, view.type, startedAt);
      const image = await captureBackupView(element);
      stage = "uploading";
      logCaptureStage(stage, view.type, startedAt);
      const { error } = await supabase.storage
        .from("backup-temp")
        .uploadToSignedUrl(signed.path, signed.token, image, { contentType: "image/png", upsert: true });
      if (error) throw new Error(`Could not upload ${view.name} screenshot: ${error.message}`);

      stage = "committing";
      logCaptureStage(stage, view.type, startedAt);
      const commitResponse = await fetch("/api/backup/uploads/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId, boardId: board.id, viewId: view.id, fileId: signed.fileId }),
      });
      await responseJson(commitResponse);
      logCaptureStage("completed", view.type, startedAt);
    } catch (error) {
      logCaptureStage("failed", view.type, startedAt, error, stage);
      if (signed) {
        await fetch("/api/backup/uploads/commit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            runId,
            boardId: board.id,
            viewId: view.id,
            fileId: signed.fileId,
            error: error instanceof Error ? error.message : "Screenshot capture failed",
          }),
        }).catch(() => undefined);
      }
      throw error;
    }
  };

  const startBackup = async (existingRun?: BackupRun, retryFailedViews = false) => {
    setRunning(true);
    setProgress({ done: 0, total: 0, label: "Starting backup..." });
    const iframe = document.createElement("iframe");
    iframe.title = "Backup board view renderer";
    iframe.style.cssText = "position:fixed;left:0;top:0;width:1600px;height:1100px;border:0;opacity:0.01;z-index:2147483647;pointer-events:none;";
    iframe.setAttribute("aria-hidden", "true");
    document.body.appendChild(iframe);
    iframeRef.current = iframe;

    try {
      const started = existingRun
        ? { runId: existingRun.id, boardCount: existingRun.boardCount }
        : await responseJson<{ runId: string; boardCount: number }>(await fetch("/api/backup/runs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspaceId }),
        }));
      setProgress({ done: existingRun?.boardIndex ?? 0, total: started.boardCount, label: "Preparing exports..." });

      let completedBoards = existingRun?.boardIndex ?? 0;
      let firstContinuation = true;
      while (true) {
        setProgress({
          done: completedBoards,
          total: started.boardCount,
          label: completedBoards >= started.boardCount ? "Finalizing manifest and retention..." : "Exporting board data...",
        });
        const query = new URLSearchParams();
        if (retryFailedViews) query.set("retryFailedViews", "1");
        else if (existingRun) query.set("viewMode", "resume");
        if (existingRun && firstContinuation) query.set("resume", "1");
        firstContinuation = false;
        const queryString = query.toString();
        const suffix = queryString ? `?${queryString}` : "";
        const continueResponse = await fetch(`/api/backup/runs/${encodeURIComponent(started.runId)}/continue${suffix}`, {
          method: "POST",
        });
        const next = await responseJson<{ done: boolean; board?: BoardProgress }>(continueResponse);
        if (next.done) break;
        if (next.board) {
          for (const view of next.board.views) {
            setProgress({
              done: completedBoards,
              total: started.boardCount,
              label: `Capturing ${next.board.name} · ${view.name}`,
            });
            try {
              await captureAndUploadView(started.runId, next.board, view);
            } catch (error) {
              toast.error(`${next.board.name} · ${view.name}: ${error instanceof Error ? error.message : "capture failed"}`);
            }
          }
          completedBoards += 1;
        }
      }
      await loadData();
      const completedRun = (await fetch(`/api/backup/runs?workspaceId=${encodeURIComponent(workspaceId)}`, {
        cache: "no-store",
      }).then((response) => responseJson<{ history: BackupRun[] }>(response))).history.find((run) => run.id === started.runId);
      if (completedRun?.status === "success") toast.success("Workspace backup completed.");
      else if (completedRun?.status === "partial") toast.warning("Backup completed with some skipped or failed files.");
      else toast.error("Backup failed. Review the file-level details below.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Backup failed");
      await loadData().catch(() => undefined);
    } finally {
      iframe.remove();
      iframeRef.current = null;
      setRunning(false);
      setProgress({ done: 0, total: 0, label: "" });
    }
  };

  const disconnect = async () => {
    try {
      const response = await fetch("/api/backup/onedrive/disconnect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      await responseJson(response);
      toast.success("OneDrive disconnected.");
      await loadData();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not disconnect OneDrive");
    }
  };

  const progressPercent = progress.total > 0
    ? Math.min(100, Math.round((progress.done / progress.total) * 100))
    : running ? 5 : 0;

  const activeRun = history.find((run) => run.status === "running");
  const isActive = running || !!activeRun;

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6 sm:p-8">
      <div>
        <p className="text-sm text-muted-foreground">Workspace settings</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">OneDrive backups</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Back up {workspaceName}, its boards, and every saved board view to the workspace OneDrive.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="size-4" aria-hidden="true" />
            Destination
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm">
            {connection.connected ? (
              <>
                <p className="font-medium">Connected to OneDrive</p>
                <p className="text-muted-foreground">{connection.email ?? "Connected Microsoft account"}</p>
              </>
            ) : connection.needsReconnect ? (
              <>
                <p className="font-medium text-destructive">OneDrive needs to be reconnected</p>
                <p className="text-muted-foreground">Authorization expired or was revoked. Reconnect to resume backups.</p>
              </>
            ) : (
              <>
                <p className="font-medium">No OneDrive connection</p>
                <p className="text-muted-foreground">The workspace owner/admin who connects owns this backup destination.</p>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {connection.connected && (
              <Button variant="outline" onClick={disconnect} disabled={running}>
                Disconnect
              </Button>
            )}
            <Button asChild={false} onClick={() => {
              window.location.href = `/api/backup/onedrive/connect?workspaceId=${encodeURIComponent(workspaceId)}`;
            }}>
              <HardDriveDownload className="size-4" aria-hidden="true" />
              {connection.connected ? "Reconnect account" : "Connect OneDrive"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Run backup</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Manual backups include a PNG for every saved view. Daily scheduled backups include Excel and manifest files; view images are marked as needing a browser.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => void startBackup()} disabled={isActive || !connection.connected || loading}>
              {running ? <RefreshCw className="size-4 animate-spin" aria-hidden="true" /> : <HardDriveDownload className="size-4" aria-hidden="true" />}
              {running ? "Backing up..." : "Back up now"}
            </Button>
            {activeRun && (
              <span className="text-xs text-muted-foreground">
                Cannot start: backup {activeRun.id.slice(-6)} is already running.
              </span>
            )}
            <span className="text-xs text-muted-foreground">Daily at 04:30 UTC · keeps the latest 14 backups</span>
          </div>
          {running && (
            <div className="space-y-2" role="status" aria-live="polite">
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${progressPercent}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">{progress.label}</p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Backup history</CardTitle>
          <Button variant="ghost" size="sm" onClick={() => void loadData()} disabled={loading}>
            Refresh
          </Button>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading history...</p>
          ) : history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No backups yet.</p>
          ) : (
            <div className="space-y-4">
              {history.map((run) => (
                <article key={run.id} className="rounded-lg border border-border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      {run.status === "success" ? (
                        <CheckCircle2 className="mt-0.5 size-4 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <AlertCircle className="mt-0.5 size-4 text-amber-600" aria-hidden="true" />
                      )}
                      <div>
                        <p className="text-sm font-medium">
                          {new Date(run.started_at).toLocaleString()} · {statusLabel(run.status)}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {run.trigger_type === "cron" ? "Scheduled" : "Manual"} · {formatSize(run.size)}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {run.trigger_type === "manual" && (
                        run.status === "running" || run.status === "failed" || run.status === "partial" || run.status === "interrupted"
                      ) && (
                        <>
                          <Button variant="outline" size="sm" onClick={() => void startBackup(run)} disabled={running || run.status === "running"}>
                            Resume
                          </Button>
                          {(running || run.status === "running") && (
                            <span className="text-xs text-muted-foreground">
                              {run.status === "running"
                                ? "Cannot resume: this backup is already active."
                                : "Cannot resume: another backup is already in progress."}
                            </span>
                          )}
                        </>
                      )}
                      {run.trigger_type === "manual"
                        && run.status !== "running"
                        && run.files.some((file) => file.status === "failed" && file.file_path.startsWith("views/") && file.file_path.endsWith(".png"))
                        && (
                          <Button variant="outline" size="sm" onClick={() => void startBackup(run, true)} disabled={running || isActive}>
                            Retry failed views
                          </Button>
                        )}
                      {run.onedrive_url && (
                        <Button asChild variant="outline" size="sm">
                          <a href={run.onedrive_url} target="_blank" rel="noreferrer">
                            Open OneDrive folder <ExternalLink className="size-3.5" aria-hidden="true" />
                          </a>
                        </Button>
                      )}
                    </div>
                  </div>
                  {run.files.some((file) => file.status === "failed" || file.status === "skipped") && (
                    <ul className="mt-3 space-y-1 border-t border-border pt-3">
                      {run.files.filter((file) => file.status === "failed" || file.status === "skipped").map((file) => (
                        <li key={file.file_path} className="text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">{file.status}</span> · {file.file_path}
                          {file.error_details && <span>: {file.error_details}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
