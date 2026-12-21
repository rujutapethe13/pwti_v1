"use client";

import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileText,
  Folder,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { RegionBoard, RegionWorkspace } from "@/features/regions/region-actions";
import type { RegionTreeState } from "@/features/regions/use-region-tree";
import {
  SIDEBAR_DIVIDER,
  SIDEBAR_ICON,
  SIDEBAR_MORE_BUTTON,
  SIDEBAR_ROW_ACTIVE,
} from "./sidebar-tokens";

interface RegionTreeProps {
  tree: RegionTreeState;
}

/**
 * The single scrolling body of the sidebar's Region section: breadcrumb,
 * search, workspace tree and the bulk move bar. It renders inside the sidebar's
 * one scroll container — it owns no scrollbar of its own.
 */
export function RegionTree({ tree }: RegionTreeProps) {
  const router = useRouter();
  const {
    pathname,
    regions,
    selectedRegion,
    activeWorkspaceId,
    expanded,
    toggleExpanded,
    selectedIds,
    toggleWorkspaceSelection,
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
    switchWorkspace,
    moveWorkspace,
    moveBoard,
    requestBulkMove,
    openDialog,
  } = tree;

  const hasSelection = selectedIds.size > 0;
  const bulkTargetName = otherRegions.find((region) => region.id === bulkTarget)?.name ?? "";
  const allManageTargets = regions
    .flatMap((region) => region.workspaces.flatMap((root) => [root, ...root.children]))
    .filter((target) => target.canManage);

  const isBoardActive = (slug: string) => pathname === `/${slug}` || pathname.startsWith(`/${slug}/`);

  const renderBoard = (board: RegionBoard, workspace: RegionWorkspace, depth: number) => (
    <li key={board.id}>
      <div className="group flex h-9 items-center gap-1 rounded-md" style={{ paddingLeft: depth * 12 }}>
        <span className="ml-2 size-4 shrink-0" aria-hidden="true" />
        <span className="size-6 shrink-0" aria-hidden="true" />
        <button
          type="button"
          onClick={() => router.push(`/${board.slug}`)}
          className={cn(
            "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left text-sm transition-colors hover:bg-accent",
            isBoardActive(board.slug) && SIDEBAR_ROW_ACTIVE,
          )}
        >
          <FileText className={cn(SIDEBAR_ICON, "text-muted-foreground")} aria-hidden="true" />
          <span className="truncate">{board.name}</span>
        </button>
        {workspace.canManage && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={SIDEBAR_MORE_BUTTON} aria-label={`${board.name} options`}>
                <MoreHorizontal className={SIDEBAR_ICON} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Move to workspace</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {allManageTargets.filter((target) => target.id !== workspace.id).length === 0 ? (
                    <DropdownMenuItem disabled>No other workspaces</DropdownMenuItem>
                  ) : (
                    allManageTargets
                      .filter((target) => target.id !== workspace.id)
                      .map((target) => (
                        <DropdownMenuItem
                          key={target.id}
                          onSelect={() => void moveBoard(board.id, target.id)}
                        >
                          {target.name}
                        </DropdownMenuItem>
                      ))
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );

  const renderWorkspace = (workspace: RegionWorkspace, depth: number) => (
    <li key={workspace.id}>
      <div className="group flex h-9 items-center gap-1 rounded-md" style={{ paddingLeft: depth * 12 }}>
        {depth === 0 && selectedRegion?.canManage ? (
          <input
            type="checkbox"
            checked={selectedIds.has(workspace.id)}
            onChange={() => toggleWorkspaceSelection(workspace.id)}
            aria-label={`Select ${workspace.name}`}
            className={cn(
              "ml-2 size-4 shrink-0 cursor-pointer accent-primary transition-opacity",
              !hasSelection && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
            )}
          />
        ) : (
          <span className="ml-2 size-4 shrink-0" aria-hidden="true" />
        )}
        <button
          type="button"
          onClick={() => toggleExpanded(workspace.id)}
          className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label={expanded[workspace.id] ? "Collapse workspace" : "Expand workspace"}
        >
          {expanded[workspace.id] ? (
            <ChevronDown className={SIDEBAR_ICON} aria-hidden="true" />
          ) : (
            <ChevronRight className={SIDEBAR_ICON} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          onClick={() => switchWorkspace(workspace.id)}
          className={cn(
            "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left text-sm transition-colors hover:bg-accent",
            activeWorkspaceId === workspace.id && SIDEBAR_ROW_ACTIVE,
          )}
        >
          <Folder className={cn(SIDEBAR_ICON, "text-muted-foreground")} aria-hidden="true" />
          <span className="truncate">{workspace.name}</span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={SIDEBAR_MORE_BUTTON} aria-label={`${workspace.name} options`}>
              <MoreHorizontal className={SIDEBAR_ICON} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {depth === 0 && selectedRegion?.canManage && (
              <>
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() =>
                    openDialog({
                      kind: "create-workspace",
                      region: selectedRegion,
                      parentWorkspaceId: workspace.id,
                    })
                  }
                >
                  <Plus className={SIDEBAR_ICON} aria-hidden="true" /> Add sub-workspace
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>Move to Region</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {otherRegions.length === 0 ? (
                      <DropdownMenuItem disabled>No other Regions</DropdownMenuItem>
                    ) : (
                      otherRegions.map((region) => (
                        <DropdownMenuItem
                          key={region.id}
                          onSelect={() => void moveWorkspace(workspace, region.id)}
                        >
                          {region.name}
                        </DropdownMenuItem>
                      ))
                    )}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {expanded[workspace.id] && (
        <ul>
          {workspace.children.map((child) => renderWorkspace(child, depth + 1))}
          {workspace.boards.map((board) => renderBoard(board, workspace, depth + 1))}
        </ul>
      )}
    </li>
  );

  return (
    <section className="px-2 py-2" aria-label="Region workspace tree">
      <div
        className="truncate px-2 pb-2 text-[11px] leading-4 text-muted-foreground"
        aria-label="Breadcrumbs"
        title={breadcrumbs.join(" / ")}
      >
        {breadcrumbs.join(" / ")}
      </div>

      <form onSubmit={runSearch} className="px-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search this Region"
            aria-label="Search this Region"
            className="h-9 w-full rounded-md border border-border bg-background pl-8 pr-2 text-sm outline-none transition-colors focus:ring-1 focus:ring-ring"
          />
        </div>
        <label className="mt-1 flex items-center gap-2 px-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={allRegions}
            onChange={(event) => setAllRegions(event.target.checked)}
            className="size-4 cursor-pointer accent-primary"
          />
          Search all Regions
        </label>
      </form>

      <div className="mt-2">
        {results ? (
          <ul>
            {results.map((result) => (
              <li key={`${result.itemType}-${result.itemId}`}>
                <button
                  type="button"
                  onClick={() => {
                    if (result.boardSlug) router.push(`/${result.boardSlug}`);
                    else switchWorkspace(result.workspaceId);
                  }}
                  className="flex h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors hover:bg-accent"
                >
                  <span className="shrink-0 truncate font-medium">{result.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {result.regionName} / {result.workspaceName}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : selectedRegion ? (
          <ul>
            {selectedRegion.workspaces.map((workspace) => renderWorkspace(workspace, 0))}
            {selectedRegion.workspaces.length === 0 && (
              <li className="px-2 py-1.5 text-xs text-muted-foreground">
                No workspaces in this Region yet.
              </li>
            )}
          </ul>
        ) : null}
      </div>

      {hasSelection && !results && (
        <div
          className={cn(
            "sticky bottom-0 z-10 mt-2 flex items-center gap-2 bg-background px-2 py-2",
            "border-t",
            SIDEBAR_DIVIDER,
          )}
        >
          <span className="whitespace-nowrap text-xs font-medium">
            {selectedIds.size} selected
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={otherRegions.length === 0}
                className="flex h-8 min-w-0 flex-1 items-center justify-between gap-1 rounded-md border border-border px-2 text-xs transition-colors hover:bg-accent disabled:opacity-50"
              >
                <span className="truncate">{bulkTargetName || "Move to region"}</span>
                <ChevronUp className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              {otherRegions.length === 0 ? (
                <DropdownMenuItem disabled>No other Regions</DropdownMenuItem>
              ) : (
                otherRegions.map((region) => (
                  <DropdownMenuItem key={region.id} onSelect={() => setBulkTarget(region.id)}>
                    {region.name}
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            disabled={!bulkTarget}
            onClick={requestBulkMove}
            className="h-8 shrink-0 rounded-md bg-primary px-2 text-xs text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            Move
          </button>
        </div>
      )}
    </section>
  );
}
