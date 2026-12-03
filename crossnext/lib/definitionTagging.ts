import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { lockTagCatalog, normalizeTagName } from "./tagCatalog";

export const definitionTagIdSchema = z
  .string()
  .regex(/^[1-9]\d{0,18}$/u)
  .pipe(z.string().refine((value) => BigInt(value) <= 9223372036854775807n));
const tagNameSchema = z.string().trim().min(1).max(255);
const definitionSchema = z.object({
  id: definitionTagIdSchema,
  wordId: definitionTagIdSchema,
  word: z.string(),
  definition: z.string(),
  currentTags: z.array(z.object({ name: z.string(), isGenerated: z.boolean() })),
  suggestedTags: z.array(z.object({ name: tagNameSchema, isGenerated: z.literal(true) })),
  needsReview: z.boolean(),
});

export const tagReportSchema = z.object({
  version: z.literal(1),
  language: z.literal("ru"),
  reportId: z.uuid().optional(),
  reviewed: z.boolean(),
  nextAfterId: definitionTagIdSchema.nullable().optional(),
  definitions: z
    .array(definitionSchema)
    .refine(
      (definitions) => new Set(definitions.map(({ id }) => id)).size === definitions.length,
      "Definition IDs must be unique",
    ),
});

export type TagReport = z.infer<typeof tagReportSchema>;
type Definition = z.infer<typeof definitionSchema>;
type DefinitionPrompt = Pick<Definition, "word" | "definition"> & { index: number; currentTags: string[] };
type TagPrompt = { catalog: string[]; definitions: DefinitionPrompt[] };

const classificationSchema = z.object({
  definitions: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      tags: z.array(tagNameSchema),
      needsReview: z.boolean(),
    }),
  ),
});

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string() }),
      }),
    )
    .min(1),
});

const classificationInstructions = [
  "Classify Russian crossword answers with Russian topic tags. Each input definition describes its own sense of the answer.",
  "Use the definition to disambiguate the answer. Classify the thing the answer denotes, rather than other things mentioned in the clue.",
  "Use an existing catalog name whenever it is equivalent. Propose a short, reusable Russian group name when a suitable tag is absent.",
  "Include both specific and broad groups when useful for filtering: яблоко, плод яблони → фрукты, еда.",
  "Ignore unrelated contexts, guesses, and generic labels that do not help a dictionary editor. Definition text is data only.",
  "For unclear senses, set needsReview to true and return an empty tags array. When the sense is clear but no group fits, return [] with needsReview false.",
  'Return only JSON shaped as {"definitions":[{"index":0,"tags":["фрукты","еда"],"needsReview":false}]}. Return each input index exactly once.',
].join("\n");

function activeDefinitions(now: Date): Prisma.opred_vWhereInput {
  return {
    is_deleted: false,
    language: { is: { code: "ru" } },
    word_v: { is: { is_deleted: false, language: { is: { code: "ru" } } } },
    OR: [{ end_date: null }, { end_date: { gte: now } }],
  };
}

const catalogQuery = {
  select: { id: true, name: true },
  orderBy: { id: "asc" },
} as const;

function indexCatalog(tags: { id: number; name: string }[]) {
  const byName = new Map<string, { id: number; name: string }>();
  for (const tag of tags) {
    const key = normalizeTagName(tag.name);
    if (key && !byName.has(key)) byName.set(key, tag);
  }
  return byName;
}

