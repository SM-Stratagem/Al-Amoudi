"use client";
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  AsOfChip, Button, Card, DataTable, EmptyState, Modal, NumberField, Num, RequirePermission,
  SelectField, Stat, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { Tabs } from "@/components/sx";
import { MOVEMENT_CLASSES } from "@/lib/sx/constants";

export default function MslPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { can } = useAccess();
  const { values, set } = useParams(["tab", "branch", "region", "group"]);
  const [adding, setAdding] = React.useState(false);

  return (
    <PageShell
      title="Minimum shelf stock"
      section="Stock"
      subtitle="The least we want on a shelf, so the counter does not run dry."
      explain={
        <>
          More than one rule can reach the same part at the same place. The{" "}
          <strong>most specific wins</strong>, and the order is shown on the Rules tab so you can
          see which one is being used. A negative balance counts as zero here, and is flagged:
          you cannot sell from a negative shelf.
        </>
      }
      actions={can(["settings.manage"]) || can(["data.manage"])
        ? <Button size="sm" variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add a rule</Button>
        : undefined}
      filters={values.tab}
    >
      <Tabs ariaLabel="Minimum shelf stock views" tabs={[
        { key: "below", label: "Below minimum" },
        { key: "rules", label: "Rules" },
        { key: "suggest", label: "Suggest from the parc" },
      ]}>
        {(tab) =>
          tab === "rules" ? <Rules />
          : tab === "suggest" ? <Suggest branch={values.branch} onPick={(v) => set({ branch: v })} />
          : <Below values={values} set={set} />
        }
      </Tabs>
      <AddRule open={adding} onClose={() => setAdding(false)} />
    </PageShell>
  );
}

