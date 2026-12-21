import "server-only";

import { getUserOrganizationId } from "@/lib/organization";
import { getUserWorkspaces } from "@/lib/workspace-access";
import { createServiceClient } from "@/lib/supabase/server";

export async function resolveOverviewWorkspaceScope(requestedId: string | null) {
  const accessible = await getUserWorkspaces();
  const requested = requestedId && requestedId !== "all"
    ? accessible.find((workspace) => workspace.id === requestedId)
    : null;
  const organizationId = requested?.organizationId
    ?? await getUserOrganizationId()
    ?? accessible[0]?.organizationId
    ?? null;
  const workspaceIds = requested
    ? [requested.id]
    : accessible
        .filter((workspace) => workspace.organizationId === organizationId)
        .map((workspace) => workspace.id);

  if (!organizationId || workspaceIds.length === 0) {
    return { organizationId, workspaceIds, boardIds: [] as string[], invalidWorkspace: Boolean(requestedId && requestedId !== "all" && !requested) };
  }

  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("boards")
    .select("id")
    .eq("organization_id", organizationId)
    .in("workspace_id", workspaceIds)
    .eq("status", "active");
  if (error) throw new Error(error.message);

  return {
    organizationId,
    workspaceIds,
    boardIds: (data ?? []).map((board) => String(board.id)),
    invalidWorkspace: Boolean(requestedId && requestedId !== "all" && !requested),
  };
}

export async function resolveAccessibleBoardScope() {
  const accessible = await getUserWorkspaces();
  const workspaceIds = accessible.map((workspace) => workspace.id);
  if (workspaceIds.length === 0) {
    return { workspaceIds, boardIds: [] as string[] };
  }

  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("boards")
    .select("id")
    .in("workspace_id", workspaceIds)
    .neq("status", "archived");
  if (error) throw new Error(error.message);

  return {
    workspaceIds,
    boardIds: (data ?? []).map((board) => String(board.id)),
  };
}

export function intersectBoardIds(requestedIds: string[], allowedIds: string[]): string[] {
  if (!requestedIds.length) return allowedIds;
  const requested = new Set(requestedIds);
  return allowedIds.filter((id) => requested.has(id));
}
