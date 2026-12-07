import { readFileSync } from "node:fs";
import path from "node:path";
import { buildFsh, type Grid, markerFor } from "@megacross/cross-format";
import { expandIssueCutouts, issuePageGeometryProblem } from "@megacross/cross-format/issue-templates";
import { describe, expect, it } from "vitest";
import {
  issueCutoutFromCells,
  newIssuePage,
  placeIssuePictures,
  readIssueFsh,
  resizeIssueCutout,
} from "@/components/template-generator/issueEditorModel";

describe("issue editor imports", () => {
  it("imports a tagged spread as one grid with exact irregular cutouts and neighboring photos", () => {
    const grid: Grid = {
      rows: 8,
      cols: 9,
      marker: markerFor(8, 9),
      data: ["%%*******", "%********", "*********", "*######**", "*######**", "*######**", "*********", "********%"],
      codes: Array.from({ length: 8 }, () => Array<number>(9).fill(1)),
      photoAreas: [
        { id: 1, row: 3, col: 1, width: 3, height: 3 },
        { id: 2, row: 3, col: 4, width: 3, height: 3 },
      ],
    };
    const bytes = buildFsh(grid);
    const encoded = Buffer.from(bytes).toString("base64");
    const { page, numbers, needsReview } = readIssueFsh(bytes, "80-81_с вын.fsh", encoded);
    expect(numbers).toEqual({ pageFrom: 80, pageTo: 81 });
    expect(page).toMatchObject({
      pageFrom: 80,
      pageTo: 81,
      rows: 8,
      cols: 9,
      mode: "generate",
      placement: "source",
      source: { typeCode: "S", bytes: encoded },
      pictures: [
        { row: 3, col: 1, width: 3, height: 3 },
        { row: 3, col: 4, width: 3, height: 3 },
      ],
    });
    expect(needsReview).toBe(false);
    const cutoutCells = expandIssueCutouts(page.cutouts).sort(([r1, c1], [r2, c2]) => r1 - r2 || c1 - c2);
    expect(cutoutCells).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [7, 8],
    ]);
    expect(page.cutouts).toHaveLength(2);
  });

  it("flags an inferred legacy cutout for review and keeps its cells separate from the photo", () => {
    const bytes = readFileSync(path.resolve("../cross/server/scripts/fixtures/anchorless-edge-clusters/18-2026.fsh"));
    const { page, numbers, needsReview } = readIssueFsh(bytes, "18-2026.fsh", bytes.toString("base64"));
    expect(numbers).toBeNull();
    expect(needsReview).toBe(true);
    expect(page.pictures).toHaveLength(1);
    expect(expandIssueCutouts(page.cutouts)).toEqual(Array.from({ length: 6 }, (_, col) => [14, col + 5]));
  });

  it.each([
    1, 2,
  ] as const)("infers the stepped edge in untagged version %i without absorbing text blocks", (version) => {
    const data = ["###*###", "##***#↓", "*******", "*******", "#******", "#→*****", "******#"];
    const codes = data.map((row) => [...row].map((cell) => (cell === "↓" ? 0x02 : cell === "→" ? 0x18 : 1)));
    const bytes = buildFsh({ rows: 7, cols: 7, marker: markerFor(7, 7, version), data, codes });
    const { page, needsReview } = readIssueFsh(bytes, "5.fsh", "");
    const cutoutCells = expandIssueCutouts(page.cutouts).sort(([r1, c1], [r2, c2]) => r1 - r2 || c1 - c2);
    expect(cutoutCells).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 0],
      [1, 1],
    ]);
    expect(page.pictures).toEqual([]);
    expect(needsReview).toBe(true);
  });

  it.each([1, 2] as const)("recovers a version %i corner cutout beyond neighboring clue anchors", (version) => {
    const data = [
      "#####→******",
      "######******",
      "#####→******",
      "######******",
      "#####*******",
      ...Array<string>(7).fill("************"),
    ];
    // Both arrows point one row down to a clue cell just outside the corner.
    const codes = data.map((row) => [...row].map((cell) => (cell === "→" ? 0x30 : 1)));
    const bytes = buildFsh({ rows: 12, cols: 12, marker: markerFor(12, 12, version), data, codes });
    const { page, needsReview } = readIssueFsh(bytes, "5.fsh", "");
    expect(page.cutouts).toEqual([{ row: 0, col: 0, width: 5, height: 5 }]);
    expect(page.pictures).toEqual([]);
    expect(needsReview).toBe(true);
  });

  it("keeps an explicit SXY cutout without asking to review other edge cells", () => {
    const data = ["%******", "*******", "#→*****", "*******", "*****##"];
    const codes = data.map((row) => [...row].map((cell) => (cell === "→" ? 0x18 : 1)));
    const bytes = buildFsh({ rows: 5, cols: 7, marker: markerFor(5, 7), data, codes });
    const { page, needsReview } = readIssueFsh(bytes, "5.fsh", "");
    expect(expandIssueCutouts(page.cutouts)).toEqual([[0, 0]]);
    expect(needsReview).toBe(false);
  });

  it("ignores isolated edge padding around photos in an original legacy template", () => {
    const bytes = readFileSync(path.resolve("tests/fixtures/legacy-photo-areas/15x21/41687.fsh"));
    const { page } = readIssueFsh(bytes, "41687.fsh", "");
    expect(page.pictures).toHaveLength(2);
    expect(page.cutouts).toEqual([]);
  });

  it("shows the type-0 perimeter void and keeps the original when regeneration cannot preserve it", () => {
    const data = ["##*****", "#******", "***#***", "***##**", "*******", "******#"];
    const codes = data.map((row) => [...row].map((cell) => (cell === "#" ? 2 : 1)));
    const bytes = buildFsh({ rows: 6, cols: 7, marker: "076", data, codes });
    const { page, needsReview } = readIssueFsh(bytes, "5.fsh", "");
    const cutoutCells = expandIssueCutouts(page.cutouts).sort(([r1, c1], [r2, c2]) => r1 - r2 || c1 - c2);
    expect(cutoutCells).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [5, 6],
    ]);
    expect(page).toMatchObject({ puzzleType: "crossword", mode: "source", pictures: [] });
    expect(needsReview).toBe(false);
  });

  it("can regenerate a type-0 template whose black cells are all interior", () => {
    const data = ["*******", "*******", "***#***", "***##**", "*******", "*******"];
    const codes = data.map((row) => [...row].map((cell) => (cell === "#" ? 2 : 1)));
    const bytes = buildFsh({ rows: 6, cols: 7, marker: "076", data, codes });
    const { page, needsReview } = readIssueFsh(bytes, "5.fsh", "");
    expect(page).toMatchObject({ puzzleType: "crossword", mode: "generate", cutouts: [], pictures: [] });
    expect(needsReview).toBe(false);
  });

  it("leaves black blocks untouched in the legacy crossword variant", () => {
    const bytes = readFileSync(path.resolve("../cross/server/scripts/fixtures/non-scanword-edge/85.fsh"));
    const { page, needsReview } = readIssueFsh(bytes, "85.fsh", bytes.toString("base64"));
    expect(page).toMatchObject({ puzzleType: "crossword", mode: "source", cutouts: [], pictures: [] });
    expect(needsReview).toBe(false);
  });
});