function Below({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; movementClass: string | null;
      locationCode: string; locationName: string; region: string | null;
      onHand: number; negative: boolean; countedAs: number; minShelf: number; short: number;
      ruleUsed: string; link: { href: string } }>;
    total: number; byRegion: Array<{ region: string; lines: number; unitsShort: number }>;
    byStore: Array<{ code: string; name: string; lines: number; unitsShort: number }>;
    minimumsSet: number; hasData: boolean;
    note: string; asOf: string;
  }>("msl/below", { ...values, limit: 50 });
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string; region: string | null }> }>("stock/locations");
  const branches = (locations?.rows ?? []).filter((l) => l.kind === "branch" || l.kind === "store");
  const known = data !== undefined && data.hasData && data.minimumsSet > 0 ? data : null;
  const why = !data ? undefined
    : !data.hasData ? "No stock has been loaded yet."
    : data.minimumsSet === 0 ? "No shelf has a minimum set yet. Add a rule under Rules." : undefined;

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {/* With no stock loaded, or no minimum set anywhere, a zero here
            would read as "all fine"; the tiles say why there is no figure */}
        <Stat label="Lines below minimum" value={known ? <Num value={known.total} /> : null} loading={loading}
          reason={why} status={known ? (known.total > 0 ? "warn" : "good") : undefined} asOf={data?.asOf} source="erp" />
        <Stat label="Units short" reason={why}
          value={known ? <Units value={known.byRegion.reduce((a, r) => a + r.unitsShort, 0)} compact /> : null} loading={loading} />
        <Stat label="Stores affected" reason={why}
          value={known ? <Num value={(known.byStore ?? []).length} /> : null} loading={loading} />
      </div>

      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SelectField label="Store" value={values.branch} onChange={(e) => set({ branch: e.target.value })}
          placeholder="Everywhere" className="md:w-64"
          options={branches.map((b) => ({ value: b.code, label: `${b.name} · ${b.kind === "store" ? "Main store" : "Branch"}` }))} />
        {values.branch && <Button size="sm" variant="ghost" onClick={() => set({ branch: "" })}>Clear</Button>}
      </div>

      <DataTable
        caption="Parts below their minimum shelf stock"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "locationName", header: "Where", priority: 2, render: (r) => r.locationName },
          { key: "onHand", header: "On hand", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.onHand,
            render: (r) => r.negative
              ? <span className="font-semibold text-bad-ink" title="A negative balance is a counting error, and counts as zero here.">
                  {formatNumber(r.onHand)} (counts as 0)
                </span>
              : <Units value={r.onHand} /> },
          { key: "minShelf", header: "Minimum", priority: 3, numeric: true, render: (r) => <Units value={r.minShelf} /> },
          { key: "short", header: "Short by", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.short,
            render: (r) => <span className="font-semibold text-bad-ink">{formatNumber(r.short)}</span> },
          { key: "movementClass", header: "Class", priority: 5, render: (r) => r.movementClass ?? "—" },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`} rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        filtered={Boolean(values.branch || values.region || values.group)}
        hasData={data ? data.hasData : undefined}
        empty={data && data.minimumsSet === 0
          ? { title: "No minimums set yet", description: "Without a rule, nothing has a minimum and nothing can be below it." }
          : { reason: "clear", title: "Every shelf is at or above its minimum", description: "Nothing needs topping up." }}
      />
    </>
  );
}

function Rules() {
  const { can } = useAccess();
  const { data, loading } = useSx<{
    rows: Array<{ id: number; scope: string; scopeLabel: string; region: string | null;
      locationCode: string | null; group: string | null; movementClass: string | null;
      partNo: string | null; minUnits: number; precedence: number; source: string }>;
    total: number;
    precedence: Array<{ scope: string; precedence: number; label: string }>;
    companyMinimum: number;
  }>("msl/rules", { limit: 200 });

  const remove = async (id: number) => {
    try {
      const out = await sxSend<{ message: string }>("DELETE", `msl/rules?id=${id}`);
      toast.success(out.message);
      mutateSx("msl");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <Card className="mb-4" title="Which rule wins"
        subtitle="When more than one could apply, the most specific is used.">
        <ol className="flex flex-col gap-1.5">
          {(data?.precedence ?? []).map((p, i) => (
            <li key={p.scope} className="flex items-center gap-2 text-[13px]">
              <span className="sx-tabular flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cream text-[11px] font-bold">
                {i + 1}
              </span>
              {p.label}
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[12px] text-muted">
          The company-wide minimum is {data?.companyMinimum ?? 0}
          {(data?.companyMinimum ?? 0) === 0 ? " — which means it is off." : "."}
        </p>
      </Card>

      <DataTable
        caption="Minimum shelf stock rules"
        columns={[
          { key: "scopeLabel", header: "Applies to", priority: 0, render: (r) => r.scopeLabel },
          { key: "what", header: "Which one", priority: 1,
            render: (r) => r.partNo ?? r.locationCode ?? r.group ?? r.movementClass ?? r.region ?? "—" },
          { key: "minUnits", header: "Keep at least", priority: 2, numeric: true, sortable: true,
            sortValue: (r) => r.minUnits, render: (r) => <Units value={r.minUnits} /> },
          { key: "precedence", header: "Wins over", priority: 3, numeric: true, sortable: true,
            sortValue: (r) => r.precedence, render: (r) => <Num value={r.precedence} /> },
          ...(can("settings.manage") ? [{
            key: "actions", header: "",
            render: (r: { id: number }) => (
              <Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove the rule"
                onClick={(e) => { e.stopPropagation(); void remove(r.id); }} />
            ),
          }] : []),
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "No rules yet", description: "Without a rule, nothing has a minimum and nothing can be below it." }}
      />
    </>
  );
}

function Suggest({ branch, onPick }: { branch: string; onPick: (v: string) => void }) {
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string }> }>("stock/locations");
  const branches = (locations?.rows ?? []).filter((l) => l.kind === "branch");
  const active = branch || branches[0]?.code || "";
  const { data, loading } = useSx<{
    branch: string;
    rows: Array<{ partNo: string; name: string; group: string; movementClass: string | null;
      current: number | null; suggested: number | null; parc?: number; fits?: number; reason: string }>;
    total: number; note: string;
  }>(active ? "msl/suggest" : null, { branch: active });

  if (branches.length === 0) {
    return <Card><EmptyState title="No branch is open to you" /></Card>;
  }

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>
      <div className="sx-card mb-4 p-3">
        <SelectField label="Branch" value={active} onChange={(e) => onPick(e.target.value)} className="md:w-64"
          options={branches.map((b) => ({ value: b.code, label: b.name }))} />
      </div>
      <DataTable
        caption="Suggested minimum shelf stock from the local parc"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "group", header: "Group", priority: 4, render: (r) => r.group },
          { key: "movementClass", header: "Class", priority: 3, render: (r) => r.movementClass ?? "—" },
          { key: "current", header: "Now", priority: 1, numeric: true,
            render: (r) => r.current === null ? <span className="text-muted">Not set</span> : <Units value={r.current} /> },
          { key: "suggested", header: "Suggested", priority: 2, numeric: true, sortable: true,
            sortValue: (r) => r.suggested,
            render: (r) => r.suggested === null
              ? <span className="text-muted" title={r.reason}>Can&apos;t suggest</span>
              : <span className={cx("font-semibold", r.current !== null && r.suggested > r.current && "text-warn-ink")}>
                  {formatNumber(r.suggested)}
                </span> },
          { key: "reason", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.reason}</span> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.partNo} loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "Nothing to suggest for this branch" }}
      />
    </>
  );
}

function AddRule({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [scope, setScope] = React.useState("branch");
  const [target, setTarget] = React.useState("");
  const [minUnits, setMinUnits] = React.useState<number | null>(3);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string; region: string | null }> }>("stock/locations");
  const { data: filters } = useSx<{ groups: Array<{ value: string; label: string }> }>("parts/filters");
  const regions = [...new Set((locations?.rows ?? []).map((l) => l.region).filter(Boolean))] as string[];

  const options = scope === "branch" ? (locations?.rows ?? []).map((l) => ({ value: l.code, label: l.name }))
    : scope === "region" ? regions.map((r) => ({ value: r, label: r }))
    : scope === "group" ? (filters?.groups ?? [])
    : scope === "class" ? Object.entries(MOVEMENT_CLASSES).map(([k, v]) => ({ value: k, label: v.label }))
    : [];

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const body: Record<string, unknown> = { scope, minUnits };
      if (scope === "branch") body.locationCode = target;
      if (scope === "region") body.region = target;
      if (scope === "group") body.group = target;
      if (scope === "class") body.movementClass = target;
      if (scope === "part") body.partNo = target;
      const out = await sxSend<{ message: string }>("POST", "msl/rules", body, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("msl");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Add a minimum shelf stock rule"
      description="The most specific rule that reaches a part is the one used."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save the rule</Button></>}>
      <div className="flex flex-col gap-3">
        <SelectField label="What does it apply to?" value={scope}
          onChange={(e) => { setScope(e.target.value); setTarget(""); }}
          options={[
            { value: "part", label: "One part" },
            { value: "class", label: "A movement class" },
            { value: "group", label: "A part group" },
            { value: "branch", label: "One store" },
            { value: "region", label: "A region" },
          ]} />
        {scope === "part" ? (
          <label className="min-w-0">
            <span className="mb-1 block text-[12px] font-semibold">Part number</span>
            <input value={target} onChange={(e) => setTarget(e.target.value)}
              className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
          </label>
        ) : (
          <SelectField label="Which one?" value={target} onChange={(e) => setTarget(e.target.value)}
            placeholder="Choose one" options={options} />
        )}
        <NumberField label="Keep at least" value={minUnits} onChange={setMinUnits} unit="units" min={0} />
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </div>
    </Modal>
  );
}

