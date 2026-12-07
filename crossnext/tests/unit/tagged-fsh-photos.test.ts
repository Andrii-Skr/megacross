// @vitest-environment node
import { buildClueLayouts, buildPhotoAreaBoundsBySlotId } from "@megacross/cross-clues";
import { buildFsh, type Grid, markerFor, parseFshBytes, scanSlotsDetailed } from "@megacross/cross-format";
import { describe, expect, it } from "vitest";
import { buildCrosswordSvg } from "../../../cross/server/scripts/crossword-svg";

const adjacentPhotoGrid: Grid = {
  rows: 4,
  cols: 8,
  marker: markerFor(4, 8),
  data: ["#######%", "######↓%", "######*%", "#→*#→*##"],
  codes: [
    [2, 2, 2, 2, 2, 2, 2, 0x25],
    [2, 2, 2, 2, 2, 2, 0x01, 0x25],
    [2, 2, 2, 2, 2, 2, 1, 0x25],
    [2, 0x10, 1, 2, 0x10, 1, 2, 2],
  ],
  photoAreas: [
    { id: 0x123, row: 0, col: 0, width: 3, height: 3 },
    { id: 6, row: 0, col: 3, width: 3, height: 3 },
  ],
};

function wireFile(marker: string, body: number[]): Uint8Array {
  return Uint8Array.from([...new TextEncoder().encode(`SHABLON  ${marker}`), ...body]);
}

describe("SXY photo tags", () => {
  it("round-trips touching photos and preserves distinct clue and cutout codes", () => {
    const bytes = buildFsh(adjacentPhotoGrid);
    expect(bytes.subarray(12, 15)).toEqual(Uint8Array.of(0x26, 0x23, 0x01));
    const grid = parseFshBytes(bytes);
    expect(grid.data).toEqual(adjacentPhotoGrid.data);
    expect(grid.codes[0]).toEqual([0x26, 0x26, 0x26, 0x26, 0x26, 0x26, 0x02, 0x25]);
    expect(grid.photoAreas).toEqual([adjacentPhotoGrid.photoAreas?.[1], adjacentPhotoGrid.photoAreas?.[0]]);
    expect(buildFsh(grid)).toEqual(bytes);
  });

  it("keeps adjacent areas separate when attaching clues and rendering images", () => {
    const grid = parseFshBytes(buildFsh(adjacentPhotoGrid));
    const { slots } = scanSlotsDetailed(grid);
    const solved = ["#######%", "######C%", "######C%", "#AA#BB##"];
    const definitions = new Map([
      ["AA", "First photo"],
      ["BB", "Second photo"],
      ["CC", "Text clue"],
    ]);

    expect([...buildPhotoAreaBoundsBySlotId(grid, slots, grid.data, new Map())]).toEqual([
      [1, { minRow: 0, minCol: 0, maxRow: 2, maxCol: 2 }],
      [2, { minRow: 0, minCol: 3, maxRow: 2, maxCol: 5 }],
    ]);
    const layouts = buildClueLayouts(grid, slots, solved, definitions);
    expect(layouts.map(({ key, areaCells }) => [key, areaCells.length])).toEqual([
      ["0,6", 1],
      ["2,0", 9],
      ["2,3", 9],
    ]);
    const { svg } = buildCrosswordSvg(grid, slots, solved, definitions, {
      style: "default",
      arrowMode: "export",
      arrowScale: 1,
      templateCellSizeMm: 8,
      type0CellSizeMm: 8,
      photoClues: [
        { clueKey: "2,0", href: "/first.png" },
        { clueKey: "2,3", href: "/second.png" },
      ],
    });
    expect(svg.match(/<image href="\/(?:first|second)\.png"/gu)).toEqual([
      '<image href="/first.png"',
      '<image href="/second.png"',
    ]);
  });

  it.each([
    ["S11", [0x26, 1], /truncated/u],
    ["S11", [0x26, 0, 0], /invalid photo ID/u],
    ["S31", [0x26, 1, 0, 2, 0x26, 1, 0], /filled rectangle/u],
    ["211", [0x26, 1, 0], /unexpected byte/u],
  ] as const)("rejects malformed photo records in %s", (marker, body, error) => {
    expect(() => parseFshBytes(wireFile(marker, [...body]))).toThrow(error);
  });

  it("rejects overlapping areas and photo areas on legacy export", () => {
    const photos = adjacentPhotoGrid.photoAreas ?? [];
    const overlap = { id: 2, row: 0, col: 2, width: 2, height: 3 };
    expect(() => buildFsh({ ...adjacentPhotoGrid, photoAreas: [...photos, overlap] })).toThrow(/overlaps/u);
    expect(() => buildFsh({ ...adjacentPhotoGrid, marker: markerFor(4, 8, 1) })).toThrow(/only valid in SXY/u);
  });
});
