import { buildClueEntries, buildClueLayouts } from "@megacross/cross-clues";
import {
  buildFsh,
  decodeExtendedScanwordArrow,
  decodeScanwordArrow,
  parseFshBytes,
  scanSlots,
  scanSlotsDetailed,
  validateSlotCoverage,
} from "@megacross/cross-format";
import { describe, expect, it } from "vitest";

type Coordinate = [row: number, col: number];

function fsh(type: string, cols: number, rows: number, bytes: readonly number[]): Uint8Array {
  const prefix = new TextEncoder().encode(`SHABLON  ${type}`);
  return Uint8Array.from([...prefix, 0x30 + cols, 0x30 + rows, ...bytes]);
}

function columns(records: number[][][]): number[] {
  const bytes: number[] = [];
  for (let col = 0; col < records[0].length; col += 1) {
    for (const row of records) bytes.push(...row[col]);
  }
  return bytes;
}

function ringRecords(
  rows: number,
  cols: number,
  [markerRow, markerCol]: Coordinate,
  ring: Coordinate[],
  index: number,
): number[] {
  const records = Array.from({ length: rows }, () => Array.from({ length: cols }, () => [2, 0xff]));
  for (const [row, col] of ring) records[row][col] = [1, 0xff];
  records[markerRow][markerCol] = [2, index];
  return columns(records);
}

describe("legacy FSH decoding", () => {
  it("preserves all arrow bits and the X5 comment", () => {
    const bytes = fsh("2", 3, 2, [2, 4, 0xd2, 4, 0x80, 1, 4, 0, 2, 3, 0, 0, 0, 0x41, 0xff, 0]);
    const embedded = Uint8Array.from([0xff, ...bytes, 0xff]);
    const grid = parseFshBytes(embedded.subarray(1, -1));

    expect(grid.data).toEqual(["#**", "↘*#"]);
    expect(grid.codes).toEqual([
      [2, 0x80, 0],
      [0xd2, 1, 2],
    ]);
    expect(grid.fsh).toMatchObject({ type: "2", comment: [0x41, 0xff, 0] });
    expect(decodeScanwordArrow(grid.codes[1][0])).toEqual([
      { cluePos: 1, dirKey: 8 },
      { cluePos: 1, dirKey: 6 },
    ]);
    expect(buildFsh(grid)).toEqual(bytes);
  });

  it.each([
    ["2", [0x04]],
    ["<", [0x03]],
    ["3", [0x30, 0x30]],
    ["3", [0x30, 0x30, 0x31, 0x01]],
    ["3", [0x30, 0x30, 0x31, 0x05, 0x04]],
    ["9", [0x30, 0x30, 0x30, 0x02]],
    ["F", [0x30, 0x30, 0x30, 0x01]],
    ["2", [0x01, 0x02, 0, 0]],
    ["2", [0x01, 0x02, 0, 0, 0, 0x41]],
  ] as const)("rejects truncated %s data (%j)", (type, bytes) => {
    expect(() => parseFshBytes(fsh(type, 1, 1, bytes))).toThrow(/truncat/iu);
  });

  it("rejects an unknown type even when the payload looks like a scanword", () => {
    expect(() => parseFshBytes(fsh("?", 1, 1, [1]))).toThrow(/unsupported template type/iu);
  });

  it("requires the American crossword to end after its last cell", () => {
    expect(() => parseFshBytes(fsh("<", 1, 1, [1, 1]))).toThrow(/trailing/iu);
  });
});

describe("American crossword slots", () => {
  it.each([
    {
      name: "right",
      rows: 1,
      cols: 4,
      bytes: [1, 3, 0x02, 1, 1],
      cells: [
        [
          [0, 0],
          [0, 1],
        ],
        [
          [0, 2],
          [0, 3],
        ],
      ],
    },
    {
      name: "left",
      rows: 1,
      cols: 4,
      bytes: [1, 1, 3, 0x08, 1],
      cells: [
        [
          [0, 0],
          [0, 1],
        ],
        [
          [0, 2],
          [0, 3],
        ],
      ],
    },
    {
      name: "bottom",
      rows: 4,
      cols: 1,
      bytes: [1, 3, 0x01, 1, 1],
      cells: [
        [
          [0, 0],
          [1, 0],
        ],
        [
          [2, 0],
          [3, 0],
        ],
      ],
    },
    {
      name: "top",
      rows: 4,
      cols: 1,
      bytes: [1, 1, 3, 0x04, 1],
      cells: [
        [
          [0, 0],
          [1, 0],
        ],
        [
          [2, 0],
          [3, 0],
        ],
      ],
    },
  ])("stops at a one-sided $name wall", ({ rows, cols, bytes: payload, cells }) => {
    const bytes = fsh("<", cols, rows, payload);
    const grid = parseFshBytes(bytes);
    const slots = scanSlots(grid);

    expect(slots.map((slot) => slot.cells)).toEqual(cells);
    expect(() => validateSlotCoverage(grid, slots)).not.toThrow();
    expect(buildFsh(grid)).toEqual(bytes);
  });

  it("reads mixed record lengths in column order", () => {
    const bytes = fsh("<", 3, 2, [1, 2, 1, 3, 0x06, 1, 2]);
    const grid = parseFshBytes(bytes);

    expect(grid.data).toEqual(["***", "#*#"]);
    expect(grid.fsh).toEqual({
      type: "<",
      wallMasks: [
        [0, 0, 0],
        [0, 0x06, 0],
      ],
    });
    expect(scanSlots(grid).map((slot) => slot.cells)).toEqual([
      [
        [0, 0],
        [0, 1],
        [0, 2],
      ],
    ]);
  });
});

