import type { MasterItem, Transaction } from "./types";

/** One credit-card billing cycle: purchases from start to end (inclusive). */
export interface StatementPeriod {
  start: string; // yyyy-MM-dd
  end: string; // statement (closing) date
  due: string | null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m0: number, d: number) => {
  const dt = new Date(Date.UTC(y, m0, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};
const parts = (date: string) => date.split("-").map(Number) as [number, number, number];

/** Statement date in a month; a day past the month's end falls on its last day. */
function closeDate(y: number, m0: number, day: number) {
  const last = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  return iso(y, m0, Math.min(day, last));
}

export function addDays(date: string, days: number) {
  const [y, m, d] = parts(date);
  return iso(y, m - 1, d + days);
}

/** Whole days from a to b (b later is positive). */
export function daysBetween(a: string, b: string) {
  const [ya, ma, da] = parts(a);
  const [yb, mb, db] = parts(b);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}

/** The cycle whose statement date falls in the given month (m0 is 0-based). */
function periodClosingIn(y: number, m0: number, day: number, dueDays: number | null) {
  const end = closeDate(y, m0, day);
  const start = addDays(closeDate(y, m0 - 1, day), 1);
  return { start, end, due: dueDays != null ? addDays(end, dueDays) : null };
}

/**
 * Statement cycles for a card relative to today. offset 0 is the last
 * statement already generated (on or before today), -1 the one before it,
 * and so on; +1 is the cycle still running (it closes on its end date).
 */
export function statementPeriod(
  statementDay: number,
  dueDays: number | null,
  today: string,
  offset: number,
): StatementPeriod {
  const [y, m, d] = parts(today);
  // Month of the latest statement on or before today.
  let m0 = m - 1;
  if (d < Math.min(statementDay, new Date(Date.UTC(y, m, 0)).getUTCDate())) m0 -= 1;
  return periodClosingIn(y, m0 + offset, statementDay, dueDays);
}

export function inPeriod(t: Transaction, p: StatementPeriod) {
  return t.date >= p.start && t.date <= p.end;
}

/** Card spend: expenses and investments add, income (refunds) subtracts. */
export const cardAmount = (t: Transaction) =>
  t.type === "income" ? -Number(t.amount) : Number(t.amount);

export interface CategoryTotal {
  groupId: string;
  total: number;
  transactions: Transaction[];
}

/** Total and per-group breakdown of one card's transactions in a period. */
export function statementSummary(transactions: Transaction[], cardId: string, p: StatementPeriod) {
  const rows = transactions.filter((t) => t.paymentSourceId === cardId && inPeriod(t, p));
  const byGroup = new Map<string, CategoryTotal>();
  let total = 0;
  for (const t of rows) {
    const amount = cardAmount(t);
    total += amount;
    const entry = byGroup.get(t.groupId) ?? { groupId: t.groupId, total: 0, transactions: [] };
    entry.total += amount;
    entry.transactions.push(t);
    byGroup.set(t.groupId, entry);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    total: round(total),
    transactions: rows,
    categories: [...byGroup.values()]
      .map((c) => ({ ...c, total: round(c.total) }))
      .sort((a, b) => b.total - a.total),
  };
}

/** Credit cards that have a statement day set. */
export const statementCards = (sources: MasterItem[]) =>
  sources.filter((s) => s.kind === "Credit Card" && s.statementDay);

/**
 * Statement settings given when the feature was added, applied once to the
 * matching payment sources (by name) when they have none yet.
 */
export const CARD_DEFAULTS: Array<{
  name: string;
  statementDay: number;
  dueDays: number;
  ownerEmail: string;
}> = [
  { name: "ICICI-CC(MK)", statementDay: 20, dueDays: 18, ownerEmail: "muralik0909@gmail.com" },
  { name: "ICICI-CC(RG)", statementDay: 4, dueDays: 18, ownerEmail: "gatlarajeshwari09@gmail.com" },
  { name: "Amazon Card", statementDay: 20, dueDays: 18, ownerEmail: "muralik0909@gmail.com" },
  { name: "Swiggy Card", statementDay: 23, dueDays: 20, ownerEmail: "muralik0909@gmail.com" },
  { name: "Axis Card", statementDay: 12, dueDays: 20, ownerEmail: "muralik0909@gmail.com" },
];
