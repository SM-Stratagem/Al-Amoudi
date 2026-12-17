"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Button, Card, TextField } from "@/components/sx";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { clearSxCache } from "@/lib/sx/hooks";

export function ChangePasswordForm({ name, username, required, next }: {
  name: string; username: string | null; required: boolean; next: string;
}) {
  const router = useRouter();
  const [current, setCurrent] = React.useState("");
  const [a, setA] = React.useState("");
  const [b, setB] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const tooShort = a.length > 0 && a.length < 10;
  const mismatch = b.length > 0 && a !== b;
  const same = a.length > 0 && a === current;
  const ready = current && a && b && !tooShort && !mismatch && !same;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setError(null);
    try {
      await sxSend("POST", "account/password", { current, next: a });
      clearSxCache();
      router.replace(next);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const signOut = async () => {
    try { await sxSend("POST", "auth/sign-out"); } catch { /* sign out locally anyway */ }
    clearSxCache();
    router.push("/login");
  };

  return (
    <div className="w-full max-w-sm">
      <h1 className="mb-1 text-center text-[24px] font-bold tracking-[-0.6px]">Choose your password</h1>
      <p className="mb-4 text-center text-[13px] text-muted">
        {name}{username ? <> · <span className="font-semibold text-ink">{username}</span></> : null}
      </p>
      <Card>
        <form className="flex flex-col gap-3" onSubmit={submit}>
          {required && (
            <p className="rounded-lg bg-cream px-3 py-2 text-[13px]">
              You signed in with a temporary password. Choose your own now. Nobody else will know it.
            </p>
          )}
          <TextField label={required ? "Temporary password" : "Current password"} type="password" required
            autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          <TextField label="New password" type="password" required autoComplete="new-password"
            hint="At least 10 characters."
            error={tooShort ? "That is shorter than 10 characters." : same ? "Choose a new password, not the one you have now." : null}
            value={a} onChange={(e) => setA(e.target.value)} />
          <TextField label="New password again" type="password" required autoComplete="new-password"
            error={mismatch ? "The two do not match." : null}
            value={b} onChange={(e) => setB(e.target.value)} />
          {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
          <Button type="submit" variant="primary" full loading={busy} disabled={!ready}>Save my password</Button>
          <button type="button" onClick={() => void signOut()}
            className="sx-focus rounded text-center text-[12px] text-brand-deep underline">
            Sign out instead
          </button>
        </form>
      </Card>
    </div>
  );
}
