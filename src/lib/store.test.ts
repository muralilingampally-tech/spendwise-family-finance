/// <reference types="bun" />
import { beforeEach, describe, expect, mock, test } from "bun:test";

const list = mock(async () => []);
const create = mock(async (_family: string, _collection: string, data: Record<string, unknown>) => ({ ...data, id: "saved-entry" }));
const update = mock(async () => {});
const remove = mock(async () => {});
const set = mock(async () => {});
const commit = mock(async (_family: string, _ops: Array<Record<string, unknown>>) => {});
mock.module("./repo", () => ({
  repo: { list, create, update, remove, set, commit },
  ensureMembership: async () => {},
  seedFamilyMasters: async () => {},
  dedupeMasters: async () => false,
  normalizeTransactions: (rows: Array<{ date: string }>) =>
    [...rows].sort((a, b) => b.date.localeCompare(a.date)),
  loadMasters: list,
  loadTransactions: list,
  loadMembers: list,
  loadBudgets: list,
  loadRecurring: list,
  loadLoans: list,
  seedLoans: async () => {},
  seedCardStatements: async () => {},
  seedExtraLoans: async () => {},
  loadCachedFamily: async () => null,
}));
const { useApp, startLiveSync, stopLiveSync } = await import("./store");
const { repo: mockedRepo } = await import("./repo");

const entry = {
  date: "2026-11-08", type: "expense" as const, groupId: "food",
  subGroupId: null, paymentSourceId: "cash", amount: 250,
  remarks: "Lunch", createdBy: "test-user", createdAt: "2026-11-08", updatedAt: "2026-11-08",
};

beforeEach(() => {
  list.mockClear(); create.mockClear(); update.mockClear(); remove.mockClear(); set.mockClear();
  commit.mockClear();
  useApp.setState({
    user: { uid: "test-user", familyId: "test-family", displayName: "Tester", email: null, photoURL: null, role: "admin" },
    transactions: [],
  });
});

describe("entry updates without full-family reloads", () => {
  test("a confirmed save appears with its persistent ID and canonical date", async () => {
    await useApp.getState().saveTransaction({ ...entry, date: "08/11/2026" });
    expect(useApp.getState().transactions[0]).toMatchObject({ id: "saved-entry", date: "2026-11-08", amount: 250 });
    expect(create).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(0);
  });
  test("editing preserves other entries and updates date ordering", async () => {
    useApp.setState({ transactions: [{ ...entry, id: "edit" }, { ...entry, id: "other" }] });
    await useApp.getState().saveTransaction({ amount: 400, date: "2026-11-09" }, "edit");
    expect(useApp.getState().transactions.map((t) => [t.id, t.amount])).toEqual([["edit", 400], ["other", 250]]);
    expect(list).toHaveBeenCalledTimes(0);
  });
  test("deleting removes only the confirmed entry", async () => {
    useApp.setState({ transactions: [{ ...entry, id: "delete" }, { ...entry, id: "keep" }] });
    await useApp.getState().deleteTransaction("delete");
    expect(useApp.getState().transactions.map((t) => t.id)).toEqual(["keep"]);
    expect(list).toHaveBeenCalledTimes(0);
  });
  test("failed writes leave the saved list unchanged", async () => {
    create.mockImplementationOnce(async () => { throw new Error("Write denied"); });
    await expect(useApp.getState().saveTransaction(entry)).rejects.toThrow("Write denied");
    expect(useApp.getState().transactions).toEqual([]);
  });
  test("imports update the list without rereading family collections", async () => {
    await useApp.getState().bulkImportTransactions([entry, { ...entry, amount: 100 }]);
    expect(useApp.getState().transactions.map((t) => t.amount)).toEqual([250, 100]);
    expect(create).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(0);
  });
});
const master = (id: string, name: string) => ({
  id, name, parentId: null, kind: null, active: true, createdAt: "", updatedAt: "",
});
const emptyMasters = {
  expenseGroups: [], expenseSubGroups: [], expenseIncludes: [], incomeGroups: [],
  incomeSubGroups: [], investmentGroups: [], investmentSubGroups: [], paymentSources: [],
};

