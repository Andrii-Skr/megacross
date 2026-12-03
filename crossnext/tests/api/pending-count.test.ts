import { beforeEach, describe, expect, it } from "vitest";
import { GET } from "../../app/api/pending/count/route";
import { prisma, resetMocks, setAuthed } from "../mocks";
import { makeCtx, makeReq, readJson } from "./_utils";

describe("/api/pending/count (GET)", () => {
  beforeEach(() => {
    resetMocks();
  });

  it("returns aggregated counts", async () => {
    prisma.pendingWords.count.mockResolvedValueOnce(2);
    prisma.pendingDescriptions.count.mockResolvedValueOnce(3);

    const req = makeReq("GET", "http://localhost/api/pending/count");
    const res = await GET(req, makeCtx({}));
    const { status, json } = await readJson<{
      total: number;
      words: number;
      descriptions: number;
    }>(res);
    expect(status).toBe(200);
    // total now represents number of cards (pending words)
    expect(json).toEqual({ total: 2, words: 2, descriptions: 3 });
  });
  it("counts only cards belonging to the signed-in account without moderation rights", async () => {
    setAuthed({ id: "27", role: "USER" });
    prisma.pendingWords.count.mockResolvedValue(1);
    prisma.pendingDescriptions.count.mockResolvedValue(2);

    const req = makeReq("GET", "http://localhost/api/pending/count");
    expect((await GET(req, makeCtx({}))).status).toBe(200);
    expect(prisma.pendingWords.count).toHaveBeenCalledWith({ where: { status: "PENDING", createBy: 27 } });
    expect(prisma.pendingDescriptions.count).toHaveBeenCalledWith({
      where: { status: "PENDING", pendingWord: { status: "PENDING", createBy: 27 } },
    });
  });

  it("denies access to scanword authors", async () => {
    setAuthed({ id: "27", role: "SCANWORDIST" });
    const req = makeReq("GET", "http://localhost/api/pending/count");
    expect((await GET(req, makeCtx({}))).status).toBe(403);
    expect(prisma.pendingWords.count).not.toHaveBeenCalled();
  });
});
