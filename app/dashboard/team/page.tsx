"use client";
import * as React from "react";
import { KeyRound, Lock, LogOut, ShieldOff, UserPlus } from "lucide-react";
import {
  Button, Card, ConfirmDialog, DataTable, Modal, RequirePermission, SelectField,
  Skeleton, StatusPill, Tabs, TextField, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { relativeTime } from "@/lib/sx/format";

interface Person {
  id: number; name: string; email: string; role: string; active: boolean;
  twoFactorEnabled: boolean; lockedUntil: number | null; lastSeenAt: number | null;
  aiAppAccess: boolean; phone: string | null;
  scope: { regions: string[]; locations: string[]; customers: string[] };
}

export default function TeamPage() {
  return <RequirePermission perm="users.manage"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "id"]);
  const [inviting, setInviting] = React.useState(false);
  return (
    <PageShell
      title="Team &amp; access"
      section="Admin"
      subtitle="Who can see what, and who can change it."
      explain={
        <>
          <strong>Nobody can grant more access than they have themselves</strong>, and nobody
          can change their own role or their own scope. Access is enforced by the engine, not
          by hiding buttons: a person without a permission does not receive the data at all.
        </>
      }
      actions={<Button size="sm" variant="primary" icon={UserPlus} onClick={() => setInviting(true)}>Invite somebody</Button>}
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
          : <People onOpen={(id) => set({ id: String(id) })} />
        }
      </Tabs>
      <InvitePerson open={inviting} onClose={() => setInviting(false)} />
      <PersonDrawer id={values.id ? Number(values.id) : null} onClose={() => set({ id: "" })} />
    </PageShell>
  );
}

function People({ onOpen }: { onOpen: (id: number) => void }) {
  const { data, loading } = useSx<{ rows: Person[]; total: number }>("rbac/people", { limit: 100 });
  const [confirm, setConfirm] = React.useState<{ id: number; name: string; action: string; title: string; message: string } | null>(null);

  const act = async (id: number, action: string) => {
    const out = await sxSend<{ message: string }>("PUT", "rbac/people", { id, action });
    toast.success(out.message);
    mutateSx("rbac/people");
  };

  return (
    <>
      <DataTable
        caption="People"
        columns={[
          { key: "name", header: "Person", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] text-muted">{r.email}</span></span> },
          { key: "role", header: "Role", priority: 1, render: (r) => r.role },
          { key: "scope", header: "Sees", priority: 2,
            render: (r) => {
              const bits: string[] = [];
              if (r.scope.regions.length) bits.push(`${r.scope.regions.length} regions`);
              if (r.scope.locations.length) bits.push(`${r.scope.locations.length} locations`);
              if (r.scope.customers.length) bits.push(`${r.scope.customers.length} customers`);
              return bits.length ? bits.join(", ") : <span className="text-muted">Everything</span>;
            } },
          { key: "state", header: "State", priority: 3,
            render: (r) => !r.active ? <StatusPill tone="neutral" label="Switched off" />
              : r.lockedUntil && r.lockedUntil > Date.now() ? <StatusPill tone="bad" label="Locked out" />
              : <StatusPill tone="good" label="Active" /> },
          { key: "twoFactorEnabled", header: "Two-step", priority: 4,
            render: (r) => r.twoFactorEnabled
              ? <StatusPill tone="good" label="On" />
              : <StatusPill tone="neutral" label="Off" /> },
          { key: "lastSeenAt", header: "Last seen", priority: 5,
            render: (r) => r.lastSeenAt ? relativeTime(r.lastSeenAt) : <span className="text-muted">Never</span> },
          { key: "actions", header: "", render: (r) => (
            <span className="flex flex-wrap gap-1">
              <Button size="sm" onClick={(e) => { e.stopPropagation(); onOpen(r.id); }}>Open</Button>
              {r.lockedUntil && r.lockedUntil > Date.now() && (
                <Button size="sm" icon={KeyRound} onClick={(e) => { e.stopPropagation(); void act(r.id, "unlock"); }}>
                  Unlock
                </Button>
              )}
            </span>
          ) },
        ] as Array<Column<Person>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "No people" }}
      />
      <ConfirmDialog open={confirm !== null} onClose={() => setConfirm(null)}
        title={confirm?.title ?? ""} message={confirm?.message ?? ""} confirmLabel="Do it" tone="danger"
        onConfirm={async () => { if (confirm) await act(confirm.id, confirm.action); }} />
    </>
  );
}

function PersonDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { me } = useAccess();
  const { data } = useSx<{ rows: Person[] }>(id ? "rbac/people" : null, { limit: 200 });
  const { data: roles } = useSx<{ rows: Array<{ key: string; label: string }> }>(id ? "rbac/roles" : null);
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string; region: string | null }> }>(
    id ? "stock/locations" : null);
  const person = (data?.rows ?? []).find((p) => p.id === id);
  const [role, setRole] = React.useState("");
  const [locs, setLocs] = React.useState<string[]>([]);
  const [regions, setRegions] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [phone, setPhone] = React.useState("");

  React.useEffect(() => {
    if (!person) return;
    setPhone(person.phone ?? "");
    setRole(person.role);
    setLocs(person.scope.locations);
    setRegions(person.scope.regions);
  }, [person]);

  const allRegions = [...new Set((locations?.rows ?? []).map((l) => l.region).filter(Boolean))] as string[];
  const isSelf = person?.id === me?.id;

  const save = async () => {
    if (!person) return;
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("PUT", "rbac/people", {
        id: person.id, role, scope: { regions, locations: locs, customers: person.scope.customers },
      });
      toast.success(out.message);
      mutateSx("rbac/people");
      onClose();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!person) return;
    try {
      const out = await sxSend<{ message: string }>("PUT", "rbac/people", { id: person.id, action, ...extra });
      toast.success(out.message);
      mutateSx("rbac/people");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <Modal open={id !== null} onClose={onClose} title={person?.name ?? "Person"} size="lg"
      description={person?.email}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={isSelf} onClick={save}>Save</Button>
      </>}>
      {!person ? <Skeleton className="h-40" /> : (
        <div className="flex flex-col gap-4">
          {isSelf && (
            <p className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
              This is you. Nobody can change their own role or their own access.
            </p>
          )}

          <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value)} disabled={isSelf}
            options={(roles?.rows ?? []).map((r) => ({ value: r.key, label: r.label }))} />

          <fieldset disabled={isSelf}>
            <legend className="mb-1.5 text-[12px] font-semibold">Which regions may they see?</legend>
            <p className="mb-2 text-[12px] text-muted">Tick none to give them every region.</p>
            <div className="flex flex-wrap gap-1.5">
              {allRegions.map((r) => (
                <label key={r} className={cx("flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-[13px]",
                  regions.includes(r) ? "border-primary bg-primary-soft font-semibold" : "border-line")}>
                  <input type="checkbox" className="sx-focus" checked={regions.includes(r)}
                    onChange={() => setRegions((s) => s.includes(r) ? s.filter((x) => x !== r) : [...s, r])} />
                  {r}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset disabled={isSelf}>
            <legend className="mb-1.5 text-[12px] font-semibold">Which locations?</legend>
            <p className="mb-2 text-[12px] text-muted">Tick none to give them every location their regions allow.</p>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-line p-2">
              <div className="flex flex-wrap gap-1.5">
                {(locations?.rows ?? []).filter((l) => l.kind !== "internal").map((l) => (
                  <label key={l.code} className={cx("flex min-h-[36px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-[12px]",
                    locs.includes(l.code) ? "border-primary bg-primary-soft font-semibold" : "border-line")}>
                    <input type="checkbox" className="sx-focus" checked={locs.includes(l.code)}
                      onChange={() => setLocs((s) => s.includes(l.code) ? s.filter((x) => x !== l.code) : [...s, l.code])} />
                    {l.name}
                  </label>
                ))}
              </div>
            </div>
          </fieldset>

          <Card title="Sign in with a code"
            subtitle="The mobile number a text or WhatsApp code is sent to. Leave it empty to turn code sign-in off for this person.">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <TextField label="Mobile number" type="tel" placeholder="+971 50 123 4567"
                  value={phone} onChange={(e) => setPhone(e.target.value)} />
              </div>
              <Button size="sm" onClick={() => act("set-phone", { phone })}>Save number</Button>
            </div>
          </Card>

          <Card title="Other things you can do">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={KeyRound} onClick={() => act("unlock")}>Unlock the account</Button>
              <Button size="sm" icon={ShieldOff} onClick={() => act("reset-two-step")}>Reset two-step</Button>
              <Button size="sm" icon={LogOut} onClick={() => act("sign-out-everywhere")}>Sign out everywhere</Button>
              {person.active
                ? <Button size="sm" variant="danger" icon={Lock} disabled={isSelf} onClick={() => act("switch-off")}>Switch off</Button>
                : <Button size="sm" onClick={() => act("switch-on")}>Switch back on</Button>}
            </div>
          </Card>
        </div>
      )}
    </Modal>
  );
}

