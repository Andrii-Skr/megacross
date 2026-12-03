import assert from "node:assert/strict";
import { DIRS, type Grid } from "../src/types";
import { buildInitialTemplatesState, fillSolverComparisonAccess } from "../src/services/fillJobService";
import { scanSlotsDetailed } from "../src/utils/grid";
import { isNativeCspAvailable } from "../src/utils/nativeDlx";
import { buildUsageRebalanceMetrics } from "../src/utils/usageRebalance";
import {
  buildFillReviewPayload,
  applyReviewTemplateOverrides,
  applyRegeneratedTemplate,
  collectReviewUsageState,
} from "../src/services/fillJobReviewStateService";
import { buildReviewTemplate, type ReviewTemplate } from "../src/services/fillJobReviewService";
import {
  buildFinalSlotState,
  collectTemplateWords,
  validateNeighborWordReuse,
  validateTemplateDefinitions,
} from "../src/services/fillFinalizeService";

const grid: Grid = {
  rows: 1,
  cols: 3,
  data: ["***"],
  marker: "000",
  codes: [[1, 1, 1]],
};

function makeReviewTemplate(key: string, name: string, word: string, definition: string, order: number): ReviewTemplate {
  return {
    key,
    name,
    sourceName: `${name}.fsh`,
    order,
    path: `sample/${name}.fsh`,
    language: "ru",
    langId: 1,
    grid,
    slots: [
      {
        slotId: 1,
        r: 0,
        c: 0,
        dir: "right",
        len: 3,
        cells: [
          [0, 0],
          [0, 1],
          [0, 2],
        ],
        word,
        wordId: `${order + 10}`,
        opredId: `${order + 100}`,
        definition,
        definitionOptions: [{ opredId: `${order + 100}`, text: definition }],
        isPhotoDefinition: false,
        photoAreaBounds: null,
        availableImages: [],
        selectedImageId: null,
        intersections: [],
        clueCell: { key: `${key}-0-0`, row: 0, col: 0 },
        startNumber: 1,
      },
    ],
    clueGroups: [{ key: `${key}-0-0`, row: 0, col: 0, slotIds: [1], areaCellCount: 1 }],
    startPositions: [{ number: 1, r: 0, c: 0, dir: "right", slotId: 1 }],
  };
}

function runBuildReviewPayloadSmoke() {
  const entry = {
    key: "tpl-1",
    path: "sample/1.fsh",
    name: "1",
    sourceName: "1.fsh",
    order: 0,
    grid,
    slots: [
      {
        id: 1,
        r: 0,
        c: 0,
        dir: DIRS.right,
        len: 3,
        cells: [
          [0, 0],
          [0, 1],
          [0, 2],
        ] as [number, number][],
      },
    ],
    startNumberBySlotId: new Map([[1, 1]]),
    startPositions: [{ number: 1, r: 0, c: 0, dir: "right" as const, slotId: 1 }],
    lenCounts: new Map([[3, 1]]),
    stats: {
      slots: 1,
      letters: 3,
      uniqueCells: 3,
      intersections: 0,
      density: 0,
      maxDegree: 0,
      avgDegree: 0,
      degreeSqSum: 0,
    },
  };
  const builtTemplate = buildReviewTemplate(
    entry,
    ["КОТ"],
    "ru",
    1,
    new Map([
      [
        "КОТ",
        {
          wordId: 10n,
          opredId: 100n,
          definition: "Домашний хищник",
          definitions: [
            { opredId: 100n, text: "Домашний хищник" },
            { opredId: 101n, text: "Кот" },
          ],
        },
      ],
    ]),
    new Map([["КОТ", "Кот"]]),
    new Map(),
    new Set(),
  );
  const payload = buildFillReviewPayload(
    {
      issueId: "1",
      editionId: 2,
      editionCode: "E2",
      issueLabel: "42",
    },
    {
      style: "corel",
      writeCrw: false,
      usageStats: true,
    },
    [builtTemplate],
  );
  assert.equal(payload.templates.length, 1);
  assert.equal(payload.templates[0]?.slots[0]?.word, "КОТ");
  assert.equal(payload.templates[0]?.slots[0]?.definition, "Домашний хищник");
  assert.deepEqual(
    payload.templates[0]?.slots[0]?.definitionOptions.map((option) => option.text),
    ["Домашний хищник", "Кот"],
  );

  const withoutMatchingDefinition = buildReviewTemplate(
    entry,
    ["КОТ"],
    "ru",
    1,
    new Map([
      [
        "КОТ",
        {
          wordId: 10n,
          opredId: null,
          definition: "",
          definitions: [
            { opredId: 101n, text: "Определение сложности 4" },
            { opredId: 102n, text: "Определение сложности 5" },
          ],
        },
      ],
    ]),
    new Map(),
    new Map(),
    new Set(),
  );
  assert.equal(withoutMatchingDefinition.slots[0]?.definition, "");
  assert.equal(withoutMatchingDefinition.slots[0]?.opredId, null);
  assert.deepEqual(
    withoutMatchingDefinition.slots[0]?.definitionOptions.map((option) => option.text),
    ["Определение сложности 4", "Определение сложности 5"],
  );
}

