"use client";
import * as React from "react";
import { Pencil, Plus, Wand2 } from "lucide-react";
import {
  AsOfChip, Button, Card, DataTable, Modal, Money, Num, NumberField, Pct,
  RequirePermission, SelectField, Stat, Tabs, TextField, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatMonth, formatNumber } from "@/lib/sx/format";
import { RunningCosts } from "./costs";

interface Cell { month: string; budgetUnits: number | null; budgetValue: number | null; actualUnits: number | null; actualValue: number | null }
interface Row {
  key: string; label: string; cells: Cell[]; ahead: Array<{ month: string; units: number | null; value: number | null }>; budgetReason: string | null;
  onPacePct: number | null; onPaceReason: string | null;
  comparedMonths: number; totalBudget: number | null; totalActual: number | null;
}

const KEY_HEADER: Record<string, string> = { company: "Company", region: "Region", group: "Part group", customer: "Customer" };

export default function BudgetsPage() {
  return <RequirePermission anyOf={["sales.view", "budgets.edit"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { can } = useAccess();
  return (
    <PageShell
      title="Budgets"
      section="Stock"
      subtitle="Budget against actual, and whether we are on pace."
      explain={
        <>
          <strong>On pace</strong> compares what has actually sold this month with the share of
          the budget the month has used up. At 100% you are exactly where the budget expects.
          A row with no budget set says so rather than showing a figure. A budget is only compared
          with sales that cover the same ground: a region or group-wide budget is not set beside
          one company&rsquo;s sales, so a company sees its own budget under <strong>Company</strong>.
          The twelve-month totals count only months that carry both a budget and an actual, so a
          month the feed never sent is not read as a miss. <strong>Running costs</strong> are typed
          in by hand, and only people who set budgets see them.
        </>
      }
    >
      <Tabs ariaLabel="Budget views" tabs={[
        { key: "sales", label: "Sales" },
        { key: "costs", label: "Running costs", hidden: !can("budgets.edit") },
      ]}>
        {(tab) => tab === "costs" ? <RunningCosts /> : <SalesBudgets />}
      </Tabs>
    </PageShell>
  );
}

function SalesBudgets() {
  const { currency, can } = useAccess();
  const canEdit = can("budgets.edit");
  const { values, set } = useParams(["dimension"]);
  const dimension = values.dimension || "company";
  const [suggesting, setSuggesting] = React.useState(false);
  const [editing, setEditing] = React.useState<{ row: Row | null; dimension: string } | null>(null);
  const { data, loading, error, refresh } = useSx<{
    dimension: string; months: string[]; rows: Row[]; total: number; pacePct: number; paceReason: string | null; asOf: string | null;
  }>("budgets/list", { dimension });

  const months = data?.months ?? [];
  const thisMonth = months[months.length - 1];

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SelectField label="Budget by" value={dimension} onChange={(e) => set({ dimension: e.target.value })}
          className="md:w-56"
          options={[{ value: "company", label: "Company" }, { value: "region", label: "Region" }, { value: "group", label: "Part group" },
            { value: "customer", label: "Customer" }]} />
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          {data?.asOf && <AsOfChip asOf={data.asOf} source="erp" />}
          {canEdit && <Button size="sm" icon={Wand2} onClick={() => setSuggesting(true)}>Suggest from data</Button>}
          {canEdit && <Button size="sm" variant="primary" icon={Plus} onClick={() => setEditing({ row: null, dimension })}>Set a budget</Button>}
        </div>
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="This month is" value={data && !data.paceReason ? <Pct value={data.pacePct} alreadyPercent decimals={0} /> : null}
          reason={data?.paceReason ?? undefined}
          unit="through" loading={loading} help="How much of the month the figures have reached — the feed's last day, not the calendar's." />
        <Stat label="With a budget this month"
          value={<Num value={(data?.rows ?? []).filter((r) => r.cells.at(-1)?.budgetValue != null || r.cells.at(-1)?.budgetUnits != null).length} />} loading={loading} />
        <Stat label="Behind pace"
          value={<Num value={(data?.rows ?? []).filter((r) => r.onPacePct !== null && r.onPacePct < 90).length} />}
          status={!(data?.rows ?? []).some((r) => r.onPacePct !== null) ? undefined
            : (data?.rows ?? []).some((r) => r.onPacePct !== null && r.onPacePct < 90) ? "warn" : "good"}
          loading={loading} />
      </div>

      {(() => {
        const withheld = (data?.rows ?? []).find((r) => r.budgetReason);
        return withheld ? (
          <div className="mb-4 rounded-xl border border-warn bg-warn-soft px-4 py-3 text-[13px] text-warn-ink">
            <strong>Some budgets are not compared for you.</strong> {withheld.budgetReason}
            {dimension !== "company" && (
              <button type="button" className="ml-2 font-semibold underline" onClick={() => set({ dimension: "company" })}>
                Show budgets by company
              </button>
            )}
          </div>
        ) : null;
      })()}

      <DataTable
        caption="Budget against actual"
        columns={[
          { key: "key", header: KEY_HEADER[dimension] ?? "Name",
            priority: 0, render: (r) => (
              <span className="flex flex-col">
                <span className="font-semibold">{r.label}</span>
                {r.budgetReason && <span className="text-[12px] text-muted">Budget not comparable for you</span>}
              </span>
            ) },
          { key: "budget", header: `Budget ${thisMonth ? formatMonth(thisMonth) : ""}`, priority: 1, numeric: true,
            render: (r) => {
              const c = r.cells[r.cells.length - 1];
              return c?.budgetValue === null || c?.budgetValue === undefined
                ? <span className="text-muted" title={r.budgetReason ?? undefined}>{r.budgetReason ? "Not comparable" : c?.budgetUnits ? `${formatNumber(c.budgetUnits)} units` : "Not set"}</span>
                : <Money value={c.budgetValue} currency={currency} compact />;
            } },
          { key: "actual", header: "Actual", priority: 2, numeric: true,
            render: (r) => {
              const c = r.cells[r.cells.length - 1];
              return <Money value={c?.actualValue ?? null} currency={currency} compact />;
            } },
          { key: "onPacePct", header: "On pace", priority: 3, numeric: true, sortable: true, sortValue: (r) => r.onPacePct,
            render: (r) => r.onPacePct === null
              ? <span className="text-muted" title={r.onPaceReason ?? ""}>
                  {r.budgetReason ? "Not comparable" : r.cells[r.cells.length - 1]?.budgetValue ? "No sales yet" : "Needs a budget"}
                </span>
              : <span className={cx("sx-tabular font-semibold",
                  r.onPacePct >= 100 ? "text-good-ink" : r.onPacePct >= 90 ? "text-warn-ink" : "text-bad-ink")}>
                  {r.onPacePct.toFixed(0)}%
                </span> },
          { key: "ahead", header: "Ahead", priority: 6, render: (r) => r.ahead.length
              ? <span className="text-[12px]" title={r.ahead.map((a) => `${formatMonth(a.month)}: ${a.value === null ? `${formatNumber(a.units ?? 0)} units` : formatNumber(a.value)}`).join("\n")}>
                  {r.ahead.length} {r.ahead.length === 1 ? "month" : "months"} set</span>
              : <span className="text-[12px] text-muted">None</span> },
          ...(canEdit ? [{ key: "__edit", header: "", width: "90px", priority: 9, render: (r: Row) => !r.budgetReason && r.key !== "Not set"
            && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing({ row: r, dimension: data?.dimension ?? dimension })}>Change</Button> }] : []),
          { key: "totalBudget", header: "Budget, months compared", priority: 4, numeric: true,
            render: (r) => <Money value={r.totalBudget} currency={currency} compact /> },
          { key: "totalActual", header: "Actual, months compared", priority: 5, numeric: true,
            render: (r) => (
              <span className="flex flex-col items-end">
                <Money value={r.totalActual} currency={currency} compact />
                {r.comparedMonths > 0 && <span className="text-[11px] text-muted">{r.comparedMonths} months</span>}
              </span>
            ) },
          { key: "spark", header: "By month",
            render: (r) => (
              <span className="flex items-end gap-0.5" aria-label="Actual against budget by month">
                {r.cells.map((c) => {
                  const max = Math.max(...r.cells.map((x) => Math.max(x.budgetValue ?? 0, x.actualValue ?? 0)), 1);
                  const hb = Math.max(2, Math.round(((c.budgetValue ?? 0) / max) * 22));
                  const ha = Math.max(2, Math.round(((c.actualValue ?? 0) / max) * 22));
                  return (
                    <span key={c.month} className="flex items-end gap-px"
                      title={`${formatMonth(c.month)}: budget ${formatNumber(c.budgetValue ?? 0)}, actual ${formatNumber(c.actualValue ?? 0)}`}>
                      <span className="w-1 rounded-sm bg-cream" style={{ height: hb }} />
                      <span className="w-1 rounded-sm bg-primary" style={{ height: ha }} />
                    </span>
                  );
                })}
              </span>
            ) },
        ] as Array<Column<Row>>}
        rows={data?.rows} rowKey={(r) => r.key}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        empty={{ title: "No budgets set", description: "Set one yourself, or use “Suggest from data” for a starting point." }}
      />

      <SuggestBudgets open={suggesting} onClose={() => setSuggesting(false)} dimension={dimension} onDone={refresh} />
      {editing && <SetBudget row={editing.row} month={thisMonth} dimension={editing.dimension} onClose={() => setEditing(null)} />}
    </>
  );
}

