"use client";
import * as React from "react";
import { History, RotateCcw, Save } from "lucide-react";
import {
  Button, Card, ColorField, DataTable, EmptyState, NumberField, RequirePermission,
  SearchBox, SecretField, SelectField, Skeleton, TextField, Toggle, cx,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { relativeTime } from "@/lib/sx/format";

interface Def {
  key: string; group: string; label: string; help: string; type: string;
  options: Array<{ value: string; label: string }> | null; unit: string | null;
  readBy: string; default: string; value: string | null; hasValue?: boolean;
  isDefault: boolean; sensitive: boolean;
}

export default function SettingsPage() {
  return <RequirePermission perm="settings.manage"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["group", "q"]);
  const { data, loading, refresh } = useSx<{
    groups: ReadonlyArray<{ key: string; label: string; help: string }>;
    rows: Def[]; total: number;
  }>("settings", { group: values.group });

  const [edits, setEdits] = React.useState<Record<string, string | number | boolean | null | undefined>>({});
  const [busy, setBusy] = React.useState(false);
  const [showHistory, setShowHistory] = React.useState(false);
  const [showReadBy, setShowReadBy] = React.useState(false);

  const dirty = Object.keys(edits).length;

  const save = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("PUT", "settings", { values: edits });
      toast.success(out.message);
      setEdits({});
      await refresh();
      mutateSx("branding");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const reset = async (key: string) => {
    try {
      const out = await sxSend<{ message: string }>("POST", "settings/reset", { key });
      toast.success(out.message);
      setEdits((s) => { const n = { ...s }; delete n[key]; return n; });
      await refresh();
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const rows = (data?.rows ?? []).filter((r) =>
    !values.q || r.label.toLowerCase().includes(values.q.toLowerCase()) || r.key.toLowerCase().includes(values.q.toLowerCase()));

  const byGroup = new Map<string, Def[]>();
  for (const r of rows) {
    const list = byGroup.get(r.group) ?? [];
    list.push(r);
    byGroup.set(r.group, list);
  }

  const field = (d: Def) => {
    const current = (edits[d.key] ?? d.value ?? d.default) as string;
    const onChange = (v: string | number | boolean | null | undefined) =>
      setEdits((s) => ({ ...s, [d.key]: v }));

    if (d.type === "bool") {
      return <Toggle label={d.label} description={d.help || undefined}
        checked={current === "1" || current === "true" || current === true as unknown as string}
        onChange={(v) => onChange(v ? "1" : "0")} />;
    }
    if (d.type === "secret") {
      return <SecretField label={d.label} hasValue={Boolean(d.hasValue)}
        hint={d.help || undefined} onChange={(v) => onChange(v)} />;
    }
    if (d.type === "select") {
      return <SelectField label={d.label} hint={d.help || undefined} value={current}
        onChange={(e) => onChange(e.target.value)} options={d.options ?? []} />;
    }
    if (d.type === "number") {
      return <NumberField label={d.label} hint={d.help || undefined} unit={d.unit ?? undefined}
        value={current === "" ? null : Number(current)} onChange={(v) => onChange(v === null ? "" : v)} />;
    }
    if (d.key === "branding.brand" || d.key === "branding.brandInk" || d.key === "branding.brandDeep") {
      return <ColorField label={d.label} hint={d.help || undefined} value={current} onChange={onChange} />;
    }
    return <TextField label={d.label} hint={d.help || undefined} value={current}
      onChange={(e) => onChange(e.target.value)} />;
  };

  return (
    <PageShell
      title="Settings"
      section="Admin"
      subtitle="Every number this product uses to make a decision."
      explain={
        <>
          Switch on <strong>Show what reads each setting</strong> to see which part of the product
          a change will move. Every one can be put back to the standard value, and every change is kept in a
          history with who made it. Secrets are encrypted and never sent back to the browser.
        </>
      }
      actions={
        <>
          <Button size="sm" icon={History} onClick={() => setShowHistory((v) => !v)}>
            {showHistory ? "Hide history" : "History"}
          </Button>
          <Button size="sm" variant="primary" icon={Save} disabled={!dirty} loading={busy} onClick={save}>
            Save {dirty ? `(${dirty})` : ""}
          </Button>
        </>
      }
      filters={values.group}
      noInsights
    >
      {showHistory && <SettingHistory />}

      <div className="sx-card mb-4 flex flex-col gap-2 p-3">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search every setting" />
        <Toggle label="Show what reads each setting" description="For whoever maintains the product: the part of the product each one feeds."
          checked={showReadBy} onChange={setShowReadBy} />
        <div className="sx-scroll-x -mx-1 px-1">
          <div className="flex w-max gap-1.5">
            <Button size="sm" variant={values.group ? "secondary" : "primary"} onClick={() => set({ group: "" })}>
              Everything
            </Button>
            {(data?.groups ?? []).map((g) => (
              <Button key={g.key} size="sm" variant={values.group === g.key ? "primary" : "secondary"}
                onClick={() => set({ group: g.key })}>{g.label}</Button>
            ))}
          </div>
        </div>
      </div>

      {dirty > 0 && (
        <div className="sx-card sticky top-[72px] z-20 mb-4 flex items-center justify-between gap-2 border-primary p-3">
          <p className="text-[13px]">
            <span className="font-semibold">{dirty}</span> {dirty === 1 ? "change" : "changes"} not saved yet.
          </p>
          <span className="flex gap-2">
            <Button size="sm" onClick={() => setEdits({})}>Discard</Button>
            <Button size="sm" variant="primary" loading={busy} onClick={save}>Save them</Button>
          </span>
        </div>
      )}

      {loading && <Skeleton className="h-96 rounded-xl" />}

      {[...byGroup.entries()].map(([groupKey, defs]) => {
        const g = (data?.groups ?? []).find((x) => x.key === groupKey);
        return (
          <Card key={groupKey} className="mb-4" title={g?.label ?? groupKey} subtitle={g?.help}>
            <div className="grid gap-4 md:grid-cols-2">
              {defs.map((d) => (
                <div key={d.key} className="min-w-0">
                  {field(d)}
                  {(showReadBy || !d.isDefault || d.sensitive) && <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                    {showReadBy && <span>Read by: {d.readBy}</span>}
                    {!d.isDefault && !d.sensitive && (
                      <button type="button" onClick={() => reset(d.key)}
                        className="sx-focus flex items-center gap-1 rounded text-brand-deep underline">
                        <RotateCcw size={10} aria-hidden="true" /> Reset to standard
                      </button>
                    )}
                    {d.sensitive && <span className="sx-chip bg-warn-soft text-warn-ink">Sensitive</span>}
                  </div>}
                </div>
              ))}
            </div>
          </Card>
        );
      })}

      {!loading && rows.length === 0 && (
        <Card><EmptyState title="No setting matches" description="Try a shorter search." /></Card>
      )}
    </PageShell>
  );
}

function SettingHistory() {
  const { data, loading } = useSx<{
    rows: Array<{ id: number; key: string; label: string; oldValue: string | null; newValue: string | null; at: number; byName: string | null }>;
    total: number;
  }>("settings/history", { limit: 50 });
  return (
    <Card className="mb-4" title="What has changed" padding="none">
      <DataTable caption="Setting changes" className="border-0 shadow-none"
        columns={[
          { key: "label", header: "Setting", priority: 0, render: (r) => r.label },
          { key: "oldValue", header: "Was", priority: 2, render: (r) => <span className="text-muted">{r.oldValue ?? "—"}</span> },
          { key: "newValue", header: "Became", priority: 1, render: (r) => <span className="font-medium">{r.newValue ?? "—"}</span> },
          { key: "byName", header: "By", priority: 3, render: (r) => r.byName ?? "—" },
          { key: "at", header: "When", priority: 4, render: (r) => relativeTime(r.at) },
        ]}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} pageSize={10}
        empty={{ title: "Nothing has been changed yet" }} />
    </Card>
  );
}
