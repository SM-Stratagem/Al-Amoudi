"use client";
/**
 * /admin → Maintenance: what somebody needs when the site is in trouble, or
 * about to be worked on. Health first, because that is the question; then the
 * switches, in the order they are reached for.
 *
 * Every write here goes through server/modules/maintenance.ts, which only the
 * platform.admin permission opens, and each one lands in the audit list at
 * the bottom of this page.
 */
import * as React from "react";
import { AlertTriangle, Download, LogOut, Play, PlayCircle, Power, RefreshCw, Save, Trash2, Unlock } from "lucide-react";
import { ConfirmDialog } from "@/components/sx";
import { useAction, useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, isSxError, sxSend, sxUrl } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatNumber, relativeTime } from "@/lib/sx/format";
import { Btn, Loadable, Panel, Row, inputClass } from "./ui";

export function Maintenance() {
  return (
    <div className="flex flex-col gap-4">
      <Health />
      <div className="grid gap-4 xl:grid-cols-2">
        <Mode />
        <Jobs />
      </div>
      <Backup />
      <Sessions />
      <Locked />
      <ConsoleAudit />
      <ClearBusinessData />
    </div>
  );
}

/* ---------------------------------------------------------------- backup */

function Backup() {
  const q = useSx<{ lastAt: number | null; overdue: boolean; remindDays: number }>("maintenance/backup/status");
  const download = () => {
    window.location.assign(sxUrl("maintenance/backup"));
    /* the download records itself; read the time back once it has had a moment */
    setTimeout(() => mutateSx("maintenance/backup/status"), 3_000);
  };
  return (
    <Panel
      title="Backup"
      note="Railway keeps its own backups of the database (the Postgres service's Backups tab). They go if the volume goes, so keep this copy somewhere else as well."
      action={<Btn icon={Download} onClick={download}>Download a backup</Btn>}
    >
      <Loadable q={q}>{(b) => (
        <div className="flex flex-col gap-2">
          <Row label="Latest copy downloaded" value={b.lastAt ? relativeTime(b.lastAt) : "Never"} tone={b.overdue ? "warn" : "good"} />
          <p className="text-[12px] leading-relaxed text-[var(--console-muted)]">
            One file with every table. Passwords are hashed and stored credentials stay encrypted, but it names real
            people: keep it where only you can reach it. To restore it into a new, empty database:
          </p>
          <code className="block break-all rounded-lg bg-[var(--console-bg)] px-2 py-1.5 font-mono text-[11px]">
            node --experimental-strip-types scripts/restore-backup.ts backup.json
          </code>
          <p className="text-[12px] text-[var(--console-muted)]">
            You are reminded when the latest copy is older than {b.remindDays} days (Settings, Security).
          </p>
        </div>
      )}</Loadable>
    </Panel>
  );
}

/* ---------------------------------------------------------------- health */

interface HealthData {
  ok: boolean;
  db: { dialect: string; up: boolean; latencyMs: number; tables: number; tablesExpected: number | null;
    schemaVersion: number | null; codeSchemaVersion: number; schemaAppliedAt: number | null };
  app: { env: string; commit: string | null; branch: string | null; region: string | null; node: string; uptimeSec: number };
  maintenance: { on: boolean; message: string | null; at: number | null; by: string | null };
  counts: { activeSessions: number; lockedAccounts: number; errors24h: number };
  lastJobAt: number | null;
  warnings: string[];
}

