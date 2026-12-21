"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { toast } from "sonner";

import { useWorkspace } from "@/lib/workspace-context";
import {
  archiveRegion,
  createRegion,
  deleteRegion,
  getBoardRegionBySlug,
  getRegionTree,
  moveBoardToWorkspace,
  renameRegion,
  searchRegionItems,
  type RegionSearchResult,
  type RegionTreeNode,
  type RegionWorkspace,
} from "./region-actions";
import {
  listMoveTargetRegions,
  moveWorkspacesToRegion,
  type RegionMoveTarget,
} from "./region-move-actions";

export type RegionDialogKind =
  | "create-region"
  | "rename-region"
  | "archive-region"
  | "delete-region"
  | "create-workspace"
  | "bulk-move";

export interface RegionDialogRequest {
  kind: RegionDialogKind;
  region?: RegionTreeNode;
  parentWorkspaceId?: string | null;
  targetRegionId?: string;
  targetRegionName?: string;
  rootIds?: string[];
  count?: number;
}

/** First path segment values that are app routes, never a board slug. */
const RESERVED_ROUTE_SEGMENTS = new Set([
  "overview",
  "dashboard",
  "account",
  "agents",
  "analytics",
  "boards-hub",
  "cgi",
  "client-360",
  "client-dashboard",
  "client-search",
  "daily-activity",
  "doc",
  "favorites",
  "folder",
  "form",
  "more",
  "my-work",
  "notetaker",
  "pfm1-job-log",
  "production",
  "profile",
  "retouching",
  "settings",
  "sidekick",
  "templates",
  "triggers",
  "vibe",
  "video",
  "workflows",
  "workspace",
  "access-required",
  "signin",
  "signup",
]);

function flattenWorkspaces(workspaces: RegionWorkspace[]): RegionWorkspace[] {
  return workspaces.flatMap((workspace) => [workspace, ...flattenWorkspaces(workspace.children)]);
}

function collectWorkspaces(regions: RegionTreeNode[]) {
  const map = new Map<string, RegionWorkspace>();
  for (const region of regions) {
    for (const workspace of flattenWorkspaces(region.workspaces)) {
      map.set(workspace.id, workspace);
    }
  }
  return map;
}

function findBoardInTree(tree: RegionTreeNode[], slug: string) {
  for (const region of tree) {
    for (const workspace of flattenWorkspaces(region.workspaces)) {
      const board = workspace.boards.find((candidate) => candidate.slug === slug);
      if (board) return { regionId: region.id, workspaceId: workspace.id };
    }
  }
  return null;
}

