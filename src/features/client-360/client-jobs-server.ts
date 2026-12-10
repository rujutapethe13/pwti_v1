import "server-only";

import { createServiceClient } from "@/lib/supabase/server";
import { getLiveJobScope, type LiveJobRow, normalizeClientKey } from "./live-job-scope";
import { getUserOrganizationId } from "@/lib/organization";
import { buildJobTypeSlices } from "./job-type-mix";
import { normalizeAnalyticsStatus } from "./status-mapping";

export interface ClientJobMatch {
  recordId: string;
  boardId: string;
  boardName: string;
  boardSlug: string | null;
  title: string;
  batchId: string | null;
  receivedDate: string | null;
  uploadDate: string | null;
  dueDate: string | null;
  status: string | null;
  statusClass: "completed" | "pending" | "unknown";
  skuCount: number | null;
  imageCount: number | null;
  assignee: string | null;
  jobType: string | null;
  clientRaw: string | null;
  clientId: string | null;
  canonicalClientName: string | null;
  clientDisplay: string | null;
}

export interface GetClientJobsResult {
  jobs: ClientJobMatch[];
  totalJobs: number;
  totalSkus: number;
  boardsContributing: Array<{ boardId: string; boardName: string; jobCount: number }>;
  clientId: string;
  clientName: string;
  aliases: string[];
}

const normalize = (value: string | null | undefined): string => {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/&/g, "and")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
};

async function fetchClientAliasGroup(organizationId: string, clientIdentifier: string): Promise<{
  clientId: string;
  canonicalName: string;
  aliases: string[];
  normalizedKeys: Set<string>;
}> {
  const supabase = await createServiceClient();

  let canonicalClient = null;
  let clientId = clientIdentifier;

  const { data: byId } = await supabase
    .from("client_360_clients")
    .select("id, canonical_name")
    .eq("organization_id", organizationId)
    .eq("id", clientIdentifier)
    .maybeSingle();

  if (byId) {
    canonicalClient = byId;
    clientId = byId.id;
  } else {
    const normalizedInput = normalize(clientIdentifier);
    const { data: byAlias } = await supabase
      .from("client_360_client_aliases")
      .select("client_id, alias_text")
      .eq("organization_id", organizationId)
      .eq("alias_text", clientIdentifier)
      .maybeSingle();

    if (byAlias) {
      const { data: client } = await supabase
        .from("client_360_clients")
        .select("id, canonical_name")
        .eq("id", byAlias.client_id)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (client) {
        canonicalClient = client;
        clientId = client.id;
      }
    } else {
      const { data: clients } = await supabase
        .from("client_360_clients")
        .select("id, canonical_name")
        .eq("organization_id", organizationId);

      for (const c of clients ?? []) {
        if (normalize(c.canonical_name) === normalizedInput) {
          canonicalClient = c;
          clientId = c.id;
          break;
        }
      }
    }
  }

  if (!canonicalClient) {
    return {
      clientId,
      canonicalName: clientIdentifier,
      aliases: [],
      normalizedKeys: new Set([normalize(clientIdentifier)]),
    };
  }

  const { data: aliases } = await supabase
    .from("client_360_client_aliases")
    .select("alias_text")
    .eq("client_id", canonicalClient.id)
    .eq("organization_id", organizationId);

  const aliasTexts = (aliases ?? []).map((a) => a.alias_text);
  const allNames = [canonicalClient.canonical_name, ...aliasTexts];
  const normalizedKeys = new Set(allNames.map(normalize).filter(Boolean));

  return {
    clientId: canonicalClient.id,
    canonicalName: canonicalClient.canonical_name,
    aliases: aliasTexts,
    normalizedKeys,
  };
}

