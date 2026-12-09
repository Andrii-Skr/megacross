import type { Grid, Slot } from "./types";

export { CLUE_MAP } from "@megacross/cross-format";

import { CLUE_MAP, decodeScanwordArrow, type GridPhotoArea, scanSlotsDetailed } from "@megacross/cross-format";
export {
  getMissingNumberedClueNumbers,
  hasDuplicateNumberedClueWords,
  isNumberedClueNumber,
  normalizeNumberedClueSetup,
  NUMBERED_CLUE_NUMBERS,
  type NumberedClueSetup,
  type NumberedClueWord,
} from "./numberedClues";

export function buildNumberedClueCells(grid: Grid, slots: Slot[]): Map<number, ClueLayout> {
  const result = new Map<number, ClueLayout>();
  if (grid.templateType !== "scanword") return result;
  const definitions = new Map<string, string>();
  const photoAreas = buildPhotoAreaBoundsBySlotId(grid, slots, grid.data, definitions);
  for (const layout of buildClueLayouts(grid, slots, grid.data, definitions)) {
    const { row, col } = layout;
    if (row === 0 || col === 0 || row === grid.rows - 1 || col === grid.cols - 1) continue;
    const [slotId] = layout.slotIds;
    if (slotId === undefined || layout.slotIds.length !== 1 || layout.areaCells.length !== 1 ||
        layout.clusterCells?.length || photoAreas.has(slotId)) continue;
    result.set(slotId, layout);
  }
  return result;
}
export type ClueEntry = {
  arrowR: number;
  arrowC: number;
  clueR: number;
  clueC: number;
  cluePos: number;
  dir: "down" | "right";
  word: string;
  text: string;
};

export type ClueLayout = {
  key: string;
  row: number;
  col: number;
  slotIds: number[];
  definitionSlotIds: number[];
  areaCells: Array<[number, number]>;
  areaKind?: "paired";
  clusterCells?: Array<[number, number]>;
  text: string;
};

