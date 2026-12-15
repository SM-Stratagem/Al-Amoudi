import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["node:sqlite"],
  /* Al Amoudi's own files travel with the server, which loads them into an
     empty database on first start (server/preload.ts). */
  outputFileTracingIncludes: {
    "/api/**": ["./seed/amoudi/**/*"],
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
        ],
      },
    ];
  },
};

export default config;
