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

describe("Ramesh fraud loan (₹1,44,222 on 30 Nov 2026, 24%, EMI ₹8,239)", () => {
  test("payments on or before the balance date are already in the balance", () => {
    const s = loanStatus(
      loan,
      [pay("2026-10-12"), pay("2026-11-12"), pay("2026-11-30")],
      "2026-12-01",
    );
    expect(s.paid).toBe(0);
    expect(s.outstanding).toBe(144222);
  });

  test("next EMI: 2% interest on ₹1,44,222, the rest reduces principal", () => {
    const s = loanStatus(loan, [pay("2026-11-12"), pay("2026-12-12")], "2026-12-31");
    expect(s.paid).toBe(8239);
    expect(s.interestPaid).toBeCloseTo(2884.44, 2);
    expect(s.principalPaid).toBeCloseTo(5354.56, 2);
    expect(s.outstanding).toBeCloseTo(138867.44, 2);
  });

  test("the remaining EMIs clear the loan", () => {
    const dates = Array.from({ length: 22 }, (_, i) =>
      new Date(Date.UTC(2026, 11 + i, 12)).toISOString().slice(0, 10),
    );
    const s = loanStatus(
      loan,
      dates.map((d) => pay(d)),
      "2029-01-01",
    );
    expect(s.outstanding).toBeCloseTo(0, 2);
    expect(s.principalPaid).toBeCloseTo(144222, 2);
  });

  test("payments are found under Loans › Ramesh fraud loan, ignoring case and spaces", () => {
    const groups = [m("loans", "Loans"), m("food", "Food")];
    const subs = [m("ramesh", "Ramesh  Fraud loan ", "loans"), m("other", "Gold Loan", "loans")];
    const txns = [pay("2026-12-12"), pay("2027-01-12", { subGroupId: "other" })];
    expect(loanPayments(loan, txns, groups, subs).map((t) => t.id)).toEqual(["2026-12-12"]);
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
