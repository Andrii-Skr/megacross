import path from "node:path";
import { Prisma, prisma } from "../db/prisma";

export type ReviewWordImageOption = {
  id: string;
  wordId: string;
  opredId?: string;
  fileName: string;
  mimeType: string;
  width: number;
  height: number;
  aspectRatio: number;
  url: string;
};

export type StoredWordImage = ReviewWordImageOption & {
  storageRelPath: string;
};

function isStorageUnavailableError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && (
    err.code === "P2021" || err.code === "P2022" ||
    (err.code === "P2010" && err.meta?.code === "42P01")
  );
}

type ImageRow = {
  id: bigint;
  wordId: bigint;
  fileName: string;
  mimeType: string;
  width: number;
  height: number;
  aspectRatio: Prisma.Decimal | number | string;
};

function toReviewImage(row: ImageRow) {
  return {
    id: String(row.id),
    wordId: String(row.wordId),
    fileName: row.fileName,
    mimeType: row.mimeType,
    width: Number(row.width),
    height: Number(row.height),
    aspectRatio: Number(row.aspectRatio),
    url: `/api/dictionary/word-images/${String(row.id)}`,
  };
}

async function loadDefinitionImageRows(filter: Prisma.Sql) {
  try {
    return await prisma.$queryRaw<Array<ImageRow & { opredId: bigint; storageRelPath: string }>>(Prisma.sql`
      SELECT i."id", d."word_id" AS "wordId", i."opredId", i."fileName", i."mimeType",
             i."width", i."height", i."aspectRatio", i."storageRelPath"
      FROM "public"."scanword_definition_images" i
      JOIN "public"."opred_v" d ON d."id" = i."opredId" AND d."is_deleted" = false
      JOIN "public"."word_v" w ON w."id" = d."word_id" AND w."is_deleted" = false
      WHERE ${filter}
      ORDER BY i."createdAt" DESC, i."id" DESC
    `);
  } catch (error) {
    if (isStorageUnavailableError(error)) return [];
    throw error;
  }
}

function toStoredDefinitionImage(row: ImageRow & { opredId: bigint; storageRelPath: string }): StoredWordImage {
  return {
    ...toReviewImage(row),
    id: `definition:${row.id}`,
    opredId: String(row.opredId),
    url: `/api/dictionary/def/${row.opredId}/images/${row.id}`,
    storageRelPath: row.storageRelPath,
  };
}

export async function loadReviewImagesByWordIds(wordIds: bigint[]): Promise<Map<string, ReviewWordImageOption[]>> {
  const ids = [...new Set(wordIds)];
  if (!ids.length) return new Map();
  const [words, definitions] = await Promise.all([
    loadWordImagesByWordIds(ids),
    loadDefinitionImageRows(Prisma.sql`d."word_id" IN (${Prisma.join(ids)})`),
  ]);
  const byWord = new Map<string, ReviewWordImageOption[]>();
  for (const row of definitions) {
    const { storageRelPath: _, ...image } = toStoredDefinitionImage(row);
    const images = byWord.get(image.wordId) ?? [];
    images.push(image);
    byWord.set(image.wordId, images);
  }
  for (const [wordId, images] of words) {
    byWord.set(wordId, [...(byWord.get(wordId) ?? []), ...images]);
  }
  return byWord;
}

export async function loadReviewImagesByIds(imageIds: string[]): Promise<Map<string, StoredWordImage>> {
  const definitionIds: bigint[] = [];
  const wordIds: bigint[] = [];
  for (const id of new Set(imageIds)) {
    if (id.startsWith("definition:")) definitionIds.push(BigInt(id.slice("definition:".length)));
    else wordIds.push(BigInt(id));
  }
  const [words, definitions] = await Promise.all([
    loadWordImagesByIds(wordIds),
    definitionIds.length ? loadDefinitionImageRows(Prisma.sql`i."id" IN (${Prisma.join(definitionIds)})`) : [],
  ]);
  for (const row of definitions) {
    const image = toStoredDefinitionImage(row);
    words.set(image.id, image);
  }
  return words;
}

export function resolveWordImagesDir(): string {
  const explicit = process.env.CROSS_WORD_IMAGES_DIR?.trim();
  if (explicit) return explicit;
  const samples = process.env.CROSS_SAMPLES_DIR?.trim();
  if (samples) return path.join(path.dirname(samples), "word-images");
  return path.resolve(process.cwd(), "var/crosswords/word-images");
}

export function buildWordImageAbsolutePath(storageRelPath: string): string {
  return path.join(resolveWordImagesDir(), storageRelPath);
}

export async function loadWordImagesByWordIds(wordIds: bigint[]): Promise<Map<string, ReviewWordImageOption[]>> {
  const uniqueWordIds = [...new Set(wordIds.map((value) => value.toString()))]
    .map((value) => BigInt(value));
  if (!uniqueWordIds.length) return new Map();
  try {
    const rows = await prisma.$queryRaw<
      Array<{
        id: bigint;
        wordId: bigint;
        fileName: string;
        mimeType: string;
        width: number;
        height: number;
        aspectRatio: Prisma.Decimal | number | string;
      }>
    >(Prisma.sql`
      SELECT
        "id",
        "wordId",
        "fileName",
        "mimeType",
        "width",
        "height",
        "aspectRatio"
      FROM "public"."scanword_word_images"
      WHERE "wordId" IN (${Prisma.join(uniqueWordIds)})
      ORDER BY "createdAt" DESC, "id" DESC
    `);
    const result = new Map<string, ReviewWordImageOption[]>();
    for (const row of rows) {
      const key = String(row.wordId);
      const list = result.get(key) ?? [];
      list.push(toReviewImage(row));
      result.set(key, list);
    }
    return result;
  } catch (error) {
    if (isStorageUnavailableError(error)) return new Map();
    throw error;
  }
}

export async function loadWordImagesByIds(imageIds: bigint[]): Promise<Map<string, StoredWordImage>> {
  const uniqueImageIds = [...new Set(imageIds.map((value) => value.toString()))]
    .map((value) => BigInt(value));
  if (!uniqueImageIds.length) return new Map();
  try {
    const rows = await prisma.$queryRaw<
      Array<{
        id: bigint;
        wordId: bigint;
        fileName: string;
        mimeType: string;
        width: number;
        height: number;
        aspectRatio: Prisma.Decimal | number | string;
        storageRelPath: string;
      }>
    >(Prisma.sql`
      SELECT
        "id",
        "wordId",
        "fileName",
        "mimeType",
        "width",
        "height",
        "aspectRatio",
        "storageRelPath"
      FROM "public"."scanword_word_images"
      WHERE "id" IN (${Prisma.join(uniqueImageIds)})
    `);
    return new Map(
      rows.map((row) => [
        String(row.id),
        {
          ...toReviewImage(row),
          storageRelPath: row.storageRelPath,
        },
      ]),
    );
  } catch (error) {
    if (isStorageUnavailableError(error)) return new Map();
    throw error;
  }
}
