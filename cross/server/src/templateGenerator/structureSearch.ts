import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { createGenerationControl, cancelGeneration, releaseGenerationControl } from "./nativeGenerator";
import type { GeneratedTemplate, TemplateGenerationRequest } from "./types";

type SearchInput = {
  request: TemplateGenerationRequest;
  rngPosition: number;
  transposeSourceCutout?: boolean;
  fingerprints: string[];
  diversityFingerprints?: string[];
  weights: Record<number, number>;
  priorLengths?: Readonly<Record<number, number>>;
  dictionaryCounts: Record<number, number>;
  maxMs?: number;
  dictionary?: Array<[number, string[]]>;
  stagnantBatches?: number;
  regionalRepair?: boolean;
  engine?: "rust" | "typescript";
  compareAllCandidates?: boolean;
  refinement?: { maxMs: number; reserveMs: number };
  lengthRefinementBase?: GeneratedTemplate;
  crossingRefinementBase?: GeneratedTemplate;
};
export type SearchResult = { candidate: GeneratedTemplate | null; rngPosition: number; diagnostics?: Record<string, number>; refinements?: GeneratedTemplate[] };
export const ANSWER_LENGTH_REFINEMENT_MS = 2200;
export const ANSWER_LENGTH_REFILL_MS = 2500;
const workers = new WeakMap<AbortSignal, Worker>();
const sentDictionaries = new WeakMap<Worker, SearchInput["dictionary"]>();

