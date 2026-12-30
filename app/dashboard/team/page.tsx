"use client";
import * as React from "react";
import { Bot, KeyRound, Link2, Lock, LogOut, Mail, Pencil, Plus, ShieldOff, UserPlus } from "lucide-react";
import {
  Button, Card, CopyButton, DataTable, Modal, RequirePermission, Segmented, SelectField,
  Skeleton, StatusPill, Tabs, TextField, Toggle, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { relativeTime } from "@/lib/sx/format";

interface ScopeSet { companies: string[]; regions: string[]; locations: string[]; customers: string[] }
interface Person {
  id: number; name: string; username: string | null; phone: string | null; phoneConfirmed: boolean;
  email: string | null; mustChangePassword: boolean; role: string; roleLabel: string; active: boolean;
  twoFactorEnabled: boolean; lockedUntil: number | null; lastSeenAt: number | null;
  aiAppAccess: boolean; employeeCode: string | null; employeeName: string | null;
  scope: ScopeSet; manageable: boolean; why: string | null; self: boolean;
}
interface Role {
  key: string; label: string; builtIn: boolean; permissions: string[]; people: number;
  assignable: boolean; editable: boolean; why: string | null;
}
interface Company { code: string; name: string; shortName: string; kind: string }
interface Loc { code: string; name: string; kind: string; region: string | null; companyCode?: string | null }

const EMPTY: ScopeSet = { companies: [], regions: [], locations: [], customers: [] };

export default function TeamPage() {
  return <RequirePermission perm="users.manage"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "user"]);
  const [inviting, setInviting] = React.useState(false);
  const { scoped, scopeLabel } = useAccess();
  return (
    <PageShell
      title="Team &amp; access"
      section="Admin"
      subtitle={scoped ? `Who can see what. You manage people inside ${scopeLabel}.` : "Who can see what, and who can change it."}
      explain={
        <>
          <strong>Nobody can grant more access than they have themselves</strong>, nobody can
          change their own role or their own scope, and nobody can change a person whose access
          is wider than theirs. Access is enforced by the engine, not by hiding buttons: a person
          without a permission does not receive the data at all.
        </>
      }
      actions={<Button size="sm" variant="primary" icon={UserPlus} onClick={() => setInviting(true)}>New sign-in</Button>}
      filters={values.tab}
      noInsights
    >
      <Tabs ariaLabel="Team views" tabs={[
        { key: "people", label: "People" },
        { key: "roles", label: "Roles" },
        { key: "ai", label: "AI assistants" },
      ]}>
        {(tab) =>
          tab === "roles" ? <Roles />
          : tab === "ai" ? <AiAccess />
          : <People onOpen={(id) => set({ user: String(id) })} />
        }
      </Tabs>
      <InvitePerson open={inviting} onClose={() => setInviting(false)} />
      {values.user && <PersonDrawer id={Number(values.user)} onClose={() => set({ user: "" })} />}
    </PageShell>
  );
}

/* --------------------------------------------------------------- helpers */

function useNames() {
  const { data: companies } = useSx<{ rows: Company[] }>("companies/list");
  const { data: locations } = useSx<{ rows: Loc[] }>("stock/locations");
  const companyName = (c: string) => companies?.rows.find((x) => x.code === c)?.shortName ?? c;
  const locationName = (c: string) => locations?.rows.find((x) => x.code === c)?.name ?? c;
  return { companies: (companies?.rows ?? []).filter((c) => c.kind !== "group"), locations: locations?.rows ?? [], companyName, locationName };
}

function seesText(s: ScopeSet, names: ReturnType<typeof useNames>) {
  const bits: string[] = [];
  if (s.companies.length) bits.push(s.companies.map(names.companyName).join(", "));
  if (s.regions.length) bits.push(`${s.regions.join(", ")} ${s.regions.length === 1 ? "region" : "regions"}`);
  if (s.locations.length) bits.push(s.locations.length <= 2 ? s.locations.map(names.locationName).join(", ") : `${s.locations.length} places`);
  if (s.customers.length) bits.push(`${s.customers.length} customers`);
  return bits.join(" · ");
}

