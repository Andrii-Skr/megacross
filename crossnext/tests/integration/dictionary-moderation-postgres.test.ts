import { createHash, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  return {
    prisma: new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.MEGACROSS_REVIEW_TEST_DATABASE_URL ?? "postgresql://localhost:1/unconfigured",
      }),
    }),
  };
});
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/lib/db")).prisma }));
vi.mock("../../../cross/server/src/db/prisma", async () => ({ createPrismaClient: () => prisma }));
vi.mock("@/lib/authz", () => ({
  Permissions: {
    AdminAccess: "admin:access",
    PendingReview: "pending:review",
    DictionaryWrite: "dictionary:write",
    TagsAdminAccess: "tags:admin",
    TagsWrite: "tags:write",
  },
  hasPermissionAsync: async () => true,
  requirePermissionAsync: async () => {},
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "ru" }));

import { prisma } from "@/lib/db";
import { applyTagReport, type TagReport } from "@/lib/definitionTagging";
import { loadDictionaryByTemplate } from "../../../cross/server/src/services/dictionary";
import { mergeTagAction } from "../../app/actions/admin";
import { approvePendingAction, savePendingAction } from "../../app/actions/admin-pending";
import { POST as bulk } from "../../app/api/dictionary/bulk-tags/route";
import { POST as stats } from "../../app/api/dictionary/filter-stats/route";
import { GET } from "../../app/api/dictionary/route";
import { POST as createTag } from "../../app/api/tags/route";
import { makeCtx, makeReq } from "../api/_utils";
import { setAuthed } from "../mocks";

