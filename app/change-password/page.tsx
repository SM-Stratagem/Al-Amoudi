/* Choosing your own password. Everybody signed in with a temporary password
   an administrator typed is sent here before anything else (the dashboard
   and console layouts send them, and the server refuses everything but this
   until they have). Anyone signed in can use it too. */
export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { currentSession } from "@/lib/sx/auth";
import { safeNext } from "@/lib/sx/url";
import { ChangePasswordForm } from "./Form";

export const metadata = { title: "Choose your password" };

export default async function ChangePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const me = await currentSession();
  if (!me) redirect("/login?next=/change-password");
  const sp = await searchParams;
  const next = safeNext(typeof sp.next === "string" ? sp.next : null);
  return (
    <main id="main" className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <ChangePasswordForm
        name={me.name}
        username={me.username}
        required={me.mustChangePassword}
        next={next.startsWith("/change-password") ? "/dashboard" : next}
      />
    </main>
  );
}
