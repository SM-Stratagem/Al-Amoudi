"use client";
import * as React from "react";
import { Archive, Inbox, MailOpen, Paperclip, Plus, Reply } from "lucide-react";
import {
  Button, Card, DataTable, Drawer, EmptyState, Modal, RequirePermission, SearchBox, Tabs, TextField, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatBytes, formatDateTime, relativeTime } from "@/lib/sx/format";

interface Row { id: number; direction: string; fromAddr: string; fromName: string | null; to: string; subject: string; at: number; unread: boolean; files: number }
interface Message {
  id: number; direction: string; folder: string; fromAddr: string; fromName: string | null; to: string; cc: string | null;
  subject: string; text: string | null; html: string | null; at: number; suspicious: boolean;
  files: Array<{ id: number; filename: string; size: number; kept: boolean }>;
}
interface Draft { to: string; cc: string; subject: string; text: string; replyTo: number | null }
const BLANK: Draft = { to: "", cc: "", subject: "", text: "", replyTo: null };

export default function MailPage() {
  return <RequirePermission perm="mail.use"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "q", "id"]);
  const { data: box, loading, error, refresh } = useSx<{ address: string | null; unread: number }>("mail/box", undefined, { poll: 60_000 });
  const [draft, setDraft] = React.useState<Draft | null>(null);

  return (
    <PageShell
      title="Mail"
      section="Overview"
      subtitle={box?.address ?? "Your own mailbox."}
      explain={
        <>
          Email to your address arrives here, and what you send goes from it. Only you can read this mailbox.
          Pictures from outside an email are not loaded, and files are downloaded rather than opened here.
        </>
      }
      actions={box?.address
        ? <Button variant="primary" size="sm" icon={Plus} onClick={() => setDraft(BLANK)}>New email</Button>
        : undefined}
    >
      {loading ? <Card><EmptyState title="Opening your mailbox" compact /></Card>
        : error && !box ? (
          <Card><EmptyState title="We could not open your mailbox" description={errorMessage(error)}
            action={<Button size="sm" onClick={() => void refresh()}>Try again</Button>} /></Card>
        ) : !box?.address ? (
          <Card><EmptyState title="You do not have a mailbox yet"
            description="Whoever manages Team & access can give you an address. Email sent to it will then arrive here." /></Card>
        ) : (
          <Tabs tabs={[
            { key: "inbox", label: "Inbox", count: box.unread || undefined },
            { key: "sent", label: "Sent" },
            { key: "archive", label: "Archive" },
          ]} ariaLabel="Mail folders">
            {(tab) => <MailList folder={tab} values={values} set={set} />}
          </Tabs>
        )}

      <MailDrawer id={values.id ? Number(values.id) : null} onClose={() => set({ id: "" })} onReply={setDraft} />
      <ComposeModal draft={draft} onClose={() => setDraft(null)} />
    </PageShell>
  );
}

function MailList({ folder, values, set }:
  { folder: string; values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading, refreshing, error, refresh } = useSx<{ rows: Row[]; total: number }>(
    "mail/list", { folder, q: values.q, limit: 25 }, { poll: 30_000 });

  const columns: Array<Column<Row>> = [
    { key: "who", header: folder === "sent" ? "To" : "From", priority: 0,
      render: (r) => <span className={r.unread ? "font-semibold" : undefined}>{r.direction === "out" ? r.to : (r.fromName ?? r.fromAddr)}</span> },
    { key: "subject", header: "Subject", priority: 0,
      render: (r) => (
        <span className={r.unread ? "font-semibold" : undefined}>
          {r.subject}{r.files > 0 && <Paperclip size={13} aria-label={`${r.files} attached`} className="ml-1 inline text-muted" />}
        </span>
      ) },
    { key: "at", header: "When", priority: 1, sortable: true, sortValue: (r) => r.at, render: (r) => relativeTime(r.at) },
  ];

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search by subject or address" />
      </div>
      <DataTable
        caption="Email"
        columns={columns}
        rows={data?.rows}
        rowKey={(r) => r.id}
        rowHref={(r) => `/dashboard/mail?${new URLSearchParams({ ...values, id: String(r.id) }).toString()}`}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRetry={() => void refresh()}
        total={data?.total}
        empty={{
          title: folder === "inbox" ? "Nothing in your inbox" : folder === "sent" ? "Nothing sent yet" : "Nothing archived",
          description: folder === "inbox" ? "Email sent to your address will appear here."
            : folder === "sent" ? "Email you send will appear here." : "Email you archive will appear here.",
        }}
      />
    </>
  );
}

/* An email's own HTML, in a frame that runs no scripts, loads nothing from
   outside and cannot reach this site. Links open in a new tab. */
