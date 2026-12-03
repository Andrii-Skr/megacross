import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcrypt";
import { generate } from "otplib";
import { activeSecretBinding, createTotpSecret, encryptSecret } from "../../lib/two-factor/crypto";

const fixtureUrl = process.env.MEGACROSS_2FA_E2E_DATABASE_URL;
const baseURL = process.env.MEGACROSS_2FA_E2E_BASE_URL ?? "http://localhost:3000";
const chromiumPath = process.env.MEGACROSS_2FA_CHROMIUM_PATH;
const password = "2FA browser fixture password! 317";

test.use({
  trace: "off",
  screenshot: "off",
  video: "off",
  ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
});

async function signIn(page: Page, login: string) {
  await page.goto("/en/auth/sign-in");
  await page.getByLabel(/login/i).fill(login);
  await page.getByLabel(/^password$/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
}

function openFixtureDatabase() {
  if (!fixtureUrl) throw new Error("2FA browser fixture database is required");
  const database = new URL(fixtureUrl);
  const loopback = ["127.0.0.1", "localhost", "[::1]"];
  if (!loopback.includes(database.hostname) || !database.pathname.endsWith("_test")) {
    throw new Error("2FA browser fixtures require a dedicated loopback database ending in _test");
  }
  if (!loopback.includes(new URL(baseURL).hostname)) throw new Error("2FA browser fixtures require a loopback app");
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: fixtureUrl }) });
}

function requireTwoFactor(prisma: PrismaClient) {
  return prisma.twoFactorPolicy.upsert({
    where: { id: 1 },
    update: { mode: "REQUIRED", generation: 1, requiredGeneration: 1 },
    create: { id: 1, mode: "REQUIRED", generation: 1, requiredGeneration: 1 },
  });
}

async function cleanFixtures(prisma: PrismaClient, userIds: number[]) {
  try {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.twoFactorPolicy.updateMany({
      where: { id: 1 },
      data: { mode: "OPTIONAL", generation: 0, requiredGeneration: 0, optionalGeneration: 0 },
    });
  } finally {
    await prisma.$disconnect();
  }
}

async function completeTotpSignIn(page: Page, login: string, secret: string, offsetSeconds = 0) {
  await signIn(page, login);
  await expect(page).toHaveURL(/\/en\/auth\/verify(?:\?|$)/);
  const code = await generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSeconds });
  await page.getByLabel("Authenticator code").fill(code);
  await page.getByRole("button", { name: "Verify code" }).click();
  await expect(page).not.toHaveURL(/\/auth\//);
}

