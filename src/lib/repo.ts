import { getFirestoreDb, isFirebaseConfigured } from "./firebase";
import { normalizeDate } from "./format";
import { SEED_VERSION, buildSeedRows } from "./seed";
import type {
  Budget,
  Loan,
  MasterCollection,
  MasterItem,
  Member,
  RecurringRule,
  Role,
  Transaction,
} from "./types";
import { EXTRA_LOANS, LEGACY_LOANS } from "./loans";
import { isRole } from "./permissions";
import { CARD_DEFAULTS } from "./statements";

export const MASTER_COLLECTIONS: MasterCollection[] = [
  "expenseGroups",
  "expenseSubGroups",
  "expenseIncludes",
  "incomeGroups",
  "incomeSubGroups",
  "investmentGroups",
  "investmentSubGroups",
  "paymentSources",
];

type Row = Record<string, unknown> & { id: string };

/** One write in an all-or-nothing commit. */
export type WriteOp =
  | { kind: "set"; collection: string; id: string; data: Record<string, unknown> }
  | { kind: "delete"; collection: string; id: string };

export interface Repo {
  list(familyId: string, collection: string): Promise<Row[]>;
  create(familyId: string, collection: string, data: Record<string, unknown>): Promise<Row>;
  update(
    familyId: string,
    collection: string,
    id: string,
    data: Record<string, unknown>,
  ): Promise<void>;
  remove(familyId: string, collection: string, id: string): Promise<void>;
  /** Applies every write or none of them (a Firestore batch). */
  commit(familyId: string, ops: WriteOp[]): Promise<void>;
  /** Writes a document under a known id, replacing any existing one. */
  set(familyId: string, collection: string, id: string, data: Record<string, unknown>): Promise<void>;
  /**
   * Live updates: calls onRows with the full collection whenever the server
   * copy changes (including other family members' writes). Local writes that
   * the server has not confirmed yet are never reported. Returns unsubscribe.
   * Only the Firestore repo implements it.
   */
  /**
   * Rows from this device's offline cache only (no network); [] when nothing
   * is cached. Only the Firestore repo implements it.
   */
  listCached?(familyId: string, collection: string): Promise<Row[]>;
  subscribe?(
    familyId: string,
    collection: string,
    onRows: (rows: Row[]) => void,
    onError: (error: Error) => void,
  ): Promise<() => void>;
}

/* ------------------------------ local fallback ----------------------------- */

const key = (familyId: string, collection: string) => `spendwise:${familyId}:${collection}`;

function read(familyId: string, collection: string): Row[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.localStorage.getItem(key(familyId, collection)) ?? "[]") as Row[];
  } catch {
    return [];
  }
}

function write(familyId: string, collection: string, rows: Row[]) {
  window.localStorage.setItem(key(familyId, collection), JSON.stringify(rows));
}

const localRepo: Repo = {
  async list(familyId, collection) {
    return read(familyId, collection);
  },
  async create(familyId, collection, data) {
    const rows = read(familyId, collection);
    const row = { ...data, id: crypto.randomUUID() } as Row;
    rows.push(row);
    write(familyId, collection, rows);
    return row;
  },
  async update(familyId, collection, id, data) {
    const rows = read(familyId, collection).map((r) => (r.id === id ? { ...r, ...data } : r));
    write(familyId, collection, rows);
  },
  async remove(familyId, collection, id) {
    write(
      familyId,
      collection,
      read(familyId, collection).filter((r) => r.id !== id),
    );
  },
  async set(familyId, collection, id, data) {
    const rows = read(familyId, collection).filter((r) => r.id !== id);
    rows.push({ ...data, id } as Row);
    write(familyId, collection, rows);
  },
  async commit(familyId, ops) {
    for (const op of ops) {
      if (op.kind === "set") await localRepo.set(familyId, op.collection, op.id, op.data);
      else await localRepo.remove(familyId, op.collection, op.id);
    }
  },
};

/* -------------------------------- firestore -------------------------------- */

