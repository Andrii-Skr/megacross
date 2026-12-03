BEGIN;

-- CreateEnum
CREATE TYPE "TwoFactorMode" AS ENUM ('DISABLED', 'OPTIONAL', 'REQUIRED');

-- CreateEnum
CREATE TYPE "LoginChallengePurpose" AS ENUM ('VERIFY_LOGIN', 'ENROLL_LOGIN', 'ENROLL_PROFILE', 'EXCHANGE');

-- CreateEnum
CREATE TYPE "SecurityAuditEvent" AS ENUM ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'TWO_FACTOR_ENABLED', 'TWO_FACTOR_DISABLED', 'TWO_FACTOR_VERIFY_SUCCESS', 'TWO_FACTOR_VERIFY_FAILED', 'TWO_FACTOR_RESET', 'TWO_FACTOR_POLICY_CHANGED', 'RECOVERY_CODE_USED', 'RECOVERY_CODES_REGENERATED', 'SESSIONS_REVOKED', 'TWO_FACTOR_ACTIVATION_ISSUED');

-- CreateTable
CREATE TABLE "two_factor_policy" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "mode" "TwoFactorMode" NOT NULL DEFAULT 'OPTIONAL',
    "generation" INTEGER NOT NULL DEFAULT 0,
    "requiredGeneration" INTEGER NOT NULL DEFAULT 0,
    "optionalGeneration" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "two_factor_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_security" (
    "userId" INTEGER NOT NULL,
    "sessionVersion" INTEGER NOT NULL DEFAULT 0,
    "secret" TEXT,
    "enabledAt" TIMESTAMP(3),
    "lastTimeStep" BIGINT,
    "resetRequired" BOOLEAN NOT NULL DEFAULT false,
    "lastResetAt" TIMESTAMP(3),

    CONSTRAINT "user_security_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "login_challenges" (
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "purpose" "LoginChallengePurpose" NOT NULL,
    "sessionVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "login_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "two_factor_enrollments" (
    "challengeId" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "activationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "two_factor_enrollments_pkey" PRIMARY KEY ("challengeId")
);

-- CreateTable
CREATE TABLE "recovery_codes" (
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "codeHash" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_activations" (
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "sessionVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "security_activations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_rate_limits" (
    "key" VARCHAR(128) NOT NULL,
    "attempts" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "security_rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "security_audit_log" (
    "id" BIGSERIAL NOT NULL,
    "event" "SecurityAuditEvent" NOT NULL,
    "userId" INTEGER,
    "actorId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" VARCHAR(45),
    "userAgent" VARCHAR(384),
    "metadata" JSONB,

    CONSTRAINT "security_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "login_challenges_tokenHash_key" ON "login_challenges"("tokenHash");

-- CreateIndex
CREATE INDEX "login_challenges_userId_purpose_idx" ON "login_challenges"("userId", "purpose");

-- CreateIndex
CREATE INDEX "login_challenges_expiresAt_idx" ON "login_challenges"("expiresAt");

-- CreateIndex
CREATE INDEX "two_factor_enrollments_expiresAt_idx" ON "two_factor_enrollments"("expiresAt");

-- CreateIndex
CREATE INDEX "two_factor_enrollments_activationId_idx" ON "two_factor_enrollments"("activationId");

-- CreateIndex
CREATE INDEX "recovery_codes_userId_usedAt_idx" ON "recovery_codes"("userId", "usedAt");

-- CreateIndex
CREATE UNIQUE INDEX "recovery_codes_userId_codeHash_key" ON "recovery_codes"("userId", "codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "security_activations_tokenHash_key" ON "security_activations"("tokenHash");

-- CreateIndex
CREATE INDEX "security_activations_userId_idx" ON "security_activations"("userId");

-- CreateIndex
CREATE INDEX "security_activations_expiresAt_idx" ON "security_activations"("expiresAt");

-- CreateIndex
CREATE INDEX "security_rate_limits_expiresAt_idx" ON "security_rate_limits"("expiresAt");

-- CreateIndex
CREATE INDEX "security_audit_log_userId_createdAt_idx" ON "security_audit_log"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "security_audit_log_event_createdAt_idx" ON "security_audit_log"("event", "createdAt");

-- AddForeignKey
ALTER TABLE "user_security" ADD CONSTRAINT "user_security_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "login_challenges" ADD CONSTRAINT "login_challenges_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "two_factor_enrollments" ADD CONSTRAINT "two_factor_enrollments_challengeId_fkey" FOREIGN KEY ("challengeId") REFERENCES "login_challenges"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "two_factor_enrollments" ADD CONSTRAINT "two_factor_enrollments_activationId_fkey" FOREIGN KEY ("activationId") REFERENCES "security_activations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_activations" ADD CONSTRAINT "security_activations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "two_factor_policy" ADD CONSTRAINT "two_factor_policy_singleton_check" CHECK ("id" = 1);
ALTER TABLE "two_factor_policy" ADD CONSTRAINT "two_factor_policy_generation_check"
    CHECK ("requiredGeneration" BETWEEN 0 AND "generation" AND "optionalGeneration" BETWEEN 0 AND "generation");
ALTER TABLE "user_security" ADD CONSTRAINT "user_security_factor_state_check"
    CHECK (("secret" IS NULL AND "enabledAt" IS NULL AND "lastTimeStep" IS NULL)
        OR ("secret" IS NOT NULL AND "enabledAt" IS NOT NULL AND "lastTimeStep" IS NOT NULL AND NOT "resetRequired"));
ALTER TABLE "user_security" ADD CONSTRAINT "user_security_session_version_check" CHECK ("sessionVersion" >= 0);
ALTER TABLE "login_challenges" ADD CONSTRAINT "login_challenges_attempts_check" CHECK ("attempts" BETWEEN 0 AND 5);
ALTER TABLE "login_challenges" ADD CONSTRAINT "login_challenges_completion_check" CHECK ("consumedAt" IS NULL OR "revokedAt" IS NULL);
ALTER TABLE "security_activations" ADD CONSTRAINT "security_activations_completion_check" CHECK ("consumedAt" IS NULL OR "revokedAt" IS NULL);
ALTER TABLE "security_rate_limits" ADD CONSTRAINT "security_rate_limits_attempts_check" CHECK ("attempts" > 0);

INSERT INTO "two_factor_policy" ("id", "updatedAt") VALUES (1, CURRENT_TIMESTAMP);

COMMIT;
