/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { billErrors, billFromLines, billRemaining, billTransactions, type BillInput } from "./bill";

const bill: BillInput = {
  date: "2026-12-01",
  paymentSourceId: "card",
  total: 500,
  note: "Amazon order",
  items: [
    {
      groupId: "food",
      subGroupId: "milk",
      includesId: null,
      necessity: null,
      amount: 120,
      remarks: "",
    },
    {
      groupId: "food",
      subGroupId: "cakes",
      includesId: null,
      necessity: "discretionary",
      amount: 180,
      remarks: "Birthday",
    },
    {
      groupId: "clothes",
      subGroupId: null,
      includesId: null,
      necessity: null,
      amount: 225,
      remarks: "",
    },
  ],
  fees: -25,
  createdBy: "u",
  createdByName: "U",
};

let n = 0;
const ids = () => `new-${++n}`;

describe("split bill", () => {
  test("remaining works in paise, so decimals add up exactly", () => {
    expect(billRemaining(0.3, [0.1, 0.2], 0)).toBe(0);
    expect(billRemaining(500, [120, 180, 225], -25)).toBe(0);
    expect(billRemaining(500, [120, 180], 15)).toBe(185);
  });

  test("a balanced bill has no errors; an unbalanced one says how much is left", () => {
    expect(billErrors(bill)).toEqual([]);
    expect(billErrors({ ...bill, fees: 0 })).toEqual([
      "Lines do not add up to the total: ₹-25.00 left.",
    ]);
  });

  test("item lines need a group and a positive amount; fees may be any sign", () => {
    const bad = { ...bill, items: [{ ...bill.items[0], groupId: "", amount: -5 }] };
    expect(billErrors(bad)).toEqual([
      "Line 1: choose a group.",
      "Line 1: amount must be more than 0.",
    ]);
    expect(billErrors({ ...bill, total: 0 })[0]).toContain("bill total");
  });

  test("each line becomes an expense sharing the bill id; fees line last and signed", () => {
    const rows = billTransactions(bill, "b1", "fees-group", ids, "t");
    expect(rows.map((r) => [r.groupId, r.amount, r.billRole])).toEqual([
      ["food", 120, "item"],
      ["food", 180, "item"],
      ["clothes", 225, "item"],
      ["fees-group", -25, "fees"],
    ]);
    expect(
      rows.every((r) => r.billId === "b1" && r.type === "expense" && r.billTotal === 500),
    ).toBe(true);
    expect(rows[1]).toMatchObject({
      necessity: "discretionary",
      remarks: "Birthday",
      billNote: "Amazon order",
    });
  });

  test("no fees line is written when fees are 0", () => {
    const rows = billTransactions({ ...bill, fees: 0, total: 525 }, "b1", null, ids, "t");
    expect(rows.some((r) => r.billRole === "fees")).toBe(false);
  });

  test("a saved bill round-trips back into the form with its ids", () => {
    const rows = billTransactions(bill, "b1", "fees-group", ids, "t");
    const back = billFromLines(rows);
    expect(back.total).toBe(500);
    expect(back.fees).toBe(-25);
    expect(back.feesId).toBe(rows[3].id);
    expect(back.items.map((i) => i.id)).toEqual(rows.slice(0, 3).map((r) => r.id));
  });
});
