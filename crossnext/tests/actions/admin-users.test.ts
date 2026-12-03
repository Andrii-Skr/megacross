import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUserDeletionAction, updateUserAction } from "@/app/actions/admin";
import { setAuthed } from "../mocks";

const { db, tx, hash, lockSecurityUser, revokeUserSecurity } = vi.hoisted(() => {
  const tx = {
    user: { findUnique: vi.fn(), update: vi.fn() },
    roleDb: { findMany: vi.fn(), upsert: vi.fn() },
  };
  return {
    db: { ...tx, $transaction: vi.fn((run: (db: typeof tx) => Promise<unknown>) => run(tx)) },
    tx,
    hash: vi.fn(async () => "new-password-hash"),
    lockSecurityUser: vi.fn(async () => true),
    revokeUserSecurity: vi.fn(async () => {}),
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/two-factor", () => ({ lockSecurityUser, revokeUserSecurity }));
vi.mock("@/lib/two-factor/http", () => ({ securityContext: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/lib/authz", () => ({
  Permissions: { AdminAccess: "admin:access" },
  requirePermissionAsync: vi.fn(async () => undefined),
}));
vi.mock("bcrypt", () => ({ hash }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "ru" }));

function form(role?: string) {
  const data = new FormData();
  data.set("id", "99");
  data.set("password", "StrongPass123!");
  if (role) data.set("role", role);
  return data;
}

function deletionForm(isDeleted: boolean) {
  const data = new FormData();
  data.set("id", "99");
  data.set("isDeleted", String(isDeleted));
  return data;
}

function storedRoles(actorRole: string, targetRole: string, targetDeleted = false) {
  db.user.findUnique.mockImplementation(async ({ where }: { where: { id: number } }) =>
    where.id === 17
      ? { is_deleted: false, role: { code: actorRole } }
      : { is_deleted: targetDeleted, role: { code: targetRole } },
  );
}

describe("user management target permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAuthed({ id: "17", role: "CHIEF_EDITOR_PLUS" });
    db.roleDb.findMany.mockResolvedValue(
      ["ADMIN", "CHIEF_EDITOR_PLUS", "CHIEF_EDITOR", "EDITOR", "MANAGER", "USER"].map((code) => ({ code })),
    );
  });

  it.each([
    undefined,
    "CHIEF_EDITOR_PLUS",
    "EDITOR",
  ])("cannot change a peer's password or demote them (requested role %s)", async (role) => {
    storedRoles("CHIEF_EDITOR_PLUS", "CHIEF_EDITOR_PLUS");
    await expect(updateUserAction(form(role))).rejects.toMatchObject({ status: 403 });
    expect(hash).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.roleDb.upsert).not.toHaveBeenCalled();
  });

  it.each(["ADMIN", "MANAGER"])("cannot change a protected %s account", async (code) => {
    storedRoles("CHIEF_EDITOR_PLUS", code);
    await expect(updateUserAction(form())).rejects.toMatchObject({ status: 403 });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it.each(["ADMIN", "CHIEF_EDITOR_PLUS"])("allows %s to reset a managed editor's password", async (role) => {
    setAuthed({ id: "17", role });
    storedRoles(role, "EDITOR");
    await updateUserAction(form());
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 99 }, data: { passwordHash: "new-password-hash" } });
    expect(revokeUserSecurity).toHaveBeenCalledWith(tx, 99, 17, expect.any(Object));
  });

  it("allows ADMIN to manage CHIEF_EDITOR_PLUS", async () => {
    setAuthed({ id: "17", role: "ADMIN" });
    storedRoles("ADMIN", "CHIEF_EDITOR_PLUS");
    await updateUserAction(form());
    expect(db.user.update).toHaveBeenCalled();
  });

  it.each(["ADMIN", "CHIEF_EDITOR_PLUS"])("allows %s to assign the scanword author role", async (role) => {
    setAuthed({ id: "17", role });
    storedRoles(role, "USER");
    db.roleDb.upsert.mockResolvedValueOnce({ id: 7 });
    await updateUserAction(form("SCANWORDIST"));
    expect(db.roleDb.upsert).toHaveBeenCalledWith({
      where: { code: "SCANWORDIST" },
      update: {},
      create: { code: "SCANWORDIST" },
    });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: 99 },
      data: { passwordHash: "new-password-hash", role: { connect: { id: 7 } } },
    });
  });

  it("uses the current actor role when a permitted session has been downgraded", async () => {
    storedRoles("USER", "EDITOR");
    await expect(updateUserAction(form())).rejects.toMatchObject({ status: 403 });
    expect(db.user.update).not.toHaveBeenCalled();
    expect(revokeUserSecurity).not.toHaveBeenCalled();
  });

  it.each([false, true])("revokes sessions when changing a managed user's blocked state from %s", async (isDeleted) => {
    storedRoles("CHIEF_EDITOR_PLUS", "EDITOR", isDeleted);
    await setUserDeletionAction(deletionForm(!isDeleted));
    expect(lockSecurityUser).toHaveBeenCalledWith(tx, 99);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 99 }, data: { is_deleted: !isDeleted } });
    expect(revokeUserSecurity).toHaveBeenCalledWith(tx, 99, 17, expect.any(Object));
  });

  it("reusing the command after the account is blocked leaves it blocked without another revocation", async () => {
    storedRoles("CHIEF_EDITOR_PLUS", "EDITOR");
    await setUserDeletionAction(deletionForm(true));

    storedRoles("CHIEF_EDITOR_PLUS", "EDITOR", true);
    await setUserDeletionAction(deletionForm(true));

    expect(db.user.update).toHaveBeenCalledTimes(1);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 99 }, data: { is_deleted: true } });
    expect(revokeUserSecurity).toHaveBeenCalledTimes(1);
  });

  it("rejects a deletion command without an explicit desired state", async () => {
    await expect(setUserDeletionAction(form())).rejects.toMatchObject({ status: 400 });
    expect(db.user.update).not.toHaveBeenCalled();
  });
});
