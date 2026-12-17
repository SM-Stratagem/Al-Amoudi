/* Who is making this request, for server components and the gateway route.
   One definition, so a page and the API can never disagree about whether
   somebody is signed in. */
import "server-only";
import { cookies } from "next/headers";
import { getCtx } from "@/server/ctx";
import { sessionFromToken } from "@/server/session";
import type { SessionUser } from "@/server/types";

export const SESSION_COOKIE = "pf_session";

/** The signed-in person, or null. */
export async function currentSession(): Promise<SessionUser | null> {
  const ctx = await getCtx();
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value ?? null;
  /* A signed-out visitor is signed out. There is no guest or demo sign-in. */
  return sessionFromToken(ctx, token);
}