function Health() {
  const q = useSx<HealthData>("maintenance/health", undefined, { poll: 60_000 });
  return (
    <Panel
      title="Health"
      note="Read now, and again every minute while this page is open."
      action={<Btn icon={RefreshCw} busy={q.refreshing} onClick={() => void q.refresh()}>Check again</Btn>}
    >
      <Loadable q={q}>{(h) => (
        <div className="flex flex-col gap-3">
          {h.warnings.length > 0 ? (
            <ul role="alert" className="flex flex-col gap-1 rounded-xl border border-[var(--console-warn-line)] bg-[var(--console-warn-bg)] p-3">
              {h.warnings.map((w) => (
                <li key={w} className="flex items-start gap-2 text-[12px] leading-relaxed text-[var(--console-warn-ink)]">
                  <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--console-warn)]" />
                  {w}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] text-[var(--console-accent)]">Everything checked is as it should be.</p>
          )}
          <div className="grid gap-x-6 md:grid-cols-3">
            <div>
              <Row label="Database" value={h.db.up ? "answering" : "not answering"} tone={h.db.up ? "good" : "bad"} />
              <Row label="Kind" value={h.db.dialect} />
              <Row label="Answers in" value={`${h.db.latencyMs} ms`} tone={h.db.latencyMs > 250 ? "warn" : undefined} />
              <Row label="Tables" value={h.db.tablesExpected === null ? formatNumber(h.db.tables) : `${formatNumber(h.db.tables)} of ${formatNumber(h.db.tablesExpected)}`}
                tone={h.db.tablesExpected !== null && h.db.tables < h.db.tablesExpected ? "warn" : undefined} />
              <Row label="Schema version"
                value={h.db.schemaVersion === null ? "not recorded"
                  : h.db.schemaVersion === h.db.codeSchemaVersion ? `${h.db.schemaVersion}${h.db.schemaAppliedAt ? `, brought up ${relativeTime(h.db.schemaAppliedAt)}` : ""}`
                  : `${h.db.schemaVersion} (this release: ${h.db.codeSchemaVersion})`}
                tone={h.db.schemaVersion === h.db.codeSchemaVersion ? undefined : "warn"} />
            </div>
            <div>
              <Row label="Environment" value={h.app.env} />
              <Row label="Commit" value={h.app.commit ?? "—"} />
              <Row label="Branch" value={h.app.branch ?? "—"} />
              <Row label="Region" value={h.app.region ?? "—"} />
              <Row label="Up for" value={`${formatNumber(Math.round(h.app.uptimeSec / 60))} min`} />
            </div>
            <div>
              <Row label="Signed in now" value={formatNumber(h.counts.activeSessions)} />
              <Row label="Locked accounts" value={formatNumber(h.counts.lockedAccounts)} tone={h.counts.lockedAccounts > 0 ? "warn" : undefined} />
              <Row label="Errors, last 24 hours" value={formatNumber(h.counts.errors24h)} tone={h.counts.errors24h > 0 ? "bad" : "good"} />
              <Row label="Daily jobs last ran" value={h.lastJobAt ? relativeTime(h.lastJobAt) : "never"} tone={h.lastJobAt ? undefined : "warn"} />
              <Row label="Maintenance mode" value={h.maintenance.on ? "on" : "off"} tone={h.maintenance.on ? "warn" : undefined} />
            </div>
          </div>
        </div>
      )}</Loadable>
    </Panel>
  );
}

/* ------------------------------------------------------------------ mode */

interface ModeData { on: boolean; message: string | null; at: number | null; by: string | null }

function Mode() {
  const q = useSx<ModeData>("maintenance/mode");
  const act = useAction();
  const [message, setMessage] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);

  const change = async (on: boolean) => {
    const out = await act.run<{ message: string }>("PUT", "maintenance/mode", {
      on, message: on ? (message ?? q.data?.message ?? "").trim() || null : null,
    });
    toast.success(out.message);
    setMessage(null);
    mutateSx("maintenance/");
  };

  return (
    <Panel title="Maintenance mode" note="While it is on, only platform administrators can use the site.">
      <Loadable q={q}>{(m) => (
        <div className="flex flex-col gap-3">
          <p className={"text-[12px] " + (m.on ? "text-[var(--console-warn)]" : "text-[var(--console-accent)]")}>
            {m.on
              ? `On${m.by ? ` since ${m.by} switched it on` : ""}${m.at ? ` ${relativeTime(m.at)}` : ""}. Everyone else sees the maintenance page and cannot save.`
              : "Off. Everyone can work as usual."}
          </p>
          <label className="flex flex-col gap-1 text-[12px] text-[var(--console-muted)]">
            What people see
            <textarea
              value={message ?? m.message ?? ""}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={300}
              rows={2}
              placeholder="We are updating the system. Back shortly."
              className={inputClass + " py-2 text-[var(--console-ink)]"}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {m.on ? (
              <>
                <Btn tone="primary" icon={Power} busy={act.busy} onClick={() => void change(false).catch((e) => toast.error(errorMessage(e)))}>
                  Switch it off
                </Btn>
                {message !== null && (
                  <Btn icon={Save} busy={act.busy} onClick={() => void change(true).catch((e) => toast.error(errorMessage(e)))}>Save the message</Btn>
                )}
              </>
            ) : (
              <Btn tone="danger" icon={Power} busy={act.busy} onClick={() => setAsking(true)}>Switch it on</Btn>
            )}
          </div>
          <ConfirmDialog
            open={asking}
            onClose={() => setAsking(false)}
            title="Switch maintenance mode on?"
            message="Everyone who is not a platform administrator is sent to the maintenance page at once, and anything they were saving is refused. You can still use this console."
            confirmLabel="Switch it on"
            tone="danger"
            onConfirm={() => change(true)}
          />
        </div>
      )}</Loadable>
    </Panel>
  );
}

