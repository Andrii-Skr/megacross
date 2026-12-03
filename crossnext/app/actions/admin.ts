"use server";

import { Prisma, type Role } from "@prisma/client";
import { hash } from "bcrypt";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getServerSession } from "next-auth";
import { getLocale } from "next-intl/server";
import { z } from "zod";
import { authOptions } from "@/auth";
import { actionError } from "@/lib/action-error";
import { baseRoles, resolveAllowedRoles } from "@/lib/admin/roles";
import { Permissions, requirePermissionAsync } from "@/lib/authz";
import { restoreDictionaryWord, setDictionaryDefinitionDeleted } from "@/lib/dictionaryDeletion";
import { prisma } from "@/lib/prisma";
import { canManageUsers } from "@/lib/roles";
import { findOrCreateCatalogTag, lockTagCatalog } from "@/lib/tagCatalog";
import { lockSecurityUser, revokeUserSecurity } from "@/lib/two-factor";
import { securityContext } from "@/lib/two-factor/http";
import { getNumericUserId } from "@/lib/user";

const strongPasswordRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const isPasswordStrong = (value: string) => strongPasswordRegex.test(value);

export async function ensureAdminAccess() {
  const session = await getServerSession(authOptions);
  await requirePermissionAsync(session?.user ?? null, Permissions.AdminAccess);
  return session;
}

async function ensureTagsAdminAccess() {
  const session = await ensureAdminAccess();
  await requirePermissionAsync(session?.user ?? null, Permissions.TagsAdminAccess);
  return session;
}

