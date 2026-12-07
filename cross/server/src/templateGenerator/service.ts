import { createHash, randomBytes } from "node:crypto";
import { appendTemplateFiles } from "./appendFiles";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { buildPhotoAreaBoundsBySlotId } from "@megacross/cross-clues";
import { lengthStats, scanSlotsDetailed, validateSlotCoverage } from "@megacross/cross-format";
import {
  issueFileName, issuePageKey, numbersFromIssueFileName, type IssueGenerationRequest, type IssueTemplatePage,
} from "@megacross/cross-format/issue-templates";
import { Prisma, createPrismaClient } from "../db/prisma";
import { loadDictionary, loadDictionaryByTemplate, type DictionaryFilterTemplate } from "../services/dictionary";
import { getSamplesDirForIssue } from "../services/fillJobTemplateService";
import { parseFsh, parseFshBytes } from "../utils/parseFsh";
import {
  assertGeometryCompatible,
  normalizeGenerationRequest,
  SeededRandom,
  slotsForSolver,
} from "./generator";
import {
  cleanupExpiredTemplateJobs,
  createTemplateJob,
  getLatestTemplateJobForUser,
  getTemplateJob,
  getTemplateJobForRun,
  getTemplateResult,
  getTemplateResultsByIds,
  insertTemplateResult,
  listRecoverableTemplateJobs,
  listTemplateResults,
  patchTemplateJob,
  createIssueTemplateJob,
  persistIssueTemplateRetry,
  type StoredTemplateJob,
  type TemplateGenerationResultRow,
} from "./repository";
import type { GeneratedTemplate, TemplateGenerationRequest } from "./types";
import { MAX_ANSWER_LENGTH, MIN_ANSWER_LENGTH, TEMPLATE_ANSWER_LENGTHS } from "./lengths";
import { calculateLengthWeights, countDictionaryByLength } from "./weights";
import { isDiverseGeometry, transposeGeometryFingerprint } from "./diversity";
import { optimalRefinementBudget, supportsOpenPhotoCrossingRefinement } from "./nativeGenerator";
import { raceOrientations, supportsOrientationRace, transposeOrientationRequest } from "./orientationRace";
import { probeTemplateRefinements } from "./refinementProbe";
import { ANSWER_LENGTH_REFILL_MS, ANSWER_LENGTH_REFINEMENT_MS, searchStructure, type SearchResult } from "./structureSearch";
import { transposeTemplateCandidate } from "./transposeCandidate";
import { verifyTemplateFill } from "./verifyTemplateFill";
import {
  findIssuePageProblems, initializeIssueState, issueJobSummary, issueProgress, issueRetryState,
  reconcileIssuePages, runIssueGeneration,
  type SingleTemplateRun,
} from "./issueGeneration";

const TTL_MS = Number(process.env.CROSS_TEMPLATE_JOB_TTL_MS) || 30 * 24 * 60 * 60 * 1000;
const PACKAGE_MAX_MS = Number(process.env.CROSS_TEMPLATE_PACKAGE_MAX_MS) || 2 * 60 * 60 * 1000;
const SOLVER_MAX_MS = Number(process.env.CROSS_TEMPLATE_SOLVER_MAX_MS) || 30_000;
const SOLVER_PROBE_MAX_MS = Math.max(1, Number(process.env.CROSS_TEMPLATE_SOLVER_PROBE_MAX_MS) || 2500);
const REFINEMENT_MAX_MS = 1800;
const SOLVER_MAX_NODES = Number(process.env.CROSS_TEMPLATE_SOLVER_MAX_NODES) || 2_000_000;
const FRESH_BATCHES_BETWEEN_RETRIES = 3;
const MAX_DEFERRED_CANDIDATES = 32;
const SOLVER_PARALLEL = Math.min(2, Math.max(1, Number(process.env.CROSS_TEMPLATE_SOLVER_PARALLEL) || 2));
const EMPTY_DICTIONARY = {
  code: "emptyDictionary",
  message: `Selected dictionary has no words of length ${MIN_ANSWER_LENGTH}–${MAX_ANSWER_LENGTH}`,
};
const listeners = new Map<string, Set<(job: StoredTemplateJob) => void>>();
const running = new Set<string>();
const searches = new Map<string, AbortController>();
const restartRequested = new Set<string>();

function publicJob(job: StoredTemplateJob) {
  const { issueState, ...record } = job;
  return {
    ...record,
    ...(issueState && {
      kind: "issue" as const,
      pages: issueState.pages.map(({ rngPosition: _rng, retry: _retry, ...page }) => page),
    }),
    id: job.id.toString(),
    rngPosition: job.rngPosition.toString(),
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    expiresAt: job.expiresAt.toISOString(),
  };
}

async function emit(prisma: ReturnType<typeof createPrismaClient>, jobId: bigint): Promise<void> {
  const key = jobId.toString();
  if (!listeners.has(key)) return;
  const job = await getTemplateJob(prisma, jobId);
  if (job) for (const listener of listeners.get(key) ?? []) listener(job);
}

