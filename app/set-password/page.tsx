"use client";
import * as React from "react";
import Link from "next/link";
import { Button, Card, TextField } from "@/components/sx";
import { errorMessage, sxSend } from "@/lib/sx/api";

export default function SetPasswordPage() {
  /* undefined until the address has been read, so the page does not flash
     "no link" at somebody who did open the link. */
  const [token, setToken] = React.useState<string | null | undefined>(undefined);
  const [a, setA] = React.useState("");
  const [b, setB] = React.useState("");
  /* The username to sign in with once it is set ("" when there is none). */
  const [done, setDone] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  /* Read once in the browser, so the page needs no server rendering of the
     link, then taken out of the address bar: a token left there stays in the
     history, in a shared screen and in anything that reads the URL. */
  React.useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("token");
    /* Keep the first one read: an effect that runs twice finds the address
       already cleaned the second time. */
    setToken((prev) => prev || t);
    if (t) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const tooShort = a.length > 0 && a.length < 10;
  const mismatch = b.length > 0 && a !== b;

  const submit = async () => {
    if (!token) return;
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ username: string | null; email: string | null }>("POST", "auth/set-password", { token, password: a });
      setDone(out.username ?? out.email ?? "");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-[24px] font-bold tracking-[-0.6px]">Set your password</h1>
        <Card>
          {done !== null ? (
            <p className="text-[13px]">
              Your password is set. <Link href="/login" className="text-brand-deep underline">Sign in</Link>
              {done ? <> with the username <span className="font-semibold">{done}</span>.</> : "."}
            </p>
          ) : token === undefined ? (
            <p className="text-[13px] text-muted">Opening your link…</p>
          ) : !token ? (
            /* Opened without its link: say what the page is for and where to
               go, rather than leave a card with nothing to do on it. */
            <div className="flex flex-col gap-3 text-[13px]">
              <p>
                This page sets your password from the link you were sent. Open the whole
                link you were given. A link works once, and only for a short time.
              </p>
              <p className="text-muted">If the link has expired or you cannot find it, ask for a new one.</p>
              <div className="flex flex-col gap-2">
                <Button href="/forgot-password" variant="primary" full>Ask for a new link</Button>
                <Button href="/login" full>Back to sign in</Button>
              </div>
            </div>
          ) : (
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (!tooShort && !mismatch && a) void submit(); }}>
              <TextField label="New password" type="password" required autoComplete="new-password"
                hint="At least 10 characters." error={tooShort ? "That is shorter than 10 characters." : null}
                value={a} onChange={(e) => setA(e.target.value)} />
              <TextField label="New password again" type="password" required autoComplete="new-password"
                error={mismatch ? "The two do not match." : error}
                value={b} onChange={(e) => setB(e.target.value)} />
              <Button type="submit" variant="primary" full loading={busy} disabled={!a || tooShort || mismatch}>
                Set the password
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
