import type { JWTDecodeParams } from "next-auth/jwt";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeAuthCallback } from "@/lib/authRedirect";

const { validate, jwtDecode } = vi.hoisted(() => ({ validate: vi.fn(), jwtDecode: vi.fn() }));
vi.mock("@/lib/two-factor/core", () => ({ validateSessionClaims: validate }));
vi.mock("@/lib/two-factor", () => ({}));
vi.mock("next-auth/jwt", () => ({ decode: jwtDecode }));
vi.unmock("@/auth");

const input: JWTDecodeParams = { token: "encrypted-session", secret: "test-nextauth-secret" };
const claims = { id: "42", role: "USER", sessionVersion: 1, policyGeneration: 1, assurance: "totp" };

describe("Auth.js session decoding", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    jwtDecode.mockResolvedValue(claims);
  });

  it("returns only claims accepted by the current account security state", async () => {
    const { decodeValidatedSession } = await import("@/lib/authSession");
    validate.mockResolvedValue({ id: 42, role: "USER" });
    await expect(decodeValidatedSession(input)).resolves.toEqual(claims);
    expect(jwtDecode).toHaveBeenCalledWith(input);
    expect(validate).toHaveBeenCalledWith(claims);
  });

  it("rejects a revoked session", async () => {
    const { decodeValidatedSession } = await import("@/lib/authSession");
    validate.mockResolvedValue(null);
    await expect(decodeValidatedSession(input)).resolves.toBeNull();
  });

  it("rejects access when security state cannot be loaded", async () => {
    const { decodeValidatedSession } = await import("@/lib/authSession");
    validate.mockRejectedValue(new Error("unavailable"));
    await expect(decodeValidatedSession(input)).rejects.toThrow("unavailable");
  });
});

describe("Auth.js JWT callback", () => {
  it("keeps server-issued claims during a client session update", async () => {
    const { authOptions } = await import("@/auth");
    const callback = authOptions.callbacks?.jwt;
    if (!callback) throw new Error("Missing JWT callback");

    // NextAuth v4 omits `user` on update even though its callback type requires it.
    const update = {
      account: null,
      token: { ...claims },
      trigger: "update",
      session: { user: { id: "77", role: "ADMIN" }, sessionVersion: 99, policyGeneration: 99 },
    } as Parameters<typeof callback>[0];
    await expect(callback(update)).resolves.toEqual(claims);
  });
});

describe("auth callback paths", () => {
  it("retains local paths, including report filters", () => {
    expect(safeAuthCallback("http://localhost:3000/ru/scanwords?issue=3#review", "ru", "http://localhost:3000")).toBe(
      "/ru/scanwords?issue=3#review",
    );
  });

  it.each([
    "//example.org",
    "https://example.org",
    "/en/auth/sign-in",
    "/en/auth/verify",
  ])("uses the localized destination for an ineligible callback", (path) =>
    expect(safeAuthCallback(path, "en", "http://localhost:3000")).toBe("/en"));
});