/* ------------------------------------------------------------------ jobs */

interface JobRow {
  key: string; label: string; every: string; what: string;
  lastRunAt: number | null; durationMs: number | null; outcome: string; detail: string | null;
}

function Jobs() {
  const q = useSx<{ rows: JobRow[]; running: boolean }>("maintenance/jobs");
  const [running, setRunning] = React.useState<string | null>(null);

  const run = async (key: string) => {
    setRunning(key);
    try {
      const out = await sxSend<{ ok: boolean; message: string }>("POST", "maintenance/jobs/run", { key });
      if (out.ok) toast.success(out.message); else toast.error(out.message);
      mutateSx("maintenance/");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setRunning(null); }
  };

  return (
    <Panel
      title="Jobs"
      note={q.data ? (q.data.running ? "These run on their own, each on its own timer; run any of them now from here." : "PF_JOBS=off, so these only run from here.") : undefined}
      action={<Btn icon={PlayCircle} busy={running === "all"} disabled={running !== null} onClick={() => void run("all")}>Run them all</Btn>}
    >
      <Loadable q={q}>{(d) => (
        <ul className="flex flex-col divide-y divide-[var(--console-hair)]">
          {d.rows.map((j) => (
            <li key={j.key} className="flex flex-wrap items-start gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-semibold text-[var(--console-ink)]">{j.label}</p>
                <p className="text-[11px] leading-snug text-[var(--console-muted-dim)]">{j.what}</p>
                <p className={"mt-0.5 text-[11px] " + (j.outcome === "failed" ? "text-[var(--console-bad)]" : "text-[var(--console-faint)]")}>
                  {j.lastRunAt ? `Last ran ${relativeTime(j.lastRunAt)}${j.durationMs !== null ? ` in ${formatNumber(j.durationMs)} ms` : ""}` : "Never run"}
                  {j.detail ? ` · ${j.detail}` : ""}
                </p>
              </div>
              <Btn icon={Play} busy={running === j.key} disabled={running !== null} onClick={() => void run(j.key)}>Run now</Btn>
            </li>
          ))}
        </ul>
      )}</Loadable>
    </Panel>
  );
}

/* -------------------------------------------------------------- sessions */

interface SessionRow {
  id: string; userId: number; name: string; username: string | null; email: string | null; role: string | null;
  device: string | null; ip: string | null; createdAt: number; lastSeenAt: number | null; expiresAt: number; current: boolean;
}

