import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/auth";
import { prisma } from "@/lib/db";
import { canReadDictionaryImages, listDefinitionImages } from "@/lib/definitionImages";
import { readWordImageUpload } from "@/lib/readWordImageUpload";
import { getImageWriteAccess } from "@/lib/reviewImageAccess";
import { isScanwordist } from "@/lib/roles";
import { isMissingWordImagesRelationError } from "@/lib/scanwordWordImages";
import { storeWordImage, toImageDto } from "@/lib/storeWordImage";
import { getNumericUserId } from "@/lib/user";

function error(status: number, message: string, errorCode: string) {
  return NextResponse.json({ success: false, message, errorCode }, { status });
}

async function ensureReadAuthorized() {
  const session = await getServerSession(authOptions);
  const role = (session?.user as { role?: string | null } | null)?.role ?? null;
  const allowed = await canReadDictionaryImages(role);
  if (!session || !allowed) {
    return { session: null, response: error(session ? 403 : 401, "Unauthorized", "UNAUTHORIZED") };
  }
  return { session, response: null };
}

async function parseWordId(raw: string): Promise<bigint | null> {
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await ensureReadAuthorized();
  if (auth.response) return auth.response;

  const { id } = await context.params;
  const wordId = await parseWordId(id);
  if (wordId == null) {
    return error(400, "Invalid word id", "INVALID_WORD_ID");
  }

  let images: Array<{
    id: bigint;
    wordId: bigint;
    fileName: string;
    mimeType: string;
    width: number;
    height: number;
    aspectRatio: Prisma.Decimal;
    needsReview: boolean;
  }> = [];
  try {
    images = await prisma.scanwordWordImage.findMany({
      where: { wordId, ...(isScanwordist(auth.session.user.role) ? { word: { is_deleted: false } } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        wordId: true,
        fileName: true,
        mimeType: true,
        width: true,
        height: true,
        aspectRatio: true,
        needsReview: true,
      },
    });
  } catch (dbError) {
    if (!isMissingWordImagesRelationError(dbError)) throw dbError;
    return NextResponse.json({
      success: true,
      images: [],
      storageReady: false,
    });
  }

  const definitionImages =
    new URL(req.url).searchParams.get("includeDefinitionImages") === "1"
      ? await listDefinitionImages(wordId).catch((dbError: unknown) => {
          if (!isMissingWordImagesRelationError(dbError)) throw dbError;
          return [];
        })
      : [];
  return NextResponse.json({
    success: true,
    images: [...definitionImages, ...images.map(toImageDto)],
  });
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return error(401, "Unauthorized", "UNAUTHORIZED");

  let wordId: bigint | null;
  let access: Awaited<ReturnType<typeof getImageWriteAccess>>;
  try {
    access = await getImageWriteAccess(req, session.user);
    if (!access) return error(403, "Forbidden", "FORBIDDEN");
    wordId = await parseWordId((await context.params).id);
    if (wordId === null) return error(400, "Invalid word id", "INVALID_WORD_ID");
    const word = await prisma.word_v.findFirst({
      where: { id: wordId, is_deleted: false, ...access.wordConstraints },
      select: { id: true },
    });
    if (!word) return error(404, "Word not found", "WORD_NOT_FOUND");
  } catch (dbError) {
    console.error("Word image upload failed while reading the word", dbError);
    return error(500, "Failed to read word data", "UPLOAD_DB_READ_FAILED");
  }

  const upload = await readWordImageUpload(req, access.photoArea);
  if (upload instanceof NextResponse) return upload;

  return storeWordImage({
    wordId,
    ...upload,
    createdBy: getNumericUserId(session.user),
  });
}
