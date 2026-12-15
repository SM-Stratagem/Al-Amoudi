import "server-only";
/* The maintenance switch, read fresh for a page. Straight from its row, not
   through the settings cache: a switch flipped on another instance must reach
   this one on the very next page load. */
import { getCtx } from "@/server/ctx";
import { MAINTENANCE_KEY, readMaintenance, type MaintenanceState } from "@/server/maintenance-state";
import type { SessionUser } from "@/server/types";
import { redirect } from "next/navigation";

export async function maintenanceState(): Promise<MaintenanceState> {
  const ctx = await getCtx();
  const row = await ctx.store.one<{ value: string | null }>("SELECT value FROM settings WHERE key = ?", [MAINTENANCE_KEY]);
  return readMaintenance({ [MAINTENANCE_KEY]: row?.value ?? null });
}

/** For a page layout: everyone but a platform administrator is sent to
 *  /maintenance while the switch is on. The administrator carries on, so
 *  the person doing the work can see what they are working on. */
export async function maintenanceGate(me: SessionUser): Promise<void> {
  if (me.permissions.includes("platform.admin")) return;
  if ((await maintenanceState()).on) redirect("/maintenance");
}
