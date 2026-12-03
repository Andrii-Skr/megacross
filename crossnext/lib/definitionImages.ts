import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import type { Prisma, ScanwordDefinitionImage } from "@prisma/client";
import { NextResponse } from "next/server";
import { hasPermissionAsync, Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { isScanwordist } from "@/lib/roles";
import {
  buildWordImageStorageRelPath,
  computeImageAspectRatio,
  ensureWordImagesDir,
  safeUnlink,
  sha256Hex,
  writeWordImageFile,
} from "@/lib/scanwordWordImages";

export async function canEditDefinitionImages(role: string | null) {
  return hasPermissionAsync(role, Permissions.DictionaryWrite);
}

export async function canReadDictionaryImages(role: string | null) {
  return isScanwordist(role) || canEditDefinitionImages(role);
}

export function definitionImageError(status: number, errorCode: string) {
  return NextResponse.json({ success: false, errorCode }, { status });
}

export function parseDefinitionImageId(raw: string) {
  if (!/^[1-9]\d{0,18}$/.test(raw)) return null;
  const id = BigInt(raw);
  return id <= 9223372036854775807n ? id : null;
}

const activeDefinition = { is_deleted: false, word_v: { is_deleted: false } } satisfies Prisma.opred_vWhereInput;
const imageOrder = [
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.ScanwordDefinitionImageOrderByWithRelationInput[];

type WordConstraints = { langId: number; length: number };

function activeDefinitionScope(wordConstraints?: WordConstraints) {
  return wordConstraints
    ? { ...activeDefinition, word_v: { ...activeDefinition.word_v, ...wordConstraints } }
    : activeDefinition;
}

export async function findImageDefinition(id: bigint, wordConstraints?: WordConstraints) {
  return prisma.opred_v.findUnique({
    where: { id, ...activeDefinitionScope(wordConstraints) },
    select: { id: true, word_id: true, text_opr: true, word_v: { select: { word_text: true } } },
  });
}

export function definitionImageWhere(opredId: bigint, id: bigint, wordConstraints?: WordConstraints) {
  return { id, opredId, definition: activeDefinitionScope(wordConstraints) };
}

export async function findDefinitionImage(opredId: bigint, id: bigint, wordConstraints?: WordConstraints) {
  return prisma.scanwordDefinitionImage.findUnique({
    where: definitionImageWhere(opredId, id, wordConstraints),
    select: { id: true, mimeType: true, storageRelPath: true, width: true, height: true },
  });
}

export function toDefinitionImageDto(
  image: Pick<
    ScanwordDefinitionImage,
    "id" | "opredId" | "fileName" | "mimeType" | "width" | "height" | "aspectRatio" | "needsReview"
  >,
  wordId: bigint,
) {
  return {
    id: `definition:${image.id}`,
    wordId: String(wordId),
    opredId: String(image.opredId),
    fileName: image.fileName,
    mimeType: image.mimeType,
    width: image.width,
    height: image.height,
    aspectRatio: Number(image.aspectRatio),
    needsReview: image.needsReview,
    url: `/api/dictionary/def/${image.opredId}/images/${image.id}`,
  };
}

export async function listDefinitionImages(wordId: bigint, opredId?: bigint) {
  const images = await prisma.scanwordDefinitionImage.findMany({
    where: { opredId, definition: { ...activeDefinition, word_id: wordId } },
    orderBy: imageOrder,
    select: {
      id: true,
      opredId: true,
      fileName: true,
      mimeType: true,
      width: true,
      height: true,
      aspectRatio: true,
      needsReview: true,
    },
  });
  return images.map((image) => toDefinitionImageDto(image, wordId));
}

type DefinitionImageInput = {
  bytes: Buffer;
  originalName: string;
  mimeType: string;
  width: number;
  height: number;
};

class DefinitionUnavailable extends Error {}
class ImageStorageWriteFailed extends Error {}

async function cleanupUnusedImages(paths: Array<{ storageRelPath: string; absolutePath: string }>, used: Set<string>) {
  const results = await Promise.allSettled(
    paths.filter((image) => !used.has(image.storageRelPath)).map((image) => safeUnlink(image.absolutePath)),
  );
  for (const result of results) {
    if (result.status === "rejected") console.error("Could not clean up a definition image file", result.reason);
  }
}

/** Stage unique files and make the complete set visible in one database transaction. */
export async function storeDefinitionImages({
  opredId,
  wordId,
  images,
  createdBy,
  needsReview = false,
}: {
  opredId: bigint;
  wordId: bigint;
  images: DefinitionImageInput[];
  createdBy: number | null;
  needsReview?: boolean;
}) {
  const staged: Array<DefinitionImageInput & { sha256: string; storageRelPath: string; absolutePath: string }> = [];
  try {
    for (const image of images) {
      const sha256 = sha256Hex(image.bytes);
      const storageRelPath = buildWordImageStorageRelPath(wordId, sha256, image.originalName, randomUUID());
      const absolutePath = await ensureWordImagesDir(storageRelPath);
      staged.push({ ...image, sha256, storageRelPath, absolutePath });
      await writeWordImageFile(absolutePath, image.bytes);
    }
  } catch (error) {
    await cleanupUnusedImages(staged, new Set());
    console.error("Could not write a definition image file", error);
    return definitionImageError(500, "UPLOAD_STORAGE_WRITE_FAILED");
  }

  let saved: ScanwordDefinitionImage[];
  try {
    saved = await prisma.$transaction(async (tx) => {
      // Lock the word first, in the same order as word deletion.
      const word = await tx.word_v.updateMany({
        where: { id: wordId, is_deleted: false },
        data: { isImageable: true },
      });
      if (!word.count) throw new DefinitionUnavailable();
      const definitions = await tx.$queryRaw<Array<{ id: bigint }>>`
        SELECT id FROM opred_v WHERE id = ${opredId} AND word_id = ${wordId} AND is_deleted = false FOR UPDATE
      `;
      if (!definitions.length) throw new DefinitionUnavailable();
      const rows: ScanwordDefinitionImage[] = [];
      for (const image of staged) {
        const row = await tx.scanwordDefinitionImage.upsert({
          where: { opredId_sha256: { opredId, sha256: image.sha256 } },
          update: {},
          create: {
            opredId,
            fileName: image.originalName,
            mimeType: image.mimeType,
            storageRelPath: image.storageRelPath,
            sha256: image.sha256,
            sizeBytes: BigInt(image.bytes.length),
            width: image.width,
            height: image.height,
            aspectRatio: computeImageAspectRatio(image.width, image.height),
            needsReview,
            createdBy,
          },
        });
        if (row.storageRelPath !== image.storageRelPath) {
          try {
            const existingPath = await ensureWordImagesDir(row.storageRelPath);
            try {
              await access(existingPath);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
              await writeWordImageFile(existingPath, image.bytes);
            }
          } catch (error) {
            throw new ImageStorageWriteFailed("Could not restore the existing definition image file", { cause: error });
          }
        }
        rows.push(row);
      }
      return rows;
    });
  } catch (error) {
    if (error instanceof DefinitionUnavailable) {
      await cleanupUnusedImages(staged, new Set());
      return definitionImageError(404, "DEFINITION_NOT_FOUND");
    }
    // A connection failure may occur after commit. Clean up only paths confirmed unused.
    try {
      const rows = await prisma.scanwordDefinitionImage.findMany({
        where: { opredId, sha256: { in: staged.map((image) => image.sha256) } },
        select: { storageRelPath: true },
      });
      await cleanupUnusedImages(staged, new Set(rows.map((row) => row.storageRelPath)));
    } catch (lookupError) {
      console.error("Could not confirm which definition image files were saved", lookupError);
    }
    if (error instanceof ImageStorageWriteFailed) {
      console.error(error);
      return definitionImageError(500, "UPLOAD_STORAGE_WRITE_FAILED");
    }
    console.error("Could not save definition images", error);
    return definitionImageError(500, "UPLOAD_DB_WRITE_FAILED");
  }
  await cleanupUnusedImages(staged, new Set(saved.map((row) => row.storageRelPath)));
  const result = saved.map((image) => toDefinitionImageDto(image, wordId));
  return NextResponse.json({ success: true, image: result[0], images: result });
}