function Sessions() {
  const q = useSx<{ rows: SessionRow[]; total: number; empty: string | null }>("maintenance/sessions");
  const [ending, setEnding] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);

  const end = async (body: { id: string } | { all: true }) => {
    const out = await sxSend<{ message: string }>("POST", "maintenance/sessions/revoke", body, { idempotencyKey: true });
    toast.success(out.message);
    mutateSx("maintenance/");
  };

  const endOne = async (id: string) => {
    setEnding(id);
    try { await end({ id }); } catch (e) { toast.error(errorMessage(e)); } finally { setEnding(null); }
  };

  return (
    <Panel
      title="Who is signed in"
      note={q.data ? `${formatNumber(q.data.total)} session${q.data.total === 1 ? "" : "s"}.` : undefined}
      action={<Btn icon={LogOut} tone="danger" disabled={!q.data || q.data.rows.every((r) => r.current)} onClick={() => setAsking(true)}>
        Sign out everyone else
      </Btn>}
    >
      <Loadable q={q}>{(d) => d.rows.length === 0 ? (
        <p className="py-6 text-center text-[12px] text-[var(--console-muted)]">{d.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <caption className="sr-only">Sessions that are signed in now</caption>
            <thead>
              <tr className="text-left text-[11px] text-[var(--console-muted)]">
                <th scope="col" className="p-1.5 font-semibold">Who</th>
                <th scope="col" className="p-1.5 font-semibold">Device</th>
                <th scope="col" className="p-1.5 font-semibold">Last seen</th>
                <th scope="col" className="p-1.5 font-semibold">Signed in</th>
                <th scope="col" className="p-1.5"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r) => (
                <tr key={r.id} className="border-t border-[var(--console-hair)] align-top">
                  <td className="p-1.5">
                    <span className="block text-[var(--console-ink)]">{r.name}{r.current ? " (you, here)" : ""}</span>
                    <span className="block text-[11px] text-[var(--console-muted-dim)]">{r.username ?? r.email ?? "—"}{r.role ? ` · ${r.role}` : ""}</span>
                  </td>
                  <td className="max-w-[280px] p-1.5">
                    <span className="block truncate text-[11px] text-[var(--console-ink-dim)]" title={r.device ?? undefined}>{r.device ?? "unknown"}</span>
                    <span className="block font-mono text-[10px] text-[var(--console-faint)]">{r.ip ?? "no address kept"}</span>
                  </td>
                  <td className="p-1.5 text-[11px] text-[var(--console-ink-dim)]">{r.lastSeenAt ? relativeTime(r.lastSeenAt) : "not since signing in"}</td>
                  <td className="p-1.5 text-[11px] text-[var(--console-ink-dim)]">{relativeTime(r.createdAt)}</td>
                  <td className="p-1.5 text-right">
                    {!r.current && (
                      <Btn icon={LogOut} busy={ending === r.id} onClick={() => void endOne(r.id)}>Sign out</Btn>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}</Loadable>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Sign out everyone else?"
        message="Every session but this one ends now. People keep their work and are asked to sign in again."
        confirmLabel="Sign them out"
        tone="danger"
        onConfirm={() => end({ all: true })}
      />
    </Panel>
  );
}

/* ---------------------------------------------------------------- locked */

interface LockedRow { id: number; name: string; username: string | null; email: string | null; role: string; failedAttempts: number; lockedUntil: number | null }

function Locked() {
  const q = useSx<{ rows: LockedRow[]; empty: string | null }>("maintenance/locked");
  const [busy, setBusy] = React.useState<number | null>(null);

  const unlock = async (r: LockedRow) => {
    setBusy(r.id);
    try {
      const out = await sxSend<{ message: string }>("POST", "maintenance/unlock", { userId: r.id }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("maintenance/");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(null); }
  };

  return (
    <Panel title="Locked accounts" note="Locked after too many wrong passwords, or with wrong attempts building up.">
      <Loadable q={q}>{(d) => d.rows.length === 0 ? (
        <p className="py-4 text-center text-[12px] text-[var(--console-accent)]">{d.empty}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--console-hair)]">
          {d.rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-[12px] text-[var(--console-ink)]">{r.name} <span className="text-[var(--console-muted-dim)]">· {r.username ?? r.email ?? "—"}</span></p>
                <p className={"text-[11px] " + (r.lockedUntil ? "text-[var(--console-bad)]" : "text-[var(--console-warn)]")}>
                  {r.lockedUntil ? `Locked until ${new Date(r.lockedUntil).toLocaleTimeString()}` : "Not locked"}
                  {` · ${formatNumber(r.failedAttempts)} wrong attempt${r.failedAttempts === 1 ? "" : "s"}`}
                </p>
              </div>
              <Btn icon={Unlock} busy={busy === r.id} onClick={() => void unlock(r)}>
                {r.lockedUntil ? "Unlock" : "Reset the count"}
              </Btn>
            </li>
          ))}
        </ul>
      )}</Loadable>
    </Panel>
  );
}

/* ----------------------------------------------------------------- audit */

interface AuditRow {
  id: number; at: number; name: string | null; role: string | null; action: string;
  target: string | null; outcome: string | null; ip: string | null; detail: unknown;
}

function ConsoleAudit() {
  const q = useSx<{ rows: AuditRow[]; empty: string | null }>("maintenance/audit?limit=50");
  return (
    <Panel title="What was done from here" note="The last 50 console and platform actions."
      action={<Btn icon={RefreshCw} busy={q.refreshing} onClick={() => void q.refresh()}>Refresh</Btn>}>
      <Loadable q={q}>{(d) => d.rows.length === 0 ? (
        <p className="py-4 text-center text-[12px] text-[var(--console-muted)]">{d.empty}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--console-hair)]">
          {d.rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline gap-2 py-1.5">
              <span className="font-mono text-[11px] text-[var(--console-ink)]">{r.action}</span>
              {r.target && <span className="truncate font-mono text-[11px] text-[var(--console-muted-dim)]">{r.target}</span>}
              <span className={"text-[11px] " + (r.outcome === "ok" || r.outcome === "success" ? "text-[var(--console-accent)]" : "text-[var(--console-bad)]")}>
                {r.outcome ?? ""}
              </span>
              <span className="ml-auto text-[11px] text-[var(--console-muted-dim)]">
                {r.name ?? "—"} · {relativeTime(r.at)}
              </span>
            </li>
          ))}
        </ul>
      )}</Loadable>
    </Panel>
  );
}

