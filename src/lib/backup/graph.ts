import "server-only";

import { open, readFile } from "node:fs/promises";
import { createServiceClient } from "@/lib/supabase/server";
import { decryptRefreshToken, encryptRefreshToken } from "./crypto";
import type { BackupFolder } from "./retention";
import type { TempBackupFile } from "./types";

const GRAPH_ROOT = "https://graph.microsoft.com/v1.0";
const MB = 1024 * 1024;
const CHUNK_SIZE = 320 * 1024;

function retryDelay(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  }
  return Math.min(1000 * 2 ** attempt, 10000);
}

interface GraphConnection {
  id: string;
  workspace_id: string;
  refresh_token_encrypted: string;
  status: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  error?: string;
  error_description?: string;
}

function graphPath(segments: string[]): string {
  return segments.map((segment) => encodeURIComponent(segment)).join("/");
}

async function graphFetch(
  token: string,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  let lastResponse: Response | undefined;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
    if (response.status !== 429 && response.status !== 503) return response;
    lastResponse = response;
    await new Promise((resolve) => setTimeout(resolve, retryDelay(response, attempt)));
  }
  return lastResponse!;
}

async function parseGraphError(response: Response, action: string): Promise<never> {
  const text = await response.text();
  throw new Error(`${action} failed (${response.status}): ${text.slice(0, 500)}`);
}

export async function refreshAccessToken(workspaceId: string): Promise<string> {
  const supabase = await createServiceClient();
  const { data: connection, error } = await supabase
    .from("backup_connections")
    .select("id, workspace_id, refresh_token_encrypted, status")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

  if (error) throw new Error(`Could not load OneDrive connection: ${error.message}`);
  if (!connection || connection.status !== "connected") {
    throw new Error("OneDrive is not connected for this workspace. Reconnect it in backup settings.");
  }

  const row = connection as GraphConnection;
  const refreshToken = decryptRefreshToken(row.refresh_token_encrypted);
  const tenant = process.env.MS_TENANT_ID?.trim();
  const clientId = process.env.MS_CLIENT_ID?.trim();
  const clientSecret = process.env.MS_CLIENT_SECRET?.trim();
  if (!tenant || !clientId || !clientSecret) {
    throw new Error("Microsoft OAuth environment variables are not configured");
  }

  const tokenResponse = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        scope: "offline_access User.Read Files.ReadWrite",
      }),
    },
  );
  const tokens = (await tokenResponse.json()) as TokenResponse;
  if (!tokenResponse.ok || !tokens.access_token) {
    if (tokens.error === "invalid_grant" || tokenResponse.status === 401) {
      const { error: updateError } = await supabase
        .from("backup_connections")
        .update({ status: "needs_reconnect", updated_at: new Date().toISOString() })
        .eq("id", row.id);
      if (updateError) throw new Error(`Token revoked; failed to update connection state: ${updateError.message}`);
      throw new Error("OneDrive authorization expired or was revoked. Reconnect it in backup settings.");
    }
    throw new Error(`Microsoft token refresh failed (${tokenResponse.status}): ${tokens.error_description ?? tokens.error ?? "unknown error"}`);
  }

  if (tokens.refresh_token) {
    const { error: updateError } = await supabase
      .from("backup_connections")
      .update({
        refresh_token_encrypted: encryptRefreshToken(tokens.refresh_token),
        status: "connected",
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id);
    if (updateError) throw new Error(`Could not save refreshed OneDrive token: ${updateError.message}`);
  }
  return tokens.access_token;
}

async function graphRequest(
  accessToken: string,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const response = await graphFetch(accessToken, url, init);
  if (!response.ok) await parseGraphError(response, "Microsoft Graph request");
  return response;
}

export async function ensureDriveFolder(accessToken: string, segments: string[]): Promise<string> {
  let parent = "root";
  for (let index = 0; index < segments.length; index += 1) {
    const name = segments[index];
    const response = await graphFetch(accessToken, `${GRAPH_ROOT}/me/drive/${parent === "root" ? "root" : `items/${parent}`}/children`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
    });
    if (response.ok) {
      const item = (await response.json()) as { id: string };
      parent = item.id;
      continue;
    }

    if (response.status !== 409) await parseGraphError(response, "Create OneDrive folder");
    const path = graphPath(segments.slice(0, index + 1));
    const existing = await graphRequest(
      accessToken,
      `${GRAPH_ROOT}/me/drive/root:/${path}?$select=id`,
    );
    parent = ((await existing.json()) as { id: string }).id;
  }
  return parent;
}

