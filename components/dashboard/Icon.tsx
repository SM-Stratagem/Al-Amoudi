"use client";
import * as React from "react";
import {
  Activity, BadgeCheck, Boxes, ChartColumn, Circle, CircleCheckBig, CircleUser, ClipboardList, Clock, Cog,
  Database, Factory, GraduationCap, Inbox, KeyRound, LayoutDashboard, Lock, Mail, MapPin, Settings, Ship, TrendingDown, Trophy,
  UserCog, Users,
} from "lucide-react";

/* Named imports only: `import * as icons` shipped all ~1,600 lucide icons
   (~880 KB) to every dashboard page. A nav entry whose icon is not listed
   here gets a circle; lib/sx/nav.test.ts fails if that happens. */
const ICONS: Record<string, React.ElementType> = {
  Activity, BadgeCheck, Boxes, ChartColumn, CircleCheckBig, CircleUser, ClipboardList, Clock, Cog,
  Database, Factory, GraduationCap, Inbox, KeyRound, LayoutDashboard, Lock, Mail, MapPin, Settings, Ship, TrendingDown, Trophy,
  UserCog, Users,
};

/** Nav entries name their icon as a string, so the menu stays data. */
export function Icon({ name, size = 17, strokeWidth = 1.8, className }:
  { name: string; size?: number; strokeWidth?: number; className?: string }) {
  const C = ICONS[name] ?? Circle;
  return <C size={size} strokeWidth={strokeWidth} className={className} aria-hidden="true" />;
}