export async function getClientJobs(
  clientIdentifier: string,
  options?: { boardIds?: string[] | null; dateRange?: { from: string; to: string } | null }
): Promise<GetClientJobsResult> {
  const organizationId = await getUserOrganizationId();
  if (!organizationId) {
    return {
      jobs: [],
      totalJobs: 0,
      totalSkus: 0,
      boardsContributing: [],
      clientId: clientIdentifier,
      clientName: clientIdentifier,
      aliases: [],
    };
  }

  const aliasGroup = await fetchClientAliasGroup(organizationId, clientIdentifier);
  const scope = await getLiveJobScope(organizationId, { boardIds: options?.boardIds });

  const matchedJobs: ClientJobMatch[] = [];
  const boardMap = new Map<string, { boardId: string; boardName: string; jobCount: number }>();

  for (const job of scope.jobs) {
    const clientIdMatch = job.client_id && aliasGroup.normalizedKeys.has(normalize(job.client_id));
    const rawMatch = job.client_raw && aliasGroup.normalizedKeys.has(normalize(job.client_raw));
    const canonicalMatch = job.canonical_client_name && aliasGroup.normalizedKeys.has(normalize(job.canonical_client_name));

    if (clientIdMatch || rawMatch || canonicalMatch) {
      const matched: ClientJobMatch = {
        recordId: job.record_id,
        boardId: job.board_id,
        boardName: job.board_name,
        boardSlug: job.board_slug,
        title: job.title,
        batchId: job.batch_id,
        receivedDate: job.received_date,
        uploadDate: job.upload_date,
        dueDate: job.due_date,
        status: job.status,
        statusClass: job.status_class,
        skuCount: job.sku_count,
        imageCount: job.image_count,
        assignee: job.assignee,
        jobType: job.job_type,
        clientRaw: job.client_raw,
        clientId: job.client_id,
        canonicalClientName: job.canonical_client_name,
        clientDisplay: job.client_display,
      };
      matchedJobs.push(matched);

      const boardEntry = boardMap.get(job.board_id) ?? {
        boardId: job.board_id,
        boardName: job.board_name,
        jobCount: 0,
      };
      boardEntry.jobCount++;
      boardMap.set(job.board_id, boardEntry);
    }
  }

  const totalSkus = matchedJobs.reduce((sum, j) => sum + (j.skuCount ?? 0), 0);
  const boardsContributing = Array.from(boardMap.values()).sort((a, b) => b.jobCount - a.jobCount || a.boardName.localeCompare(b.boardName));

  return {
    jobs: matchedJobs,
    totalJobs: matchedJobs.length,
    totalSkus,
    boardsContributing,
    clientId: aliasGroup.clientId,
    clientName: aliasGroup.canonicalName,
    aliases: aliasGroup.aliases,
  };
}

