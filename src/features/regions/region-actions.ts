"use server";

import { cookies } from "next/headers";

import { createWorkspaceInDb } from "@/features/boards/engine/actions/workspace-actions";
import { createClient } from "@/lib/supabase/server";

export interface RegionBoard {
  id: string;
  name: string;
  slug: string;
}

export interface RegionWorkspace {
  id: string;
  name: string;
  slug: string;
  organizationId: string;
  parentWorkspaceId: string | null;
  canManage: boolean;
  boards: RegionBoard[];
  children: RegionWorkspace[];
}

export interface RegionTreeNode {
  id: string;
  name: string;
  status: "active" | "archived";
  canManage: boolean;
  canCreateRegion: boolean;
  workspaces: RegionWorkspace[];
}

export interface RegionSearchResult {
  itemType: "workspace" | "board" | "record";
  itemId: string;
  title: string;
  snippet: string;
  regionId: string;
  regionName: string;
  workspaceId: string;
  workspaceName: string;
  boardSlug: string | null;
}

interface RegionTreeRow {
  region_id: string;
  region_name: string;
  region_status: "active" | "archived";
  region_can_manage: boolean;
  region_can_create: boolean;
  workspace_id: string | null;
  workspace_name: string | null;
  workspace_slug: string | null;
  organization_id: string | null;
  parent_workspace_id: string | null;
  workspace_can_manage: boolean;
  board_id: string | null;
  board_name: string | null;
  board_slug: string | null;
  board_is_restricted: boolean;
  board_created_at: string | null;
}

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const supabase = await createClient(await cookies());
  const { data, error } = await supabase.rpc(name, (args ?? {}) as never);
  if (error) {
    console.error(`[regions] ${name} failed:`, error.message);
    throw new Error(error.message);
  }
  return data as T;
}

export interface BoardRegionLocation {
  regionId: string;
  regionName: string;
  workspaceId: string;
  workspaceName: string;
}

interface RegionWorkspacePlacement {
  regionId: string;
  workspace: RegionWorkspace;
}

/**
 * Returns the Region tree. When `regionId` is given the server includes
 * workspaces and boards only for that Region — other Regions are name-only
 * nodes. The client never receives another Region's workspaces or boards.
 */
export async function getRegionTree(regionId?: string | null): Promise<RegionTreeNode[]> {
  const rows = (await rpc<RegionTreeRow[]>("get_my_region_tree")) ?? [];
  const regions = new Map<string, RegionTreeNode>();
  const placements = new Map<string, RegionWorkspacePlacement>();

  for (const row of rows) {
    let region = regions.get(row.region_id);
    if (!region) {
      region = {
        id: row.region_id,
        name: row.region_name,
        status: row.region_status,
        canManage: row.region_can_manage,
        canCreateRegion: row.region_can_create,
        workspaces: [],
      };
      regions.set(region.id, region);
    }

    if (regionId && row.region_id !== regionId) continue;
    if (!row.workspace_id || !row.workspace_name || !row.workspace_slug || !row.organization_id) {
      continue;
    }

    let placement = placements.get(row.workspace_id);
    if (!placement) {
      placement = {
        regionId: row.region_id,
        workspace: {
          id: row.workspace_id,
          name: row.workspace_name,
          slug: row.workspace_slug,
          organizationId: row.organization_id,
          parentWorkspaceId: row.parent_workspace_id,
          canManage: row.workspace_can_manage,
          boards: [],
          children: [],
        },
      };
      placements.set(row.workspace_id, placement);
    }

    if (row.board_id && row.board_name && row.board_slug &&
        !placement.workspace.boards.some((board) => board.id === row.board_id)) {
      placement.workspace.boards.push({
        id: row.board_id,
        name: row.board_name,
        slug: row.board_slug,
      });
    }
  }

  for (const placement of placements.values()) {
    const regionNode = regions.get(placement.regionId);
    if (!regionNode) continue;
    const { workspace } = placement;
    const parent = workspace.parentWorkspaceId
      ? placements.get(workspace.parentWorkspaceId)?.workspace
      : undefined;
    if (parent) parent.children.push(workspace);
    else regionNode.workspaces.push(workspace);
  }

  return [...regions.values()];
}

/** Resolves the Region and workspace that own a board slug, server-side. */
export async function getBoardRegionBySlug(slug: string): Promise<BoardRegionLocation | null> {
  if (!slug) return null;
  const rows = (await rpc<RegionTreeRow[]>("get_my_region_tree")) ?? [];
  const row = rows.find((candidate) => candidate.board_slug === slug);
  if (!row || !row.region_id || !row.workspace_id) return null;
  return {
    regionId: row.region_id,
    regionName: row.region_name,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name ?? "",
  };
}

export async function createRegion(name: string): Promise<string> {
  return rpc<string>("create_region", { p_name: name });
}

export async function renameRegion(regionId: string, name: string): Promise<void> {
  await rpc("rename_region", { p_region_id: regionId, p_name: name });
}

export async function archiveRegion(regionId: string): Promise<void> {
  await rpc("archive_region", { p_region_id: regionId });
}

export async function deleteRegion(regionId: string): Promise<void> {
  await rpc("delete_region", { p_region_id: regionId });
}

export async function setRegionAdminByEmail(
  regionId: string,
  email: string,
  isAdmin: boolean,
): Promise<void> {
  await rpc("set_region_admin_by_email", {
    p_region_id: regionId,
    p_email: email,
    p_is_admin: isAdmin,
  });
}

export async function createWorkspaceInRegion(
  name: string,
  regionId: string,
  organizationId: string,
  parentWorkspaceId: string | null = null,
) {
  return createWorkspaceInDb(name, organizationId, regionId, parentWorkspaceId);
}

export async function renameWorkspace(workspaceId: string, name: string): Promise<void> {
  await rpc("rename_workspace_in_region", {
    p_workspace_id: workspaceId,
    p_name: name,
  });
}

export async function moveWorkspaceToRegion(
  workspaceId: string,
  regionId: string,
): Promise<void> {
  await rpc("move_workspace_to_region", {
    p_workspace_id: workspaceId,
    p_region_id: regionId,
  });
}

export async function moveBoardToWorkspace(
  boardId: string,
  workspaceId: string,
): Promise<void> {
  await rpc("move_board_to_workspace", {
    p_board_id: boardId,
    p_workspace_id: workspaceId,
  });
}

export async function searchRegionItems(
  query: string,
  regionId: string,
  allRegions: boolean,
): Promise<RegionSearchResult[]> {
  const rows = await rpc<Array<{
    item_type: RegionSearchResult["itemType"];
    item_id: string;
    title: string;
    snippet: string;
    region_id: string;
    region_name: string;
    workspace_id: string;
    workspace_name: string;
    board_slug: string | null;
  }>>("search_region_items", {
    p_query: query,
    p_region_id: regionId,
    p_all_regions: allRegions,
  });

  return (rows ?? []).map((row) => ({
    itemType: row.item_type,
    itemId: row.item_id,
    title: row.title,
    snippet: row.snippet,
    regionId: row.region_id,
    regionName: row.region_name,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    boardSlug: row.board_slug,
  }));
}
