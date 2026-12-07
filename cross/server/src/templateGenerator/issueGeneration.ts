import { createHash } from "node:crypto";
import { lengthStats } from "@megacross/cross-format";
import {
  expandIssueCutouts,
  findIssuePhotoPlacementConflicts,
  issuePageKey,
  type IssueGenerationRequest,
  type IssuePhotoPlacementConflict,
  type IssueProblem,
  type IssueTemplatePage,
  validateIssueTemplate,
} from "@megacross/cross-format/issue-templates";
import { Prisma, type PrismaClient } from "../db/prisma";
import { parseFshBytes } from "../utils/parseFsh";
import { assertGeometryCompatible, slotsForSolver } from "./generator";
import {
  getTemplateJob,
  getTemplateResultsByIds,
  insertTemplateResult,
  type IssueJobState,
  type IssueResultPage,
  patchTemplateJob,
  type StoredTemplateJob,
  type TemplateGenerationResultRow,
  type TemplateJobPatch,
} from "./repository";
import type { TemplateGenerationRequest } from "./types";

export type SingleTemplateRun = {
  parameters: TemplateGenerationRequest;
  seed: string;
  rngPosition: bigint;
  previousAttempts: number;
  deadline: number;
  controller: Pick<AbortController, "signal">;
  readResults: () => Promise<TemplateGenerationResultRow[]>;
  patch: (patch: TemplateJobPatch) => Promise<boolean>;
  notify: () => Promise<void>;
  isActive: () => Promise<boolean>;
  persist: (...args: Parameters<typeof insertTemplateResult> extends [unknown, unknown, ...infer Args] ? Args : never) => Promise<boolean>;
  loadDictionaryForRun?: (isImageable?: true) => Promise<Map<number, string[]>>;
};

type PageProblem =
  | IssueProblem
  | { pageKey: string; code: "missingSource" | "incompatibleGeometry"; message: string }
  | ({ pageKey: string; code: "impossiblePhotoPlacement" } & IssuePhotoPlacementConflict);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pageRequest(request: IssueGenerationRequest, page: IssueTemplatePage): TemplateGenerationRequest {
  return {
    rows: page.rows,
    cols: page.cols,
    puzzleType: page.puzzleType,
    resultCount: 1,
    generatorMode: request.generatorMode,
    dictionaryFilterId: request.dictionaryFilterId,
    fixedGeometry: { cutoutCells: expandIssueCutouts(page.cutouts), pictures: page.pictures },
    pictures: { mode: "manual", items: [] },
    cutoutPresetId: "none",
  };
}

async function readSource(prisma: PrismaClient, page: IssueTemplatePage, userId: number | null) {
  if (page.source?.bytes) return Buffer.from(page.source.bytes, "base64");
  if (!page.source?.id || !userId) throw new Error("Original FSH is unavailable");
  const records = await prisma.$queryRaw<Array<{ content: Uint8Array }>>(Prisma.sql`
    SELECT content FROM scanword_issue_template_sources
    WHERE id = ${page.source.id}::uuid AND ("userId" = ${userId} OR shared)
    LIMIT 1
  `);
  if (!records[0]) throw new Error("Original FSH is unavailable");
  return records[0].content;
}

export async function findIssuePageProblems(
  prisma: PrismaClient,
  request: IssueGenerationRequest,
  userId: number | null,
): Promise<PageProblem[]> {
  if (!request?.layout || !Array.isArray(request.layout.pages) || request.layout.version !== 1) {
    throw new Error("Invalid issue template");
  }
  const problems: PageProblem[] = validateIssueTemplate(request.layout);
  const invalid = new Set(problems.map(({ pageKey }) => pageKey));
  for (const page of request.layout.pages) {
    const pageKey = issuePageKey(page);
    if (page.mode === "skip" || invalid.has(pageKey)) continue;
    try {
      if (page.mode === "source") {
        const grid = parseFshBytes(await readSource(prisma, page, userId));
        if (grid.templateTypeCode !== page.source?.typeCode) throw new Error("Original FSH type does not match the source");
      } else {
        assertGeometryCompatible(pageRequest(request, page));
        for (const conflict of findIssuePhotoPlacementConflicts(page)) {
          problems.push({ pageKey, code: "impossiblePhotoPlacement", ...conflict });
        }
      }
    } catch (error) {
      problems.push({ pageKey, code: page.mode === "source" ? "missingSource" : "incompatibleGeometry", message: errorMessage(error) });
    }
  }
  return problems;
}

