import { describe, expect, it } from "vitest";
import type { FillReviewPayload } from "@/components/scanwords/workspace/model";
import {
  buildEditableTemplateStates,
  buildFinalizePayload,
  buildPersistedRows,
  buildSlotFixedLetters,
  buildSlotIntersectionMask,
  getReviewSlotImageGroups,
  mapPersistedRowsByTemplate,
  normalizePersistedRows,
  resolveReviewSlotImageId,
  wordMatchesFixedLetters,
} from "@/components/scanwords/workspace/reviewDraftState";

function makeReviewPayload(): FillReviewPayload {
  return {
    version: 1,
    issue: {
      issueId: "1",
      editionId: 7,
      editionCode: "E1",
      issueLabel: "42",
    },
    options: {
      style: "corel",
      writeCrw: false,
      usageStats: true,
    },
    templates: [
      {
        key: "tpl-1",
        name: "8",
        sourceName: "8.fsh",
        order: 0,
        path: "sample/8.fsh",
        language: "ru",
        langId: 1,
        grid: {
          rows: 1,
          cols: 1,
          data: ["*"],
          marker: "000",
          codes: [[1]],
        },
        slots: [
          {
            slotId: 10,
            r: 0,
            c: 0,
            dir: "right",
            len: 3,
            cells: [[0, 0]],
            word: "КОТ",
            wordId: "100",
            opredId: "200",
            definition: "Кот",
            definitionOptions: [{ opredId: "200", text: "Кот", difficulty: 2 }],
            isPhotoDefinition: false,
            availableImages: [
              {
                id: "700",
                wordId: "100",
                fileName: "cat.png",
                mimeType: "image/png",
                width: 200,
                height: 100,
                aspectRatio: 2,
                url: "/api/dictionary/word-images/700",
              },
            ],
            selectedImageId: null,
            intersections: [],
            clueCell: null,
            startNumber: 1,
          },
        ],
        clueGroups: [],
        startPositions: [],
      },
      {
        key: "tpl-2",
        name: "9",
        sourceName: "9.fsh",
        order: 1,
        path: "sample/9.fsh",
        language: "ru",
        langId: 1,
        grid: {
          rows: 1,
          cols: 1,
          data: ["*"],
          marker: "000",
          codes: [[1]],
        },
        slots: [
          {
            slotId: 11,
            r: 0,
            c: 0,
            dir: "right",
            len: 4,
            cells: [[0, 0]],
            word: "ЛИСА",
            wordId: "101",
            opredId: "201",
            definition: "Лиса",
            definitionOptions: [{ opredId: "201", text: "Лиса", difficulty: 1 }],
            isPhotoDefinition: false,
            availableImages: [],
            selectedImageId: null,
            intersections: [],
            clueCell: null,
            startNumber: 1,
          },
        ],
        clueGroups: [],
        startPositions: [],
      },
    ],
  };
}

