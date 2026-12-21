import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { requireWorkspaceBackupAdmin } from "@/lib/backup/auth";
import { markStaleRunsInterrupted } from "@/lib/backup/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bodySchema = z.object({
  workspaceId: z.string().trim().min(1).max(200).optional(),
});

function hasValidCronAuthorization(request: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!expected || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const cron = hasValidCronAuthorization(request);
  const workspaceId = parsed.data.workspaceId ?? null;

  if (!cron && workspaceId) {
    await requireWorkspaceBackupAdmin(workspaceId);
  } else if (!cron && !workspaceId) {
    return NextResponse.json({ error: "workspaceId is required" }, { status: 400 });
  }

  try {
    const interrupted = await markStaleRunsInterrupted(workspaceId);
    return NextResponse.json({ interruptedRuns: interrupted });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not mark stale backup runs";
    console.error("[backup] mark stale runs failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ error: "Use POST" }, { status: 405 });
}
