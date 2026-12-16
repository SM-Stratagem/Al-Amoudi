"use client";
/* The first owner of a new, empty site. Open only while nobody can sign in,
   only with the setup token set on the server, and only once (the rules are
   on the server: server/modules/lifecycle.ts). Once the owner is made they
   are signed in and taken to the dashboard. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, Segmented, TextField } from "@/components/sx";
import { errorMessage, sxGet, sxSend } from "@/lib/sx/api";
import { clearSxCache } from "@/lib/sx/hooks";

interface SetupState { open: boolean; needed: boolean; reason: "done" | "no-token" | null; message: string }

export default function SetupPage() {
  const router = useRouter();
  const [state, setState] = React.useState<SetupState | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [form, setForm] = React.useState({ token: "", name: "", username: "", phone: "", email: "", password: "", again: "" });
  /* Whoever holds the setup token usually runs the platform, and needs the
     maintenance console; the owner is invited from Team & access after. */
  const [role, setRole] = React.useState<"developer" | "owner">("developer");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(() => {
    setLoadError(null);
    sxGet<SetupState>("lifecycle/setup").then(setState).catch((e) => setLoadError(errorMessage(e)));
  }, []);
  React.useEffect(load, [load]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const tooShort = form.password.length > 0 && form.password.length < 10;
  const mismatch = form.again.length > 0 && form.password !== form.again;
  const ready = form.token && form.name && form.username && form.password && !tooShort && !mismatch;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setError(null);
    try {
      await sxSend("POST", "lifecycle/setup",
        { token: form.token, name: form.name, username: form.username, phone: form.phone || undefined,
          email: form.email || undefined, password: form.password, role });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      return;
    }
    /* Made. Sign straight in; if that fails for any reason the account is
       still there, so the sign-in page is the honest next step. */
    try {
      await sxSend("POST", "auth/sign-in", { login: form.username, password: form.password });
      clearSxCache();
      router.push("/dashboard");
    } catch {
      router.push("/login");
    }
  };

  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-[24px] font-bold tracking-[-0.6px]">Set up this site</h1>
        <Card>
          {loadError ? (
            <div className="flex flex-col gap-3">
              <p role="alert" className="text-[13px] text-bad-ink">{loadError}</p>
              <Button onClick={load}>Try again</Button>
            </div>
          ) : !state ? (
            <p className="text-[13px] text-muted" role="status">Checking whether setup is open…</p>
          ) : !state.open ? (
            <div className="flex flex-col gap-3 text-[13px]">
              <p>{state.message}</p>
              <Link href="/login" className="sx-focus rounded text-brand-deep underline">Go to sign in</Link>
            </div>
          ) : (
            <form className="flex flex-col gap-3" onSubmit={submit}>
              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-semibold">Who are you?</span>
                <Segmented ariaLabel="Who are you" value={role} onChange={(v) => setRole(v as "developer" | "owner")}
                  options={[{ value: "developer", label: "I run the platform" }, { value: "owner", label: "I own the business" }]} />
                <p className="text-[12px] text-muted">
                  {role === "developer"
                    ? "You get every company and the maintenance console at /admin. Add the owner's sign-in from /admin afterwards."
                    : "You get every company. The maintenance console at /admin needs a platform administrator, which only that role can make."}
                </p>
              </div>
              <TextField label="Setup token" type="password" required autoComplete="off"
                hint="The PF_SETUP_TOKEN value set on the server."
                value={form.token} onChange={set("token")} />
              <TextField label="Your name" required autoComplete="name" maxLength={80}
                value={form.name} onChange={set("name")} />
              <TextField label="Username" required autoComplete="username" autoCapitalize="none" spellCheck={false}
                maxLength={40} hint="What you sign in with. Letters, numbers, dots and dashes, like ahmed.k."
                value={form.username} onChange={set("username")} />
              <TextField label="Phone number" type="tel" autoComplete="tel" inputMode="tel"
                placeholder="+971 50 123 4567" hint="Sign-in codes will be sent here. A number without a country code is taken as a UAE number."
                value={form.phone} onChange={set("phone")} />
              <TextField label="Email address (optional)" type="email" autoComplete="email"
                value={form.email} onChange={set("email")} />
              <TextField label="Password" type="password" required autoComplete="new-password"
                hint="At least 10 characters." error={tooShort ? "That is shorter than 10 characters." : null}
                value={form.password} onChange={set("password")} />
              <TextField label="Password again" type="password" required autoComplete="new-password"
                error={mismatch ? "The two do not match." : null}
                value={form.again} onChange={set("again")} />
              {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
              <Button type="submit" variant="primary" full loading={busy} disabled={!ready}>
                {role === "developer" ? "Make me the administrator" : "Make me the owner"}
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
