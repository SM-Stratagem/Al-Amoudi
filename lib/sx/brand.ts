import "server-only";
/** Read on every request so a brand change needs no rebuild (§3.1). */
import { getCtx } from "@/server/ctx";

export interface Branding {
  companyName: string;
  productName: string;
  brand: string;
  brandInk: string;
  brandDeep: string;
  logoUrl: string | null;
  demo: boolean;
  currency: string;
}

/* allow-hex: these three are the SOURCE of the brand tokens. They are written
   onto <html> at request time, and are needed before the database can be read
   (first boot, or a database that is still starting up). Everything else in
   the product derives from them. */
const FALLBACK: Branding = {
  companyName: "PartsControl",
  productName: "PartsControl",
  brand: "#B79B65",       // allow-hex: the brand token's own default
  brandInk: "#1C1A16",    // allow-hex: the brand token's own default
  brandDeep: "#7A6230",   // allow-hex: the brand token's own default
  logoUrl: null,
  demo: false,
  currency: "SAR",
};

const HEX = /^#[0-9A-Fa-f]{6}$/;

export async function getBranding(): Promise<Branding> {
  try {
    const ctx = await getCtx();
    const cfg = await ctx.store.settings();
    const name = cfg["branding.companyName"] ?? FALLBACK.companyName;
    const safe = (v: string | undefined, fb: string) => (v && HEX.test(v) ? v : fb);
    return {
      companyName: name,
      productName: cfg["branding.productName"] ?? FALLBACK.productName,
      brand: safe(cfg["branding.brand"], FALLBACK.brand),
      brandInk: safe(cfg["branding.brandInk"], FALLBACK.brandInk),
      brandDeep: safe(cfg["branding.brandDeep"], FALLBACK.brandDeep),
      logoUrl: cfg["branding.logoUrl"] || null,
      demo: name.trim().toUpperCase().startsWith("DEMO"),
      currency: cfg["general.currency"] ?? FALLBACK.currency,
    };
  } catch {
    /* the database may not exist yet on a first boot; the chrome still renders */
    return FALLBACK;
  }
}
