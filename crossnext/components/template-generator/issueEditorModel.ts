import { detectFshTemplateAreas } from "@megacross/cross-clues";
import { parseFshBytes } from "@megacross/cross-format";
import {
  expandIssueCutouts,
  type IssueCell,
  type IssueCutout,
  type IssuePlacement,
  type IssueRect,
  type IssueTemplatePage,
  issuePageGeometryProblem,
  numbersFromIssueFileName,
} from "@megacross/cross-format/issue-templates";

export function newIssuePage(pageFrom: number, pageTo = pageFrom): IssueTemplatePage {
  return {
    pageFrom,
    pageTo,
    mode: "generate",
    rows: 23,
    cols: 31,
    puzzleType: "scanword",
    placement: "manual",
    cutouts: [],
    pictures: [],
  };
}

export function issueCutoutFromCells(cells: readonly IssueCell[]): IssueCutout {
  const row = Math.min(...cells.map(([r]) => r));
  const col = Math.min(...cells.map(([, c]) => c));
  const height = Math.max(...cells.map(([r]) => r)) - row + 1;
  const width = Math.max(...cells.map(([, c]) => c)) - col + 1;
  return {
    row,
    col,
    width,
    height,
    ...(width * height === cells.length ? {} : { cells: cells.map(([r, c]): IssueCell => [r - row, c - col]) }),
  };
}

export function readIssueFsh(bytes: Uint8Array, fileName: string, encoded: string) {
  const grid = parseFshBytes(bytes);
  const source = { name: fileName, bytes: encoded, typeCode: grid.marker[0] };
  const numbers = numbersFromIssueFileName(fileName);
  const page = newIssuePage(numbers?.pageFrom ?? 1, numbers?.pageTo);
  const isScanword = grid.templateType === "scanword";
  const isClassic = grid.templateTypeCode === "0";
  const { cutoutGroups, pictures, needsReview } = detectFshTemplateAreas(grid);
  Object.assign(page, {
    rows: grid.rows,
    cols: grid.cols,
    puzzleType: isScanword ? "scanword" : "crossword",
    placement: "source",
    mode: isScanword || isClassic ? "generate" : "source",
    cutouts: cutoutGroups.map(issueCutoutFromCells),
    pictures,
    source,
  } satisfies Partial<IssueTemplatePage>);
  if (page.mode === "generate" && issuePageGeometryProblem(page)) page.mode = "source";
  return { page, numbers, needsReview };
}

export function placeIssuePictures(
  page: IssueTemplatePage,
  mode: IssuePlacement,
  source = page.pictures,
): IssueTemplatePage | null {
  const fallback = { ...page, pictures: source, placement: mode };
  if (mode === "source" || mode === "manual" || !source.length)
    return issuePageGeometryProblem(fallback) ? null : fallback;
  if (
    issuePageGeometryProblem({ ...page, pictures: [] }) ||
    source.length > 20 ||
    source.some(({ width, height }) => width < 3 || height < 3 || width > page.cols || height > page.rows)
  )
    return null;
  const { rows, cols } = page;
  const blocked = new Set(expandIssueCutouts(page.cutouts).map(([r, c]) => r * cols + c));
  const areaKeys = ({ row, col, width, height }: IssueRect) => {
    const keys: number[] = [];
    for (let r = row; r < row + height; r += 1) for (let c = col; c < col + width; c += 1) keys.push(r * cols + c);
    return keys;
  };
  const pending = source
    .map((photo, index) => {
      const { row, col, width, height } = photo;
      const lastRow = rows - height;
      const lastCol = cols - width;
      const interior = row > 0 && col > 0 && row < lastRow && col < lastCol;
      const positions: IssueCell[] = [];
      if (mode === "corners" && interior) positions.push([row, col]);
      else if (mode === "corners") positions.push([0, 0], [0, lastCol], [lastRow, 0], [lastRow, lastCol]);
      else {
        for (let r = 0; r <= lastRow; r += 1) for (let c = 0; c <= lastCol; c += 1) positions.push([r, c]);
      }
      const candidates = positions
        .filter(([r, c]) => r >= 0 && c >= 0 && r <= lastRow && c <= lastCol)
        .map(([r, c]) => ({ row: r, col: c, width, height, order: Math.random() }))
        .sort((a, b) => a.order - b.order);
      return { index, candidates };
    })
    .sort((a, b) => a.candidates.length - b.candidates.length);
  const pictures = [...source];
  let remaining = 30_000;
  function place(index: number): boolean {
    if (index === pending.length) return true;
    const { candidates, index: pictureIndex } = pending[index];
    for (const { row, col, width, height } of candidates) {
      if (remaining-- <= 0) return false;
      const picture = { row, col, width, height };
      const keys = areaKeys(picture);
      if (keys.some((key) => blocked.has(key))) continue;
      pictures[pictureIndex] = picture;
      for (const key of keys) blocked.add(key);
      if (place(index + 1)) return true;
      for (const key of keys) blocked.delete(key);
    }
    return false;
  }
  return place(0) ? { ...page, pictures, placement: mode } : null;
}

export function resizeIssueCutout(area: IssueCutout, rect: IssueRect): IssueCutout {
  if (!area.cells || (area.width === rect.width && area.height === rect.height)) return { ...area, ...rect };
  const before = new Set(area.cells.map(([r, c]) => r * area.width + c));
  const cells: IssueCell[] = [];
  for (let r = 0; r < rect.height; r += 1)
    for (let c = 0; c < rect.width; c += 1) {
      const oldRow = Math.floor(((r + 0.5) * area.height) / rect.height);
      const oldCol = Math.floor(((c + 0.5) * area.width) / rect.width);
      if (before.has(oldRow * area.width + oldCol)) cells.push([r, c]);
    }
  return { ...rect, cells };
}