/** "ahmed.k · +971 50 123 4567": what they sign in with, never "null". */
function loginLine(p: Pick<Person, "username" | "phone" | "email">) {
  return [p.username ?? p.email, p.phone].filter(Boolean).join(" · ") || "No username yet";
}

async function run(body: Record<string, unknown>) {
  try {
    const out = await sxSend<{ message: string; setupPath?: string }>("PUT", "rbac/people", body);
    toast.success(out.message);
    mutateSx("rbac/people");
    return out;
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

function Chips({ legend, hint, options, value, onChange, disabled }: {
  legend: string; hint?: string; options: Array<{ value: string; label: string }>;
  value: string[]; onChange: (v: string[]) => void; disabled?: boolean;
}) {
  if (options.length === 0) return null;
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1.5 text-[12px] font-semibold">{legend}</legend>
      {hint && <p className="mb-2 text-[12px] text-muted">{hint}</p>}
      <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
        {options.map((o) => (
          <label key={o.value} className={cx("flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-[13px]",
            value.includes(o.value) ? "border-primary bg-primary-soft font-semibold" : "border-line")}>
            <input type="checkbox" className="sx-focus" checked={value.includes(o.value)}
              onChange={() => onChange(value.includes(o.value) ? value.filter((x) => x !== o.value) : [...value, o.value])} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Companies first, then (optionally) regions and places inside them. */
function ScopePicker({ value, onChange, disabled }: { value: ScopeSet; onChange: (v: ScopeSet) => void; disabled?: boolean }) {
  const names = useNames();
  const { scoped } = useAccess();
  const shops = names.locations.filter((l) => l.kind !== "internal"
    && (value.companies.length === 0 || !l.companyCode || value.companies.includes(l.companyCode)));
  const regions = [...new Set(shops.map((l) => l.region).filter(Boolean))] as string[];
  return (
    <div className="flex flex-col gap-4">
      <Chips legend="Which companies may they see?" disabled={disabled}
        hint={scoped ? "You can only choose from the companies you see yourself." : "Tick none to give them every company."}
        options={names.companies.map((c) => ({ value: c.code, label: c.shortName }))}
        value={value.companies} onChange={(companies) => onChange({ ...value, companies })} />
      <Chips legend="Only some regions?" disabled={disabled} hint="Tick none for every region in those companies."
        options={regions.map((r) => ({ value: r, label: r }))}
        value={value.regions} onChange={(regions) => onChange({ ...value, regions })} />
      <Chips legend="Only some places?" disabled={disabled} hint="Tick none for every place the choices above allow."
        options={shops.map((l) => ({ value: l.code, label: l.name }))}
        value={value.locations} onChange={(locations) => onChange({ ...value, locations })} />
    </div>
  );
}

function LinkBox({ path, who }: { path: string; who: string }) {
  const link = typeof window === "undefined" ? path : `${window.location.origin}${path}`;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-cream p-3 text-[13px]">
      <p>Send {who} this link. It works once. Nothing is emailed for you.</p>
      <p className="break-all font-mono text-[12px]">{link}</p>
      <CopyButton value={link} label="Copy the link" />
    </div>
  );
}

/* ---------------------------------------------------------------- people */

function People({ onOpen }: { onOpen: (id: number) => void }) {
  const { data, loading } = useSx<{ rows: Person[]; total: number }>("rbac/people", { limit: 500 });
  const names = useNames();

  return (
    <DataTable
      caption="People"
      columns={[
        { key: "name", header: "Person", priority: 0, render: (r) => <span className="block">
          <span className="font-medium">{r.name}{r.self && <span className="ml-1.5 text-[12px] font-normal text-muted">(you)</span>}</span>
          <span className="block text-[12px] text-muted">{loginLine(r)}</span></span> },
        { key: "role", header: "Role", priority: 1, render: (r) => r.roleLabel },
        { key: "scope", header: "Sees", priority: 2,
          render: (r) => seesText(r.scope, names) || <span className="text-muted">Everything</span> },
        { key: "employee", header: "Employee", priority: 4,
          render: (r) => r.employeeName ?? <span className="text-muted">—</span> },
        { key: "state", header: "State", priority: 3,
          render: (r) => !r.active ? <StatusPill tone="neutral" label="Switched off" />
            : r.lockedUntil && r.lockedUntil > Date.now() ? <StatusPill tone="bad" label="Locked out" />
            : r.lastSeenAt === null ? <StatusPill tone="warn" label="Not signed in yet" />
            : <StatusPill tone="good" label="Active" /> },
        { key: "twoFactorEnabled", header: "Two-step", priority: 5,
          render: (r) => r.twoFactorEnabled ? <StatusPill tone="good" label="On" /> : <StatusPill tone="neutral" label="Off" /> },
        { key: "lastSeenAt", header: "Last seen", priority: 6,
          render: (r) => r.lastSeenAt ? relativeTime(r.lastSeenAt) : <span className="text-muted">Never</span> },
        { key: "actions", header: "", render: (r) => (
          <span className="flex flex-wrap items-center gap-1">
            <Button size="sm" onClick={(e) => { e.stopPropagation(); onOpen(r.id); }}>{r.manageable ? "Manage" : "View"}</Button>
            {r.manageable && r.lockedUntil && r.lockedUntil > Date.now() && (
              <Button size="sm" icon={KeyRound} onClick={(e) => { e.stopPropagation(); void run({ id: r.id, action: "unlock" }); }}>Unlock</Button>
            )}
          </span>
        ) },
      ] as Array<Column<Person>>}
      rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
      empty={{ title: "No people inside your access" }}
    />
  );
}

function PersonDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAccess();
  const { data } = useSx<{ rows: Person[] }>("rbac/people", { limit: 500 });
  const { data: roles } = useSx<{ rows: Role[] }>("rbac/roles");
  const { data: emps } = useSx<{ rows: Array<{ code: string; name: string; companyCode: string; status: string }> }>(
    can("hr.view") ? "hr/people" : null, { limit: 2000 });
  const person = (data?.rows ?? []).find((p) => p.id === id);
  const [role, setRole] = React.useState("");
  const [scope, setScope] = React.useState<ScopeSet>(EMPTY);
  const [employee, setEmployee] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [link, setLink] = React.useState<string | null>(null);
  const [details, setDetails] = React.useState({ name: "", username: "", phone: "", email: "" });
  const [temp, setTemp] = React.useState("");

  React.useEffect(() => {
    if (!person) return;
    setRole(person.role);
    setScope(person.scope);
    setEmployee(person.employeeCode ?? "");
    setDetails({ name: person.name, username: person.username ?? "", phone: person.phone ?? "", email: person.email ?? "" });
  }, [person]);

  /* Only what was changed is sent; an emptied phone or email takes it away. */
  const changedDetails = person ? Object.fromEntries(([
    ["name", person.name], ["username", person.username ?? ""], ["phone", person.phone ?? ""], ["email", person.email ?? ""],
  ] as const).filter(([k, was]) => details[k].trim() !== was).map(([k]) => [k, details[k].trim()])) : {};

  const locked = !person?.manageable;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const scopeChanged = person && !(["companies", "regions", "locations"] as const).every((k) => same(scope[k], person.scope[k]));

  const save = async () => {
    if (!person) return;
    setBusy(true);
    const body: Record<string, unknown> = { id: person.id };
    if (role !== person.role) body.role = role;
    if (scopeChanged) body.scope = scope;
    if (body.role === undefined && body.scope === undefined) { setBusy(false); onClose(); return; }
    const out = await run(body);
    setBusy(false);
    if (out) onClose();
  };

  const roleOptions = (roles?.rows ?? [])
    .filter((r) => r.assignable || r.key === person?.role)
    .map((r) => ({ value: r.key, label: r.assignable ? r.label : `${r.label} (not yours to give)` }));

  return (
    <Modal open onClose={onClose} title={person?.name ?? "Person"} size="lg"
      description={person ? `${loginLine(person)} · ${person.roleLabel}` : undefined}
      footer={<>
        <Button onClick={onClose}>{locked ? "Close" : "Cancel"}</Button>
        {!locked && <Button variant="primary" loading={busy} onClick={save}>Save role and access</Button>}
      </>}>
      {!data ? <Skeleton className="h-40" /> : !person ? (
        <p className="text-[13px] text-muted">This person is outside your access, or no longer exists.</p>
      ) : (
        <div className="flex flex-col gap-5">
          {locked && (
            <p className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
              {person.why ?? "You cannot change this person."}
              {person.self && " Nobody can change their own role or access: ask another administrator."}
            </p>
          )}

          {!person.self && (
            <Card title="Who they are" subtitle="They sign in with the username or the phone number. Sign-in codes will go to the phone.">
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField label="Name" value={details.name} disabled={locked}
                  onChange={(e) => setDetails({ ...details, name: e.target.value })} />
                <TextField label="Username" value={details.username} disabled={locked} autoCapitalize="none" spellCheck={false}
                  onChange={(e) => setDetails({ ...details, username: e.target.value })} />
                <TextField label="Phone number" type="tel" inputMode="tel" placeholder="+971 50 123 4567" value={details.phone} disabled={locked}
                  hint={person.phone ? (person.phoneConfirmed ? "Confirmed." : "Not confirmed yet.") : "None yet."}
                  onChange={(e) => setDetails({ ...details, phone: e.target.value })} />
                <TextField label="Email address (optional)" type="email" value={details.email} disabled={locked}
                  onChange={(e) => setDetails({ ...details, email: e.target.value })} />
              </div>
              <div className="mt-3">
                <Button size="sm" disabled={locked || Object.keys(changedDetails).length === 0}
                  onClick={() => run({ id: person.id, ...changedDetails })}>Save these details</Button>
              </div>
            </Card>
          )}

          <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value)} disabled={locked}
            hint="You can only give roles whose access you hold yourself."
            options={roleOptions} />

          <ScopePicker value={scope} onChange={setScope} disabled={locked} />
          {scopeChanged && <p className="text-[12px] text-muted">Saving signs them out, so the new access applies at once.</p>}

          {!person.self && (
            <Card title="Employee record" subtitle="Linking a sign-in to an employee gives them My workplace: check-in, leave and papers.">
              {can("hr.view") ? (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[240px] flex-1">
                    <SelectField label="Employee" value={employee} disabled={locked} onChange={(e) => setEmployee(e.target.value)}
                      options={[{ value: "", label: "Not linked" },
                        ...(emps?.rows ?? []).filter((e) => e.status !== "left").map((e) => ({ value: e.code, label: `${e.name} (${e.code})` }))]} />
                  </div>
                  <Button icon={Link2} disabled={locked || employee === (person.employeeCode ?? "")}
                    onClick={() => run({ id: person.id, action: "link-employee", employeeCode: employee || null })}>
                    {employee ? "Link" : "Unlink"}
                  </Button>
                </div>
              ) : (
                <p className="text-[13px]">{person.employeeName ?? "Not linked to an employee."}</p>
              )}
            </Card>
          )}

          <MailboxCard userId={person.id} locked={locked} />

          {!locked && (
            <Toggle label="May connect an outside AI assistant"
              description="It reads with their own access and scope and never changes anything. Turning it off revokes their keys."
              checked={person.aiAppAccess} onChange={(on) => run({ id: person.id, action: "ai-access", on })} />
          )}

          {link && <LinkBox path={link} who={person.name} />}

          {!person.self && !locked && (
            <Card title="Temporary password" subtitle="Tell them it yourself. They must choose their own the next time they sign in, and are signed out everywhere now.">
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[220px] flex-1">
                  <TextField label="Temporary password" type="text" autoComplete="off" spellCheck={false}
                    hint="At least 10 characters." value={temp} onChange={(e) => setTemp(e.target.value)} />
                </div>
                <Button icon={KeyRound} disabled={temp.length < 10} onClick={async () => {
                  const out = await run({ id: person.id, action: "set-password", password: temp });
                  if (out) setTemp("");
                }}>Set it</Button>
              </div>
            </Card>
          )}

          <Card title="Account">
            <div className="flex flex-wrap gap-2">
              {!person.self && <>
                <Button size="sm" icon={KeyRound} disabled={locked} onClick={async () => {
                  const out = await run({ id: person.id, action: "reset-link" });
                  if (out?.setupPath) setLink(out.setupPath);
                }}>Make a password link</Button>
                <Button size="sm" disabled={locked} onClick={() => run({ id: person.id, action: "unlock" })}>Unlock</Button>
                <Button size="sm" icon={ShieldOff} disabled={locked} onClick={() => run({ id: person.id, action: "reset-two-step" })}>Reset two-step</Button>
              </>}
              <Button size="sm" icon={LogOut} disabled={locked && !person.self}
                onClick={() => run({ id: person.id, action: "sign-out-everywhere" })}>Sign out everywhere</Button>
              {!person.self && (person.active
                ? <Button size="sm" variant="danger" icon={Lock} disabled={locked} onClick={() => run({ id: person.id, action: "switch-off" })}>Switch off</Button>
                : <Button size="sm" disabled={locked} onClick={() => run({ id: person.id, action: "switch-on" })}>Switch back on</Button>)}
            </div>
          </Card>
        </div>
      )}
    </Modal>
  );
}

/** Their own mailbox on the mail domain (server/modules/mail.ts). */
function MailboxCard({ userId, locked }: { userId: number; locked: boolean }) {
  const { data } = useSx<{ domain: string | null; rows: Array<{ userId: number; address: string; active: boolean }> }>("mail/boxes");
  const box = data?.rows.find((r) => r.userId === userId);
  const [address, setAddress] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setAddress(box?.active ? box.address : ""); }, [box?.address, box?.active]);

  const give = async (value: string) => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "mail/boxes", { userId, address: value });
      toast.success(out.message);
      mutateSx("mail/boxes");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Card title="Mailbox" subtitle="Their own email address, read and answered in Mail. Nobody else can read it.">
      {data && !data.domain ? (
        <p className="text-[13px] text-muted">Set the mail domain in Settings → Email first.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[240px] flex-1">
            <TextField label="Address" value={address} disabled={locked} autoCapitalize="none" spellCheck={false}
              placeholder={data?.domain ? `name@${data.domain}` : undefined}
              hint={box && !box.active ? `Switched off; it was ${box.address}. Their mail is kept.` : data?.domain ? `A name alone gets @${data.domain}.` : undefined}
              onChange={(e) => setAddress(e.target.value)} />
          </div>
          <Button icon={Mail} loading={busy} disabled={locked || !address.trim() || (box?.active && address.trim() === box.address)}
            onClick={() => give(address.trim())}>{box?.active ? "Change" : "Give this address"}</Button>
          {box?.active && <Button variant="danger" icon={Lock} disabled={locked || busy} onClick={() => give("")}>Switch off</Button>}
        </div>
      )}
    </Card>
  );
}

