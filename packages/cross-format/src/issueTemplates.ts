export type IssueCell = [row: number, col: number];
export type IssueRect = { row: number; col: number; width: number; height: number };
export type IssueCutout = IssueRect & { cells?: IssueCell[] };
export type IssuePlacement = "source" | "corners" | "random" | "manual";
export const ISSUE_REVIEW_NOTICES = ["inferred", "placement", "source"] as const;
export type IssueReviewNotice = (typeof ISSUE_REVIEW_NOTICES)[number];

export type IssueTemplatePage = {
  pageFrom: number;
  pageTo: number;
  mode: "generate" | "source" | "skip";
  rows: number;
  cols: number;
  puzzleType: "scanword" | "crossword";
  placement: IssuePlacement;
  reviewNotices?: IssueReviewNotice[];
  cutouts: IssueCutout[];
  pictures: IssueRect[];
  source?: { id?: string; name: string; bytes?: string; typeCode: string };
};

export type IssueTemplate = { version: 1; pageCount: number; pages: IssueTemplatePage[] };
export type IssueGenerationRequest = {
  layout: IssueTemplate;
  dictionaryFilterId?: number | null;
  generatorMode?: "optimal" | "standard";
  seed?: string | number | null;
};

export const ISSUE_GRID_MIN = 5;
export const ISSUE_GRID_MAX = 40;
export const ISSUE_PICTURE_MAX = 20;
// The first page number is stored as a PostgreSQL integer result ordinal.
export const ISSUE_PAGE_MAX = 2_147_483_647;

type IssuePageNumbers = Pick<IssueTemplatePage, "pageFrom" | "pageTo">;
export type IssueProblemCode =
  | "pageNumber"
  | "pageOverlap"
  | "dimensions"
  | "classicRegions"
  | "bounds"
  | "overlap"
  | "photoSize"
  | "photoCount"
  | "missingSource"
  | "emptyIssue";
export type IssueProblem = { pageKey?: string; code: IssueProblemCode };

export function issuePageKey({ pageFrom, pageTo }: IssuePageNumbers): string {
  return pageFrom === pageTo ? String(pageFrom) : `${pageFrom}-${pageTo}`;
}

export function issueFileName(page: IssuePageNumbers): string {
  return `${issuePageKey(page)}.fsh`;
}

export function numbersFromIssueFileName(fileName: string): IssuePageNumbers | null {
  const match = /^(\d+)(?:-(\d+))?(?:_.+)?\.fsh$/iu.exec(fileName);
  if (!match) return null;
  const pageFrom = Number(match[1]);
  const pageTo = match[2] === undefined ? pageFrom : Number(match[2]);
  return issuePageNumbersValid({ pageFrom, pageTo }) ? { pageFrom, pageTo } : null;
}

function issuePageNumberValid(number: number): boolean {
  return Number.isInteger(number) && number >= 1 && number <= ISSUE_PAGE_MAX;
}

export function issuePageNumbersValid({ pageFrom, pageTo }: IssuePageNumbers): boolean {
  return (
    issuePageNumberValid(pageFrom) && issuePageNumberValid(pageTo) && (pageTo === pageFrom || pageTo === pageFrom + 1)
  );
}

export function issueAreaCells(area: IssueCutout): IssueCell[] {
  if (area.cells) return area.cells.map(([row, col]) => [area.row + row, area.col + col]);
  const result: IssueCell[] = [];
  for (let row = area.row; row < area.row + area.height; row += 1) {
    for (let col = area.col; col < area.col + area.width; col += 1) result.push([row, col]);
  }
  return result;
}

export function expandIssueCutouts(cutouts: readonly IssueCutout[]): IssueCell[] {
  return cutouts.flatMap(issueAreaCells);
}

export type IssuePhotoPlacementConflict = {
  pictureIndex: number;
  side: "top" | "right" | "bottom" | "left";
  boundary: "edge" | "cutout";
};

