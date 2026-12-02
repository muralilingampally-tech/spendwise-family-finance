import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ChevronLeft, ChevronRight, CreditCard } from "lucide-react";
import { PageHeader } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { TxnDrilldown } from "@/components/TxnDrilldown";
import { useApp } from "@/lib/store";
import { inr, shortDate, todayISO } from "@/lib/format";
import {
  addDays,
  daysBetween,
  statementCards,
  statementPeriod,
  statementSummary,
  type CategoryTotal,
} from "@/lib/statements";
import type { MasterItem, Transaction } from "@/lib/types";

export const Route = createFileRoute("/cards")({
  head: () => ({
    meta: [
      { title: "Card statements — SpendWise" },
      {
        name: "description",
        content: "Credit card spend by statement cycle, with categories and entries.",
      },
      { property: "og:title", content: "Card statements — SpendWise" },
      { property: "og:type", content: "website" },
    ],
  }),
  component: CardsPage,
});

/** Purchases this close to the statement date may post on the next one. */
const CUTOFF_DAYS = 3;

interface Drill {
  title: string;
  txns: Transaction[];
}

function CardsPage() {
  const { masters, transactions, members, user } = useApp(
    useShallow((state) => ({
      masters: state.masters,
      transactions: state.transactions,
      members: state.members,
      user: state.user,
    })),
  );
  const [drill, setDrill] = useState<Drill | null>(null);
  const today = todayISO();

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

  const ownerName = (email: string | null | undefined) => {
    if (!email) return "Owner not set";
    const m = members.find((x) => x.email?.toLowerCase() === email.toLowerCase());
    return m?.displayName || email.split("@")[0];
  };

  const cards = statementCards(masters.paymentSources);
  const unset = masters.paymentSources.filter((s) => s.kind === "Credit Card" && !s.statementDay);

  // Cards grouped by owner, in name order.
  const byOwner = new Map<string, MasterItem[]>();
  [...cards]
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach((c) => {
      const owner = ownerName(c.ownerEmail);
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), c]);
    });

  return (
    <>
      <PageHeader title="Card statements" />
      <p className="mb-4 text-sm text-muted-foreground">
        Spend on each credit card by its statement cycle, not by calendar month. Click a total to
        see its categories, then a category to see its entries.
      </p>

      {cards.length === 0 && (
        <div className="card-surface p-6 text-sm text-muted-foreground">
          No credit card has a statement day yet. Set one in{" "}
          <Link to="/masters/$type" params={{ type: "payment-sources" }} className="underline">
            Masters → Payment sources
          </Link>
          .
        </div>
      )}

      {[...byOwner.entries()].map(([owner, list]) => (
        <section key={owner} className="mb-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {owner}
          </h2>
          <div className="grid gap-4 lg:grid-cols-2">
            {list.map((card) => (
              <CardStatement
                key={card.id}
                card={card}
                transactions={transactions}
                today={today}
                nameOf={nameOf}
                onDrill={setDrill}
              />
            ))}
          </div>
        </section>
      ))}

      {unset.length > 0 && cards.length > 0 && (
        <p className="text-xs text-muted-foreground">
          No statement day set for: {unset.map((s) => s.name).join(", ")}. Add it in{" "}
          <Link to="/masters/$type" params={{ type: "payment-sources" }} className="underline">
            Masters → Payment sources
          </Link>
          .
        </p>
      )}

      {drill && (
        <TxnDrilldown
          title={drill.title}
          transactions={drill.txns}
          nameOf={nameOf}
          memberName={memberName}
          onClose={() => setDrill(null)}
        />
      )}
    </>
  );
}

