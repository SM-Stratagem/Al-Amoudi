"use client";
/**
 * Every sign-in, from the console: who can sign in, with what username and
 * phone number, and the things an administrator does to a sign-in. Everything
 * here goes through the same rbac routes as Team & access, so the rules are
 * the same: nobody gives more access than they hold, and nobody changes
 * their own sign-in from here.
 */
import * as React from "react";
import { Check, Copy, KeyRound, Link2, Lock, MessageCircle, Pencil, Plus, Power, Unlock, X } from "lucide-react";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { relativeTime } from "@/lib/sx/format";
import { Btn, Loadable, Panel, inputClass, useCopy } from "./ui";

interface ScopeSet { companies: string[]; regions: string[]; locations: string[]; customers: string[] }
interface SignIn {
  id: number; name: string; username: string | null; phone: string | null; phoneConfirmed: boolean;
  email: string | null; role: string; roleLabel: string; active: boolean; locked: boolean;
  mustChangePassword: boolean; lastSeenAt: number | null; scope: ScopeSet;
  manageable: boolean; why: string | null; self: boolean;
}
interface Role { key: string; label: string; assignable: boolean }
interface Company { code: string; shortName: string; kind: string }

/** What the last action handed back: a link to pass on, or a sentence. */
type Outcome = { who: string; path: string | null; message: string } | null;

