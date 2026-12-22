/* §3.1 — branding is read at REQUEST time, so a brand change needs no rebuild. */
export const dynamic = "force-dynamic";

import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastHost } from "@/components/sx/overlays";
import { RegisterSW } from "@/components/dashboard/RegisterSW";
import { getBranding } from "@/lib/sx/brand";

export async function generateMetadata(): Promise<Metadata> {
  const b = await getBranding();
  return {
    title: `${b.productName} — ${b.companyName}`,
    description: "A supply-chain and sales control platform for a spare-parts distributor.",
    manifest: "/manifest.webmanifest",
    applicationName: b.productName,
    appleWebApp: { capable: true, title: b.productName, statusBarStyle: "default" },
    /* app/favicon.ico is picked up on its own; these name the rest so a
       bookmark, a pinned tab and an iOS home screen all get the mark. */
    icons: {
      icon: [
        { url: "/icon.png", type: "image/png", sizes: "512x512" },
      ],
      apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FAF8F4", // allow-hex: the browser chrome colour, which cannot read a CSS variable
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  /* §3.1 — the three --brand values are written onto <html> at REQUEST time
     from the company's branding setting. Every other gold token derives from
     them with color-mix, so changing one re-skins the chrome, the buttons and
     the Recharts SVGs with no rebuild. */
  const b = await getBranding();
  return (
    <html
      lang="en"
      style={{
        ["--brand" as string]: b.brand,
        ["--brand-ink" as string]: b.brandInk,
        ["--brand-deep" as string]: b.brandDeep,
      }}
    >
      <body>
        <a href="#main" className="sx-sr sx-skip">Skip to the main content</a>
        {children}
        <ToastHost />
        <RegisterSW />
      </body>
    </html>
  );
}
