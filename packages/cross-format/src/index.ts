export type Cell = "*" | "#" | "%" | "↓" | "→" | "↘";
export type GridCell = Cell | ".";
export const FSH_PHOTO_CELL_TAG = 0x26;

export type GridPhotoArea = {
  id: number;
  row: number;
  col: number;
  width: number;
  height: number;
};

export function isSupportedTemplatePictureSize(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height)
    && ((width === 3 && height === 3) || (width >= 4 && height >= 4));
}

export type KnownTemplateTypeCode = "S" | "2" | ">" | "C" | "0" | "<" | "3" | "9" | "F" | "6" | "L";
export type TemplateTypeCode = KnownTemplateTypeCode | (string & {});
export type TemplateType =
  | "scanword"
  | "crossword"
  | "crossword_variant"
  | "chainword"
  | "honeycomb"
  | "circular"
  | "fillword"
  | "bi2"
  | "unknown";

export type FshMetadata =
  | { type: "2" | ">" | "C"; arrowCodes: (number | null)[][]; comment?: number[] }
  | { type: "<"; wallMasks: number[][] }
  | { type: "3"; startX: number; startY: number; overlap: number; directions: number[][]; markers: number[][] }
  | { type: "9" | "F"; sourceRow: number; ringDirection: number; includeMarker: number; groupIndexes: number[][] }
  | { type: "L"; overlap: number; clueWidth: number; reserved: number[] };

export interface Grid {
  rows: number;
  cols: number;
  data: string[];
  marker: string;
  formatVersion?: 1 | 2;
  templateTypeCode?: TemplateTypeCode;
  templateType?: TemplateType;
  codes: number[][];
  photoAreas?: GridPhotoArea[];
  fsh?: FshMetadata;
}

export const DIRS = {
  down: { dr: 1, dc: 0 },
  right: { dr: 0, dc: 1 },
} as const;

export type SlotClueBinding = {
  arrowR: number;
  arrowC: number;
  clueR: number;
  clueC: number;
  cluePos: number;
  flagged: boolean;
};

export interface Slot {
  id: number;
  /** Numbered cell, which is the group marker for ring slots. */
  r: number;
  c: number;
  dir: (typeof DIRS)[keyof typeof DIRS];
  len: number;
  /** Grid coordinates in answer order, including any repeated cell. */
  cells: [number, number][];
  clueBindings?: SlotClueBinding[];
}

export type ArrowDirection = "down" | "right";
export type ArrowEntry = { cluePos: number; dirKey: number };
export type ExtendedArrowEntry = { axis: ArrowDirection; flagged: boolean; cluePos: number };

export const CLUE_MAP: Readonly<Record<number, readonly ArrowEntry[]>> = {
  0x01: [{ cluePos: 2, dirKey: 8 }],
  0x02: [{ cluePos: 1, dirKey: 8 }],
  0x03: [{ cluePos: 4, dirKey: 8 }],
  0x04: [{ cluePos: 7, dirKey: 8 }],
  0x05: [{ cluePos: 9, dirKey: 8 }],
  0x06: [{ cluePos: 6, dirKey: 8 }],
  0x07: [{ cluePos: 3, dirKey: 8 }],
  0x08: [{ cluePos: 2, dirKey: 6 }],
  0x0a: [{ cluePos: 1, dirKey: 8 }, { cluePos: 2, dirKey: 6 }],
  0x0b: [{ cluePos: 2, dirKey: 6 }, { cluePos: 4, dirKey: 8 }],
  0x0c: [{ cluePos: 2, dirKey: 6 }, { cluePos: 7, dirKey: 8 }],
  0x0d: [{ cluePos: 2, dirKey: 6 }, { cluePos: 9, dirKey: 8 }],
  0x0f: [{ cluePos: 2, dirKey: 6 }, { cluePos: 3, dirKey: 8 }],
  0x10: [{ cluePos: 1, dirKey: 6 }],
  0x11: [{ cluePos: 2, dirKey: 8 }, { cluePos: 1, dirKey: 6 }],
  0x13: [{ cluePos: 1, dirKey: 6 }, { cluePos: 4, dirKey: 8 }],
  0x14: [{ cluePos: 1, dirKey: 6 }, { cluePos: 7, dirKey: 8 }],
  0x15: [{ cluePos: 1, dirKey: 6 }, { cluePos: 9, dirKey: 8 }],
  0x17: [{ cluePos: 1, dirKey: 6 }, { cluePos: 3, dirKey: 8 }],
  0x18: [{ cluePos: 4, dirKey: 6 }],
  0x19: [{ cluePos: 2, dirKey: 8 }, { cluePos: 4, dirKey: 6 }],
  0x1a: [{ cluePos: 1, dirKey: 8 }, { cluePos: 4, dirKey: 6 }],
  0x1c: [{ cluePos: 4, dirKey: 6 }, { cluePos: 7, dirKey: 8 }],
  0x1d: [{ cluePos: 4, dirKey: 6 }, { cluePos: 9, dirKey: 8 }],
  0x1f: [{ cluePos: 4, dirKey: 6 }, { cluePos: 3, dirKey: 8 }],
  0x20: [{ cluePos: 7, dirKey: 6 }],
  0x21: [{ cluePos: 2, dirKey: 8 }, { cluePos: 7, dirKey: 6 }],
  0x22: [{ cluePos: 7, dirKey: 6 }, { cluePos: 1, dirKey: 8 }],
  0x23: [{ cluePos: 4, dirKey: 8 }, { cluePos: 7, dirKey: 6 }],
  0x25: [{ cluePos: 7, dirKey: 6 }, { cluePos: 9, dirKey: 8 }],
  0x27: [{ cluePos: 7, dirKey: 6 }, { cluePos: 3, dirKey: 8 }],
  0x28: [{ cluePos: 9, dirKey: 6 }],
  0x29: [{ cluePos: 2, dirKey: 8 }, { cluePos: 9, dirKey: 6 }],
  0x2a: [{ cluePos: 9, dirKey: 6 }, { cluePos: 1, dirKey: 8 }],
  0x2b: [{ cluePos: 4, dirKey: 8 }, { cluePos: 9, dirKey: 6 }],
  0x2c: [{ cluePos: 7, dirKey: 8 }, { cluePos: 9, dirKey: 6 }],
  0x2f: [{ cluePos: 9, dirKey: 6 }, { cluePos: 3, dirKey: 8 }],
  0x30: [{ cluePos: 8, dirKey: 6 }],
  0x38: [{ cluePos: 3, dirKey: 6 }],
  0x39: [{ cluePos: 2, dirKey: 8 }, { cluePos: 3, dirKey: 6 }],
  0x3a: [{ cluePos: 3, dirKey: 6 }, { cluePos: 1, dirKey: 8 }],
  0x3b: [{ cluePos: 4, dirKey: 8 }, { cluePos: 3, dirKey: 6 }],
  0x3c: [{ cluePos: 3, dirKey: 6 }, { cluePos: 7, dirKey: 8 }],
  0x3d: [{ cluePos: 3, dirKey: 6 }, { cluePos: 9, dirKey: 8 }],
};

