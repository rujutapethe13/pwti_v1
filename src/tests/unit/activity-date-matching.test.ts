import { describe, expect, it } from "vitest";

import { dayInBusinessTimeZone, valueMatchesDay } from "@/features/activity/date-matching";

describe("Activity date matching", () => {
  const today = "2026-03-01";

  it("normalizes timestamps on both sides of local midnight", () => {
    expect(dayInBusinessTimeZone("2026-02-28T18:29:59Z")).toBe("2026-02-28");
    expect(dayInBusinessTimeZone("2026-02-28T18:30:00Z")).toBe(today);
  });

  it("parses DD-MM-YYYY values and ignores empty values", () => {
    expect(dayInBusinessTimeZone("01-03-2026")).toBe(today);
    expect(dayInBusinessTimeZone("03/01/2026")).toBe(today);
    expect(dayInBusinessTimeZone("1772325000")).toBe(today);
    expect(valueMatchesDay("", today)).toBe(false);
    expect(dayInBusinessTimeZone("12345")).toBeNull();
  });

  it("matches a timeline spanning today", () => {
    expect(valueMatchesDay({ start: "28-02-2026", end: "02-03-2026" }, today)).toBe(true);
    expect(valueMatchesDay(JSON.stringify({ start: "2026-03-02", end: "2026-03-04" }), today)).toBe(false);
  });
});
