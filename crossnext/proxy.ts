import { NextRequest, NextResponse } from "next/server";
import createMiddleware from "next-intl/middleware";
import { allSessionCookieNames } from "@/lib/authCookies";
import {
  getValidatedSessionToken,
  SessionValidationUnavailableError,
  sessionUnavailableResponse,
} from "@/lib/authSession";
import { env } from "@/lib/env";
import { isScanwordist } from "@/lib/roles";

const locales = ["ru", "en", "uk"] as const;
const defaultLocale = "ru" as const;
const NEXT_ROUTER_STATE_TREE_HEADER = "next-router-state-tree";

const intl = createMiddleware({
  locales: Array.from(locales),
  defaultLocale,
});

function createNonce(): string {
  return btoa(crypto.randomUUID());
}

function buildCsp(nonce: string, reportUri: string | null): string {
  const isDev = process.env.NODE_ENV !== "production";
  const connectSrc = isDev ? "connect-src 'self' https: http:" : "connect-src 'self' https:";
  const scriptSrc = [`script-src 'self' 'nonce-${nonce}'`, isDev ? "'unsafe-eval'" : ""].filter(Boolean).join(" ");
  const styleSrc = ["style-src 'self' 'unsafe-inline'", isDev ? "https://fonts.googleapis.com" : ""]
    .filter(Boolean)
    .join(" ");
  const styleSrcElem = ["style-src-elem 'self' 'unsafe-inline'", isDev ? "https://fonts.googleapis.com" : ""]
    .filter(Boolean)
    .join(" ");
  const fontSrc = ["font-src 'self' data:", isDev ? "https://fonts.gstatic.com" : ""].filter(Boolean).join(" ");
  const reportDirectives = reportUri ? [`report-uri ${reportUri}`, "report-to csp-endpoint"] : [];
  return [
    "default-src 'self'",
    scriptSrc,
    styleSrc,
    styleSrcElem,
    "img-src 'self' data: blob:",
    fontSrc,
    connectSrc,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    ...reportDirectives,
  ].join("; ");
}

export async function proxy(req: NextRequest) {
  const nonce = createNonce();
  const requestHeaders = new Headers(req.headers);
  // Avoid forwarding client router state through middleware header overrides:
  // malformed values can crash App Router parsing on the server.
  requestHeaders.delete(NEXT_ROUTER_STATE_TREE_HEADER);
  requestHeaders.set("x-csp-nonce", nonce);
  const reportEndpoint = `${req.nextUrl.origin}/api/security/csp-report`;
  const reportUri = env.CSP_REPORT_ENABLED ? reportEndpoint : null;
  const csp = buildCsp(nonce, reportUri);
  const shouldUseReportOnly = env.CSP_REPORT_ONLY;
  requestHeaders.delete("Content-Security-Policy");
  requestHeaders.delete("Content-Security-Policy-Report-Only");
  requestHeaders.set(shouldUseReportOnly ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy", csp);

  const { pathname } = req.nextUrl;
  const segments = pathname.split("/").filter(Boolean);
  const maybeLocale = segments[0];
  const hasLocale = locales.includes(maybeLocale as unknown as (typeof locales)[number]);
  if (hasLocale) requestHeaders.set("X-NEXT-INTL-LOCALE", maybeLocale);
  const restPath = hasLocale ? `/${segments.slice(1).join("/")}` : pathname;

  const isAuthRoute = restPath === "/auth" || restPath.startsWith("/auth/");

  const buildRedirect = () => {
    const currentLocale = hasLocale ? (maybeLocale as typeof defaultLocale) : defaultLocale;
    const url = new URL(`/${currentLocale}/auth/sign-in`, env.NEXTAUTH_URL);
    url.searchParams.set("callbackUrl", pathname + req.nextUrl.search);
    const res = NextResponse.redirect(url);
    for (const { name } of req.cookies.getAll()) {
      if (allSessionCookieNames.some((base) => name === base || name.startsWith(`${base}.`))) {
        res.cookies.set(name, "", { httpOnly: true, maxAge: 0, path: "/", secure: name.startsWith("__Secure-") });
      }
    }
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  };

  if (!isAuthRoute) {
    try {
      const session = await getValidatedSessionToken(req);
      if (!session) return buildRedirect();
      const section = segments[hasLocale ? 1 : 0];
      if (isScanwordist(session.role) && ["admin", "pending", "template-generator"].includes(section)) {
        const locale = hasLocale ? maybeLocale : defaultLocale;
        const res = NextResponse.redirect(new URL(`/${locale}/scanwords`, env.NEXTAUTH_URL));
        res.headers.set("Cache-Control", "private, no-store");
        return res;
      }
    } catch (error) {
      if (error instanceof SessionValidationUnavailableError) return sessionUnavailableResponse();
      throw error;
    }
  }

  const res = hasLocale
    ? NextResponse.next({ request: { headers: requestHeaders } })
    : (intl(new NextRequest(req, { headers: requestHeaders })) ??
      NextResponse.next({ request: { headers: requestHeaders } }));
  if (shouldUseReportOnly) {
    res.headers.set("Content-Security-Policy-Report-Only", csp);
  } else {
    res.headers.set("Content-Security-Policy", csp);
  }
  if (env.CSP_REPORT_ENABLED) {
    res.headers.set(
      "Report-To",
      JSON.stringify({
        group: "csp-endpoint",
        max_age: 60 * 60 * 24 * 30,
        endpoints: [{ url: reportEndpoint }],
      }),
    );
    res.headers.set("Reporting-Endpoints", `csp-endpoint="${reportEndpoint}"`);
  }

  // Persist admin tab selection via cookie when provided in query
  try {
    if (restPath.startsWith("/admin")) {
      const tab = req.nextUrl.searchParams.get("tab");
      if (
        tab === "expired" ||
        tab === "trash" ||
        tab === "tags" ||
        tab === "users" ||
        tab === "stats" ||
        tab === "templates"
      ) {
        res.cookies.set("adminTab", tab, {
          maxAge: 60 * 60 * 24 * 365, // 1 year
          path: "/",
          sameSite: "lax",
        });
      }
    }
  } catch {}

  return res;
}

export const config = {
  // Match only internationalized pathnames and our protected areas; exclude Next internals, Vercel internals, and static assets.
  matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"],
};
