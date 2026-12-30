"use client";
/**
 * /admin → Messages: how one-time codes and notifications reach people,
 * since email does not reach most staff. App notifications (Web Push),
 * WhatsApp (Meta or Twilio) and SMS (Twilio), the order they are tried in,
 * test mode, a test send, and the log of every message. Email (the digest
 * and customer scorecard) has its own panel: state, queue and a test email.
 *
 * The fields are ordinary settings (group "messaging", saved through PUT
 * settings, which only platform.admin may do for this group). Secrets are
 * never sent back: a saved one shows as "saved" and an empty field keeps it.
 */
import * as React from "react";
import { AlertTriangle, ArrowDown, ArrowUp, KeyRound, RefreshCw, Save, Send } from "lucide-react";
import { ConfirmDialog } from "@/components/sx";
import { useSx, mutateSx, type UseSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatNumber, relativeTime } from "@/lib/sx/format";
import { Btn, Loadable, Panel, Row, inputClass } from "./ui";

type Channel = "push" | "whatsapp" | "sms";
const CHANNEL_LABEL: Record<Channel, string> = { push: "App notification", whatsapp: "WhatsApp", sms: "SMS" };

interface ChannelStatus { channel: Channel; provider: string | null; configured: boolean; usable: boolean; missing: string[] }
interface StatusData {
  secretKey: boolean;
  testMode: boolean;
  order: Channel[];
  usable: Channel[];
  channels: Record<Channel, ChannelStatus>;
  push: { publicKey: string | null; devices: number; people: number };
  last24h: Record<string, number>;
  codes24h: number;
  ready: boolean;
  message: string;
}

interface SettingRow {
  key: string; label: string; help: string; type: string;
  options: Array<{ value: string; label: string }> | null;
  unit: string | null; value: string | null; default: string; hasValue?: boolean;
}

/* ------------------------------------------------------------ settings */

interface SettingsApi {
  ready: boolean;
  row: (key: string) => SettingRow | undefined;
  value: (key: string) => string;
  set: (key: string, v: string) => void;
  dirty: (keys: string[]) => number;
  save: (keys: string[], extra?: Record<string, string>) => Promise<void>;
  busy: boolean;
}

const K = (k: string) => `messaging.${k}`;

