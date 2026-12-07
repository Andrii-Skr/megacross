import { ISSUE_PAGE_MAX, ISSUE_REVIEW_NOTICES, issuePageNumbersValid } from "@megacross/cross-format/issue-templates";
import { z } from "zod";
import { generatorModeSchema } from "@/lib/templateGeneratorSchema";

const positiveInteger = z.number().int().positive();
const pageNumber = positiveInteger.max(ISSUE_PAGE_MAX);
const cell = z.number().int().nonnegative();
const rect = z.object({ row: cell, col: cell, width: positiveInteger, height: positiveInteger });

export const issueTemplatePageSchema = z
  .object({
    pageFrom: pageNumber,
    pageTo: pageNumber,
    mode: z.enum(["generate", "source", "skip"]),
    rows: positiveInteger.max(207),
    cols: positiveInteger.max(207),
    puzzleType: z.enum(["scanword", "crossword"]),
    placement: z.enum(["source", "corners", "random", "manual"]),
    reviewNotices: z.array(z.enum(ISSUE_REVIEW_NOTICES)).max(ISSUE_REVIEW_NOTICES.length).optional(),
    cutouts: z.array(
      rect.extend({
        cells: z
          .array(z.tuple([cell, cell]))
          .min(1)
          .optional(),
      }),
    ),
    pictures: z.array(rect),
    source: z
      .object({
        id: z.string().min(1).max(128).optional(),
        name: z.string().min(1).max(255),
        bytes: z.base64().max(400_000).optional(),
        typeCode: z.string().length(1),
      })
      .optional(),
  })
  .refine(issuePageNumbersValid, { path: ["pageTo"] });

export const issueTemplateSchema = z.object({
  version: z.literal(1),
  pageCount: pageNumber,
  pages: z.array(issueTemplatePageSchema),
});

export const issueGenerationSchema = z.object({
  layout: issueTemplateSchema,
  dictionaryFilterId: positiveInteger.nullable().optional(),
  generatorMode: generatorModeSchema.optional(),
  seed: z
    .union([z.string().max(128), z.number()])
    .nullable()
    .optional(),
});
