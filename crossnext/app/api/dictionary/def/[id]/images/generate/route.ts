import { z } from "zod";
import { buildDefinitionImageVariants } from "@/lib/ai/definitionImageVariants";
import { generateWordImage, ImageGenerationError } from "@/lib/ai/providers/openaiImage";
import {
  definitionImageError,
  findImageDefinition,
  parseDefinitionImageId,
  storeDefinitionImages,
} from "@/lib/definitionImages";
import { getImageWriteAccess } from "@/lib/reviewImageAccess";
import { SCANWORD_WORD_IMAGE_MAX_BYTES, sanitizeUploadFileName } from "@/lib/scanwordWordImages";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

export const runtime = "nodejs";
export const maxDuration = 300;

const dimension = z.number().int().min(1).max(128);
const targetSchema = z.strictObject({ targetWidth: dimension, targetHeight: dimension });
const schema = z.union([targetSchema, z.strictObject({})]);

export const POST = apiRoute<z.infer<typeof schema>, { id: string }>(
  async (req, body, params, user) => {
    const access = await getImageWriteAccess(req, user);
    if (!access) return definitionImageError(403, "FORBIDDEN");
    const id = parseDefinitionImageId(params.id);
    if (id === null) return definitionImageError(400, "INVALID_DEFINITION_ID");
    const definition = await findImageDefinition(id, access.wordConstraints);
    if (!definition) return definitionImageError(404, "DEFINITION_NOT_FOUND");
    const target = targetSchema.safeParse(body);
    if (
      access.scope === "review" &&
      (!target.success ||
        target.data.targetWidth !== access.photoArea.width ||
        target.data.targetHeight !== access.photoArea.height)
    ) {
      return definitionImageError(400, "INVALID_TARGET_DIMENSIONS");
    }

    try {
      const word = definition.word_v.word_text;
      const image = await generateWordImage({
        word,
        definition: definition.text_opr,
        ...(target.success ? target.data : { targetWidth: 4, targetHeight: 4, includeGalleryCrops: true }),
      });
      const variants = target.success ? [image] : await buildDefinitionImageVariants(image);
      if (variants.some((variant) => variant.bytes.length > SCANWORD_WORD_IMAGE_MAX_BYTES)) {
        return definitionImageError(502, "AI_IMAGE_FAILED");
      }
      const stem = sanitizeUploadFileName(word.toLowerCase().replace(/[\\/]/g, "-")).slice(0, 180);
      return await storeDefinitionImages({
        opredId: id,
        wordId: definition.word_id,
        images: variants.map((variant) => ({
          ...variant,
          originalName: `${stem}-${variant.width}x${variant.height}.png`,
          mimeType: "image/png",
        })),
        createdBy: getNumericUserId(user),
        needsReview: true,
      });
    } catch (error) {
      if (error instanceof ImageGenerationError) return definitionImageError(error.status, error.errorCode);
      throw error;
    }
  },
  { requireAuth: true, schema },
);
