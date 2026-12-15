import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkspaceBackupAdmin } from "@/lib/backup/auth";
import { backupConnectionStatus, createBackupRun } from "@/lib/backup/run";
import { createServiceClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const startSchema = z.object({ workspaceId: z.string().trim().min(1).max(200) });

function errorStatus(error: unknown): number {
  return error && typeof error === "object" && "status" in error
    ? Number((error as { status: number }).status)
    : 500;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const parsed = startSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid workspaceId" }, { status: 400 });
  try {
    const { workspaceId, userId } = await requireWorkspaceBackupAdmin(parsed.data.workspaceId);
    const connection = await backupConnectionStatus(workspaceId);
    if (!connection.connected) {
      return NextResponse.json({
        error: connection.needsReconnect
          ? "OneDrive authorization expired. Reconnect it to continue."
          : "Connect OneDrive before starting a backup.",
      }, { status: 409 });
    }
    const run = await createBackupRun(workspaceId, userId, "manual");
    return NextResponse.json({ runId: run.id, status: run.status, boardCount: run.board_ids.length });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not start backup" },
      { status: errorStatus(error) },
    );
  }
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const workspaceId = request.nextUrl.searchParams.get("workspaceId");
  const parsed = startSchema.safeParse({ workspaceId });
  if (!parsed.success) return NextResponse.json({ error: "Invalid workspaceId" }, { status: 400 });
  try {
    const { workspaceId: authorizedWorkspaceId } = await requireWorkspaceBackupAdmin(parsed.data.workspaceId);
    const supabase = await createServiceClient();
    const { data: runs, error } = await supabase.from("backup_runs")
      .select("id, status, trigger_type, started_at, completed_at, onedrive_url, error_details, board_ids, current_board_index")
      .eq("workspace_id", authorizedWorkspaceId)
      .order("started_at", { ascending: false })
      .limit(25);
    if (error) throw new Error(`Could not load backup history: ${error.message}`);

    const history = await Promise.all((runs ?? []).map(async (run) => {
      const files: Array<{ file_path: string; file_size: number; status: string; error_details: string | null }> = [];
      for (let from = 0; ; from += 1000) {
        const { data, error: fileError } = await supabase.from("backup_files")
          .select("file_path, file_size, status, error_details")
          .eq("run_id", run.id)
          .order("file_path")
          .range(from, from + 999);
        if (fileError) throw new Error(`Could not load backup file history: ${fileError.message}`);
        files.push(...(data ?? []) as typeof files);
        if (!data || data.length < 1000) break;
      }
      return {
        ...run,
        boardCount: Array.isArray(run.board_ids) ? run.board_ids.length : 0,
        boardIndex: Number(run.current_board_index ?? 0),
        size: files.reduce((total, file) => total + Number(file.file_size ?? 0), 0),
        files,
      };
    }));
    const connection = await backupConnectionStatus(authorizedWorkspaceId);
    return NextResponse.json({ history, connection });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load backup history" },
      { status: errorStatus(error) },
    );
  }
}
