#!/usr/bin/env python3
"""Analyze geometry-only benchmark JSONL without pooling different experiments.

Usage:
  python3 analyze_geometry_benchmarks.py suite1.jsonl suite2.jsonl --out report.json

Run after timing sessions finish. Standard library only; no DB, solver, network,
production mutation, or benchmark execution. Bootstrap units are paired seeds;
repeats are averaged within a seed first. Partial pairs never become an overall
speedup. Blocker uniqueness compares different seeds within an engine, using
exact 713-bit masks modulo the four rectangular reflection symmetries.
"""

from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import math
import platform
import random
import statistics
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROWS, COLS = 23, 31
MASK_BYTES = (ROWS * COLS + 7) // 8
QUALITY_KEYS = (
    "qualityVersion", "qualityScore", "lengthDeviation", "isolatedClueShare",
    "doubleArrowCount", "spatialImbalance", "pictureImbalance", "repetition",
    "bottleneckShare", "edgeDirectionPenalty", "edgeDirectionDeficit",
    "topEdgeAlongWords", "leftEdgeAlongWords",
)


def finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def reject_constant(value: str) -> None:
    raise ValueError(f"non-finite JSON constant {value}")


def read_jsonl(path: Path) -> dict[str, Any]:
    records, errors = [], []
    digest = hashlib.sha256()
    line_count = 0
    with path.open("rb") as stream:
        for line_count, raw in enumerate(stream, 1):
            digest.update(raw)
            if not raw.strip():
                continue
            try:
                value = json.loads(raw, parse_constant=reject_constant)
                if not isinstance(value, dict):
                    raise ValueError("record must be an object")
                records.append(value)
            except (UnicodeDecodeError, ValueError) as error:
                errors.append({"line": line_count, "error": str(error)})
    configs = [record for record in records if record.get("kind") == "configuration"]
    if len(configs) != 1:
        errors.append({"error": f"expected one configuration, found {len(configs)}"})
    summaries = [record for record in records if record.get("kind") == "summary"]
    if len(summaries) > 1:
        errors.append({"error": "multiple terminal summaries; refusing to pool runs"})
    return {
        "path": str(path.resolve()), "sha256": digest.hexdigest(), "lineCount": line_count,
        "records": records, "configuration": configs[0] if len(configs) == 1 else {},
        "summary": summaries[0] if len(summaries) == 1 else None, "errors": errors,
    }


def sample_problems(sample: dict[str, Any], expected_count: Any) -> list[str]:
    problems = []
    requested, accepted = sample.get("requested"), sample.get("accepted")
    candidates = sample.get("candidates")
    if not isinstance(requested, int) or isinstance(requested, bool) or requested < 1:
        problems.append("invalid-requested-count")
    if not isinstance(accepted, int) or isinstance(accepted, bool) or accepted < 0:
        problems.append("invalid-accepted-count")
    if not isinstance(candidates, list):
        problems.append("missing-candidate-list")
    elif any(not isinstance(candidate, dict) for candidate in candidates):
        problems.append("invalid-candidate-record")
    elif accepted != len(candidates):
        problems.append("accepted-count-does-not-match-candidates")
    if requested != expected_count:
        problems.append("requested-count-does-not-match-configuration")
    if sample.get("complete") is True and accepted != requested:
        problems.append("complete-flag-does-not-match-counts")
    if not finite_number(sample.get("ms")) or sample["ms"] <= 0:
        problems.append("invalid-elapsed-ms")
    if not isinstance(sample.get("calls"), list):
        problems.append("missing-calls")
    elif any(not isinstance(call, dict) or not isinstance(call.get("diagnostics", {}), dict) for call in sample["calls"]):
        problems.append("invalid-call-record")
    if (sample.get("rows"), sample.get("cols")) != (ROWS, COLS):
        problems.append("not-ordinary-23x31-orientation")
    return problems


def stopped(sample: dict[str, Any]) -> bool:
    calls = sample.get("calls")
    return isinstance(calls, list) and any(isinstance(call, dict) and call.get("stopped") is True for call in calls)


def usable(sample: dict[str, Any], expected_count: Any) -> bool:
    return not sample_problems(sample, expected_count) and sample.get("complete") is True and not stopped(sample)


def percentile(values: list[float], probability: float) -> float:
    ordered = sorted(values)
    rank = probability * (len(ordered) - 1)
    low, high = math.floor(rank), math.ceil(rank)
    return ordered[low] + (ordered[high] - ordered[low]) * (rank - low)


