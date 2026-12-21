"use client";

import "@/features/boards/engine/view-engine/views";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ViewEngine } from "@/features/boards/engine/view-engine/view-engine";
import { ImportWizard } from "@/features/boards/engine/components/import-wizard";
import { BoardLayout } from "@/components/shared/board-layout";
import { registerAllCellRenderers } from "@/features/boards/engine";
import { BoardSettingsDialog } from "@/components/shared/board-settings-dialog";
import { toast } from "sonner";
import { setPrimaryColumn, isTextCompatibleColumn, getPrimaryColumn, repairPrimaryColumn } from "@/features/boards/engine/lib/primary-column";
import type { DemoBoardPageData } from "@/features/boards/engine/demo-data";
import type { ColumnDefinition, BoardRecord, ColumnValue, BoardView, Group, EntityStatus, ColumnTypeKey, CellChangeMetadata } from "@/features/boards/engine/types";
import { buildInitialCellValues } from "@/features/boards/engine/lib/record-defaults";
import { upsertBoard, upsertBoardColumns, upsertBoardRecords, upsertBoardCellValues, deleteBoardColumns, loadBoardColumns, updateCell, bulkUpdateCells, bulkUpdateRecordTitles, bulkDeleteRecords, bulkUpdateRecords, bulkCreateRecords, archiveRecord, deleteColumn, renameColumn, duplicateColumn, changeColumnType, hideColumns, updateBoardTitleColumnLabel, createGroup, renameGroup, reorderGroups, deleteGroup, updateGroupColor, updateGroupStatusOptions, moveGroup, duplicateGroup, collapseGroup, updateGroupTitleColumnLabel, updateGroupColumnMode, createRecord, saveItemName, createView, updateViewSettings, deleteView, updateColumnLabels } from "@/features/boards/engine/actions";
import { isProtectedImportColumn } from "@/features/boards/engine/lib/import-export";
import { resolveTitleColumnLabel } from "@/features/boards/engine/lib/title-column";
import { applyColumnUpdates, buildColumnSettings, mergeColumns, sanitizeLabels } from "@/features/boards/engine/lib/option-lookup";
import { runStatusLabelMigration } from "@/features/boards/engine/lib/status-label-migration";
import type { AddGroupPayload } from "@/features/boards/engine/types";
import type { DropdownOption } from "@/features/boards/engine/types";
import { refreshClient360Snapshot } from "@/features/client-360/actions/snapshot-actions";
import { MirrorDataProvider } from "@/features/boards/engine/connected-data/mirror-data-context";
import { MirrorSettingsModal } from "@/features/boards/engine/components/mirror-settings-modal";
import { ColumnAccessModal, type ColumnVisibilityConfig } from "@/features/boards/engine/components/column-access-modal";
import { useScopeAccess } from "@/lib/members-client";
import { useUser } from "@/lib/user-context";
import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { executeBoardCellAutomations, runAllActiveBoardAutomations } from "@/features/automations/board-automation-executor";
import { focusBoardRecord } from "@/features/boards/engine/record-deep-link";

interface EngineBoardPageProps {
  data: DemoBoardPageData;
}

function cellValuesArrayToMap(cellValues: Array<[string, ColumnValue]>): Map<string, ColumnValue> {
  return new Map(cellValues);
}

function cellValuesMapToArray(cellValues: Map<string, ColumnValue>): Array<[string, ColumnValue]> {
  return Array.from(cellValues.entries());
}

/**
 * Strip every reference to a deleted column id out of a view's settings.
 * (See original notes: walks the settings object recursively.)
 */
function clearColumnRefsFromViewSettings(
  settings: BoardView["settings"],
  columnId: string,
): BoardView["settings"] {
  const record = { ...settings } as Record<string, unknown>;
  return clearColumnRefsFromRecord(record, columnId) as BoardView["settings"];
}

/**
 * A brand-new row is rendered with a temporary `pending-<uuid>` id while its
 * `createRecord` server call is in flight. Writes against that id cannot reach
 * the database, so callers buffer edits and replay them once the real id lands.
 */
function isTemporaryRecordId(recordId: string): boolean {
  return recordId.startsWith("pending-");
}

function pendingKey(itemId: string): string {
  return `pending:${itemId}`;
}
function writePending(itemId: string, name: string): void {
  try {
    window.localStorage.setItem(pendingKey(itemId), name);
  } catch {
    /* localStorage unavailable — draft lives only in optimistic state */
  }
}
function clearPending(itemId: string): void {
  try {
    window.localStorage.removeItem(pendingKey(itemId));
  } catch {
    /* ignore */
  }
}

function clearColumnRefsFromRecord(
  record: Record<string, unknown>,
  columnId: string,
): Record<string, unknown> {
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (value === columnId) {
      delete record[key];
    } else if (Array.isArray(value)) {
      record[key] = value.filter((item) => item !== columnId);
    } else if (value && typeof value === "object") {
      record[key] = clearColumnRefsFromRecord(
        value as Record<string, unknown>,
        columnId,
      );
    }
  }
  return record;
}

