import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { generateSecret, generateURI, verify } from "otplib";
import QRCode from "qrcode";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const RECOVERY_CODE_PATTERN = /^[A-F0-9]{32}$/;

export class TwoFactorKeyError extends Error {
  constructor() {
    super("Two-factor encryption key is unavailable");
  }
}

function parseKey(encoded: unknown): Buffer {
  if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) throw new TwoFactorKeyError();
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) throw new TwoFactorKeyError();
  return key;
}

function currentKeyId() {
  const id = process.env.TWO_FACTOR_ENCRYPTION_KEY_ID ?? "primary";
  if (!KEY_ID_PATTERN.test(id)) throw new TwoFactorKeyError();
  return id;
}

function keyFor(id: string) {
  const current = parseKey(process.env.TWO_FACTOR_ENCRYPTION_KEY);
  if (id === currentKeyId()) return current;
  try {
    const previous: unknown = JSON.parse(process.env.TWO_FACTOR_PREVIOUS_ENCRYPTION_KEYS ?? "{}");
    if (!previous || typeof previous !== "object" || !Object.hasOwn(previous, id)) throw new TwoFactorKeyError();
    return parseKey((previous as Record<string, unknown>)[id]);
  } catch {
    throw new TwoFactorKeyError();
  }
}

export function assertTwoFactorKeyAvailable() {
  keyFor(currentKeyId());
}

export function usesCurrentKey(envelope: string) {
  return envelope.startsWith(`v1.${currentKeyId()}.`);
}

export function encryptSecret(secret: string, binding: string): string {
  const id = currentKeyId();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(id), iv);
  cipher.setAAD(Buffer.from(`megacross:totp:v1:${id}:${binding}`));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [
    "v1",
    id,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function decryptSecret(envelope: string, binding: string): string {
  const [version, id, iv, tag, content, ...rest] = envelope.split(".");
  if (version !== "v1" || !id || !KEY_ID_PATTERN.test(id) || !iv || !tag || !content || rest.length) {
    throw new TwoFactorKeyError();
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyFor(id), Buffer.from(iv, "base64url"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`megacross:totp:v1:${id}:${binding}`));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(content, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new TwoFactorKeyError();
  }
}

export function activeSecretBinding(userId: number) {
  return `active:${userId}`;
}

export function enrollmentSecretBinding(userId: number, challengeId: string) {
  return `enroll:${userId}:${challengeId}`;
}

export function createToken() {
  return randomBytes(32).toString("base64url");
}

export function hashValue(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function tokenHash(token: string | null | undefined) {
  return token && TOKEN_PATTERN.test(token) ? hashValue(token) : null;
}

export function recoveryCodeHash(code: string) {
  if (code.length > 48) return null;
  const normalized = code.replace(/[-\s]/g, "").toUpperCase();
  return RECOVERY_CODE_PATTERN.test(normalized) ? hashValue(normalized) : null;
}

export function createRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const hex = randomBytes(16).toString("hex").toUpperCase();
    return hex.replace(/(.{8})(?=.)/g, "$1-");
  });
}

export function createTotpSecret() {
  return generateSecret();
}

export async function renderEnrollmentQr(secret: string, label: string) {
  const uri = generateURI({ secret, issuer: "Megacross", label, period: 30, digits: 6, algorithm: "sha1" });
  return QRCode.toDataURL(uri, { width: 240, margin: 2 });
}

export async function matchedTotpTimeStep(secret: string, code: string, now: Date) {
  if (!/^\d{6}$/.test(code)) return null;
  const result = await verify({
    secret,
    token: code,
    epoch: Math.floor(now.getTime() / 1000),
    epochTolerance: 30,
    period: 30,
    digits: 6,
    algorithm: "sha1",
  });
  return result.valid && "timeStep" in result ? BigInt(result.timeStep) : null;
}
