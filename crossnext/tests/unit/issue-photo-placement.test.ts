import { findIssuePhotoPlacementConflicts, type IssueTemplatePage } from "@megacross/cross-format/issue-templates";
import { describe, expect, it } from "vitest";

type Geometry = Parameters<typeof findIssuePhotoPlacementConflicts>[0];
const photo = (row: number, col: number, width = 4, height = 4) => ({ row, col, width, height });
const page = (pictures: Geometry["pictures"], cutouts: Geometry["cutouts"] = []): Geometry => ({
  rows: 22,
  cols: 16,
  puzzleType: "scanword",
  pictures,
  cutouts,
});
const corner = { row: 0, col: 0, width: 10, height: 10 };

describe("two-cell passages alongside a fixed photo", () => {
  it.each([
    ["top", 2, 8],
    ["right", 10, 10],
    ["bottom", 16, 7],
    ["left", 12, 2],
  ] as const)("detects a four-cell photo side facing the %s edge", (side, row, col) => {
    expect(findIssuePhotoPlacementConflicts(page([photo(row, col)]))).toEqual([
      { pictureIndex: 0, side, boundary: "edge" },
    ]);
  });

  it("reports the correct photo index and each conflicting side", () => {
    expect(findIssuePhotoPlacementConflicts(page([photo(12, 7), photo(2, 2)]))).toEqual([
      { pictureIndex: 1, side: "top", boundary: "edge" },
      { pictureIndex: 1, side: "left", boundary: "edge" },
    ]);
  });

  it("uses the length of the facing side and requires exactly two empty cells", () => {
    for (const picture of [photo(12, 2, 3, 3), photo(12, 0), photo(12, 1), photo(12, 3)]) {
      expect(findIssuePhotoPlacementConflicts(page([picture]))).toEqual([]);
    }
    expect(findIssuePhotoPlacementConflicts(page([photo(12, 2)], [photo(12, 0, 1, 1)]))).toEqual([]);
  });

  it("detects a full cutout wall closed by the page edge or by another cutout cell", () => {
    expect(findIssuePhotoPlacementConflicts(page([photo(0, 12)], [corner]))).toEqual([
      { pictureIndex: 0, side: "left", boundary: "cutout" },
    ]);
    expect(findIssuePhotoPlacementConflicts(page([photo(4, 12)], [corner]))).toEqual([
      { pictureIndex: 0, side: "left", boundary: "cutout" },
    ]);
  });

  it.each([
    ["top", photo(5, 5, 5, 1)],
    ["right", photo(7, 12, 1, 5)],
    ["bottom", photo(14, 5, 5, 1)],
    ["left", photo(7, 3, 1, 5)],
  ] as const)("detects a continuous cutout wall on the %s, including its leading diagonal", (side, wall) => {
    expect(findIssuePhotoPlacementConflicts(page([photo(8, 6)], [wall]))).toEqual([
      { pictureIndex: 0, side, boundary: "cutout" },
    ]);
  });

  it("leaves the filled 2-by-2 passage and an open leading diagonal available", () => {
    // 57 distinct words filled the 16×22 template with the photo at (8,12).
    expect(findIssuePhotoPlacementConflicts(page([photo(8, 12)], [corner]))).toEqual([]);
    const aligned = { row: 4, col: 8, width: 2, height: 4 };
    expect(findIssuePhotoPlacementConflicts(page([photo(4, 12)], [aligned]))).toEqual([]);
  });

  it("uses actual cutout cells and recognizes a five-cell wall with no external extension", () => {
    const wall = { row: 4, col: 9, width: 1, height: 5 };
    const picture = photo(4, 12, 4, 5);
    expect(findIssuePhotoPlacementConflicts(page([picture], [wall]))).toEqual([
      { pictureIndex: 0, side: "left", boundary: "cutout" },
    ]);
    const incomplete = {
      ...wall,
      cells: [
        [0, 0],
        [1, 0],
        [3, 0],
        [4, 0],
      ],
    } satisfies IssueTemplatePage["cutouts"][number];
    expect(findIssuePhotoPlacementConflicts(page([picture], [incomplete]))).toEqual([]);
  });

  it("does not apply scanword arrow constraints to classic crosswords", () => {
    expect(findIssuePhotoPlacementConflicts({ ...page([photo(12, 2)]), puzzleType: "crossword" })).toEqual([]);
  });
});
