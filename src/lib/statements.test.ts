/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { statementPeriod, statementSummary } from "./statements";
import type { Transaction } from "./types";

describe("statement periods", () => {
  test("ICICI (20th, due 18 days) seen on 2 Dec", () => {
    expect(statementPeriod(20, 18, "2026-12-02", 0)).toEqual({
      start: "2026-10-21",
      end: "2026-11-20",
      due: "2026-12-08",
    });
    expect(statementPeriod(20, 18, "2026-12-02", 1)).toMatchObject({
      start: "2026-11-21",
      end: "2026-12-20",
    });
  });

  test("Swiggy (23rd, due 20 days): due 13 Dec, as on the user's statement", () => {
    expect(statementPeriod(23, 20, "2026-12-02", 0)).toEqual({
      start: "2026-10-24",
      end: "2026-11-23",
      due: "2026-12-13",
    });
  });

  test("the statement generated today counts as the last statement", () => {
    expect(statementPeriod(4, 18, "2026-12-04", 0).end).toBe("2026-12-04");
    expect(statementPeriod(4, 18, "2026-12-03", 0).end).toBe("2026-11-04");
  });

  test("crosses the year and steps back through older statements", () => {
    expect(statementPeriod(12, 20, "2026-01-05", 0)).toMatchObject({
      start: "2025-11-13",
      end: "2025-12-12",
      due: "2026-01-01",
    });
    expect(statementPeriod(12, 20, "2026-12-02", -2)).toMatchObject({
      start: "2026-08-13",
      end: "2026-09-12",
    });
  });

  test("a day past the month's end falls on its last day", () => {
    expect(statementPeriod(31, null, "2026-03-15", 0)).toEqual({
      start: "2026-02-01",
      end: "2026-02-28",
      due: null,
    });
    expect(statementPeriod(30, null, "2026-02-28", 0).end).toBe("2026-02-28");
  });
});

describe("statement summary", () => {
  const t = (id: string, date: string, groupId: string, amount: number, extra = {}) =>
    ({
      id,
      date,
      groupId,
      amount,
      type: "expense",
      paymentSourceId: "card",
      subGroupId: null,
      remarks: "",
      createdBy: "u",
      createdAt: "",
      updatedAt: "",
      ...extra,
    }) as Transaction;

  test("only this card, only this period; cashback reduces; grouped by category", () => {
    const p = { start: "2026-10-21", end: "2026-11-20", due: null };
    const s = statementSummary(
      [
        t("a", "2026-10-21", "food", 100),
        t("b", "2026-11-20", "food", 50),
        t("c", "2026-11-05", "fees", -10),
        t("d", "2026-11-10", "home", 300),
        t("x", "2026-10-20", "food", 999),
        t("y", "2026-11-21", "food", 999),
        t("z", "2026-11-10", "food", 999, { paymentSourceId: "other" }),
      ],
      "card",
      p,
    );
    expect(s.total).toBe(440);
    expect(s.categories.map((c) => [c.groupId, c.total, c.transactions.length])).toEqual([
      ["home", 300, 1],
      ["food", 150, 2],
      ["fees", -10, 1],
    ]);
  });
});
