import "server-only";

import { createServiceClient } from "@/lib/supabase/server";
import { getUserOrganizationId } from "@/lib/organization";
import { isClientColumn, isJobTypeColumn } from "./constants";
import { getLiveJobScope } from "./live-job-scope";

const PRACTICE_BOARD_NAME = "Practice";

const CLIENT_LIST_CACHE_TTL_MS = 60_000;

const clientListCache = new Map<string, { data: ClientListResult; expiresAt: number }>();
const inflightCompute = new Map<string, Promise<ClientListResult>>();

function normalizeClientName(name: string): string {
  return name
    .trim()
    .replace(/[’']/g, "")
    .replace(/&/g, "and")
    .replace(/[^\w\s]/g, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function extractCellValueText(value: unknown, valueText: string | null): string {
  if (value !== null && value !== undefined) {
    if (typeof value === "string") return value;
    if (typeof value === "object" && value !== null) {
      const obj = value as Record<string, unknown>;
      return String(obj.label ?? obj.name ?? obj.text ?? obj.title ?? obj.value ?? "");
    }
    return String(value);
  }
  return valueText ?? "";
}

function toTitleCase(name: string): string {
  const overrides: Record<string, string> = {
    "house of kinder": "House of Kinder",
    "levi's": "Levi's",
    "nasher miles": "Nasher Miles",
    "papa don't preach": "Papa Don't Preach",
  };
  const lower = name.toLowerCase().trim();
  if (overrides[lower]) return overrides[lower];
  return name
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface ClientListEntry {
  id: string;
  canonicalName: string;
  displayName: string;
  aliases: string[];
  aliasCount: number;
  jobCount: number;
  boardCount: number;
  boards: Array<{ boardId: string; boardName: string; jobCount: number }>;
  status: "Lead" | "Active" | "At Risk" | "Churned";
  needsConfirmation: boolean;
}

export interface ClientListResult {
  clients: ClientListEntry[];
  totalClients: number;
  jobsWithoutClient: number;
  excludedValues?: Array<{ name: string; reason: string }>;
}

export function invalidateClientListCache(): void {
  clientListCache.clear();
}

async function fetchAllActiveBoards(organizationId: string): Promise<Array<{
  id: string;
  name: string;
  workspace_id: string;
  organization_id: string;
  primaryColumn: { id: string; label: string; type: string } | null;
}>> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("boards")
    .select("id, name, workspace_id, organization_id, status, archived_at")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Failed to fetch boards for client list:", error);
    throw error;
  }

  const filtered = (data ?? [])
    .map((row) => ({
      id: String(row.id),
      name: String(row.name),
      workspace_id: String(row.workspace_id),
      organization_id: String(row.organization_id),
      primaryColumn: null as { id: string; label: string; type: string } | null,
    }));

  if (filtered.length === 0) return filtered;

  const boardIds = filtered.map((b) => b.id);
  const { data: colData, error: colError } = await supabase
    .from("columns")
    .select("id, board_id, label, type, is_primary")
    .in("board_id", boardIds)
    .is("group_id", null)
    .eq("is_primary", true);

  if (colError) {
    console.error("Failed to fetch primary columns:", colError);
    return filtered;
  }

  const primaryByBoard = new Map<string, { id: string; label: string; type: string }>();
  for (const row of (colData ?? [])) {
    if (!primaryByBoard.has(String(row.board_id))) {
      primaryByBoard.set(String(row.board_id), {
        id: String(row.id),
        label: String(row.label ?? ""),
        type: String(row.type ?? "text"),
      });
    }
  }

  return filtered.map((b) => ({
    ...b,
    primaryColumn: primaryByBoard.get(b.id) ?? null,
  }));
}

async function fetchClientColumnsForBoards(
  boardIds: string[],
  primaryByBoard?: Map<string, { id: string; label: string; type: string }>,
): Promise<Map<string, string>> {
  if (boardIds.length === 0) return new Map();

  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("columns")
    .select("id, board_id, label, type, settings")
    .in("board_id", boardIds)
    .is("group_id", null)
    .order("sort_order", { ascending: true });

  if (error) {
    console.error("Failed to fetch client columns:", error);
    throw error;
  }

  const clientColByBoard = new Map<string, string>();
  const mappings = await supabase
    .from("client_360_field_mappings")
    .select("board_id, field_type, resolved_column_ref")
    .in("board_id", boardIds)
    .eq("field_type", "client");

  if (mappings.error) {
    console.warn("Failed to fetch client field mappings:", mappings.error);
  }
  for (const row of (mappings.data ?? [])) {
    if (row.resolved_column_ref) {
      clientColByBoard.set(String(row.board_id), String(row.resolved_column_ref));
    }
  }

  for (const row of (data ?? [])) {
    if (isClientColumn({ label: String(row.label), type: String(row.type), settings: row.settings as Record<string, unknown> })) {
      if (!clientColByBoard.has(String(row.board_id))) {
        clientColByBoard.set(String(row.board_id), String(row.id));
      }
    }
  }

  if (primaryByBoard) {
    for (const [boardId, primary] of primaryByBoard.entries()) {
      if (clientColByBoard.has(boardId)) continue;
      const labelLower = primary.label.toLowerCase();
      const hasClientHint = [
        "client",
        "customer",
        "account",
        "company",
        "account name",
        "client name",
        "brand",
      ].some((hint) => labelLower.includes(hint));
      if (hasClientHint) {
        clientColByBoard.set(boardId, primary.id);
      }
    }
  }

  return clientColByBoard;
}

async function fetchJobTypeValuesForBoards(
  boardIds: string[],
  primaryByBoard?: Map<string, { id: string; label: string; type: string }>,
): Promise<Set<string>> {
  if (boardIds.length === 0) return new Set();

  const supabase = await createServiceClient();
  const { data: colData, error: colError } = await supabase
    .from("columns")
    .select("id, board_id, label, type, settings")
    .in("board_id", boardIds)
    .is("group_id", null)
    .order("sort_order", { ascending: true });

  if (colError) {
    console.error("Failed to fetch job type columns:", colError);
    return new Set();
  }

  const jobTypeColByBoard = new Map<string, string>();
  for (const row of (colData ?? [])) {
    if (isJobTypeColumn({ label: String(row.label), type: String(row.type), settings: row.settings as Record<string, unknown> })) {
      if (!jobTypeColByBoard.has(String(row.board_id))) {
        jobTypeColByBoard.set(String(row.board_id), String(row.id));
      }
    }
  }

  if (jobTypeColByBoard.size === 0) return new Set();

  const { data: recordsData, error: recordsError } = await supabase
    .from("records")
    .select("id, board_id")
    .in("board_id", boardIds)
    .eq("status", "active")
    .is("archived_at", null);

  if (recordsError) {
    console.error("Failed to fetch records for job type values:", recordsError);
    return new Set();
  }

  const recordIdsByBoard = new Map<string, string[]>();
  const recordIdToBoard = new Map<string, string>();
  for (const row of (recordsData ?? [])) {
    const boardId = String(row.board_id);
    if (!recordIdsByBoard.has(boardId)) recordIdsByBoard.set(boardId, []);
    recordIdsByBoard.get(boardId)!.push(String(row.id));
    recordIdToBoard.set(String(row.id), boardId);
  }

  const allRecordIds = Array.from(recordIdsByBoard.values()).flat();
  if (allRecordIds.length === 0) return new Set();

  const { data: cellsData, error: cellsError } = await supabase
    .from("cell_values")
    .select("record_id, column_id, value, value_text")
    .in("record_id", allRecordIds);

  if (cellsError) {
    console.error("Failed to fetch job type cell values:", cellsError);
    return new Set();
  }

  const values = new Set<string>();
  for (const row of (cellsData ?? [])) {
    const boardId = recordIdToBoard.get(String(row.record_id));
    if (!boardId) continue;
    const jobTypeId = jobTypeColByBoard.get(boardId);
    if (!jobTypeId || String(row.column_id) !== jobTypeId) continue;
    const text = extractCellValueText(row.value, String(row.value_text ?? "")).trim();
    if (text) values.add(normalizeClientName(text));
  }
  return values;
}

async function computeClientList(organizationId: string): Promise<ClientListResult> {
  const boards = await fetchAllActiveBoards(organizationId);
  const boardIds = boards.map((b) => b.id);
  const primaryByBoard = new Map(boards.filter((b) => b.primaryColumn).map((b) => [
    b.id,
    b.primaryColumn!,
  ]));
  const jobTypeValues = await fetchJobTypeValuesForBoards(boardIds, primaryByBoard);
  const liveScope = await getLiveJobScope(organizationId);

  const clientMap = new Map<string, {
    canonicalName: string;
    displayName: string;
    aliases: Set<string>;
    id: string | null;
    jobCount: number;
    boards: Map<string, { boardId: string; boardName: string; jobCount: number }>;
    status: "Lead" | "Active" | "At Risk" | "Churned";
  }>();

  let jobsWithoutClient = 0;
  const unmatchedClients = new Map<string, { rawName: string; count: number; boards: Map<string, { boardId: string; boardName: string; jobCount: number }> }>();

  for (const job of liveScope.jobs) {
    const board = boards.find((b) => b.id === job.board_id);
    if (!board) continue;

    if (job.client_id && job.canonical_client_name) {
      const key = job.client_id;
      const existing = clientMap.get(key);
      const displayName = job.canonical_client_name;
      const rawName = job.client_raw ?? job.canonical_client_name;

      if (existing) {
        existing.aliases.add(rawName);
        existing.jobCount += 1;
        const boardEntry = existing.boards.get(board.id);
        if (boardEntry) {
          boardEntry.jobCount += 1;
        } else {
          existing.boards.set(board.id, { boardId: board.id, boardName: board.name, jobCount: 1 });
        }
      } else {
        clientMap.set(key, {
          canonicalName: job.canonical_client_name,
          displayName: toTitleCase(job.canonical_client_name),
          aliases: new Set([rawName]),
          id: job.client_id,
          jobCount: 1,
          boards: new Map([[board.id, { boardId: board.id, boardName: board.name, jobCount: 1 }]]),
          status: "Lead",
        });
      }
    } else if (job.client_raw && job.client_raw.trim()) {
      jobsWithoutClient += 1;
      const normalizedRaw = normalizeClientName(job.client_raw);
      const unmatched = unmatchedClients.get(normalizedRaw) ?? { rawName: job.client_raw, count: 0, boards: new Map() };
      unmatched.count += 1;
      const boardEntry = unmatched.boards.get(board.id);
      if (boardEntry) {
        boardEntry.jobCount += 1;
      } else {
        unmatched.boards.set(board.id, { boardId: board.id, boardName: board.name, jobCount: 1 });
      }
      unmatchedClients.set(normalizedRaw, unmatched);
    } else {
      jobsWithoutClient += 1;
    }
  }

  let normalizedToClientId: Map<string, string> | null = null;
  try {
    if (organizationId) {
      const supabase = await createServiceClient();
      const [{ data: registry, error: registryError }, { data: aliases, error: aliasesError }] = await Promise.all([
        supabase
          .from("client_360_clients")
          .select("id, canonical_name, needs_confirmation")
          .eq("organization_id", organizationId),
        supabase
          .from("client_360_client_aliases")
          .select("client_id, alias_text")
          .eq("organization_id", organizationId),
      ]);
      if (registryError) throw registryError;
      if (aliasesError) throw aliasesError;

      const aliasesByClient = new Map<string, string[]>();
      for (const alias of aliases ?? []) {
        const list = aliasesByClient.get(String(alias.client_id)) ?? [];
        list.push(String(alias.alias_text));
        aliasesByClient.set(String(alias.client_id), list);
      }

      for (const registryClient of registry ?? []) {
        const rawName = String(registryClient.canonical_name ?? "").trim();
        if (!rawName) continue;
        const registryId = String(registryClient.id);
        const existing = clientMap.get(registryId);
        const registryAliases = aliasesByClient.get(registryId) ?? [];
        if (existing) {
          existing.id ??= registryId;
          existing.aliases.add(rawName);
          for (const alias of registryAliases) existing.aliases.add(alias);
        } else {
          clientMap.set(registryId, {
            canonicalName: rawName,
            displayName: toTitleCase(rawName),
            aliases: new Set([rawName, ...registryAliases]),
            id: registryId,
            jobCount: 0,
            boards: new Map(),
            status: "Lead",
          });
        }
      }

      // Build a reverse map from normalized alias/canonical name → clientId so that
      // unmatched board rows that match an alias merge into the existing client
      // instead of appearing as their own client entry in the dropdown.
      normalizedToClientId = new Map<string, string>();
      for (const registryClient of registry ?? []) {
        const registryId = String(registryClient.id);
        const rawName = String(registryClient.canonical_name ?? "").trim();
        if (rawName) normalizedToClientId.set(normalizeClientName(rawName), registryId);
        for (const alias of aliasesByClient.get(registryId) ?? []) {
          normalizedToClientId.set(normalizeClientName(alias), registryId);
        }
      }
    }
  } catch (error) {
    console.error("Failed to merge the client registry:", error);
    throw error;
  }

  for (const [normalizedRaw, unmatched] of unmatchedClients.entries()) {
    const displayName = toTitleCase(unmatched.rawName);
    let existing = clientMap.get(normalizedRaw);
    if (!existing) {
      // If this unmatched board row matches an existing client's canonical name or alias
      // after normalising, merge into that client instead of appearing as its own entry.
      const matchedClientId = normalizedToClientId?.get(normalizedRaw);
      if (matchedClientId) {
        existing = clientMap.get(matchedClientId);
      }
    }
    if (existing) {
      existing.aliases.add(unmatched.rawName);
      existing.jobCount += unmatched.count;
      for (const [boardId, boardEntry] of unmatched.boards.entries()) {
        const existingBoard = existing.boards.get(boardId);
        if (existingBoard) {
          existingBoard.jobCount += boardEntry.jobCount;
        } else {
          existing.boards.set(boardId, boardEntry);
        }
      }
    } else {
      clientMap.set(normalizedRaw, {
        canonicalName: normalizedRaw,
        displayName,
        aliases: new Set([unmatched.rawName]),
        id: null,
        jobCount: unmatched.count,
        boards: unmatched.boards,
        status: "Lead",
      });
    }
  }

  const isNonClientEntry = (entry: { displayName: string; canonicalName: string; id: string | null }): boolean => {
    const trimmed = entry.displayName.trim();
    if (trimmed.length < 2) return true;
    const normalized = normalizeClientName(trimmed);
    if (normalized.length < 2) return true;
    return jobTypeValues.has(normalized);
  };

  const excludedValues: Array<{ name: string; reason: string }> = [];

  const clients: ClientListEntry[] = Array.from(clientMap.entries())
    .map(([normalized, client]) => ({
      id: client.id ?? normalized,
      canonicalName: client.canonicalName,
      displayName: client.displayName,
      aliases: Array.from(client.aliases),
      aliasCount: client.aliases.size,
      jobCount: client.jobCount,
      boardCount: client.boards.size,
      boards: Array.from(client.boards.values()).sort((a, b) => b.jobCount - a.jobCount),
      status: client.status,
      needsConfirmation: client.aliases.size > 1,
    }))
    .filter((c) => {
      if (isNonClientEntry(c)) {
        const trimmed = c.displayName.trim();
        let reason = "job type";
        if (trimmed.length < 2) reason = "too short";
        else if (normalizeClientName(trimmed).length < 2) reason = "blank";
        excludedValues.push({ name: c.displayName, reason });
        return false;
      }
      return true;
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const realClients = clients.filter((c) => c.jobCount > 0 || c.boardCount > 0);

  return {
    clients: realClients,
    totalClients: realClients.length,
    jobsWithoutClient,
    excludedValues,
  };
}

export async function getAllClientsFromBoards(): Promise<ClientListResult> {
  const organizationId = await getUserOrganizationId();
  if (!organizationId) {
    throw new Error("Unable to determine organization");
  }
  const now = Date.now();
  const cached = clientListCache.get(organizationId);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  let pending = inflightCompute.get(organizationId);
  if (!pending) {
    pending = computeClientList(organizationId).finally(() => {
      inflightCompute.delete(organizationId);
    });
    inflightCompute.set(organizationId, pending);
  }
  const result = await pending;
  if (result.clients.length > 0) {
    clientListCache.set(organizationId, { data: result, expiresAt: now + CLIENT_LIST_CACHE_TTL_MS });
  } else {
    clientListCache.delete(organizationId);
  }
  return result;
}

export async function searchClientsFromBoards(query: string): Promise<ClientListEntry[]> {
  const result = await getAllClientsFromBoards();
  const q = query.toLowerCase().trim();

  if (!q) return result.clients;

  return result.clients.filter((client) => {
    if (client.displayName.toLowerCase().includes(q)) return true;
    return client.aliases.some((alias) => alias.toLowerCase().includes(q));
  });
}