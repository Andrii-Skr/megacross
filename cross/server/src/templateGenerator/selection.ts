import { TEMPLATE_ANSWER_LENGTHS } from "./lengths";
import type { TemplateMetrics } from "./types";

type Fillability = { converged: boolean; constrainedShare: number };

export type TemplateSelectionProfile = {
  weights: Readonly<Record<number, number>>;
  priorLengths?: Readonly<Record<number, number>>;
  optimal?: boolean;
};

const MIN_CROSSING_SHARE = 0.63;
const MAX_CROSSING_SHARE = 0.65;
export const ANSWER_LENGTH_CROSSING_TOLERANCE = 0.005;

export function templateCrossingShare(metrics: TemplateMetrics): number | undefined {
  const answerLetters = Object.entries(metrics.lengthDistribution)
    .reduce((total, [length, count]) => total + Number(length) * count, 0);
  // A letter at an intersection participates in two answers.
  const letterCells = answerLetters - metrics.intersections;
  if (metrics.slotCount <= 0 || letterCells <= 0 || metrics.intersections > letterCells) return undefined;
  return metrics.intersections / letterCells;
}

export function hasTargetCrossingShare(metrics: TemplateMetrics): boolean {
  const share = templateCrossingShare(metrics);
  return share !== undefined && share >= MIN_CROSSING_SHARE && share <= MAX_CROSSING_SHARE;
}

export function templateCrossingGap(metrics: TemplateMetrics): number | undefined {
  const share = templateCrossingShare(metrics);
  return share === undefined ? undefined : Math.max(0, MIN_CROSSING_SHARE - share, share - MAX_CROSSING_SHARE);
}

/** Extra optimization can only replace an already fillable candidate when
 * it frees scarce short answers and makes room for more mid-length answers. */
export function improvesAnswerLengths(base: TemplateMetrics, alternative: TemplateMetrics): boolean {
  const difference = (length: number) =>
    (alternative.lengthDistribution[length] ?? 0) - (base.lengthDistribution[length] ?? 0);
  const three = difference(3);
  const four = difference(4);
  if (difference(2) > 0 || three > 0 || four > 0 || three + four === 0
    || difference(6) + difference(7) + difference(8) <= 0) return false;
  const baseGap = templateCrossingGap(base);
  const alternativeGap = templateCrossingGap(alternative);
  return baseGap !== undefined && alternativeGap !== undefined
    && alternativeGap <= baseGap + ANSWER_LENGTH_CROSSING_TOLERANCE;
}

function measureProfile(metrics: TemplateMetrics, profile: TemplateSelectionProfile) {
  const crossingDistance = templateCrossingGap(metrics);
  if (crossingDistance === undefined) return undefined;
  const priorTotal = Object.values(profile.priorLengths ?? {}).reduce((total, count) => total + count, 0);
  let marginalDeviation = 0;
  let marginalTwoLetterExcess = 0;
  let marginalFourLetterExcess = 0;
  for (const length of TEMPLATE_ANSWER_LENGTHS) {
    const count = metrics.lengthDistribution[length] ?? 0;
    const weight = profile.weights[length] ?? 0;
    const priorDifference = (profile.priorLengths?.[length] ?? 0) - priorTotal * weight;
    const projectedDifference = priorDifference + count - metrics.slotCount * weight;
    marginalDeviation += Math.abs(projectedDifference) - Math.abs(priorDifference);
    if (length === 2 || length === 4) {
      const excess = Math.max(0, projectedDifference) - Math.max(0, priorDifference);
      if (length === 2) marginalTwoLetterExcess = excess;
      else marginalFourLetterExcess = excess;
    }
  }
  return { crossingDistance, marginalDeviation, marginalTwoLetterExcess, marginalFourLetterExcess };
}

/** Stop comparison only for a balanced candidate with a completed dictionary precheck. */
export function sufficientTemplateQuality(
  metrics: TemplateMetrics,
  check?: Fillability,
  profile?: TemplateSelectionProfile,
): boolean {
  const sufficient = check?.converged === true && check.constrainedShare <= 0.05
    && Number.isFinite(metrics.qualityScore) && metrics.qualityScore! <= 0.45
    && Number.isFinite(metrics.lengthDeviation) && metrics.lengthDeviation! <= 0.25
    && Number.isFinite(metrics.repetition) && metrics.repetition! <= 0.45
    && Number.isFinite(metrics.bottleneckShare) && metrics.bottleneckShare! <= 0.02
    && metrics.edgeDirectionDeficit === 0;
  if (!sufficient || !profile) return sufficient;
  const fit = measureProfile(metrics, profile);
  return Boolean(fit && fit.crossingDistance === 0
    && fit.marginalTwoLetterExcess <= 0.5 && fit.marginalFourLetterExcess <= 0.5);
}

/** Incomplete propagation is uncertain, never proof that a candidate cannot be filled. */
export function templateSelectionScore(
  metrics: TemplateMetrics,
  check?: Fillability,
  profile?: TemplateSelectionProfile,
): number {
  const score = (metrics.qualityScore ?? Infinity) + (check ? 0.2 * check.constrainedShare + (check.converged ? 0 : 0.15) : 0);
  const fit = profile && measureProfile(metrics, profile);
  if (!fit) return score;
  if (profile.optimal) {
    const lengthAdjustment = (fit.marginalDeviation + 12 * fit.marginalTwoLetterExcess
      + 5 * fit.marginalFourLetterExcess) / metrics.slotCount;
    return 0.4 * score + 7 * fit.crossingDistance + lengthAdjustment;
  }
  // Charge the change in cumulative forecast error per new slot. A grid
  // that corrects an existing imbalance can earn a negative adjustment.
  const lengthAdjustment = (0.5 * fit.marginalDeviation
    + 6 * fit.marginalTwoLetterExcess + 1.5 * fit.marginalFourLetterExcess) / metrics.slotCount;
  return score + 4 * fit.crossingDistance + lengthAdjustment;
}
