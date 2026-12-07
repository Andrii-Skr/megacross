import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildFsh, markerFor } from "@megacross/cross-format";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TemplateGenerationJobRow } from "../../../cross/server/src/templateGenerator/repository";
import type { TemplateGenerationRequest } from "../../../cross/server/src/templateGenerator/types";

const state = vi.hoisted(() => ({
  job: null as TemplateGenerationJobRow | null,
  jobAgeMs: 0,
  loadDictionary: vi.fn(),
  solve: vi.fn(),
  insert: vi.fn(),
  execute: vi.fn(),
  query: vi.fn(),
  results: vi.fn(),
  candidate: vi.fn(),
  refinements: vi.fn(),
  search: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock("../../../cross/server/src/db/prisma", () => ({
  createPrismaClient: () => ({ $disconnect: state.disconnect, $executeRaw: state.execute, $queryRaw: state.query }),
  Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) },
}));
vi.mock("../../../cross/server/src/services/dictionary", () => ({
  loadDictionary: state.loadDictionary,
}));
vi.mock("../../../cross/server/src/utils/nativeDlx", () => ({ solveCspNativeAsync: state.solve }));
vi.mock("../../../cross/server/src/templateGenerator/structureSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../cross/server/src/templateGenerator/structureSearch")>()),
  searchStructure: async (input: {
    rngPosition: number;
    lengthRefinementBase?: unknown;
    crossingRefinementBase?: unknown;
  }) => {
    state.search(input);
    return { candidate: state.candidate(input), refinements: state.refinements(), rngPosition: input.rngPosition };
  },
}));
vi.mock("../../../cross/server/src/templateGenerator/generator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../cross/server/src/templateGenerator/generator")>()),
  normalizeGenerationRequest: (request: TemplateGenerationRequest) => request,
  assertGeometryCompatible: vi.fn(),
  generateStructuralCandidate: state.candidate,
}));
vi.mock("../../../cross/server/src/templateGenerator/repository", () => ({
  cleanupExpiredTemplateJobs: vi.fn(),
  listRecoverableTemplateJobs: async () => [state.job],
  createTemplateJob: async () => state.job,
  getTemplateJob: async () => state.job && { ...state.job },
  getTemplateJobForRun: async () => state.job && { ...state.job, ageMs: state.jobAgeMs },
  getTemplateResultsByIds: state.results,
  patchTemplateJob: async (_prisma: unknown, _id: bigint, patch: Partial<TemplateGenerationJobRow>) => {
    if (!state.job || !["queued", "running"].includes(state.job.status)) return false;
    Object.assign(state.job, patch);
    return true;
  },
  insertTemplateResult: state.insert,
}));

import {
  appendTemplatesToIssue,
  cancelTemplateGeneration,
  resumeTemplateGenerationJobs,
  startTemplateGeneration,
} from "../../../cross/server/src/templateGenerator/service";

const request: TemplateGenerationRequest = {
  rows: 23,
  cols: 31,
  resultCount: 1,
  pictures: { mode: "auto", count: 0 },
  cutoutPresetId: "none",
  seed: "test",
};
const grid = { rows: 1, cols: 3, marker: markerFor(1, 3), data: ["***"], codes: [[1, 1, 1]] };
const photoGrid = {
  rows: 6,
  cols: 6,
  marker: markerFor(6, 6),
  data: ["#####*", "#####*", "#####*", "#####*", "*↓#↓**", "******"],
  codes: Array.from({ length: 6 }, (_, row) =>
    Array.from({ length: 6 }, (_, col) => (row === 4 && col === 1 ? 0x01 : row === 4 && col === 3 ? 0x03 : 0)),
  ),
};
const metrics = {
  slotCount: 1,
  intersections: 0,
  averageIntersections: 0,
  lengthDistribution: { 3: 1 },
  pictureBounds: [],
  cutoutOrientation: "none",
  dictionaryVerified: false,
};
let directory: string | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  state.query.mockReset();
  state.jobAgeMs = 0;
  state.loadDictionary.mockReset().mockResolvedValue(new Map([[3, ["КОТ"]]]));
  state.job = {
    id: 1n,
    userId: 1,
    status: "queued",
    phase: "queued",
    progress: 0,
    requestedCount: 1,
    acceptedCount: 0,
    attempts: 0,
    parameters: request,
    seed: "test",
    rngPosition: 0n,
    dictionaryCounts: null,
    targetDistribution: null,
    error: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    expiresAt: new Date(Date.now() + 10000),
  };
  state.results.mockResolvedValue([]);
  state.refinements.mockReset().mockReturnValue(undefined);
  state.insert.mockResolvedValue(true);
  state.execute.mockResolvedValue(1);
  state.candidate.mockImplementation(() => ({
    grid,
    fsh: buildFsh(grid),
    fingerprint: "test",
    metrics: { ...metrics },
  }));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});
