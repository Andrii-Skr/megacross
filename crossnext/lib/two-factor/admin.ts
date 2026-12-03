import type { Prisma, TwoFactorMode } from "@prisma/client";
import { resolveAllowedRoles } from "@/lib/admin/roles";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { canManageUsers } from "@/lib/roles";
import {
  type AuthUserRecord,
  authUserSelect,
  checkAccountLimit,
  checkIpLimit,
  consumeActiveFactor,
  lockSecurityUser,
  needsActivation,
  POLICY_ID,
  passwordMatches,
  readPolicy,
  recordSecurityEvent,
  replaceRecoveryCodes,
  revokeUserSecurity,
  type SecurityContext,
  type SecurityError,
  securityError,
  versionOf,
} from "./core";
import { assertTwoFactorKeyAvailable, createRecoveryCodes, TwoFactorKeyError } from "./crypto";
import { issueActivation } from "./login";

type StepUpInput = { password: string; code: string; context: SecurityContext };
type AdminSecurityOperation = "reset" | "revoke" | "issue" | "policy";

async function prepareStepUp(userId: number, password: string, context: SecurityContext) {
  if (!(await checkIpLimit("password", context)) || !(await checkAccountLimit("password", userId))) {
    return securityError("RATE_LIMITED");
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { is_deleted: true, passwordHash: true },
  });
  const passwordHash = user?.is_deleted ? null : user?.passwordHash;
  if (!(await passwordMatches(password, passwordHash)) || !passwordHash) return securityError("INVALID_CREDENTIALS");
  if (!(await checkIpLimit("factor", context)) || !(await checkAccountLimit("factor", userId)))
    return securityError("RATE_LIMITED");
  return { type: "verified" as const, passwordHash };
}

async function authorizeStepUp(
  tx: Prisma.TransactionClient,
  user: AuthUserRecord,
  code: string,
  context: SecurityContext,
  now: Date,
) {
  const valid = await consumeActiveFactor(tx, user, "totp", code, now);
  await recordSecurityEvent(tx, valid ? "TWO_FACTOR_VERIFY_SUCCESS" : "TWO_FACTOR_VERIFY_FAILED", context, user.id);
  return valid;
}

type OwnSecurityInput = StepUpInput & { userId: number; operation: "regenerate" | "disable" };

export async function manageOwnSecurity({ userId, password, code, operation, context }: OwnSecurityInput) {
  const stepUp = await prepareStepUp(userId, password, context);
  if (stepUp.type === "error") return stepUp;

  return prisma
    .$transaction(async (tx) => {
      const policy = await readPolicy(tx);
      await lockSecurityUser(tx, userId);
      const user = await tx.user.findUnique({ where: { id: userId }, select: authUserSelect });
      if (
        !user?.security?.secret ||
        user.is_deleted ||
        user.security.resetRequired ||
        user.passwordHash !== stepUp.passwordHash
      ) {
        return securityError("FORBIDDEN");
      }
      if (operation === "disable" && policy.mode !== "OPTIONAL") return securityError("POLICY_CONFLICT");
      const now = new Date();
      if (!(await authorizeStepUp(tx, user, code, context, now))) return securityError("INVALID_FACTOR");

      if (operation === "regenerate") {
        const codes = createRecoveryCodes();
        await replaceRecoveryCodes(tx, userId, codes);
        await recordSecurityEvent(tx, "RECOVERY_CODES_REGENERATED", context, userId, userId);
        return { type: "updated" as const, codes };
      }

      await revokeUserSecurity(tx, userId, userId, context);
      await tx.userSecurity.update({
        where: { userId },
        data: { secret: null, enabledAt: null, lastTimeStep: null, resetRequired: false },
      });
      await tx.recoveryCode.deleteMany({ where: { userId } });
      await recordSecurityEvent(tx, "TWO_FACTOR_DISABLED", context, userId, userId);
      return { type: "updated" as const };
    })
    .catch((error: unknown) => {
      if (error instanceof TwoFactorKeyError) return securityError("UNAVAILABLE");
      throw error;
    });
}