// Bootstrap TypeScript explicitly: Node workers do not inherit tsx's registered loader.
const bootstrap = `
const { parentPort, workerData } = require('node:worker_threads');
const { tsImport } = require(workerData.loader);
(async () => {
  const { generateStructuralCandidate, SeededRandom } = await tsImport(workerData.moduleUrl, workerData.moduleUrl);
  const { generateClassicCandidate } = await tsImport(workerData.classicUrl, workerData.classicUrl);
  const { generateNativeCandidate, refineNativeCandidates, supportsNativeRefinement, refineOptimalTemplates, requiresTargetCrossingShare, refineToTargetCrossingShare, refineTemplateAnswerLengths, refineOpenPhotoCrossings } = await tsImport(workerData.nativeUrl, workerData.nativeUrl);
  const { analyzeFillability } = await tsImport(workerData.fillabilityUrl, workerData.fillabilityUrl);
  const { hasTargetCrossingShare, sufficientTemplateQuality, templateSelectionScore } = await tsImport(workerData.selectionUrl, workerData.selectionUrl);
  let dictionary;
  const rejected = new Set();
  parentPort.on('message', input => {
  let rng = new SeededRandom(input.request.seed, input.rngPosition);
  const started = Date.now();
  const diagnostics = {};
  if (input.dictionary) dictionary = new Map(input.dictionary);
  const known = new Set([...input.fingerprints, ...rejected]);
  const optimal = input.request.generatorMode !== 'standard' && Boolean(input.refinement);
  const strictCrossings = optimal && input.engine === 'rust' && dictionary && requiresTargetCrossingShare(input.request);
  const stockProfile = { weights: input.weights, priorLengths: input.priorLengths };
  const profile = { ...stockProfile, optimal: optimal && !strictCrossings };
  const precheck = option => {
    const started = performance.now();
    const check = dictionary ? analyzeFillability(option.grid, dictionary) : { feasible: true, constrainedShare: 0, converged: false };
    diagnostics.precheckMs = (diagnostics.precheckMs || 0) + performance.now() - started;
    diagnostics.precheckOperations = (diagnostics.precheckOperations || 0) + (check.operations || 0);
    if (!check.converged) diagnostics.precheckIncomplete = (diagnostics.precheckIncomplete || 0) + 1;
    option.metrics.fillabilityConverged = check.converged;
    option.metrics.constrainedShare = check.constrainedShare;
    if (check.fixedRows) option.solverRows = check.fixedRows;
    return check;
  };
  if (input.request.puzzleType === 'crossword') {
    let candidate = null;
    for (let attempt = 0; attempt < 32; attempt++) {
      const option = generateClassicCandidate(input.request, rng, known,
        input.diversityFingerprints ?? input.fingerprints, input.dictionaryCounts);
      if (!option) continue;
      if (precheck(option).feasible) { candidate = option; break; }
      known.add(option.fingerprint);
      rejected.add(option.fingerprint);
      diagnostics.dictionaryRejected = (diagnostics.dictionaryRejected || 0) + 1;
    }
    diagnostics.structureMs = Date.now() - started;
    parentPort.postMessage({ candidate, rngPosition: rng.position, diagnostics });
    return;
  }
  const refinementBase = input.crossingRefinementBase ?? input.lengthRefinementBase;
  if (refinementBase) {
    let candidate = null;
    if (input.engine === 'rust' && dictionary && input.request.generatorMode === 'optimal') {
      try {
        const geometryStarted = performance.now();
        const refine = input.crossingRefinementBase ? refineOpenPhotoCrossings : refineTemplateAnswerLengths;
        candidate = refine(refinementBase, {
          request: input.request, rngPosition: rng.position, fingerprints: [...known],
          transposeSourceCutout: input.transposeSourceCutout,
          diversityFingerprints: input.diversityFingerprints ?? input.fingerprints,
          weights: input.weights, dictionaryCounts: input.dictionaryCounts,
        }, input.nativeControlId, Math.max(0, (input.maxMs ?? 0) - (Date.now() - started) - 50), input.priorLengths);
        diagnostics.geometryMs = performance.now() - geometryStarted;
        if (candidate && !precheck(candidate).feasible) candidate = null;
      } catch {
        candidate = null;
      }
    }
    parentPort.postMessage({ candidate, rngPosition: rng.position, diagnostics });
    return;
  }
  let candidate = null;
  let selectionScore = Infinity;
  let stockCandidate = null;
  let stockScore = Infinity;
  for (let batch = 0; batch < 3; batch++) {
    let next;
    let stopped = false;
    const geometryStarted = performance.now();
    diagnostics.searchCalls = (diagnostics.searchCalls || 0) + 1;
    if (input.engine === 'rust') {
      const native = generateNativeCandidate({ request: input.request, rngPosition: rng.position,
        transposeSourceCutout: input.transposeSourceCutout,
        fingerprints: [...known], diversityFingerprints: input.diversityFingerprints ?? input.fingerprints,
        weights: input.weights, dictionaryCounts: input.dictionaryCounts, attemptBudget: 6,
        adaptiveSearch: (input.stagnantBatches || 0) >= 4 && batch === 2, regionalRepair: input.regionalRepair,
        maxMs: input.maxMs == null ? undefined : Math.max(0, input.maxMs - (Date.now() - started)) }, input.nativeControlId);
      rng = new SeededRandom(input.request.seed, native.rngPosition);
      for (const [key, value] of Object.entries(native.diagnostics)) {
        diagnostics[key] = key.startsWith('last') ? value : (diagnostics[key] || 0) + value;
      }
      next = native.candidate;
      stopped = native.stopped;
    } else {
      next = generateStructuralCandidate(input.request, rng, known, 6, input.weights,
        { diversityFingerprints: input.diversityFingerprints ?? input.fingerprints, dictionaryCounts: input.dictionaryCounts, diagnostics,
          adaptiveSearch: (input.stagnantBatches || 0) >= 4 && batch === 2, regionalRepair: input.regionalRepair });
      if (next) next.metrics.generationEngine = 'typescript';
    }
    diagnostics.geometryMs = (diagnostics.geometryMs || 0) + performance.now() - geometryStarted;
    if (!next) { if (stopped) break; continue; }
    known.add(next.fingerprint);
    const check = precheck(next);
    if (!check.feasible) { rejected.add(next.fingerprint); diagnostics.dictionaryRejected = (diagnostics.dictionaryRejected || 0) + 1; continue; }
    if (!candidate) diagnostics.firstQualityScore = next.metrics.qualityScore;
    diagnostics.shortlisted = (diagnostics.shortlisted || 0) + 1;
    const score = templateSelectionScore(next.metrics, dictionary ? check : undefined, profile);
    const inBand = strictCrossings && hasTargetCrossingShare(next.metrics);
    const bestInBand = strictCrossings && candidate && hasTargetCrossingShare(candidate.metrics);
    if (!candidate || (inBand !== bestInBand ? inBand : score < selectionScore)) {
      candidate = next;
      selectionScore = score;
    }
    if (profile.optimal) {
      const fallbackScore = templateSelectionScore(next.metrics, dictionary ? check : undefined, stockProfile);
      if (fallbackScore < stockScore) {
        stockCandidate = next;
        stockScore = fallbackScore;
      }
    }
    if (!strictCrossings || hasTargetCrossingShare(candidate.metrics)) {
      parentPort.postMessage({ checkpoint: true, candidate: stockCandidate ?? candidate, rngPosition: rng.position, diagnostics });
    }
    if (!input.compareAllCandidates && sufficientTemplateQuality(candidate.metrics, dictionary ? { converged: candidate.metrics.fillabilityConverged === true, constrainedShare: candidate.metrics.constrainedShare ?? 1 } : undefined, profile)) {
      diagnostics.qualityEarlyStops = (diagnostics.qualityEarlyStops || 0) + 1;
      break;
    }
    if (stopped) break;
  }
  let refinements;
  if (strictCrossings && candidate && !hasTargetCrossingShare(candidate.metrics)) {
    rejected.add(candidate.fingerprint);
    const remaining = input.maxMs == null ? Infinity : input.maxMs - (Date.now() - started);
    const budget = Math.min(input.refinement.maxMs, remaining - input.refinement.reserveMs);
    const refinementStarted = performance.now();
    candidate = budget >= 10 ? refineToTargetCrossingShare(candidate, {
      request: input.request, rngPosition: rng.position, fingerprints: [...known],
      transposeSourceCutout: input.transposeSourceCutout,
      diversityFingerprints: input.diversityFingerprints ?? input.fingerprints,
      weights: input.weights, dictionaryCounts: input.dictionaryCounts,
    }, input.nativeControlId, budget) : null;
    diagnostics.refinementMs = performance.now() - refinementStarted;
    diagnostics.geometryMs = (diagnostics.geometryMs || 0) + diagnostics.refinementMs;
    if (candidate) {
      const check = precheck(candidate);
      if (!check.feasible) {
        rejected.add(candidate.fingerprint);
        diagnostics.dictionaryRejected = (diagnostics.dictionaryRejected || 0) + 1;
        candidate = null;
      } else {
        known.add(candidate.fingerprint);
      }
    }
  }
  if (candidate && dictionary && input.engine === 'rust' && input.refinement
    && (optimal ? !sufficientTemplateQuality(candidate.metrics, {
      converged: candidate.metrics.fillabilityConverged === true,
      constrainedShare: candidate.metrics.constrainedShare ?? 1,
    }, profile) : supportsNativeRefinement(input.request))) {
    const remaining = input.maxMs == null ? Infinity : input.maxMs - (Date.now() - started);
    const scoreProfile = strictCrossings ? { ...profile, optimal: true } : profile;
    if (strictCrossings) selectionScore = templateSelectionScore(candidate.metrics, {
      converged: candidate.metrics.fillabilityConverged === true,
      constrainedShare: candidate.metrics.constrainedShare ?? 1,
    }, scoreProfile);
    const budget = Math.min(strictCrossings ? 1800 : input.refinement.maxMs, remaining - input.refinement.reserveMs);
    if (budget >= 10) {
      const refinementStarted = performance.now();
      let geometryMs;
      try {
        const refinementInput = {
          request: input.request, rngPosition: rng.position, fingerprints: [...known],
          transposeSourceCutout: input.transposeSourceCutout,
          diversityFingerprints: input.diversityFingerprints ?? input.fingerprints, weights: input.weights,
          dictionaryCounts: input.dictionaryCounts, maxMs: budget,
        };
        const refined = optimal
          ? refineOptimalTemplates(candidate, refinementInput, input.nativeControlId, budget, input.priorLengths)
          : refineNativeCandidates(candidate, refinementInput, input.nativeControlId, budget);
        geometryMs = performance.now() - refinementStarted;
        const precheckStarted = performance.now();
        const ranked = [];
        for (const variant of refined) {
          const check = precheck(variant);
          if (!check.feasible) continue;
          const inBand = hasTargetCrossingShare(variant.metrics);
          if (strictCrossings && !inBand) continue;
          const score = templateSelectionScore(variant.metrics, check, scoreProfile);
          if (score < selectionScore || !optimal && inBand) ranked.push({ variant, inBand, score });
        }
        diagnostics.refinementPrecheckMs = performance.now() - precheckStarted;
        refinements = ranked.toSorted((a, b) => (optimal ? 0 : Number(b.inBand) - Number(a.inBand)) || a.score - b.score)
          .slice(0, 2).map(entry => entry.variant);
        diagnostics.refinementCandidates = refinements.length;
      } catch {
        diagnostics.refinementFallbacks = (diagnostics.refinementFallbacks || 0) + 1;
      }
      geometryMs ??= performance.now() - refinementStarted;
      diagnostics.refinementMs = (diagnostics.refinementMs || 0) + geometryMs;
      diagnostics.geometryMs = (diagnostics.geometryMs || 0) + geometryMs;
    }
  }
  // Use the ordinary solver window for the standard choice if the short
  // checks for better-balanced geometries do not find a complete solution.
  if (candidate && stockCandidate && candidate !== stockCandidate) {
    refinements = [...(refinements ?? []), candidate].slice(0, 2);
    candidate = stockCandidate;
  }
  diagnostics.structureMs = Date.now() - started;
  parentPort.postMessage({ candidate, rngPosition: rng.position, diagnostics, ...(refinements?.length ? { refinements } : {}) });
  });
  parentPort.postMessage({ ready: true });
})().catch(error => { throw error; });
`;