/** Find legacy corner cutouts and unanchored strips on the outside edge. */
export function findAnchorlessEdgeClusterCells(grid: Grid, layouts: readonly ClueLayout[]): Array<[number, number]> {
  if (grid.templateType !== "scanword" || grid.photoAreas?.length) return [];
  const occupied = new Set<string>();
  for (const layout of layouts) {
    occupied.add(layout.key);
    for (const [row, col] of layout.areaCells) occupied.add(`${row},${col}`);
    for (const [row, col] of layout.clusterCells ?? []) occupied.add(`${row},${col}`);
  }

  const cornerCells = layouts.length ? findLegacyCornerCutoutCells(grid, new Set(layouts.map(({ key }) => key))) : [];
  const cornerByKey = new Map(cornerCells.map((cell) => [cell.join(","), cell] as const));
  const cutout = new Map(cornerByKey);
  const collectRuns = (length: number, cellAt: (index: number) => [number, number]) => {
    let run: Array<[number, number]> = [];
    const flush = () => {
      if (run.length >= 4) {
        for (const [row, col] of run) cutout.set(`${row},${col}`, [row, col]);
      }
      run = [];
    };
    for (let index = 0; index < length; index += 1) {
      const [row, col] = cellAt(index);
      const key = `${row},${col}`;
      if (grid.data[row]?.[col] === "#" && grid.codes[row]?.[col] === 0x02 && !occupied.has(key) && !cornerByKey.has(key)) {
        run.push([row, col]);
      } else {
        flush();
      }
    }
    flush();
  };

  if (grid.rows === 0 || grid.cols === 0) return [];
  collectRuns(grid.cols, (col) => [0, col]);
  collectRuns(grid.cols, (col) => [grid.rows - 1, col]);
  collectRuns(grid.rows, (row) => [row, 0]);
  collectRuns(grid.rows, (row) => [row, grid.cols - 1]);
  return [...cutout.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

export type PhotoAreaBounds = {
  minRow: number;
  minCol: number;
  maxRow: number;
  maxCol: number;
};

export type PhotoAreaSize = {
  width: number;
  height: number;
};

export type PhotoImageDimensions = {
  width: number;
  height: number;
};

export const PHOTO_IMAGE_RATIO_TOLERANCE = 0.08;
export const PHOTO_IMAGE_RECOMMENDED_LONG_SIDES = [500, 700, 1000] as const;

export function getPhotoAreaSize(bounds: PhotoAreaBounds | null | undefined): PhotoAreaSize | null {
  if (!bounds) return null;
  const width = bounds.maxCol - bounds.minCol + 1;
  const height = bounds.maxRow - bounds.minRow + 1;
  if (!(width > 0) || !(height > 0)) return null;
  return { width, height };
}

function computePhotoAspectRatio(dimensions: PhotoImageDimensions): number {
  if (!(dimensions.width > 0) || !(dimensions.height > 0)) return 0;
  return dimensions.width / dimensions.height;
}

export function isPhotoImageRatioAllowed(
  image: PhotoImageDimensions,
  target: PhotoAreaSize,
  tolerance = PHOTO_IMAGE_RATIO_TOLERANCE,
): boolean {
  const imageRatio = computePhotoAspectRatio(image);
  const targetRatio = computePhotoAspectRatio(target);
  if (!(imageRatio > 0) || !(targetRatio > 0) || !(tolerance >= 0)) return false;
  return Math.abs(imageRatio - targetRatio) / targetRatio <= tolerance + 1e-12;
}

export function buildPhotoImageResolutionRecommendations(
  target: PhotoAreaSize,
  longSides: readonly number[] = PHOTO_IMAGE_RECOMMENDED_LONG_SIDES,
): PhotoImageDimensions[] {
  if (!(target.width > 0) || !(target.height > 0)) return [];
  return longSides.flatMap((rawLongSide) => {
    const longSide = Math.trunc(rawLongSide);
    if (!(longSide > 0)) return [];
    if (target.width >= target.height) {
      return [{ width: longSide, height: Math.max(1, Math.round((longSide * target.height) / target.width)) }];
    }
    return [{ width: Math.max(1, Math.round((longSide * target.width) / target.height)), height: longSide }];
  });
}

const POS_OFFSETS: Record<number, [number, number]> = {
  1: [-1, -1],
  2: [-1, 0],
  3: [-1, 1],
  4: [0, -1],
  5: [0, 0],
  6: [0, 1],
  7: [1, -1],
  8: [1, 0],
  9: [1, 1],
};

function is02AreaExpansionEnabled(): boolean {
  return true;
}

function isRightDir(dir: Slot["dir"]): boolean {
  return dir.dr === 0 && dir.dc === 1;
}

function dirKeyFromSlot(slot: Slot): number {
  return isRightDir(slot.dir) ? 6 : 8;
}

function hasArrowCells(grid: Grid): boolean {
  for (const row of grid.data) {
    for (const ch of row) {
      if (ch === "↓" || ch === "→" || ch === "↘") return true;
    }
  }
  return false;
}

function resolveClueCell(grid: Grid, slot: Slot, dirKey: number): { clueR: number; clueC: number; cluePos: number } {
  const code = grid.codes[slot.r][slot.c];
  const mapping = grid.templateTypeCode === "2" ? decodeScanwordArrow(code) : CLUE_MAP[code] ?? [];
  const entry = mapping.find((item) => item.dirKey === dirKey);
  const cluePos = entry?.cluePos ?? 5;
  const [dr, dc] = POS_OFFSETS[cluePos] ?? [0, 0];

  let clueR = slot.r + dr;
  let clueC = slot.c + dc;
  if (clueR < 0 || clueC < 0 || clueR >= grid.rows || clueC >= grid.cols) {
    clueR = slot.r;
    clueC = slot.c;
    return { clueR, clueC, cluePos: 5 };
  }
  return { clueR, clueC, cluePos };
}

type TaggedPhotoOwner = { area: GridPhotoArea; slotId: number; row: number; col: number };

function findTaggedPhotoOwners(grid: Grid, slots: readonly Slot[], areas: readonly GridPhotoArea[]): TaggedPhotoOwner[] {
  const areaByCell = new Map<string, GridPhotoArea>();
  for (const area of areas) {
    for (let row = area.row; row < area.row + area.height; row += 1) {
      for (let col = area.col; col < area.col + area.width; col += 1) areaByCell.set(`${row},${col}`, area);
    }
  }

  const owners = new Map<number, TaggedPhotoOwner | null>();
  for (const slot of slots) {
    const bindings = slot.clueBindings ?? [resolveClueCell(grid, slot, dirKeyFromSlot(slot))];
    for (const { clueR: row, clueC: col } of bindings) {
      const area = areaByCell.get(`${row},${col}`);
      if (!area) continue;
      const owner = owners.get(area.id);
      if (owner === undefined) owners.set(area.id, { area, slotId: slot.id, row, col });
      else if (owner?.slotId !== slot.id) owners.set(area.id, null);
    }
  }
  return [...owners.values()].filter((owner): owner is TaggedPhotoOwner => owner !== null);
}

function photoBoundsFromArea({ row, col, width, height }: GridPhotoArea): PhotoAreaBounds {
  return { minRow: row, minCol: col, maxRow: row + height - 1, maxCol: col + width - 1 };
}

function findLegacyCornerCutoutCells(grid: Grid, anchors: ReadonlySet<string>): Array<[number, number]> {
  // This legacy cutout occupies an exact 11×11 corner of 0x02 cells. Photos
  // use the same code and can touch it, so check the arrows before splitting it.
  const size = 11;
  if (grid.templateTypeCode !== "2" || grid.photoAreas || grid.rows <= size || grid.cols <= size) return [];

  const cutout: Array<[number, number]> = [];
  const offsets = Array.from({ length: size }, (_, index) => index);
  const isBlock = (row: number, col: number) => grid.data[row]?.[col] === "#" && grid.codes[row]?.[col] === 0x02;
  for (const top of [0, grid.rows - size]) {
    for (const left of [0, grid.cols - size]) {
      const cornerRow = top === 0 ? 0 : grid.rows - 1;
      const cornerCol = left === 0 ? 0 : grid.cols - 1;
      if (!isBlock(cornerRow, cornerCol)) continue;

      const inwardRow = top === 0 ? size : top - 1;
      const inwardCol = left === 0 ? size : left - 1;
      if (
        offsets.every((offset) => isBlock(inwardRow, left + offset)) ||
        offsets.every((offset) => isBlock(top + offset, inwardCol))
      ) {
        continue;
      }

      const cells = offsets.flatMap((row) => offsets.map((col): [number, number] => [top + row, left + col]));
      if (cells.every(([row, col]) => isBlock(row, col) && !anchors.has(`${row},${col}`))) cutout.push(...cells);
    }
  }
  return cutout;
}

function build02HashComponents(
  grid: Grid,
  excludedCells: ReadonlySet<string>,
): {
  cellsByComponent: Array<Array<[number, number]>>;
  componentByCellKey: Map<string, number>;
} {
  const cellsByComponent: Array<Array<[number, number]>> = [];
  const componentByCellKey = new Map<string, number>();
  const seen = Array.from({ length: grid.rows }, () => Array(grid.cols).fill(false));
  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  const is02Hash = (r: number, c: number): boolean =>
    grid.data[r]?.[c] === "#" &&
    grid.codes[r]?.[c] === 0x02 &&
    (excludedCells.size === 0 || !excludedCells.has(`${r},${c}`));

  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.cols; col += 1) {
      if (seen[row]?.[col] || !is02Hash(row, col)) continue;
      const cells: Array<[number, number]> = [];
      const queue: Array<[number, number]> = [[row, col]];
      seen[row][col] = true;
      for (let idx = 0; idx < queue.length; idx += 1) {
        const [currentRow, currentCol] = queue[idx];
        cells.push([currentRow, currentCol]);
        for (const [dr, dc] of dirs) {
          const nextRow = currentRow + dr;
          const nextCol = currentCol + dc;
          if (nextRow < 0 || nextCol < 0 || nextRow >= grid.rows || nextCol >= grid.cols) continue;
          if (seen[nextRow]?.[nextCol] || !is02Hash(nextRow, nextCol)) continue;
          seen[nextRow][nextCol] = true;
          queue.push([nextRow, nextCol]);
        }
      }
      cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const componentId = cellsByComponent.length;
      cellsByComponent.push(cells);
      for (const [componentRow, componentCol] of cells) {
        componentByCellKey.set(`${componentRow},${componentCol}`, componentId);
      }
    }
  }

  return {
    cellsByComponent,
    componentByCellKey,
  };
}

type ComponentRectContext = {
  minRow: number;
  minCol: number;
  maxRow: number;
  maxCol: number;
  prefix: number[][];
  cellCount: number;
};

