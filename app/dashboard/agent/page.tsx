"use client";
/**
 * AI agent access — the owner's page for connecting an outside assistant.
 *
 * A key here is not an extra account. It resolves to the person who made it
 * and carries their permissions and their scope exactly, so an assistant
 * holding the owner's key sees the group, and one holding an accountant's
 * key sees what that accountant sees. Revoking it stops the assistant in
 * the middle of a sentence. That is the whole security model, and the page
 * says so where somebody is about to paste a key into something.
 */
import * as React from "react";
import {
  BookOpen, Copy, KeyRound, Plug, ShieldCheck, Trash2,
} from "lucide-react";
import {
  Button, Card, ConfirmDialog, DataTable, EmptyState, Modal, PanelHead,
  RequirePermission, SelectField, Skeleton, StatusPill, Tabs, TextField, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatNumber, relativeTime } from "@/lib/sx/format";

export default function AgentPage() {
  return <RequirePermission perm="agent.connect"><Inner /></RequirePermission>;
}

interface KeyRow {
  id: number; name: string; prefix: string; scopes: string;
  createdAt: number; createdBy: string | null; expiresAt: number | null;
  lastUsedAt: number | null; lastRoute: string | null; uses: number; state: string;
}

interface Manifest {
  company: string;
  mcpUrl: string;
  apiUrl: string;
  claudeDesktopConfig: unknown;
  claudeCodeCommand: string;
  curlExample: string;
  carries: { name: string; role: string; note: string };
}

function Inner() {
  const [making, setMaking] = React.useState(false);
  return (
    <PageShell
      title="AI agent access"
      section="Admin"
      subtitle="Let an outside assistant read this data — with your access, and nobody else's."
      explain={
        <>
          A key is a second way in for <strong>you</strong>. Anything holding it sees exactly what you see
          on screen: the same companies, the same shops, the same customers, and costs stripped out if you
          could not see costs. It cannot be widened. Revoke a key and whatever was using it stops at once.
          The key itself is shown <strong>once</strong>, when you make it, and is never stored in a form we
          could read back — the same rule as a password.
        </>
      }
      actions={<Button size="sm" variant="primary" icon={KeyRound} onClick={() => setMaking(true)}>Make a key</Button>}
      noInsights
    >
      <Tabs ariaLabel="Agent access views" tabs={[
        { key: "keys", label: "Keys" },
        { key: "connect", label: "How to connect" },
        { key: "what", label: "What it can read" },
      ]}>
        {(tab) => tab === "connect" ? <Connect /> : tab === "what" ? <Reach /> : <Keys />}
      </Tabs>

      <MakeKey open={making} onClose={() => setMaking(false)} />
    </PageShell>
  );
}

/* ----------------------------------------------------------------- keys  */

function Keys() {
  const { data, loading } = useSx<{ rows: KeyRow[]; empty: string | null; carries: { role: string; permissions: number } }>("keys/list");
  const [revoking, setRevoking] = React.useState<KeyRow | null>(null);

  const revoke = async () => {
    if (!revoking) return;
    try {
      const out = await sxSend<{ message: string }>("POST", "keys/revoke", { id: revoking.id });
      toast.success(out.message);
      mutateSx("keys/list");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setRevoking(null); }
  };

  const columns: Array<Column<KeyRow>> = [
    { key: "name", header: "Name", priority: 0, render: (r) => (
      <span className="flex flex-col">
        <span className="font-semibold">{r.name}</span>
        <span className="font-mono text-[11px] text-muted">{r.prefix}…</span>
      </span>
    ) },
    { key: "state", header: "State", priority: 1, render: (r) => (
      <StatusPill
        tone={r.state === "live" ? "good" : "bad"}
        label={r.state === "live" ? "Live" : r.state === "expired" ? "Expired" : "Revoked"}
      />
    ) },
    { key: "scopes", header: "Access", priority: 3,
      render: (r) => (r.scopes === "full" ? "Read and write" : "Read only") },
    { key: "uses", header: "Calls", priority: 2, numeric: true,
      render: (r) => formatNumber(r.uses) },
    { key: "lastUsedAt", header: "Last used", priority: 2,
      render: (r) => (r.lastUsedAt ? relativeTime(r.lastUsedAt) : "never") },
    { key: "lastRoute", header: "Last read", priority: 4,
      render: (r) => <span className="font-mono text-[11px]">{r.lastRoute ?? "—"}</span> },
    { key: "createdAt", header: "Made", priority: 4, render: (r) => relativeTime(r.createdAt) },
    { key: "id", header: "", priority: 1, render: (r) => (
      r.state === "revoked" ? null : (
        <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setRevoking(r)}>Revoke</Button>
      )
    ) },
  ];

  if (loading) return <Skeleton className="h-48 w-full" />;

  return (
    <>
      <Card>
        <PanelHead
          title="Your keys"
          subtitle={data ? `Each one carries ${data.carries.role} access — ${formatNumber(data.carries.permissions)} permissions.` : undefined}
        />
        {(data?.rows ?? []).length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title="No keys yet"
            description={data?.empty ?? "Make one to connect an AI agent to this data."}
          />
        ) : (
          <DataTable
            caption="API keys you have made"
            columns={columns}
            rows={data?.rows ?? []}
            rowKey={(r) => String(r.id)}
          />
        )}
      </Card>

      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={revoke}
        tone="danger"
        title={`Revoke "${revoking?.name ?? ""}"?`}
        confirmLabel="Revoke it"
        message="Anything using this key stops working the moment you confirm. This cannot be undone — make a new key instead."
      />
    </>
  );
}

/* ------------------------------------------------------------ make a key */

