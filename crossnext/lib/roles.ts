import type { Role } from "@prisma/client";

export type RoleLike = Role | string;

function normalizeRole(role: RoleLike | null | undefined): string | null {
  if (typeof role === "string") return role;
  if (role == null) return null;
  return String(role);
}

const ADMIN_ROLES: readonly string[] = ["ADMIN", "CHIEF_EDITOR", "CHIEF_EDITOR_PLUS"];
const USER_MANAGEMENT_ROLES: readonly string[] = ["ADMIN", "CHIEF_EDITOR_PLUS"];
const TAGS_ADMIN_ROLES: readonly string[] = ["ADMIN", "CHIEF_EDITOR_PLUS", "CHIEF_EDITOR"];

export function isScanwordist(role: RoleLike | null | undefined): boolean {
  return normalizeRole(role) === "SCANWORDIST";
}

export function canSeePending(role: RoleLike | null | undefined): boolean {
  return Boolean(normalizeRole(role)) && !isScanwordist(role);
}

export function canSeeAdmin(role: RoleLike | null | undefined): boolean {
  const r = normalizeRole(role);
  return !!r && ADMIN_ROLES.includes(r);
}

export function canSeeScanwords(role: RoleLike | null | undefined): boolean {
  return canSeeAdmin(role) || isScanwordist(role);
}

export function canManageUsers(role: RoleLike | null | undefined): boolean {
  const r = normalizeRole(role);
  return !!r && USER_MANAGEMENT_ROLES.includes(r);
}

export function canAdminTags(role: RoleLike | null | undefined): boolean {
  const r = normalizeRole(role);
  return !!r && TAGS_ADMIN_ROLES.includes(r);
}
