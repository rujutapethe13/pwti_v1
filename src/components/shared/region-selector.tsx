"use client";

import {
  Archive,
  Check,
  ChevronDown,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { RegionTreeState } from "@/features/regions/use-region-tree";
import type { RegionTreeNode } from "@/features/regions/region-actions";
import {
  SIDEBAR_ACTION_BUTTON,
  SIDEBAR_AVATAR,
  SIDEBAR_ICON,
  SIDEBAR_MORE_BUTTON,
  SIDEBAR_TRIGGER,
} from "./sidebar-tokens";

/** Single accent colour for Region avatars, so they read differently from workspaces. */
const REGION_ACCENT = "#0d9488";

function getInitial(name: string) {
  return name.charAt(0).toUpperCase();
}

interface RegionSelectorProps {
  tree: RegionTreeState;
}

/**
 * Region switcher: letter avatar + name + chevron, same geometry as the
 * Workspace switcher. The "+" button on the right creates a new Region, and
 * Rename / Archive / Delete live in the "..." menu on each region row.
 */
export function RegionSelector({ tree }: RegionSelectorProps) {
  const { regions, selectedRegion, switchRegion, openDialog } = tree;
  const canCreateRegion = selectedRegion ? selectedRegion.canCreateRegion : true;
  const canManageSelected = Boolean(selectedRegion?.canManage);

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Current Region" className={SIDEBAR_TRIGGER}>
            <span
              className={SIDEBAR_AVATAR}
              style={{ backgroundColor: REGION_ACCENT }}
              aria-hidden="true"
            >
              {selectedRegion ? getInitial(selectedRegion.name) : "?"}
            </span>
            <span className="flex-1 truncate text-left font-medium">
              {selectedRegion?.name ?? "No Region"}
            </span>
            <ChevronDown className={cn(SIDEBAR_ICON, "text-muted-foreground")} aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={4} className="w-64 p-1">
          <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">My Regions</div>
          {regions.length === 0 && (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">No Regions yet</div>
          )}
          {regions.map((region) => {
            const isCurrent = region.id === selectedRegion?.id;
            return (
              <div
                key={region.id}
                className="group flex items-center gap-1 rounded-md pr-1 transition-colors hover:bg-accent"
              >
                <button
                  type="button"
                  onClick={() => switchRegion(region.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm"
                >
                  <span
                    className={cn(SIDEBAR_AVATAR, "size-5 text-[10px]")}
                    style={{ backgroundColor: REGION_ACCENT }}
                    aria-hidden="true"
                  >
                    {getInitial(region.name)}
                  </span>
                  <span className="flex-1 truncate">{region.name}</span>
                  {isCurrent && (
                    <Check className={cn(SIDEBAR_ICON, "text-muted-foreground")} aria-hidden="true" />
                  )}
                </button>
                {region.canManage && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={`${region.name} options`}
                        className={SIDEBAR_MORE_BUTTON}
                      >
                        <MoreHorizontal className={SIDEBAR_ICON} aria-hidden="true" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      <DropdownMenuItem
                        className="gap-2"
                        onSelect={() => openDialog({ kind: "rename-region", region })}
                      >
                        <Pencil className={SIDEBAR_ICON} aria-hidden="true" /> Rename
                      </DropdownMenuItem>
                      {region.id !== "region-default" && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="gap-2"
                            onSelect={() => openDialog({ kind: "archive-region", region })}
                          >
                            <Archive className={SIDEBAR_ICON} aria-hidden="true" /> Archive
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="gap-2 text-destructive focus:text-destructive"
                            onSelect={() => openDialog({ kind: "delete-region", region })}
                          >
                            <Trash2 className={SIDEBAR_ICON} aria-hidden="true" /> Delete
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            );
          })}
          {(canManageSelected && selectedRegion?.status === "active") || canCreateRegion ? (
            <>
              <DropdownMenuSeparator />
              {canManageSelected && selectedRegion?.status === "active" && (
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() =>
                    openDialog({
                      kind: "create-workspace",
                      region: selectedRegion,
                      parentWorkspaceId: null,
                    })
                  }
                >
                  <FolderPlus className={SIDEBAR_ICON} aria-hidden="true" /> Add workspace
                </DropdownMenuItem>
              )}
              {canCreateRegion && (
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() => openDialog({ kind: "create-region" })}
                >
                  <Plus className={SIDEBAR_ICON} aria-hidden="true" /> Create Region
                </DropdownMenuItem>
              )}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      {canCreateRegion && (
        <button
          type="button"
          onClick={() => openDialog({ kind: "create-region" })}
          aria-label="Create Region"
          className={SIDEBAR_ACTION_BUTTON}
        >
          <Plus className={SIDEBAR_ICON} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