def paired_stats(seed_pairs: list[dict[str, Any]], resamples: int, confidence: float, rng_seed: int) -> dict[str, Any]:
    """One independent unit per seed, irrespective of configured repeat count."""
    if not seed_pairs:
        return {"seedCount": 0, "speedup": None, "medianSeedSpeedup": None, "bootstrap": None}
    baseline = [pair["baselineMeanMs"] for pair in seed_pairs]
    candidate = [pair["candidateMeanMs"] for pair in seed_pairs]
    ratios = [left / right for left, right in zip(baseline, candidate)]
    result = {
        "seedCount": len(seed_pairs), "seeds": [pair["seed"] for pair in seed_pairs],
        "baselineSumOfSeedMeansMs": sum(baseline), "candidateSumOfSeedMeansMs": sum(candidate),
        "baselineObservedPairedTotalMs": sum(pair["baselineTotalMs"] for pair in seed_pairs),
        "candidateObservedPairedTotalMs": sum(pair["candidateTotalMs"] for pair in seed_pairs),
        "speedup": sum(baseline) / sum(candidate), "medianSeedSpeedup": statistics.median(ratios),
        "seedRatios": ratios, "bootstrap": None,
    }
    if len(seed_pairs) < 2 or resamples == 0:
        result["bootstrapUnavailableReason"] = "fewer-than-two-seeds" if len(seed_pairs) < 2 else "disabled"
        return result
    rng = random.Random(rng_seed)
    total_ratios, median_ratios = [], []
    for _ in range(resamples):
        indices = rng.choices(range(len(seed_pairs)), k=len(seed_pairs))
        total_ratios.append(sum(baseline[i] for i in indices) / sum(candidate[i] for i in indices))
        median_ratios.append(statistics.median(ratios[i] for i in indices))
    tail = (1.0 - confidence) / 2.0
    result["bootstrap"] = {
        "method": "paired seed cluster bootstrap; repeats averaged within seed; percentile interval",
        "confidence": confidence, "resamples": resamples, "randomSeed": rng_seed,
        "speedupCI": [percentile(total_ratios, tail), percentile(total_ratios, 1 - tail)],
        "medianSeedSpeedupCI": [percentile(median_ratios, tail), percentile(median_ratios, 1 - tail)],
        "scope": "exploratory uncertainty for the tested seed corpus, not a universal performance guarantee",
    }
    return result


def quality_parity(pairs: list[tuple[str, int, dict[str, Any], dict[str, Any]]], tolerance: float,
                   ignored_diagnostics: list[str]) -> dict[str, Any]:
    mismatches, missing, layout_mismatches, diagnostic_mismatches = [], [], [], []
    exact = True
    max_difference = 0.0
    quality_values: dict[str, list[float]] = {"baseline": [], "candidate": []}
    ignored = set(ignored_diagnostics)

    def call_signature(sample: dict[str, Any]) -> list[dict[str, Any]]:
        output = []
        for call in sample.get("calls", []):
            clean = {key: value for key, value in call.items() if key not in {"ms", "diagnostics"}}
            clean["diagnostics"] = {
                key: value for key, value in call.get("diagnostics", {}).items()
                if not key.endswith("Ms") and key not in ignored
            }
            output.append(clean)
        return output

    for seed, repeat, left, right in pairs:
        lc, rc = left.get("candidates", []), right.get("candidates", [])
        if len(lc) != len(rc):
            layout_mismatches.append({"seed": seed, "repeat": repeat, "reason": "candidate-count"})
        if call_signature(left) != call_signature(right):
            diagnostic_mismatches.append({"seed": seed, "repeat": repeat})
        for index, (a, b) in enumerate(zip(lc, rc)):
            if a.get("fshHash") is None or b.get("fshHash") is None:
                missing.append({"seed": seed, "repeat": repeat, "index": index, "field": "fshHash"})
            elif a["fshHash"] != b["fshHash"]:
                layout_mismatches.append({"seed": seed, "repeat": repeat, "index": index, "reason": "fsh-hash"})
            for side, item in (("baseline", a), ("candidate", b)):
                value = item.get("metrics", {}).get("qualityScore")
                if finite_number(value):
                    quality_values[side].append(float(value))
            for key in QUALITY_KEYS:
                av, bv = a.get("metrics", {}).get(key), b.get("metrics", {}).get(key)
                if not finite_number(av) or not finite_number(bv):
                    missing.append({"seed": seed, "repeat": repeat, "index": index, "field": key})
                    continue
                difference = abs(av - bv)
                max_difference = max(max_difference, difference)
                exact = exact and av == bv
                if difference > tolerance:
                    mismatches.append({"seed": seed, "repeat": repeat, "index": index, "field": key,
                                       "baseline": av, "candidate": bv, "absoluteDifference": difference})
    complete = bool(pairs) and not missing
    return {
        "comparedRepeatPairs": len(pairs), "completeQualityEvidence": complete,
        "allQualityComponentsExact": complete and exact,
        "allQualityComponentsWithinTolerance": complete and not mismatches,
        "absoluteTolerance": tolerance, "maximumAbsoluteDifference": max_difference if complete else None,
        "qualityMismatches": mismatches[:100], "missingEvidence": missing[:100],
        "layoutHashesEqual": bool(pairs) and not layout_mismatches and not any(item["field"] == "fshHash" for item in missing),
        "layoutMismatches": layout_mismatches[:100],
        "callsAndNonTimingDiagnosticsEqual": bool(pairs) and not diagnostic_mismatches,
        "diagnosticMismatches": diagnostic_mismatches[:100], "ignoredDiagnostics": sorted(ignored),
        "baselineMeanQuality": statistics.mean(quality_values["baseline"]) if quality_values["baseline"] else None,
        "candidateMeanQuality": statistics.mean(quality_values["candidate"]) if quality_values["candidate"] else None,
    }