export function EngineBoardPage({ data }: EngineBoardPageProps) {
  useEffect(() => {
    registerAllCellRenderers();
  }, []);
  const { board, description, columns: initialColumns, records: initialRecords, cellValues: initialCellValues, cellMetadata: initialCellMetadata, views, groups: initialGroups } = data;

  const [columns, setColumns] = useState<ColumnDefinition[]>(repairPrimaryColumn(initialColumns));
  const [records, setRecords] = useState<BoardRecord[]>(initialRecords);
  const [cellValues, setCellValues] = useState<Map<string, ColumnValue>>(cellValuesArrayToMap(initialCellValues));
  const [cellMetadata, setCellMetadata] = useState<Map<string, CellChangeMetadata>>(new Map(initialCellMetadata ?? []));
  const [boardViews, setBoardViews] = useState<BoardView[]>(views);
  const [activeViewId, setActiveViewId] = useState<string>(views[0]?.id ?? "");
  const [backupRenderedViewId, setBackupRenderedViewId] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importWizardOpen, setImportWizardOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [pasteProgress, setPasteProgress] = useState<{ active: boolean; total: number } | null>(null);
   const [bulkDeleteLoading, setBulkDeleteLoading] = useState(false);
   const [bulkArchiveLoading, setBulkArchiveLoading] = useState(false);
   const [deletingColumnId, setDeletingColumnId] = useState<string | null>(null);
   const [mirrorColumnId, setMirrorColumnId] = useState<string | null>(null);
  const { members, access, isOwner } = useScopeAccess("board", board.workspaceId ?? null, board.id);
  const { members: workspaceMembers, loading: workspaceMembersLoading } = useScopeAccess("workspace", board.workspaceId ?? null);
  const { user } = useUser();
  const [accessModalColumn, setAccessModalColumn] = useState<ColumnDefinition | null>(null);
  const [previewAsUserId, setPreviewAsUserId] = useState<string | null>(null);
  const [deepLinkItems, setDeepLinkItems] = useState<string[]>([]);
  const [deepLinkIndex, setDeepLinkIndex] = useState(0);

  // Groups live in state so a newly created group appears immediately — the
  // server props are only the initial snapshot.
  const [groups, setGroups] = useState<Group[]>(initialGroups);
  const missingDeepLinkToastRef = useRef<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const itemId = params.get("item");
    if (params.get("highlight") !== "1" || !itemId) {
      setDeepLinkItems([]);
      return;
    }
    const listedItems = (params.get("items") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const items = listedItems.includes(itemId) ? listedItems : [itemId, ...listedItems];
    setDeepLinkItems(items);
    setDeepLinkIndex(items.indexOf(itemId));
    missingDeepLinkToastRef.current = null;
    const tableView = boardViews.find((view) => view.type === "table");
    if (tableView) setActiveViewId(tableView.id);
  }, [board.id]);

  useEffect(() => {
    const itemId = deepLinkItems[deepLinkIndex];
    if (!itemId) return;
    window.dispatchEvent(new CustomEvent("powerweave:highlight-board-record", { detail: itemId }));
    let attempts = 0;
    let animationTimer: number | undefined;
    const interval = window.setInterval(() => {
      const elements = focusBoardRecord(itemId);
      if (elements.length > 0) {
        window.clearInterval(interval);
        animationTimer = window.setTimeout(() => {
          elements.forEach((element) => element.classList.remove("board-record-highlight"));
        }, 3000);
        return;
      }
      attempts++;
      if (attempts >= 50) {
        window.clearInterval(interval);
        if (missingDeepLinkToastRef.current !== itemId) {
          missingDeepLinkToastRef.current = itemId;
          toast.error("That job is no longer on this board.");
        }
      }
    }, 100);
    return () => {
      window.clearInterval(interval);
      if (animationTimer) window.clearTimeout(animationTimer);
    };
  }, [board.id, deepLinkItems, deepLinkIndex]);

  const navigateDeepLinkItem = useCallback((nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= deepLinkItems.length) return;
    const params = new URLSearchParams(window.location.search);
    params.set("item", deepLinkItems[nextIndex]);
    params.set("highlight", "1");
    params.set("items", deepLinkItems.join(","));
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
    setDeepLinkIndex(nextIndex);
  }, [deepLinkItems]);

  // Re-sync local state when server data changes (Back/Forward navigation, reload)
  useEffect(() => {
    setColumns(repairPrimaryColumn(initialColumns));
    setRecords(initialRecords);
    setCellValues(cellValuesArrayToMap(initialCellValues));
    setCellMetadata(new Map(initialCellMetadata ?? []));
    setBoardViews(views);
    setActiveViewId(views[0]?.id ?? "");
    setGroups(initialGroups);
    setTitleColumnLabel(resolveTitleColumnLabel(board.titleColumnLabel));
  }, [board.id]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("backupCapture") !== "1") return;
    const requestedViewId = params.get("backupView");
    if (requestedViewId && boardViews.some((view) => view.id === requestedViewId)) {
      setActiveViewId(requestedViewId);
    }
  }, [board.id, boardViews]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("backupCapture") !== "1" || !activeViewId) return;
    setBackupRenderedViewId("");
    let secondFrame = 0;
    const frame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => setBackupRenderedViewId(activeViewId));
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [activeViewId]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (
      params.get("backupCapture") !== "1"
      || !activeViewId
      || backupRenderedViewId !== activeViewId
    ) return;
    const viewType = boardViews.find((view) => view.id === activeViewId)?.type ?? "";
    window.parent.postMessage({
      type: "powerweave:backup-view-ready",
      boardId: board.id,
      viewId: activeViewId,
      viewType,
    }, window.location.origin);
  }, [activeViewId, backupRenderedViewId, board.id, boardViews]);

  // The pinned title column header label. Stored on the board itself, never
  // derived from `columns[0]`.
  const [titleColumnLabel, setTitleColumnLabel] = useState<string>(
    resolveTitleColumnLabel(board.titleColumnLabel),
  );

  const columnMapRef = useRef(new Map(columns.map((c) => [c.id, c])));
  const recordMapRef = useRef(new Map(records.map((r) => [r.id, r])));
  // Keeps the latest columns available to async column creation so an upsert
  // never writes a stale subset (e.g. multi-column paste).
  const columnsRef = useRef(columns);
  // Guards the import cleanup so it runs exactly once per import, even if the
  // component re-renders or StrictMode double-invokes effects while the
  // import is in flight. Reset when the wizard closes.
  const importCleanupDoneRef = useRef(false);

  // Drafts for in-flight item-name saves, persisted to localStorage so a
  // refresh or board switch can never lose a typed Client / Company name. The
  // draft is cleared only after saveItemName confirms.
  const pendingCellRef = useRef(new Map<string, Map<string, ColumnValue>>());
  // Last title the SERVER confirmed for each record. The only thing the
  // "nothing changed" check compares against.
  const lastSavedTitleRef = useRef(new Map<string, string>());
  // Late-bound references so handleCellChange / handleBulkCellChange (defined
  // earlier) can route primary-column edits to the title save functions that
  // are defined further down.
  const saveNameRef = useRef<((boardId: string, itemId: string, name: string) => Promise<boolean>) | null>(null);
  const bulkTitleRef = useRef<((updates: Array<{ recordId: string; title: string }>) => Promise<void>) | null>(null);

  // On board load, re-send any draft left in localStorage from a previous
  // session (refresh / board switch) so a pending name save is never lost.
  // The value is shown meanwhile, then cleared once the server confirms.
  useEffect(() => {
    const pending: Array<{ itemId: string; name: string }> = [];
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith("pending:")) {
          const name = window.localStorage.getItem(key);
          if (name) {
            pending.push({ itemId: key.slice("pending:".length), name });
          }
        }
      }
    } catch {
      /* ignore */
    }
    if (pending.length === 0) return;
    void (async () => {
      for (const p of pending) {
        const record = records.find((r) => r.id === p.itemId);
        if (!record) continue;
        // Show the draft meanwhile.
        setRecords((prev) =>
          prev.map((r) => (r.id === p.itemId ? { ...r, title: p.name } : r)),
        );
        try {
          const response = await saveItemName({ boardId: board.id, itemId: p.itemId, newName: p.name });
          if (!response.error && response.data) {
            clearPending(p.itemId);
            lastSavedTitleRef.current.set(p.itemId, response.data.title);
          }
        } catch {
          /* leave the draft in localStorage; it will be retried next load */
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.id]);

  useEffect(() => {
    columnMapRef.current = new Map(columns.map((c) => [c.id, c]));
  }, [columns]);

  useEffect(() => {
    columnsRef.current = columns;
  }, [columns]);

  useEffect(() => {
    recordMapRef.current = new Map(records.map((r) => [r.id, r]));
  }, [records]);

  // One-time Status label migration. The repair itself runs once per app load
  // (see the root layout); the board page only folds the repaired columns
  // into its store so the open board shows the migrated labels immediately.
  useEffect(() => {
    let cancelled = false;
    void runStatusLabelMigration().then((repaired) => {
      if (cancelled || !repaired || repaired.length === 0) return;
      setColumns((prev) => applyColumnUpdates(prev, repaired));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleMoveToGroup = useCallback(
    async (recordIds: string[], targetGroupId: string) => {
      const prevRecords = records.filter((r) => recordIds.includes(r.id));
      setRecords((prev) =>
        prev.map((r) => (recordIds.includes(r.id) ? { ...r, groupId: targetGroupId } : r)),
      );
      try {
        const response = await bulkUpdateRecords(recordIds, {}, targetGroupId);
        if (response.error) {
          setRecords((prev) => {
            const remaining = prev.filter((r) => !recordIds.includes(r.id));
            return [...remaining, ...prevRecords];
          });
          toast.error(response.error);
        } else {
          toast.success(`${recordIds.length} record${recordIds.length !== 1 ? "s" : ""} moved.`);
        }
      } catch {
        setRecords((prev) => {
          const remaining = prev.filter((r) => !recordIds.includes(r.id));
          return [...remaining, ...prevRecords];
        });
        toast.error("Failed to move records.");
      }
    },
    [records],
  );

  const automationCtxRef = useRef({
    board,
    columns,
    groups,
    records,
    cellValues,
    handleMoveToGroup,
  });
  automationCtxRef.current = {
    board,
    columns,
    groups,
    records,
    cellValues,
    handleMoveToGroup,
  };

  const handleCellChange = useCallback(
    async ({ recordId, columnId, value }: { recordId: string; columnId: string; value: ColumnValue }) => {
      // Every column — including the first — is stored in cell_values through
      // this one handler. No records.title special-casing.
      const key = `${recordId}:${columnId}`;
      const prevValue = cellValues.get(key) ?? null;
      const prevRecord = records.find((r) => r.id === recordId);

      // Optimistic update
      setCellValues((prev) => {
        const next = new Map(prev);
        next.set(key, value);
        return next;
      });

      // A new row that has not been persisted yet still has a temporary id.
      // Buffer the cell edit and replay it in handleNewItem once the real id
      // exists, so a fast edit on a brand-new row is never silently dropped.
      if (isTemporaryRecordId(recordId)) {
        const forRecord = pendingCellRef.current.get(recordId) ?? new Map<string, ColumnValue>();
        forRecord.set(columnId, value);
        pendingCellRef.current.set(recordId, forRecord);
        return;
      }

      setRecords((prev) =>
        prev.map((r) => (r.id === recordId ? { ...r, updatedAt: new Date().toISOString() } : r)),
      );

      try {
        const response = await updateCell(
          board.organizationId,
          board.workspaceId,
          board.id,
          recordId,
          columnId,
          value,
        );
        if (response.error) {
          // Rollback on server error
          setCellValues((prev) => {
            const next = new Map(prev);
            if (prevValue === null) next.delete(key);
            else next.set(key, prevValue);
            return next;
          });
          setRecords((prev) =>
            prev.map((r) =>
              r.id === recordId && prevRecord ? { ...r, updatedAt: prevRecord.updatedAt } : r,
            ),
          );
          toast.error(response.error);
        } else {
          // Execute any active board automations matching this cell edit
          const ctx = automationCtxRef.current;
          const updatedCellMap = new Map(ctx.cellValues);
          updatedCellMap.set(key, value);
          void executeBoardCellAutomations(recordId, columnId, value, prevValue, {
            board: ctx.board,
            columns: ctx.columns,
            groups: ctx.groups,
            records: ctx.records,
            cellValues: updatedCellMap,
            setCellValues,
            setRecords,
            updateCellFn: updateCell,
            moveRecordToGroupFn: (recId, grpId) => ctx.handleMoveToGroup([recId], grpId),
          });
        }
      } catch {
        // Rollback on thrown error
        setCellValues((prev) => {
          const next = new Map(prev);
          if (prevValue === null) next.delete(key);
          else next.set(key, prevValue);
          return next;
        });
        setRecords((prev) =>
          prev.map((r) =>
            r.id === recordId && prevRecord ? { ...r, updatedAt: prevRecord.updatedAt } : r,
          ),
        );
        toast.error("Failed to save cell value.");
      }
    },
    [board, cellValues, columns, records],
  );

  /** Batched cell update for paste: one optimistic state update, one server write. */
  const handleBulkCellChange = useCallback(
    async (allUpdates: Array<{ recordId: string; columnId: string; value: ColumnValue }>) => {
      if (!allUpdates.length) return;

      // Determine title column per record (primary or fallback text column in that record's row)
      const titleUpdates: Array<{ recordId: string; title: string }> = [];
      const updates = allUpdates.filter((u) => {
        const record = records.find((r) => r.id === u.recordId);
        const group = record ? groups.find((g) => g.id === record.groupId) : undefined;
        const isCustomGroup = group?.columnMode === "custom";
        const rowColumns = isCustomGroup
          ? columns.filter((c) => c.groupId === group!.id && !c.hidden)
          : columns.filter((c) => !c.groupId && !c.hidden);
        const primaryId = getPrimaryColumn(columnsRef.current, { groupId: record?.groupId ?? null })?.id;
        const fallbackId = !primaryId
          ? rowColumns.find((c) => ["text", "long_text", "email", "phone", "url"].includes(c.type))?.id
          : undefined;
        const isTitleColumn = primaryId && u.columnId === primaryId || fallbackId && u.columnId === fallbackId;
        if (isTitleColumn) {
          titleUpdates.push({
            recordId: u.recordId,
            title: typeof u.value === "string" ? u.value : String(u.value ?? ""),
          });
          return false;
        }
        return true;
      });
      if (titleUpdates.length > 0) {
        void bulkTitleRef.current?.(titleUpdates);
      }
      if (!updates.length) return;

      setPasteProgress({ active: true, total: updates.length });

      const prevCellValues = new Map(cellValues);
      const prevRecords = records.map((r) => ({ ...r }));
      const touchedRecordIds = new Set<string>();

      setCellValues((prev) => {
        const next = new Map(prev);
        for (const { recordId, columnId, value } of updates) {
          next.set(`${recordId}:${columnId}`, value);
          touchedRecordIds.add(recordId);
        }
        return next;
      });
      setRecords((prev) =>
        prev.map((r) => (touchedRecordIds.has(r.id) ? { ...r, updatedAt: new Date().toISOString() } : r)),
      );

      try {
        const response = await bulkUpdateCells(board.organizationId, board.workspaceId, board.id, updates);
        if (response.error) {
          setCellValues(prevCellValues);
          setRecords(prevRecords);
          setPasteProgress(null);
          toast.error(response.error);
        } else {
          setPasteProgress(null);
          const ctx = automationCtxRef.current;
          for (const { recordId, columnId, value } of updates) {
            const key = `${recordId}:${columnId}`;
            const prevValue = prevCellValues.get(key);
            const updatedCellMap = new Map(ctx.cellValues);
            updatedCellMap.set(key, value);
            void executeBoardCellAutomations(recordId, columnId, value, prevValue, {
              board: ctx.board,
              columns: ctx.columns,
              groups: ctx.groups,
              records: ctx.records,
              cellValues: updatedCellMap,
              setCellValues,
              setRecords,
              updateCellFn: updateCell,
              moveRecordToGroupFn: (recId: string, grpId: string) => ctx.handleMoveToGroup([recId], grpId),
            });
          }
        }
      } catch {
        setCellValues(prevCellValues);
        setRecords(prevRecords);
        setPasteProgress(null);
        toast.error("Failed to save pasted cells.");
      }
    },
    [board, cellValues, records, updateCell],
  );

  /** Batched title update for paste: one optimistic state update, one server write. */
  const handleBulkRecordTitleChange = useCallback(
    async (updates: Array<{ recordId: string; title: string }>) => {
      if (!updates.length) return;
      setPasteProgress({ active: true, total: updates.length });

      const prevRecords = records.map((r) => ({ ...r }));
      const updatesById = new Map(updates.map((u) => [u.recordId, u.title]));

      setRecords((prev) =>
        prev.map((r) => {
          const title = updatesById.get(r.id);
          return title !== undefined ? { ...r, title, updatedAt: new Date().toISOString() } : r;
        }),
      );

      try {
        const response = await bulkUpdateRecordTitles(
          board.organizationId,
          board.workspaceId,
          board.id,
          updates,
        );
        if (response.error) {
          setRecords(prevRecords);
          setPasteProgress(null);
          toast.error(response.error);
        } else {
          setPasteProgress(null);
          for (const u of updates) lastSavedTitleRef.current.set(u.recordId, u.title);
        }
      } catch {
        setRecords(prevRecords);
        setPasteProgress(null);
        toast.error("Failed to save pasted titles.");
      }
    },
    [board, records],
  );
  bulkTitleRef.current = handleBulkRecordTitleChange;

   const handleBulkDelete = useCallback(
     async (recordIds: string[]) => {
       const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
       const validIds = recordIds.filter(id => uuidRegex.test(id));
       const invalidIds = recordIds.filter(id => !uuidRegex.test(id));

       if (invalidIds.length > 0) {
         // Remove records with invalid IDs from UI state (they were never in the DB)
         const invalidRecords = records.filter(r => !uuidRegex.test(r.id));
         if (invalidRecords.length > 0) {
           setRecords(prev => prev.filter(r => uuidRegex.test(r.id)));
           toast.warning(`Removed ${invalidRecords.length} invalid record(s) from the board.`);
         }
       }

       if (validIds.length === 0) {
         toast.error("No valid record IDs to delete.");
         setBulkDeleteLoading(false);
         return;
       }

       const prevRecords = records.filter((r) => validIds.includes(r.id));
       setRecords((prev) => prev.filter((r) => !validIds.includes(r.id)));
       setBulkDeleteLoading(true);
       try {
         const response = await bulkDeleteRecords(validIds);
         if (response.error) {
           setRecords((prev) => [...prev, ...prevRecords]);
           toast.error(response.error);
         } else {
           toast.success(`${validIds.length} record${validIds.length !== 1 ? "s" : ""} deleted.`);
         }
       } catch {
         setRecords((prev) => [...prev, ...prevRecords]);
         toast.error("Failed to delete records.");
       } finally {
         setBulkDeleteLoading(false);
       }
     },
     [records],
   );

  const handleBulkArchive = useCallback(
    async (recordIds: string[]) => {
      const prevRecords = records.filter((r) => recordIds.includes(r.id));
      setRecords((prev) =>
        prev.map((r) =>
          recordIds.includes(r.id) ? { ...r, status: "archived" as const, archivedAt: new Date().toISOString() } : r,
        ),
      );
      setBulkArchiveLoading(true);
      try {
        // Archive records one by one (no bulk archive action yet)
        for (const recordId of recordIds) {
          const response = await archiveRecord(recordId);
          if (response.error) {
            throw new Error(response.error);
          }
        }
        toast.success(`${recordIds.length} record${recordIds.length !== 1 ? "s" : ""} archived.`);
      } catch (err) {
        setRecords((prev) => [...prev.filter((r) => !recordIds.includes(r.id)), ...prevRecords]);
        toast.error(err instanceof Error ? err.message : "Failed to archive records.");
      } finally {
        setBulkArchiveLoading(false);
      }
    },
    [records],
  );

   const handleRowDelete = useCallback(
     async (recordId: string) => {
       const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
       if (!uuidRegex.test(recordId)) {
         // Remove the record from UI state if it's invalid
         const prevRecord = records.find((r) => r.id === recordId);
         if (prevRecord) {
           setRecords(prev => prev.filter(r => r.id !== recordId));
           toast.warning("Removed invalid record from the board.");
         }
         toast.error("Invalid record ID.");
         return;
       }

       const prevRecord = records.find((r) => r.id === recordId);
       setRecords((prev) => prev.filter((r) => r.id !== recordId));
       try {
         const response = await bulkDeleteRecords([recordId]);
         if (response.error) {
           if (prevRecord) setRecords((prev) => [...prev, prevRecord]);
           toast.error(response.error);
         } else {
           toast.success("Record deleted.");
         }
       } catch {
         if (prevRecord) setRecords((prev) => [...prev, prevRecord]);
         toast.error("Failed to delete record.");
       }
     },
     [records],
   );

  const handleRowDuplicate = useCallback(
    async (recordId: string) => {
      const record = records.find((r) => r.id === recordId);
      if (!record) return;
      try {
        const response = await fetch("/api/boards/records/duplicate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recordId }),
        });
        const data = await response.json();
        if (data.error) {
          toast.error(data.error);
        } else if (data.data) {
          const newRecord = data.data;
          setRecords((prev) => [...prev, newRecord]);
          // Copy cell values
          const newCellValues: Array<[string, ColumnValue]> = [];
          for (const [key, value] of cellValues.entries()) {
            if (key.startsWith(`${recordId}:`)) {
              const columnId = key.split(":")[1];
              newCellValues.push([`${newRecord.id}:${columnId}`, value]);
            }
          }
          if (newCellValues.length > 0) {
            await upsertBoardCellValues(board.id, board.organizationId, board.workspaceId, newCellValues);
            setCellValues((prev) => {
              const next = new Map(prev);
              newCellValues.forEach(([k, v]) => next.set(k, v));
              return next;
            });
          }
          toast.success("Record duplicated.");
        }
      } catch {
        toast.error("Failed to duplicate record.");
      }
    },
    [board, cellValues, columns, records],
  );

    const handleMoveToStatus = useCallback(
    async (recordIds: string[], statusName: string) => {
      const prevRecords = records.filter((r) => recordIds.includes(r.id));
      setRecords((prev) =>
        prev.map((r) => (recordIds.includes(r.id) ? { ...r, status: statusName as EntityStatus } : r)),
      );
      try {
        const response = await bulkUpdateRecords(recordIds, { status: statusName });
        if (response.error) {
          setRecords((prev) => {
            const remaining = prev.filter((r) => !recordIds.includes(r.id));
            return [...remaining, ...prevRecords];
          });
          toast.error(response.error);
        } else {
          toast.success(`${recordIds.length} record${recordIds.length !== 1 ? "s" : ""} updated.`);
        }
      } catch {
        setRecords((prev) => {
          const remaining = prev.filter((r) => !recordIds.includes(r.id));
          return [...remaining, ...prevRecords];
        });
        toast.error("Failed to update records.");
      }
    },
    [records],
  );

const handleColumnAdd = useCallback(async (type: string, afterColumnId?: string, settings?: Record<string, unknown>): Promise<string | undefined> => {
     const s = settings ?? {};
     const newColumn: ColumnDefinition = {
       id: crypto.randomUUID(),
       boardId: board.id,
       key: `col_${Date.now()}`,
       label: String(s.label ?? `New ${type}`),
       type: type as ColumnDefinition["type"],
       required: Boolean(s.required ?? false),
       hidden: Boolean(s.hidden ?? false),
       frozen: Boolean(s.frozen ?? false),
       defaultValue: (s.defaultValue ?? null) as ColumnDefinition["defaultValue"],
       // A new Status column starts with the four standard labels, so the
       // picker shows them right away and the cells can be filled in.
       settings: buildColumnSettings(type, s),
       permissions: (s.permissions as ColumnDefinition["permissions"]) ?? { view: ["owner", "editor", "commenter", "viewer"], edit: ["owner", "editor"], configure: ["owner"] },
       validation: (s.validation as ColumnDefinition["validation"]) ?? [],
       version: 1,
       order: columnsRef.current.length,
       createdAt: new Date().toISOString(),
       updatedAt: new Date().toISOString(),
     };
     setColumns((prev) => [...prev, newColumn]);
     if (type === "mirror") setMirrorColumnId(newColumn.id);
     try {
       await upsertBoardColumns(board.id, board.organizationId, board.workspaceId, [...columnsRef.current, newColumn]);
     } catch (err) {
       toast.error("Failed to create column");
       console.error(err);
     }
     return newColumn.id;
   }, [board, buildColumnSettings]);

  const handleConfigureMirror = useCallback((column: ColumnDefinition) => {
    setMirrorColumnId(column.id);
  }, []);

  /**
   * Persist a column's label list.
   *
   * The list is written to the LIVE column in the store first (so every
   * surface re-renders with the new labels) and to the database right after.
   * On failure the store is rolled back and the caller is told so the Edit
   * Labels panel can stay open.
   */
  const handleColumnUpdateLabels = useCallback(
    async (columnId: string, labels: DropdownOption[]): Promise<boolean> => {
      const target = columns.find((c) => c.id === columnId);
      if (!target) {
        toast.error("This column no longer exists.");
        return false;
      }

      const sanitized = sanitizeLabels(labels);
      if (sanitized.length === 0) {
        toast.error("A column needs at least one label.");
        return false;
      }

      const previousColumn = target;
      const updatedAt = new Date().toISOString();
      setColumns((prev) =>
        prev.map((c) => {
          if (c.id !== columnId) return c;
          const settings = { ...c.settings };
          if (c.type === "status") {
            settings.labels = sanitized;
            settings.options = sanitized;
          } else {
            settings.options = sanitized;
          }
          return { ...c, settings, updatedAt };
        }),
      );

      try {
        const response = await updateColumnLabels(columnId, sanitized);
        if (response.error || !response.data) {
          setColumns((prev) => prev.map((c) => (c.id === columnId ? previousColumn : c)));
          toast.error(response.error ?? "Failed to save labels.");
          return false;
        }
        // Adopt the server's authoritative column so the store and the
        // database cannot drift apart.
        setColumns((prev) => prev.map((c) => (c.id === columnId ? response.data! : c)));
        toast.success("Labels updated.");
        return true;
      } catch (err) {
        setColumns((prev) => prev.map((c) => (c.id === columnId ? previousColumn : c)));
        toast.error(err instanceof Error ? err.message : "Failed to save labels.");
        return false;
      }
    },
    [columns],
  );

  const handleColumnDelete = useCallback(async (columnIds: string | string[]) => {
    const ids = Array.isArray(columnIds) ? columnIds : [columnIds];
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (ids.some((id) => !uuidRegex.test(id))) {
      toast.error("Invalid column ID");
      return;
    }

    const targets = columns.filter((c) => ids.includes(c.id));
    if (targets.length === 0) return;

    setDeletingColumnId(ids.length === 1 ? ids[0] : "bulk");
    const prevColumns = columns;
    const prevCellValues = cellValues;
    const prevBoardViews = boardViews;

    setColumns((prev) => prev.filter((c) => !ids.includes(c.id)));
    setCellValues((prev) => {
      const next = new Map(prev);
      for (const key of next.keys()) {
        if (ids.some((id) => key.endsWith(`:${id}`))) next.delete(key);
      }
      return next;
    });

    setBoardViews((prevViews) =>
      prevViews.map((view) => {
        if (!ids.some((id) => view.visibleColumnIds?.includes(id) ||
            Boolean(view.columnWidths?.[id]) ||
            (view.filters || []).some((f) => f.columnId === id) ||
            (view.sorting || []).some((s) => s.columnId === id) ||
            (view.grouping || []).some((g) => g.columnId === id))) {
          return view;
        }
        const nextFilters = (view.filters || []).filter((f) => !ids.includes(f.columnId));
        const nextSorting = (view.sorting || []).filter((s) => !ids.includes(s.columnId));
        const nextGrouping = (view.grouping || []).filter((g) => !ids.includes(g.columnId));
        const nextVisibleColumnIds = (view.visibleColumnIds || []).filter((id) => !ids.includes(id));
        const nextColumnWidths = { ...(view.columnWidths || {}) };
        for (const id of ids) delete nextColumnWidths[id];
        let nextSettings = view.settings ?? ({} as BoardView["settings"]);
        for (const id of ids) nextSettings = clearColumnRefsFromViewSettings(nextSettings, id);
        return {
          ...view,
          filters: nextFilters,
          sorting: nextSorting,
          grouping: nextGrouping,
          visibleColumnIds: nextVisibleColumnIds,
          columnWidths: nextColumnWidths,
          settings: nextSettings,
          updatedAt: new Date().toISOString(),
        };
      }),
    );

    try {
      const response = ids.length === 1
        ? await deleteColumn(ids[0])
        : await deleteBoardColumns(board.id, ids);
      if (response.error) {
        setColumns(prevColumns);
        setCellValues(prevCellValues);
        setBoardViews(prevBoardViews);
        toast.error(response.error);
      } else {
        toast.success(`Deleted ${targets.length} columns`);
        toast.info("Undo is unavailable because deleted column data is permanently removed.");
      }
    } catch (err) {
      setColumns(prevColumns);
      setCellValues(prevCellValues);
      setBoardViews(prevBoardViews);
      const message = err instanceof Error ? err.message : "Failed to delete column";
      toast.error(message);
    } finally {
      setDeletingColumnId(null);
    }
  }, [columns, cellValues, boardViews, board.id]);

  const handleColumnRename = useCallback(async (columnId: string, label: string) => {
    setColumns((prev) => prev.map((c) => (c.id === columnId ? { ...c, label, updatedAt: new Date().toISOString() } : c)));
    try {
      await renameColumn(columnId, label);
      toast.success(`Column renamed to "${label}".`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to rename column";
      toast.error(message);
    }
  }, []);

  const handleColumnDuplicate = useCallback(async (columnId: string) => {
    try {
      const response = await duplicateColumn(columnId);
      if (response.error) {
        toast.error(response.error);
      } else if (response.data) {
        setColumns((prev) => [...prev, response.data!]);
        toast.success(`Column duplicated.`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to duplicate column";
      toast.error(message);
    }
  }, []);

  const handleColumnDuplicateWithValues = useCallback(async (columnId: string) => {
    try {
      const response = await duplicateColumn(columnId);
      if (response.error) {
        toast.error(response.error);
      } else if (response.data) {
        setColumns((prev) => [...prev, response.data!]);
        toast.success(`Column and values duplicated.`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to duplicate column";
      toast.error(message);
    }
  }, []);

  const handleColumnToggleHidden = useCallback(async (columnId: string) => {
    setColumns((prev) =>
      prev.map((c) => (c.id === columnId ? { ...c, hidden: !c.hidden, updatedAt: new Date().toISOString() } : c)),
    );
    try {
      // Toggle the hidden flag. If the column isn't found locally (e.g. it was
      // just removed), default to un-hiding it so the toggle is a no-op rather
      // than a hard error.
      const currentHidden = columns.find((c) => c.id === columnId)?.hidden ?? false;
      await hideColumns([columnId], !currentHidden);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update column";
      toast.error(message);
    }
  }, [columns]);

  const handleColumnToggleFrozen = useCallback(async (columnId: string) => {
    const current = columns.find((c) => c.id === columnId);
    if (!current) return;
    setColumns((prev) =>
      prev.map((c) => (c.id === columnId ? { ...c, frozen: !c.frozen, pinned: !c.frozen, updatedAt: new Date().toISOString() } : c)),
    );
    try {
      await upsertBoardColumns(
        board.id,
        board.organizationId,
        board.workspaceId,
        columns.map((c) => c.id === columnId
          ? { ...c, frozen: !current.frozen, pinned: !current.frozen, updatedAt: new Date().toISOString() }
          : c),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update column";
      toast.error(message);
    }
  }, [board, columns]);

  const handleColumnChangeType = useCallback(async (columnId: string, newType: ColumnTypeKey) => {
    const previous = columns.find((column) => column.id === columnId);
    if (!previous || previous.type === newType) return;

    setColumns((current) =>
      current.map((column) =>
        column.id === columnId
          ? {
              ...column,
              type: newType,
              updatedAt: new Date().toISOString(),
            }
          : column,
      ),
    );

    try {
      const response = await changeColumnType(columnId, newType);
      if (response.error) {
        setColumns((current) =>
          current.map((column) => (column.id === columnId ? previous : column)),
        );
        toast.error(response.error);
      } else {
        toast.success("Column type changed.");
      }
    } catch (err) {
      setColumns((current) =>
        current.map((column) => (column.id === columnId ? previous : column)),
      );
      const message = err instanceof Error ? err.message : "Failed to change column type";
      toast.error(message);
    }
  }, [columns]);

  const handleColumnUpdateSettings = useCallback(async (columnId: string, patch: Partial<ColumnDefinition>) => {
    const prevColumns = columns;
    setColumns((prev) => prev.map((c) => (c.id === columnId ? { ...c, ...patch, updatedAt: new Date().toISOString() } : c)));
    try {
      await upsertBoardColumns(board.id, board.organizationId, board.workspaceId, columns.map((c) => (c.id === columnId ? { ...c, ...patch, updatedAt: new Date().toISOString() } : c)));
    } catch (err) {
      setColumns(prevColumns);
      toast.error("Failed to update column");
      console.error(err);
    }
  }, [board, columns]);

  const handleColumnSetPrimary = useCallback(async (columnId: string) => {
    const target = columns.find((column) => column.id === columnId);
    if (!target || !isTextCompatibleColumn(target)) {
      toast.error("The primary column must be text-compatible.");
      return;
    }
    const nextColumns = setPrimaryColumn(columns, columnId);
    setColumns(nextColumns);
    try {
      await upsertBoardColumns(board.id, board.organizationId, board.workspaceId, nextColumns);
      toast.success(`${target.label} is now the primary column.`);
    } catch (err) {
      setColumns(columns);
      toast.error("Failed to set the primary column");
      console.error(err);
    }
  }, [board, columns]);

  const handleColumnUpdateDescription = useCallback(async (columnId: string, description: string) => {
    handleColumnUpdateSettings(columnId, { description });
  }, [handleColumnUpdateSettings]);

  const handleColumnToggleRestrictEditing = useCallback((columnId: string) => {
    setColumns((prev) =>
      prev.map((c) => (c.id === columnId ? { ...c, restrictEditing: !c.restrictEditing, updatedAt: new Date().toISOString() } : c)),
    );
  }, []);

    const handleColumnManageAccess = useCallback((column: ColumnDefinition) => {
    setAccessModalColumn(column);
  }, []);

  const handleSaveColumnAccess = useCallback(async (columnId: string, config: ColumnVisibilityConfig) => {
    const col = columns.find((c) => c.id === columnId);
    if (!col) return;
    const patch: Partial<ColumnDefinition> = {
      settings: {
        ...col.settings,
        visibility: config,
      },
      restrictView: config.mode !== "everyone",
      updatedAt: new Date().toISOString(),
    };
    await handleColumnUpdateSettings(columnId, patch);
    const modeLabel = config.mode === "everyone" ? "Visible to everyone" : config.mode === "staff_only" ? "Internal Staff Only" : `Visible to ${config.allowedUserIds.length} selected accounts`;
    toast.success(`Access updated for "${col.label}": ${modeLabel}`);
  }, [columns, handleColumnUpdateSettings]);

  const handleColumnToggleRestrictView = useCallback((columnId: string) => {
    setColumns((prev) =>
      prev.map((c) => (c.id === columnId ? { ...c, restrictView: !c.restrictView, updatedAt: new Date().toISOString() } : c)),
    );
  }, []);

  const handleColumnToggleWrapText = useCallback((columnId: string) => {
    setColumns((prev) =>
      prev.map((c) =>
        c.id === columnId ? { ...c, wrapText: !c.wrapText, updatedAt: new Date().toISOString() } : c,
      ),
    );
  }, []);

  const handleColumnResize = useCallback((columnId: string, newWidth: number) => {
    setBoardViews((prev) =>
      prev.map((v) =>
        v.id === activeViewId
          ? { ...v, columnWidths: { ...(v.columnWidths || {}), [columnId]: newWidth } }
          : v,
      ),
    );
  }, [activeViewId]);

  const handleColumnReorder = useCallback(async (activeId: string, overId: string) => {
    const oldIndex = columns.findIndex((c) => c.id === activeId);
    const newIndex = columns.findIndex((c) => c.id === overId);
    if (oldIndex === -1 || newIndex === -1) return;
    const newColumns = Array.from(columns);
    const [moved] = newColumns.splice(oldIndex, 1);
    newColumns.splice(newIndex, 0, moved);
    newColumns.forEach((c, i) => {
      c.order = i;
      c.pinned = i === 0;
      c.updatedAt = new Date().toISOString();
    });
    setColumns(newColumns);
    try {
      await upsertBoardColumns(board.id, board.organizationId, board.workspaceId, newColumns);
    } catch (err) {
      toast.error("Failed to reorder columns");
    }
  }, [columns, board]);

  /* ── Group operations ───────────────────────────────────── */

  const handleAddGroup = useCallback(
    async (payload: AddGroupPayload) => {
      try {
        const fd = new FormData();
        fd.set("organizationId", board.organizationId);
        fd.set("workspaceId", board.workspaceId);
        fd.set("boardId", board.id);
        fd.set("name", payload.title);
        if (payload.color) fd.set("color", payload.color);
        if (payload.mode === "copy" && payload.sourceGroupId) {
          fd.set("columnMode", "custom");
          fd.set("copyFromGroupId", payload.sourceGroupId);
        } else if (payload.mode === "custom") {
          fd.set("columnMode", "custom");
          fd.set(
            "columns",
            JSON.stringify(
              (payload.columns ?? []).map((c) => ({
                key: c.name.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
                label: c.name,
                type: c.type,
              })),
            ),
          );
        } else {
          fd.set("columnMode", "shared");
        }
        fd.set("titleColumnLabel", titleColumnLabel);

        const response = await createGroup(fd);
        if (response.error || !response.data) {
          toast.error(response.error ?? "Failed to create group.");
          return;
        }
        setGroups((prev) => [...prev, response.data!]);
        toast.success(`Group "${payload.title}" created.`);
        return response.data.id;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to create group.";
        toast.error(message);
      }
    },
    [board, titleColumnLabel],
  );

  const handleRenameGroup = useCallback(async (groupId: string, name: string) => {
    const previous = groups.find((g) => g.id === groupId);
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, name } : g)),
    );
    try {
      const response = await renameGroup(groupId, name);
      if (response.error) {
        if (previous) {
          setGroups((prev) =>
            prev.map((g) => (g.id === groupId ? previous : g)),
          );
        }
        toast.error(response.error);
      }
    } catch (err) {
      if (previous) {
        setGroups((prev) => prev.map((g) => (g.id === groupId ? previous : g)));
      }
      toast.error("Failed to rename group.");
    }
  }, [groups]);

  const handleDeleteGroup = useCallback(async (groupId: string) => {
    const previous = groups;
    setGroups((prev) => prev.filter((g) => g.id !== groupId));
    try {
      const response = await deleteGroup(groupId);
      if (response.error) {
        setGroups(previous);
        toast.error(response.error);
      }
    } catch (err) {
      setGroups(previous);
      toast.error("Failed to delete group.");
    }
  }, [groups]);

  const handleUpdateGroupColor = useCallback(async (groupId: string, color: string | null) => {
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, color: color ?? undefined } : g)),
    );
    try {
      await updateGroupColor(groupId, color);
    } catch {
      toast.error("Failed to update group color.");
    }
  }, []);

  const handleUpdateGroupStatusOptions = useCallback(
    async (groupId: string, statusOptions: Array<{ id: string; label: string; color?: string }>) => {
      setGroups((prev) =>
        prev.map((g) => (g.id === groupId ? { ...g, statusOptions } : g)),
      );
      try {
        await updateGroupStatusOptions(groupId, statusOptions);
      } catch {
        toast.error("Failed to update status options.");
      }
    },
    [],
  );

  const handleMoveGroupToBoard = useCallback(async (groupId: string, targetBoardId: string) => {
    try {
      const response = await moveGroup(groupId, targetBoardId);
      if (response.error) {
        toast.error(response.error);
        return;
      }
      setGroups((prev) => prev.filter((g) => g.id !== groupId));
      toast.success("Group moved.");
    } catch {
      toast.error("Failed to move group.");
    }
  }, []);

  const handleMoveGroupToTop = useCallback(async (groupId: string) => {
    const ordered = [...groups].sort((a, b) => {
      if (a.id === groupId) return -1;
      if (b.id === groupId) return 1;
      return a.order - b.order;
    });
    setGroups(ordered);
    try {
      const response = await reorderGroups(
        board.id,
        ordered.map((g, index) => ({ id: g.id, order: index })),
      );
      if (response.error) toast.error(response.error);
    } catch {
      toast.error("Failed to move group.");
    }
  }, [groups, board.id]);

  const handleDuplicateGroup = useCallback(async (groupId: string) => {
    try {
      const response = await duplicateGroup(groupId);
      if (response.error || !response.data) {
        toast.error(response.error ?? "Failed to duplicate group.");
        return;
      }
      setGroups((prev) => [...prev, response.data!]);
      toast.success("Group duplicated.");
    } catch {
      toast.error("Failed to duplicate group.");
    }
  }, []);

  const handleToggleGroupCollapse = useCallback(async (groupId: string, collapsed: boolean) => {
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, collapsed } : g)),
    );
    try {
      await collapseGroup(groupId, collapsed);
    } catch {
      toast.error("Failed to update group.");
    }
  }, []);

  const handleUpdateGroupTitleColumnLabel = useCallback(
    async (groupId: string, label: string) => {
      setGroups((prev) =>
        prev.map((g) => (g.id === groupId ? { ...g, titleColumnLabel: label } : g)),
      );

      try {
        await updateGroupTitleColumnLabel(groupId, label);
      } catch {
        toast.error("Failed to rename the title column.");
      }
    },
    [],
  );

  const handleUpdateGroupColumnMode = useCallback(
    async (groupId: string, mode: "inherit" | "custom", copyBoardColumns = true) => {
      const response = await updateGroupColumnMode(groupId, mode, copyBoardColumns);
      if (response.error) toast.error(response.error);
      else window.location.reload();
    },
    [],
  );

  const handleTitleColumnRename = useCallback(
    async (label: string) => {
      const trimmed = label.trim();
      if (!trimmed) return;
      const previous = titleColumnLabel;
      setTitleColumnLabel(trimmed);
      try {
        const response = await updateBoardTitleColumnLabel(board.id, trimmed);
        if (response.error) {
          setTitleColumnLabel(previous);
          toast.error(response.error);
          return;
        }
        toast.success("Column label updated.");
      } catch (err) {
        setTitleColumnLabel(previous);
        const message = err instanceof Error ? err.message : "Failed to update label";
        toast.error(message);
      }
    },
    [board.id, titleColumnLabel],
  );

  const handleImportConfirm = useCallback(
    async (args: {
      newColumns: ColumnDefinition[];
      updatedColumns: ColumnDefinition[];
      records: Array<{ title: string; cellValues: Record<string, ColumnValue> }>;
      skippedRows: Array<{ rowIndex: number; reason: string; rawRow: Record<string, ColumnValue> }>;
      columnsToDelete: string[];
      targetGroupId: string | null;
      keepUnmappedColumns: boolean;
      titleColumnLabel: string | null;
      renameTitleColumn: boolean;
      newGroupName?: string;
      columnPlan: {
        finalColumns: ColumnDefinition[];
        columnsToDelete: ColumnDefinition[];
      };
    }) => {
setImporting(true);
      try {
        // The final column set comes from the explicit column plan built in
        // the wizard BEFORE any backend writes. It is ordered to match the
        // source file's left-to-right layout, it contains each imported column
        // exactly once (mapped defaults keep their id/type/settings, unmapped
        // defaults are excluded), and the unmapped defaults are listed in
        // `columnsToDelete` as live ColumnDefinition objects with real backend
        // ids. Persisting this list (not a concat of updated+new) is what makes
        // the order survive a page refresh.
        const finalColumns = args.columnPlan.finalColumns;
        const columnsToDelete = args.columnPlan.columnsToDelete;

        // The import may target a brand new group. Create it first so the
        // records can be attached to it, and so the group carries the title
        // column label the import chose.
        let targetGroupId = args.targetGroupId;
        if (args.newGroupName) {
          const fd = new FormData();
          fd.set("organizationId", board.organizationId);
          fd.set("workspaceId", board.workspaceId);
          fd.set("boardId", board.id);
          fd.set("name", args.newGroupName);
          fd.set("columnMode", "shared");
          if (args.titleColumnLabel) {
            fd.set("titleColumnLabel", args.titleColumnLabel);
          }
          const created = await createGroup(fd);
          if (created.error || !created.data) {
            throw new Error(created.error ?? "Failed to create the target group.");
          }
          setGroups((prev) => [...prev, created.data!]);
          targetGroupId = created.data.id;
        }

        const newRecords: BoardRecord[] = args.records.map((r, idx) => ({
          id: crypto.randomUUID(),
          organizationId: board.organizationId,
          workspaceId: board.workspaceId,
          boardId: board.id,
          groupId: targetGroupId,
          title: r.title,
          status: "active" as const,
          version: 1,
          archivedAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));

        const newCellValues: Array<[string, ColumnValue]> = [];
        args.records.forEach((r, recordIdx) => {
          const recordId = newRecords[recordIdx].id;
          Object.entries(r.cellValues).forEach(([colId, value]) => {
            if (value !== null && value !== undefined && value !== "") {
              newCellValues.push([`${recordId}:${colId}`, value]);
            }
          });
        });

        // (a) Create the new columns and (c) set the final order for ALL
        // remaining columns in one pass. Each column's `order` is assigned
        // 0..n-1 following the file order from the column plan, so the order
        // is persisted in the backend (columns.sort_order) and survives a
        // page refresh. Inserting columns one-by-one is what caused the
        // random placement before.
        const primaryColumnId = getPrimaryColumn(columns)?.id;
        const orderedFinalColumns = finalColumns.map((col, index) => ({
          ...col,
          ...(args.titleColumnLabel && args.renameTitleColumn && col.id === primaryColumnId
            ? { label: args.titleColumnLabel }
            : {}),
          order: index,
          updatedAt: new Date().toISOString(),
        }));
        await upsertBoardColumns(board.id, board.organizationId, board.workspaceId, orderedFinalColumns);

        if (newRecords.length > 0) {
          const RECORD_BATCH = 200;
          for (let i = 0; i < newRecords.length; i += RECORD_BATCH) {
            await upsertBoardRecords(board.id, board.organizationId, board.workspaceId, newRecords.slice(i, i + RECORD_BATCH));
          }
        }

        if (newCellValues.length > 0) {
          const CELL_BATCH = 1000;
          for (let i = 0; i < newCellValues.length; i += CELL_BATCH) {
            await upsertBoardCellValues(board.id, board.organizationId, board.workspaceId, newCellValues.slice(i, i + CELL_BATCH));
          }
        }

        // (d) Delete the unmapped default columns. Runs ONCE, after the import
        // has succeeded. Only the unmapped default columns are removed; mapped
        // default columns stay and hold the imported data. If the import had
        // failed above, this block is never reached and nothing is deleted.
         setRecords((prev) => [...prev, ...newRecords]);
        setCellValues((prev) => {
          const next = new Map(prev);
          newCellValues.forEach(([key, value]) => next.set(key, value));
          return next;
        });

        // (f) Persist the title column label chosen in the wizard. The label
        // lives on the board (the pinned header is board-wide) and on the
        // target group (so exports and per-group views agree). When the user
        // declined the rename prompt the wizard sends `null` and nothing is
        // changed.
        if (args.titleColumnLabel && args.renameTitleColumn) {
          setTitleColumnLabel(args.titleColumnLabel);
          try {
            await updateBoardTitleColumnLabel(board.id, args.titleColumnLabel);
          } catch (err) {
            console.warn("[EngineBoardPage] failed to update title column label:", err);
          }
          if (targetGroupId && !args.newGroupName) {
            setGroups((prev) =>
              prev.map((g) =>
                g.id === targetGroupId
                  ? { ...g, titleColumnLabel: args.titleColumnLabel! }
                  : g,
              ),
            );
            try {
              await updateGroupTitleColumnLabel(targetGroupId, args.titleColumnLabel);
            } catch (err) {
              console.warn("[EngineBoardPage] failed to update group title column label:", err);
            }
          }
        }

        // Update the active view to include all remaining columns and set the column order (via visibleColumnIds)
        // Use the post-cleanup remaining ids so removed columns stay out of the view.
        setBoardViews((prevViews) => {
          const activeView = prevViews.find((v) => v.id === activeViewId);
          if (!activeView) return prevViews;

          const remainingColumns = finalColumns.filter((c) => !columnsToDelete.some((d) => d.id === c.id));
          const newVisibleColumnIds = remainingColumns.map((c) => c.id);
          // Set the visible column ids to the remaining column ids (all columns visible, in the order of finalColumns)
          const updatedView = {
            ...activeView,
            visibleColumnIds: newVisibleColumnIds,
            updatedAt: new Date().toISOString(),
          };

          return prevViews.map((v) => (v.id === activeViewId ? updatedView : v));
        });

        setImportWizardOpen(false);
        // Snapshot refresh can scan the whole database and must not keep the
        // import dialog open after the board data has already been saved.
        void refreshClient360Snapshot().then((result) => {
          if (!result.success) {
            console.warn("[EngineBoardPage] Client 360 snapshot refresh failed:", result.error);
          }
        }).catch((err) => {
          console.warn("[EngineBoardPage] Client 360 snapshot refresh failed:", err);
        });
        return { createdCount: newRecords.length, importErrors: args.skippedRows.map((s) => ({ rowIndex: s.rowIndex, reason: s.reason })) };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Import failed";
        toast.error(message);
        throw err;
      } finally {
        setImporting(false);
      }
    },
    [board, columns, activeViewId],
  );

  const handleOpenImport = useCallback(() => {
    setImportWizardOpen(true);
  }, []);

  const handleExportExcel = useCallback(async () => {
    setExporting(true);
    try {
      const { buildExportWorkbook, workbookToArrayBuffer } = await import("@/features/boards/engine/lib/import-export");
      const workbook = buildExportWorkbook({
        boardName: board.name,
        columns,
        columnOrder: columns.map((c) => c.id),
        primaryColumnLabel: titleColumnLabel,
        records: records.map((r) => ({
          record: { id: r.id, title: r.title, groupId: r.groupId ?? null },
          cellValues: Object.fromEntries(
            Array.from(cellValues.entries())
              .filter(([key]) => key.startsWith(`${r.id}:`))
              .map(([key, value]) => [key.split(":")[1], value]),
          ),
        })),
        groups,
      });
      const arrayBuffer = workbookToArrayBuffer(workbook);
      const blob = new Blob([arrayBuffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${board.name}-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Export downloaded");
    } catch (err) {
      toast.error("Export failed");
      console.error(err);
    } finally {
      setExporting(false);
    }
  }, [board, columns, records, cellValues, groups, titleColumnLabel]);

   useEffect(() => {
     const handleImportEvent = () => handleOpenImport();
     const handleExportEvent = () => handleExportExcel();
     const handleCellUpdateEvent = (e: Event) => {
       const detail = (e as CustomEvent).detail;
       if (detail && detail.recordId && detail.columnId) {
         setCellValues((prev) => {
           const next = new Map(prev);
           next.set(`${detail.recordId}:${detail.columnId}`, detail.value);
           return next;
         });
       }
     };
     window.addEventListener("board:open-import", handleImportEvent);
     window.addEventListener("board:export-excel", handleExportEvent);
     window.addEventListener("board:apply-cell-update", handleCellUpdateEvent);
      const handleRunAutomations = (e?: Event) => {
        const detail = (e as CustomEvent)?.detail;
        const ctx = automationCtxRef.current;
        void runAllActiveBoardAutomations(
          {
            board: ctx.board,
            columns: ctx.columns,
            groups: ctx.groups,
            records: ctx.records,
            cellValues: ctx.cellValues,
            setCellValues,
            setRecords,
            updateCellFn: updateCell,
            moveRecordToGroupFn: (recId, grpId) => ctx.handleMoveToGroup([recId], grpId),
          },
          detail?.ruleId ? { targetRuleId: detail.ruleId } : undefined
        );
      };
      window.addEventListener("board:run-automations", handleRunAutomations);
     return () => {
       window.removeEventListener("board:open-import", handleImportEvent);
       window.removeEventListener("board:export-excel", handleExportEvent);
       window.removeEventListener("board:apply-cell-update", handleCellUpdateEvent);
        window.removeEventListener("board:run-automations", handleRunAutomations);
     };
   }, [handleOpenImport, handleExportExcel]);

   // Auto-evaluate active automations once board items and cell values are loaded
   const hasAutoEvaluatedRef = useRef(false);
   useEffect(() => {
     if (!hasAutoEvaluatedRef.current && records.length > 0 && cellValues.size > 0) {
       hasAutoEvaluatedRef.current = true;
       const timer = setTimeout(() => {
         const ctx = automationCtxRef.current;
         void runAllActiveBoardAutomations(
           {
             board: ctx.board,
             columns: ctx.columns,
             groups: ctx.groups,
             records: ctx.records,
             cellValues: ctx.cellValues,
             setCellValues,
             setRecords,
             updateCellFn: updateCell,
             moveRecordToGroupFn: (recId, grpId) => ctx.handleMoveToGroup([recId], grpId),
           },
           { silent: true }
         );
       }, 500);
       return () => clearTimeout(timer);
     }
   }, [records.length, cellValues.size]);

  const visibleColumns = useMemo(() => {
    return columns.filter((col) => {
      const settings = (col.settings ?? {}) as Record<string, unknown>;
      const vis = settings.visibility as ColumnVisibilityConfig | undefined;

      if (!vis && !col.restrictView) return true;

      const mode = vis?.mode ?? (col.restrictView ? "staff_only" : "everyone");
      if (mode === "everyone") return true;

      // If in preview simulation mode:
      if (previewAsUserId) {
        const previewMember = members.find((m) => m.user_id === previewAsUserId);
        const isPreviewStaff = previewMember ? (previewMember.role === "owner" || previewMember.role === "edit") : false;
        if (mode === "staff_only") {
          return isPreviewStaff;
        }
        if (mode === "selected") {
          const allowedIds = new Set(vis?.allowedUserIds ?? []);
          const allowedEmails = new Set((vis?.allowedEmails ?? []).map((e) => e.toLowerCase()));
          const isAllowed = allowedIds.has(previewAsUserId) || (previewMember?.email && allowedEmails.has(previewMember.email.toLowerCase()));
          return isAllowed || previewMember?.role === "owner";
        }
      }

      // Real user logic:
      // Owners & Board Admins see all columns when not simulating
      if (isOwner || access === "owner") return true;

      // Staff (role: "edit") can see staff_only columns
      if (mode === "staff_only") {
        return access === "edit";
      }

      if (mode === "selected") {
        const currentUserId = user?.id;
        const currentUserEmail = user?.email?.toLowerCase();
        const allowedIds = new Set(vis?.allowedUserIds ?? []);
        const allowedEmails = new Set((vis?.allowedEmails ?? []).map((e) => e.toLowerCase()));
        const isAllowed = (currentUserId && allowedIds.has(currentUserId)) ||
                          (currentUserEmail && allowedEmails.has(currentUserEmail));
        return Boolean(isAllowed);
      }

      return true;
    });
  }, [columns, previewAsUserId, members, isOwner, access, user]);

   const boardData = useMemo(
    () => ({
      board,
      columns: visibleColumns,
      groups,
      records,
      cellValues,
      cellMetadata,
      totalRecords: records.length,
      filteredRecordCount: records.length,
      page: 1,
      pageSize: records.length,
      totalPages: 1,
    }),
    [board, columns, groups, records, cellValues, cellMetadata],
  );

  /**
   * Create a new board view (used by the "Create new … view" dialog).
   * The view is persisted first and only then added to local state so
   * the tab that appears always matches what is stored.
   */
  const handleCreateView = useCallback(
    async (data: { type: string; name?: string; settings?: Record<string, unknown> }) => {
      const response = await createView({
        boardId: board.id,
        organizationId: board.organizationId,
        workspaceId: board.workspaceId,
        name: data.name?.trim() || "Untitled view",
        type: data.type,
        settings: data.settings ?? {},
      });

      if (response.error || !response.data) {
        toast.error(response.error ?? "Failed to create the view.");
        return;
      }

      const created = response.data;
      setBoardViews((prev) => [...prev, created]);
      setActiveViewId(created.id);
      toast.success(`Created “${created.name}”.`);
    },
    [board],
  );

  /**
   * Persist a view change (settings, name, …). The local state is
   * updated optimistically so the view reacts immediately; a failed
   * write is reported but the optimistic value is kept so the UI does
   * not flicker back and forth.
   */
  const handleUpdateView = useCallback(
    async (viewId: string, data: Partial<BoardView>) => {
      setBoardViews((prev) =>
        prev.map((view) => (view.id === viewId ? { ...view, ...data } : view)),
      );

      if (data.settings) {
        const response = await updateViewSettings(
          viewId,
          data.settings as unknown as Record<string, unknown>,
        );
        if (response.error) toast.error(response.error);
      }
    },
    [],
  );

  const handleDeleteView = useCallback(
    async (viewId: string) => {
      const target = boardViews.find((v) => v.id === viewId);
      if (!target) return;
      // Keep at least one view
      if (boardViews.length <= 1) {
        toast.error("Cannot delete the last view.");
        return;
      }
      // Optimistic update
      setBoardViews((prev) => prev.filter((v) => v.id !== viewId));
      if (activeViewId === viewId) {
        const remaining = boardViews.filter((v) => v.id !== viewId);
        setActiveViewId(remaining[0]?.id ?? "");
      }
      const response = await deleteView(viewId);
      if (response.error) {
        // Rollback
        setBoardViews((prev) => [...prev, target]);
        toast.error(response.error ?? "Failed to delete the view.");
      } else {
        toast.success(`Deleted “${target.name}”.`);
      }
    },
    [boardViews, activeViewId],
  ); 
  /**
   * Create a row from a view
   */
  const handleRecordCreate = useCallback(
    async (payload: { title: string; cellValues: Record<string, ColumnValue>; groupId?: string | null }) => {
      const formData = new FormData();
      formData.set("organizationId", board.organizationId);
      formData.set("workspaceId", board.workspaceId);
      formData.set("boardId", board.id);
      formData.set("groupId", payload.groupId ?? "");
      formData.set("title", payload.title.trim() || "Untitled");
      formData.set("cellValues", JSON.stringify(payload.cellValues));

      const response = await createRecord(formData);
      if (response.error || !response.data) {
        toast.error(response.error ?? "Failed to create the item.");
        return undefined;
      }

      const created = response.data;
      lastSavedTitleRef.current.set(created.id, created.title);
      setRecords((prev) => [...prev, created]);
      setCellValues((prev) => {
        const next = new Map(prev);
        for (const [columnId, value] of Object.entries(payload.cellValues)) {
          next.set(`${created.id}:${columnId}`, value);
        }
        return next;
      });

      return created;
    },
    [board],
  );

  const handleNewItem = useCallback(
    async (requestedGroupId?: string | null): Promise<string | undefined> => {
      let groupId = requestedGroupId ?? groups[0]?.id ?? null;

      if (!groupId && groups.length === 0) {
        const formData = new FormData();
        formData.set("organizationId", board.organizationId);
        formData.set("workspaceId", board.workspaceId);
        formData.set("boardId", board.id);
        formData.set("name", "Main Group");
        formData.set("columnMode", "shared");
        const groupResponse = await createGroup(formData);
        if (groupResponse.error || !groupResponse.data) {
          toast.error(groupResponse.error ?? "Failed to create a default group.");
          return;
        }
        setGroups([groupResponse.data]);
        groupId = groupResponse.data.id;
      }

      const cellValues = buildInitialCellValues(columns);

      // Insert the row in the database first and use the returned (real) id.
      // handleRecordCreate adds the persisted record to state under its DB id,
      // so any later edit targets that same row. There is no temporary id.
      const created = await handleRecordCreate({ title: "Untitled", cellValues, groupId });
      if (!created) {
        return;
      }

      return created.id;
    },
    [board, columns, groups, handleRecordCreate],
  );

  /** Batched row creation for paste: one bulk write, returns created record IDs. */
  const handleBulkNewItem = useCallback(
    async (count: number, groupId?: string | null): Promise<string[]> => {
      if (count <= 0) return [];
      let resolvedGroupId = groupId ?? groups[0]?.id ?? null;
      if (!resolvedGroupId) {
        const fd = new FormData();
        fd.set("organizationId", board.organizationId);
        fd.set("workspaceId", board.workspaceId);
        fd.set("boardId", board.id);
        fd.set("name", "Main Group");
        fd.set("columnMode", "shared");
        const groupResponse = await createGroup(fd);
        if (groupResponse.error || !groupResponse.data) {
          toast.error(groupResponse.error ?? "Failed to create a default group.");
          return [];
        }
        const createdGroup = groupResponse.data!;
        setGroups((prev) => [...prev, createdGroup]);
        resolvedGroupId = createdGroup.id;
      }

      const initialCellValues = buildInitialCellValues(columns);
      const recordsInput = Array.from({ length: count }, () => ({
        title: "Untitled",
        cellValues: initialCellValues,
      }));

      const response = await bulkCreateRecords({
        organizationId: board.organizationId,
        workspaceId: board.workspaceId,
        boardId: board.id,
        groupId: resolvedGroupId,
        records: recordsInput,
      });

      if (response.error || !response.data) {
        toast.error(response.error ?? "Failed to create rows.");
        return [];
      }

      const created = response.data.createdRecords;
      setRecords((prev) => [...prev, ...created]);
      setCellValues((prev) => {
        const next = new Map(prev);
        for (const rec of created) {
          for (const [columnId, value] of Object.entries(initialCellValues)) {
            next.set(`${rec.id}:${columnId}`, value);
          }
        }
        return next;
      });
      return created.map((r) => r.id);
    },
    [board, columns, groups, bulkCreateRecords, createGroup],
  );

  /**
   * Dedicated save for the item name (the first / "Client / Company" column).
   *
   * Single source of truth is `records.title` — the exact field the board
   * loader reads. Resolves `true` on success and `false` on failure.
   */
  const saveItemNameForRecord = useCallback(
    async (boardId: string, itemId: string, newName: string): Promise<boolean> => {

      // Skip ONLY when the server has already confirmed this exact title.
      // Never compare against local state: the optimistic update would make
      // every real edit look "unchanged".
      if (lastSavedTitleRef.current.get(itemId) === newName) {
        return true;
      }

      // Persist the typed draft to localStorage before the save is in flight so
      // a refresh or board switch can never lose it. It is cleared only after
      // the server confirms. On error the typed value is kept (no revert).
      writePending(itemId, newName);

      // Optimistic update so the typed value is visible immediately.
      setRecords((prev) =>
        prev.map((r) => (r.id === itemId ? { ...r, title: newName } : r)),
      );

      let response: Awaited<ReturnType<typeof saveItemName>>;
      try {
        response = await saveItemName({ boardId, itemId, newName });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[saveItemName] threw:", message, { itemId, newName });
        toast.error(message);
        return false; // draft stays in localStorage; typed value is kept
      }

      if (response.error || !response.data) {
        const message =
          typeof response.error === "string" && response.error
            ? response.error
            : "Failed to save the name.";
        console.error("[saveItemName] save failed:", message, { itemId, newName });
        toast.error(message);
        return false; // draft stays in localStorage; typed value is kept
      }

      // Success: adopt the server's returned row and clear the pending draft.
      const saved = response.data;
      clearPending(itemId);
      lastSavedTitleRef.current.set(itemId, saved.title);
      setRecords((prev) =>
        prev.map((r) =>
          r.id === itemId
            ? { ...r, title: saved.title, updatedAt: saved.updatedAt }
            : r,
        ),
      );
      return true;
    },
    [],
  );
  saveNameRef.current = saveItemNameForRecord;

  /** Rename a row from a view (inline title editing). */
  const handleRecordTitleChange = useCallback(
    (recordId: string, title: string): Promise<boolean> =>
      saveItemNameForRecord(board.id, recordId, title),
    [board.id, saveItemNameForRecord],
  );

  return (
    <MirrorDataProvider boardId={board.id} cellValues={cellValues} columns={columns}
        records={records}>
      <>
        <BoardLayout
        boardId={board.id}
        board={board}
        description={description}
        onNewItem={() => { void handleNewItem(); }}
        onImport={handleOpenImport}
        onExport={handleExportExcel}
        importing={importing}
        exporting={exporting}
        views={boardViews}
        activeViewId={activeViewId}
        onViewChange={setActiveViewId}
        onCreateView={handleCreateView}
        onDeleteView={handleDeleteView}
        columns={columns}
      >
          {deepLinkItems.length > 0 && (
            <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm text-foreground" role="status" aria-live="polite">
              <span>Highlighted job · {deepLinkIndex + 1} of {deepLinkItems.length}</span>
              {deepLinkItems.length > 1 && (
                <span className="flex gap-2">
                  <button type="button" className="rounded border border-border px-2 py-1 disabled:opacity-40" onClick={() => navigateDeepLinkItem(deepLinkIndex - 1)} disabled={deepLinkIndex === 0}>Previous</button>
                  <button type="button" className="rounded border border-border px-2 py-1 disabled:opacity-40" onClick={() => navigateDeepLinkItem(deepLinkIndex + 1)} disabled={deepLinkIndex === deepLinkItems.length - 1}>Next</button>
                </span>
              )}
            </div>
          )}
          <div
            data-backup-capture-root
            data-backup-board-id={board.id}
            data-backup-view-id={activeViewId}
            data-backup-view-type={boardViews.find((view) => view.id === activeViewId)?.type ?? ""}
            data-backup-view-ready={
              backupRenderedViewId === activeViewId && boardViews.some((view) => view.id === activeViewId) ? "true" : "false"
            }
          >
            <ViewEngine
              boardData={boardData}
              view={boardViews.find((v) => v.id === activeViewId) ?? boardViews[0]}
              views={boardViews}
              onViewChange={setActiveViewId}
              onUpdateView={handleUpdateView}
              onCellChange={handleCellChange}
              onRecordCreate={handleRecordCreate}
              onNewItem={handleNewItem}
              onBulkNewItem={handleBulkNewItem}
              onRecordTitleChange={handleRecordTitleChange}
              onBulkCellChange={handleBulkCellChange}
              onBulkRecordTitleChange={handleBulkRecordTitleChange}
              columnOps={{
              onColumnRename: handleColumnRename,
              onColumnDuplicate: handleColumnDuplicate,
              onColumnDuplicateWithValues: handleColumnDuplicateWithValues,
              onColumnToggleHidden: handleColumnToggleHidden,
              onColumnToggleFrozen: handleColumnToggleFrozen,
              onColumnSetPrimary: handleColumnSetPrimary,
              onColumnChangeType: handleColumnChangeType,
              onColumnDelete: handleColumnDelete,
              canEditColumns: isOwner || access === "owner" || access === "edit",
              deletingColumnId,
              onColumnAdd: handleColumnAdd,
              onUpdateColumnSettings: handleColumnUpdateSettings,
              onConfigureMirror: handleConfigureMirror,
              onUpdateColumnLabels: handleColumnUpdateLabels,
              onColumnUpdateDescription: handleColumnUpdateDescription,
              onColumnToggleRestrictEditing: handleColumnToggleRestrictEditing,
              onColumnToggleRestrictView: handleColumnToggleRestrictView,
              onColumnManageAccess: handleColumnManageAccess,
              members: workspaceMembers ?? members,
              membersLoading: workspaceMembersLoading || false,
               onColumnToggleWrapText: handleColumnToggleWrapText,
               onColumnResize: handleColumnResize,
               onColumnReorder: handleColumnReorder,
               columnWidths: boardViews.find((v) => v.id === activeViewId)?.columnWidths ?? {},
              titleColumnLabel,
              onTitleColumnRename: handleTitleColumnRename,
              }}
              groupOps={{
              onAddGroup: handleAddGroup,
              onRenameGroup: handleRenameGroup,
              onDeleteGroup: handleDeleteGroup,
              onUpdateGroupColor: handleUpdateGroupColor,
              onUpdateGroupStatusOptions: handleUpdateGroupStatusOptions,
              onMoveGroupToBoard: handleMoveGroupToBoard,
              onMoveGroupToTop: handleMoveGroupToTop,
              onDuplicateGroup: handleDuplicateGroup,
              onToggleGroupCollapse: handleToggleGroupCollapse,
              onUpdateGroupTitleColumnLabel: handleUpdateGroupTitleColumnLabel,
              onUpdateGroupColumnMode: handleUpdateGroupColumnMode,
              }}
              onBulkArchive={handleBulkArchive}
              onBulkDelete={handleBulkDelete}
              onRowDelete={handleRowDelete}
              onRowDuplicate={handleRowDuplicate}
              onMoveToGroup={handleMoveToGroup}
              onMoveToStatus={handleMoveToStatus}
              bulkArchiveLoading={bulkArchiveLoading}
              bulkDeleteLoading={bulkDeleteLoading}
            />
          </div>

          {pasteProgress && (
            <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs shadow-lg">
              <span className="animate-pulse text-muted-foreground">…</span>
              <span className="text-foreground">Pasting {pasteProgress.total} cell{ pasteProgress.total === 1 ? "" : "s" }…</span>
            </div>
          )}
        </BoardLayout>

            <ColumnAccessModal
        open={accessModalColumn !== null}
        onOpenChange={(open) => !open && setAccessModalColumn(null)}
        column={accessModalColumn}
        members={members}
        onSave={handleSaveColumnAccess}
      />

      <MirrorSettingsModal
        open={mirrorColumnId !== null}
        onOpenChange={(open) => {
          if (!open) setMirrorColumnId(null);
        }}
        boardId={board.id}
        columns={columns}
        sourceConnectColumnId={
          mirrorColumnId
            ? (columns.find((c) => c.id === mirrorColumnId)?.settings?.source_connect_column_id as string | null | undefined)
            : null
        }
        initialSettings={
          mirrorColumnId
            ? (columns.find((c) => c.id === mirrorColumnId)?.settings as import("@/features/boards/engine/types").MirrorColumnSettings | undefined)
            : undefined
        }
        onCreateConnectColumn={() => {
          void handleColumnAdd("connected_board");
        }}
        onConfirm={(settings) => {
          if (!mirrorColumnId) return;
          const updatedColumns = columns.map((c) =>
            c.id === mirrorColumnId
              ? {
                  ...c,
                  settings: { ...settings },
                  updatedAt: new Date().toISOString(),
                }
              : c,
          );
          setColumns(updatedColumns);
          void upsertBoardColumns(board.id, board.organizationId, board.workspaceId, updatedColumns).catch((err) => {
            toast.error("Failed to save mirror columns");
            console.error(err);
          });
          setMirrorColumnId(null);
        }}
      />

      <BoardSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        boardId={board.id}
        workspaceId={board.workspaceId}
        boardName={board.name}
        description={description}
      />

      <ImportWizard
        open={importWizardOpen}
        onOpenChange={(open) => {
          // Reset the per-import cleanup guard when the wizard closes so a
          // later import can run its cleanup again.
          if (!open) importCleanupDoneRef.current = false;
          setImportWizardOpen(open);
        }}
        boardName={board.name}
        columns={columns}
        groups={groups}
        titleColumnLabel={titleColumnLabel}
        primaryColumnId={getPrimaryColumn(columns)?.id}
        onConfirm={handleImportConfirm}
      />
      </>
    </MirrorDataProvider>
  );
}