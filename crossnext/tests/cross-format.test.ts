import { readFileSync } from "node:fs";
import path from "node:path";
import {
  buildFsh,
  CLUE_MAP,
  type Grid,
  markerFor,
  parseFshBytes,
  SlotCoverageError,
  scanSlotsDetailed,
  validateSlotCoverage,
} from "@megacross/cross-format";
import { describe, expect, it } from "vitest";
import { buildEntries } from "../../cross/server/src/services/fillJobTemplateService";

describe("legacy double arrows", () => {
  it.each([
    [0x0c, 0x08, 0x04],
    [0x0f, 0x08, 0x07],
    [0x14, 0x10, 0x04],
    [0x17, 0x10, 0x07],
    [0x1f, 0x18, 0x07],
    [0x22, 0x20, 0x02],
    [0x25, 0x20, 0x05],
    [0x27, 0x20, 0x07],
    [0x2a, 0x28, 0x02],
    [0x2f, 0x28, 0x07],
    [0x3a, 0x38, 0x02],
    [0x3b, 0x38, 0x03],
    [0x3c, 0x38, 0x04],
  ])("round-trips code %i with both arrow components", (code, rightComponent, downComponent) => {
    const bytes = Buffer.concat([Buffer.from("SHABLON  233"), Buffer.from([2, 2, 2, 2, 4, code, 1, 2, 1, 2])]);
    const grid = parseFshBytes(bytes);
    const { starts, slots } = scanSlotsDetailed(grid);

    expect(grid.codes[1][1]).toBe(code);
    expect(CLUE_MAP[code]).toHaveLength(2);
    expect(CLUE_MAP[code].find(({ dirKey }) => dirKey === 6)).toEqual(CLUE_MAP[rightComponent][0]);
    expect(CLUE_MAP[code].find(({ dirKey }) => dirKey === 8)).toEqual(CLUE_MAP[downComponent][0]);
    expect(starts.map(({ r, c, dir }) => ({ r, c, dir }))).toEqual([
      { r: 1, c: 1, dir: "down" },
      { r: 1, c: 1, dir: "right" },
    ]);
    expect(() => validateSlotCoverage(grid, slots)).not.toThrow();
    expect(Buffer.from(buildFsh(grid))).toEqual(bytes);
  });
});

it("round-trips 0x07 as a single down arrow even when a right slot would fit", () => {
  const bytes = Buffer.concat([Buffer.from("SHABLON  233"), Buffer.from([2, 2, 2, 2, 4, 0x07, 1, 2, 1, 2])]);
  const grid = parseFshBytes(bytes);

  expect(grid.data[1][1]).toBe("↓");
  expect(scanSlotsDetailed(grid).starts.map(({ dir }) => dir)).toEqual(["down"]);
  expect(Buffer.from(buildFsh(grid))).toEqual(bytes);
});

describe("cross format v2", () => {
  it.each([1, 2] as const)("round-trips single-byte dimension boundaries in version %i", (version) => {
    for (const [rows, cols] of [
      [1, 79],
      [1, 80],
      [80, 1],
      [1, 207],
      [207, 1],
    ]) {
      const grid: Grid = {
        rows,
        cols,
        marker: markerFor(rows, cols, version),
        formatVersion: version,
        data: Array.from({ length: rows }, () => "*".repeat(cols)),
        codes: Array.from({ length: rows }, () => Array<number>(cols).fill(1)),
      };
      const bytes = buildFsh(grid);
      expect(bytes.slice(9, 12)).toEqual(new Uint8Array([version === 2 ? 0x53 : 0x32, 0x30 + cols, 0x30 + rows]));
      const parsed = parseFshBytes(bytes);
      expect(parsed.rows).toBe(rows);
      expect(parsed.cols).toBe(cols);
      expect(parsed.data).toEqual(grid.data);
    }
  });

  it("distinguishes a cutout from arrow 0x25 in the same SXY grid", () => {
    const grid: Grid = {
      rows: 3,
      cols: 7,
      marker: markerFor(3, 7, 2),
      formatVersion: 2,
      data: ["#######", "#↘**%**", "#######"],
      codes: [
        [2, 2, 2, 2, 2, 2, 2],
        [2, 0x25, 1, 1, 0x25, 1, 1],
        [2, 2, 2, 2, 2, 2, 2],
      ],
    };
    const bytes = buildFsh(grid);
    const parsed = parseFshBytes(bytes);
    expect(parsed.marker.startsWith("S")).toBe(true);
    expect(parsed.data[1][1]).toBe("↘");
    expect(parsed.data[1][4]).toBe("%");
    expect(parsed.codes).toEqual(grid.codes);
    expect(scanSlotsDetailed(parsed, { mode: "arrow", minLen: 3 }).slots[0]?.len).toBe(3);
  });

  it("rejects a cutout in legacy FSH", () => {
    const grid: Grid = { rows: 1, cols: 1, marker: markerFor(1, 1, 1), data: ["%"], codes: [[0x25]] };
    expect(() => buildFsh(grid)).toThrow(/legacy/u);
  });
});

describe("slot coverage validation", () => {
  it("rejects previously saved broken templates before starting a fill job", () => {
    const result = buildEntries([
      {
        key: "broken",
        name: "41985",
        sourceName: "41985.fsh",
        order: 0,
        path: path.resolve("tests/fixtures/41985-missing-arrow.fsh"),
      },
    ]);
    expect(result.entries).toEqual([]);
    expect(result.lengths).toEqual([]);
    expect(result.invalid).toEqual([
      { key: "broken", name: "41985", error: "Letter cells do not belong to any word: (1,13), (3,13)" },
    ]);
  });
  it("detects both uncovered cells in the original 41985 template", () => {
    const grid = parseFshBytes(readFileSync(path.resolve("tests/fixtures/41985-missing-arrow.fsh")));
    const slots = scanSlotsDetailed(grid).slots;
    try {
      validateSlotCoverage(grid, slots);
      expect.fail("Expected uncovered cells");
    } catch (error) {
      expect(error).toBeInstanceOf(SlotCoverageError);
      expect((error as SlotCoverageError).cells).toEqual([
        [0, 12],
        [2, 12],
      ]);
      expect((error as Error).message).toContain("(1,13), (3,13)");
    }
    grid.data[0] = `${grid.data[0].slice(0, 12)}↓${grid.data[0].slice(13)}`;
    grid.codes[0][12] = 0x03;
    expect(() => validateSlotCoverage(grid, scanSlotsDetailed(grid).slots)).not.toThrow();
  });

  it("accepts classic word runs, blocks and cutouts without arrows", () => {
    const grid: Grid = {
      rows: 1,
      cols: 7,
      marker: markerFor(1, 7),
      data: ["**#%***"],
      codes: [[1, 1, 2, 0x25, 1, 1, 1]],
    };
    expect(() => validateSlotCoverage(grid, scanSlotsDetailed(grid).slots)).not.toThrow();
  });

  it("rejects an isolated classic letter cell", () => {
    const grid: Grid = { rows: 1, cols: 4, marker: markerFor(1, 4), data: ["**#*"], codes: [[1, 1, 2, 1]] };
    expect(() => validateSlotCoverage(grid, scanSlotsDetailed(grid).slots)).toThrow("(1,4)");
  });
});
