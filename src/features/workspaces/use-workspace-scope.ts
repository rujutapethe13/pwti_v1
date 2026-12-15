"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import type { AccessibleWorkspaceOption } from "@/components/shared/workspace-scope-select";
import { useUser } from "@/lib/user-context";
import { useWorkspace } from "@/lib/workspace-context";

const STORAGE_KEY = "pwti_workspace_scope_v1";

export function useWorkspaceScope() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user, loading: userLoading } = useUser();
  const { activeWorkspaceId } = useWorkspace();
  const [workspaces, setWorkspaces] = useState<AccessibleWorkspaceOption[]>([]);
  const [scopeId, setScopeId] = useState("all");
  const [loading, setLoading] = useState(true);
  const [invalidScope, setInvalidScope] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const queryString = searchParams.toString();
  const userStorageKey = `${STORAGE_KEY}:${user?.id ?? "guest"}`;

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/workspaces/accessible", { cache: "no-store" });
        const payload = (await response.json()) as AccessibleWorkspaceOption[] | { error?: string };
        if (!response.ok || !Array.isArray(payload)) {
          throw new Error(!Array.isArray(payload) ? payload.error : "Failed to load workspaces.");
        }
        if (!cancelled) {
          setWorkspaces(payload.map((workspace) => ({
            ...workspace,
            isCurrent: workspace.id === activeWorkspaceId,
          })));
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Workspace scope list failed:", error);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (loading || userLoading || initialized) return;
    const params = new URLSearchParams(queryString);
    const urlValue = params.get("workspace");
    let savedValue = "all";
    try {
      savedValue = window.localStorage.getItem(userStorageKey) ?? "all";
    } catch {
      savedValue = "all";
    }
    const requested = urlValue ?? savedValue;
    const exists = requested === "all" || workspaces.some((workspace) => workspace.id === requested);
    const resolved = exists ? requested : "all";
    setInvalidScope(urlValue !== null && !exists);
    setScopeId(resolved);
    setInitialized(true);
    try {
      window.localStorage.setItem(userStorageKey, resolved);
    } catch {
      // URL remains the source of truth when browser storage is unavailable.
    }
    if (urlValue !== resolved) {
      params.set("workspace", resolved);
      router.replace(`${pathname}?${params.toString()}`);
    }
  }, [initialized, loading, pathname, queryString, router, userLoading, userStorageKey, workspaces]);

  useEffect(() => {
    if (!initialized) return;
    const urlValue = new URLSearchParams(queryString).get("workspace");
    if (urlValue === null) return;
    const exists = urlValue === "all" || workspaces.some((workspace) => workspace.id === urlValue);
    const resolved = exists ? urlValue : "all";
    setInvalidScope(!exists);
    setScopeId(resolved);
    if (!exists) {
      const params = new URLSearchParams(queryString);
      params.set("workspace", "all");
      router.replace(`${pathname}?${params.toString()}`);
    }
    try {
      window.localStorage.setItem(userStorageKey, resolved);
    } catch {
      // Keep navigation working even when storage is disabled.
    }
  }, [initialized, pathname, queryString, router, userStorageKey, workspaces]);

  const setWorkspaceScope = useCallback((nextId: string) => {
    const permitted = nextId === "all" || workspaces.some((workspace) => workspace.id === nextId);
    if (!permitted) return;
    setScopeId(nextId);
    setInvalidScope(false);
    try {
      window.localStorage.setItem(userStorageKey, nextId);
    } catch {
      // The URL still persists the selection for this view.
    }
    const params = new URLSearchParams(queryString);
    params.set("workspace", nextId);
    router.push(`${pathname}?${params.toString()}`);
  }, [pathname, queryString, router, userStorageKey, workspaces]);

  const scopeQuery = useMemo(() => `workspace=${encodeURIComponent(scopeId)}`, [scopeId]);

  return {
    scopeId,
    workspaces,
    loading,
    initialized,
    invalidScope,
    scopeQuery,
    setWorkspaceScope,
  };
}
