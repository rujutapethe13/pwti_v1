import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkspaceBackupAdmin } from "@/lib/backup/auth";
import { disconnectBackup } from "@/lib/backup/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const bodySchema = z.object({ workspaceId: z.string().trim().min(1).max(200) });

export async function POST(request: NextRequest): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid workspaceId" }, { status: 400 });
  try {
    const { workspaceId } = await requireWorkspaceBackupAdmin(parsed.data.workspaceId);
    await disconnectBackup(workspaceId);
    return NextResponse.json({ success: true });
  } catch (error) {
    const status = "status" in (error as object) ? Number((error as { status: number }).status) : 500;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not disconnect OneDrive" },
      { status },
    );
  }
}