function buildComponentRectContext(cells: Array<[number, number]>): ComponentRectContext | null {
  if (!cells.length) return null;
  let minRow = Number.POSITIVE_INFINITY;
  let minCol = Number.POSITIVE_INFINITY;
  let maxRow = Number.NEGATIVE_INFINITY;
  let maxCol = Number.NEGATIVE_INFINITY;
  for (const [row, col] of cells) {
    minRow = Math.min(minRow, row);
    minCol = Math.min(minCol, col);
    maxRow = Math.max(maxRow, row);
    maxCol = Math.max(maxCol, col);
  }
  const height = maxRow - minRow + 1;
  const width = maxCol - minCol + 1;
  const fill = Array.from({ length: height }, () => Array(width).fill(0));
  for (const [row, col] of cells) {
    fill[row - minRow][col - minCol] = 1;
  }

  const prefix = Array.from({ length: height + 1 }, () => Array(width + 1).fill(0));
  for (let row = 1; row <= height; row += 1) {
    for (let col = 1; col <= width; col += 1) {
      prefix[row][col] =
        fill[row - 1][col - 1] + prefix[row - 1][col] + prefix[row][col - 1] - prefix[row - 1][col - 1];
    }
  }

  return {
    minRow,
    minCol,
    maxRow,
    maxCol,
    prefix,
    cellCount: cells.length,
  };
}

function rectFillCount(prefix: number[][], top: number, left: number, bottom: number, right: number): number {
  return prefix[bottom + 1][right + 1] - prefix[top][right + 1] - prefix[bottom + 1][left] + prefix[top][left];
}

function resolveExpanded02RectangleForClue(
  anchorRow: number,
  anchorCol: number,
  anchorDefinitionSlotIds: Set<number>,
  component: ComponentRectContext,
  clueCells: Array<{ row: number; col: number; slotIds: Set<number>; definitionSlotIds: Set<number> }>,
  arrowByClueAndSlot: ReadonlyMap<string, { r: number; c: number }>,
  mode: "anchor" | "cluster" = "anchor",
): Array<[number, number]> | null {
  const anchorSlotId = anchorDefinitionSlotIds.size === 1 ? [...anchorDefinitionSlotIds][0] : null;
  if (mode === "anchor" && anchorSlotId === null) return null;

  const localAnchorRow = anchorRow - component.minRow;
  const localAnchorCol = anchorCol - component.minCol;
  const localRows = component.maxRow - component.minRow + 1;
  const localCols = component.maxCol - component.minCol + 1;

  const componentDefinitionSlotIds = new Set<number>();
  for (const clueCell of clueCells) {
    for (const slotId of clueCell.definitionSlotIds) {
      componentDefinitionSlotIds.add(slotId);
    }
  }
  const isSingleDefinitionComponent =
    anchorSlotId !== null && componentDefinitionSlotIds.size === 1 && componentDefinitionSlotIds.has(anchorSlotId);

  type RectCandidate = {
    area: number;
    width: number;
    height: number;
    top: number;
    left: number;
    bottom: number;
    right: number;
  };

  const findBestRectangle = ({
    requireAnchorInside,
    enforceSlotConsistency,
    allowThinRectangles,
  }: {
    requireAnchorInside: boolean;
    enforceSlotConsistency: boolean;
    allowThinRectangles: boolean;
  }): RectCandidate | null => {
    let best: RectCandidate | null = null;

    const topEnd = requireAnchorInside ? localAnchorRow : localRows - 1;
    const leftEnd = requireAnchorInside ? localAnchorCol : localCols - 1;

    for (let top = 0; top <= topEnd; top += 1) {
      const bottomStart = requireAnchorInside ? localAnchorRow : top;
      for (let bottom = bottomStart; bottom < localRows; bottom += 1) {
        const height = bottom - top + 1;
        if (requireAnchorInside && (localAnchorRow < top || localAnchorRow > bottom)) continue;
        for (let left = 0; left <= leftEnd; left += 1) {
          const rightStart = requireAnchorInside ? localAnchorCol : left;
          for (let right = rightStart; right < localCols; right += 1) {
            if (requireAnchorInside && (localAnchorCol < left || localAnchorCol > right)) continue;
            const width = right - left + 1;
            const area = width * height;
            if (width < 2 || height < 2) continue;
            if (area < 4) continue;
            if (!allowThinRectangles && (width < 3 || height < 3) && area !== component.cellCount) {
              continue;
            }
            const filled = rectFillCount(component.prefix, top, left, bottom, right);
            if (filled !== area) continue;

            if (enforceSlotConsistency) {
              const absTop = component.minRow + top;
              const absLeft = component.minCol + left;
              const absBottom = component.minRow + bottom;
              const absRight = component.minCol + right;
              const slotIdsInRect = new Set<number>();
              for (const clueCell of clueCells) {
                if (
                  clueCell.row < absTop ||
                  clueCell.row > absBottom ||
                  clueCell.col < absLeft ||
                  clueCell.col > absRight
                ) {
                  continue;
                }
                for (const slotId of clueCell.definitionSlotIds) {
                  if (slotId !== anchorSlotId) {
                    const arrow = arrowByClueAndSlot.get(`${clueCell.row},${clueCell.col}:${slotId}`);
                    if (arrow) {
                      const arrowOutsideRect =
                        arrow.r < absTop || arrow.r > absBottom || arrow.c < absLeft || arrow.c > absRight;
                      const clueOnRectBoundary =
                        clueCell.row === absTop ||
                        clueCell.row === absBottom ||
                        clueCell.col === absLeft ||
                        clueCell.col === absRight;
                      if (arrowOutsideRect && clueOnRectBoundary) {
                        continue;
                      }
                    }
                  }
                  slotIdsInRect.add(slotId);
                }
                if (slotIdsInRect.size > 1) break;
              }
              const hasAnchorSlot =
                anchorSlotId !== null && slotIdsInRect.size === 1 && slotIdsInRect.has(anchorSlotId);
              if (!hasAnchorSlot) continue;
            }

            if (
              !best ||
              area > best.area ||
              (area === best.area && Math.min(width, height) > Math.min(best.width, best.height)) ||
              (area === best.area &&
                Math.min(width, height) === Math.min(best.width, best.height) &&
                (top < best.top || (top === best.top && left < best.left)))
            ) {
              best = {
                area,
                width,
                height,
                top,
                left,
                bottom,
                right,
              };
            }
          }
        }
      }
    }

    return best;
  };

  let best: RectCandidate | null = null;
  if (mode === "cluster") {
    best = findBestRectangle({
      requireAnchorInside: false,
      enforceSlotConsistency: false,
      allowThinRectangles: true,
    });
  } else {
    best = findBestRectangle({
      requireAnchorInside: true,
      enforceSlotConsistency: true,
      allowThinRectangles: isSingleDefinitionComponent,
    });
  }

  if (!best) return null;

  const areaCells: Array<[number, number]> = [];
  for (let row = best.top; row <= best.bottom; row += 1) {
    for (let col = best.left; col <= best.right; col += 1) {
      areaCells.push([component.minRow + row, component.minCol + col]);
    }
  }
  return areaCells;
}

