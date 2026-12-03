import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveDefinitionConflicts } from "./fillDefinitionConflicts";
import type { ReviewSlot, ReviewTemplate } from "./fillJobReviewService";

function slot(id: number, definition: string): ReviewSlot {
  return {
    slotId: id,
    r: 0,
    c: 0,
    dir: "right",
    len: 0,
    cells: [],
    word: `word-${id}`,
    wordId: String(id),
    opredId: String(id),
    definition,
    definitionOptions: [{ opredId: String(id), text: definition }],
    isPhotoDefinition: false,
    photoAreaBounds: null,
    availableImages: [],
    selectedImageId: null,
    intersections: [],
    clueCell: null,
    startNumber: null,
  };
}

function template(key: string, slots: ReviewSlot[]): ReviewTemplate {
  return {
    key, name: key, sourceName: key, path: "", order: 0, language: "ru", langId: 3,
    grid: { rows: 0, cols: 0, data: [], marker: "", codes: [] },
    slots, clueGroups: [], startPositions: [],
  };
}

test("moves the previous owner when a duplicate slot has no other eligible definition", async () => {
  const first = slot(1, "город в Германии");
  const second = slot(2, "Город в Германии");
  const replacement = { opredId: "11", text: "бальнеокурорт Германии" };
  const resolved = await resolveDefinitionConflicts(
    [template("first", [first]), template("second", [second])],
    async () => new Map([["1", [replacement]]]),
  );
  assert.equal(resolved, 1);
  assert.equal(first.definition, replacement.text);
  assert.equal(first.opredId, replacement.opredId);
  assert.ok(first.definitionOptions.some((option) => option.opredId === replacement.opredId));
  assert.equal(second.definition, "Город в Германии");
});

test("measures the combined clue length after all moves in a chain", async () => {
  const first = slot(1, "X");
  const other = slot(2, "YYYYYY");
  const duplicate = slot(3, "X");
  const shared = template("shared", [first, other]);
  shared.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [1, 2], areaCellCount: 1 }];
  const resolved = await resolveDefinitionConflicts(
    [shared, template("other", [duplicate])],
    async () => new Map([
      ["1", [{ opredId: "11", text: "YYYYYY" }]],
      ["2", [{ opredId: "21", text: "LONG" }, { opredId: "22", text: "OK" }]],
    ]),
    { maxPerCell: 8, maxPerHalfCell: 6 },
  );
  assert.equal(resolved, 1);
  assert.equal(first.definition, "YYYYYY");
  assert.equal(other.definition, "OK");
  assert.equal(duplicate.definition, "X");
});

test("checks another duplicate when the first path to a shared owner exceeds the clue budget", async () => {
  for (const sharedFirst of [false, true]) {
    const first = slot(1, "X");
    const second = slot(2, "X");
    const holder = slot(3, "YYYYYY");
    const fixed = slot(4, "ZZZZZ");
    const single = template("single", [first]);
    const shared = template("shared", [second, fixed]);
    shared.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [2, 4], areaCellCount: 1 }];
    const inputs = sharedFirst ? [shared, single] : [single, shared];
    const resolved = await resolveDefinitionConflicts(
      [...inputs, template("holder", [holder])],
      async () => new Map([
        ["1", [{ opredId: "11", text: "YYYYYY" }]],
        ["2", [{ opredId: "21", text: "YYYYYY" }]],
        ["3", [{ opredId: "31", text: "OK" }]],
      ]),
      { maxPerCell: 8, maxPerHalfCell: 6 },
    );
    assert.equal(resolved, 1);
    assert.deepEqual([first.definition, second.definition, holder.definition, fixed.definition], ["YYYYYY", "X", "OK", "ZZZZZ"]);
  }
});

test("can revisit a common owner through a shorter alternative from the same slot", async () => {
  const root = slot(1, "X");
  const fixed = slot(2, "ZZZZZ");
  const longer = slot(3, "AAAAAA");
  const shorter = slot(4, "BB");
  const middle = slot(5, "CCCC");
  const protectedDuplicate = slot(6, "X");
  protectedDuplicate.selectedImageId = "definition:19";
  const shared = template("shared", [root, fixed]);
  shared.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [1, 2], areaCellCount: 1 }];
  const resolved = await resolveDefinitionConflicts(
    [shared, template("other", [longer, shorter, middle, protectedDuplicate])],
    async () => new Map([
      ["1", [{ opredId: "11", text: "AAAAAA" }, { opredId: "12", text: "BB" }]],
      ["3", [{ opredId: "31", text: "CCCC" }]],
      ["4", [{ opredId: "41", text: "CCCC" }]],
      ["5", [{ opredId: "51", text: "OK" }]],
    ]),
    { maxPerCell: 8, maxPerHalfCell: 6 },
  );
  assert.equal(resolved, 1);
  assert.deepEqual([root.definition, longer.definition, shorter.definition, middle.definition], ["BB", "AAAAAA", "CCCC", "OK"]);
});

test("keeps a conflict intact when its only alternative would change a protected definition", async () => {
  const first = slot(1, "X");
  first.selectedImageId = "definition:19";
  const second = slot(2, "X");
  const before = structuredClone([first, second]);
  const resolved = await resolveDefinitionConflicts(
    [template("first", [first]), template("second", [second])],
    async () => new Map([["1", [{ opredId: "11", text: "Y" }]]]),
  );
  assert.equal(resolved, 0);
  assert.deepEqual([first, second], before);
});

test("shortens an oversized clue by moving the current owner of a fitting definition", async () => {
  const oversized = slot(1, "длинная подсказка");
  const holder = slot(2, "часть");
  const first = template("first", [oversized]);
  first.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [1], areaCellCount: 1 }];
  const second = template("second", [holder]);
  second.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [2], areaCellCount: 1 }];
  const words = [oversized.word, holder.word];
  const resolved = await resolveDefinitionConflicts(
    [first, second],
    async () => new Map([
      ["1", [{ opredId: "11", text: "часть" }]],
      ["2", [{ opredId: "21", text: "иной" }]],
    ]),
    { maxPerCell: 10, maxPerHalfCell: 5 },
    undefined,
    true,
  );
  assert.equal(resolved, 1);
  assert.equal(oversized.definition, "часть");
  assert.equal(holder.definition, "иной");
  assert.deepEqual([oversized.word, holder.word], words);
});

test("keeps a shared clue intact when shortening it would still exceed the combined limit", async () => {
  const first = slot(1, "XXXXXXXXX");
  const other = slot(2, "YYYYYYY");
  other.selectedImageId = "definition:19";
  const shared = template("shared", [first, other]);
  shared.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [1, 2], areaCellCount: 1 }];
  const before = structuredClone(shared);
  const resolved = await resolveDefinitionConflicts(
    [shared],
    async () => new Map([
      ["1", [{ opredId: "11", text: "SHORT" }]],
      ["2", [{ opredId: "21", text: "OK" }]],
    ]),
    { maxPerCell: 10, maxPerHalfCell: 8 },
    undefined,
    true,
  );
  assert.equal(resolved, 0);
  assert.deepEqual(shared, before);
});
