import { describe, expect, it } from "vitest";
import {
  improvesAnswerLengths,
  sufficientTemplateQuality,
  templateSelectionScore,
} from "../../../cross/server/src/templateGenerator/selection";
import type { TemplateMetrics } from "../../../cross/server/src/templateGenerator/types";

const metrics: TemplateMetrics = {
  slotCount: 160,
  intersections: 360,
  averageIntersections: 4.5,
  lengthDistribution: {},
  pictureBounds: [],
  cutoutOrientation: "none",
  dictionaryVerified: false,
  qualityScore: 0.45,
  lengthDeviation: 0.2,
  repetition: 0.3,
  bottleneckShare: 0.01,
  edgeDirectionDeficit: 0,
};
const completed = { converged: true, constrainedShare: 0 };

function geometry(lengthDistribution: TemplateMetrics["lengthDistribution"], intersections: number): TemplateMetrics {
  return {
    ...metrics,
    lengthDistribution,
    intersections,
    slotCount: Object.values(lengthDistribution).reduce((total, count) => total + count, 0),
  };
}

describe("template candidate selection", () => {
  it("stops for a sufficiently balanced candidate only after completed propagation", () => {
    expect(sufficientTemplateQuality(metrics, completed)).toBe(true);
    expect(sufficientTemplateQuality(metrics)).toBe(false);
    expect(sufficientTemplateQuality(metrics, { ...completed, converged: false })).toBe(false);
    expect(sufficientTemplateQuality(metrics, { ...completed, constrainedShare: 0.1 })).toBe(false);
  });
  it.each([
    { qualityScore: 0.6 },
    { lengthDeviation: 0.3 },
    { repetition: 0.5 },
    { bottleneckShare: 0.1 },
    { edgeDirectionDeficit: 1 },
    { qualityScore: undefined },
    { qualityScore: NaN },
    { lengthDeviation: undefined },
  ])("continues comparison when quality is insufficient: %j", (override) => {
    expect(sufficientTemplateQuality({ ...metrics, ...override }, completed)).toBe(false);
  });
  it("uses propagation uncertainty and narrow domains when ranking comparable geometries", () => {
    const reliable = templateSelectionScore(metrics, completed);
    expect(templateSelectionScore(metrics, { ...completed, converged: false })).toBeGreaterThan(reliable);
    expect(templateSelectionScore(metrics, { ...completed, constrainedShare: 0.2 })).toBeGreaterThan(reliable);
  });

  it("prefers 63–65% of distinct letter cells and preserves the unprofiled score", () => {
    const profile = { weights: { 4: 1 } };
    const inBand = geometry({ 4: 41 }, 64); // 164 answer letters across 100 cells.
    const below = { ...inBand, intersections: 63 };
    const above = { ...inBand, intersections: 65 };
    const score = templateSelectionScore(inBand, completed, profile);
    expect(templateSelectionScore(below, completed, profile)).toBeGreaterThan(score);
    expect(templateSelectionScore(above, completed, profile)).toBeGreaterThan(score);
    expect(templateSelectionScore(above, completed)).toBe(templateSelectionScore(inBand, completed));
    expect(sufficientTemplateQuality(inBand, completed, profile)).toBe(true);
    expect(sufficientTemplateQuality(above, completed, profile)).toBe(false);
    expect(sufficientTemplateQuality({ ...inBand, qualityScore: 0.46 }, completed, profile)).toBe(false);
  });

  it("ranks comparable length substitutions lower when they add an excess of two or four", () => {
    const profile = { weights: { 5: 0.5, 6: 0.5 } };
    const otherLengths = geometry({ 3: 1, 5: 19, 6: 19, 8: 1 }, 86);
    const twoLetters = geometry({ 2: 1, 5: 19, 6: 19, 9: 1 }, 86);
    const fourLetters = geometry({ 4: 1, 5: 19, 6: 19, 7: 1 }, 86);
    expect(templateSelectionScore(twoLetters, completed, profile)).toBeGreaterThan(
      templateSelectionScore(fourLetters, completed, profile),
    );
    expect(templateSelectionScore(fourLetters, completed, profile)).toBeGreaterThan(
      templateSelectionScore(otherLengths, completed, profile),
    );
    expect(sufficientTemplateQuality(otherLengths, completed, profile)).toBe(true);
    expect(sufficientTemplateQuality(twoLetters, completed, profile)).toBe(false);
    expect(sufficientTemplateQuality(fourLetters, completed, profile)).toBe(false);
  });

  it("keeps the signal from accumulated lengths when ranking late package members", () => {
    const weights = { 4: 0.25, 5: 0.25, 6: 0.25, 7: 0.25 };
    const middle = geometry({ 5: 10, 6: 10 }, 43);
    const outside = geometry({ 4: 10, 7: 10 }, 43);
    const undersupplied = { weights, priorLengths: { 4: 50, 5: 950, 6: 950, 7: 50 } };
    expect(
      templateSelectionScore(middle, completed, undersupplied) -
        templateSelectionScore(outside, completed, undersupplied),
    ).toBeGreaterThan(0.9);
    const oversupplied = { weights, priorLengths: { 4: 950, 5: 50, 6: 50, 7: 950 } };
    expect(
      templateSelectionScore(outside, completed, oversupplied) -
        templateSelectionScore(middle, completed, oversupplied),
    ).toBeGreaterThan(0.9);
  });

  it("gives the Optimal mode a stronger preference for reducing excess four-letter answers", () => {
    const weights = { 4: 0.25, 5: 0.25, 6: 0.25, 7: 0.25 };
    const priorLengths = { 4: 550, 5: 150, 6: 150, 7: 150 };
    const forecast = { weights, priorLengths };
    const moreFours = geometry({ 4: 16, 5: 6, 6: 6, 7: 12 }, 83);
    const fewerFours = geometry({ 4: 8, 5: 6, 6: 30, 7: 0 }, 94);
    const preference = (profile: typeof forecast & { optimal?: boolean }) =>
      templateSelectionScore(moreFours, completed, profile) - templateSelectionScore(fewerFours, completed, profile);
    expect(preference({ ...forecast, optimal: true })).toBeGreaterThan(preference(forecast));
  });

  it("can replace a solved candidate only when short demand shrinks and lengths six through eight grow", () => {
    const short = geometry({ 3: 6, 4: 4, 5: 10, 6: 8, 7: 8, 8: 6, 9: 8 }, 120);
    const balanced = geometry({ 3: 2, 4: 1, 5: 10, 6: 19, 7: 11, 8: 6, 9: 1 }, 120);
    expect(improvesAnswerLengths(short, balanced)).toBe(true);
    expect(improvesAnswerLengths(short, short)).toBe(false);
    expect(improvesAnswerLengths(short, geometry({ 3: 1, 4: 5, 6: 18, 7: 18, 9: 8 }, 125))).toBe(false);
    expect(improvesAnswerLengths(short, { ...balanced, intersections: 143 })).toBe(false);
  });
});