/* ----------------------------------------------------------------- roles */

function Roles() {
  const { data, loading } = useSx<{ rows: Role[]; total: number }>("rbac/roles");
  const { data: perms } = useSx<{ rows: Array<{ key: string; label: string; sensitive: boolean }> }>("rbac/permissions");
  const [editing, setEditing] = React.useState<Role | "new" | null>(null);

  return (
    <>
      <Card title="What each role can do" subtitle="Changes apply at once to everyone holding the role. Sensitive permissions are marked."
        padding="none"
        actions={<Button size="sm" icon={Plus} onClick={() => setEditing("new")}>New role</Button>}>
        {loading ? <div className="p-4"><Skeleton className="h-64" /></div> : (
          <div className="sx-scroll-x">
            <table className="w-full border-collapse text-[12px]">
              <caption className="sx-sr">Permissions by role</caption>
              <thead className="sticky top-0 bg-surface">
                <tr className="border-b border-line">
                  <th scope="col" className="sticky left-0 bg-surface px-3 py-2 text-left font-semibold">Permission</th>
                  {(data?.rows ?? []).map((r) => (
                    <th key={r.key} scope="col" className="whitespace-nowrap px-2 py-2 text-center font-semibold">
                      {r.label}
                      <span className="block font-normal text-muted">{r.people} {r.people === 1 ? "person" : "people"}</span>
                      <button type="button" disabled={!r.editable} title={r.why ?? `Change ${r.label}`}
                        onClick={() => setEditing(r)}
                        className="sx-focus mt-1 inline-flex min-h-[28px] items-center gap-1 rounded px-1.5 font-normal text-primary disabled:cursor-not-allowed disabled:text-muted">
                        <Pencil size={12} aria-hidden="true" /> {r.editable ? "Change" : "Locked"}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(perms?.rows ?? []).map((p) => (
                  <tr key={p.key} className="border-b border-line last:border-0">
                    <th scope="row" className="sticky left-0 bg-surface px-3 py-1.5 text-left font-normal">
                      <span className="flex items-center gap-1.5">
                        {p.label}
                        {p.sensitive && <span className="sx-chip bg-warn-soft text-warn-ink">Sensitive</span>}
                      </span>
                    </th>
                    {(data?.rows ?? []).map((r) => (
                      <td key={r.key} className="px-2 py-1.5 text-center">
                        {r.permissions.includes(p.key)
                          ? <span className="text-good-ink" aria-label="Yes">&#10003;</span>
                          : <span className="text-line-strong" aria-label="No">&middot;</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editing && <RoleEditor role={editing === "new" ? null : editing} perms={perms?.rows ?? []} onClose={() => setEditing(null)} />}
    </>
  );
}

function RoleEditor({ role, perms, onClose }: {
  role: Role | null; perms: Array<{ key: string; label: string; sensitive: boolean }>; onClose: () => void;
}) {
  const { me } = useAccess();
  const mine = new Set<string>(me?.permissions ?? []);
  const [key, setKey] = React.useState(role?.key ?? "");
  const [label, setLabel] = React.useState(role?.label ?? "");
  const [chosen, setChosen] = React.useState<string[]>(role?.permissions ?? []);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("PUT", "rbac/roles",
        { key: role?.key ?? (key.trim().toLowerCase() || label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")), label, permissions: chosen },
        { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("rbac/roles");
      mutateSx("rbac/people");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} size="lg" title={role ? `Change ${role.label}` : "A new role"}
      description={role ? `${role.people} ${role.people === 1 ? "person holds" : "people hold"} this role. They get the change at once.`
        : "You can only put in permissions you hold yourself."}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!label.trim()} onClick={save}>Save the role</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Name" required value={label} onChange={(e) => setLabel(e.target.value)} />
          {!role && <TextField label="Short key" hint="Letters, numbers and dashes. Leave empty to make one from the name."
            value={key} onChange={(e) => setKey(e.target.value)} />}
        </div>
        <fieldset>
          <legend className="mb-1.5 text-[12px] font-semibold">What may it do?</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {perms.map((p) => {
              const allowed = mine.has(p.key);
              return (
                <label key={p.key} title={allowed ? undefined : "You do not hold this yourself."}
                  className={cx("flex min-h-[40px] items-center gap-2 rounded-lg border px-3 text-[13px]",
                    allowed ? "cursor-pointer" : "cursor-not-allowed opacity-50",
                    chosen.includes(p.key) ? "border-primary bg-primary-soft" : "border-line")}>
                  <input type="checkbox" className="sx-focus" disabled={!allowed} checked={chosen.includes(p.key)}
                    onChange={() => setChosen((s) => s.includes(p.key) ? s.filter((x) => x !== p.key) : [...s, p.key])} />
                  <span className="flex-1">{p.label}</span>
                  {p.sensitive && <span className="sx-chip bg-warn-soft text-warn-ink">Sensitive</span>}
                </label>
              );
            })}
          </div>
        </fieldset>
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------------- ai */

function AiAccess() {
  const { data, loading } = useSx<{ rows: Person[]; total: number }>("rbac/people", { limit: 500 });
  return (
    <>
      <Card className="mb-4" title="Connecting an outside assistant"
        subtitle="This is a separate switch per person, not a role permission.">
        <p className="text-[13px] leading-relaxed">
          An outside assistant acting as somebody reads with <strong>that person&apos;s own access
          and scope</strong>, and never changes anything. Every question it asks is recorded in
          the activity log as &ldquo;their role via the app&rdquo;, so you can always tell what
          was a person and what was a machine. Switching it off revokes their keys at once.
        </p>
      </Card>
      <DataTable
        caption="Who may connect an outside assistant"
        columns={[
          { key: "name", header: "Person", priority: 0, render: (r) => r.name },
          { key: "role", header: "Role", priority: 1, render: (r) => r.roleLabel },
          { key: "aiAppAccess", header: "May connect", priority: 2,
            render: (r) => r.manageable ? (
              <Button size="sm" icon={Bot} variant={r.aiAppAccess ? "primary" : "secondary"}
                aria-pressed={r.aiAppAccess}
                onClick={() => run({ id: r.id, action: "ai-access", on: !r.aiAppAccess })}>
                {r.aiAppAccess ? "Yes, switch off" : "No, allow"}
              </Button>
            ) : r.aiAppAccess ? <StatusPill tone="good" label="Yes" /> : <StatusPill tone="neutral" label="No" /> },
        ] as Array<Column<Person>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} pageSize={25}
        empty={{ title: "No people" }}
      />
    </>
  );
}

/* ---------------------------------------------------------------- invite */

function InvitePerson({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: roles } = useSx<{ rows: Role[] }>(open ? "rbac/roles" : null);
  const assignable = (roles?.rows ?? []).filter((r) => r.assignable);
  const BLANK = { name: "", username: "", phone: "", email: "", role: "", password: "" };
  const [form, setForm] = React.useState(BLANK);
  const [how, setHow] = React.useState<"link" | "password">("link");
  const [scope, setScope] = React.useState<ScopeSet>(EMPTY);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [link, setLink] = React.useState<{ path: string | null; who: string; message: string } | null>(null);

  /* The narrowest role on offer is the safe default. */
  React.useEffect(() => {
    if (!form.role && assignable.length) {
      const fewest = [...assignable].sort((a, b) => a.permissions.length - b.permissions.length)
        .find((r) => r.key !== "employee") ?? assignable[0];
      setForm((f) => ({ ...f, role: fewest.key }));
    }
  }, [assignable, form.role]);

  const close = () => {
    setForm(BLANK); setHow("link"); setScope(EMPTY); setLink(null); setError(null);
    onClose();
  };

  return (
    <Modal open={open} onClose={close} size="lg" title="New sign-in"
      description="They sign in with a username and a password. Give them a link to set their own, or a temporary one they change at once."
      footer={link ? <Button variant="primary" onClick={close}>Done</Button> : <>
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={async () => {
          setBusy(true); setError(null);
          try {
            const out = await sxSend<{ message: string; setupPath: string | null }>("POST", "rbac/people", {
              name: form.name, username: form.username, phone: form.phone || undefined, email: form.email || undefined,
              role: form.role, scope, password: how === "password" ? form.password : undefined,
            }, { idempotencyKey: true });
            toast.success(out.message);
            mutateSx("rbac/people");
            setLink({ path: out.setupPath, who: form.name, message: out.message });
          } catch (e) { setError(errorMessage(e)); }
          finally { setBusy(false); }
        }}>Make the sign-in</Button>
      </>}>
      {link ? (link.path ? <LinkBox path={link.path} who={link.who} /> : (
        <p className="rounded-lg border border-line bg-cream p-3 text-[13px]">{link.message}</p>
      )) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="Name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <TextField label="Username" required autoCapitalize="none" spellCheck={false} maxLength={40}
              hint="Letters, numbers, dots and dashes, like ahmed.k." value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })} />
            <TextField label="Phone number" type="tel" inputMode="tel" placeholder="+971 50 123 4567"
              hint="Sign-in codes will be sent here." value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <TextField label="Email address (optional)" type="email" value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-semibold">Their first password</span>
            <Segmented ariaLabel="Their first password" value={how} onChange={(v) => setHow(v as "link" | "password")}
              options={[{ value: "link", label: "A link to set their own" }, { value: "password", label: "A temporary password" }]} />
            {how === "password" ? (
              <TextField label="Temporary password" type="text" autoComplete="off" spellCheck={false}
                hint="Tell them it yourself. They choose their own the first time they sign in." value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })} />
            ) : (
              <p className="text-[12px] text-muted">You get a link to send them. It works once, for seven days. You never see their password.</p>
            )}
          </div>
          <SelectField label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}
            hint="Only roles whose access you hold yourself are offered."
            options={assignable.map((r) => ({ value: r.key, label: r.label }))} />
          <ScopePicker value={scope} onChange={setScope} />
          {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
        </div>
      )}
    </Modal>
  );
}