test.describe("2FA first login", () => {
  test.skip(!fixtureUrl, "Set MEGACROSS_2FA_E2E_DATABASE_URL to a dedicated loopback test database");
  test.describe.configure({ timeout: 60_000 });

  test("resumes enrollment at sign-in and accepts a recovery code on a different device", async ({ browser }) => {
    const prisma = openFixtureDatabase();
    const name = `two-factor-${randomUUID()}`;
    let userId: number | undefined;

    try {
      const account = await prisma.user.create({
        data: {
          name,
          passwordHash: await hash(password, 4),
          role: { connectOrCreate: { where: { code: "USER" }, create: { code: "USER" } } },
        },
      });
      userId = account.id;
      await requireTwoFactor(prisma);

      const interrupted = await browser.newContext({ baseURL });
      try {
        const page = await interrupted.newPage();
        await signIn(page, name);
        await expect(page).toHaveURL(/\/en\/auth\/enroll(?:\?|$)/);
        const protectedResponse = await page.request.get("/api/languages");
        expect(protectedResponse.status()).toBe(401);
        const session = await page.request.get("/api/auth/session");
        expect((await session.json()).user).toBeUndefined();
        await page.goto("/en/scanwords");
        await expect(page).toHaveURL(/\/en\/auth\/sign-in(?:\?|$)/);
      } finally {
        await interrupted.close();
      }

      const device = await browser.newContext({ baseURL });
      let recoveryCode: string;
      let secret: string;
      try {
        const page = await device.newPage();
        await signIn(page, name);
        await expect(page).toHaveURL(/\/en\/auth\/enroll(?:\?|$)/);
        await page.getByRole("button", { name: /^continue$/i }).click();
        const manualSecret = page.getByTestId("totp-manual-secret");
        await expect(manualSecret).toBeVisible();
        secret = (await manualSecret.textContent())?.replace(/\s/g, "") ?? "";
        const input = page.locator("input[autocomplete='one-time-code']");
        await expect(input).toBeVisible();
        await input.fill(await generate({ secret, epoch: Math.floor(Date.now() / 1000) - 30 }));
        await page.getByRole("button", { name: /verify|confirm/i }).click();

        const recovery = page.getByTestId("recovery-codes");
        await expect(recovery).toBeVisible();
        await expect(recovery.locator("li")).toHaveCount(10);
        recoveryCode = (await recovery.locator("li").first().textContent())?.trim() ?? "";
        expect(recoveryCode.length).toBeGreaterThan(0);
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          page.getByRole("button", { name: "Download .txt" }).click(),
        ]);
        expect(download.suggestedFilename()).toBe("crossnext-recovery-codes.txt");
        const downloaded = (await readFile(await download.path(), "utf8")).trim().split("\n");
        expect(downloaded.length === 10 && downloaded[0] === recoveryCode).toBe(true);
        await download.delete();
        await page.getByRole("button", { name: /^continue$/i }).click();
        await expect(page).not.toHaveURL(/\/auth\//);
        const session = await page.request.get("/api/auth/session");
        const sessionBody = await session.text();
        expect(JSON.parse(sessionBody).user.id).toBe(String(account.id));
        expect(sessionBody.includes(secret)).toBe(false);
        expect(sessionBody.includes(recoveryCode)).toBe(false);
      } finally {
        await device.close();
      }

      const newDevice = await browser.newContext({ baseURL });
      try {
        const page = await newDevice.newPage();
        await signIn(page, name);
        await expect(page).toHaveURL(/\/en\/auth\/verify(?:\?|$)/);
        await expect(page.locator("input[autocomplete='one-time-code']")).toBeFocused();
        await page.getByRole("button", { name: /use (a )?recovery code/i }).click();
        await page.getByLabel(/recovery code/i).fill(recoveryCode);
        await page.getByRole("button", { name: /verify|sign in/i }).click();
        await expect(page).not.toHaveURL(/\/auth\//);
        expect((await page.request.get("/api/languages")).status()).toBe(200);
        await page.goto("/en/profile/security");
        await expect(page.getByRole("heading", { name: "Security", exact: true })).toBeVisible();
        await expect(page.getByText("Recovery codes remaining").locator("xpath=following-sibling::dd[1]")).toHaveText(
          "9",
        );
        await expect(page.getByTestId("recovery-codes")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Disable two-factor authentication" })).toHaveCount(0);
      } finally {
        await newDevice.close();
      }
    } finally {
      await cleanFixtures(prisma, userId ? [userId] : []);
    }
  });

  test("revokes a user's session after admin reset and requires trusted re-enrollment", async ({ browser }) => {
    const prisma = openFixtureDatabase();
    const users: number[] = [];

    async function createEnrolledUser(role: "ADMIN" | "USER") {
      const name = `two-factor-${randomUUID()}`;
      const secret = createTotpSecret();
      const account = await prisma.user.create({
        data: {
          name,
          passwordHash: await hash(password, 4),
          role: { connectOrCreate: { where: { code: role }, create: { code: role } } },
        },
      });
      users.push(account.id);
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
      await prisma.userSecurity.create({
        data: {
          userId: account.id,
          enabledAt: new Date(),
          lastTimeStep: 0n,
          secret: encryptSecret(secret, activeSecretBinding(account.id)),
        },
      });
      return { id: account.id, name, secret };
    }

    try {
      const admin = await createEnrolledUser("ADMIN");
      const member = await createEnrolledUser("USER");
      await requireTwoFactor(prisma);
      const memberDevice = await browser.newContext({ baseURL });
      const adminDevice = await browser.newContext({ baseURL });
      try {
        const memberPage = await memberDevice.newPage();
        await completeTotpSignIn(memberPage, member.name, member.secret);
        expect((await memberPage.request.get("/api/languages")).status()).toBe(200);

        const adminPage = await adminDevice.newPage();
        await completeTotpSignIn(adminPage, admin.name, admin.secret, -30);
        await adminPage.goto("/en/admin?tab=users");
        await adminPage.getByRole("button", { name: "Reset 2FA" }).click();
        const dialog = adminPage.getByRole("dialog", { name: "Reset 2FA" });
        await dialog.getByLabel("Current password").fill(password);
        await dialog.getByLabel("Authenticator code").fill(await generate({ secret: admin.secret }));
        await dialog.getByRole("checkbox", { name: "I confirm this action." }).check();
        await dialog.getByRole("button", { name: "Reset 2FA" }).click();
        const activation = dialog.getByTestId("activation-code");
        await expect(activation).toBeVisible();
        const activationCode = (await activation.textContent())?.trim() ?? "";
        expect(activationCode.length).toBeGreaterThan(0);

        expect((await memberPage.request.get("/api/languages")).status()).toBe(401);
        const session = await memberPage.request.get("/api/auth/session");
        expect((await session.json()).user).toBeUndefined();
        await signIn(memberPage, member.name);
        await expect(memberPage).toHaveURL(/\/en\/auth\/enroll(?:\?|$)/);
        await memberPage.getByLabel("Activation code").fill(activationCode);
        await memberPage.getByRole("button", { name: "Continue" }).click();
        const secret = (await memberPage.getByTestId("totp-manual-secret").textContent())?.trim() ?? "";
        await memberPage.getByLabel("Authenticator code").fill(await generate({ secret }));
        await memberPage.getByRole("button", { name: "Verify code" }).click();
        await expect(memberPage.getByTestId("recovery-codes").locator("li")).toHaveCount(10);
        await memberPage.getByRole("button", { name: "Continue" }).click();
        await expect(memberPage).not.toHaveURL(/\/auth\//);
        expect((await memberPage.request.get("/api/languages")).status()).toBe(200);

        const audit = await prisma.securityAuditLog.findFirst({
          where: { actorId: admin.id, userId: member.id, event: "TWO_FACTOR_RESET" },
        });
        expect(audit?.event).toBe("TWO_FACTOR_RESET");
      } finally {
        await memberDevice.close();
        await adminDevice.close();
      }
    } finally {
      await cleanFixtures(prisma, users);
    }
  });
});
