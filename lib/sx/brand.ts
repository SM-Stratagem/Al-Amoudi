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
  markUrl: string | null;
  demo: boolean;
  currency: string;
}

/* allow-hex: these three are the SOURCE of the brand tokens. They are written
   onto <html> at request time, and are needed before the database can be read
   (first boot, or a database that is still starting up). Everything else in
   the product derives from them. */
const FALLBACK: Branding = {
  companyName: "Al Amoudi Auto Spare Parts LLC",
  productName: "Al Amoudi Control Center",
  brand: "#076633",       // allow-hex: the brand token's own default (Al Amoudi green, off the logo)
  brandInk: "#FFED00",    // allow-hex: the brand token's own default (Al Amoudi green, off the logo)
  brandDeep: "#005C2C",   // allow-hex: the brand token's own default (Al Amoudi green, off the logo)
  logoUrl: "/logo.png",
  markUrl: "/logo-mark.png",
  demo: false,
  currency: "AED",
};

const HEX = /^#[0-9A-Fa-f]{6}$/;

export async function getBranding(): Promise<Branding> {
  try {
    const ctx = await getCtx();
    /* Server components do not go through the gateway, so they drop the
       settings cache themselves. Same reason: a brand or name saved on one
       instance must show on the next render from any of them. */
    ctx.store.invalidateSettings();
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
      markUrl: cfg["branding.markUrl"] || null,
      demo: name.trim().toUpperCase().startsWith("DEMO"),
      currency: cfg["general.currency"] ?? FALLBACK.currency,
    };
  } catch {
    /* the database may not exist yet on a first boot; the chrome still renders */
    return FALLBACK;
  }
}
