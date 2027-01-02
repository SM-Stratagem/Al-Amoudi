"use client";
/**
 * The developer console. Each view answers one question: what is this
 * deployment doing, and is any of it wrong?
 *
 * Everything here reads through the same gateway the product reads through,
 * so the console cannot show a figure the product would disagree with. The
 * styling is deliberately not the product's: a dark console is a reminder
 * that these are the machine's own numbers, not the shop's.
 */
import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle, Check, Copy, Eraser, KeyRound, RefreshCw, Save, ShieldAlert, X,
} from "lucide-react";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatNumber, relativeTime } from "@/lib/sx/format";
import { ConfirmDialog } from "@/components/sx";
import { Btn, Failed, Panel, Row, Waiting, inputClass, useCopy } from "./ui";
import { Maintenance } from "./Maintenance";
import { SignIns } from "./SignIns";
import { Messages } from "./Messages";
import { Features } from "./Features";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "features", label: "Features" },
  { key: "maintenance", label: "Maintenance" },
  { key: "signins", label: "Sign-ins" },
  { key: "messages", label: "Messages" },
  { key: "errors", label: "Errors" },
  { key: "settings", label: "Settings" },
  { key: "roles", label: "Roles" },
  { key: "routes", label: "Routes" },
  { key: "agent", label: "AI agent" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

export default function Console() {
  const [tab, setTab] = React.useState<TabKey>("overview");
  /* ?tab= opens a view directly, so a reminder can link to Maintenance. */
  React.useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("tab");
    const found = TABS.find((t) => t.key === asked);
    if (found) setTab(found.key);
  }, []);
  return (
    <div className="flex flex-col gap-4">
      <nav aria-label="Console views" className="flex flex-wrap gap-1 border-b border-[var(--console-line)] pb-px">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            aria-current={tab === t.key ? "page" : undefined}
            className={
              "sx-focus -mb-px rounded-t-lg border-b-2 px-3 py-2 text-[13px] " +
              (tab === t.key
                ? "border-[var(--console-accent)] font-semibold text-[var(--console-ink)]"
                : "border-transparent text-[var(--console-muted)] hover:text-[var(--console-ink)]")
            }
          >
            {t.label}
          </button>
        ))}
      </nav>

      {tab === "overview" ? <Overview />
        : tab === "features" ? <Features />
        : tab === "maintenance" ? <Maintenance />
        : tab === "signins" ? <SignIns />
        : tab === "messages" ? <Messages />
        : tab === "errors" ? <Errors />
        : tab === "settings" ? <Settings />
        : tab === "roles" ? <Roles />
        : tab === "routes" ? <Routes />
        : <Agent />}
    </div>
  );
}

/* ------------------------------------------------------------- overview  */

interface OverviewData {
  engine: {
    dialect: string; node: string; env: string; region: string | null; commit: string | null;
    branch: string | null; uptimeSec: number; timezone: string; today: string;
    planRunAt: number | null; planLines: number | null;
  };
  secrets: Array<{ name: string; set: boolean; why: string }>;
  ai: {
    enabled: boolean; provider: string; providerLabel: string; model: string | null;
    base: string; keySet: boolean; keyReadable: boolean; capUsd: number | null;
  };
  errors: {
    last24h: number; last7d: number;
    worst: Array<{ route: string; count: number; lastAt: number; message: string }>;
  };
  data: Record<string, number>;
  users: Array<{ role: string; total: number; active: number }>;
}

