"use client";
/** Budgets → Running costs: rent, salaries and the rest, planned and spent, typed in by month. */
import * as React from "react";
import { Pencil } from "lucide-react";
import { Button, Card, DataTable, ErrorState, Modal, Money, Num, NumberField, SelectField, Stat, TextField, cx, type Column } from "@/components/sx";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatMonth } from "@/lib/sx/format";

interface Cost { kind: string; budget: number | null; spent: number | null; note: string | null; monthBudget: number | null; monthSpent: number | null; yearBudget: number | null; yearSpent: number | null }
interface Costs {
  month: string; company: string | null; companies: Array<{ code: string; name: string }>; rows: Cost[]; total: number;
  budget: number | null; spent: number | null; over: number; compared: boolean;
}

/** What is left of a budget once something has been spent; over it in red. */
function Left({ budget, spent, currency }: { budget: number | null; spent: number | null; currency: string }) {
  if (budget === null || spent === null) return <Money value={null} currency={currency} />;
  const over = spent > budget;
  return (
    <span className={cx("font-semibold", over ? "text-bad-ink" : "text-good-ink")}>
      <Money value={Math.abs(budget - spent)} currency={currency} /> {over ? "over" : "left"}
    </span>
  );
}

export function RunningCosts() {
  const { currency } = useAccess();
  const { values, set } = useParams(["month", "of"]);
  const { data, loading, error, refresh } = useSx<Costs>("budgets/costs", { month: values.month || undefined, of: values.of || undefined });
  const [editing, setEditing] = React.useState<{ cost: Cost; company: string; month: string } | null>(null);
  const month = values.month || data?.month || "";
  const company = (data?.companies.some((c) => c.code === values.of) ? values.of : data?.company) ?? "";

  if (error && !data) return <Card><ErrorState message={error} onRetry={() => void refresh()} /></Card>;
  if (data?.companies.length === 0) return (
    <Card><p className="text-[13px] text-muted">Running costs are kept for a whole company, and you see only some of its shops. Ask an administrator for the whole company.</p></Card>
  );

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <TextField label="Month" type="month" value={month} onChange={(e) => set({ month: e.target.value })} className="md:w-48" />
        <SelectField label="Company" value={company} onChange={(e) => set({ of: e.target.value })} className="md:w-64"
          options={[...(data?.companies.length === 1 ? [] : [{ value: "", label: "All together" }]), ...(data?.companies ?? []).map((c) => ({ value: c.code, label: c.name }))]} />
        {data && !company && <p className="text-[12px] text-muted md:pb-2">Choose a company to enter its figures.</p>}
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Budget" value={data && data.budget !== null ? <Money value={data.budget} currency={currency} compact /> : null}
          reason="No budget is set for this month." loading={loading} />
        <Stat label="Spent" value={data && data.spent !== null ? <Money value={data.spent} currency={currency} compact /> : null}
          reason="Nothing has been entered for this month." loading={loading} />
        <Stat label="Over budget" value={data ? <Num value={data.over} /> : null}
          status={!data?.compared ? undefined : data.over > 0 ? "warn" : "good"}
          loading={loading} help="Costs where more was spent than planned this month, counted company by company." />
      </div>

      <DataTable caption="Running costs"
        columns={[
          { key: "kind", header: "Cost", priority: 0, render: (r) => (
            <span className="flex flex-col"><span className="font-semibold">{r.kind}</span>{r.note && <span className="text-[12px] text-muted">{r.note}</span>}</span>
          ) },
          { key: "budget", header: "Budget", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.budget,
            render: (r) => r.budget === null ? <span className="text-muted">Not set</span> : <Money value={r.budget} currency={currency} /> },
          { key: "spent", header: "Spent", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.spent,
            render: (r) => r.spent === null ? <span className="text-muted">Not entered</span> : <Money value={r.spent} currency={currency} /> },
          { key: "left", header: "Difference", priority: 3, numeric: true, render: (r) => <Left budget={r.monthBudget} spent={r.monthSpent} currency={currency} /> },
          { key: "year", header: `Year to ${data ? formatMonth(data.month) : "date"}`, priority: 4, numeric: true,
            render: (r) => <Left budget={r.yearBudget} spent={r.yearSpent} currency={currency} /> },
          ...(data?.company ? [{ key: "__edit", header: "", width: "90px", priority: 9, render: (r: Cost) =>
            <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing({ cost: r, company: data.company!, month: data.month })}>Change</Button> }] : []),
        ] as Array<Column<Cost>>}
        rows={data?.rows} rowKey={(r) => r.kind} loading={loading} error={error} onRetry={() => void refresh()} total={data?.total} pageSize={25}
        empty={{ title: "No kinds of cost", description: "List them in Settings → Reorder and budget." }} />
      <p className="mt-2 text-[12px] text-muted">Difference and year count only what has both a budget and a spend. Typed in by hand: nothing here comes from Wisdom.</p>

      {editing && data && (
        <EditCost {...editing} name={data.companies.find((c) => c.code === editing.company)?.name ?? editing.company} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

function EditCost({ cost, company, name, month, onClose }: { cost: Cost; company: string; name: string; month: string; onClose: () => void }) {
  const { currency } = useAccess();
  const [form, setForm] = React.useState({ budget: cost.budget, spent: cost.spent, note: cost.note ?? "", through: "" });
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "budgets/costs",
        { company, month, kind: cost.kind, ...form, through: form.through || undefined }, { idempotencyKey: true });
      toast.success(out.message); mutateSx("budgets/costs"); onClose();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`${cost.kind}, ${formatMonth(month)}`} description={`${name}. Leave a figure empty to clear it.`}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save}>Save</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField label="Budget" unit={currency} min={0} value={form.budget} onChange={(budget) => setForm((f) => ({ ...f, budget }))} />
          <TextField label="Same budget until (optional)" type="month" min={month} value={form.through} onChange={(e) => setForm({ ...form, through: e.target.value })} />
          <NumberField label="Spent" unit={currency} min={0} value={form.spent} onChange={(spent) => setForm((f) => ({ ...f, spent }))} />
        </div>
        <TextField label="Note (optional)" value={form.note} maxLength={300} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      </div>
    </Modal>
  );
}