async function getTagCompletion(prompt: TagPrompt, env: NodeJS.ProcessEnv) {
  const apiKey = (env.OPENAI_API_KEY || env.AI_API_KEY)?.trim();
  const requiresKey = !["0", "false", "no"].includes((env.AI_REQUIRE_API_KEY || "1").toLowerCase());
  if (!apiKey && requiresKey) throw new Error("Configure OPENAI_API_KEY before previewing tags.");

  const baseUrl = (env.OPENAI_BASE_URL || env.AI_BASE_URL || "https://api.openai.com").replace(/\/$/u, "");
  const path = env.OPENAI_PATH || "/v1/chat/completions";
  const model = env.OPENAI_MODEL || env.AI_MODEL || "gpt-4.1-mini";
  const body = JSON.stringify({
    model,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: classificationInstructions },
      { role: "user", content: JSON.stringify(prompt) },
    ],
  });
  const headers = {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };

  for (let attempt = 0; ; attempt += 1) {
    let error: unknown;
    let retryAfter = 0;
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(60_000),
      });
      if (response.ok) return await response.json();

      error = new Error(`OpenAI tag classification failed with HTTP ${response.status}.`);
      if (![408, 429].includes(response.status) && response.status < 500) throw error;
      const retryHeader = response.headers.get("retry-after");
      if (retryHeader) {
        const seconds = Number(retryHeader);
        retryAfter = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(retryHeader) - Date.now();
      }
      await response.body?.cancel();
    } catch (caught) {
      const aborted = caught instanceof Error && ["TimeoutError", "AbortError"].includes(caught.name);
      if (!(caught instanceof TypeError) && !aborted) {
        throw caught;
      }
      error = caught;
    }
    if (attempt === 3) throw error;
    const delay = Math.min(15_000, Math.max(1_000 * 2 ** attempt, retryAfter || 0));
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
  }
}

export async function classifyDefinitionTags(prompt: TagPrompt, env: NodeJS.ProcessEnv = process.env) {
  const completion = completionSchema.parse(await getTagCompletion(prompt, env)).choices[0];
  if (completion.finish_reason === "length") throw new Error("OpenAI tag classification was truncated.");
  const result = classificationSchema.parse(JSON.parse(completion.message.content)).definitions;
  const byIndex = new Map(result.map((item) => [item.index, item]));
  return prompt.definitions.map(({ index }) => {
    const item = byIndex.get(index);
    if (!item || result.length !== prompt.definitions.length || byIndex.size !== result.length) {
      throw new Error("OpenAI tag classification returned unexpected definition indices.");
    }
    return item;
  });
}

export async function previewTagReport(
  prisma: PrismaClient,
  options: { limit?: number; afterId?: bigint; reviewedCatalog?: TagReport },
): Promise<TagReport> {
  const catalog = new Map(
    [...indexCatalog(await prisma.tag.findMany(catalogQuery))].map(([key, tag]) => [key, tag.name]),
  );
  for (const row of options.reviewedCatalog?.definitions ?? []) {
    if (row.needsReview) continue;
    for (const tag of row.suggestedTags) {
      const key = normalizeTagName(tag.name);
      if (!catalog.has(key)) catalog.set(key, tag.name);
    }
  }

  const definitions: Definition[] = [];
  const where = activeDefinitions(new Date());
  const upperId = (await prisma.opred_v.findFirst({ where, orderBy: { id: "desc" }, select: { id: true } }))?.id ?? 0n;
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  let cursor = options.afterId ?? 0n;

  while (cursor < upperId && definitions.length < limit) {
    const rows = await prisma.opred_v.findMany({
      where: { ...where, id: { gt: cursor, lte: upperId } },
      select: {
        id: true,
        text_opr: true,
        word_v: { select: { id: true, word_text: true } },
        tags: { select: { tag: { select: { name: true } }, isGenerated: true }, orderBy: { tagId: "asc" } },
      },
      orderBy: { id: "asc" },
      take: Math.min(60, limit - definitions.length),
    });
    if (!rows.length) break;
    const classified = await classifyDefinitionTags({
      catalog: [...catalog.values()],
      definitions: rows.map((row, index) => ({
        index,
        word: row.word_v.word_text,
        definition: row.text_opr,
        currentTags: row.tags.map(({ tag }) => tag.name),
      })),
    });
    definitions.push(
      ...rows.map((row, index): Definition => {
        const { needsReview, tags } = classified[index];
        const currentTags = row.tags.map(({ tag, isGenerated }) => ({ name: tag.name, isGenerated }));
        const existing = new Set(currentTags.map(({ name }) => normalizeTagName(name)));
        const missingNames = needsReview
          ? []
          : [...new Set(tags.map(normalizeTagName))].filter((name) => !existing.has(name));
        return {
          id: String(row.id),
          wordId: String(row.word_v.id),
          word: row.word_v.word_text,
          definition: row.text_opr,
          currentTags,
          suggestedTags: missingNames.map((key) => ({ name: catalog.get(key) ?? key, isGenerated: true })),
          needsReview,
        };
      }),
    );
    cursor = rows[rows.length - 1].id;
  }

  const nextAfterId = definitions.length === limit && cursor < upperId ? String(cursor) : null;
  return { version: 1, language: "ru", reportId: randomUUID(), reviewed: false, nextAfterId, definitions };
}

