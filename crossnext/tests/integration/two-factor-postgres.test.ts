import { createHash, randomUUID } from "node:crypto";
import { hash } from "bcrypt";
import { generate } from "otplib";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import {
  completeLogin,
  confirmEnrollment,
  exchangeEnrollment,
  loginPassword,
  manageAdminSecurity,
  manageOwnSecurity,
  startEnrollment,
  validateSessionClaims,
} from "@/lib/two-factor";
import { operatorIssueActivation } from "@/lib/two-factor/admin";

const { fixtureUrl, password, now } = vi.hoisted(() => ({
  fixtureUrl: process.env.MEGACROSS_2FA_TEST_DATABASE_URL,
  password: "2FA fixture password! 317",
  now: Math.floor(Date.now() / 30_000) * 30_000 + 1_000,
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  if (fixtureUrl) {
    const url = new URL(fixtureUrl);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("_test")) {
      throw new Error("MEGACROSS_2FA_TEST_DATABASE_URL must identify a disposable loopback database ending in _test");
    }
  }
  return {
    prisma: new PrismaClient({
      adapter: new PrismaPg({ connectionString: fixtureUrl ?? "postgresql://localhost:1/unconfigured_test" }),
    }),
  };
});

const context = { ip: null, userAgent: "2FA integration tests" };

function expectType<T extends { type: string }, Type extends T["type"]>(
  result: T,
  type: Type,
): asserts result is Extract<T, { type: Type }> {
  expect(result.type).toBe(type);
}

function at(seconds: number) {
  vi.setSystemTime(now + seconds * 1000);
}

function otp(secret: string, offsetSeconds = 0) {
  return generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSeconds });
}