export const CLUE_POSITION_OFFSETS: Readonly<Record<number, readonly [number, number]>> = {
  1: [-1, -1], 2: [-1, 0], 3: [-1, 1],
  4: [0, -1], 5: [0, 0], 6: [0, 1],
  7: [1, -1], 8: [1, 0], 9: [1, 1],
};

const HEADER = new TextEncoder().encode("SHABLON  ");
const ARROW_CELLS = new Map<number, Cell>(
  Object.entries(CLUE_MAP).map(([code, entries]) => [
    Number(code),
    entries.length > 1 ? "↘" : entries[0]?.dirKey === 8 ? "↓" : "→",
  ]),
);

export function decodeScanwordArrow(code: number): readonly ArrowEntry[] {
  const down = code & 7;
  const right = (code >> 3) & 7;
  return [...(CLUE_MAP[down] ?? []), ...(CLUE_MAP[right << 3] ?? [])];
}

const EXTENDED_ARROW_POSITIONS = {
  down: [2, 1, 4, 7, 9, 6, 3],
  right: [2, 1, 4, 7, 9, 8, 3],
  flaggedDown: [8, 9, 6, 3, 1, 4, 7],
  flaggedRight: [8, 9, 6, 3, 2, 1, 7],
} as const;

export function decodeExtendedScanwordArrow(code: number): readonly ExtendedArrowEntry[] {
  const down = code & 7;
  const right = (code >> 3) & 7;
  const flaggedDown = (code & 0x40) !== 0;
  const flaggedRight = (code & 0x80) !== 0;
  if ((flaggedDown && down === 0) || (flaggedRight && right === 0)) {
    throw new Error(`invalid extended arrow byte 0x${code.toString(16)}: flag without direction index`);
  }
  const arrows: ExtendedArrowEntry[] = [];
  if (down) {
    const positions = flaggedDown ? EXTENDED_ARROW_POSITIONS.flaggedDown : EXTENDED_ARROW_POSITIONS.down;
    arrows.push({ axis: "down", flagged: flaggedDown, cluePos: positions[down - 1] });
  }
  if (right) {
    const positions = flaggedRight ? EXTENDED_ARROW_POSITIONS.flaggedRight : EXTENDED_ARROW_POSITIONS.right;
    arrows.push({ axis: "right", flagged: flaggedRight, cluePos: positions[right - 1] });
  }
  return arrows;
}

export function extendedScanwordArrowGlyphs(code: number): { code: number; rotate: boolean }[] {
  return decodeExtendedScanwordArrow(code).map(({ axis, flagged, cluePos }) => {
    // A half-turn moves the glyph from the opposite anchor to the question's position.
    const sourcePosition = flagged ? 10 - cluePos : cluePos;
    const positions: readonly number[] = EXTENDED_ARROW_POSITIONS[axis];
    const index = positions.indexOf(sourcePosition) + 1;
    return { code: axis === "down" ? index : index << 3, rotate: flagged };
  });
}

function legacyArrowCell(code: number): Cell {
  const down = (code & 7) !== 0;
  const right = ((code >> 3) & 7) !== 0;
  return down ? (right ? "↘" : "↓") : (right ? "→" : "*");
}

