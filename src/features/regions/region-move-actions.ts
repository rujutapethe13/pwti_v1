"use server";

import { cookies } from "next/headers";

import { createClient, createServiceClient } from "@/lib/supabase/server";

/**
 * Region move helpers.
 *
 * `get_my_region_tree()` only returns Regions the signed-in user can *view*,
 * so an empty Region (one with no workspace yet) is invisible to a regular
 * workspace owner — which left the "Move to Region" submenu empty. The move
 * target list is therefore read with the service client: every active Region
 * is a valid destination.
 *
 * The move itself walks the workspace subtree so sub-workspaces, boards,
 * items, members and links all travel together. Boards and records are keyed
 * by workspace_id, so re-pointing the workspace rows keeps them intact.
 */

export interface RegionMoveTarget {
  id: string;
  name: string;
}

interface WorkspaceRow {
  id: string;
  parent_workspace_id: string | null;
  region_id: string;
  owner_id: string | null;
  type: string | null;
  deleted_at: string | null;
}

interface WorkspaceMemberRow {
  role: string | null;
  is_owner: boolean | null;
}

interface ProfileRow {
  role: string | null;
  is_super_admin: boolean | null;
}

const DEFAULT_REGION_ID = "region-default";

async function requireSignedInUserId(): Promise<string> {
  const supabase = await createClient(await cookies());
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) throw new Error("Not signed in.");
  return user.id;
}

export async function listMoveTargetRegions(): Promise<RegionMoveTarget[]> {
  const svc = await createServiceClient();
  const { data, error } = await svc
    .from("regions")
    .select("id, name, status")
    .eq("status", "active");
  if (error) throw new Error(error.message);

  return (data ?? [])
    .map((row) => ({ id: row.id as string, name: row.name as string }))
    .sort((a, b) => {
      if (a.id === DEFAULT_REGION_ID) return -1;
      if (b.id === DEFAULT_REGION_ID) return 1;
      return a.name.localeCompare(b.name);
    });
}

async function canMoveWorkspace(
  svc: Awaited<ReturnType<typeof createServiceClient>>,
  workspace: WorkspaceRow,
  userId: string,
  isSuperAdmin: boolean,
): Promise<boolean> {
  if (isSuperAdmin) return true;
  if (workspace.owner_id === userId) return true;
  const { data } = await svc
    .from("workspace_members")
    .select("role, is_owner")
    .eq("workspace_id", workspace.id)
    .eq("user_id", userId)
    .maybeSingle();
  const member = data as WorkspaceMemberRow | null;
  if (!member) return false;
  return member.is_owner === true || member.role === "admin" || member.role === "owner";
}

async function collectSubtreeIds(
  svc: Awaited<ReturnType<typeof createServiceClient>>,
  rootId: string,
): Promise<string[]> {
  const collected: string[] = [rootId];
  let frontier: string[] = [rootId];
  while (frontier.length > 0) {
    const { data, error } = await svc
      .from("workspaces")
      .select("id")
      .in("parent_workspace_id", frontier)
      .is("deleted_at", null);
    if (error) throw new Error(error.message);
    const next = (data ?? []).map((row) => row.id as string).filter((id) => !collected.includes(id));
    if (next.length === 0) break;
    collected.push(...next);
    frontier = next;
  }
  return collected;
}

async function findRootAncestor(
  svc: Awaited<ReturnType<typeof createServiceClient>>,
  workspace: WorkspaceRow,
): Promise<WorkspaceRow> {
  let current = workspace;
  while (current.parent_workspace_id) {
    const { data } = await svc
      .from("workspaces")
      .select("id, parent_workspace_id, region_id, owner_id, type, deleted_at")
      .eq("id", current.parent_workspace_id)
      .maybeSingle();
    if (!data) break;
    current = data as WorkspaceRow;
  }
  return current;
}

export async function moveWorkspacesToRegion(
  workspaceIds: string[],
  targetRegionId: string,
): Promise<{ roots: number; workspaces: number }> {
  const userId = await requireSignedInUserId();
  const svc = await createServiceClient();

  const { data: profile } = await svc
    .from("profiles")
    .select("role, is_super_admin")
    .eq("id", userId)
    .maybeSingle();
  const p = profile as ProfileRow | null;
  const isSuperAdmin = p?.is_super_admin === true;

  const { data: targetRegion } = await svc
    .from("regions")
    .select("id, status")
    .eq("id", targetRegionId)
    .maybeSingle();
  if (!targetRegion || targetRegion.status !== "active") {
    throw new Error("Destination Region is not active.");
  }

  const rootIds = new Set<string>();
  for (const id of workspaceIds) {
    const { data } = await svc
      .from("workspaces")
      .select("id, parent_workspace_id, region_id, owner_id, type, deleted_at")
      .eq("id", id)
      .maybeSingle();
    const ws = data as WorkspaceRow | null;
    if (!ws || ws.deleted_at) continue;
    if (ws.type === "personal") throw new Error("Personal workspaces cannot be moved between Regions.");
    if (!(await canMoveWorkspace(svc, ws, userId, isSuperAdmin))) {
      throw new Error(`Permission denied to move "${ws.id}".`);
    }
    const root = await findRootAncestor(svc, ws);
    rootIds.add(root.id);
  }

  let movedWorkspaces = 0;
  for (const rootId of rootIds) {
    const subtree = await collectSubtreeIds(svc, rootId);
    const { error } = await svc
      .from("workspaces")
      .update({ region_id: targetRegionId, updated_at: new Date().toISOString() })
      .in("id", subtree);
    if (error) throw new Error(error.message);
    movedWorkspaces += subtree.length;
  }

  return { roots: rootIds.size, workspaces: movedWorkspaces };
}
