import { NextRequest, NextResponse } from "next/server";

// Next.js 16 calls this file "proxy" (it used to be "middleware"). It runs BEFORE every
// matched request and does three jobs:
//   1. request id          : one id per request, copied into logs and the response
//   2. CSRF origin check   : state-changing API calls must come from our own origin
//   3. CSP with a nonce    : only scripts that carry this request's random nonce can run

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function proxy(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const { pathname } = request.nextUrl;
  const appOrigin = new URL(process.env.APP_URL ?? "http://localhost:3000").origin;

  // --- 2. CSRF -------------------------------------------------------------
  // Cookies use SameSite=Lax, which already blocks most cross-site POSTs. This is the second
  // layer: reject any unsafe request whose Origin is not ours. /api/auth/* is skipped because
  // Better Auth runs its own origin check there (trustedOrigins).
  const isApi = pathname.startsWith("/api/");
  const isAuthApi = pathname.startsWith("/api/auth/");
  if (isApi && !isAuthApi && !SAFE_METHODS.has(request.method)) {
    const origin = request.headers.get("origin");
    if (origin !== appOrigin) {
      return NextResponse.json(
        { error: "Cross-origin request blocked", requestId },
        { status: 403, headers: { "x-request-id": requestId } },
      );
    }
  }

  // --- 3. CSP --------------------------------------------------------------
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const isDev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // dev needs inline styles for hot reload; production gets the strict version
    `style-src 'self' ${isDev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");

  // Next reads the nonce from the REQUEST's CSP header and stamps it on its own scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("x-request-id", requestId);
  requestHeaders.set("content-security-policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: [
    // everything except static assets, image optimizer and prefetches
    {
      source: "/((?!_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
