"use client";
/* A page outside the dashboard failed, or the dashboard's own layout did
   (it reads the session, so this is where a database outage lands). */
import { ErrorView } from "./_ui/Boundary";

export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorView error={error} retry={retry} home="/" />;
}
