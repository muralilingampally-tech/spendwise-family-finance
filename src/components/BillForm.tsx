import { useEffect, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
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
import { inr, todayISO } from "@/lib/format";
import { NECESSITY_GROUPS } from "@/lib/seed";
import { FEES_GROUP_NAME, billRemaining, type BillInput } from "@/lib/bill";
import type { Necessity } from "@/lib/types";

const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

interface LineState {
  key: string;
  id?: string;
  groupId: string;
  subGroupId: string;
  includesId: string;
  necessity: "" | Necessity;
  amount: string;
  remarks: string;
}

let keySeq = 0;
const blankLine = (): LineState => ({
  key: `line-${++keySeq}`,
  groupId: "",
  subGroupId: "",
  includesId: "",
  necessity: "",
  amount: "",
  remarks: "",
});

/** "" → 0, "+15" → 15, "-40" → -40; NaN for anything else. */
const parseAmount = (value: string) => (value.trim() === "" ? 0 : Number(value.trim()));

export interface BillFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Saved bill being edited; null for a new bill. */
  billId: string | null;
  initial: BillInput | null;
  defaultPaymentSourceId: string;
  memberOptions: { id: string; name: string }[];
  canDelete: boolean;
  onSaved: (paymentSourceId: string) => void;
}

export function BillForm({
  open,
  onOpenChange,
  billId,
  initial,
  defaultPaymentSourceId,
  memberOptions,
  canDelete,
  onSaved,
}: BillFormProps) {
  const masters = useApp((s) => s.masters);
  const user = useApp((s) => s.user);
  const saveBill = useApp((s) => s.saveBill);

  const [date, setDate] = useState(todayISO());
  const [paymentSourceId, setPaymentSourceId] = useState("");
  const [total, setTotal] = useState("");
  const [note, setNote] = useState("");
  const [createdBy, setCreatedBy] = useState("");
  const [lines, setLines] = useState<LineState[]>([blankLine()]);
  const [fees, setFees] = useState("");
  const [busy, setBusy] = useState(false);

  // Fill the form each time it opens.
  useEffect(() => {
    if (!open) return;
    if (initial) {
      setDate(initial.date);
      setPaymentSourceId(initial.paymentSourceId);
      setTotal(String(initial.total));
      setNote(initial.note);
      setCreatedBy(initial.createdBy);
      setLines(
        initial.items.map((i) => ({
          key: `line-${++keySeq}`,
          id: i.id,
          groupId: i.groupId,
          subGroupId: i.subGroupId ?? "",
          includesId: i.includesId ?? "",
          necessity: i.necessity ?? "",
          amount: String(i.amount),
          remarks: i.remarks,
        })),
      );
      setFees(initial.fees ? String(initial.fees) : "");
    } else {
      setDate(todayISO());
      setPaymentSourceId(defaultPaymentSourceId);
      setTotal("");
      setNote("");
      setCreatedBy(user?.uid ?? "");
      setLines([blankLine()]);
      setFees("");
    }
  }, [open, initial, defaultPaymentSourceId, user?.uid]);

  // The fees group is chosen automatically, so it is not offered per line.
  const itemGroups = useMemo(
    () =>
      masters.expenseGroups.filter(
        (g) => g.name.trim().toLowerCase() !== FEES_GROUP_NAME.toLowerCase(),
      ),
    [masters.expenseGroups],
  );

  const totalNum = parseAmount(total);
  const feesNum = parseAmount(fees);
  const lineNums = lines.map((l) => parseAmount(l.amount));
  const numbersOk =
    Number.isFinite(totalNum) && Number.isFinite(feesNum) && lineNums.every(Number.isFinite);
  const left = numbersOk ? billRemaining(totalNum, lineNums, feesNum) : NaN;
  const balanced = numbersOk && totalNum > 0 && left === 0;

  const update = (key: string, patch: Partial<LineState>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!balanced) return;
    const owner = memberOptions.find((m) => m.id === createdBy);
    setBusy(true);
    try {
      await saveBill(
        {
          date,
          paymentSourceId,
          total: totalNum,
          note,
          items: lines.map((l, i) => ({
            id: l.id,
            groupId: l.groupId,
            subGroupId: l.subGroupId || null,
            includesId: l.includesId || null,
            necessity: l.necessity || null,
            amount: lineNums[i],
            remarks: l.remarks,
          })),
          fees: feesNum,
          feesId: initial?.feesId,
          createdBy: createdBy || user?.uid || "",
          createdByName: owner?.name ?? user?.displayName ?? user?.email ?? null,
        },
        billId ?? undefined,
      );
      toast.success(
        billId ? "Bill updated" : `Bill saved as ${lines.length + (feesNum ? 1 : 0)} entries`,
      );
      onSaved(paymentSourceId);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save bill");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{billId ? "Edit bill" : "Split bill"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {/* Bill header: entered once. */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="bill-date">Date</Label>
              <Input
                id="bill-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bill-source">Payment source</Label>
              <select
                id="bill-source"
                required
                className={selectClass}
                value={paymentSourceId}
                onChange={(e) => setPaymentSourceId(e.target.value)}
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
              <Label htmlFor="bill-total">Bill total</Label>
              <Input
                id="bill-total"
                type="number"
                step="0.01"
                min="0"
                required
                placeholder="0.00"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bill-by">Entry by</Label>
              <select
                id="bill-by"
                className={selectClass}
                value={createdBy}
                onChange={(e) => setCreatedBy(e.target.value)}
              >
                {memberOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="bill-note">Bill note</Label>
              <Input
                id="bill-note"
                maxLength={500}
                placeholder="Optional, e.g. Amazon order #123"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>

          {/* Item lines. */}
          <div className="space-y-3">
            {lines.map((line, index) => {
              const subGroups = masters.expenseSubGroups.filter((s) => s.parentId === line.groupId);
              const includes = masters.expenseIncludes.filter(
                (i) => i.parentId === line.subGroupId,
              );
              const groupName = masters.expenseGroups.find((g) => g.id === line.groupId)?.name;
              const showNecessity = NECESSITY_GROUPS.includes(groupName ?? "");
              const removable = lines.length > 1 && (!line.id || canDelete);
              return (
                <div key={line.key} className="rounded-lg border border-border p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Line {index + 1}
                    </span>
                    {removable && (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`Remove line ${index + 1}`}
                        onClick={() => setLines((ls) => ls.filter((l) => l.key !== line.key))}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <select
                      aria-label="Expense group"
                      required
                      className={selectClass}
                      value={line.groupId}
                      onChange={(e) =>
                        update(line.key, {
                          groupId: e.target.value,
                          subGroupId: "",
                          includesId: "",
                          necessity: "",
                        })
                      }
                    >
                      <option value="">Expense group…</option>
                      {itemGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Sub group"
                      className={selectClass}
                      value={line.subGroupId}
                      onChange={(e) =>
                        update(line.key, { subGroupId: e.target.value, includesId: "" })
                      }
                    >
                      <option value="">Sub group…</option>
                      {subGroups.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                    {includes.length > 0 && (
                      <select
                        aria-label="Includes"
                        className={selectClass}
                        value={line.includesId}
                        onChange={(e) => update(line.key, { includesId: e.target.value })}
                      >
                        <option value="">Includes…</option>
                        {includes.map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {showNecessity && (
                      <select
                        aria-label="Essential or discretionary"
                        className={selectClass}
                        value={line.necessity}
                        onChange={(e) =>
                          update(line.key, { necessity: e.target.value as "" | Necessity })
                        }
                      >
                        <option value="">Necessity: not specified</option>
                        <option value="essential">Essential</option>
                        <option value="discretionary">Discretionary</option>
                      </select>
                    )}
                    <Input
                      aria-label="Line amount"
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      placeholder="Amount"
                      value={line.amount}
                      onChange={(e) => update(line.key, { amount: e.target.value })}
                    />
                    <Input
                      aria-label="Line note"
                      maxLength={500}
                      placeholder="Line note (optional)"
                      value={line.remarks}
                      onChange={(e) => update(line.key, { remarks: e.target.value })}
                    />
                  </div>
                </div>
              );
            })}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLines((ls) => [...ls, blankLine()])}
            >
              <Plus className="mr-1 h-4 w-4" /> Add line
            </Button>
          </div>

          {/* Fees line: signed, optional. */}
          <div className="rounded-lg border border-dashed border-border p-3">
            <Label htmlFor="bill-fees">Fees &amp; adjustments</Label>
            <p className="mb-2 text-xs text-muted-foreground">
              Optional. + for fees and charges (e.g. 15), − for cashback and discounts (e.g. -40).
              Saved under “{FEES_GROUP_NAME}”.
            </p>
            <Input
              id="bill-fees"
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={fees}
              onChange={(e) => setFees(e.target.value)}
              className="sm:max-w-[12rem]"
            />
          </div>

          <div
            className={`rounded-lg px-3 py-2 text-sm font-medium ${
              balanced ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive"
            }`}
            aria-live="polite"
          >
            {!numbersOk
              ? "Check the amounts: one of them is not a number."
              : !(totalNum > 0)
                ? "Enter the bill total."
                : left === 0
                  ? `Balanced: lines add up to ${inr(totalNum)}.`
                  : left > 0
                    ? `${inr(left)} left to allocate.`
                    : `Lines are ${inr(-left)} more than the total.`}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !balanced}>
              Save bill
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
