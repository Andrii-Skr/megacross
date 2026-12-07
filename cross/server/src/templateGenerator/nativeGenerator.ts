import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { arrowCellForCode, buildFsh, CLUE_MAP, CLUE_POSITION_OFFSETS, isSupportedTemplatePictureSize, markerFor } from "@megacross/cross-format";
import { getSourceCutout, sourceCutoutCells } from "@megacross/cross-format/template-cutouts";
import { boundaryDirectionMetrics } from "./boundary";
import { verifyClueOwnership } from "./clueMatcher";
import { geometryFingerprint, isDiverseGeometry } from "./diversity";
import { buildCutout, normalizeGenerationRequest, picturesMatchFillSlots, samePictureBounds, verifyPictureGeometry, verifyTemplateInvariants, withPhotoAreas } from "./generator";
import { evaluateTemplateQuality } from "./quality";
import { ANSWER_LENGTH_CROSSING_TOLERANCE, hasTargetCrossingShare, improvesAnswerLengths, templateCrossingGap, templateCrossingShare } from "./selection";
import { templateSupplyDeficit } from "./weights";
import type { GeneratedTemplate, PictureBounds, PictureSize, TemplateGenerationRequest } from "./types";
import type { Grid } from "../types";

type NativeModule = {
  createGenerationControl(): number;
  cancelGeneration(id: number): void;
  releaseGenerationControl(id: number): void;
  generateTemplate(json: string, control: number): string;
  refineTemplate?(json: string, control: number, maxMs: number): string;
};
let native: NativeModule | undefined;
function addon(): NativeModule {
  if (native) return native;
  const target = process.env.CROSS_TEMPLATE_NATIVE_PATH || fileURLToPath(new URL("../../native/template-generator/template_generator.node", import.meta.url));
  try { native = createRequire(import.meta.url)(target) as NativeModule; }
  catch (cause) { throw new Error("Rust template generator is unavailable; run pnpm build:template-native in cross/server", { cause }); }
  if (typeof native.generateTemplate !== "function" || typeof native.createGenerationControl !== "function" || typeof native.cancelGeneration !== "function" || typeof native.releaseGenerationControl !== "function") {
    native = undefined;
    throw new Error("Rust template generator has an incompatible API; rebuild with pnpm build:template-native");
  }
  return native;
}
export const createGenerationControl = () => addon().createGenerationControl();
export const cancelGeneration = (id: number) => addon().cancelGeneration(id);
export const releaseGenerationControl = (id: number) => addon().releaseGenerationControl(id);

export const TEMPLATE_NATIVE_ARROWS = Object.entries(CLUE_MAP).map(([key, entries]) => {
  const code = Number(key);
  const cell = arrowCellForCode(code);
  return {
    code, directions: entries.map((e) => e.dirKey),
    offsets: entries.map((e) => CLUE_POSITION_OFFSETS[e.cluePos]),
    renderDirections: cell === "↘" ? [8, 6] : cell === "↓" ? [8] : cell === "→" ? [6] : [],
  };
});
export type NativeSearchInput = {
  request: TemplateGenerationRequest;
  rngPosition: number;
  transposeSourceCutout?: boolean;
  fingerprints: string[];
  diversityFingerprints?: string[];
  weights?: Readonly<Record<number, number>>;
  dictionaryCounts?: Readonly<Record<number, number>>;
  attemptBudget?: number;
  poolSize?: number;
  adaptiveSearch?: boolean;
  profile?: boolean;
  regionalRepair?: boolean;
  maskFamily?: string;
  maxMs?: number;
};
type NativeCandidate = {
  slotCount: number; intersections: number; rows: number; cols: number; mask: string[]; codes: number[][]; pictures: PictureBounds[];
  orientation: string; fingerprint: string; quality: ReturnType<typeof evaluateTemplateQuality>;
  regionalRepairCount: number; maskFamily: string;
};
export type NativeSearchResult = { candidate: GeneratedTemplate | null; rngPosition: number; diagnostics: Record<string, number>; stopped: boolean };

function nativeSearchInput(input: NativeSearchInput) {
  const { request: requested, transposeSourceCutout, ...options } = input;
  const source = getSourceCutout(requested.cutoutPresetId);
  // Validate the catalogue ID in its original frame before sending the exact
  // transposed coordinates to the private native search.
  const transposed = source !== undefined && transposeSourceCutout;
  const normalized = normalizeGenerationRequest(transposed
    ? { ...requested, rows: requested.cols, cols: requested.rows }
    : requested);
  const request = transposed ? { ...normalized, rows: normalized.cols, cols: normalized.rows } : normalized;
  const sourceCells = source && sourceCutoutCells(source);
  const catalogCells = transposed ? sourceCells?.map(([row, col]): [number, number] => [col, row]) : sourceCells;
  return {
    ...options,
    request: { ...request, cutoutCells: request.fixedGeometry?.cutoutCells ?? catalogCells },
    optimalGeometry: request.generatorMode === "optimal",
    diversityFingerprints: input.diversityFingerprints ?? input.fingerprints,
    arrows: TEMPLATE_NATIVE_ARROWS,
  };
}