export function SignIns() {
  const q = useSx<{ rows: SignIn[]; total: number }>("rbac/people", { limit: 500 });
  const { data: roles } = useSx<{ rows: Role[] }>("rbac/roles");
  const { data: companies } = useSx<{ rows: Company[] }>("companies/list");
  const [creating, setCreating] = React.useState(false);
  const [editing, setEditing] = React.useState<number | null>(null);
  const [passwordFor, setPasswordFor] = React.useState<number | null>(null);
  const [outcome, setOutcome] = React.useState<Outcome>(null);
  const [filter, setFilter] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);

  const companyList = (companies?.rows ?? []).filter((c) => c.kind !== "group");
  const companyName = (code: string) => companyList.find((c) => c.code === code)?.shortName ?? code;
  const roleOptions = (roles?.rows ?? []).filter((r) => r.assignable);

  const act = async (row: SignIn, body: Record<string, unknown>, tag: string) => {
    setBusy(`${row.id}:${tag}`);
    try {
      const out = await sxSend<{ ok?: boolean; message: string; setupPath?: string }>("PUT", "rbac/people", { id: row.id, ...body });
      /* Sending a link can fail at the provider and still hand the link back. */
      if (out.ok === false) toast.error(out.message); else toast.success(out.message);
      if (out.setupPath) setOutcome({ who: row.name, path: out.setupPath, message: out.message });
      mutateSx("rbac/people");
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally { setBusy(null); }
  };

  const shown = (rows: SignIn[]) => {
    const f = filter.trim().toLowerCase();
    if (!f) return rows;
    return rows.filter((r) => [r.name, r.username, r.phone, r.email, r.roleLabel]
      .some((v) => (v ?? "").toLowerCase().includes(f)));
  };

  return (
    <div className="flex flex-col gap-4">
      <Panel
        title="Sign-ins"
        note={q.data ? `${q.data.total} sign-in${q.data.total === 1 ? "" : "s"}. People sign in with their username or phone number.` : undefined}
        action={<Btn tone="primary" icon={creating ? X : Plus} onClick={() => { setCreating((v) => !v); setOutcome(null); }}>
          {creating ? "Close" : "New sign-in"}
        </Btn>}
      >
        {outcome && <OutcomeBox outcome={outcome} onClose={() => setOutcome(null)} />}

        {creating && (
          <CreateForm
            roles={roleOptions} companies={companyList}
            onDone={(o) => { setOutcome(o); setCreating(false); mutateSx("rbac/people"); }}
          />
        )}

        <div className="mb-3 max-w-xs">
          <label htmlFor="signin-filter" className="sr-only">Find a sign-in</label>
          <input id="signin-filter" className={inputClass} placeholder="Find by name, username or phone"
            value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>

        <Loadable q={q}>{(d) => (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px]">
              <caption className="sr-only">Every sign-in</caption>
              <thead>
                <tr className="text-left text-[11px] text-[var(--console-muted)]">
                  <th scope="col" className="p-1.5 font-semibold">Name</th>
                  <th scope="col" className="p-1.5 font-semibold">Username</th>
                  <th scope="col" className="p-1.5 font-semibold">Phone</th>
                  <th scope="col" className="p-1.5 font-semibold">Email</th>
                  <th scope="col" className="p-1.5 font-semibold">Role</th>
                  <th scope="col" className="p-1.5 font-semibold">Companies</th>
                  <th scope="col" className="p-1.5 font-semibold">State</th>
                  <th scope="col" className="p-1.5 font-semibold">Last seen</th>
                  <th scope="col" className="p-1.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {shown(d.rows).map((r) => (
                  <React.Fragment key={r.id}>
                    <tr className="border-t border-[var(--console-hair)] align-top">
                      <td className="p-1.5 text-[var(--console-ink)]">{r.name}{r.self ? " (you)" : ""}</td>
                      <td className="p-1.5 font-mono">{r.username ?? <span className="text-[var(--console-faint)]">none yet</span>}</td>
                      <td className="p-1.5 font-mono">
                        {r.phone ? (
                          <span className="inline-flex items-center gap-1">
                            {r.phone}
                            {r.phoneConfirmed && <span title="Confirmed" className="inline-flex items-center gap-0.5 text-[10px] text-[var(--console-accent)]">
                              <Check size={11} aria-hidden="true" />confirmed</span>}
                          </span>
                        ) : <span className="text-[var(--console-faint)]">—</span>}
                      </td>
                      <td className="p-1.5">{r.email ?? <span className="text-[var(--console-faint)]">—</span>}</td>
                      <td className="p-1.5">{r.roleLabel}</td>
                      <td className="p-1.5">{r.scope.companies.length ? r.scope.companies.map(companyName).join(", ") : "All"}</td>
                      <td className="p-1.5">
                        <span className={r.active ? "text-[var(--console-accent)]" : "text-[var(--console-muted)]"}>{r.active ? "On" : "Off"}</span>
                        {r.locked && <span className="block text-[11px] text-[var(--console-bad)]">Locked out</span>}
                        {r.mustChangePassword && <span className="block text-[11px] text-[var(--console-warn)]">Temporary password</span>}
                      </td>
                      <td className="p-1.5 text-[11px] text-[var(--console-ink-dim)]">{r.lastSeenAt ? relativeTime(r.lastSeenAt) : "never"}</td>
                      <td className="p-1.5">
                        {r.manageable ? (
                          <span className="flex flex-wrap justify-end gap-1">
                            <Btn icon={Pencil} onClick={() => { setEditing(editing === r.id ? null : r.id); setPasswordFor(null); }}>Edit</Btn>
                            <Btn icon={KeyRound} onClick={() => { setPasswordFor(passwordFor === r.id ? null : r.id); setEditing(null); }}>Temporary password</Btn>
                            <Btn icon={Link2} busy={busy === `${r.id}:link`} onClick={() => void act(r, { action: "reset-link" }, "link")}>Reset link</Btn>
                            {r.phone && <Btn icon={MessageCircle} busy={busy === `${r.id}:send`} onClick={() => void act(r, { action: "send-link" }, "send")}>Send link to phone</Btn>}
                            {r.locked && <Btn icon={Unlock} busy={busy === `${r.id}:unlock`} onClick={() => void act(r, { action: "unlock" }, "unlock")}>Unlock</Btn>}
                            {r.active
                              ? <Btn icon={Power} tone="danger" busy={busy === `${r.id}:off`} onClick={() => void act(r, { action: "switch-off" }, "off")}>Switch off</Btn>
                              : <Btn icon={Power} busy={busy === `${r.id}:on`} onClick={() => void act(r, { action: "switch-on" }, "on")}>Switch on</Btn>}
                          </span>
                        ) : (
                          <span className="block text-right text-[11px] text-[var(--console-muted-dim)]" title={r.why ?? undefined}>
                            <Lock size={11} aria-hidden="true" className="mr-1 inline" />{r.self ? "Your own" : "Not yours to change"}
                          </span>
                        )}
                      </td>
                    </tr>
                    {editing === r.id && (
                      <tr><td colSpan={9} className="p-1.5">
                        <EditForm row={r} roles={roleOptions} companies={companyList}
                          onDone={() => { setEditing(null); mutateSx("rbac/people"); }} />
                      </td></tr>
                    )}
                    {passwordFor === r.id && (
                      <tr><td colSpan={9} className="p-1.5">
                        <TemporaryPassword row={r} onDone={(message) => {
                          setPasswordFor(null);
                          setOutcome({ who: r.name, path: null, message });
                          mutateSx("rbac/people");
                        }} />
                      </td></tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
            {shown(d.rows).length === 0 && (
              <p className="py-6 text-center text-[12px] text-[var(--console-muted)]">
                {d.rows.length === 0 ? "Nobody can sign in yet." : "No sign-in matches that."}
              </p>
            )}
          </div>
        )}</Loadable>
      </Panel>
    </div>
  );
}

/* ------------------------------------------------------------------ pieces */

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[11px] font-semibold text-[var(--console-ink)]">{label}</label>
      {children}
      {hint && <p className="text-[10px] text-[var(--console-faint)]">{hint}</p>}
    </div>
  );
}