const firestoreRepo: Repo = {
  async list(familyId, collection) {
    const { db, mod } = await getFirestoreDb();
    const snap = await mod.getDocs(mod.collection(db, "families", familyId, collection));
    return snap.docs.map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }));
  },
  async create(familyId, collection, data) {
    const { db, mod } = await getFirestoreDb();
    const ref = await mod.addDoc(mod.collection(db, "families", familyId, collection), data);
    return { ...data, id: ref.id } as Row;
  },
  async update(familyId, collection, id, data) {
    const { db, mod } = await getFirestoreDb();
    await mod.updateDoc(mod.doc(db, "families", familyId, collection, id), data);
  },
  async remove(familyId, collection, id) {
    const { db, mod } = await getFirestoreDb();
    await mod.deleteDoc(mod.doc(db, "families", familyId, collection, id));
  },
  async set(familyId, collection, id, data) {
    const { db, mod } = await getFirestoreDb();
    await mod.setDoc(mod.doc(db, "families", familyId, collection, id), data);
  },
  async commit(familyId, ops) {
    const { db, mod } = await getFirestoreDb();
    const batch = mod.writeBatch(db);
    for (const op of ops) {
      const ref = mod.doc(db, "families", familyId, op.collection, op.id);
      if (op.kind === "set") batch.set(ref, op.data);
      else batch.delete(ref);
    }
    await batch.commit();
  },
  async listCached(familyId, collection) {
    const { db, mod } = await getFirestoreDb();
    try {
      const snap = await mod.getDocsFromCache(mod.collection(db, "families", familyId, collection));
      return snap.docs
        .filter((d) => !d.metadata.hasPendingWrites)
        .map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }));
    } catch {
      return [];
    }
  },
  async subscribe(familyId, collection, onRows, onError) {
    const { db, mod } = await getFirestoreDb();
    return mod.onSnapshot(
      mod.collection(db, "families", familyId, collection),
      // Metadata changes are needed to hear "the server confirmed it" after a
      // snapshot that was skipped for having pending writes.
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.hasPendingWrites || snap.metadata.fromCache) return;
        onRows(snap.docs.map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id })));
      },
      onError,
    );
  },
};

export const repo: Repo = isFirebaseConfigured ? firestoreRepo : localRepo;

/* ---------------------------------- api ----------------------------------- */

const now = () => new Date().toISOString();

