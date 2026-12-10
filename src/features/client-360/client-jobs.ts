export interface ClientJobRow {
  recordId: string;
  clientName: string | null | undefined;
  boardId?: string;
  boardName?: string;
  skuCount?: number | null;
  imageCount?: number | null;
  uploadDate?: string | null;
  receivedDate?: string | null;
  isPractice?: boolean;
  isArchived?: boolean;
  linkedCopyOf?: string;
}

export interface GetClientJobsOptions {
  aliases?: string[];
  includePractice?: boolean;
  includeArchived?: boolean;
}

export interface ResolvedClient {
  id: string;
  name: string;
  aliases: string[];
}

export function normalizeName(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/&/g, "and")
    .replace(/[^\w\s]/g, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function getClientJobs(clientName: string, rows: ClientJobRow[], options: GetClientJobsOptions = {}): ClientJobRow[] {
  const aliases = [clientName, ...(options.aliases ?? [])].map(normalizeName);
  const seen = new Set<string>();
  const result: ClientJobRow[] = [];
  for (const row of rows) {
    if (!options.includePractice && row.isPractice) continue;
    if (!options.includeArchived && row.isArchived) continue;
    if (!aliases.includes(normalizeName(row.clientName))) continue;
    if (seen.has(row.recordId)) continue;
    if (row.linkedCopyOf && seen.has(row.linkedCopyOf)) continue;
    seen.add(row.recordId);
    result.push(row);
  }
  return result;
}

/**
 * Unified client-side job resolution. Filters all board rows by the selected
 * client's canonical name and aliases (after normalisation). Returns matching
 * jobs plus derived metrics. Use with useMemo keyed on [selectedClient.id,
 * boardFilter, aliasList] so previous-client data never leaks.
 */
export function getClientJobsForSelectedClient(
  selectedClient: ResolvedClient | null | undefined,
  allBoardRows: ClientJobRow[],
  boardFilter?: string[] | null,
): {
  jobs: ClientJobRow[];
  jobCount: number;
  boardIds: string[];
  boardCount: number;
  totalSkus: number;
} {
  if (!selectedClient) {
    return { jobs: [], jobCount: 0, boardIds: [], boardCount: 0, totalSkus: 0 };
  }

  const aliases = [selectedClient.name, ...(selectedClient.aliases ?? [])].map(normalizeName);
  const filterSet = boardFilter ? new Set(boardFilter) : null;

  const jobs: ClientJobRow[] = [];
  const boardIdSet = new Set<string>();
  let totalSkus = 0;

  for (const row of allBoardRows) {
    if (filterSet && !filterSet.has(row.boardId ?? "")) continue;
    if (!aliases.includes(normalizeName(row.clientName))) continue;
    jobs.push(row);
    if (row.boardId) boardIdSet.add(row.boardId);
    totalSkus += (row.skuCount ?? 0);
  }

  return {
    jobs,
    jobCount: jobs.length,
    boardIds: Array.from(boardIdSet),
    boardCount: boardIdSet.size,
    totalSkus,
  };
}
