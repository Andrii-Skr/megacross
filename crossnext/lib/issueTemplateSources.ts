import "server-only";

import { createHash } from "node:crypto";
import { parseFshBytes } from "@megacross/cross-format";
import type { IssueTemplatePage } from "@megacross/cross-format/issue-templates";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

export const issueSourceId = z.uuid();
export const issueSourceUpload = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^/\\]+\.fsh$/iu)
    .refine((name) => !name.includes("\0")),
  typeCode: z.string().length(1),
  bytes: z.base64().max(400_000),
});

type SourceRef = { id: string; name: string; typeCode: string };
const sourceRef = { id: true, name: true, typeCode: true } as const;

export async function saveIssueSource(
  db: Prisma.TransactionClient,
  userId: number,
  input: z.infer<typeof issueSourceUpload>,
): Promise<SourceRef> {
  const parsed = issueSourceUpload.safeParse(input);
  if (!parsed.success) throw Object.assign(new Error("Invalid FSH upload"), { status: 400, code: "INVALID_FSH" });
  const { name, bytes, typeCode } = parsed.data;
  const content = Buffer.from(bytes, "base64");
  try {
    const grid = parseFshBytes(content);
    if (grid.templateTypeCode !== typeCode) throw new Error("FSH type mismatch");
  } catch {
    throw Object.assign(new Error("Invalid FSH upload"), { status: 400, code: "INVALID_FSH" });
  }
  const digest = createHash("sha256").update(content).digest("hex");
  return db.scanwordIssueTemplateSource.upsert({
    where: { userId_name_digest: { userId, name, digest } },
    update: {},
    create: { userId, name, digest, typeCode, content },
    select: sourceRef,
  });
}

export async function persistIssuePageSources(
  db: Prisma.TransactionClient,
  userId: number,
  pages: IssueTemplatePage[],
  share = false,
): Promise<IssueTemplatePage[]> {
  const resolved: IssueTemplatePage[] = [];
  const makeShared = new Set<string>();
  for (const page of pages) {
    if (!page.source) {
      resolved.push(page);
      continue;
    }
    const { id, name, bytes, typeCode } = page.source;
    const source = bytes
      ? await saveIssueSource(db, userId, { name, bytes, typeCode })
      : issueSourceId.safeParse(id).success
        ? await db.scanwordIssueTemplateSource.findFirst({
            where: { id, OR: [{ userId }, { shared: true }] },
            select: sourceRef,
          })
        : null;
    if (!source) throw Object.assign(new Error("FSH source unavailable"), { status: 404, code: "SOURCE_NOT_FOUND" });
    if (share) makeShared.add(source.id);
    resolved.push({ ...page, source });
  }
  if (makeShared.size) {
    await db.scanwordIssueTemplateSource.updateMany({
      where: { id: { in: [...makeShared] }, userId },
      data: { shared: true },
    });
  }
  return resolved;
}
