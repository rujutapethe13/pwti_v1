import "server-only";
import { getClientJobsForAnalytics } from "./client-jobs-server";
import type { ClientAnalytics, ClientAnalyticsDateRange } from "./types";

const EMPTY: ClientAnalytics = {
  kpis: { totalJobs: 0, inProgress: 0, done: 0, notStarted: 0, noStatus: 0, totalSkus: 0, totalImages: 0, avgTurnaroundDays: null, turnaroundUsed: 0, turnaroundExcluded: 0, shareOfStudioVolume: 0 },
  statusBreakdown: [], jobTypeMix: [], jobsByBoard: [], skuByMonth: [], receivedVsCompletedByMonth: [],
  jobs: [], turnaroundByMonth: [], studioAvgTurnaroundDays: null, workloadByOwner: [], recentJobs: [],
  coverage: { withoutReceivedDate: 0, withoutUploadDate: 0 },
  boardsContributing: [],
};

export async function getClientAnalytics(
  clientId: string,
  organizationId: string,
  boardIds?: string[] | null,
  dateRange?: ClientAnalyticsDateRange | null,
  _includePracticeArchived = false
): Promise<ClientAnalytics> {
  if (!clientId || !organizationId) return EMPTY;

  const result = await getClientJobsForAnalytics(clientId, {
    boardIds,
    dateRange: dateRange ? { from: dateRange.from, to: dateRange.to } : null,
  });

  return {
    kpis: {
      totalJobs: result.totalJobs,
      inProgress: result.inProgress,
      done: result.done,
      notStarted: result.notStarted,
      noStatus: result.noStatus,
      totalSkus: result.totalSkus,
      totalImages: result.totalImages,
      avgTurnaroundDays: result.avgTurnaroundDays,
      turnaroundUsed: result.turnaroundUsed,
      turnaroundExcluded: result.turnaroundExcluded,
      shareOfStudioVolume: 0,
    },
    statusBreakdown: result.statusBreakdown,
    jobTypeMix: result.jobTypeMix,
    jobs: result.jobs.map((job) => ({
      recordId: job.recordId,
      boardId: job.boardId,
      boardName: job.boardName,
      boardSlug: job.boardSlug,
      title: job.title,
      client: job.clientDisplay ?? job.clientRaw,
      jobType: job.jobType,
      status: job.status,
      receivedDate: job.receivedDate,
      uploadDate: job.uploadDate,
      dueDate: job.dueDate,
      skuCount: job.skuCount,
    })),
    jobsByBoard: result.jobsByBoard,
    skuByMonth: result.skuByMonth,
    receivedVsCompletedByMonth: result.receivedVsCompletedByMonth,
    turnaroundByMonth: result.turnaroundByMonth,
    studioAvgTurnaroundDays: result.studioAvgTurnaroundDays,
    workloadByOwner: result.workloadByOwner,
    recentJobs: result.recentJobs,
    coverage: result.coverage,
    boardsContributing: result.boardsContributing,
  };
}