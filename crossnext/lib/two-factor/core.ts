import { isIP } from "node:net";
import { Prisma, type Role, type SecurityAuditEvent, type TwoFactorMode } from "@prisma/client";
import { compare } from "bcrypt";
import { prisma } from "@/lib/db";
import {
  activeSecretBinding,
  decryptSecret,
  encryptSecret,
  hashValue,
  matchedTotpTimeStep,
  recoveryCodeHash,
  usesCurrentKey,
} from "./crypto";

export type { TwoFactorMode } from "@prisma/client";

export type SecurityContext = { ip: string | null; userAgent: string | null };
export type Assurance = "password" | "totp" | "recovery";
export type SecurityErrorCode =
  | "INVALID_CREDENTIALS"
  | "INVALID_FACTOR"
  | "CHALLENGE_EXPIRED"
  | "RATE_LIMITED"
  | "ACTIVATION_REQUIRED"
  | "INVALID_ACTIVATION"
  | "FORBIDDEN"
  | "POLICY_CONFLICT"
  | "UNAVAILABLE";

export const EMPTY_SECURITY_CONTEXT: SecurityContext = { ip: null, userAgent: null };
export const CHALLENGE_MS = 5 * 60_000;
export const EXCHANGE_MS = 60_000;
export const ACTIVATION_MS = 30 * 60_000;
export const MAX_CHALLENGE_ATTEMPTS = 5;
export const POLICY_ID = 1;

const DUMMY_PASSWORD_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKcEe.ouVGjk.Q5NP/SbTkUANqkhYgVZU.c1G";

export const authUserSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
  role: { select: { code: true } },
  is_deleted: true,
  passwordHash: true,
  security: true,
} as const satisfies Prisma.UserSelect;

export type AuthUserRecord = Prisma.UserGetPayload<{ select: typeof authUserSelect }>;
export type AuthUser = {
  id: string;
  name: string | null;
  email: string | null;
  image: string | null;
  role: Role;
  sessionVersion: number;
  policyGeneration: number;
  assurance: Assurance;
};
export type SecurityError = { type: "error"; code: SecurityErrorCode };

export function securityError(code: SecurityErrorCode): SecurityError {
  return { type: "error", code };
}

export function authenticated(
  user: AuthUserRecord,
  policyGeneration: number,
  assurance: Assurance,
  sessionVersion = versionOf(user),
) {
  const { id, name, email, image, role } = user;
  const payload: AuthUser = {
    id: String(id),
    name,
    email,
    image,
    role: role.code,
    sessionVersion,
    policyGeneration,
    assurance,
  };
  return { type: "user" as const, user: payload };
}

export function versionOf(user: { security: { sessionVersion: number } | null }) {
  return user.security?.sessionVersion ?? 0;
}

export function needsActivation(user: { role: { code: Role }; security: { resetRequired: boolean } | null }) {
  return user.role.code !== "USER" || Boolean(user.security?.resetRequired);
}

export function loginPurpose(user: AuthUserRecord, mode: TwoFactorMode) {
  if (user.security?.resetRequired) return "ENROLL_LOGIN";
  if (mode === "DISABLED") return null;
  if (user.security?.secret) return "VERIFY_LOGIN";
  return mode === "REQUIRED" ? "ENROLL_LOGIN" : null;
}

