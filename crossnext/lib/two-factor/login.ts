import { type LoginChallenge, type LoginChallengePurpose, Prisma, type SecurityActivation } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  ACTIVATION_MS,
  authenticated,
  authUserSelect,
  CHALLENGE_MS,
  checkAccountLimit,
  checkIpLimit,
  consumeActiveFactor,
  EXCHANGE_MS,
  lockSecurityUser,
  loginPurpose,
  MAX_CHALLENGE_ATTEMPTS,
  maybeCleanUpExpiredSecurityData,
  needsActivation,
  passwordMatches,
  readPolicy,
  recordSecurityEvent,
  replaceRecoveryCodes,
  revokeUserSecurity,
  type SecurityContext,
  securityError,
  versionOf,
} from "./core";
import {
  activeSecretBinding,
  createRecoveryCodes,
  createToken,
  createTotpSecret,
  decryptSecret,
  encryptSecret,
  enrollmentSecretBinding,
  hashValue,
  matchedTotpTimeStep,
  renderEnrollmentQr,
  TwoFactorKeyError,
  tokenHash,
} from "./crypto";

type PublicChallengePurpose = "verify" | "enroll" | "profile" | "exchange";

const publicPurposes: Record<LoginChallengePurpose, PublicChallengePurpose> = {
  VERIFY_LOGIN: "verify",
  ENROLL_LOGIN: "enroll",
  ENROLL_PROFILE: "profile",
  EXCHANGE: "exchange",
};

async function createChallenge(
  tx: Prisma.TransactionClient,
  userId: number,
  purpose: LoginChallengePurpose,
  sessionVersion: number,
  now: Date,
) {
  const token = createToken();
  const expiresAt = new Date(now.getTime() + (purpose === "EXCHANGE" ? EXCHANGE_MS : CHALLENGE_MS));
  const challenge = await tx.loginChallenge.create({
    data: { tokenHash: hashValue(token), userId, purpose, sessionVersion, expiresAt },
  });
  return { token, challenge };
}

function challengeIsLive(
  challenge: LoginChallenge,
  user: { is_deleted: boolean; security: { sessionVersion: number } | null },
  now: Date,
) {
  return (
    !user.is_deleted &&
    challenge.sessionVersion === versionOf(user) &&
    !challenge.revokedAt &&
    !challenge.consumedAt &&
    challenge.expiresAt > now
  );
}

async function findChallenge(token: string | null | undefined) {
  const hash = tokenHash(token);
  return hash ? prisma.loginChallenge.findUnique({ where: { tokenHash: hash } }) : null;
}

async function reserveChallengeAttempt(candidate: LoginChallenge) {
  if (candidate.consumedAt || candidate.revokedAt || candidate.expiresAt <= new Date()) {
    return securityError("CHALLENGE_EXPIRED");
  }
  if (candidate.attempts >= MAX_CHALLENGE_ATTEMPTS || !(await checkAccountLimit("factor", candidate.userId))) {
    return securityError("RATE_LIMITED");
  }

  // Commit the attempt independently of verification so a later error cannot restore the budget.
  const [reservation] = await prisma.loginChallenge.updateManyAndReturn({
    where: {
      id: candidate.id,
      expiresAt: { gt: new Date() },
      attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
      consumedAt: null,
      revokedAt: null,
    },
    data: { attempts: { increment: 1 } },
    select: { attempts: true },
  });
  if (!reservation) return securityError("CHALLENGE_EXPIRED");
  return { type: "reserved" as const, exhausted: reservation.attempts >= MAX_CHALLENGE_ATTEMPTS };
}

async function failChallenge(
  tx: Prisma.TransactionClient,
  challenge: LoginChallenge,
  context: SecurityContext,
  exhausted: boolean,
) {
  await recordSecurityEvent(tx, "TWO_FACTOR_VERIFY_FAILED", context, challenge.userId);
  if (challenge.purpose === "VERIFY_LOGIN") await recordSecurityEvent(tx, "LOGIN_FAILED", context, challenge.userId);
  return securityError(exhausted ? "RATE_LIMITED" : "INVALID_FACTOR");
}

