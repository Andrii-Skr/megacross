import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyClueOwnership } from "../src/templateGenerator/clueMatcher";
import { geometryDistance, geometryFingerprint, MIN_GEOMETRY_DISTANCE } from "../src/templateGenerator/diversity";
import { SeededRandom, verifyTemplateInvariants } from "../src/templateGenerator/generator";
import { createGenerationControl, generateNativeCandidate, releaseGenerationControl } from "../src/templateGenerator/nativeGenerator";
import type { TemplateGenerationRequest } from "../src/templateGenerator/types";
import { calculateLengthWeights, templateSupplyDeficit } from "../src/templateGenerator/weights";

// Geometry only: no solver, database, dictionary precheck or persisted jobs.
// Length counts retain the generator's existing dictionary-supply constraint.
const dictionaryCounts = { 2: 96, 3: 721, 4: 1979, 5: 3393, 6: 3817, 7: 3497, 8: 2758, 9: 2041, 10: 1323, 11: 996 };
const weights = calculateLengthWeights(dictionaryCounts);
const arg = (name: string, fallback?: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const integer = (name: string, fallback: number, minimum: number, maximum: number) => {
  const value = Number(arg(name, String(fallback)));
  assert.ok(Number.isInteger(value) && value >= minimum && value <= maximum, `invalid --${name}`);
  return value;
};
const attempts = integer("attempts", 40, 1, 5000);
const count = integer("count", 4, 4, 150);
const maxCalls = integer("max-calls", count, 1, 5000);
assert.ok(maxCalls >= count, "--max-calls must allow the requested number of templates");
const maxMs = integer("max-ms", 60000, 1, 3600000);
const profile = process.argv.includes("--profile");
const maskFamily = arg("mask-family");
assert.ok(maskFamily === undefined || ["periodic", "banded", "woven"].includes(maskFamily), "invalid --mask-family");
const ignoredDiagnostics = new Set((arg("ignore-diagnostics") ?? "").split(",").filter(Boolean));

function sample(seed: string) {
  const request: TemplateGenerationRequest = { rows: 23, cols: 31, resultCount: count,
    pictures: { mode: "auto", count: 0 }, cutoutPresetId: "none", seed };
  let rngPosition = new SeededRandom(seed).position;
  const fingerprints: string[] = [];
  const control = createGenerationControl();
  const calls = [];
  const accepted = [];
  const started = performance.now();
  try {
    for (let call = 0; call < maxCalls && accepted.length < count; call += 1) {
      const callStarted = performance.now();
      const result = generateNativeCandidate({ request, rngPosition, fingerprints, weights, dictionaryCounts,
        attemptBudget: attempts, poolSize: 1, maxMs, profile, maskFamily }, control);
      const ms = performance.now() - callStarted;
      rngPosition = result.rngPosition;
      const c = result.candidate;
      if (c) {
        const report = verifyTemplateInvariants(c.grid);
        assert.ok(report.valid, report.errors.join(", "));
        assert.deepEqual(verifyClueOwnership(c.grid, []), []);
        assert.equal(c.metrics.pictureBounds.length, 0);
        assert.ok(c.grid.data.every((row) => !row.includes("%")));
        assert.equal(templateSupplyDeficit(report.lengthDistribution, report.slotCount, dictionaryCounts, weights), 0);
        assert.equal(geometryFingerprint(c.grid), c.fingerprint);
        for (const previous of fingerprints) assert.ok(geometryDistance(c.fingerprint, previous) >= MIN_GEOMETRY_DISTANCE);
        fingerprints.push(c.fingerprint);
        accepted.push({ fingerprint: c.fingerprint, fshHash: createHash("sha256").update(c.fsh).digest("hex"),
          metrics: c.metrics, grid: c.grid.data, codes: c.grid.codes });
      }
      calls.push({ ms, found: Boolean(c), stopped: result.stopped, rngPosition, diagnostics: result.diagnostics });
      if (result.stopped) break;
    }
    let minimumDistance = 1;
    for (let i = 0; i < fingerprints.length; i += 1) for (let j = 0; j < i; j += 1) {
      minimumDistance = Math.min(minimumDistance, geometryDistance(fingerprints[i], fingerprints[j]));
    }
    return { seed, rows: request.rows, cols: request.cols, requested: count, accepted: accepted.length,
      complete: accepted.length === count, ms: performance.now() - started, calls, candidates: accepted,
      minimumDistance: fingerprints.length > 1 ? minimumDistance : null,
      geometryVerified: accepted.length > 0, geometryValidatedCount: accepted.length, dictionaryVerified: false };
  } finally { releaseGenerationControl(control); }
}

type Sample = ReturnType<typeof sample>;
type RecordResult = { label: string; repeat: number; sample: Sample };
const childSeed = arg("sample");
if (childSeed !== undefined) {
  console.log(JSON.stringify(sample(childSeed)));
} else {
  const seedStart = integer("seed-start", 0, 0, 1000000);
  const seeds = arg("seeds")?.split(",") ?? Array.from({ length: integer("seed-count", 8, 1, 1000) }, (_, i) =>
    seedStart + i === 0 ? "0236d89594bd1609647d12b3" : `geometry-31x23-${seedStart + i}`);
  assert.ok(seeds.every((seed) => seed.trim().length > 0), "seeds must not be empty");
  assert.equal(new Set(seeds).size, seeds.length, "seeds must be unique");
  const repeats = integer("repeats", 1, 1, 100);
  const baseline = arg("baseline");
  const candidate = resolve(arg("candidate") ?? process.env.CROSS_TEMPLATE_NATIVE_PATH ?? fileURLToPath(new URL("../native/template-generator/template_generator.node", import.meta.url)));
  const engines = (baseline ? [{ label: "baseline", path: resolve(baseline) }, { label: "candidate", path: candidate }]
    : [{ label: "candidate", path: candidate }]).map((engine) => ({ ...engine,
      sha256: createHash("sha256").update(readFileSync(engine.path)).digest("hex") }));
  const output = arg("out");
  if (output) {
    mkdirSync(dirname(resolve(output)), { recursive: true });
    writeFileSync(output, "");
  }
  const records: RecordResult[] = [];
  const persist = (record: unknown) => {
    const json = JSON.stringify(record);
    if (output) appendFileSync(output, `${json}\n`);
    return json;
  };
  persist({ kind: "configuration", startedUtc: new Date().toISOString(), seeds, repeats, attempts, count, maxCalls,
    maxMs, engines, dictionaryCounts, profile, candidateMaskFamily: maskFamily, ignoredDiagnostics: [...ignoredDiagnostics],
    system: { platform: process.platform, arch: process.arch, node: process.version, cpu: cpus()[0]?.model },
    trajectoryChangesAllowed: process.argv.includes("--allow-trajectory-change") });
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    for (let index = 0; index < seeds.length; index += 1) {
      const pair: RecordResult[] = [];
      for (const engine of (repeat + index) % 2 ? [...engines].reverse() : engines) {
        const result = await new Promise<Sample>((resolveSample, reject) => {
          const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), `--sample=${seeds[index]}`,
            `--attempts=${attempts}`, `--count=${count}`, `--max-calls=${maxCalls}`, `--max-ms=${maxMs}`, ...(profile ? ["--profile"] : []),
            ...(maskFamily && engine.label === "candidate" ? [`--mask-family=${maskFamily}`] : [])], {
            env: { ...process.env, ...(engine.path ? { CROSS_TEMPLATE_NATIVE_PATH: engine.path } : {}) }, stdio: ["ignore", "pipe", "pipe"],
          });
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (chunk) => { stdout += chunk; });
          child.stderr.on("data", (chunk) => { stderr += chunk; });
          const timeout = setTimeout(() => { child.kill("SIGTERM"); reject(new Error(`benchmark child exceeded watchdog: ${engine.label}/${seeds[index]}`)); }, maxMs * maxCalls + 30000);
          child.once("error", (error) => { clearTimeout(timeout); reject(error); });
          child.once("close", (code) => {
            clearTimeout(timeout);
            if (code !== 0) { reject(new Error(`benchmark child failed (${code}): ${stderr}`)); return; }
            try { resolveSample(JSON.parse(stdout) as Sample); } catch (error) { reject(error); }
          });
        });
        const record = { label: engine.label, repeat, sample: result };
        records.push(record);
        pair.push(record);
        persist({ kind: "sample", ...record });
        console.log(JSON.stringify({ label: engine.label, repeat, seed: result.seed, ms: Math.round(result.ms),
          accepted: result.accepted, requested: count, stopped: result.calls.some((call) => call.stopped),
          minimumDistance: result.minimumDistance }));
      }
      if (pair.length === 2 && !process.argv.includes("--allow-trajectory-change")) {
        const signature = (s: Sample) => ({ candidateHashes: s.candidates.map((c) => createHash("sha256").update(JSON.stringify(c)).digest("hex")),
          calls: s.calls.map(({ ms: _ms, diagnostics, ...call }) => ({ ...call,
            diagnostics: Object.fromEntries(Object.entries(diagnostics).filter(([key]) => !key.endsWith("Ms") && !ignoredDiagnostics.has(key))) })) });
        if (pair.every((record) => record.sample.calls.every((call) => !call.stopped))) {
          assert.deepEqual(signature(pair[0].sample), signature(pair[1].sample), `trajectory changed: ${seeds[index]}`);
          persist({ kind: "parity", repeat, seed: seeds[index], exact: true });
        } else persist({ kind: "parity", repeat, seed: seeds[index], exact: null, reason: "deadline" });
      }
    }
  }
  const summaries = engines.map(({ label }) => {
    const samples = records.filter((record) => record.label === label).map((record) => record.sample);
    return { label, samples: samples.length, accepted: samples.reduce((sum, s) => sum + s.accepted, 0),
      requested: samples.length * count, completePackages: samples.filter((s) => s.complete).length,
      totalMs: samples.reduce((sum, s) => sum + s.ms, 0), stopped: samples.filter((s) => s.calls.some((call) => call.stopped)).length,
      meanQuality: samples.flatMap((s) => s.candidates).reduce((sum, c, _, all) => sum + (c.metrics.qualityScore ?? 0) / all.length, 0) };
  });
  const completePairs = records.filter((r) => r.label === "baseline").flatMap((left) => {
    const right = records.find((r) => r.label === "candidate" && r.repeat === left.repeat && r.sample.seed === left.sample.seed);
    return right && left.sample.complete && right.sample.complete
      && [...left.sample.calls, ...right.sample.calls].every((call) => !call.stopped)
      ? [{ baselineMs: left.sample.ms, candidateMs: right.sample.ms }] : [];
  });
  const ratios = completePairs.map((pair) => pair.baselineMs / pair.candidateMs).sort((a, b) => a - b);
  const middle = Math.floor(ratios.length / 2);
  const allPackagesComplete = summaries.every((summary) => summary.completePackages === summary.samples);
  console.log(persist({ kind: "summary", finishedUtc: new Date().toISOString(), engines: summaries,
    allPackagesComplete,
    completePairs: completePairs.length,
    completePairSpeedup: completePairs.length ? completePairs.reduce((sum, p) => sum + p.baselineMs, 0) / completePairs.reduce((sum, p) => sum + p.candidateMs, 0) : null,
    medianPairedSpeedup: ratios.length ? ratios.length % 2 ? ratios[middle] : (ratios[middle - 1] + ratios[middle]) / 2 : null,
    totalSearchTimeRatio: summaries.length === 2 && summaries[1].totalMs > 0 ? summaries[0].totalMs / summaries[1].totalMs : null }));
  if (!allPackagesComplete && !process.argv.includes("--report-only")) {
    console.error("Incomplete geometry packages; use --report-only to retain a non-passing exploratory run.");
    process.exitCode = 1;
  }
}