export function generateNativeCandidate(input: NativeSearchInput, control: number): NativeSearchResult {
  const nativeInput = nativeSearchInput(input);
  const output = JSON.parse(addon().generateTemplate(JSON.stringify(nativeWireInput(nativeInput)), control)) as {
    candidate: NativeCandidate | null; rngPosition: number; diagnostics: Record<string, number>; stopped: boolean;
  };
  if (!output.candidate) return { ...output, candidate: null };
  const candidate = materializeNativeCandidate(output.candidate, nativeInput);
  const pictures = candidate.metrics.pictureBounds;
  if (pictures.length && !picturesMatchFillSlots(candidate.fsh, pictures)) {
    return { ...output, candidate: null };
  }
  return { ...output, candidate };
}

function nativeWireInput(input: ReturnType<typeof nativeSearchInput>) {
  const { request } = input;
  const pictures = request.fixedGeometry
    ? { mode: "fixed", items: request.fixedGeometry.pictures }
    : request.pictures;
  return { ...input, request: { ...request, pictures } };
}

function materializeNativeCandidate(c: NativeCandidate, input: ReturnType<typeof nativeSearchInput>): GeneratedTemplate {
  const { request } = input;
  const fail = (reason: string): never => { throw new Error(`Rust template failed independent validation: ${reason}`); };
  if (c.rows !== request.rows || c.cols !== request.cols || c.mask.length !== c.rows || c.codes.length !== c.rows || c.mask.some((r) => r.length !== c.cols || !/^[*#%]+$/u.test(r)) || c.codes.some((r) => r.length !== c.cols)) fail("dimensions or mask");
  const geometry: Grid = {
    rows: c.rows, cols: c.cols, marker: markerFor(c.rows, c.cols, 2), formatVersion: 2,
    templateTypeCode: "S", templateType: "scanword", codes: c.codes,
    data: c.mask.map((row, r) => [...row].map((cell, col) => cell === "*" && c.codes[r][col] ? arrowCellForCode(c.codes[r][col]) : cell).join("")),
  };
  const orientationNames = request.cutoutCells ? ["fixed"]
    : request.cutoutPresetId === "edge-bite" ? ["left", "right", "top", "bottom"]
    : request.cutoutPresetId === "opposite-edge-bites" ? ["left-right", "top-bottom"]
    : request.cutoutPresetId === "none" ? ["none"] : request.cutoutPresetId === "center-window" ? ["center"]
    : ["top-left", "top-right", "bottom-right", "bottom-left"];
  const orientation = orientationNames.indexOf(c.orientation);
  if (orientation < 0) fail("cutout orientation");
  const expectedCutout = request.cutoutCells
    ? new Set(request.cutoutCells.map(([row, col]) => `${row},${col}`))
    : buildCutout(request, { int: () => orientation }).cells;
  for (let r = 0; r < geometry.rows; r += 1) for (let col = 0; col < geometry.cols; col += 1) {
    if ((geometry.data[r][col] === "%") !== expectedCutout.has(`${r},${col}`)) fail("cutout cells");
  }
  const fixed = request.fixedGeometry;
  if (fixed) {
    if (!samePictureBounds(c.pictures, fixed.pictures)) fail("fixed photo bounds");
  } else {
    if (c.pictures.some((p) => !Number.isInteger(p.row) || !Number.isInteger(p.col) || p.row < 0 || p.col < 0 || !isSupportedTemplatePictureSize(p.width, p.height) || p.row + p.height > geometry.rows || p.col + p.width > geometry.cols)) fail("photo dimensions");
    const expectedPictures = request.pictures.mode === "auto" ? request.pictures.count : request.pictures.items.length;
    if (c.pictures.length !== expectedPictures || request.pictures.mode === "manual" && request.pictures.items.some((size, i) => size.width !== c.pictures[i].width || size.height !== c.pictures[i].height)) fail("requested photos");
  }
  const grid = withPhotoAreas(geometry, c.pictures);
  const report = verifyTemplateInvariants(grid);
  if (!report.valid) fail(report.errors.join(", "));
  if (report.slotCount !== c.slotCount || report.intersections !== c.intersections) fail("topology counters");
  if (verifyClueOwnership(grid, c.pictures).length) fail("clue ownership");
  if (!verifyPictureGeometry(grid, c.pictures, fixed !== undefined)) fail("photo bounds");
  const fingerprint = geometryFingerprint(grid);
  if (fingerprint !== c.fingerprint || input.fingerprints.includes(fingerprint) || !isDiverseGeometry(fingerprint, input.diversityFingerprints ?? input.fingerprints)) fail("diversity");
  if (templateSupplyDeficit(report.lengthDistribution, report.slotCount, input.dictionaryCounts, input.weights)) fail("dictionary length supply");
  if (boundaryDirectionMetrics(grid, c.pictures).edgeDirectionDeficit) fail("boundary directions");
  const quality = evaluateTemplateQuality(grid, c.pictures, report, input.weights);
  for (const [key, value] of Object.entries(quality)) {
    const actual = c.quality[key as keyof typeof quality];
    if (!Number.isFinite(actual) || Math.abs(actual - value) > 1e-10) fail(`quality component ${key}`);
  }
  return {
    grid, fsh: buildFsh(grid), fingerprint,
    metrics: { slotCount: report.slotCount, intersections: report.intersections, averageIntersections: report.averageIntersections,
      lengthDistribution: report.lengthDistribution, pictureBounds: c.pictures, cutoutOrientation: c.orientation,
      dictionaryVerified: false, regionalRepairCount: c.regionalRepairCount, maskFamily: c.maskFamily, generationEngine: "rust", ...quality },
  };
}

type NativeRefinement = Pick<NativeCandidate, "mask" | "codes" | "fingerprint" | "quality"> & {
  metrics: { slots: number; crossings: number };
  changed: boolean;
};

const REFINEMENT_PLANS = [
  { crossingWeight: 6, orderSalt: 0x6d2b79f5, crossingCeiling: 0.647 },
  { crossingWeight: 12, orderSalt: 0x9e3779b9, crossingCeiling: 0.645 },
  { crossingWeight: 24, orderSalt: 0x7f4a7c15, crossingCeiling: 0.643 },
];
const OPTIMAL_REFINEMENT_PLANS = [
  { share: 0.5, crossingWeight: 52, crossingCeiling: 0.644, fourWeight: 4, orderSalt: 0x85ebca6b, pairFirst: false },
  { share: 0.25, crossingWeight: 24, crossingCeiling: 0.647, fourWeight: 9, orderSalt: 0x0bd794d6, pairFirst: true },
  { share: 0.25, crossingWeight: 10, crossingCeiling: 0.65, fourWeight: 12, orderSalt: 0x91c35f41, pairFirst: true },
];

export function optimalRefinementBudget(request: TemplateGenerationRequest): number {
  if (requiresTargetCrossingShare(request)) return 18_000;
  return Math.min(18_000, Math.max(1800, request.rows * request.cols * 25));
}

export function requiresTargetCrossingShare(request: TemplateGenerationRequest): boolean {
  if (request.fixedGeometry || request.puzzleType === "crossword") return false;
  const noPictures = request.pictures.mode === "auto" ? request.pictures.count === 0 : request.pictures.items.length === 0;
  return noPictures && request.cutoutPresetId === "none"
    && ((request.cols === 23 && request.rows === 31) || (request.cols === 31 && request.rows === 23));
}

function isSingleFourByFourPicture(pictures: readonly PictureSize[]): boolean {
  return pictures.length === 1 && pictures[0].width === 4 && pictures[0].height === 4;
}

export function supportsNativeRefinement(request: TemplateGenerationRequest): boolean {
  const pictures = request.pictures;
  const supported = pictures.mode === "auto" ? pictures.count === 1 : pictures.items.length === 1
    && pictures.items[0].width === 4 && (pictures.items[0].height === 4 || pictures.items[0].height === 5);
  return request.cols === 16 && request.rows === 22 && request.cutoutPresetId === "none" && supported;
}

type RefinementOptions = {
  crossingWeight: number;
  crossingCeiling: number;
  orderSalt: number;
  maxPasses: number;
  pairFirst: boolean;
  twoWeight?: number;
  threeWeight?: number;
  fourWeight?: number;
  mediumLengthWeight?: number;
  lengthGoalCrossingGap?: number;
  priorLengths?: Readonly<Record<number, number>>;
  preferredPhotoLength?: [number, number];
};

function runNativeRefinement(
  base: GeneratedTemplate, input: NativeSearchInput, control: number, maxMs: number,
  refine: NonNullable<NativeModule["refineTemplate"]>, options: RefinementOptions,
): GeneratedTemplate | null {
  const nativeInput = nativeSearchInput(input);
  const { request } = nativeInput;
  const pictures = base.metrics.pictureBounds;
  const { orderSalt, ...plan } = options;
  const raw = JSON.parse(refine(JSON.stringify({
    input: nativeWireInput(nativeInput),
    mask: base.grid.data.map(row => row.replace(/[^#%]/gu, "*")),
    codes: base.grid.codes.map((codes, row) => codes.map((code, col) => base.grid.data[row][col] === "#" ? 0 : code)),
    pictures,
    maxFlips: 4,
    twoWeight: 12,
    ...plan,
    orderSeed: ((input.rngPosition ^ orderSalt) >>> 0) || 1,
  }), control, maxMs)) as NativeRefinement;
  if (!raw.changed || raw.fingerprint === base.fingerprint) return null;
  const option = materializeNativeCandidate({
    ...raw, slotCount: raw.metrics.slots, intersections: raw.metrics.crossings,
    rows: request.rows, cols: request.cols, pictures, orientation: base.metrics.cutoutOrientation,
    regionalRepairCount: base.metrics.regionalRepairCount ?? 0, maskFamily: base.metrics.maskFamily ?? "",
  }, nativeInput);
  if (pictures.length && !picturesMatchFillSlots(option.fsh, pictures)) return null;
  return option;
}

/** Keep the original search for layouts with a verified crossing window. */
export function refineToTargetCrossingShare(base: GeneratedTemplate, input: NativeSearchInput, control: number, maxMs: number): GeneratedTemplate | null {
  if (hasTargetCrossingShare(base.metrics)) return base;
  const refine = addon().refineTemplate;
  if (!refine) throw new Error("Rust template refinement is unavailable; run pnpm build:template-native in cross/server");
  const started = performance.now();
  let current = base;
  for (const [round, cap] of [9000, 4500, 4500].entries()) {
    const budget = Math.min(cap, maxMs - (performance.now() - started));
    if (budget < 10) break;
    const option = runNativeRefinement(current, input, control, budget, refine, {
      crossingWeight: round === 0 ? 52 : 63,
      crossingCeiling: round === 0 ? 0.644 : 0.647,
      orderSalt: (0x85ebca6b * (round + 1)) >>> 0,
      maxPasses: 64,
      pairFirst: false,
    });
    if (!option) break;
    if (hasTargetCrossingShare(option.metrics)) return option;
    if ((templateCrossingShare(option.metrics) ?? 1) >= (templateCrossingShare(current.metrics) ?? 0)) break;
    current = option;
  }
  return null;
}

export function refineOptimalTemplates(
  base: GeneratedTemplate, input: NativeSearchInput, control: number, maxMs: number,
  priorLengths?: Readonly<Record<number, number>>,
): GeneratedTemplate[] {
  const refine = addon().refineTemplate;
  if (!refine) return [];
  const started = performance.now();
  const variants: GeneratedTemplate[] = [];
  const known = new Set([base.fingerprint]);
  for (const [index, { share, ...plan }] of OPTIMAL_REFINEMENT_PLANS.entries()) {
    const remaining = maxMs - (performance.now() - started);
    const budget = index === OPTIMAL_REFINEMENT_PLANS.length - 1 ? remaining : Math.min(share * maxMs, remaining);
    if (budget < 10) break;
    const source = index === 1 ? variants[0] ?? base : base;
    const option = runNativeRefinement(source, input, control, budget, refine, {
      ...plan, maxPasses: 64, twoWeight: 20, priorLengths,
      preferredPhotoLength: base.metrics.pictureBounds.length ? [4, 6] : undefined,
    });
    if (!option || known.has(option.fingerprint)) continue;
    known.add(option.fingerprint);
    variants.push(option);
  }
  return variants;
}

export function refineTemplateAnswerLengths(
  base: GeneratedTemplate, input: NativeSearchInput, control: number, maxMs: number,
  priorLengths?: Readonly<Record<number, number>>,
): GeneratedTemplate | null {
  if (maxMs < 10) return null;
  const refine = addon().refineTemplate;
  const baseGap = templateCrossingGap(base.metrics);
  if (!refine || baseGap === undefined) return null;
  const strictCrossing = requiresTargetCrossingShare(input.request);
  const option = runNativeRefinement(base, input, control, maxMs, refine, {
    crossingWeight: 20, crossingCeiling: 0.65, orderSalt: 0xf1357aea,
    twoWeight: 20, threeWeight: 22, fourWeight: 24, mediumLengthWeight: 14, priorLengths,
    lengthGoalCrossingGap: strictCrossing ? 0 : baseGap + ANSWER_LENGTH_CROSSING_TOLERANCE,
    maxPasses: 6, pairFirst: true,
    preferredPhotoLength: base.metrics.pictureBounds.length ? [4, 6] : undefined,
  });
  if (!option || !improvesAnswerLengths(base.metrics, option.metrics)) return null;
  return !strictCrossing || hasTargetCrossingShare(option.metrics) ? option : null;
}

export function supportsOpenPhotoCrossingRefinement(base: GeneratedTemplate, request: TemplateGenerationRequest): boolean {
  const { rows, cols } = request;
  if (request.generatorMode !== "optimal" || request.cutoutPresetId !== "none"
    || Math.min(rows, cols) !== 16 || Math.max(rows, cols) !== 22) return false;
  const [photo] = base.metrics.pictureBounds;
  return base.metrics.pictureBounds.length === 1 && Math.min(photo.width, photo.height) === 4
    && Math.max(photo.width, photo.height) <= 5 && (templateCrossingShare(base.metrics) ?? 0) > 0.67;
}

export function refineOpenPhotoCrossings(
  base: GeneratedTemplate, input: NativeSearchInput, control: number, maxMs: number,
  priorLengths?: Readonly<Record<number, number>>,
): GeneratedTemplate | null {
  if (!supportsOpenPhotoCrossingRefinement(base, input.request)) return null;
  const refine = addon().refineTemplate;
  let bestGap = templateCrossingGap(base.metrics);
  if (!refine || bestGap === undefined) return null;
  const started = performance.now();
  let best = base;
  for (const [index, plan] of [
    { crossingWeight: 64, crossingCeiling: 0.649, orderSalt: 0x6577947d, pairFirst: true },
    { crossingWeight: 60, crossingCeiling: 0.645, orderSalt: 0x44c24612, pairFirst: false },
    { crossingWeight: 64, crossingCeiling: 0.65, orderSalt: 0xcfb2b5df, pairFirst: true },
  ].entries()) {
    const remaining = maxMs - (performance.now() - started);
    const budget = index < 2 ? Math.min(remaining, maxMs / 3) : remaining;
    if (budget < 10 || bestGap === 0) break;
    const option = runNativeRefinement(best, input, control, budget, refine, {
      ...plan, priorLengths, lengthGoalCrossingGap: Math.max(0, bestGap - 0.001), maxPasses: 24,
      twoWeight: 20, threeWeight: 18, fourWeight: 22, mediumLengthWeight: 4, preferredPhotoLength: [4, 6],
    });
    if (!option) continue;
    const gap = templateCrossingGap(option.metrics);
    if (gap === undefined || gap >= bestGap || (templateCrossingShare(option.metrics) ?? 0) < 0.63 || [2, 3, 4].some(length =>
      (option.metrics.lengthDistribution[length] ?? 0) > (base.metrics.lengthDistribution[length] ?? 0))) continue;
    best = option;
    bestGap = gap;
  }
  return best === base ? null : best;
}

/** Refine only an already verified stock candidate. Every variant uses the same native bridge checks. */
export function refineNativeCandidates(base: GeneratedTemplate, input: NativeSearchInput, control: number, maxMs: number): GeneratedTemplate[] {
  const pictures = base.metrics.pictureBounds;
  const requested = input.request.pictures;
  const matchesRequest = requested.mode === "auto"
    ? isSingleFourByFourPicture(pictures)
    : pictures.length === 1 && pictures[0].width === requested.items[0]?.width
      && pictures[0].height === requested.items[0]?.height;
  if (maxMs < 10 || !supportsNativeRefinement(input.request) || !matchesRequest) return [];
  const refine = addon().refineTemplate;
  if (!refine) return [];
  const started = performance.now();
  const known = new Set([base.fingerprint]);
  const variants: GeneratedTemplate[] = [];
  for (const [index, plan] of REFINEMENT_PLANS.entries()) {
    const remaining = maxMs - (performance.now() - started);
    if (remaining < 10) break;
    const branchMs = remaining / (REFINEMENT_PLANS.length - index);
    const option = runNativeRefinement(base, input, control, branchMs, refine, {
      ...plan, maxPasses: 32, pairFirst: true, preferredPhotoLength: [4, 6],
    });
    if (!option || known.has(option.fingerprint)) continue;
    known.add(option.fingerprint);
    variants.push(option);
  }
  return variants;
}