describe("template generation cancellation", () => {
  it.each(["success", "failure"])("preserves cancellation when the solver returns %s", async (outcome) => {
    let settle: () => void = () => {
      throw new Error("solver not started");
    };
    state.solve.mockImplementation(
      () =>
        new Promise<string[]>((resolve, reject) => {
          settle = () => (outcome === "success" ? resolve(["КОТ"]) : reject(new Error("solver failed")));
        }),
    );
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.solve).toHaveBeenCalledOnce());
    await cancelTemplateGeneration(1n);
    const disconnects = state.disconnect.mock.calls.length;
    settle();
    await vi.waitFor(() => expect(state.disconnect.mock.calls.length).toBeGreaterThan(disconnects));
    expect(state.job?.status).toBe("cancelled");
    expect(state.job?.phase).toBe("cancelled");
    expect(state.insert).not.toHaveBeenCalled();
  });
  it("persists and completes a successful job", async () => {
    state.solve.mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.insert).toHaveBeenCalledOnce();
    expect(state.job?.acceptedCount).toBe(1);
    expect(state.loadDictionary).toHaveBeenCalledTimes(1);
  });
  it.each([
    {
      name: "dense short-answer layout",
      layout: grid,
      slotCount: 81,
      intersections: 193,
      lengthDistribution: { 2: 1, 3: 7, 4: 25, 5: 12, 6: 11, 7: 10, 8: 9, 9: 4, 11: 2 },
    },
    {
      name: "photo layout just below the general crossing threshold",
      layout: photoGrid,
      slotCount: 58,
      intersections: 128,
      lengthDistribution: { 2: 1, 3: 6, 4: 18, 5: 9, 6: 9, 7: 9, 8: 3, 9: 2, 11: 1 },
    },
  ])("replaces a $name after both readiness starts fail", async ({
    layout,
    slotCount,
    intersections,
    lengthDistribution,
  }) => {
    const parameters = { ...request, rows: 22, cols: 16, generatorMode: "optimal" as const };
    if (!state.job) throw new Error("missing job fixture");
    state.job.parameters = parameters;
    state.loadDictionary.mockResolvedValue(
      new Map([
        [2, ["ЁЖ"]],
        [3, ["КОТ"]],
      ]),
    );
    state.candidate.mockReturnValueOnce({
      grid: layout,
      fsh: buildFsh(layout),
      fingerprint: "hard-layout",
      metrics: { ...metrics, slotCount, intersections, lengthDistribution },
    });
    state.solve.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(["КОТ"]);

    await startTemplateGeneration(parameters, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));

    expect(state.search).toHaveBeenCalledTimes(2);
    expect(state.search.mock.calls[1][0].fingerprints).toContain("hard-layout");
    expect(state.search.mock.calls[1][0].diversityFingerprints).toEqual([]);
    expect(state.solve).toHaveBeenCalledTimes(3);
    const [first, second, ordinary] = state.solve.mock.calls.map((call) => call[3]);
    expect(first).toMatchObject({ strongPropagation: true, uniqueWords: true, maxNodes: 40_000 });
    expect(second).toMatchObject({ strongPropagation: true, uniqueWords: true, maxNodes: 40_000 });
    const expectedPhotoWords = layout === photoGrid ? new Map([[0, new Set(["ЁЖ"])]]) : new Map();
    expect(first.allowedWordsBySlot).toEqual(expectedPhotoWords);
    expect(second.allowedWordsBySlot).toEqual(expectedPhotoWords);
    expect(first.seed).not.toBe(second.seed);
    expect(ordinary).toMatchObject({ searchPortfolio: true, maxNodes: 2_000_000, uniqueWords: true });
    expect(state.insert).toHaveBeenCalledOnce();
    expect(state.insert.mock.calls[0].at(-1)).toBe("test");
  });
  it.each([true, false])("requires imageable words in exported photo slots (valid: %s)", async (valid) => {
    state.candidate.mockReturnValue({
      grid: photoGrid,
      fsh: buildFsh(photoGrid),
      fingerprint: "photo",
      metrics: { ...metrics, pictureBounds: [{ row: 0, col: 0, width: 5, height: 4 }] },
    });
    state.loadDictionary.mockImplementation(
      async ({ isImageable }: { isImageable?: boolean }) => new Map([[2, isImageable ? ["ЁЖ"] : ["ЁЖ", "УС"]]]),
    );
    state.solve.mockResolvedValue([
      ...photoGrid.data.slice(0, 4),
      valid ? "*Ё#У**" : "*У#Ё**",
      valid ? "*Ж*С**" : "*С*Ж**",
    ]);
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe(valid ? "completed" : "failed"));
    expect(state.solve).toHaveBeenCalledOnce();
    expect(state.solve.mock.calls[0][3].allowedWordsBySlot).toEqual(new Map([[0, new Set(["ЁЖ"])]]));
    expect(state.loadDictionary).toHaveBeenNthCalledWith(2, expect.objectContaining({ isImageable: true }));
    expect(state.insert).toHaveBeenCalledTimes(valid ? 1 : 0);
  });
  it("preserves existing grids without restarting an expired generation budget", async () => {
    if (!state.job) throw new Error("missing job fixture");
    state.job.status = "running";
    state.job.parameters = { ...request, resultCount: 2 };
    state.jobAgeMs = 3 * 60 * 60 * 1000;
    state.results.mockResolvedValue([{ ordinal: 1, fingerprint: "saved" }]);
    await resumeTemplateGenerationJobs();
    await vi.waitFor(() => expect(state.job?.status).toBe("partial"));
    expect(state.job?.acceptedCount).toBe(1);
    expect(state.search).not.toHaveBeenCalled();
    expect(state.solve).not.toHaveBeenCalled();
  });
  it("excludes rejected fills from accepted-geometry diversity history", async () => {
    state.candidate.mockReturnValueOnce({
      grid,
      fsh: buildFsh(grid),
      fingerprint: "rejected",
      metrics: { ...metrics },
    });
    state.solve.mockResolvedValueOnce(null).mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.search.mock.calls[1][0].fingerprints).toContain("rejected");
    expect(state.search.mock.calls[1][0].diversityFingerprints).toEqual([]);
  });
  it("defers a hard fill and retries with the remaining budget when fresh candidates stall", async () => {
    let ordinal = 0;
    state.candidate.mockImplementation(() => ({
      grid,
      fsh: buildFsh(grid),
      fingerprint: `hard-${ordinal++}`,
      metrics: { ...metrics },
    }));
    state.solve
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.search).toHaveBeenCalledTimes(3);
    expect(state.solve).toHaveBeenCalledTimes(4);
    const probe = state.solve.mock.calls[0][3];
    const retry = state.solve.mock.calls[3][3];
    expect(probe.maxMs).toBe(2500);
    expect(retry.maxMs).toBe(27500);
    expect(retry.seed).not.toBe(probe.seed);
    expect(state.insert.mock.calls[0][5]).toMatchObject({ dictionaryVerified: true, fillVerificationAttempts: 2 });
  });
  it("tries fresh candidates after a short failed probe", async () => {
    state.solve.mockResolvedValueOnce(null).mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.solve).toHaveBeenCalledTimes(2);
    expect(state.solve.mock.calls.every((call) => call[3].maxMs === 2500)).toBe(true);
  });
  it("rechecks a deferred 3×3 photo layout below the density threshold with two editorial starts", async () => {
    const smallPhotoGrid = {
      rows: 5,
      cols: 6,
      marker: markerFor(5, 6),
      data: ["###***", "###***", "###***", "*↓#↓**", "******"],
      codes: [...photoGrid.codes.slice(0, 3), ...photoGrid.codes.slice(4)],
    };
    const parameters = {
      ...request,
      generatorMode: "optimal" as const,
      pictures: { mode: "manual" as const, items: [{ width: 3, height: 3 }] },
    };
    if (!state.job) throw new Error("missing job fixture");
    state.job.parameters = parameters;
    const photoCandidate = (fingerprint: string) => ({
      grid: smallPhotoGrid,
      fsh: buildFsh(smallPhotoGrid),
      fingerprint,
      metrics: { ...metrics, pictureBounds: [{ row: 0, col: 0, width: 3, height: 3 }] },
    });
    state.candidate
      .mockReturnValueOnce(photoCandidate("deferred-photo"))
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValue(photoCandidate("replacement"));
    state.loadDictionary.mockResolvedValue(new Map([[2, ["ЁЖ", "УС"]]]));
    state.solve
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue([...smallPhotoGrid.data.slice(0, 3), "*Ё#У**", "*Ж*С**"]);

    await startTemplateGeneration(parameters, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));

    const [first, retryOne, retryTwo, replacement] = state.solve.mock.calls.map((call) => call[3]);
    expect(first.searchPortfolio).toBe(true);
    for (const retry of [retryOne, retryTwo]) {
      expect(retry).toMatchObject({
        strongPropagation: true,
        uniqueWords: true,
        maxNodes: 40_000,
        allowedWordsBySlot: first.allowedWordsBySlot,
      });
      expect(retry.maxMs).toBeLessThanOrEqual(750);
    }
    expect(retryOne.seed).not.toBe(retryTwo.seed);
    expect(replacement.searchPortfolio).toBe(true);
    expect(state.insert.mock.calls[0].at(-1)).toBe("replacement");
  });
  it("keeps the deferred stock proof for a larger photo below the density threshold", async () => {
    const parameters = {
      ...request,
      generatorMode: "optimal" as const,
      pictures: { mode: "manual" as const, items: [{ width: 5, height: 4 }] },
    };
    if (!state.job) throw new Error("missing job fixture");
    state.job.parameters = parameters;
    state.candidate
      .mockReturnValueOnce({
        grid: photoGrid,
        fsh: buildFsh(photoGrid),
        fingerprint: "larger-photo",
        metrics: { ...metrics, pictureBounds: [{ row: 0, col: 0, width: 5, height: 4 }] },
      })
      .mockReturnValue(null);
    state.loadDictionary.mockResolvedValue(new Map([[2, ["ЁЖ", "УС"]]]));
    state.solve
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValue([...photoGrid.data.slice(0, 4), "*Ё#У**", "*Ж*С**"]);
    await startTemplateGeneration(parameters, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.solve).toHaveBeenCalledTimes(2);
    expect(state.solve.mock.calls[1][3]).toMatchObject({ searchPortfolio: true, uniqueWords: true });
    expect(state.insert.mock.calls[0].at(-1)).toBe("larger-photo");
  });
  it("rechecks deferred geometry against results accepted while it was waiting", async () => {
    if (!state.job) throw new Error("missing job fixture");
    state.job.parameters = { ...request, resultCount: 2 };
    const fingerprints = ["##########/**********", "#########*/**********", "hard-2", "hard-3", "hard-4"];
    let ordinal = 0;
    state.candidate.mockImplementation(() => ({
      grid,
      fsh: buildFsh(grid),
      fingerprint: fingerprints[ordinal++],
      metrics: { ...metrics },
    }));
    state.solve
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(["КОТ"])
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(["КОТ"]);
    await startTemplateGeneration({ ...request, resultCount: 2 }, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.solve).toHaveBeenCalledTimes(6);
    expect(state.insert.mock.calls[1][6]).toBe("hard-2");
  });
  it.each<{
    pictures: TemplateGenerationRequest["pictures"];
    cutoutPresetId: TemplateGenerationRequest["cutoutPresetId"];
    expectedBudgets: number[];
  }>([
    {
      pictures: { mode: "auto", count: 0 },
      cutoutPresetId: "none",
      expectedBudgets: [2500, 2500, 2500, 27500, 2500, 2500, 2500, 27500, 2500],
    },
    {
      pictures: { mode: "manual", items: [] },
      cutoutPresetId: "none",
      expectedBudgets: [2500, 2500, 2500, 27500, 2500],
    },
    { pictures: { mode: "auto", count: 1 }, cutoutPresetId: "none", expectedBudgets: [2500, 2500, 2500, 27500, 27500] },
    {
      pictures: { mode: "manual", items: [{ width: 4, height: 4 }] },
      cutoutPresetId: "none",
      expectedBudgets: [2500, 2500, 2500, 27500, 27500],
    },
    {
      pictures: { mode: "auto", count: 0 },
      cutoutPresetId: "corner",
      expectedBudgets: [2500, 2500, 2500, 27500, 27500],
    },
  ])("prioritizes fresh candidates after an initial stall only for ordinary layouts ($pictures, $cutoutPresetId)", async ({
    pictures,
    cutoutPresetId,
    expectedBudgets,
  }) => {
    if (!state.job) throw new Error("missing job fixture");
    state.job.parameters = { ...request, resultCount: 4, pictures, cutoutPresetId };
    let ordinal = 0;
    state.candidate.mockImplementation(() => ({
      grid,
      fsh: buildFsh(grid),
      fingerprint: "#".repeat(++ordinal),
      metrics: { ...metrics },
    }));
    for (let index = 0; index < 7; index += 1) state.solve.mockResolvedValueOnce(null);
    state.solve.mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(state.job.parameters, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.job.acceptedCount).toBe(4);
    expect(state.solve.mock.calls.slice(0, expectedBudgets.length).map((call) => call[3].maxMs)).toEqual(
      expectedBudgets,
    );
  });
  it("retries the oldest candidate when the deferred queue fills", async () => {
    if (!state.job) throw new Error("missing job fixture");
    state.job.parameters = { ...request, resultCount: 4 };
    let ordinal = 0;
    state.candidate.mockImplementation(() => ({
      grid,
      fsh: buildFsh(grid),
      fingerprint: "#".repeat(++ordinal),
      metrics: { ...metrics },
    }));
    // 47 fresh probes and 15 deep retries leave 32 deferred candidates.
    for (let index = 0; index < 62; index += 1) state.solve.mockResolvedValueOnce(null);
    state.solve.mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(state.job.parameters, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.solve.mock.calls.slice(60, 63).map((call) => call[3].maxMs)).toEqual([2500, 2500, 27500]);
    expect(state.insert.mock.calls[0][6]).toBe("#".repeat(16));
    expect(state.job.acceptedCount).toBe(4);
  });
  it.each([false, true])("uses legacy retries after an early first result (resumed: %s)", async (resumed) => {
    if (!state.job) throw new Error("missing job fixture");
    state.job.parameters = { ...request, resultCount: 4 };
    let ordinal = 0;
    state.candidate.mockImplementation(() => ({
      grid,
      fsh: buildFsh(grid),
      fingerprint: "#".repeat(++ordinal),
      metrics: { ...metrics },
    }));
    if (resumed) {
      state.job.status = "running";
      state.results.mockResolvedValue([{ ordinal: 1, fingerprint: "saved" }]);
    } else {
      state.solve.mockResolvedValueOnce(["КОТ"]);
    }
    for (let index = 0; index < 4; index += 1) state.solve.mockResolvedValueOnce(null);
    state.solve.mockResolvedValue(["КОТ"]);
    if (resumed) await resumeTemplateGenerationJobs();
    else await startTemplateGeneration(state.job.parameters, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.job.acceptedCount).toBe(4);
    const firstFailureIndex = resumed ? 0 : 1;
    expect(state.solve.mock.calls.slice(firstFailureIndex, firstFailureIndex + 5).map((call) => call[3].maxMs)).toEqual(
      [2500, 2500, 2500, 27500, 27500],
    );
    expect(state.insert.mock.calls[0][2]).toBe(resumed ? 2 : 1);
  });
  it("passes propagated letters to the native solver", async () => {
    state.candidate.mockReturnValue({
      grid,
      fsh: buildFsh(grid),
      fingerprint: "forced",
      metrics: { ...metrics },
      solverRows: ["К.."],
    });
    state.solve.mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.solve.mock.calls[0][0]).toEqual(["К.."]);
    expect(state.solve.mock.calls[0][3]).toMatchObject({
      searchPortfolio: true,
      firstSolution: true,
      uniqueWords: true,
      shuffle: true,
    });
  });
});
describe("bounded structural refinements", () => {
  const layout: TemplateGenerationRequest = {
    ...request,
    rows: 22,
    cols: 16,
    pictures: { mode: "manual", items: [{ width: 4, height: 4 }] },
  };
  const value = (fingerprint: string, lengthDistribution: Record<number, number>) => ({
    grid,
    fsh: buildFsh(grid),
    fingerprint,
    solverRows: [fingerprint],
    metrics: { ...metrics, lengthDistribution },
  });

  it("probes the original once after both bounded variants fail and saves only the original witness", async () => {
    if (!state.job) throw new Error("missing test job");
    state.job.parameters = layout;
    const stock = value("original", { 4: 9 });
    state.candidate.mockReturnValueOnce(stock);
    state.refinements.mockReturnValueOnce([value("variant-a", { 2: 1 }), value("variant-b", { 5: 9 })]);
    state.solve.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(["СТОК"]);
    await startTemplateGeneration(layout, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.solve.mock.calls.map(([rows]) => rows)).toEqual([["variant-a"], ["variant-b"], ["original"]]);
    expect(state.solve.mock.calls.slice(0, 2).every((call) => call[3].maxMs <= 1250)).toBe(true);
    expect(state.solve.mock.calls[2][3].maxMs).toBe(2500);
    expect(state.solve.mock.calls.slice(0, 2).map((call) => [call[3].restarts, call[3].parallelRestarts])).toEqual([
      [1, 1],
      [1, 1],
    ]);
    expect(state.solve.mock.calls[2][3].restarts).toBe(2);
    expect(state.insert).toHaveBeenCalledOnce();
    expect(state.insert.mock.calls[0][4]).toMatchObject({ witness: ["СТОК"] });
    expect(state.insert.mock.calls[0][5]).toMatchObject({
      lengthDistribution: { 4: 9 },
      dictionaryVerified: true,
      fillVerificationAttempts: 1,
    });
    expect(state.insert.mock.calls[0][6]).toBe("original");
  });

  it("saves a solved refined witness and feeds only its lengths to the next structure batch", async () => {
    if (!state.job) throw new Error("missing test job");
    const pair = { ...layout, resultCount: 2 };
    state.job.parameters = pair;
    state.candidate.mockReturnValueOnce(value("original", { 4: 9 })).mockReturnValueOnce(value("second", { 6: 3 }));
    state.refinements.mockReturnValueOnce([value("variant-a", { 2: 1 }), value("variant-b", { 5: 9 })]);
    state.solve
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(["СЛОВО"])
      .mockResolvedValueOnce(["ВТОРАЯ"]);
    await startTemplateGeneration(pair, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.solve.mock.calls.map(([rows]) => rows)).toEqual([["variant-a"], ["variant-b"], ["second"]]);
    expect(state.insert).toHaveBeenCalledTimes(2);
    expect(state.insert.mock.calls[0][4]).toMatchObject({ witness: ["СЛОВО"] });
    expect(state.insert.mock.calls[0][5]).toMatchObject({
      lengthDistribution: { 5: 9 },
      dictionaryVerified: true,
      fillVerificationAttempts: 1,
    });
    expect(state.insert.mock.calls.map((call) => call[6])).toEqual(["variant-b", "second"]);
    expect(state.search.mock.calls[1][0].priorLengths).toEqual({ 5: 9 });
    expect(state.search.mock.calls[1][0].diversityFingerprints).toEqual(["variant-b"]);
  });
});

