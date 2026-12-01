import type { Necessity, Transaction } from "./types";

/** Expense group that holds every bill's fees line (fees, charges, cashback). */
export const FEES_GROUP_NAME = "Fees & adjustments";

export interface BillItemInput {
  /** Set when the line is already saved. */
  id?: string;
  groupId: string;
  subGroupId: string | null;
  includesId: string | null;
  necessity: Necessity | null;
  amount: number;
  remarks: string;
}

export interface BillInput {
  date: string;
  paymentSourceId: string;
  total: number;
  note: string;
  items: BillItemInput[];
  /** Signed: positive for fees and charges, negative for cashback and discounts. */
  fees: number;
  /** Set when the fees line is already saved. */
  feesId?: string;
  createdBy: string;
  createdByName: string | null;
}

/** Works in paise so 0.1 + 0.2 style rounding never blocks a save. */
const paise = (n: number) => Math.round(n * 100);

/** Bill total minus item lines minus fees: what is still to be allocated. */
export function billRemaining(total: number, items: number[], fees: number): number {
  const left = paise(total) - items.reduce((s, a) => s + paise(a), 0) - paise(fees);
  return left / 100;
}

/** Problems that stop a bill from being saved; empty when it is valid. */
export function billErrors(bill: BillInput): string[] {
  const errors: string[] = [];
  if (!bill.date) errors.push("Enter the bill date.");
  if (!bill.paymentSourceId) errors.push("Choose a payment source.");
  if (!Number.isFinite(bill.total) || bill.total <= 0)
    errors.push("Enter the bill total (more than 0).");
  if (bill.items.length === 0) errors.push("Add at least one item line.");
  bill.items.forEach((item, i) => {
    if (!item.groupId) errors.push(`Line ${i + 1}: choose a group.`);
    if (!Number.isFinite(item.amount) || item.amount <= 0)
      errors.push(`Line ${i + 1}: amount must be more than 0.`);
  });
  if (!Number.isFinite(bill.fees)) errors.push("Fees must be a number, e.g. 15 or -40.");
  if (errors.length === 0) {
    const left = billRemaining(
      bill.total,
      bill.items.map((i) => i.amount),
      bill.fees,
    );
    if (left !== 0) errors.push(`Lines do not add up to the total: ₹${left.toFixed(2)} left.`);
  }
  return errors;
}

/** The lines of one bill, items first and the fees line last. */
export function billLines(transactions: Transaction[], billId: string): Transaction[] {
  return transactions
    .filter((t) => t.billId === billId)
    .sort(
      (a, b) =>
        Number(a.billRole === "fees") - Number(b.billRole === "fees") ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
}

/** Rebuilds the form input from a saved bill's lines. */
export function billFromLines(lines: Transaction[]): BillInput {
  const first = lines[0];
  const fees = lines.find((l) => l.billRole === "fees");
  const items = lines.filter((l) => l.billRole !== "fees");
  const sum = lines.reduce((s, l) => s + paise(Number(l.amount)), 0) / 100;
  return {
    date: first.date,
    paymentSourceId: first.paymentSourceId,
    total: Number(first.billTotal ?? sum),
    note: first.billNote ?? "",
    items: items.map((l) => ({
      id: l.id,
      groupId: l.groupId,
      subGroupId: l.subGroupId ?? null,
      includesId: l.includesId ?? null,
      necessity: l.necessity ?? null,
      amount: Number(l.amount),
      remarks: l.remarks ?? "",
    })),
    fees: fees ? Number(fees.amount) : 0,
    feesId: fees?.id,
    createdBy: first.createdBy,
    createdByName: first.createdByName ?? null,
  };
}

/**
 * The transactions to write for a bill. A fees line is written only when the
 * fees are not 0. `newId` supplies ids for lines that are not saved yet.
 */
export function billTransactions(
  bill: BillInput,
  billId: string,
  feesGroupId: string | null,
  newId: () => string,
  at: string,
): Transaction[] {
  const common = {
    date: bill.date,
    type: "expense" as const,
    paymentSourceId: bill.paymentSourceId,
    billId,
    billTotal: bill.total,
    billNote: bill.note.trim().slice(0, 500) || null,
    createdBy: bill.createdBy,
    createdByName: bill.createdByName,
    createdAt: at,
    updatedAt: at,
  };
  const rows: Transaction[] = bill.items.map((item) => ({
    ...common,
    id: item.id ?? newId(),
    groupId: item.groupId,
    subGroupId: item.subGroupId,
    includesId: item.includesId,
    necessity: item.necessity,
    amount: item.amount,
    remarks: item.remarks.trim().slice(0, 500),
    billRole: "item",
  }));
  if (paise(bill.fees) !== 0) {
    if (!feesGroupId) throw new Error(`The "${FEES_GROUP_NAME}" group is missing.`);
    rows.push({
      ...common,
      id: bill.feesId ?? newId(),
      groupId: feesGroupId,
      subGroupId: null,
      includesId: null,
      necessity: null,
      amount: bill.fees,
      remarks: "",
      billRole: "fees",
    });
  }
  return rows;
}