function collectDefinitionSlotIdsInCellSet(
  cellSet: Set<string>,
  clueCells: Array<{ row: number; col: number; slotIds: Set<number>; definitionSlotIds: Set<number> }>,
): Set<number> {
  const definitionSlotIds = new Set<number>();
  for (const clueCell of clueCells) {
    if (!cellSet.has(`${clueCell.row},${clueCell.col}`)) continue;
    for (const slotId of clueCell.definitionSlotIds) {
      definitionSlotIds.add(slotId);
    }
  }
  return definitionSlotIds;
}

function countClueCellsInCellSet(
  cellSet: Set<string>,
  clueCells: Array<{ row: number; col: number; slotIds: Set<number>; definitionSlotIds: Set<number> }>,
): number {
  let count = 0;
  for (const clueCell of clueCells) {
    if (!cellSet.has(`${clueCell.row},${clueCell.col}`)) continue;
    count += 1;
  }
  return count;
}

function computeBounds(cells: Array<[number, number]>): PhotoAreaBounds | null {
  if (cells.length <= 1) return null;

  let minRow = Number.POSITIVE_INFINITY;
  let minCol = Number.POSITIVE_INFINITY;
  let maxRow = Number.NEGATIVE_INFINITY;
  let maxCol = Number.NEGATIVE_INFINITY;

  for (const [row, col] of cells) {
    minRow = Math.min(minRow, row);
    minCol = Math.min(minCol, col);
    maxRow = Math.max(maxRow, row);
    maxCol = Math.max(maxCol, col);
  }

  if (!Number.isFinite(minRow) || !Number.isFinite(minCol) || !Number.isFinite(maxRow) || !Number.isFinite(maxCol)) {
    return null;
  }

  return { minRow, minCol, maxRow, maxCol };
}

function setsIntersect(left: Set<string>, right: Set<string>): boolean {
  const [small, big] = left.size <= right.size ? [left, right] : [right, left];
  for (const value of small) {
    if (big.has(value)) return true;
  }
  return false;
}

function assignUnambiguousSquarePhotoAreas(
  grid: Grid,
  layouts: ClueLayout[],
  size: 3 | 4,
  excludedCells: ReadonlySet<string>,
): void {
  // Legacy templates can contain an exact photo square inside a larger connected
  // 0x02 region. The general rectangle resolver may leave its owner undecided.
  const isPhotoCell = (row: number, col: number): boolean =>
    grid.data[row]?.[col] === "#" &&
    grid.codes[row]?.[col] === 0x02 &&
    (excludedCells.size === 0 || !excludedCells.has(`${row},${col}`));
  const candidates: Array<{ row: number; col: number; layout: ClueLayout }> = [];
  for (let row = 0; row <= grid.rows - size; row += 1) {
    for (let col = 0; col <= grid.cols - size; col += 1) {
      let fullRectangle = true;
      for (let r = row; r < row + size && fullRectangle; r += 1) {
        for (let c = col; c < col + size; c += 1) {
          if (!isPhotoCell(r, c)) {
            fullRectangle = false;
            break;
          }
        }
      }
      if (!fullRectangle) continue;
      if (size === 3) {
        const extendsToRectangle = (
          top: number, left: number, bottom: number, right: number,
        ): boolean => {
          if (top < 0 || left < 0 || bottom >= grid.rows || right >= grid.cols) return false;
          for (let r = top; r <= bottom; r += 1) {
            for (let c = left; c <= right; c += 1) {
              if (!isPhotoCell(r, c)) return false;
            }
          }
          return true;
        };
        if (
          extendsToRectangle(row - 1, col, row + 2, col + 2) ||
          extendsToRectangle(row, col, row + 3, col + 2) ||
          extendsToRectangle(row, col - 1, row + 2, col + 2) ||
          extendsToRectangle(row, col, row + 2, col + 3)
        ) continue;
      }
      const inside = layouts.filter(
        (layout) => layout.row >= row && layout.row < row + size && layout.col >= col && layout.col < col + size,
      );
      if (inside.length === 1 && inside[0]?.slotIds.length === 1) {
        candidates.push({ row, col, layout: inside[0] });
      }
    }
  }

  for (const candidate of candidates) {
    const { row, col, layout } = candidate;
    if (layout.areaCells.length > 1 || layout.definitionSlotIds.some((slotId) => slotId !== layout.slotIds[0]))
      continue;
    if (size === 3) {
      const alreadyOccupied = layouts.some((other) =>
        other !== layout &&
        [...other.areaCells, ...(other.clusterCells ?? [])].some(
          ([cellRow, cellCol]) => cellRow >= row && cellRow < row + size && cellCol >= col && cellCol < col + size,
        ),
      );
      if (alreadyOccupied) continue;
    }
    const overlaps = candidates.some(
      (other) => other !== candidate && Math.abs(other.row - row) < size && Math.abs(other.col - col) < size,
    );
    if (overlaps) continue;
    const occupiedByAnotherPhoto = layouts.some((other) => {
      if (other === layout || other.definitionSlotIds.length === 0) return false;
      const bounds = computeBounds(other.clusterCells?.length ? other.clusterCells : other.areaCells);
      return (
        bounds &&
        bounds.minRow < row + size &&
        bounds.maxRow >= row &&
        bounds.minCol < col + size &&
        bounds.maxCol >= col
      );
    });
    if (occupiedByAnotherPhoto) continue;

    layout.areaCells = Array.from({ length: size * size }, (_, index) => [
      row + Math.floor(index / size),
      col + (index % size),
    ]);
    layout.definitionSlotIds = [layout.slotIds[0]];
  }
}