export function initializeIssueState(request: IssueGenerationRequest): IssueJobState {
  return {
    startedAt: Date.now(),
    pages: request.layout.pages.toSorted((a, b) => a.pageFrom - b.pageFrom).map((page) => ({
      pageKey: issuePageKey(page),
      pageFrom: page.pageFrom,
      pageTo: page.pageTo,
      status: page.mode === "skip" ? "skipped" : "queued",
      attempts: 0,
      retry: 0,
      rngPosition: 0,
      error: null,
    })),
  };
}

export function issueProgress(state: IssueJobState): number {
  const active = state.pages.filter(({ status }) => status !== "skipped");
  const done = active.filter(({ status }) => status === "completed" || status === "failed" || status === "cancelled");
  return active.length ? Math.floor(done.length / active.length * 100) : 100;
}

export function issueRetryState(
  job: StoredTemplateJob,
  pageKeys?: string[],
  overrides?: IssueTemplatePage[],
  results: readonly TemplateGenerationResultRow[] = [],
) {
  if (!job.issueState || !("layout" in job.parameters) || !["partial", "failed", "cancelled"].includes(job.status)) {
    throw Object.assign(new Error("Issue job cannot be retried"), { status: 409 });
  }
  const retryable = job.issueState.pages.filter(({ status }) => status === "failed" || status === "cancelled" || status === "queued" || status === "running");
  const selected = new Set(pageKeys ?? (overrides?.length ? overrides.map(issuePageKey) : retryable.map(({ pageKey }) => pageKey)));
  if (!selected.size || [...selected].some((key) => !retryable.some(({ pageKey }) => pageKey === key))) {
    throw Object.assign(new Error("Select failed pages to retry"), { status: 400 });
  }
  const changes = new Map<string, IssueTemplatePage>();
  for (const page of overrides ?? []) {
    const key = issuePageKey(page);
    if (!selected.has(key) || changes.has(key)) {
      throw Object.assign(new Error("A retry can only edit the selected failed pages"), { status: 400 });
    }
    changes.set(key, page);
  }
  const state: IssueJobState = {
    startedAt: Date.now(),
    pages: job.issueState.pages.map((page) => ({ ...page })),
  };
  reconcileIssuePages(state, results);
  for (const page of state.pages) {
    if (page.status === "completed") selected.delete(page.pageKey);
  }
  state.pages = state.pages.map((page) => {
    if (selected.has(page.pageKey)) {
      if (changes.get(page.pageKey)?.mode === "skip") return { ...page, status: "skipped", error: null };
      return { ...page, status: "queued", attempts: 0, rngPosition: 0, retry: page.retry + 1, error: null };
    }
    if (page.status === "queued" || page.status === "running") {
      return { ...page, status: "failed", error: page.error ?? job.error };
    }
    return page;
  });
  const request: IssueGenerationRequest = {
    ...job.parameters,
    layout: {
      ...job.parameters.layout,
      pages: job.parameters.layout.pages.map((page) => {
        const key = issuePageKey(page);
        return selected.has(key) ? (changes.get(key) ?? page) : page;
      }),
    },
  };
  return { state, request, selected };
}

export function issueJobSummary(state: IssueJobState) {
  return {
    issueState: state,
    acceptedCount: state.pages.filter(({ status }) => status === "completed").length,
    attempts: state.pages.reduce((total, { attempts }) => total + attempts, 0),
    progress: issueProgress(state),
  };
}

export function reconcileIssuePages(state: IssueJobState, results: readonly TemplateGenerationResultRow[]): void {
  const done = new Set(results.map(({ metrics }) => metrics.issuePage?.pageKey));
  for (const page of state.pages) {
    if (done.has(page.pageKey)) {
      page.status = "completed";
      page.error = null;
    }
  }
}

