import { buildFsh, markerFor } from "@megacross/cross-format";
import type { IssueGenerationRequest, IssueTemplatePage } from "@megacross/cross-format/issue-templates";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  IssueJobPage,
  StoredTemplateJob,
  TemplateGenerationResultRow,
} from "../../../cross/server/src/templateGenerator/repository";

const db = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn(), loadDictionary: vi.fn() }));
vi.mock("../../../cross/server/src/db/prisma", () => ({
  createPrismaClient: () => ({ $disconnect: async () => undefined, $queryRaw: db.query, $executeRaw: db.execute }),
  Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) },
}));
vi.mock("../../../cross/server/src/services/dictionary", () => ({ loadDictionary: db.loadDictionary }));

import { createPrismaClient } from "../../../cross/server/src/db/prisma";
import { issueProgress, issueRetryState } from "../../../cross/server/src/templateGenerator/issueGeneration";
import { persistIssueTemplateRetry } from "../../../cross/server/src/templateGenerator/repository";
import {
  preflightIssueTemplateGeneration,
  readTemplateResultSet,
  retryIssueTemplateGeneration,
  startIssueTemplateGeneration,
  templateResultFileName,
} from "../../../cross/server/src/templateGenerator/service";

const grid = { rows: 1, cols: 3, marker: markerFor(1, 3), data: ["***"], codes: [[1, 1, 1]] };
const fshBytes = buildFsh(grid);

function generatedPage(pageFrom: number, mode: IssueTemplatePage["mode"] = "generate"): IssueTemplatePage {
  return {
    pageFrom,
    pageTo: pageFrom,
    mode,
    rows: 7,
    cols: 7,
    puzzleType: "scanword",
    placement: "manual",
    cutouts: [],
    pictures: [],
  };
}

function generationRequest(...pages: IssueTemplatePage[]): IssueGenerationRequest {
  return { layout: { version: 1, pageCount: Math.max(...pages.map(({ pageTo }) => pageTo)), pages } };
}

function pageWithImpossiblePhoto(pageFrom: number, mode?: IssueTemplatePage["mode"]): IssueTemplatePage {
  return {
    ...generatedPage(pageFrom, mode),
    rows: 22,
    cols: 16,
    cutouts: [{ row: 0, col: 0, width: 10, height: 10 }],
    pictures: [{ row: 14, col: 2, width: 4, height: 4 }],
  };
}

function jobFor(...statuses: Array<IssueJobPage["status"]>): StoredTemplateJob {
  const updatedAt = new Date();
  return {
    id: 1n,
    userId: 1,
    status: "partial",
    phase: "partial",
    seed: "test",
    rngPosition: 0n,
    progress: 100,
    requestedCount: statuses.length,
    acceptedCount: statuses.filter((status) => status === "completed").length,
    attempts: statuses.length,
    parameters: generationRequest(...statuses.map((_, index) => generatedPage(index + 1))),
    issueState: {
      startedAt: 0,
      pages: statuses.map((status, index) => ({
        pageKey: String(index + 1),
        pageFrom: index + 1,
        pageTo: index + 1,
        status,
        attempts: 1,
        rngPosition: 0,
        retry: 0,
        error: status === "failed" ? "No candidate" : null,
      })),
    },
    dictionaryCounts: null,
    targetDistribution: null,
    error: null,
    createdAt: updatedAt,
    updatedAt,
    expiresAt: updatedAt,
  };
}

function resultFor(pageFrom: number): TemplateGenerationResultRow {
  return {
    id: BigInt(pageFrom),
    jobId: 1n,
    ordinal: pageFrom,
    fshBytes,
    grid,
    fingerprint: String(pageFrom),
    createdAt: new Date(),
    metrics: {
      slotCount: 1,
      intersections: 0,
      averageIntersections: 0,
      lengthDistribution: { 3: 1 },
      pictureBounds: [],
      cutoutOrientation: "none",
      dictionaryVerified: true,
      issuePage: { pageKey: String(pageFrom), pageFrom, pageTo: pageFrom, source: false },
    },
  };
}

type Sql = { strings: string[]; values: unknown[] };

