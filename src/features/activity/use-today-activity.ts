"use client";

import useSWR, { mutate as globalMutate } from "swr";
import { useCallback, useEffect, useRef, useState } from "react";

import type {
  ActivityColumnDiagnostic,
  ActivityDateColumn,
  TodayActivityResponse,
} from "./today-types";

const BUSINESS_TIME_ZONE = "Asia/Kolkata";
const REQUEST_TIMEOUT_MS = 20_000;

function millisecondsUntilBusinessMidnight(): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "";
  const nextMidnightUtc = Date.UTC(
    Number(part("year")),
    Number(part("month")) - 1,
    Number(part("day")) + 1,
  );
  return Math.max(1000, nextMidnightUtc - 5.5 * 60 * 60 * 1000 - Date.now());
}

function fetcher<T>(url: string, label: string): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const startedAt = Date.now();
  return fetch(url, { cache: "no-store", signal: controller.signal })
    .then(async (res) => {
      clearTimeout(timeoutId);
      const duration = Date.now() - startedAt;
      let payload: unknown;
      try {
        payload = await res.json();
      } catch {
        throw new Error(`${label} returned an invalid response`);
      }
      if (!res.ok) {
        const message = (payload as { error?: string } | null)?.error || "Request failed";
        throw new Error(`${label} failed (${res.status}): ${message}`);
      }
      if (label === "today") {
        // eslint-disable-next-line no-console
        console.log(
          `[activity/today] ${res.status} in ${duration}ms for ${url}`,
          payload,
        );
      }
      return payload as T;
    })
    .catch((err) => {
      clearTimeout(timeoutId);
      const duration = Date.now() - startedAt;
      if (err.name === "AbortError") {
        console.error(`[activity/today] ${label} timed out after ${REQUEST_TIMEOUT_MS}ms: ${url}`);
      } else {
        console.error(`[activity/today] ${label} failed after ${duration}ms: ${url}`, err);
      }
      throw err;
    });
}

function getColumnsKey(workspaceId: string, rescanToken: number) {
  const params = new URLSearchParams({ workspace: workspaceId });
  if (rescanToken > 0) params.set("rescan", String(rescanToken));
  return `/api/activity/columns?${params.toString()}`;
}

function getTodayKey(workspaceId: string, columnIds: string[] | null) {
  const params = new URLSearchParams();
  params.set("workspace", workspaceId);
  if (columnIds !== null && columnIds.length > 0) {
    params.set("columns", columnIds.join(","));
  }
  return `/api/activity/today?${params.toString()}`;
}

function getWorkspacesKey() {
  return "/api/workspaces/accessible";
}

interface AccessibleWorkspaceOption {
  id: string;
  name: string;
  initial: string;
  isCurrent: boolean;
}

interface WorkspacesResponse {
  workspaces: AccessibleWorkspaceOption[];
}

interface ColumnsResponse {
  columns: ActivityDateColumn[];
  diagnostics: ActivityColumnDiagnostic;
}

export function useTodayActivity(selectedColumnIds: string[] | null, workspaceId: string) {
  const [debouncedColumnIds, setDebouncedColumnIds] = useState<string[] | null>(selectedColumnIds);
  const [rescanToken, setRescanToken] = useState(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data: workspacesData, error: workspacesError } = useSWR<WorkspacesResponse>(
    getWorkspacesKey(),
    fetcher,
    { revalidateOnFocus: false, dedupingInterval: 60_000 },
  );

  const columnsKey = workspaceId ? getColumnsKey(workspaceId, rescanToken) : null;
  const { data: columnsData, error: columnsError, isLoading: columnsLoading } = useSWR<ColumnsResponse>(
    columnsKey ?? "",
    columnsKey ? (() => fetcher<ColumnsResponse>(columnsKey, "columns")) : null,
    { revalidateOnFocus: false, dedupingInterval: 300_000 },
  );

  const todayKey = debouncedColumnIds !== null ? getTodayKey(workspaceId, debouncedColumnIds) : null;
  const { data: todayData, error: todayError, isLoading: todayLoading } = useSWR<TodayActivityResponse>(
    todayKey ?? "",
    todayKey ? (() => fetcher<TodayActivityResponse>(todayKey, "today")) : (() => Promise.resolve(null as unknown as TodayActivityResponse)),
    {
      revalidateOnFocus: true,
      dedupingInterval: 30_000,
      fallbackData: undefined,
    },
  );

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedColumnIds(selectedColumnIds);
    }, 150);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [selectedColumnIds]);

  const retry = useCallback(async () => {
    await Promise.all([
      columnsKey ? globalMutate(columnsKey, undefined, { revalidate: true }) : Promise.resolve(),
      todayKey ? globalMutate(todayKey, undefined, { revalidate: true }) : Promise.resolve(),
      globalMutate(getWorkspacesKey(), undefined, { revalidate: true }),
    ]);
  }, [columnsKey, todayKey]);
  const rescanColumns = useCallback(() => {
    setRescanToken(Date.now());
  }, []);

  const prevDataRef = useRef<TodayActivityResponse | null>(null);
  if (todayData) prevDataRef.current = todayData;
  // Keep the last received values on screen while a refetch (chip toggle,
  // workspace change, auto-refresh) is in flight: no skeleton flash.
  const displayData = todayKey ? (todayData ?? prevDataRef.current) : null;

  // `isLoading` is true only while a request is in flight and no data has
  // ever been received for the current query. Once any data has arrived,
  // refetches keep the previous values on screen instead of skeletons.
  const loading = todayLoading && !todayData && prevDataRef.current === null;
  const error = todayError?.message || columnsError?.message || workspacesError?.message || null;
  const columns = columnsData?.columns ?? todayData?.dateColumns ?? [];
  const columnDiagnostics = columnsData?.diagnostics ?? {
    boardCount: 0,
    workspaceCount: 0,
    workspaceIds: [],
    typesSeen: [],
  };

  // Defensive normalization: the server must always send a complete shape,
  // but the client never trusts it before rendering.
  const data = displayData
    ? {
        ...displayData,
        jobs: displayData.jobs ?? [],
        totals: {
          ...displayData.totals,
          jobs: displayData.totals?.jobs ?? 0,
          workspaces: displayData.totals?.workspaces ?? 0,
          boards: displayData.totals?.boards ?? 0,
          clients: displayData.totals?.clients ?? 0,
        },
        byWorkspace: displayData.byWorkspace ?? [],
        byBoard: displayData.byBoard ?? [],
        byClient: displayData.byClient ?? [],
        busiestClient: displayData.busiestClient ?? null,
      }
    : null;

  const workspaces: AccessibleWorkspaceOption[] = (workspacesData?.workspaces ?? []).map((ws) => ({
    ...ws,
    initial: ws.name.trim().charAt(0).toUpperCase() || "?",
    isCurrent: ws.id === workspaceId,
  }));

  useEffect(() => {
    const onFocus = () => void retry();
    window.addEventListener("focus", onFocus);
    const refreshTimer = window.setInterval(() => void retry(), 60_000);
    let midnightTimer: number;
    const scheduleMidnightRefresh = () => {
      midnightTimer = window.setTimeout(() => {
        void retry();
        scheduleMidnightRefresh();
      }, millisecondsUntilBusinessMidnight());
    };
    scheduleMidnightRefresh();
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(refreshTimer);
      window.clearTimeout(midnightTimer);
    };
  }, [retry]);

  return {
    data,
    loading,
    error,
    retry,
    rescanColumns,
    columns,
    columnsLoading,
    columnDiagnostics,
    workspaces,
  };
}
