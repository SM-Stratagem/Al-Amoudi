"use client";
/** Small helpers every page shares, so no page re-types the same recipe. */
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";

/** §3.5 — ALL filters live in the URL, so refresh, back and shared links work. */
export function useParam(name: string, fallback = "") {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const value = sp.get(name) ?? fallback;
  const set = React.useCallback((next: string) => {
    const params = new URLSearchParams(sp.toString());
    if (next && next !== fallback) params.set(name, next); else params.delete(name);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [sp, router, pathname, name, fallback]);
  return [value, set] as const;
}

export function useParams(names: string[]) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const values = Object.fromEntries(names.map((n) => [n, sp.get(n) ?? ""])) as Record<string, string>;
  const set = React.useCallback((patch: Record<string, string>) => {
    const params = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) params.set(k, v); else params.delete(k);
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [sp, router, pathname]);
  const clear = React.useCallback(() => {
    router.replace(pathname, { scroll: false });
  }, [router, pathname]);
  const any = names.some((n) => sp.get(n));
  return { values, set, clear, any };
}

export function usePageHref() {
  return usePathname();
}
