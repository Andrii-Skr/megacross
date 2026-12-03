import { NextResponse } from "next/server";
import { z } from "zod";
import { generateWordImage, ImageGenerationError } from "@/lib/ai/providers/openaiImage";
import { prisma } from "@/lib/db";
import { getImageWriteAccess } from "@/lib/reviewImageAccess";
import { storeWordImage } from "@/lib/storeWordImage";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

export const runtime = "nodejs";
export const maxDuration = 300;

const schema = z.object({
  definition: z.string().trim().min(1).max(512),
  targetWidth: z.number().int().min(1).max(128),
  targetHeight: z.number().int().min(1).max(128),
});

export const POST = apiRoute<z.infer<typeof schema>, { id: string }>(
  async (req, body, params, user) => {
    const access = await getImageWriteAccess(req, user);
    if (!access) return NextResponse.json({ success: false, errorCode: "FORBIDDEN" }, { status: 403 });
    if (!/^[1-9]\d*$/.test(params.id)) {
      return NextResponse.json({ success: false, errorCode: "INVALID_WORD_ID" }, { status: 400 });
    }
    const wordId = BigInt(params.id);
    const word = await prisma.word_v.findFirst({
      where: { id: wordId, is_deleted: false, ...access.wordConstraints },
      select: { word_text: true, imageGeneratedAt: true },
    });
    if (!word) return NextResponse.json({ success: false, errorCode: "WORD_NOT_FOUND" }, { status: 404 });

    if (access.scope === "review") {
      const { width, height } = access.photoArea;
      if (body.targetWidth !== width || body.targetHeight !== height) {
        return NextResponse.json({ success: false, errorCode: "INVALID_TARGET_DIMENSIONS" }, { status: 400 });
      }
      if (access.originalWordId !== params.id || access.originalDefinition !== body.definition) {
        const definitions = await prisma.opred_v.findMany({
          where: { word_id: wordId, is_deleted: false },
          select: { text_opr: true },
        });
        if (!definitions.some((definition) => definition.text_opr.trim() === body.definition)) {
          return NextResponse.json({ success: false, errorCode: "FORBIDDEN" }, { status: 403 });
        }
      }
    }

    try {
      const image = await generateWordImage({ word: word.word_text, ...body });
      return await storeWordImage({
        wordId,
        ...image,
        originalName: "generated.png",
        generatedWord: word.word_text,
        mimeType: "image/png",
        createdBy: getNumericUserId(user),
        generatedAt: word.imageGeneratedAt ?? new Date(),
      });
    } catch (error) {
      if (error instanceof ImageGenerationError) {
        return NextResponse.json({ success: false, errorCode: error.errorCode }, { status: error.status });
      }
      throw error;
    }
  },
  { schema, requireAuth: true },
);
