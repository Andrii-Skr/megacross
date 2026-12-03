import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildClueLayouts, buildNumberedClueCells, NUMBERED_CLUE_NUMBERS } from "@megacross/cross-clues";
import { scanSlotsDetailed } from "@megacross/cross-format";
import { buildFinalSlotState, convertReviewSlotToSlot } from "../src/services/fillFinalizeService";
import { fillSolverComparisonAccess } from "../src/services/fillJobService";
import { buildLenCounts, type TemplateEntry } from "../src/services/fillJobTemplateService";
import type { Grid } from "../src/types";
import { exportSvgFilesToEps } from "../src/utils/epsExport";
import { buildUsageRebalanceMetrics } from "../src/utils/usageRebalance";
import { convertCluePtToSvgUnits } from "./clue-svg";
import { buildCrosswordSvg } from "./crossword-svg";
import { resolveSvgCellSizesMm } from "./svg-theme";

const words = ["DOG", "CAT", "BAT", "RAT", "OWL", "FOX", "PIG", "YAK"];
const numberedWords = words.map((word, index) => ({ number: index + 1, word, wordId: String(index + 1) }));
const grid: Grid = {
  rows: words.length + 2,
  cols: 6,
  data: ["######", ...words.map(() => "##→**#"), "######"],
  codes: [[0, 0, 0, 0, 0, 0], ...words.map(() => [0, 0x02, 0x18, 0, 0, 0]), [0, 0, 0, 0, 0, 0]],
  marker: "000",
  templateType: "scanword",
  templateTypeCode: "2",
};
const scan = scanSlotsDetailed(grid);
const entry: TemplateEntry = {
  key: "numbered-test",
  name: "numbered-test",
  sourceName: "numbered-test.fsh",
  path: "",
  order: 0,
  grid,
  slots: scan.slots,
  startPositions: scan.starts,
  startNumberBySlotId: scan.startNumberBySlotId,
  lenCounts: buildLenCounts(scan.slots),
  stats: { slots: 8, letters: 24, uniqueCells: 24, intersections: 0, density: 0, maxDegree: 0, avgDegree: 0, degreeSqSum: 0 },
};
const clueCells = buildNumberedClueCells(grid, entry.slots);
assert.equal(clueCells.size, 8);
assert.equal(clueCells.get(entry.slots[0].id)?.key, "1,1");

const edgeRows = ["########", "###↓####", "###*####", "#→*###↓#", "######*#", "########", "###→*###", "########"];
const edgeCodes = edgeRows.map((row) => Array.from(row, () => 0));
edgeCodes[1][3] = 0x01;
edgeCodes[3][1] = 0x18;
edgeCodes[3][6] = 0x06;
edgeCodes[6][3] = 0x30;
const edgeGrid = { ...grid, rows: 8, cols: 8, data: edgeRows, codes: edgeCodes };
const edgeSlots = scanSlotsDetailed(edgeGrid).slots;
assert.deepEqual(buildClueLayouts(edgeGrid, edgeSlots, edgeRows, new Map()).map(({ key }) => key), ["0,3", "3,0", "3,7", "7,3"]);
assert.equal(buildNumberedClueCells(edgeGrid, edgeSlots).size, 0);

const { solveTemplate, parseOptions } = fillSolverComparisonAccess;
const dictionary = new Map([[3, [...words, "HEN"]]]);
const setup = {
  templateKey: entry.key,
  keyword: "X",
  fixedSlots: [{ slotId: entry.slots[0].id, word: "DOG", wordId: "1" }],
  numberedClues: { enabled: true, words: numberedWords },
};
const dictionaryWords = new Map(numberedWords.map(({ wordId, word }) => [wordId, word]));
const context: Parameters<typeof solveTemplate>[1] = {
  issue: { issueId: 0n, editionId: 0, editionCode: "test", issueLabel: "test", filterTemplateId: 1, snapshotTemplateId: null },
  overrideTemplateId: null,
  templateId: 1,
  templateSource: "test",
  dictionaryTemplate: { language: "en" },
  resolved: [],
  sortedEntries: [entry],
  entryByKey: new Map([[entry.key, entry]]),
  invalidByKey: new Map(),
  templateNeighbors: new Map(),
  dict: dictionary,
  imageableDict: new Map(),
  wordLengthByWord: new Map(dictionary.get(3)?.map((word) => [word, 3])),
  usageCountByWord: new Map(),
  editionUsageCountByWord: new Map(),
  usagePriorityByWord: new Map(),
  editionHotBannedWords: new Set(),
  usageRebalanceThresholds: null,
  usageRebalanceContext: null,
  usageRebalanceReason: "off",
  usageRebalanceCostMode: false,
  editionHotBanReason: "off",
  definitionWhere: {},
  effectiveParallelRestarts: 1,
  cpuParallel: 1,
  languageCode: "en",
  languageId: null,
  templateSetupByKey: new Map([[entry.key, setup]]),
  numberedDictionaryWords: dictionaryWords,
};