async function loadFilter(id: number): Promise<DictionaryFilterTemplate | null> {
  const prisma = createPrismaClient();
  try {
    const rows = await prisma.$queryRaw<DictionaryFilterTemplate[]>(Prisma.sql`
      SELECT language, query, scope, "searchMode", "lenFilterField", "lenMin", "lenMax", "difficultyMin", "difficultyMax", "tagNames", "excludeTagNames"
      FROM dictionary_filter_templates WHERE id = ${id} AND is_deleted = false LIMIT 1
    `);
    return rows[0] ?? null;
  } finally { await prisma.$disconnect(); }
}

async function generationDictionaryLoader(request: Pick<TemplateGenerationRequest, "dictionaryFilterId">) {
  const lengths = TEMPLATE_ANSWER_LENGTHS;
  const filter = request.dictionaryFilterId ? await loadFilter(request.dictionaryFilterId) : null;
  if (request.dictionaryFilterId && !filter) throw new Error("dictionary filter not found");
  return (isImageable?: true) => filter
    ? loadDictionaryByTemplate(filter, { lengths, isImageable })
    : loadDictionary({ langCode: "ru", lengths, isImageable });
}

async function checkIssueDictionary(request: IssueGenerationRequest, selected?: ReadonlySet<string>) {
  if (!request.layout.pages.some((page) => page.mode === "generate" && (!selected || selected.has(issuePageKey(page))))) {
    return undefined;
  }
  const loadWords = await generationDictionaryLoader(request);
  const words = await loadWords();
  const counts = countDictionaryByLength(words);
  return { words, counts, empty: Object.values(counts).every((count) => count === 0) };
}

function assertIssueHasWords(dictionary: Awaited<ReturnType<typeof checkIssueDictionary>>): void {
  if (dictionary?.empty) {
    throw Object.assign(new Error(EMPTY_DICTIONARY.message), { status: 400, problems: [EMPTY_DICTIONARY] });
  }
}

function addLengthDistribution(total: Record<number, number>, distribution: Readonly<Record<string, number>>): void {
  for (const length of TEMPLATE_ANSWER_LENGTHS) {
    const count = distribution[length] ?? 0;
    if (Number.isSafeInteger(count) && count > 0) total[length] = (total[length] ?? 0) + count;
  }
}

export async function preflightTemplateGeneration(requestInput: TemplateGenerationRequest) {
  const request = normalizeGenerationRequest(requestInput);
  assertGeometryCompatible(request);
  const loadWords = await generationDictionaryLoader(request);
  const dictionary = await loadWords();
  const dictionaryCounts = countDictionaryByLength(dictionary);
  return { dictionaryCounts, targetDistribution: calculateLengthWeights(dictionaryCounts) };
}