describe("review draft state helpers", () => {
  it("builds editable template state from persisted draft rows", () => {
    const payload = makeReviewPayload();
    const rows = normalizePersistedRows([
      {
        templateKey: "tpl-1",
        slotId: 10,
        word: "дом",
        definition: "Домашний кот",
        wordId: "100",
        opredId: "600",
        imageId: "700",
        bookmarked: true,
      },
    ]);
    const editable = buildEditableTemplateStates(payload.templates, mapPersistedRowsByTemplate(rows));

    expect(editable).toHaveLength(2);
    expect(editable[0]).toMatchObject({
      key: "tpl-1",
      slots: [
        {
          slotId: 10,
          word: "ДОМ",
          definition: "Домашний кот",
          wordId: "100",
          opredId: "600",
          selectedImageId: "700",
          bookmarked: true,
        },
      ],
    });
    expect(editable[0]?.slots[0]?.definitionOptions).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: "Домашний кот", opredId: "600" })]),
    );
    expect(editable[1]).toMatchObject({
      key: "tpl-2",
      slots: [{ slotId: 11, word: "ЛИСА", definition: "Лиса" }],
    });
  });

  it("persists a bookmark even when the word and definition are unchanged", () => {
    const payload = makeReviewPayload();
    const editable = buildEditableTemplateStates(payload.templates);
    const firstSlot = editable[0]?.slots[0];
    if (!firstSlot) throw new Error("Missing editable slot fixture");
    firstSlot.bookmarked = true;

    expect(
      buildPersistedRows(payload.templates, Object.fromEntries(editable.map((item) => [item.key, item.slots]))),
    ).toEqual([
      expect.objectContaining({
        templateKey: "tpl-1",
        slotId: 10,
        bookmarked: true,
      }),
    ]);
  });

  it("records the base word and rejects drafts from a different filling", () => {
    const payload = makeReviewPayload();
    const editable = buildEditableTemplateStates(payload.templates);
    editable[0].slots[0].definition = "Правка";
    editable[0].slots[0].bookmarked = true;
    const rows = buildPersistedRows(
      payload.templates,
      Object.fromEntries(editable.map((item) => [item.key, item.slots])),
    );
    expect(rows[0].baseWord).toBe("КОТ");
    expect(normalizePersistedRows(rows)[0].baseWord).toBe("КОТ");
    payload.templates[0].slots[0].word = "ДОМ";
    expect(buildEditableTemplateStates(payload.templates, mapPersistedRowsByTemplate(rows))[0].slots[0]).toMatchObject({
      word: "ДОМ",
      definition: "Кот",
      bookmarked: true,
    });
  });

  it("rejects incompatible legacy replacements and keeps compatible edits", () => {
    const template = makeReviewPayload().templates[0];
    template.slots.push({
      ...template.slots[0],
      slotId: 11,
      word: "ТОК",
      intersections: [{ slotId: 10, index: 0, otherIndex: 2, row: 0, col: 0, letter: "Т" }],
    });
    template.slots[0].intersections = [{ slotId: 11, index: 2, otherIndex: 0, row: 0, col: 0, letter: "Т" }];
    const draft = normalizePersistedRows([
      { templateKey: "tpl-1", slotId: 10, word: "ДОМ", definition: "Старое", bookmarked: true },
      { templateKey: "tpl-1", slotId: 11, word: "ТОК", definition: "Правка" },
    ]);
    const restored = buildEditableTemplateStates([template], mapPersistedRowsByTemplate(draft));
    expect(restored[0].slots[0]).toMatchObject({ word: "КОТ", definition: "Кот", bookmarked: true });
    expect(restored[0].slots[1]).toMatchObject({ word: "ТОК", definition: "Правка" });
    draft[0].word = "КИТ";
    expect(buildEditableTemplateStates([template], mapPersistedRowsByTemplate(draft))[0].slots[0].word).toBe("КИТ");
    draft[0].word = "ДОМ";
    draft[1].word = "МАК";
    expect(
      buildEditableTemplateStates([template], mapPersistedRowsByTemplate(draft))[0].slots.map((row) => row.word),
    ).toEqual(["ДОМ", "МАК"]);
  });

  it("keeps edits with a matching base identity for normal validation", () => {
    const payload = makeReviewPayload();
    const draft = normalizePersistedRows([
      { templateKey: "tpl-1", slotId: 10, baseWord: "кот", word: "ДОМ", definition: "Правка" },
    ]);
    expect(buildEditableTemplateStates(payload.templates, mapPersistedRowsByTemplate(draft))[0].slots[0].word).toBe(
      "ДОМ",
    );
  });

  it("builds finalize payload for all templates and normalizes limits", () => {
    const payload = makeReviewPayload();
    const finalizePayload = buildFinalizePayload(
      payload,
      {
        "tpl-1": [
          {
            slotId: 10,
            word: "  дом ",
            definition: " Новый кот ",
            wordId: "500",
            opredId: "600",
            definitionOptions: [],
            availableImages: [],
            selectedImageId: "700",
            bookmarked: false,
          },
        ],
        "tpl-2": [
          {
            slotId: 11,
            word: "лиса",
            definition: "Лесная лиса",
            wordId: "101",
            opredId: "201",
            definitionOptions: [],
            availableImages: [],
            selectedImageId: null,
            bookmarked: false,
          },
        ],
      },
      { maxPerCell: 12.9, maxPerHalfCell: 99 },
    );

    expect(finalizePayload).toEqual({
      templates: [
        {
          key: "tpl-1",
          slots: [
            {
              slotId: 10,
              word: "ДОМ",
              definition: "Новый кот",
              wordId: "500",
              opredId: "600",
              imageId: "700",
            },
          ],
        },
        {
          key: "tpl-2",
          slots: [
            {
              slotId: 11,
              word: "ЛИСА",
              definition: "Лесная лиса",
              wordId: "101",
              opredId: "201",
              imageId: null,
            },
          ],
        },
      ],
      definitionLimits: {
        maxPerCell: 12,
        maxPerHalfCell: 99,
      },
    });
  });

  it("locks intersecting letters to the values already filled in the dialog", () => {
    const slot = {
      slotId: 4,
      r: 0,
      c: 0,
      dir: "down" as const,
      len: 6,
      cells: [
        [0, 0],
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
        [5, 0],
      ],
      word: "ГРОЗАА",
      wordId: "11",
      opredId: null,
      definition: "Гроза",
      definitionOptions: [{ opredId: null, text: "Гроза", difficulty: null }],
      isPhotoDefinition: false,
      availableImages: [],
      selectedImageId: null,
      intersections: [{ slotId: 1, index: 0, otherIndex: 0, row: 0, col: 0, letter: "Г" }],
      clueCell: null,
      startNumber: 4,
    };
    const rowsBySlotId = new Map([
      [
        1,
        {
          slotId: 1,
          word: "ГРАНИТ",
          definition: "Гранит",
          wordId: "10",
          opredId: null,
          definitionOptions: [],
          availableImages: [],
          selectedImageId: null,
        },
      ],
    ]);

    const fixedLetters = buildSlotFixedLetters(slot, rowsBySlotId);

    expect(fixedLetters).toEqual([{ index: 0, letter: "Г" }]);
    expect(buildSlotIntersectionMask(slot, rowsBySlotId)).toBe("Г.....");
    expect(wordMatchesFixedLetters("ГОРИЗО", fixedLetters)).toBe(true);
    expect(wordMatchesFixedLetters("АГУТИН", fixedLetters)).toBe(false);
  });
});