export async function createUserAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const sessionUser = session?.user as { id?: string | null; role?: Role | string | null } | undefined;
  const sessionRole = sessionUser?.role ?? null;
  const roleStr = typeof sessionRole === "string" ? sessionRole : sessionRole != null ? String(sessionRole) : null;
  if (!canManageUsers(roleStr)) {
    throw actionError("FORBIDDEN", 403);
  }
  const login = String(formData.get("login") ?? "").trim();
  const emailRaw = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "").trim();
  const roleRaw = String(formData.get("role") ?? "").trim();

  if (!login || !password || !isPasswordStrong(password)) {
    throw actionError("INVALID_PAYLOAD", 400);
  }

  const roleRows = await prisma.roleDb.findMany({
    select: { code: true },
    orderBy: { code: "asc" },
  });
  const allRoleCodes = Array.from(new Set<Role>([...roleRows.map((r) => r.code as Role), ...baseRoles]));
  const allowedRoles = resolveAllowedRoles(roleStr, allRoleCodes);

  const roleCode = ((roleRaw || "USER") as Role) ?? "USER";
  if (!allowedRoles.includes(roleCode)) {
    throw actionError("FORBIDDEN", 403);
  }

  const creatorIdRaw = sessionUser?.id ?? null;
  const creatorId = creatorIdRaw != null ? Number(creatorIdRaw) : null;

  const roleRow = await prisma.roleDb.upsert({
    where: { code: roleCode },
    update: {},
    create: { code: roleCode },
  });

  const data: Parameters<typeof prisma.user.create>[0]["data"] = {
    name: login,
    passwordHash: await hash(password, 12),
    ...(emailRaw ? { email: emailRaw } : {}),
    role: {
      connect: { id: roleRow.id },
    },
    ...(creatorId != null && Number.isFinite(creatorId) ? { created_by: creatorId } : {}),
  };

  try {
    await prisma.user.create({ data });
  } catch (e: unknown) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw actionError("DUPLICATE_USER", 409);
    }
    throw e;
  }
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function setUserDeletionAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const roleRaw = (session?.user as { role?: Role | string | null } | undefined)?.role ?? null;
  const roleStr = typeof roleRaw === "string" ? roleRaw : roleRaw != null ? String(roleRaw) : null;
  if (!canManageUsers(roleStr)) {
    throw actionError("FORBIDDEN", 403);
  }
  const userId = Number(formData.get("id"));
  const actorId = getNumericUserId(session?.user);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !actorId) return;
  const deletionState = z.enum(["true", "false"]).safeParse(formData.get("isDeleted"));
  if (!deletionState.success) throw actionError("INVALID_PAYLOAD", 400);
  const isDeleted = deletionState.data === "true";

  const current = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: { select: { code: true } } },
  });
  if (!current) return;

  const targetRole = current.role?.code ?? null;
  if (targetRole === "ADMIN") {
    throw actionError("FORBIDDEN", 403);
  }

  const roleRows = await prisma.roleDb.findMany({
    select: { code: true },
    orderBy: { code: "asc" },
  });
  const allRoleCodes = Array.from(new Set<Role>([...roleRows.map((r) => r.code as Role), ...baseRoles]));
  const allowedRoles = resolveAllowedRoles(roleStr, allRoleCodes);
  if (targetRole && !allowedRoles.includes(targetRole)) {
    throw actionError("FORBIDDEN", 403);
  }

  const context = securityContext(await headers());
  await prisma.$transaction(async (tx) => {
    const state = await lockManagedAccount(tx, actorId, userId, roleStr, allowedRoles);
    if (!state || state.is_deleted === isDeleted) return;
    await tx.user.update({
      where: { id: userId },
      data: { is_deleted: isDeleted },
    });
    await revokeUserSecurity(tx, userId, actorId, context);
  });
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function updateUserAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const sessionUser = session?.user as { role?: Role | string | null } | undefined;
  const roleRaw = sessionUser?.role ?? null;
  const sessionRole = typeof roleRaw === "string" ? roleRaw : roleRaw != null ? String(roleRaw) : null;
  if (!canManageUsers(sessionRole)) {
    throw actionError("FORBIDDEN", 403);
  }

  const userId = Number(formData.get("id"));
  const actorId = getNumericUserId(session?.user);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !actorId) return;

  const passwordRaw = String(formData.get("password") ?? "");
  const roleRawInput = String(formData.get("role") ?? "").trim();

  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: { select: { code: true } } },
  });
  if (!target) return;
  const currentRole = target.role?.code ?? null;
  if (currentRole === "ADMIN") {
    throw actionError("FORBIDDEN", 403);
  }

  const roleRows = await prisma.roleDb.findMany({
    select: { code: true },
    orderBy: { code: "asc" },
  });
  const allRoleCodes = Array.from(new Set<Role>([...roleRows.map((r) => r.code as Role), ...baseRoles]));
  const allowedRoles = resolveAllowedRoles(sessionRole, allRoleCodes);
  const allowedSet = new Set<Role>(allowedRoles);

  if (!currentRole || !allowedSet.has(currentRole)) {
    throw actionError("FORBIDDEN", 403);
  }

  const password = passwordRaw.trim();
  if (password && !isPasswordStrong(password)) throw actionError("INVALID_PAYLOAD", 400);

  const desiredRole = roleRawInput ? (roleRawInput as Role) : null;
  if (desiredRole && !allowedSet.has(desiredRole)) throw actionError("FORBIDDEN", 403);
  if (!password && (!desiredRole || desiredRole === currentRole)) return;
  const passwordHash = password ? await hash(password, 12) : undefined;
  const context = securityContext(await headers());
  await prisma.$transaction(async (tx) => {
    const state = await lockManagedAccount(tx, actorId, userId, sessionRole, allowedRoles);
    if (!state) return;
    const data: Prisma.UserUpdateInput = {};
    if (passwordHash) data.passwordHash = passwordHash;
    if (desiredRole && desiredRole !== state.role.code) {
      const role = await tx.roleDb.upsert({
        where: { code: desiredRole },
        update: {},
        create: { code: desiredRole },
      });
      data.role = { connect: { id: role.id } };
    }
    if (Object.keys(data).length === 0) return;
    await tx.user.update({ where: { id: userId }, data });
    await revokeUserSecurity(tx, userId, actorId, context);
  });
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

async function lockManagedAccount(
  tx: Prisma.TransactionClient,
  actorId: number,
  targetId: number,
  role: string | null,
  allowedRoles: Role[],
) {
  const select = { is_deleted: true, role: { select: { code: true } } } as const;
  await lockSecurityUser(tx, Math.min(actorId, targetId));
  if (actorId !== targetId) await lockSecurityUser(tx, Math.max(actorId, targetId));
  const actor = await tx.user.findUnique({ where: { id: actorId }, select });
  if (!actor || actor.is_deleted || actor.role.code !== role || !canManageUsers(actor.role.code)) {
    throw actionError("FORBIDDEN", 403);
  }
  const target = await tx.user.findUnique({ where: { id: targetId }, select });
  if (target && !allowedRoles.includes(target.role.code)) throw actionError("FORBIDDEN", 403);
  return target;
}