function assignPairedClueAreas(
  grid: Grid,
  layouts: ClueLayout[],
  photoBounds: Iterable<PhotoAreaBounds>,
): void {
  const protectedCells = new Set<string>();
  const anchors = new Map<string, ClueLayout>();
  for (const bounds of photoBounds) {
    for (let row = bounds.minRow; row <= bounds.maxRow; row += 1) {
      for (let col = bounds.minCol; col <= bounds.maxCol; col += 1) {
        protectedCells.add(`${row},${col}`);
      }
    }
  }
  for (const [row, col] of findAnchorlessEdgeClusterCells(grid, layouts)) {
    protectedCells.add(`${row},${col}`);
  }
  for (const layout of layouts) {
    anchors.set(layout.key, layout);
    if (layout.areaCells.length > 1 || (layout.clusterCells?.length ?? 0) > 1) {
      for (const [row, col] of [...layout.areaCells, ...(layout.clusterCells ?? [])]) {
        protectedCells.add(`${row},${col}`);
      }
    }
  }

  const available = (row: number, col: number): boolean =>
    row >= 0 && row < grid.rows && col >= 0 && col < grid.cols &&
    grid.data[row]?.[col] === "#" && grid.codes[row]?.[col] === 0x02 &&
    !protectedCells.has(`${row},${col}`);
  const anchorAt = (row: number, col: number): ClueLayout | undefined => {
    const layout = anchors.get(`${row},${col}`);
    return layout?.areaCells.length === 1 && layout.slotIds.length === 1 ? layout : undefined;
  };
  const occupied = new Set<string>();

  const pairLine = (length: number, cellAt: (index: number) => [number, number]) => {
    // Maximum non-overlapping matching. On ties, use the first pair in the line.
    const best = Array<number>(length + 2).fill(0);
    const canPair = (index: number): boolean => {
      const [r1, c1] = cellAt(index);
      const [r2, c2] = cellAt(index + 1);
      const key1 = `${r1},${c1}`;
      const key2 = `${r2},${c2}`;
      if (!available(r1, c1) || !available(r2, c2) || occupied.has(key1) || occupied.has(key2)) return false;
      return (
        (Boolean(anchorAt(r1, c1)) && !anchors.has(key2)) ||
        (Boolean(anchorAt(r2, c2)) && !anchors.has(key1))
      );
    };
    for (let index = length - 2; index >= 0; index -= 1) {
      best[index] = Math.max(best[index + 1], canPair(index) ? 1 + best[index + 2] : 0);
    }
    for (let index = 0; index < length - 1;) {
      if (!canPair(index) || 1 + best[index + 2] < best[index + 1]) {
        index += 1;
        continue;
      }
      const first = cellAt(index);
      const second = cellAt(index + 1);
      const layout = anchorAt(...first) ?? anchorAt(...second);
      if (layout) {
        layout.areaCells = [first, second];
        layout.areaKind = "paired";
        occupied.add(`${first[0]},${first[1]}`);
        occupied.add(`${second[0]},${second[1]}`);
      }
      index += 2;
    }
  };

  for (let row = 0; row < grid.rows; row += 1) pairLine(grid.cols, (col) => [row, col]);
  for (let col = 0; col < grid.cols; col += 1) pairLine(grid.rows, (row) => [row, col]);
}

export function buildClueEntries(
  grid: Grid,
  slots: Slot[],
  solved: string[],
  definitions: Map<string, string>,
): { down: ClueEntry[]; right: ClueEntry[] } {
  if (!hasArrowCells(grid)) {
    return { down: [], right: [] };
  }

  const down: ClueEntry[] = [];
  const right: ClueEntry[] = [];

  for (const slot of slots) {
    const word = slot.cells.map(([r, c]) => solved[r][c]).join("");
    const text = definitions.get(word.toUpperCase()) ?? "";
    const bindings = slot.clueBindings ?? [{
      arrowR: slot.r,
      arrowC: slot.c,
      ...resolveClueCell(grid, slot, dirKeyFromSlot(slot)),
    }];
    const dir = isRightDir(slot.dir) ? "right" : "down";
    const entries = dir === "right" ? right : down;
    for (const { arrowR, arrowC, clueR, clueC, cluePos } of bindings) {
      if (grid.data[clueR]?.[clueC] !== "#") continue;
      entries.push({ arrowR, arrowC, clueR, clueC, cluePos, dir, word, text });
    }
  }

  return { down, right };
}