it.each([
  ["optimal", "optimal", 8800],
  ["standard", "standard", 1800],
  [undefined, "standard", 1800],
] as const)("resumes %s jobs with the matching refinement budget", async (savedMode, generatorMode, maxMs) => {
  if (!state.job) throw new Error("missing test job");
  state.job.parameters = {
    ...request,
    rows: 22,
    cols: 16,
    pictures: { mode: "auto", count: 1 },
    cutoutPresetId: "stepped-corner",
    generatorMode: savedMode,
  };
  state.solve.mockResolvedValue(["КОТ"]);
  await resumeTemplateGenerationJobs();
  await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
  expect(state.search).toHaveBeenCalledWith(
    expect.objectContaining({
      request: expect.objectContaining({ generatorMode }),
      refinement: { maxMs, reserveMs: 2500 },
    }),
  );
});

describe("answer length refinement after a verified fill", () => {
  it.each([
    ["optimal", true],
    ["optimal", false],
    ["standard", false],
  ] as const)("keeps the matching geometry and witness in %s mode (refill solved: %s)", async (generatorMode, improved) => {
    if (!state.job) throw new Error("missing test job");
    state.job.parameters = { ...request, ...(generatorMode === "optimal" && { rows: 22, cols: 16 }), generatorMode };
    const base = {
      grid,
      fsh: buildFsh(grid),
      fingerprint: "original",
      metrics: { ...metrics, generationEngine: "rust" },
    };
    const alternateGrid = { ...grid, data: ["**#"] };
    const alternate = {
      ...base,
      grid: alternateGrid,
      fsh: buildFsh(alternateGrid),
      fingerprint: "better",
    };
    state.candidate.mockImplementation((input) => (input.lengthRefinementBase ? alternate : base));
    state.solve.mockReset().mockResolvedValueOnce(["КОТ"]);
    if (generatorMode === "optimal") state.solve.mockResolvedValueOnce(improved ? ["ТО#"] : null);
    await startTemplateGeneration(state.job.parameters, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.search).toHaveBeenCalledTimes(generatorMode === "optimal" ? 2 : 1);
    expect(state.solve).toHaveBeenCalledTimes(generatorMode === "optimal" ? 2 : 1);
    if (generatorMode === "optimal") {
      expect(state.search.mock.calls[1][0].lengthRefinementBase.fingerprint).toBe("original");
      expect(state.solve.mock.calls[1][3]).toMatchObject({ maxMs: 2500, restarts: 2, uniqueWords: true });
    }
    expect(state.insert).toHaveBeenCalledOnce();
    expect(state.insert.mock.calls[0][3]).toEqual(improved ? alternate.fsh : base.fsh);
    expect(state.insert.mock.calls[0][4]).toMatchObject({ witness: improved ? ["ТО#"] : ["КОТ"] });
    expect(state.insert.mock.calls[0][6]).toBe(improved ? "better" : "original");
  });
});

