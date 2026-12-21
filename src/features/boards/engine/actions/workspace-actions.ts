"use server";

import { cookies } from "next/headers";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { toErrorMessage } from "@/lib/utils";
import type { PostgrestError } from "@supabase/supabase-js";
import type { WorkspaceEntry, ContentItem } from "@/lib/workspace-context";

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function generateSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${base}-${suffix}`;
}

async function withTimeout<T>(
  promise: PromiseLike<T>,
  ms: number,
  label: string,
): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

export async function createWorkspaceInDb(
  name: string,
  organizationId: string | null = null,
  regionId = "region-default",
  parentWorkspaceId: string | null = null,
): Promise<WorkspaceEntry> {
  const DB_TIMEOUT_MS = 5000;
  if (!name.trim() || !regionId) {
    throw new Error("Workspace name and Region are required.");
  }
  const client = await withTimeout(
    createClient(await cookies()),
    DB_TIMEOUT_MS,
    "createClient",
  );
  const { data: authData, error: authError } = await withTimeout(
    client.auth.getUser(),
    DB_TIMEOUT_MS,
    "auth.getUser",
  );
  if (authError || !authData.user) {
    throw new Error("You must be signed in to create a workspace.");
  }
  const { data: workspaceId, error: createError } = await withTimeout(
    client.rpc("create_workspace_in_region", {
      p_name: name.trim(),
      p_region_id: regionId,
      p_organization_id: organizationId,
      p_parent_workspace_id: parentWorkspaceId,
    }),
    DB_TIMEOUT_MS,
    "create_workspace_in_region",
  );
  if (createError || typeof workspaceId !== "string") {
    console.error("[createWorkspaceInDb] create_workspace_in_region failed:", createError);
    throw new Error(createError?.message ?? "Workspace creation failed.");
  }
  let resolvedOrganizationId = organizationId;
  if (!resolvedOrganizationId) {
    const { data: workspaces, error: workspaceLookupError } = await withTimeout(
      client.rpc("get_my_workspaces"),
      DB_TIMEOUT_MS,
      "get_my_workspaces",
    );
    if (workspaceLookupError) {
      throw new Error(`Workspace created, but its Organization could not be resolved: ${workspaceLookupError.message}`);
    }
    const createdWorkspace = (workspaces as Array<{
      id: string;
      organization_id: string;
    }> | null)?.find((workspace) => workspace.id === workspaceId);
    resolvedOrganizationId = createdWorkspace?.organization_id ?? null;
  }
  if (!resolvedOrganizationId) {
    throw new Error("Workspace created, but its Organization could not be resolved.");
  }
  const serviceClient = await withTimeout(
    createServiceClient(),
    DB_TIMEOUT_MS,
    "createServiceClient",
  );
  const boardId = generateId("board");
  const now = new Date().toISOString();
  let boardError: PostgrestError | null;
  try {
    const result = await withTimeout<{ error: PostgrestError | null }>(
      serviceClient
        .from("boards")
        .insert({
          id: boardId,
          organization_id: resolvedOrganizationId,
          workspace_id: workspaceId,
          slug: generateSlug("Manage workspace"),
          name: "Manage workspace",
          description: "Workspace configuration and settings",
          favorite: true,
          pinned: true,
          visibility: "workspace",
          status: "active",
          shared_with: ["owner", "editor", "viewer"],
          created_at: now,
          updated_at: now,
        })
        .select()
        .single(),
      DB_TIMEOUT_MS,
      "boards insert",
    );
    boardError = result.error;
  } catch (err) {
    const message = toErrorMessage(err, "Unknown error");
    console.error(`[createWorkspaceInDb] boards insert failed:`, message);
    throw new Error(`Workspace created, but its starter board could not be created: ${message}`);
  }

  if (boardError) {
    console.error("Failed to create default board:", boardError);
    throw new Error(`Workspace created, but its starter board could not be created: ${boardError.message}`);
  }

  const content: ContentItem[] = [{
    id: boardId,
    type: "board",
    name: "Manage workspace",
    icon: "Settings2",
    isPinned: true,
  }];

  return {
    id: workspaceId,
    name: name.trim(),
    color: "#666666",
    description: "",
    organizationId: resolvedOrganizationId,
    content,
  };
}

export async function renameWorkspaceInDb(workspaceId: string, name: string): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient(await cookies());
  const { error } = await supabase.rpc("rename_workspace_in_region", {
    p_workspace_id: workspaceId,
    p_name: name.trim(),
  });

  if (error) {
    console.error("Failed to rename workspace:", error);
    return { success: false, error: error.message };
  }

  return { success: true };
}

export async function deleteWorkspaceInDb(
  workspaceId: string,
): Promise<{ success: boolean; error?: string }> {
  const DB_TIMEOUT_MS = 30000;

  let client;
  try {
    client = await withTimeout(
      createClient(await cookies()),
      DB_TIMEOUT_MS,
      "createClient",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[deleteWorkspaceInDb] client init failed:`, message);
    throw new Error(`DB client init failed: ${message}`);
  }

  let user;
  try {
    const { data: { user: userData } } = await withTimeout(
      client.auth.getUser(),
      DB_TIMEOUT_MS,
      "auth.getUser",
    );
    user = userData;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[deleteWorkspaceInDb] auth getUser failed:`, message);
    user = null;
  }
  const userId = user?.id;

  if (!userId) {
    console.warn(
      `[deleteWorkspaceInDb] no authenticated user — refusing delete of ${workspaceId}`,
    );
    return { success: false, error: "You must be signed in to delete a workspace." };
  }

  console.log(
    `[deleteWorkspaceInDb] delete requested: workspace=${workspaceId} user=${userId}`,
  );

  // Authorization and the soft-delete happen inside one security-definer
  // database function, delete_workspace(). It runs with the caller's
  // identity, raises 42501 when the caller may not delete the
  // workspace (regular members), and returns whether a row was
  // actually updated — so a zero-row no-op (already deleted, or no
  // matching workspace) can never be reported as success. The
  // soft-delete is a single-row UPDATE (set deleted_at = now()),
  // sub-millisecond regardless of child count, so it cannot time out
  // the way a hard DELETE with ON DELETE CASCADE would have.
  let deleted: boolean | null = null;
  let rpcError: PostgrestError | null = null;
  try {
    const result = await withTimeout<{
      data: boolean | null;
      error: PostgrestError | null;
    }>(
      client.rpc("delete_workspace", { p_workspace_id: workspaceId }),
      DB_TIMEOUT_MS,
      "delete_workspace rpc",
    );
    deleted = result.data;
    rpcError = result.error;
  } catch (err) {
    const message = toErrorMessage(err, "Unknown error");
    console.error(`[deleteWorkspaceInDb] delete_workspace failed or timed out:`, message);
    return { success: false, error: `Failed to delete workspace: ${message}` };
  }

  if (rpcError) {
    console.error("[deleteWorkspaceInDb] delete_workspace error:", {
      code: rpcError.code,
      message: rpcError.message,
      details: rpcError.details,
      hint: rpcError.hint,
      userId,
      workspaceId,
    });
    if (rpcError.code === "42501") {
      return {
        success: false,
        error: "You don't have permission to delete this workspace.",
      };
    }
    return { success: false, error: `Failed to delete workspace: ${rpcError.message}` };
  }

  if (deleted !== true) {
    console.warn(
      `[deleteWorkspaceInDb] delete_workspace deleted 0 rows: workspace=${workspaceId} user=${userId}`,
    );
    return { success: false, error: "Workspace not found or already deleted." };
  }

  console.log(`[deleteWorkspaceInDb] soft-deleted workspace ${workspaceId} (user ${userId})`);
  return { success: true };
}

export async function purgeDeletedWorkspaces(
  batchSize = 100,
): Promise<{ success: boolean; purged?: number; error?: string }> {
  const serviceClient = await createServiceClient();

  try {
    const { data, error } = await serviceClient.rpc("purge_deleted_workspaces", {
      p_batch_size: batchSize,
    });

    if (error) {
      console.error("[purgeDeletedWorkspaces] RPC error:", error);
      return { success: false, error: error.message };
    }

    const purged = (data as number) ?? 0;
    console.log(`[purgeDeletedWorkspaces] purged ${purged} workspace(s)`);
    return { success: true, purged };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[purgeDeletedWorkspaces] failed:", message);
    return { success: false, error: message };
  }
}
