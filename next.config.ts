import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone", // small self-contained build for Docker
  poweredByHeader: false, // do not advertise "X-Powered-By: Next.js"
  serverExternalPackages: ["pg", "pino", "ioredis"],
  async headers() {
    // CSP is set per request in src/proxy.ts (it needs a nonce). Static headers live here.
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "X-Frame-Options", value: "DENY" },
          // HSTS is added by the reverse proxy (Caddy) because it must only be sent over HTTPS.
        ],
      },
    ];
  },
};

export default config;
