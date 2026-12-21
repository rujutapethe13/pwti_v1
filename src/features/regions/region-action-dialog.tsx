"use client";

import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import type { RegionDialogRequest } from "./use-region-tree";

export interface RegionActionDialogProps {
  request: RegionDialogRequest | null;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}

interface DialogCopy {
  title: string;
  description?: string;
  confirmLabel: string;
  destructive?: boolean;
  placeholder?: string;
  initialValue?: string;
}

function getCopy(request: RegionDialogRequest): DialogCopy {
  const regionName = request.region?.name ?? "Region";
  switch (request.kind) {
    case "create-region":
      return { title: "Create new Region", confirmLabel: "Create", placeholder: "Region name" };
    case "rename-region":
      return {
        title: "Rename Region",
        confirmLabel: "Save",
        placeholder: "Region name",
        initialValue: regionName,
      };
    case "create-workspace":
      return request.parentWorkspaceId
        ? {
            title: "Create new sub-workspace",
            confirmLabel: "Create",
            placeholder: "Sub-workspace name",
          }
        : {
            title: "Create new workspace",
            confirmLabel: "Create",
            placeholder: "Workspace name",
          };
    case "archive-region":
      return {
        title: `Archive "${regionName}"?`,
        description:
          "Archived Regions are hidden from the Region selector. Nothing is deleted and you can restore it later.",
        confirmLabel: "Archive",
      };
    case "delete-region":
      return {
        title: `Delete "${regionName}"?`,
        description:
          "Only empty Regions can be deleted. This permanently removes the Region and cannot be undone.",
        confirmLabel: "Delete",
        destructive: true,
      };
    case "bulk-move":
      return {
        title: `Move ${request.count ?? 1} workspace(s) to "${request.targetRegionName}"?`,
        description:
          "Sub-workspaces move with their parent workspace. Boards, items, members and links travel with the workspace.",
        confirmLabel: "Move",
      };
  }
}

/**
 * Single modal used for every Region action — create, rename, archive, delete
 * — plus the workspace create / bulk move flows. Styled to match the
 * "Create new workspace" dialog so the sidebar has one dialog language.
 */
export function RegionActionDialog({
  request,
  busy = false,
  onCancel,
  onConfirm,
}: RegionActionDialogProps) {
  const initialValue = (req: RegionDialogRequest | null) =>
    req?.kind === "rename-region" ? req.region?.name ?? "" : "";
  const [value, setValue] = useState(initialValue(request));

  useEffect(() => {
    setValue(initialValue(request));
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [request, onCancel]);

  if (!request) return null;

  const copy = getCopy(request);
  const needsInput = Boolean(copy.placeholder);
  const isDisabled = busy || (needsInput && !value.trim());

  const submit = () => {
    if (isDisabled) return;
    onConfirm(needsInput ? value.trim() : "");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-sm rounded-lg border border-border bg-white dark:bg-popover text-foreground p-4 shadow-[0_4px_20px_rgba(0,0,0,0.15)]">
        <h3 className="text-sm font-semibold">{copy.title}</h3>
        {copy.description && (
          <p className="mt-1 text-xs text-muted-foreground">{copy.description}</p>
        )}
        {needsInput && (
          <input
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit();
            }}
            placeholder={copy.placeholder}
            className="mt-2 w-full rounded-md border border-border px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring"
          />
        )}
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-md px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={isDisabled}
            className={cn(
              "rounded-md px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-50",
              copy.destructive
                ? "bg-destructive hover:bg-destructive/90"
                : "bg-primary hover:bg-primary/90",
            )}
          >
            {busy ? "Working…" : copy.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
