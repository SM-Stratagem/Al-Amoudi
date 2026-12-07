"use client";
import { CloudOff } from "lucide-react";
import { Button, Card, EmptyState } from "@/components/sx";

export default function OfflinePage() {
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <EmptyState
          icon={CloudOff}
          title="You are not connected"
          description="We will show you the figures you last looked at as soon as you are back on. Nothing you were doing has been lost."
          action={<Button variant="primary" onClick={() => location.reload()}>Try again</Button>}
        />
      </Card>
    </div>
  );
}