export function buildClueLayouts(
  grid: Grid,
  slots: Slot[],
  solved: string[],
  definitions: Map<string, string>,
  options: {
    expand02Area?: boolean;
    anchorFromSlotIdsWhenNoDefinitions?: boolean;
    expandPairedClues?: boolean;
  } = {},
): ClueLayout[] {
  if (!hasArrowCells(grid)) return [];
  const expand02Area = typeof options.expand02Area === "boolean" ? options.expand02Area : is02AreaExpansionEnabled();
  const anchorFromSlotIdsWhenNoDefinitions = options.anchorFromSlotIdsWhenNoDefinitions === true;
  const taggedAreas = grid.photoAreas?.length ? grid.photoAreas : undefined;
  const taggedPhotos = taggedAreas ? findTaggedPhotoOwners(grid, slots, taggedAreas) : [];
  const taggedPhotoByAnchor = new Map(taggedPhotos.map((photo) => [`${photo.row},${photo.col}`, photo]));
  const inferLegacyAreas = expand02Area && !taggedAreas;

  const slotIdByArrow = new Map<string, number>();
  for (const slot of slots) {
    const dir = isRightDir(slot.dir) ? "right" : "down";
    for (const { arrowR, arrowC } of slot.clueBindings ?? [{ arrowR: slot.r, arrowC: slot.c }]) {
      slotIdByArrow.set(`${arrowR},${arrowC}:${dir}`, slot.id);
    }
  }

  const clues = buildClueEntries(grid, slots, solved, definitions);
  const arrowByClueAndSlot = new Map<string, { r: number; c: number }>();
  const groupByKey = new Map<
    string,
    {
      row: number;
      col: number;
      slotIds: Set<number>;
      definitionSlotIds: Set<number>;
      entries: Array<{ dir: "down" | "right"; text: string }>;
    }
  >();

  for (const clue of [...clues.down, ...clues.right]) {
    const slotId = slotIdByArrow.get(`${clue.arrowR},${clue.arrowC}:${clue.dir}`);
    if (slotId === undefined) continue;
    const key = `${clue.clueR},${clue.clueC}`;
    arrowByClueAndSlot.set(`${key}:${slotId}`, { r: clue.arrowR, c: clue.arrowC });
    const group = groupByKey.get(key) ?? {
      row: clue.clueR,
      col: clue.clueC,
      slotIds: new Set<number>(),
      definitionSlotIds: new Set<number>(),
      entries: [],
    };
    group.slotIds.add(slotId);
    const text = clue.text.trim();
    if (text) {
      group.definitionSlotIds.add(slotId);
    }
    group.entries.push({ dir: clue.dir, text });
    groupByKey.set(key, group);
  }

  const cornerCutoutCells = new Set(
    inferLegacyAreas ? findLegacyCornerCutoutCells(grid, new Set(groupByKey.keys())).map((cell) => cell.join(",")) : [],
  );
  const { cellsByComponent, componentByCellKey } = inferLegacyAreas
    ? build02HashComponents(grid, cornerCutoutCells)
    : { cellsByComponent: [], componentByCellKey: new Map<string, number>() };
  const clueCellsByComponent = new Map<
    number,
    Array<{ row: number; col: number; slotIds: Set<number>; definitionSlotIds: Set<number> }>
  >();
  const componentContextById = new Map<number, ComponentRectContext>();
  const componentClusterCellsById = new Map<number, Array<[number, number]> | null>();
  const componentClusterCellSetById = new Map<number, Set<string>>();
  const componentClusterDefinitionSlotIdsById = new Map<number, Set<number>>();
  const componentExpandedCandidatesById = new Map<number, Map<string, { slotId: number; cellSet: Set<string> }>>();
  const componentExpandedOverlapConflictById = new Map<number, boolean>();
  for (const [key, group] of groupByKey) {
    const componentId = componentByCellKey.get(key);
    if (componentId === undefined) continue;
    const list = clueCellsByComponent.get(componentId) ?? [];
    list.push({
      row: group.row,
      col: group.col,
      slotIds: new Set<number>(group.slotIds),
      definitionSlotIds: new Set<number>(group.definitionSlotIds),
    });
    clueCellsByComponent.set(componentId, list);
  }

  const layouts: ClueLayout[] = [];
  for (const [key, group] of groupByKey) {
    const sortedSlotIds = [...group.slotIds].sort((a, b) => a - b);
    const orderedEntries = [...group.entries].sort((a, b) => (a.dir === "right" ? 0 : 1) - (b.dir === "right" ? 0 : 1));
    const text = orderedEntries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" / ");

    const taggedPhoto = taggedPhotoByAnchor.get(key);
    if (taggedPhoto) {
      const { row, col, width, height } = taggedPhoto.area;
      layouts.push({
        key,
        row: group.row,
        col: group.col,
        slotIds: sortedSlotIds,
        definitionSlotIds: [taggedPhoto.slotId],
        areaCells: Array.from({ length: width * height }, (_, index) => [row + Math.floor(index / width), col + index % width]),
        text,
      });
      continue;
    }

    let areaCells: Array<[number, number]> = [[group.row, group.col]];
    let clusterCells: Array<[number, number]> | undefined;
    const componentId = componentByCellKey.get(key);
    if (expand02Area && componentId !== undefined) {
      let componentContext = componentContextById.get(componentId);
      if (!componentContext) {
        const built = buildComponentRectContext(cellsByComponent[componentId] ?? []);
        if (built) {
          componentContext = built;
          componentContextById.set(componentId, built);
        }
      }
      if (componentContext) {
        const clueCells = clueCellsByComponent.get(componentId) ?? [];
        let clusterArea: Array<[number, number]> | null = null;
        let clusterCellSet: Set<string> | null = null;
        let clusterDefinitionSlotIds: Set<number> = new Set<number>();

        let cachedClusterArea = componentClusterCellsById.get(componentId);
        let cachedClusterCellSet = componentClusterCellSetById.get(componentId);
        let cachedClusterDefinitionSlotIds = componentClusterDefinitionSlotIdsById.get(componentId);
        if (cachedClusterArea === undefined || !cachedClusterCellSet || !cachedClusterDefinitionSlotIds) {
          const resolvedCluster = resolveExpanded02RectangleForClue(
            group.row,
            group.col,
            group.definitionSlotIds,
            componentContext,
            clueCells,
            arrowByClueAndSlot,
            "cluster",
          );
          cachedClusterArea = resolvedCluster && resolvedCluster.length >= 4 ? resolvedCluster : null;
          cachedClusterCellSet = new Set<string>();
          if (cachedClusterArea) {
            for (const [row, col] of cachedClusterArea) {
              cachedClusterCellSet.add(`${row},${col}`);
            }
          }
          cachedClusterDefinitionSlotIds = collectDefinitionSlotIdsInCellSet(cachedClusterCellSet, clueCells);
          componentClusterCellsById.set(componentId, cachedClusterArea);
          componentClusterCellSetById.set(componentId, cachedClusterCellSet);
          componentClusterDefinitionSlotIdsById.set(componentId, cachedClusterDefinitionSlotIds);
        }
        clusterArea = cachedClusterArea ?? null;
        clusterCellSet = cachedClusterCellSet;
        clusterDefinitionSlotIds = cachedClusterDefinitionSlotIds ?? new Set<number>();

        let expandedCandidatesByAnchor = componentExpandedCandidatesById.get(componentId);
        if (!expandedCandidatesByAnchor) {
          expandedCandidatesByAnchor = new Map<string, { slotId: number; cellSet: Set<string> }>();
          for (const clueCell of clueCells) {
            const candidateSlotIds =
              clueCell.definitionSlotIds.size === 1
                ? [...clueCell.definitionSlotIds]
                : anchorFromSlotIdsWhenNoDefinitions && clueCell.definitionSlotIds.size === 0
                  ? [...clueCell.slotIds]
                  : [];
            const validCandidates: Array<{ slotId: number; cellSet: Set<string> }> = [];
            for (const slotId of candidateSlotIds) {
              const anchorDefinitionSlotIds = new Set<number>([slotId]);
              const clueCellsForCandidate =
                clueCell.definitionSlotIds.size === 1
                  ? clueCells
                  : clueCells.map((item) =>
                      item.row === clueCell.row && item.col === clueCell.col
                        ? { ...item, definitionSlotIds: anchorDefinitionSlotIds }
                        : item,
                    );
              const candidateArea = resolveExpanded02RectangleForClue(
                clueCell.row,
                clueCell.col,
                anchorDefinitionSlotIds,
                componentContext,
                clueCellsForCandidate,
                arrowByClueAndSlot,
                "anchor",
              );
              if (!candidateArea || candidateArea.length < 4) continue;
              const candidateCellSet = new Set<string>();
              for (const [row, col] of candidateArea) {
                candidateCellSet.add(`${row},${col}`);
              }
              const definitionSlotIdsInCandidate = collectDefinitionSlotIdsInCellSet(
                candidateCellSet,
                clueCellsForCandidate,
              );
              const clueCellCountInCandidate = countClueCellsInCellSet(candidateCellSet, clueCellsForCandidate);
              if (
                definitionSlotIdsInCandidate.size === 1 &&
                definitionSlotIdsInCandidate.has(slotId) &&
                clueCellCountInCandidate === 1
              ) {
                validCandidates.push({ slotId, cellSet: candidateCellSet });
              }
            }
            if (validCandidates.length === 1) {
              const [candidate] = validCandidates;
              if (candidate) {
                expandedCandidatesByAnchor.set(`${clueCell.row},${clueCell.col}`, candidate);
              }
            }
          }
          componentExpandedCandidatesById.set(componentId, expandedCandidatesByAnchor);
          let hasOverlapConflict = false;
          const candidates = [...expandedCandidatesByAnchor.values()];
          for (let index = 0; index < candidates.length; index += 1) {
            const current = candidates[index];
            if (!current) continue;
            for (let nextIndex = index + 1; nextIndex < candidates.length; nextIndex += 1) {
              const next = candidates[nextIndex];
              if (!next || current.slotId === next.slotId) continue;
              if (setsIntersect(current.cellSet, next.cellSet)) {
                hasOverlapConflict = true;
                break;
              }
            }
            if (hasOverlapConflict) break;
          }
          componentExpandedOverlapConflictById.set(componentId, hasOverlapConflict);
        }

        const currentKey = `${group.row},${group.col}`;
        const currentCandidate = expandedCandidatesByAnchor.get(currentKey) ?? null;
        let currentCandidateHasOverlapConflict = false;
        if (currentCandidate) {
          for (const [candidateKey, candidate] of expandedCandidatesByAnchor) {
            if (candidateKey === currentKey) continue;
            if (candidate.slotId === currentCandidate.slotId) continue;
            if (setsIntersect(currentCandidate.cellSet, candidate.cellSet)) {
              currentCandidateHasOverlapConflict = true;
              break;
            }
          }
        }
        const effectiveDefinitionSlotIds = new Set<number>(group.definitionSlotIds);
        if (
          anchorFromSlotIdsWhenNoDefinitions &&
          effectiveDefinitionSlotIds.size === 0 &&
          currentCandidate &&
          !currentCandidateHasOverlapConflict
        ) {
          effectiveDefinitionSlotIds.add(currentCandidate.slotId);
        }

        const anchorDefinitionSlotId =
          effectiveDefinitionSlotIds.size === 1 ? [...effectiveDefinitionSlotIds][0] : null;

        let didExpandArea = false;
        if (anchorDefinitionSlotId !== null) {
          const anchorDefinitionSlotIds = new Set<number>([anchorDefinitionSlotId]);
          const expandedArea = resolveExpanded02RectangleForClue(
            group.row,
            group.col,
            anchorDefinitionSlotIds,
            componentContext,
            clueCells,
            arrowByClueAndSlot,
            "anchor",
          );
          if (expandedArea && expandedArea.length >= 4) {
            const expandedCellSet = new Set<string>();
            for (const [row, col] of expandedArea) {
              expandedCellSet.add(`${row},${col}`);
            }
            const definitionSlotIdsInExpandedArea = collectDefinitionSlotIdsInCellSet(expandedCellSet, clueCells);
            if (
              definitionSlotIdsInExpandedArea.size === 1 &&
              definitionSlotIdsInExpandedArea.has(anchorDefinitionSlotId)
            ) {
              let hasOverlapConflict = false;
              if (currentCandidate) {
                for (const [candidateKey, candidate] of expandedCandidatesByAnchor) {
                  if (candidateKey === currentKey) continue;
                  if (candidate.slotId === currentCandidate.slotId) continue;
                  if (setsIntersect(currentCandidate.cellSet, candidate.cellSet)) {
                    hasOverlapConflict = true;
                    break;
                  }
                }
              }
              if (!hasOverlapConflict) {
                didExpandArea = true;
              }
            }
          }
          if (didExpandArea && expandedArea) {
            areaCells = expandedArea;
          }
        }

        if (clusterArea && clusterArea.length >= 4 && clusterCellSet && !didExpandArea) {
          const hasOverlapConflict = componentExpandedOverlapConflictById.get(componentId) === true;
          if (clusterDefinitionSlotIds.size === 0) {
            const clueCellCount = clueCells.length;
            const clusterAnchorDensity = clueCellCount / Math.max(1, clusterArea.length);
            const allowEmptyCluster = clusterAnchorDensity <= 0.6;
            if (allowEmptyCluster) {
              clusterCells = clusterArea;
            }
          } else if (!hasOverlapConflict && clusterDefinitionSlotIds.size === 1) {
            const [clusterDefinitionSlotId] = [...clusterDefinitionSlotIds];
            if (effectiveDefinitionSlotIds.has(clusterDefinitionSlotId)) {
              clusterCells = clusterArea;
            }
          }
        }
      }
    }

    layouts.push({
      key,
      row: group.row,
      col: group.col,
      slotIds: sortedSlotIds,
      definitionSlotIds: (() => {
        const currentKey = `${group.row},${group.col}`;
        const componentIdForKey = componentByCellKey.get(currentKey);
        if (
          !anchorFromSlotIdsWhenNoDefinitions ||
          componentIdForKey === undefined ||
          group.definitionSlotIds.size > 0
        ) {
          return [...group.definitionSlotIds].sort((a, b) => a - b);
        }
        const inferred = componentExpandedCandidatesById.get(componentIdForKey)?.get(currentKey)?.slotId;
        const hasOverlap = inferred
          ? [...(componentExpandedCandidatesById.get(componentIdForKey) ?? new Map())].some(
              ([candidateKey, candidate]) =>
                candidateKey !== currentKey &&
                candidate.slotId !== inferred &&
                setsIntersect(
                  candidate.cellSet,
                  componentExpandedCandidatesById.get(componentIdForKey)?.get(currentKey)?.cellSet ?? new Set<string>(),
                ),
            )
          : false;
        return inferred != null && !hasOverlap ? [inferred] : [];
      })(),
      areaCells,
      clusterCells,
      text,
    });
  }

  if (inferLegacyAreas) {
    assignUnambiguousSquarePhotoAreas(grid, layouts, 4, cornerCutoutCells);
    assignUnambiguousSquarePhotoAreas(grid, layouts, 3, cornerCutoutCells);
  }
  if (expand02Area && options.expandPairedClues !== false) {
    const photoBounds = taggedAreas?.map(photoBoundsFromArea)
      ?? buildPhotoAreaBoundsBySlotId(grid, slots, grid.data, new Map()).values();
    assignPairedClueAreas(grid, layouts, photoBounds);
  }
  layouts.sort((a, b) => a.row - b.row || a.col - b.col);
  return layouts;
}