// Opt-in: point only at a disposable PostgreSQL with the current Prisma schema.
// Fixtures use a unique language and are removed after the run.
describe.skipIf(!process.env.MEGACROSS_REVIEW_TEST_DATABASE_URL)("PostgreSQL review regressions", () => {
  const langCode = `rv${Date.now().toString(36).slice(-6)}`;
  let langId: number;
  beforeAll(async () => {
    setAuthed({ id: "17", role: "ADMIN" });
    langId = (await prisma.language.create({ data: { code: langCode, name: "Isolated audit" } })).id;
    await prisma.difficulty.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
    for (const text of ["кот", "барсик"]) {
      const word = await prisma.word_v.create({ data: { word_text: text, length: text.length, langId, korny: "" } });
      await prisma.opred_v.createMany({
        data: ["кот домашний", "Животное"].map((text_opr) => ({ word_id: word.id, text_opr, langId })),
      });
    }
  });
  afterAll(async () => {
    try {
      if (langId != null) {
        await prisma.pendingWords.deleteMany({ where: { langId } });
        await prisma.word_v.deleteMany({ where: { langId } });
        await prisma.tag.deleteMany({ where: { name: { startsWith: `review-${langCode}-` } } });
        await prisma.language.delete({ where: { id: langId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });
  it.each([
    "contains",
    "exact",
    "startsWith",
  ])("agrees on list, statistics and bulk target counts in %s mode", async (searchMode) => {
    const list = await GET(
      makeReq("GET", `http://localhost/api/dictionary?lang=${langCode}&q=кот&scope=both&mode=${searchMode}`),
      makeCtx({}),
    );
    const result = await list.json();
    expect(list.status).toBe(200);
    expect(result.items.map((word: { opred_v: unknown[] }) => word.opred_v.length)).toEqual([2, 1]);
    expect(result.totalDefs).toBe(3);
    const filter = { language: langCode, query: "кот", scope: "both", searchMode };
    const counts = await stats(makeReq("POST", "http://localhost/api/dictionary/filter-stats", filter), makeCtx({}));
    expect(await counts.json()).toMatchObject({ totalWords: 2, totalDefs: 3 });
    const tag = await prisma.tag.create({ data: { name: `review-${langCode}-${searchMode}` } });
    const applied = await bulk(
      makeReq("POST", "http://localhost/api/dictionary/bulk-tags", {
        action: "applyTags",
        tagIds: [tag.id],
        selectAllAcrossFilter: true,
        filter,
      }),
      makeCtx({}),
    );
    expect(await applied.json()).toEqual({ applied: 3 });
    expect(await prisma.opredTag.count({ where: { tagId: tag.id } })).toBe(3);
  });
  it.each(["exact", "startsWith"])("uses token boundaries in a real saved template %s query", async (searchMode) => {
    const result = await loadDictionaryByTemplate({ language: langCode, query: "кот", scope: "def", searchMode });
    expect([...result.values()].flat()).toEqual(expect.arrayContaining(["КОТ", "БАРСИК"]));
  });
  it("finds prefix candidates through the active language replacement map", async () => {
    await prisma.language.update({ where: { id: langId }, data: { wordReplaceMap: { ё: "е", й: "и" } } });
    const words = await prisma.word_v.createManyAndReturn({
      data: [
        { word_text: "йод-1", word_text_norm: "иод-1", length: 5, langId, korny: "" },
        { word_text: "йод", word_text_norm: "иод", length: 3, langId, korny: "" },
      ],
    });
    await prisma.opred_v.createMany({
      data: words.map((word) => ({ word_id: word.id, text_opr: "Prefix regression fixture", langId })),
    });
    for (const prefix of ["ИО", "ЙО"]) {
      const response = await GET(
        makeReq(
          "GET",
          `http://localhost/api/dictionary?lang=${langCode}&wordPrefix=${encodeURIComponent(prefix)}&take=1`,
        ),
        makeCtx({}),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ items: [{ word_text: "иод" }] });
    }
  });
  it.each([false, true])("serializes concurrent different pending cards for existing=%s", async (existing) => {
    const word_text = existing ? "pendingexisting" : "pendingnew";
    const target = existing
      ? await prisma.word_v.create({ data: { word_text, length: word_text.length, langId, korny: "" } })
      : null;
    const cards = await Promise.all(
      Array.from({ length: 4 }, () =>
        prisma.pendingWords.create({
          data: {
            word_text,
            length: word_text.length,
            langId,
            targetWordId: target?.id,
            note: JSON.stringify({ kind: target ? "addDefinition" : "newWord" }),
            descriptions: { create: { description: "Shared clue", difficulty: 1, note: "" } },
          },
        }),
      ),
    );
    await Promise.all(
      cards.map(async (card) => {
        const data = new FormData();
        data.set("id", String(card.id));
        await approvePendingAction(data);
      }),
    );
    const words = await prisma.word_v.findMany({ where: { word_text, langId }, include: { opred_v: true } });
    expect(words).toHaveLength(1);
    expect(words[0].opred_v).toHaveLength(1);
    expect(
      await prisma.pendingWords.count({ where: { id: { in: cards.map((card) => card.id) }, status: "APPROVED" } }),
    ).toBe(4);
  });
  it("rolls back attempts to remove the last pending description", async () => {
    const card = await prisma.pendingWords.create({
      data: {
        word_text: "guard",
        length: 5,
        langId,
        note: "",
        descriptions: { create: { description: "Required clue", difficulty: 1, note: "" } },
      },
      include: { descriptions: true },
    });
    const form = new FormData();
    form.set("id", String(card.id));
    form.set("word", "changed");
    form.set("delete_desc_ids", String(card.descriptions[0].id));
    await expect(savePendingAction(form)).rejects.toMatchObject({ status: 400 });
    expect(await prisma.pendingDescriptions.count({ where: { pendingWordId: card.id } })).toBe(1);
    expect((await prisma.pendingWords.findUnique({ where: { id: card.id } }))?.word_text).toBe("guard");
  });
  it("preserves the origin of retained tags when approving an edit", async () => {
    const word = await prisma.word_v.findFirstOrThrow({ where: { word_text: "кот", langId } });
    const definition = await prisma.opred_v.findFirstOrThrow({ where: { word_id: word.id, text_opr: "Животное" } });
    const [retained, removed, added] = await Promise.all(
      ["retained", "removed", "added"].map((name) =>
        prisma.tag.create({ data: { name: `review-${langCode}-${name}` } }),
      ),
    );
    await prisma.opredTag.createMany({
      data: [retained, removed].map(({ id }) => ({ opredId: definition.id, tagId: id, isGenerated: true })),
    });
    const pending = await prisma.pendingWords.create({
      data: {
        targetWordId: word.id,
        word_text: word.word_text,
        length: word.length,
        langId,
        note: "",
        descriptions: {
          create: {
            description: definition.text_opr,
            difficulty: 1,
            note: JSON.stringify({ kind: "editDef", opredId: String(definition.id), tags: [retained.id, added.id] }),
          },
        },
      },
    });
    const form = new FormData();
    form.set("id", String(pending.id));
    await approvePendingAction(form);
    const links = await prisma.opredTag.findMany({ where: { opredId: definition.id } });
    expect(links.find(({ tagId }) => tagId === retained.id)?.isGenerated).toBe(true);
    expect(links.find(({ tagId }) => tagId === added.id)?.isGenerated).toBe(false);
    expect(links.some(({ tagId }) => tagId === removed.id)).toBe(false);
  });
  it("preserves generated origins on tag merge and gives manual assignments precedence", async () => {
    const [source, target] = await Promise.all(
      ["source", "target"].map((name) => prisma.tag.create({ data: { name: `review-${langCode}-${name}` } })),
    );
    const word = await prisma.word_v.findFirstOrThrow({ where: { word_text: "барсик", langId } });
    const definitions = await prisma.opred_v.findMany({ where: { word_id: word.id }, orderBy: { id: "asc" } });
    const [generated, manual] = definitions;
    await prisma.opredTag.createMany({
      data: [
        { opredId: generated.id, tagId: source.id, isGenerated: true },
        { opredId: manual.id, tagId: source.id },
        { opredId: manual.id, tagId: target.id, isGenerated: true },
      ],
    });
    const form = new FormData();
    form.set("sourceId", String(source.id));
    form.set("targetName", target.name);
    await mergeTagAction(form);
    const links = await prisma.opredTag.findMany({
      where: { tagId: { in: [source.id, target.id] } },
      orderBy: { opredId: "asc" },
    });
    expect(links).toMatchObject([
      { opredId: generated.id, tagId: target.id, isGenerated: true },
      { opredId: manual.id, tagId: target.id, isGenerated: false },
    ]);
  });
  it("resumes tag reports after a failed batch and preserves a manual removal", async () => {
    const { id: russianId } = await prisma.language.upsert({
      where: { code: "ru" },
      update: {},
      create: { code: "ru", name: "Russian" },
      select: { id: true },
    });
    const wordText = `review-${langCode}`;
    const tagName = `review-${langCode}-resumed`;
    const word = await prisma.word_v.create({
      data: { word_text: wordText, length: wordText.length, langId: russianId, korny: "" },
    });
    const report: TagReport = { version: 1, language: "ru", reviewed: true, reportId: randomUUID(), definitions: [] };
    try {
      const definitions = await prisma.opred_v.createManyAndReturn({
        data: Array.from({ length: 201 }, (_, i) => ({
          word_id: word.id,
          text_opr: `Review regression fixture ${i}`,
          langId: russianId,
        })),
      });
      report.definitions = definitions.map((row) => ({
        id: String(row.id),
        wordId: String(word.id),
        word: wordText,
        definition: row.text_opr,
        currentTags: [],
        suggestedTags: [{ name: tagName, isGenerated: true }],
        needsReview: false,
      }));
      let batches = 0;
      const interrupted = {
        $transaction: async (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
          if (++batches > 1) throw new Error("fixture connection outage");
          return prisma.$transaction(callback);
        },
      } as PrismaClient;
      const [, equivalent] = await Promise.all([
        expect(applyTagReport(interrupted, report)).rejects.toThrow("fixture connection outage"),
        createTag(makeReq("POST", "http://localhost/api/tags", { name: tagName.toUpperCase() }), makeCtx({})),
      ]);
      const tags = await prisma.tag.findMany({ where: { name: { equals: tagName, mode: "insensitive" } } });
      expect(tags).toHaveLength(1);
      const [tag] = tags;
      expect(await equivalent.json()).toMatchObject({ id: tag.id });
      expect(await prisma.opredTag.count({ where: { tagId: tag.id } })).toBe(200);
      await prisma.opredTag.deleteMany({ where: { tagId: tag.id, opredId: definitions[0].id } });

      await expect(applyTagReport(prisma, report)).resolves.toMatchObject({ createdTags: 0, addedLinks: 1 });
      expect(await prisma.opredTag.count({ where: { tagId: tag.id } })).toBe(200);
      expect(await prisma.opredTag.count({ where: { tagId: tag.id, opredId: definitions[0].id } })).toBe(0);
      await expect(applyTagReport(prisma, report)).resolves.toMatchObject({ createdTags: 0, addedLinks: 0 });
    } finally {
      const reportHash = createHash("sha256")
        .update(JSON.stringify([report.language, report.reportId, report.definitions]))
        .digest("hex");
      await prisma.definitionTagReportProgress.deleteMany({ where: { reportHash } });
      await prisma.word_v.delete({ where: { id: word.id } });
      await prisma.tag.deleteMany({ where: { name: { equals: tagName, mode: "insensitive" } } });
    }
  });
});
