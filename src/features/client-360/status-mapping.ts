export type StatusBucket = "Completed" | "In progress" | "QA" | "Review" | "Overdue" | "Not started" | "Other";
export type AnalyticsStatus = "Done" | "In progress" | "Not started" | "No status";

const EXACT: Record<string, StatusBucket> = {
  done: "Completed", completed: "Completed", complete: "Completed", finished: "Completed",
  closed: "Completed", resolved: "Completed", delivered: "Completed",
  overdue: "Overdue", blocked: "Overdue", stuck: "Overdue", delayed: "Overdue",
  "at risk": "Overdue", "at-risk": "Overdue",
  "in progress": "In progress", "working on it": "In progress", "in-progress": "In progress",
  started: "In progress", active: "In progress", queued: "In progress", inprogress: "In progress",
  "not started": "Not started", todo: "Not started", "to-do": "Not started", backlog: "Not started",
  pending: "Not started", "not-started": "Not started", open: "Not started",
  qa: "QA", review: "Review", "in review": "Review", "in-qa": "QA", testing: "QA", "in testing": "QA",
};

export function mapStatus(value: unknown): StatusBucket {
  const raw = String(value ?? "").trim();
  if (!raw) return "Other";
  const status = raw.toLowerCase();
  if (EXACT[status]) return EXACT[status];
  if (status.includes("done") || status.includes("complete") || status.includes("delivered") || status === "approved" || status === "closed") return "Completed";
  if (status.includes("progress") || status.includes("working")) return "In progress";
  if (status.includes("qa") || status.includes("testing")) return "QA";
  if (status.includes("review")) return "Review";
  if (status.includes("stuck") || status.includes("block") || status.includes("delay") || status.includes("hold") || status.includes("overdue") || status.includes("at risk")) return "Overdue";
  if (status.includes("todo") || status.includes("backlog") || status.includes("pending") || status.includes("open") || status === "not started") return "Not started";
  return "Other";
}

export function normalizeAnalyticsStatus(value: unknown): AnalyticsStatus {
  const raw = String(value ?? "").trim();
  if (!raw) return "No status";
  const status = raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (/\b(done|complete|completed|finished|closed|resolved|delivered|approved|uploaded)\b/.test(status)) return "Done";
  if (/\b(not started|todo|backlog|pending|open|queued)\b/.test(status)) return "Not started";
  return "In progress";
}