/* --------------------------------------------------- clear business data */

const PHRASE = "CLEAR ALL BUSINESS DATA";

interface WipePreview { tables: Array<{ table: string; rows: number }>; totalRows: number; keepsStructure: string[] }
interface WipeResult { cleared: Array<{ table: string; rows: number } | string>; totalRows: number; at: number | string }

function ClearBusinessData() {
  const q = useSx<WipePreview>("lifecycle/wipe");
  const act = useAction();
  const [phrase, setPhrase] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [others, setOthers] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<WipeResult | null>(null);
  const missing = isSxError(q.error) && q.error.status === 404;
  const ready = phrase === PHRASE && password.length > 0 && !act.busy;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setFailure(null);
    try {
      const out = await act.run<WipeResult>("POST", "lifecycle/wipe", { confirm: phrase, password, removeOtherLogins: others });
      setResult(out);
      setPhrase(""); setPassword("");
      toast.success("Business data cleared.");
      mutateSx("lifecycle/wipe");
      mutateSx("maintenance/");
      mutateSx("platform/overview");
    } catch (err) {
      setFailure(errorMessage(err));
    }
  };

  return (
    <section className="rounded-xl border border-[var(--console-bad-line)] bg-[var(--console-panel)] p-4">
      <h2 className="flex items-center gap-2 text-[13px] font-semibold text-[var(--console-bad)]">
        <Trash2 size={14} aria-hidden="true" /> Clear business data
      </h2>
      <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-[var(--console-muted)]">
        Removes every sale, stock figure, order, person record and upload, for every company. Sign-ins, roles,
        settings and branding stay, so the site is ready for real data. This cannot be undone.
      </p>

      {missing ? (
        <p className="mt-3 text-[12px] text-[var(--console-warn)]">This is not available in this build.</p>
      ) : (
        <div className="mt-3 flex flex-col gap-4">
          <Loadable q={q}>{(p) => (
            <div>
              <p className="mb-1 text-[12px] text-[var(--console-ink-dim)]">
                {formatNumber(p.totalRows)} rows would go, from {formatNumber(p.tables.filter((t) => t.rows > 0).length)} tables.
              </p>
              <div className="max-h-56 overflow-auto rounded-lg border border-[var(--console-line)]">
                <table className="w-full border-collapse text-[11px]">
                  <caption className="sr-only">Rows that would be removed, by table</caption>
                  <thead>
                    <tr className="text-left text-[var(--console-muted)]">
                      <th scope="col" className="sticky top-0 bg-[var(--console-raise)] p-1.5 font-semibold">Table</th>
                      <th scope="col" className="sticky top-0 bg-[var(--console-raise)] p-1.5 text-right font-semibold">Rows</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.tables.map((t) => (
                      <tr key={t.table} className="border-t border-[var(--console-hair)]">
                        <td className="p-1.5 font-mono text-[var(--console-ink-dim)]">{t.table}</td>
                        <td className="p-1.5 text-right font-mono">{formatNumber(t.rows)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {p.keepsStructure.length > 0 && (
                <p className="mt-1 text-[11px] text-[var(--console-faint)]">Kept: {p.keepsStructure.join(", ")}.</p>
              )}
            </div>
          )}</Loadable>

          <form onSubmit={submit} className="flex max-w-md flex-col gap-3">
            <label className="flex flex-col gap-1 text-[12px] text-[var(--console-muted)]">
              <span>Type <strong className="font-mono text-[var(--console-ink)]">{PHRASE}</strong></span>
              <input value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" spellCheck={false}
                className={inputClass + " font-mono text-[var(--console-ink)]"} />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-[var(--console-muted)]">
              Your password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password"
                className={inputClass + " text-[var(--console-ink)]"} />
            </label>
            <label className="flex items-center gap-2 text-[12px] text-[var(--console-ink-dim)]">
              <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} className="sx-focus h-4 w-4" />
              Also remove every other sign-in
            </label>
            {failure && <p role="alert" className="text-[12px] text-[var(--console-bad)]">{failure}</p>}
            <div>
              <Btn type="submit" tone="danger" icon={Trash2} busy={act.busy} disabled={!ready}>Clear business data</Btn>
            </div>
          </form>

          {result && (
            <div role="status" className="rounded-lg border border-[var(--console-accent-line)] bg-[var(--console-accent-chip)] p-3 text-[12px] text-[var(--console-accent-ink)]">
              Cleared {formatNumber(result.totalRows)} rows from {formatNumber(result.cleared.length)} tables
              {" "}at {new Date(result.at).toLocaleString()}.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
