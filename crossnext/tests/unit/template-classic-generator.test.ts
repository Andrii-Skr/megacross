import { parseFshBytes } from "@megacross/cross-format";
import { describe, expect, it } from "vitest";
import { generateClassicCandidate } from "../../../cross/server/src/templateGenerator/classicGenerator";
import { analyzeFillability } from "../../../cross/server/src/templateGenerator/fillability";
import {
  normalizeGenerationRequest,
  SeededRandom,
  slotsForSolver,
} from "../../../cross/server/src/templateGenerator/generator";
import type { TemplateGenerationRequest } from "../../../cross/server/src/templateGenerator/types";

const request: TemplateGenerationRequest = {
  rows: 5,
  cols: 5,
  resultCount: 1,
  puzzleType: "crossword",
  cutoutPresetId: "none",
  pictures: { mode: "manual", items: [] },
};

describe("classic template generation", () => {
  it("exports a classic FSH and discovers straight word slots without arrows", () => {
    const candidate = generateClassicCandidate(request, new SeededRandom("classic-proof"), new Set(), [], { 5: 6 });
    expect(candidate).not.toBeNull();
    if (!candidate) return;

    const grid = parseFshBytes(candidate.fsh);
    expect(grid.templateTypeCode).toBe("0");
    expect(grid.data.every((row) => /^[*#]+$/u.test(row))).toBe(true);
    const slots = slotsForSolver(grid);
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.every((slot) => slot.len === 5)).toBe(true);

    const letters = ["АБВГД", "ЕЖЗИЙ", "КЛМНО", "ПРСТУ", "ФХЦЧШ"];
    const words = slots.map((slot) => slot.cells.map(([row, col]) => letters[row][col]).join(""));
    expect(analyzeFillability(grid, new Map([[5, words]])).feasible).toBe(true);
  });

  it("rejects masks with scanword-only geometry instead of dropping it during export", () => {
    expect(() =>
      normalizeGenerationRequest({
        ...request,
        fixedGeometry: { cutoutCells: [[2, 2]], pictures: [] },
      }),
    ).toThrow(/classic crossword geometry/u);
  });
});
