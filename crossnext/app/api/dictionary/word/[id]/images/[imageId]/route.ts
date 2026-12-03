import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/auth";
import { prisma } from "@/lib/db";
import { getImageWriteAccess } from "@/lib/reviewImageAccess";
import {
  buildWordImageAbsolutePath,
  isAspectRatioAllowed,
  isMissingWordImagesRelationError,
  SCANWORD_WORD_IMAGES_NOT_READY_MESSAGE,
  safeUnlink,
} from "@/lib/scanwordWordImages";

function error(status: number, message: string, errorCode: string) {
  return NextResponse.json({ success: false, message, errorCode }, { status });
}

function parseBigIntSafe(raw: string): bigint | null {
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

export async function DELETE(req: Request, context: { params: Promise<{ id: string; imageId: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return error(401, "Unauthorized", "UNAUTHORIZED");
  const access = await getImageWriteAccess(req, session.user);
  if (!access) return error(403, "Forbidden", "FORBIDDEN");

  const { id, imageId } = await context.params;
  const wordId = parseBigIntSafe(id);
  const parsedImageId = parseBigIntSafe(imageId);
  if (wordId == null || parsedImageId == null) {
    return error(400, "Invalid image id", "INVALID_IMAGE_ID");
  }

  const where = {
    id: parsedImageId,
    wordId,
    ...(access.wordConstraints && { word: { is_deleted: false, ...access.wordConstraints } }),
  };
  try {
    const image = await prisma.scanwordWordImage.findFirst({
      where,
      select: {
        storageRelPath: true,
        width: true,
        height: true,
      },
    });
    if (!image || (access.photoArea && !isAspectRatioAllowed(image, access.photoArea))) {
      return error(404, "Image not found", "IMAGE_NOT_FOUND");
    }
    if (access.scope === "review") {
      const deleted = await prisma.scanwordWordImage.deleteMany({ where });
      if (!deleted.count) return error(404, "Image not found", "IMAGE_NOT_FOUND");
    } else {
      await prisma.scanwordWordImage.delete({ where: { id: parsedImageId } });
    }
    await safeUnlink(buildWordImageAbsolutePath(image.storageRelPath));
    return NextResponse.json({ success: true, id: imageId });
  } catch (dbError) {
    if (!isMissingWordImagesRelationError(dbError)) throw dbError;
    return error(503, SCANWORD_WORD_IMAGES_NOT_READY_MESSAGE, "WORD_IMAGE_STORAGE_NOT_READY");
  }
}