describe("chainword slots", () => {
  it("starts at the header coordinates, shares the requested letters and stops before a repeat", () => {
    const records = [
      [
        [5, 2, 1],
        [5, 6, 6],
        [5, 6, 1],
      ],
      [
        [5, 4, 1],
        [5, 4, 1],
        [5, 8, 1],
      ],
    ];
    const bytes = fsh("3", 3, 2, [0x32, 0x31, 0x32, ...columns(records)]);
    const grid = parseFshBytes(bytes);
    const slots = scanSlots(grid);

    expect(grid.fsh).toMatchObject({ type: "3", startX: 2, startY: 1, overlap: 2 });
    expect(slots.map((slot) => slot.cells)).toEqual([
      [
        [1, 2],
        [0, 2],
        [0, 1],
        [0, 0],
      ],
      [
        [0, 1],
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    ]);
    expect(() => validateSlotCoverage(grid, slots)).not.toThrow();
    expect(buildFsh(grid)).toEqual(bytes);
  });

  it("includes a two-byte terminal cell", () => {
    const bytes = fsh("3", 2, 1, [0x30, 0x30, 0x31, 5, 4, 1, 1, 1]);
    const grid = parseFshBytes(bytes);

    expect(scanSlots(grid).map((slot) => slot.cells)).toEqual([
      [
        [0, 0],
        [0, 1],
      ],
    ]);
    expect(buildFsh(grid)).toEqual(bytes);
  });
});

describe("honeycomb slots", () => {
  const marker: Coordinate = [1, 1];
  const sixClockwise: Coordinate[] = [
    [1, 0],
    [0, 1],
    [0, 2],
    [1, 2],
    [2, 2],
    [2, 1],
  ];
  const sixCounterclockwise: Coordinate[] = [
    [0, 2],
    [0, 1],
    [1, 0],
    [2, 1],
    [2, 2],
    [1, 2],
  ];

  it.each([
    { mode: 0, direction: 0, index: 0, expected: sixClockwise },
    { mode: 1, direction: 1, index: 2, expected: [marker, ...sixCounterclockwise] },
    { mode: 2, direction: 1, index: 2, expected: [...sixCounterclockwise, marker] },
    { mode: 3, direction: 1, index: 2, expected: [marker, ...sixCounterclockwise, marker] },
  ])("traces a six-cell ring with inclusion mode $mode", ({ mode, direction, index, expected }) => {
    const bytes = fsh("9", 3, 3, [
      0x30,
      0x30 + direction,
      0x30 + mode,
      ...ringRecords(3, 3, marker, sixClockwise, index),
    ]);
    const grid = parseFshBytes(bytes);
    const slots = scanSlots(grid);

    expect(grid.fsh).toMatchObject({ type: "9", sourceRow: 0, ringDirection: direction, includeMarker: mode });
    expect(slots.map((slot) => slot.cells)).toEqual([expected]);
    expect(slots[0]?.len).toBe(expected.length);
    expect(() => validateSlotCoverage(grid, slots)).not.toThrow();
    expect(buildFsh(grid)).toEqual(bytes);
  });

  it("offsets the ring neighbors to the left of the marker on an even row", () => {
    const ring: Coordinate[] = [
      [2, 0],
      [1, 0],
      [1, 1],
      [2, 2],
      [3, 1],
      [3, 0],
    ];
    const bytes = fsh("9", 3, 4, [0x30, 0x30, 0x30, ...ringRecords(4, 3, [2, 1], ring, 0)]);

    expect(scanSlots(parseFshBytes(bytes)).map((slot) => slot.cells)).toEqual([ring]);
  });

  it("uses a one-based eight-cell index and wraps from 8 to 1", () => {
    const ring: Coordinate[] = [
      [1, 0],
      [0, 1],
      [0, 2],
      [1, 3],
      [2, 3],
      [3, 2],
      [3, 1],
      [2, 0],
    ];
    const bytes = fsh("F", 4, 4, [0x35, 0x30, 0x30, ...ringRecords(4, 4, marker, ring, 8)]);
    const grid = parseFshBytes(bytes);

    expect(grid.fsh).toMatchObject({ type: "F", sourceRow: 5 });
    expect(scanSlots(grid).map((slot) => slot.cells)).toEqual([[ring[7], ...ring.slice(0, 7)]]);
    expect(buildFsh(grid)).toEqual(bytes);
  });
});

describe("extended scanword FSH", () => {
  it.each([
    { axis: "down", shiftedBy: 0, flagged: false, flag: 0, positions: [2, 1, 4, 7, 9, 6, 3] },
    { axis: "right", shiftedBy: 3, flagged: false, flag: 0, positions: [2, 1, 4, 7, 9, 8, 3] },
    { axis: "down", shiftedBy: 0, flagged: true, flag: 0x40, positions: [8, 9, 6, 3, 1, 4, 7] },
    { axis: "right", shiftedBy: 3, flagged: true, flag: 0x80, positions: [8, 9, 6, 3, 2, 1, 7] },
  ])("decodes all neighbor offsets for $axis when flagged is $flagged", ({
    axis,
    shiftedBy,
    flagged,
    flag,
    positions,
  }) => {
    for (const [index, cluePos] of positions.entries()) {
      expect(decodeExtendedScanwordArrow(((index + 1) << shiftedBy) | flag)).toEqual([{ axis, flagged, cluePos }]);
    }
  });

  it.each([">", "C"])("reads each byte of the required X5 comment for type %s", (type) => {
    const comment = Array.from({ length: 257 }, (_, index) => index % 256);
    const bytes = fsh(type, 1, 1, [4, 0xff, 1, 1, 0, 0, ...comment]);
    const grid = parseFshBytes(bytes);

    expect(grid.codes).toEqual([[0xff]]);
    expect(grid.fsh).toMatchObject({ type, arrowCodes: [[0xff]], comment });
    expect(buildFsh(grid)).toEqual(bytes);
    expect(() => parseFshBytes(bytes.subarray(0, -1))).toThrow(/truncat/iu);
    expect(() => parseFshBytes(fsh(type, 1, 1, [1]))).toThrow(/truncat/iu);
  });

  it.each([0x48, 0x81, 0xc0])("rejects the flag without its axis at arrow byte %i", (arrow) => {
    expect(() => parseFshBytes(fsh(">", 1, 1, [4, arrow, 0, 0, 0, 0]))).toThrow(/flag/iu);
  });

  it("uses a single natural-order answer for two incoming clues", () => {
    const data = [
      [[2], [2], [2], [2], [2]],
      [[2], [4, 0x18], [1], [4, 0x98], [2]],
      [[2], [2], [2], [2], [2]],
    ];
    const grid = parseFshBytes(fsh(">", 5, 3, [...columns(data), 0, 0, 0, 0]));
    const slots = scanSlots(grid);
    const answer: Coordinate[] = [
      [1, 1],
      [1, 2],
      [1, 3],
    ];

    expect(slots).toHaveLength(1);
    expect(slots[0].cells).toEqual(answer);
    expect(slots[0].clueBindings).toEqual(
      expect.arrayContaining([
        { arrowR: 1, arrowC: 1, clueR: 1, clueC: 0, cluePos: 4, flagged: false },
        { arrowR: 1, arrowC: 3, clueR: 1, clueC: 4, cluePos: 6, flagged: true },
      ]),
    );
    const definitions = new Map([["ABC", "Definition"]]);
    const solved = ["#####", "#ABC#", "#####"];
    expect(buildClueEntries(grid, slots, solved, definitions).right).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ arrowC: 1, clueC: 0, word: "ABC", text: "Definition" }),
        expect.objectContaining({ arrowC: 3, clueC: 4, word: "ABC", text: "Definition" }),
      ]),
    );
    const layouts = buildClueLayouts(grid, slots, solved, definitions, {
      expand02Area: false,
      expandPairedClues: false,
    });
    expect(layouts.map(({ key, slotIds }) => ({ key, slotIds }))).toEqual(
      expect.arrayContaining([
        { key: "1,0", slotIds: [slots[0].id] },
        { key: "1,4", slotIds: [slots[0].id] },
      ]),
    );
  });

  it("represents both mirrored orientations as separate answers and keeps both clues", () => {
    const data = [[[2], [4, 0x18], [1], [4, 0x98], [2]]];
    const grid = parseFshBytes(fsh("C", 5, 1, [...columns(data), 0, 0, 0, 0]));
    const { slots, starts } = scanSlotsDetailed(grid);

    expect(slots).toHaveLength(2);
    const forward = slots.find((slot) => slot.c === 1);
    const reverse = slots.find((slot) => slot.c === 3);
    expect(forward?.cells.map(([, col]) => col)).toEqual([1, 2, 3]);
    expect(reverse?.cells.map(([, col]) => col)).toEqual([3, 2, 1]);
    expect(starts.map(({ c, dir, reversed }) => ({ c, dir, reversed: reversed ?? false }))).toEqual([
      { c: 1, dir: "right", reversed: false },
      { c: 3, dir: "right", reversed: true },
    ]);
    expect(buildClueEntries(grid, slots, ["#ABC#"], new Map()).right).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ clueC: 0, word: "ABC" }),
        expect.objectContaining({ clueC: 4, word: "CBA" }),
      ]),
    );
  });

  it("reverses only the flagged axis of a mirrored two-axis arrow", () => {
    const data = [
      [[2], [1], [2]],
      [[2], [4, 0x59], [1]],
      [[2], [2], [2]],
    ];
    const grid = parseFshBytes(fsh("C", 3, 3, [...columns(data), 0, 0, 0, 0]));
    const slots = scanSlots(grid);
    const solved = ["#A#", "#BC", "###"];
    const result = buildClueEntries(grid, slots, solved, new Map());

    expect(slots).toHaveLength(2);
    expect(result.down).toEqual([expect.objectContaining({ clueR: 2, clueC: 1, word: "BA" })]);
    expect(result.right).toEqual([expect.objectContaining({ clueR: 1, clueC: 0, word: "BC" })]);
    expect(() => validateSlotCoverage(grid, slots)).not.toThrow();
  });

  it("keeps the natural order of a mirrored run without an arrow", () => {
    const grid = parseFshBytes(fsh("C", 2, 1, [1, 1, 0, 0, 0, 0]));
    const slots = scanSlots(grid);

    expect(slots).toHaveLength(1);
    expect(slots[0].cells.map(([, col]) => col)).toEqual([0, 1]);
    expect(buildClueEntries(grid, slots, ["AB"], new Map())).toEqual({ down: [], right: [] });
  });
});

