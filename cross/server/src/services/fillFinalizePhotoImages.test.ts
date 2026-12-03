import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFinalSlotState, imageMatchesFinalSlot } from "./fillFinalizeService";

const slot = {
  slotId: 1,
  r: 1,
  c: 1,
  dir: "right" as const,
  len: 3,
  cells: [[1, 1], [1, 2], [1, 3]] as [number, number][],
  word: "КОТ",
  wordId: "10",
  opredId: "19",
  definition: "Домашнее животное",
  isPhotoDefinition: true,
  photoAreaBounds: { minRow: 0, minCol: 0, maxRow: 3, maxCol: 3 },
};
const template = {
  key: "definition-images",
  name: "1",
  grid: { rows: 0, cols: 0, data: [], marker: "", codes: [] },
  slots: [slot],
  clueGroups: [],
};

test("the SVG slot accepts a word image and images of its selected definition", () => {
  const definition = buildFinalSlotState(template, slot, { slotId: 1, imageId: "definition:23" });
  assert.equal(definition.state.imageId, "definition:23");
  assert.deepEqual(definition.errors, []);
  assert.equal(imageMatchesFinalSlot({ wordId: "10" }, definition.state), true);
  assert.equal(imageMatchesFinalSlot({ wordId: "10", opredId: "19" }, definition.state), true);
  assert.equal(imageMatchesFinalSlot({ wordId: "10", opredId: "20" }, definition.state), false);
  assert.equal(imageMatchesFinalSlot({ wordId: "11", opredId: "19" }, definition.state), false);

  const custom = buildFinalSlotState(template, slot, { slotId: 1, opredId: null, imageId: "definition:23" });
  assert.equal(custom.state.opredId, null);
  assert.equal(imageMatchesFinalSlot({ wordId: "10", opredId: "19" }, custom.state), false);

  const word = buildFinalSlotState(template, slot, { slotId: 1, imageId: "23" });
  assert.equal(word.state.imageId, "23");
  assert.deepEqual(word.errors, []);
});
