"use client";
/* The card itself. A client component because the kit's EmptyState takes an
   icon component, which a server page cannot hand across. */
import { Wrench } from "lucide-react";
import { Button, Card, EmptyState } from "@/components/sx";

export function MaintenanceView({ on, message }: { on: boolean; message: string }) {
  return (
    <Card className="w-full max-w-md">
      {on ? (
        <EmptyState
          icon={Wrench}
          title="We are working on the system"
          description={message}
          action={<Button href="/maintenance">Check again</Button>}
        />
      ) : (
        <EmptyState
          icon={Wrench}
          title="We are back"
          description="The work is finished. Everything is working again."
          action={<Button variant="primary" href="/dashboard">Go to the dashboard</Button>}
        />
      )}
    </Card>
  );
}
