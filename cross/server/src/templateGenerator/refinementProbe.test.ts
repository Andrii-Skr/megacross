import assert from "node:assert/strict";
import test from "node:test";
import { probeTemplateRefinements } from "./refinementProbe";

test("failed variants are followed by the original template probe", async () => {
  const attempts: Array<{ candidate: string; limit: number; end: number; speculative: boolean }> = [];
  const deadline = Date.now() + 12_000;
  const result = await probeTemplateRefinements("original", ["variant-a", "variant-b"], deadline, 2500,
    async (candidate, limit, end, speculative) => {
      attempts.push({ candidate, limit, end, speculative });
      return speculative ? undefined : { witness: candidate };
    },
  );
  assert.deepEqual(result, { witness: "original" });
  assert.deepEqual(attempts.map(({ candidate, speculative }) => [candidate, speculative]), [
    ["variant-a", true], ["variant-b", true], ["original", false],
  ]);
  assert.ok(attempts.slice(0, 2).every(({ limit, end }) => limit <= 1250 && end <= deadline - 2500));
  assert.equal(attempts[2].limit, 2500);
  assert.equal(attempts[2].end, deadline);
});

test("the first complete variant witness removes the need for stock probing", async () => {
  const attempts: string[] = [];
  const result = await probeTemplateRefinements("original", ["variant-a", "variant-b"], Date.now() + 12_000, 2500,
    async candidate => {
      attempts.push(candidate);
      return candidate === "variant-b" ? { witness: candidate } : undefined;
    },
  );
  assert.deepEqual(attempts, ["variant-a", "variant-b"]);
  assert.deepEqual(result, { witness: "variant-b" });
});

test("when only the reserved stock window remains the original is probed directly", async () => {
  const deadline = Date.now() + 1800;
  const attempts: string[] = [];
  await probeTemplateRefinements("original", ["variant-a", "variant-b"], deadline, 2500,
    async (candidate, _limit, end, speculative) => {
      assert.equal(end, deadline);
      assert.equal(speculative, false);
      attempts.push(candidate);
      return undefined;
    },
  );
  assert.deepEqual(attempts, ["original"]);
});

test("a stop from the solver flow prevents the remaining probes", async () => {
  const attempts: string[] = [];
  const result = await probeTemplateRefinements("original", ["variant-a", "variant-b"], Date.now() + 12_000, 2500,
    async candidate => {
      attempts.push(candidate);
      return { status: "cancelled" };
    },
  );
  assert.deepEqual(attempts, ["variant-a"]);
  assert.deepEqual(result, { status: "cancelled" });
});
