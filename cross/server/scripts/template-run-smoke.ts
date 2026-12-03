import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { markerFor, parseFshBytes } from "@megacross/cross-format";
import { buildPhotoAreaBoundsBySlotId } from "@megacross/cross-clues";
import type { Cell, Grid } from "../src/types";
import { assignArrows, maximalRuns, repairStructuralMask, SeededRandom, slotsForSolver, verifyTemplateInvariants } from "../src/templateGenerator/generator";
import { MaskRunIndex } from "../src/templateGenerator/topology";
import { verifyClueOwnership } from "../src/templateGenerator/clueMatcher";
import { optimalRefinementBudget } from "../src/templateGenerator/nativeGenerator";
import { searchStructure } from "../src/templateGenerator/structureSearch";
import { calculateLengthWeights, countDictionaryByLength } from "../src/templateGenerator/weights";
import { MAX_ANSWER_LENGTH, MIN_ANSWER_LENGTH, TEMPLATE_ANSWER_LENGTHS } from "../src/templateGenerator/lengths";
import type { TemplateGenerationRequest } from "../src/templateGenerator/types";
import { verifyTemplateFill } from "../src/templateGenerator/verifyTemplateFill";
import { boundaryDirectionMetrics } from "../src/templateGenerator/boundary";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/template-runs.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; mask: string[]; codes: number[][]; valid: boolean }>;
};
for (const fixture of fixtures.cases) {
  const grid: Grid = { rows: fixture.mask.length, cols: fixture.mask[0].length,
    marker: markerFor(fixture.mask.length, fixture.mask[0].length, 2), formatVersion: 2,
    data: fixture.mask, codes: fixture.codes };
  const report = verifyTemplateInvariants(grid);
  assert.equal(report.valid, fixture.valid, `${fixture.name}: ${report.errors.join(", ")}`);
  if (fixture.name === "vertical-gap-covered-by-horizontal-words") {
    assert.ok(report.errors.includes("letter run at 1,2 direction down length 3 has no complete word"));
    assert.ok(!report.errors.some((error) => error.includes("not covered")), "perpendicular coverage must not hide the missing word");
  }
  if (fixture.name.includes("two-cell-gap")) assert.ok(report.errors.some((error) => /length 2 has no complete word/u.test(error)));
  if (fixture.name === "maximum-length-run") {
    assert.equal(Math.max(...Object.keys(report.lengthDistribution).map(Number)), MAX_ANSWER_LENGTH);
    assert.deepEqual(verifyClueOwnership(grid, []), []);
    assert.equal(boundaryDirectionMetrics(grid, []).edgeDirectionDeficit, 0);
  }
  if (fixture.name === "overlong-run") {
    assert.deepEqual(report.errors, [`all word lengths must be from ${MIN_ANSWER_LENGTH} to ${MAX_ANSWER_LENGTH}`]);
  }
  const mask = grid.data.map((row) => [...row].map((cell) => cell === "#" || cell === "%" ? cell : "*") as Cell[]);
  const assigned = assignArrows(mask);
  if (fixture.valid) assert.ok(assigned && verifyTemplateInvariants(assigned).valid);
  if (fixture.name === "multiple-two-letter-runs" || fixture.name === "overlong-run") assert.equal(assigned, null);
  const index = new MaskRunIndex(mask);
  const scan = () => [...maximalRuns(mask, "right").map((run) => ({ ...run, direction: "right" })),
    ...maximalRuns(mask, "down").map((run) => ({ ...run, direction: "down" }))];
  assert.deepEqual(index.runs(), scan());
  const before = mask[1][1];
  mask[1][1] = before === "#" ? "*" : "#";
  assert.deepEqual(index.runs([[1, 1]]), scan(), "trial must rescan both directions, including two-cell and overlong runs");
  mask[1][1] = before;
  assert.deepEqual(index.runs(), scan(), "rollback preserves the committed index");
  mask[1][1] = before === "#" ? "*" : "#";
  index.commit([[1, 1]]);
  assert.deepEqual(index.runs(), scan());
}
// Surplus two-letter runs and overlong runs must be repaired.
const overlongBorder = "#".repeat(MAX_ANSWER_LENGTH + 3);
const overlongRow = `#${"*".repeat(MAX_ANSWER_LENGTH + 1)}#`;
for (const rows of [
  ["#####", "#***#", "#***#", "#####"],
  [overlongBorder, overlongRow, overlongRow, overlongRow, overlongBorder],
]) {
  const repairMask = rows.map((row) => [...row] as Cell[]);
  assert.equal(assignArrows(repairMask), null);
  assert.ok(repairStructuralMask(repairMask, [], new SeededRandom("run-repair")));
  const repaired = assignArrows(repairMask);
  assert.ok(repaired && verifyTemplateInvariants(repaired).valid);
}
console.log(`Mandatory runs: ${fixtures.cases.length} shared TypeScript/Rust fixtures passed`);

