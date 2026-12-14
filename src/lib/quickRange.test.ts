/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { quickRange } from "./format";

describe("quick date ranges", () => {
  const mon14Dec = new Date(2026, 11, 14);
  const sun20Dec = new Date(2026, 11, 20);
  test("this week is Monday to Sunday, whatever the day", () => {
    expect(quickRange("thisWeek", mon14Dec)).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(quickRange("thisWeek", sun20Dec)).toEqual({ from: "2026-12-14", to: "2026-12-20" });
  });
  test("last week is the Monday-Sunday before", () => {
    expect(quickRange("lastWeek", mon14Dec)).toEqual({ from: "2026-12-07", to: "2026-12-13" });
  });
  test("weeks crossing a month or year", () => {
    expect(quickRange("thisWeek", new Date(2027, 0, 1))).toEqual({
      from: "2026-12-28",
      to: "2027-01-03",
    });
    expect(quickRange("lastWeek", new Date(2026, 11, 2))).toEqual({
      from: "2026-11-23",
      to: "2026-11-29",
    });
  });
  test("this month runs 1st to last day", () => {
    expect(quickRange("thisMonth", mon14Dec)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(quickRange("thisMonth", new Date(2028, 1, 10))).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });
});
