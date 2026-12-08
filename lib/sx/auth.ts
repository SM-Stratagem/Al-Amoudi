/* Who is making this request, for server components and the gateway route.
   One definition, so a page and the API can never disagree about whether
   somebody is signed in. */
import "server-only";
import { cookies } from "next/headers";
import { getCtx } from "@/server/ctx";
import { sessionFromToken, userToSession } from "@/server/session";
import type { SessionUser } from "@/server/types";

export const SESSION_COOKIE = "pf_session";

/** The signed-in person, or null. */
export async function currentSession(): Promise<SessionUser | null> {
  const ctx = await getCtx();
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value ?? null;
  const fromToken = await sessionFromToken(ctx, token);
  if (fromToken) return fromToken;

  /* Demo mode only: a signed-out visitor may look around as the demo viewer,
     never as an admin, and the banner says the data is made up. Off unless
     PF_DEMO_OPEN=1, so the deployed site asks people to sign in. */
  if (process.env.PF_DEMO_OPEN === "1") {
    const row = await ctx.store.one<{
      id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number;
    }>("SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?",
      ["viewer@demo.alamoudi.ae"]);
    if (row) return userToSession(ctx, row);
  }
  return null;
}