export async function lockSecurityUser(tx: Prisma.TransactionClient, userId: number) {
  const rows = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM auth_users WHERE id = ${userId} FOR UPDATE`;
  return rows.length === 1;
}

export async function readPolicy(
  tx: Pick<Prisma.TransactionClient, "$queryRaw" | "twoFactorPolicy">,
  exclusive = false,
) {
  if (exclusive) await tx.$queryRaw`SELECT id FROM two_factor_policy WHERE id = ${POLICY_ID} FOR UPDATE`;
  else await tx.$queryRaw`SELECT id FROM two_factor_policy WHERE id = ${POLICY_ID} FOR SHARE`;
  return tx.twoFactorPolicy.findUniqueOrThrow({ where: { id: POLICY_ID } });
}

export async function recordSecurityEvent(
  client: Pick<Prisma.TransactionClient, "securityAuditLog">,
  event: SecurityAuditEvent,
  context: SecurityContext,
  userId?: number | null,
  actorId?: number | null,
  metadata?: Prisma.InputJsonObject,
) {
  await client.securityAuditLog.create({
    data: {
      event,
      userId,
      actorId,
      ip: context.ip && isIP(context.ip) ? context.ip : null,
      userAgent: context.userAgent?.replace(/[^\x20-\x7e]/g, " ").slice(0, 384) || null,
      metadata,
    },
  });
}

// Call after locking the user. Existing password, role and account status changes use the same mechanism.
export async function revokeUserSecurity(
  tx: Prisma.TransactionClient,
  userId: number,
  actorId: number | null,
  context: SecurityContext,
) {
  const now = new Date();
  const security = await tx.userSecurity.upsert({
    where: { userId },
    create: { userId, sessionVersion: 1 },
    update: { sessionVersion: { increment: 1 } },
  });
  await tx.loginChallenge.updateMany({
    where: { userId, consumedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  await tx.securityActivation.updateMany({
    where: { userId, consumedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  await recordSecurityEvent(tx, "SESSIONS_REVOKED", context, userId, actorId);
  return security;
}

export async function passwordMatches(password: string, passwordHash: string | null | undefined) {
  if (!password || password.length > 1024) return false;
  const valid = await compare(password, passwordHash || DUMMY_PASSWORD_HASH);
  return Boolean(passwordHash && valid);
}

const limits = {
  password: { account: 10, ip: 60 },
  factor: { account: 10, ip: 60 },
  enrollment: { account: 12, ip: 120 },
  admin: { account: 10, ip: 60 },
  adminTarget: { account: 10, ip: 60 },
} as const;
type Limit = keyof typeof limits;

async function debitRateLimit(
  key: string,
  limit: number,
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  const rows = await client.$queryRaw<{ attempts: number }[]>`
    INSERT INTO security_rate_limits (key, attempts, "expiresAt")
    VALUES (${key}, 1, (statement_timestamp() AT TIME ZONE 'UTC') + interval '15 minutes')
    ON CONFLICT (key) DO UPDATE SET
      attempts = CASE WHEN security_rate_limits."expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
        THEN 1 ELSE security_rate_limits.attempts + 1 END,
      "expiresAt" = CASE WHEN security_rate_limits."expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
        THEN EXCLUDED."expiresAt" ELSE security_rate_limits."expiresAt" END
    WHERE security_rate_limits."expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
      OR security_rate_limits.attempts < ${limit}
    RETURNING attempts
  `;
  return rows.length === 1;
}

export function checkIpLimit(operation: Limit, context: SecurityContext) {
  const ip = context.ip && isIP(context.ip) ? context.ip : null;
  return debitRateLimit(`${operation}:ip:${ip ? hashValue(ip) : "unknown"}`, ip ? limits[operation].ip : 1000);
}

export function checkAccountLimit(
  operation: Limit,
  account: number | string,
  client?: Pick<Prisma.TransactionClient, "$queryRaw">,
) {
  return debitRateLimit(
    `${operation}:account:${typeof account === "number" ? account : hashValue(account)}`,
    limits[operation].account,
    client,
  );
}

export async function consumeActiveFactor(
  tx: Prisma.TransactionClient,
  user: AuthUserRecord,
  method: "totp" | "recovery",
  code: string,
  now: Date,
) {
  if (!user.security?.secret) return false;
  if (method === "recovery") {
    const codeHash = recoveryCodeHash(code);
    if (!codeHash) return false;
    const result = await tx.recoveryCode.updateMany({
      where: { userId: user.id, codeHash, usedAt: null },
      data: { usedAt: now },
    });
    return result.count === 1;
  }
  const secret = decryptSecret(user.security.secret, activeSecretBinding(user.id));
  const timeStep = await matchedTotpTimeStep(secret, code, now);
  if (timeStep === null || (user.security.lastTimeStep !== null && timeStep <= user.security.lastTimeStep))
    return false;
  await tx.userSecurity.update({
    where: { userId: user.id },
    data: {
      lastTimeStep: timeStep,
      ...(!usesCurrentKey(user.security.secret) && { secret: encryptSecret(secret, activeSecretBinding(user.id)) }),
    },
  });
  return true;
}

export async function replaceRecoveryCodes(tx: Prisma.TransactionClient, userId: number, codes: string[]) {
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await tx.recoveryCode.createMany({
    data: codes.map((code) => ({ userId, codeHash: recoveryCodeHash(code) as string })),
  });
}

let nextCleanup = 0;

export async function cleanUpExpiredSecurityData() {
  await prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(850013418) AS acquired`;
    if (!lock?.acquired) return;
    const now = new Date();
    await tx.$executeRaw`DELETE FROM login_challenges WHERE id IN (SELECT id FROM login_challenges WHERE "expiresAt" <= ${now} ORDER BY "expiresAt" LIMIT 500)`;
    await tx.$executeRaw`DELETE FROM security_activations WHERE id IN (SELECT id FROM security_activations WHERE "expiresAt" <= ${now} ORDER BY "expiresAt" LIMIT 500)`;
    await tx.$executeRaw`DELETE FROM security_rate_limits WHERE "expiresAt" <= ${now} AND key IN (SELECT key FROM security_rate_limits WHERE "expiresAt" <= ${now} ORDER BY "expiresAt" LIMIT 500)`;
  });
}

export async function maybeCleanUpExpiredSecurityData() {
  if (Date.now() < nextCleanup) return;
  nextCleanup = Date.now() + CHALLENGE_MS;
  await cleanUpExpiredSecurityData().catch(() => undefined);
}

export async function validateSessionClaims(token: unknown): Promise<{ id: number; role: Role } | null> {
  if (!token || typeof token !== "object") return null;
  const claims = token as Record<string, unknown>;
  const id = typeof claims.id === "string" && /^\d+$/.test(claims.id) ? Number(claims.id) : claims.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647 || claims.isDeleted)
    return null;
  const version = claims.sessionVersion ?? 0;
  const generation = claims.policyGeneration ?? 0;
  const assurance = claims.assurance ?? "password";
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) return null;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) return null;
  if (assurance !== "password" && assurance !== "totp" && assurance !== "recovery") return null;

  const [user, policy] = await prisma.$transaction(
    [
      prisma.user.findUnique({
        where: { id },
        select: {
          is_deleted: true,
          role: { select: { code: true } },
          security: { select: { sessionVersion: true, enabledAt: true, resetRequired: true } },
        },
      }),
      prisma.twoFactorPolicy.findUnique({ where: { id: POLICY_ID } }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  if (
    !policy ||
    !user ||
    user.is_deleted ||
    user.role.code !== claims.role ||
    user.security?.resetRequired ||
    (user.security?.sessionVersion ?? 0) !== version
  )
    return null;
  if (assurance === "password") {
    if (policy.mode === "REQUIRED" || generation < policy.requiredGeneration) return null;
    if (user.security?.enabledAt && (policy.mode === "OPTIONAL" || generation < policy.optionalGeneration)) return null;
  } else if (!user.security?.enabledAt) return null;

  return { id, role: user.role.code };
}