/** One budget typed in, for one month or the same for several. */
function SetBudget({ row, month, dimension, onClose }: { row: Row | null; month?: string; dimension: string; onClose: () => void }) {
  const { currency } = useAccess();
  const choices = useSx<{ rows: Array<{ key: string; label: string }> }>(row ? null : "budgets/choices", { dimension });
  /* undefined is not typed in yet: the box then shows what is saved for that month */
  const [form, setForm] = React.useState<{ key: string; month: string; through: string; value?: number | null; units?: number | null }>(
    { key: row?.key ?? "", month: month ?? new Date().toISOString().slice(0, 7), through: "" });
  const held = useSx<{ key: string; rows: Array<{ month: string; units: number | null; value: number | null }> }>(
    form.key ? "budgets/held" : null, { dimension, key: form.key });
  const ready = !!form.key && held.data?.key === form.key;
  const set = ready ? held.data!.rows : [];
  const was = set.find((h) => h.month === form.month);
  const value = form.value === undefined ? was?.value ?? null : form.value;
  const units = form.units === undefined ? was?.units ?? null : form.units;
  const [busy, setBusy] = React.useState(false);
  const empty = value === null && units === null;
  const last = form.through || form.month;
  const clearing = empty && set.some((h) => h.month >= form.month && h.month <= last);

  const save = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "budgets",
        { dimension, key: form.key, month: form.month, through: form.through || undefined, value, units, clear: clearing }, { idempotencyKey: true });
      toast.success(out.message); mutateSx("budgets"); onClose();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={row ? `Budget for ${row.label}` : "Set a budget"}
      description="Saving replaces what is there for each month chosen. Leave both figures empty to clear it."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save}
          disabled={!ready || !form.month || (empty && !clearing)}>{clearing ? "Clear it" : "Save"}</Button>
      </>}>
      <div className="flex flex-col gap-3">
        {!row && <SelectField label={KEY_HEADER[dimension] ?? "Name"} value={form.key} placeholder="Choose one" onChange={(e) => setForm({ ...form, key: e.target.value })}
          error={choices.error ? errorMessage(choices.error) : (choices.data?.rows.length === 0
            ? "Nothing to choose from here. A budget covers every shop it is for, so pick the whole group in the top bar, or budget by company." : null)}
          options={(choices.data?.rows ?? []).map((c) => ({ value: c.key, label: c.label === c.key ? c.key : `${c.label} (${c.key})` }))} />}
        {held.error && <p className="text-[12px] font-medium text-bad-ink">{errorMessage(held.error)}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Month" type="month" value={form.month} onChange={(e) => setForm({ ...form, month: e.target.value })} />
          <TextField label="Same budget until (optional)" type="month" min={form.month} value={form.through} onChange={(e) => setForm({ ...form, through: e.target.value })} />
          <NumberField label="Sales" unit={currency} min={0} value={value} onChange={(v) => setForm((f) => ({ ...f, value: v }))} />
          <NumberField label="Units (optional)" min={0} value={units} onChange={(v) => setForm((f) => ({ ...f, units: v }))} />
        </div>
      </div>
    </Modal>
  );
}