export async function getClientJobsForAnalytics(
  clientIdentifier: string,
  options?: { boardIds?: string[] | null; dateRange?: { from: string; to: string } | null }
): Promise<{
  jobs: ClientJobMatch[];
  totalJobs: number;
  inProgress: number;
  done: number;
  notStarted: number;
  noStatus: number;
  totalSkus: number;
  totalImages: number;
  avgTurnaroundDays: number | null;
  turnaroundUsed: number;
  turnaroundExcluded: number;
  boardsContributing: Array<{ boardId: string; boardName: string; volume: number }>;
  statusBreakdown: Array<{ status: string; count: number }>;
  jobTypeMix: Array<{ jobType: string; count: number }>;
  jobsByBoard: Array<{ boardId: string; boardName: string; volume: number; sortDate: string | null; done: number; inProgress: number; notStarted: number; noStatus: number }>;
  skuByMonth: Array<{ month: string; skus: number }>;
  receivedVsCompletedByMonth: Array<{ month: string; received: number; completed: number }>;
  turnaroundByMonth: Array<{ month: string; avgDays: number | null }>;
  studioAvgTurnaroundDays: number | null;
  workloadByOwner: Array<{ owner: string; count: number }>;
  recentJobs: Array<{ name: string; board: string; jobType: string | null; receivedDate: string | null; uploadDate: string | null; status: string | null }>;
  coverage: { withoutReceivedDate: number; withoutUploadDate: number };
}> {
  const organizationId = await getUserOrganizationId();
  if (!organizationId) {
    return {
      jobs: [],
      totalJobs: 0,
      inProgress: 0,
      done: 0,
      notStarted: 0,
      noStatus: 0,
      totalSkus: 0,
      totalImages: 0,
      avgTurnaroundDays: null,
      turnaroundUsed: 0,
      turnaroundExcluded: 0,
      boardsContributing: [],
      statusBreakdown: [],
      jobTypeMix: [],
      jobsByBoard: [],
      skuByMonth: [],
      receivedVsCompletedByMonth: [],
      turnaroundByMonth: [],
      studioAvgTurnaroundDays: null,
      workloadByOwner: [],
      recentJobs: [],
      coverage: { withoutReceivedDate: 0, withoutUploadDate: 0 },
    };
  }

  const { turnaroundDays } = await import("@/features/overview/volume-breakdown");
  const aliasGroup = await fetchClientAliasGroup(organizationId, clientIdentifier);
  const scope = await getLiveJobScope(organizationId, { boardIds: options?.boardIds });

  const selected: ClientJobMatch[] = [];
  for (const job of scope.jobs) {
    const clientIdMatch = job.client_id && aliasGroup.normalizedKeys.has(normalize(job.client_id));
    const rawMatch = job.client_raw && aliasGroup.normalizedKeys.has(normalize(job.client_raw));
    const canonicalMatch = job.canonical_client_name && aliasGroup.normalizedKeys.has(normalize(job.canonical_client_name));

    if (clientIdMatch || rawMatch || canonicalMatch) {
      selected.push({
        recordId: job.record_id,
        boardId: job.board_id,
        boardName: job.board_name,
        boardSlug: job.board_slug,
        title: job.title,
        batchId: job.batch_id,
        receivedDate: job.received_date,
        uploadDate: job.upload_date,
        dueDate: job.due_date,
        status: job.status,
        statusClass: job.status_class,
        skuCount: job.sku_count,
        imageCount: job.image_count,
        assignee: job.assignee,
        jobType: job.job_type,
        clientRaw: job.client_raw,
        clientId: job.client_id,
        canonicalClientName: job.canonical_client_name,
        clientDisplay: job.client_display,
      });
    }
  }

  const dateRange = options?.dateRange;
  const inRange = (date: string | null) => !dateRange || (!!date && date >= dateRange.from && date <= dateRange.to);

  const turnaroundVals: number[] = [];
  for (const j of selected) {
    const d = turnaroundDays(j.receivedDate, j.uploadDate);
    if (d != null) turnaroundVals.push(d);
  }
  const turnaroundUsed = turnaroundVals.length;
  const turnaroundExcluded = selected.length - turnaroundUsed;

  const statusMap = new Map<string, number>([
    ["Done", 0],
    ["In progress", 0],
    ["Not started", 0],
    ["No status", 0],
  ]);
  for (const j of selected) {
    const bucket = normalizeAnalyticsStatus(j.status);
    statusMap.set(bucket, (statusMap.get(bucket) ?? 0) + 1);
  }
  const statusBreakdown = [...statusMap.entries()]
    .map(([status, count]) => ({ status, count }))
    .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));

  const { slices: jobTypeMix } = buildJobTypeSlices(selected);

  const boardMap = new Map<string, { boardId: string; boardName: string; volume: number; sortDate: string | null; done: number; inProgress: number; notStarted: number; noStatus: number }>();
  const skuMap = new Map<string, number>();
  const receivedMap = new Map<string, { received: number; completed: number }>();
  const turnMap = new Map<string, number[]>();
  const ownerMap = new Map<string, number>();

  const monthKey = (date: string) => date.slice(0, 7);

  for (const j of selected) {
    const board = boardMap.get(j.boardId) ?? {
      boardId: j.boardId,
      boardName: j.boardName,
      volume: 0,
      sortDate: j.receivedDate,
      done: 0,
      inProgress: 0,
      notStarted: 0,
      noStatus: 0,
    };
    board.volume++;
    if (j.receivedDate && (!board.sortDate || j.receivedDate < board.sortDate)) board.sortDate = j.receivedDate;
    const status = normalizeAnalyticsStatus(j.status);
    if (status === "Done") board.done++;
    else if (status === "Not started") board.notStarted++;
    else if (status === "No status") board.noStatus++;
    else board.inProgress++;
    boardMap.set(j.boardId, board);

    if (j.skuCount != null && j.receivedDate && inRange(j.receivedDate)) {
      skuMap.set(monthKey(j.receivedDate), (skuMap.get(monthKey(j.receivedDate)) ?? 0) + j.skuCount);
    }
    if (j.receivedDate && inRange(j.receivedDate)) {
      const m = monthKey(j.receivedDate);
      const v = receivedMap.get(m) ?? { received: 0, completed: 0 };
      v.received++;
      receivedMap.set(m, v);
    }
    if (j.uploadDate && inRange(j.uploadDate)) {
      const m = monthKey(j.uploadDate);
      const v = receivedMap.get(m) ?? { received: 0, completed: 0 };
      v.completed++;
      receivedMap.set(m, v);
    }
    if (j.receivedDate && j.uploadDate && inRange(j.uploadDate)) {
      const m = monthKey(j.uploadDate);
      const days = turnaroundDays(j.receivedDate, j.uploadDate);
      if (days != null) {
        const arr = turnMap.get(m) ?? [];
        arr.push(days);
        turnMap.set(m, arr);
      }
    }

    const raw = (j.assignee ?? "").trim();
    const owners = raw ? raw.split(/[,;]/).map((s) => s.trim()).filter(Boolean) : [];
    if (owners.length === 0) {
      ownerMap.set("Unassigned", (ownerMap.get("Unassigned") ?? 0) + 1);
    } else {
      for (const o of owners) ownerMap.set(o, (ownerMap.get(o) ?? 0) + 1);
    }
  }

  const totalSkus = selected.reduce((n, j) => n + (j.skuCount ?? 0), 0);
  const totalImages = selected.reduce((n, j) => n + (j.imageCount ?? 0), 0);

  const studioJobs = scope.jobs.filter((j) => inRange(j.received_date) || inRange(j.upload_date));
  const studioTurn = studioJobs.map((j) => turnaroundDays(j.received_date, j.upload_date)).filter((v): v is number => v != null);

  const workloadByOwner = [...ownerMap.entries()]
    .map(([owner, count]) => ({ owner, count }))
    .sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner));

  const recentJobs = [...selected]
    .sort((a, b) => String(b.receivedDate ?? "").localeCompare(String(a.receivedDate ?? "")))
    .slice(0, 10)
    .map((j) => ({
      name: j.title,
      board: j.boardName,
      jobType: j.jobType,
      receivedDate: j.receivedDate,
      uploadDate: j.uploadDate,
      status: j.status,
    }));

  if (process.env.NODE_ENV === "development") {
    for (const job of selected) {
      if (!job.status || !job.jobType) {
        console.warn("[client-360][unresolved-job-field]", {
          board: job.boardName,
          itemId: job.recordId,
          missing: [!job.status && "status", !job.jobType && "type"].filter(Boolean),
        });
      }
    }
  }

  return {
    jobs: selected,
    totalJobs: selected.length,
    inProgress: statusMap.get("In progress") ?? 0,
    done: statusMap.get("Done") ?? 0,
    notStarted: statusMap.get("Not started") ?? 0,
    noStatus: statusMap.get("No status") ?? 0,
    totalSkus,
    totalImages,
    avgTurnaroundDays: turnaroundUsed ? turnaroundVals.reduce((a, b) => a + b, 0) / turnaroundUsed : null,
    turnaroundUsed,
    turnaroundExcluded,
    boardsContributing: [...boardMap.values()].sort((a, b) => b.volume - a.volume || a.boardName.localeCompare(b.boardName)),
    statusBreakdown,
    jobTypeMix,
    jobsByBoard: [...boardMap.values()].sort((a, b) => b.volume - a.volume || a.boardName.localeCompare(b.boardName)),
    skuByMonth: [...skuMap.entries()].sort().map(([month, skus]) => ({ month, skus })),
    receivedVsCompletedByMonth: [...receivedMap.entries()].sort().map(([month, values]) => ({ month, ...values })),
    turnaroundByMonth: [...turnMap.entries()].sort().map(([month, values]) => ({ month, avgDays: values.reduce((a, b) => a + b, 0) / values.length })),
    studioAvgTurnaroundDays: studioTurn.length ? studioTurn.reduce((a, b) => a + b, 0) / studioTurn.length : null,
    workloadByOwner,
    recentJobs,
    coverage: {
      withoutReceivedDate: selected.filter((j) => !j.receivedDate).length,
      withoutUploadDate: selected.filter((j) => !j.uploadDate).length,
    },
  };
}
