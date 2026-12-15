import { createHmac, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireWorkspaceBackupAdmin } from "@/lib/backup/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const querySchema = z.object({ workspaceId: z.string().trim().min(1).max(200) });

export async function GET(request: NextRequest): Promise<NextResponse> {
  const parsed = querySchema.safeParse({
    workspaceId: request.nextUrl.searchParams.get("workspaceId"),
  });
  if (!parsed.success) return NextResponse.json({ error: "Valid workspaceId is required" }, { status: 400 });

  try {
    const { workspaceId } = await requireWorkspaceBackupAdmin(parsed.data.workspaceId);
    const clientId = process.env.MS_CLIENT_ID;
    const tenantId = process.env.MS_TENANT_ID;
    const redirectUri = process.env.MS_REDIRECT_URI;
    const clientSecret = process.env.MS_CLIENT_SECRET;
    if (!clientId || !tenantId || !redirectUri || !clientSecret) {
      throw new Error("Microsoft OAuth configuration is incomplete");
    }

    const nonce = randomBytes(32).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ workspaceId, nonce })).toString("base64url");
    const signature = createHmac("sha256", clientSecret).update(payload).digest("base64url");
    const state = `${payload}.${signature}`;
    const authorization = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`);
    authorization.search = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      response_mode: "query",
      scope: "offline_access User.Read Files.ReadWrite",
      state,
    }).toString();

    const response = NextResponse.redirect(authorization);
    response.cookies.set("pw_backup_oauth_state", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/api/backup/onedrive/callback",
      maxAge: 600,
    });
    return response;
  } catch (error) {
    const status = "status" in (error as object) ? Number((error as { status: number }).status) : 500;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not start OneDrive connection" },
      { status },
    );
  }
}
