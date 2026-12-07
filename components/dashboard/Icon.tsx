"use client";
import * as React from "react";
import * as icons from "lucide-react";

/** Nav entries name their icon as a string, so the menu stays data. */
export function Icon({ name, size = 17, strokeWidth = 1.8, className }:
  { name: string; size?: number; strokeWidth?: number; className?: string }) {
  const map = icons as unknown as Record<string, React.ElementType>;
  const C = map[name] ?? icons.Circle;
  return <C size={size} strokeWidth={strokeWidth} className={className} aria-hidden="true" />;
}
