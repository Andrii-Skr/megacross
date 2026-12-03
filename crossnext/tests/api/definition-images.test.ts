import { mkdtemp, readdir, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildEmbeddedImageHref } from "../../../cross/server/src/utils/svgEmbeddedImage";
import { DELETE, GET as view } from "../../app/api/dictionary/def/[id]/images/[imageId]/route";
import { POST as generate } from "../../app/api/dictionary/def/[id]/images/generate/route";
import { GET as list, POST as upload } from "../../app/api/dictionary/def/[id]/images/route";
import { prisma, resetMocks, setAuthed } from "../mocks";
import { makeCtx, makeReq } from "./_utils";

const generateWordImage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/providers/openaiImage", async (load) => ({
  ...(await load<typeof import("@/lib/ai/providers/openaiImage")>()),
  generateWordImage,
}));

const url = "http://localhost/api/dictionary/def/19/images";
const definition = { id: 19n, word_id: 10n, text_opr: "Домашнее животное", word_v: { word_text: "Кот" } };
const context = makeCtx({ id: "19" });
type Stored = {
  id: bigint;
  sha256: string;
  opredId: bigint;
  fileName: string;
  storageRelPath: string;
  width: number;
  height: number;
};
let rows: Stored[];
let storage: string;
let square: Buffer;