function runTemplateStateSmoke() {
  const resolved = [
    { key: "tpl-1", name: "1", sourceName: "1.fsh", order: 0, path: "sample/1.fsh" },
    { key: "tpl-2", name: "2", sourceName: "2.fsh", order: 1, path: "sample/2.fsh" },
  ];
  const entryByKey = new Map([
    [
      "tpl-1",
      {
        key: "tpl-1",
        path: "sample/1.fsh",
        name: "1",
        sourceName: "1.fsh",
        order: 0,
        grid,
        slots: [],
        startNumberBySlotId: new Map(),
        startPositions: [],
        lenCounts: new Map(),
        stats: {
          slots: 0,
          letters: 0,
          uniqueCells: 0,
          intersections: 0,
          density: 0,
          maxDegree: 0,
          avgDegree: 0,
          degreeSqSum: 0,
        },
      },
    ],
  ]);
  const invalidByKey = new Map([["tpl-2", { key: "tpl-2", name: "2", error: "broken template" }]]);
  const states = buildInitialTemplatesState(resolved, entryByKey, invalidByKey);
  assert.deepEqual(
    states.map((item) => ({ key: item.key, status: item.status, error: item.error ?? null })),
    [
      { key: "tpl-1", status: "pending", error: null },
      { key: "tpl-2", status: "error", error: "broken template" },
    ],
  );
}

function runOverlayAndUsageSmoke() {
  const review = buildFillReviewPayload(
    {
      issueId: "1",
      editionId: 2,
      editionCode: "E2",
      issueLabel: "42",
    },
    { style: "corel", writeCrw: false, usageStats: true },
    [
      makeReviewTemplate("tpl-1", "1", "КОТ", "Кот", 0),
      makeReviewTemplate("tpl-2", "2", "ДОМ", "Дом", 1),
    ],
  );
  const effective = applyReviewTemplateOverrides(review, [
    {
      key: "tpl-2",
      slots: [{ slotId: 1, word: "ЛЕС", definition: "Лес" }],
    },
  ]);
  assert.equal(effective.templates[1]?.slots[0]?.word, "ЛЕС");
  assert.equal(effective.templates[1]?.slots[0]?.definition, "Лес");

  const usage = collectReviewUsageState(effective, "tpl-1");
  assert.equal(usage.usedWordsInJob.has("КОТ"), false);
  assert.equal(usage.usedWordsInJob.has("ЛЕС"), true);
  assert.equal(usage.usedWordCountInJob.get("ЛЕС"), 1);
  assert.equal(usage.usedDefinitionKeys.has("лес"), true);
}

