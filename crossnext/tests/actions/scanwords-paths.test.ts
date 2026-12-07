import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIssueAction } from "@/app/actions/scanwords";
import { setAuthed } from "../mocks";

const { upsert, findEdition, findIssue, createIssue, updateIssue, findFilterTemplate } = vi.hoisted(() => ({
  upsert: vi.fn(),
  findEdition: vi.fn(),
  findIssue: vi.fn(),
  createIssue: vi.fn(),
  updateIssue: vi.fn(),
  findFilterTemplate: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    edition: { findFirst: findEdition },
    issueNumber: { upsert },
    issue: { findUnique: findIssue, create: createIssue, update: updateIssue },
    dictionaryFilterTemplate: { findFirst: findFilterTemplate },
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
    expect(findFilterTemplate).not.toHaveBeenCalled();
  });

  it("initializes a newly created issue with the requested active dictionary template", async () => {
    findEdition.mockResolvedValueOnce({ id: 1 });
    upsert.mockResolvedValueOnce({ id: 9 });
    findIssue.mockResolvedValueOnce(null);
    findFilterTemplate.mockResolvedValueOnce({ id: 31 });
    createIssue.mockResolvedValueOnce({ id: 42n });

    await expect(
      createIssueAction({ editionId: 1, label: "2026-12", createOnly: true, filterTemplateId: 31 }),
    ).resolves.toEqual({ id: "42" });
    expect(findFilterTemplate).toHaveBeenCalledWith({ where: { id: 31, is_deleted: false }, select: { id: true } });
    expect(createIssue).toHaveBeenCalledWith({
      data: { editionId: 1, issueNumberId: 9, createdBy: 17, storageById: true, filterTemplateId: 31 },
      select: { id: true },
    });
  });

  it("still creates a number when its requested dictionary template is no longer active", async () => {
    findEdition.mockResolvedValueOnce({ id: 1 });
    upsert.mockResolvedValueOnce({ id: 9 });
    findIssue.mockResolvedValueOnce(null);
    findFilterTemplate.mockResolvedValueOnce(null);
    createIssue.mockResolvedValueOnce({ id: 42n });

    await expect(
      createIssueAction({ editionId: 1, label: "2026-12", createOnly: true, filterTemplateId: 31 }),
    ).resolves.toEqual({ id: "42" });
    expect(findFilterTemplate).toHaveBeenCalledWith({ where: { id: 31, is_deleted: false }, select: { id: true } });
    expect(createIssue).toHaveBeenCalledWith({
      data: { editionId: 1, issueNumberId: 9, createdBy: 17, storageById: true },
      select: { id: true },
    });
  });

  it("does not update the dictionary for an existing number", async () => {
    upsert.mockResolvedValueOnce({ id: 9 });
    findIssue.mockResolvedValueOnce({ id: 42n, createdBy: 17, deletedAt: null, hidden: false });

    await expect(createIssueAction({ editionId: 1, label: "2026-12", filterTemplateId: 31 })).resolves.toEqual({
      id: "42",
    });
    expect(findFilterTemplate).not.toHaveBeenCalled();
    expect(createIssue).not.toHaveBeenCalled();
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it.each([
    0, -1, 1.5, 2_147_483_648,
  ])("rejects invalid dictionary template ID %j before writing", async (filterTemplateId) => {
    await expect(createIssueAction({ editionId: 1, label: "2026-12", filterTemplateId })).rejects.toThrow();
    expect(upsert).not.toHaveBeenCalled();
    expect(findFilterTemplate).not.toHaveBeenCalled();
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

  it("rejects create-only requests for missing or deleted editions before any write", async () => {
    findEdition.mockResolvedValueOnce(null);

    await expect(createIssueAction({ editionId: 1, label: "2026-12", createOnly: true })).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(findEdition).toHaveBeenCalledWith({ where: { id: 1, deletedAt: null }, select: { id: true } });
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each([false, true])("rejects a create-only duplicate with concurrent creation set to %s", async (concurrent) => {
    const existingIssue = { id: 42n, createdBy: 17, deletedAt: new Date(), hidden: true };
    findEdition.mockResolvedValueOnce({ id: 1 });
    upsert.mockResolvedValueOnce({ id: 9 });
    if (concurrent) {
      findIssue.mockResolvedValueOnce(null);
      createIssue.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Issue already exists", { code: "P2002", clientVersion: "test" }),
      );
    }
    findIssue.mockResolvedValueOnce(existingIssue);

    await expect(createIssueAction({ editionId: 1, label: "2026-12", createOnly: true })).rejects.toMatchObject({
      status: 409,
      code: "DUPLICATE_ISSUE",
    });
    expect(createIssue).toHaveBeenCalledTimes(concurrent ? 1 : 0);
    expect(updateIssue).not.toHaveBeenCalled();
  });
});