function MakeKey({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = React.useState("");
  const [scopes, setScopes] = React.useState("read");
  const [days, setDays] = React.useState("0");
  const [busy, setBusy] = React.useState(false);
  const [token, setToken] = React.useState<string | null>(null);

  const close = () => { setToken(null); setName(""); setScopes("read"); setDays("0"); onClose(); };

  const make = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ token: string }>("POST", "keys/create",
        { name, scopes, days: Number(days) }, { idempotencyKey: true });
      setToken(out.token);
      mutateSx("keys/list");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const copy = async () => {
    if (!token) return;
    try { await navigator.clipboard.writeText(token); toast.success("Key copied."); }
    catch { toast.error("Your browser would not let us copy. Select it and copy by hand."); }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={token ? "Copy your key now" : "Make a key"}
      description={token
        ? "This is the only time it is shown. We store a one-way hash of it, so we cannot show it again."
        : "Name it after whatever will use it, so you know what you are revoking later."}
    >
      {token ? (
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-line-strong bg-cream p-3">
            <code className="block break-all font-mono text-[12px]">{token}</code>
          </div>
          <Button variant="primary" icon={Copy} onClick={copy}>Copy the key</Button>
          <p className="text-[12px] leading-relaxed text-muted">
            Paste it into the assistant&rsquo;s configuration as a bearer token. If you lose it, revoke this
            key and make another — there is no way to read it back.
          </p>
          <Button variant="secondary" onClick={close}>Done</Button>
        </div>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void make(); }}>
          <TextField
            label="What will use it"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            hint="For example: Claude on my laptop, or the WhatsApp bot."
          />
          <SelectField
            label="What it may do"
            value={scopes}
            onChange={(e) => setScopes(e.target.value)}
            hint="Read only is right for an assistant that answers questions. Full access also lets it write, which almost nothing needs."
            options={[
              { value: "read", label: "Read only" },
              { value: "full", label: "Read and write" },
            ]}
          />
          <SelectField
            label="How long it lasts"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            hint="A key that expires is one less thing to remember to revoke."
            options={[
              { value: "0", label: "Until I revoke it" },
              { value: "30", label: "30 days" },
              { value: "90", label: "90 days" },
              { value: "365", label: "A year" },
            ]}
          />
          <Button type="submit" variant="primary" icon={KeyRound} loading={busy} disabled={!name.trim()}>
            Make the key
          </Button>
        </form>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------- connect  */

function Connect() {
  const { data, loading } = useSx<Manifest>("agent/manifest");
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(`${what} copied.`); }
    catch { toast.error("Your browser would not let us copy. Select it and copy by hand."); }
  };

  if (loading || !data) return <Skeleton className="h-64 w-full" />;
  const config = JSON.stringify(data.claudeDesktopConfig, null, 2);

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <PanelHead title="Claude Desktop, or any MCP client" subtitle="Add this server, then paste your key where it says." />
        <pre className="overflow-x-auto rounded-lg bg-cream p-3 font-mono text-[11px] leading-relaxed">{config}</pre>
        <div className="mt-2">
          <Button size="sm" icon={Copy} onClick={() => void copy(config, "Config")}>Copy the config</Button>
        </div>
      </Card>

      <Card>
        <PanelHead title="Claude Code" subtitle="One command in a terminal." />
        <pre className="overflow-x-auto rounded-lg bg-cream p-3 font-mono text-[11px]">{data.claudeCodeCommand}</pre>
        <div className="mt-2">
          <Button size="sm" icon={Copy} onClick={() => void copy(data.claudeCodeCommand, "Command")}>Copy the command</Button>
        </div>
      </Card>

      <Card>
        <PanelHead title="Anything else" subtitle="The data API answers the same questions over plain HTTP." />
        <pre className="overflow-x-auto rounded-lg bg-cream p-3 font-mono text-[11px]">{data.curlExample}</pre>
        <div className="mt-2">
          <Button size="sm" icon={Copy} onClick={() => void copy(data.curlExample, "Example")}>Copy the example</Button>
        </div>
      </Card>

      <Card>
        <PanelHead title="What a key carries" />
        <ul className="flex flex-col gap-2 text-[13px]">
          <li className="flex items-start gap-2">
            <ShieldCheck size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-good" />
            <span>It acts as <strong>{data.carries.name}</strong> ({data.carries.role}). {data.carries.note}</span>
          </li>
          <li className="flex items-start gap-2">
            <Plug size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
            <span>MCP endpoint: <code className="font-mono text-[12px]">{data.mcpUrl}</code></span>
          </li>
          <li className="flex items-start gap-2">
            <BookOpen size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
            <span>Data API: <code className="font-mono text-[12px]">{data.apiUrl}</code></span>
          </li>
        </ul>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- reach  */

function Reach() {
  const { data, loading } = useSx<{
    rows: Array<{ module: string; method: string; path: string; writes: boolean }>;
    total: number; reads: number; writes: number;
  }>("platform/routes");

  if (loading || !data) return <Skeleton className="h-64 w-full" />;
  const reads = data.rows.filter((r) => !r.writes);

  return (
    <Card>
      <PanelHead
        title="What an agent can read"
        subtitle={`${formatNumber(data.reads)} read-only routes. A read-only key reaches these and nothing else.`}
      />
      <p className="mb-3 text-[13px] leading-relaxed text-muted">
        An agent is not handed the database. It is handed this list, and every read goes through the same
        checks the screens go through — so a route you may not see refuses it too.
      </p>
      <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
        {reads.map((r) => (
          <li key={r.path} className="truncate rounded border border-line px-2 py-1 font-mono text-[11px]">
            {r.path}
          </li>
        ))}
      </ul>
    </Card>
  );
}
