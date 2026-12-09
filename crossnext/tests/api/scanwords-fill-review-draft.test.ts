import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET } from "../../app/api/scanwords/fill-review-draft/route";
import { prisma, resetMocks } from "../mocks";
import { makeCtx, readJson } from "./_utils";

describe("GET /api/scanwords/fill-review-draft", () => {
  beforeEach(() => {
    resetMocks();
    prisma.$queryRaw.mockResolvedValue([{ regclass: "scanword_fill_review_drafts" }]);
  });

  it.each([
    { state: "active", expiresAt: new Date(Date.now() + 60_000), visible: true },
    { state: "expired", expiresAt: new Date(0), visible: false },
    { state: "legacy", expiresAt: null, visible: true },
  ])("returns the expected rows for a draft in state $state without deleting it", async ({ expiresAt, visible }) => {
    const row = { templateKey: "tpl-1", slotId: 1, word: "ДОМ", definition: "Здание", wordId: "5", opredId: "6" };
    const updatedAt = new Date(1);
    prisma.scanwordFillReviewDraft.findUnique.mockResolvedValue({
      data: { version: 2, rows: [row] },
      expiresAt,
      updatedAt,
    });

    const request = new NextRequest("http://localhost:3000/api/scanwords/fill-review-draft?jobId=123");
    const result = await readJson(await GET(request, makeCtx({})));

    expect(result).toEqual({
      status: 200,
      json: {
        success: true,
        available: true,
        rows: visible ? [{ ...row, bookmarked: false }] : [],
        ...(visible ? { updatedAt: updatedAt.toISOString() } : {}),
      },
    });
    expect(prisma.scanwordFillReviewDraft.deleteMany).not.toHaveBeenCalled();
  });
});
