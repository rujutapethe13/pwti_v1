import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkspaceBackupAdmin } from "@/lib/backup/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { createViewUpload } from "@/lib/backup/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const bodySchema = z.object({
  runId: z.string().uuid(),
  boardId: z.string().min(1).max(200),
  viewId: z.string().min(1).max(200),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid screenshot upload request" }, { status: 400 });
  try {
    const supabase = await createServiceClient();
    const { data: run, error } = await supabase.from("backup_runs")
      .select("workspace_id")
      .eq("id", parsed.data.runId)
      .maybeSingle();
    if (error || !run) return NextResponse.json({ error: "Backup run not found" }, { status: 404 });
    await requireWorkspaceBackupAdmin(run.workspace_id);
    const signed = await createViewUpload(parsed.data.runId, parsed.data.boardId, parsed.data.viewId);
    return NextResponse.json(signed);
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error
      ? Number((error as { status: number }).status)
      : 500;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not issue screenshot upload URL" },
      { status },
    );
  }
}