describe("masters and budgets save without full-family reloads", () => {
  test("adding, renaming and deleting a master updates only that list", async () => {
    useApp.setState({ masters: { ...emptyMasters, expenseGroups: [master("b", "Bills")] } });
    create.mockImplementationOnce(async (_f: string, _c: string, data: Record<string, unknown>) => ({ ...data, id: "a" }));
    await useApp.getState().saveMaster("expenseGroups", { name: "Auto" });
    expect(useApp.getState().masters.expenseGroups.map((m) => m.name)).toEqual(["Auto", "Bills"]);

    await useApp.getState().saveMaster("expenseGroups", { name: "Utilities" }, "b");
    expect(useApp.getState().masters.expenseGroups.map((m) => m.name)).toEqual(["Auto", "Utilities"]);

    await useApp.getState().deleteMaster("expenseGroups", "a");
    expect(useApp.getState().masters.expenseGroups.map((m) => m.id)).toEqual(["b"]);
    expect(list).toHaveBeenCalledTimes(0);
  });

  test("a failed master write leaves the list unchanged", async () => {
    useApp.setState({ masters: { ...emptyMasters, expenseGroups: [master("b", "Bills")] } });
    remove.mockImplementationOnce(async () => { throw new Error("denied"); });
    await expect(useApp.getState().deleteMaster("expenseGroups", "b")).rejects.toThrow("denied");
    expect(useApp.getState().masters.expenseGroups).toHaveLength(1);
  });

  test("saving many budgets updates existing rows and adds new ones, no reload", async () => {
    useApp.setState({
      budgets: [{ id: "x", period: "2026-11", type: "expense", groupId: "food", amount: 100, createdAt: "", updatedAt: "" }],
    });
    create.mockImplementationOnce(async (_f: string, _c: string, data: Record<string, unknown>) => ({ ...data, id: "y" }));
    await useApp.getState().saveBudgets([
      { period: "2026-11", groupId: "food", amount: 500 },
      { period: "2026-11", groupId: "rent", amount: 9000 },
    ]);
    const budgets = useApp.getState().budgets;
    expect(budgets.find((b) => b.groupId === "food")?.amount).toBe(500);
    expect(budgets.find((b) => b.groupId === "rent")?.id).toBe("y");
    expect(budgets).toHaveLength(2);
    expect(list).toHaveBeenCalledTimes(0);
  });

  test("when one budget fails, the ones that saved are kept and the error surfaces", async () => {
    useApp.setState({ budgets: [] });
    create
      .mockImplementationOnce(async (_f: string, _c: string, data: Record<string, unknown>) => ({ ...data, id: "ok" }))
      .mockImplementationOnce(async () => { throw new Error("offline"); });
    await expect(
      useApp.getState().saveBudgets([
        { period: "2026-11", groupId: "a", amount: 1 },
        { period: "2026-11", groupId: "b", amount: 2 },
      ]),
    ).rejects.toThrow("offline");
    expect(useApp.getState().budgets.map((b) => b.id)).toEqual(["ok"]);
  });
});

describe("undo delete", () => {
  test("restoring puts the entry back under the same id", async () => {
    const t = { ...entry, id: "gone" };
    useApp.setState({ transactions: [{ ...entry, id: "keep", date: "2026-11-01" }] });
    await useApp.getState().restoreTransaction(t);
    expect(set).toHaveBeenCalledTimes(1);
    expect((set.mock.calls[0] as unknown[])[2]).toBe("gone");
    expect(useApp.getState().transactions.map((x) => x.id)).toEqual(["gone", "keep"]);
  });
});

describe("live sync", () => {
  test("other members' changes replace the list; stops on sign-out", async () => {
    const listeners = new Map<string, (rows: Array<Record<string, unknown>>) => void>();
    const stopped: string[] = [];
    (mockedRepo as unknown as Record<string, unknown>).subscribe = async (
      _f: string,
      collection: string,
      onRows: (rows: Array<Record<string, unknown>>) => void,
    ) => {
      listeners.set(collection, onRows);
      return () => stopped.push(collection);
    };
    useApp.setState({ transactions: [{ ...entry, id: "mine" }], budgets: [] });
    await startLiveSync("test-family", useApp.setState, useApp.getState);

    listeners.get("transactions")!([
      { ...entry, id: "mine" },
      { ...entry, id: "partner", date: "2026-11-09", amount: 75 },
    ]);
    expect(useApp.getState().transactions.map((t) => t.id)).toEqual(["partner", "mine"]);

    listeners.get("budgets")!([{ id: "b", period: "2026-11", groupId: "food", amount: 10 }]);
    expect(useApp.getState().budgets.map((b) => b.id)).toEqual(["b"]);

    stopLiveSync();
    expect(stopped.sort()).toEqual(["budgets", "transactions"]);
    delete (mockedRepo as unknown as Record<string, unknown>).subscribe;
  });

  test("updates for a family the user has left are ignored", async () => {
    let push: (rows: Array<Record<string, unknown>>) => void = () => {};
    (mockedRepo as unknown as Record<string, unknown>).subscribe = async (
      _f: string,
      collection: string,
      onRows: (rows: Array<Record<string, unknown>>) => void,
    ) => {
      if (collection === "transactions") push = onRows;
      return () => {};
    };
    await startLiveSync("test-family", useApp.setState, useApp.getState);
    useApp.setState({
      user: { uid: "x", familyId: "another-family", displayName: null, email: null, photoURL: null, role: "admin" },
      transactions: [],
    });
    push([{ ...entry, id: "stale" }]);
    expect(useApp.getState().transactions).toEqual([]);
    stopLiveSync();
    delete (mockedRepo as unknown as Record<string, unknown>).subscribe;
  });
});

