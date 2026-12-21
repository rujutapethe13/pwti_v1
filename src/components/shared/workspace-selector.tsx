"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, MoreHorizontal, Plus, Search } from "lucide-react";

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
import { useWorkspace } from "@/lib/workspace-context";
import type { RegionWorkspace } from "@/features/regions/region-actions";
import type { RegionTreeState } from "@/features/regions/use-region-tree";
import { AddNewMenu } from "./add-new-menu";
import {
  SIDEBAR_AVATAR,
  SIDEBAR_ICON,
  SIDEBAR_MORE_BUTTON,
  SIDEBAR_ROW_ACTIVE,
  SIDEBAR_TRIGGER,
} from "./sidebar-tokens";

interface WorkspaceSelectorProps {
  tree: RegionTreeState;
}

function getInitial(name: string) {
  return name.charAt(0).toUpperCase();
}

function filterChildren(children: RegionWorkspace[], query: string) {
  if (!query) return children;
  const needle = query.toLowerCase();
  return children.filter(
    (child) =>
      child.name.toLowerCase().includes(needle) ||
      child.children.some((grandchild) => grandchild.name.toLowerCase().includes(needle)),
  );
}

/**
 * Workspace switcher for the selected Region. Same geometry as the Region
 * selector (avatar + name + chevron, "+" on the right). Sub-workspaces are
 * expandable under their parent, and each root row exposes a "..." menu with
 * Add sub-workspace and Move to Region.
 */
