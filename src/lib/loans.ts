import type { Loan, MasterItem, Transaction } from "./types";

/** Loan definitions (from the family's Loans sheet). EMIs are expense entries
 * under the "Loans" group, matched to a loan by its sub group name. */
export type LoanDef = Loan;

/**
 * The family's loans as they were hard-coded before loans moved into the app.
 * Only used once, to seed the "loans" collection (see seedLoans).
 */
export const LEGACY_LOANS: Loan[] = [
  {
    id: "personal",
    name: "Personal Loan",
    subGroupName: "Personal Loan",
    principal: 1500000,
    annualRate: 0.0999,
    startDate: "2026-10-10",
    method: "emi",
    note: "72 EMIs of ₹27,781 from 10 Nov 2026 · 9.99% p.a.",
  },
  {
    id: "gold",
    name: "Gold Loan",
    subGroupName: "Gold Loan",
    principal: 444600,
    annualRate: 0.0915,
    startDate: "2026-10-10",
    method: "daily",
    note: "Bullet repayment in 12 months · 9.15% p.a. on daily balance",
  },
];

/**
 * Loans added after the move into the app. Each is written once under its
 * fixed id (see seedExtraLoans); after that it is edited or removed in Net
 * Worth like any other loan, and a removed one does not come back.
 */
export const EXTRA_LOANS: Loan[] = [
  {
    id: "ramesh-fraud-loan",
    name: "Ramesh Fraud Loan",
    subGroupName: "Ramesh fraud loan",
    principal: 144222,
    annualRate: 0.24,
    startDate: "2026-11-30",
    method: "emi",
    note: "Taken 12 Sep 2025 (₹2,10,000) · EMI ₹8,239 · 24% p.a. · balance ₹1,44,222 on 30 Nov 2026",
  },
];

const DAY = 86400000;
const days = (a: string, b: string) =>
  Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / DAY));

export interface LoanStatus {
  loan: LoanDef;
  paid: number;
  principalPaid: number;
  interestPaid: number;
  accrued: number;
  outstanding: number;
  payments: Transaction[];
}

export function loanPayments(
  loan: LoanDef,
  txns: Transaction[],
  groups: MasterItem[],
  subGroups: MasterItem[],
) {
  const norm = (n: string) => n.trim().replace(/\s+/g, " ").toLowerCase();
  const target = norm(loan.subGroupName);
  const groupIds = new Set(groups.filter((g) => norm(g.name) === "loans").map((g) => g.id));
  // Normally a sub group of "Loans". If the family keeps the payments under
  // a sub group of another group, or a group of its own, with the same name,
  // those count instead.
  let subIds = new Set(
    subGroups
      .filter((s) => groupIds.has(s.parentId ?? "") && norm(s.name) === target)
      .map((s) => s.id),
  );
  let ownGroupIds = new Set<string>();
  if (subIds.size === 0) {
    subIds = new Set(subGroups.filter((s) => norm(s.name) === target).map((s) => s.id));
  }
  if (subIds.size === 0) {
    ownGroupIds = new Set(groups.filter((g) => norm(g.name) === target).map((g) => g.id));
  }
  return txns
    .filter(
      (t) =>
        t.type === "expense" &&
        ((t.subGroupId && subIds.has(t.subGroupId)) || ownGroupIds.has(t.groupId)),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Outstanding as on `asOf`, starting from `principal` on `startDate`.
 * Payments go to interest first, then principal.
 * EMI loans charge monthly interest (rate/12) per payment; daily loans accrue
 * interest on the daily closing balance (rate/365). */
export function loanStatus(loan: LoanDef, payments: Transaction[], asOf: string): LoanStatus {
  let bal = loan.principal;
  let accrued = 0;
  let principalPaid = 0;
  let interestPaid = 0;
  let last = loan.startDate;
  // The balance on startDate already reflects every payment up to and
  // including that day, so only later payments reduce it.
  const used = payments.filter((p) => p.date > loan.startDate && p.date <= asOf);
  for (const p of used) {
    const amt = Number(p.amount) || 0;
    let interest: number;
    if (loan.method === "emi") {
      interest = bal * (loan.annualRate / 12);
    } else {
      interest = accrued + bal * (loan.annualRate / 365) * days(last, p.date);
      if (p.date > last) last = p.date;
    }
    const toInterest = Math.min(amt, interest);
    const toPrincipal = Math.min(bal, amt - toInterest);
    interestPaid += toInterest;
    principalPaid += toPrincipal;
    bal -= toPrincipal;
    accrued = loan.method === "daily" ? interest - toInterest : 0;
  }
  if (loan.method === "daily" && asOf > last) {
    accrued += bal * (loan.annualRate / 365) * days(last, asOf);
  }
  return {
    loan,
    paid: used.reduce((s, p) => s + (Number(p.amount) || 0), 0),
    principalPaid,
    interestPaid,
    accrued,
    outstanding: bal + accrued,
    payments: used,
  };
}
