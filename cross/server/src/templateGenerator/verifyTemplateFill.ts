import { createHash } from "node:crypto";
import type { Grid, Slot } from "../types";
import { fillSolverSearchProfile } from "../utils/fillSolverProfile";
import { solveCspNativeAsync } from "../utils/nativeDlx";
import { buildSolverRows } from "./generator";
import { templateCrossingShare } from "./selection";
import type { GeneratedTemplate, GeneratorMode } from "./types";

const DENSE_CROSSING_SHARE = 0.72;
const SHORT_ANSWER_SHARE = 0.24;
const DENSE_PHOTO_CROSSING_SHARE = 0.71;
const DENSE_PHOTO_SHORT_ANSWER_SHARE = 0.28;
const READINESS_START_MS = 750;
const READINESS_START_NODES = 40_000;

type FillCheck =
  | { kind: "verified"; rows: string[] }
  | { kind: "unverified" | "readiness-rejected" };

export async function verifyTemplateFill(
  candidate: GeneratedTemplate,
  grid: Grid,
  slots: Slot[],
  dictionary: Map<number, string[]>,
  allowedWordsBySlot: Map<number, ReadonlySet<string>>,
  options: {
    mode: GeneratorMode | undefined;
    retrying?: boolean;
    seed: number;
    maxMs: number;
    maxNodes: number;
    restarts: number;
    parallelRestarts: number;
    signal: AbortSignal;
  },
): Promise<FillCheck> {
  const { metrics } = candidate;
  const rawRows = buildSolverRows(grid);
  const shared = { allowedWordsBySlot, shuffle: true, lcv: true, uniqueWords: true };
  const crossingShare = templateCrossingShare(metrics) ?? 0;
  const fourLetterAnswers = metrics.lengthDistribution[4] ?? 0;
  const dense = crossingShare >= DENSE_CROSSING_SHARE && fourLetterAnswers >= metrics.slotCount * SHORT_ANSWER_SHARE;
  const denseWithPhoto = allowedWordsBySlot.size > 0 && crossingShare >= DENSE_PHOTO_CROSSING_SHARE
    && fourLetterAnswers >= metrics.slotCount * DENSE_PHOTO_SHORT_ANSWER_SHARE;
  const retryWithSmallPhoto = options.retrying && allowedWordsBySlot.size > 0
    && metrics.pictureBounds.some(({ width, height }) => width === 3 && height === 3);
  if (options.mode === "optimal" && (dense || denseWithPhoto || retryWithSmallPhoto)) {
    // A deferred 3×3 photo layout can have a long stock proof even when its
    // crossing density is low. Check it with the existing editorial starts.
    const seeds = createHash("sha256").update(candidate.fingerprint).digest();
    const deadline = performance.now() + options.maxMs;
    const perStartMs = Math.min(READINESS_START_MS, Math.max(1, Math.floor(options.maxMs / 2)));
    for (const offset of [0, 4]) {
      const maxMs = Math.min(perStartMs, Math.floor(deadline - performance.now()));
      if (options.signal.aborted || maxMs <= 0) break;
      const rows = await solveCspNativeAsync(rawRows, slots, dictionary, {
        ...shared,
        ...fillSolverSearchProfile("csp", true),
        splitComponents: true,
        seed: seeds.readUInt32LE(offset),
        restarts: 1,
        parallelRestarts: 1,
        maxMs,
        maxNodes: Math.min(options.maxNodes, READINESS_START_NODES),
      });
      if (rows) return { kind: "verified", rows };
    }
    return { kind: "readiness-rejected" };
  }

  const rows = await solveCspNativeAsync(candidate.solverRows ?? rawRows, slots, dictionary, {
    ...shared,
    seed: options.seed >>> 0,
    restarts: options.restarts,
    parallelRestarts: options.parallelRestarts,
    splitComponents: false,
    searchPortfolio: true,
    firstSolution: true,
    maxMs: options.maxMs,
    maxNodes: options.maxNodes,
  });
  return rows ? { kind: "verified", rows } : { kind: "unverified" };
}