function SuggestBudgets({ open, onClose, dimension, onDone }:
  { open: boolean; onClose: () => void; dimension: string; onDone: () => Promise<void> }) {
  const { currency } = useAccess();
  const [basis, setBasis] = React.useState<"demand" | "invoiced" | "reorder">("demand");
  const [growth, setGrowth] = React.useState<number | null>(0);
  const [preview, setPreview] = React.useState<null | {
    rows: Array<{ key: string; label: string; month: string; units: number; value: number | null; canSave: boolean; reason: string | null }>;
    basisLabel: string; message: string;
  }>(null);
  const [busy, setBusy] = React.useState(false);

  const run = async (apply: boolean) => {
    setBusy(true);
    try {
      const out = await sxSend<NonNullable<typeof preview>>("POST", "budgets/suggest",
        { dimension, basis, growthPct: growth ?? 0, apply });
      if (apply) { toast.success(out.message); mutateSx("budgets"); await onDone(); onClose(); }
      else setPreview(out);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Suggest budgets from the data" size="lg"
      description="A starting point built from what has actually happened."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button loading={busy} onClick={() => run(false)}>Preview</Button>
        <Button variant="primary" disabled={!preview} loading={busy} onClick={() => run(true)}>Save them</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <SelectField label="Build it from" value={basis} onChange={(e) => setBasis(e.target.value as typeof basis)}
          options={[
            { value: "demand", label: "Recent demand" },
            { value: "invoiced", label: "Recent invoiced sales" },
            { value: "reorder", label: "What the reorder plan says we need" },
          ]} />
        <NumberField label="Growth" value={growth} onChange={setGrowth} unit="%" step={1}
          hint="Leave at zero to match what happened." />
        {preview && (
          <>
            <Card title="What would be saved" subtitle={`From ${preview.basisLabel}`}>
              <p className="text-[13px] text-muted">{preview.message}</p>
            </Card>
            <DataTable caption="Suggested budgets"
              columns={[
                { key: "key", header: "Name", priority: 0, render: (r) => (
                  <span className="flex flex-col">
                    <span>{r.label}</span>
                    {!r.canSave && <span className="text-[12px] text-muted" title={r.reason ?? undefined}>Will not be saved — you see only part of it</span>}
                  </span>
                ) },
                { key: "month", header: "Month", priority: 1, render: (r) => formatMonth(r.month) },
                { key: "units", header: "Units", priority: 2, numeric: true, render: (r) => formatNumber(r.units) },
                { key: "value", header: "Value", priority: 3, numeric: true,
                  render: (r) => <Money value={r.value} currency={currency} compact /> },
              ]}
              rows={preview.rows} rowKey={(r) => `${r.key}|${r.month}`} pageSize={10} />
          </>
        )}
      </div>
    </Modal>
  );
}