const TEMPLATE_TYPES: Readonly<Record<string, TemplateType>> = {
  S: "scanword", "2": "scanword", ">": "scanword", C: "scanword",
  "0": "crossword", "<": "crossword_variant", "3": "chainword",
  "9": "honeycomb", F: "circular", "6": "fillword", L: "bi2",
};

const BI2_RESERVED_LENGTH = 32;

function readMetadata(
  type: string,
  readByte: () => number,
  rows: number,
  cols: number,
): FshMetadata | undefined {
  const field = () => readByte() - 0x30;
  const matrix = <T>(value: T) => Array.from({ length: rows }, () => Array<T>(cols).fill(value));
  switch (type) {
    case "2":
    case ">":
    case "C": return { type, arrowCodes: matrix<number | null>(null) };
    case "<": return { type, wallMasks: matrix(0) };
    case "3": {
      const startX = field();
      const startY = field();
      const overlap = field();
      if (startX < 0 || startX >= cols || startY < 0 || startY >= rows) {
        throw new Error(`chainword start (${startX},${startY}) is outside the grid`);
      }
      if (overlap < 0) throw new Error(`invalid chainword overlap ${overlap}`);
      return { type, startX, startY, overlap, directions: matrix(0), markers: matrix(0x01) };
    }
    case "9":
    case "F": {
      const sourceRow = field();
      const ringDirection = field();
      const includeMarker = field();
      if (sourceRow < 0) throw new Error(`invalid ring source row ${sourceRow}`);
      if (ringDirection !== 0 && ringDirection !== 1) throw new Error(`invalid ring direction ${ringDirection}`);
      if (includeMarker < 0 || includeMarker > 3) throw new Error(`invalid ring marker mode ${includeMarker}`);
      return { type, sourceRow, ringDirection, includeMarker, groupIndexes: matrix(0xff) };
    }
    case "L": {
      const overlap = field();
      const clueWidth = field();
      const reserved = Array.from({ length: BI2_RESERVED_LENGTH }, readByte);
      if (overlap < 0 || clueWidth < 0) throw new Error(`invalid Bi-2 header: overlap ${overlap}, clue width ${clueWidth}`);
      return { type, overlap, clueWidth, reserved };
    }
    default: return undefined;
  }
}