function mockStoredJob(initial: StoredTemplateJob, results: TemplateGenerationResultRow[]) {
  let job = initial;
  db.query.mockImplementation(async (sql: Sql) => {
    const text = sql.strings.join("");
    if (text.includes("UPDATE scanword_template_generation_jobs")) {
      const [status, phase, progress, requestedCount, acceptedCount, attempts, parameters, issueState] = sql.values;
      job = {
        ...job,
        status: status as StoredTemplateJob["status"],
        phase: String(phase),
        progress: Number(progress),
        requestedCount: Number(requestedCount),
        acceptedCount: Number(acceptedCount),
        attempts: Number(attempts),
        parameters: JSON.parse(String(parameters)),
        issueState: JSON.parse(String(issueState)),
      };
      return [job];
    }
    if (text.includes("SELECT * FROM scanword_template_generation_jobs")) return [job];
    if (text.includes("SELECT * FROM scanword_template_generation_results")) return results;
    throw new Error(`Unexpected query ${text}`);
  });
}

beforeEach(() => {
  db.query.mockReset();
  db.execute.mockReset();
  db.loadDictionary.mockReset().mockResolvedValue(new Map());
});

describe("issue retry overrides", () => {
  it("skips one failure, queues the selected retry, and keeps the other failure and completed result", async () => {
    const job = jobFor("completed", "failed", "failed", "failed");
    mockStoredJob(job, [resultFor(1)]);
    const repeat = { ...generatedPage(3), cols: 8 };
    const next = issueRetryState(job, ["2", "3"], [generatedPage(2, "skip"), repeat], [resultFor(1)]);
    expect(next.state.pages.map(({ status }) => status)).toEqual(["completed", "skipped", "queued", "failed"]);
    expect(next.state.pages[0]).toEqual(job.issueState?.pages[0]);
    expect(next.request.layout.pages[2]).toEqual(repeat);
    const saved = await persistIssueTemplateRetry(
      createPrismaClient(),
      job,
      next.request,
      next.state,
      issueProgress(next.state),
      new Date(),
    );
    expect(saved).toMatchObject({ status: "queued", requestedCount: 3, acceptedCount: 1, progress: 66 });
    const update = db.query.mock.calls[0][0] as Sql;
    expect(update.values.at(-1)).toBe(false);
    expect(update.strings.join("")).toContain('AND "issueState" = ');
  });

  it("completes a skip-only retry with the same underlying archive result and no dictionary load", async () => {
    const ready = resultFor(1);
    mockStoredJob(jobFor("completed", "failed"), [ready]);
    const job = await retryIssueTemplateGeneration(1n, ["2"], [generatedPage(2, "skip")]);
    expect(job).toMatchObject({
      status: "completed",
      requestedCount: 1,
      acceptedCount: 1,
      progress: 100,
      pages: [{ status: "completed" }, { status: "skipped" }],
    });
    const archived = await readTemplateResultSet(1n);
    expect(archived).toEqual([ready]);
    expect(archived.map((item) => templateResultFileName(1n, item))).toEqual(["1.fsh"]);
    expect(db.loadDictionary).not.toHaveBeenCalled();
    expect(
      db.query.mock.calls.find(([query]: [Sql]) => query.strings.join("").includes("UPDATE"))?.[0].values.at(-1),
    ).toBe(true);
  });

  it("preserves a durable result if its stored page was marked failed before recovery", async () => {
    const ready = resultFor(1);
    mockStoredJob(jobFor("failed", "failed"), [ready]);
    const job = await retryIssueTemplateGeneration(
      1n,
      ["1", "2"],
      [generatedPage(1, "skip"), generatedPage(2, "skip")],
    );
    expect(job).toMatchObject({
      status: "completed",
      requestedCount: 1,
      acceptedCount: 1,
      pages: [{ status: "completed" }, { status: "skipped" }],
      parameters: { layout: { pages: [{ mode: "generate" }, { mode: "skip" }] } },
    });
    expect(await readTemplateResultSet(1n)).toEqual([ready]);
    expect(db.loadDictionary).not.toHaveBeenCalled();
  });

  it("keeps an untouched failure in a partial job when a different failed page is skipped", async () => {
    mockStoredJob(jobFor("completed", "failed", "failed"), [resultFor(1)]);
    const job = await retryIssueTemplateGeneration(1n, ["2"], [generatedPage(2, "skip")]);
    expect(job).toMatchObject({
      status: "partial",
      requestedCount: 2,
      acceptedCount: 1,
      pages: [{ status: "completed" }, { status: "skipped" }, { status: "failed" }],
    });
    expect(db.loadDictionary).not.toHaveBeenCalled();
  });

  it("rejects an all-skipped retry with no completed result", async () => {
    mockStoredJob(jobFor("failed"), []);
    await expect(retryIssueTemplateGeneration(1n, ["1"], [generatedPage(1, "skip")])).rejects.toMatchObject({
      status: 400,
      problems: [{ code: "emptyIssue" }],
    });
    expect(db.loadDictionary).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([query]: [Sql]) => query.strings.join("").includes("UPDATE"))).toBe(false);
  });
});

