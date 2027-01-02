"use client";
/**
 * /admin → Features: what is switched on. Every feature sits in the phase the
 * company plans to start it in (lib/domain/features.ts), with its own switch
 * and one for the whole phase, and email has its master switch and one for
 * each kind. They are ordinary settings saved through PUT settings, so each
 * change is in the settings history and the activity log.
 */
import * as React from "react";
import Link from "next/link";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { ConfirmDialog } from "@/components/sx";
import { FEATURES, PHASES, featureSetting } from "@/lib/domain/features";
import { Btn, Loadable, Panel } from "./ui";

interface SettingRow { key: string; value: string | null }
interface MailStatus { enabled: boolean; missing: string[]; mailDomain: string | null }

const EMAIL_SWITCHES = [
  { key: "email.digestEnabled", label: "Daily digest", what: "Each morning, a person's open tasks and unread notifications." },
  { key: "email.ordersEnabled", label: "Orders to suppliers", what: "Lets staff email an order to its supplier. Only when somebody presses the button." },
  { key: "outreach.scorecardEnabled", label: "Customer scorecard", what: "Once a month, what each customer bought." },
  { key: "feature.mail", label: "Staff mailboxes", what: "Each person's own address inside ESSAY. The same switch as in Phase 3." },
];

/** A console switch: the kit's Toggle is drawn for the light product. */
function Switch({ label, what, on, busy, onChange, note }: {
  label: string; what: string; on: boolean; busy: boolean; onChange: (on: boolean) => void; note?: string | null;
}) {
  return (
    <li className="border-b border-[var(--console-hair)] last:border-0">
      <button type="button" role="switch" aria-checked={on} disabled={busy} onClick={() => onChange(!on)}
        className="sx-focus flex min-h-[44px] w-full items-center justify-between gap-4 rounded-lg px-1 py-2 text-left hover:bg-[var(--console-hover)] disabled:opacity-60">
        <span className="min-w-0">
          <span className="block text-[13px] font-semibold text-[var(--console-ink)]">{label}</span>
          <span className="block text-[12px] text-[var(--console-muted)]">{what}</span>
          {note && <span className="block text-[12px] text-[var(--console-warn)]">{note}</span>}
        </span>
        <span aria-hidden="true" className={
          "shrink-0 rounded-full border px-3 py-1 text-[12px] font-semibold "
          + (on ? "border-[var(--console-accent-line)] bg-[var(--console-accent-bg)] text-[var(--console-accent-ink)]"
            : "border-[var(--console-line-strong)] bg-[var(--console-raise)] text-[var(--console-muted)]")
        }>{on ? "On" : "Off"}</span>
      </button>
    </li>
  );
}

export function Features() {
  const q = useSx<{ rows: SettingRow[] }>("settings");
  const mail = useSx<MailStatus>("mailer/status");
  const [busy, setBusy] = React.useState(false);
  const [stopping, setStopping] = React.useState<(typeof PHASES)[number] | null>(null);

  const values = new Map((q.data?.rows ?? []).map((r) => [r.key, r.value]));
  const isOn = (key: string) => values.get(key) === "1";

  const save = async (keys: string[], on: boolean, what: string) => {
    setBusy(true);
    try {
      await sxSend("PUT", "settings", { values: Object.fromEntries(keys.map((k) => [k, on ? "1" : "0"])) });
      await q.refresh();
      mutateSx("me");
      mutateSx("mailer/");
      toast.success(`${what} ${on ? "on" : "off"}.`);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Loadable q={q}>{() => (
      <div className="flex flex-col gap-4">
        {PHASES.map((p) => {
          const list = FEATURES.filter((f) => f.phase === p.phase);
          const on = list.filter((f) => isOn(featureSetting(f.key)));
          return (
            <Panel key={p.phase} title={p.label} note={`${p.what} ${on.length} of ${list.length} on.`}
              action={<>
                <Btn busy={busy} disabled={on.length === list.length}
                  onClick={() => void save(list.map((f) => featureSetting(f.key)), true, `Phase ${p.phase} switched`)}>All on</Btn>
                <Btn busy={busy} disabled={on.length === 0} onClick={() => setStopping(p)}>All off</Btn>
              </>}>
              <ul className="flex flex-col">
                {list.map((f) => (
                  <Switch key={f.key} label={f.label} what={f.what} busy={busy} on={isOn(featureSetting(f.key))}
                    onChange={(v) => void save([featureSetting(f.key)], v, `${f.label} switched`)} />
                ))}
              </ul>
            </Panel>
          );
        })}

        <Panel title="Email" note="The first switch is the master: off, nothing is sent, whatever the others say.">
          <ul className="flex flex-col">
            <Switch label="Send email" what="Everything ESSAY sends by email, people's own mailboxes included." busy={busy} on={isOn("email.enabled")}
              note={mail.data?.missing.length ? `Cannot send yet. Still needed in Settings → Email: ${mail.data.missing.join(", ")}.` : null}
              onChange={(v) => void save(["email.enabled"], v, "Email switched")} />
            {EMAIL_SWITCHES.map((s) => (
              <Switch key={s.key} label={s.label} what={s.what} busy={busy} on={isOn(s.key)}
                note={isOn(s.key) && !isOn("email.enabled") ? "Waiting for Send email."
                  : s.key === "feature.mail" && mail.data && !mail.data.mailDomain ? "No mail domain is set in Settings → Email, so nobody has an address." : null}
                onChange={(v) => void save([s.key], v, `${s.label} switched`)} />
            ))}
          </ul>
          <p className="mt-3 text-[12px] text-[var(--console-muted)]">
            One person&apos;s mailbox is switched in <Link href="/dashboard/team" className="sx-focus underline">Team &amp; access</Link>.
            The queue and a test email are under Messages.
          </p>
        </Panel>

        <ConfirmDialog open={stopping !== null} onClose={() => setStopping(null)} tone="danger" confirmLabel="Switch off"
          title={`Switch off all of phase ${stopping?.phase}?`}
          message="Everybody loses these pages at once, administrators included, and their reminders stop. Nothing is deleted, and you can switch them back on here."
          onConfirm={async () => {
            const p = stopping!;
            await save(FEATURES.filter((f) => f.phase === p.phase).map((f) => featureSetting(f.key)), false, `Phase ${p.phase} switched`);
          }} />
      </div>
    )}</Loadable>
  );
}