export function buildPhotoAreaBoundsBySlotId(
  grid: Grid,
  slots: Slot[],
  _solved: string[],
  _definitions: Map<string, string>,
  _options: {
    anchorFromSlotIdsWhenNoDefinitions?: boolean;
  } = {},
): Map<number, PhotoAreaBounds> {
  if (grid.photoAreas?.length) {
    const owners = findTaggedPhotoOwners(grid, slots, grid.photoAreas);
    return new Map(owners.map(({ area, slotId }) => [slotId, photoBoundsFromArea(area)]));
  }

  const layoutOptions = { anchorFromSlotIdsWhenNoDefinitions: true, expandPairedClues: false } as const;
  const geometryRows = grid.data;
  const noDefinitions = new Map<string, string>();
  const clues = buildClueLayouts(grid, slots, geometryRows, noDefinitions, layoutOptions);
  const photoClues = buildClueLayouts(grid, slots, geometryRows, noDefinitions, {
    expand02Area: true,
    ...layoutOptions,
  });

  const photoBoundsByKey = new Map<string, PhotoAreaBounds>();
  for (const clue of photoClues) {
    const photoCells = clue.clusterCells?.length ? clue.clusterCells : clue.areaCells;
    const bounds = computeBounds(photoCells);
    if (!bounds) continue;
    photoBoundsByKey.set(clue.key, bounds);
  }

  const photoBoundsBySlotId = new Map<number, PhotoAreaBounds>();
  for (const clue of clues) {
    const bounds = photoBoundsByKey.get(clue.key);
    if (!bounds) continue;
    for (const slotId of clue.definitionSlotIds) {
      photoBoundsBySlotId.set(slotId, bounds);
    }
  }

  return photoBoundsBySlotId;
}