describe("crossing refinement after a verified answer length improvement", () => {
  it.each([
    "solved",
    "unfilled",
    "duplicate",
    "out of time",
  ] as const)("preserves the corresponding witness when the crossing candidate is %s", async (result) => {
    if (!state.job) throw new Error("missing test job");
    state.job.parameters = {
      ...request,
      rows: 22,
      cols: 16,
      generatorMode: "optimal",
      pictures: { mode: "manual", items: [{ width: 4, height: 4 }] },
    };
    const base = {
      grid,
      fsh: buildFsh(grid),
      fingerprint: "original",
      metrics: {
        ...metrics,
        slotCount: 20,
        intersections: 41,
        lengthDistribution: { 5: 20 },
        pictureBounds: [{ row: 0, col: 0, width: 4, height: 4 }],
        generationEngine: "rust",
      },
    };
    const lengthGrid = { ...grid, data: ["**#"] };
    const length = { ...base, grid: lengthGrid, fsh: buildFsh(lengthGrid), fingerprint: "length" };
    const crossingGrid = { ...grid, data: ["#**"] };
    const crossing = { ...base, grid: crossingGrid, fsh: buildFsh(crossingGrid), fingerprint: "crossing" };
    state.candidate.mockImplementation((input) => {
      if (input.lengthRefinementBase) return length;
      if (input.crossingRefinementBase) return result === "duplicate" ? length : crossing;
      return base;
    });
    const now = Date.now;
    let elapsed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + elapsed);
    state.solve
      .mockReset()
      .mockResolvedValueOnce(["КОТ"])
      .mockImplementationOnce(async () => {
        if (result === "out of time") elapsed = 2200;
        return ["ТО#"];
      })
      .mockResolvedValueOnce(result === "solved" ? ["#УМ"] : null);
    try {
      await startTemplateGeneration(state.job.parameters, 1);
      await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    } finally {
      clock.mockRestore();
    }
    expect(state.search.mock.calls[1][0].lengthRefinementBase).toBe(base);
    if (result === "out of time") expect(state.search).toHaveBeenCalledTimes(2);
    else expect(state.search.mock.calls[2][0].crossingRefinementBase).toBe(length);
    expect(state.solve).toHaveBeenCalledTimes(result === "duplicate" || result === "out of time" ? 2 : 3);
    expect(state.insert).toHaveBeenCalledOnce();
    expect(state.insert.mock.calls[0][3]).toEqual(result === "solved" ? crossing.fsh : length.fsh);
    expect(state.insert.mock.calls[0][4]).toMatchObject({ witness: result === "solved" ? ["#УМ"] : ["ТО#"] });
    expect(state.insert.mock.calls[0][6]).toBe(result === "solved" ? "crossing" : "length");
  });
});