describe("issue dictionary validation", () => {
  it("finds an empty dictionary before preflight, direct start, and retry can proceed", async () => {
    const layout = generationRequest(generatedPage(1));
    const preflight = await preflightIssueTemplateGeneration(layout, 1);
    expect(preflight).toMatchObject({ pages: [{ code: "emptyDictionary" }], targetDistribution: {} });
    await expect(startIssueTemplateGeneration(layout, 1)).rejects.toMatchObject({
      status: 400,
      problems: [{ code: "emptyDictionary" }],
    });
    expect(db.query).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
    mockStoredJob(jobFor("completed", "failed"), [resultFor(1)]);
    await expect(retryIssueTemplateGeneration(1n, ["2"])).rejects.toMatchObject({
      status: 400,
      problems: [{ code: "emptyDictionary" }],
    });
    expect(db.query.mock.calls.some(([query]: [Sql]) => query.strings.join("").includes("UPDATE"))).toBe(false);
  });

  it("does not require a dictionary for a source-only layout", async () => {
    const source = { name: "1.fsh", typeCode: "S", bytes: Buffer.from(fshBytes).toString("base64") };
    const layout = generationRequest({ ...generatedPage(1, "source"), source });
    expect(await preflightIssueTemplateGeneration(layout, 1)).toEqual({
      pages: [],
      dictionaryCounts: {},
      targetDistribution: {},
    });
    expect(db.loadDictionary).not.toHaveBeenCalled();
  });
});

describe("issue photo placement validation", () => {
  it("rejects a proven impossible placement before preflight, direct start, or retry can load a dictionary", async () => {
    const page = pageWithImpossiblePhoto(2);
    const request = generationRequest(generatedPage(1, "skip"), page);
    const problem = { pageKey: "2", code: "impossiblePhotoPlacement", pictureIndex: 0, side: "left", boundary: "edge" };
    expect(await preflightIssueTemplateGeneration(request, 1)).toEqual({
      pages: [problem],
      dictionaryCounts: {},
      targetDistribution: {},
    });
    await expect(startIssueTemplateGeneration(request, 1)).rejects.toMatchObject({ status: 400, problems: [problem] });
    expect(db.query).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();

    mockStoredJob(jobFor("completed", "failed"), [resultFor(1)]);
    await expect(retryIssueTemplateGeneration(1n, ["2"], [page])).rejects.toMatchObject({
      status: 400,
      problems: [problem],
    });
    expect(db.loadDictionary).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([query]: [Sql]) => query.strings.join("").includes("UPDATE"))).toBe(false);
  });

  it("preserves stored geometry on copied and skipped pages", async () => {
    const source = { name: "1.fsh", typeCode: "S", bytes: Buffer.from(fshBytes).toString("base64") };
    const request = generationRequest(
      { ...pageWithImpossiblePhoto(1, "source"), source },
      pageWithImpossiblePhoto(2, "skip"),
    );
    expect(await preflightIssueTemplateGeneration(request, 1)).toEqual({
      pages: [],
      dictionaryCounts: {},
      targetDistribution: {},
    });
    expect(db.loadDictionary).not.toHaveBeenCalled();
  });
});
