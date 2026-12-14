/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { EXTRA_LOANS, loanPayments, loanStatus } from "./loans";
import type { MasterItem, Transaction } from "./types";

const loan = EXTRA_LOANS.find((l) => l.id === "ramesh-fraud-loan")!;
const m = (id: string, name: string, parentId: string | null = null) =>
  ({ id, name, parentId, active: true, createdAt: "", updatedAt: "" }) as MasterItem;
const pay = (date: string, over: Partial<Transaction> = {}) =>
  ({
    id: date,
    date,
    type: "expense",
    groupId: "loans",
    subGroupId: "ramesh",
    paymentSourceId: "p",
    amount: 8239,
    remarks: "",
    createdBy: "u",
    createdAt: "",
    updatedAt: "",
    ...over,
  }) as Transaction;
const emiDates = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(2025, 9 + i, 12));
    return d.toISOString().slice(0, 10);
  });

describe("Ramesh fraud loan (₹2,10,000 at 24%, EMI ₹8,239)", () => {
  test("first EMI: ₹4,200 interest (2% a month), ₹4,039 principal", () => {
    const s = loanStatus(loan, [pay("2025-10-12")], "2025-10-31");
    expect(s.interestPaid).toBeCloseTo(4200, 2);
    expect(s.principalPaid).toBeCloseTo(4039, 2);
    expect(s.outstanding).toBeCloseTo(205961, 2);
  });

  test("36 EMIs clear the loan; interest is the schedule's total", () => {
    const s = loanStatus(
      loan,
      emiDates(36).map((d) => pay(d)),
      "2029-01-01",
    );
    expect(s.outstanding).toBeCloseTo(0, 2);
    expect(s.principalPaid).toBeCloseTo(210000, 2);
    // 36 × 8,239 = 2,96,604, less the ₹5.25 the last EMI overpays.
    expect(s.interestPaid).toBeCloseTo(296604 - 210000 - 5.25, 0);
  });

  test("payments are found under Loans › Ramesh fraud loan, ignoring case and spaces", () => {
    const groups = [m("loans", "Loans"), m("food", "Food")];
    const subs = [m("ramesh", "Ramesh  Fraud loan ", "loans"), m("other", "Gold Loan", "loans")];
    const txns = [pay("2025-10-12"), pay("2025-11-12", { subGroupId: "other" })];
    expect(loanPayments(loan, txns, groups, subs).map((t) => t.id)).toEqual(["2025-10-12"]);
  });

  test("…or under a sub group of another group, or a group of that name", () => {
    const groups = [m("loans", "Loans"), m("misc", "Misc"), m("own", "Ramesh fraud loan")];
    expect(
      loanPayments(loan, [pay("a", { groupId: "misc", subGroupId: "r2" })], groups, [
        m("r2", "Ramesh fraud loan", "misc"),
      ]).length,
    ).toBe(1);
    expect(
      loanPayments(loan, [pay("b", { groupId: "own", subGroupId: null })], groups, []).length,
    ).toBe(1);
  });
});
