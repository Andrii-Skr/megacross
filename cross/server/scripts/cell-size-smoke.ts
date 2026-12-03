import assert from "node:assert/strict";
import { scanSlotsDetailed } from "@megacross/cross-format";
import sharp from "sharp";
import type { Grid } from "../src/types";
import { buildAnswersOnlySvg } from "./answer-only-svg";
import { convertCluePtToSvgUnits } from "./clue-svg";
import { buildCrosswordSvg } from "./crossword-svg";
import { convertMmToCorelUnits, resolveSvgCellSizesMm } from "./svg-theme";

function buildGrid(templateTypeCode: "S" | "0"): Grid {
  return {
    rows: 1,
    cols: 1,
    data: ["*"],
    marker: `${templateTypeCode}11`,
    templateTypeCode,
    templateType: templateTypeCode === "0" ? "crossword" : "scanword",
    codes: [[0x01]],
  };
}

function assertCellWidth(svg: string, sizeMm: number): void {
  const expected = convertMmToCorelUnits(sizeMm);
  assert.match(svg, new RegExp(`<rect[^>]+width="${expected}" height="${expected}"`));
}

const templateCellSizeMm = 12.345;
const type0CellSizeMm = 7.125;
const answerCellSizeMm = 9.75;
const solved = ["А"];

assert.deepEqual(resolveSvgCellSizesMm(undefined), {
  templateCellSizeMm: 11,
  answerCellSizeMm: 10,
  type0CellSizeMm: 8.5,
});
assert.deepEqual(
  resolveSvgCellSizesMm({ templateCellSizeMm: 12.3456, answerCellSizeMm: 9.75, type0CellSizeMm: 7.125 }),
  { templateCellSizeMm: 12.346, answerCellSizeMm: 9.75, type0CellSizeMm: 7.125 },
);
assert.throws(() => resolveSvgCellSizesMm({ answerCellSizeMm: 0 }), /positive number/);
assert.throws(() => resolveSvgCellSizesMm({ type0CellSizeMm: Number.POSITIVE_INFINITY }), /positive number/);

const scanword = buildCrosswordSvg(buildGrid("S"), [], solved, new Map(), {
  style: "corel",
  arrowMode: "batch",
  arrowScale: 0.6,
  templateCellSizeMm,
  type0CellSizeMm,
});
assertCellWidth(scanword.svg, templateCellSizeMm);
assertCellWidth(scanword.svgRaw, templateCellSizeMm);

const crossword = buildCrosswordSvg(buildGrid("0"), [], solved, new Map(), {
  style: "corel",
  arrowMode: "batch",
  arrowScale: 0.6,
  templateCellSizeMm,
  type0CellSizeMm,
});
assertCellWidth(crossword.svg, type0CellSizeMm);
assertCellWidth(crossword.svgRaw, type0CellSizeMm);

const answers = buildAnswersOnlySvg(buildGrid("S"), solved, answerCellSizeMm);
assertCellWidth(answers, answerCellSizeMm);

const customAnswers = buildAnswersOnlySvg(buildGrid("S"), ["A"], 12, {
  familyName: "PinyonScript-Regular",
  fontFaceCss: "@font-face{font-family:'PinyonScript-Regular';src:url(data:font/ttf;base64,AA==)}",
});
assertCellWidth(customAnswers, 12);
assert.match(customAnswers, /font-family="PinyonScript-Regular"/);
assert.match(customAnswers, /data:font\/ttf;base64,AA==/);

const numberedGrid: Grid = {
  rows: 3,
  cols: 6,
  data: ["######", "##→**#", "######"],
  codes: [[0, 0, 0, 0, 0, 0], [0, 0x02, 0x18, 0, 0, 0], [0, 0, 0, 0, 0, 0]],
  marker: "000",
  templateType: "scanword",
  templateTypeCode: "2",
};
const { slots: numberedSlots } = scanSlotsDetailed(numberedGrid);
const digitPattern = /<text[^>]*font-family="Arial, Liberation Sans, sans-serif"[^>]*>8<\/text>/u;
const cellPattern = /<rect x="([^"]+)" y="([^"]+)" width="([^"]+)"[^>]*fill="#808080"\/>/u;

for (const style of ["default", "corel"] as const) {
  for (const cellMm of [6, 7, 11]) {
    const { svg, svgRaw } = buildCrosswordSvg(numberedGrid, numberedSlots, ["######", "##DOG#", "######"], new Map(), {
      style,
      arrowMode: "batch",
      arrowScale: 0.6,
      ...resolveSvgCellSizesMm({ templateCellSizeMm: cellMm }),
      numberedClues: new Map([["1,1", 8]]),
    });
    const label = `${style} ${cellMm} mm`;
    const digit = svgRaw.match(digitPattern)?.[0];
    const cell = svgRaw.match(cellPattern);
    assert.ok(digit && cell, label);
    assert.equal(svg.match(digitPattern)?.[0], digit, label);
    if (cellMm === 11) assert.ok(digit.includes(`font-size="${convertCluePtToSvgUnits(28.3, style)}"`), label);

    const [left, top, size] = cell.slice(1).map(Number);
    const cellPixels = 64;
    const rasterSize = cellPixels * 3;
    // Rasterize the emitted digit with one cell of space to detect spill in every direction.
    const rasterSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${rasterSize}" height="${rasterSize}" viewBox="${left - size} ${top - size} ${size * 3} ${size * 3}">${digit}</svg>`;
    const { data, info } = await sharp(Buffer.from(rasterSvg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let visible = 0;
    for (let pixel = 0; pixel < info.width * info.height; pixel++) {
      if (data[(pixel + 1) * info.channels - 1] <= 16) continue;
      const x = pixel % info.width;
      const y = Math.floor(pixel / info.width);
      assert.ok(x >= cellPixels && x < cellPixels * 2 && y >= cellPixels && y < cellPixels * 2, label);
      visible++;
    }
    assert.ok(visible > 0, label);
  }
}

console.log("cell-size-smoke: ok");
