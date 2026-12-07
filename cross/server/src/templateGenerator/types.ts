import type { Grid } from "../types";
import type { CutoutPresetId } from "@megacross/cross-format/template-cutouts";

export { CUTOUT_PRESETS, type CutoutPresetId } from "@megacross/cross-format/template-cutouts";
export const GENERATOR_MODES = ["optimal", "standard"] as const;
export const DEFAULT_GENERATOR_MODE = "optimal";
export type GeneratorMode = (typeof GENERATOR_MODES)[number];

export type PictureSize = { width: number; height: number };
export type PictureRequest =
  | { mode: "auto"; count: number }
  | { mode: "manual"; items: PictureSize[] };

export type TemplateGenerationRequest = {
  rows: number;
  cols: number;
  resultCount: number;
  puzzleType?: "scanword" | "crossword";
  fixedGeometry?: { cutoutCells: Array<[number, number]>; pictures: PictureBounds[] };
  generatorMode?: GeneratorMode;
  dictionaryFilterId?: number | null;
  pictures: PictureRequest;
  cutoutPresetId: CutoutPresetId;
  seed?: string | number | null;
};

export type PictureBounds = PictureSize & { row: number; col: number };

export type TemplateMetrics = {
  slotCount: number;
  intersections: number;
  averageIntersections: number;
  lengthDistribution: Record<string, number>;
  pictureBounds: PictureBounds[];
  cutoutOrientation: string;
  dictionaryVerified: boolean;
  lengthDeviation?: number;
  isolatedClueShare?: number;
  doubleArrowCount?: number;
  qualityScore?: number;
  qualityVersion?: number;
  spatialImbalance?: number;
  pictureImbalance?: number;
  repetition?: number;
  bottleneckShare?: number;
  edgeDirectionPenalty?: number;
  edgeDirectionDeficit?: number;
  topEdgeAlongWords?: number;
  leftEdgeAlongWords?: number;
  maskFamily?: string;
  generationEngine?: "rust" | "typescript";
  searchOrientation?: "requested" | "transposed";
  regionalRepairCount?: number;
  fillabilityConverged?: boolean;
  constrainedShare?: number;
  geometrySearchMs?: number;
  dictionaryPrecheckMs?: number;
  fillVerificationMs?: number;
  fillVerificationAttempts?: number;
};

export type GeneratedTemplate = {
  grid: Grid;
  fsh: Uint8Array;
  fingerprint: string;
  metrics: TemplateMetrics;
  solved?: string[];
  solverRows?: string[];
};

export type TemplateInvariantReport = {
  valid: boolean;
  errors: string[];
  slotCount: number;
  intersections: number;
  averageIntersections: number;
  lengthDistribution: Record<string, number>;
};