async function runSingleTemplateGeneration({
  parameters, seed: generationSeed, rngPosition, previousAttempts, deadline, controller, readResults, patch,
  notify, isActive, persist, loadDictionaryForRun,
}: SingleTemplateRun): Promise<void> {
  try {
    const request = normalizeGenerationRequest({ ...parameters, generatorMode: parameters.generatorMode ?? "standard" });
    const loadWords = loadDictionaryForRun ?? await generationDictionaryLoader(request);
    const dictionary = await loadWords();
    let imageableWordsByLength: Promise<Map<number, ReadonlySet<string>>> | undefined;
    const dictionaryEntries = [...dictionary];
    const counts = countDictionaryByLength(dictionary);
    const weights = calculateLengthWeights(counts);
    if (Object.values(counts).every((count) => count === 0)) {
      throw new Error(`selected dictionary has no words of length ${MIN_ANSWER_LENGTH}–${MAX_ANSWER_LENGTH}`);
    }
    await patch({ phase: "structure", dictionaryCounts: counts, targetDistribution: weights });
    const restoredState = Number(rngPosition);
    let rng = new SeededRandom(generationSeed, restoredState > 0 ? restoredState : undefined);
    const persistedResults = await readResults();
    const fingerprints = new Set(persistedResults.map((result) => result.fingerprint));
    const diversityFingerprints = persistedResults.map((result) => result.fingerprint);
    const priorLengths: Record<number, number> = {};
    for (const result of persistedResults) {
      const saved = result.metrics?.lengthDistribution;
      if (saved && Object.keys(saved).length) {
        addLengthDistribution(priorLengths, saved);
        continue;
      }
      try {
        const grid = result.grid ?? (result.fshBytes ? parseFshBytes(result.fshBytes) : undefined);
        if (grid) addLengthDistribution(priorLengths, lengthStats(slotsForSolver(grid)));
      } catch {
        // A legacy result without usable slot data still counts as an accepted result.
      }
    }
    let accepted = persistedResults.length;
    let nextOrdinal = persistedResults.reduce((maximum, result) => Math.max(maximum, result.ordinal), 0) + 1;
    await patch({ acceptedCount: accepted });
    let attempts = previousAttempts;
    const maxAttempts = Math.max(250, request.resultCount * 250);
    let structureRejected = 0;
    let dictionaryRejected = 0;
    let solverChecks = 0;
    let stagnantBatches = 0;
    let freshSinceRetry = 0;
    let fairRetriesActive = false;
    const noPictures = request.pictures.mode === "auto" ? request.pictures.count === 0 : request.pictures.items.length === 0;
    const legacyScanword = !request.fixedGeometry && request.puzzleType !== "crossword";
    const ordinaryLayout = legacyScanword && noPictures && request.cutoutPresetId === "none";
    const refinementMaxMs = request.generatorMode === "optimal" ? optimalRefinementBudget(request) : REFINEMENT_MAX_MS;
    type DeferredCandidate = { candidate: GeneratedTemplate; seed: number; remainingMs: number };
    const deferred: DeferredCandidate[] = [];
    const stockProbeMs = Math.min(SOLVER_PROBE_MAX_MS, SOLVER_MAX_MS);
    const searchBoth = supportsOrientationRace(request) && (process.env.CROSS_TEMPLATE_ENGINE ?? "rust") === "rust";
    if (searchBoth) fairRetriesActive = true;
    const transposedRequest = transposeOrientationRequest(request);
    const searchNext = (position: number, signal: AbortSignal, transposed = false) => searchStructure({
      request: transposed ? transposedRequest : request, rngPosition: position,
      transposeSourceCutout: transposed,
      fingerprints: transposed ? [...fingerprints].map(transposeGeometryFingerprint) : [...fingerprints],
      diversityFingerprints: transposed ? diversityFingerprints.map(transposeGeometryFingerprint) : [...diversityFingerprints],
      weights, priorLengths: { ...priorLengths }, dictionaryCounts: counts, dictionary: dictionaryEntries,
      stagnantBatches, maxMs: deadline - Date.now(),
      refinement: { maxMs: refinementMaxMs, reserveMs: stockProbeMs },
    }, signal);
    const recordSearch = (structure: SearchResult) => {
      dictionaryRejected += structure.diagnostics?.dictionaryRejected ?? 0;
      if (!structure.candidate) structureRejected += 1;
      for (const option of structure.candidate ? [structure.candidate, ...(structure.refinements ?? [])] : []) {
        option.metrics.geometrySearchMs = structure.diagnostics?.geometryMs;
        option.metrics.dictionaryPrecheckMs = structure.diagnostics?.precheckMs;
      }
    };
    type Solved = { status: "solved"; candidate: GeneratedTemplate; rows: string[] };
    type ProbeOutcome = { status: "stop" } | { status: "cancelled" } | Solved;
    const makeProbe = (state: {
      seed: number;
      signal: AbortSignal;
      retry?: DeferredCandidate;
      pending: DeferredCandidate[];
      checkStockUniqueness?: boolean;
    }) => async (option: GeneratedTemplate, maxMs: number, probeDeadline: number, speculative: boolean, restarts = speculative ? 1 : 2): Promise<ProbeOutcome | undefined> => {
      if (state.signal.aborted || Date.now() >= deadline) return { status: "stop" };
      if ((speculative || state.checkStockUniqueness) && (fingerprints.has(option.fingerprint)
        || !isDiverseGeometry(option.fingerprint, diversityFingerprints))) return undefined;
      fingerprints.add(option.fingerprint);
      // Filling reads a serialized FSH, where clue cells have their on-disk codes.
      const fillGrid = parseFshBytes(option.fsh);
      const slots = slotsForSolver(fillGrid);
      const photos = buildPhotoAreaBoundsBySlotId(fillGrid, slots, fillGrid.data, new Map());
      const allowedWordsBySlot = new Map<number, ReadonlySet<string>>();
      if (photos.size) {
        imageableWordsByLength ??= loadWords(true).then((words) => new Map([...words].map(([length, entries]) => [length, new Set(entries)])));
        const photoWords = await imageableWordsByLength;
        for (const slot of slots) {
          if (photos.has(slot.id)) allowedWordsBySlot.set(slot.id, photoWords.get(slot.len) ?? new Set());
        }
        if ([...allowedWordsBySlot.values()].some((words) => words.size === 0)) {
          dictionaryRejected += 1;
          return undefined;
        }
      }
      if (state.signal.aborted || Date.now() >= deadline) return { status: "stop" };
      const remaining = probeDeadline - Date.now();
      if (remaining <= 0) return undefined;
      const fillBudget = Math.max(1, Math.min(maxMs, remaining));
      solverChecks += 1;
      const fillStarted = performance.now();
      const verification = await verifyTemplateFill(option, fillGrid, slots, dictionary, allowedWordsBySlot, {
        mode: request.generatorMode, retrying: state.retry?.candidate === option,
        seed: state.seed, restarts, parallelRestarts: restarts > 1 ? SOLVER_PARALLEL : 1,
        maxMs: fillBudget, maxNodes: SOLVER_MAX_NODES, signal: state.signal,
      });
      if (state.signal.aborted || Date.now() >= deadline) return { status: "stop" };
      option.metrics.fillVerificationMs = (option.metrics.fillVerificationMs ?? 0) + performance.now() - fillStarted;
      option.metrics.fillVerificationAttempts = (option.metrics.fillVerificationAttempts ?? 0) + 1;
      if (!(await isActive())) return { status: "cancelled" };
      if (verification.kind !== "verified") {
        if (verification.kind === "unverified" && !speculative && !state.retry && fillBudget < SOLVER_MAX_MS) {
          state.pending.push({ candidate: option, seed: state.seed, remainingMs: Math.max(1, SOLVER_MAX_MS - fillBudget) });
        }
        return undefined;
      }
      const solution = verification.rows;
      for (const slot of slots) {
        const allowed = allowedWordsBySlot.get(slot.id);
        if (allowed && !allowed.has(slot.cells.map(([r, c]) => solution[r]?.[c] ?? "").join(""))) {
          throw new Error("fill verification returned a word unsuitable for a photo clue");
        }
      }
      return { status: "solved", candidate: option, rows: solution };
    };
    while (accepted < request.resultCount && (attempts < maxAttempts || deferred.length > 0) && Date.now() < deadline) {
      if (!(await isActive())) return;
      const retryDue = deferred.length >= 4 || stagnantBatches >= 3 || attempts >= maxAttempts;
      // Once an ordinary job stalls before its first grid, keep the fair retry order for this run.
      if (ordinaryLayout && accepted === 0 && deferred.length > 0 && retryDue) {
        fairRetriesActive = true;
      }
      const shouldRetry = attempts >= maxAttempts || (fairRetriesActive && deferred.length >= MAX_DEFERRED_CANDIDATES)
        || (retryDue && (!fairRetriesActive || freshSinceRetry >= FRESH_BATCHES_BETWEEN_RETRIES));
      const retry = shouldRetry ? deferred.shift() : undefined;
      let initialOutcome: ProbeOutcome | undefined;
      let solverSeed: number;
      if (searchBoth && !retry && attempts + 2 <= maxAttempts) {
        const firstTicket = attempts;
        const startingPosition = rng.position;
        rng.next();
        rng.next();
        attempts += 2;
        freshSinceRetry += 2;
        if (!(await patch({ phase: "structure", attempts, rngPosition: BigInt(rng.position) }))) return;
        await notify();
        const pending: DeferredCandidate[] = [];
        let reportingSolver: Promise<void> | undefined;
        const winner = await raceOrientations(controller.signal, async (orientation, signal) => {
          const transposed = orientation === "transposed";
          const ticket = firstTicket + (transposed ? 1 : 0);
          const position = !transposed && ticket === 0 ? startingPosition : createHash("sha256")
            .update(JSON.stringify([generationSeed, request.cols, request.rows, startingPosition, ticket]))
            .digest().readUInt32LE(0) || 0x9e3779b9;
          const structure = await searchNext(position, signal, transposed);
          if (signal.aborted) return undefined;
          recordSearch(structure);
          const prepare = (candidate: GeneratedTemplate) => {
            const option = transposed ? transposeTemplateCandidate(candidate, request, weights) : candidate;
            if (option) option.metrics.searchOrientation = orientation;
            return option;
          };
          const candidate = structure.candidate && prepare(structure.candidate);
          if (!candidate) return undefined;
          const refinements = (structure.refinements ?? []).flatMap((option) => prepare(option) ?? []);
          reportingSolver ??= patch({ phase: "solver" }).then(() => notify());
          await reportingSolver;
          const seed = structure.rngPosition;
          const result = await probeTemplateRefinements(candidate, refinements, deadline, stockProbeMs,
            makeProbe({ seed, signal, pending, checkStockUniqueness: true }));
          return result && result.status !== "stop" ? { result, seed } : undefined;
        });
        if (controller.signal.aborted) return;
        // When the last two structural attempts are spent, keep any remaining
        // short-proof failures available for the usual deferred fill check.
        if (!winner || attempts >= maxAttempts) deferred.push(...pending);
        if (!winner) {
          stagnantBatches += 2;
          continue;
        }
        ({ result: initialOutcome, seed: solverSeed } = winner);
      } else {
        let candidate: GeneratedTemplate;
        let refinements: GeneratedTemplate[] = [];
        if (retry) {
          if (!isDiverseGeometry(retry.candidate.fingerprint, diversityFingerprints)) continue;
          freshSinceRetry = 0;
          candidate = retry.candidate;
          solverSeed = retry.seed ^ 0x9e3779b9;
        } else {
          attempts += 1;
          freshSinceRetry += 1;
          await patch({ phase: "structure", attempts });
          await notify();
          const structure = await searchNext(rng.position, controller.signal);
          rng = new SeededRandom(generationSeed, structure.rngPosition);
          recordSearch(structure);
          if (!structure.candidate) {
            stagnantBatches += 1;
            if (attempts % 10 === 0 || request.fixedGeometry) {
              await patch({ attempts, rngPosition: BigInt(rng.position), progress: Math.min(95, Math.max(2, Math.floor((accepted / request.resultCount) * 100))), phase: "structure" });
              await notify();
            }
            continue;
          }
          candidate = structure.candidate;
          refinements = structure.refinements ?? [];
          solverSeed = rng.position;
        }
        await patch({ phase: "solver", attempts, rngPosition: BigInt(rng.position) });
        await notify();
        fingerprints.add(candidate.fingerprint);
        initialOutcome = await probeTemplateRefinements(candidate, refinements, deadline, retry?.remainingMs ?? stockProbeMs,
          makeProbe({ seed: solverSeed, signal: controller.signal, retry, pending: deferred }));
      }
      if (initialOutcome?.status === "cancelled") return;
      if (initialOutcome?.status === "stop") break;
      if (!initialOutcome) {
        stagnantBatches += 1;
        continue;
      }
      let outcome = initialOutcome;
      const sourceOrientation = outcome.candidate.metrics.searchOrientation;
      if (legacyScanword && request.generatorMode === "optimal" && outcome.candidate.metrics.generationEngine === "rust") {
        const probe = makeProbe({ seed: solverSeed, signal: controller.signal, pending: deferred });
        const refinementDeadline = Math.min(deadline, Date.now() + ANSWER_LENGTH_REFINEMENT_MS + ANSWER_LENGTH_REFILL_MS);
        for (const pass of ["length", "crossing"] as const) {
          const base = outcome.candidate;
          if (pass === "crossing" && !supportsOpenPhotoCrossingRefinement(base, request)) continue;
          const proofDeadline = pass === "length" ? deadline : refinementDeadline;
          const maxMs = Math.min(ANSWER_LENGTH_REFINEMENT_MS, proofDeadline - Date.now() - ANSWER_LENGTH_REFILL_MS);
          if (maxMs <= 50) continue;
          const improvement = await searchStructure({
            request, rngPosition: solverSeed >>> 0, fingerprints: [...fingerprints],
            diversityFingerprints: [...diversityFingerprints],
            ...(pass === "length" ? { lengthRefinementBase: base } : { crossingRefinementBase: base }),
            weights, priorLengths: { ...priorLengths }, dictionaryCounts: counts, dictionary: dictionaryEntries, maxMs,
          }, controller.signal).catch(() => null);
          if (controller.signal.aborted) return;
          if (!improvement?.candidate) continue;
          const better = improvement.candidate;
          better.metrics.geometrySearchMs = (base.metrics.geometrySearchMs ?? 0) + (improvement.diagnostics?.geometryMs ?? 0);
          better.metrics.dictionaryPrecheckMs = (base.metrics.dictionaryPrecheckMs ?? 0) + (improvement.diagnostics?.precheckMs ?? 0);
          const refilled = await probe(better, ANSWER_LENGTH_REFILL_MS, proofDeadline, true, 2).catch(() => undefined);
          if (refilled?.status === "cancelled" || controller.signal.aborted) return;
          if (refilled?.status === "solved") outcome = refilled;
        }
      }
      const candidate = outcome.candidate;
      const solved = outcome.rows;
      stagnantBatches = 0;
      if (sourceOrientation) candidate.metrics.searchOrientation = sourceOrientation;
      candidate.metrics.dictionaryVerified = true;
      candidate.solved = solved;
      const persistedGrid = { ...candidate.grid, witness: solved };
      const inserted = await persist(nextOrdinal, candidate.fsh, persistedGrid, candidate.metrics, candidate.fingerprint);
      if (!inserted) {
        if (!(await isActive())) return;
        throw new Error("template result conflicts with a previously persisted result");
      }
      addLengthDistribution(priorLengths, candidate.metrics.lengthDistribution);
      diversityFingerprints.push(candidate.fingerprint);
      accepted += 1;
      nextOrdinal += 1;
      fingerprints.add(candidate.fingerprint);
      await patch({
        acceptedCount: accepted,
        attempts,
        rngPosition: BigInt(rng.position),
        progress: Math.min(99, Math.floor((accepted / request.resultCount) * 100)),
        phase: "solver",
      });
      await notify();
    }
    const status = accepted >= request.resultCount ? "completed" : accepted > 0 ? "partial" : "failed";
    await patch({
      status,
      phase: status,
      progress: 100,
      acceptedCount: accepted,
      attempts,
      rngPosition: BigInt(rng.position),
      error: status === "failed" ? `generation budget exhausted: ${structureRejected} structural batches rejected, ${dictionaryRejected} inconsistent dictionary candidates, ${solverChecks} fill checks` : status === "partial" ? `generation budget exhausted; ${accepted} results preserved after ${solverChecks} fill checks` : null,
    });
    await notify();
  } catch (error) {
    if (!(await isActive())) return;
    await patch({ status: "failed", phase: "failed", progress: 100, error: error instanceof Error ? error.message : String(error) });
    await notify();
  }
}

