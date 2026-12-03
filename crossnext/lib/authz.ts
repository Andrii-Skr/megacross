import type { Role } from "@prisma/client";
import { prisma } from "@/lib/db";

type RoleLike = Role | string;

// ----- Roles -----
export function hasRole(userRole: RoleLike | null | undefined, required: RoleLike | RoleLike[]) {
  if (!userRole) return false;
  const userStr = String(userRole);
  const req = Array.isArray(required) ? required : [required];
  return req.some((r) => String(r) === userStr);
}

export function requireRole<T extends { role?: RoleLike | null }>(
  user: T | null | undefined,
  required: RoleLike | RoleLike[],
) {
  if (!user || !hasRole(user.role ?? null, required)) {
    const err = new Error("Forbidden");
    (err as Error & { status?: number }).status = 403;
    throw err;
  }
}

// ----- Permissions -----
export const Permissions = {
  AdminAccess: "admin:access",
  PendingReview: "pending:review",
  DictionaryWrite: "dictionary:write",
  TagsAdminAccess: "tags:admin",
  TagsWrite: "tags:write",
  StatsAdmin: "stats:admin",
} as const;

export type PermissionCode = (typeof Permissions)[keyof typeof Permissions];

export async function getRolePermissions(role: RoleLike | null | undefined): Promise<ReadonlySet<PermissionCode>> {
  if (!role) return new Set();

  try {
    const roleRow = await prisma.roleDb.findUnique({
      where: { code: role as Role },
      select: { permissions: { select: { permission: { select: { code: true } } } } },
    });
    return new Set(roleRow?.permissions.map(({ permission }) => permission.code as PermissionCode));
  } catch (error) {
    console.error("Could not read role permissions", error);
    return new Set();
  }
}

export async function hasPermissionAsync(
  userRole: RoleLike | null | undefined,
  required: PermissionCode | PermissionCode[],
) {
  if (!userRole) return false;
  const granted = await getRolePermissions(userRole);
  const req = Array.isArray(required) ? required : [required];
  return req.every((p) => granted.has(p));
}

export async function requirePermissionAsync<T extends { role?: RoleLike | null }>(
  user: T | null | undefined,
  required: PermissionCode | PermissionCode[],
) {
  if (!user || !(await hasPermissionAsync(user.role ?? null, required))) {
    const err = new Error("Forbidden");
    (err as Error & { status?: number }).status = 403;
    throw err;
  }
}