async function uploadSmall(
  accessToken: string,
  path: string[],
  content: Buffer,
  contentType: string,
): Promise<string> {
  const response = await graphRequest(
    accessToken,
    `${GRAPH_ROOT}/me/drive/root:/${graphPath(path)}:/content`,
    {
      method: "PUT",
      headers: { "content-type": contentType },
      body: new Uint8Array(content),
    },
  );
  const item = (await response.json()) as { webUrl: string };
  return item.webUrl;
}

async function uploadLarge(
  accessToken: string,
  path: string[],
  content: Buffer | TempBackupFile,
  contentType: string,
): Promise<string> {
  const sessionResponse = await graphRequest(
    accessToken,
    `${GRAPH_ROOT}/me/drive/root:/${graphPath(path)}:/createUploadSession`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace", name: path[path.length - 1] } }),
    },
  );
  const { uploadUrl } = (await sessionResponse.json()) as { uploadUrl: string };
  let item: { webUrl: string } | undefined;
  const contentSize = Buffer.isBuffer(content) ? content.length : content.size;
  const fileHandle = Buffer.isBuffer(content) ? null : await open(content.path, "r");

  try {
    for (let start = 0; start < contentSize; start += CHUNK_SIZE) {
      const end = Math.min(start + CHUNK_SIZE, contentSize);
      const chunk = Buffer.alloc(end - start);
      if (Buffer.isBuffer(content)) {
        content.copy(chunk, 0, start, end);
      } else {
        const { bytesRead } = await fileHandle!.read(chunk, 0, chunk.length, start);
        if (bytesRead !== chunk.length) throw new Error("Could not read the complete OneDrive upload chunk");
      }
      let response: Response | undefined;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const currentResponse = await fetch(uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Length": String(end - start),
            "Content-Range": `bytes ${start}-${end - 1}/${contentSize}`,
          },
          body: new Uint8Array(chunk),
        });
        response = currentResponse;
        if (currentResponse.status !== 429 && currentResponse.status !== 503) break;
        await new Promise((resolve) => setTimeout(resolve, retryDelay(currentResponse, attempt)));
      }
      if (!response) throw new Error("Microsoft Graph upload chunk did not return a response");
      if (!response.ok && response.status !== 202) {
        await parseGraphError(response, "Upload OneDrive file chunk");
      }
      if (response.status !== 202) item = (await response.json()) as { webUrl: string };
    }
  } finally {
    await fileHandle?.close();
  }
  void contentType;
  if (!item) throw new Error("Microsoft Graph upload session did not finish");
  return item.webUrl;
}

export async function uploadDriveFile(
  accessToken: string,
  path: string[],
  content: Buffer | TempBackupFile,
  contentType: string,
): Promise<string> {
  const size = Buffer.isBuffer(content) ? content.length : content.size;
  if (size < 4 * MB) {
    const buffer = Buffer.isBuffer(content) ? content : await readFile(content.path);
    return uploadSmall(accessToken, path, buffer, contentType);
  }
  return uploadLarge(accessToken, path, content, contentType);
}

export async function listDriveChildren(
  accessToken: string,
  segments: string[],
): Promise<BackupFolder[]> {
  const path = graphPath(segments);
  let nextUrl: string | null = `${GRAPH_ROOT}/me/drive/root:/${path}:/children?$select=id,name,folder,lastModifiedDateTime`;
  const folders: BackupFolder[] = [];
  while (nextUrl) {
    const response = await graphRequest(
    accessToken,
      nextUrl,
    );
    const data = (await response.json()) as {
      value: Array<BackupFolder & { folder?: unknown }>;
      "@odata.nextLink"?: string;
    };
    folders.push(...data.value.filter((item) => item.folder));
    const link = data["@odata.nextLink"] ?? null;
    if (link && !link.startsWith(GRAPH_ROOT)) {
      throw new Error("Microsoft Graph returned an unexpected paging URL");
    }
    nextUrl = link;
  }
  return folders;
}

export async function deleteDriveItem(accessToken: string, itemId: string): Promise<void> {
  const response = await graphFetch(accessToken, `${GRAPH_ROOT}/me/drive/items/${encodeURIComponent(itemId)}`, {
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404) await parseGraphError(response, "Delete OneDrive backup");
}

export async function getDriveFolderUrl(
  accessToken: string,
  segments: string[],
): Promise<string> {
  const response = await graphRequest(
    accessToken,
    `${GRAPH_ROOT}/me/drive/root:/${graphPath(segments)}?$select=webUrl`,
  );
  return ((await response.json()) as { webUrl: string }).webUrl;
}
