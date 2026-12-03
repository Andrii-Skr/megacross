import assert from "node:assert/strict";
import { test } from "node:test";
import { isNativeCspAvailable } from "../utils/nativeDlx";
import type { ReviewTemplate } from "./fillJobReviewService";
import type { ReviewWordImageOption } from "./fillWordImageService";
import { repairReviewAnswerConflicts } from "./regionalAnswerRepair";

function template(key: string, photo = false): ReviewTemplate {
  return {
    key, name: key, sourceName: key, order: 0, path: "", language: "ru", langId: 3,
    grid: { rows: 1, cols: 2, data: ["А."], marker: "00", codes: [[0, 0]] },
    clueGroups: [], startPositions: [],
    slots: [{
      slotId: 0, r: 0, c: 0, dir: "right", len: 2, cells: [[0, 0], [0, 1]],
      word: "АБ", wordId: "1", opredId: "11", definition: photo ? "фото" : "текст",
      definitionOptions: [{ opredId: "11", text: photo ? "фото" : "текст" }],
      isPhotoDefinition: photo, photoAreaBounds: null, selectedImageId: null,
      availableImages: [], intersections: [], clueCell: null, startNumber: null,
    }],
  };
}

const baseOptions = {
  dict: new Map([[2, ["АБ", "АВ", "БВ", "АГ"]]]),
  imageableDict: new Map([[2, ["АВ", "БВ"]]]),
  priorityByWord: new Map<string, number>(),
  blockedWords: new Set<string>(),
  protectedTemplates: new Set(["protected"]),
  shuffle: false, lcv: true,
  loadImages: async () => new Map(),
};
const nativeTest = { skip: !isNativeCspAvailable() };
const replacementImage: ReviewWordImageOption = {
  id: "definition:20", wordId: "2", opredId: "22", fileName: "photo.png", mimeType: "image/png",
  width: 200, height: 200, aspectRatio: 1, url: "/definition/20",
};

test("a region must preserve given letters and select an imageable, unused answer", nativeTest, async () => {
  const templates = [template("protected"), template("photo", true)];
  templates[1].slots[0].photoAreaBounds = { minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 };
  const baseline = structuredClone(templates);
  const result = await repairReviewAnswerConflicts(templates, {
    ...baseOptions,
    loadImages: async ids => {
      assert.deepEqual(ids, [2n]);
      return new Map([["2", [replacementImage]]]);
    },
    selectDefinitions: async (_template, words, request) => {
      assert.deepEqual(words, ["АВ"]);
      assert.deepEqual([...request.imageableWords], ["АВ"]);
      assert.deepEqual([...request.usedDefinitions], ["текст"]);
      return new Map([["АВ", {
        wordId: 2n, opredId: 22n, definition: "свободная подсказка",
        definitions: [{ opredId: 22n, text: "свободная подсказка" }],
      }]]);
    },
  });
  assert.deepEqual(templates, baseline);
  assert.equal(result.removedRepeats, 1);
  assert.deepEqual(result.templates[0], baseline[0]);
  assert.equal(result.templates[1].slots[0].word, "АВ");
  assert.equal(result.templates[1].slots[0].wordId, "2");
  assert.equal(result.templates[1].slots[0].opredId, "22");
  assert.deepEqual(result.templates[1].slots[0].availableImages, [replacementImage]);
});

test("keeps a usable photo when a replacement has no image for its definition and aspect ratio", nativeTest, async () => {
  const photoTemplate = template("photo", true);
  const photoSlot = photoTemplate.slots[0];
  photoSlot.photoAreaBounds = { minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 };
  photoSlot.availableImages = [{ ...replacementImage, id: "19", wordId: "1", opredId: undefined }];
  const templates = [template("protected"), photoTemplate];
  const baseline = structuredClone(templates);
  const alternatives = [
    [],
    [{ ...replacementImage, opredId: "23" }],
    [{ ...replacementImage, width: 400, aspectRatio: 2 }],
  ];
  for (const images of alternatives) {
    const result = await repairReviewAnswerConflicts(templates, {
      ...baseOptions,
      loadImages: async () => new Map([["2", images]]),
      selectDefinitions: async () => new Map([["АВ", {
        wordId: 2n, opredId: 22n, definition: "другая подсказка", definitions: [],
      }]]),
    });
    assert.deepEqual(result.templates, baseline);
    assert.equal(result.removedRepeats, 0);
  }
});

test("a repeated definition or unavailable selected photo preserves both incumbents", nativeTest, async () => {
  const templates = [template("protected"), template("photo", true)];
  const baseline = structuredClone(templates);
  const result = await repairReviewAnswerConflicts(templates, {
    ...baseOptions,
    selectDefinitions: async () => new Map([["АВ", {
      wordId: 2n, opredId: 22n, definition: "текст", definitions: [],
    }]]),
  });
  assert.deepEqual(templates, baseline);
  assert.deepEqual(result.templates, baseline);
  assert.equal(result.removedRepeats, 0);
  templates[1].slots[0].selectedImageId = "existing";
  const protectedResult = await repairReviewAnswerConflicts(templates, {
    ...baseOptions,
    selectDefinitions: async () => { throw Error("Protected slot was reconsidered"); },
  });
  assert.equal(protectedResult.templates[1].slots[0].selectedImageId, "existing");
  assert.equal(protectedResult.removedRepeats, 0);
});

