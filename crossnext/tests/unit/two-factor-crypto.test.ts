import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activeSecretBinding,
  createRecoveryCodes,
  decryptSecret,
  encryptSecret,
  enrollmentSecretBinding,
  matchedTotpTimeStep,
  recoveryCodeHash,
  TwoFactorKeyError,
} from "@/lib/two-factor/crypto";

const rfc6238Sha1Secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("2FA cryptography utilities", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns the exact accepted SHA-1 time step with one adjacent step of tolerance", async () => {
    const rfcTestCode = "287082";
    await expect(matchedTotpTimeStep(rfc6238Sha1Secret, rfcTestCode, new Date(1_000))).resolves.toBe(1n);
    await expect(matchedTotpTimeStep(rfc6238Sha1Secret, rfcTestCode, new Date(59_000))).resolves.toBe(1n);
    await expect(matchedTotpTimeStep(rfc6238Sha1Secret, rfcTestCode, new Date(89_000))).resolves.toBe(1n);
    await expect(matchedTotpTimeStep(rfc6238Sha1Secret, rfcTestCode, new Date(90_000))).resolves.toBeNull();
    await expect(matchedTotpTimeStep(rfc6238Sha1Secret, "94287082", new Date(59_000))).resolves.toBeNull();
  });

  it("encrypts secrets with a fresh IV and enforces their account and purpose binding", () => {
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY_ID", "fixture");
    const binding = activeSecretBinding(17);
    const first = encryptSecret(rfc6238Sha1Secret, binding);
    expect(first.startsWith("v1.fixture.")).toBe(true);
    expect(encryptSecret(rfc6238Sha1Secret, binding)).not.toBe(first);
    expect(decryptSecret(first, binding)).toBe(rfc6238Sha1Secret);
    expect(() => decryptSecret(first, activeSecretBinding(18))).toThrow(TwoFactorKeyError);
    expect(() => decryptSecret(first, enrollmentSecretBinding(17, "fixture-challenge"))).toThrow(TwoFactorKeyError);
  });

  it("reads old envelopes using the previous key and writes new envelopes with the current key", () => {
    const previous = Buffer.alloc(32, 7).toString("base64");
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY", previous);
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY_ID", "previous");
    const binding = activeSecretBinding(17);
    const existing = encryptSecret(rfc6238Sha1Secret, binding);

    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64"));
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY_ID", "current");
    vi.stubEnv("TWO_FACTOR_PREVIOUS_ENCRYPTION_KEYS", JSON.stringify({ previous }));
    expect(decryptSecret(existing, binding)).toBe(rfc6238Sha1Secret);
    expect(encryptSecret(rfc6238Sha1Secret, binding).startsWith("v1.current.")).toBe(true);
  });

  it("generates ten unique recovery codes with stable normalization and digest format", () => {
    const codes = createRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    const digest = recoveryCodeHash(codes[0]);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(recoveryCodeHash(codes[0].toLowerCase().replaceAll("-", " "))).toBe(digest);
    expect(recoveryCodeHash("123456")).toBeNull();
  });
});