describe("issue editor placement", () => {
  const center = { row: 5, col: 5, width: 4, height: 3 };
  const edge = { row: 0, col: 4, width: 3, height: 3 };
  const page = {
    ...newIssuePage(5),
    rows: 12,
    cols: 12,
    pictures: [edge, center],
    cutouts: [
      { row: 0, col: 0, width: 1, height: 1 },
      { row: 0, col: 11, width: 1, height: 1 },
      { row: 11, col: 0, width: 1, height: 1 },
    ],
  };

  it("pins the interior photo and uses the only available corner for the edge photo", () => {
    const placed = placeIssuePictures(page, "corners");
    expect(placed?.pictures).toEqual([{ ...edge, row: 9, col: 9 }, center]);
    expect(placed?.placement).toBe("corners");
    expect(page.pictures).toEqual([edge, center]);
  });

  it("reports that no corner fits when all four corners are occupied", () => {
    const blocked = { ...page, cutouts: [...page.cutouts, { row: 11, col: 11, width: 1, height: 1 }] };
    expect(issuePageGeometryProblem(blocked)).toBeUndefined();
    expect(placeIssuePictures(blocked, "corners")).toBeNull();
  });

  it("keeps the missing corner when resizing a stepped cutout", () => {
    const stepped = issueCutoutFromCells([
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
    const resized = resizeIssueCutout(stepped, { row: 2, col: 2, width: 4, height: 4 });
    const cells = expandIssueCutouts([resized]);
    expect(cells).toHaveLength(12);
    expect(cells).toContainEqual([5, 3]);
    expect(cells).not.toContainEqual([5, 4]);
  });
});
