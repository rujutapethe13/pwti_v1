import { timingSafeEqual } from "node:crypto";
import { after, NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { createBackupRun, cleanupOldTemporaryFiles, markStaleRunsInterrupted } from "@/lib/backup/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PAGE_SIZE = 1000;

function hasValidCronAuthorization(request: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!expected || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

function chainRun(request: NextRequest, runId: string): void {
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
      console.error(`[backup] initial scheduled continuation failed (${response.status}): ${detail.slice(0, 500)}`);
    }
  });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!hasValidCronAuthorization(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const interruptedStaleRuns = await markStaleRunsInterrupted();
    const removedTempObjects = await cleanupOldTemporaryFiles();
    const supabase = await createServiceClient();
    const activeRuns: Array<{ id: string; workspace_id: string }> = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase.from("backup_runs")
        .select("id, workspace_id")
        .eq("status", "running")
        .eq("trigger_type", "cron")
        .order("started_at", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`Could not find scheduled runs to resume: ${error.message}`);
      activeRuns.push(...(data ?? []));
      if (!data || data.length < PAGE_SIZE) break;
    }

    const workspaces: string[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase.from("backup_connections")
        .select("workspace_id")
        .eq("status", "connected")
        .order("workspace_id")
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`Could not list OneDrive connections: ${error.message}`);
      workspaces.push(...(data ?? []).map((row) => String(row.workspace_id)));
      if (!data || data.length < PAGE_SIZE) break;
    }

    const activeWorkspaceIds = new Set(activeRuns.map((run) => run.workspace_id));
    const started: string[] = [];
    const resumed: string[] = [];
    const failures: Array<{ workspaceId: string; error: string }> = [];
    for (const run of activeRuns) {
      try {
        chainRun(request, run.id);
        resumed.push(run.id);
      } catch (error) {
        failures.push({
          workspaceId: run.workspace_id,
          error: error instanceof Error ? error.message : "Could not resume scheduled backup",
        });
      }
    }
    for (const workspaceId of workspaces) {
      if (activeWorkspaceIds.has(workspaceId)) continue;
      try {
        const run = await createBackupRun(workspaceId, null, "cron");
        started.push(run.id);
        chainRun(request, run.id);
      } catch (error) {
        failures.push({
          workspaceId,
          error: error instanceof Error ? error.message : "Could not start scheduled backup",
        });
      }
    }
    return NextResponse.json({
      startedRuns: started.length,
      resumedRuns: resumed.length,
      interruptedStaleRuns,
      runIds: [...resumed, ...started],
      failures,
      removedTempObjects,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scheduled backup could not start";
    console.error("[backup] scheduled run failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return GET(request);
}
