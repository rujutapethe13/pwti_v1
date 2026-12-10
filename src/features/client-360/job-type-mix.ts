import { normalizeJobType } from "@/features/overview/volume-breakdown";

export interface JobTypeSlice {
  jobType: string;
  count: number;
}

const NO_VALUE_KEY = "__no_value__";
const NO_VALUE_LABEL = "No value";

/**
 * Split a job-type cell into the individual types it holds.
 * Handles arrays already joined into text, plus comma / semicolon /
 * slash separated values. Empty cells yield no parts.
 */
export function splitJobTypes(raw: string | null): string[] {
  if (raw == null) return [];
  return raw.split(/[,\/;]/).map((part) => part.trim()).filter(Boolean);
}

export function isJobTypeCellEmpty(raw: string | null | undefined): boolean {
  return raw == null || raw.trim() === "";
}

/**
 * Build job type mix slices from the same matched rows used by the cards and
 * the other charts. Every distinct value gets its own slice; rows with several
 * types count once under each type. Case variants and extra spaces merge into
 * one slice (first occurrence keeps its casing via the shared normalizer).
 * Only genuinely empty cells go under "No value", which sorts last.
 */
export function buildJobTypeSlices(jobs: Iterable<{ jobType: string | null | undefined } | null | undefined>): {
  slices: JobTypeSlice[];
  multiValueRows: number;
} {
  const typeMap = new Map<string, { label: string; count: number }>();
  let multiValueRows = 0;

  for (const job of jobs ?? []) {
    if (!job) continue;
    const rawType = job.jobType ?? "";
    const parts = splitJobTypes(rawType);
    if (isJobTypeCellEmpty(rawType)) {
      const entry = typeMap.get(NO_VALUE_KEY);
      if (entry) entry.count++;
      else typeMap.set(NO_VALUE_KEY, { label: NO_VALUE_LABEL, count: 1 });
      continue;
    }
    const values = parts.length ? parts : [rawType.trim()];
    const uniqueParts = new Map<string, string>();
    for (const part of values) {
      const norm = normalizeJobType(part);
      const key = norm.toLowerCase() || part.trim().toLowerCase();
      if (!uniqueParts.has(key)) uniqueParts.set(key, norm || part.trim());
    }
    if (uniqueParts.size > 1) multiValueRows++;
    for (const [key, label] of uniqueParts) {
      const existing = typeMap.get(key);
      if (existing) existing.count++;
      else typeMap.set(key, { label, count: 1 });
    }
  }

  const slices = [...typeMap.values()]
    .sort((a, b) => {
      if (a.label === NO_VALUE_LABEL && b.label !== NO_VALUE_LABEL) return 1;
      if (b.label === NO_VALUE_LABEL && a.label !== NO_VALUE_LABEL) return -1;
      return b.count - a.count || a.label.localeCompare(b.label);
    })
    .map((x) => ({ jobType: x.label, count: x.count }));

  return { slices, multiValueRows };
}
