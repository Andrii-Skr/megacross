import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getScanwordTemplateSetupPreviewAction, getScanwordUploadSnapshotAction } from "@/app/actions/scanwords";
import { buildFsh } from "@/utils/cross/parseFsh";
import { setAuthed } from "../mocks";

const { findUnique, upsert, findIssue, findOwnedIssue } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
  findIssue: vi.fn(),
  findOwnedIssue: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scanwordUploadSnapshot: { findUnique, upsert },
    issue: { findUnique: findIssue, findFirst: findOwnedIssue },
  },
}));
vi.mock("@/lib/authz", () => ({
  Permissions: { AdminAccess: "admin:access" },
  hasPermissionAsync: vi.fn(async () => true),
  requirePermissionAsync: vi.fn(async () => undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "ru" }));

describe("legacy scanword upload snapshots", () => {
  let root: string;
  let directory: string;
  const bytes = buildFsh({
    rows: 2,
    cols: 2,
    data: ["**", "**"],
    codes: [
      [0, 0],
      [0, 0],
    ],
    marker: "",
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    setAuthed({ id: "17", role: "ADMIN" });
    root = await mkdtemp(path.join(os.tmpdir(), "scanword-snapshot-"));
    vi.stubEnv("CROSS_SAMPLES_DIR", root);
    directory = path.join(root, "edition", "old-issue");
    await mkdir(directory, { recursive: true });
    findIssue.mockResolvedValue({ edition: { code: "edition" }, issueNumber: { label: "old-issue" } });
    findOwnedIssue.mockResolvedValue(null);
    findUnique.mockResolvedValue(null);
    upsert.mockResolvedValue({ id: 1 });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it("restores files and word counts for both the UI and the fill service", async () => {
    await writeFile(path.join(directory, "10.fsh"), bytes);
    await writeFile(path.join(directory, "2.fsh"), bytes);
    await writeFile(path.join(directory, "archive.zip"), "ignored");
    const snapshot = await getScanwordUploadSnapshotAction({ issueId: "42" });
    expect(snapshot?.files.map((file) => file.name)).toEqual(["2.fsh", "10.fsh"]);
    expect(snapshot).toMatchObject({ fileCount: 2, errorCount: 0, neededStats: { "2": 8, total: 8 } });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { issueId: 42n },
        create: expect.objectContaining({ fileCount: 2, files: snapshot?.files }),
      }),
    );
  });

  it("includes legacy cutout coordinates in the setup preview with the original grid and photo slot", async () => {
    const fixture = await readFile(
      path.resolve("../cross/server/scripts/fixtures/anchorless-edge-clusters/18-2026.fsh"),
    );
    await writeFile(path.join(directory, "18.fsh"), fixture);

    const preview = await getScanwordTemplateSetupPreviewAction({ issueId: "42" });
    const template = preview?.templates[0];

    expect(template?.cutoutCells).toEqual(Array.from({ length: 6 }, (_, col) => [14, col + 5]));
    expect(template?.grid.data[14].slice(5, 11)).toBe("######");
    expect(template?.slots.filter((slot) => slot.isPhotoDefinition)).toHaveLength(1);
    expect(template?.arrows.length).toBeGreaterThan(0);
    for (const { row, col } of template?.arrows ?? []) {
      expect(template?.grid.data[row][col]).toMatch(/^[↓→↘]$/u);
    }
  });

  it("renders an SXY arrow without confusing its payload with the identical cutout tag", async () => {
    const fixture = buildFsh({
      rows: 4,
      cols: 4,
      data: ["%###", "####", "##↘*", "##*#"],
      codes: [
        [0x25, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0x25, 0],
        [0, 0, 0, 0],
      ],
      marker: "",
    });
    await writeFile(path.join(directory, "10.fsh"), fixture);

    const preview = await getScanwordTemplateSetupPreviewAction({ issueId: "42" });
    const template = preview?.templates[0];

    expect(template?.cutoutCells).toContainEqual([0, 0]);
    expect(template?.grid.codes[0][0]).toBe(0x25);
    expect(template?.grid.codes[2][2]).toBe(0x25);
    expect(template?.arrows.map(({ row, col }) => [row, col])).toEqual([[2, 2]]);
    expect(template?.arrows[0].markup).toContain("<g");
  });

  it.each([">", "C"] as const)("renders forward and mirrored preview arrows for FSH type %s", async (type) => {
    const fixture = buildFsh({
      rows: 3,
      cols: 5,
      data: ["#####", "#→*→#", "#####"],
      codes: [
        [0, 0, 0, 0, 0],
        [0, 0x18, 0, 0x98, 0],
        [0, 0, 0, 0, 0],
      ],
      marker: "",
      templateTypeCode: type,
    });
    await writeFile(path.join(directory, "10.fsh"), fixture);

    const preview = await getScanwordTemplateSetupPreviewAction({ issueId: "42" });
    const arrows = preview?.templates[0].arrows;

    expect(arrows?.map(({ row, col }) => [row, col])).toEqual([
      [1, 1],
      [1, 3],
    ]);
    expect(arrows?.[0].markup).toMatch(/matrix\([\d.]+ 0 0 [\d.]+ /u);
    expect(arrows?.[1].markup).toMatch(/matrix\(-[\d.]+ 0 0 -[\d.]+ /u);
  });

  it("preserves setup when recovering an empty snapshot", async () => {
    const templateSetup = {
      version: 1,
      templates: [{ templateKey: `2.fsh:${bytes.length}`, keyword: "TEST", fixedSlots: [] }],
    };
    findUnique.mockResolvedValue({ fileCount: 0, files: [], templateId: 7, templateName: "filter", templateSetup });
    await writeFile(path.join(directory, "2.fsh"), bytes);
    const snapshot = await getScanwordUploadSnapshotAction({ issueId: "42" });
    expect(snapshot).toMatchObject({ templateId: 7, templateName: "filter", templateSetup });
    expect(upsert.mock.calls[0][0].update.templateSetup).toEqual(templateSetup);
  });

  it("reports invalid templates so generation remains blocked", async () => {
    await writeFile(path.join(directory, "broken.fsh"), "invalid");
    const snapshot = await getScanwordUploadSnapshotAction({ issueId: "42" });
    expect(snapshot).toMatchObject({ fileCount: 1, errorCount: 1 });
    expect(snapshot?.errors[0]).toMatchObject({ name: "broken.fsh" });
  });

  it("does not enable generation when the issue directory is missing", async () => {
    await rm(directory, { recursive: true });
    expect(await getScanwordUploadSnapshotAction({ issueId: "42" })).toBeNull();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("keeps snapshots older than 30 days without filesystem access", async () => {
    findUnique.mockResolvedValue({
      templateId: 7,
      templateName: "filter",
      fileCount: 1,
      errorCount: 0,
      files: [{ key: "old.fsh:12", name: "old.fsh", size: 12 }],
      errors: [],
      neededStats: { total: 1 },
      templateSetup: null,
      updatedAt: new Date("2020-01-01"),
    });
    expect(await getScanwordUploadSnapshotAction({ issueId: "42" })).toMatchObject({ fileCount: 1 });
    expect(findIssue).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("checks scanwordist issue ownership before reading snapshots or files", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    await expect(getScanwordUploadSnapshotAction({ issueId: "42" })).rejects.toMatchObject({ status: 403 });
    expect(findOwnedIssue).toHaveBeenCalledWith({
      where: { id: 42n, createdBy: 17, deletedAt: null, edition: { deletedAt: null } },
      select: { id: true },
    });
    expect(findUnique).not.toHaveBeenCalled();
    expect(findIssue).not.toHaveBeenCalled();
  });

  it("recovers new issue snapshots from ID-based storage only", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    findOwnedIssue.mockResolvedValue({ id: 42n });
    findIssue.mockResolvedValue({
      storageById: true,
      edition: { code: "edition" },
      issueNumber: { label: "old-issue" },
    });
    const idDirectory = path.join(root, "~issues", "42");
    await mkdir(idDirectory, { recursive: true });
    await writeFile(path.join(idDirectory, "own.fsh"), bytes);
    await writeFile(path.join(directory, "other.fsh"), bytes);

    const snapshot = await getScanwordUploadSnapshotAction({ issueId: "42" });
    expect(snapshot?.files.map((file) => file.name)).toEqual(["own.fsh"]);
  });
});