function CompanyPicker({ value, onChange, companies }: {
  value: string[]; onChange: (v: string[]) => void; companies: Company[];
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-[11px] font-semibold text-[var(--console-ink)]">Companies they see</legend>
      <div className="flex flex-wrap gap-1.5">
        {companies.map((c) => (
          <label key={c.code} className="flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--console-line-strong)] px-2 text-[12px]">
            <input type="checkbox" className="sx-focus" checked={value.includes(c.code)}
              onChange={() => onChange(value.includes(c.code) ? value.filter((x) => x !== c.code) : [...value, c.code])} />
            {c.shortName}
          </label>
        ))}
      </div>
      <p className="text-[10px] text-[var(--console-faint)]">Tick none for every company.</p>
    </fieldset>
  );
}

function OutcomeBox({ outcome, onClose }: { outcome: NonNullable<Outcome>; onClose: () => void }) {
  const copy = useCopy();
  const link = outcome.path ? `${typeof window === "undefined" ? "" : window.location.origin}${outcome.path}` : null;
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-lg border border-[var(--console-accent-line)] bg-[var(--console-accent-bg)] p-3 text-[12px] text-[var(--console-ink)]">
      <p>{outcome.message}</p>
      {link && (
        <>
          <p>Send {outcome.who} this link, for example by WhatsApp. It works once. Nothing is sent for you.</p>
          <p className="break-all font-mono text-[11px]">{link}</p>
        </>
      )}
      <span className="flex flex-wrap gap-2">
        {link && <Btn icon={Copy} onClick={() => void copy(link, "The link")}>Copy the link</Btn>}
        <Btn icon={X} onClick={onClose}>Close</Btn>
      </span>
    </div>
  );
}

function CreateForm({ roles, companies, onDone }: {
  roles: Role[]; companies: Company[]; onDone: (o: NonNullable<Outcome>) => void;
}) {
  const [form, setForm] = React.useState({ name: "", username: "", phone: "", email: "", role: "", password: "" });
  const [how, setHow] = React.useState<"password" | "link">("password");
  const [scope, setScope] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string; setupPath: string | null }>("POST", "rbac/people", {
        name: form.name, username: form.username,
        phone: form.phone || undefined, email: form.email || undefined,
        role: form.role, scope: { companies: scope },
        password: how === "password" ? form.password : undefined,
      }, { idempotencyKey: true });
      toast.success(out.message);
      onDone({ who: form.name, path: out.setupPath, message: out.message });
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="mb-4 flex flex-col gap-3 rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-raise)] p-3">
      <p className="text-[12px] font-semibold text-[var(--console-ink)]">A new sign-in</p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Field id="new-name" label="Name">
          <input id="new-name" required className={inputClass} value={form.name} onChange={set("name")} autoComplete="off" />
        </Field>
        <Field id="new-username" label="Username" hint="Letters, numbers, dots and dashes, like ahmed.k.">
          <input id="new-username" required className={inputClass} value={form.username} onChange={set("username")}
            autoCapitalize="none" spellCheck={false} maxLength={40} autoComplete="off" />
        </Field>
        <Field id="new-phone" label="Phone number" hint="Sign-in codes will go here. No country code means the UAE.">
          <input id="new-phone" type="tel" inputMode="tel" className={inputClass} value={form.phone} onChange={set("phone")}
            placeholder="+971 50 123 4567" autoComplete="off" />
        </Field>
        <Field id="new-email" label="Email address (optional)">
          <input id="new-email" type="email" className={inputClass} value={form.email} onChange={set("email")} autoComplete="off" />
        </Field>
        <Field id="new-role" label="Role">
          <select id="new-role" required className={inputClass} value={form.role} onChange={set("role")}>
            <option value="">Choose a role</option>
            {roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </Field>
        <Field id="new-how" label="Their first password">
          <select id="new-how" className={inputClass} value={how} onChange={(e) => setHow(e.target.value as "password" | "link")}>
            <option value="password">A temporary password I tell them</option>
            <option value="link">A link to set their own</option>
          </select>
        </Field>
        {how === "password" && (
          <Field id="new-password" label="Temporary password" hint="At least 10 characters. They choose their own the first time they sign in.">
            <input id="new-password" className={inputClass} value={form.password} onChange={set("password")}
              autoComplete="off" spellCheck={false} />
          </Field>
        )}
      </div>
      <CompanyPicker value={scope} onChange={setScope} companies={companies} />
      {error && <p role="alert" className="text-[12px] text-[var(--console-bad)]">{error}</p>}
      <span><Btn type="submit" tone="primary" icon={Plus} busy={busy}>Make the sign-in</Btn></span>
    </form>
  );
}