async function solve(engine: "csp" | "dlx", currentSetup = setup, reviewData?: Parameters<typeof solveTemplate>[3]["reviewData"]) {
  const options = parseOptions({ engine, shuffle: false, usageStats: false, usageRebalance: false, maxNodes: 50_000 });
  const state = { reviewData, usedWordsInJob: new Set<string>(), usedWordCountInJob: new Map<string, number>(), solvedWordsByTemplate: new Map<string, Set<string>>(), usedDefinitionKeys: new Set<string>() };
  const metrics = {
    usageRebalanceMetrics: buildUsageRebalanceMetrics(),
    usageCostMetrics: { templatesPolished: 0, replacements: 0, totalDeltaCost: 0, examinedCandidates: 0 },
    editionHotBanMetrics: { loaded: 0, applied: 0, relaxed: 0, relaxedByLen: new Map<number, number>(), unresolvedByLen: new Map<number, number>() },
  };
  return solveTemplate(entry, { ...context, templateSetupByKey: new Map([[entry.key, currentSetup]]) }, options, state, metrics);
}

function assertReview(result: Awaited<ReturnType<typeof solve>>) {
  assert.ok("reviewTemplate" in result, JSON.stringify(result));
  const { reviewTemplate: review } = result;
  assert.deepEqual(review.slots.map(({ numberedClue }) => numberedClue).sort(), NUMBERED_CLUE_NUMBERS);
  for (const slot of review.slots) {
    assert.equal(slot.word, words[(slot.numberedClue ?? 0) - 1]);
    assert.equal(slot.wordId, String(slot.numberedClue));
    assert.equal(slot.definition, "");
    assert.deepEqual(buildFinalSlotState(review, slot, null).errors, []);
    assert.ok(buildFinalSlotState(review, slot, { slotId: slot.slotId, word: "HEN" }).errors.length);
  }
  assert.equal(review.keyword?.cells.length, 1);
  return review;
}

async function main() {
  const csp = assertReview(await solve("csp"));
  const dlx = assertReview(await solve("dlx"));
  assert.equal(csp.slots[0].word, "DOG");
  assert.equal(dlx.slots[0].word, "DOG");
  assert.deepEqual(await solve("dlx", { ...setup, fixedSlots: [{ ...setup.fixedSlots[0], word: "HEN", wordId: "9" }] }), {
    error: "Template numbered-test: could not place all eight numbered clues",
  });
  const regenerated = assertReview(await solve("csp", { ...setup, fixedSlots: [{ ...setup.fixedSlots[0], word: "OWL", wordId: "5" }] }, {
    version: 1,
    issue: { issueId: "0", editionId: 0, editionCode: "test", issueLabel: "test" },
    options: { style: "corel", usageStats: false, writeCrw: false },
    templates: [csp],
  }));
  assert.equal(regenerated.slots[0].numberedClue, 5);

  const solved = ["######", ...dlx.slots.map(({ word }) => `##${word}#`), "######"];
  const options = {
    style: "corel" as const,
    arrowMode: "batch" as const,
    arrowScale: 0.6,
    ...resolveSvgCellSizesMm(null),
    numberedClues: new Map(dlx.slots.map((slot) => [clueCells.get(slot.slotId)?.key ?? "", slot.numberedClue ?? 0])),
  };
  const { svg, svgRaw } = buildCrosswordSvg(grid, dlx.slots.map(convertReviewSlotToSlot), solved, new Map(), options);
  for (const output of [svg, svgRaw]) {
    assert.equal([...output.matchAll(/fill="#808080"/g)].length, 8);
    assert.equal([...output.matchAll(/font-family="Arial, Liberation Sans, sans-serif"/g)].length, 8);
    assert.equal([...output.matchAll(new RegExp(`font-size="${convertCluePtToSvgUnits(28.3, "corel")}"`, "g"))].length, 8);
  }
  const directory = mkdtempSync(join(tmpdir(), "megacross-numbered-clues-"));
  const svgPath = join(directory, "crossword-no-text.svg");
  writeFileSync(svgPath, svgRaw);
  const [epsPath] = await exportSvgFilesToEps([svgPath]);
  console.log(`Numbered clues passed for CSP, DLX, and regeneration.\n${svgPath}\n${epsPath}`);
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
