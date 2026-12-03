# Template search: research and implementation

The task is to construct an arrowword geometry and prove that a filtered dictionary
fills every answer, with unique words. A plausible geometry or arc-consistent word
domains alone are not a proof. The native CSP witness remains the acceptance gate.

## Sources and selected techniques

* [Ingrid arc consistency](https://docs.rs/ingrid_core/latest/ingrid_core/arc_consistency/index.html)
  propagates both crossing letters and singleton duplicate exclusions until stable.
  `fillability.ts` now implements both rules, caches letter supports by domain
  version, and exports forced letters to the native solver. Its operation budget
  may stop propagation early; that does not certify satisfiability.
* [Ingrid search](https://docs.rs/ingrid_core/latest/ingrid_core/backtracking_search/index.html)
  combines maintained arc consistency, adaptive variable ordering and restarts.
  The optional native `strongPropagation` mode now maintains arc consistency after
  assignments using bitset letter indexes and the undo trail, and orders variables
  by domain size divided by accumulated conflict degree. Only domains changed by
  forward checking are queued after each assignment. This is our dom/wdeg variant,
  not a copy of Ingrid's entire search implementation.
  The generator uses a two-worker portfolio: classic MRV/LCV and this MAC strategy.
  Both use distinct seeded random tie breakers. `firstSolution` stops the search
  and its sibling as soon as a complete valid witness is found; other fill callers
  retain their existing optimization behavior unless they explicitly opt in.
* [Hoos, adaptive noise for WalkSAT](https://www.cs.ubc.ca/labs/lci/papers/docs2002/hoos-aaai02-adapt.pdf)
  raises diversification during stagnation and reduces it when improvement returns.
  We adapt that principle to valid single-cell moves in clue balancing. Adaptive
  search is a fallback in the third structural batch after four consecutive
  unsuccessful batches, retaining the original
  greedy search and the best valid geometry. This is an adaptation to arrowwords,
  not an implementation of a SAT solver.
* [Dr.Fill](https://arxiv.org/abs/1401.4597) uses weighted CSPs and limited discrepancy
  search for uncertain clue answers. Our dictionary is a hard domain and templates
  have no clue text yet, so clue-probability ranking is not directly applicable.

## Other optimizations

The deterministic geometric objective is cached for at most 512 neighboring masks
per balancing run. Evaluations of already visited masks are skipped. Cache hits do
not consume random numbers; only adaptive search changes the seeded trajectory.

## Reproducing validation

Run `pnpm exec tsx scripts/template-search-benchmark.ts <job-id> --worker` against a
local database. This reads the job's geometry, seed and dictionary filter without
modifying it, and checks every returned witness for dictionary membership and
word uniqueness. `pnpm run test:structure-worker` checks cancellation/deadlines;
the fillability unit tests compare pruning and forced letters against exhaustive
solutions of small crossing grids.

The previous version completed job 9 (same parameters/seed as failed job 8):
23×31, four photos, dictionary filter 1, four results, seven batches, 241.141 seconds.
Comparisons must report successful fills and elapsed time, not just geometries.
One seed is a regression benchmark, not evidence of universal superiority.
The aggressive adaptive-noise experiment returned four fills in 330 seconds;
the conservative fallback returned four in 242 seconds. Early diversification
therefore is not the default. A row-scanner cache was removed after its isolated
benchmark was slower than the direct scan.

The final seeded solver portfolio completed the same four-result regression in
233 seconds (first fill after 24 seconds). A prior run completed in 217 seconds;
these are individual runs, not a statistically established speedup. On the four
persisted geometries, native filling took 3.802 seconds for classic search versus
0.046 seconds for the first-solution portfolio. This measures filling only: the
end-to-end generator is still dominated by structural balancing.

After deploying the rebuilt addon and restarting the local backend, live job 12
completed all four results in 221.595 seconds and five batches, using the same
parameters and seed as job 8. All persisted witnesses were independently checked
for dictionary membership, unique words, geometric invariants and clue ownership.
Each result has four photos with one owned clue per photo and five or six double
arrows. Three-letter answers account for 6.3–8.7% of answers; there are no
two-letter answers in this particular batch (they remain allowed sparingly).

## Geometry construction: October 12 follow-up

Sources were rechecked specifically for layout, not just dictionary filling:

* [Quick generation of crosswords using concatenation (IEEE CoG 2022)](https://ieee-cog.org/2022/assets/papers/paper_194.pdf)
  combines first/best-improvement search and simulated annealing. Its unconstrained
  word-concatenation model does not guarantee our full rectangular coverage,
  embedded definitions or photo ownership, so it is not a drop-in replacement.
* [Ropke & Pisinger, adaptive large neighborhood search](https://pubsonline.informs.org/doi/10.1287/trsc.1050.0135)
  supports multiple competing destroy/repair operators. The follow-up below
  implements a bounded region-level repair inspired by this principle, not the
  full adaptive heuristic from the vehicle-routing paper.
* [Timefold incremental score calculation](https://docs.timefold.ai/timefold-solver/latest/constraints-and-score/score-calculation)
  recommends updating only affected portions instead of recomputing an entire
  problem after every move. This principle is implemented without adding Timefold.
* [Botea's hierarchical CSP](https://www.cse.cuhk.edu.hk/~jlee/cp07Model/pdf/crossword.pdf)
  explicitly fixes blocked cells during solving; despite its title, it is not a
  method for selecting our clue/photo mask.

CPU profiling the first control candidate found 9,777 trial evaluations. Most
time was spent rebuilding string-keyed graphs, enumerating arrow tables and
rescanning the same slots for invariant checks. `MaskRunIndex` now stores runs by
row/column, rescans only trial-flipped lines, and commits line changes only after
accepting a move. Paired trials and rollbacks leave the committed index unchanged.
Connectivity/coverage still receive a full check per trial, using integer cell
indexes and typed arrays rather than string maps. The resulting crossing/length
report is reused during scoring. Final candidates continue to pass the independent
format scanner, ownership verification and complete dictionary witness solver.
Arrow choices are compiled once from the shared format table, preserving ordering
and all supported single/double arrows; no geometric constraint is relaxed.

The first control candidate dropped from 8.222 seconds under CPU profiling to
2.445 seconds in a normal run, with identical fingerprint, RNG position and trial
count. These timings have different instrumentation and are only indicative.
The full read-only four-result benchmark took 81 seconds (previous live run:
221.595 seconds), with the same lengths and five batches. This is one regression
seed, not a general speed guarantee. Topology tests compare 600 seeded masks
against the former string-map algorithm, exercise trial/rollback/paired commits
on grids up to 40×40, and exhaust all 256 local clue neighborhoods for each arrow
direction combination. All seven cutout presets and morphology/diversity smoke
fixtures remain covered.

The installed backend then completed live job 13 in 80.971 seconds: four results,
five batches, no errors. Each result's fingerprint and FSH bytes exactly match its
job-12 counterpart; dictionary witnesses, ownership and all geometric invariants
were independently revalidated. This paired live comparison is approximately
2.74× faster (221.595 / 80.971), preserving the entire control package's geometry.
The selected API/UI/unit suite passed 39 tests; TypeScript/lint passed in both
projects, as did the structure-worker and full generator smoke checks.

## Bounded regional destroy/repair

After exhausting improving single-cell and adjacent-pair moves, clue balancing
can now free a 2×3, 3×2 or 3×3 rectangle near unmatched definitions/answer starts.
`regionalRepair.ts` enumerates the free cells' binary assignments in Gray-code
order. It only evaluates moves affecting at least three cells; singles/pairs were
already covered. Non-mutable cells, photo rectangles/margins and `%` stay fixed.
Every trial is restored in `finally`, including when evaluation throws. Only a
strictly better score with valid connected/covered arrow geometry is accepted.
The incremental run index commits all changed lines together after acceptance.

The repair is limited to two calls per balancing run and 384 evaluations per
call (the utility also enforces a hard 512 ceiling). It does not run on easy
iterations, replace the fast search, or relax any published-result invariant.
`regionalRepairCount` is stored in each result's JSON metrics so an actually
accepted regional move can be distinguished from merely trying the neighborhood.
The best prior fully matched fallback retains its own move count. The usual full
clue/photo ownership, short-word supply and complete dictionary witness checks
still gate publication. No schema migration is needed.

Use `pnpm run test:template-search-benchmark 13 --worker --strong` to test the new
path; append `--no-regional` for the previous search. The seed trajectory changes
once regional search consumes RNG, even if no regional move is accepted: this
must not be confused with a controlled proof that every gain is caused by repair.
The first four-fill experiment took 32 seconds versus about 81 seconds without
repair, and one published geometry used a regional move. This is an individual
run, not a universal speed claim. `pnpm run test:regional-repair-benchmark 13`
compares three seeds with alternating strategy order and checks full witnesses,
dictionary membership and uniqueness without modifying the database.

Tests cover escape from a plateau requiring three simultaneous flips, protected
cells, bounded/reproducible trials, rejection of invalid/non-improving states and
rollback on exceptions. The selected API/UI/unit suite now passes 44 tests.

The paired first-fill experiment completed all six runs with valid witnesses:

| Seed | Previous search | Regional fallback | Batches (previous/new) |
| --- | ---: | ---: | ---: |
| job-13 control | 3.3 s | 10.5 s | 1 / 1 |
| regional-control-1 | 58.0 s | 13.1 s | 2 / 1 |
| regional-control-2 | 49.5 s | 16.5 s | 2 / 1 |

No accepted regional move was needed in these *first* results. On the original
control seed the first geometry takes the same path (no regional trials), so the
timing difference illustrates run-to-run cost variance rather than a regional
algorithm regression. The other seeds consumed regional trials and changed the
subsequent seeded trajectory. Actual accepted regional repair was demonstrated
by the third result in the four-result benchmark, not by this first-fill table.

After installation, live job 14 completed four of four results in 34.534 seconds
and four batches, compared with job 13's 80.971 seconds/five batches on the same
parameters. The first FSH geometry is unchanged; the remaining three differ.
The third result records one accepted regional repair. Independent validation
confirmed complete unique dictionary witnesses, connected covered grids, four
photos with one clue each, five/six double starts and 6.0–8.2% three-letter answers.
No results were appended to an edition. This is a successful control regression,
not a statistically established general speedup or diversity-quality measure.

## Geometry quality and diversity: October 15

The structure worker now compares up to three dictionary-prechecked candidates
instead of returning the first one. Each of its three search rounds has at most
six mask attempts. Periodic, banded and woven masks alternate within a round;
the latter two vary the backbone phase by seeded row bands or by both row and
column bands. They retain protected photos, margins and cutouts, and pass the
same final invariant and ownership checks as periodic masks. A worker checkpoint
preserves the current best candidate and its RNG state if the package deadline
expires while looking for a better candidate. Cancellation still discards it.

`quality.ts` is the shared objective for local balancing and candidate ranking.
It includes lengths/short-answer excess, isolated clues, the double-start target,
clue density across available quadrants, the photo centroid, short diagonal
repetition and bridges in the word-intersection graph. These are explicit soft
preferences, not new geometric validity rules or a claim to measure every aspect
of editorial quality. Feasibility penalties remain separate. Results record
the individual penalties, `maskFamily` and `qualityVersion: 2`; old quality scores
are not directly comparable with version 2.

Length-supply constraints now participate in balancing feasibility as well as
the final gate. This prevents spending the whole search optimizing a matched
mask containing unavailable lengths (for example, length 10 in the control
dictionary) only to discard it at the end. Scarce three-letter caps use the same
shared deficit calculation in both places.

Exact canonical fingerprints retain their previous encoding. Near duplicates
are additionally rejected using minimum blocker-mask Jaccard distance over all
supported reflections/transpositions, with a fixed threshold of 0.12. Shared
letter cells and shared cutouts do not dilute the distance. Only persisted,
accepted geometries form this diversity history, including after job recovery;
failed word fills remain exact exclusions without excluding nearby alternatives.
The threshold never silently relaxes when the requested package is difficult.

Clue diagnostics and final assignment now share `clueMatching.ts`. It partitions
independent resource conflicts, uses augmenting paths for singles and branches
over coupled double choices, including leaving a double unmatched in partial
diagnostics. A relaxed bipartite maximum supplies an admissible upper bound.
Diagnostics allow 16 branching nodes; if that budget cannot establish the
optimum they report `matchingExhaustive: false`, and search diagnostics count
`matchingBudgetExhaustions`. Balancing allows 2,048 branching nodes for a full
assignment at a trial state; the standalone assignment API retains its 100,000
default. A truncated search never certifies impossibility or publishes a partial
assignment. Final ownership verification still requires every resource exactly
once. This bounds repeated expensive assignment attempts during local search.

`node --import tsx scripts/template-quality-benchmark.ts` is a database-free,
geometry-only benchmark of two-result packages: 15×11 without photos, 19×14 with
a photo/corner cutout, and 23×31 with four photos. `--quick` selects the first
fixture and `--large` the last. Each fixture has a 240-second budget. The script
checks invariants, ownership, the quality ranking and pairwise distance, and
prints timing, family, quality components and search diagnostics. It deliberately
does not certify dictionary fillability or benchmark the native word solver.

Unit tests compare maximum clue coverage with exhaustive enumeration on 400
seeded small conflict graphs, including full-assignment feasibility. They also
cover a misleading greedy double choice, explicit budget exhaustion, symmetry-
aware near duplicates, reproducible mask families with protected regions, spatial
concentration, diagonal repetition, crossing bridges and photo balance. Service
tests distinguish rejected word fills from accepted diversity history.

The final geometry-only control run completed all three two-result packages:

| Grid / photos | Results | Elapsed | Distance between results |
| --- | ---: | ---: | ---: |
| 15×11 / none | 2/2 | 1.703 s | ≥ 0.12 |
| 19×14 / one, corner cutout | 2/2 | 3.097 s | 0.803 |
| 23×31 / four | 2/2 | 49.652 s | 0.776 |

The large package's second shortlist improved from its first candidate's 0.5242
to the selected candidate's 0.4515 under quality version 2. These are individual
seeded checks, not a statistical speedup, a human quality evaluation or a proof
of dictionary fillability. The selected unit/API/UI suite passed 55 tests;
the generator/worker smoke checks and TypeScript/lint in both projects passed.

## Mixed directions on the top and left boundaries

The former top-row period of two and left-column period of three seeded almost
exclusively downward starts on row 0 and rightward starts on column 0. Boundary
seeding now mixes variable clue groups, short inward starts and 3–7-cell letter
runs. The initial inward collars are protected only at run ends adjacent to a
clue, leaving interior cells available for legal arrows and clue matching.

`boundary.ts` measures actual scanned word directions. If an edge has an
uninterrupted eight-cell segment with a three-cell-deep collar unobstructed by
photos/cutouts, candidate acceptance requires a word running along that edge.
The existing two-crossing invariant then also requires inward words crossing it.
Smaller/obstructed fragments are exempt. This rule applies to generated results,
not to validation of imported legacy templates. Missing parallel words contribute
to balancing feasibility and add boundary locations to regional repair focus.
An additional soft penalty discourages heavily skewed direction proportions.
Quality version 3 records `edgeDirectionPenalty`, `edgeDirectionDeficit`,
`topEdgeAlongWords` and `leftEdgeAlongWords`; version-2 scores above are historical.

Boundary tests cover seeded variation, all-inward versus mixed directions,
cutout/photo collar exemptions, and a fully generated template with valid
topology and unique clue ownership. The geometry benchmark and all preset smoke
fixtures also check the boundary rule; the 23×31 morphology fixture explicitly
requires both directions on row 0 and column 0.

The updated selected suite passed 59 tests; generator/worker smoke checks and
TypeScript/lint passed in both projects. A separate 23×31, one-photo geometry
preview (`double-test`, no dictionary validation) has three horizontal starts on
row 0 alongside thirteen downward starts, and two downward starts on column 0
alongside eight rightward starts. It passes topology and unique clue ownership.
These are geometry checks, not a word-fill or performance claim. An exploratory
150-second run of the screenshot seed with default dictionary counts did not
produce a candidate; its actual dictionary filter was unavailable, so this is
not a reproduction of the original job. The stricter boundary gate can require
more structural search; the earlier version-2 package timings do not measure it.

## Rust geometry engine

The production worker now uses the separate N-API addon in
`native/template-generator` by default. The Rust port includes mask construction,
all cutout/photo placement rules, incremental runs, topology, clue diagnostics and
full assignment, quality version 3, mixed boundaries, regional repair, adaptive
search, canonical fingerprints and similarity filtering. It receives the shared
format arrow table from TypeScript rather than maintaining another copy.

The job API, request/dictionary handling, dictionary precheck, final word-witness
gate and FSH format stay in their existing layers. `nativeGenerator.ts` performs
an independent TypeScript validation of every returned result, including exact
requested cutout cells, photo sizes, ownership, topology, supply, diversity,
boundaries and every quality component. Generated metrics identify the engine.
`CROSS_TEMPLATE_ENGINE=typescript` explicitly selects the reference engine;
missing/incompatible Rust binaries fail with an actionable build instruction.

Native calls execute inside the structure worker. A process-wide registry of
reference-counted atomic stop flags lets the parent interrupt a call after native
work has started, and native deadlines bound work independently of worker timers.
Tokens are released on completion, timeout, cancellation and startup/post errors.
No forced worker termination is relied upon to interrupt native code.

The paired release-build benchmark uses 24 deterministic scenarios, alternating
engine order, with identical attempt budgets. All RNG states and outcomes match;
the 21 successful geometries have byte-identical FSH. Three scenarios exhaust
their budgets in both engines. Accepted results include five regional repairs,
every cutout, automatic photos and a 40×40 grid; manual-photo behavior is also
independently exercised by the native smoke test.

| Measurement | TypeScript | Rust |
| --- | ---: | ---: |
| Sum of 24 geometry-search calls | 53.300 s | 9.145 s |
| Successful geometries | 21 | 21 |
| Exhausted identical attempt budgets | 3 | 3 |

The observed aggregate speedup is **5.83×** for these calls, including the native
bridge and independent result validation. This does not measure complete job
latency with dictionary prechecking and word filling. It is a local comparison;
future platform/toolchain changes must rerun parity checks. The native worker also
completed the three existing two-result geometry packages; the 23×31/four-photo
package completed in 19.480 seconds, without a paired full-package TS timing.

Validation: 59 selected TypeScript unit/API/UI tests, six Rust unit tests,
Rust Clippy, TypeScript/lint in both projects, native smoke, both worker engines,
all-cutout checks, native deadlines, and cancellation of an actively running native
call. Docker packaging builds and checks the addon in the existing builder/runner
stages. Build and test instructions are in `native/template-generator/README.md`.

## Remaining latency after the Rust port: job 26 replay

A read-only replay of the actual 23×31/four-result request (one automatic photo,
seed `021b3338064faa5811b58ab8`, dictionary filter 1) reproduced the original
83.875-second job in 81.701 seconds. Of that, geometry plus independent checks
consumed 48.936 s, dictionary propagation 1.193 s, and word filling 31.388 s.
A single failed fill used the full 30 s; four successful fills used 1.385 s.
All nine old prechecks hit their five-million-operation cap without converging.
There were 427675 geometry evaluations and just 307 memo-cache hits. Blindly
increasing the cache was therefore not the priority.

Changes:

- Bitset dictionary domains with reusable letter indexes complete propagation
  rather than repeatedly allocating/filtering word-string arrays. Incomplete
  propagation remains an uncertain result, never a rejection proof.
- Comparison can stop at a sufficiently balanced candidate after complete
  propagation; otherwise the worker still compares three candidates. The default
  score threshold is 0.45. A trial threshold of 0.50 reduced latency further but
  slightly worsened average geometry quality on this request, so it was tightened.
- Candidate ranking includes propagation uncertainty and narrow domains.
- A 2.5-second fill probe defers hard candidates. A bounded queue retries them with
  the remaining 30-second budget and a different seed if fresh candidates stall.
  Deferred candidates must still satisfy diversity against subsequently accepted
  results. The solver implementation is unchanged.
- Rust caches rendered slot scans/current-state matching diagnostics, shares
  immutable run coordinates, compacts small matching components and replaces
  repeated visited-buffer allocations with visitation stamps. Optional stage
  profiling found matching dominated the measured kernel search.
- Worker diagnostics and accepted metrics expose stage timings. The dictionary
  is sent/indexed once per job instead of cloned into the worker for every batch.

The final replay completed four verified templates in **41.790 s**:

| Stage | Before | After |
| --- | ---: | ---: |
| Geometry and independent validation | 48.936 s | 37.987 s |
| Dictionary precheck | 1.193 s | 0.065 s |
| Fill verification | 31.388 s | 3.485 s |
| Total package | 81.701 s | 41.790 s |

All four individual quality scores match the original job (mean 0.520772888).
The benchmark independently verifies every solved word against the selected
vocabulary, word uniqueness, geometry/ownership and accepted-result diversity.
`pnpm test:template-pipeline --job-id 26` reproduces the read-only pipeline replay;
`--compare-all --full-fill-budget` disables the scheduling optimizations. This is
one complete request, not an across-the-board speed guarantee. Hard geometry
search remains the largest cost and still benefits from further algorithm work.

A second seed, loaded read-only from job 25, also completed four independently
verified fills (38.634 s). Its mean geometry penalty was 0.530701418 versus
0.489691428 in the saved original package. Early stopping changes the stochastic
trajectory and accepted geometries, so equal or better quality on every seed is
not guaranteed. All hard geometry/dictionary/uniqueness constraints still apply;
use `compareAllCandidates: true` to retain exhaustive shortlist comparison when
that tradeoff is undesirable. This second run is a correctness/quality observation,
not a paired latency comparison with the original job.

Validation after scheduling and native matching changes: 76 unit/API/UI tests,
seven Rust unit tests, all 24 TS/Rust RNG/FSH parity cases (21 successes and three
matched budget exhaustions), native active-cancellation/deadline smoke, both
worker engines, TypeScript and lint in both projects, and Rust Clippy.

Set `CROSS_TEMPLATE_COMPARE_ALL_CANDIDATES=1` for the job service to disable early
shortlist stopping globally. An explicit worker `compareAllCandidates` argument
overrides this setting.

## Mandatory geometric words (2026-10-29)

Every maximal horizontal/vertical letter run of length at least two is now a
mandatory word. This includes runs bounded by the field edge, photos and cutouts;
single-cell runs still need coverage in the other direction. The structural
scanners retain overlong and two-letter runs instead of hiding them. Assignment
rejects excess two-letter words, overlong words, weak words and disconnected
components without selecting a subset. Structural repair scores excess short and
overlong runs and includes their surrounding mutable cells in the repair focus.
Photo/cutout protection and all existing word/clue/dictionary constraints remain.

Final Rust verification compares the materialized arrow slots against all
geometric runs. Independent TypeScript validation compares direction, start and
all cells, with a diagnostic containing the run coordinates and length. Existing
clue ownership checks still require one definition per word. This is confined to
template generation: imports, stored templates and file formats are unchanged.

`pnpm test:template-runs` exercises shared TS/Rust fixtures (including the missing
two-cell word), incremental rollback/commit and structural repairs. Run
`cargo test --locked --manifest-path native/template-generator/Cargo.toml` for the
Rust side, and `node --import tsx scripts/template-run-smoke.ts --fill` to read the
configured Russian dictionary and check two complete unique fills, one with a
5×4 photo and corner cutout. This integration check does not persist results.

The additional constraint changes the search trajectory and can reduce yield
under a fixed budget, particularly with photos and a dictionary missing entire
word lengths. The photo geometry smoke therefore tests geometry independently
of the synthetic sparse dictionary; the integration check retains real dictionary
constraints. On two 15×11 seeds (`profile-15-11`, `parity-3`, 40 attempts, no
photos/cutouts or dictionary constraints), both versions returned 2/2 candidates;
the original native calls took 18/8 ms and the updated independently validated
calls took 23/37 ms. These small, single-run measurements are illustrative, not a
latency guarantee. The real-dictionary integration accepted two filled templates
in about 10.6 seconds across ten seeded search calls, including the photo case.

The broad TypeScript smoke is computationally expensive after this change. The
first run passed the corpus-sized fixtures and the first six cutout cases; its
large enclosed-window search was stopped. The enclosed-window smoke now uses a
15×11 representative mask (large masks remain in the following fixtures). A
separate 23×31 photo stress case did not finish within a 90-second cap, and the
remaining broad TS run was stopped rather than counted as passing. The bounded
native smoke passed all seven cutouts, RNG parity, manual photo geometry and
cancellation; 13 shared geometry fixtures, eight Rust tests, real-dictionary fills,
TypeScript, lint and Clippy passed. No complete large-TS stress result is claimed.

## Search allocation and matching reuse (2026-10-29)

Profiling the strict-run generator found clue matching taking roughly 60–75% of
the large-case native search time. The following changes preserve the search
trajectory, rather than relaxing constraints or changing candidate preferences:

- TypeScript matching uses component-local resource ranks and reusable typed
  arrays for augmenting paths, reservations and selected options. Recursive
  matching no longer allocates Maps/Sets for each single-word completion.
- Both engines cache small conflict components (at most eight starts). Keys
  include resource incidence, option order, remaining shared branch budget and
  full/partial mode; values are option indices, never objects from an old grid.
  Caches live within one structural search, are FIFO-bounded to 2048 entries and
  also cap key storage. A truncated match cannot masquerade as an exact result.
- Rust reuses matching work arrays, maintains reservation counts incrementally,
  and compiles arrow lookup tables by code/direction once per request. The input
  JSON arrow array, code ordering and duplicate-code first-match behavior remain
  unchanged. Final clue ownership and geometric verification remain independent.

`pnpm test:template-search-profile` reports six fixed-seed geometry scenarios.
Use `--typescript --attempts=1` for the TS reference, or the default six attempts
for native profiling. `CROSS_TEMPLATE_TS_MODULE` and `CROSS_TEMPLATE_NATIVE_PATH`
can point to saved baseline versions. Output includes RNG position, geometry,
FSH SHA-256, quality and stage diagnostics. These are bounded geometry trials,
not a promise that every difficult grid can be completed in the attempt budget.

Three paired runs, alternating before/after order and using separate processes,
produced these median totals across the same six cases:

| Engine | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| TypeScript (one attempt per case) | 19.457 s | 10.269 s | 1.895× |
| Rust (six attempts per case) | 10.802 s | 10.128 s | 1.067× |

The three large TS cases improved by 1.732×, 1.973× and 2.063×; small cases were
approximately unchanged (one was about 4% slower). Every pair retained identical
RNG positions, candidate presence, FSH hashes, geometry and quality. Yield stayed
2/6 for these deliberately tight budgets; this is a throughput improvement, not
an improved success rate per attempt. The exact search can do more work before a
wall-clock deadline, while intrinsically difficult layouts still require retries.

Validation: 10 Rust tests, 10 TS quality/search tests, 16,000 direct comparisons
against the previous TS matcher, 13 shared mandatory-run fixtures, deterministic
native/TS smoke including all cutouts and active cancellation, TypeScript/lint
in both projects and Clippy. Two generated grids, including a 5×4 photo with a
corner cutout, also passed complete unique filling against the configured Russian
dictionary without writing jobs/results to the database.

## 23×31 convergence budget (2026-10-29)

The previous balancing limit was `ceil(area / 12)`, or 60 committed moves on a
23×31 board. Under the mandatory-run rule, large masks repeatedly exhausted that
budget before clue ownership and dictionary length supply could converge. The
final change uses `ceil(area / 4)` for boards of at least 600 cells: 179 moves at
23×31. Smaller boards retain the previous limit; the global 180-move ceiling,
cooperative deadlines/cancellation and all geometry/dictionary rules are retained.
Both TypeScript and Rust use the same budget. Large-board RNG trajectories can
therefore differ from the earlier version; this intentionally changes search
scheduling, unlike the matching-only optimization above.

Diagnostics now include `balanceIterations` (state checks, including the final
check) and `balanceIterationLimitStops` (masks discarded at the iteration cap).
`pnpm test:template-large --max-ms=15000` replays three captured requests, with
zero/one photos and the actual dictionary's length counts, without accessing the
DB. Every result is independently checked for mandatory runs, clue ownership,
photo count and dictionary supply. This geometry smoke does not claim full fills.

On the same seeds, counts, 40-attempt cap and 15-second deadline, the prior native
module returned 0/3 grids. The final version returned 3/3 in 8.981, 6.215 and
8.132 seconds. The selected dictionary contains 1323 ten-letter words; the replay
uses that captured count rather than the older synthetic zero-count benchmark.

A read-only full worker replay of the latest no-photo request also completed:
176 unique dictionary words in 35.094 seconds (two fill probes, 0.424227 geometry
penalty). The previous module produced no grid or filled result within a
60-second replay of the same job. These are fixed-seed observations, not a
universal latency guarantee or a four-template package measurement.

The replay script accepts `--result-count` to cap the original package size and
`--max-ms` to bound a run. For example, from `cross/server`:

```
node --import tsx scripts/template-pipeline-benchmark.ts --job-id 36 --result-count 1 --max-ms 90000
```

This reads the job/filter/dictionary but never resumes the job or persists a
result. Failed runs print totals before asserting the requested count.

Photo grids remain harder to fill: the unchanged placement/selection strategy
found valid geometry, but the tested photo worker replay did not complete a fill
within 90 seconds. Longer fill probes did not resolve the tested candidate.
Experiments with corner placement and earlier adaptive diversification were
inconsistent (including slower initial geometry) and were reverted. The final
change retains existing photo placement, quality ranking and fill-probe budgets;
no filled photo result from those experiments is claimed for the shipped code.

Validation of the final code: all three large geometry fixtures; 10 Rust tests;
13 shared mandatory-run fixtures; 20 quality/selection unit tests; native
reproducibility, small TS/Rust parity and active cancellation; a 23×31 one-mask
TS/Rust trajectory comparison; server TypeScript/lint and Clippy. The full
no-photo worker replay above independently verified every filled word, uniqueness,
clue ownership and all geometric invariants.

## Geometry-only package benchmark (2026-11-19)

This investigation targets ordinary **31 columns × 23 rows** templates, with no
photos or cutouts. The timed work constructs geometry and independently validates
it; it does not run the word solver, dictionary propagation, database or job API.
The captured dictionary length counts retain the same supply constraint on both
sides. These timings must not be presented as complete filled-job latency.

`pnpm test:template-geometry` benchmarks packages of **at least four** templates.
Within a package it continues the RNG state and passes every accepted fingerprint
to subsequent searches. Independent TypeScript checks cover mandatory runs,
coverage, crossings, clue ownership, length supply, all quality components and
the existing symmetry-aware minimum geometry distance of 0.12. The benchmark
also records exact FSH hashes, materialized grids, arrow codes and quality.

For example, using separately built and saved release addons:

```sh
pnpm test:template-geometry \
  --baseline=/tmp/baseline/template_generator.node \
  --candidate=/tmp/candidate/template_generator.node \
  --count=4 --repeats=3 --seed-count=8 \
  --max-ms=120000 --max-calls=8 --out=/tmp/template-geometry.jsonl
```

Each sample runs in a fresh Node process. Baseline/candidate order alternates;
request parameters and attempt/deadline budgets are identical. Process bootstrap
is outside the measured package time; independent validation is included. The
configuration records addon SHA-256, platform/CPU, Node version, seeds and flags.
Use a **separate Cargo target directory for each source snapshot**: sharing one
target with copied source timestamps can silently reuse a different binary.

The default comparison requires identical candidate content, per-call RNG states
and non-timing diagnostics. Experiments that intentionally change cache hit counts
can explicitly use `--ignore-diagnostics=matchingCacheHits`; candidate content and
other diagnostics remain checked. `--allow-trajectory-change` is reserved for
algorithm experiments and must be reported as such. Native stage timers are
optional (`--profile`) and cover only parts of the complete package time.

`--max-ms` applies to **each native call**, rather than the whole package. Every
summary reports requested/accepted counts, complete packages and deadline stops.
Incomplete packages make the command fail unless `--report-only` was explicitly
selected for an exploratory run. `completePairSpeedup` covers completed paired
packages without deadline stops; a ratio over incomplete searches is not evidence
of faster successful generation. Repeated/empty seeds are rejected.

The selected implementation preserves the search trajectory rather than changing
its acceptance criteria. Matching uses inline option storage, bounded reusable
scratch buffers and a boolean memo for repeated single-clue matching under the
same reserved resources. The memo retains branch order, budget accounting and
the existing best assignment. Topology reuses immutable run coordinates and
rejects impossible word lengths before copying unaffected runs. Quality builds a
compact word graph and counts clue patterns with row bitsets; its formulas and
floating-point operation order are unchanged. A feasibility lower bound delays
full quality evaluation for moves that cannot beat the current strict cutoff;
the complete trial remains cached for later, wider cutoffs.

The independent materialized-grid verifier, final clue-ownership recount,
mandatory-run rules, dictionary length-supply limits, acceptance thresholds and
symmetry-aware diversity rule are unchanged. The two stale TypeScript topology
reference tests were updated to the already-established mandatory-run rules;
production TypeScript topology behavior was not changed in this investigation.

The frozen primary corpus uses seeds 16–79: 64 seeds, four templates per
package, two repeats, 40 attempts per native call, at most eight calls per
package and a 120-second deadline per call. Both binaries were rebuilt with the
same Rust 1.93.0 toolchain and unchanged release flags. No family override,
trajectory-change allowance, ignored diagnostics or stage profiling was used.
Measurements ran serially on Apple M4 Pro (darwin/arm64, Node v24.11.1), alternating
baseline/candidate order and reversing it for the second repeat.

All 128 paired four-template packages completed without deadline stops. The
512 successful creation instances per engine represent **256 distinct grids**,
because each seed was repeated twice. Baseline package time averaged **41.131 s**;
the selected implementation averaged **17.208 s**, a **2.390× speedup** and **58.16%**
latency reduction. The paired 64-seed cluster bootstrap (20,000 resamples,
repeats averaged within seed) gave a 95% speedup interval of **2.374–2.406×**.
This interval describes uncertainty within the tested corpus on this machine.

Every paired FSH/grid/arrow-code/quality signature, RNG position and non-timing
search diagnostic matched exactly. Repeated runs were deterministic. All 256
primary geometries were distinct, including rectangular reflections; the
minimum cross-seed blocker distance was 0.486607 and the minimum within-package
distance was 0.654412, both above the existing 0.12 threshold. Additional seeds
80–127 followed the predeclared order and are reported separately from the
primary estimate. Near the measurement deadline, only the number of seeds per
batch decreased; each geometry package still requested four templates.

The implementation passed 21 Rust release tests, Clippy for all targets with
warnings denied, rustfmt, 13 shared mandatory-run fixtures, 33 selected TypeScript
unit tests and native reproducibility, cutout/photo, deadline and cancellation
smokes before the source was frozen. Final source SHA checks tied those checks
to the measured addon. TypeScript and lint checks passed in both projects after
measurement. The two old topology reference tests were aligned with the existing
mandatory-run rule; production TypeScript topology was unchanged.

The investigation is recorded in `benchmarks/template-geometry-2026-11-19.json`.
The adjacent `template-geometry-2026-11-19/` evidence directory contains raw
compressed measurements, the frozen manifest, audits and a reproducible analysis.
Development experiments and single-grid pilots are excluded from the primary
performance claim. The measured code and local native addon were updated; running
backend processes were not restarted during the investigation.

## Full generation cycle with dictionary and fill verification (2026-11-19)

The benchmark starts with the saved parameters and seeds from jobs 45 and 37.
Each request asks for four ordinary 31-column × 23-row grids without photos or
cutouts. The timed replay uses the production geometry search, dictionary
precheck and native fill-verification calls on one frozen dictionary in the same
order and the same two native addons. Each accepted grid is round-tripped
through FSH and checked against the mandatory structural rules, the 0.12
minimum geometry distance and a complete fill with distinct dictionary words.
The cap is 20 minutes per package. The runs were serial with opposite testing
order on the two seeds. Other local jobs were active during part of the
measurement. This measures the worker's search work outside the job API and
database writes.

| Seed from job | Baseline (s) | Fresh candidates first (s) | Elapsed reduction | Accepted |
| --- | ---: | ---: | ---: | ---: |
| 45 | 1,040.468 | 453.871 | 56.4% | 4/4 in both |
| 37 | 490.623 | 395.408 | 19.4% | 4/4 in both |
| Total | 1,531.091 | 849.279 | 44.5% | 8/8 in both |

The number of long retries fell from 42 to 15. Fill-verification time fell
from 1,182.783 s to 456.959 s. Geometry time grew from 347.218 s to 391.257 s.
The smallest distance within an accepted package was 0.747331 with the
new order and 0.795918 with the baseline. The average geometry penalty
(lower is better) rose from 0.434420 to 0.476476 on job 45 and fell from
0.443919 to 0.402166 on job 37. These are two seed replays and the native
solver can return different fills for identical FSH files.

The release-fill check starts from blank copies of the four generated FSH files
using issue 88's saved fill profile (job 148). It uses the production
per-template fill, order by complexity and issue context with read-only database
access. Times exclude job writes and export. The source issue, files and fill
job were verified unchanged. A terminal node-limit result means the configured
search ran out of nodes.

| Package | Baseline issue fill | Fresh candidates first, issue fill |
| --- | ---: | ---: |
| 45 | 3/4 in 141.211 s | 3/4 in 82.992 s |
| 37 | 3/4 in 118.246 s | 2/4 in 152.421 s |

Keeping quality-bounded alternatives from the same geometry batch produced
4/4 on job 45 in 553.820 s. Its mean geometry penalty was 0.439944 and the
separate issue fill reached 3/4 in 93.103 s. It took 99.949 s more than changing the retry order alone and filled the same
number of grids under the saved issue profile.

The additional job 42 challenge used an equal eight-minute cap. The baseline
accepted 2/4 and the fresh-first order accepted 3/4. The baseline found its first
grid at 233.727 s versus 331.616 s with the new order. The five accepted results
all passed structural and word checks. These observations compare the number
of valid accepted grids by the deadline.

### Selected retry policy

The new order activates only for an ordinary job that reaches its first long
retry before accepting a grid. It tries three fresh geometry batches between
long retries. The oldest candidate is retried if the deferred queue reaches 32
or if the job reaches its fresh attempt limit. The queue lives in memory and a
server restart discards deferred candidates. Recovery starts from the saved
attempts, RNG position and accepted results. A resumed job with a saved grid
uses the baseline order.

The gate reproduced the queue decisions in the baseline job 37 trace (first
grid accepted from the first batch) and the fresh-first job 45 and 42 traces
(both activated after the third batch). In the separate direct replay of the
selected gate, job 45 produced **4/4** grids in **663.213 s**, 36.3% below the
baseline's 1,040.468 s. The runs were capped at 720 s and 1,200 s respectively
and both finished within their caps. Individual solver calls kept the same
2.5 s or 27.5 s allowance.
The direct run used 12 long retries versus 29 and found its first result
in 478.994 s versus 749.587 s. Its mean geometry penalty was 0.422694 and its
smallest within-package distance was 0.797297. All four saved fills passed
an independent word check. The direct replay matched the first 19 fill
checks of the earlier fresh-first run. The 20th checked the same candidate
and reached the time limit in the direct replay after succeeding earlier.

With the selected package, the saved issue profile filled **4/4 in 46.607 s**
for **709.820 s** of creation plus issue fill. Two repeats with identical FSH
files, options and processing order each filled **3/4**, in 54.600 s and
92.041 s. In both repeats the fourth processed grid reached the node limit.
The original issue and fill job passed the unchanged-state checks in every
completed replay. The first baseline issue replay filled 3/4. A repeat
reached its 175 s outer cutoff after one success and one node-limit result.
Its other two grids had no terminal result.

Server and CrossNext TypeScript and lint checks passed. The 68 tests in the
seven targeted suites cover ordinary and photo layouts, cutouts, recovery,
queue capacity, geometry selection and dictionary verification.

## Fewer crossings and long answers (2026-11-19)

The Rust geometry repair score adds two soft penalties for ordinary 31-column
× 23-row requests. The penalties scale with the excess above 57% of grid area
for intersections and 5% of grid area for answers of length 7–11. The
feasibility term and its lower bound still govern the repair search. The
penalties start at 407 intersections and 36 long answers on this grid size.

Each replay requested four grids using the seed and options from job 37 or
45, the same ordered dictionary, the same fill solver and the current retry
policy. The total cap was 20 minutes per package. The timed interval covered
geometry, dictionary propagation and full native fill verification. Runs
were serial, with the baseline first on 37 and the candidate first on 45.

| Seed from job | Baseline (s) | With the preference (s) | Mean intersections | Mean long answers |
| --- | ---: | ---: | ---: | ---: |
| 37 | 261.729 | 185.324 | 431.75 → 413.25 | 51.50 → 31.50 |
| 45 | 526.881 | 120.182 | 425.50 → 413.75 | 40.50 → 34.00 |
| Total | 788.610 | 305.506 | 428.63 → 413.50 | 46.00 → 32.75 |

All four packages reached 4/4. Total elapsed time fell by 61.3% across
these two seeds, including 508.954 → 115.600 s in fill verification and
18 → 5 long retries. On 37 geometry took 24.189 s longer while fill
verification saved 100.752 s. The existing style penalty, where lower is
better, moved from 0.3861 to 0.4526 on 37 and from 0.4454 to 0.4585 on 45.
Independent checks verified all 16 FSH files, all 2,845 dictionary answers
and distinct answers within each grid. Minimum distances for the new
packages were 0.797342 and 0.832797 against the 0.12 threshold.

A distinct package refill started from the saved FSH files, used the
production complexity order, and removed every previously used answer from
the next grid's frozen dictionary. The native CSP used two serial restarts
with 200,000 nodes and 12 seconds per restart. The result was 2/4 in 59.295 s
versus 4/4 in 2.525 s on 37, and 3/4 in 34.216 s versus 4/4 in 19.830 s on
45. This check covers the common dictionary and package-wide word uniqueness.
Production issue history and definitions were outside this replay.

## Crossing and answer-length targets (2026-11-20)

The structure worker prefers 63–65% of letter cells to participate in two
answers. It compares the change in the package's answer-length distribution
against the same dictionary weights shown in the forecast. Excess answers
of lengths two and four carry additional penalties. The distribution counts
saved grids, including results recovered on resume. The worker compares up to
three batches and can use the best valid candidate outside either target.

For ordinary grids with 31 columns and 23 rows, native search tries two
initial patterns with separated clues and then uses the existing mask
rotation. These attempts share the existing search budget and validation.
They use the same topology, clue ownership, geometric diversity,
dictionary propagation, and full fill checks as the other patterns.

Each serial replay asked for four grids with the same dictionary filter,
seed and solver budget within a pair. The elapsed time includes geometry,
dictionary propagation and complete fill verification before acceptance.
The crossing percentage divides intersections by distinct letter cells.

| Layout | Old → new time (s) | Old → new crossings | Two-letter answers | Four-letter answers |
| --- | ---: | ---: | ---: | ---: |
| Ordinary 31×23, seed from job 45 | 89.60 → 52.70 | 77.12% → 72.73% | 4 → 4 | 235 → 172 |
| Ordinary 31×23, seed from job 37 | 129.64 → 149.50 | 77.23% → 73.77% | 4 → 4 | 248 → 175 |
| 16×22 with one photo and a stepped cutout | 129.14 → 130.41 | 74.55% → 74.55% | 4 → 4 | 99 → 99 |

Each run accepted four grids. The forecast for this dictionary allocates
0.008% of answers to length two and 12.35% to length four. The revised ordinary
packages had 24.47% and 24.93% four-letter answers. Their minimum within-package
geometry distances were 0.687 and 0.810 against the 0.12 minimum. The smallest
individual crossing share was 70.59%. The photo and cutout replays selected
the same four grids. Each successful structure batch had one candidate
after propagation, so ranking could not change the result.

An independent refill of each four-grid package used the saved FSH files,
production complexity order, two restarts with a 12-second and 200,000-node
allowance each, and a shared dictionary with words removed after first use.
All six packages refilled 4/4 with no repeated answers within a package.
Refill time on the ordinary pairs was 0.470 → 0.336 s and 2.673 → 0.396 s.
The separate photo replay enforced imageable answers and took
0.131 → 0.134 s. These replays used the frozen dictionary and package contents.

## Matched 26-48 release (2026-11-20)

The test release has 96 templates matched to the dimensions, photo sizes
and counts, and cutout shapes of the hand-made release. Four historic classic
grids have arrow-clue equivalents at the original dimensions. An early
package has 13,830 crossings among 21,305 letter cells (64.91%) and 6,439
answers. It uses six two-letter and 966 four-letter answers. The hand-made
release uses 32 and 1,403, and the previous R2 generated release uses 93 and
2,121. The saved dictionary contains 96 two-letter and 1,966 four-letter
answers. All 96 new grids pass the generator's structural and clue rules.
The smallest geometry distance is 0.1584 against the existing 0.12 threshold.

The release replay uses the saved 26-48 fill options, the same dictionary
filter and ordered word lists for each answer length, and the existing fill
solver. It times context loading and processing all templates. Each run starts
with unfilled FSH files and a fresh issue word history. Acceptance is measured
from complete fills, photo-answer verification, and the resulting word counts.

| Package | First fill (s) | Second fill (s) | Filled | Within-release repeats, summed over both runs |
| --- | ---: | ---: | ---: | ---: |
| Hand-made 26-48 | 10.170 | 13.420 | 96/96 both times | 0 |
| Earlier generated package, 65.10% | 19.116 | 32.158 | 96/96 both times | 3 |
| Selected generated package, 64.91% | 13.257 | 29.514 | 96/96 both times | 0 |

The runs were serial in hand-made, earlier, selected, selected, earlier,
hand-made order. The second selected run spent 16.257 s across two grids that
needed a strict retry. A separate 64.4% package exhausted the photo-constrained
search on two grids and filled 18 of 20 before the replay stopped at the next
template boundary. A crossing target alone gave no assurance of a fast issue
fill. The selected replacements passed short probes at the projected position
in the release, using distinct real dictionaries with previously used words
removed. Actual issue replays used freshly chosen answers each time.

A second serial comparison used the hand-made release, the selected package,
and a package with three targeted substitutions. The hand-made times were
10.175 and 13.628 s. The selected package took 25.073 and 14.855 s. The three
substitutions brought the crossing share to 64.91%, with 78 grids in the
63–65% band and 958 four-letter answers. This package took 19.591 and 15.222 s.
All six replays filled 96 grids. The four generated replays had no repeated
answers. One hand-made replay reused three answers outside neighboring pages.

A new 32×12 alternative replaced one grid in that package. Its worst short
probe across six real residual-dictionary trials fell from 786 to 42 ms.
The resulting 64.91% package filled all 96 grids in 14.067 and 13.922 s.
Both runs used 6,432 distinct words and completed all 96 short probes.
The hand-made controls in that serial comparison took 10.272 and 10.387 s.
Two further runs of the same generated package took 37.756 and 23.008 s.
Both filled all 96 grids without repeats. One grid took 25.610 s in the
slower run. The corresponding hand-made controls took 9.769 and 11.263 s.
Across eight normal runs, this package filled every grid without repeated
answers. Its median was 15.234 s, with seven runs at or below 30 s. Its
most recent direct comparison took 12.167 and 14.493 s for the generated
package, and 10.249 and 12.048 s for the hand-made controls.

Five further shape-matched substitutions produced a 64.88% package with
6,424 answers, five of length two and 947 of length four. All eight normal
replays filled all 96 grids in 12.075–26.902 s, with a median of 13.380 s.
The eight hand-made controls took 10.121–25.168 s, with a median of 11.150 s.
Seven generated runs had no repeats. One run used the adaptive fallback
for template 26 and repeated five answers. Every hand-made control in these
two windows had distinct answers throughout the release.

Replacing template 26 at the same dimensions, photo size and cutout shape
produced a 64.88% package with a minimum geometry distance of 0.1818. It
needed five two-letter and 949 four-letter answers. In eight normal runs,
all 96 grids filled without repeats in 11.645–22.395 s, median 15.567 s.
Its eight hand-made controls took 10.052–17.138 s, median 12.388 s. Each run
included all templates and used the same saved fill settings and dictionary.
In a direct comparison of the two packages with no observed repeats, the
earlier package took 13.621 and 12.377 s. The package with template 26
replaced took 30.256 and 20.020 s. The hand-made controls took 14.242 and
13.789 s. Both generated packages had ten complete runs without
repeats. The earlier package's maximum was 37.756 s and the replacement
package's maximum was 30.256 s.

Six further pairs confirmed the package with template 26 replaced. Across
all 16 normal runs it filled every grid and used 6,423 distinct words per
run. Its time ranged from 11.425 to 30.256 s, median 15.567 s. Fifteen runs
finished within 30 s. The corresponding 16 hand-made controls took 9.827
to 17.138 s, median 12.388 s. This package is the local test deliverable.

The last comparison also included a shape-matched alternative for template
43. The alternative's two replays took 12.178 and 27.928 s. The delivered
package's two replays took 21.115 and 12.472 s. All four generated runs
filled every grid without repeats.

The delivered package solved 565 of 576 short probes on sampled residual
dictionaries, and the earlier package solved 567. Both solved every probe
on the separately sampled first-half contexts of the independent release
(88 and 90 trials respectively). In the first 14 normal runs, nine of the ten
grids that took over two seconds appeared in the second half of the release.
All ten had 63–65% crossings.

A separately generated 96-grid package had 64.45% crossings, with 95 grids
in the 63–65% band. A selection pass improved its results on held-out short
probes from 208 to 264 successes out of 285. The normal issue replay filled
78 of 79 attempted grids in 156.613 s before the benchmark stopped at a
template boundary. One photo-constrained grid exhausted the node budget.
Two other grids used the neighbor fallback and reused 26 words in total.
The hand-made control filled all 96 in 9.545 s. This package confirms the
importance of testing the full sequence with earlier words removed.
After five shape-matched substitutions, the independent package filled all
96 grids in 26.543 s with 6,469 distinct answers. Two grids needed a strict
retry, and every photo answer passed review-bound and dictionary checks.
Two further normal runs filled all 96 without repeats in 28.646 and
48.566 s. Template 139 took more than seven seconds in all three runs.

A third independent seed generated 95 matched layouts and 475 reserves in
1,180 s of active geometry work. The selected 96-grid package, including
the separately generated 33×33 layout, had 64.50% crossings. The selection
improved short probes on held-out dictionaries from 209 to 273 of 285.
The normal replay filled 64 of 65 attempted grids before the boundary cap
at 150.012 s. The template with three held-out misses exhausted the photo
search, and a second template repeated one word on adaptive fallback.
Replacing those two templates preserved the shape of every grid. Both new
grids passed the short probe in the subsequent full replay. The resulting
package filled all 96 grids in 33.488 s with 6,417 distinct answers.
Two further normal replays filled all 96 without repeats in 100.632 and
60.121 s. The two replacement grids took under 120 ms in both repeats.
Other grids accounted for the longer strict retries.

For 12×22, 16×16 and 16×22 layouts without cutouts and with one supported
photo, the normal generator starts with two dedicated seed attempts and keeps
the existing search budget and pattern rotation. The 16×22 generator also
compares a bounded local refinement for a 4×4 or explicitly requested 4×5
photo. Each alternative goes through the same geometry and full dictionary
fill checks, with time reserved for the original candidate. In two four-grid
pairs, generation including fill verification took 60.20 → 31.31 s and
77.36 → 18.94 s with 4×4 photos. The two 4×5 pairs took 61.78 → 27.57 s and
42.23 → 13.74 s. Both versions completed all four grids in every pair.

A third seed for each photo size used the installed addon and worker source.
The 4×4 pair took 36.41 → 39.50 s and reduced crossings from 70.67% to 65.85%.
The 4×5 pair took 88.58 → 61.79 s and reduced crossings from 71.74% to 64.17%.
Both versions completed four valid grids in each pair. All twelve refined
4×5 grids from the three pairs fell in the crossing band.

Separate seed-only comparisons isolate the initial pattern change. Each arm
created and verified four grids with the same request, dictionary and solver
limits. The alternate photo dimensions in the second series also exercise the
geometry before local refinement.

| Layout | First pair, before → after (s) | Second pair, before → after (s) |
| --- | ---: | ---: |
| 12×22 | 148.972 → 14.901 | 113.733 → 5.580 |
| 16×16 | 95.463 → 36.316 | 131.181 → 6.040 |
| 16×22 | 390.741 → 62.220 | 201.882 → 25.601 |

The fresh installed-refinement pairs were also replayed as four-grid issues.
All four grids filled without repeats in every arm. Each total adds the
measured creation and verification time to the separately measured issue
fill using the same four FSH files.

| Photo in 16×22 layout | Seed-only creation / fill / total (s) | Refined creation / fill / total (s) |
| --- | ---: | ---: |
| 4×4 | 36.407 / 1.652 / 38.059 | 39.499 / 0.833 / 40.332 |
| 4×5 | 88.583 / 2.197 / 90.780 | 61.787 / 0.782 / 62.569 |

Two additional seeds compared the original native addon with the complete
installed change. In the 4×5 case both arms created and filled all four grids
without repeats. Creation and verification took 198.897 → 18.465 s, and the
separate issue fill took 30.013 → 0.759 s. Their sum fell from 228.910 to
19.224 s. In the 4×4 case the original addon produced three grids by the
360 s creation limit. The installed version produced all four in 20.418 s
and filled them without repeats in 1.497 s.