async function runJob(jobId: bigint, issueWords?: Map<number, string[]>): Promise<void> {
  const key = jobId.toString();
  if (running.has(key)) return;
  running.add(key);
  const controller = new AbortController();
  searches.set(key, controller);
  const prisma = createPrismaClient();
  try {
    const job = await getTemplateJobForRun(prisma, jobId);
    if (!job || !["queued", "running"].includes(job.status)) return;
    if (!(await patchTemplateJob(prisma, jobId, { status: "running", phase: "dictionary", progress: 1, error: null }))) return;
    await emit(prisma, jobId);
    if ("layout" in job.parameters) {
      const issueRequest = job.parameters;
      let loader: ReturnType<typeof generationDictionaryLoader> | undefined;
      const loadWords = async (imageable?: true) => (await (loader ??= generationDictionaryLoader(issueRequest)))(imageable);
      let generalDictionary = issueWords && Promise.resolve(issueWords);
      let imageableDictionary: ReturnType<typeof loadWords> | undefined;
      await runIssueGeneration({
        prisma, job, request: issueRequest, controller, packageMaxMs: PACKAGE_MAX_MS,
        notify: () => emit(prisma, jobId),
        runPage: runSingleTemplateGeneration,
        loadDictionaryForRun: (imageable) => imageable
          ? imageableDictionary ??= loadWords(true)
          : generalDictionary ??= loadWords(),
      });
      return;
    }
    await runSingleTemplateGeneration({
      parameters: job.parameters,
      seed: job.seed,
      rngPosition: job.rngPosition,
      previousAttempts: job.attempts,
      deadline: Date.now() + PACKAGE_MAX_MS - job.ageMs,
      controller,
      readResults: () => getTemplateResultsByIds(prisma, jobId),
      patch: (patch) => patchTemplateJob(prisma, jobId, patch),
      notify: () => emit(prisma, jobId),
      isActive: async () => (await getTemplateJob(prisma, jobId))?.status === "running",
      persist: (...args) => insertTemplateResult(prisma, jobId, ...args),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const current = await getTemplateJob(prisma, jobId).catch(() => null);
    const issueState = current?.issueState;
    if (issueState) {
      const results = await getTemplateResultsByIds(prisma, jobId).catch(() => []);
      reconcileIssuePages(issueState, results);
      for (const page of issueState.pages) {
        if (page.status === "queued" || page.status === "running") {
          page.status = "failed";
          page.error = message;
        }
      }
    }
    await patchTemplateJob(prisma, jobId, {
      ...(issueState && issueJobSummary(issueState)), status: "failed", phase: "failed", progress: 100, error: message,
    }).catch(() => undefined);
    await emit(prisma, jobId).catch(() => undefined);
  } finally {
    controller.abort();
    searches.delete(key);
    running.delete(key);
    await prisma.$disconnect();
    if (restartRequested.delete(key)) queueMicrotask(() => void runJob(jobId));
  }
}

export async function startTemplateGeneration(requestInput: TemplateGenerationRequest, userId: number | null) {
  const request = normalizeGenerationRequest(requestInput);
  const seed = String(request.seed ?? randomBytes(12).toString("hex"));
  request.seed = seed;
  assertGeometryCompatible(request);
  const prisma = createPrismaClient();
  try {
    await cleanupExpiredTemplateJobs(prisma);
    const job = await createTemplateJob(prisma, userId, request, seed, new Date(Date.now() + TTL_MS));
    if (!job) throw Object.assign(new Error("another template generation job is active"), { status: 409 });
    queueMicrotask(() => void runJob(job.id));
    return publicJob(job);
  } finally { await prisma.$disconnect(); }
}

export async function preflightIssueTemplateGeneration(request: IssueGenerationRequest, userId: number) {
  const prisma = createPrismaClient();
  try {
    const pages = await findIssuePageProblems(prisma, request, userId);
    if (pages.length) {
      return { pages, dictionaryCounts: {}, targetDistribution: {} };
    }
    const dictionary = await checkIssueDictionary(request);
    return {
      pages: dictionary?.empty ? [EMPTY_DICTIONARY] : pages,
      dictionaryCounts: dictionary?.counts ?? {},
      targetDistribution: dictionary && !dictionary.empty ? calculateLengthWeights(dictionary.counts) : {},
    };
  } finally { await prisma.$disconnect(); }
}

export async function startIssueTemplateGeneration(request: IssueGenerationRequest, userId: number) {
  const prisma = createPrismaClient();
  try {
    const problems = await findIssuePageProblems(prisma, request, userId);
    if (problems.length) throw Object.assign(new Error("Issue page configuration is invalid"), { status: 400, problems });
    const dictionary = await checkIssueDictionary(request);
    assertIssueHasWords(dictionary);
    const seed = String(request.seed ?? randomBytes(12).toString("hex"));
    const parameters = { ...request, seed, generatorMode: request.generatorMode ?? "optimal" } as const;
    await cleanupExpiredTemplateJobs(prisma);
    const job = await createIssueTemplateJob(prisma, userId, parameters, seed, initializeIssueState(parameters), new Date(Date.now() + TTL_MS));
    if (!job) throw Object.assign(new Error("another template generation job is active"), { status: 409 });
    queueMicrotask(() => void runJob(job.id, dictionary?.words));
    return publicJob(job);
  } finally { await prisma.$disconnect(); }
}

export async function retryIssueTemplateGeneration(jobId: bigint, pageKeys?: string[], overrides?: IssueTemplatePage[]) {
  const prisma = createPrismaClient();
  try {
    const job = await getTemplateJob(prisma, jobId);
    if (!job) throw Object.assign(new Error("Job not found"), { status: 404 });
    const results = job.issueState && ["partial", "failed", "cancelled"].includes(job.status)
      ? await getTemplateResultsByIds(prisma, jobId)
      : [];
    const { state, request, selected } = issueRetryState(job, pageKeys, overrides, results);
    const problems = (await findIssuePageProblems(prisma, request, job.userId))
      .filter(({ pageKey }) => !pageKey || selected.has(pageKey));
    if (problems.length) throw Object.assign(new Error("Issue page configuration is invalid"), { status: 400, problems });
    const dictionary = await checkIssueDictionary(request, selected);
    assertIssueHasWords(dictionary);
    const next = await persistIssueTemplateRetry(prisma, job, request, state, issueProgress(state), new Date(Date.now() + TTL_MS))
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "23505") {
          return null;
        }
        throw error;
      });
    if (!next) throw Object.assign(new Error("The issue job changed or another template generation job is active"), { status: 409 });
    if (next.status === "queued") {
      const key = jobId.toString();
      if (running.has(key)) restartRequested.add(key);
      else queueMicrotask(() => void runJob(jobId, dictionary?.words));
    }
    await emit(prisma, jobId);
    return publicJob(next);
  } finally { await prisma.$disconnect(); }
}