function runRegenerationMergeSmoke() {
  const review = buildFillReviewPayload(
    {
      issueId: "1",
      editionId: 2,
      editionCode: "E2",
      issueLabel: "42",
    },
    { style: "corel", writeCrw: false, usageStats: true },
    [
      makeReviewTemplate("tpl-1", "1", "КОТ", "Кот", 0),
      makeReviewTemplate("tpl-2", "2", "ЛЕС", "Лес", 1),
    ],
  );
  const templatesState = [
    { key: "tpl-1", name: "1", status: "done" as const, error: null, order: 0, sourceName: "1.fsh" },
    { key: "tpl-2", name: "2", status: "done" as const, error: null, order: 1, sourceName: "2.fsh" },
  ];

  const success = applyRegeneratedTemplate(review, templatesState, makeReviewTemplate("tpl-1", "1", "СОН", "Сон", 0));
  assert.equal(success.review.templates.length, 2);
  assert.equal(success.review.templates[0]?.slots[0]?.word, "СОН");
  assert.equal(success.review.templates[1]?.slots[0]?.word, "ЛЕС");
  assert.deepEqual(
    success.templatesState.map((item) => ({ key: item.key, status: item.status, error: item.error ?? null })),
    [
      { key: "tpl-1", status: "done", error: null },
      { key: "tpl-2", status: "done", error: null },
    ],
  );
}

function runFinalizeInvariantSmoke() {
  const template = makeReviewTemplate("tpl-1", "1", "КОТ", "Очень длинное определение для проверки лимита", 0);
  const neighbor = makeReviewTemplate("tpl-2", "2", "КОТ", "Сосед", 1);
  const stateResult = buildFinalSlotState(template, template.slots[0], null);
  const states = new Map([[template.slots[0].slotId, stateResult.state]]);
  const words = collectTemplateWords(states);
  const neighborWords = new Map<string, Map<string, number>>([["tpl-2", new Map([["КОТ", 1]])]]);
  const neighbors = new Map<string, Set<string>>([["tpl-1", new Set(["tpl-2"])]]); 
  const templateNames = new Map<string, string>([["tpl-2", "2"]]);

  assert.ok(
    validateTemplateDefinitions(template, states, { maxPerCell: 10, maxPerHalfCell: 5 })[0]?.includes("exceeds 10 symbols"),
  );
  assert.ok(
    validateNeighborWordReuse(template, words, neighbors, neighborWords, templateNames)[0]?.includes("neighboring template 2 slot 1"),
  );
  assert.equal(neighbor.slots[0]?.word, "КОТ");
}

