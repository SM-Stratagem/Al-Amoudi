"use client";
/* A dashboard page failed. The menu and top bar stay, so the person can go
   somewhere else while this one recovers. */
import { ErrorView } from "../_ui/Boundary";

export default function DashboardError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorView error={error} retry={retry} />;
}
