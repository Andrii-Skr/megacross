import { describe, expect, it, vi } from "vitest";
import { orderTemplatesWithProbes } from "../../../cross/server/src/services/fillTemplateOrder";
import { slotsForSolver } from "../../../cross/server/src/templateGenerator/generator";

const solve = vi.hoisted(() => vi.fn());
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  availableParallelism: () => 4,
}));
vi.mock("../../../cross/server/src/utils/nativeDlx", () => ({ solveCspNativeAsync: solve }));

const grid = {
  rows: 2,
  cols: 3,
  data: ["→**", "###"],
  codes: [
    [0x18, 1, 1],
    [2, 2, 2],
  ],
};
const slots = slotsForSolver(grid);
const entries = ["a", "b", "protected", "c", "d", "e"].map((name) => ({
  name,
  grid,
  slots,
  lenCounts: new Map([[2, slots.length]]),
}));

describe("fill order probes", () => {
  it.each([
    { maxMs: undefined, concurrent: 4 },
    { maxMs: 1_500, concurrent: 1 },
  ])("keeps equal ranks and protected positions with wall-clock limit $maxMs", async ({ maxMs, concurrent }) => {
    let active = 0;
    let peak = 0;
    solve.mockReset().mockImplementation(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return ["→АБ", "###"];
    });

    const order = await orderTemplatesWithProbes(entries, new Map([[2, ["АБ", "АВ", "АГ", "АД"]]]), {
      seedKey: (entry) => entry.name,
      isProtected: (entry) => entry.name === "protected",
      maxMs,
    });

    expect(order).toEqual(entries);
    expect(solve).toHaveBeenCalledTimes(entries.length - 1);
    expect(peak).toBe(concurrent);
    expect(solve.mock.calls.every(([, , , options]) => options.maxMs === maxMs)).toBe(true);
  });
});