function htmlFrame(html: string) {
  return "<!doctype html><meta charset=\"utf-8\">"
    + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:\">"
    + "<base target=\"_blank\"><style>body{font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a;margin:12px;overflow-wrap:anywhere}</style>" // allow-hex: the email's own frame, which cannot read the site's CSS variables; dark text on the white an email expects
    + html;
}

function quote(m: Message): string {
  const body = (m.text ?? "").split("\n").map((l) => `> ${l}`).join("\n");
  return `\n\nOn ${formatDateTime(m.at)}, ${m.fromName ?? m.fromAddr} wrote:\n${body}`;
}

function MailDrawer({ id, onClose, onReply }: { id: number | null; onClose: () => void; onReply: (d: Draft) => void }) {
  const { data: m } = useSx<Message>(id ? "mail/one" : null, { id: id ?? "" });
  const [busy, setBusy] = React.useState(false);

  /* Opening it marks it read: the list and the unread count follow. */
  React.useEffect(() => { if (m) { mutateSx("mail/list"); mutateSx("mail/box"); } }, [m?.id]);

  const act = async (action: string) => {
    if (!id) return;
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("PUT", "mail", { id, action });
      toast.success(out.message);
      mutateSx("mail");
      onClose();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const reply = () => {
    if (!m) return;
    onReply({
      to: m.direction === "out" ? m.to : m.fromAddr, cc: "",
      subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
      text: quote(m), replyTo: m.direction === "out" ? null : m.id,
    });
    onClose();
  };

  return (
    <Drawer open={id !== null} onClose={onClose} title={m?.subject ?? "Email"}
      description={m ? `${m.direction === "out" ? `To ${m.to}` : `From ${m.fromName ? `${m.fromName} <${m.fromAddr}>` : m.fromAddr}`} · ${formatDateTime(m.at)}` : undefined}
      footer={
        <>
          {m?.folder === "archive"
            ? <Button icon={Inbox} loading={busy} onClick={() => act("restore")}>Move back</Button>
            : <Button icon={Archive} loading={busy} onClick={() => act("archive")}>Archive</Button>}
          {m?.direction === "in" && <Button icon={MailOpen} loading={busy} onClick={() => act("unread")}>Mark unread</Button>}
          <Button variant="primary" icon={Reply} onClick={reply}>Reply</Button>
        </>
      }>
      {!m ? <EmptyState title="Loading" compact /> : (
        <>
          {m.suspicious && (
            <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
              This email failed the sender checks. It may not be from who it says. Do not open its files or links unless you are sure.
            </p>
          )}
          {(m.to || m.cc) && m.direction === "in" && (
            <p className="mb-3 text-[12px] text-muted">To {m.to}{m.cc ? ` · Cc ${m.cc}` : ""}</p>
          )}
          {m.files.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              {m.files.map((f) => f.kept ? (
                <a key={f.id} href={`/api/data/mail/attachment?id=${f.id}`} download={f.filename}
                  className="sx-chip sx-focus bg-cream text-muted hover:text-ink">
                  <Paperclip size={12} aria-hidden /> {f.filename} · {formatBytes(f.size)}
                </a>
              ) : (
                <span key={f.id} className="sx-chip bg-cream text-muted" title="Too big to keep">
                  <Paperclip size={12} aria-hidden /> {f.filename} · not kept
                </span>
              ))}
            </div>
          )}
          {m.html ? (
            <iframe title="The email" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={htmlFrame(m.html)}
              className="h-[60vh] w-full rounded-lg border border-line bg-white" />
          ) : (
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{m.text || "This email has no text."}</p>
          )}
        </>
      )}
    </Drawer>
  );
}

function ComposeModal({ draft, onClose }: { draft: Draft | null; onClose: () => void }) {
  const [form, setForm] = React.useState<Draft>(BLANK);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { if (draft) { setForm(draft); setError(null); } }, [draft]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await sxSend("POST", "mail/send", form, { idempotencyKey: true });
      toast.success("Sent");
      mutateSx("mail");
      onClose();
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={draft !== null} onClose={onClose} title={form.replyTo ? "Reply" : "New email"} size="lg"
      description="It goes from your own address."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={(e) => submit(e as unknown as React.FormEvent)}>Send</Button>
        </>
      }>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <TextField label="To" required type="text" inputMode="email" autoCapitalize="none" spellCheck={false}
          hint="Separate more than one address with commas." value={form.to}
          onChange={(e) => setForm({ ...form, to: e.target.value })} />
        <TextField label="Cc" type="text" inputMode="email" autoCapitalize="none" spellCheck={false} value={form.cc}
          onChange={(e) => setForm({ ...form, cc: e.target.value })} />
        <TextField label="Subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
        <label>
          <span className="mb-1 block text-[12px] font-semibold">Message</span>
          <textarea value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} rows={8}
            className="sx-focus w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-[13px]" />
        </label>
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </form>
    </Modal>
  );
}
