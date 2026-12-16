"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { LogIn } from "lucide-react";
import { Button, TextField, Card } from "@/components/sx";
import { errorMessage, sxGet, sxSend } from "@/lib/sx/api";
import { clearSxCache } from "@/lib/sx/hooks";
import { safeNext } from "@/lib/sx/url";

export default function LoginPage() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [needsCode, setNeedsCode] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [brand, setBrand] = React.useState<
    { companyName: string; productName: string; logoUrl: string | null } | null>(null);
  /* On a database nobody can sign in to yet, point at the one-time setup. */
  const [setupNeeded, setSetupNeeded] = React.useState(false);

  React.useEffect(() => {
    void sxGet<{ companyName: string; productName: string; logoUrl: string | null }>("branding")
      .then(setBrand).catch(() => {});
    void sxGet<{ needed: boolean }>("lifecycle/setup")
      .then((s) => setSetupNeeded(Boolean(s?.needed))).catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ needsCode?: boolean }>("POST", "auth/sign-in", { email, password, code: code || undefined });
      if (out?.needsCode) { setNeedsCode(true); setBusy(false); return; }
      clearSxCache();
      router.push(next);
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
            <TextField label="Email address" type="email" autoComplete="username" required
              value={email} onChange={(e) => setEmail(e.target.value)} />
            <TextField label="Password" type="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} />
            {needsCode && (
              <TextField label="Six-digit code" inputMode="numeric" autoComplete="one-time-code"
                hint="From your authenticator app, or a recovery code."
                value={code} onChange={(e) => setCode(e.target.value)} />
            )}
            {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
            <Button type="submit" variant="primary" full loading={busy}>Sign in</Button>
            <Link href="/forgot-password" className="sx-focus rounded text-center text-[12px] text-brand-deep underline">
              Forgot your password?
            </Link>
          </form>
        </Card>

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
