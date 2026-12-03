import "server-only";

import { getPhotoAreaSize, type PhotoAreaSize } from "@megacross/cross-clues";
import type { Session } from "next-auth";
import { z } from "zod";
import { hasPermissionAsync, Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { isScanwordist } from "@/lib/roles";
import { parseScanwordId, scanwordIssueScope } from "@/lib/scanwordAccess";

const slotIdSchema = z.number().int().nonnegative();
const querySlotIdSchema = z.string().regex(/^\d+$/u).transform(Number).pipe(slotIdSchema);
const photoBoundsSchema = z.object({
  minRow: slotIdSchema,
  minCol: slotIdSchema,
  maxRow: slotIdSchema,
  maxCol: slotIdSchema,
});
const templateSchema = z.object({
  key: z.string(),
  langId: z.number().int().positive().nullish(),
  slots: z.array(z.unknown()),
  clueGroups: z.array(z.object({ key: z.string(), areaCellCount: z.number().optional() })).optional(),
});
const slotSchema = z.object({
  slotId: slotIdSchema,
  len: z.number().int().positive(),
  wordId: z.string().nullish(),
  definition: z.string().optional(),
  isPhotoDefinition: z.literal(true),
  photoAreaBounds: photoBoundsSchema,
  clueCell: z.object({ key: z.string() }).nullish(),
});
const reviewSchema = z.object({ version: z.literal(1), templates: z.array(z.unknown()) });

type ImageWriteAccess =
  | { scope: "dictionary"; wordConstraints?: undefined; photoArea?: undefined }
  | {
      scope: "review";
      wordConstraints: { langId: number; length: number };
      photoArea: PhotoAreaSize;
      originalWordId: string | null;
      originalDefinition: string;
    };

function readReviewData(raw: unknown) {
  try {
    return reviewSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw).data;
  } catch {
    return undefined;
  }
}

function hasFieldValue(value: unknown, field: string, expected: string | number) {
  return value != null && typeof value === "object" && (value as Record<string, unknown>)[field] === expected;
}

export async function getImageWriteAccess(
  req: Request,
  user: Session["user"] | null,
): Promise<ImageWriteAccess | null> {
  if (!user) return null;
  if (!isScanwordist(user.role)) {
    return (await hasPermissionAsync(user.role, Permissions.DictionaryWrite)) ? { scope: "dictionary" } : null;
  }

  const query = new URL(req.url).searchParams;
  const jobId = parseScanwordId(query.get("reviewJobId"));
  const templateKey = query.get("templateKey");
  const slotId = querySlotIdSchema.safeParse(query.get("slotId")).data;
  if (jobId === null || !templateKey || slotId === undefined) return null;

  const job = await prisma.scanwordFillJob.findFirst({
    where: { id: jobId, status: "review", issue: { ...scanwordIssueScope(user), deletedAt: null } },
    select: { reviewData: true },
  });
  const review = readReviewData(job?.reviewData);
  const template = templateSchema.safeParse(
    review?.templates.find((value) => hasFieldValue(value, "key", templateKey)),
  ).data;
  if (!template?.langId) return null;
  const slot = slotSchema.safeParse(template.slots.find((value) => hasFieldValue(value, "slotId", slotId))).data;
  if (!slot) return null;
  const photoArea = getPhotoAreaSize(slot.photoAreaBounds);
  const group = template.clueGroups?.find((item) => item.key === slot.clueCell?.key);
  if (!photoArea || photoArea.width * photoArea.height <= 1 || (group && (group.areaCellCount ?? 1) <= 1)) {
    return null;
  }

  return {
    scope: "review",
    wordConstraints: { langId: template.langId, length: slot.len },
    photoArea,
    originalWordId: slot.wordId ?? null,
    originalDefinition: slot.definition?.trim() ?? "",
  };
}
