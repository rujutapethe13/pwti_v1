"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useRegionTree, type RegionTreeState } from "./use-region-tree";

const RegionTreeContext = createContext<RegionTreeState | null>(null);

/**
 * Owns the single Region tree subscription for the shell so the sidebar and
 * the main-area gate read the same state and the same active Region.
 */
export function RegionTreeProvider({ children }: { children: ReactNode }) {
  const tree = useRegionTree();
  return <RegionTreeContext.Provider value={tree}>{children}</RegionTreeContext.Provider>;
}

export function useRegionTreeContext(): RegionTreeState {
  const ctx = useContext(RegionTreeContext);
  if (!ctx) throw new Error("useRegionTreeContext must be used within RegionTreeProvider");
  return ctx;
}
