"use client";
import * as React from "react";
import Link from "next/link";
import { Button, Card, TextField } from "@/components/sx";
import { errorMessage, sxSend } from "@/lib/sx/api";

export default function ForgotPasswordPage() {
  const [login, setLogin] = React.useState("");
  const [sent, setSent] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const send = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "auth/forgot", { login });
      setSent(out.message);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-[24px] font-bold tracking-[-0.6px]">Forgot your password?</h1>
        <Card>
          {sent ? (
            <>
              <p className="text-[13px]">{sent}</p>
              <p className="mt-2 text-[12px] text-muted">
                The link they send you works once, for one day. Nothing is emailed automatically.
              </p>
            </>
          ) : (
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              <TextField label="Username" required autoComplete="username" autoCapitalize="none" spellCheck={false}
                placeholder="Username or phone number"
                hint="We will ask an administrator to send you a link to set a new password."
                error={error} value={login} onChange={(e) => setLogin(e.target.value)} />
              <Button type="submit" variant="primary" full loading={busy}>Ask for a link</Button>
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