async function runDeferredRetryEligibilitySmoke(): Promise<void> {
  const { parseOptions, solveTemplate } = fillSolverComparisonAccess;
  type SolveArgs = Parameters<typeof solveTemplate>;

  const squareGrid: Grid = {
    rows: 2, cols: 2, data: ["**", "**"], marker: "022",
    formatVersion: 1, templateTypeCode: "0", templateType: "crossword", codes: [[1, 1], [1, 1]],
  };
  const strictWords = new Set(["АБ", "АВ", "АГ", "АД"]);
  const alphabet = [..."АБВГД"];
  const squareWords = alphabet.flatMap(first => alphabet.map(second => first + second));
  const numberedWords = ["DOG", "CAT", "BAT", "RAT", "OWL", "FOX", "PIG", "YAK"].map((word, index) => ({
    number: index + 1, word, wordId: String(index + 1),
  }));
  const numberedDictionary = [...numberedWords.map(({ word }) => word), "HEN"];
  const numberedGrid: Grid = {
    rows: 11, cols: 6, marker: "000", templateType: "scanword", templateTypeCode: "2",
    data: ["######", ...numberedDictionary.map(() => "##→**#"), "######"],
    codes: [[0, 0, 0, 0, 0, 0], ...numberedDictionary.map(() => [0, 0x02, 0x18, 0, 0, 0]), [0, 0, 0, 0, 0, 0]],
  };
  const cases = [
    {
      key: "retry-square", grid: squareGrid, words: squareWords, reserved: squareWords.filter(word => !strictWords.has(word)),
      stats: { slots: 4, letters: 8, uniqueCells: 4, intersections: 4, density: 1, maxDegree: 2, avgDegree: 2, degreeSqSum: 16 },
    },
    {
      key: "retry-numbered", grid: numberedGrid, words: numberedDictionary, reserved: ["HEN"], numbered: true,
      stats: { slots: 9, letters: 27, uniqueCells: 27, intersections: 0, density: 0, maxDegree: 0, avgDegree: 0, degreeSqSum: 0 },
    },
  ];
  for (const { key, grid, words, reserved, numbered, stats } of cases) {
    const { slots, starts, startNumberBySlotId } = scanSlotsDetailed(grid);
    const wordLength = words[0].length;
    const entry: SolveArgs[0] = {
      key, name: key, sourceName: `${key}.fsh`, path: `${key}.fsh`, order: 0, grid, slots,
      startNumberBySlotId, startPositions: starts, lenCounts: new Map([[wordLength, slots.length]]), stats,
    };
    const context: Partial<SolveArgs[1]> = {
      dict: new Map([[wordLength, words]]), imageableDict: new Map(),
      templateSetupByKey: numbered ? new Map([[key, {
        templateKey: key, keyword: null, fixedSlots: [], numberedClues: { enabled: true, words: numberedWords },
      }]]) : new Map(),
      numberedDictionaryWords: new Map(numberedWords.map(({ wordId, word }) => [wordId, word])),
      templateNeighbors: new Map(), effectiveParallelRestarts: 1, usagePriorityByWord: new Map(),
      usageCountByWord: new Map(), wordLengthByWord: new Map(words.map(word => [word, word.length])),
      usageRebalanceCostMode: false, editionHotBannedWords: new Set(), editionUsageCountByWord: new Map(),
    };
    for (const explainFail of [true, false]) {
      const options = parseOptions({
        engine: "csp", explainFail, unique: true, shuffle: false, lcv: true, maxNodes: 1, maxMs: 2500,
        restarts: 1, parallelRestarts: 1, usageRebalance: false, usageStats: false, editionHotBan: false,
      });
      const state: SolveArgs[3] = {
        solvedWordsByTemplate: new Map(), usedWordsInJob: new Set(reserved),
        usedWordCountInJob: new Map(reserved.map(word => [word, 1])), usedDefinitionKeys: new Set(),
      };
      const metrics: SolveArgs[4] = {
        usageRebalanceMetrics: buildUsageRebalanceMetrics(),
        usageCostMetrics: { templatesPolished: 0, replacements: 0, totalDeltaCost: 0, examinedCandidates: 0 },
        editionHotBanMetrics: { loaded: 0, applied: 0, relaxed: 0, relaxedByLen: new Map(), unresolvedByLen: new Map() },
      };
      // The strict dictionary has no solution. The capped relaxed search must remain eligible for a retry.
      const result = await solveTemplate(entry, context as SolveArgs[1], options, state, metrics, { onProgress: () => undefined });
      assert.ok("error" in result, `${key}: expected the one-node limit to be reached`);
      assert.equal(result.budgetExhausted, true, `${key}: retry eligibility must be independent of diagnostics`);
      if (numbered) assert.equal(result.error, `Template ${key}: could not place all eight numbered clues`);
    }
  }
}

runBuildReviewPayloadSmoke();
runTemplateStateSmoke();
runOverlayAndUsageSmoke();
runRegenerationMergeSmoke();
runFinalizeInvariantSmoke();

if (isNativeCspAvailable()) {
  await runDeferredRetryEligibilitySmoke();
}

console.log("fill review regeneration smoke checks passed");