type TemplateCell = [row: number, col: number];
type TemplatePicture = Pick<GridPhotoArea, "row" | "col" | "width" | "height">;
type FshTemplateAreas = { cutoutGroups: TemplateCell[][]; pictures: TemplatePicture[]; needsReview: boolean };

function connectedTemplateCells(grid: Grid, eligible: (row: number, col: number) => boolean): TemplateCell[][] {
  const unseen = new Set<number>();
  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.cols; col += 1) {
      if (eligible(row, col)) unseen.add(row * grid.cols + col);
    }
  }
  const groups: TemplateCell[][] = [];
  for (const seed of unseen) {
    const cells: TemplateCell[] = [[Math.floor(seed / grid.cols), seed % grid.cols]];
    unseen.delete(seed);
    for (const [row, col] of cells) {
      for (const [nextRow, nextCol] of [[row - 1, col], [row + 1, col], [row, col - 1], [row, col + 1]]) {
        if (nextRow >= 0 && nextCol >= 0 && nextRow < grid.rows && nextCol < grid.cols &&
            unseen.delete(nextRow * grid.cols + nextCol)) {
          cells.push([nextRow, nextCol]);
        }
      }
    }
    groups.push(cells);
  }
  return groups;
}

function perimeterTemplateCells(grid: Grid, eligible: (row: number, col: number) => boolean): TemplateCell[][] {
  return connectedTemplateCells(grid, eligible).filter((cells) =>
    cells.some(([row, col]) => row === 0 || row === grid.rows - 1 || col === 0 || col === grid.cols - 1),
  );
}

function inferLegacyScanwordCutouts(grid: Grid, clues: readonly ClueLayout[], pictures: readonly TemplatePicture[]) {
  const occupied = new Set<number>();
  const anchors = new Set(clues.map(({ row, col }) => row * grid.cols + col));
  const clusters = new Set<TemplateCell[]>();
  for (const { areaCells, clusterCells } of clues) {
    for (const [row, col] of areaCells) occupied.add(row * grid.cols + col);
    if (clusterCells) clusters.add(clusterCells);
  }
  for (const cells of clusters) {
    // Legacy clue expansion can attach an empty corner to text cells just outside it.
    // Keep small ambiguous regions, including 3×3 photo placeholders, reserved.
    const emptyCorner = cells.length > 9 &&
      cells.some(([row, col]) => (row === 0 || row === grid.rows - 1) && (col === 0 || col === grid.cols - 1)) &&
      !cells.some(([row, col]) => anchors.has(row * grid.cols + col));
    if (!emptyCorner) {
      for (const [row, col] of cells) occupied.add(row * grid.cols + col);
    }
  }
  for (const picture of pictures) {
    for (let row = picture.row; row < picture.row + picture.height; row += 1) {
      for (let col = picture.col; col < picture.col + picture.width; col += 1) occupied.add(row * grid.cols + col);
    }
  }
  // An unclaimed 0x02 edge cell can be leftover clue padding.
  return perimeterTemplateCells(
    grid,
    (row, col) => grid.data[row][col] === "#" && grid.codes[row][col] === 0x02 && !occupied.has(row * grid.cols + col),
  ).filter((cells) => cells.length > 1);
}

export function detectFshTemplateAreas(
  grid: Grid,
  slotScan?: ReturnType<typeof scanSlotsDetailed>,
  photoBoundsBySlotId?: ReadonlyMap<number, PhotoAreaBounds>,
): FshTemplateAreas {
  if (grid.templateType === "crossword" && grid.templateTypeCode === "0") {
    return {
      cutoutGroups: perimeterTemplateCells(grid, (row, col) => grid.codes[row][col] === 0x02),
      pictures: [],
      needsReview: false,
    };
  }
  if (grid.templateType !== "scanword") return { cutoutGroups: [], pictures: [], needsReview: false };

  let cutoutGroups = connectedTemplateCells(grid, (row, col) => grid.data[row][col] === "%");
  if (grid.photoAreas) {
    const pictures = grid.photoAreas.map(({ row, col, width, height }) => ({ row, col, width, height }));
    return { cutoutGroups, pictures, needsReview: false };
  }

  let pictures: TemplatePicture[] = [];
  try {
    const { slots, mode } = slotScan ?? scanSlotsDetailed(grid);
    const definitions = new Map<string, string>();
    const photoBounds = photoBoundsBySlotId ?? buildPhotoAreaBoundsBySlotId(grid, slots, grid.data, definitions);
    const distinct = new Map<string, TemplatePicture>();
    for (const { minRow, minCol, maxRow, maxCol } of photoBounds.values()) {
      distinct.set(`${minRow},${minCol},${maxRow},${maxCol}`, {
        row: minRow,
        col: minCol,
        width: maxCol - minCol + 1,
        height: maxRow - minRow + 1,
      });
    }
    pictures = [...distinct.values()];
    if (cutoutGroups.length) return { cutoutGroups, pictures, needsReview: pictures.length > 0 };
    if (mode !== "arrow" || !slots.length) {
      return { cutoutGroups, pictures, needsReview: pictures.length > 0 || grid.data.some((row) => row.includes("#")) };
    }

    const clues = buildClueLayouts(grid, slots, grid.data, definitions, { anchorFromSlotIdsWhenNoDefinitions: true });
    cutoutGroups = inferLegacyScanwordCutouts(grid, clues, pictures);
    return { cutoutGroups, pictures, needsReview: cutoutGroups.length > 0 || pictures.length > 0 };
  } catch {
    // Keep the grid editable when a legacy file has an incomplete arrow layout.
    return { cutoutGroups, pictures, needsReview: true };
  }
}
