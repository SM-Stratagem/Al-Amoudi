/* What everybody but a platform administrator sees while maintenance mode is
   on. Read on each visit, so it lets people back in the moment it goes off. */
export const dynamic = "force-dynamic";

import { DEFAULT_MAINTENANCE_MESSAGE } from "@/server/maintenance-state";
import { maintenanceState } from "./state";
import { MaintenanceView } from "./View";

export const metadata = { title: "Back shortly" };

export default async function MaintenancePage() {
  const m = await maintenanceState();
  return (
    <main id="main" className="flex min-h-dvh items-center justify-center p-4">
      <MaintenanceView on={m.on} message={m.message || DEFAULT_MAINTENANCE_MESSAGE} />
    </main>
  );
}
