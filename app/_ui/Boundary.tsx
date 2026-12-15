"use client";
/* What every error.tsx, not-found.tsx and loading.tsx in the app shows. One
   place, so a failure reads the same wherever it happens. The words are for
   the person, never the error: a server error arrives here with its message
   already removed by Next, and only the digest (its reference in the server
   log and the console's error list) is shown. */
import * as React from "react";
import { FileQuestion, Home } from "lucide-react";
import { Button, Card, EmptyState, ErrorState, Skeleton } from "@/components/sx";

function digestOf(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "digest" in error) {
    const d = (error as { digest?: unknown }).digest;
    return typeof d === "string" && d ? d : null;
  }
  return null;
}

export function ErrorView({ error, retry, home = "/dashboard" }: { error: unknown; retry: () => void; home?: string }) {
  const digest = digestOf(error);
  React.useEffect(() => {
    /* The browser's own console, for whoever is looking. Never the screen. */
    console.error(error);
  }, [error]);
  return (
    <div className="flex min-h-[50dvh] items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <ErrorState
          title="This page did not load"
          message={
            "Something went wrong on our side. Try again in a moment." +
            (digest ? ` If it keeps happening, quote reference ${digest}.` : "")
          }
          onRetry={retry}
        />
        <div className="flex justify-center pb-4">
          <Button variant="ghost" icon={Home} href={home}>Go to the start</Button>
        </div>
      </Card>
    </div>
  );
}

export function NotFoundView({ home = "/dashboard" }: { home?: string }) {
  return (
    <div className="flex min-h-[50dvh] items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <EmptyState
          icon={FileQuestion}
          title="We could not find that page"
          description="The link may be old, or the page may have moved. Start again from the home page."
          action={<Button variant="primary" icon={Home} href={home}>Go to the start</Button>}
        />
      </Card>
    </div>
  );
}

export function LoadingView() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label="Loading">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-4 w-80" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
