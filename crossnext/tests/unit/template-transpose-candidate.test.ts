import { parseFshBytes } from "@megacross/cross-format";
import { assert, describe, expect, it } from "vitest";
import { geometryFingerprint } from "../../../cross/server/src/templateGenerator/diversity";
import {
  buildCutout,
  buildSolverRows,
  verifyTemplateInvariants,
} from "../../../cross/server/src/templateGenerator/generator";
import { evaluateTemplateQuality } from "../../../cross/server/src/templateGenerator/quality";
import { transposeTemplateCandidate } from "../../../cross/server/src/templateGenerator/transposeCandidate";
import type { GeneratedTemplate, TemplateGenerationRequest } from "../../../cross/server/src/templateGenerator/types";

// Generated 12×22 scanword with an off-centre 4×5 photo and a double arrow at (0, 6).
const fsh = Buffer.from(
  [
    "U0hBQkxPTiAgUzxGBAYEKAEBAQQ4AQIEAQQ4AQQ4AQQ4AQIEAQQoAQEBBDgCAQICAgECBAgCAQIBAgECBAgCAQICAgEC",
    "BAEBBBgBAQEBAgECBAEEKAEBAQQYAQQgAgIBAgECAQIBAgQEAQEBAQECAgQBAQEBBCAEEAEEAwEEGAEEGAEEGAICAgIC",
    "BAUBAQEBAQEBAQECAgQBAQEBAQICAgICAQICBAEBAQEBAQIEHQEBAQECAQICAgICAQIECAIBAgQBAQEEGAECBAcBAQQY",
    "AQICAgICBAEBAQQYAQQwAgQFAQEBAgECBAEBAQQoAQQoAQQwAgIEAQEBAQQwAgIBAQIEAQEBAQEBAgECBAcBBDgBAQIE",
    "AQEEKAEBBAUBAQICBAEBAQEBAgECBAUBAQEBAQECAQECBAQBAQEBAQIEAQEBAQECAQIEAQEBAQE=",
  ].join(""),
  "base64",
);
const grid = parseFshBytes(fsh);
const weights = { 3: 0.05, 4: 0.15, 5: 0.45, 6: 0.35 };
const pictureBounds = [{ row: 7, col: 4, width: 4, height: 5 }];
const report = verifyTemplateInvariants(grid);
const candidate: GeneratedTemplate = {
  grid,
  fsh,
  fingerprint: geometryFingerprint(grid),
  solverRows: buildSolverRows(grid),
  metrics: {
    slotCount: report.slotCount,
    intersections: report.intersections,
    averageIntersections: report.averageIntersections,
    lengthDistribution: report.lengthDistribution,
    pictureBounds,
    cutoutOrientation: "none",
    dictionaryVerified: true,
    ...evaluateTemplateQuality(grid, pictureBounds, report, weights),
  },
};
const target: TemplateGenerationRequest = {
  rows: 12,
  cols: 22,
  resultCount: 1,
  cutoutPresetId: "none",
  pictures: { mode: "manual", items: [{ width: 5, height: 4 }] },
};

describe("transposeTemplateCandidate", () => {
  it("preserves clue offsets, photo ownership and solver cells across a round trip", () => {
    const result = transposeTemplateCandidate(candidate, target, weights);
    assert.isNotNull(result);
    expect(result.grid.codes[6][0]).toBe(0x29); // Transpose of 0x1D, including both clue offsets.
    expect(result.metrics.pictureBounds).toEqual([{ row: 4, col: 7, width: 5, height: 4 }]);
    expect(result.metrics.slotCount).toBe(57);
    expect(result.metrics.dictionaryVerified).toBe(false);
    expect(result.metrics).toMatchObject(
      evaluateTemplateQuality(
        result.grid,
        result.metrics.pictureBounds,
        verifyTemplateInvariants(result.grid),
        weights,
      ),
    );
    expect(result.fingerprint).toBe(geometryFingerprint(parseFshBytes(result.fsh)));
    const back = transposeTemplateCandidate(
      result,
      { ...target, rows: 22, cols: 12, pictures: { mode: "manual", items: pictureBounds } },
      weights,
    );
    assert.isNotNull(back);
    expect(Buffer.from(back.fsh)).toEqual(fsh);
    expect(back.solverRows).toEqual(candidate.solverRows);
  });

  it("rejects a different photo size or a requested cutout", () => {
    expect(
      transposeTemplateCandidate(
        candidate,
        { ...target, pictures: { mode: "manual", items: [{ width: 4, height: 5 }] } },
        weights,
      ),
    ).toBeNull();
    expect(transposeTemplateCandidate(candidate, { ...target, cutoutPresetId: "edge-bite" }, weights)).toBeNull();
  });

  it("moves an edge cutout to the corresponding edge and verifies the exact cells", () => {
    const bytes = Buffer.from(
      [
        "U0hBQkxPTiAgUz5DAgQwAgICBAgCBDACAgICBA0BBCgBBCgBAQIEAgQoAQQQAQQYAQQgAgQBBBABAgECAQICBB0BAQIE",
        "BwEBAQECAgQBAQQ4AQIEBQEEGAECAQIEBgEBAgQEAQQ4AQIEBQEEGAECAQQFAQEBAgIEAQQYAQIEBQEBAQIEBwEBAQICAQIE",
        "CAICBAUBBCgBAgIBAgECAgEEBgQQAQIEBAEEGAECAQIEIAICBAEBBCAEEAICBAcBBBgBAgQBAQQ4AQIEAQEEEAICBAEBBBgC",
        "BAcBAQEBAQIEBQEBAQIEBAEBAQEBAgECAQICBAEBAQICBAEEGAECAgQBAQECAgQLAQQYASUlJSUlJQQFAQQYAQEBAgQGBBAB",
        "AQECJSUlJSUlAQIBAgQBAQQYAgQHAQEBBBglJSUlJSUBAgECBAEBAQIBAgQBAQElJSUlJSUEBAEBAQEBAQ==",
      ].join(""),
      "base64",
    );
    const source = parseFshBytes(bytes);
    const sourceReport = verifyTemplateInvariants(source);
    const edge: GeneratedTemplate = {
      grid: source,
      fsh: bytes,
      fingerprint: geometryFingerprint(source),
      metrics: {
        slotCount: sourceReport.slotCount,
        intersections: sourceReport.intersections,
        averageIntersections: sourceReport.averageIntersections,
        lengthDistribution: sourceReport.lengthDistribution,
        pictureBounds: [],
        cutoutOrientation: "right",
        dictionaryVerified: false,
      },
    };
    const request: TemplateGenerationRequest = {
      rows: 14,
      cols: 19,
      resultCount: 1,
      cutoutPresetId: "edge-bite",
      pictures: { mode: "manual", items: [] },
    };
    const result = transposeTemplateCandidate(edge, request, weights);
    assert.isNotNull(result);
    const expected = buildCutout(request, { int: () => 3 });
    expect(result.metrics.cutoutOrientation).toBe(expected.orientation);
    const saved = parseFshBytes(result.fsh);
    const cells = saved.data.flatMap((line, row) =>
      [...line].flatMap((cell, col) => (cell === "%" ? [`${row},${col}`] : [])),
    );
    expect(new Set(cells)).toEqual(expected.cells);
    expect(transposeTemplateCandidate(edge, { ...request, cutoutPresetId: "corner" }, weights)).toBeNull();
  });
});