export async function restoreWordAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const updateById = getNumericUserId(session?.user as { id?: string | number | null } | null);
  const id = formData.get("id");
  if (!id) return;
  const wordId = BigInt(String(id));
  await restoreDictionaryWord(wordId, updateById);
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function restoreDefAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const updateById = getNumericUserId(session?.user as { id?: string | number | null } | null);
  const id = formData.get("id");
  if (!id) return;
  const defId = BigInt(String(id));
  await setDictionaryDefinitionDeleted(defId, false, updateById);
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function extendDefAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const updateById = getNumericUserId(session?.user as { id?: string | number | null } | null);
  const id = formData.get("id");
  if (!id) return;
  const defId = BigInt(String(id));
  const endStr = String(formData.get("end_date") || "");
  const difficultyRaw = formData.get("difficulty");
  const difficultyParsed = Number.parseInt(String(difficultyRaw ?? ""), 10);
  const dt = endStr ? new Date(endStr) : null;
  const data: Parameters<typeof prisma.opred_v.update>[0]["data"] = {
    end_date: dt,
    ...(updateById != null ? { updateBy: updateById } : {}),
  };
  if (Number.isFinite(difficultyParsed)) {
    data.difficulty = Math.max(0, Math.trunc(difficultyParsed));
  }
  await prisma.opred_v.update({
    where: { id: defId },
    data,
  });
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function extendDefsBulkAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const updateById = getNumericUserId(session?.user as { id?: string | number | null } | null);
  const selectAllAcrossFilter = String(formData.get("selectAllAcrossFilter") ?? "") === "1";
  const idsRaw = String(formData.get("ids") || "");
  const excludeIdsRaw = String(formData.get("excludeIds") || "");
  const lang = String(formData.get("lang") || "ru")
    .trim()
    .toLowerCase();
  const q = String(formData.get("q") || "").trim();
  const endStr = String(formData.get("end_date") || "");
  const difficultyRaw = formData.get("difficulty");
  const difficultyParsed = Number.parseInt(String(difficultyRaw ?? ""), 10);
  const ids = idsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => BigInt(s));
  const excludeIds = excludeIdsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => BigInt(s));
  const dt = endStr ? new Date(endStr) : null;
  const data: Parameters<typeof prisma.opred_v.updateMany>[0]["data"] = {
    end_date: dt,
    ...(updateById != null ? { updateBy: updateById } : {}),
  };
  if (Number.isFinite(difficultyParsed)) {
    data.difficulty = Math.max(0, Math.trunc(difficultyParsed));
  }
  if (selectAllAcrossFilter) {
    const where: Prisma.opred_vWhereInput = {
      is_deleted: false,
      end_date: { lt: new Date() },
      language: { is: { code: lang } },
      word_v: {
        is_deleted: false,
        language: { is: { code: lang } },
        ...(q ? { word_text: { contains: q, mode: "insensitive" as const } } : {}),
      },
      ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
    };
    await prisma.opred_v.updateMany({ where, data });
  } else if (ids.length > 0) {
    await prisma.opred_v.updateMany({
      where: { id: { in: ids } },
      data,
    });
  }
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function softDeleteDefAction(formData: FormData) {
  const session = await ensureAdminAccess();
  const updateById = getNumericUserId(session?.user as { id?: string | number | null } | null);
  const id = formData.get("id");
  if (!id) return;
  const defId = BigInt(String(id));
  await setDictionaryDefinitionDeleted(defId, true, updateById);
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function hardDeleteDefsBulkAction(formData: FormData) {
  await ensureAdminAccess();
  const idsRaw = String(formData.get("ids") || "");
  const ids = idsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => BigInt(s));
  if (ids.length > 0) {
    await prisma.opred_v.deleteMany({ where: { id: { in: ids }, is_deleted: true } });
  }
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function hardDeleteWordsBulkAction(formData: FormData) {
  await ensureAdminAccess();
  const idsRaw = String(formData.get("ids") || "");
  const ids = idsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => BigInt(s));
  if (ids.length > 0) {
    await prisma.$transaction(async (tx) => {
      await tx.opred_v.deleteMany({ where: { word_id: { in: ids }, is_deleted: true } });
      await tx.word_v.deleteMany({ where: { id: { in: ids }, is_deleted: true } });
    });
  }
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function mergeTagAction(formData: FormData) {
  const session = await ensureTagsAdminAccess();
  const addedById = getNumericUserId(session?.user as { id?: string | number | null } | null);
  const sourceIdRaw = formData.get("sourceId");
  const targetNameRaw = String(formData.get("targetName") ?? "")
    .trim()
    .toLowerCase();
  if (!sourceIdRaw || !targetNameRaw) return;
  const sourceId = Number(sourceIdRaw);
  if (!Number.isFinite(sourceId)) return;

  await prisma.$transaction(async (tx) => {
    await lockTagCatalog(tx);
    const source = await tx.tag.findUnique({ where: { id: sourceId }, select: { id: true } });
    if (!source) return;
    const { id: targetId } = await findOrCreateCatalogTag(tx, targetNameRaw);
    if (targetId === sourceId) return;

    const links = await tx.opredTag.findMany({
      where: { tagId: sourceId },
      select: { opredId: true, isGenerated: true },
    });
    if (links.length > 0) {
      await tx.opredTag.createMany({
        data: links.map(({ opredId, isGenerated }) => ({
          opredId,
          tagId: targetId,
          isGenerated,
          ...(addedById != null ? { addedBy: addedById } : {}),
        })),
        skipDuplicates: true,
      });
      await tx.opredTag.updateMany({
        where: {
          tagId: targetId,
          isGenerated: true,
          opred: { tags: { some: { tagId: sourceId, isGenerated: false } } },
        },
        data: { isGenerated: false },
      });
    }
    await tx.opredTag.deleteMany({ where: { tagId: sourceId } });
  });

  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function deleteTagAction(formData: FormData) {
  await ensureTagsAdminAccess();
  const idRaw = formData.get("id");
  if (!idRaw) return;
  const tagId = Number(idRaw);
  if (!Number.isFinite(tagId)) return;

  await prisma.$transaction(async (tx) => {
    await tx.opredTag.deleteMany({ where: { tagId } });
    await tx.tag.delete({ where: { id: tagId } });
  });

  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function removeDefinitionFromTagAction(formData: FormData) {
  await ensureTagsAdminAccess();
  const tagIdRaw = formData.get("tagId");
  const opredIdRaw = formData.get("opredId");
  if (!tagIdRaw || !opredIdRaw) return;
  const tagId = Number(tagIdRaw);
  const opredId = BigInt(String(opredIdRaw));
  if (!Number.isFinite(tagId)) return;

  await prisma.opredTag.deleteMany({ where: { tagId, opredId } });

  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function deleteEmptyTagsAction(formData: FormData) {
  await ensureTagsAdminAccess();
  const confirmRaw = String(formData.get("confirm") ?? "").trim();
  const confirm = confirmRaw.toUpperCase();
  if (confirm !== "DELETE" && confirm !== "УДАЛИТЬ" && confirm !== "ВИДАЛИТИ") return;
  await prisma.tag.deleteMany({ where: { opredLinks: { none: {} } } });
  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}

export async function addTagToTagsDefinitionsAction(formData: FormData) {
  const session = await ensureTagsAdminAccess();
  const addedById = getNumericUserId(session?.user as { id?: string | number | null } | null);
  const idsRaw = String(formData.get("ids") || "");
  const targetNameRaw = String(formData.get("targetName") || "")
    .trim()
    .toLowerCase();
  const ids = idsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n));
  if (ids.length === 0 || !targetNameRaw) return;

  await prisma.$transaction(async (tx) => {
    await lockTagCatalog(tx);
    const existingTags = await tx.tag.findMany({ where: { id: { in: ids } }, select: { id: true } });
    if (existingTags.length === 0) return;
    const { id: targetId } = await findOrCreateCatalogTag(tx, targetNameRaw);
    const links = await tx.opredTag.findMany({ where: { tagId: { in: ids } }, select: { opredId: true } });
    if (links.length > 0) {
      const opredIds = Array.from(new Set(links.map((l) => l.opredId)));
      await tx.opredTag.createMany({
        data: opredIds.map((opredId) => ({
          opredId,
          tagId: targetId,
          ...(addedById != null ? { addedBy: addedById } : {}),
        })),
        skipDuplicates: true,
      });
    }
  });

  const locale = await getLocale();
  revalidatePath(`/${locale}/admin`);
}