function Roles() {
  const { data, loading } = useSx<{
    rows: Array<{ key: string; label: string; builtIn: boolean; permissions: string[]; people: number }>;
    total: number;
  }>("rbac/roles");
  const { data: perms } = useSx<{ rows: Array<{ key: string; label: string; sensitive: boolean }> }>("rbac/permissions");

  return (
    <Card title="What each role can do" subtitle="Sensitive permissions are marked" padding="none">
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
                    <span className="block font-normal text-muted">{r.people}</span>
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
  );
}

function AiAccess() {
  const { data, loading } = useSx<{ rows: Person[]; total: number }>("rbac/people", { limit: 100 });
  return (
    <>
      <Card className="mb-4" title="Connecting an outside assistant"
        subtitle="This is a separate switch per person, not a role permission.">
        <p className="text-[13px] leading-relaxed">
          An outside assistant acting as somebody reads with <strong>that person&apos;s own access
          and scope</strong>, and never changes anything. Every question it asks is recorded in
          the activity log as &ldquo;their role via the app&rdquo;, so you can always tell what
          was a person and what was a machine.
        </p>
      </Card>
      <DataTable
        caption="Who may connect an outside assistant"
        columns={[
          { key: "name", header: "Person", priority: 0, render: (r) => r.name },
          { key: "role", header: "Role", priority: 1, render: (r) => r.role },
          { key: "aiAppAccess", header: "May connect", priority: 2,
            render: (r) => r.aiAppAccess
              ? <StatusPill tone="good" label="Yes" />
              : <StatusPill tone="neutral" label="No" /> },
        ] as Array<Column<Person>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} pageSize={25}
        empty={{ title: "No people" }}
      />
    </>
  );
}

function InvitePerson({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: roles } = useSx<{ rows: Array<{ key: string; label: string }> }>(open ? "rbac/roles" : null);
  const [form, setForm] = React.useState({ name: "", email: "", role: "viewer" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  return (
    <Modal open={open} onClose={onClose} title="Invite somebody"
      description="They set their own password from the email. You never see it."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={async () => {
          setBusy(true); setError(null);
          try {
            const out = await sxSend<{ message: string }>("POST", "rbac/people", form, { idempotencyKey: true });
            toast.success(out.message);
            mutateSx("rbac/people");
            setForm({ name: "", email: "", role: "viewer" });
            onClose();
          } catch (e) { setError(errorMessage(e)); }
          finally { setBusy(false); }
        }}>Send the invitation</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <TextField label="Name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <TextField label="Email address" type="email" required value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <SelectField label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}
          hint="You cannot give somebody access you do not have yourself."
          options={(roles?.rows ?? []).map((r) => ({ value: r.key, label: r.label }))} />
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </div>
    </Modal>
  );
}


