"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { LogIn } from "lucide-react";
import { Button, TextField, Card } from "@/components/sx";
import { errorMessage, sxGet, sxSend } from "@/lib/sx/api";
import { clearSxCache } from "@/lib/sx/hooks";
import { safeNext } from "@/lib/sx/url";

const DEMO_ACCOUNTS = [
  ["owner@essaygroup.ae", "Owner — the whole group"],
  ["s.owner1@essaygroup.ae", "Super owner — every figure, no access control"],
  ["s.owner2@essaygroup.ae", "Super owner — every figure, no access control"],
  ["accounts1@essaygroup.ae", "Accounts — the whole group"],
  ["accounts2@essaygroup.ae", "Accounts — Road Stars & Mazaya only"],
  ["ops1@essaygroup.ae", "Operations — the whole group"],
  ["ops2@essaygroup.ae", "Operations — Al Amoudi only"],
  ["hr@essaygroup.ae", "HR — people only, no stock or costs"],
];

export default function LoginPage() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [needsCode, setNeedsCode] = React.useState(false);
  const [mode, setMode] = React.useState<"password" | "otp">("password");
  const [phone, setPhone] = React.useState("");
  const [channel, setChannel] = React.useState<"sms" | "whatsapp">("sms");
  const [sent, setSent] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [brand, setBrand] = React.useState<
    { companyName: string; productName: string; demo: boolean; demoPassword: string | null;
      logoUrl: string | null } | null>(null);
  const demoPassword = brand?.demoPassword ?? null;

  React.useEffect(() => {
    void sxGet<{ companyName: string; productName: string; demo: boolean; demoPassword: string | null;
                 logoUrl: string | null }>("branding")
      .then(setBrand).catch(() => {});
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

  const sendCode = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "auth/otp/send", { phone, channel });
      setSent(true); setNote(out.message);
    } catch (err) { setError(errorMessage(err)); }
    setBusy(false);
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await sxSend("POST", "auth/otp/verify", { phone, code });
      clearSxCache();
      router.push(next);
    } catch (err) { setError(errorMessage(err)); setBusy(false); }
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
          {mode === "password" ? (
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
            <button type="button" onClick={() => { setMode("otp"); setError(null); setCode(""); }}
              className="sx-focus rounded text-center text-[12px] text-brand-deep underline">
              Sign in with a code sent to my phone
            </button>
            <Link href="/forgot-password" className="sx-focus rounded text-center text-[12px] text-brand-deep underline">
              Forgot your password?
            </Link>
          </form>
          ) : (
          <form onSubmit={submitCode} className="flex flex-col gap-3">
            <TextField label="Mobile number" type="tel" autoComplete="tel" required placeholder="+971 50 123 4567"
              value={phone} onChange={(e) => { setPhone(e.target.value); setSent(false); }} />
            <div role="group" aria-label="Where to send the code" className="grid grid-cols-2 gap-2">
              {(["sms", "whatsapp"] as const).map((c) => (
                <Button key={c} type="button" variant={channel === c ? "primary" : "secondary"}
                  aria-pressed={channel === c} onClick={() => setChannel(c)}>
                  {c === "sms" ? "Text message" : "WhatsApp"}
                </Button>
              ))}
            </div>
            <Button type="button" variant="secondary" full loading={busy && !sent} disabled={!phone} onClick={sendCode}>
              {sent ? "Send a new code" : "Send me a code"}
            </Button>
            {note && <p className="text-[12px] text-muted">{note}</p>}
            {sent && (
              <TextField label="Six-digit code" inputMode="numeric" autoComplete="one-time-code" required
                value={code} onChange={(e) => setCode(e.target.value)} />
            )}
            {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
            {sent && <Button type="submit" variant="primary" full loading={busy}>Sign in</Button>}
            <button type="button" onClick={() => { setMode("password"); setError(null); setCode(""); }}
              className="sx-focus rounded text-center text-[12px] text-brand-deep underline">
              Use my email and password instead
            </button>
          </form>
          )}
        </Card>

        {brand?.demo && (
          <Card className="mt-4" title="Demo sign-in" subtitle="These shortcuts exist only in the demo.">
            {demoPassword ? (
              <p className="mb-2 text-[12px] text-muted">
                The shared demo password is <span className="sx-tabular font-semibold text-ink">{demoPassword}</span>.
              </p>
            ) : (
              <p className="mb-2 text-[12px] text-muted">
                The launcher printed the shared demo password when it started.
              </p>
            )}
            <ul className="flex flex-col gap-1">
              {DEMO_ACCOUNTS.map(([addr, label]) => (
                <li key={addr}>
                  <button
                    type="button"
                    onClick={() => { setEmail(addr); if (demoPassword) setPassword(demoPassword); }}
                    className="sx-focus flex min-h-[40px] w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-[12px] hover:bg-cream"
                  >
                    <span className="font-medium">{label}</span>
                    <span className="truncate text-muted">{addr.split("@")[0]}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}
