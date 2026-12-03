import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/auth/two-factor/[...operation]/route";
import { env } from "@/lib/env";
import { setAuthed } from "../mocks";

const services = vi.hoisted(() => ({
  cancelChallenge: vi.fn(),
  confirmEnrollment: vi.fn(),
  getChallenge: vi.fn(),
  manageAdminSecurity: vi.fn(),
  manageOwnSecurity: vi.fn(),
  startEnrollment: vi.fn(),
}));
const cookies = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
const hasPermissionAsync = vi.hoisted(() => vi.fn());

vi.mock("@/lib/authz", () => ({ hasPermissionAsync, Permissions: { AdminAccess: "admin:access" } }));
vi.mock("@/lib/two-factor", () => services);
vi.mock("next/headers", () => ({ cookies: async () => cookies }));

const appOrigin = new URL(env.NEXTAUTH_URL).origin;
const profile = { operation: "regenerate", password: "synthetic password", code: "123456" };

function submit(operation: string, body: object, origin: string | null = appOrigin) {
  const request = new Request(`${appOrigin}/api/auth/two-factor/${operation}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  });
  return POST(request, { params: Promise.resolve({ operation: operation.split("/") }) });
}

describe("2FA HTTP boundaries", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setAuthed(null);
  });

  it.each([
    null,
    "https://unrelated.example.test",
  ])("requires the application origin to update security (%s)", async (origin) => {
    setAuthed({ id: "17" });
    const response = await submit("profile", profile, origin);
    expect(response.status).toBe(403);
    expect(services.manageOwnSecurity).not.toHaveBeenCalled();
  });

  it("requires a full session for a profile change and uses its user identity", async () => {
    expect((await submit("profile", profile)).status).toBe(403);
    expect(services.manageOwnSecurity).not.toHaveBeenCalled();

    setAuthed({ id: "17", role: "USER" });
    services.manageOwnSecurity.mockResolvedValue({ type: "updated", codes: ["synthetic code"] });
    const response = await submit("profile", { ...profile, userId: 99 });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(services.manageOwnSecurity).toHaveBeenCalledExactlyOnceWith({
      ...profile,
      userId: 17,
      context: { ip: null, userAgent: null },
    });
  });

  it("returns challenge metadata through a private response", async () => {
    cookies.get.mockReturnValue({ value: "synthetic challenge" });
    services.getChallenge.mockResolvedValue({
      purpose: "verify",
      requiresActivation: false,
      expiresAt: "2026-11-30T12:00:00Z",
    });
    const response = await GET(new Request(`${appOrigin}/api/auth/two-factor/challenge`), {
      params: Promise.resolve({ operation: ["challenge"] }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      purpose: "verify",
      requiresActivation: false,
      expiresAt: "2026-11-30T12:00:00Z",
    });
  });

  it("returns recovery codes and delivers the enrollment exchange only in the HttpOnly cookie", async () => {
    cookies.get.mockReturnValue({ value: "synthetic challenge" });
    services.confirmEnrollment.mockResolvedValue({
      type: "confirmed",
      codes: ["synthetic recovery code"],
      completeToken: "synthetic exchange",
    });
    const response = await submit("enrollment/confirm", { code: "123456" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await response.json()).toEqual({ recoveryCodes: ["synthetic recovery code"] });
    expect(cookies.set).toHaveBeenCalledWith(
      expect.any(String),
      "synthetic exchange",
      expect.objectContaining({ httpOnly: true, sameSite: "lax", maxAge: 60 }),
    );
  });

  it("requires explicit confirmation before an authorized administrator requests a reset", async () => {
    setAuthed({ id: "17", role: "ADMIN" });
    const operation = { ...profile, operation: "reset", targetId: 23 };
    expect((await submit("admin", operation)).status).toBe(400);
    expect(services.manageAdminSecurity).not.toHaveBeenCalled();
    hasPermissionAsync.mockResolvedValueOnce(false);
    expect((await submit("admin", { ...operation, confirm: true })).status).toBe(403);
    expect(services.manageAdminSecurity).not.toHaveBeenCalled();
    hasPermissionAsync.mockResolvedValueOnce(true);
    services.manageAdminSecurity.mockResolvedValue({ type: "updated", activationCode: "synthetic activation code" });
    const response = await submit("admin", { ...operation, actorId: 99, confirm: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(services.manageAdminSecurity).toHaveBeenCalledExactlyOnceWith({
      ...operation,
      actorId: 17,
      context: { ip: null, userAgent: null },
    });
  });

  it("rejects an oversized body before dispatching a security operation", async () => {
    setAuthed({ id: "17", role: "USER" });
    const response = await submit("profile", { ...profile, extra: "a".repeat(8192) });
    expect(response.status).toBe(400);
    expect(services.manageOwnSecurity).not.toHaveBeenCalled();
  });
});
