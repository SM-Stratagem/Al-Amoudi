"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, TextField } from "@/components/sx";
import { errorMessage, sxSend } from "@/lib/sx/api";

/* Forgot your password: a code goes to your phone (WhatsApp or SMS) or to
   the app on your phone, and you choose a new password with it. When no
   code can reach you, an administrator is asked to help instead. */
export default function ForgotPasswordPage() {
  const router = useRouter();
  const [login, setLogin] = React.useState("");
  const [step, setStep] = React.useState<"ask" | "code" | "done">("ask");
  const [note, setNote] = React.useState<string | null>(null);
  const [code, setCode] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [again, setAgain] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const ask = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "auth/forgot", { login });
      setNote(out.message);
      setStep("code");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const reset = async () => {
    if (password !== again) { setError("The two passwords are not the same."); return; }
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "auth/reset-with-code", { login, code, password });
      setNote(out.message);
      setStep("done");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-[24px] font-bold tracking-[-0.6px]">Forgot your password?</h1>
        <Card>
          {step === "ask" && (
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
              <TextField label="Username" required autoComplete="username" autoCapitalize="none" spellCheck={false}
                placeholder="Username or phone number"
                hint="We will send a code to your phone by WhatsApp or text message, or to the app on your phone."
                error={error} value={login} onChange={(e) => setLogin(e.target.value)} />
              <Button type="submit" variant="primary" full loading={busy}>Send me a code</Button>
            </form>
          )}
          {step === "code" && (
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void reset(); }}>
              {note && <p className="text-[13px]">{note}</p>}
              <TextField label="Code" required inputMode="numeric" autoComplete="one-time-code"
                value={code} onChange={(e) => setCode(e.target.value)} />
              <TextField label="New password" type="password" required autoComplete="new-password"
                value={password} onChange={(e) => setPassword(e.target.value)} />
              <TextField label="New password again" type="password" required autoComplete="new-password"
                value={again} onChange={(e) => setAgain(e.target.value)} />
              {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
              <Button type="submit" variant="primary" full loading={busy}>Set my new password</Button>
              <button type="button" className="sx-focus rounded text-[12px] text-brand-deep underline"
                onClick={() => { setStep("ask"); setCode(""); setError(null); }}>
                Send a new code
              </button>
            </form>
          )}
          {step === "done" && (
            <div className="flex flex-col gap-3">
              <p className="text-[13px]">{note}</p>
              <Button variant="primary" full onClick={() => router.push("/login")}>Sign in</Button>
            </div>
          )}
          <Link href="/login" className="sx-focus mt-3 block rounded text-center text-[12px] text-brand-deep underline">
            Back to sign in
          </Link>
        </Card>
      </div>
    </div>
  );
}
