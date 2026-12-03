import { randomBytes } from "node:crypto";
import { appendTemplateFiles } from "./appendFiles";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { buildPhotoAreaBoundsBySlotId } from "@megacross/cross-clues";
import { lengthStats } from "@megacross/cross-format";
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
  type TemplateGenerationJobRow,
} from "./repository";
import type { GeneratedTemplate, TemplateGenerationRequest } from "./types";
import { MAX_ANSWER_LENGTH, MIN_ANSWER_LENGTH, TEMPLATE_ANSWER_LENGTHS } from "./lengths";
import { calculateLengthWeights, countDictionaryByLength } from "./weights";
import { isDiverseGeometry } from "./diversity";
import { optimalRefinementBudget, supportsOpenPhotoCrossingRefinement } from "./nativeGenerator";
import { probeTemplateRefinements } from "./refinementProbe";
import { ANSWER_LENGTH_REFILL_MS, ANSWER_LENGTH_REFINEMENT_MS, searchStructure } from "./structureSearch";
import { verifyTemplateFill } from "./verifyTemplateFill";

const TTL_MS = Number(process.env.CROSS_TEMPLATE_JOB_TTL_MS) || 30 * 24 * 60 * 60 * 1000;
const PACKAGE_MAX_MS = Number(process.env.CROSS_TEMPLATE_PACKAGE_MAX_MS) || 2 * 60 * 60 * 1000;
const SOLVER_MAX_MS = Number(process.env.CROSS_TEMPLATE_SOLVER_MAX_MS) || 30_000;
const SOLVER_PROBE_MAX_MS = Math.max(1, Number(process.env.CROSS_TEMPLATE_SOLVER_PROBE_MAX_MS) || 2500);
const REFINEMENT_MAX_MS = 1800;
const SOLVER_MAX_NODES = Number(process.env.CROSS_TEMPLATE_SOLVER_MAX_NODES) || 2_000_000;
const FRESH_BATCHES_BETWEEN_RETRIES = 3;
const MAX_DEFERRED_CANDIDATES = 32;
const SOLVER_PARALLEL = Math.min(2, Math.max(1, Number(process.env.CROSS_TEMPLATE_SOLVER_PARALLEL) || 2));
const listeners = new Map<string, Set<(job: TemplateGenerationJobRow) => void>>();
const running = new Set<string>();
const searches = new Map<string, AbortController>();

