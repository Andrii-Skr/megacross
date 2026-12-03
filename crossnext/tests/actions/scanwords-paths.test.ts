import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIssueAction } from "@/app/actions/scanwords";
import { setAuthed } from "../mocks";

const { upsert, findEdition, findIssue, createIssue, updateIssue } = vi.hoisted(() => ({
  upsert: vi.fn(),
  findEdition: vi.fn(),
  findIssue: vi.fn(),
  createIssue: vi.fn(),
  updateIssue: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    edition: { findFirst: findEdition },
    issueNumber: { upsert },
    issue: { findUnique: findIssue, create: createIssue, update: updateIssue },
  },
}));
vi.mock("@/lib/authz", () => ({
  Permissions: { AdminAccess: "admin:access" },
  hasPermissionAsync: vi.fn(async () => true),
  requirePermissionAsync: vi.fn(async () => undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "ru" }));

describe("issue storage label validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAuthed({ id: "17", role: "ADMIN" });
  });

  it.each([
    "..",
    ".",
    "/",
    "folder/..",
    "   ",
  ])("rejects unsafe label %j before writing to the database", async (label) => {
    await expect(createIssueAction({ editionId: 1, label })).rejects.toThrow();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("records the signed-in scanwordist as the creator", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    findEdition.mockResolvedValue({ id: 1 });
    upsert.mockResolvedValue({ id: 9 });
    findIssue.mockResolvedValue(null);
    createIssue.mockResolvedValue({ id: 42n });

    await expect(createIssueAction({ editionId: 1, label: "2026-12" })).resolves.toEqual({ id: "42" });
    expect(createIssue).toHaveBeenCalledWith({
      data: { editionId: 1, issueNumberId: 9, createdBy: 17, storageById: true },
      select: { id: true },
    });
  });

  it("does not return or restore another creator's issue with the same label", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    findEdition.mockResolvedValue({ id: 1 });
    upsert.mockResolvedValue({ id: 9 });
    findIssue.mockResolvedValue({ id: 42n, createdBy: 12, deletedAt: new Date(), hidden: true });

    await expect(createIssueAction({ editionId: 1, label: "2026-12" })).rejects.toMatchObject({
      status: 409,
      code: "DUPLICATE_ISSUE",
    });
    expect(createIssue).not.toHaveBeenCalled();
    expect(updateIssue).not.toHaveBeenCalled();
  });
});
