/* The front door. Signed in, you land on Today; signed out, you sign in.
   It used to send everybody to /dashboard, so a visitor who had never signed
   in got the whole shell and a panel telling them they had no access. */
export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { currentSession } from "@/lib/sx/auth";

export default async function Home() {
  const me = await currentSession();
  redirect(me ? "/dashboard" : "/login");
}