function imageUpload(bytes: Buffer, target?: [number, number], requestUrl = url) {
  const file = new File([Uint8Array.from(bytes)], "cat.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => Uint8Array.from(bytes).buffer });
  const form = new FormData();
  form.set("file", file);
  if (target) {
    form.set("targetWidth", String(target[0]));
    form.set("targetHeight", String(target[1]));
  }
  return { url: requestUrl, formData: async () => form } as Request;
}

beforeEach(async () => {
  resetMocks();
  setAuthed({ id: "17", role: "ADMIN" });
  storage = await mkdtemp(path.join(tmpdir(), "megacross-definition-images-"));
  vi.stubEnv("CROSS_WORD_IMAGES_DIR", storage);
  square = await sharp({ create: { width: 512, height: 512, channels: 3, background: "red" } })
    .png()
    .toBuffer();
  generateWordImage.mockReset().mockResolvedValue({ bytes: square, width: 512, height: 512 });
  rows = [];
  prisma.opred_v.findUnique.mockResolvedValue(definition);
  prisma.word_v.updateMany.mockResolvedValue({ count: 1 });
  prisma.$queryRaw.mockResolvedValue([{ id: 19n }]);
  prisma.scanwordDefinitionImage.findMany.mockImplementation(async () => rows);
  prisma.$transaction.mockImplementation(async (callback) => {
    const transactionRows = [...rows];
    const result = await callback({
      ...prisma,
      scanwordDefinitionImage: {
        upsert: async ({ create }: { create: Omit<Stored, "id"> }) => {
          await prisma.scanwordDefinitionImage.upsert({ create });
          const existing = transactionRows.find(
            (row) => row.opredId === create.opredId && row.sha256 === create.sha256,
          );
          if (existing) return existing;
          const row = { ...create, id: BigInt(transactionRows.length + 1) };
          transactionRows.push(row);
          return row;
        },
      },
    });
    rows = transactionRows;
    return result;
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(storage, { recursive: true, force: true });
});

describe("definition images", () => {
  it("generates one square and atomically saves exact landscape and portrait crops", async () => {
    const response = await generate(makeReq("POST", `${url}/generate`, {}), context);
    expect(response.status).toBe(200);
    expect(generateWordImage).toHaveBeenCalledExactlyOnceWith({
      word: "Кот",
      definition: "Домашнее животное",
      targetWidth: 4,
      targetHeight: 4,
      includeGalleryCrops: true,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const { images } = await response.json();
    expect(
      images.map(({ id, width, height }: { id: string; width: number; height: number }) => [id, width, height]),
    ).toEqual([
      ["definition:1", 512, 512],
      ["definition:2", 510, 408],
      ["definition:3", 408, 510],
    ]);
    for (const row of rows) {
      const fullPath = path.join(storage, row.storageRelPath);
      const { width, height } = await sharp(fullPath).metadata();
      expect([width, height]).toEqual([row.width, row.height]);
      await expect(
        buildEmbeddedImageHref(row.fileName, fullPath, { targetAspectRatio: width / height }),
      ).resolves.toMatch(/^data:image\/png;base64,/);
    }
  });

  it("cleans up staged files and keeps the gallery empty if one crop fails to save", async () => {
    prisma.scanwordDefinitionImage.upsert
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("write failed"));
    const response = await generate(makeReq("POST", `${url}/generate`, {}), context);
    expect(response.status).toBe(500);
    expect(rows).toEqual([]);
    expect(await readdir(path.join(storage, "10"))).toEqual([]);
  });

  it("uses the requested photo cluster dimensions for generation from review", async () => {
    generateWordImage.mockResolvedValue({ bytes: square, width: 510, height: 408 });
    const response = await generate(makeReq("POST", `${url}/generate`, { targetWidth: 5, targetHeight: 4 }), context);
    expect(response.status).toBe(200);
    expect(generateWordImage).toHaveBeenCalledExactlyOnceWith({
      word: "Кот",
      definition: definition.text_opr,
      targetWidth: 5,
      targetHeight: 4,
    });
    expect((await response.json()).images).toHaveLength(1);
  });

  it("uploads and deduplicates a file, then lists, previews and deletes it in the same definition", async () => {
    const bytes = await sharp(square).resize(200, 100).png().toBuffer();
    expect((await upload(imageUpload(bytes, [1, 1]), context)).status).toBe(422);
    const first = await upload(imageUpload(bytes), context);
    const duplicate = await upload(imageUpload(bytes), context);
    expect(first.status).toBe(200);
    expect(duplicate.status).toBe(200);
    const { image } = await first.json();
    expect(image).toMatchObject({
      id: "definition:1",
      opredId: "19",
      wordId: "10",
      width: 200,
      height: 100,
      url: "/api/dictionary/def/19/images/1",
    });
    expect((await duplicate.json()).image).toEqual(image);
    expect(await readdir(path.join(storage, "10"))).toHaveLength(1);
    expect((await (await list(makeReq("GET", url), context)).json()).images).toEqual([image]);

    prisma.scanwordDefinitionImage.findUnique.mockImplementation(async ({ where }) =>
      rows.find((row) => row.id === where.id && row.opredId === where.opredId),
    );
    const ownImage = makeCtx({ id: "19", imageId: "1" });
    const otherDefinition = makeCtx({ id: "20", imageId: "1" });
    const preview = await view(
      makeReq("GET", image.url.startsWith("/") ? `http://localhost${image.url}` : url),
      ownImage,
    );
    expect(preview.status).toBe(200);
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(bytes);
    await unlink(path.join(storage, rows[0].storageRelPath));
    expect((await upload(imageUpload(bytes), context)).status).toBe(200);
    const restored = await view(makeReq("GET", `http://localhost${image.url}`), ownImage);
    expect(restored.status).toBe(200);
    expect(Buffer.from(await restored.arrayBuffer())).toEqual(bytes);
    expect(await readdir(path.join(storage, "10"))).toHaveLength(1);
    expect((await DELETE(makeReq("DELETE", url), otherDefinition)).status).toBe(404);
    expect(prisma.scanwordDefinitionImage.deleteMany).not.toHaveBeenCalled();
    prisma.scanwordDefinitionImage.deleteMany.mockImplementation(async () => {
      rows = [];
      return { count: 1 };
    });
    expect((await DELETE(makeReq("DELETE", url), ownImage)).status).toBe(200);
    expect(await readdir(path.join(storage, "10"))).toEqual([]);
  });

  it("allows a scanwordist to read definition images without changing the dictionary", async () => {
    expect((await upload(imageUpload(square), context)).status).toBe(200);
    prisma.scanwordDefinitionImage.findUnique.mockResolvedValue({ ...rows[0], mimeType: "image/png" });
    const imageUrl = `${url}/1`;
    const imageContext = makeCtx({ id: "19", imageId: "1" });

    setAuthed({ id: "17", role: "SCANWORDIST" });
    const gallery = await list(makeReq("GET", url), context);
    expect(gallery.status).toBe(200);
    expect((await gallery.json()).images).toHaveLength(1);
    expect((await view(makeReq("GET", imageUrl), imageContext)).status).toBe(200);
    expect((await upload(imageUpload(square), context)).status).toBe(403);
    expect((await generate(makeReq("POST", `${url}/generate`, {}), context)).status).toBe(403);
    expect((await DELETE(makeReq("DELETE", imageUrl), imageContext)).status).toBe(403);
    expect(prisma.scanwordDefinitionImage.deleteMany).not.toHaveBeenCalled();
    expect(generateWordImage).not.toHaveBeenCalled();
  });

  it("adds and removes definition images in an owned photo review while keeping gallery generation unavailable", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });
    const query = "?reviewJobId=52&templateKey=grid&slotId=0";
    prisma.scanwordFillJob.findFirst.mockResolvedValue({
      reviewData: {
        version: 1,
        templates: [
          {
            key: "grid",
            langId: 4,
            slots: [
              {
                slotId: 0,
                len: 3,
                isPhotoDefinition: true,
                photoAreaBounds: { minRow: 0, maxRow: 3, minCol: 0, maxCol: 3 },
              },
            ],
          },
        ],
      },
    });
    expect((await upload(imageUpload(square, undefined, `${url}${query}`), context)).status).toBe(200);
    expect(prisma.opred_v.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 19n, is_deleted: false, word_v: { is_deleted: false, length: 3, langId: 4 } },
      }),
    );
    expect((await generate(makeReq("POST", `${url}/generate${query}`, {}), context)).status).toBe(400);
    const generated = await generate(
      makeReq("POST", `${url}/generate${query}`, { targetWidth: 4, targetHeight: 4 }),
      context,
    );
    expect(generated.status).toBe(200);
    expect(generateWordImage).toHaveBeenCalledExactlyOnceWith({
      word: "Кот",
      definition: definition.text_opr,
      targetWidth: 4,
      targetHeight: 4,
    });
    const deleteImage = (params = query) =>
      DELETE(makeReq("DELETE", `${url}/1${params}`), makeCtx({ id: "19", imageId: "1" }));
    prisma.scanwordFillJob.findFirst.mockResolvedValueOnce(null);
    expect((await deleteImage()).status).toBe(403);
    expect((await deleteImage("?reviewJobId=52&templateKey=grid&slotId=1")).status).toBe(403);
    prisma.scanwordDefinitionImage.findUnique.mockResolvedValueOnce({ ...rows[0], width: 100, height: 200 });
    expect((await deleteImage()).status).toBe(404);
    expect(prisma.scanwordDefinitionImage.deleteMany).not.toHaveBeenCalled();

    prisma.scanwordDefinitionImage.findUnique.mockResolvedValue(rows[0]);
    prisma.scanwordDefinitionImage.deleteMany.mockResolvedValue({ count: 1 });
    expect((await deleteImage()).status).toBe(200);
    expect(prisma.scanwordDefinitionImage.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: 1n,
        opredId: 19n,
        definition: { is_deleted: false, word_v: { is_deleted: false, length: 3, langId: 4 } },
      },
    });
    expect(await readdir(path.join(storage, "10"))).toEqual([]);
  });

  it("authenticates image reads and writes", async () => {
    setAuthed(null);
    expect((await list(makeReq("GET", url), context)).status).toBe(401);
    expect((await upload(imageUpload(square), context)).status).toBe(401);
    expect((await generate(makeReq("POST", `${url}/generate`, {}), context)).status).toBe(401);
    expect((await DELETE(makeReq("DELETE", `${url}/1`), makeCtx({ id: "19", imageId: "1" }))).status).toBe(401);
  });
});