export function searchStructure(input: SearchInput, signal: AbortSignal): Promise<SearchResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error("generation cancelled")); return; }
    const engine = input.engine ?? process.env.CROSS_TEMPLATE_ENGINE ?? "rust";
    if (engine !== "rust" && engine !== "typescript") { reject(new Error("CROSS_TEMPLATE_ENGINE must be rust or typescript")); return; }
    const nativeControlId = engine === "rust" && input.request.puzzleType !== "crossword" ? createGenerationControl() : undefined;
    const submitted = { ...input, compareAllCandidates: input.compareAllCandidates ?? (process.env.CROSS_TEMPLATE_COMPARE_ALL_CANDIDATES === "1"), engine, nativeControlId };
    let worker = workers.get(signal);
    const existing = Boolean(worker);
    if (!worker) {
      try {
      worker = new Worker(bootstrap, {
        eval: true,
        workerData: { loader: createRequire(import.meta.url).resolve("tsx/esm/api"), moduleUrl: new URL("./generator.ts", import.meta.url).href, classicUrl: new URL("./classicGenerator.ts", import.meta.url).href, fillabilityUrl: new URL("./fillability.ts", import.meta.url).href, nativeUrl: new URL("./nativeGenerator.ts", import.meta.url).href, selectionUrl: new URL("./selection.ts", import.meta.url).href },
      });
      } catch (error) {
        if (nativeControlId != null) releaseGenerationControl(nativeControlId);
        reject(error);
        return;
      }
      workers.set(signal, worker);
      const current = worker;
      signal.addEventListener("abort", () => { workers.delete(signal); void current.terminate(); }, { once: true });
    }
    const current = worker;
    current.ref();
    let settled = false;
    let checkpoint: SearchResult | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, result?: SearchResult) => {
      if (settled) return;
      settled = true;
      if (nativeControlId != null) { cancelGeneration(nativeControlId); releaseGenerationControl(nativeControlId); }
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      current.removeListener("message", onMessage);
      current.removeListener("error", onError);
      current.removeListener("exit", onExit);
      if (error || timeoutExpired) { workers.delete(signal); void current.terminate(); }
      else current.unref();
      if (error) reject(error);
      else resolve(result!);
    };
    const abort = () => finish(new Error("generation cancelled"));
    let timeoutExpired = false;
    const onMessage = (result: SearchResult & { ready?: boolean; checkpoint?: boolean }) => {
      if (result.ready) postInput();
      else if (result.checkpoint) checkpoint = result;
      else finish(undefined, result);
    };
    const onError = (error: Error) => finish(error);
    const onExit = (code: number) => { workers.delete(signal); if (!settled) finish(new Error(`structure worker exited before returning a result (${code})`)); };
    const postInput = () => {
      try {
        const dictionary = sentDictionaries.get(current) === submitted.dictionary ? undefined : submitted.dictionary;
        current.postMessage({ ...submitted, dictionary });
        sentDictionaries.set(current, submitted.dictionary);
      }
      catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    signal.addEventListener("abort", abort, { once: true });
    if (input.maxMs != null) timeout = setTimeout(() => { timeoutExpired = true; finish(undefined, checkpoint ?? { candidate: null, rngPosition: input.rngPosition }); }, Math.max(1, input.maxMs));
    current.on("message", onMessage);
    current.once("error", onError);
    current.once("exit", onExit);
    if (existing) postInput();
  });
}
