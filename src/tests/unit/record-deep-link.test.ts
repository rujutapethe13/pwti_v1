import { describe, expect, it, vi } from "vitest";
import { boardItemHref, focusBoardRecord } from "@/features/boards/engine/record-deep-link";

describe("board record deep links", () => {
  it("encodes the first item and all navigation targets in the URL", () => {
    expect(boardItemHref("march-2026", "board-1", ["item-1", "item-2"])).toBe(
      "/march-2026?item=item-1&highlight=1&items=item-1%2Citem-2",
    );
  });

  it("centers and statically outlines the matching row for reduced motion", () => {
    document.body.innerHTML = '<div data-board-record-id="item-1"></div>';
    const row = document.querySelector<HTMLElement>("[data-board-record-id]")!;
    row.scrollIntoView = vi.fn();

    expect(focusBoardRecord("item-1", document, true)).toEqual([row]);
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
    expect(row.classList.contains("board-record-highlight-static")).toBe(true);
  });

  it("uses the timed highlight animation when motion is allowed", () => {
    document.body.innerHTML = '<div data-board-record-id="item-2"></div>';
    const row = document.querySelector<HTMLElement>("[data-board-record-id]")!;
    row.scrollIntoView = vi.fn();

    expect(focusBoardRecord("item-2", document, false)).toEqual([row]);
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
    expect(row.classList.contains("board-record-highlight")).toBe(true);
  });

  it("reports when a row is no longer present", () => {
    document.body.innerHTML = "";
    expect(focusBoardRecord("missing", document, true)).toEqual([]);
  });
});