describe.skipIf(!fixtureUrl)("2FA on PostgreSQL", () => {
  let accounts: number[];

  beforeEach(async () => {
    accounts = [];
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
    await prisma.securityRateLimit.deleteMany();
    await setMode("OPTIONAL");
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: accounts } } });
    await setMode("OPTIONAL");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  function setMode(mode: "DISABLED" | "OPTIONAL" | "REQUIRED", generation = 0) {
    const requiredGeneration = mode === "REQUIRED" ? generation : 0;
    return prisma.twoFactorPolicy.upsert({
      where: { id: 1 },
      update: { mode, generation, requiredGeneration, optionalGeneration: 0 },
      create: { id: 1, mode, generation, requiredGeneration, optionalGeneration: 0 },
    });
  }

  async function createAccount(role: "USER" | "EDITOR" | "ADMIN" = "USER") {
    const name = `two-factor-${randomUUID()}`;
    const account = await prisma.user.create({
      data: {
        name,
        email: `${name}@example.test`,
        passwordHash: await hash(password, 4),
        role: { connectOrCreate: { where: { code: role }, create: { code: role } } },
      },
    });
    accounts.push(account.id);
    if (role === "ADMIN") {
      const permission = await prisma.permission.upsert({
        where: { code: "admin:access" },
        create: { code: "admin:access" },
        update: {},
      });
      const assignment = { roleId: account.roleId, permissionId: permission.id };
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: assignment },
        create: assignment,
        update: {},
      });
    }
    return { id: account.id, name, email: `${name}@example.test` };
  }

  async function signInChallenge(login: string, purpose: "verify" | "enroll") {
    const result = await loginPassword(login, password, context);
    expectType(result, "challenge");
    expect(result.purpose).toBe(purpose);
    return result.token;
  }

  async function enroll(login: string, activationCode?: string) {
    const challenge = await signInChallenge(login, "enroll");
    const start = await startEnrollment({ token: challenge, context, activationCode });
    expectType(start, "enrollment");
    const acceptedCode = await otp(start.secret);
    const confirmed = await confirmEnrollment(start.token, acceptedCode, context);
    expectType(confirmed, "confirmed");
    const loginResult = await exchangeEnrollment(confirmed.completeToken, context);
    expectType(loginResult, "user");
    return { ...start, ...confirmed, login: loginResult, acceptedCode };
  }

  async function activateAdmin() {
    const admin = await createAccount("ADMIN");
    const issued = await operatorIssueActivation({ userId: admin.id, context });
    expectType(issued, "updated");
    const started = await startEnrollment({
      userId: admin.id,
      context,
      password,
      activationCode: issued.activationCode,
    });
    expectType(started, "enrollment");
    const confirmed = await confirmEnrollment(started.token, await otp(started.secret), context, admin.id);
    expectType(confirmed, "confirmed");
    const login = await exchangeEnrollment(confirmed.completeToken, context);
    expectType(login, "user");
    return { ...admin, secret: started.secret, session: login.user };
  }

  it("preserves password login for existing unenrolled users and checks current policy on their sessions", async () => {
    const account = await createAccount();
    expectType(await loginPassword(account.name, "Wrong password", context), "error");
    await setMode("DISABLED");
    const legacyLogin = await loginPassword(account.email.toUpperCase(), password, context);
    expectType(legacyLogin, "user");
    expect(legacyLogin.user.assurance).toBe("password");
    await expect(validateSessionClaims(legacyLogin.user)).resolves.toMatchObject({ id: account.id });
    await setMode("REQUIRED", 1);
    await expect(validateSessionClaims(legacyLogin.user)).resolves.toBeNull();
    await signInChallenge(account.name, "enroll");
    await prisma.twoFactorPolicy.update({ where: { id: 1 }, data: { mode: "OPTIONAL", generation: 2 } });
    await expect(validateSessionClaims(legacyLogin.user)).resolves.toBeNull();
  });

  it("requires a verified first-login enrollment, issues the recovery set and exchanges it once", async () => {
    await setMode("REQUIRED", 1);
    const account = await createAccount();
    const original = await signInChallenge(account.name, "enroll");
    expectType(await completeLogin(original, "totp", "123456", context), "error");
    const start = await startEnrollment({ token: original, context });
    expectType(start, "enrollment");
    expect(start.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    const previousCodes = await Promise.all([-30, 0, 30].map((offset) => otp(start.secret, offset)));
    const wrongCode = ["000000", "123456", "222222", "999999"].find((code) => !previousCodes.includes(code));
    if (!wrongCode) throw new Error("Could not select an invalid fixture TOTP");
    expectType(await confirmEnrollment(start.token, wrongCode, context), "error");
    at(301);
    expectType(await confirmEnrollment(start.token, await otp(start.secret), context), "error");
    const active = await enroll(account.name);
    expect(active.codes).toHaveLength(10);
    expect(new Set(active.codes).size).toBe(10);
    expect(active.login.user.assurance).toBe("totp");
    expect(JSON.stringify(active.login.user).includes(active.secret)).toBe(false);
    expect(JSON.stringify(active.login.user).includes(active.codes[0])).toBe(false);
    const security = await prisma.userSecurity.findUniqueOrThrow({ where: { userId: account.id } });
    expect(security.secret?.startsWith("v1.")).toBe(true);
    const codes = await prisma.recoveryCode.findMany({ where: { userId: account.id } });
    expect(codes.every(({ codeHash }) => /^[a-f0-9]{64}$/.test(codeHash))).toBe(true);
    expectType(await exchangeEnrollment(active.completeToken, context), "error");
    await expect(validateSessionClaims(active.login.user)).resolves.toMatchObject({ id: account.id });
  });

  it("lets an ordinary user enable and disable in OPTIONAL while preserving the active factor in DISABLED", async () => {
    const account = await createAccount();
    const passwordLogin = await loginPassword(account.name, password, context);
    expectType(passwordLogin, "user");
    const profile = await startEnrollment({ userId: account.id, password, context });
    expectType(profile, "enrollment");
    const confirmed = await confirmEnrollment(profile.token, await otp(profile.secret), context, account.id);
    expectType(confirmed, "confirmed");
    const login = await exchangeEnrollment(confirmed.completeToken, context);
    expectType(login, "user");
    await expect(validateSessionClaims(passwordLogin.user)).resolves.toBeNull();

    await setMode("DISABLED", 1);
    expectType(await loginPassword(account.name, password, context), "user");
    expect(await prisma.recoveryCode.count({ where: { userId: account.id } })).toBe(10);
    await setMode("REQUIRED", 2);
    at(30);
    const disable = {
      userId: account.id,
      password,
      context,
      operation: "disable" as const,
      code: await otp(profile.secret),
    };
    expect(await manageOwnSecurity(disable)).toMatchObject({ type: "error", code: "POLICY_CONFLICT" });
    await setMode("OPTIONAL", 3);
    await signInChallenge(account.name, "verify");
    expectType(await manageOwnSecurity(disable), "updated");
    await expect(validateSessionClaims(login.user)).resolves.toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: account.id } })).toBe(0);
    expectType(await loginPassword(account.name, password, context), "user");
  });

  it("allows one concurrent challenge completion and rejects a reused authenticator time step", async () => {
    await setMode("REQUIRED", 1);
    const account = await createAccount();
    const active = await enroll(account.name);
    const enrollmentReplay = await signInChallenge(account.name, "verify");
    expectType(await completeLogin(enrollmentReplay, "totp", active.acceptedCode, context), "error");
    at(30);
    const challenge = await signInChallenge(account.name, "verify");
    const currentCode = await otp(active.secret);
    const results = await Promise.all([0, 1].map(() => completeLogin(challenge, "totp", currentCode, context)));
    expect(results.map((result) => result.type).sort()).toEqual(["error", "user"]);
    const nextChallenge = await signInChallenge(account.name, "verify");
    expectType(await completeLogin(nextChallenge, "totp", currentCode, context), "error");
  });

  it("persists failed attempts, rejects an exhausted challenge and expires a fresh challenge", async () => {
    await setMode("REQUIRED", 1);
    const account = await createAccount();
    const active = await enroll(account.name);
    const challenge = await signInChallenge(account.name, "verify");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expectType(await completeLogin(challenge, "totp", active.acceptedCode, context), "error");
    }
    const tokenHash = createHash("sha256").update(challenge).digest("hex");
    const row = await prisma.loginChallenge.findUnique({ where: { tokenHash } });
    expect(row?.attempts).toBe(5);
    at(30);
    expectType(await completeLogin(challenge, "totp", await otp(active.secret), context), "error");
    at(330);
    const expires = await signInChallenge(account.name, "verify");
    at(631);
    expectType(await completeLogin(expires, "totp", await otp(active.secret), context), "error");
  });

  it("keeps the challenge attempt when factor verification cannot decrypt its stored secret", async () => {
    await setMode("REQUIRED", 1);
    const account = await createAccount();
    const active = await enroll(account.name);
    at(30);
    const challenge = await signInChallenge(account.name, "verify");
    const code = await otp(active.secret);
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64"));
    expect(await completeLogin(challenge, "totp", code, context)).toMatchObject({ type: "error", code: "UNAVAILABLE" });
    const tokenHash = createHash("sha256").update(challenge).digest("hex");
    const row = await prisma.loginChallenge.findUniqueOrThrow({ where: { tokenHash } });
    expect(row.attempts).toBe(1);
    expect(row.consumedAt).toBeNull();
    vi.stubEnv("TWO_FACTOR_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    expectType(await completeLogin(challenge, "totp", code, context), "user");
  });

  it("shares a finite factor attempt budget between login aliases and separate challenges", async () => {
    await setMode("REQUIRED", 1);
    const account = await createAccount();
    const active = await enroll(account.name);
    const first = await signInChallenge(account.name, "verify");
    const second = await signInChallenge(account.email, "verify");
    for (const [challenge, attempts] of [
      [first, 5],
      [second, 4],
    ] as const) {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        expectType(await completeLogin(challenge, "totp", active.acceptedCode, context), "error");
      }
    }
    const key = `factor:account:${account.id}`;
    const limit = await prisma.securityRateLimit.findUniqueOrThrow({ where: { key } });
    expect(limit.attempts).toBe(10);
    at(30);
    const third = await signInChallenge(account.name, "verify");
    const currentCode = await otp(active.secret);
    expect(await completeLogin(third, "totp", currentCode, context)).toMatchObject({ code: "RATE_LIMITED" });
    const after = await prisma.securityRateLimit.findUniqueOrThrow({ where: { key } });
    expect(after.expiresAt).toEqual(limit.expiresAt);
    await prisma.securityRateLimit.update({ where: { key }, data: { expiresAt: new Date(0) } });
    expectType(await completeLogin(third, "totp", currentCode, context), "user");
  });

  it("consumes one recovery code under concurrency and invalidates the old set after regeneration", async () => {
    await setMode("REQUIRED", 1);
    const account = await createAccount();
    const active = await enroll(account.name);
    at(30);
    const first = await signInChallenge(account.name, "verify");
    const second = await signInChallenge(account.email, "verify");
    const results = await Promise.all(
      [first, second].map((token) => completeLogin(token, "recovery", active.codes[0], context)),
    );
    expect(results.map((result) => result.type).sort()).toEqual(["error", "user"]);
    const usedCodes = await prisma.recoveryCode.count({ where: { userId: account.id, usedAt: { not: null } } });
    expect(usedCodes).toBe(1);
    const regenerated = await manageOwnSecurity({
      userId: account.id,
      password,
      code: await otp(active.secret),
      operation: "regenerate",
      context,
    });
    expectType(regenerated, "updated");
    expect(regenerated.codes).toHaveLength(10);
    const challenge = await signInChallenge(account.name, "verify");
    expectType(await completeLogin(challenge, "recovery", active.codes[1], context), "error");
  });

  it("declines an unauthorized administrative reset and rejects revoked sessions in every policy mode", async () => {
    await setMode("REQUIRED", 1);
    const target = await createAccount();
    const actor = await createAccount();
    const active = await enroll(target.name);
    const denied = await manageAdminSecurity({
      actorId: actor.id,
      targetId: target.id,
      operation: "reset",
      password,
      code: active.acceptedCode,
      context,
    });
    expectType(denied, "error");
    await expect(validateSessionClaims(active.login.user)).resolves.toMatchObject({ id: target.id });
    await prisma.userSecurity.update({ where: { userId: target.id }, data: { sessionVersion: { increment: 1 } } });
    await expect(validateSessionClaims(active.login.user)).resolves.toBeNull();
    await setMode("DISABLED", 2);
    await expect(validateSessionClaims(active.login.user)).resolves.toBeNull();
  });

  it("changes policy and resets an eligible user's factor after separate valid administrator step-ups", async () => {
    const admin = await activateAdmin();
    at(30);
    const change = await manageAdminSecurity({
      actorId: admin.id,
      operation: "policy",
      mode: "REQUIRED",
      password,
      code: await otp(admin.secret),
      context,
    });
    expectType(change, "updated");
    const target = await createAccount();
    const active = await enroll(target.name);
    const pendingLogin = await signInChallenge(target.name, "verify");
    const resetRequest = { actorId: admin.id, targetId: target.id, operation: "reset" as const, password, context };
    expectType(await manageAdminSecurity({ ...resetRequest, code: await otp(admin.secret) }), "error");
    await expect(validateSessionClaims(active.login.user)).resolves.toMatchObject({ id: target.id });
    at(60);
    const reset = await manageAdminSecurity({ ...resetRequest, code: await otp(admin.secret) });
    expectType(reset, "updated");
    await expect(validateSessionClaims(active.login.user)).resolves.toBeNull();
    expectType(await completeLogin(pendingLogin, "recovery", active.codes[0], context), "error");
    expect(await prisma.recoveryCode.count({ where: { userId: target.id } })).toBe(0);
    const recoveryChallenge = await signInChallenge(target.name, "enroll");
    expect(await startEnrollment({ token: recoveryChallenge, context })).toMatchObject({
      type: "error",
      code: "ACTIVATION_REQUIRED",
    });
    const restored = await enroll(target.name, reset.activationCode);
    await expect(validateSessionClaims(restored.login.user)).resolves.toMatchObject({ id: target.id });
    const events = await prisma.securityAuditLog.findMany({ where: { actorId: admin.id }, select: { event: true } });
    expect(events.map(({ event }) => event)).toEqual(
      expect.arrayContaining([
        "TWO_FACTOR_POLICY_CHANGED",
        "TWO_FACTOR_RESET",
        "TWO_FACTOR_ACTIVATION_ISSUED",
        "SESSIONS_REVOKED",
      ]),
    );
  });

  it("recovers the sole administrator through operator authorization and a new authenticator", async () => {
    const admin = await activateAdmin();
    await setMode("REQUIRED", 1);
    const webReset = { actorId: admin.id, targetId: admin.id, operation: "reset" as const, password, context };
    at(30);
    expectType(await manageAdminSecurity({ ...webReset, code: await otp(admin.secret) }), "error");
    await expect(validateSessionClaims(admin.session)).resolves.toMatchObject({ id: admin.id });
    const reset = await operatorIssueActivation({ userId: admin.id, reset: true, context });
    expectType(reset, "updated");
    await expect(validateSessionClaims(admin.session)).resolves.toBeNull();
    const restored = await enroll(admin.name, reset.activationCode);
    expect(restored.secret === admin.secret).toBe(false);
    await expect(validateSessionClaims(restored.login.user)).resolves.toMatchObject({ id: admin.id });
    const events = await prisma.securityAuditLog.findMany({
      where: { userId: admin.id, actorId: null },
      select: { event: true },
    });
    expect(events.map(({ event }) => event)).toEqual(
      expect.arrayContaining(["TWO_FACTOR_RESET", "TWO_FACTOR_ACTIVATION_ISSUED"]),
    );
  });
});
