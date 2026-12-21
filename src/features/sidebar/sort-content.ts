import type { ContentItem } from "@/lib/workspace-context";

const MONTH_INDEX: Record<string, number> = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sept: 8, sep: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
};

/** Parses a month board name ("November 2026") into a sortable timestamp. */
function boardDate(item: ContentItem): number | null {
  if (item.type !== "board") return null;
  const match = /^([A-Za-z]+)\s+(\d{4})$/.exec(item.name.trim());
  if (!match) return null;
  const month = MONTH_INDEX[match[1].toLowerCase()];
  if (month === undefined) return null;
  return Date.UTC(Number(match[2]), month, 1);
}

/**
 * Sorts month-named boards chronologically so the Content list reads as a
 * timeline. Items without a parseable month-year keep their original order
 * after the dated boards.
 */
export function sortContentByDate(items: ContentItem[]): ContentItem[] {
  const dated = items
    .filter((item) => boardDate(item) !== null)
    .sort((a, b) => (boardDate(a) ?? 0) - (boardDate(b) ?? 0));
  const undated = items.filter((item) => boardDate(item) === null);
  return [...dated, ...undated];
}