export async function readTemplateGenerationJob(jobId: bigint) {
  const prisma = createPrismaClient();
  try { const job = await getTemplateJob(prisma, jobId); return job ? publicJob(job) : null; }
  finally { await prisma.$disconnect(); }
}

export async function readLatestTemplateGenerationJob(userId: number, kind: "issue" | "legacy" = "legacy") {
  const prisma = createPrismaClient();
  try { const job = await getLatestTemplateJobForUser(prisma, userId, kind); return job ? publicJob(job) : null; }
  finally { await prisma.$disconnect(); }
}

export async function cancelTemplateGeneration(jobId: bigint): Promise<boolean> {
  const prisma = createPrismaClient();
  const controller = searches.get(jobId.toString());
  try {
    const job = await getTemplateJob(prisma, jobId);
    if (!job) return false;
    if (["completed", "partial", "failed", "cancelled"].includes(job.status)) return true;
    if (job.issueState) {
      await prisma.$transaction(async (tx) => {
        const locked = await getTemplateJob(tx, jobId, true);
        if (!locked?.issueState || !["queued", "running"].includes(locked.status)) return;
        const state = locked.issueState;
        reconcileIssuePages(state, await getTemplateResultsByIds(tx, jobId));
        for (const page of state.pages) {
          if (page.status === "queued" || page.status === "running") page.status = "cancelled";
        }
        await patchTemplateJob(tx, jobId, { ...issueJobSummary(state), status: "cancelled", phase: "cancelled", progress: 100 });
      });
    } else {
      await patchTemplateJob(prisma, jobId, { status: "cancelled", phase: "cancelled", progress: 100 });
    }
    controller?.abort();
    await emit(prisma, jobId);
    return true;
  } finally { await prisma.$disconnect(); }
}

