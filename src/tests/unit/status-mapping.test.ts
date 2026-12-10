import { describe, it, expect } from "vitest";
import { mapStatus, normalizeAnalyticsStatus } from "@/features/client-360/status-mapping";

describe("status-mapping", () => {
  const cases: [string | null, string][] = [
    ["Done", "Completed"],
    ["Completed", "Completed"],
    ["Complete", "Completed"],
    ["Finished", "Completed"],
    ["Closed", "Completed"],
    ["Resolved", "Completed"],
    ["Delivered", "Completed"],
    ["Overdue", "Overdue"],
    ["Blocked", "Overdue"],
    ["Stuck", "Overdue"],
    ["Delayed", "Overdue"],
    ["At risk", "Overdue"],
    ["In progress", "In progress"],
    ["Working on it", "In progress"],
    ["Started", "In progress"],
    ["Active", "In progress"],
    ["Queued", "In progress"],
    ["Not started", "Not started"],
    ["Todo", "Not started"],
    ["Backlog", "Not started"],
    ["Pending", "Not started"],
    ["Open", "Not started"],
    ["QA", "QA"],
    ["Testing", "QA"],
    ["Review", "Review"],
    ["In review", "Review"],
    ["Unknown", "Other"],
    [null, "Other"],
  ];
  for (const [raw, expected] of cases) {
    it(`maps ${raw} -> ${expected}`, () => {
      expect(mapStatus(raw)).toBe(expected);
    });
  }
  it("Hokipo Done is not 0", () => {
    expect(mapStatus("Done")).toBe("Completed");
  });
});

describe("Client 360 analytics status normalization", () => {
  it.each([
    ["opt-done", "Done"],
    [" DONE ", "Done"],
    ["opt-not-started", "Not started"],
    ["In_Progress", "In progress"],
    ["QA", "In progress"],
    [null, "No status"],
    ["   ", "No status"],
  ])("normalizes %s to %s", (source, expected) => {
    expect(normalizeAnalyticsStatus(source)).toBe(expected);
  });
});