export function parseFshBytes(input: Uint8Array | ArrayBuffer): Grid {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!HEADER.every((value, offset) => buf[offset] === value)) throw new Error("file is not SHABLON format");
  if (buf.length < HEADER.length + 3) throw new Error("truncated FSH marker");
  const markerBytes = buf.subarray(HEADER.length, HEADER.length + 3);
  const typeCode = String.fromCharCode(markerBytes[0]);
  const cols = markerBytes[1] - 0x30;
  const rows = markerBytes[2] - 0x30;
  const marker = String.fromCharCode(...markerBytes);
  const templateType = TEMPLATE_TYPES[typeCode];
  if (!templateType) throw new Error(`unsupported template type '${typeCode}' in marker '${marker}'`);
  const formatVersion = typeCode === "S" ? 2 : 1;
  if (cols <= 0 || rows <= 0 || cols > 207 || rows > 207) throw new Error(`bad dimensions in marker '${marker}': ${cols}×${rows}`);

  let index = HEADER.length + 3;
  const readByte = () => {
    if (index >= buf.length) throw new Error(`truncated FSH at ${index}`);
    return buf[index++];
  };
  const fsh = readMetadata(typeCode, readByte, rows, cols);
  const photoBounds = new Map<number, { minRow: number; maxRow: number; minCol: number; maxCol: number; count: number }>();
  const readCell = (row: number, col: number): [Cell, number] => {
    const offset = index;
    const tag = readByte();
    const unexpectedTag = () => new Error(`unexpected byte 0x${tag.toString(16)} at ${offset} in template type '${typeCode}'`);
    if (fsh?.type === "3") {
      if (tag !== 0x01 && tag !== 0x05) throw unexpectedTag();
      const direction = tag === 0x05 ? readByte() : 0;
      const cellMarker = readByte();
      if (tag === 0x05 && direction !== 0x02 && direction !== 0x04 && direction !== 0x06 && direction !== 0x08) {
        throw new Error(`unknown chainword direction byte 0x${direction.toString(16)} at ${offset + 1}`);
      }
      if (cellMarker !== 0x01 && cellMarker !== 0x06) {
        throw new Error(`unknown chainword marker byte 0x${cellMarker.toString(16)} at ${index - 1}`);
      }
      fsh.directions[row][col] = direction;
      fsh.markers[row][col] = cellMarker;
      return ["*", tag];
    }
    if (fsh?.type === "9" || fsh?.type === "F") {
      if (tag !== 0x01 && tag !== 0x02) throw unexpectedTag();
      const groupIndex = readByte();
      if (groupIndex !== 0xff && (fsh.type === "9" ? groupIndex > 5 : groupIndex < 1 || groupIndex > 8)) {
        throw new Error(`invalid ring index ${groupIndex} at ${row},${col}`);
      }
      fsh.groupIndexes[row][col] = groupIndex;
      return [tag === 0x01 ? "*" : "#", tag];
    }
    if (tag === 0x01) return ["*", tag];
    if (tag === 0x02) return ["#", tag];
    if (typeCode === "0" || typeCode === "6" || typeCode === "L") throw unexpectedTag();
    if (fsh?.type === "<") {
      if (tag !== 0x03) throw unexpectedTag();
      fsh.wallMasks[row][col] = readByte();
      return ["*", tag];
    }
    if (tag === 0x25) {
      if (formatVersion !== 2) throw new Error("cutout byte is only valid in SXY templates");
      return ["%", tag];
    }
    if (tag === FSH_PHOTO_CELL_TAG && typeCode === "S") {
      const id = readByte() | (readByte() << 8);
      if (id === 0) throw new Error(`invalid photo ID at ${row},${col}`);
      const area = photoBounds.get(id);
      if (area) {
        area.minRow = Math.min(area.minRow, row);
        area.maxRow = Math.max(area.maxRow, row);
        area.minCol = Math.min(area.minCol, col);
        area.maxCol = Math.max(area.maxCol, col);
        area.count += 1;
      } else {
        photoBounds.set(id, { minRow: row, maxRow: row, minCol: col, maxCol: col, count: 1 });
      }
      return ["#", tag];
    }
    if (tag !== 0x04) throw unexpectedTag();
    const arrow = readByte();
    if (fsh && "arrowCodes" in fsh) {
      if (fsh.type !== "2") decodeExtendedScanwordArrow(arrow);
      fsh.arrowCodes[row][col] = arrow;
      return [legacyArrowCell(arrow), arrow];
    }
    const cell = ARROW_CELLS.get(arrow);
    if (cell) return [cell, arrow];
    throw new Error(`unknown direction byte 0x${arrow.toString(16)}`);
  };

  const data: Cell[][] = Array.from({ length: rows }, () => Array<Cell>(cols).fill("*"));
  const codes = Array.from({ length: rows }, () => Array<number>(cols).fill(0));
  for (let col = 0; col < cols; col += 1) {
    for (let row = 0; row < rows; row += 1) {
      const [cell, code] = readCell(row, col);
      data[row][col] = cell;
      codes[row][col] = code;
    }
  }
  if (fsh && "arrowCodes" in fsh && (fsh.type !== "2" || index < buf.length)) {
    if (buf.length - index < 4) throw new Error(`truncated FSH comment length at ${index}`);
    const length = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(index, true);
    index += 4;
    if (length > buf.length - index) throw new Error(`truncated FSH comment at ${index}`);
    fsh.comment = Array.from(buf.subarray(index, index + length));
    index += length;
  }
  if (typeCode !== "S" && index < buf.length) throw new Error(`unexpected trailing FSH bytes at ${index}`);
  const photoAreas: GridPhotoArea[] = [];
  for (const [id, { minRow, maxRow, minCol, maxCol, count }] of photoBounds) {
    const width = maxCol - minCol + 1;
    const height = maxRow - minRow + 1;
    if (count !== width * height) throw new Error(`photo ID ${id} does not form a filled rectangle`);
    photoAreas.push({ id, row: minRow, col: minCol, width, height });
  }
  photoAreas.sort((a, b) => a.id - b.id);
  return {
    rows, cols, marker, formatVersion, templateTypeCode: typeCode, templateType,
    data: data.map((row) => row.join("")), codes, ...(fsh && { fsh }),
    ...(photoAreas.length > 0 && { photoAreas }),
  };
}

export function markerFor(rows: number, cols: number, formatVersion: 1 | 2 = 2): string {
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1 || rows > 207 || cols > 207) {
    throw new Error(`invalid grid dimensions ${cols}×${rows}`);
  }
  return `${formatVersion === 2 ? "S" : "2"}${String.fromCharCode(0x30 + cols)}${String.fromCharCode(0x30 + rows)}`;
}

function indexPhotoCells(grid: Grid, type: string): Uint16Array | undefined {
  if (!grid.photoAreas?.length) return undefined;
  if (type !== "S") throw new Error("photo tags are only valid in SXY templates");
  const cells = new Uint16Array(grid.rows * grid.cols);
  const ids = new Set<number>();
  for (const { id, row, col, width, height } of grid.photoAreas) {
    if (!Number.isInteger(id) || id < 1 || id > 0xffff || ids.has(id)) throw new Error(`invalid or repeated photo ID ${id}`);
    if (![row, col, width, height].every(Number.isInteger) || row < 0 || col < 0 || width < 1 || height < 1
      || row + height > grid.rows || col + width > grid.cols) {
      throw new Error(`photo ID ${id} is outside the grid`);
    }
    ids.add(id);
    for (let r = row; r < row + height; r += 1) for (let c = col; c < col + width; c += 1) {
      const index = r * grid.cols + c;
      if (cells[index] !== 0 || grid.data[r][c] !== "#") throw new Error(`photo ID ${id} overlaps another area or a non-photo cell at ${r},${c}`);
      cells[index] = id;
    }
  }
  return cells;
}

