import "server-only";
/** Read on every request so a brand change needs no rebuild (§3.1). */
import { cookies } from "next/headers";
import { getCtx } from "@/server/ctx";
import { GROUP_CODE } from "@/server/util";
import { COMPANY_COOKIE } from "./api";

export interface Branding {
  companyName: string;
  productName: string;
  brand: string;
  brandInk: string;
  brandDeep: string;
  logoUrl: string | null;
  markUrl: string | null;
  companyCode: string;
  companyShortName: string;
  isGroup: boolean;
  demo: boolean;
  currency: string;
}

/* allow-hex: these three are the SOURCE of the brand tokens. They are written
   onto <html> at request time, and are needed before the database can be read
   (first boot, or a database that is still starting up). Everything else in
   the product derives from them. */
const FALLBACK: Branding = {
  companyName: "ESSAY Group (Retail Division)",
  productName: "ESSAY Control Center",
  brand: "#DA3B36",       // allow-hex: the group's own red, off the ESSAY wordmark
  brandInk: "#FFFFFF",    // allow-hex: white reads on the group red
  brandDeep: "#A8241F",   // allow-hex: the same red, darkened for text on white
  logoUrl: "/brands/essay.png",
  markUrl: "/brands/essay-mark.png",
  companyCode: GROUP_CODE,
  companyShortName: "ESSAY Group",
  isGroup: true,
  demo: false,
  currency: "AED",
};

const HEX = /^#[0-9A-Fa-f]{6}$/;

export async function getBranding(): Promise<Branding> {
  try {
    const ctx = await getCtx();
    /* Which company the reader is looking at, from the cookie the switcher
       sets. The brand is written onto <html> before any client code runs,
       so it has to be known here rather than fetched. */
    const jar = await cookies();
    const picked = jar.get(COMPANY_COOKIE)?.value ?? "";
    /* Server components do not go through the gateway, so they drop the
       settings cache themselves. Same reason: a brand or name saved on one
       instance must show on the next render from any of them. */
    ctx.store.invalidateSettings();
    const cfg = await ctx.store.settings();

    /* A company's own colours win over the group's defaults. */
    const company = await ctx.store.one<{
      code: string; name: string; short_name: string | null;
      brand: string | null; brand_ink: string | null; brand_deep: string | null;
      logo_url: string | null; mark_url: string | null; currency: string | null; kind: string;
    }>("SELECT code, name, short_name, brand, brand_ink, brand_deep, logo_url, mark_url, currency, kind FROM companies WHERE code = ? AND active = 1",
      [picked || GROUP_CODE]).catch(() => undefined);
    const name = company?.name ?? cfg["branding.companyName"] ?? FALLBACK.companyName;
    const safe = (v: string | undefined, fb: string) => (v && HEX.test(v) ? v : fb);
    return {
      companyName: name,
      productName: cfg["branding.productName"] ?? FALLBACK.productName,
      brand: safe(company?.brand ?? cfg["branding.brand"], FALLBACK.brand),
      brandInk: safe(company?.brand_ink ?? cfg["branding.brandInk"], FALLBACK.brandInk),
      brandDeep: safe(company?.brand_deep ?? cfg["branding.brandDeep"], FALLBACK.brandDeep),
      logoUrl: company?.logo_url ?? cfg["branding.logoUrl"] ?? null,
      markUrl: company?.mark_url ?? cfg["branding.markUrl"] ?? null,
      companyCode: company?.code ?? GROUP_CODE,
      companyShortName: company?.short_name ?? company?.name ?? FALLBACK.companyName,
      isGroup: (company?.kind ?? "group") === "group",
      demo: name.trim().toUpperCase().startsWith("DEMO"),
      currency: company?.currency ?? cfg["general.currency"] ?? FALLBACK.currency,
    };
  } catch {
    /* the database may not exist yet on a first boot; the chrome still renders */
    return FALLBACK;
  }
}