export function WorkspaceSelector({ tree }: WorkspaceSelectorProps) {
  const { activeWorkspace } = useWorkspace();
  const {
    selectedRegion,
    activeWorkspaceId,
    regionWorkspaceById,
    switchWorkspace,
    moveWorkspace,
    otherRegions,
    openDialog,
  } = tree;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Element | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      // The row "..." menu renders in a portal; interacting with it must not
      // close the workspace dropdown.
      if (target.closest("[data-radix-popper-content-wrapper]")) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [open]);

  // Only a workspace that belongs to the selected Region is shown; an id from
  // the previous Region must never leak into the button or its avatar.
  const activeNode = activeWorkspaceId
    ? regionWorkspaceById.get(activeWorkspaceId)
    : undefined;
  const activeParent = activeNode?.parentWorkspaceId
    ? regionWorkspaceById.get(activeNode.parentWorkspaceId)
    : undefined;
  const triggerLabel = activeParent
    ? `${activeParent.name} / ${activeNode?.name ?? ""}`
    : activeNode?.name ?? "No workspace";

  const trimmedQuery = query.trim();

  const visibleRoots = useMemo(
    () => {
      const workspaces = selectedRegion?.workspaces ?? [];
      return workspaces
        .map((workspace) => {
          if (!trimmedQuery) return { workspace, children: workspace.children };
          const rootMatches = workspace.name.toLowerCase().includes(trimmedQuery.toLowerCase());
          const matchedChildren = filterChildren(workspace.children, trimmedQuery);
          if (!rootMatches && matchedChildren.length === 0) return null;
          return { workspace, children: rootMatches ? workspace.children : matchedChildren };
        })
        .filter(
          (entry): entry is { workspace: RegionWorkspace; children: RegionWorkspace[] } =>
            entry !== null,
        );
    },
    [selectedRegion, trimmedQuery],
  );

  const selectWorkspace = (id: string) => {
    switchWorkspace(id);
    setOpen(false);
    setQuery("");
  };

  const renderRow = (workspace: RegionWorkspace, depth: number) => {
    const isActive = workspace.id === activeWorkspaceId;
    const hasChildren = workspace.children.length > 0;
    const isExpanded = trimmedQuery ? true : Boolean(expanded[workspace.id]);
    const canManage = workspace.canManage && Boolean(selectedRegion?.canManage);

    return (
      <li key={workspace.id}>
        <div
          className={cn(
            "group flex items-center gap-1 rounded-md pr-1 transition-colors hover:bg-accent",
            isActive && SIDEBAR_ROW_ACTIVE,
          )}
          style={{ paddingLeft: depth * 14 }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setExpanded((current) => ({ ...current, [workspace.id]: !current[workspace.id] }));
              }}
              className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={isExpanded ? `Collapse ${workspace.name}` : `Expand ${workspace.name}`}
            >
              {isExpanded ? (
                <ChevronDown className={SIDEBAR_ICON} aria-hidden="true" />
              ) : (
                <ChevronRight className={SIDEBAR_ICON} aria-hidden="true" />
              )}
            </button>
          ) : (
            <span className="size-6 shrink-0" aria-hidden="true" />
          )}
          <button
            type="button"
            onClick={() => selectWorkspace(workspace.id)}
            className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-sm"
          >
            <span
              className={cn(SIDEBAR_AVATAR, "size-5 text-[10px]")}
              style={{ backgroundColor: activeWorkspace?.color ?? "#f97316" }}
              aria-hidden="true"
            >
              {getInitial(workspace.name)}
            </span>
            <span className="flex-1 truncate">{workspace.name}</span>
            {isActive && (
              <Check className={cn(SIDEBAR_ICON, "text-muted-foreground")} aria-hidden="true" />
            )}
          </button>
          {canManage && depth === 0 && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  onClick={(event) => event.stopPropagation()}
                  className={SIDEBAR_MORE_BUTTON}
                  aria-label={`${workspace.name} options`}
                >
                  <MoreHorizontal className={SIDEBAR_ICON} aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-48"
                onClick={(event) => event.stopPropagation()}
              >
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() => {
                    setOpen(false);
                    setQuery("");
                    openDialog({
                      kind: "create-workspace",
                      region: selectedRegion ?? undefined,
                      parentWorkspaceId: workspace.id,
                    });
                  }}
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
                          onSelect={() => {
                            setOpen(false);
                            setQuery("");
                            void moveWorkspace(workspace, region.id);
                          }}
                        >
                          {region.name}
                        </DropdownMenuItem>
                      ))
                    )}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {hasChildren && isExpanded && (
          <ul>
            {(trimmedQuery && !workspace.name.toLowerCase().includes(trimmedQuery.toLowerCase())
              ? filterChildren(workspace.children, trimmedQuery)
              : workspace.children
            ).map((child) => renderRow(child, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="flex items-center gap-1" ref={rootRef}>
      <div className="relative min-w-0 flex-1">
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-label="Current workspace"
          aria-expanded={open}
          className={cn(SIDEBAR_TRIGGER, open && "bg-accent")}
        >
          {activeNode && (
            <span
              className={SIDEBAR_AVATAR}
              style={{ backgroundColor: activeWorkspace?.color ?? "#f97316" }}
              aria-hidden="true"
            >
              {activeParent ? getInitial(activeParent.name) : getInitial(activeNode.name)}
            </span>
          )}
          <span
            className={cn(
              "flex-1 truncate text-left",
              activeNode ? "font-medium" : "font-normal text-muted-foreground",
            )}
          >
            {triggerLabel}
          </span>
          <ChevronDown className={cn(SIDEBAR_ICON, "text-muted-foreground")} aria-hidden="true" />
        </button>

        {open && (
          <div className="absolute left-0 top-full z-[200] mt-1 w-[15rem] max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover text-foreground shadow-lg">
            <div className="p-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  autoFocus
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search workspaces"
                  aria-label="Search workspaces"
                  className="h-9 w-full rounded-md border border-border bg-background pl-8 pr-2 text-sm outline-none transition-colors focus:ring-1 focus:ring-ring"
                />
              </div>
            </div>
            <div className="mx-2 h-px bg-border" />
            <div className="max-h-80 overflow-y-auto p-1">
              {visibleRoots.length === 0 ? (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  {trimmedQuery ? "No workspaces match." : "No workspaces in this Region yet."}
                </div>
              ) : (
                <ul>{visibleRoots.map(({ workspace }) => renderRow(workspace, 0))}</ul>
              )}
            </div>
          </div>
        )}
      </div>
      {selectedRegion && selectedRegion.workspaces.length === 0 ? (
        <button
          type="button"
          onClick={() =>
            openDialog({
              kind: "create-workspace",
              region: selectedRegion,
              parentWorkspaceId: null,
            })
          }
          aria-label="Create workspace"
          className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className={SIDEBAR_ICON} aria-hidden="true" />
        </button>
      ) : (
        <AddNewMenu />
      )}
    </div>
  );
}