describe("plain-grid legacy FSH", () => {
  it("extracts the maximal straight answers of type 0 and rejects an arrow record", () => {
    const bytes = fsh("0", 3, 2, [1, 1, 1, 2, 1, 1]);
    const grid = parseFshBytes(bytes);

    expect(grid.data).toEqual(["***", "*#*"]);
    expect(
      scanSlots(grid)
        .map(({ len }) => len)
        .sort(),
    ).toEqual([2, 2, 3]);
    expect(buildFsh(grid)).toEqual(bytes);
    expect(() => parseFshBytes(fsh("0", 1, 1, [4, 0x08]))).toThrow();
  });

  it("preserves type 6 cells while requiring word paths to solve", () => {
    const bytes = fsh("6", 2, 2, [1, 2, 1, 1]);
    const grid = parseFshBytes(bytes);

    expect(grid.data).toEqual(["**", "#*"]);
    expect(buildFsh(grid)).toEqual(bytes);
    expect(() => scanSlots(grid)).toThrow(/path/iu);
    expect(() => parseFshBytes(fsh("6", 1, 1, [1, 2]))).toThrow(/trailing/iu);
  });

  it("reads the BI-2 header separately from the grid and preserves reserved bytes", () => {
    const reserved = Array.from({ length: 32 }, (_, index) => 0x80 + index);
    const bytes = fsh("L", 2, 2, [0x33, 0x32, ...reserved, 1, 2, 2, 1]);
    const grid = parseFshBytes(bytes);

    expect(grid.data).toEqual(["*#", "#*"]);
    expect(grid.fsh).toEqual({ type: "L", overlap: 3, clueWidth: 2, reserved });
    expect(buildFsh(grid)).toEqual(bytes);
    expect(() => scanSlots(grid)).toThrow(/path/iu);
    expect(() => parseFshBytes(bytes.subarray(0, 45))).toThrow(/truncat/iu);
    expect(() => parseFshBytes(bytes.subarray(0, -1))).toThrow(/truncat/iu);
  });
});