export function findIssuePhotoPlacementConflicts({
  rows,
  cols,
  pictures,
  cutouts,
  puzzleType,
}: Pick<IssueTemplatePage, "rows" | "cols" | "pictures" | "cutouts" | "puzzleType">): IssuePhotoPlacementConflict[] {
  if (puzzleType !== "scanword" || !pictures.length) return [];
  if (![rows, cols].every((v) => Number.isInteger(v) && v > 0 && v <= ISSUE_GRID_MAX)) return [];

  const occupied: ("picture" | "cutout" | undefined)[] = new Array(rows * cols);
  const inBounds = (r: number, c: number) => r >= 0 && r < rows && c >= 0 && c < cols;
  for (const [kind, areas] of [
    ["cutout", cutouts],
    ["picture", pictures],
  ] as const) {
    for (const area of areas) {
      if (area.width > cols || area.height > rows) return [];
      for (const [r, c] of issueAreaCells(area)) {
        if (inBounds(r, c)) occupied[r * cols + c] = kind;
      }
    }
  }

  const conflicts: IssuePhotoPlacementConflict[] = [];
  for (const [pictureIndex, { row, col, height, width }] of pictures.entries()) {
    // Walk left to right or top to bottom, as the words themselves do.
    const sides = [
      { side: "top", r: row, c: col, dr: -1, dc: 0, length: width },
      { side: "right", r: row, c: col + width - 1, dr: 0, dc: 1, length: height },
      { side: "bottom", r: row + height - 1, c: col, dr: 1, dc: 0, length: width },
      { side: "left", r: row, c: col, dr: 0, dc: -1, length: height },
    ] as const;
    for (const { side, r, c, dr, dc, length } of sides) {
      if (length < 4) continue;
      const cell = (along: number, depth: number) => {
        const y = r + (dc === 0 ? 0 : along) + dr * depth;
        const x = c + (dr === 0 ? 0 : along) + dc * depth;
        return inBounds(y, x) ? occupied[y * cols + x] : "edge";
      };
      const boundary = cell(0, 3);
      if (boundary !== "edge" && boundary !== "cutout") continue;
      let along = 0;
      while (along < length && !cell(along, 1) && !cell(along, 2) && cell(along, 3) === boundary) along++;
      if (along !== length) continue;

      // The photo forces a line of letters. In four adjoining rows (or
      // columns) at most one transverse two-letter word is allowed; it must
      // cross twice. The remaining clue cells cannot all own distinct starts.
      // At the start of a four-cell cutout wall, a diagonal start around its
      // corner can escape that argument. A fifth wall cell closes this route.
      if (boundary === "cutout" && length === 4) {
        const before = cell(-1, 3);
        if (before !== "cutout" && before !== "edge") continue;
      }
      conflicts.push({ pictureIndex, side, boundary });
    }
  }
  return conflicts;
}

export function issuePageGeometryProblem(page: IssueTemplatePage): IssueProblemCode | undefined {
  const { rows, cols, pictures, cutouts, puzzleType } = page;
  if (![rows, cols].every((side) => Number.isInteger(side) && side >= ISSUE_GRID_MIN && side <= ISSUE_GRID_MAX)) {
    return "dimensions";
  }
  if (puzzleType === "crossword" && (pictures.length || cutouts.length)) return "classicRegions";
  if (pictures.length > ISSUE_PICTURE_MAX) return "photoCount";
  if (pictures.some(({ width, height }) => width < 3 || height < 3)) return "photoSize";

  const occupied = new Set<number>();
  for (const area of [...cutouts, ...pictures]) {
    const { row, col, width, height, cells } = area as IssueCutout;
    if (
      ![row, col, width, height].every(Number.isInteger) ||
      row < 0 ||
      col < 0 ||
      width < 1 ||
      height < 1 ||
      row + height > rows ||
      col + width > cols ||
      (cells &&
        (!cells.length ||
          cells.some(
            ([r, c]) => !Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= height || c >= width,
          )))
    ) {
      return "bounds";
    }
    for (const [r, c] of issueAreaCells(area)) {
      const key = r * cols + c;
      if (occupied.has(key)) return "overlap";
      occupied.add(key);
    }
  }
}

export function validateIssueTemplate(layout: IssueTemplate): IssueProblem[] {
  const problems: IssueProblem[] = [];
  const pages = [...layout.pages].sort((a, b) => a.pageFrom - b.pageFrom);
  const validPageCount = issuePageNumberValid(layout.pageCount);
  if (!validPageCount) problems.push({ code: "pageNumber" });
  let previousEnd = 0;
  for (const page of pages) {
    const { pageFrom, pageTo, mode, source } = page;
    const pageKey = issuePageKey(page);
    if (!issuePageNumbersValid(page) || (validPageCount && pageTo > layout.pageCount)) {
      problems.push({ pageKey, code: "pageNumber" });
      continue;
    }
    if (pageFrom <= previousEnd) problems.push({ pageKey, code: "pageOverlap" });
    previousEnd = Math.max(previousEnd, pageTo);
    if (mode === "skip") continue;
    if (mode === "source") {
      if (!source?.id && !source?.bytes) problems.push({ pageKey, code: "missingSource" });
      continue;
    }
    const code = issuePageGeometryProblem(page);
    if (code) problems.push({ pageKey, code });
  }
  if (!pages.some(({ mode }) => mode !== "skip")) problems.push({ code: "emptyIssue" });
  return problems;
}