function EditForm({ row, roles, companies, onDone }: {
  row: SignIn; roles: Role[]; companies: Company[]; onDone: () => void;
}) {
  const [form, setForm] = React.useState({
    name: row.name, username: row.username ?? "", phone: row.phone ?? "", email: row.email ?? "", role: row.role,
  });
  const [scope, setScope] = React.useState<string[]>(row.scope.companies);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { id: row.id };
    const was = { name: row.name, username: row.username ?? "", phone: row.phone ?? "", email: row.email ?? "" };
    for (const k of ["name", "username", "phone", "email"] as const) {
      if (form[k].trim() !== was[k]) body[k] = form[k].trim();
    }
    if (form.role !== row.role) body.role = form.role;
    const sameScope = scope.length === row.scope.companies.length && scope.every((c) => row.scope.companies.includes(c));
    /* Only the companies change; any narrower limits they had are kept. */
    if (!sameScope) body.scope = { ...row.scope, companies: scope };
    if (Object.keys(body).length === 1) { onDone(); return; }
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("PUT", "rbac/people", body);
      toast.success(out.message);
      onDone();
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };

  const roleChoices = roles.some((r) => r.key === row.role) ? roles : [{ key: row.role, label: row.roleLabel, assignable: false }, ...roles];
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-raise)] p-3">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        <Field id={`e-name-${row.id}`} label="Name">
          <input id={`e-name-${row.id}`} className={inputClass} value={form.name} onChange={set("name")} />
        </Field>
        <Field id={`e-user-${row.id}`} label="Username">
          <input id={`e-user-${row.id}`} className={inputClass} value={form.username} onChange={set("username")}
            autoCapitalize="none" spellCheck={false} maxLength={40} />
        </Field>
        <Field id={`e-phone-${row.id}`} label="Phone number" hint={row.phone && form.phone.trim() !== row.phone ? "A new number is not confirmed." : undefined}>
          <input id={`e-phone-${row.id}`} type="tel" className={inputClass} value={form.phone} onChange={set("phone")} placeholder="+971 50 123 4567" />
        </Field>
        <Field id={`e-email-${row.id}`} label="Email address (optional)">
          <input id={`e-email-${row.id}`} type="email" className={inputClass} value={form.email} onChange={set("email")} />
        </Field>
        <Field id={`e-role-${row.id}`} label="Role">
          <select id={`e-role-${row.id}`} className={inputClass} value={form.role} onChange={set("role")}>
            {roleChoices.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </Field>
      </div>
      <CompanyPicker value={scope} onChange={setScope} companies={companies} />
      {error && <p role="alert" className="text-[12px] text-[var(--console-bad)]">{error}</p>}
      <span className="flex gap-2">
        <Btn type="submit" tone="primary" busy={busy}>Save</Btn>
        <Btn onClick={onDone}>Cancel</Btn>
      </span>
    </form>
  );
}

function TemporaryPassword({ row, onDone }: { row: SignIn; onDone: (message: string) => void }) {
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("PUT", "rbac/people", { id: row.id, action: "set-password", password });
      toast.success(out.message);
      onDone(out.message);
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-raise)] p-3">
      <div className="min-w-[240px] flex-1">
        <Field id={`tp-${row.id}`} label={`A temporary password for ${row.name}`}
          hint="Tell them it yourself. They choose their own at their next sign-in, and are signed out everywhere now.">
          <input id={`tp-${row.id}`} className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete="off" spellCheck={false} />
        </Field>
      </div>
      <Btn type="submit" tone="primary" icon={KeyRound} busy={busy} disabled={password.length < 10}>Set it</Btn>
      {error && <p role="alert" className="w-full text-[12px] text-[var(--console-bad)]">{error}</p>}
    </form>
  );
}
