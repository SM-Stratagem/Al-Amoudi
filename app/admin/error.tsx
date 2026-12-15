"use client";
import { ErrorView } from "../_ui/Boundary";

export default function ConsoleError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorView error={error} retry={retry} home="/admin" />;
}
