import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";

/* The Content Security Policy the app actually runs under, checked page by
   page in a browser (sign-in, Today, the console, a chart page). What each
   line allows, and why:
     script-src 'unsafe-inline'   Next writes its page data as inline
                                  scripts; without a per-request nonce (which
                                  would make every page dynamic) they need it.
                                  'unsafe-eval' only in development, where
                                  React's refresh uses eval.
     style-src 'unsafe-inline'    the brand colours are written onto <html>
                                  per request, and Recharts styles inline.
     img-src https: data: blob:   a company logo may be a URL set in
                                  Branding; charts export as data/blob URLs.
     connect-src 'self'           every read and write goes to /api on this
                                  host; ws: in development for hot reload.
   The rest is the hardening the audit asked for: no plugins, no framing, no
   <base> hijack, forms post only here. */
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws: wss:" : ""}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(dev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["node:sqlite"],
  /* Al Amoudi's own files travel with the server, which loads them into an
     empty database on first start (server/preload.ts). */
  outputFileTracingIncludes: {
    "/api/**": ["./seed/amoudi/**/*"],
  },
  /* The buying scorecard is a view of the one customer list now. */
  async redirects() {
    return [{ source: "/dashboard/customers", destination: "/dashboard/accounts?view=buying", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          /* Location stays with this site only: "My workplace" asks for it
             to place a check-in at the shop when the Wi-Fi cannot. */
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
          { key: "Content-Security-Policy", value: CSP },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          /* Vercel sets HSTS on its own domains; the custom domain needs it
             said. Not in development, where it would pin localhost to https. */
          ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
        ],
      },
      /* The service worker script itself must never be served stale, or a
         fix to it (like no longer caching data) reaches nobody. */
      {
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
      },
    ];
  },
};

export default config;