export function buildFsh(grid: Grid): Uint8Array {
  validate(grid);
  const { fsh } = grid;
  const defaultMarker = markerFor(grid.rows, grid.cols, grid.formatVersion ?? 2);
  const marker = grid.marker || `${fsh?.type ?? grid.templateTypeCode ?? defaultMarker[0]}${defaultMarker.slice(1)}`;
  const type = marker[0];
  if (!TEMPLATE_TYPES[type]) throw new Error(`unsupported template type '${type}' in marker '${marker}'`);
  if (fsh && fsh.type !== type) throw new Error(`FSH metadata does not match template type '${type}'`);
  const photoCells = indexPhotoCells(grid, type);
  const extendedScanword = type === ">" || type === "C";
  const legacyScanword = type === "2" || extendedScanword;
  const scanwordMetadata = fsh && "arrowCodes" in fsh ? fsh : undefined;
  const bytes = [...HEADER, ...Array.from(marker, (character) => character.charCodeAt(0))];
  if (fsh?.type === "3") bytes.push(0x30 + fsh.startX, 0x30 + fsh.startY, 0x30 + fsh.overlap);
  else if (fsh?.type === "9" || fsh?.type === "F") bytes.push(0x30 + fsh.sourceRow, 0x30 + fsh.ringDirection, 0x30 + fsh.includeMarker);
  else if (fsh?.type === "L") {
    if (fsh.reserved.length !== BI2_RESERVED_LENGTH) throw new Error("invalid Bi-2 reserved header length");
    bytes.push(0x30 + fsh.overlap, 0x30 + fsh.clueWidth, ...fsh.reserved);
  } else if (type === "3" || type === "9" || type === "F" || type === "L") {
    throw new Error(`missing FSH metadata for template type '${type}'`);
  }

  const appendArrow = (code: number) => {
    if (extendedScanword) decodeExtendedScanwordArrow(code);
    bytes.push(0x04, code);
  };

  for (let col = 0; col < grid.cols; col += 1) {
    for (let row = 0; row < grid.rows; row += 1) {
      const cell = grid.data[row][col] as Cell;
      const code = grid.codes[row][col];
      if (fsh?.type === "3") {
        if (cell !== "*") throw new Error(`chainword FSH requires a letter at ${row},${col}`);
        const direction = fsh.directions[row][col];
        const cellMarker = fsh.markers[row][col];
        if (direction === 0) bytes.push(0x01, cellMarker);
        else bytes.push(0x05, direction, cellMarker);
      } else if (fsh?.type === "9" || fsh?.type === "F") {
        if (cell !== "*" && cell !== "#") throw new Error(`invalid honeycomb FSH cell at ${row},${col}`);
        bytes.push(cell === "*" ? 0x01 : 0x02, fsh.groupIndexes[row][col]);
      } else if (cell === "*") {
        const wallMask = fsh?.type === "<" ? fsh.wallMasks[row][col] : 0;
        if (type === "<" && (wallMask !== 0 || code === 0x03)) bytes.push(0x03, wallMask);
        else if (scanwordMetadata?.arrowCodes[row][col] === code && legacyArrowCell(code) === "*") appendArrow(code);
        else bytes.push(0x01);
      } else if (cell === "#") {
        const photoId = photoCells?.[row * grid.cols + col] ?? 0;
        if (photoId) bytes.push(FSH_PHOTO_CELL_TAG, photoId & 0xff, photoId >> 8);
        else bytes.push(0x02);
      } else if (cell === "%") {
        if (type !== "S") throw new Error("legacy FSH cannot encode cutouts");
        bytes.push(0x25);
      } else {
        const supported = legacyScanword ? Number.isInteger(code) && code >= 0 && code <= 0xff && legacyArrowCell(code) !== "*"
          : type === "S" && ARROW_CELLS.has(code);
        if (!supported) throw new Error(`unsupported arrow code 0x${code?.toString(16) ?? "??"} at ${row},${col}`);
        appendArrow(code);
      }
    }
  }
  const comment = scanwordMetadata?.comment;
  if (comment || extendedScanword) {
    const length = comment?.length ?? 0;
    bytes.push(length & 0xff, (length >>> 8) & 0xff, (length >>> 16) & 0xff, length >>> 24);
    if (comment) for (const byte of comment) bytes.push(byte);
  }
  return Uint8Array.from(bytes);
}

const ALLOWED = new Set<Cell>(["*", "#", "%", "↓", "→", "↘"]);
const isBarrier = (cell: Cell): boolean => cell === "#" || cell === "%";
type Dir = (typeof DIRS)[keyof typeof DIRS];

export function validate(grid: Grid): void {
  if (grid.data.length !== grid.rows) throw new Error(`bad row count: ${grid.data.length} (expect ${grid.rows})`);
  if (grid.codes.length !== grid.rows) throw new Error(`bad code row count: ${grid.codes.length} (expect ${grid.rows})`);
  grid.data.forEach((row, index) => {
    if (row.length !== grid.cols) throw new Error(`row ${index} length ${row.length} (expect ${grid.cols})`);
    if (grid.codes[index]?.length !== grid.cols) throw new Error(`code row ${index} length ${grid.codes[index]?.length ?? 0} (expect ${grid.cols})`);
    for (const cell of row) if (!ALLOWED.has(cell as Cell)) throw new Error(`invalid char '${cell}' in row ${index}`);
  });
}