def blocker_orbit(candidate: dict[str, Any], sample: dict[str, Any]) -> tuple[tuple[int, ...] | None, str | None]:
    rows = candidate.get("grid", candidate.get("mask"))
    if (sample.get("rows"), sample.get("cols")) != (ROWS, COLS):
        return None, "dimensions"
    if not isinstance(rows, list) or len(rows) != ROWS or any(not isinstance(row, str) or len(row) != COLS for row in rows):
        return None, "missing-or-invalid-grid"
    pictures = candidate.get("metrics", {}).get("pictureBounds", candidate.get("pictures"))
    if pictures is None:
        return None, "photo-metadata-missing"
    if pictures:
        return None, "photos-present"
    if any("%" in row for row in rows):
        return None, "cutout-present"
    variants = [0, 0, 0, 0]
    for r, row in enumerate(rows):
        for c, cell in enumerate(row):
            if cell != "#":
                continue
            for index, (rr, cc) in enumerate(((r, c), (ROWS - 1 - r, c), (r, COLS - 1 - c), (ROWS - 1 - r, COLS - 1 - c))):
                variants[index] |= 1 << (rr * COLS + cc)
    return tuple(variants), None


def uniqueness(samples: list[dict[str, Any]], detail_limit: int) -> dict[str, Any]:
    """The caller supplies one engine only; cross-engine equality is irrelevant."""
    owners: dict[int, dict[str, list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
    raw_masks, seeds, skipped = set(), set(), Counter()
    occurrences = 0
    package_violations, package_minima = [], []
    for record in samples:
        sample, local = record["sample"], []
        seed = sample["seed"]
        candidates = sample.get("candidates")
        if not isinstance(candidates, list):
            skipped["invalid-candidate-list"] += 1
            continue
        for index, candidate in enumerate(candidates):
            if not isinstance(candidate, dict):
                skipped["invalid-candidate-record"] += 1
                continue
            orbit, reason = blocker_orbit(candidate, sample)
            if orbit is None:
                skipped[reason] += 1
                continue
            canonical = min(orbit)
            location = {"source": record.get("source"), "label": record["label"], "seed": seed,
                        "repeat": record["repeat"], "index": index, "fshHash": candidate.get("fshHash")}
            owners[canonical][seed].append(location)
            raw_masks.add(orbit[0])
            seeds.add(seed)
            occurrences += 1
            local.append((orbit, location))
        minimum = 1.0
        for (a, _), (b, _) in itertools.combinations(local, 2):
            distance = min((a[0] ^ other).bit_count() / max(1, (a[0] | other).bit_count()) for other in b)
            minimum = min(minimum, distance)
            if distance < 0.12:
                package_violations.append({"source": record.get("source"), "label": record["label"],
                                           "seed": seed, "repeat": record["repeat"], "distance": distance})
        if len(local) > 1:
            package_minima.append(minimum)
    collisions, seed_pairs = [], set()
    for mask, by_seed in owners.items():
        if len(by_seed) < 2:
            continue
        seed_pairs.update(itertools.combinations(sorted(by_seed), 2))
        collisions.append({
            "blockerOrbitSha256": hashlib.sha256(mask.to_bytes(MASK_BYTES, "big")).hexdigest(),
            "canonicalBlockerBitsHex": format(mask, "x"), "seeds": sorted(by_seed),
            "occurrencesBySeed": {seed: locations[:detail_limit] for seed, locations in sorted(by_seed.items())},
        })
    return {
        "definition": "exact # blocker masks on 23 rows × 31 columns modulo identity, row reflection, column reflection, both; no transpose",
        "comparisonScope": "within this engine; same-seed repetitions do not count as cross-seed collisions",
        "candidateOccurrences": occurrences, "distinctSeeds": len(seeds), "seedList": sorted(seeds),
        "uniqueRawBlockerMasks": len(raw_masks), "uniqueSymmetryClasses": len(owners),
        "distinctSeedOrbitPairs": sum(len(by_seed) for by_seed in owners.values()),
        "sameSeedOrbitOccurrencesExcludedFromCrossSeedTest": occurrences - sum(len(by_seed) for by_seed in owners.values()),
        "classesSharedAcrossDifferentSeeds": len(collisions), "seedPairsWithAnyCollision": len(seed_pairs),
        "crossSeedUniqueWithinObservedCorpus": not collisions if occurrences else None,
        "collisionDetails": collisions[:detail_limit], "collisionDetailsTruncated": len(collisions) > detail_limit,
        "skippedCandidateCounts": dict(skipped),
        "computedWithinPackageMinimumDistance": min(package_minima) if package_minima else None,
        "withinPackageDistanceViolations": package_violations[:detail_limit],
        "withinPackageDistanceViolationCount": len(package_violations),
    }


def engine_provenance(engine: dict[str, Any], rehash: bool) -> dict[str, Any]:
    recorded = engine.get("sha256")
    if not isinstance(recorded, str) or len(recorded) != 64 or any(c not in "0123456789abcdefABCDEF" for c in recorded):
        recorded = None
    result = {"label": engine.get("label"), "path": engine.get("path"), "recordedRunSha256": recorded,
              "currentFilesystemSha256": None, "currentMatchesRecorded": None}
    if rehash and engine.get("path"):
        try:
            current = sha256_file(Path(engine["path"]))
            result["currentFilesystemSha256"] = current
            result["currentMatchesRecorded"] = current.lower() == recorded.lower() if recorded else None
        except OSError as error:
            result["currentArtifactReadError"] = str(error)
    return result


def analyze_suite(data: dict[str, Any], args: argparse.Namespace, suite_index: int) -> tuple[dict[str, Any], list[tuple[str | None, dict[str, Any]]]]:
    config = data["configuration"]
    samples = [record for record in data["records"] if record.get("kind") == "sample"]
    samples = [{**record, "source": data["path"]} for record in samples]
    indexed, errors = {}, list(data["errors"])
    expected_seeds = config.get("seeds", [])
    repeats = config.get("repeats", 1)
    if not isinstance(expected_seeds, list) or not all(isinstance(seed, str) for seed in expected_seeds):
        expected_seeds = []
        errors.append({"error": "invalid configured seeds"})
    if len(set(expected_seeds)) != len(expected_seeds):
        errors.append({"error": "configured seeds must be unique"})
        expected_seeds = list(dict.fromkeys(expected_seeds))
    if not isinstance(repeats, int) or isinstance(repeats, bool) or repeats < 1:
        repeats = 0
        errors.append({"error": "invalid configured repeat count"})
    for record in samples:
        sample = record.get("sample")
        if not isinstance(sample, dict) or not isinstance(sample.get("seed"), str):
            errors.append({"error": "invalid sample/seed"})
            continue
        if not isinstance(record.get("label"), str) or not isinstance(record.get("repeat"), int) or isinstance(record.get("repeat"), bool) or record["repeat"] < 0:
            errors.append({"error": "invalid sample label/repeat"})
            continue
        key = (record["label"], record["repeat"], sample["seed"])
        if key in indexed:
            errors.append({"error": "duplicate sample key", "key": key})
            continue
        indexed[key] = record
    expected = [(seed, repeat) for seed in expected_seeds for repeat in range(repeats)]
    expected_set = set(expected)
    unexpected = [list(key) for key in indexed if (key[2], key[1]) not in expected_set]
    if unexpected:
        errors.append({"error": "samples outside configured seed/repeat corpus", "keys": unexpected})
    labels = [engine.get("label") for engine in config.get("engines", [])]
    labels = list(dict.fromkeys(label for label in labels + [record.get("label") for record in samples] if isinstance(label, str)))
    engine_summaries, uniqueness_input, global_records = {}, {}, []
    provenance = [engine_provenance(engine, not args.skip_artifact_rehash) for engine in config.get("engines", [])]
    provenance_by_label = {item["label"]: item for item in provenance}
    for label in labels:
        selected = [record for key, record in indexed.items() if key[0] == label]
        selected_samples = [record["sample"] for record in selected]
        missing = [{"seed": seed, "repeat": repeat} for seed, repeat in expected if (label, repeat, seed) not in indexed]
        invalid = [{"seed": sample["seed"], "repeat": record["repeat"], "problems": sample_problems(sample, config.get("count"))}
                   for record, sample in zip(selected, selected_samples) if sample_problems(sample, config.get("count"))]
        engine_summaries[label] = {
            "observedSamples": len(selected), "expectedSamples": len(expected), "missingSamples": missing,
            "requestedGeometries": sum(sample.get("requested", 0) for sample in selected_samples if isinstance(sample.get("requested"), int)),
            "acceptedGeometries": sum(sample.get("accepted", 0) for sample in selected_samples if isinstance(sample.get("accepted"), int)),
            "completePackages": sum(sample.get("complete") is True for sample in selected_samples),
            "stoppedPackages": sum(stopped(sample) for sample in selected_samples),
            "usableCompletePackages": sum(usable(sample, config.get("count")) for sample in selected_samples),
            "invalidSamples": invalid,
            "producerGeometryVerifiedSamples": sum(sample.get("geometryVerified") is True for sample in selected_samples),
            "producerExplicitGeometryValidatedCount": sum(sample.get("geometryValidatedCount", 0) for sample in selected_samples if isinstance(sample.get("geometryValidatedCount"), int)),
            "samplesWithoutExplicitGeometryValidatedCount": sum("geometryValidatedCount" not in sample for sample in selected_samples),
            "totalObservedSearchMs": sum(sample["ms"] for sample in selected_samples if finite_number(sample.get("ms"))),
        }
        uniqueness_input[label] = selected
        artifact_hash = provenance_by_label.get(label, {}).get("recordedRunSha256")
        effective_settings = {
            "maskFamily": config.get("candidateMaskFamily") if label == args.candidate_label else None,
            "dictionaryCounts": config.get("dictionaryCounts"), "rows": ROWS, "cols": COLS,
        }
        settings_hash = hashlib.sha256(json.dumps(effective_settings, sort_keys=True).encode()).hexdigest()
        identity = f"{artifact_hash}:{settings_hash}" if artifact_hash else f"unrecorded:{data['path']}:{label}"
        global_records.extend((identity, {**record, "artifactSha256": artifact_hash,
                                         "effectiveEngineSettings": effective_settings}) for record in selected)
    seed_pairs, eligible_pairs, partial_pairs, exclusions = [], [], [], []
    for seed in expected_seeds:
        matched = []
        seed_exclusions = []
        for repeat in range(repeats):
            left = indexed.get((args.baseline_label, repeat, seed))
            right = indexed.get((args.candidate_label, repeat, seed))
            reasons = []
            for label, record in ((args.baseline_label, left), (args.candidate_label, right)):
                if record is None:
                    reasons.append(f"{label}:missing")
                else:
                    sample = record["sample"]
                    reasons.extend(f"{label}:{reason}" for reason in sample_problems(sample, config.get("count")))
                    if sample.get("complete") is not True:
                        reasons.append(f"{label}:incomplete")
                    if stopped(sample):
                        reasons.append(f"{label}:stopped")
            if reasons:
                seed_exclusions.append({"seed": seed, "repeat": repeat, "reasons": reasons})
            else:
                pair = (seed, repeat, left["sample"], right["sample"])
                matched.append(pair)
                partial_pairs.append(pair)
        if len(matched) == repeats and repeats > 0:
            bms = [pair[2]["ms"] for pair in matched]
            cms = [pair[3]["ms"] for pair in matched]
            seed_pairs.append({"seed": seed, "pairedRepeats": repeats, "baselineMeanMs": statistics.mean(bms),
                               "candidateMeanMs": statistics.mean(cms), "baselineTotalMs": sum(bms), "candidateTotalMs": sum(cms)})
            eligible_pairs.extend(matched)
        else:
            exclusions.extend(seed_exclusions)
    stats = paired_stats(seed_pairs, args.bootstrap_resamples, args.confidence, args.random_seed + suite_index)
    uniqueness_by_engine = {label: uniqueness(selected, args.detail_limit) for label, selected in uniqueness_input.items()}
    parity = quality_parity(eligible_pairs, args.quality_tolerance, config.get("ignoredDiagnostics", []))
    unavailable = []
    if not expected_seeds or len(seed_pairs) != len(expected_seeds):
        unavailable.append("not-all-configured-seeds-have-all-complete-unstopped-repeat-pairs")
    if not isinstance(config.get("count"), int) or config["count"] < args.minimum_package_size:
        unavailable.append("package-size-below-required-minimum")
    if data["summary"] is None:
        unavailable.append("terminal-summary-missing")
    if errors:
        unavailable.append("source-or-corpus-errors")
    if any(engine_summaries.get(label, {}).get("missingSamples") for label in (args.baseline_label, args.candidate_label)):
        unavailable.append("expected-samples-missing")
    if not seed_pairs:
        unavailable.append("no-eligible-paired-seeds")
    if any(uniqueness_by_engine.get(label, {}).get("withinPackageDistanceViolationCount", 0)
           for label in (args.baseline_label, args.candidate_label)):
        unavailable.append("within-package-blocker-distance-violation")
    if config.get("trajectoryChangesAllowed") is False and eligible_pairs and not (
        parity["allQualityComponentsWithinTolerance"] and parity["layoutHashesEqual"]
        and parity["callsAndNonTimingDiagnosticsEqual"]
    ):
        unavailable.append("required-trajectory-parity-not-established")
    final_evidence_issues = list(unavailable)
    if not provenance or not all(item["recordedRunSha256"] for item in provenance):
        final_evidence_issues.append("runtime-artifact-sha256-not-recorded")
    if any(item["currentMatchesRecorded"] is False for item in provenance):
        final_evidence_issues.append("current-artifact-differs-from-recorded-run-sha256")
    if any(sum(uniqueness_by_engine.get(label, {}).get("skippedCandidateCounts", {}).values())
           for label in (args.baseline_label, args.candidate_label)):
        final_evidence_issues.append("blocker-uniqueness-evidence-incomplete")
    if any(uniqueness_by_engine.get(label, {}).get("classesSharedAcrossDifferentSeeds", 0)
           for label in (args.baseline_label, args.candidate_label)):
        final_evidence_issues.append("observed-cross-seed-blocker-collision")
    reproducibility = []
    for label, selected in uniqueness_input.items():
        for seed in expected_seeds:
            repeated = [record for record in selected if record["sample"]["seed"] == seed and usable(record["sample"], config.get("count"))]
            signatures = {tuple(candidate.get("fshHash") for candidate in record["sample"].get("candidates", [])) for record in repeated}
            if len(repeated) > 1:
                hashes_present = all(isinstance(candidate.get("fshHash"), str) for record in repeated for candidate in record["sample"].get("candidates", []))
                reproducibility.append({"label": label, "seed": seed, "observedCompleteRepeats": len(repeated),
                                        "allHashesPresent": hashes_present,
                                        "identicalFshLists": len(signatures) == 1 if hashes_present else None})
    report = {
        "source": {key: data[key] for key in ("path", "sha256", "lineCount")},
        "configuration": config, "recordedTerminalSummary": data["summary"],
        "sampleCount": len(samples), "seedList": expected_seeds, "configuredRepeats": repeats,
        "minimumPackageSize": args.minimum_package_size,
        "packageRequirementMet": isinstance(config.get("count"), int) and config["count"] >= args.minimum_package_size,
        "engineProvenance": provenance,
        "allRunArtifactHashesRecorded": bool(provenance) and all(item["recordedRunSha256"] for item in provenance),
        "engineCounts": engine_summaries,
        "overallSpeedup": stats["speedup"] if not unavailable else None,
        "overallUnavailableReasons": unavailable,
        "evidenceReadyForFinalComparison": not final_evidence_issues,
        "finalEvidenceIssues": final_evidence_issues,
        "completePairedSeedSubset": stats, "perSeedRepeatAggregates": seed_pairs,
        "excludedSeedRepeatPairs": exclusions,
        "usableRepeatPairCountBeforeStrictSeedFiltering": len(partial_pairs),
        "eligibleRepeatPairCountAfterStrictSeedFiltering": len(eligible_pairs),
        "qualityAndTrajectoryParityOnEligiblePairs": parity,
        "sameSeedRepeatReproducibility": reproducibility,
        "uniquenessByEngine": uniqueness_by_engine,
        "errors": errors,
        "interpretation": "overallSpeedup is null for partial work; any subset ratio is explicitly conditional on fully completed paired seeds",
    }
    return report, global_records


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("inputs", nargs="+", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--baseline-label", default="baseline")
    parser.add_argument("--candidate-label", default="candidate")
    parser.add_argument("--bootstrap-resamples", type=int, default=20000)
    parser.add_argument("--confidence", type=float, default=0.95)
    parser.add_argument("--random-seed", type=int, default=20261118)
    parser.add_argument("--quality-tolerance", type=float, default=1e-10)
    parser.add_argument("--minimum-package-size", type=int, default=4)
    parser.add_argument("--detail-limit", type=int, default=20)
    parser.add_argument("--skip-artifact-rehash", action="store_true")
    parser.add_argument("--require-complete", action="store_true", help="return nonzero if any suite has no overall eligible speedup")
    args = parser.parse_args()
    if not 0 <= args.bootstrap_resamples <= 1000000:
        parser.error("bootstrap resamples must be from 0 to 1000000")
    if not 0.5 < args.confidence < 1:
        parser.error("confidence must be between 0.5 and 1")
    if args.minimum_package_size < 4:
        parser.error("minimum package size must remain at least four")
    if args.detail_limit < 1 or not finite_number(args.quality_tolerance) or args.quality_tolerance < 0:
        parser.error("invalid detail limit or quality tolerance")
    if args.out and args.out.resolve() in {path.resolve() for path in args.inputs} | {Path(__file__).resolve()}:
        parser.error("output must not overwrite an input JSONL or this analysis script")
    return args


def main() -> int:
    args = parse_args()
    reports, global_groups = [], defaultdict(list)
    for index, path in enumerate(args.inputs):
        report, records = analyze_suite(read_jsonl(path), args, index)
        reports.append(report)
        for identity, record in records:
            # Identity includes effective generator settings, so a family override
            # is a distinct engine even when it loads the same binary.
            global_groups[identity].append(record)
    report = {
        "schemaVersion": 1, "createdUtc": datetime.now(timezone.utc).isoformat(),
        "analysisScriptSha256": sha256_file(Path(__file__)), "python": platform.python_version(),
        "analysisFlags": {key: str(value) if isinstance(value, Path) else [str(item) for item in value] if key == "inputs" else value
                          for key, value in vars(args).items()},
        "suites": reports,
        "crossSuiteUniquenessWithinRecordedArtifact": {
            identity: {"recordedRunSha256": records[0].get("artifactSha256"),
                       "effectiveEngineSettings": records[0].get("effectiveEngineSettings"),
                       "observedLabels": sorted({record["label"] for record in records}),
                       "sourceFiles": sorted({record["source"] for record in records}),
                       **uniqueness(records, args.detail_limit)}
            for identity, records in global_groups.items()
        },
        "notes": [
            "Different engine binaries or effective generator settings are never compared for uniqueness; expected baseline/candidate parity is not a duplicate finding.",
            "Same-seed repetitions are excluded from cross-seed collision tests, including repeated suites using the same artifact.",
            "Bootstrap resamples paired seeds after aggregating repeats; small fixed corpora support only exploratory uncertainty estimates.",
            "Geometry-only evidence does not certify a dictionary fill. Producer validation flags are not replaced by this analysis.",
            "Artifact SHA values recorded during the run are distinct from optional current filesystem rehashes.",
        ],
    }
    text = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
    else:
        sys.stdout.write(text)
    return 1 if args.require_complete and any(suite["overallSpeedup"] is None for suite in reports) else 0


if __name__ == "__main__":
    raise SystemExit(main())