function useMessagingSettings(): SettingsApi & { q: UseSx<{ rows: SettingRow[] }> } {
  const q = useSx<{ rows: SettingRow[] }>("settings?group=messaging");
  const [edits, setEdits] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const rows = React.useMemo(() => new Map((q.data?.rows ?? []).map((r) => [r.key, r])), [q.data]);

  const row = (key: string) => rows.get(key);
  const value = (key: string) => {
    if (key in edits) return edits[key];
    const r = rows.get(key);
    if (!r || r.type === "secret") return "";
    return r.value ?? r.default;
  };
  const dirty = (keys: string[]) => keys.filter((k) => k in edits).length;

  const save = async (keys: string[], extra: Record<string, string> = {}) => {
    const values: Record<string, string> = { ...extra };
    for (const k of keys) {
      if (!(k in edits)) continue;
      /* an empty secret field means "keep what is saved" */
      if (rows.get(k)?.type === "secret" && edits[k] === "") continue;
      values[k] = edits[k];
    }
    if (Object.keys(values).length === 0) { toast.info("Nothing has changed."); return; }
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("PUT", "settings", { values });
      toast.success(out.message);
      setEdits((p) => {
        const next = { ...p };
        for (const k of [...keys, ...Object.keys(extra)]) delete next[k];
        return next;
      });
      mutateSx("settings?group=messaging");
      mutateSx("messaging/");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return {
    q, ready: q.data !== undefined, row, value, dirty, save, busy,
    set: (key, v) => setEdits((p) => ({ ...p, [key]: v })),
  };
}

function Field({ s, k, hint }: { s: SettingsApi; k: string; hint?: React.ReactNode }) {
  const r = s.row(k);
  if (!r) return null;
  const id = `m-${k}`;
  const common = "sx-focus min-h-[34px] w-full rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-field)] px-2 text-[12px] text-[var(--console-ink)]";
  return (
    <div className="flex flex-col gap-1 py-1.5">
      <label htmlFor={id} className="flex items-baseline justify-between gap-2 text-[12px] font-semibold text-[var(--console-ink)]">
        <span>{r.label}{r.unit ? <span className="font-normal text-[var(--console-faint)]"> · {r.unit}</span> : null}</span>
        {r.type === "secret" && (
          <span className={"text-[11px] font-normal " + (r.hasValue ? "text-[var(--console-accent)]" : "text-[var(--console-faint)]")}>
            {r.hasValue ? "saved" : "not saved"}
          </span>
        )}
      </label>
      {r.type === "select" && r.options ? (
        <select id={id} value={s.value(k)} onChange={(e) => s.set(k, e.target.value)} className={common}>
          {r.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <input
          id={id}
          type={r.type === "secret" ? "password" : r.type === "number" ? "number" : "text"}
          autoComplete="off"
          spellCheck={false}
          value={s.value(k)}
          placeholder={r.type === "secret" ? (r.hasValue ? "Saved. Type to replace it." : "Not saved") : r.default}
          onChange={(e) => s.set(k, e.target.value)}
          className={common + " font-mono"}
        />
      )}
      {(hint ?? r.help) && <p className="text-[11px] leading-snug text-[var(--console-muted-dim)]">{hint ?? r.help}</p>}
    </div>
  );
}

function SaveBtn({ s, keys }: { s: SettingsApi; keys: string[] }) {
  const n = s.dirty(keys);
  return (
    <Btn tone="primary" icon={Save} busy={s.busy} disabled={n === 0} onClick={() => void s.save(keys)}>
      Save{n > 0 ? ` ${n} change${n === 1 ? "" : "s"}` : ""}
    </Btn>
  );
}

function Missing({ list }: { list: string[] }) {
  if (list.length === 0) return null;
  return (
    <div className="mb-2 rounded-lg border border-[var(--console-warn-line)] bg-[var(--console-warn-bg)] p-2">
      <p className="text-[11px] font-semibold text-[var(--console-warn-ink)]">Still needed</p>
      <ul className="mt-0.5 list-disc pl-4 text-[11px] leading-snug text-[var(--console-warn-ink)]">
        {list.map((m) => <li key={m}>{m}</li>)}
      </ul>
    </div>
  );
}

function StateLine({ c, testMode }: { c: ChannelStatus | undefined; testMode: boolean }) {
  if (!c) return null;
  const text = c.configured ? (c.usable ? "Ready" : "Ready, but not in the order to try")
    : testMode && c.usable ? "Not connected. Test mode stands in for it."
    : c.provider === null && c.channel !== "push" ? "Off" : "Not ready";
  const tone = c.configured && c.usable ? "good" : c.configured || (testMode && c.usable) ? "warn" : undefined;
  return <Row label="State" value={text} tone={tone} />;
}

/* ---------------------------------------------------------------- page */

export function Messages() {
  const status = useSx<StatusData>("messaging/status");
  const s = useMessagingSettings();

  return (
    <div className="flex flex-col gap-4">
      <Overview status={status} s={s} />
      <Loadable q={s.q}>{() => (
        <div className="grid gap-4 xl:grid-cols-2">
          <PushPanel status={status.data} s={s} />
          <WhatsAppPanel status={status.data} s={s} />
          <SmsPanel status={status.data} s={s} />
          <RulesPanel s={s} />
        </div>
      )}</Loadable>
      <SendTest status={status.data} />
      <EmailPanel />
      <Log />
    </div>
  );
}

/* ------------------------------------------------------------ overview */

function Overview({ status, s }: { status: UseSx<StatusData>; s: SettingsApi }) {
  const [asking, setAsking] = React.useState(false);
  const [order, setOrder] = React.useState<Array<{ c: Channel; on: boolean }> | null>(null);
  const d = status.data;

  const current = React.useMemo(() => {
    if (!d) return [];
    const rest = (["push", "whatsapp", "sms"] as Channel[]).filter((c) => !d.order.includes(c));
    return [...d.order.map((c) => ({ c, on: true })), ...rest.map((c) => ({ c, on: false }))];
  }, [d]);
  const list = order ?? current;
  const changed = order !== null && order.filter((x) => x.on).map((x) => x.c).join(",") !== (d?.order ?? []).join(",");

  const move = (i: number, by: number) => {
    const next = [...list];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
  };
  const saveOrder = async () => {
    const value = list.filter((x) => x.on).map((x) => x.c).join(",");
    if (!value) { toast.error("Keep at least one way to send."); return; }
    await s.save([], { [K("channelOrder")]: value });
    setOrder(null);
  };
  const setTestMode = async (on: boolean) => {
    await s.save([], { [K("testMode")]: on ? "1" : "0" });
  };

  return (
    <Panel
      title="Messages"
      note="Email does not reach everyone, so codes and notifications go by app notification, WhatsApp or SMS."
      action={<Btn icon={RefreshCw} busy={status.refreshing} onClick={() => void status.refresh()}>Check again</Btn>}
    >
      <Loadable q={status}>{(st) => (
        <div className="flex flex-col gap-4">
          {!st.secretKey && (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--console-warn-line)] bg-[var(--console-warn-bg)] p-3">
              <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--console-warn)]" />
              <div className="flex-1 text-[12px] leading-relaxed text-[var(--console-warn-ink)]">
                <strong>PF_SECRET_KEY is not set on the server.</strong> Tokens and keys saved here are locked with a
                key that changes whenever the server restarts, so they stop working. Add PF_SECRET_KEY (a long random
                string) in the hosting settings, redeploy, then save them again.
              </div>
            </div>
          )}
          {st.testMode ? (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--console-warn-line)] bg-[var(--console-warn-bg)] p-3">
              <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--console-warn)]" />
              <div className="flex-1 text-[12px] leading-relaxed text-[var(--console-warn-ink)]">
                <strong>Test mode is on. Nothing is sent to anyone.</strong> A person who asks for a code will not get
                one: it shows in the message log below instead. Switch it off before people rely on it.
              </div>
              <Btn busy={s.busy} onClick={() => void setTestMode(false)}>Switch test mode off</Btn>
            </div>
          ) : (
            <p className={"text-[12px] " + (st.ready ? "text-[var(--console-accent)]" : "text-[var(--console-warn)]")}>{st.message}</p>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h3 className="mb-1 text-[12px] font-semibold text-[var(--console-ink)]">Order to try</h3>
              <p className="mb-2 text-[11px] text-[var(--console-muted-dim)]">
                The first that is ready and has somewhere to send is used. If it fails, the next is tried.
                App notifications only go to people who switched them on.
              </p>
              <ol className="flex flex-col gap-1">
                {list.map((x, i) => (
                  <li key={x.c} className="flex items-center gap-2 rounded-lg border border-[var(--console-line)] px-2 py-1">
                    <label className="flex flex-1 items-center gap-2 text-[12px]">
                      <input type="checkbox" className="sx-focus h-4 w-4" checked={x.on}
                        onChange={(e) => setOrder(list.map((y) => (y.c === x.c ? { ...y, on: e.target.checked } : y)))} />
                      <span className={x.on ? "text-[var(--console-ink)]" : "text-[var(--console-faint)]"}>
                        {x.on ? `${list.slice(0, i + 1).filter((y) => y.on).length}. ` : ""}{CHANNEL_LABEL[x.c]}
                      </span>
                      <span className={"ml-auto text-[11px] " + (st.channels[x.c].configured ? "text-[var(--console-accent)]" : "text-[var(--console-faint)]")}>
                        {st.channels[x.c].configured ? "ready" : "not ready"}
                      </span>
                    </label>
                    <button type="button" aria-label={`Move ${CHANNEL_LABEL[x.c]} up`} disabled={i === 0} onClick={() => move(i, -1)}
                      className="sx-focus rounded p-1 text-[var(--console-muted)] hover:bg-[var(--console-hover)] disabled:opacity-40">
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={`Move ${CHANNEL_LABEL[x.c]} down`} disabled={i === list.length - 1} onClick={() => move(i, 1)}
                      className="sx-focus rounded p-1 text-[var(--console-muted)] hover:bg-[var(--console-hover)] disabled:opacity-40">
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ol>
              <div className="mt-2">
                <Btn tone="primary" icon={Save} busy={s.busy} disabled={!changed} onClick={() => void saveOrder()}>Save the order</Btn>
              </div>
            </div>

            <div>
              <Row label="Test mode" value={st.testMode ? "on" : "off"} tone={st.testMode ? "warn" : undefined} />
              <Row label="Sent, last 24 hours" value={formatNumber(st.last24h.sent ?? 0)} />
              <Row label="Failed, last 24 hours" value={formatNumber(st.last24h.failed ?? 0)} tone={(st.last24h.failed ?? 0) > 0 ? "bad" : undefined} />
              <Row label="Test messages, last 24 hours" value={formatNumber(st.last24h.test ?? 0)} />
              <Row label="Codes asked for, last 24 hours" value={formatNumber(st.codes24h)} />
              <Row label="Devices with notifications on" value={`${formatNumber(st.push.devices)} (${formatNumber(st.push.people)} ${st.push.people === 1 ? "person" : "people"})`} />
              {!st.testMode && (
                <div className="mt-3">
                  <Btn icon={AlertTriangle} onClick={() => setAsking(true)}>Switch test mode on</Btn>
                  <p className="mt-1 text-[11px] text-[var(--console-muted-dim)]">
                    Try everything before you connect an account. Codes show in the log instead of being sent.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}</Loadable>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Switch test mode on?"
        message="While it is on, nothing is sent to anyone. People asking for a sign-in or reset code will not get one; the codes show in the message log here instead."
        confirmLabel="Switch it on"
        tone="danger"
        onConfirm={() => setTestMode(true)}
      />
    </Panel>
  );
}

/* ------------------------------------------------------------- panels */

function PushPanel({ status, s }: { status: StatusData | undefined; s: SettingsApi }) {
  const [asking, setAsking] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const hasKeys = Boolean(status?.push.publicKey) || Boolean(s.value(K("vapidPublicKey")));

  const make = async (replace: boolean) => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "messaging/vapid", { replace });
      toast.success(out.message);
      mutateSx("messaging/");
      mutateSx("settings?group=messaging");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="App notifications" note="Free. To phones and computers where the app is open or installed and notifications are allowed.">
      <Missing list={status?.channels.push.missing ?? []} />
      <StateLine c={status?.channels.push} testMode={status?.testMode ?? false} />
      <Row label="Devices switched on" value={formatNumber(status?.push.devices ?? 0)} />
      <Row label="Public key" value={status?.push.publicKey ? `${status.push.publicKey.slice(0, 12)}…` : s.value(K("vapidPublicKey")) ? "made" : "none yet"} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Btn icon={KeyRound} busy={busy} onClick={() => (hasKeys ? setAsking(true) : void make(false).catch((e) => toast.error(errorMessage(e))))}>
          {hasKeys ? "Make new keys" : "Make keys"}
        </Btn>
      </div>
      <p className="mt-1 text-[11px] text-[var(--console-muted-dim)]">
        The keys sign every notification. Make them once. People then switch notifications on from their account page.
        On an iPhone the app must be added to the home screen first.
      </p>
      <div className="mt-2">
        <Field s={s} k={K("vapidSubject")} />
      </div>
      <div className="mt-2"><SaveBtn s={s} keys={[K("vapidSubject")]} /></div>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Replace the notification keys?"
        message={`Every device that has notifications on stops getting them (${formatNumber(status?.push.devices ?? 0)} now). Each person has to switch them on again.`}
        confirmLabel="Make new keys"
        tone="danger"
        onConfirm={() => make(true)}
      />
    </Panel>
  );
}

const META_KEYS = ["metaPhoneNumberId", "metaAccessToken", "metaCodeTemplate", "metaLinkTemplate", "metaLanguage"].map(K);
const TWILIO_SHARED = ["twilioAccountSid", "twilioAuthToken"].map(K);
const TWILIO_WA = ["twilioWhatsappFrom", "twilioCodeContentSid", "twilioLinkContentSid"].map(K);
const MSG91_KEY = K("msg91AuthKey");
const MSG91_WA = ["msg91WhatsappNumber", "msg91CodeTemplate", "msg91LinkTemplate", "msg91Language"].map(K);
const MSG91_SMS = ["msg91SmsCodeTemplate", "msg91SmsTextTemplate", "msg91SmsVariable"].map(K);

function WhatsAppPanel({ status, s }: { status: StatusData | undefined; s: SettingsApi }) {
  const provider = s.value(K("whatsappProvider"));
  const keys = [K("whatsappProvider"), ...(provider === "meta" ? META_KEYS : provider === "twilio" ? [...TWILIO_SHARED, ...TWILIO_WA]
    : provider === "msg91" ? [MSG91_KEY, ...MSG91_WA] : [])];
  return (
    <Panel title="WhatsApp" note="Through Meta's WhatsApp Cloud API, Twilio or MSG91. Codes need an approved template.">
      <Missing list={status?.channels.whatsapp.missing ?? []} />
      <StateLine c={status?.channels.whatsapp} testMode={status?.testMode ?? false} />
      <Field s={s} k={K("whatsappProvider")} />
      {provider === "meta" && META_KEYS.map((k) => <Field key={k} s={s} k={k} />)}
      {provider === "twilio" && (
        <>
          {TWILIO_SHARED.map((k) => <Field key={k} s={s} k={k} hint={k === K("twilioAccountSid") ? "Shared with SMS below." : undefined} />)}
          {TWILIO_WA.map((k) => <Field key={k} s={s} k={k} />)}
        </>
      )}
      {provider === "msg91" && (
        <>
          <Field s={s} k={MSG91_KEY} />
          {MSG91_WA.map((k) => <Field key={k} s={s} k={k} />)}
        </>
      )}
      <p className="mt-1 text-[11px] text-[var(--console-muted-dim)]">
        WhatsApp lets a business start a conversation only with an approved template. Codes use the code template.
        Other messages, such as a set-up link, use the message template and are skipped on WhatsApp without one.
      </p>
      <div className="mt-2"><SaveBtn s={s} keys={keys} /></div>
    </Panel>
  );
}

function SmsPanel({ status, s }: { status: StatusData | undefined; s: SettingsApi }) {
  const provider = s.value(K("smsProvider"));
  const keys = [K("smsProvider"), ...(provider === "twilio" ? [...TWILIO_SHARED, K("twilioSmsFrom")]
    : provider === "msg91" ? [MSG91_KEY, ...MSG91_SMS] : [])];
  return (
    <Panel title="SMS" note="Through Twilio or MSG91.">
      <Missing list={status?.channels.sms.missing ?? []} />
      <StateLine c={status?.channels.sms} testMode={status?.testMode ?? false} />
      <Field s={s} k={K("smsProvider")} />
      {provider === "twilio" && (
        <>
          {TWILIO_SHARED.map((k) => <Field key={k} s={s} k={k} hint={k === K("twilioAccountSid") ? "Shared with WhatsApp through Twilio." : undefined} />)}
          <Field s={s} k={K("twilioSmsFrom")} />
        </>
      )}
      {provider === "msg91" && (
        <>
          <Field s={s} k={MSG91_KEY} />
          {MSG91_SMS.map((k) => <Field key={k} s={s} k={k} />)}
        </>
      )}
      <p className="mt-1 text-[11px] text-[var(--console-muted-dim)]">
        In the UAE, SMS from an unregistered sender ID or an international number is often blocked. Register a sender ID with your provider first.
      </p>
      <div className="mt-2"><SaveBtn s={s} keys={keys} /></div>
    </Panel>
  );
}

const RULE_KEYS = ["codeLength", "codeMinutes", "codeMaxTries", "resendSeconds", "maxPerHour"].map(K);

function RulesPanel({ s }: { s: SettingsApi }) {
  return (
    <Panel title="One-time codes" note="For sign-in, a forgotten password and confirming a phone number.">
      <div className="grid gap-x-4 md:grid-cols-2">
        {RULE_KEYS.map((k) => <Field key={k} s={s} k={k} />)}
      </div>
      <div className="mt-2"><SaveBtn s={s} keys={RULE_KEYS} /></div>
    </Panel>
  );
}

/* ------------------------------------------------------------ test send */

function SendTest({ status }: { status: StatusData | undefined }) {
  const [phone, setPhone] = React.useState("");
  const [channel, setChannel] = React.useState<"" | Channel>("");
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const out = await sxSend<{ sent: boolean; message: string }>("POST", "messaging/test", {
        phone: phone.trim() || null, channel: channel || null,
      });
      setResult({ ok: out.sent, text: out.message });
      mutateSx("messaging/");
    } catch (err) {
      setResult({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Send a test" note="Sends a made-up code, by the order above or by the way you choose.">
      <form onSubmit={send} className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[220px] flex-col gap-1 text-[12px] text-[var(--console-muted)]">
          Phone number
          <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="off"
            placeholder="+971 50 123 4567" className={inputClass + " font-mono text-[var(--console-ink)]"} />
        </label>
        <label className="flex min-w-[180px] flex-col gap-1 text-[12px] text-[var(--console-muted)]">
          By
          <select value={channel} onChange={(e) => setChannel(e.target.value as "" | Channel)} className={inputClass + " text-[var(--console-ink)]"}>
            <option value="">The order above</option>
            <option value="push">App notification (your own devices)</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="sms">SMS</option>
          </select>
        </label>
        <Btn type="submit" tone="primary" icon={Send} busy={busy}>Send a test</Btn>
      </form>
      {status?.testMode && (
        <p className="mt-2 text-[11px] text-[var(--console-warn)]">Test mode is on, so the test goes to the log, not to the phone.</p>
      )}
      {result && (
        <p role="status" className={"mt-2 text-[12px] " + (result.ok ? "text-[var(--console-accent)]" : "text-[var(--console-bad)]")}>{result.text}</p>
      )}
    </Panel>
  );
}

/* --------------------------------------------------------------- email */

interface MailStatus {
  enabled: boolean; transport: "smtp" | "resend"; missing: string[]; from: string; appAddress: string;
  waiting: number; sent24h: number; failed24h: number;
  lastFailure: { error: string; to: string; at: number } | null;
}

function EmailPanel() {
  const q = useSx<MailStatus>("mailer/status", undefined, { poll: 30_000 });
  const [to, setTo] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const out = await sxSend<{ sent: boolean; message: string }>("POST", "mailer/test", { to: to.trim() || null });
      setResult({ ok: out.sent, text: out.message });
      mutateSx("mailer/");
    } catch (err) {
      setResult({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Email" note="For the daily digest and the customer scorecard. Set it up in Settings → Email; a test goes to your own address unless you give one.">
      <Loadable q={q}>{(d) => (
        <>
          <Missing list={d.missing} />
          <Row label="State" value={d.missing.length ? "Not ready" : d.enabled ? "On" : "Ready, but switched off"}
            tone={d.missing.length ? undefined : d.enabled ? "good" : "warn"} />
          <Row label="Sent by" value={d.transport === "resend" ? "Resend email API" : "SMTP (needs Railway's Pro plan)"} />
          {d.from && <Row label="From" value={d.from} />}
          <Row label="Waiting" value={formatNumber(d.waiting)} />
          <Row label="Sent, last 24 hours" value={formatNumber(d.sent24h)} />
          <Row label="Failed, last 24 hours" value={formatNumber(d.failed24h)} tone={d.failed24h ? "bad" : undefined} />
          {d.lastFailure && (
            <p className="mt-2 text-[11px] text-[var(--console-bad)]">
              Last failed {relativeTime(d.lastFailure.at)}, to {d.lastFailure.to}: {d.lastFailure.error}
            </p>
          )}
        </>
      )}</Loadable>
      <form onSubmit={send} className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex min-w-[220px] flex-col gap-1 text-[12px] text-[var(--console-muted)]">
          Email address
          <input value={to} onChange={(e) => setTo(e.target.value)} type="email" autoComplete="off"
            placeholder="name@example.com" className={inputClass + " text-[var(--console-ink)]"} />
        </label>
        <Btn type="submit" tone="primary" icon={Send} busy={busy}>Send a test email</Btn>
      </form>
      {result && (
        <p role="status" className={"mt-2 text-[12px] " + (result.ok ? "text-[var(--console-accent)]" : "text-[var(--console-bad)]")}>{result.text}</p>
      )}
    </Panel>
  );
}

/* ----------------------------------------------------------------- log */

interface LogRow {
  id: number; at: number; person: string | null; channel: Channel; provider: string | null; purpose: string;
  to: string | null; status: string; error: string | null; ref: string | null; preview: string | null;
}

const PURPOSE_LABEL: Record<string, string> = {
  reset: "Password reset", signin: "Sign-in", phone: "Phone check", test: "Test", setup: "Set-up link",
};

function Log() {
  const q = useSx<{ rows: LogRow[] }>("messaging/log?limit=100", undefined, { poll: 15_000 });
  const showPreview = (q.data?.rows ?? []).some((r) => r.preview);
  return (
    <Panel
      title="Message log"
      note="Every message tried, newest first. Numbers are masked. A code is never kept, except in test mode."
      action={<Btn icon={RefreshCw} busy={q.refreshing} onClick={() => void q.refresh()}>Refresh</Btn>}
    >
      <Loadable q={q}>{(d) => d.rows.length === 0 ? (
        <p className="py-4 text-center text-[12px] text-[var(--console-muted)]">Nothing has been sent yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[11px]">
            <caption className="sr-only">Messages sent, newest first</caption>
            <thead>
              <tr className="text-left text-[var(--console-muted)]">
                {["Time", "Person", "By", "To", "For", "Status", "Problem", ...(showPreview ? ["Test text"] : [])].map((h) => (
                  <th key={h} scope="col" className="border-b border-[var(--console-line)] p-1.5 font-semibold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r) => (
                <tr key={r.id} className="border-b border-[var(--console-hair)] align-top">
                  <td className="whitespace-nowrap p-1.5 text-[var(--console-muted-dim)]" title={new Date(r.at).toLocaleString()}>{relativeTime(r.at)}</td>
                  <td className="p-1.5">{r.person ?? "—"}</td>
                  <td className="whitespace-nowrap p-1.5">{CHANNEL_LABEL[r.channel] ?? r.channel}{r.provider && r.channel !== "push" ? ` · ${r.provider}` : ""}</td>
                  <td className="whitespace-nowrap p-1.5 font-mono">{r.to ?? "—"}</td>
                  <td className="p-1.5">{PURPOSE_LABEL[r.purpose] ?? r.purpose}</td>
                  <td className={"p-1.5 " + (r.status === "sent" ? "text-[var(--console-accent)]" : r.status === "failed" ? "text-[var(--console-bad)]" : "text-[var(--console-warn)]")}>
                    {r.status === "test" ? "test, not sent" : r.status}
                  </td>
                  <td className="max-w-[320px] p-1.5 text-[var(--console-muted-dim)]">{r.error ?? ""}</td>
                  {showPreview && <td className="max-w-[320px] p-1.5 font-mono text-[var(--console-ink)]">{r.preview ?? ""}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}</Loadable>
    </Panel>
  );
}
