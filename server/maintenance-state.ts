/** The maintenance switch, stored as one settings row ("platform.maintenance")
 *  that /admin → Maintenance writes. Read by the gateway (writes wait), the
 *  dashboard layout (pages show /maintenance) and the maintenance page. */
export interface MaintenanceState { on: boolean; message: string | null; at: number | null; by: string | null }

export const MAINTENANCE_KEY = "platform.maintenance";

const OFF: MaintenanceState = { on: false, message: null, at: null, by: null };

export function readMaintenance(settings: Record<string, string | null | undefined>): MaintenanceState {
  const raw = settings[MAINTENANCE_KEY];
  if (!raw) return OFF;
  try {
    const v = JSON.parse(raw) as Partial<MaintenanceState>;
    return {
      on: v.on === true,
      message: typeof v.message === "string" ? v.message : null,
      at: typeof v.at === "number" ? v.at : null,
      by: typeof v.by === "string" ? v.by : null,
    };
  } catch { return OFF; }
}

export const DEFAULT_MAINTENANCE_MESSAGE =
  "We are working on the system. Changes are paused for a few minutes. Please come back shortly.";