function publicJob(job: TemplateGenerationJobRow) {
  return {
    ...job,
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

async function generationDictionaryLoader(request: TemplateGenerationRequest) {
  const lengths = TEMPLATE_ANSWER_LENGTHS;
  const filter = request.dictionaryFilterId ? await loadFilter(request.dictionaryFilterId) : null;
  if (request.dictionaryFilterId && !filter) throw new Error("dictionary filter not found");
  return (isImageable?: true) => filter
    ? loadDictionaryByTemplate(filter, { lengths, isImageable })
    : loadDictionary({ langCode: "ru", lengths, isImageable });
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

async function runJob(jobId: bigint): Promise<void> {
  const key = jobId.toString();
  if (running.has(key)) return;
  running.add(key);
  const controller = new AbortController();
  searches.set(key, controller);
  const prisma = createPrismaClient();
  try {
    const job = await getTemplateJobForRun(prisma, jobId);
    if (!job || job.status === "cancelled") return;
    const deadline = Date.now() + PACKAGE_MAX_MS - job.ageMs;
    if (!(await patchTemplateJob(prisma, jobId, { status: "running", phase: "dictionary", progress: 1, error: null }))) return;
    await emit(prisma, jobId);
    const request = normalizeGenerationRequest({ ...job.parameters, generatorMode: job.parameters.generatorMode ?? "standard" });
    const loadWords = await generationDictionaryLoader(request);
    const dictionary = await loadWords();
    let imageableWordsByLength: Map<number, ReadonlySet<string>> | undefined;
    const dictionaryEntries = [...dictionary];
    const counts = countDictionaryByLength(dictionary);
    const weights = calculateLengthWeights(counts);
    if (Object.values(counts).every((count) => count === 0)) {
      throw new Error(`selected dictionary has no words of length ${MIN_ANSWER_LENGTH}–${MAX_ANSWER_LENGTH}`);
    }
    await patchTemplateJob(prisma, jobId, { phase: "structure", dictionaryCounts: counts, targetDistribution: weights });
    const restoredState = Number(job.rngPosition);
    let rng = new SeededRandom(job.seed, restoredState > 0 ? restoredState : undefined);
    const persistedResults = await getTemplateResultsByIds(prisma, jobId);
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
    await patchTemplateJob(prisma, jobId, { acceptedCount: accepted });
    let attempts = job.attempts;
    const maxAttempts = Math.max(250, request.resultCount * 250);
    let structureRejected = 0;
    let dictionaryRejected = 0;
    let solverChecks = 0;
    let stagnantBatches = 0;
    let freshSinceRetry = 0;
    let fairRetriesActive = false;
    const noPictures = request.pictures.mode === "auto" ? request.pictures.count === 0 : request.pictures.items.length === 0;
    const ordinaryLayout = noPictures && request.cutoutPresetId === "none";
    const refinementMaxMs = request.generatorMode === "optimal" ? optimalRefinementBudget(request) : REFINEMENT_MAX_MS;
    const deferred: Array<{ candidate: GeneratedTemplate; seed: number; remainingMs: number }> = [];
    const stockProbeMs = Math.min(SOLVER_PROBE_MAX_MS, SOLVER_MAX_MS);
    while (accepted < request.resultCount && (attempts < maxAttempts || deferred.length > 0) && Date.now() < deadline) {
      const refreshed = await getTemplateJob(prisma, jobId);
      if (!refreshed || refreshed.status === "cancelled") return;
      const retryDue = deferred.length >= 4 || stagnantBatches >= 3 || attempts >= maxAttempts;
      // Once an ordinary job stalls before its first grid, keep the fair retry order for this run.
      if (ordinaryLayout && accepted === 0 && deferred.length > 0 && retryDue) {
        fairRetriesActive = true;
      }
      const shouldRetry = attempts >= maxAttempts || (fairRetriesActive && deferred.length >= MAX_DEFERRED_CANDIDATES)
        || (retryDue && (!fairRetriesActive || freshSinceRetry >= FRESH_BATCHES_BETWEEN_RETRIES));
      const retry = shouldRetry ? deferred.shift() : undefined;
      let candidate: GeneratedTemplate;
      let solverSeed: number;
      let refinements: GeneratedTemplate[] = [];
      if (retry) {
        if (!isDiverseGeometry(retry.candidate.fingerprint, diversityFingerprints)) continue;
        freshSinceRetry = 0;
        candidate = retry.candidate;
        solverSeed = retry.seed ^ 0x9e3779b9;
      } else {
        attempts += 1;
        freshSinceRetry += 1;
        await patchTemplateJob(prisma, jobId, { phase: "structure", attempts });
        await emit(prisma, jobId);
        const structure = await searchStructure({
          request, rngPosition: rng.position, fingerprints: [...fingerprints], diversityFingerprints: [...diversityFingerprints],
          weights, priorLengths: { ...priorLengths }, dictionaryCounts: counts, dictionary: dictionaryEntries,
          stagnantBatches, maxMs: deadline - Date.now(),
          refinement: { maxMs: refinementMaxMs, reserveMs: stockProbeMs },
        }, controller.signal);
        rng = new SeededRandom(job.seed, structure.rngPosition);
        dictionaryRejected += structure.diagnostics?.dictionaryRejected ?? 0;
        if (!structure.candidate) {
          structureRejected += 1;
          stagnantBatches += 1;
          if (attempts % 10 === 0) {
            await patchTemplateJob(prisma, jobId, { attempts, rngPosition: BigInt(rng.position), progress: Math.min(95, Math.max(2, Math.floor((accepted / request.resultCount) * 100))), phase: "structure" });
            await emit(prisma, jobId);
          }
          continue;
        }
        candidate = structure.candidate;
        refinements = structure.refinements ?? [];
        for (const option of [candidate, ...refinements]) {
          option.metrics.geometrySearchMs = structure.diagnostics?.geometryMs;
          option.metrics.dictionaryPrecheckMs = structure.diagnostics?.precheckMs;
        }
        solverSeed = rng.position;
      }
      await patchTemplateJob(prisma, jobId, { phase: "solver", attempts, rngPosition: BigInt(rng.position) });
      await emit(prisma, jobId);
      fingerprints.add(candidate.fingerprint);
      type ProbeOutcome = { status: "stop" } | { status: "cancelled" }
        | { status: "solved"; candidate: GeneratedTemplate; rows: string[] };
      const probe = async (option: GeneratedTemplate, maxMs: number, probeDeadline: number, speculative: boolean, restarts = speculative ? 1 : 2): Promise<ProbeOutcome | undefined> => {
        if (controller.signal.aborted || Date.now() >= deadline) return { status: "stop" };
        if (speculative && (fingerprints.has(option.fingerprint)
          || !isDiverseGeometry(option.fingerprint, diversityFingerprints))) return undefined;
        fingerprints.add(option.fingerprint);
        // Filling reads a serialized FSH, where clue cells have their on-disk codes.
        const fillGrid = parseFshBytes(option.fsh);
        const slots = slotsForSolver(fillGrid);
        const photos = buildPhotoAreaBoundsBySlotId(fillGrid, slots, fillGrid.data, new Map());
        const allowedWordsBySlot = new Map<number, ReadonlySet<string>>();
        if (photos.size) {
          imageableWordsByLength ??= new Map([...await loadWords(true)].map(([length, words]) => [length, new Set(words)]));
          for (const slot of slots) {
            if (photos.has(slot.id)) allowedWordsBySlot.set(slot.id, imageableWordsByLength.get(slot.len) ?? new Set());
          }
          if ([...allowedWordsBySlot.values()].some((words) => words.size === 0)) {
            dictionaryRejected += 1;
            return undefined;
          }
        }
        if (controller.signal.aborted || Date.now() >= deadline) return { status: "stop" };
        const remaining = probeDeadline - Date.now();
        if (remaining <= 0) return undefined;
        const fillBudget = Math.max(1, Math.min(maxMs, remaining));
        solverChecks += 1;
        const fillStarted = performance.now();
        const verification = await verifyTemplateFill(option, fillGrid, slots, dictionary, allowedWordsBySlot, {
          mode: request.generatorMode,
          seed: solverSeed,
          restarts,
          parallelRestarts: restarts > 1 ? SOLVER_PARALLEL : 1,
          maxMs: fillBudget,
          maxNodes: SOLVER_MAX_NODES,
          signal: controller.signal,
        });
        option.metrics.fillVerificationMs = (option.metrics.fillVerificationMs ?? 0) + performance.now() - fillStarted;
        option.metrics.fillVerificationAttempts = (option.metrics.fillVerificationAttempts ?? 0) + 1;
        const afterSolver = await getTemplateJob(prisma, jobId);
        if (!afterSolver || afterSolver.status === "cancelled") return { status: "cancelled" };
        if (verification.kind !== "verified") {
          if (verification.kind === "unverified" && !speculative && !retry && fillBudget < SOLVER_MAX_MS) {
            deferred.push({ candidate: option, seed: solverSeed, remainingMs: Math.max(1, SOLVER_MAX_MS - fillBudget) });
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
      const initialOutcome = await probeTemplateRefinements(
        candidate, refinements, deadline, retry?.remainingMs ?? stockProbeMs, probe,
      );
      if (initialOutcome?.status === "cancelled") return;
      if (initialOutcome?.status === "stop") break;
      if (!initialOutcome) {
        stagnantBatches += 1;
        continue;
      }
      let outcome = initialOutcome;
      if (request.generatorMode === "optimal" && outcome.candidate.metrics.generationEngine === "rust") {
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
      candidate = outcome.candidate;
      const solved = outcome.rows;
      stagnantBatches = 0;
      candidate.metrics.dictionaryVerified = true;
      candidate.solved = solved;
      const persistedGrid = { ...candidate.grid, witness: solved };
      const inserted = await insertTemplateResult(prisma, jobId, nextOrdinal, candidate.fsh, persistedGrid, candidate.metrics, candidate.fingerprint);
      if (!inserted) {
        const current = await getTemplateJob(prisma, jobId);
        if (!current || current.status !== "running") return;
        throw new Error("template result conflicts with a previously persisted result");
      }
      addLengthDistribution(priorLengths, candidate.metrics.lengthDistribution);
      diversityFingerprints.push(candidate.fingerprint);
      accepted += 1;
      nextOrdinal += 1;
      fingerprints.add(candidate.fingerprint);
      await patchTemplateJob(prisma, jobId, {
        acceptedCount: accepted,
        attempts,
        rngPosition: BigInt(rng.position),
        progress: Math.min(99, Math.floor((accepted / request.resultCount) * 100)),
        phase: "solver",
      });
      await emit(prisma, jobId);
    }
    const status = accepted >= request.resultCount ? "completed" : accepted > 0 ? "partial" : "failed";
    await patchTemplateJob(prisma, jobId, {
      status,
      phase: status,
      progress: 100,
      acceptedCount: accepted,
      attempts,
      rngPosition: BigInt(rng.position),
      error: status === "failed" ? `generation budget exhausted: ${structureRejected} structural batches rejected, ${dictionaryRejected} inconsistent dictionary candidates, ${solverChecks} fill checks` : status === "partial" ? `generation budget exhausted; ${accepted} results preserved after ${solverChecks} fill checks` : null,
    });
    await emit(prisma, jobId);
  } catch (error) {
    await patchTemplateJob(prisma, jobId, { status: "failed", phase: "failed", progress: 100, error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
    await emit(prisma, jobId).catch(() => undefined);
  } finally {
    controller.abort();
    searches.delete(key);
    running.delete(key);
    await prisma.$disconnect();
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

export async function readTemplateGenerationJob(jobId: bigint) {
  const prisma = createPrismaClient();
  try { const job = await getTemplateJob(prisma, jobId); return job ? publicJob(job) : null; }
  finally { await prisma.$disconnect(); }
}

export async function readLatestTemplateGenerationJob(userId: number) {
  const prisma = createPrismaClient();
  try { const job = await getLatestTemplateJobForUser(prisma, userId); return job ? publicJob(job) : null; }
  finally { await prisma.$disconnect(); }
}

export async function cancelTemplateGeneration(jobId: bigint): Promise<boolean> {
  const prisma = createPrismaClient();
  try {
    const job = await getTemplateJob(prisma, jobId);
    if (!job) return false;
    if (["completed", "partial", "failed", "cancelled"].includes(job.status)) return true;
    await patchTemplateJob(prisma, jobId, { status: "cancelled", phase: "cancelled", progress: 100 });
    searches.get(jobId.toString())?.abort();
    await emit(prisma, jobId);
    return true;
  } finally { await prisma.$disconnect(); }
}

export async function readTemplateResults(jobId: bigint, page: number, pageSize: number) {
  const prisma = createPrismaClient();
  try {
    const result = await listTemplateResults(prisma, jobId, Math.max(1, page), Math.min(50, Math.max(1, pageSize)));
    return { ...result, items: result.items.map((item) => ({ ...item, id: item.id.toString(), jobId: item.jobId.toString(), createdAt: item.createdAt.toISOString() })) };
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

export function subscribeTemplateGeneration(jobId: bigint, listener: (job: ReturnType<typeof publicJob>) => void): () => void {
  const key = jobId.toString();
  const set = listeners.get(key) ?? new Set();
  const adapter = (job: TemplateGenerationJobRow) => listener(publicJob(job));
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
    const results = await getTemplateResultsByIds(prisma, jobId, resultIds);
    if (results.length !== resultIds.length) throw Object.assign(new Error("one or more results were not found"), { status: 404 });
    return await appendTemplateFiles(directory, results.map((result) => ({
      stem: `generated_${jobId.toString()}_${result.ordinal}`,
      bytes: result.fshBytes,
    })), async (written) => {
      const files = (await readdir(directory)).filter((name) => name.toLowerCase().endsWith(".fsh")).sort();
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
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO scanword_upload_snapshots ("issueId", "fileCount", "errorCount", "neededStats", files, errors, "createdAt", "updatedAt")
        VALUES (${issueId}, ${files.length}, 0, ${JSON.stringify(neededStats)}::jsonb, ${JSON.stringify(snapshotFiles)}::jsonb, '[]'::jsonb, now(), now())
        ON CONFLICT ("issueId") DO UPDATE SET "fileCount" = EXCLUDED."fileCount", "errorCount" = 0, "neededStats" = EXCLUDED."neededStats", files = EXCLUDED.files, errors = EXCLUDED.errors, "updatedAt" = now()
      `);
      return { written, fileCount: files.length, neededStats };
    });
  } finally { await prisma.$disconnect(); }
}
