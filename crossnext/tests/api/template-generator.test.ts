vi.mock("@/auth", () => ({ authOptions: {} as unknown }));

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as cancelJob, GET as readJob } from "../../app/api/template-generator/jobs/[jobId]/route";
import { GET, POST } from "../../app/api/template-generator/jobs/route";
import { POST as preflight } from "../../app/api/template-generator/preflight/route";
import { prisma, resetMocks, setAuthed } from "../mocks";
import { makeCtx, makeReq, readJson } from "./_utils";

const requestBody = {
  rows: 23,
  cols: 31,
  resultCount: 3,
  dictionaryFilterId: null,
  pictures: { mode: "auto", count: 1 },
  cutoutPresetId: "corner",
  seed: "api-test",
};

describe("/api/template-generator/jobs", () => {
  beforeEach(() => {
    resetMocks();
    setAuthed({ id: "12", role: "ADMIN" });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("requires AdminAccess", async () => {
    setAuthed({ id: "13", role: "USER" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      makeReq("POST", "http://localhost/api/template-generator/jobs", requestBody),
      makeCtx({}),
    );
    const { status } = await readJson(response);
    expect(status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("denies the generator to chief editors who have general AdminAccess", async () => {
    setAuthed({ id: "13", role: "CHIEF_EDITOR" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const getResponse = await GET(makeReq("GET", "http://localhost/api/template-generator/jobs"), makeCtx({}));
    const postResponse = await POST(
      makeReq("POST", "http://localhost/api/template-generator/jobs", requestBody),
      makeCtx({}),
    );
    expect(getResponse.status).toBe(403);
    expect(postResponse.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("restores the current user's latest job without trusting a browser-stored ID", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "91", status: "running", acceptedCount: 2 }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(makeReq("GET", "http://localhost/api/template-generator/jobs"), makeCtx({}));
    expect(response.status).toBe(200);
    expect((await response.json()).id).toBe("91");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/template-generator/jobs?userId=12");
  });

  it("reads the active job from the shared database while cross is running older code", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Cannot GET", { status: 404 })));
    const now = new Date("2026-09-15T23:00:00.000Z");
    prisma.scanwordTemplateGenerationJob.findFirst
      .mockResolvedValueOnce({
        id: 5n,
        rngPosition: 123n,
        status: "running",
        acceptedCount: 3,
        createdAt: now,
        updatedAt: now,
        expiresAt: now,
      })
      .mockResolvedValueOnce(null);
    const response = await GET(makeReq("GET", "http://localhost/api/template-generator/jobs"), makeCtx({}));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "5", status: "running", acceptedCount: 3 });
    expect(prisma.scanwordTemplateGenerationJob.findFirst).toHaveBeenCalledTimes(2);
  });

  it("does not expose job lookup to non-admin users", async () => {
    setAuthed({ id: "13", role: "USER" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(makeReq("GET", "http://localhost/api/template-generator/jobs"), makeCtx({}));
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", readJob],
    ["DELETE", cancelJob],
  ] as const)("scopes a job lookup to the signed-in administrator for %s", async (method, handler) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    prisma.scanwordTemplateGenerationJob.findFirst.mockResolvedValue(null);
    const response = await handler(
      makeReq(method, "http://localhost/api/template-generator/jobs/91"),
      makeCtx({ jobId: "91" }),
    );
    expect(response.status).toBe(404);
    expect(prisma.scanwordTemplateGenerationJob.findFirst).toHaveBeenCalledWith({
      where: { id: 91n, userId: 12, expiresAt: { gt: expect.any(Date) } },
      select: { id: true },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads an active job that belongs to the signed-in administrator", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "91" })));
    vi.stubGlobal("fetch", fetchMock);
    prisma.scanwordTemplateGenerationJob.findFirst.mockResolvedValue({ id: 91n });

    const response = await readJob(
      makeReq("GET", "http://localhost/api/template-generator/jobs/91"),
      makeCtx({ jobId: "91" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "91" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("validates and proxies the request with the numeric user id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "91", status: "queued" }), {
        status: 202,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      makeReq("POST", "http://localhost/api/template-generator/jobs", requestBody),
      makeCtx({}),
    );
    expect(response.status).toBe(202);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ ...requestBody, generatorMode: "optimal", userId: 12 });
  });

  it.each([
    { path: "jobs", post: POST },
    { path: "preflight", post: preflight },
  ])("accepts 3×3 and existing photo sizes in $path", async ({ path, post }) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const endpoint = `http://localhost/api/template-generator/${path}`;
    const pictures = {
      mode: "manual",
      items: [
        { width: 3, height: 3 },
        { width: 4, height: 4 },
        { width: 5, height: 4 },
      ],
    };

    for (const item of [
      { width: 3, height: 4 },
      { width: 4, height: 3 },
    ]) {
      const invalid = await post(
        makeReq("POST", endpoint, { ...requestBody, pictures: { ...pictures, items: [item] } }),
        makeCtx({}),
      );
      expect(invalid.status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();

    const valid = await post(makeReq("POST", endpoint, { ...requestBody, pictures }), makeCtx({}));
    expect(valid.status).toBe(200);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toMatchObject({ pictures });
  });

  it.each([
    { path: "jobs", post: POST },
    { path: "preflight", post: preflight },
  ])("accepts a source cutout only at its original dimensions in $path", async ({ path, post }) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const endpoint = `http://localhost/api/template-generator/${path}`;
    const cutoutPresetId = "source-23x31-stepped-corner";
    const invalid = await post(makeReq("POST", endpoint, { ...requestBody, cutoutPresetId }), makeCtx({}));
    expect(invalid.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    const validBody = { ...requestBody, rows: 31, cols: 23, cutoutPresetId };
    const valid = await post(makeReq("POST", endpoint, validBody), makeCtx({}));
    expect(valid.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/api/template-generator/${path}`);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toMatchObject(validBody);
  });

  it("rejects unknown generator modes before proxying", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      makeReq("POST", "http://localhost/api/template-generator/jobs", {
        ...requestBody,
        generatorMode: "experimental",
      }),
      makeCtx({}),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects impossible dimensions before proxying", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      makeReq("POST", "http://localhost/api/template-generator/jobs", { ...requestBody, rows: 4 }),
      makeCtx({}),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([502, 503])("preserves upstream %s diagnostics without replaying a POST", async (status) => {
    const body = { error: "Cross API authentication is not configured" };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      makeReq("POST", "http://localhost/api/template-generator/jobs", requestBody),
      makeCtx({}),
    );
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("tries another address when the connection fails", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "91" }), { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      makeReq("POST", "http://localhost/api/template-generator/jobs", requestBody),
      makeCtx({}),
    );
    expect(response.status).toBe(202);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
