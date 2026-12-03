import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyDefinitionTags, previewTagReport, tagReportSchema } from "../../lib/definitionTagging";

const mockCompletion = (definitions: { index: number; tags: string[]; needsReview: boolean }[]) =>
  new Response(
    JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ definitions }) } }] }),
  );

describe("Russian dictionary tag preview", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("keeps each sense separate and preserves manual origins in a paged report", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const fetch = vi.fn().mockResolvedValue(
      mockCompletion([
        { index: 1, tags: ["оружие"], needsReview: false },
        { index: 0, tags: [" ОВОЩИ ", "Еда", "еда"], needsReview: false },
      ]),
    );
    vi.stubGlobal("fetch", fetch);

    const word_v = { id: 5n, word_text: "лук" };
    const prisma = {
      tag: {
        findMany: vi.fn().mockResolvedValue([
          { id: 1, name: "Овощи" },
          { id: 2, name: "Еда" },
        ]),
      },
      opred_v: {
        findFirst: vi.fn().mockResolvedValue({ id: 50n }),
        findMany: vi.fn().mockResolvedValue([
          {
            id: 11n,
            text_opr: "Овощ с резким запахом",
            word_v,
            tags: [{ tag: { name: "Овощи" }, isGenerated: false }],
          },
          { id: 12n, text_opr: "Из него выпускают стрелы", word_v, tags: [] },
        ]),
      },
    };

    const report = await previewTagReport(prisma as unknown as PrismaClient, { afterId: 10n, limit: 2 });
    expect(tagReportSchema.parse(report).nextAfterId).toBe("12");
    expect(report.reviewed).toBe(false);
    expect(report.definitions.map(({ currentTags, suggestedTags }) => ({ currentTags, suggestedTags }))).toEqual([
      { currentTags: [{ name: "Овощи", isGenerated: false }], suggestedTags: [{ name: "Еда", isGenerated: true }] },
      { currentTags: [], suggestedTags: [{ name: "оружие", isGenerated: true }] },
    ]);
    const request = JSON.parse(fetch.mock.calls[0][1].body);
    expect(request.response_format).toEqual({ type: "json_object" });
    expect(JSON.parse(request.messages[1].content)).toEqual({
      catalog: ["Овощи", "Еда"],
      definitions: [
        { index: 0, word: "лук", definition: "Овощ с резким запахом", currentTags: ["Овощи"] },
        { index: 1, word: "лук", definition: "Из него выпускают стрелы", currentTags: [] },
      ],
    });
    expect(prisma.opred_v.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { gt: 10n, lte: 50n }, is_deleted: false }),
        take: 2,
      }),
    );
  });

  it("rejects an incomplete or duplicate AI batch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockCompletion([
          { index: 0, tags: ["фрукты"], needsReview: false },
          { index: 0, tags: ["еда"], needsReview: false },
        ]),
      ),
    );

    await expect(
      classifyDefinitionTags(
        {
          catalog: [],
          definitions: [
            { index: 0, word: "яблоко", definition: "Плод яблони", currentTags: [] },
            { index: 1, word: "чиж", definition: "Певчая птица", currentTags: [] },
          ],
        },
        { OPENAI_API_KEY: "test-key" },
      ),
    ).rejects.toThrow("unexpected definition indices");
  });

  it("retries transient responses with backoff and stops on an authentication failure", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);

    const rejected = expect(
      classifyDefinitionTags(
        {
          catalog: [],
          definitions: [{ index: 0, word: "яблоко", definition: "Плод яблони", currentTags: [] }],
        },
        { OPENAI_API_KEY: "test-key" },
      ),
    ).rejects.toThrow("HTTP 401");
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    await rejected;
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
