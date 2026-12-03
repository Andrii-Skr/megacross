import assert from "node:assert/strict";
import test from "node:test";
import { normalizeGenerationRequest, samePictureBounds } from "./generator";
import { optimalRefinementBudget, refineNativeCandidates, supportsNativeRefinement } from "./nativeGenerator";
import type { GeneratedTemplate, PictureBounds, TemplateGenerationRequest } from "./types";

const request: TemplateGenerationRequest = {
  rows: 22, cols: 16, resultCount: 4, cutoutPresetId: "none",
  pictures: { mode: "manual", items: [{ width: 4, height: 4 }] },
};

test("Optimal has a bounded refinement budget for layouts with photos and cutouts", () => {
  const layout = { ...request, cutoutPresetId: "stepped-corner" as const };
  assert.equal(normalizeGenerationRequest(layout).generatorMode, "optimal");
  assert.equal(optimalRefinementBudget(layout), 8800);
  assert.equal(optimalRefinementBudget({ ...layout, rows: 40, cols: 40 }), 18000);
  assert.equal(optimalRefinementBudget({ ...layout, rows: 5, cols: 5 }), 1800);
});

test("serialized photo bounds are compared by coordinates and dimensions", () => {
  const first = { row: 2, col: 3, width: 4, height: 5 };
  const second = { row: 8, col: 9, width: 5, height: 4 };
  assert.ok(samePictureBounds([first, second], [
    { col: 9, row: 8, height: 4, width: 5 },
    { col: 3, row: 2, height: 5, width: 4 },
  ]));
  assert.ok(!samePictureBounds([first, second], [first, { ...second, col: 10 }]));
});

test("refinement accepts literal 4×4 and 4×5 photos or one automatic photo in the supported layout", () => {
  assert.equal(supportsNativeRefinement(request), true);
  assert.equal(supportsNativeRefinement({ ...request, pictures: { mode: "auto", count: 1 } }), true);
  assert.equal(supportsNativeRefinement({ ...request, pictures: { mode: "manual", items: [{ width: 4, height: 5 }] } }), true);
  for (const [width, height] of [[5, 4], [6, 6]]) {
    assert.equal(supportsNativeRefinement({ ...request, pictures: { mode: "manual", items: [{ width, height }] } }), false);
  }
  assert.equal(supportsNativeRefinement({ ...request, pictures: { mode: "auto", count: 2 } }), false);
  assert.equal(supportsNativeRefinement({ ...request, cols: 12 }), false);
  assert.equal(supportsNativeRefinement({ ...request, rows: 16 }), false);
  assert.equal(supportsNativeRefinement({ ...request, cutoutPresetId: "stepped-corner" }), false);
});

test("an automatic request keeps the stock candidate when the selected photo exceeds 4×4", () => {
  const input = { request: { ...request, pictures: { mode: "auto", count: 1 } as const },
    rngPosition: 1, fingerprints: [] };
  const candidate = (pictureBounds: PictureBounds[]): GeneratedTemplate => ({
    grid: { rows: 1, cols: 1, marker: "S11", data: ["*"], codes: [[0]] },
    fsh: new Uint8Array(), fingerprint: "base",
    metrics: { pictureBounds, slotCount: 0, intersections: 0, averageIntersections: 0,
      lengthDistribution: {}, cutoutOrientation: "none", dictionaryVerified: false },
  });
  for (const [width, height] of [[4, 5], [5, 4]]) {
    assert.deepEqual(refineNativeCandidates(candidate([{ row: 0, col: 0, width, height }]), input, 0, 100), []);
  }
  assert.deepEqual(refineNativeCandidates(candidate([]), input, 0, 100), []);
  const manual = { ...input, request: { ...request, pictures: { mode: "manual" as const, items: [{ width: 4, height: 5 }] } } };
  assert.deepEqual(refineNativeCandidates(candidate([{ row: 0, col: 0, width: 5, height: 4 }]), manual, 0, 100), []);
});