if (process.argv.includes("--fill")) {
  const { loadDictionary } = await import("../src/services/dictionary");
  const dictionaryOptions = { langCode: "ru", lengths: TEMPLATE_ANSWER_LENGTHS };
  const [dictionary, imageable] = await Promise.all([
    loadDictionary(dictionaryOptions),
    loadDictionary({ ...dictionaryOptions, isImageable: true }),
  ]);
  assert.ok(dictionary.size, "integration check requires the configured Russian dictionary");
  const counts = countDictionaryByLength(dictionary);
  const weights = calculateLengthWeights(counts);
  const started = performance.now();
  const requests: Array<TemplateGenerationRequest & { seed: string }> = [
    { rows: 15, cols: 11, resultCount: 1, generatorMode: "optimal", pictures: { mode: "auto", count: 0 },
      cutoutPresetId: "none", seed: "profile-15-11" },
    { rows: 19, cols: 14, resultCount: 1, generatorMode: "optimal", pictures: { mode: "manual", items: [{ width: 5, height: 4 }] },
      cutoutPresetId: "corner", seed: "quality-picture" },
  ];
  for (const request of requests) {
    const controller = new AbortController();
    const fingerprints: string[] = [];
    let rng = new SeededRandom(request.seed);
    let filled = false;
    try {
      const deadline = Date.now() + 45_000;
      for (let attempt = 0; !filled && Date.now() < deadline; attempt += 1) {
        const result = await searchStructure({
          request, rngPosition: rng.position, fingerprints, weights, dictionaryCounts: counts, dictionary: [...dictionary],
          stagnantBatches: attempt, maxMs: Math.min(10_000, deadline - Date.now()),
          refinement: { maxMs: optimalRefinementBudget(request), reserveMs: 2500 },
        }, controller.signal);
        rng = new SeededRandom(request.seed, result.rngPosition);
        if (!result.candidate) continue;
        for (const candidate of [result.candidate, ...(result.refinements ?? [])]) {
          fingerprints.push(candidate.fingerprint);
          const grid = parseFshBytes(candidate.fsh);
          assert.ok(verifyTemplateInvariants(grid).valid);
          assert.deepEqual(verifyClueOwnership(grid, candidate.metrics.pictureBounds), []);
          const slots = slotsForSolver(grid);
          const photos = buildPhotoAreaBoundsBySlotId(grid, slots, grid.data, new Map());
          const expectedPhotos = request.pictures.mode === "auto" ? request.pictures.count : request.pictures.items.length;
          assert.equal(photos.size, expectedPhotos);
          const allowedWordsBySlot = new Map(
            slots.filter((slot) => photos.has(slot.id)).map((slot) => [slot.id, new Set(imageable.get(slot.len) ?? [])]),
          );
          const solved = await verifyTemplateFill(candidate, grid, slots, dictionary, allowedWordsBySlot, {
            mode: request.generatorMode, seed: rng.position, restarts: 2, parallelRestarts: 2,
            maxMs: Math.max(1, Math.min(10_000, deadline - Date.now())), maxNodes: 2_000_000, signal: controller.signal,
          });
          if (solved.kind !== "verified") continue;
          const uniqueWords = new Set<string>();
          for (const slot of slots) {
            const word = slot.cells.map(([r, c]) => solved.rows[r][c]).join("");
            assert.ok(!uniqueWords.has(word));
            uniqueWords.add(word);
            assert.ok(dictionary.get(word.length)?.includes(word));
            const allowed = allowedWordsBySlot.get(slot.id);
            if (allowed) assert.ok(allowed.has(word));
          }
          console.log(JSON.stringify({ layout: request.cutoutPresetId, attempt, filled: true, slots: slots.length }));
          filled = true;
          break;
        }
      }
    } finally {
      controller.abort();
    }
    assert.ok(filled, `layout ${request.cutoutPresetId} must have a complete unique dictionary fill`);
  }
  console.log(JSON.stringify({ accepted: requests.length, ms: Math.round(performance.now() - started), dictionaryVerified: true }));
}
