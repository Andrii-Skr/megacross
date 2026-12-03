import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasPermissionAsync, Permissions } from "@/lib/authz";
import { prisma, resetMocks } from "../mocks";

describe("database-backed permissions", () => {
  beforeEach(resetMocks);

  it("uses the current database assignments on each check", async () => {
    await expect(hasPermissionAsync("ADMIN", Permissions.AdminAccess)).resolves.toBe(true);
    prisma.roleDb.findUnique.mockResolvedValue({ permissions: [] });

    await expect(hasPermissionAsync("ADMIN", Permissions.AdminAccess)).resolves.toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("denies a permission when its assignments cannot be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      prisma.roleDb.findUnique.mockRejectedValue(new Error("RBAC database unavailable"));
      await expect(hasPermissionAsync("ADMIN", Permissions.AdminAccess)).resolves.toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});
