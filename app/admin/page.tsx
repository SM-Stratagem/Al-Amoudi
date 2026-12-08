/* A short way in for whoever runs this. /admin is easier to remember and to
   type on a phone than /dashboard/admin, and the Admin section of the menu
   is collapsed by default, so the administration pages are the hardest ones
   to reach from a cold start.

   It is an entry point, not a second admin surface: everything it leads to
   already exists, and the same permissions still apply on the server. */
export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { currentSession } from "@/lib/sx/auth";

export default async function Admin() {
  const me = await currentSession();
  if (!me) redirect("/login?next=/admin");
  /* System status is the page you want first when something looks wrong:
     jobs, errors, uploads and connectors on one screen. Without audit.view
     there is nothing admin to show, so go where they can actually work. */
  redirect(me.permissions.includes("audit.view") ? "/dashboard/admin" : "/dashboard");
}
