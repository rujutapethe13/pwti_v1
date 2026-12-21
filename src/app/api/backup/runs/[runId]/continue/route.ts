import { timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkspaceBackupAdmin } from "@/lib/backup/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { isResumableStatus, processNextBackupBoard } from "@/lib/backup/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ runId: string }>;
}

const runIdSchema = z.string().uuid();

function isCronRequest(request: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!expected || !supplied) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

function scheduleCronContinuation(request: NextRequest, runId: string): void {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("Missing required environment variable: CRON_SECRET");
  const url = new URL(`/api/backup/runs/${encodeURIComponent(runId)}/continue`, request.url);
  after(async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
    });
    if (!response.ok) {
      const detail = await response.text();
      console.error(`[backup] scheduled continuation failed (${response.status}): ${detail.slice(0, 500)}`);
    }
  });
}

export async function POST(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const { runId } = await context.params;
  if (!runIdSchema.safeParse(runId).success) return NextResponse.json({ error: "Invalid run id" }, { status: 400 });
  const query = z.object({
    resume: z.enum(["1"]).optional(),
    viewMode: z.enum(["resume"]).optional(),
    retryFailedViews: z.enum(["1"]).optional(),
  }).safeParse({
    resume: request.nextUrl.searchParams.get("resume") ?? undefined,
    viewMode: request.nextUrl.searchParams.get("viewMode") ?? undefined,
    retryFailedViews: request.nextUrl.searchParams.get("retryFailedViews") ?? undefined,
  });
  if (!query.success) return NextResponse.json({ error: "Invalid continuation options" }, { status: 400 });
  const cron = isCronRequest(request);
  let authorized = false;

  try {
    const supabase = await createServiceClient();
    const { data: run, error } = await supabase.from("backup_runs")
      .select("id, workspace_id, trigger_type, status")
      .eq("id", runId)
      .maybeSingle();
    if (error || !run) return NextResponse.json({ error: error?.message ?? "Backup run not found" }, { status: 404 });

    if (cron) {
      if (run.trigger_type !== "cron") return NextResponse.json({ error: "Cron token cannot continue a manual backup" }, { status: 403 });
      if (query.data.resume || query.data.viewMode || query.data.retryFailedViews) {
        return NextResponse.json({ error: "Cron continuation does not accept resume options" }, { status: 400 });
      }
    } else {
      await requireWorkspaceBackupAdmin(run.workspace_id);
      if (run.trigger_type !== "manual") return NextResponse.json({ error: "Manual session required" }, { status: 403 });
    }
    authorized = true;
    const now = new Date().toISOString();
    const resumeRequested = !cron && query.data.resume === "1";
    const retryFailedViews = !cron && query.data.retryFailedViews === "1";

    if (retryFailedViews && run.status !== "running") {
      if (!isResumableStatus(run.status)) {
        return NextResponse.json({ error: `This run cannot retry failed views (status: ${run.status}).` }, { status: 409 });
      }
      const { error: resumeError } = await supabase.from("backup_runs").update({
        status: "running",
        current_board_index: 0,
        completed_at: null,
        heartbeat_at: now,
        error_details: [],
      }).eq("id", runId);
      if (resumeError) throw new Error(`Could not retry failed views: ${resumeError.message}`);
    } else if (resumeRequested) {
      if (!isResumableStatus(run.status)) {
        if (run.status === "running") {
          return NextResponse.json({ error: "This backup run is already active. It cannot be resumed while it is running." }, { status: 409 });
        }
        return NextResponse.json({ error: `This run cannot be resumed (status: ${run.status}). Only failed, partial and interrupted runs can be resumed.` }, { status: 409 });
      }
      const { error: resumeError } = await supabase.from("backup_runs").update({
        status: "running",
        completed_at: null,
        heartbeat_at: now,
        error_details: [],
      }).eq("id", runId);
      if (resumeError) throw new Error(`Could not resume backup run: ${resumeError.message}`);
    } else if (run.status !== "running") {
      return NextResponse.json({ error: "Backup run is not active" }, { status: 409 });
    }

    const viewMode = retryFailedViews
      ? "failed-only"
      : query.data.viewMode === "resume" || resumeRequested
        ? "resume"
        : "pending";
    const result = await processNextBackupBoard(runId, viewMode);
    if (cron && !result.done) scheduleCronContinuation(request, runId);
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Backup continuation failed";
    try {
      if (!authorized) throw new Error("Not authorized to update backup run");
      const supabase = await createServiceClient();
      const { error: updateError } = await supabase.from("backup_runs").update({
        error_details: [{ error: message, at: new Date().toISOString() }],
      }).eq("id", runId).eq("status", "running");
      if (updateError) throw new Error(`${message}; could not save retry state: ${updateError.message}`);
    } catch (recordError) {
      console.error("[backup] could not save failed run status:", recordError);
    }
    const status = error && typeof error === "object" && "status" in error
      ? Number((error as { status: number }).status)
      : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
