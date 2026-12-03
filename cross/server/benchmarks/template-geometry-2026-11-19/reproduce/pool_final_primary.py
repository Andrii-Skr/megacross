#!/usr/bin/env python3
"""Reproduce final primary analysis after the measurement campaign has ended.

Live session (also checks frozen binaries, source files and harness):
  python3 pool_final_primary.py --root /tmp/megacross-grid-20261118 \
    --bootstrap-resamples 20000 --verify-live-artifacts

Archived evidence (no compiled addons required; accepts raw/*.jsonl.gz):
  python3 reproduce/pool_final_primary.py --root . \
    --out-dir /tmp/megacross-final-recomputed --bootstrap-resamples 20000

The primary corpus is exactly seeds16..79, eight cohorts, four geometries per
package, two repeats. Missing/incomplete/stopped/parity-invalid data fail closed.
Repeats are averaged inside a seed before resampling the64 paired seed clusters.
No benchmark, build, database access, or grid generation is performed.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone
import gzip
import hashlib
import importlib.util
import json
import platform
from pathlib import Path
import sys
from types import SimpleNamespace


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def load_measurement(path: Path, helpers) -> tuple[dict, dict]:
    stored = path.read_bytes()
    payload = gzip.decompress(stored) if path.suffix == ".gz" else stored
    lines = payload.splitlines()
    records = [json.loads(line, parse_constant=helpers.reject_constant) for line in lines if line.strip()]
    require(all(isinstance(record, dict) for record in records), f"non-object record in {path}")
    configs = [record for record in records if record.get("kind") == "configuration"]
    summaries = [record for record in records if record.get("kind") == "summary"]
    require(len(configs) == 1 and len(summaries) == 1, f"expected one configuration and terminal summary in {path}")
    require(records[-1].get("kind") == "summary", f"measurement file has no terminal summary: {path}")
    evidence = {"path": str(path.resolve()), "storageEncoding": "gzip" if path.suffix == ".gz" else "identity",
                "containerSha256": sha256_bytes(stored), "uncompressedPayloadSha256": sha256_bytes(payload)}
    data = {"path": evidence["path"], "sha256": evidence["uncompressedPayloadSha256"],
            "lineCount": len(lines), "records": records, "configuration": configs[0],
            "summary": summaries[0], "errors": []}
    return data, evidence


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--raw-dir", type=Path)
    parser.add_argument("--out-dir", type=Path)
    parser.add_argument("--bootstrap-resamples", type=int, default=20000)
    parser.add_argument("--random-seed", type=int, default=20261118)
    parser.add_argument("--verify-live-artifacts", action="store_true")
    args = parser.parse_args()
    if not 1000 <= args.bootstrap_resamples <= 1000000:
        parser.error("bootstrap resamples must be from1000 to1000000")
    args.root = args.root.resolve()
    args.raw_dir = (args.raw_dir or (args.root / "raw" if (args.root / "raw").is_dir() else args.root / "results")).resolve()
    args.out_dir = (args.out_dir or args.root / "results").resolve()
    return args


def main() -> int:
    args = parse_args()
    helper_path = Path(__file__).with_name("analyze_geometry_benchmarks.py").resolve()
    spec = importlib.util.spec_from_file_location("frozen_geometry_analysis", helper_path)
    helpers = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helpers)
    manifest_path = args.root / "final-manifest.json"
    manifest = json.loads(manifest_path.read_text())
    require(manifest["primarySeeds"] == list(range(16, 80)), "manifest primary corpus differs from16..79")
    require(manifest["count"] == 4 and manifest["repeats"] == 2 and manifest["profile"] is False,
            "manifest does not declare the frozen4-grid/2-repeat/unprofiled protocol")
    require(manifest["baselineSha256"] != manifest["candidateSha256"], "baseline and candidate binary hashes must differ")
    live_checks = {"requested": args.verify_live_artifacts}
    if args.verify_live_artifacts:
        for label in ("baseline", "candidate"):
            digest = sha256_file(Path(manifest[label]))
            require(digest == manifest[label + "Sha256"], f"live {label} binary differs from frozen hash")
            live_checks[label + "Sha256"] = digest
        harness_hash = sha256_file(Path(manifest["harness"]))
        require(harness_hash == manifest["harnessSha256"], "live harness differs from frozen hash")
        live_checks["harnessSha256"] = harness_hash
        crate = Path(manifest["candidate"]).parent
        for relative, expected in {**manifest["sourceHashes"], **manifest["cargoHashes"]}.items():
            require(sha256_file(crate / relative) == expected, f"live frozen source changed: {relative}")
        live_checks["frozenSourcesMatch"] = True
    helper_args = SimpleNamespace(skip_artifact_rehash=not args.verify_live_artifacts,
        baseline_label="baseline", candidate_label="candidate", bootstrap_resamples=0,
        confidence=0.95, random_seed=args.random_seed, minimum_package_size=4,
        quality_tolerance=1e-10, detail_limit=20)
    suites, source_evidence, clusters, repeat_pairs = [], [], [], []
    groups = defaultdict(list)
    reference_settings = None
    for batch_index, start in enumerate(range(16, 80, 8)):
        name = f"final-primary-{start:03d}-{start + 7:03d}.jsonl"
        plain, compressed = args.raw_dir / name, args.raw_dir / (name + ".gz")
        require(plain.exists() or compressed.exists(), f"missing primary cohort: {name}")
        require(not (plain.exists() and compressed.exists()), f"ambiguous plain/gzip duplicate: {name}")
        path = plain if plain.exists() else compressed
        data, evidence = load_measurement(path, helpers)
        suite, artifact_records = helpers.analyze_suite(data, helper_args, batch_index)
        suite["source"].update(evidence)
        require(suite["overallSpeedup"] is not None, f"incomplete/invalid primary cohort: {name}; use per-cohort analysis for a labelled subset")
        require(suite["evidenceReadyForFinalComparison"], f"invalid primary evidence in {name}: {suite['finalEvidenceIssues']}")
        require(not suite["errors"], f"source errors in {name}")
        config = suite["configuration"]
        expected_seeds = [f"geometry-31x23-{i}" for i in range(start, start + 8)]
        require(config["seeds"] == expected_seeds, f"seed list/order mismatch in {name}")
        for key in ("count", "attempts", "maxCalls", "maxMs", "repeats", "profile"):
            require(config[key] == manifest[key], f"frozen flag mismatch in {name}: {key}")
        require(config["trajectoryChangesAllowed"] is False and not config.get("ignoredDiagnostics", []),
                f"trajectory/parity options changed in {name}")
        require(config.get("candidateMaskFamily") is None, f"family override present in {name}")
        settings = {key: config.get(key) for key in ("count", "attempts", "maxCalls", "maxMs", "repeats", "profile", "dictionaryCounts", "system")}
        if reference_settings is None:
            reference_settings = settings
        else:
            require(settings == reference_settings, f"incompatible runtime/dictionary/settings in {name}")
        require({engine["label"] for engine in config["engines"]} == {"baseline", "candidate"}, f"unexpected engine labels in {name}")
        for engine in config["engines"]:
            label = engine["label"]
            require(engine["path"] == manifest[label] and engine["sha256"] == manifest[label + "Sha256"],
                    f"recorded {label} artifact changed in {name}")
        parity = suite["qualityAndTrajectoryParityOnEligiblePairs"]
        require(parity["allQualityComponentsExact"] and parity["layoutHashesEqual"] and parity["callsAndNonTimingDiagnosticsEqual"],
                f"exact output/quality/RNG/counter parity failed in {name}")
        repeat_evidence = suite["sameSeedRepeatReproducibility"]
        require(len(repeat_evidence) == 16 and all(item["identicalFshLists"] is True for item in repeat_evidence),
                f"repeat FSH evidence missing in {name}")
        local_clusters = suite["perSeedRepeatAggregates"]
        require(len(local_clusters) == 8 and all(item["pairedRepeats"] == 2 for item in local_clusters),
                f"repeat-pair aggregation failed in {name}")
        clusters.extend(local_clusters)
        samples = [record for record in data["records"] if record.get("kind") == "sample"]
        index = {(r["label"], r["repeat"], r["sample"]["seed"]): r["sample"] for r in samples}
        require(len(index) == 32 and len(samples) == 32, f"missing/duplicate samples in {name}")
        for seed_index, seed in enumerate(expected_seeds):
            for label in ("baseline", "candidate"):
                repeat_pairs.append((label + "/" + seed, 0, index[(label, 0, seed)], index[(label, 1, seed)]))
            for repeat in (0, 1):
                actual_order = [r["label"] for r in samples if r["repeat"] == repeat and r["sample"]["seed"] == seed]
                expected_order = ["baseline", "candidate"] if (repeat + seed_index) % 2 == 0 else ["candidate", "baseline"]
                require(actual_order == expected_order, f"AB/BA order changed in {name}/{seed}/{repeat}")
        for identity, record in artifact_records:
            groups[identity].append(record)
        suites.append(suite)
        source_evidence.append(evidence)
    expected_seed_list = [f"geometry-31x23-{i}" for i in range(16, 80)]
    require([item["seed"] for item in clusters] == expected_seed_list and len({item["seed"] for item in clusters}) == 64,
            "primary aggregation is not exactly64 distinct paired seed clusters")
    repeat_parity = helpers.quality_parity(repeat_pairs, 1e-10, [])
    require(repeat_parity["allQualityComponentsExact"] and repeat_parity["layoutHashesEqual"] and repeat_parity["callsAndNonTimingDiagnosticsEqual"],
            "repeat quality/layout/RNG/counter determinism failed")
    uniqueness = {
        identity: {"recordedRunSha256": records[0]["artifactSha256"],
                   "effectiveEngineSettings": records[0]["effectiveEngineSettings"],
                   "observedLabels": sorted({record["label"] for record in records}),
                   "sourceFiles": sorted({record["source"] for record in records}),
                   **helpers.uniqueness(records, 20)}
        for identity, records in groups.items()
    }
    require(len(uniqueness) == 2, "expected exactly two frozen artifact/settings groups")
    require({group["recordedRunSha256"] for group in uniqueness.values()} == {manifest["baselineSha256"], manifest["candidateSha256"]},
            "global uniqueness artifact hashes differ from frozen manifest")
    for group in uniqueness.values():
        require(group["distinctSeeds"] == 64 and group["candidateOccurrences"] == 512 and group["uniqueSymmetryClasses"] == 256,
                "global geometry occurrence/uniqueness counts are incomplete")
        require(group["classesSharedAcrossDifferentSeeds"] == 0 and group["withinPackageDistanceViolationCount"] == 0 and not group["skippedCandidateCounts"],
                "global blocker/reflection uniqueness or within-package distance failed")
    stats = helpers.paired_stats(clusters, args.bootstrap_resamples, 0.95, args.random_seed)
    require(stats["seedCount"] == 64, "bootstrap did not use64 seed clusters")
    created = datetime.now(timezone.utc).isoformat()
    cohort_report = {"schemaVersion": 1, "createdUtc": created,
        "analysisScriptSha256": sha256_file(helper_path), "poolScriptSha256": sha256_file(Path(__file__)),
        "python": platform.python_version(), "manifestSha256": sha256_file(manifest_path),
        "liveArtifactChecks": live_checks, "cohortBootstrapResamples": 0,
        "suites": suites, "crossSuiteUniquenessWithinRecordedArtifact": uniqueness}
    output = {"schemaVersion": 1, "createdUtc": created, "primaryComplete": True,
        "analysisScriptSha256": sha256_file(helper_path), "poolScriptSha256": sha256_file(Path(__file__)),
        "manifestSha256": sha256_file(manifest_path), "sourceFiles": source_evidence,
        "baselineSha256": manifest["baselineSha256"], "candidateSha256": manifest["candidateSha256"],
        "seedList": expected_seed_list, "settings": reference_settings,
        "independentSeedClusters": 64, "pairedRepeatsPerSeed": 2, "pairedPackageObservations": 128,
        "successfulGenerationInstancesPerEngine": 512, "distinctGeometriesPerEngine": 256,
        "bootstrapAndPairedStatistics": stats, "latencyReductionPercent": 100 * (1 - 1 / stats["speedup"]),
        "baselineMeanMsPerGeneration": stats["baselineObservedPairedTotalMs"] / 512,
        "candidateMeanMsPerGeneration": stats["candidateObservedPairedTotalMs"] / 512,
        "qualityLayoutRngAndDiagnosticParity": True, "repeatDeterminism": repeat_parity,
        "blockerOrbitUniqueness": uniqueness, "liveArtifactChecks": live_checks,
        "interpretation": "geometry creation only; repeats averaged within paired seed clusters; predeclared primary16..79; optional secondary excluded"}
    args.out_dir.mkdir(parents=True, exist_ok=True)
    cohort_output = args.out_dir / "final-primary-cohort-analysis.json"
    stats_output = args.out_dir / "final-primary-statistics.json"
    cohort_output.write_text(json.dumps(cohort_report, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    output["cohortAnalysisSha256"] = sha256_file(cohort_output)
    stats_output.write_text(json.dumps(output, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    print(json.dumps({"output": str(stats_output), "seedCount": 64, "speedup": stats["speedup"],
                      "medianSeedSpeedup": stats["medianSeedSpeedup"], "CI": stats["bootstrap"]["speedupCI"]}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as error:
        print(f"Primary analysis unavailable: {error}", file=sys.stderr)
        raise SystemExit(1)
