import "server-only";

import type { Prisma } from "@prisma/client";
import { hasPermissionAsync, Permissions } from "@/lib/authz";
import { prisma } from "@/lib/prisma";
import { isScanwordist } from "@/lib/roles";
import { getNumericUserId } from "@/lib/user";

type ScanwordUser = { id?: string | number | null; role?: string | null } | null;

export async function canAccessScanwordWorkspace(role: string | null | undefined) {
  return isScanwordist(role) || hasPermissionAsync(role, Permissions.AdminAccess);
}

export function scanwordIssueScope(user: ScanwordUser): Prisma.IssueWhereInput {
  if (!isScanwordist(user?.role)) return {};
  const userId = getNumericUserId(user);
  return userId == null ? { id: { in: [] } } : { createdBy: userId, edition: { deletedAt: null } };
}

export function parseScanwordId(value: unknown): bigint | null {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!/^\d+$/u.test(text)) return null;
  const id = BigInt(text);
  return id > 0n && id <= 9223372036854775807n ? id : null;
}

export async function canAccessScanwordIssue(user: ScanwordUser, id: bigint) {
  if (!isScanwordist(user?.role)) return canAccessScanwordWorkspace(user?.role);
  const issue = await prisma.issue.findFirst({
    where: { id, ...scanwordIssueScope(user), deletedAt: null },
    select: { id: true },
  });
  return Boolean(issue);
}

export async function canAccessScanwordJob(user: ScanwordUser, id: bigint) {
  if (!isScanwordist(user?.role)) return canAccessScanwordWorkspace(user?.role);
  const job = await prisma.scanwordFillJob.findFirst({
    where: { id, issue: { ...scanwordIssueScope(user), deletedAt: null } },
    select: { id: true },
  });
  return Boolean(job);
}
