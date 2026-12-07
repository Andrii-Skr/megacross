import { describe, expect, it } from "vitest";
import { geometryDistance, transposeGeometryFingerprint } from "../../../cross/server/src/templateGenerator/diversity";
import { normalizeGenerationRequest } from "../../../cross/server/src/templateGenerator/generator";
import {
  raceOrientations,
  supportsOrientationRace,
  transposeOrientationRequest,
} from "../../../cross/server/src/templateGenerator/orientationRace";
import type { TemplateGenerationRequest } from "../../../cross/server/src/templateGenerator/types";

const request: TemplateGenerationRequest = {
  cols: 31,
  rows: 23,
  resultCount: 4,
  cutoutPresetId: "none",
  generatorMode: "optimal",
  pictures: { mode: "manual", items: Array.from({ length: 4 }, () => ({ width: 4, height: 4 })) },
};

describe("template search in two orientations", () => {
  it.each([
    [31, 23, true],
    [38, 19, true],
    [24, 25, true], // Exactly 600 cells.
    [23, 26, false],
    [20, 29, false],
    [8, 40, true],
    [10, 30, true], // Exactly 300 cells.
    [10, 29, false],
    [13, 26, true], // Exactly twice as long as wide.
    [13, 25, false],
    [11, 15, false],
    [25, 25, false],
  ] as const)("uses the same search eligibility for %i×%i in either orientation", (cols, rows, expected) => {
    expect(supportsOrientationRace({ ...request, rows, cols })).toBe(expected);
    expect(supportsOrientationRace({ ...request, rows: cols, cols: rows })).toBe(expected);
  });

  it("keeps standard mode on the direct path", () => {
    expect(supportsOrientationRace({ ...request, generatorMode: "standard" })).toBe(false);
  });

  it.each([
    ["source-23x31-stepped-corner", 23, 31, true],
    ["source-21x19-bottom-corner", 21, 19, false],
    ["source-33x33-diagonal", 33, 33, false],
  ] as const)("applies size eligibility to the catalog layout %s", (cutoutPresetId, cols, rows, expected) => {
    const catalogRequest = normalizeGenerationRequest({ ...request, cols, rows, cutoutPresetId });
    expect(supportsOrientationRace(catalogRequest)).toBe(expected);
  });

  it("preserves catalog cutout identity internally and requires the catalog dimensions on public requests", () => {
    const catalogRequest = normalizeGenerationRequest({
      ...request,
      cols: 23,
      rows: 31,
      cutoutPresetId: "source-23x31-stepped-corner",
      pictures: { mode: "manual", items: [{ width: 4, height: 5 }] },
    });
    const transposed = transposeOrientationRequest(catalogRequest);
    expect(transposed).toEqual({
      ...catalogRequest,
      cols: 31,
      rows: 23,
      pictures: { mode: "manual", items: [{ width: 5, height: 4 }] },
    });
    expect(() => normalizeGenerationRequest(transposed)).toThrow(/23×31/);
  });

  it.each([
    "corner",
    "opposite-corners",
    "edge-bite",
    "opposite-edge-bites",
    "stepped-corner",
    "center-window",
  ] as const)("allows the built-in %s cutout in both orientations", (cutoutPresetId) => {
    const original = { ...request, cutoutPresetId };
    expect(supportsOrientationRace(original)).toBe(true);
    const transposed = transposeOrientationRequest(original);
    expect(transposed.cutoutPresetId).toBe(cutoutPresetId);
    expect(supportsOrientationRace(transposed)).toBe(true);
  });

  it("transposes each manual photo in order and preserves the rest of the request", () => {
    const manual = {
      ...request,
      pictures: {
        mode: "manual",
        items: [
          { width: 4, height: 5 },
          { width: 3, height: 3 },
        ],
      },
      dictionaryFilterId: 1,
      seed: "paired-orientation",
    } satisfies TemplateGenerationRequest;
    expect(supportsOrientationRace(manual)).toBe(true);
    const transposed = transposeOrientationRequest(manual);
    expect(transposed).toEqual({
      ...manual,
      rows: manual.cols,
      cols: manual.rows,
      pictures: {
        mode: "manual",
        items: [
          { width: 5, height: 4 },
          { width: 3, height: 3 },
        ],
      },
    });
    expect(transposeOrientationRequest(transposed)).toEqual(manual);
  });

  it("preserves the number of automatic photos when transposing", () => {
    const automatic = { ...request, pictures: { mode: "auto", count: 2 } } satisfies TemplateGenerationRequest;
    expect(supportsOrientationRace(automatic)).toBe(true);
    expect(transposeOrientationRequest(automatic)).toEqual({ ...automatic, rows: request.cols, cols: request.rows });
  });

  it("keeps the first verified lane and drains any work already started by the loser", async () => {
    const slow = Promise.withResolvers<string>();
    const fast = Promise.withResolvers<string>();
    const cancelled = Promise.withResolvers<void>();
    const result = raceOrientations(new AbortController().signal, (orientation, signal) => {
      if (orientation === "transposed") return fast.promise;
      signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
      return slow.promise;
    });
    fast.resolve("transposed candidate");
    await cancelled.promise;
    slow.resolve("requested candidate");
    await expect(result).resolves.toBe("transposed candidate");
  });

  it("keeps searching when the first lane does not verify a candidate", async () => {
    const result = await raceOrientations(new AbortController().signal, async (orientation) => {
      if (orientation === "requested") return undefined;
      return "transposed candidate";
    });
    expect(result).toBe("transposed candidate");
  });

  it("lets the main search continue after an error isolated to the extra lane", async () => {
    const result = raceOrientations(new AbortController().signal, async (orientation) => {
      if (orientation === "transposed") throw new Error("transposed worker failed");
      return undefined;
    });
    await expect(result).resolves.toBeUndefined();
  });

  it("returns no result after cancelling the whole job", async () => {
    const controller = new AbortController();
    const release = Promise.withResolvers<string>();
    const signals: AbortSignal[] = [];
    const result = raceOrientations(controller.signal, (_orientation, signal) => {
      signals.push(signal);
      return release.promise;
    });
    controller.abort();
    release.resolve("candidate reported after cancellation");
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await expect(result).resolves.toBeUndefined();
  });

  it("preserves distances used by the uniqueness check after swapping axes", () => {
    const original = "**#**/#**#*/#**##";
    const other = "***#*/#***#/#*#**";
    const transposed = transposeGeometryFingerprint(original);
    expect(transposed.split("/")).toHaveLength(5);
    expect(transposed.split("/").every((row) => row.length === 3)).toBe(true);
    expect(geometryDistance(transposeGeometryFingerprint(transposed), original)).toBe(0);
    expect(geometryDistance(transposed, transposeGeometryFingerprint(other))).toBe(geometryDistance(original, other));
  });
});
