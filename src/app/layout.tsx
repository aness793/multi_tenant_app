import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Multi-tenant starter" };

// Every page is rendered per request, because the CSP nonce (src/proxy.ts) changes on every request.
// A statically pre-rendered page would carry a stale nonce and the browser would block its scripts.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <main>{children}</main>
      </body>
    </html>
  );
}
