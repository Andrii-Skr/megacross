import {
  arrowCellForCode, buildFsh, CLUE_MAP, CLUE_POSITION_OFFSETS, markerFor, type ArrowEntry,
} from "@megacross/cross-format";
import type { Grid } from "../types";
import { verifyClueOwnership } from "./clueMatcher";
import { geometryFingerprint } from "./diversity";
import { buildCutout, picturesMatchFillSlots, verifyPictureGeometry, verifyTemplateInvariants, withPhotoAreas } from "./generator";
import { evaluateTemplateQuality } from "./quality";
import type { GeneratedTemplate, TemplateGenerationRequest } from "./types";

// A double arrow must keep both clue offsets paired with their answer directions.
function arrowSignature(entries: readonly ArrowEntry[], transpose: boolean): string {
  return entries.map(({ cluePos, dirKey }) => {
    const [row, col] = CLUE_POSITION_OFFSETS[cluePos];
    return transpose ? `${dirKey === 8 ? 6 : 8},${col},${row}` : `${dirKey},${row},${col}`;
  }).sort().join("|");
}

const arrows = Object.entries(CLUE_MAP);
const codeBySignature = new Map(arrows.map(([code, entries]) => [arrowSignature(entries, false), Number(code)]));
const transposedArrow = new Map(arrows.map(([code, entries]) => [Number(code), codeBySignature.get(arrowSignature(entries, true))]));

export function transposeTemplateCandidate(
  candidate: GeneratedTemplate,
  request: TemplateGenerationRequest,
  weights: Readonly<Record<number, number>>,
): GeneratedTemplate | null {
  const { grid: source, metrics } = candidate;
  const { rows, cols, pictures } = request;
  if (source.marker[0] !== "S"
    || rows !== source.cols || cols !== source.rows
    || source.data.length !== cols || source.codes.length !== cols
    || source.data.some(line => line.length !== rows) || source.codes.some(line => line.length !== rows)) return null;

  const pictureBounds = metrics.pictureBounds.map(({ row, col, width, height }) => ({ row: col, col: row, width: height, height: width }));
  const expectedCount = pictures.mode === "auto" ? pictures.count : pictures.items.length;
  if (pictureBounds.length !== expectedCount || (pictures.mode === "manual" && pictures.items.some((size, index) =>
    size.width !== pictureBounds[index].width || size.height !== pictureBounds[index].height))) return null;

  const data: string[] = [];
  const codes: number[][] = [];
  const cutoutCells = new Set<string>();
  for (let row = 0; row < rows; row++) {
    let line = "";
    const rowCodes: number[] = [];
    for (let col = 0; col < cols; col++) {
      const cell = source.data[col][row];
      if (cell === "*" || cell === "#" || cell === "%") {
        line += cell;
        rowCodes.push(0);
        if (cell === "%") cutoutCells.add(`${row},${col}`);
      } else {
        const code = source.codes[col][row];
        const next = transposedArrow.get(code);
        if (next === undefined || arrowCellForCode(code) !== cell) return null;
        line += arrowCellForCode(next);
        rowCodes.push(next);
      }
    }
    data.push(line);
    codes.push(rowCodes);
  }
  const cutoutOrientations = request.cutoutPresetId === "none" ? [0] : [0, 1, 2, 3];
  const cutout = cutoutOrientations.map((index) => buildCutout(request, { int: () => index }))
    .find(({ cells }) => cells.size === cutoutCells.size && [...cells].every((cell) => cutoutCells.has(cell)));
  if (!cutout) return null;

  const geometry: Grid = { rows, cols, data, codes, marker: markerFor(rows, cols, 2), formatVersion: 2, templateTypeCode: "S", templateType: "scanword" };
  const grid = source.photoAreas ? withPhotoAreas(geometry, pictureBounds) : geometry;
  const report = verifyTemplateInvariants(grid);
  if (!report.valid || verifyClueOwnership(grid, pictureBounds).length
    || !verifyPictureGeometry(grid, pictureBounds, false)) return null;
  const fsh = buildFsh(grid);
  if (!picturesMatchFillSlots(fsh, pictureBounds)) return null;

  const quality = evaluateTemplateQuality(grid, pictureBounds, report, weights);
  if (quality.edgeDirectionDeficit) return null;

  const sourceRows = candidate.solverRows;
  if (sourceRows && (sourceRows.length !== cols || sourceRows.some(row => row.length !== rows))) return null;
  const solverRows = sourceRows && Array.from({ length: rows }, (_, row) => sourceRows.map(line => line[row]).join(""));
  return {
    grid, fsh, fingerprint: geometryFingerprint(grid), solverRows,
    metrics: {
      slotCount: report.slotCount, intersections: report.intersections, averageIntersections: report.averageIntersections,
      lengthDistribution: report.lengthDistribution, pictureBounds, cutoutOrientation: cutout.orientation, dictionaryVerified: false,
      generationEngine: metrics.generationEngine, maskFamily: metrics.maskFamily, regionalRepairCount: metrics.regionalRepairCount,
      geometrySearchMs: metrics.geometrySearchMs, dictionaryPrecheckMs: metrics.dictionaryPrecheckMs,
      fillabilityConverged: metrics.fillabilityConverged, constrainedShare: metrics.constrainedShare,
      ...quality,
    },
  };
}