export async function loginPassword(
  login: string,
  password: string,
  context: SecurityContext,
  previousToken?: string | null,
) {
  await maybeCleanUpExpiredSecurityData();
  const identifier = login.trim();
  if (!identifier || identifier.length > 320 || !password || password.length > 1024)
    return securityError("INVALID_CREDENTIALS");
  if (!(await checkIpLimit("password", context))) return securityError("RATE_LIMITED");
  const field = identifier.includes("@") ? Prisma.sql`email` : Prisma.sql`name`;
  const matches = await prisma.$queryRaw<{ id: number; passwordHash: string | null; is_deleted: boolean }[]>`
    SELECT id, "passwordHash", is_deleted
    FROM auth_users
    WHERE lower(${field}) = lower(${identifier})
    LIMIT 2
  `;
  const candidate = matches.length === 1 ? matches[0] : null;
  if (!(await checkAccountLimit("password", candidate?.id ?? identifier.toLowerCase())))
    return securityError("RATE_LIMITED");
  if (!(await passwordMatches(password, candidate?.is_deleted ? null : candidate?.passwordHash)) || !candidate) {
    await recordSecurityEvent(prisma, "LOGIN_FAILED", context, candidate?.id);
    return securityError("INVALID_CREDENTIALS");
  }

  const previousHash = tokenHash(previousToken);
  return prisma.$transaction(async (tx) => {
    const policy = await readPolicy(tx);
    await lockSecurityUser(tx, candidate.id);
    const user = await tx.user.findUnique({ where: { id: candidate.id }, select: authUserSelect });
    if (!user || user.is_deleted || user.passwordHash !== candidate.passwordHash) {
      await recordSecurityEvent(tx, "LOGIN_FAILED", context, candidate.id);
      return securityError("INVALID_CREDENTIALS");
    }
    const now = new Date();
    if (previousHash) {
      await tx.loginChallenge.updateMany({
        where: { tokenHash: previousHash, userId: user.id, consumedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
    }
    const purpose = loginPurpose(user, policy.mode);
    if (!purpose) {
      await recordSecurityEvent(tx, "LOGIN_SUCCESS", context, user.id);
      return authenticated(user, policy.generation, "password");
    }
    const { token } = await createChallenge(tx, user.id, purpose, versionOf(user), now);
    return {
      type: "challenge" as const,
      purpose: purpose === "VERIFY_LOGIN" ? ("verify" as const) : ("enroll" as const),
      token,
    };
  });
}

export async function getChallenge(token?: string | null) {
  const hash = tokenHash(token);
  if (!hash) return null;
  const challenge = await prisma.loginChallenge.findUnique({
    where: { tokenHash: hash },
    include: {
      user: {
        select: {
          id: true,
          is_deleted: true,
          role: { select: { code: true } },
          security: { select: { sessionVersion: true, resetRequired: true } },
        },
      },
      enrollment: {
        select: {
          activation: {
            select: { userId: true, sessionVersion: true, expiresAt: true, consumedAt: true, revokedAt: true },
          },
        },
      },
    },
  });
  const now = new Date();
  if (!challenge || challenge.attempts >= MAX_CHALLENGE_ATTEMPTS || !challengeIsLive(challenge, challenge.user, now))
    return null;
  return {
    purpose: publicPurposes[challenge.purpose],
    requiresActivation:
      (challenge.purpose === "ENROLL_LOGIN" || challenge.purpose === "ENROLL_PROFILE") &&
      needsActivation(challenge.user) &&
      !validActivation(challenge.enrollment?.activation, challenge.user, now),
    expiresAt: challenge.expiresAt,
  };
}

export async function cancelChallenge(token?: string | null) {
  const challenge = await findChallenge(token);
  if (!challenge) return;
  await prisma.$transaction(async (tx) => {
    await lockSecurityUser(tx, challenge.userId);
    await tx.loginChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.twoFactorEnrollment.deleteMany({ where: { challengeId: challenge.id } });
  });
}

export async function completeLogin(
  token: string | null | undefined,
  method: "totp" | "recovery",
  code: string,
  context: SecurityContext,
) {
  if (!(await checkIpLimit("factor", context))) return securityError("RATE_LIMITED");
  const candidate = await findChallenge(token);
  if (candidate?.purpose !== "VERIFY_LOGIN") return securityError("CHALLENGE_EXPIRED");
  const reservation = await reserveChallengeAttempt(candidate);
  if (reservation.type === "error") return reservation;

  return prisma
    .$transaction(async (tx) => {
      const policy = await readPolicy(tx);
      await lockSecurityUser(tx, candidate.userId);
      const user = await tx.user.findUnique({ where: { id: candidate.userId }, select: authUserSelect });
      const challenge = await tx.loginChallenge.findUnique({ where: { id: candidate.id } });
      const now = new Date();
      if (
        !user ||
        !challenge ||
        challenge.purpose !== "VERIFY_LOGIN" ||
        loginPurpose(user, policy.mode) !== "VERIFY_LOGIN" ||
        !challengeIsLive(challenge, user, now)
      ) {
        return securityError("CHALLENGE_EXPIRED");
      }
      if (!(await consumeActiveFactor(tx, user, method, code, now)))
        return failChallenge(tx, challenge, context, reservation.exhausted);

      await tx.loginChallenge.update({ where: { id: challenge.id }, data: { consumedAt: now } });
      if (method === "recovery") await recordSecurityEvent(tx, "RECOVERY_CODE_USED", context, user.id);
      await recordSecurityEvent(tx, "TWO_FACTOR_VERIFY_SUCCESS", context, user.id);
      await recordSecurityEvent(tx, "LOGIN_SUCCESS", context, user.id);
      return authenticated(user, policy.generation, method);
    })
    .catch((error: unknown) => {
      if (error instanceof TwoFactorKeyError) return securityError("UNAVAILABLE");
      throw error;
    });
}

export async function exchangeEnrollment(token: string | null | undefined, context: SecurityContext) {
  if (!(await checkIpLimit("enrollment", context))) return securityError("RATE_LIMITED");
  const candidate = await findChallenge(token);
  if (!candidate) return securityError("CHALLENGE_EXPIRED");
  return prisma.$transaction(async (tx) => {
    const policy = await readPolicy(tx);
    await lockSecurityUser(tx, candidate.userId);
    const user = await tx.user.findUnique({ where: { id: candidate.userId }, select: authUserSelect });
    const challenge = await tx.loginChallenge.findUnique({ where: { id: candidate.id } });
    const now = new Date();
    if (
      !user?.security?.secret ||
      user.security.resetRequired ||
      !challenge ||
      challenge.purpose !== "EXCHANGE" ||
      !challengeIsLive(challenge, user, now)
    ) {
      return securityError("CHALLENGE_EXPIRED");
    }
    await tx.loginChallenge.update({ where: { id: challenge.id }, data: { consumedAt: now } });
    await recordSecurityEvent(tx, "LOGIN_SUCCESS", context, user.id);
    return authenticated(user, policy.generation, "totp");
  });
}

type ActivationState = Pick<SecurityActivation, "userId" | "sessionVersion" | "expiresAt" | "consumedAt" | "revokedAt">;

function validActivation(
  activation: ActivationState | null | undefined,
  user: { id: number; security: { sessionVersion: number } | null },
  now: Date,
) {
  return Boolean(
    activation &&
      activation.userId === user.id &&
      activation.sessionVersion === versionOf(user) &&
      !activation.consumedAt &&
      !activation.revokedAt &&
      activation.expiresAt > now,
  );
}

export async function issueActivation(tx: Prisma.TransactionClient, userId: number, sessionVersion: number, now: Date) {
  const token = createToken();
  await tx.securityActivation.updateMany({
    where: { userId, consumedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  await tx.securityActivation.create({
    data: { userId, sessionVersion, tokenHash: hashValue(token), expiresAt: new Date(now.getTime() + ACTIVATION_MS) },
  });
  return token;
}

type StartEnrollmentInput = {
  token?: string | null;
  userId?: number;
  password?: string;
  activationCode?: string;
  context: SecurityContext;
};

export async function startEnrollment({ token, userId, password, activationCode, context }: StartEnrollmentInput) {
  if (!(await checkIpLimit("enrollment", context))) return securityError("RATE_LIMITED");
  const candidate = await findChallenge(token);
  if ((token && !candidate) || (!candidate && !userId)) return securityError("CHALLENGE_EXPIRED");
  const enrollmentUserId = candidate?.userId ?? userId;
  if (!enrollmentUserId || (userId && enrollmentUserId !== userId)) return securityError("CHALLENGE_EXPIRED");
  if (!(await checkAccountLimit("enrollment", enrollmentUserId))) return securityError("RATE_LIMITED");

  let passwordHash: string | null | undefined;
  if (!candidate) {
    if (!(await checkIpLimit("password", context)) || !(await checkAccountLimit("password", enrollmentUserId)))
      return securityError("RATE_LIMITED");
    const user = await prisma.user.findUnique({
      where: { id: enrollmentUserId },
      select: { passwordHash: true, is_deleted: true },
    });
    passwordHash = user?.is_deleted ? null : user?.passwordHash;
    if (!(await passwordMatches(password ?? "", passwordHash))) return securityError("INVALID_CREDENTIALS");
  }

  const providedActivation = activationCode?.trim();
  const activationHash = tokenHash(providedActivation);
  const result = await prisma
    .$transaction(async (tx) => {
      const policy = await readPolicy(tx);
      await lockSecurityUser(tx, enrollmentUserId);
      const user = await tx.user.findUnique({ where: { id: enrollmentUserId }, select: authUserSelect });
      if (!user || user.is_deleted || user.security?.secret) return securityError("FORBIDDEN");
      const now = new Date();
      const existing = candidate ? await tx.loginChallenge.findUnique({ where: { id: candidate.id } }) : null;
      if (
        candidate &&
        (!existing || existing.attempts >= MAX_CHALLENGE_ATTEMPTS || !challengeIsLive(existing, user, now))
      )
        return securityError("CHALLENGE_EXPIRED");
      if (!candidate && user.passwordHash !== passwordHash) return securityError("INVALID_CREDENTIALS");
      if (existing?.purpose === "ENROLL_LOGIN") {
        if (loginPurpose(user, policy.mode) !== "ENROLL_LOGIN") return securityError("CHALLENGE_EXPIRED");
      } else if ((existing && existing.purpose !== "ENROLL_PROFILE") || userId !== user.id) {
        return securityError("CHALLENGE_EXPIRED");
      }
      const prior = existing
        ? await tx.twoFactorEnrollment.findUnique({
            where: { challengeId: existing.id },
            include: { activation: true },
          })
        : null;
      const requiresActivation = needsActivation(user);
      if (existing?.purpose !== "ENROLL_LOGIN" && policy.mode !== "OPTIONAL" && !requiresActivation)
        return securityError("FORBIDDEN");
      if (existing?.purpose !== "ENROLL_LOGIN" && policy.mode === "REQUIRED") return securityError("FORBIDDEN");

      let activation = null;
      if (requiresActivation) {
        activation = activationHash
          ? await tx.securityActivation.findUnique({ where: { tokenHash: activationHash } })
          : prior?.activation;
        if (!validActivation(activation, user, now))
          return securityError(providedActivation ? "INVALID_ACTIVATION" : "ACTIVATION_REQUIRED");
      }
      const pending = existing
        ? { challenge: existing, token: token as string }
        : await createChallenge(tx, user.id, "ENROLL_PROFILE", versionOf(user), now);
      const binding = enrollmentSecretBinding(user.id, pending.challenge.id);
      const label = (user.email ?? user.name ?? String(user.id)).replaceAll(":", " ").slice(0, 120);
      if (prior && prior.expiresAt > now && prior.activationId === (activation?.id ?? null)) {
        return {
          type: "enrollment" as const,
          secret: decryptSecret(prior.secret, binding),
          token: pending.token,
          expiresAt: prior.expiresAt,
          label,
        };
      }
      const secret = createTotpSecret();
      const data = {
        secret: encryptSecret(secret, binding),
        activationId: activation?.id ?? null,
        expiresAt: pending.challenge.expiresAt,
      };
      await tx.twoFactorEnrollment.upsert({
        where: { challengeId: pending.challenge.id },
        create: { challengeId: pending.challenge.id, ...data },
        update: data,
      });
      return { type: "enrollment" as const, secret, token: pending.token, expiresAt: data.expiresAt, label };
    })
    .catch((error: unknown) => {
      if (error instanceof TwoFactorKeyError) return securityError("UNAVAILABLE");
      throw error;
    });

  if (result.type === "error") return result;
  const { label, ...enrollment } = result;
  return { ...enrollment, qrDataUrl: await renderEnrollmentQr(enrollment.secret, label) };
}

export async function confirmEnrollment(
  token: string | null | undefined,
  code: string,
  context: SecurityContext,
  userId?: number,
) {
  if (!(await checkIpLimit("factor", context))) return securityError("RATE_LIMITED");
  const candidate = await findChallenge(token);
  if (
    !candidate ||
    (candidate.purpose !== "ENROLL_PROFILE" && candidate.purpose !== "ENROLL_LOGIN") ||
    (userId && candidate.userId !== userId) ||
    (candidate.purpose === "ENROLL_PROFILE" && candidate.userId !== userId)
  )
    return securityError("CHALLENGE_EXPIRED");
  const reservation = await reserveChallengeAttempt(candidate);
  if (reservation.type === "error") return reservation;

  return prisma
    .$transaction(async (tx) => {
      const policy = await readPolicy(tx);
      await lockSecurityUser(tx, candidate.userId);
      const user = await tx.user.findUnique({ where: { id: candidate.userId }, select: authUserSelect });
      const challenge = await tx.loginChallenge.findUnique({
        where: { id: candidate.id },
        include: { enrollment: { include: { activation: true } } },
      });
      const now = new Date();
      const enrollment = challenge?.enrollment;
      if (
        !user ||
        user.security?.secret ||
        !challenge ||
        !enrollment ||
        enrollment.expiresAt <= now ||
        !challengeIsLive(challenge, user, now)
      ) {
        return securityError("CHALLENGE_EXPIRED");
      }
      if (challenge.purpose === "ENROLL_LOGIN") {
        if (loginPurpose(user, policy.mode) !== "ENROLL_LOGIN") return securityError("CHALLENGE_EXPIRED");
      } else if (
        challenge.purpose !== "ENROLL_PROFILE" ||
        userId !== user.id ||
        policy.mode === "REQUIRED" ||
        (policy.mode === "DISABLED" && !needsActivation(user))
      ) {
        return securityError("CHALLENGE_EXPIRED");
      }
      if (needsActivation(user) && !validActivation(enrollment.activation, user, now))
        return securityError("ACTIVATION_REQUIRED");

      const secret = decryptSecret(enrollment.secret, enrollmentSecretBinding(user.id, challenge.id));
      const timeStep = await matchedTotpTimeStep(secret, code, now);
      if (timeStep === null) return failChallenge(tx, challenge, context, reservation.exhausted);

      if (enrollment.activationId)
        await tx.securityActivation.update({ where: { id: enrollment.activationId }, data: { consumedAt: now } });
      await tx.loginChallenge.update({ where: { id: challenge.id }, data: { consumedAt: now } });
      await tx.twoFactorEnrollment.delete({ where: { challengeId: challenge.id } });
      const security = await revokeUserSecurity(tx, user.id, user.id, context);
      await tx.userSecurity.update({
        where: { userId: user.id },
        data: {
          secret: encryptSecret(secret, activeSecretBinding(user.id)),
          enabledAt: now,
          lastTimeStep: timeStep,
          resetRequired: false,
        },
      });
      const codes = createRecoveryCodes();
      await replaceRecoveryCodes(tx, user.id, codes);
      const exchange = await createChallenge(tx, user.id, "EXCHANGE", security.sessionVersion, now);
      await recordSecurityEvent(tx, "TWO_FACTOR_ENABLED", context, user.id);
      await recordSecurityEvent(tx, "TWO_FACTOR_VERIFY_SUCCESS", context, user.id);
      return {
        type: "confirmed" as const,
        codes,
        completeToken: exchange.token,
        expiresAt: exchange.challenge.expiresAt,
      };
    })
    .catch((error: unknown) => {
      if (error instanceof TwoFactorKeyError) return securityError("UNAVAILABLE");
      throw error;
    });
}
