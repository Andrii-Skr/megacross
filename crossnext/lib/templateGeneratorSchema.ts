import { isSupportedTemplatePictureSize } from "@megacross/cross-format";
import { CUTOUT_PRESETS, matchesSourceCutoutSize } from "@megacross/cross-format/template-cutouts";
import { z } from "zod";

export const generatorModeSchema = z.enum(["optimal", "standard"]);
export const cutoutPresetSchema = z.enum(CUTOUT_PRESETS);
export const DEFAULT_GENERATOR_MODE = "optimal";
export type GeneratorMode = z.infer<typeof generatorModeSchema>;

export const pictureSizeSchema = z
  .object({ width: z.number().int(), height: z.number().int() })
  .refine(({ width, height }) => isSupportedTemplatePictureSize(width, height));

const pictureSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto"), count: z.number().int().min(0).max(20) }),
  z.object({
    mode: z.literal("manual"),
    items: z.array(pictureSizeSchema).max(20),
  }),
]);

export const templateGenerationSchema = z
  .object({
    rows: z.number().int().min(5).max(40),
    cols: z.number().int().min(5).max(40),
    resultCount: z.number().int().min(1).max(150),
    generatorMode: generatorModeSchema.default(DEFAULT_GENERATOR_MODE),
    dictionaryFilterId: z.number().int().positive().nullable().optional(),
    pictures: pictureSchema,
    cutoutPresetId: cutoutPresetSchema,
    seed: z
      .union([z.string().max(128), z.number()])
      .nullable()
      .optional(),
  })
  .refine(({ cutoutPresetId, rows, cols }) => matchesSourceCutoutSize(cutoutPresetId, rows, cols), {
    path: ["cutoutPresetId"],
  });
