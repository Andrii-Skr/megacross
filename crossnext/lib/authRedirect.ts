const locales = new Set(["en", "ru", "uk"]);

export function safeAuthCallback(value: string | null | undefined, locale: string, origin?: string): string {
  const fallback = `/${locales.has(locale) ? locale : "ru"}`;
  const base = origin ?? "http://localhost";
  if (!value || /[\\\s]/u.test(value) || value.startsWith("//")) return fallback;

  try {
    const url = new URL(value, base);
    if ((!value.startsWith("/") && !origin) || url.origin !== new URL(base).origin || url.username || url.password) {
      return fallback;
    }
    const pathname = decodeURIComponent(url.pathname);
    if (
      pathname.startsWith("//") ||
      pathname.includes("\\") ||
      /^\/(?:en\/|ru\/|uk\/)?(?:auth|api)(?:\/|$)/u.test(pathname)
    ) {
      return fallback;
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