export function useRegionTree() {
  const pathname = usePathname();
  const {
    activeWorkspaceId,
    activeRegionId,
    activeRegionName,
    setActiveRegionId: setRegionId,
    setActiveRegion,
    switchWorkspace,
    clearActiveWorkspace,
    createWorkspace,
    recentWorkspaceIds,
    hasHydrated,
  } = useWorkspace();

  const [regions, setRegions] = useState<RegionTreeNode[]>([]);
  const [regionLoading, setRegionLoading] = useState(true);
  const [loadedRegionId, setLoadedRegionId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [allRegions, setAllRegions] = useState(false);
  const [results, setResults] = useState<RegionSearchResult[] | null>(null);
  // Bulk move state: selected workspace ids + target region.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkTarget, setBulkTarget] = useState("");
  // Every active Region is a valid destination, including empty ones the
  // signed-in user cannot otherwise see in `get_my_region_tree()`.
  const [moveTargets, setMoveTargets] = useState<RegionMoveTarget[]>([]);
  const [dialog, setDialog] = useState<RegionDialogRequest | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);

  // Latest values for use inside async callbacks without stale closures.
  const regionsRef = useRef(regions);
  const activeRegionRef = useRef(activeRegionId);
  const activeWorkspaceRef = useRef(activeWorkspaceId);
  const recentRef = useRef(recentWorkspaceIds);
  // A workspace chosen by a board URL, applied after the Region tree loads.
  const pendingWorkspaceRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  regionsRef.current = regions;
  activeRegionRef.current = activeRegionId;
  activeWorkspaceRef.current = activeWorkspaceId;
  recentRef.current = recentWorkspaceIds;

  const reconcileWorkspace = useCallback(
    (tree: RegionTreeNode[], regionId: string) => {
      const region = tree.find((candidate) => candidate.id === regionId) ?? tree[0] ?? null;
      if (!region) return;
      const inRegion = flattenWorkspaces(region.workspaces);
      const currentId = activeWorkspaceRef.current;
      const pending = pendingWorkspaceRef.current;
      pendingWorkspaceRef.current = null;

      if (pending && inRegion.some((workspace) => workspace.id === pending)) {
        if (pending !== currentId) switchWorkspace(pending);
        return;
      }
      if (currentId && inRegion.some((workspace) => workspace.id === currentId)) {
        return;
      }
      const recent = recentRef.current.find((id) =>
        inRegion.some((workspace) => workspace.id === id),
      );
      const nextId = recent ?? region.workspaces[0]?.id ?? null;
      if (nextId) {
        if (nextId !== currentId) switchWorkspace(nextId);
      } else if (currentId) {
        clearActiveWorkspace();
      }
    },
    [switchWorkspace, clearActiveWorkspace],
  );

  const refresh = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setRegionLoading(true);
    try {
      const next = await getRegionTree(activeRegionId);
      if (seq !== requestSeqRef.current) return;
      setRegions(next);
      setLoadedRegionId(activeRegionId);
      // Only fall back to a default Region when the selected Region genuinely
      // doesn't exist for this user (RBAC-excluded or removed). While data is
      // still loading `next` is empty, so this check intentionally runs only
      // after get_region_tree resolves. An empty-but-visible Region keeps its
      // selection and renders the empty-state gate instead of redirecting.
      if (!next.some((region) => region.id === activeRegionId)) {
        return;
      }
      reconcileWorkspace(next, activeRegionId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to load Regions.");
    } finally {
      if (seq === requestSeqRef.current) setRegionLoading(false);
    }
  }, [activeRegionId, setRegionId, reconcileWorkspace]);

  useEffect(() => {
    if (!hasHydrated) return;
    void refresh();
  }, [refresh, hasHydrated]);

  useEffect(() => {
    void listMoveTargetRegions()
      .then(setMoveTargets)
      .catch(() => setMoveTargets([]));
  }, []);

  useEffect(() => {
    const handleWorkspaceRefresh = () => void refresh();
    window.addEventListener("workspace:refresh-content", handleWorkspaceRefresh);
    return () => window.removeEventListener("workspace:refresh-content", handleWorkspaceRefresh);
  }, [refresh]);

  // Opening a board URL switches the Region (and workspace) to match the board.
  useEffect(() => {
    const segment = pathname.split("/").filter(Boolean)[0] ?? "";
    if (!segment || RESERVED_ROUTE_SEGMENTS.has(segment)) return;
    let cancelled = false;

    const apply = (regionId: string, workspaceId: string) => {
      if (regionId !== activeRegionRef.current) {
        pendingWorkspaceRef.current = workspaceId;
        setRegionId(regionId);
      } else if (workspaceId !== activeWorkspaceRef.current) {
        switchWorkspace(workspaceId);
      }
    };

    const local = findBoardInTree(regionsRef.current, segment);
    if (local) {
      apply(local.regionId, local.workspaceId);
      return;
    }

    void getBoardRegionBySlug(segment)
      .then((hit) => {
        if (cancelled || !hit) return;
        apply(hit.regionId, hit.workspaceId);
      })
      .catch(() => {
        // Not a board URL, or lookup unavailable: leave the Region as is.
      });

    return () => {
      cancelled = true;
    };
  }, [pathname, setRegionId, switchWorkspace]);

  const selectedRegion =
    regions.find((region) => region.id === activeRegionId) ??
    (activeRegionId
      ? {
          id: activeRegionId,
          name: activeRegionName,
          status: "active",
          canManage: false,
          canCreateRegion: false,
          workspaces: [],
        }
      : null) ??
    regions[0] ??
    null;

  const workspaceById = useMemo(() => collectWorkspaces(regions), [regions]);
  const regionWorkspaceById = useMemo(
    () => new Map(flattenWorkspaces(selectedRegion?.workspaces ?? []).map((w) => [w.id, w])),
    [selectedRegion],
  );
  const activeWorkspaceInRegion = Boolean(
    activeWorkspaceId && regionWorkspaceById.has(activeWorkspaceId),
  );

  const activeWorkspace = regionWorkspaceById.get(activeWorkspaceId ?? "");
  const activeBoard = regions
    .flatMap((region) => region.workspaces)
    .flatMap((workspace) => [workspace, ...workspace.children])
    .flatMap((workspace) => workspace.boards)
    .find((board) => pathname === `/${board.slug}` || pathname.startsWith(`/${board.slug}/`));

  const breadcrumbWorkspace = activeBoard
    ? [...workspaceById.values()].find((workspace) =>
        workspace.boards.some((board) => board.id === activeBoard.id),
      )
    : activeWorkspace;
  const breadcrumbParent = breadcrumbWorkspace?.parentWorkspaceId
    ? workspaceById.get(breadcrumbWorkspace.parentWorkspaceId)
    : undefined;
  const breadcrumbRegion = activeBoard
    ? regions.find((region) =>
        region.workspaces.some((workspace) =>
          [workspace, ...workspace.children].some((candidate) =>
            candidate.boards.some((board) => board.id === activeBoard.id),
          ),
        ),
      )
    : regions.find((region) =>
        region.workspaces.some((workspace) =>
          [workspace, ...workspace.children].some(
            (candidate) => candidate.id === activeWorkspaceId,
          ),
        ),
      ) ?? selectedRegion;
  const breadcrumbs = [
    breadcrumbRegion?.name,
    ...(breadcrumbParent ? [breadcrumbParent.name] : []),
    breadcrumbWorkspace?.name,
    activeBoard?.name,
  ].filter((part): part is string => Boolean(part));

  const toggleExpanded = (id: string) => {
    setExpanded((current) => ({ ...current, [id]: !current[id] }));
  };

  const clearSelection = () => setSelectedIds(new Set());

  const toggleWorkspaceSelection = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const switchRegion = (nextId: string) => {
    if (nextId === activeRegionRef.current) return;
    // Drop the previous Region's workspace immediately; the Region tree
    // load below then selects the last-used (or first) workspace, or none.
    if (activeWorkspaceRef.current) clearActiveWorkspace();
    const region = regions.find((candidate) => candidate.id === nextId);
    // Persist the chosen Region (and its name) so it survives the tree
    // remount even when the new tree doesn't yet contain this Region
    // (e.g. an empty Region that is RBAC-excluded from get_my_region_tree).
    setActiveRegion(nextId, region?.name);
  };

  const openDialog = (request: RegionDialogRequest) => setDialog(request);
  const closeDialog = () => {
    if (dialogBusy) return;
    setDialog(null);
  };

  // Every Region action (new, rename, archive, delete) and the workspace
  // create/bulk move flows go through this single handler, driven by the
  // styled modal instead of browser prompt/confirm.
  const confirmDialog = async (value: string) => {
    const request = dialog;
    if (!request || dialogBusy) return;
    const trimmed = value.trim();
    setDialogBusy(true);
    try {
      switch (request.kind) {
        case "create-region": {
          if (!trimmed) return;
          const id = await createRegion(trimmed);
          await refresh();
          pendingWorkspaceRef.current = null;
          setActiveRegion(id, trimmed);
          toast.success(`Region "${trimmed}" created.`);
          break;
        }
        case "rename-region": {
          if (!request.region || !trimmed) return;
          await renameRegion(request.region.id, trimmed);
          await refresh();
          break;
        }
        case "archive-region": {
          if (!request.region) return;
          await archiveRegion(request.region.id);
          await refresh();
          break;
        }
        case "delete-region": {
          if (!request.region) return;
          await deleteRegion(request.region.id);
          await refresh();
          break;
        }
        case "create-workspace": {
          if (!request.region || !trimmed) return;
          const created = await createWorkspace(
            trimmed,
            request.region.id,
            request.parentWorkspaceId ?? null,
          );
          await refresh();
          pendingWorkspaceRef.current = created.id;
          switchWorkspace(created.id);
          toast.success(
            request.parentWorkspaceId ? "Sub-workspace created." : "Workspace created.",
          );
          break;
        }
        case "bulk-move": {
          if (!request.rootIds?.length || !request.targetRegionId) return;
          const result = await moveWorkspacesToRegion(request.rootIds, request.targetRegionId);
          await refresh();
          setBulkTarget("");
          toast.success(`${result.roots} workspace(s) moved to ${request.targetRegionName}.`);
          break;
        }
      }
      clearSelection();
      setDialog(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Region action failed.");
    } finally {
      setDialogBusy(false);
    }
  };

  const runSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!query.trim() || !selectedRegion) {
      setResults(null);
      return;
    }
    try {
      setResults(await searchRegionItems(query.trim(), selectedRegion.id, allRegions));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Region search failed.");
    }
  };

  const moveWorkspace = async (workspace: RegionWorkspace, targetRegionId: string) => {
    try {
      await moveWorkspacesToRegion([workspace.id], targetRegionId);
      await refresh();
      clearSelection();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to move workspace.");
    }
  };

  const moveBoard = async (boardId: string, workspaceId: string) => {
    try {
      await moveBoardToWorkspace(boardId, workspaceId);
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to move board.");
    }
  };

  // Bulk move: move the minimal set of root workspaces that cover the
  // selection. Sub-workspaces move with their parent root; boards, items,
  // members and links travel with the workspace via move_workspace_to_region.
  const requestBulkMove = () => {
    if (selectedIds.size === 0 || !bulkTarget) return;
    const roots = new Set<string>();
    for (const id of selectedIds) {
      let current = workspaceById.get(id);
      while (current?.parentWorkspaceId) current = workspaceById.get(current.parentWorkspaceId);
      if (current) roots.add(current.id);
    }
    const targetName = moveTargets.find((region) => region.id === bulkTarget)?.name ?? bulkTarget;
    openDialog({
      kind: "bulk-move",
      rootIds: [...roots],
      count: roots.size,
      targetRegionId: bulkTarget,
      targetRegionName: targetName,
    });
  };

  const otherRegions = moveTargets.filter(
    (region) => region.id !== (selectedRegion?.id ?? activeRegionId),
  );

  return {
    pathname,
    regions,
    regionLoading,
    loadedRegionId,
    selectedRegion,
    activeRegionId,
    activeWorkspaceId,
    workspaceById,
    regionWorkspaceById,
    activeWorkspaceInRegion,
    expanded,
    toggleExpanded,
    selectedIds,
    toggleWorkspaceSelection,
    clearSelection,
    query,
    setQuery,
    allRegions,
    setAllRegions,
    results,
    runSearch,
    breadcrumbs,
    bulkTarget,
    setBulkTarget,
    otherRegions,
    moveTargets,
    switchWorkspace,
    switchRegion,
    moveWorkspace,
    moveBoard,
    requestBulkMove,
    openDialog,
    dialog,
    dialogBusy,
    closeDialog,
    confirmDialog,
  };
}

export type RegionTreeState = ReturnType<typeof useRegionTree>;
