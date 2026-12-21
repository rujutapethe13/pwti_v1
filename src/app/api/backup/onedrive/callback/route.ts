import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireWorkspaceBackupAdmin } from "@/lib/backup/auth";
import { encryptRefreshToken } from "@/lib/backup/crypto";
import { getMicrosoftOAuthEnvironment } from "@/lib/backup/env";
import { recordConnection } from "@/lib/backup/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface MicrosoftTokens {
  access_token: string;
  refresh_token: string;
  error?: string;
  error_description?: string;
}

function equalSafe(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function getStateWorkspaceId(state: string, secret: string): string | null {
  const [payload, signature, extra] = state.split(".");
  if (!payload || !signature || extra || !secret) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  if (!equalSafe(expected, signature)) return null;
  try {
    const decoded = z.object({
      workspaceId: z.string().trim().min(1).max(200),
      nonce: z.string().min(16).max(128),
    }).safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    return decoded.success ? decoded.data.workspaceId : null;
  } catch {
    return null;
  }
}

function returnToSettings(request: NextRequest, workspaceId: string, error?: string): NextResponse {
  const url = new URL(`/workspaces/${encodeURIComponent(workspaceId)}/settings/backup`, request.url);
  if (error) url.searchParams.set("backupError", error.slice(0, 180));
  else url.searchParams.set("connected", "1");
  const response = NextResponse.redirect(url);
  response.cookies.set("pw_backup_oauth_state", "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/backup/onedrive/callback",
    maxAge: 0,
  });
  return response;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const query = z.object({
    state: z.string().min(20).max(2048),
    code: z.string().min(1).max(4096).optional(),
    error: z.string().max(200).optional(),
  }).safeParse({
    state: request.nextUrl.searchParams.get("state"),
    code: request.nextUrl.searchParams.get("code") ?? undefined,
    error: request.nextUrl.searchParams.get("error") ?? undefined,
  });
  if (!query.success) return NextResponse.json({ error: "Invalid OneDrive authorization response" }, { status: 400 });
  const oauth = getMicrosoftOAuthEnvironment();
  if (oauth.missing.length) {
    console.error(
      `[backup] OneDrive OAuth configuration is missing or invalid: ${oauth.missing.join(", ")}`,
    );
    return NextResponse.json(
      { error: "OneDrive connection is not configured", missing: oauth.missing },
      { status: 500 },
    );
  }
  const state = query.data.state;
  const cookieState = request.cookies.get("pw_backup_oauth_state")?.value ?? "";
  const workspaceId = getStateWorkspaceId(state, oauth.values.MS_CLIENT_SECRET);
  if (!workspaceId || !cookieState || !equalSafe(cookieState, state)) {
    return NextResponse.json({ error: "Invalid or expired OneDrive authorization state" }, { status: 400 });
  }

  const oauthError = query.data.error;
  if (oauthError) return returnToSettings(request, workspaceId, "Microsoft authorization was cancelled.");

  const code = query.data.code;
  if (!code) return returnToSettings(request, workspaceId, "Microsoft did not return an authorization code.");

  try {
    const { userId } = await requireWorkspaceBackupAdmin(workspaceId);
    const {
      MS_CLIENT_ID: clientId,
      MS_CLIENT_SECRET: clientSecret,
      MS_TENANT_ID: tenantId,
      MS_REDIRECT_URI: redirectUri,
    } = oauth.values;

    const tokenResponse = await fetch(
      `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
          scope: "offline_access User.Read Files.ReadWrite",
        }),
      },
    );
    const tokens = (await tokenResponse.json()) as MicrosoftTokens;
    if (!tokenResponse.ok || !tokens.access_token || !tokens.refresh_token) {
      throw new Error(`Microsoft authorization failed (${tokenResponse.status}): ${tokens.error_description ?? tokens.error ?? "refresh token was not returned"}`);
    }

    const profileResponse = await fetch("https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (!profileResponse.ok) throw new Error(`Could not read the OneDrive profile (${profileResponse.status})`);
    const profile = await profileResponse.json() as { id?: string; mail?: string | null; userPrincipalName?: string };
    if (!profile.id) throw new Error("Microsoft did not return a user identifier");

    await recordConnection({
      workspaceId,
      userId,
      refreshTokenEncrypted: encryptRefreshToken(tokens.refresh_token),
      onedriveUserId: profile.id,
      onedriveEmail: profile.mail ?? profile.userPrincipalName ?? null,
    });
    return returnToSettings(request, workspaceId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not connect OneDrive";
    if ("status" in (error as object)) {
      return NextResponse.json({ error: message }, { status: Number((error as { status: number }).status) });
    }
    return returnToSettings(request, workspaceId, message);
  }
}