export type SlotDirName = "down" | "right";
type StraightSlotScanMode = "arrow" | "classic";
export type SlotScanMode = StraightSlotScanMode | "chainword" | "honeycomb" | "circular";
export type SlotScanModeOption = StraightSlotScanMode | "auto";
export type SlotStart = { number: number; r: number; c: number; dir: SlotDirName; slotId: number; reversed?: boolean };
export type ScanSlotsDetailedOptions = { mode?: SlotScanModeOption; minLen?: number; preferRightOnDualStart?: boolean };
export type ScanSlotsDetailedResult = { mode: SlotScanMode; slots: Slot[]; starts: SlotStart[]; startNumberBySlotId: Map<number, number>; numberGrid: number[][] };

const directionsFor = (cell: Cell): Dir[] => cell === "↓" ? [DIRS.down] : cell === "→" ? [DIRS.right] : cell === "↘" ? [DIRS.down, DIRS.right] : [];
const directionName = (dir: Dir): SlotDirName => dir === DIRS.right ? "right" : "down";

function isLetterAt(grid: Grid, row: number, col: number): boolean {
  const cell = grid.data[row]?.[col] as Cell | undefined;
  return cell !== undefined && !isBarrier(cell);
}

function canStep(grid: Grid, row: number, col: number, dir: Dir, walls?: number[][]): boolean {
  const nextRow = row + dir.dr;
  const nextCol = col + dir.dc;
  if (!isLetterAt(grid, row, col) || !isLetterAt(grid, nextRow, nextCol)) return false;
  if (!walls) return true;
  const [outgoing, incoming] = dir === DIRS.right ? [0x02, 0x08] : [0x01, 0x04];
  return (walls[row][col] & outgoing) === 0 && (walls[nextRow][nextCol] & incoming) === 0;
}

function trace(grid: Grid, row: number, col: number, dir: Dir, walls?: number[][]): [number, number][] {
  const cells: [number, number][] = [];
  for (let r = row, c = col; isLetterAt(grid, r, c); r += dir.dr, c += dir.dc) {
    cells.push([r, c]);
    if (walls && !canStep(grid, r, c, dir, walls)) break;
  }
  return cells;
}

function scanArrowSlots(grid: Grid, minLen: number): Slot[] {
  const slots: Slot[] = [];
  for (let r = 0; r < grid.rows; r += 1) for (let c = 0; c < grid.cols; c += 1) {
    for (const dir of directionsFor(grid.data[r][c] as Cell)) {
      const previous = dir === DIRS.right ? (c === 0 ? null : grid.data[r][c - 1]) : (r === 0 ? null : grid.data[r - 1][c]);
      if (previous != null && !isBarrier(previous as Cell)) continue;
      const cells = trace(grid, r, c, dir);
      if (cells.length >= minLen) slots.push({ id: slots.length, r, c, dir, len: cells.length, cells });
    }
  }
  return slots;
}

function readRunClueBindings(grid: Grid, cells: Slot["cells"], dir: Dir, arrowCodes: (number | null)[][]): SlotClueBinding[] {
  const axis = directionName(dir);
  const bindings: SlotClueBinding[] = [];
  for (const [position, [arrowR, arrowC]] of cells.entries()) {
    const code = arrowCodes[arrowR][arrowC];
    if (code == null) continue;
    const arrow = decodeExtendedScanwordArrow(code).find((component) => component.axis === axis);
    if (!arrow) continue;
    if (position !== (arrow.flagged ? cells.length - 1 : 0)) {
      throw new Error(`${axis} arrow at ${arrowR},${arrowC} is on the wrong end of the answer`);
    }
    const [dr, dc] = CLUE_POSITION_OFFSETS[arrow.cluePos];
    const clueR = arrowR + dr;
    const clueC = arrowC + dc;
    if (grid.data[clueR]?.[clueC] !== "#") {
      throw new Error(`${axis} arrow at ${arrowR},${arrowC} points to an invalid clue cell at ${clueR},${clueC}`);
    }
    bindings.push({ arrowR, arrowC, clueR, clueC, cluePos: arrow.cluePos, flagged: arrow.flagged });
  }
  return bindings;
}

function scanExtendedArrowSlots(grid: Grid, type: ">" | "C", arrowCodes: (number | null)[][], minLen: number): Slot[] {
  const slots: Slot[] = [];
  for (let r = 0; r < grid.rows; r += 1) for (let c = 0; c < grid.cols; c += 1) {
    if (!isLetterAt(grid, r, c)) continue;
    for (const dir of [DIRS.down, DIRS.right]) {
      if (isLetterAt(grid, r - dir.dr, c - dir.dc)) continue;
      const cells = trace(grid, r, c, dir);
      const clueBindings = readRunClueBindings(grid, cells, dir, arrowCodes);
      const len = cells.length;
      if (len < minLen) continue;
      if (type === ">") {
        if (clueBindings.length) slots.push({ id: slots.length, r, c, dir, len, cells, clueBindings });
        continue;
      }
      const first = clueBindings.find((binding) => !binding.flagged);
      const last = clueBindings.find((binding) => binding.flagged);
      if (first || !last) {
        slots.push({ id: slots.length, r, c, dir, len, cells, clueBindings: first ? [first] : [] });
      }
      if (last) {
        const reversedCells = [...cells].reverse();
        const [r, c] = reversedCells[0];
        slots.push({ id: slots.length, r, c, dir, len, cells: reversedCells, clueBindings: [last] });
      }
    }
  }
  return slots;
}