describe("append templates snapshot", () => {
  it.each(["42", "42 2026"])("preserves existing files and snapshot entries for issue %s", async (issueLabel) => {
    directory = await mkdtemp(path.join(os.tmpdir(), "megacross-snapshot-"));
    vi.stubEnv("CROSS_SAMPLES_DIR", directory);
    const issueDirectory = path.join(directory, "edition", issueLabel);
    await mkdir(issueDirectory, { recursive: true });
    const bytes = buildFsh(grid);
    await writeFile(path.join(issueDirectory, "existing.fsh"), bytes);
    state.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ editionCode: "edition", issueLabel }]);
    state.results.mockResolvedValue([{ id: 2n, ordinal: 1, fshBytes: bytes }]);
    const result = await appendTemplatesToIssue(1n, [2n], 42n);
    expect(result.fileCount).toBe(2);
    const sql = state.execute.mock.calls[0][0] as { values: unknown[] };
    expect(sql.values[0]).toBeNull();
    expect(JSON.parse(sql.values[5] as string)).toEqual(
      ["existing.fsh", "generated_1_1.fsh"].map((name) => ({
        name,
        key: `${name}:${bytes.length}`,
        size: bytes.length,
      })),
    );
  });
});
describe("append templates failures and retries", () => {
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "megacross-append-service-"));
    vi.stubEnv("CROSS_SAMPLES_DIR", directory);
    state.query.mockImplementation(async (sql: { strings: string[] }) =>
      sql.strings.join("").includes("scanword_fill_jobs") ? [] : [{ editionCode: "edition", issueLabel: "42" }],
    );
    state.results.mockResolvedValue([{ id: 2n, ordinal: 1, fshBytes: buildFsh(grid) }]);
  });
  it("restores files when snapshot persistence fails and does not duplicate a retried request", async () => {
    if (!state.job) throw new Error("Missing test job");
    state.job.parameters = { ...request, dictionaryFilterId: 12 };
    state.execute.mockRejectedValueOnce(new Error("snapshot unavailable"));
    await expect(appendTemplatesToIssue(1n, [2n], 42n)).rejects.toThrow("snapshot unavailable");
    if (!directory) throw new Error("Missing test directory");
    const issueDirectory = path.join(directory, "edition", "42");
    expect(await readdir(issueDirectory)).toEqual([]);
    expect(await appendTemplatesToIssue(1n, [2n], 42n)).toMatchObject({ written: ["generated_1_1.fsh"], fileCount: 1 });
    expect(await appendTemplatesToIssue(1n, [2n], 42n)).toMatchObject({ written: [], fileCount: 1 });
    expect(await readdir(issueDirectory)).toEqual(["generated_1_1.fsh"]);
    const statements = state.execute.mock.calls.map(([sql]) => sql as { values: unknown[]; strings: string[] });
    expect(statements.map(({ values }) => values[0])).toEqual([12, 12, null]);
    const persistence = statements[1].strings.join("?");
    expect(persistence).toContain("WHERE id = ?::integer AND is_deleted = false");
    expect(persistence).toContain('SET "filterTemplateId" = selected_filter.id');
    expect(persistence).toContain("(SELECT id FROM assigned_filter), (SELECT name FROM assigned_filter)");
    expect(persistence).toContain('COALESCE(EXCLUDED."templateId", snapshot."templateId")');
    expect(persistence).toContain('COALESCE(EXCLUDED."templateName", snapshot."templateName")');
  });
  it("does not write files or snapshots while the issue is blocked", async () => {
    state.query.mockResolvedValueOnce([{ id: 9n }]);
    await expect(appendTemplatesToIssue(1n, [2n], 42n)).rejects.toMatchObject({ status: 409 });
    expect(state.results).not.toHaveBeenCalled();
    expect(state.execute).not.toHaveBeenCalled();
    if (!directory) throw new Error("Missing test directory");
    expect(await readdir(directory)).toEqual([]);
  });
  it("publishes numbered spreads atomically and rejects an occupied page within the spread", async () => {
    if (!directory) throw new Error("Missing test directory");
    if (!state.job) throw new Error("Missing test job");
    state.job.parameters = { ...request, dictionaryFilterId: 12 };
    const issueDirectory = path.join(directory, "edition", "42");
    const occupied = path.join(issueDirectory, "81.fsh");
    const bytes = buildFsh(grid);
    await mkdir(issueDirectory, { recursive: true });
    await writeFile(occupied, bytes);
    state.results.mockResolvedValue([
      {
        id: 2n,
        ordinal: 5,
        fshBytes: bytes,
        metrics: { ...metrics, issuePage: { pageKey: "5", pageFrom: 5, pageTo: 5, source: false } },
      },
      {
        id: 3n,
        ordinal: 80,
        fshBytes: bytes,
        metrics: { ...metrics, issuePage: { pageKey: "80-81", pageFrom: 80, pageTo: 81, source: true } },
      },
    ]);
    await expect(appendTemplatesToIssue(1n, [2n, 3n], 42n)).rejects.toMatchObject({ status: 409 });
    expect(await readdir(issueDirectory)).toEqual(["81.fsh"]);
    expect(state.execute).not.toHaveBeenCalled();
    await rm(occupied);
    expect(await appendTemplatesToIssue(1n, [2n, 3n], 42n)).toMatchObject({
      written: ["5.fsh", "80-81.fsh"],
      fileCount: 2,
    });
    expect(await appendTemplatesToIssue(1n, [2n, 3n], 42n)).toMatchObject({ written: [], fileCount: 2 });
  });
  it("keeps an original with unsupported word paths out of the issue snapshot", async () => {
    const bytes = buildFsh({ ...grid, marker: "631" });
    state.results.mockResolvedValue([
      {
        id: 2n,
        ordinal: 5,
        fshBytes: bytes,
        metrics: { ...metrics, issuePage: { pageKey: "5", pageFrom: 5, pageTo: 5, source: true } },
      },
    ]);
    await expect(appendTemplatesToIssue(1n, [2n], 42n)).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining("5.fsh"),
    });
    expect(state.execute).not.toHaveBeenCalled();
    if (!directory) throw new Error("Missing test directory");
    expect(await readdir(directory)).toEqual([]);
  });
  it("rejects publishing a subset of ready pages from an issue generation job", async () => {
    if (!state.job) throw new Error("Missing test job");
    state.job.status = "completed";
    state.job.requestedCount = 2;
    state.job.issueState = {
      startedAt: 0,
      pages: [5, 8].map((number) => ({
        pageKey: String(number),
        pageFrom: number,
        pageTo: number,
        status: "completed",
        attempts: 1,
        rngPosition: 0,
        retry: 0,
        error: null,
      })),
    };
    state.results.mockResolvedValue([
      {
        id: 2n,
        ordinal: 5,
        fshBytes: buildFsh(grid),
        metrics: { ...metrics, issuePage: { pageKey: "5", pageFrom: 5, pageTo: 5, source: false } },
      },
    ]);
    await expect(appendTemplatesToIssue(1n, [2n], 42n)).rejects.toMatchObject({ status: 409 });
    expect(state.execute).not.toHaveBeenCalled();
    if (!directory) throw new Error("Missing test directory");
    expect(await readdir(directory)).toEqual([]);
  });
});