describe("recurring posting", () => {
  test("posting writes under the deterministic id and never duplicates", async () => {
    const rule = {
      id: "rent", name: "Rent", type: "expense" as const, groupId: "home", subGroupId: null,
      paymentSourceId: "bank", amount: 18000, remarks: "", dayOfMonth: 5, startPeriod: "2026-11",
      endPeriod: null, skipped: [], active: true, createdAt: "", updatedAt: "",
    };
    const occurrence = { rule, period: "2026-11", date: "2026-11-05", id: "rec-rent-2026-11" };
    useApp.setState({ transactions: [] });
    expect(await useApp.getState().postRecurring([occurrence])).toBe(1);
    expect(await useApp.getState().postRecurring([occurrence])).toBe(1);
    expect(set.mock.calls.map((c) => (c as unknown[])[2])).toEqual(["rec-rent-2026-11", "rec-rent-2026-11"]);
    expect(useApp.getState().transactions.map((t) => t.id)).toEqual(["rec-rent-2026-11"]);
  });

  test("skipping a month records it on the rule", async () => {
    useApp.setState({
      recurring: [{
        id: "rent", name: "Rent", type: "expense", groupId: "home", subGroupId: null,
        paymentSourceId: "bank", amount: 1, remarks: "", dayOfMonth: 5, startPeriod: "2026-11",
        endPeriod: null, skipped: ["2026-09"], active: true, createdAt: "", updatedAt: "",
      }],
    });
    await useApp.getState().skipRecurring("rent", "2026-10");
    expect(useApp.getState().recurring[0].skipped).toEqual(["2026-09", "2026-10"]);
    expect((update.mock.calls[0] as unknown[])[3]).toMatchObject({ skipped: ["2026-09", "2026-10"] });
  });
});

describe("split bills", () => {
  const bill = {
    date: "01/12/2026", paymentSourceId: "card", total: 300, note: "Amazon",
    items: [
      { groupId: "food", subGroupId: null, includesId: null, necessity: null, amount: 200, remarks: "" },
      { groupId: "home", subGroupId: null, includesId: null, necessity: null, amount: 110, remarks: "" },
    ],
    fees: -10, createdBy: "test-user", createdByName: "Tester",
  };
  const feesGroup = { id: "fees", name: "Fees & adjustments", parentId: null, active: true, createdAt: "", updatedAt: "" };

  beforeEach(() => {
    useApp.setState({
      masters: { ...useApp.getState().masters, expenseGroups: [feesGroup] },
    });
  });

  test("all lines are written in one batch and appear only after it commits", async () => {
    await useApp.getState().saveBill(bill);
    expect(commit).toHaveBeenCalledTimes(1);
    const ops = commit.mock.calls[0][1];
    expect(ops.map((o) => [o.kind, (o.data as { amount: number }).amount])).toEqual([
      ["set", 200], ["set", 110], ["set", -10],
    ]);
    const saved = useApp.getState().transactions;
    expect(saved).toHaveLength(3);
    expect(new Set(saved.map((t) => t.billId)).size).toBe(1);
    expect(saved.every((t) => t.date === "2026-12-01")).toBe(true);
    expect(saved.find((t) => t.billRole === "fees")?.groupId).toBe("fees");
  });

  test("a failed batch leaves the list unchanged", async () => {
    commit.mockImplementationOnce(async () => { throw new Error("offline"); });
    await expect(useApp.getState().saveBill(bill)).rejects.toThrow("offline");
    expect(useApp.getState().transactions).toEqual([]);
  });

  test("a bill that does not add up is refused before writing", async () => {
    await expect(useApp.getState().saveBill({ ...bill, fees: 0 })).rejects.toThrow("left");
    expect(commit).toHaveBeenCalledTimes(0);
  });

  test("editing replaces lines in place and deletes removed ones", async () => {
    await useApp.getState().saveBill(bill);
    const billId = useApp.getState().transactions[0].billId as string;
    const lines = useApp.getState().transactions;
    const first = lines.find((l) => l.amount === 200)!;
    await useApp.getState().saveBill(
      { ...bill, total: 200, fees: 0, items: [{ ...bill.items[0], id: first.id }] },
      billId,
    );
    const ops = commit.mock.calls[1][1];
    expect(ops.filter((o) => o.kind === "delete")).toHaveLength(2);
    expect(useApp.getState().transactions.map((t) => t.id)).toEqual([first.id]);
  });

  test("a member cannot remove lines from a saved bill", async () => {
    await useApp.getState().saveBill(bill);
    const billId = useApp.getState().transactions[0].billId as string;
    useApp.setState({ user: { ...useApp.getState().user!, role: "member" } });
    await expect(
      useApp.getState().saveBill({ ...bill, total: 310, fees: 0 }, billId),
    ).rejects.toThrow("Only an admin");
  });

  test("deleting a bill removes every line; undo puts them back", async () => {
    await useApp.getState().saveBill(bill);
    const billId = useApp.getState().transactions[0].billId as string;
    const removed = await useApp.getState().deleteBill(billId);
    expect(removed).toHaveLength(3);
    expect(useApp.getState().transactions).toEqual([]);
    await useApp.getState().restoreBill(removed);
    expect(useApp.getState().transactions).toHaveLength(3);
  });
});
