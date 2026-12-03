# Ordinary grid geometry benchmark — 2026-11-19

The selected generator creates ordinary **31-column × 23-row** grid geometry
**2.390× faster** on the predeclared primary corpus. Mean time to create and
independently validate **four grids** fell from **41.131 s to 17.208 s** (58.16%).
Word filling, database work and job API latency are outside these measurements.
No photos or cutouts were requested.

| Corpus | Seeds | Paired four-grid packages | Baseline mean package | Candidate mean package | Speedup |
| --- | ---: | ---: | ---: | ---: | ---: |
| Primary, seeds 16–79 | 64 | 128 | 41.131 s | 17.208 s | **2.390×** |
| Additional, seeds 80–127 | 48 | 96 | 33.185 s | 13.963 s | 2.377× |

Every package completed without deadline stops. Each seed ran twice per engine;
the primary therefore contains 512 creation instances but **256 distinct grids**
per engine. The complete campaign contains 896 creation instances and **448
distinct grids** per engine. Identical results between the two engines are
intentional: output, quality and the search trajectory were preserved.

The primary 95% paired-seed bootstrap interval is **2.374–2.406×**, using 20,000
resamples after averaging the two repeats within each seed. The median seed
speedup is 2.398×. The interval describes the tested seed corpus on this machine.
Additional seeds are descriptive evidence and do not extend the primary interval.
Development experiments and single-grid pilots do not contribute to this claim.

## Rules, quality and uniqueness

All paired FSH hashes, grids, arrow codes, quality components, RNG positions and
non-timing search diagnostics matched exactly. Repeats were deterministic. The
existing independent TypeScript validation checked mandatory maximal runs,
coverage, crossings, connectivity, clue ownership, boundary directions, dictionary
length supply and quality components after each successful creation.

Uniqueness was checked separately for each engine after removing same-seed
repetitions, using the four reflection symmetries of a rectangle. Across all 448
grids, all fingerprints and FSH hashes were distinct. The audit checked **99,456
cross-seed pairs per engine** and found no collisions or distance violations.
Minimum blocker distance was **0.486607** across seeds and **0.637736** within
packages, above the unchanged **0.12** threshold. Primary-only within-package
minimum was 0.654412. See the final geometry audit in `analysis/` for exact ratios
and separate primary, additional and cross-corpus comparisons.

## Implementation and checks

The native changes reuse bounded matching scratch buffers and immutable run
coordinates, store short matching options inline, memoize repeated single-clue
matching, and reject impossible word lengths before copying unaffected runs.
Compact graph storage and row bitsets accelerate quality calculation. An exact
feasibility lower bound delays full quality calculation for moves that cannot
improve a strict cutoff; cached trials remain available for later wider cutoffs.
Search order, budgets, RNG and acceptance/diversity criteria are preserved.

The measured source passed 21 Rust release tests, Clippy with warnings denied,
rustfmt, 13 shared mandatory-run fixtures, 33 selected TypeScript unit tests and
native reproducibility, photo/cutout, deadline and cancellation checks before
freezing. Final SHA checks confirmed the tested source and measured addon still
match. TypeScript and lint checks passed in both projects after measurement.
`analysis/final-verification.json` records the checks and their phases.

The old TypeScript topology reference tests were aligned with the existing
mandatory-run rule; production TypeScript topology was not changed. Word-filling
code was not changed. The local native addon was built; running backend processes
were not restarted.

## Measurement protocol

The frozen binaries use Rust 1.93.0 (Homebrew) and unchanged release flags. The
machine was Apple M4 Pro, darwin/arm64, Node v24.11.1. Each sample ran in a fresh
Node process, serially, with AB/BA order balanced and reversed on its repeat.
Process bootstrap is excluded; geometry creation and independent validation are
included. Flags were `count=4`, `repeats=2`, `attempts=40`, `max-calls=8`, and
`max-ms=120000` **per native call**. Stage profiling, family overrides, ignored
diagnostics and trajectory-change allowances were disabled.

The primary corpus and frozen hashes were declared before its measurement.
Additional seeds followed the declared contiguous order. Near the deadline,
admission used only the remaining clock budget and conservative prior batch
duration: seed batches decreased from eight to four, then two. **Every individual
test still requested four grids.** The tail plan is preserved in `metadata/`.
The final measurement ended at 04:14:39 UTC, leaving time for verification and
reporting within the requested six-hour investigation window.

## Recompute the primary result

From this directory, with Python 3.10+ and no native addon or database required:

```sh
python3 -B reproduce/pool_final_primary.py --root . \
  --out-dir /tmp/megacross-geometry-recomputed --bootstrap-resamples 20000
```

The command verifies the eight primary cohorts, their recorded hashes and flags,
completion, exact parity, repeat determinism and geometry uniqueness, then
resamples 64 paired seed clusters. Output timestamps and paths can differ from
the saved analysis; numerical results should match.

`SHA256SUMS` covers every evidence file except itself. Compressed raw files retain
the original JSONL payload bytes; `metadata/package-index.json` records compressed
and uncompressed SHA-256 values. Compiled addons are not included.

## Remeasure from separately built addons

Use the original source at commit `2c0000d6` for the baseline and the current
source for the candidate. Build both using the same compiler and release flags,
with **separate Cargo target directories**; copied source timestamps in a shared
target directory can otherwise reuse the wrong binary. Save each addon before
building the other and compare recorded SHA-256 values.

From `cross/server`, repeat the eight primary cohorts:

```sh
for start in 16 24 32 40 48 56 64 72
do
  pnpm test:template-geometry \
    --baseline=/path/to/baseline/template_generator.node \
    --candidate=/path/to/candidate/template_generator.node \
    --seed-start="$start" --seed-count=8 --count=4 --repeats=2 \
    --attempts=40 --max-calls=8 --max-ms=120000 \
    --out="/tmp/final-primary-$start.jsonl"
done
```

The frozen manifest records the exact artifacts, source hashes and seed plan;
raw configurations record dictionary length counts and runtime. Raw data and
audits are in `raw/` and `analysis/`; the sibling
`template-geometry-2026-11-19.json` contains the investigation summary.