test("a regional proposal must keep the combined length of a shared clue within the original limit", nativeTest, async () => {
  const photo = template("photo", true);
  photo.grid = { rows: 1, cols: 4, data: ["А.Х."], marker: "00", codes: [[0, 0, 0, 0]] };
  photo.slots.push({
    ...photo.slots[0], slotId: 1, word: "ХУ", wordId: "9", definition: "слот",
    c: 2, cells: [[0, 2], [0, 3]], isPhotoDefinition: false,
  });
  photo.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [0, 1], areaCellCount: 1 }];
  const templates = [template("protected"), photo];
  const baseline = structuredClone(templates);
  const result = await repairReviewAnswerConflicts(templates, {
    ...baseOptions,
    definitionLimits: { maxPerCell: 10, maxPerHalfCell: 8 },
    selectDefinitions: async (_template, words, request) => {
      assert.deepEqual(words, ["АВ"]);
      assert.equal(request.allowDefinition("АВ", "ШЕСТЬ!"), true);
      assert.equal(request.allowDefinition("АВ", "ДЛИННЕЕ"), false);
      return new Map([["АВ", {
        wordId: 2n, opredId: 22n, definition: "ДЛИННЕЕ", definitions: [],
      }]]);
    },
  });
  assert.deepEqual(result.templates, baseline);
  assert.equal(result.removedRepeats, 0);
});

test("two replacements cannot worsen the already excessive sum of a shared clue", nativeTest, async () => {
  const crossing = template("crossing");
  crossing.grid = { rows: 2, cols: 2, data: ["..", ".#"], marker: "00", codes: [[0, 0], [0, 0]] };
  crossing.slots[0].definition = "123456";
  crossing.slots[0].intersections = [{ slotId: 1, index: 0, otherIndex: 0, row: 0, col: 0, letter: "А" }];
  crossing.slots.push({
    ...crossing.slots[0], slotId: 1, word: "АГ", wordId: "9", definition: "654321",
    dir: "down", cells: [[0, 0], [1, 0]],
    intersections: [{ slotId: 0, index: 0, otherIndex: 0, row: 0, col: 0, letter: "А" }],
  });
  crossing.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [0, 1], areaCellCount: 1 }];
  const templates = [template("protected"), crossing];
  const baseline = structuredClone(templates);
  let definitionQueries = 0;
  const result = await repairReviewAnswerConflicts(templates, {
    ...baseOptions,
    dict: new Map([[2, ["АБ", "АГ", "ВБ", "ВГ"]]]),
    definitionLimits: { maxPerCell: 10, maxPerHalfCell: 8 },
    selectDefinitions: async (_template, words, request) => {
      definitionQueries++;
      assert.deepEqual(new Set(words), new Set(["ВБ", "ВГ"]));
      assert.equal(request.allowDefinition("ВБ", "12345678"), true);
      assert.equal(request.allowDefinition("ВГ", "87654321"), true);
      return new Map([
        ["ВБ", { wordId: 2n, opredId: 22n, definition: "12345678", definitions: [] }],
        ["ВГ", { wordId: 3n, opredId: 33n, definition: "87654321", definitions: [] }],
      ]);
    },
  });
  assert.equal(definitionQueries, 1);
  assert.deepEqual(result.templates, baseline);
  assert.equal(result.removedRepeats, 0);
});

test("oversized clue repair uses an eligible shorter clue and skips a newly hot answer", nativeTest, async () => {
  const protectedTemplate = template("protected");
  const photo = template("photo", true);
  photo.slots[0].word = "АГ";
  photo.slots[0].definition = "длинное исходное определение";
  photo.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [0], areaCellCount: 1 }];
  const templates = [protectedTemplate, photo];
  const original = structuredClone(templates);
  const options = {
    ...baseOptions,
    definitionLimits: { maxPerCell: 10, maxPerHalfCell: 5 },
    minimumDefinitionLength: new Map([["АВ", 5], ["БВ", 6]]),
    selectDefinitions: async (_template: ReviewTemplate, words: string[]) => {
      assert.deepEqual(words, ["АВ"]);
      return new Map([["АВ", { wordId: 2n, opredId: 22n, definition: "кратко", definitions: [] }]]);
    },
  };
  const result = await repairReviewAnswerConflicts(templates, options);
  assert.deepEqual(templates, original);
  assert.equal(result.removedRepeats, 0);
  assert.equal(result.removedLengthErrors, 1);
  assert.equal(result.templates[1].slots[0].definition, "кратко");
  const guarded = await repairReviewAnswerConflicts(templates, { ...options, doNotIntroduceWords: new Set(["АВ"]) });
  assert.deepEqual(guarded.templates, original);
  assert.equal(guarded.removedLengthErrors, 0);
});
