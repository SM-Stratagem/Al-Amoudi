"use client";
/** Who am I, what may I see. One read, shared by every page. */
import { useSx } from "./hooks";
import type { Permission } from "./constants";

export interface Scope {
  companies?: string[] | null;
  regions: string[] | null;      // null = everything
  locations: string[] | null;
  customers: string[] | null;
}

export interface Me {
  id: number;
  name: string;
  /** Optional: most staff sign in by username and have none. */
  email: string | null;
  username: string | null;
  /** E.164, like +971501234567. */
  phone: string | null;
  /** A temporary password from an administrator, not yet replaced. */
  mustChangePassword?: boolean;
  role: string;
  roleLabel: string;
  permissions: Permission[];
  scope: Scope;
  scoped: boolean;
  scopeLabel: string;
  company: { name: string; productName: string; currency: string; demo: boolean };
  brand: { brand: string; brandInk: string; brandDeep: string };
  twoFactorRequired: boolean;
  twoFactorEnabled: boolean;
  aiConfigured: boolean;
  /** Linked to an employee record, so "My workplace" has a check-in and a leave balance behind it. */
  employeeLinked?: boolean;
  /** Features switched off in /admin → Features (lib/domain/features.ts). */
  featuresOff?: string[];
}

export interface Access {
  me: Me | undefined;
  loading: boolean;
  can: (perm: Permission | Permission[]) => boolean;
  canAny: (perms: Permission[]) => boolean;
  scoped: boolean;
  scopeLabel: string;
  currency: string;
  demo: boolean;
}

export function useAccess(): Access {
  const { data: me, error } = useSx<Me>("me");
  /* Still loading until there is an answer, either way. The fetch's own
     flag is false before the first request goes out and between a dropped
     request and its retry, and every page read that gap as "You don't have
     access to this page". */
  const loading = me === undefined && !error;
  const set = new Set(me?.permissions ?? []);
  const can = (perm: Permission | Permission[]) =>
    Array.isArray(perm) ? perm.every((p) => set.has(p)) : set.has(perm);
  const canAny = (perms: Permission[]) => perms.some((p) => set.has(p));
  return {
    me,
    loading,
    can,
    canAny,
    scoped: me?.scoped ?? false,
    scopeLabel: me?.scopeLabel ?? "Everything",
    currency: me?.company.currency ?? "AED",
    demo: me?.company.demo ?? false,
  };
}
