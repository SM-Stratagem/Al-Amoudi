"use client";
import * as React from "react";
import Link from "next/link";
import { Button, Card, TextField } from "@/components/sx";
import { errorMessage, sxSend } from "@/lib/sx/api";

/* No email is sent anywhere in this app, so the page does not pretend to. A
   forgotten password is reset by proving you hold the registered phone. */
export default function ForgotPasswordPage() {
  const [phone, setPhone] = React.useState("");
  const [channel, setChannel] = React.useState<"sms" | "whatsapp">("sms");
  const [sent, setSent] = React.useState(false);
  const [code, setCode] = React.useState("");
  const [next, setNext] = React.useState("");
  const [done, setDone] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const send = async () => {
    setBusy(true); setError(null);
    try { await sxSend("POST", "auth/otp/send", { phone, channel }); setSent(true); }
    catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  };
  const reset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await sxSend("POST", "auth/password/reset", { phone, code, next }); setDone(true); }
    catch (err) { setError(errorMessage(err)); }
    setBusy(false);
  };

  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-[24px] font-bold tracking-[-0.6px]">Forgot your password?</h1>
        <Card>
          {done ? (
            <p className="text-[13px]">Your password has been changed and you were signed out everywhere. Sign in with the new one.</p>
          ) : (
            <form className="flex flex-col gap-3" onSubmit={reset}>
              <p className="text-[12px] text-muted">
                We send a six-digit code to the mobile number registered on your account. If you have no number on file,
                ask whoever manages people here to add it.
              </p>
              <TextField label="Mobile number" type="tel" required placeholder="+971 50 123 4567"
                value={phone} onChange={(e) => { setPhone(e.target.value); setSent(false); }} />
              <div role="group" aria-label="Where to send the code" className="grid grid-cols-2 gap-2">
                {(["sms", "whatsapp"] as const).map((c) => (
                  <Button key={c} type="button" variant={channel === c ? "primary" : "secondary"}
                    aria-pressed={channel === c} onClick={() => setChannel(c)}>
                    {c === "sms" ? "Text message" : "WhatsApp"}
                  </Button>
                ))}
              </div>
              <Button type="button" variant="secondary" full loading={busy && !sent} disabled={!phone} onClick={send}>
                {sent ? "Send a new code" : "Send me a code"}
              </Button>
              {sent && (
                <>
                  <p className="text-[12px] text-muted">If that number is registered, a code is on its way. It lasts five minutes.</p>
                  <TextField label="Six-digit code" inputMode="numeric" autoComplete="one-time-code" required
                    value={code} onChange={(e) => setCode(e.target.value)} />
                  <TextField label="New password" type="password" autoComplete="new-password" required
                    hint="At least 10 characters." value={next} onChange={(e) => setNext(e.target.value)} />
                </>
              )}
              {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
              {sent && <Button type="submit" variant="primary" full loading={busy}>Set the new password</Button>}
            </form>
          )}
          <Link href="/login" className="sx-focus mt-3 block rounded text-center text-[12px] text-brand-deep underline">
            Back to sign in
          </Link>
        </Card>
      </div>
    </div>
  );
}