export async function loadMasters(familyId: string) {
  const entries = await Promise.all(
    MASTER_COLLECTIONS.map(async (c) => {
      const rows = (await repo.list(familyId, c)) as unknown as MasterItem[];
      return [c, rows.sort((a, b) => a.name.localeCompare(b.name))] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<MasterCollection, MasterItem[]>;
}

export async function loadTransactions(familyId: string) {
  const rows = (await repo.list(familyId, "transactions")) as unknown as Transaction[];
  return normalizeTransactions(rows);
}

/**
 * Older rows may carry a non-canonical date; normalise on read so filters,
 * sorting and reports all work on a single yyyy-MM-dd format.
 */
export function normalizeTransactions(rows: Transaction[]) {
  return rows
    .map((t) => ({ ...t, date: normalizeDate(t.date) ?? t.date }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export interface FamilyData {
  masters: Record<MasterCollection, MasterItem[]>;
  transactions: Transaction[];
  members: Member[];
  budgets: Budget[];
  recurring: RecurringRule[];
  loans: Loan[];
}

/**
 * The family's data as last synced to this device, read without touching the
 * network. Returns null when there is no usable cache (first sign-in on this
 * device, or the local fallback repo), so the caller loads from the server.
 */
export async function loadCachedFamily(familyId: string): Promise<FamilyData | null> {
  const listCached = repo.listCached;
  if (!listCached) return null;
  const read = (c: string) => listCached(familyId, c);
  const [masterRows, transactions, members, budgets, recurring, loans] = await Promise.all([
    Promise.all(MASTER_COLLECTIONS.map(read)),
    read("transactions"),
    read("members"),
    read("budgets"),
    read("recurring"),
    read("loans"),
  ]);
  const masters = Object.fromEntries(
    MASTER_COLLECTIONS.map((c, i) => [
      c,
      (masterRows[i] as unknown as MasterItem[]).sort((a, b) => a.name.localeCompare(b.name)),
    ]),
  ) as Record<MasterCollection, MasterItem[]>;
  // Without cached masters the entry form cannot work, so treat it as no cache.
  if (masters.expenseGroups.length === 0) return null;
  return {
    masters,
    transactions: normalizeTransactions(transactions as unknown as Transaction[]),
    members: (members as unknown as Member[]).sort((a, b) =>
      (a.displayName ?? a.email ?? "").localeCompare(b.displayName ?? b.email ?? ""),
    ),
    budgets: (budgets as unknown as Budget[]).sort((a, b) => b.period.localeCompare(a.period)),
    recurring: (recurring as unknown as RecurringRule[])
      .map((r) => ({ ...r, skipped: r.skipped ?? [], endPeriod: r.endPeriod ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    loans: (loans as unknown as Loan[]).sort(
      (a, b) => a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name),
    ),
  };
}

const versionKey = (familyId: string) => `spendwise:${familyId}:seedVersion`;

async function readSeedVersion(familyId: string): Promise<number> {
  if (!isFirebaseConfigured) {
    return Number(window.localStorage.getItem(versionKey(familyId)) ?? 0);
  }
  const { db, mod } = await getFirestoreDb();
  const snap = await mod.getDoc(mod.doc(db, "families", familyId, "meta", "seed"));
  return Number((snap.data() as { version?: number } | undefined)?.version ?? 0);
}

async function writeSeedVersion(familyId: string, version: number) {
  if (!isFirebaseConfigured) {
    window.localStorage.setItem(versionKey(familyId), String(version));
    return;
  }
  const { db, mod } = await getFirestoreDb();
  await mod.setDoc(
    mod.doc(db, "families", familyId, "meta", "seed"),
    { version, updatedAt: now() },
    { merge: true },
  );
}

/**
 * Seeds master data for a new family. When SEED_VERSION is bumped on an
 * existing workspace, starter masters that are missing are added alongside the
 * existing ones. Nothing is ever deleted here: transactions, budgets and the
 * user's own masters always survive a seed upgrade.
 */
export async function seedFamilyMasters(familyId: string) {
  const version = await readSeedVersion(familyId);
  const existing = await repo.list(familyId, "expenseGroups");
  if (version >= SEED_VERSION && existing.length > 0) {
    // Starter rows are never re-added once the workspace exists, so
    // renamed/deleted masters stay that way. Duplicates are merged by
    // dedupeMasters, which the store runs in the background after loading.
    return;
  }

  // Existing rows, indexed by collection + name + parent, so an upgrade only
  // creates the starter masters the workspace does not already have.
  const index = new Map<string, string>();
  const indexKey = (collection: string, name: string, parentId: string | null) =>
    `${collection}|${name.trim().toLowerCase()}|${parentId ?? ""}`;
  if (existing.length > 0) {
    for (const collection of MASTER_COLLECTIONS) {
      const rows = (await repo.list(familyId, collection)) as unknown as MasterItem[];
      for (const r of rows) index.set(indexKey(collection, r.name, r.parentId ?? null), r.id);
    }
  }

  const parents = new Map<string, string>();
  for (const row of buildSeedRows()) {
    const parentId = row.parentKey ? parents.get(row.parentKey) ?? null : null;
    const k = indexKey(row.collection, row.name, parentId);
    let id = index.get(k);
    if (!id) {
      const created = await repo.create(familyId, row.collection, {
        name: row.name,
        parentId,
        kind: row.kind ?? null,
        active: true,
        createdAt: now(),
        updatedAt: now(),
      });
      id = created.id;
      index.set(k, id);
    }
    const grandParent = row.parentKey?.split(":")[1];
    const key =
      row.collection === "expenseSubGroups" && grandParent
        ? `${row.collection}:${grandParent} › ${row.name}`
        : `${row.collection}:${row.name}`;
    parents.set(key, id);
  }

  await writeSeedVersion(familyId, SEED_VERSION);
}

/**
 * Renamed masters: [collection, old name, new name]. Rows with the old name are
 * merged into the row with the new name (same parent), entries repointed.
 */
const MASTER_RENAMES: [string, string, string][] = [
  ["expenseSubGroups", "food order", "online orders"],
];

/**
 * Collapses duplicate master rows (same collection, name and parent) down to
 * one, repointing child masters, transactions and budgets at the survivor.
 */
export async function dedupeMasters(familyId: string): Promise<boolean> {
  const remap = new Map<string, string>(); // duplicateId -> keptId

  for (const collection of MASTER_COLLECTIONS) {
    const raw = (await repo.list(familyId, collection)) as unknown as MasterItem[];
    const canon = (n: string) => {
      const l = n.trim().toLowerCase();
      const r = MASTER_RENAMES.find(([c, o]) => c === collection && o === l);
      return r ? r[2] : l;
    };
    // Rows already carrying the canonical name win over renamed leftovers.
    const rows = [...raw].sort(
      (a, b) =>
        Number(canon(a.name) !== a.name.trim().toLowerCase()) -
        Number(canon(b.name) !== b.name.trim().toLowerCase()),
    );
    const seen = new Map<string, string>();
    for (const row of rows) {
      const parent = remap.get(row.parentId ?? "") ?? row.parentId ?? "";
      const k = `${canon(row.name)}|${parent}`;
      const kept = seen.get(k);
      if (kept) {
        remap.set(row.id, kept);
        await repo.remove(familyId, collection, row.id);
      } else {
        seen.set(k, row.id);
        if (row.parentId && parent !== row.parentId) {
          await repo.update(familyId, collection, row.id, { parentId: parent });
        }
      }
    }
  }

  if (remap.size === 0) return false;

  const txns = (await repo.list(familyId, "transactions")) as unknown as Transaction[];
  for (const t of txns) {
    const patch: Record<string, unknown> = {};
    if (t.groupId && remap.has(t.groupId)) patch.groupId = remap.get(t.groupId);
    if (t.subGroupId && remap.has(t.subGroupId)) patch.subGroupId = remap.get(t.subGroupId);
    if (t.includesId && remap.has(t.includesId)) patch.includesId = remap.get(t.includesId);
    if (t.paymentSourceId && remap.has(t.paymentSourceId))
      patch.paymentSourceId = remap.get(t.paymentSourceId);
    if (Object.keys(patch).length) await repo.update(familyId, "transactions", t.id, patch);
  }

  const budgets = (await repo.list(familyId, "budgets")) as unknown as Budget[];
  for (const b of budgets) {
    if (b.groupId && remap.has(b.groupId)) {
      await repo.update(familyId, "budgets", b.id, { groupId: remap.get(b.groupId) });
    }
  }
  return true;
}

/**
 * Registers the signed-in user as a member of the family (needed by Firestore
 * rules) and returns their role. Profile fields are refreshed on every sign-in,
 * but an existing role is never overwritten, so a role an admin set sticks.
 * First-time members start as admin; access is already limited to the
 * allow-listed emails.
 */
export async function ensureMembership(
  uid: string,
  familyId: string,
  profile: { email: string | null; displayName: string | null },
): Promise<Role> {
  if (!isFirebaseConfigured) return "admin";
  const { db, mod } = await getFirestoreDb();
  await mod.setDoc(
    mod.doc(db, "users", uid),
    { ...profile, familyId, updatedAt: now() },
    { merge: true },
  );
  // Family-scoped member directory so both partners can see each other's names.
  const ref = mod.doc(db, "families", familyId, "members", uid);
  const snap = await mod.getDoc(ref);
  const existing = snap.exists() ? (snap.data() as { role?: unknown }).role : undefined;
  if (isRole(existing)) {
    await mod.setDoc(ref, { ...profile, updatedAt: now() }, { merge: true });
    return existing;
  }
  await mod.setDoc(ref, { ...profile, role: "admin", updatedAt: now() }, { merge: true });
  return "admin";
}

export async function loadMembers(familyId: string): Promise<Member[]> {
  const rows = (await repo.list(familyId, "members")) as unknown as Member[];
  return rows.sort((a, b) => (a.displayName ?? a.email ?? "").localeCompare(b.displayName ?? b.email ?? ""));
}

export async function loadBudgets(familyId: string): Promise<Budget[]> {
  const rows = (await repo.list(familyId, "budgets")) as unknown as Budget[];
  return rows.sort((a, b) => (a.period < b.period ? 1 : a.period > b.period ? -1 : 0));
}

export async function loadRecurring(familyId: string): Promise<RecurringRule[]> {
  const rows = (await repo.list(familyId, "recurring")) as unknown as RecurringRule[];
  return rows
    .map((r) => ({ ...r, skipped: r.skipped ?? [], endPeriod: r.endPeriod ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadLoans(familyId: string): Promise<Loan[]> {
  const rows = (await repo.list(familyId, "loans")) as unknown as Loan[];
  return rows.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name));
}

const loansSeededKey = (familyId: string) => `spendwise:${familyId}:loansSeeded`;

/**
 * One-time move of the loans that used to be hard-coded into the family's
 * own "loans" collection. Written under fixed ids, so two devices running this
 * at once write the same documents, and a flag stops loans the family later
 * deletes from coming back.
 */
export async function seedLoans(familyId: string) {
  if (!isFirebaseConfigured) {
    if (window.localStorage.getItem(loansSeededKey(familyId))) return;
  } else {
    const { db, mod } = await getFirestoreDb();
    const snap = await mod.getDoc(mod.doc(db, "families", familyId, "meta", "loans"));
    if ((snap.data() as { seeded?: boolean } | undefined)?.seeded) return;
  }
  const existing = await repo.list(familyId, "loans");
  if (existing.length === 0) {
    for (const { id, ...loan } of LEGACY_LOANS) {
      await repo.set(familyId, "loans", id, { ...loan, createdAt: now(), updatedAt: now() });
    }
  }
  if (!isFirebaseConfigured) {
    window.localStorage.setItem(loansSeededKey(familyId), "1");
  } else {
    const { db, mod } = await getFirestoreDb();
    await mod.setDoc(
      mod.doc(db, "families", familyId, "meta", "loans"),
      { seeded: true, updatedAt: now() },
      { merge: true },
    );
  }
}

const cardsSeededKey = (familyId: string) => `spendwise:${familyId}:cardStatementsSeeded`;

/**
 * One-time fill of statement day, due days and owner on the family's credit
 * cards (matched by name). Never overwrites a card that already has a
 * statement day, and a flag stops it running again, so later edits in
 * Masters stick.
 */
export async function seedCardStatements(familyId: string) {
  if (!isFirebaseConfigured) {
    if (window.localStorage.getItem(cardsSeededKey(familyId))) return;
  } else {
    const { db, mod } = await getFirestoreDb();
    const snap = await mod.getDoc(mod.doc(db, "families", familyId, "meta", "cards"));
    if ((snap.data() as { seeded?: boolean } | undefined)?.seeded) return;
  }
  const sources = (await repo.list(familyId, "paymentSources")) as unknown as MasterItem[];
  for (const card of CARD_DEFAULTS) {
    const match = sources.find(
      (s) => s.name.trim().toLowerCase() === card.name.toLowerCase() && !s.statementDay,
    );
    if (!match) continue;
    await repo.update(familyId, "paymentSources", match.id, {
      statementDay: card.statementDay,
      dueDays: card.dueDays,
      ownerEmail: card.ownerEmail,
      updatedAt: now(),
    });
  }
  if (!isFirebaseConfigured) {
    window.localStorage.setItem(cardsSeededKey(familyId), "1");
  } else {
    const { db, mod } = await getFirestoreDb();
    await mod.setDoc(
      mod.doc(db, "families", familyId, "meta", "cards"),
      { seeded: true, updatedAt: now() },
      { merge: true },
    );
  }
}

const extraLoanKey = (familyId: string, id: string) => `spendwise:${familyId}:loanAdded:${id}`;

/**
 * Adds each loan in EXTRA_LOANS once, under its fixed id. A flag per loan
 * (meta/loan-<id>) stops it coming back if the family later deletes it, and
 * an existing loan with that id is never overwritten.
 */
export async function seedExtraLoans(familyId: string) {
  for (const { id, ...loan } of EXTRA_LOANS) {
    if (!isFirebaseConfigured) {
      if (window.localStorage.getItem(extraLoanKey(familyId, id))) continue;
    } else {
      const { db, mod } = await getFirestoreDb();
      const snap = await mod.getDoc(mod.doc(db, "families", familyId, "meta", `loan-${id}`));
      if ((snap.data() as { added?: boolean } | undefined)?.added) continue;
    }
    const existing = await repo.list(familyId, "loans");
    if (!existing.some((l) => l.id === id)) {
      await repo.set(familyId, "loans", id, { ...loan, createdAt: now(), updatedAt: now() });
    }
    if (!isFirebaseConfigured) {
      window.localStorage.setItem(extraLoanKey(familyId, id), "1");
    } else {
      const { db, mod } = await getFirestoreDb();
      await mod.setDoc(
        mod.doc(db, "families", familyId, "meta", `loan-${id}`),
        { added: true, updatedAt: now() },
        { merge: true },
      );
    }
  }
}