export async function readTemplateResults(jobId: bigint, page: number, pageSize: number) {
  const prisma = createPrismaClient();
  try {
    const result = await listTemplateResults(prisma, jobId, Math.max(1, page), Math.min(50, Math.max(1, pageSize)));
    return { ...result, items: result.items.map((item) => ({
      ...item, ...item.metrics.issuePage, id: item.id.toString(), jobId: item.jobId.toString(), createdAt: item.createdAt.toISOString(),
    })) };
  } finally { await prisma.$disconnect(); }
}

export async function readTemplateResultBytes(jobId: bigint, resultId: bigint) {
  const prisma = createPrismaClient();
  try { return getTemplateResult(prisma, jobId, resultId); }
  finally { await prisma.$disconnect(); }
}

export async function readTemplateResultSet(jobId: bigint, ids?: bigint[]) {
  const prisma = createPrismaClient();
  try { return getTemplateResultsByIds(prisma, jobId, ids); }
  finally { await prisma.$disconnect(); }
}

export function templateResultFileName(jobId: bigint, result: TemplateGenerationResultRow): string {
  return result.metrics?.issuePage ? issueFileName(result.metrics.issuePage) : `generated_${jobId}_${result.ordinal}.fsh`;
}

function assertIssueOriginalsCanBeFilled(jobId: bigint, results: TemplateGenerationResultRow[]) {
  for (const result of results) {
    if (!result.metrics?.issuePage?.source) continue;
    try {
      const grid = parseFshBytes(result.fshBytes);
      const { slots } = scanSlotsDetailed(grid);
      validateSlotCoverage(grid, slots);
      if (!slots.length) throw new Error("The original has no fillable words");
      buildPhotoAreaBoundsBySlotId(grid, slots, grid.data, new Map());
    } catch (error) {
      const name = templateResultFileName(jobId, result);
      const reason = error instanceof Error ? error.message : String(error);
      throw Object.assign(new Error(`${name}: ${reason}`), { status: 422 });
    }
  }
}