describe("repository cancellation guards", () => {
  it("guards updates and locks the active job before inserting a result", async () => {
    const repository = await vi.importActual<typeof import("../../../cross/server/src/templateGenerator/repository")>(
      "../../../cross/server/src/templateGenerator/repository",
    );
    const { createPrismaClient } = await import("../../../cross/server/src/db/prisma");
    const prisma = createPrismaClient();
    state.execute.mockResolvedValue(0);
    expect(await repository.patchTemplateJob(prisma, 1n, { status: "completed" })).toBe(false);
    expect((state.execute.mock.calls[0][0] as { strings: string[] }).strings.join("")).toContain(
      "AND status IN ('queued', 'running')",
    );
    expect(await repository.insertTemplateResult(prisma, 1n, 1, buildFsh(grid), grid, metrics, "test")).toBe(false);
    const sql = (state.execute.mock.calls[1][0] as { strings: string[] }).strings.join("");
    expect(sql).toContain("status = 'running' FOR UPDATE");
    expect(sql).toContain("FROM active_job");
  });
});

describe("template generation recovery", () => {
  it("completes a recovered job whose result was saved before its counter", async () => {
    state.results.mockResolvedValue([{ ordinal: 1, fingerprint: "saved" }]);
    await resumeTemplateGenerationJobs();
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.job?.acceptedCount).toBe(1);
    expect(state.solve).not.toHaveBeenCalled();
    expect(state.insert).not.toHaveBeenCalled();
  });
  it("continues after the highest persisted ordinal and counts saved results", async () => {
    if (!state.job) throw new Error("missing test job");
    state.job.parameters = { ...request, resultCount: 2 };
    state.results.mockResolvedValue([{ ordinal: 5, fingerprint: "saved" }]);
    state.solve.mockResolvedValue(["КОТ"]);
    await resumeTemplateGenerationJobs();
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.job?.acceptedCount).toBe(2);
    expect(state.insert.mock.calls[0][2]).toBe(6);
  });
  it("rebuilds the length profile on resume and only counts saved answers", async () => {
    if (!state.job) throw new Error("missing test job");
    state.job.parameters = { ...request, resultCount: 4 };
    const answerGrid = { rows: 1, cols: 4, marker: markerFor(1, 4), data: ["#→**"], codes: [[0, 0x18, 0, 0]] };
    const fsh = buildFsh(answerGrid);
    state.results.mockResolvedValue([
      { ordinal: 1, fingerprint: "saved", metrics: { lengthDistribution: { 2: 1, 4: 2 } } },
      { ordinal: 2, fingerprint: "legacy", fshBytes: fsh },
    ]);
    let ordinal = 0;
    state.candidate.mockImplementation(() => ({
      grid: answerGrid,
      fsh,
      fingerprint: `candidate-${ordinal++}`,
      metrics: { ...metrics },
    }));
    state.solve.mockResolvedValueOnce(null).mockResolvedValue(["#КОТ"]);
    await resumeTemplateGenerationJobs();
    await vi.waitFor(() => expect(state.job?.status).toBe("completed"));
    expect(state.search.mock.calls.map(([input]) => input.priorLengths)).toEqual([
      { 2: 1, 3: 1, 4: 2 },
      { 2: 1, 3: 1, 4: 2 },
      { 2: 1, 3: 2, 4: 2 },
    ]);
  });
  it("marks an unexpected insert conflict as failed instead of abandoning a running job", async () => {
    state.insert.mockResolvedValue(false);
    state.solve.mockResolvedValue(["КОТ"]);
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.job?.status).toBe("failed"));
    expect(state.job?.acceptedCount).toBe(0);
  });
  it("preserves cancellation between the solver check and result insertion", async () => {
    state.solve.mockResolvedValue(["КОТ"]);
    state.insert.mockImplementation(async () => {
      await cancelTemplateGeneration(1n);
      return false;
    });
    await startTemplateGeneration(request, 1);
    await vi.waitFor(() => expect(state.insert).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(state.job?.status).toBe("cancelled"));
    expect(state.job?.acceptedCount).toBe(0);
  });
});
