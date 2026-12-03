import type { Prisma } from "@prisma/client";

export function normalizeTagName(name: string) {
  return name.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("ru");
}

export async function lockTagCatalog(tx: Pick<Prisma.TransactionClient, "$queryRaw">) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('ru-dictionary-tag-backfill', 0))`;
}

export async function findOrCreateCatalogTag(tx: Pick<Prisma.TransactionClient, "tag">, name: string) {
  const key = normalizeTagName(name);
  const tags = await tx.tag.findMany({ orderBy: { id: "asc" } });
  return tags.find((tag) => normalizeTagName(tag.name) === key) ?? tx.tag.create({ data: { name } });
}
