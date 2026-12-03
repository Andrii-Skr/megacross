import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/middleware", () => ({
  __esModule: true,
  default: () => () => null, // no-op intl handling for tests
}));

const { validatedSession } = vi.hoisted(() => ({ validatedSession: vi.fn() }));
vi.mock("@/lib/authSession", () => ({ getValidatedSessionToken: validatedSession }));

let proxy: typeof import("@/proxy").proxy;

describe("proxy auth status", () => {
  beforeEach(async () => {
    process.env.NEXTAUTH_SECRET = "averylongtestsecret";
    process.env.CSP_REPORT_ENABLED = "1";
    process.env.CSP_REPORT_ONLY = "0";
    process.env.CSP_REPORT_LOG = "0";
    vi.resetModules();
    ({ proxy } = await import("@/proxy"));
    validatedSession.mockReset().mockResolvedValue(null);
  });

  const makeRequest = (path: string) => new NextRequest(`http://localhost${path}`);

  it("redirects unauthenticated users to sign-in", async () => {
    validatedSession.mockResolvedValue(null);
    const res = await proxy(makeRequest("/ru/admin"));
    expect(res.headers.get("location")).toContain("/ru/auth/sign-in");
  });

  it.each(["ru", "uk", "en"])("forwards the URL locale %s for missing pages", async (locale) => {
    validatedSession.mockResolvedValue({ role: "USER", isDeleted: false });
    const req = new NextRequest(`http://localhost/${locale}/dashboard/publication-issue-mappings`, {
      headers: { "X-NEXT-INTL-LOCALE": "wrong-locale" },
    });
    const res = await proxy(req);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-request-x-next-intl-locale")).toBe(locale);
  });

  it("revalidates account security on each protected request", async () => {
    validatedSession.mockResolvedValueOnce({ id: "1", role: "USER" });
    const first = await proxy(makeRequest("/ru/admin"));
    const second = await proxy(makeRequest("/ru/admin"));
    expect(first.headers.get("location")).toBeNull();
    expect(second.headers.get("location")).toContain("/ru/auth/sign-in");
    expect(validatedSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    "/uk/admin",
    "/uk/admin/pending",
    "/uk/pending",
    "/uk/template-generator",
  ])("redirects scanword authors from %s", async (path) => {
    validatedSession.mockResolvedValue({ id: "41", role: "SCANWORDIST" });
    const response = await proxy(makeRequest(path));
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/uk/scanwords");
  });

  it.each([
    "/uk/scanwords",
    "/uk/dictionary",
    "/uk/profile/security",
  ])("allows scanword authors to open %s", async (path) => {
    validatedSession.mockResolvedValue({ id: "41", role: "SCANWORDIST" });
    expect((await proxy(makeRequest(path))).headers.get("location")).toBeNull();
  });

  it("preserves the localized callback and clears invalid session cookie chunks", async () => {
    const request = new NextRequest("http://localhost/uk/scanwords?issue=4", {
      headers: { cookie: "crossnext.session-token.0=a; crossnext.session-token.1=b" },
    });
    const response = await proxy(request);
    expect(new URL(response.headers.get("location") ?? "").searchParams.get("callbackUrl")).toBe(
      "/uk/scanwords?issue=4",
    );
    expect(response.cookies.getAll().map(({ name }) => name)).toEqual([
      "crossnext.session-token.0",
      "crossnext.session-token.1",
    ]);
  });

  it("sets per-request CSP nonce", async () => {
    validatedSession.mockResolvedValue(null);
    const first = await proxy(makeRequest("/ru/auth/sign-in"));
    const second = await proxy(makeRequest("/ru/auth/sign-in"));
    const firstCsp = first.headers.get("content-security-policy");
    const secondCsp = second.headers.get("content-security-policy");

    expect(firstCsp).toContain("script-src 'self' 'nonce-");
    expect(firstCsp).toContain("object-src 'none'");
    expect(secondCsp).toContain("script-src 'self' 'nonce-");

    const firstNonce = firstCsp?.match(/'nonce-([^']+)'/)?.[1] ?? null;
    const secondNonce = secondCsp?.match(/'nonce-([^']+)'/)?.[1] ?? null;
    expect(firstNonce).not.toBeNull();
    expect(secondNonce).not.toBeNull();
    expect(firstNonce).not.toBe(secondNonce);
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(firstCsp);
    expect(first.headers.get("x-middleware-request-x-csp-nonce")).toBe(firstNonce);
  });

  it("adds CSP reporting headers", async () => {
    validatedSession.mockResolvedValue(null);
    const res = await proxy(makeRequest("/ru/auth/sign-in"));
    const csp = res.headers.get("content-security-policy");
    expect(csp).toContain("report-uri http://localhost/api/security/csp-report");
    expect(csp).toContain("report-to csp-endpoint");
    expect(res.headers.get("report-to")).toContain('"group":"csp-endpoint"');
    expect(res.headers.get("reporting-endpoints")).toContain("csp-endpoint=");
  });

  it("switches to report-only mode by env", async () => {
    process.env.CSP_REPORT_ONLY = "1";
    vi.resetModules();
    const mod = await import("@/proxy");
    proxy = mod.proxy;
    validatedSession.mockResolvedValue(null);

    const res = await proxy(makeRequest("/ru/auth/sign-in"));
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(res.headers.get("content-security-policy-report-only")).toContain("script-src 'self' 'nonce-");
    expect(res.headers.get("x-middleware-request-content-security-policy-report-only")).toBe(
      res.headers.get("content-security-policy-report-only"),
    );
  });

  it("does not forward next-router-state-tree request header", async () => {
    validatedSession.mockResolvedValue(null);
    const req = new NextRequest("http://localhost/ru/auth/sign-in", {
      headers: {
        rsc: "1",
        "next-router-state-tree": "%5B%22%22%2C%7B%7D%5D",
      },
    });

    const res = await proxy(req);
    const overrideHeaders = (res.headers.get("x-middleware-override-headers") ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);

    expect(overrideHeaders).not.toContain("next-router-state-tree");
    expect(res.headers.get("x-middleware-request-next-router-state-tree")).toBeNull();
  });
});