function CardStatement({
  card,
  transactions,
  today,
  nameOf,
  onDrill,
}: {
  card: MasterItem;
  transactions: Transaction[];
  today: string;
  nameOf: (id: string | null) => string;
  onDrill: (d: Drill) => void;
}) {
  // 0 = last generated statement, 1 = cycle still running, negative = older.
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(false);
  const day = card.statementDay as number;
  const due = card.dueDays ?? null;

  const period = useMemo(() => statementPeriod(day, due, today, offset), [day, due, today, offset]);
  const current = useMemo(() => statementPeriod(day, due, today, 1), [day, due, today]);
  const summary = useMemo(
    () => statementSummary(transactions, card.id, period),
    [transactions, card.id, period],
  );
  const running = offset === 1;
  const currentTotal = useMemo(
    () => statementSummary(transactions, card.id, current).total,
    [transactions, card.id, current],
  );
  const nearCutoff = useMemo(
    () =>
      summary.transactions
        .filter((t) => t.date >= addDays(period.end, -(CUTOFF_DAYS - 1)))
        .reduce((s, t) => s + (t.type === "income" ? -Number(t.amount) : Number(t.amount)), 0),
    [summary, period.end],
  );

  const dueText = () => {
    if (running) return `Statement on ${shortDate(period.end)}`;
    if (!period.due) return `Generated ${shortDate(period.end)}`;
    const left = daysBetween(today, period.due);
    const when =
      offset < 0
        ? ""
        : left > 0
          ? ` (in ${left} day${left === 1 ? "" : "s"})`
          : left === 0
            ? " (today)"
            : ` (${-left} day${left === -1 ? "" : "s"} ago)`;
    return `Due ${shortDate(period.due)}${when}`;
  };

  const step = (by: number) => {
    setOffset((o) => o + by);
    setOpen(false);
  };

  const showCategory = (c: CategoryTotal) =>
    onDrill({
      title: `${card.name} · ${nameOf(c.groupId)} · ${shortDate(period.start)} – ${shortDate(period.end)}`,
      txns: c.transactions,
    });

  return (
    <div className="card-surface p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-primary" />
          <span className="font-semibold">{card.name}</span>
        </div>
        <span className="text-xs text-muted-foreground">
          Statement day {day}
          {due != null ? ` · due +${due} days` : ""}
        </span>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <Button
          size="icon"
          variant="ghost"
          aria-label="Previous statement"
          onClick={() => step(-1)}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="text-center text-sm">
          <div className="font-medium">
            {running ? "Running cycle" : offset === 0 ? "Last statement" : "Older statement"}
          </div>
          <div className="text-muted-foreground">
            {shortDate(period.start)} –{" "}
            {running ? `today (${shortDate(today)})` : shortDate(period.end)}
          </div>
        </div>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Next statement"
          disabled={running}
          onClick={() => step(1)}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <button
        type="button"
        className="mt-2 w-full rounded-lg bg-muted/50 px-3 py-3 text-center hover:bg-muted"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <div className="num text-2xl font-bold">{inr(summary.total)}</div>
        <div className="text-xs text-muted-foreground">
          {summary.transactions.length} entr{summary.transactions.length === 1 ? "y" : "ies"} ·{" "}
          {dueText()} · {open ? "hide" : "show"} categories
        </div>
      </button>

      {!running && nearCutoff !== 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          {inr(nearCutoff)} was spent in the last {CUTOFF_DAYS} days before the statement date; the
          bank may show some of it on the next statement.
        </p>
      )}

      {open && (
        <table className="mt-3 w-full text-sm">
          <tbody>
            {summary.categories.map((c) => (
              <tr
                key={c.groupId}
                className="cursor-pointer border-t border-border hover:bg-muted/30"
                onClick={() => showCategory(c)}
              >
                <td className="px-2 py-2">
                  {nameOf(c.groupId)}
                  <span className="text-xs text-muted-foreground"> · {c.transactions.length}</span>
                </td>
                <td className="num px-2 py-2 text-right font-medium">{inr(c.total)}</td>
              </tr>
            ))}
            {summary.categories.length === 0 && (
              <tr>
                <td className="px-2 py-4 text-center text-muted-foreground">
                  No entries on this card in this cycle.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {offset === 0 && (
        <button
          type="button"
          className="mt-3 w-full text-left text-xs text-muted-foreground hover:underline"
          onClick={() => step(1)}
        >
          Running cycle since {shortDate(current.start)}: {inr(currentTotal)} →
        </button>
      )}
    </div>
  );
}