async function resetFactor(
  tx: Prisma.TransactionClient,
  userId: number,
  actorId: number | null,
  context: SecurityContext,
  now: Date,
) {
  const security = await revokeUserSecurity(tx, userId, actorId, context);
  await tx.userSecurity.update({
    where: { userId },
    data: { secret: null, enabledAt: null, lastTimeStep: null, resetRequired: true, lastResetAt: now },
  });
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await recordSecurityEvent(tx, "TWO_FACTOR_RESET", context, userId, actorId);
  return security.sessionVersion;
}

async function recordActivation(
  tx: Prisma.TransactionClient,
  userId: number,
  actorId: number | null,
  version: number,
  context: SecurityContext,
  now: Date,
) {
  const activationCode = await issueActivation(tx, userId, version, now);
  await recordSecurityEvent(
    tx,
    "TWO_FACTOR_ACTIVATION_ISSUED",
    context,
    userId,
    actorId,
    actorId === null ? { source: "operator" } : undefined,
  );
  return { type: "updated" as const, activationCode };
}

type AdminSecurityInput = StepUpInput & {
  actorId: number;
  targetId?: number;
  operation: AdminSecurityOperation;
  mode?: TwoFactorMode;
};

export async function manageAdminSecurity({
  actorId,
  targetId,
  operation,
  mode,
  password,
  code,
  context,
}: AdminSecurityInput): Promise<SecurityError | { type: "updated"; activationCode?: string }> {
  if (!(await checkIpLimit("admin", context)) || !(await checkAccountLimit("admin", actorId)))
    return securityError("RATE_LIMITED");
  const stepUp = await prepareStepUp(actorId, password, context);
  if (stepUp.type === "error") return stepUp;

  return prisma
    .$transaction(async (tx) => {
      const policy = await readPolicy(tx, operation === "policy");
      const lockIds = targetId && targetId !== actorId ? [actorId, targetId].sort((a, b) => a - b) : [actorId];
      for (const id of lockIds) await lockSecurityUser(tx, id);
      const actor = await tx.user.findUnique({ where: { id: actorId }, select: authUserSelect });
      if (
        !actor?.security?.secret ||
        actor.is_deleted ||
        actor.security.resetRequired ||
        actor.passwordHash !== stepUp.passwordHash ||
        !canManageUsers(actor.role.code)
      ) {
        return securityError("FORBIDDEN");
      }
      const adminAccess = await tx.rolePermission.findFirst({
        where: { role: { code: actor.role.code }, permission: { code: Permissions.AdminAccess } },
        select: { roleId: true },
      });
      if (!adminAccess) return securityError("FORBIDDEN");

      const now = new Date();
      if (operation === "policy") {
        if (actor.role.code !== "ADMIN" || !mode) return securityError("FORBIDDEN");
        if (!(await authorizeStepUp(tx, actor, code, context, now))) return securityError("INVALID_FACTOR");
        if (policy.mode === mode) return { type: "updated" as const };
        if (mode !== "DISABLED") assertTwoFactorKeyAvailable();
        if (mode === "REQUIRED") {
          const eligibleAdmins = await tx.user.count({
            where: {
              is_deleted: false,
              passwordHash: { not: null },
              role: { code: "ADMIN" },
              security: { enabledAt: { not: null }, resetRequired: false },
            },
          });
          if (!eligibleAdmins) return securityError("POLICY_CONFLICT");
        }
        const generation = policy.generation + 1;
        await tx.twoFactorPolicy.update({
          where: { id: POLICY_ID },
          data: {
            mode,
            generation,
            ...(mode === "REQUIRED" && { requiredGeneration: generation }),
            ...(mode === "OPTIONAL" && { optionalGeneration: generation }),
          },
        });
        await recordSecurityEvent(tx, "TWO_FACTOR_POLICY_CHANGED", context, null, actorId, {
          from: policy.mode,
          to: mode,
        });
        return { type: "updated" as const };
      }

      const target = targetId ? await tx.user.findUnique({ where: { id: targetId }, select: authUserSelect }) : null;
      if (!target || !resolveAllowedRoles(actor.role.code, [target.role.code]).includes(target.role.code))
        return securityError("FORBIDDEN");
      if (operation !== "revoke" && (target.is_deleted || !target.passwordHash)) return securityError("FORBIDDEN");
      if (operation === "reset" && !target.security?.secret) return securityError("POLICY_CONFLICT");
      if (operation === "issue" && (target.security?.secret || !needsActivation(target)))
        return securityError("POLICY_CONFLICT");
      if (!(await authorizeStepUp(tx, actor, code, context, now))) return securityError("INVALID_FACTOR");
      if (operation === "revoke") {
        await revokeUserSecurity(tx, target.id, actorId, context);
        return { type: "updated" as const };
      }

      if (!(await checkAccountLimit("adminTarget", target.id, tx))) return securityError("RATE_LIMITED");
      assertTwoFactorKeyAvailable();
      const version =
        operation === "reset" ? await resetFactor(tx, target.id, actorId, context, now) : versionOf(target);
      return recordActivation(tx, target.id, actorId, version, context, now);
    })
    .catch((error: unknown) => {
      if (error instanceof TwoFactorKeyError) return securityError("UNAVAILABLE");
      throw error;
    });
}