function scanClassicSlots(grid: Grid, minLen: number, preferRight: boolean, walls?: number[][]): Slot[] {
  const slots: Slot[] = [];
  for (let r = 0; r < grid.rows; r += 1) for (let c = 0; c < grid.cols; c += 1) {
    if (!isLetterAt(grid, r, c)) continue;
    const right = !canStep(grid, r, c - 1, DIRS.right, walls) && canStep(grid, r, c, DIRS.right, walls);
    const down = !canStep(grid, r - 1, c, DIRS.down, walls) && canStep(grid, r, c, DIRS.down, walls);
    const dirs: Dir[] = right ? [DIRS.right] : [];
    if (down && !(preferRight && right)) dirs.push(DIRS.down);
    for (const dir of dirs) {
      const cells = trace(grid, r, c, dir, walls);
      if (cells.length >= minLen) slots.push({ id: slots.length, r, c, dir, len: cells.length, cells });
    }
  }
  return slots;
}

const CHAIN_STEPS: Readonly<Partial<Record<number, readonly [dr: number, dc: number]>>> = {
  0x02: [1, 0],
  0x04: [0, 1],
  0x06: [0, -1],
  0x08: [-1, 0],
};

function scanChainwordSlots(grid: Grid, fsh: Extract<FshMetadata, { type: "3" }>, minLen: number): Slot[] {
  const path: [number, number][] = [];
  const wordStarts = [0];
  const visited = new Set<number>();
  let r = fsh.startY;
  let c = fsh.startX;
  if (!isLetterAt(grid, r, c)) throw new Error(`invalid chainword start at ${r},${c}`);
  while (isLetterAt(grid, r, c) && !visited.has(r * grid.cols + c)) {
    visited.add(r * grid.cols + c);
    if (path.length > 0 && fsh.markers[r][c] === 0x06) wordStarts.push(path.length);
    path.push([r, c]);
    const step = CHAIN_STEPS[fsh.directions[r][c]];
    if (!step) break;
    r += step[0];
    c += step[1];
  }

  const slots: Slot[] = [];
  for (const [index, start] of wordStarts.entries()) {
    const nextStart = wordStarts[index + 1];
    // The next word begins at its marker. Its first `overlap` cells also finish this word.
    const end = nextStart === undefined ? path.length : nextStart + fsh.overlap;
    if (end > path.length) throw new Error("chainword overlap extends beyond the end of the path");
    const cells = path.slice(start, end);
    if (cells.length < minLen) continue;
    const [r, c] = cells[0];
    const dir = cells[1][0] === r ? DIRS.right : DIRS.down;
    slots.push({ id: slots.length, r, c, dir, len: cells.length, cells });
  }
  return slots;
}

const CIRCULAR_OFFSETS = [[-1, 0], [0, -1], [1, -1], [2, 0], [2, 1], [1, 2], [0, 2], [-1, 1]] as const;

function scanRingSlots(grid: Grid, fsh: Extract<FshMetadata, { type: "9" | "F" }>, minLen: number): Slot[] {
  const slots: Slot[] = [];
  const step = fsh.ringDirection === 0 ? 1 : -1;
  for (let r = 0; r < grid.rows; r += 1) {
    const p = r & 1;
    const offsets = fsh.type === "9"
      ? [[-1, 0], [p - 1, -1], [p, -1], [1, 0], [p, 1], [p - 1, 1]] as const
      : CIRCULAR_OFFSETS;
    for (let c = 0; c < grid.cols; c += 1) {
      const groupIndex = fsh.groupIndexes[r][c];
      if (groupIndex === 0xff) continue;
      const start = fsh.type === "9" ? groupIndex : groupIndex - 1;
      if (start < 0 || start >= offsets.length) throw new Error(`invalid ring index ${groupIndex} at ${r},${c}`);
      const cells: [number, number][] = [];
      if (fsh.includeMarker & 1) cells.push([r, c]);
      for (let i = 0; i < offsets.length; i += 1) {
        const [dx, dy] = offsets[(start + i * step + offsets.length) % offsets.length];
        if (!isLetterAt(grid, r + dy, c + dx)) throw new Error(`invalid ring cell at ${r + dy},${c + dx} for group at ${r},${c}`);
        cells.push([r + dy, c + dx]);
      }
      if (fsh.includeMarker & 2) cells.push([r, c]);
      if (cells.length >= minLen) slots.push({ id: slots.length, r, c, dir: DIRS.right, len: cells.length, cells });
    }
  }
  return slots;
}

