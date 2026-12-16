"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { LogIn } from "lucide-react";
import { Button, TextField, Card } from "@/components/sx";
import { errorMessage, sxGet, sxSend } from "@/lib/sx/api";
import { clearSxCache } from "@/lib/sx/hooks";
import { safeNext } from "@/lib/sx/url";

interface DemoSignIns { password: string | null; accounts: Array<{ login: string; label: string }> }

export default function LoginPage() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const [login, setLogin] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [needsCode, setNeedsCode] = React.useState(false);
  /* What the server said about the code: where it was sent, or that it is
     the authenticator app's. */
  const [codeHint, setCodeHint] = React.useState("From your authenticator app, or a recovery code.");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [brand, setBrand] = React.useState<
    { companyName: string; productName: string; logoUrl: string | null } | null>(null);
  /* On a database nobody can sign in to yet, point at the one-time setup. */
  const [setupNeeded, setSetupNeeded] = React.useState(false);
  /* The demo shortcuts, while the server has them switched on (GET auth/demo). */
  const [demo, setDemo] = React.useState<DemoSignIns | null>(null);

  React.useEffect(() => {
    void sxGet<{ companyName: string; productName: string; logoUrl: string | null }>("branding")
      .then(setBrand).catch(() => {});
    void sxGet<{ needed: boolean }>("lifecycle/setup")
      .then((s) => setSetupNeeded(Boolean(s?.needed))).catch(() => {});
    void sxGet<DemoSignIns>("auth/demo").then(setDemo).catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ needsCode?: boolean; message?: string; mustChangePassword?: boolean }>(
        "POST", "auth/sign-in", { login, password, code: code || undefined });
      if (out?.needsCode) {
        setNeedsCode(true);
        if (out.message) setCodeHint(out.message);
        setBusy(false);
        return;
      }
      clearSxCache();
      /* A temporary password from an administrator: their own comes first. */
      router.push(out?.mustChangePassword ? `/change-password?next=${encodeURIComponent(next)}` : next);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-5 text-center">
          {brand?.logoUrl ? (
            /* The company's own lockup, at the size it was drawn to be read. */
            <img src={brand.logoUrl} alt={brand.companyName}
                 className="mx-auto mb-4 h-auto w-[228px] max-w-full rounded-xl" />
          ) : (
            <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-brand text-on-brand">
              <LogIn size={22} strokeWidth={1.9} aria-hidden="true" />
            </span>
          )}
          <h1 className="text-[24px] font-bold tracking-[-0.6px]">{brand?.productName ?? "Al Amoudi Control Center"}</h1>
          <p className="mt-1 text-[13px] text-muted">{brand?.companyName ?? ""}</p>
        </div>

        <Card>
          <form onSubmit={submit} className="flex flex-col gap-3">
            <TextField label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} required
              placeholder="Username or phone number"
              value={login} onChange={(e) => setLogin(e.target.value)} />
            <TextField label="Password" type="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} />
            {needsCode && (
              <TextField label="Code" inputMode="numeric" autoComplete="one-time-code"
                hint={codeHint}
                value={code} onChange={(e) => setCode(e.target.value)} />
            )}
            {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
            <Button type="submit" variant="primary" full loading={busy}>Sign in</Button>
            <Link href="/forgot-password" className="sx-focus rounded text-center text-[12px] text-brand-deep underline">
              Forgot your password?
            </Link>
          </form>
        </Card>

        {demo && demo.accounts.length > 0 && (
          <Card className="mt-4" title="Demo sign-in" subtitle="These shortcuts are here while the site is being tested.">
            {demo.password && (
              <p className="mb-2 text-[12px] text-muted">
                The shared demo password is <span className="sx-tabular font-semibold text-ink">{demo.password}</span>.
              </p>
            )}
            <ul className="flex flex-col gap-1">
              {demo.accounts.map((a) => (
                <li key={a.login}>
                  <button
                    type="button"
                    onClick={() => { setLogin(a.login); if (demo.password) setPassword(demo.password); }}
                    className="sx-focus flex min-h-[40px] w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-[12px] hover:bg-cream"
                  >
                    <span className="font-medium">{a.label}</span>
                    <span className="truncate text-muted">{a.login}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {setupNeeded && (
          <Card className="mt-4" title="Nobody has an account yet"
            subtitle="This site is new. Whoever runs it makes the first sign-in.">
            <Link href="/setup" className="sx-focus rounded text-[13px] font-semibold text-brand-deep underline">
              Set up the first sign-in
            </Link>
          </Card>
        )}
      </div>
    </div>
  );
}