export function subscribeTemplateGeneration(jobId: bigint, listener: (job: ReturnType<typeof publicJob>) => void): () => void {
  const key = jobId.toString();
  const set = listeners.get(key) ?? new Set();
  const adapter = (job: StoredTemplateJob) => listener(publicJob(job));
  set.add(adapter);
  listeners.set(key, set);
  return () => { set.delete(adapter); if (!set.size) listeners.delete(key); };
}

export async function resumeTemplateGenerationJobs(): Promise<void> {
  const prisma = createPrismaClient();
  try {
    await cleanupExpiredTemplateJobs(prisma);
    const jobs = await listRecoverableTemplateJobs(prisma);
    for (const job of jobs) queueMicrotask(() => void runJob(job.id));
  } finally { await prisma.$disconnect(); }
}

export function scheduleTemplateGenerationCleanup(): () => void {
  const timer = setInterval(() => {
    const prisma = createPrismaClient();
    void cleanupExpiredTemplateJobs(prisma).finally(() => prisma.$disconnect());
  }, 24 * 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

export async function appendTemplatesToIssue(jobId: bigint, resultIds: bigint[], issueId: bigint) {
  const prisma = createPrismaClient();
  try {
    const active = await prisma.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`SELECT id FROM scanword_fill_jobs WHERE "issueId" = ${issueId} AND (
      status IN ('queued','running') OR (
        status = 'review' AND id = (SELECT id FROM scanword_fill_jobs WHERE "issueId" = ${issueId} ORDER BY id DESC LIMIT 1)
      )
    ) LIMIT 1`);
    if (active.length) throw Object.assign(new Error("fill job is active for this issue"), { status: 409 });
    const issueRows = await prisma.$queryRaw<Array<{ editionCode: string; issueLabel: string; storageById: boolean }>>(Prisma.sql`
      SELECT e.code AS "editionCode", n.label AS "issueLabel", i."storageById" FROM issues i
      JOIN editions e ON e.id = i."editionId" JOIN issue_numbers n ON n.id = i."issueNumberId"
      WHERE i.id = ${issueId} LIMIT 1
    `);
    const issue = issueRows[0];
    if (!issue) throw Object.assign(new Error("issue not found"), { status: 404 });
    const base = process.env.CROSS_SAMPLES_DIR?.trim();
    if (!base) throw new Error("CROSS_SAMPLES_DIR is not configured");
    const directory = getSamplesDirForIssue({ ...issue, storageIssueId: issue.storageById ? issueId : undefined });
    const [results, job] = await Promise.all([
      getTemplateResultsByIds(prisma, jobId, resultIds),
      getTemplateJob(prisma, jobId),
    ]);
    if (results.length !== resultIds.length) throw Object.assign(new Error("one or more results were not found"), { status: 404 });
    if (job?.issueState) {
      const pageKeys = new Set(results.map((result) => result.metrics?.issuePage?.pageKey));
      if (job.status !== "completed" || results.length !== job.requestedCount || job.issueState.pages.some(
        ({ pageKey, status }) => status !== "skipped" && (status !== "completed" || !pageKeys.has(pageKey)),
      )) {
        throw Object.assign(new Error("All issue pages must be ready before publishing"), { status: 409 });
      }
    }
    assertIssueOriginalsCanBeFilled(jobId, results);
    const numberedIssue = results.some((result) => result.metrics?.issuePage);
    return await appendTemplateFiles(directory, results.map((result) => {
      const page = result.metrics?.issuePage;
      return {
        stem: templateResultFileName(jobId, result).slice(0, -4),
        bytes: result.fshBytes,
        ...(page && {
          conflictsWith: (name: string) => {
            const occupied = numbersFromIssueFileName(name);
            return !!occupied && occupied.pageFrom <= page.pageTo && page.pageFrom <= occupied.pageTo;
          },
        }),
      };
    }), async (written) => {
      const files = (await readdir(directory)).filter((name) => name.toLowerCase().endsWith(".fsh")).sort();
      if (numberedIssue) {
        files.sort((a, b) => {
          const first = numbersFromIssueFileName(a)?.pageFrom ?? Infinity;
          const second = numbersFromIssueFileName(b)?.pageFrom ?? Infinity;
          return first === second ? 0 : first - second;
        });
      }
      const snapshotFiles = await Promise.all(files.map(async (name) => {
        const { size } = await stat(path.join(directory, name));
        return { key: `${name}:${size}`, name, size };
      }));
      const neededStats: Record<string, number> = { total: 0 };
      for (const name of files) {
        try {
          const grid = parseFsh(path.join(directory, name));
          const slots = slotsForSolver(grid);
          neededStats.total += slots.length;
          for (const slot of slots) neededStats[slot.len] = (neededStats[slot.len] ?? 0) + 1;
        } catch { /* keep snapshot usable when a legacy file is malformed */ }
      }
      const dictionaryFilterId = written.length ? job?.parameters.dictionaryFilterId ?? null : null;
      await prisma.$executeRaw(Prisma.sql`
        WITH selected_filter AS (
          SELECT id, name FROM dictionary_filter_templates
          WHERE id = ${dictionaryFilterId}::integer AND is_deleted = false
          FOR SHARE
        ), assigned_filter AS (
          UPDATE issues AS issue
          SET "filterTemplateId" = selected_filter.id, "updatedAt" = now()
          FROM selected_filter
          WHERE issue.id = ${issueId}
          RETURNING selected_filter.id, selected_filter.name
        )
        INSERT INTO scanword_upload_snapshots AS snapshot (
          "issueId", "fileCount", "errorCount", "neededStats", files, errors, "templateId", "templateName", "createdAt", "updatedAt"
        ) VALUES (
          ${issueId}, ${files.length}, 0, ${JSON.stringify(neededStats)}::jsonb, ${JSON.stringify(snapshotFiles)}::jsonb, '[]'::jsonb,
          (SELECT id FROM assigned_filter), (SELECT name FROM assigned_filter), now(), now()
        )
        ON CONFLICT ("issueId") DO UPDATE SET
          "fileCount" = EXCLUDED."fileCount", "errorCount" = 0, "neededStats" = EXCLUDED."neededStats",
          files = EXCLUDED.files, errors = EXCLUDED.errors, "updatedAt" = now(),
          "templateId" = COALESCE(EXCLUDED."templateId", snapshot."templateId"),
          "templateName" = COALESCE(EXCLUDED."templateName", snapshot."templateName")
      `);
      return { written, fileCount: files.length, neededStats };
    });
  } finally { await prisma.$disconnect(); }
}
