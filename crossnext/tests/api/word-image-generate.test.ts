import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/dictionary/word/[id]/images/generate/route";
import { generateWordImage, ImageGenerationError } from "@/lib/ai/providers/openaiImage";
import { storeWordImage } from "@/lib/storeWordImage";
import { prisma, resetMocks, setAuthed } from "../mocks";
import { makeCtx, makeReq, readJson } from "./_utils";

vi.mock("@/lib/ai/providers/openaiImage", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/ai/providers/openaiImage")>();
  return { ...original, generateWordImage: vi.fn() };
});
vi.mock("@/lib/storeWordImage", () => ({ storeWordImage: vi.fn() }));

const body = { definition: "домашний хищник", targetWidth: 5, targetHeight: 4 };
const request = (data: unknown = body) =>
  makeReq("POST", "http://localhost/api/dictionary/word/10/images/generate", data);
const reviewRequest = (data: unknown = body, { slotId = 0, templateKey = "grid", wordId = 10 } = {}) =>
  makeReq(
    "POST",
    `http://localhost/api/dictionary/word/${wordId}/images/generate?reviewJobId=52&templateKey=${templateKey}&slotId=${slotId}`,
    data,
  );
const reviewData = {
  version: 1,
  templates: [
    {
      key: "grid",
      langId: 4,
      clueGroups: [{ key: "0,0", areaCellCount: 20 }],
      slots: [
        {
          slotId: 0,
          len: 3,
          wordId: "10",
          definition: body.definition,
          isPhotoDefinition: true,
          photoAreaBounds: { minRow: 0, maxRow: 3, minCol: 0, maxCol: 4 },
          clueCell: { key: "0,0" },
        },
        { slotId: 1, len: 3, isPhotoDefinition: false },
      ],
    },
  ],
};

