export function boardItemHref(boardSlug: string | null | undefined, boardId: string, itemIds: string[]): string {
  const [itemId] = itemIds;
  const params = new URLSearchParams({ item: itemId, highlight: "1" });
  if (itemIds.length > 1) params.set("items", itemIds.join(","));
  return `/${encodeURIComponent(boardSlug || boardId)}?${params.toString()}`;
}

export function focusBoardRecord(
  itemId: string,
  root: ParentNode = document,
  prefersReducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
): HTMLElement[] {
  const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-board-record-id]"))
    .filter((element) => element.dataset.boardRecordId === itemId);
  const first = elements[0];
  if (!first) return [];

  first.scrollIntoView({ block: "center", behavior: prefersReducedMotion ? "auto" : "smooth" });
  elements.forEach((element) => {
    element.classList.remove("board-record-highlight", "board-record-highlight-static");
    element.classList.add(prefersReducedMotion ? "board-record-highlight-static" : "board-record-highlight");
  });
  return elements;
}