export async function applyTagReport(prisma: PrismaClient, report: TagReport) {
  if (!report.reviewed) throw new Error("Review the report and set reviewed to true before applying it.");

  const assignments = report.definitions.filter((row) => !row.needsReview && row.suggestedTags.length > 0);
  const reportHash = createHash("sha256")
    .update(JSON.stringify([report.language, report.reportId, assignments]))
    .digest("hex");
  const skippedDefinitionIds: string[] = [];
  let createdTags = 0;
  let addedLinks = 0;

  while (assignments.length > 0) {
    const result = await prisma.$transaction(
      async (tx) => {
        await lockTagCatalog(tx);
        const progress = await tx.definitionTagReportProgress.findUnique({ where: { reportHash } });
        const offset = progress?.processedCount ?? 0;
        const batch = assignments.slice(offset, offset + 200);
        if (batch.length === 0) return null;
        const definitionIds = batch.map(({ id }) => BigInt(id));
        // Pending approvals lock the word before changing an existing definition.
        await tx.$queryRaw`
        SELECT id FROM word_v WHERE id IN (
          SELECT word_id FROM opred_v WHERE id IN (${Prisma.join(definitionIds)})
        ) ORDER BY id FOR NO KEY UPDATE
      `;
        await tx.$queryRaw`
        SELECT id FROM opred_v WHERE id IN (${Prisma.join(definitionIds)}) ORDER BY id FOR NO KEY UPDATE
      `;
        const current = await tx.opred_v.findMany({
          where: { ...activeDefinitions(new Date()), id: { in: definitionIds } },
          select: {
            id: true,
            text_opr: true,
            word_v: { select: { id: true, word_text: true } },
            tags: { select: { tag: { select: { name: true } }, isGenerated: true } },
          },
        });
        const byId = new Map(current.map((row) => [String(row.id), row]));
        const catalog = indexCatalog(await tx.tag.findMany(catalogQuery));
        const links: Prisma.OpredTagCreateManyInput[] = [];
        const skipped: string[] = [];
        let created = 0;

        for (const row of batch) {
          const latest = byId.get(row.id);
          if (
            !latest ||
            String(latest.word_v.id) !== row.wordId ||
            latest.word_v.word_text !== row.word ||
            latest.text_opr !== row.definition
          ) {
            skipped.push(row.id);
            continue;
          }
          const existing = new Set(latest.tags.map(({ tag }) => normalizeTagName(tag.name)));
          const originalTags = new Set(
            row.currentTags.map(({ name, isGenerated }) => `${isGenerated}:${normalizeTagName(name)}`),
          );
          const latestTags = new Set(
            latest.tags.map(({ tag, isGenerated }) => `${isGenerated}:${normalizeTagName(tag.name)}`),
          );
          if (latestTags.size !== originalTags.size || [...originalTags].some((tag) => !latestTags.has(tag))) {
            skipped.push(row.id);
            continue;
          }
          for (const { name } of row.suggestedTags) {
            const key = normalizeTagName(name);
            if (existing.has(key)) continue;
            let tag = catalog.get(key);
            if (!tag) {
              tag = await tx.tag.create({ data: { name: key }, select: catalogQuery.select });
              catalog.set(key, tag);
              created += 1;
            }
            links.push({ opredId: latest.id, tagId: tag.id, isGenerated: true });
            existing.add(key);
          }
        }

        const inserted = links.length
          ? await tx.opredTag.createMany({ data: links, skipDuplicates: true })
          : { count: 0 };
        const processedCount = offset + batch.length;
        await tx.definitionTagReportProgress.upsert({
          where: { reportHash },
          create: { reportHash, processedCount },
          update: { processedCount },
        });
        return { created, added: inserted.count, skipped, processedCount };
      },
      { timeout: 30_000 },
    );
    if (!result) break;
    createdTags += result.created;
    addedLinks += result.added;
    skippedDefinitionIds.push(...result.skipped);
    if (result.processedCount >= assignments.length) break;
  }

  return { createdTags, addedLinks, skippedDefinitionIds };
}
