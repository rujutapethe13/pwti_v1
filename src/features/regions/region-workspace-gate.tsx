"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { FolderPlus, Plus } from "lucide-react";

import { useRegionTreeContext } from "./region-tree-context";

/**
 * Guards the main area when the selected Region has no workspaces: nothing
 * from the previous Region may stay on screen, and the user is invited to
 * create the first workspace of this Region instead.
 */
export function RegionWorkspaceGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const tree = useRegionTreeContext();
  const {
    selectedRegion,
    activeRegionId,
    activeWorkspaceInRegion,
    loadedRegionId,
    regionLoading,
    openDialog,
  } = tree;

  if (pathname === "/client-search") return <>{children}</>;

  if (loadedRegionId !== activeRegionId || (!selectedRegion && regionLoading)) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        Loading Region…
      </div>
    );
  }

  if (!selectedRegion) return <>{children}</>;

  if (selectedRegion.workspaces.length === 0 && regionLoading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        Loading workspace…
      </div>
    );
  }

  if (selectedRegion.workspaces.length > 0) {
    if (activeWorkspaceInRegion) return <>{children}</>;
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        Loading workspace…
      </div>
    );
  }

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-muted">
        <FolderPlus className="size-6 text-muted-foreground" aria-hidden="true" />
      </span>
      <h2 className="text-lg font-semibold">No workspaces in {selectedRegion.name} yet</h2>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        Create a workspace to start adding boards and content to this Region.
      </p>
      <button
        type="button"
        onClick={() =>
          openDialog({
            kind: "create-workspace",
            region: selectedRegion,
            parentWorkspaceId: null,
          })
        }
        className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
      >
        <Plus className="size-4" aria-hidden="true" />
        Create workspace
      </button>
    </div>
  );
}
