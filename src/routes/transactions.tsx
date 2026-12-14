import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Download, Pencil, Plus, Receipt, Trash2, Upload } from "lucide-react";
import { PageHeader } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useApp } from "@/lib/store";
import { signedInvestment } from "@/lib/investment";
import {
  inr,
  normalizeDate,
  quickRange,
  shortDate,
  todayISO,
  type QuickRange,
} from "@/lib/format";
import { NECESSITY_GROUPS } from "@/lib/seed";
import type { Necessity, Transaction, TransactionType } from "@/lib/types";
import { buildTransactionsWorkbook, downloadBlob, readWorkbookRows } from "@/lib/excel";
import { findSavedDuplicates } from "@/lib/duplicates";
import { can } from "@/lib/permissions";
import { dueOccurrences } from "@/lib/recurring";
import { BillForm } from "@/components/BillForm";
import { billFromLines, billLines, type BillInput } from "@/lib/bill";

/** The type and payment source of the last entry added on this device. */
const LAST_ENTRY_KEY = "spendwise:last-entry";

function readLastEntry(): { type?: TransactionType; paymentSourceId?: string } {
  try {
    return JSON.parse(window.localStorage.getItem(LAST_ENTRY_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

function writeLastEntry(type: TransactionType, paymentSourceId: string) {
  try {
    window.localStorage.setItem(LAST_ENTRY_KEY, JSON.stringify({ type, paymentSourceId }));
  } catch {
    // Storage can be unavailable (private mode); remembering is only a convenience.
  }
}

export const Route = createFileRoute("/transactions")({
  head: () => ({
    meta: [
      { title: "Transactions — SpendWise" },
      {
        name: "description",
        content: "Add, edit, search and filter income and expense transactions.",
      },
      { property: "og:title", content: "Transactions — SpendWise" },
      { property: "og:description", content: "Record and search every income and expense entry." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: TransactionsPage,
});

type FormValues = {
  date: string;
  type: TransactionType;
  groupId: string;
  subGroupId: string;
  includesId: string;
  necessity: "" | Necessity;
  paymentSourceId: string;
  amount: string;
  remarks: string;
  createdBy: string;
};

const emptyValues: FormValues = {
  date: todayISO(),
  type: "expense",
  groupId: "",
  subGroupId: "",
  includesId: "",
  necessity: "",
  paymentSourceId: "",
  amount: "",
  remarks: "",
  createdBy: "",
};

const QUICK_RANGES: { key: QuickRange | null; label: string }[] = [
  { key: "thisWeek", label: "This week" },
  { key: "lastWeek", label: "Last week" },
  { key: "thisMonth", label: "This month" },
  { key: null, label: "All dates" },
];

const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

const normalizeHeader = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      row.push(cell);
      cell = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) {
        records.push(row);
      }
      row = [];
      cell = "";
      continue;
    }

    cell += char;
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.trim() !== "")) {
      records.push(row);
    }
  }

  return records;
}

function TransactionsPage() {
  const {
    transactions,
    masters,
    members,
    saveTransaction,
    bulkImportTransactions,
    deleteTransaction,
    restoreTransaction,
    deleteBill,
    restoreBill,
    recurring,
    user,
  } = useApp(
    useShallow((state) => ({
      transactions: state.transactions,
      masters: state.masters,
      members: state.members,
      saveTransaction: state.saveTransaction,
      bulkImportTransactions: state.bulkImportTransactions,
      deleteTransaction: state.deleteTransaction,
      restoreTransaction: state.restoreTransaction,
      deleteBill: state.deleteBill,
      restoreBill: state.restoreBill,
      recurring: state.recurring,
      user: state.user,
    })),
  );
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [busy, setBusy] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const [billEditing, setBillEditing] = useState<{ id: string; input: BillInput } | null>(null);
  const [billDefaultSource, setBillDefaultSource] = useState("");
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | TransactionType>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [userFilter, setUserFilter] = useState("");

  const form = useForm<FormValues>({ defaultValues: emptyValues });
  const type = form.watch("type");
  const groupId = form.watch("groupId");
  const subGroupId = form.watch("subGroupId");

  const groups =
    type === "income"
      ? masters.incomeGroups
      : type === "investment"
        ? masters.investmentGroups
        : masters.expenseGroups;
  const subGroups = (
    type === "income"
      ? masters.incomeSubGroups
      : type === "investment"
        ? masters.investmentSubGroups
        : masters.expenseSubGroups
  ).filter((s) => s.parentId === groupId);
  const includesOptions =
    type === "expense" ? masters.expenseIncludes.filter((i) => i.parentId === subGroupId) : [];
  const showNecessity =
    type === "expense" &&
    NECESSITY_GROUPS.includes(masters.expenseGroups.find((g) => g.id === groupId)?.name ?? "");

  const nameOf = useMemo(() => {
    const map = new Map<string, string>();
    Object.values(masters)
      .flat()
      .forEach((m) => map.set(m.id, m.name));
    return (id: string | null) => (id ? (map.get(id) ?? "—") : "—");
  }, [masters]);

  const memberName = useMemo(() => {
    const map = new Map<string, string>();
    members.forEach((m) => map.set(m.id, m.displayName || m.email || "Member"));
    if (user) map.set(user.uid, user.displayName || user.email || "You");
    return (t: Transaction) => map.get(t.createdBy) || t.createdByName || "Unknown";
  }, [members, user]);

  const memberOptions = useMemo(() => {
    const map = new Map<string, string>();
    members.forEach((m) => map.set(m.id, m.displayName || m.email || "Member"));
    transactions.forEach((t) => {
      if (t.createdBy && !map.has(t.createdBy)) map.set(t.createdBy, t.createdByName || "Unknown");
    });
    if (user) map.set(user.uid, user.displayName || user.email || "You");
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [members, transactions, user]);

  const allGroupNames = useMemo(
    () =>
      [...masters.expenseGroups, ...masters.incomeGroups, ...masters.investmentGroups].map(
        (g) => g.name,
      ),
    [masters.expenseGroups, masters.incomeGroups, masters.investmentGroups],
  );

  const allSubGroupNames = useMemo(
    () =>
      masters.expenseSubGroups
        .concat(masters.incomeSubGroups, masters.investmentSubGroups)
        .map((g) => g.name),
    [masters.expenseSubGroups, masters.incomeSubGroups, masters.investmentSubGroups],
  );

  const allPaymentSourceNames = useMemo(
    () => masters.paymentSources.map((s) => s.name),
    [masters.paymentSources],
  );

  const allMemberNames = useMemo(() => memberOptions.map((m) => m.name), [memberOptions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((t) => {
      if (typeFilter !== "all" && t.type !== typeFilter) return false;
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      if (groupFilter && t.groupId !== groupFilter) return false;
      if (sourceFilter && t.paymentSourceId !== sourceFilter) return false;
      if (userFilter && t.createdBy !== userFilter) return false;
      if (!q) return true;
      return [
        t.date,
        String(t.amount),
        t.remarks,
        t.billNote ?? "",
        memberName(t),
        nameOf(t.groupId),
        nameOf(t.subGroupId),
        nameOf(t.paymentSourceId),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [
    transactions,
    search,
    typeFilter,
    from,
    to,
    groupFilter,
    sourceFilter,
    userFilter,
    nameOf,
    memberName,
  ]);

  const totals = useMemo(() => {
    let income = 0;
    let expense = 0;
    let investment = 0;
    filtered.forEach((t) => {
      if (t.type === "income") income += Number(t.amount);
      else if (t.type === "investment")
        investment += signedInvestment(nameOf(t.subGroupId), Number(t.amount));
      else expense += Number(t.amount);
    });
    return { income, expense, investment };
  }, [filtered, nameOf]);

  const openNew = () => {
    setEditing(null);
    const last = readLastEntry();
    const type: TransactionType =
      last.type === "income" || last.type === "investment" ? last.type : "expense";
    const paymentSourceId = masters.paymentSources.some((p) => p.id === last.paymentSourceId)
      ? (last.paymentSourceId as string)
      : "";
    // A fresh date each time: the page may have been open since yesterday.
    form.reset({
      ...emptyValues,
      date: todayISO(),
      type,
      paymentSourceId,
      createdBy: user?.uid ?? "",
    });
    setOpen(true);
  };

  const openBill = () => {
    const last = readLastEntry();
    setBillDefaultSource(
      masters.paymentSources.some((p) => p.id === last.paymentSourceId)
        ? (last.paymentSourceId as string)
        : "",
    );
    setBillEditing(null);
    setBillOpen(true);
  };

  const openEdit = (t: Transaction) => {
    if (t.billId) {
      // A bill line is always edited with the rest of its bill, so the
      // lines keep adding up to the bill total.
      setBillEditing({ id: t.billId, input: billFromLines(billLines(transactions, t.billId)) });
      setBillOpen(true);
      return;
    }
    setEditing(t);
    form.reset({
      date: t.date,
      type: t.type,
      groupId: t.groupId,
      subGroupId: t.subGroupId ?? "",
      includesId: t.includesId ?? "",
      necessity: t.necessity ?? "",
      paymentSourceId: t.paymentSourceId,
      amount: String(t.amount),
      remarks: t.remarks ?? "",
      createdBy: t.createdBy ?? user?.uid ?? "",
    });
    setOpen(true);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    const amount = Number(values.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Enter a valid amount");
      return;
    }
    setBusy(true);
    try {
      const owner = memberOptions.find((m) => m.id === values.createdBy);
      await saveTransaction(
        {
          date: values.date,
          type: values.type,
          groupId: values.groupId,
          subGroupId: values.subGroupId || null,
          includesId: values.type === "expense" ? values.includesId || null : null,
          necessity: values.type === "expense" ? values.necessity || null : null,
          paymentSourceId: values.paymentSourceId,
          amount,
          remarks: values.remarks.trim().slice(0, 500),
          createdBy: values.createdBy || user?.uid,
          createdByName: owner?.name ?? user?.displayName ?? user?.email ?? null,
        },
        editing?.id,
      );
      if (!editing) writeLastEntry(values.type, values.paymentSourceId);
      toast.success(editing ? "Transaction updated" : "Transaction added");
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save transaction");
    } finally {
      setBusy(false);
    }
  });

  const canDelete = can(user?.role, "delete");
  const canWrite = can(user?.role, "write");
  const dueCount = useMemo(
    () => dueOccurrences(recurring, transactions, todayISO()).length,
    [recurring, transactions],
  );

  const removeBillWithUndo = async (billId: string) => {
    const count = billLines(transactions, billId).length;
    if (!window.confirm(`This entry is part of a bill. Delete the whole bill (${count} lines)?`)) {
      return;
    }
    let removed: Transaction[];
    try {
      removed = await deleteBill(billId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete bill");
      return;
    }
    const total = removed[0]?.billTotal ?? removed.reduce((s, l) => s + Number(l.amount), 0);
    toast.success(`Deleted bill of ${inr(Number(total))} (${removed.length} lines)`, {
      duration: 8000,
      action: {
        label: "Undo",
        onClick: () => {
          restoreBill(removed)
            .then(() => toast.success("Bill restored"))
            .catch((error) =>
              toast.error(error instanceof Error ? error.message : "Could not restore bill"),
            );
        },
      },
    });
  };

  const removeWithUndo = async (t: Transaction) => {
    if (t.billId) return removeBillWithUndo(t.billId);
    try {
      await deleteTransaction(t.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete transaction");
      return;
    }
    toast.success(`Deleted ${inr(Number(t.amount))} on ${shortDate(t.date)}`, {
      duration: 8000,
      action: {
        label: "Undo",
        onClick: () => {
          restoreTransaction(t)
            .then(() => toast.success("Transaction restored"))
            .catch((error) =>
              toast.error(error instanceof Error ? error.message : "Could not restore transaction"),
            );
        },
      },
    });
  };

  const exportTemplate = async () => {
    const helperLines = [
      "# Groups: " + allGroupNames.join(" | "),
      "# Sub groups: " + allSubGroupNames.join(" | "),
      "# Payment sources: " + allPaymentSourceNames.join(" | "),
      "# Entry by: " + allMemberNames.join(" | "),
      "# Date: yyyy-mm-dd preferred; dd/mm/yyyy, dd-mm-yyyy and 31 Jul 2026 also work.",
      "# Split bills: give every line of one bill the same Bill ID; Bill line is item or fees (only fees may be negative).",
      "",
    ];
    const header = [
      "Date",
      "Type",
      "Group",
      "Sub group",
      "Includes",
      "Necessity",
      "Payment source",
      "Amount",
      "Remarks",
      "Entry by",
    ];
    const exampleRows = [
      [
        todayISO(),
        "expense",
        "Outside food",
        "Online orders",
        "Munchies",
        "discretionary",
        "Swiggy Card",
        "250",
        "Evening order",
        user?.displayName || "",
      ],
      [
        todayISO(),
        "income",
        "Income",
        "Salary",
        "",
        "",
        "ICICI-MK",
        "12000",
        "Salary credit",
        user?.displayName || "",
      ],
    ];
    const csv = [
      ...helperLines,
      header.join(","),
      ...exampleRows.map((row) =>
        row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(","),
      ),
    ].join("\n");

    void csv;
    const blob = await buildTransactionsWorkbook(exampleRows, excelLists());
    downloadBlob(blob, `spendwise-template-${todayISO()}.xlsx`);
  };

  const excelLists = () => {
    const allGroups = [
      ...masters.expenseGroups,
      ...masters.incomeGroups,
      ...masters.investmentGroups,
    ];
    const allSubs = [
      ...masters.expenseSubGroups,
      ...masters.incomeSubGroups,
      ...masters.investmentSubGroups,
    ];
    const gName = new Map(allGroups.map((g) => [g.id, g.name]));
    const subPairs: [string, string][] = allSubs.flatMap((s) => {
      const parentName = s.parentId ? gName.get(s.parentId) : undefined;
      return parentName ? [[parentName, s.name] as [string, string]] : [];
    });
    const subById = new Map(masters.expenseSubGroups.map((s) => [s.id, s]));
    const incTriples: [string, string, string][] = masters.expenseIncludes
      .map((i) => {
        const s = i.parentId ? subById.get(i.parentId) : undefined;
        const g = s?.parentId ? gName.get(s.parentId) : undefined;
        return s && g ? ([g, s.name, i.name] as [string, string, string]) : null;
      })
      .filter((x): x is [string, string, string] => !!x);
    return {
      groups: allGroupNames,
      subGroups: subPairs,
      includes: incTriples,
      paymentSources: allPaymentSourceNames,
      members: allMemberNames,
    };
  };

  const exportExcel = async () => {
    const rows = [...filtered]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((t) => [
        t.date,
        t.type,
        nameOf(t.groupId),
        t.subGroupId ? nameOf(t.subGroupId) : "",
        t.includesId ? nameOf(t.includesId) : "",
        t.necessity ?? "",
        nameOf(t.paymentSourceId),
        Number(t.amount),
        t.remarks ?? "",
        memberName(t),
        t.billId ?? "",
        t.billNote ?? "",
        t.billRole ?? "",
      ]);
    const blob = await buildTransactionsWorkbook(rows, excelLists());
    downloadBlob(blob, `spendwise-transactions-${todayISO()}.xlsx`);
  };

  const importCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      setImporting(true);
      const isXlsx = /\.xlsx$/i.test(file.name);
      const rows = (
        isXlsx ? await readWorkbookRows(file) : parseCsvRecords(await file.text())
      ).filter((record) => record.some((value) => value.trim() !== ""));
      const dataRows = rows.filter((record) => !record[0].trim().startsWith("#"));
      if (dataRows.length < 2) throw new Error("This file does not contain any transaction rows.");

      const header = dataRows[0].map((value) => normalizeHeader(value));
      const findColumn = (names: string[]) => {
        const idx = header.findIndex((value) => names.some((name) => value === name));
        if (idx === -1) throw new Error(`Missing required column: ${names.join(" or ")}.`);
        return idx;
      };

      const dateIndex = findColumn(["date"]);
      const typeIndex = findColumn(["type"]);
      const groupIndex = findColumn(["group", "groupname"]);
      const subGroupIndex = findColumn(["subgroup", "subgroupname"]);
      const paymentSourceIndex = findColumn(["paymentsource", "paymentsourcename"]);
      const amountIndex = findColumn(["amount"]);
      const remarksIndex = findColumn(["remarks"]);
      const entryByIndex = header.findIndex((value) => value === "entryby");
      const includesIndex = header.findIndex((value) => value === "includes");
      const necessityIndex = header.findIndex((value) => value === "necessity" || value === "tag");
      const billIdIndex = header.findIndex((value) => value === "billid");
      const billNoteIndex = header.findIndex((value) => value === "billnote");
      const billLineIndex = header.findIndex((value) => value === "billline");

      const groupLookup = new Map<string, string>();
      masters.expenseGroups.forEach((item) => {
        groupLookup.set(`expense:${item.name.trim().toLowerCase()}`, item.id);
      });
      masters.incomeGroups.forEach((item) => {
        groupLookup.set(`income:${item.name.trim().toLowerCase()}`, item.id);
      });
      masters.investmentGroups.forEach((item) => {
        groupLookup.set(`investment:${item.name.trim().toLowerCase()}`, item.id);
      });

      const subGroupLookup = new Map<string, string>();
      masters.expenseSubGroups.forEach((item) => {
        subGroupLookup.set(`expense:${item.name.trim().toLowerCase()}`, item.id);
      });
      masters.incomeSubGroups.forEach((item) => {
        subGroupLookup.set(`income:${item.name.trim().toLowerCase()}`, item.id);
      });
      masters.investmentSubGroups.forEach((item) => {
        subGroupLookup.set(`investment:${item.name.trim().toLowerCase()}`, item.id);
      });

      const includesLookup = new Map<string, string>();
      masters.expenseIncludes.forEach((item) => {
        includesLookup.set(item.name.trim().toLowerCase(), item.id);
      });

      const paymentSourceLookup = new Map<string, string>();
      masters.paymentSources.forEach((item) => {
        paymentSourceLookup.set(item.name.trim().toLowerCase(), item.id);
      });

      const memberLookup = new Map<string, string>();
      memberOptions.forEach((member) => {
        memberLookup.set(member.name.trim().toLowerCase(), member.id);
      });

      const records = dataRows.slice(1).map((record, index) => {
        const row = index + 2;
        const rawDate = record[dateIndex]?.trim();
        const type = record[typeIndex]?.trim().toLowerCase();
        const groupName = record[groupIndex]?.trim();
        const subGroupName = record[subGroupIndex]?.trim();
        const paymentSourceName = record[paymentSourceIndex]?.trim();
        const amount = Number(record[amountIndex]?.trim());
        const remarks = record[remarksIndex]?.trim() ?? "";
        const entryByName = entryByIndex >= 0 ? (record[entryByIndex]?.trim() ?? "") : "";
        const includesName = includesIndex >= 0 ? (record[includesIndex]?.trim() ?? "") : "";
        const necessityRaw =
          necessityIndex >= 0 ? (record[necessityIndex]?.trim().toLowerCase() ?? "") : "";
        const billId = billIdIndex >= 0 ? (record[billIdIndex]?.trim() ?? "") : "";
        const billNote = billNoteIndex >= 0 ? (record[billNoteIndex]?.trim() ?? "") : "";
        const billLineRaw =
          billLineIndex >= 0 ? (record[billLineIndex]?.trim().toLowerCase() ?? "") : "";
        const billRole = billId ? (billLineRaw === "fees" ? "fees" : "item") : null;

        const date = normalizeDate(rawDate);
        if (!date) {
          throw new Error(
            `Row ${row}: could not read the date "${rawDate ?? ""}". Use yyyy-mm-dd, dd/mm/yyyy or 31 Jul 2026.`,
          );
        }
        if (type !== "income" && type !== "expense" && type !== "investment") {
          throw new Error(`Row ${row}: type must be income, expense or investment.`);
        }
        if (billRole === "fees") {
          if (type !== "expense" || !Number.isFinite(amount) || amount === 0) {
            throw new Error(`Row ${row}: a bill's fees line must be an expense and not 0.`);
          }
        } else if (!Number.isFinite(amount) || amount <= 0) {
          throw new Error(`Row ${row}: amount must be greater than zero.`);
        }
        if (billId && type !== "expense") {
          throw new Error(`Row ${row}: split bills can only hold expenses.`);
        }

        const groupId = groupLookup.get(`${type}:${groupName.trim().toLowerCase()}`);
        if (!groupId) {
          throw new Error(
            `Row ${row}: group "${groupName}" was not found in your configured ${type} masters.`,
          );
        }

        const paymentSourceId = paymentSourceLookup.get(paymentSourceName.trim().toLowerCase());
        if (!paymentSourceId) {
          throw new Error(
            `Row ${row}: payment source "${paymentSourceName}" was not found in your configured masters.`,
          );
        }

        const subGroupId = subGroupName
          ? (subGroupLookup.get(`${type}:${subGroupName.trim().toLowerCase()}`) ?? null)
          : null;

        const createdBy = entryByName
          ? (memberLookup.get(entryByName.trim().toLowerCase()) ?? user?.uid ?? "")
          : (user?.uid ?? "");

        return {
          date,
          type,
          groupId,
          subGroupId,
          includesId: includesName
            ? (includesLookup.get(includesName.toLowerCase()) ?? null)
            : null,
          necessity:
            necessityRaw === "essential" || necessityRaw === "discretionary"
              ? (necessityRaw as Necessity)
              : null,
          paymentSourceId,
          amount,
          remarks,
          createdBy,
          createdByName: entryByName || user?.displayName || user?.email || "Unknown",
          billId: billId || null,
          billRole,
          billNote: billNote.slice(0, 500) || null,
          billTotal: null as number | null,
        } satisfies Partial<Transaction>;
      });

      // A bill's total is the sum of its lines in the file.
      const billTotals = new Map<string, number>();
      records.forEach((r) => {
        if (r.billId) billTotals.set(r.billId, (billTotals.get(r.billId) ?? 0) + r.amount);
      });
      for (const [id, sum] of billTotals) {
        if (Math.round(sum * 100) <= 0) {
          throw new Error(`Bill "${id}": its lines must add up to more than 0.`);
        }
      }
      records.forEach((r) => {
        if (r.billId) r.billTotal = Math.round((billTotals.get(r.billId) ?? 0) * 100) / 100;
      });

      // Re-importing the same sheet is the most common way to double-count.
      const duplicates = new Set(findSavedDuplicates(transactions, records));
      let toImport = records;
      if (duplicates.size > 0) {
        const fresh = records.length - duplicates.size;
        const skip = window.confirm(
          `${duplicates.size} of ${records.length} rows match entries that are already saved ` +
            `(same date, type, group, sub group, payment source, amount and remarks).\n\n` +
            `OK: skip those and import the other ${fresh}.\nCancel: stop, import nothing.`,
        );
        if (!skip) {
          toast.info("Import cancelled. Nothing was saved.");
          return;
        }
        toImport = records.filter((_, i) => !duplicates.has(i));
        if (toImport.length === 0) {
          toast.info("Every row is already saved. Nothing new to import.");
          return;
        }
      }

      const before = useApp.getState().transactions.length;
      try {
        await bulkImportTransactions(toImport);
      } catch (error) {
        const saved = useApp.getState().transactions.length - before;
        throw new Error(
          `Import stopped after saving ${saved} of ${toImport.length} rows: ` +
            `${error instanceof Error ? error.message : "a write failed"}. ` +
            `Importing the same file again will skip the rows that saved.`,
        );
      }
      const skipped = duplicates.size ? `, skipped ${duplicates.size} already saved` : "";
      toast.success(
        `Imported ${toImport.length} transaction${toImport.length === 1 ? "" : "s"}${skipped}`,
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not import file");
    } finally {
      setImporting(false);
      if (event.target) event.target.value = "";
    }
  };

  return (
    <>
      <PageHeader
        title="Transactions"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={exportTemplate}>
              <Download className="mr-1 h-4 w-4" /> Excel template
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={exportExcel}
              disabled={filtered.length === 0}
            >
              <Download className="mr-1 h-4 w-4" /> Export Excel
            </Button>
            {canWrite && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
                disabled={importing}
              >
                <Upload className="mr-1 h-4 w-4" />{" "}
                {importing ? "Importing…" : "Import Excel / CSV"}
              </Button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={importCsv}
            />
            {canWrite && (
              <Button size="sm" variant="outline" onClick={openBill}>
                <Receipt className="mr-1 h-4 w-4" /> Split bill
              </Button>
            )}
            {canWrite && (
              <Button size="sm" onClick={openNew}>
                <Plus className="mr-1 h-4 w-4" /> New
              </Button>
            )}
          </div>
        }
      />
      {canWrite && dueCount > 0 && (
        <Link
          to="/recurring"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm hover:bg-primary/10"
        >
          <span>
            <span className="font-semibold">
              {dueCount} recurring entr{dueCount === 1 ? "y is" : "ies are"} due
            </span>{" "}
            <span className="text-muted-foreground">(rent, EMIs, SIPs…)</span>
          </span>
          <span className="font-medium text-primary">Review and post →</span>
        </Link>
      )}
      <div className="card-surface grid gap-3 p-4 md:grid-cols-3 lg:grid-cols-6">
        <Input
          placeholder="Search remarks, amount, category…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="md:col-span-3 lg:col-span-2"
        />
        <select
          className={selectClass}
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
        >
          <option value="all">All types</option>
          <option value="income">Income</option>
          <option value="expense">Expense</option>
          <option value="investment">Investment</option>
        </select>
        <select
          className={selectClass}
          value={groupFilter}
          onChange={(e) => setGroupFilter(e.target.value)}
        >
          <option value="">All categories</option>
          {[...masters.expenseGroups, ...masters.incomeGroups, ...masters.investmentGroups].map(
            (g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ),
          )}
        </select>
        <select
          className={selectClass}
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
        >
          <option value="">All sources</option>
          {masters.paymentSources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select
          className={selectClass}
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
        >
          <option value="">All users</option>
          {memberOptions.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <div className="flex gap-2">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Quick date range">
        {QUICK_RANGES.map(({ key, label }) => {
          const r = key ? quickRange(key) : { from: "", to: "" };
          const active = from === r.from && to === r.to;
          return (
            <Button
              key={label}
              size="sm"
              variant={active ? "default" : "outline"}
              aria-pressed={active}
              onClick={() => {
                setFrom(r.from);
                setTo(r.to);
              }}
            >
              {label}
            </Button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap gap-4 text-sm text-muted-foreground">
        <span>{filtered.length} entries</span>
        <span className="text-success">Income {inr(totals.income)}</span>
        <span className="text-destructive">Expense {inr(totals.expense)}</span>
        <span className="text-primary">Investments (net) {inr(totals.investment)}</span>
      </div>

      <section className="card-surface mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">Date</th>
              <th className="px-4 py-2.5 font-medium">Type</th>
              <th className="px-4 py-2.5 font-medium">Category</th>
              <th className="px-4 py-2.5 font-medium">Tag</th>
              <th className="px-4 py-2.5 font-medium">Source</th>
              <th className="px-4 py-2.5 font-medium">User</th>
              <th className="px-4 py-2.5 font-medium">Remarks</th>
              <th className="px-4 py-2.5 text-right font-medium">Amount</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {filtered.map((t) => (
              <tr key={t.id} className="border-t border-border">
                <td className="whitespace-nowrap px-4 py-3">{shortDate(t.date)}</td>
                <td className="px-4 py-3 capitalize">{t.type}</td>
                <td className="px-4 py-3">
                  {nameOf(t.groupId)}
                  <span className="text-muted-foreground"> · {nameOf(t.subGroupId)}</span>
                  {t.includesId && (
                    <span className="text-muted-foreground"> · {nameOf(t.includesId)}</span>
                  )}
                </td>
                <td className="px-4 py-3 capitalize text-muted-foreground">{t.necessity ?? "—"}</td>
                <td className="px-4 py-3">{nameOf(t.paymentSourceId)}</td>
                <td className="whitespace-nowrap px-4 py-3">{memberName(t)}</td>
                <td className="max-w-[16rem] truncate px-4 py-3 text-muted-foreground">
                  {t.billId && (
                    <span
                      className="mr-1.5 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"
                      title={`Part of a bill of ${inr(Number(t.billTotal ?? 0))}`}
                    >
                      Bill {inr(Number(t.billTotal ?? 0))}
                    </span>
                  )}
                  {[t.billNote, t.remarks].filter(Boolean).join(" · ")}
                </td>
                <td
                  className={`num px-4 py-3 text-right font-medium ${
                    t.type === "income" ? "text-success" : "text-destructive"
                  }`}
                >
                  {inr(Number(t.amount))}
                </td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-1">
                    {canWrite && (
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => openEdit(t)}
                        aria-label="Edit"
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    )}
                    {canDelete && (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Delete"
                        onClick={() => removeWithUndo(t)}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={9} className="px-4 py-12 text-center text-muted-foreground">
                  No transactions match your filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit transaction" : "New transaction"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="date">Date</Label>
              <Input id="date" type="date" {...form.register("date", { required: true })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="type">Type</Label>
              <select
                id="type"
                className={selectClass}
                {...form.register("type", {
                  onChange: () =>
                    form.reset({
                      ...form.getValues(),
                      groupId: "",
                      subGroupId: "",
                      includesId: "",
                      necessity: "",
                    }),
                })}
              >
                <option value="expense">Expense</option>
                <option value="income">Income</option>
                <option value="investment">Investment</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="groupId">
                {type === "income"
                  ? "Income group"
                  : type === "investment"
                    ? "Investment group"
                    : "Expense group"}
              </Label>
              <select
                id="groupId"
                className={selectClass}
                {...form.register("groupId", { required: true })}
              >
                <option value="">Select…</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="subGroupId">Sub group</Label>
              <select
                id="subGroupId"
                className={selectClass}
                {...form.register("subGroupId", {
                  onChange: () => form.setValue("includesId", ""),
                })}
              >
                <option value="">Select…</option>
                {subGroups.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            {includesOptions.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="includesId">Includes</Label>
                <select id="includesId" className={selectClass} {...form.register("includesId")}>
                  <option value="">Select…</option>
                  {includesOptions.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {showNecessity && (
              <div className="space-y-1.5">
                <Label htmlFor="necessity">Essential or discretionary</Label>
                <select id="necessity" className={selectClass} {...form.register("necessity")}>
                  <option value="">Not specified</option>
                  <option value="essential">Essential</option>
                  <option value="discretionary">Discretionary</option>
                </select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="paymentSourceId">Payment source</Label>
              <select
                id="paymentSourceId"
                className={selectClass}
                {...form.register("paymentSourceId", { required: true })}
              >
                <option value="">Select…</option>
                {masters.paymentSources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="amount">Amount</Label>
              <Input
                id="amount"
                type="number"
                step="0.01"
                min="0"
                placeholder="0.00"
                {...form.register("amount", { required: true })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="createdBy">Entry by</Label>
              <select id="createdBy" className={selectClass} {...form.register("createdBy")}>
                {memberOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="remarks">Remarks</Label>
              <Input
                id="remarks"
                maxLength={500}
                placeholder="Optional note"
                {...form.register("remarks")}
              />
            </div>
            <DialogFooter className="sm:col-span-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {editing ? "Save changes" : "Add transaction"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <BillForm
        open={billOpen}
        onOpenChange={setBillOpen}
        billId={billEditing?.id ?? null}
        initial={billEditing?.input ?? null}
        defaultPaymentSourceId={billDefaultSource}
        memberOptions={memberOptions}
        canDelete={canDelete}
        onSaved={(source) => {
          if (!billEditing) writeLastEntry("expense", source);
        }}
      />
    </>
  );
}
