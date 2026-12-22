"use client";
import * as React from "react";
import { KeyRound, LogOut, ShieldCheck, Smartphone } from "lucide-react";
import {
  Button, Card, CopyButton, DataTable, KeyValueList, KeyValueRow,
  RequirePermission, Skeleton, Stat, StatusPill, Tabs, TextField, Toggle, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { relativeTime } from "@/lib/sx/format";
import { PushToggle } from "@/components/account/PushToggle";

export default function AccountPage() {
  return <RequirePermission><Inner /></RequirePermission>;
}

function Inner() {
  const { values } = useParams(["tab"]);
  return (
    <PageShell
      title="Your account"
      section="Admin"
      subtitle="Your password, your devices and how you are told about things."
      explain={
        <>
          Changing your password signs you out on every other device. Two-step sign-in uses an
          authenticator app; the recovery codes are shown once and never again, so keep them
          somewhere safe.
        </>
      }
      filters={values.tab}
      noInsights
    >
      <Tabs ariaLabel="Account views" tabs={[
        { key: "security", label: "Sign-in and security" },
        { key: "devices", label: "Devices" },
        { key: "install", label: "Install the app" },
      ]}>
        {(tab) =>
          tab === "devices" ? <Devices />
          : tab === "install" ? <Install />
          : <Security />
        }
      </Tabs>
    </PageShell>
  );
}

function Security() {
  const { me } = useAccess();
  const { data, loading } = useSx<{
    name: string; email: string | null; role: string;
    username: string | null; phone: string | null; phoneConfirmed: boolean;
    twoFactorEnabled: boolean; recoveryCodesLeft: number; aiAppAccess: boolean;
    devices: Array<{ id: string; device: string | null; createdAt: number; expiresAt: number; lastUsedAt: number | null; current: boolean }>;
  }>("account/me");

  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [setup, setSetup] = React.useState<null | { secret: string; uri: string; message: string }>(null);
  const [code, setCode] = React.useState("");
  const [codes, setCodes] = React.useState<string[] | null>(null);

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "account/password", { current, next });
      toast.success(out.message);
      setCurrent(""); setNext("");
      mutateSx("account");
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };

  const twoStep = async (action: string) => {
    try {
      const out = await sxSend<{ secret?: string; uri?: string; message: string; recoveryCodes?: string[] }>(
        "POST", "account/two-step", { action, code }, { idempotencyKey: true });
      if (action === "start" && out.secret && out.uri) setSetup({ secret: out.secret, uri: out.uri, message: out.message });
      if (action === "confirm") { setCodes(out.recoveryCodes ?? null); setSetup(null); setCode(""); }
      if (action === "off") { setSetup(null); setCodes(null); setCode(""); }
      toast.success(out.message);
      mutateSx("account");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="You">
        {loading ? <Skeleton className="h-32" /> : (
          <KeyValueList>
            <KeyValueRow label="Name">{data?.name}</KeyValueRow>
            <KeyValueRow label="Username" mono>{data?.username ?? "—"}</KeyValueRow>
            <KeyValueRow label="Phone" mono>
              {data?.phone ? `${data.phone}${data.phoneConfirmed ? " · confirmed" : ""}` : "None yet. Ask an administrator to add it."}
            </KeyValueRow>
            <KeyValueRow label="Email" mono>{data?.email ?? "—"}</KeyValueRow>
            <KeyValueRow label="Role">{data?.role}</KeyValueRow>
            <KeyValueRow label="You can see">{me?.scoped ? me.scopeLabel : "Everything"}</KeyValueRow>
          </KeyValueList>
        )}
      </Card>

      {data?.phone && !data.phoneConfirmed && <ConfirmPhone phone={data.phone} />}

      <Card title="Change your password" subtitle="This signs you out everywhere else.">
        <form onSubmit={changePassword} className="flex flex-col gap-3">
          <TextField label="Current password" type="password" autoComplete="current-password" required
            value={current} onChange={(e) => setCurrent(e.target.value)} />
          <TextField label="New password" type="password" autoComplete="new-password" required
            hint="At least ten characters." value={next} onChange={(e) => setNext(e.target.value)} />
          {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
          <Button type="submit" variant="primary" icon={KeyRound} loading={busy}>Change it</Button>
        </form>
      </Card>

      <Card title="Two-step sign-in" className="xl:col-span-2"
        subtitle="A six-digit code from an app on your phone, on top of your password."
        meta={data?.twoFactorEnabled
          ? <StatusPill tone="good" label="On" />
          : <StatusPill tone="neutral" label="Off" />}>
        {codes ? (
          <>
            <p className="mb-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
              These recovery codes are shown once. Write them down or save them somewhere safe:
              each one gets you in if you lose your phone.
            </p>
            <ul className="mb-3 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
              {codes.map((c) => (
                <li key={c} className="sx-tabular rounded-lg border border-line px-2 py-1.5 text-center text-[13px]">{c}</li>
              ))}
            </ul>
            <CopyButton value={codes.join("\n")} label="Copy them all" />
          </>
        ) : setup ? (
          <>
            <p className="mb-3 text-[13px]">{setup.message}</p>
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <code className="sx-tabular rounded-lg border border-line px-3 py-2 text-[13px]">{setup.secret}</code>
              <CopyButton value={setup.secret} label="Copy the key" />
            </div>
            <p className="mb-2 text-[12px] text-muted">
              Most apps can also take this as a link: <span className="break-all">{setup.uri}</span>
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <TextField label="The six-digit code" inputMode="numeric" value={code}
                onChange={(e) => setCode(e.target.value)} className="w-40" />
              <Button variant="primary" onClick={() => twoStep("confirm")}>Switch it on</Button>
              <Button onClick={() => setSetup(null)}>Cancel</Button>
            </div>
          </>
        ) : data?.twoFactorEnabled ? (
          <>
            <p className="mb-3 text-[13px]">
              Two-step is on. You have <span className="font-semibold">{data.recoveryCodesLeft}</span> recovery
              codes left.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <TextField label="Code from your app, or a recovery code" autoComplete="one-time-code" value={code}
                onChange={(e) => setCode(e.target.value)} className="w-64" />
              <Button variant="danger" onClick={() => twoStep("off")}>Switch it off</Button>
            </div>
          </>
        ) : (
          <>
            <p className="mb-3 text-[13px] text-muted">
              Without it, your password alone is enough to get into this account.
            </p>
            <Button variant="primary" icon={ShieldCheck} onClick={() => twoStep("start")}>Set it up</Button>
          </>
        )}
      </Card>
    </div>
  );
}

function Devices() {
  const { data, loading } = useSx<{
    devices: Array<{ id: string; device: string | null; createdAt: number; expiresAt: number; lastUsedAt: number | null; current: boolean }>;
  }>("account/me");

  const signOut = async (id?: string) => {
    try {
      const out = await sxSend<{ message: string }>("POST", "account/sign-out-device",
        id ? { id } : { all: true }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("account");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <PushToggle className="mb-4" />
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Stat label="Devices signed in" value={(data?.devices ?? []).length} loading={loading} />
        <Card>
          <Button variant="danger" icon={LogOut} full onClick={() => signOut()}>
            Sign out everywhere else
          </Button>
        </Card>
      </div>
      <DataTable
        caption="Devices signed in"
        columns={[
          { key: "device", header: "Device", priority: 0,
            render: (r) => <span className="flex items-center gap-2">
              {r.device ?? "A browser"}
              {r.current && <span className="sx-chip bg-good-soft text-good-ink">This one</span>}
            </span> },
          { key: "lastUsedAt", header: "Last used", priority: 1,
            render: (r) => r.lastUsedAt ? relativeTime(r.lastUsedAt) : "—" },
          { key: "createdAt", header: "Signed in", priority: 2, render: (r) => relativeTime(r.createdAt) },
          { key: "expiresAt", header: "Expires", priority: 3, render: (r) => relativeTime(r.expiresAt) },
          { key: "actions", header: "", render: (r) => r.current ? null : (
            <Button size="sm" icon={LogOut} onClick={() => signOut(r.id)}>Sign it out</Button>
          ) },
        ] as Array<Column<NonNullable<typeof data>["devices"][number]>>}
        rows={data?.devices} rowKey={(r) => r.id} loading={loading}
        empty={{ title: "No other devices" }}
      />
    </>
  );
}

function Install() {
  return (
    <Card title="Install this on your phone" subtitle="It then opens like any other app, from the home screen.">
      <div className="flex flex-col gap-4 text-[13px] leading-relaxed">
        <div>
          <p className="mb-1 font-semibold">On an iPhone or iPad</p>
          <ol className="flex list-inside list-decimal flex-col gap-0.5 text-muted">
            <li>Open this page in Safari.</li>
            <li>Tap the share button at the bottom.</li>
            <li>Choose &ldquo;Add to Home Screen&rdquo;.</li>
          </ol>
        </div>
        <div>
          <p className="mb-1 font-semibold">On an Android phone</p>
          <ol className="flex list-inside list-decimal flex-col gap-0.5 text-muted">
            <li>Open this page in Chrome.</li>
            <li>Tap the three dots at the top right.</li>
            <li>Choose &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo;.</li>
          </ol>
        </div>
        <div>
          <p className="mb-1 font-semibold">On a computer</p>
          <p className="text-muted">
            Chrome and Edge show an install button in the address bar.
          </p>
        </div>
        <p className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-[12px] text-info-ink">
          <Smartphone size={14} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0" />
          Installed, it keeps the last figures you looked at and shows them when you have no
          signal, with a notice saying they are not fresh.
        </p>
      </div>

    </Card>
  );
}

/* Confirm the phone number on the sign-in: a code by WhatsApp or text
   message to that number. Codes for a forgotten password go there too. */
function ConfirmPhone({ phone }: { phone: string }) {
  const [sentTo, setSentTo] = React.useState<string | null>(null);
  const [code, setCode] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string; to: string }>("POST", "account/phone/code", {});
      setSentTo(out.to);
      toast.success(out.message);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "account/phone/confirm", { code });
      toast.success(out.message);
      mutateSx("account");
    } catch (err) { toast.error(errorMessage(err)); }
    finally { setBusy(false); }
  };

  return (
    <Card title="Confirm your phone number"
      subtitle={`We send codes to ${phone} when you forget your password. Check it is yours.`}>
      {sentTo ? (
        <form onSubmit={confirm} className="flex flex-col gap-3">
          <TextField label="Code" inputMode="numeric" autoComplete="one-time-code" required
            hint={`Sent to ${sentTo}.`} value={code} onChange={(e) => setCode(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={busy}>Confirm</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={send}>Send a new code</Button>
          </div>
        </form>
      ) : (
        <Button variant="primary" loading={busy} onClick={send}>Send me a code</Button>
      )}
    </Card>
  );
}
