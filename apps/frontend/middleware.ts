import { betterFetch } from "@better-fetch/fetch";
import { NextRequest, NextResponse } from "next/server";

const locales = ["en", "zh", "ko", "pt", "es"];
const defaultLocale = "en";

// Get the preferred locale from the request
function getLocale(request: NextRequest): string {
  // Check if there's a locale in the pathname
  const pathname = request.nextUrl.pathname;
  const pathnameHasLocale = locales.some(
    (locale) => pathname.startsWith(`/${locale}/`) || pathname === `/${locale}`,
  );

  if (pathnameHasLocale) {
    return pathname.split("/")[1] || defaultLocale;
  }

  // Check cookies for saved preference first (user's explicit choice)
  const savedLocale = request.cookies.get("preferred-language")?.value;
  if (savedLocale && locales.includes(savedLocale)) {
    return savedLocale;
  }

  // Check Accept-Language header as fallback
  const acceptLanguage = request.headers.get("accept-language");
  if (acceptLanguage) {
    // Simple language detection - look for zh in accept-language
    if (acceptLanguage.includes("zh")) {
      return "zh";
    }

    // Look for ko in accept-language
    if (acceptLanguage.includes("ko")) {
      return "ko";
    }

    // Look for pt in accept-language
    if (acceptLanguage.includes("pt")) {
      return "pt";
    }

    // Look for es in accept-language
    if (acceptLanguage.includes("es")) {
      return "es";
    }
  }

  return defaultLocale;
}

// Loopback IPs that are the same machine as "localhost". Docker Desktop builds
// its port link from the bound host IP (compose binds 127.0.0.1:12008), so it
// opens http://127.0.0.1:12008 — which fails the APP_URL origin check.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]"]);

// If APP_URL is on localhost and the request came in via a loopback IP,
// redirect to the same path on APP_URL. Never touches non-localhost APP_URLs.
function redirectLoopbackToAppUrl(request: NextRequest): NextResponse | null {
  const appUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) return null;

  let target: URL;
  try {
    target = new URL(appUrl);
  } catch {
    return null;
  }
  if (target.hostname !== "localhost") return null;

  const host =
    request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  const hostname = host.replace(/:\d+$/, "");
  if (!LOOPBACK_HOSTS.has(hostname)) return null;

  const url = new URL(
    request.nextUrl.pathname + request.nextUrl.search,
    target.origin,
  );
  // Not NextResponse.redirect: Next sees localhost:12008 as its own origin and
  // rewrites the Location header to a relative "/", which the browser resolves
  // against 127.0.0.1 again (redirect loop). A meta-refresh page has no
  // Location header for Next to relativize.
  const href = url.toString().replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return new NextResponse(
    `<!doctype html><meta http-equiv="refresh" content="0;url=${href}">` +
      `<a href="${href}">Continue to ${target.origin}</a>`,
    {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  const loopbackRedirect = redirectLoopbackToAppUrl(request);
  if (loopbackRedirect) return loopbackRedirect;

  // Skip middleware for static files and API routes
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/trpc") ||
    pathname.startsWith("/mcp-proxy") ||
    pathname.startsWith("/metamcp") ||
    pathname.startsWith("/oauth") ||
    pathname.startsWith("/.well-known") ||
    pathname.startsWith("/service") ||
    pathname.startsWith("/health") ||
    pathname.startsWith("/fe-oauth") ||
    pathname.includes(".")
  ) {
    return NextResponse.next();
  }

  // Handle i18n routing first
  const pathnameHasLocale = locales.some(
    (locale) => pathname.startsWith(`/${locale}/`) || pathname === `/${locale}`,
  );

  let locale = defaultLocale;
  let pathnameWithoutLocale = pathname;

  if (pathnameHasLocale) {
    locale = pathname.split("/")[1] || defaultLocale;
    pathnameWithoutLocale = pathname.slice(locale.length + 1) || "/";
  } else {
    // Redirect to the appropriate locale
    locale = getLocale(request);
    const newUrl = new URL(`/${locale}${pathname}`, request.url);
    // Preserve query parameters during redirect
    newUrl.search = request.nextUrl.search;
    return NextResponse.redirect(newUrl);
  }

  // Now handle authentication for the pathname without locale
  const publicRoutes = ["/login", "/register", "/", "/cors-error"];
  if (publicRoutes.includes(pathnameWithoutLocale)) {
    return NextResponse.next();
  }

  try {
    // Get the original host for nginx compatibility
    const originalHost =
      request.headers.get("x-forwarded-host") ||
      request.headers.get("host") ||
      "";

    // Check if user is authenticated by calling the session endpoint
    const { data: session } = await betterFetch("/api/auth/get-session", {
      // this hardcoded is correct, because in same container, we should use localhost, outside url won't work
      baseURL: "http://localhost:12009",
      headers: {
        cookie: request.headers.get("cookie") || "",
        // Pass nginx-forwarded host headers for better-auth baseURL resolution
        host: originalHost,
        // Include nginx forwarding headers if present
        "x-forwarded-host": request.headers.get("x-forwarded-host") || "",
        "x-forwarded-proto": request.headers.get("x-forwarded-proto") || "",
        "x-forwarded-for": request.headers.get("x-forwarded-for") || "",
      },
    });

    if (!session) {
      // Redirect to login if not authenticated (with locale)
      const loginUrl = new URL(`/${locale}/login`, request.url);
      loginUrl.searchParams.set("callbackUrl", pathnameWithoutLocale);
      return NextResponse.redirect(loginUrl);
    }

    return NextResponse.next();
  } catch (error) {
    console.error("Auth middleware error:", error);
    // On error, redirect to login (with locale)
    const loginUrl = new URL(`/${locale}/login`, request.url);
    loginUrl.searchParams.set("callbackUrl", pathnameWithoutLocale);
    return NextResponse.redirect(loginUrl);
  }
}

export const config = {
  matcher: [
    // Skip all internal paths (_next, etc.)
    "/((?!_next|api/|trpc|mcp-proxy|metamcp|oauth|fe-oauth|\\.well-known|service|health|.*\\..*).*)",
  ],
};
