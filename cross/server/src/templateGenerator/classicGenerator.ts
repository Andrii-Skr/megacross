import { buildFsh, markerFor } from "@megacross/cross-format";
import type { Grid } from "../types";
import { geometryFingerprint, isDiverseGeometry } from "./diversity";
import { type SeededRandom, verifyTemplateInvariants } from "./generator";
import { MAX_ANSWER_LENGTH } from "./lengths";
import type { GeneratedTemplate, TemplateGenerationRequest } from "./types";
import { templateSupplyDeficit } from "./weights";

function chooseLanes(length: number, random: SeededRandom): number[] {
  const lanes: number[] = [];
  for (let position = random.int(2); position < length; position += random.next() < 0.8 ? 2 : 3) {
    lanes.push(position);
  }
  return lanes;
}

function laneSegments(length: number, crossings: readonly number[], dictionaryCounts: Readonly<Record<number, number>>): number[][] {
  const crossingPositions = new Set(crossings);
  const choices = Array.from({ length: length + 1 }, (): number[] => []);
  for (let start = length - 1; start >= 0; start -= 1) {
    let crossingCount = 0;
    for (let end = start + 1; end <= Math.min(length, start + MAX_ANSWER_LENGTH); end += 1) {
      if (crossingPositions.has(end - 1)) crossingCount += 1;
      // A blocker goes in the gap between crossing lanes. Every segment
      // retains at least two crossings and a length the dictionary can fill.
      if (end - start < 3 || crossingCount < 2 || !dictionaryCounts[end - start]) continue;
      if (end === length || (!crossingPositions.has(end) && choices[end + 1]?.length)) {
        choices[start].push(end);
      }
    }
  }
  return choices;
}

function addLaneBlocks(choices: number[][], random: SeededRandom, mark: (at: number) => void): void {
  const length = choices.length - 1;
  for (let start = 0; start < length;) {
    const endpoints = choices[start];
    const shorter = endpoints.filter(end => end - start <= 9);
    const end = random.pick(shorter.length && random.next() < 0.85 ? shorter : endpoints);
    if (end === length) return;
    mark(end);
    start = end + 1;
  }
}

export function generateClassicCandidate(
  request: TemplateGenerationRequest,
  random: SeededRandom,
  fingerprints: ReadonlySet<string>,
  diversityFingerprints: readonly string[],
  dictionaryCounts: Readonly<Record<number, number>>,
): GeneratedTemplate | null {
  const { rows, cols } = request;
  const horizontal = new Set(chooseLanes(rows, random));
  const vertical = new Set(chooseLanes(cols, random));
  const acrossSegments = laneSegments(cols, [...vertical], dictionaryCounts);
  const downSegments = laneSegments(rows, [...horizontal], dictionaryCounts);
  if (!acrossSegments[0].length || !downSegments[0].length) return null;

  const cells = Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) =>
    horizontal.has(row) || vertical.has(col) ? "*" : "#"));
  for (const row of horizontal) addLaneBlocks(acrossSegments, random, col => { cells[row][col] = "#"; });
  for (const col of vertical) addLaneBlocks(downSegments, random, row => { cells[row][col] = "#"; });
  const grid: Grid = {
    rows,
    cols,
    marker: `0${markerFor(rows, cols).slice(1)}`,
    formatVersion: 1,
    templateTypeCode: "0",
    templateType: "crossword",
    data: cells.map(row => row.join("")),
    codes: cells.map(row => row.map(cell => cell === "#" ? 0x02 : 0x01)),
  };
  const fingerprint = geometryFingerprint(grid);
  if (fingerprints.has(fingerprint) || !isDiverseGeometry(fingerprint, diversityFingerprints)) return null;
  const report = verifyTemplateInvariants(grid);
  if (!report.valid || templateSupplyDeficit(report.lengthDistribution, report.slotCount, dictionaryCounts)) return null;
  const { slotCount, intersections, averageIntersections, lengthDistribution } = report;
  return {
    grid,
    fsh: buildFsh(grid),
    fingerprint,
    metrics: {
      slotCount,
      intersections,
      averageIntersections,
      lengthDistribution,
      pictureBounds: [],
      cutoutOrientation: "none",
      dictionaryVerified: false,
      generationEngine: "typescript",
    },
  };
}
