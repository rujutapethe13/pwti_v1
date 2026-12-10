import { describe, it, expect } from "vitest";
import { buildJobTypeSlices, isJobTypeCellEmpty, splitJobTypes } from "@/features/client-360/job-type-mix";

describe("splitJobTypes", () => {
  it("splits comma, semicolon and slash separated values", () => {
    expect(splitJobTypes("Pillow, Curtain; Blind/Shade")).toEqual(["Pillow", "Curtain", "Blind", "Shade"]);
  });
  it("trims and drops empty parts", () => {
    expect(splitJobTypes("Pillow , ,Curtain")).toEqual(["Pillow", "Curtain"]);
  });
  it("returns empty for null/empty", () => {
    expect(splitJobTypes(null)).toEqual([]);
    expect(splitJobTypes("")).toEqual([]);
    expect(splitJobTypes("   ")).toEqual([]);
  });

  it("only identifies null and whitespace cells as empty", () => {
    expect(isJobTypeCellEmpty(null)).toBe(true);
    expect(isJobTypeCellEmpty("  ")).toBe(true);
    expect(isJobTypeCellEmpty("/")).toBe(false);
  });
});

describe("buildJobTypeSlices", () => {
  const jobs = (types: Array<string | null | undefined>) => types.map((jobType) => ({ jobType }));

  it("builds every distinct slice dynamically with no hardcoded list", () => {
    const { slices } = buildJobTypeSlices(jobs(["Pillow", "Curtain", "Pillow", "Blind"]));
    expect(slices).toEqual([
      { jobType: "Pillow", count: 2 },
      { jobType: "Blind", count: 1 },
      { jobType: "Curtain", count: 1 },
    ]);
  });

  it("counts a multi-type row once under each type", () => {
    const { slices, multiValueRows } = buildJobTypeSlices(jobs(["Pillow, Curtain", "Curtain"]));
    expect(multiValueRows).toBe(1);
    expect(slices).toEqual([
      { jobType: "Curtain", count: 2 },
      { jobType: "Pillow", count: 1 },
    ]);
  });

  it("merges case variants and keeps first-occurrence casing", () => {
    const { slices } = buildJobTypeSlices(jobs(["curtain", "Curtain", "CURTAIN", "pillow"]));
    expect(slices).toEqual([{ jobType: "Curtain", count: 3 }, { jobType: "pillow", count: 1 }]);
  });

  it("collapses extra spaces", () => {
    const { slices } = buildJobTypeSlices(jobs(["  Pillow  ", "Pillow"]));
    expect(slices).toEqual([{ jobType: "Pillow", count: 2 }]);
  });

  it("puts genuinely empty cells under No value and sorts it last", () => {
    const { slices } = buildJobTypeSlices(jobs([null, "", "Pillow", undefined]));
    expect(slices).toEqual([
      { jobType: "Pillow", count: 1 },
      { jobType: "No value", count: 3 },
    ]);
  });

  it("counts a repeated type only once per job so the legend matches its job list", () => {
    const { slices, multiValueRows } = buildJobTypeSlices(jobs(["Product, Product, Curtain", "Product"]));
    expect(slices).toEqual([
      { jobType: "Product", count: 2 },
      { jobType: "Curtain", count: 1 },
    ]);
    expect(multiValueRows).toBe(1);
  });

  it("does not label a populated but unparsable cell as No value", () => {
    expect(buildJobTypeSlices(jobs(["/", null])).slices).toEqual([
      { jobType: "/", count: 1 },
      { jobType: "No value", count: 1 },
    ]);
  });

  it("returns empty when there are no jobs", () => {
    const { slices } = buildJobTypeSlices([]);
    expect(slices).toEqual([]);
  });
});