export async function operatorIssueActivation({
  userId,
  reset = false,
  context,
}: {
  userId: number;
  reset?: boolean;
  context: SecurityContext;
}) {
  return prisma
    .$transaction(async (tx) => {
      const policy = await readPolicy(tx);
      await lockSecurityUser(tx, userId);
      const user = await tx.user.findUnique({ where: { id: userId }, select: authUserSelect });
      if (user?.role.code !== "ADMIN" || user.is_deleted || !user.passwordHash) return securityError("FORBIDDEN");
      if (Boolean(user.security?.secret) !== reset) return securityError("POLICY_CONFLICT");
      assertTwoFactorKeyAvailable();
      const now = new Date();
      let version = versionOf(user);
      if (reset) {
        version = await resetFactor(tx, userId, null, context, now);
      } else if (policy.mode === "DISABLED" && !user.security?.resetRequired) {
        // An operator can bootstrap an administrator even when self-service enrollment is disabled.
        const security = await revokeUserSecurity(tx, userId, null, context);
        await tx.userSecurity.update({ where: { userId }, data: { resetRequired: true } });
        version = security.sessionVersion;
      }
      return recordActivation(tx, userId, null, version, context, now);
    })
    .catch((error: unknown) => {
      if (error instanceof TwoFactorKeyError) return securityError("UNAVAILABLE");
      throw error;
    });
}

export async function getSecurityProfile(userId: number) {
  const [user, policy] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        is_deleted: true,
        role: { select: { code: true } },
        security: { select: { enabledAt: true, resetRequired: true } },
        _count: { select: { recoveryCodes: { where: { usedAt: null } } } },
      },
    }),
    prisma.twoFactorPolicy.findUniqueOrThrow({ where: { id: POLICY_ID }, select: { mode: true } }),
  ]);
  if (!user || user.is_deleted) return null;
  return {
    mode: policy.mode,
    enabled: Boolean(user.security?.enabledAt),
    enabledAt: user.security?.enabledAt ?? null,
    recoveryCodesRemaining: user._count.recoveryCodes,
    resetRequired: user.security?.resetRequired ?? false,
    requiresActivation: needsActivation(user),
  };
}

type AdminUserSecurity = { enabled: boolean; enabledAt: Date | null; resetRequired: boolean; lastResetAt: Date | null };

export async function getAdminSecurityMetadata(userIds: number[]) {
  const [rows, policy] = await Promise.all([
    prisma.userSecurity.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, enabledAt: true, resetRequired: true, lastResetAt: true },
    }),
    prisma.twoFactorPolicy.findUniqueOrThrow({ where: { id: POLICY_ID }, select: { mode: true } }),
  ]);
  const users: Record<number, AdminUserSecurity> = {};
  for (const id of userIds) users[id] = { enabled: false, enabledAt: null, resetRequired: false, lastResetAt: null };
  for (const row of rows)
    users[row.userId] = {
      enabled: Boolean(row.enabledAt),
      enabledAt: row.enabledAt,
      resetRequired: row.resetRequired,
      lastResetAt: row.lastResetAt,
    };
  return { mode: policy.mode, users };
}