function Overview() {
  const { data, error, refresh } = useSx<OverviewData>("platform/overview");
  if (!data) return error ? <Failed error={error} retry={() => void refresh()} /> : <Waiting />;
  const e = data.engine;
  const missing = data.secrets.filter((s) => !s.set && s.name === "PF_SECRET_KEY");

  return (
    <div className="flex flex-col gap-4">
      {missing.length > 0 && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--console-warn-line)] bg-[var(--console-warn-bg)] p-3">
          <ShieldAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--console-warn)]" />
          <p className="text-[12px] leading-relaxed text-[var(--console-warn-ink)]">
            <strong>PF_SECRET_KEY is not set on this server.</strong> Saved secrets are encrypted with a key
            that only exists while the process is alive, so an API key saved now reads back as empty after
            the next deploy or cold start. Set it in the host&rsquo;s environment, then save the key again.
          </p>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Panel title="Engine">
          <Row label="Environment" value={e.env} tone={e.env === "production" ? "good" : undefined} />
          <Row label="Database" value={e.dialect} />
          <Row label="Node" value={e.node} />
          <Row label="Region" value={e.region ?? "—"} />
          <Row label="Commit" value={e.commit ?? "—"} />
          <Row label="Branch" value={e.branch ?? "—"} />
          <Row label="Up for" value={`${formatNumber(Math.round(e.uptimeSec / 60))} min`} />
          <Row label="Timezone" value={e.timezone} />
          <Row label="The company's today" value={e.today} />
          <Row label="Reorder plan last ran"
            value={e.planRunAt ? relativeTime(e.planRunAt) : "never"}
            tone={e.planRunAt ? undefined : "warn"} />
          <Row label="Plan lines" value={e.planLines === null ? "—" : formatNumber(e.planLines)} />
        </Panel>

        <Panel title="Secrets" note="Whether each is set. Never what it is.">
          {data.secrets.map((s) => (
            <div key={s.name} className="border-b border-[var(--console-hair)] py-2 last:border-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px]">{s.name}</span>
                <span className={"text-[11px] " + (s.set ? "text-[var(--console-accent)]" : "text-[var(--console-bad)]")}>
                  {s.set ? "set" : "not set"}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-[var(--console-muted-dim)]">{s.why}</p>
            </div>
          ))}
        </Panel>

        <Panel title="AI assistant">
          <Row label="Switched on" value={data.ai.enabled ? "yes" : "no"} tone={data.ai.enabled ? "good" : "warn"} />
          <Row label="Provider" value={data.ai.providerLabel} />
          <Row label="Model" value={data.ai.model ?? "not set"} tone={data.ai.model ? undefined : "warn"} />
          <Row label="Address" value={data.ai.base} />
          <Row label="Key saved" value={data.ai.keySet ? "yes" : "no"} tone={data.ai.keySet ? "good" : "warn"} />
          <Row label="Key readable"
            value={data.ai.keySet ? (data.ai.keyReadable ? "yes" : "no — PF_SECRET_KEY missing") : "—"}
            tone={!data.ai.keySet ? undefined : data.ai.keyReadable ? "good" : "bad"} />
          <Row label="Monthly cap" value={data.ai.capUsd ? `$${data.ai.capUsd}` : "none"} />
          <p className="mt-2 text-[11px] text-[var(--console-muted-dim)]">
            {data.ai.keySet && data.ai.model
              ? "A real model is answering. Without a key the built-in answerer runs instead."
              : "The built-in answerer is running: it matches keywords against eight look-ups and cannot handle a freeform question. Set a provider, a key and a model under Settings."}
          </p>
        </Panel>

        <Panel title="Errors" note="Since the log was last cleared.">
          <Row label="Last 24 hours" value={formatNumber(data.errors.last24h)}
            tone={data.errors.last24h > 0 ? "bad" : "good"} />
          <Row label="Last 7 days" value={formatNumber(data.errors.last7d)}
            tone={data.errors.last7d > 0 ? "warn" : "good"} />
          {data.errors.worst.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-[11px] font-semibold text-[var(--console-muted)]">What keeps breaking</p>
              <ul className="flex flex-col gap-1">
                {data.errors.worst.map((w) => (
                  <li key={w.route} className="rounded-lg border border-[var(--console-line-strong)] p-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-mono text-[11px]">{w.route}</span>
                      <span className="shrink-0 text-[11px] text-[var(--console-bad)]">×{w.count}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--console-muted-dim)]">{w.message}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>

        <Panel title="What is in the database">
          {Object.entries(data.data).map(([k, v]) => (
            <Row key={k} label={k.replace(/_/g, " ")} value={formatNumber(v)} />
          ))}
        </Panel>

        <Panel title="Who can sign in">
          {data.users.map((r) => (
            <Row key={r.role} label={r.role}
              value={`${formatNumber(r.active)} active of ${formatNumber(r.total)}`} />
          ))}
        </Panel>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- errors  */

interface ErrorRow {
  id: number; at: number; route: string; message: string; status: number | null;
  requestId: string | null; stack: string | null; source: string; digest: string | null; userName: string | null;
}

function Errors() {
  const [route, setRoute] = React.useState("");
  const path = `maintenance/errors?limit=200${route.trim() ? `&route=${encodeURIComponent(route.trim())}` : ""}`;
  const { data, error, refresh, refreshing } = useSx<{
    rows: ErrorRow[]; total: number; retentionDays: number; empty: string | null;
  }>(path);
  const [asking, setAsking] = React.useState(false);

  const clear = async () => {
    const out = await sxSend<{ message: string }>("POST", "maintenance/errors/clear", { confirm: true }, { idempotencyKey: true });
    toast.success(out.message);
    mutateSx("maintenance/errors");
    mutateSx("maintenance/health");
    mutateSx("platform/overview");
  };

  return (
    <Panel
      title="Error log"
      note={data ? `Every failure the server caught, newest first. Kept ${data.retentionDays} days. ${formatNumber(data.total)} in the log.` : undefined}
      action={<>
        <Btn onClick={() => void refresh()} busy={refreshing} icon={RefreshCw}>Refresh</Btn>
        <Btn onClick={() => setAsking(true)} icon={Eraser} tone="danger" disabled={!data || data.total === 0}>Clear the log</Btn>
      </>}
    >
      <input
        value={route}
        onChange={(e) => setRoute(e.target.value)}
        placeholder="Filter by route"
        aria-label="Filter errors by route"
        className={inputClass + " mb-3 md:max-w-sm"}
      />
      {!data ? (error ? <Failed error={error} retry={() => void refresh()} /> : <Waiting />)
        : data.rows.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-[var(--console-accent)]">
            {data.empty ?? "Nothing has gone wrong."}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {data.rows.map((r) => (
              <li key={r.id} className="rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-field)] p-2.5">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="rounded bg-[var(--console-bad-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--console-bad)]">
                    {r.status ?? "—"}
                  </span>
                  <span className="font-mono text-[12px]">{r.route}</span>
                  <span className="text-[11px] text-[var(--console-muted-dim)]">{r.source}</span>
                  <span className="ml-auto text-[11px] text-[var(--console-muted-dim)]">{relativeTime(r.at)}</span>
                </div>
                <p className="mt-1 break-words font-mono text-[11px] leading-snug text-[var(--console-ink-dim)]">{r.message}</p>
                <p className="mt-1 text-[10px] text-[var(--console-faint)]">
                  {r.userName ? `${r.userName} · ` : ""}{r.requestId ? `reference ${r.requestId}` : "no reference"}
                  {r.digest ? ` · digest ${r.digest}` : ""}
                </p>
                {r.stack && (
                  <details className="mt-1">
                    <summary className="sx-focus cursor-pointer text-[11px] text-[var(--console-muted)]">Stack</summary>
                    <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-snug text-[var(--console-ink-dim)]">{r.stack}</pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Clear the error log?"
        message="Every entry is removed. Do this once you have read them: they cannot be brought back."
        confirmLabel="Clear the log"
        tone="danger"
        onConfirm={clear}
      />
    </Panel>
  );
}

/* ------------------------------------------------------------- settings  */

interface SettingRow {
  key: string; group: string; label: string; help: string; type: string;
  options: Array<{ value: string; label: string }> | null; unit: string | null;
  readBy: string; default: string; value: string | null; hasValue?: boolean;
  isDefault: boolean; sensitive: boolean;
}

function Settings() {
  const { data: groups } = useSx<{ groups: Array<{ key: string; label: string; help: string }> }>("settings?group=ai");
  const [group, setGroup] = React.useState("ai");
  const { data, loading, error, refresh } = useSx<{ rows: SettingRow[] }>(`settings?group=${group}`);
  const [edits, setEdits] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => { setEdits({}); }, [group]);

  const save = async () => {
    const keys = Object.keys(edits);
    if (keys.length === 0) { toast.info("Nothing has changed."); return; }
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("PUT", "settings", { values: edits });
      toast.success(out.message);
      setEdits({});
      mutateSx(`settings?group=${group}`);
      mutateSx("platform/overview");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col gap-3">
      <Panel
        title="Settings"
        note="The live values on this deployment. A save takes effect on the next request — no deploy."
        action={<Btn onClick={save} busy={busy} tone="primary" icon={Save}>
          Save {Object.keys(edits).length > 0 ? `${Object.keys(edits).length} change${Object.keys(edits).length === 1 ? "" : "s"}` : ""}
        </Btn>}
      >
        <div className="mb-3 flex flex-wrap gap-1">
          {(groups?.groups ?? []).map((g) => (
            <button
              key={g.key}
              type="button"
              onClick={() => setGroup(g.key)}
              className={
                "sx-focus rounded-lg border px-2 py-1 text-[11px] " +
                (group === g.key
                  ? "border-[var(--console-accent-line)] bg-[var(--console-accent-bg)] text-[var(--console-accent-ink)]"
                  : "border-[var(--console-line-strong)] text-[var(--console-muted)] hover:bg-[var(--console-hover)]")
              }
            >
              {g.label}
            </button>
          ))}
        </div>

        {!data && error ? <Failed error={error} retry={() => void refresh()} /> : loading || !data ? <Waiting /> : (
          <ul className="flex flex-col divide-y divide-[var(--console-hair)]">
            {data.rows.map((r) => (
              <li key={r.key} className="grid gap-2 py-3 md:grid-cols-[1fr_320px]">
                <div className="min-w-0">
                  <label htmlFor={`s-${r.key}`} className="block text-[12px] font-semibold text-[var(--console-ink)]">{r.label}</label>
                  <p className="font-mono text-[10px] text-[var(--console-faint)]">{r.key}</p>
                  {r.help && <p className="mt-0.5 text-[11px] leading-snug text-[var(--console-muted-dim)]">{r.help}</p>}
                  <p className="mt-0.5 text-[10px] text-[var(--console-faint)]">read by {r.readBy}</p>
                </div>
                <div>
                  {r.type === "bool" ? (
                    <select
                      id={`s-${r.key}`}
                      value={edits[r.key] ?? r.value ?? r.default}
                      onChange={(ev) => setEdits((p) => ({ ...p, [r.key]: ev.target.value }))}
                      className="sx-focus min-h-[34px] w-full rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-field)] px-2 text-[12px]"
                    >
                      <option value="1">On</option>
                      <option value="0">Off</option>
                    </select>
                  ) : r.type === "select" && r.options ? (
                    <select
                      id={`s-${r.key}`}
                      value={edits[r.key] ?? r.value ?? r.default}
                      onChange={(ev) => setEdits((p) => ({ ...p, [r.key]: ev.target.value }))}
                      className="sx-focus min-h-[34px] w-full rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-field)] px-2 text-[12px]"
                    >
                      {r.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    <input
                      id={`s-${r.key}`}
                      type={r.type === "secret" ? "password" : r.type === "number" ? "number" : "text"}
                      autoComplete="off"
                      value={edits[r.key] ?? (r.type === "secret" ? "" : r.value ?? "")}
                      placeholder={r.type === "secret" ? (r.hasValue ? "•••••• saved — type to replace" : "not set") : r.default}
                      onChange={(ev) => setEdits((p) => ({ ...p, [r.key]: ev.target.value }))}
                      className="sx-focus min-h-[34px] w-full rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-field)] px-2 font-mono text-[12px]"
                    />
                  )}
                  <p className="mt-1 text-[10px] text-[var(--console-faint)]">
                    {r.type === "secret"
                      ? r.hasValue ? "A value is saved. Leave it blank to keep it." : "Nothing saved."
                      : r.isDefault ? "standard value" : `standard is ${r.default || "(empty)"}`}
                    {r.unit ? ` · ${r.unit}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

/* ---------------------------------------------------------------- roles  */

function Roles() {
  const { data, error, refresh } = useSx<{
    permissions: string[];
    rows: Array<{ key: string; label: string; builtIn: boolean; permissions: string[]; drift: string | null }>;
  }>("platform/roles");
  if (!data) return error ? <Failed error={error} retry={() => void refresh()} /> : <Waiting />;

  return (
    <Panel title="Roles and permissions" note="What each role actually holds in this database.">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[11px]">
          <caption className="sr-only">Permissions held by each role</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 bg-[var(--console-panel)] p-1.5 text-left font-semibold text-[var(--console-ink)]">Permission</th>
              {data.rows.map((r) => (
                <th key={r.key} scope="col" className="p-1.5 text-center font-semibold text-[var(--console-ink)]">
                  <span className="block">{r.label}</span>
                  {r.drift && <span className="block text-[10px] font-normal text-[var(--console-warn)]">drift</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.permissions.map((p) => (
              <tr key={p} className="border-t border-[var(--console-hair)]">
                <th scope="row" className="sticky left-0 bg-[var(--console-panel)] p-1.5 text-left font-mono font-normal text-[var(--console-ink-dim)]">
                  {p}
                </th>
                {data.rows.map((r) => (
                  <td key={r.key} className="p-1.5 text-center">
                    {r.permissions.includes(p)
                      ? <Check size={13} aria-label="yes" className="mx-auto text-[var(--console-accent)]" />
                      : <X size={13} aria-label="no" className="mx-auto text-[var(--console-off)]" />}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.rows.some((r) => r.drift) && (
        <p className="mt-3 flex items-start gap-1.5 text-[11px] text-[var(--console-warn)]">
          <AlertTriangle size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
          A role marked <strong>drift</strong> holds different permissions in this database from the ones in
          the code. Re-seeding, or editing the role, puts them back in step.
        </p>
      )}
    </Panel>
  );
}

/* --------------------------------------------------------------- routes  */

function Routes() {
  const { data, error, refresh } = useSx<{
    rows: Array<{ module: string; method: string; path: string; writes: boolean }>;
    total: number; reads: number; writes: number;
  }>("platform/routes");
  const [q, setQ] = React.useState("");
  if (!data) return error ? <Failed error={error} retry={() => void refresh()} /> : <Waiting />;
  const rows = q
    ? data.rows.filter((r) => `${r.module} ${r.method} ${r.path}`.toLowerCase().includes(q.toLowerCase()))
    : data.rows;

  return (
    <Panel
      title="Every route the engine serves"
      note={`${formatNumber(data.total)} in all — ${formatNumber(data.reads)} read, ${formatNumber(data.writes)} write.`}
    >
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Filter by module, method or path"
        aria-label="Filter routes"
        className="sx-focus mb-3 min-h-[34px] w-full rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-field)] px-2.5 text-[12px] md:max-w-sm"
      />
      <ul className="grid gap-1 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => (
          <li key={`${r.method} ${r.path}`} className="flex items-baseline gap-2 rounded border border-[var(--console-hair)] px-2 py-1">
            <span className={
              "shrink-0 rounded px-1 py-0.5 font-mono text-[10px] " +
              (r.writes ? "bg-[var(--console-warn-chip)] text-[var(--console-warn)]" : "bg-[var(--console-accent-chip)] text-[var(--console-accent)]")
            }>{r.method}</span>
            <span className="truncate font-mono text-[11px]">{r.path}</span>
            <span className="ml-auto shrink-0 text-[10px] text-[var(--console-faint)]">{r.module}</span>
          </li>
        ))}
      </ul>
      {rows.length === 0 && <p className="py-6 text-center text-[12px] text-[var(--console-muted)]">Nothing matches &ldquo;{q}&rdquo;.</p>}
    </Panel>
  );
}

/* ---------------------------------------------------------------- agent  */

function Agent() {
  const copy = useCopy();
  const { data: manifest, error: manifestError, refresh: refreshManifest } = useSx<{
    company: string; mcpUrl: string; apiUrl: string;
    claudeDesktopConfig: unknown; claudeCodeCommand: string; curlExample: string;
  }>("agent/manifest");
  const { data: keys, error: keysError, refresh: refreshKeys } = useSx<{
    rows: Array<{
      id: number; name: string; prefix: string; scopes: string; createdAt: number;
      lastUsedAt: number | null; lastRoute: string | null; uses: number; state: string;
    }>;
    empty: string | null;
  }>("keys/list");

  return (
    <div className="flex flex-col gap-4">
      <Panel title="Connect an AI agent" note="The same keys the owner makes. Shown here so you can test them.">
        {manifest ? (
          <div className="flex flex-col gap-2">
            <Row label="MCP endpoint" value={manifest.mcpUrl} />
            <Row label="Data API" value={manifest.apiUrl} />
            <div className="mt-2 flex flex-wrap gap-2">
              <Btn icon={Copy} onClick={() => void copy(manifest.claudeCodeCommand, "Command")}>
                Copy the Claude Code command
              </Btn>
              <Btn icon={Copy} onClick={() => void copy(JSON.stringify(manifest.claudeDesktopConfig, null, 2), "Config")}>
                Copy the Claude Desktop config
              </Btn>
              <Link href="/dashboard/agent" className="sx-focus inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-raise)] px-2.5 text-[12px] hover:bg-[var(--console-hover)]">
                <KeyRound size={13} aria-hidden="true" /> Make a key
              </Link>
            </div>
          </div>
        ) : manifestError ? <Failed error={manifestError} retry={() => void refreshManifest()} /> : <Waiting />}
      </Panel>

      <Panel title="Your keys" action={<Btn icon={RefreshCw} onClick={() => mutateSx("keys/list")}>Refresh</Btn>}>
        {!keys ? (keysError ? <Failed error={keysError} retry={() => void refreshKeys()} /> : <Waiting />) : keys.rows.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-[var(--console-muted)]">{keys.empty}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {keys.rows.map((k) => (
              <li key={k.id} className="flex flex-wrap items-baseline gap-2 rounded-lg border border-[var(--console-line-strong)] p-2.5">
                <span className="text-[12px] font-semibold">{k.name}</span>
                <span className="font-mono text-[11px] text-[var(--console-muted-dim)]">{k.prefix}…</span>
                <span className={
                  "rounded px-1.5 py-0.5 text-[10px] " +
                  (k.state === "live" ? "bg-[var(--console-accent-chip)] text-[var(--console-accent)]" : "bg-[var(--console-bad-bg)] text-[var(--console-bad)]")
                }>{k.state}</span>
                <span className="ml-auto text-[11px] text-[var(--console-muted-dim)]">
                  {k.uses === 0 ? "never used" : `${formatNumber(k.uses)} calls · ${k.lastUsedAt ? relativeTime(k.lastUsedAt) : "—"}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