async function copySourcePage(options: {
  prisma: PrismaClient;
  job: StoredTemplateJob;
  page: IssueTemplatePage;
  resultPage: IssueResultPage;
}): Promise<boolean> {
  const { prisma, job, page, resultPage } = options;
  const bytes = await readSource(prisma, page, job.userId);
  const grid = parseFshBytes(bytes);
  let distribution: Record<string, number> = {};
  try { distribution = lengthStats(slotsForSolver(grid)); }
  catch { /* Some legacy puzzle types do not contain word paths. Preserve their exact bytes. */ }
  const { total = 0, ...lengthDistribution } = distribution;
  return insertTemplateResult(prisma, job.id, page.pageFrom, bytes, grid, {
    slotCount: total, intersections: 0, averageIntersections: 0, lengthDistribution,
    pictureBounds: page.pictures, cutoutOrientation: "fixed", dictionaryVerified: false, issuePage: resultPage,
  }, `source:${resultPage.pageKey}:${createHash("sha256").update(bytes).digest("hex")}`);
}

export async function runIssueGeneration(options: {
  prisma: PrismaClient;
  job: StoredTemplateJob;
  request: IssueGenerationRequest;
  controller: AbortController;
  packageMaxMs: number;
  notify: () => Promise<void>;
  runPage: (options: SingleTemplateRun) => Promise<void>;
  loadDictionaryForRun: NonNullable<SingleTemplateRun["loadDictionaryForRun"]>;
}): Promise<void> {
  const { prisma, job, request, controller, packageMaxMs, notify, runPage, loadDictionaryForRun } = options;
  const state = job.issueState;
  if (!state) throw new Error("Issue job state is unavailable");
  const isActive = async () => !controller.signal.aborted && (await getTemplateJob(prisma, job.id))?.status === "running";
  reconcileIssuePages(state, await getTemplateResultsByIds(prisma, job.id));
  const pagesByKey = new Map(request.layout.pages.map((page) => [issuePageKey(page), page]));
  const pending = state.pages.filter(({ status }) => status === "queued" || status === "running");
  const runDeadline = state.startedAt + packageMaxMs;
  for (const [index, current] of pending.entries()) {
    if (!(await isActive())) return;
    const page = pagesByKey.get(current.pageKey);
    if (!page || page.mode === "skip") throw new Error("Issue page configuration is unavailable");
    const { pageKey, pageFrom, pageTo } = current;
    const resultPage = { pageKey, pageFrom, pageTo, source: page.mode === "source" };
    current.status = "running";
    if (!(await patchTemplateJob(prisma, job.id, { ...issueJobSummary(state), phase: "structure" }))) return;
    await notify();
    const patch = async (change: TemplateJobPatch) => {
      if (controller.signal.aborted) return false;
      const { status, phase, rngPosition, attempts, error, dictionaryCounts, targetDistribution } = change;
      if (status === "completed" || status === "failed") current.status = status;
      if (rngPosition !== undefined) current.rngPosition = Number(rngPosition);
      if (attempts !== undefined) current.attempts = attempts;
      if (error !== undefined) current.error = error;
      return patchTemplateJob(prisma, job.id, { ...issueJobSummary(state), phase, dictionaryCounts, targetDistribution });
    };
    const pageController = new AbortController();
    try {
      if (page.mode === "source") {
        const inserted = await copySourcePage({ prisma, job, page, resultPage });
        if (!inserted) {
          if (!(await isActive())) return;
          throw new Error("Original FSH conflicts with an existing result");
        }
        await patch({ status: "completed" });
      } else {
        const startedAt = Date.now();
        const deadline = startedAt + Math.max(0, (runDeadline - startedAt) / (pending.length - index));
        await runPage({
          parameters: pageRequest(request, page),
          seed: `${job.seed}:${pageKey}:${current.retry}`,
          previousAttempts: current.attempts,
          rngPosition: BigInt(current.rngPosition),
          deadline,
          controller: { signal: AbortSignal.any([controller.signal, pageController.signal]) },
          readResults: async () => [],
          patch,
          notify,
          isActive,
          persist: (_ordinal, fsh, grid, metrics, fingerprint) => insertTemplateResult(
            prisma, job.id, pageFrom, fsh, grid, { ...metrics, issuePage: resultPage }, `${pageKey}:${fingerprint}`,
          ),
          loadDictionaryForRun,
        });
      }
    } catch (error) {
      if (!(await isActive())) return;
      await patch({ status: "failed", error: errorMessage(error) });
    } finally {
      pageController.abort();
    }
    await notify();
  }
  if (!(await isActive())) return;
  const summary = issueJobSummary(state);
  const status = summary.acceptedCount === job.requestedCount ? "completed" : summary.acceptedCount ? "partial" : "failed";
  await patchTemplateJob(prisma, job.id, { ...summary, status, phase: status, progress: 100 });
  await notify();
}