function scanTemplateSlots(grid: Grid, minLen: number, options: ScanSlotsDetailedOptions): { mode: SlotScanMode; slots: Slot[] } {
  const { fsh } = grid;
  const preferRight = options.preferRightOnDualStart ?? false;
  switch (fsh?.type) {
    case ">":
    case "C": return { mode: "arrow", slots: scanExtendedArrowSlots(grid, fsh.type, fsh.arrowCodes, minLen) };
    case "<": return { mode: "classic", slots: scanClassicSlots(grid, minLen, preferRight, fsh.wallMasks) };
    case "3": return { mode: "chainword", slots: scanChainwordSlots(grid, fsh, minLen) };
    case "9": return { mode: "honeycomb", slots: scanRingSlots(grid, fsh, minLen) };
    case "F": return { mode: "circular", slots: scanRingSlots(grid, fsh, minLen) };
  }
  const typeCode = fsh?.type ?? grid.templateTypeCode ?? grid.marker?.[0];
  if (typeCode === "6" || typeCode === "L") {
    throw new Error(`Cannot solve template type '${typeCode}': the FSH file has no word paths`);
  }
  const hasArrows = options.mode === "arrow" || (options.mode !== "classic" && grid.data.some((row) => /[↓→↘]/u.test(row)));
  return hasArrows
    ? { mode: "arrow", slots: scanArrowSlots(grid, minLen) }
    : { mode: "classic", slots: scanClassicSlots(grid, minLen, preferRight) };
}

export function scanSlotsDetailed(grid: Grid, options: ScanSlotsDetailedOptions = {}): ScanSlotsDetailedResult {
  validate(grid);
  const minLen = Math.max(2, Math.trunc(options.minLen ?? 2));
  const { mode, slots } = scanTemplateSlots(grid, minLen, options);
  const numberGrid = Array.from({ length: grid.rows }, () => Array<number>(grid.cols).fill(0));
  const orderedStarts = [...new Set(slots.map((slot) => `${slot.r},${slot.c}`))]
    .map((key) => key.split(",").map(Number) as [number, number]);
  if (mode !== "chainword") orderedStarts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const numberByCell = new Map(orderedStarts.map(([r, c], index) => [`${r},${c}`, index + 1]));
  for (const [key, number] of numberByCell) { const [r, c] = key.split(",").map(Number); numberGrid[r][c] = number; }
  const startNumberBySlotId = new Map<number, number>();
  const starts = slots.map((slot) => {
    const number = numberByCell.get(`${slot.r},${slot.c}`) ?? 0;
    startNumberBySlotId.set(slot.id, number);
    const reversed = grid.fsh?.type === "C" && slot.clueBindings?.[0]?.flagged;
    return { number, r: slot.r, c: slot.c, dir: directionName(slot.dir), slotId: slot.id, ...(reversed && { reversed }) };
  });
  return { mode, slots, starts, startNumberBySlotId, numberGrid };
}

export class SlotCoverageError extends Error {
  readonly cells: [number, number][];

  constructor(cells: [number, number][]) {
    super(`Letter cells do not belong to any word: ${cells.map(([row, col]) => `(${row + 1},${col + 1})`).join(", ")}`);
    this.name = "SlotCoverageError";
    this.cells = cells;
  }
}

/** Check coverage using the same slots that will be sent to the solver. */
export function validateSlotCoverage(grid: Grid, slots: readonly Slot[]): void {
  const covered = new Set(slots.flatMap((slot) => slot.cells.map(([row, col]) => row * grid.cols + col)));
  const cells: [number, number][] = [];
  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.cols; col += 1) {
      const cell = grid.data[row][col];
      if (cell !== "#" && cell !== "%" && !covered.has(row * grid.cols + col)) cells.push([row, col]);
    }
  }
  if (cells.length) throw new SlotCoverageError(cells);
}

export function scanSlots(grid: Grid): Slot[] { return scanSlotsDetailed(grid).slots; }
export function lengthStats(slots: readonly Slot[]): Record<string, number> {
  const stats: Record<string, number> = { total: slots.length };
  for (const slot of slots) stats[slot.len] = (stats[slot.len] ?? 0) + 1;
  return stats;
}

export function findArrowCode(
  grid: Pick<Grid, "rows" | "cols" | "data">,
  row: number,
  col: number,
  directions: readonly ArrowDirection[],
): number | null {
  const wanted = new Set<number>(directions.map((direction) => direction === "right" ? 6 : 8));
  const candidates = Object.entries(CLUE_MAP)
    .map(([code, entries]) => ({ code: Number(code), entries }))
    .filter(({ entries }) => entries.length === wanted.size && entries.every(({ dirKey }) => wanted.has(dirKey)))
    .sort((a, b) => a.code - b.code);
  for (const candidate of candidates) {
    if (candidate.entries.every(({ cluePos }) => {
      const [dr, dc] = CLUE_POSITION_OFFSETS[cluePos] ?? [0, 0];
      const r = row + dr;
      const c = col + dc;
      return r >= 0 && c >= 0 && r < grid.rows && c < grid.cols && grid.data[r][c] === "#";
    })) return candidate.code;
  }
  return null;
}

export function arrowCellForCode(code: number): Cell {
  return ARROW_CELLS.get(code) ?? "→";
}
