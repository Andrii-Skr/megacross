import fs from "node:fs/promises";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  canReadDictionaryImages,
  definitionImageError,
  definitionImageWhere,
  findDefinitionImage,
  parseDefinitionImageId,
} from "@/lib/definitionImages";
import { getImageWriteAccess } from "@/lib/reviewImageAccess";
import { buildWordImageAbsolutePath, isAspectRatioAllowed, safeUnlink } from "@/lib/scanwordWordImages";
import { apiRoute } from "@/utils/appRoute";

type Params = { id: string; imageId: string };

export const GET = apiRoute<unknown, Params>(
  async (_req, _body, params, user) => {
    if (!(await canReadDictionaryImages(user?.role ?? null))) return definitionImageError(403, "FORBIDDEN");
    const opredId = parseDefinitionImageId(params.id);
    const id = parseDefinitionImageId(params.imageId);
    if (opredId === null || id === null) return definitionImageError(400, "INVALID_IMAGE_ID");
    const image = await findDefinitionImage(opredId, id);
    if (!image) return definitionImageError(404, "IMAGE_NOT_FOUND");
    try {
      const buffer = await fs.readFile(buildWordImageAbsolutePath(image.storageRelPath));
      return new NextResponse(buffer, {
        headers: {
          "Content-Type": image.mimeType,
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return definitionImageError(404, "IMAGE_FILE_NOT_FOUND");
    }
  },
  { requireAuth: true },
);

export const DELETE = apiRoute<unknown, Params>(
  async (req, _body, params, user) => {
    const access = await getImageWriteAccess(req, user);
    if (!access) return definitionImageError(403, "FORBIDDEN");
    const opredId = parseDefinitionImageId(params.id);
    const id = parseDefinitionImageId(params.imageId);
    if (opredId === null || id === null) return definitionImageError(400, "INVALID_IMAGE_ID");
    const image = await findDefinitionImage(opredId, id, access.wordConstraints);
    if (!image || (access.photoArea && !isAspectRatioAllowed(image, access.photoArea))) {
      return definitionImageError(404, "IMAGE_NOT_FOUND");
    }
    const where =
      access.scope === "review" ? definitionImageWhere(opredId, id, access.wordConstraints) : { id, opredId };
    const deleted = await prisma.scanwordDefinitionImage.deleteMany({ where });
    if (!deleted.count) return definitionImageError(404, "IMAGE_NOT_FOUND");
    try {
      await safeUnlink(buildWordImageAbsolutePath(image.storageRelPath));
    } catch (error) {
      console.error("Could not remove a deleted definition image file", error);
    }
    return NextResponse.json({ success: true });
  },
  { requireAuth: true },
);