describe("photo area image selection", () => {
  it("drops an incompatible saved image when building the finalize payload", () => {
    const payload = makeReviewPayload();
    const slot = payload.templates[0]?.slots[0];
    if (!slot) throw new Error("Missing slot fixture");
    slot.isPhotoDefinition = true;
    slot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 3, maxCol: 3 };
    slot.selectedImageId = "700";
    const states = Object.fromEntries(
      buildEditableTemplateStates(payload.templates).map((template) => [template.key, template.slots]),
    );
    const result = buildFinalizePayload(payload, states, { maxPerCell: 30, maxPerHalfCell: 15 });
    expect(result.templates[0]?.slots[0]?.imageId).toBeNull();
  });
});

describe("photo hints for a dictionary definition", () => {
  it("prioritizes compatible images belonging to the selected definition and preserves manual choices", () => {
    const payload = makeReviewPayload();
    const template = payload.templates[0];
    const slot = template.slots[0];
    const image = slot.availableImages?.[0];
    if (!image) throw new Error("Missing word image fixture");
    slot.isPhotoDefinition = true;
    slot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 3, maxCol: 3 };
    const word = { ...image, width: 500, height: 500, aspectRatio: 1 };
    const recent = { ...word, id: "definition:8", opredId: "200" };
    const old = { ...word, id: "definition:7", opredId: "200" };
    const otherDefinition = { ...word, id: "definition:9", opredId: "201" };
    const incompatible = { ...recent, id: "definition:10", width: 400, aspectRatio: 0.8 };
    slot.availableImages = [word, otherDefinition, incompatible, recent, old];
    const row = buildEditableTemplateStates([template])[0].slots[0];
    expect(getReviewSlotImageGroups(row, slot.photoAreaBounds)).toEqual({
      definitionImages: [recent, old],
      wordImages: [word],
    });
    expect(resolveReviewSlotImageId({ ...row, selectedImageId: null }, slot.photoAreaBounds)).toBe(recent.id);
    expect(resolveReviewSlotImageId({ ...row, selectedImageId: word.id }, slot.photoAreaBounds)).toBe(word.id);
    expect(resolveReviewSlotImageId({ ...row, selectedImageId: recent.id, opredId: "201" }, slot.photoAreaBounds)).toBe(
      otherDefinition.id,
    );
    expect(resolveReviewSlotImageId({ ...row, selectedImageId: recent.id, opredId: null }, slot.photoAreaBounds)).toBe(
      word.id,
    );

    const drafts = mapPersistedRowsByTemplate([
      {
        templateKey: template.key,
        slotId: slot.slotId,
        word: slot.word,
        baseWord: slot.word,
        wordId: slot.wordId,
        definition: slot.definition,
        opredId: slot.opredId,
        imageId: old.id,
        bookmarked: false,
      },
    ]);
    const restored = buildEditableTemplateStates([template], drafts)[0];
    const final = buildFinalizePayload(
      { ...payload, templates: [template] },
      { [template.key]: restored.slots },
      {
        maxPerCell: 30,
        maxPerHalfCell: 15,
      },
    );
    expect(final.templates[0].slots[0].imageId).toBe(old.id);
  });
});
