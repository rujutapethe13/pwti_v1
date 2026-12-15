"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface AccessibleWorkspaceOption {
  id: string;
  name: string;
  initial: string;
  isCurrent: boolean;
}

interface WorkspaceScopeSelectProps {
  value: string;
  workspaces: AccessibleWorkspaceOption[];
  loading?: boolean;
  className?: string;
  onChange: (workspaceId: string) => void;
}

export function WorkspaceScopeSelect({
  value,
  workspaces,
  loading = false,
  className,
  onChange,
}: WorkspaceScopeSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selected = workspaces.find((workspace) => workspace.id === value);
  const searchable = workspaces.length > 8;
  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return query
      ? workspaces.filter((workspace) => workspace.name.toLocaleLowerCase().includes(query))
      : workspaces;
  }, [search, workspaces]);

  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label="Filter by workspace"
          aria-expanded={open}
          disabled={loading}
          className={cn("w-full justify-between gap-2 sm:w-64", className)}
        >
          <span className="flex min-w-0 items-center gap-2">
            {selected ? (
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                {selected.initial}
              </span>
            ) : null}
            <span className="truncate">{selected?.name ?? "All workspaces"}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(20rem,calc(100vw-2rem))] p-2">
        {searchable ? (
          <Input
            autoFocus
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search workspaces"
            aria-label="Search workspaces"
            className="mb-2 h-9"
          />
        ) : null}
        <div role="listbox" aria-label="Workspace scope" className="max-h-72 overflow-y-auto">
          <ScopeOption
            label="All workspaces"
            selected={value === "all"}
            onClick={() => {
              onChange("all");
              setOpen(false);
            }}
          />
          {filtered.map((workspace) => (
            <ScopeOption
              key={workspace.id}
              label={workspace.name}
              initial={workspace.initial}
              selected={value === workspace.id}
              isCurrent={workspace.isCurrent}
              onClick={() => {
                onChange(workspace.id);
                setOpen(false);
              }}
            />
          ))}
          {searchable && filtered.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">No workspaces found.</p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ScopeOption({
  label,
  initial,
  selected,
  isCurrent,
  onClick,
}: {
  label: string;
  initial?: string;
  selected: boolean;
  isCurrent?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
        selected && "bg-accent",
      )}
    >
      {initial ? (
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
          {initial}
        </span>
      ) : <span className="size-6 shrink-0" />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {isCurrent ? <span className="text-xs text-muted-foreground">Current</span> : null}
      {selected ? <Check className="size-4 text-primary" aria-hidden="true" /> : null}
    </button>
  );
}
