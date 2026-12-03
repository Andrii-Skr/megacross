import { userInfo } from "node:os";
import { prisma } from "@/lib/db";
import { operatorIssueActivation } from "@/lib/two-factor/admin";

async function main() {
  const [rawId, flag, ...extra] = process.argv.slice(2);
  const userId = Number(rawId);
  if (
    !rawId ||
    !/^\d+$/u.test(rawId) ||
    !Number.isSafeInteger(userId) ||
    userId <= 0 ||
    userId > 2_147_483_647 ||
    (flag && flag !== "--reset-confirmed") ||
    extra.length
  ) {
    console.error("Usage: pnpm auth:operator <admin-user-id> [--reset-confirmed]");
    process.exitCode = 2;
    return;
  }
  if (!process.stdout.isTTY) {
    console.error("Run this command in an operator terminal to receive the activation code.");
    process.exitCode = 2;
    return;
  }

  const result = await operatorIssueActivation({
    userId,
    reset: flag === "--reset-confirmed",
    context: { ip: null, userAgent: `operator-cli:${userInfo().username}` },
  });
  if (result.type === "error") {
    console.error("Activation was not issued", result.code);
    process.exitCode = 1;
    return;
  }
  if (result.activationCode) process.stdout.write(`${result.activationCode}\n`);
}

void main()
  .catch(() => {
    console.error("Unable to issue the activation code.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