describe("word image generation API", () => {
  beforeEach(() => {
    resetMocks();
    vi.mocked(generateWordImage).mockReset();
    vi.mocked(storeWordImage).mockReset();
    setAuthed({ id: "17", role: "ADMIN" });
    prisma.word_v.findFirst.mockResolvedValue({ word_text: "кот", imageGeneratedAt: null });
  });
  it("uses the DB answer and current definition, persists with review and generation tracking", async () => {
    const image = { bytes: Buffer.from("png"), width: 510, height: 408 };
    vi.mocked(generateWordImage).mockResolvedValue(image);
    vi.mocked(storeWordImage).mockResolvedValue(
      new Response(JSON.stringify({ success: true, image: { id: "42" } })) as never,
    );
    const res = await POST(request(), makeCtx({ id: "10" }));
    expect(res.status).toBe(200);
    expect(generateWordImage).toHaveBeenCalledWith({ word: "кот", ...body });
    expect(storeWordImage).toHaveBeenCalledWith(
      expect.objectContaining({
        wordId: 10n,
        ...image,
        generatedAt: expect.any(Date),
        createdBy: 17,
        originalName: "generated.png",
        generatedWord: "кот",
      }),
    );
  });
  it("preserves an existing generation date", async () => {
    const date = new Date("2026-10-01");
    prisma.word_v.findFirst.mockResolvedValue({ word_text: "кот", imageGeneratedAt: date });
    vi.mocked(generateWordImage).mockResolvedValue({ bytes: Buffer.from("png"), width: 5, height: 4 });
    vi.mocked(storeWordImage).mockResolvedValue(new Response() as never);
    await POST(request(), makeCtx({ id: "10" }));
    expect(storeWordImage).toHaveBeenCalledWith(expect.objectContaining({ generatedAt: date }));
  });
  it.each([
    "AI_NOT_CONFIGURED",
    "AI_RATE_LIMITED",
    "AI_IMAGE_TIMEOUT",
    "AI_IMAGE_REJECTED",
  ])("returns safe error %s without persistence", async (code) => {
    vi.mocked(generateWordImage).mockRejectedValue(new ImageGenerationError(503, code));
    const { json, status } = await readJson<{ errorCode: string }>(await POST(request(), makeCtx({ id: "10" })));
    expect(status).toBe(503);
    expect(json.errorCode).toBe(code);
    expect(storeWordImage).not.toHaveBeenCalled();
  });
  it("requires authentication before generation", async () => {
    setAuthed(null);
    expect((await POST(request(), makeCtx({ id: "10" }))).status).toBe(401);
    expect(generateWordImage).not.toHaveBeenCalled();
  });
  it("rejects missing meanings and invalid bounds before generation", async () => {
    expect((await POST(request({ ...body, definition: " ", targetWidth: 0 }), makeCtx({ id: "10" }))).status).toBe(400);
    expect(generateWordImage).not.toHaveBeenCalled();
  });
  it("does not generate for a deleted or missing word", async () => {
    prisma.word_v.findFirst.mockResolvedValue(null);
    expect((await POST(request(), makeCtx({ id: "10" }))).status).toBe(404);
    expect(generateWordImage).not.toHaveBeenCalled();
  });

  it("allows generating from an owned review photo slot and uses the stored fallback definition", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    prisma.scanwordFillJob.findFirst.mockResolvedValue({ reviewData: JSON.stringify(reviewData) });
    vi.mocked(generateWordImage).mockResolvedValue({ bytes: Buffer.from("png"), width: 510, height: 408 });
    vi.mocked(storeWordImage).mockResolvedValue(new Response() as never);

    expect((await POST(reviewRequest(), makeCtx({ id: "10" }))).status).toBe(200);
    expect(prisma.scanwordFillJob.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { id: 52n, status: "review", issue: { createdBy: 17, deletedAt: null, edition: { deletedAt: null } } },
      select: { reviewData: true },
    });
    expect(prisma.word_v.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 10n, is_deleted: false, length: 3, langId: 4 } }),
    );
    expect(prisma.opred_v.findMany).not.toHaveBeenCalled();
    expect(generateWordImage).toHaveBeenCalledExactlyOnceWith({ word: "кот", ...body });
  });

  it("uses non-deleted dictionary definitions for a replacement word before draft autosave", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    const replacement = { ...body, definition: "ласковый зверёк" };
    prisma.scanwordFillJob.findFirst.mockResolvedValue({ reviewData });
    prisma.opred_v.findMany.mockResolvedValue([{ text_opr: ` ${replacement.definition} ` }]);
    vi.mocked(generateWordImage).mockResolvedValue({ bytes: Buffer.from("png"), width: 510, height: 408 });
    vi.mocked(storeWordImage).mockResolvedValue(new Response() as never);

    expect((await POST(reviewRequest(replacement, { wordId: 11 }), makeCtx({ id: "11" }))).status).toBe(200);
    expect(prisma.opred_v.findMany).toHaveBeenCalledWith({
      where: { word_id: 11n, is_deleted: false },
      select: { text_opr: true },
    });
    expect(generateWordImage).toHaveBeenCalledExactlyOnceWith({ word: "кот", ...replacement });
  });

  it("denies review generation for an unrelated job, an ordinary slot or arbitrary prompt text", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    const context = makeCtx({ id: "10" });
    expect((await POST(request(), context)).status).toBe(403);
    prisma.scanwordFillJob.findFirst.mockResolvedValueOnce(null).mockResolvedValue({ reviewData });
    expect((await POST(reviewRequest(), context)).status).toBe(403);
    expect((await POST(reviewRequest(body, { slotId: 1 }), context)).status).toBe(403);
    expect((await POST(reviewRequest(body, { templateKey: "unknown" }), context)).status).toBe(403);
    expect((await POST(reviewRequest({ ...body, targetWidth: 4 }), context)).status).toBe(400);
    prisma.opred_v.findMany.mockResolvedValue([]);
    expect((await POST(reviewRequest({ ...body, definition: "несвязанное описание" }), context)).status).toBe(403);
    expect(generateWordImage).not.toHaveBeenCalled();
    expect(storeWordImage).not.toHaveBeenCalled();
  });
});
