#!/usr/bin/env python3
"""Dormant, predeclared clock-only continuation of the frozen secondary corpus.

Run only after run-final-batches.py has finished. Never reruns a recorded range.
Does not change native code, harness or manifest. Every child is count4/repeats2
with the original strict-parity settings. No bootstrap/build/test is performed.
"""
from __future__ import annotations

import argparse
import copy
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

DEFAULT_ROOT = Path('/tmp/megacross-grid-20261118')
HISTORY_STATUSES = ('complete', 'incomplete_packages')
SIZES = (4, 2)
FLOORS = {4: 600.0, 2: 300.0}
FACTOR = 1.25
EXPECTED = {'count': 4, 'repeats': 2, 'attempts': 40, 'maxCalls': 8, 'maxMs': 120000, 'profile': False}


class TailInterrupted(Exception):
    pass


def signal_interrupt(signum, _frame):
    raise TailInterrupted('external signal ' + str(signum))


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def stopped_state_guard(state):
    require(state.get('status') in {'stopped_for_final_checks', 'planned_batches_complete'},
            'takeover is allowed only after a normal stopped/completed campaign; failed/interrupted campaigns require review')
    require(state.get('activeProcessGroup') is None, 'campaign has an active process group')
    require(not state.get('error'), 'campaign records an unresolved error; refusing silent continuation')
    require(not any(run.get('error') or run.get('stopReason') == 'external_interrupt' or run.get('status') in {'failed', 'interrupted'}
                    for run in state.get('tailRuns', [])),
            'a prior tail run failed or was externally interrupted; review is required')
    require(state.get('finishedUtc'), 'main runner has not written its final finishedUtc yet')
    require(not any(batch.get('status') == 'running' for batch in state.get('batches', [])),
            'an existing batch is still marked running')
    allowed_secondary = {'complete', 'incomplete_packages', 'interrupted_at_measurement_deadline'}
    require(all(batch.get('status') in allowed_secondary for batch in state.get('batches', []) if batch.get('kind') == 'secondary'),
            'secondary history contains a validation/execution failure or external interruption; refusing silent continuation')


def verify_frozen(root, manifest, plan, plan_path, plan_sha):
    require(digest(plan_path.read_bytes()) == plan_sha, 'tail plan changed after startup')
    require(digest((root / 'final-manifest.json').read_bytes()) == plan['manifestSha256'], 'frozen manifest changed')
    require(digest(Path(__file__).read_bytes()) == plan['tailScriptSha256'], 'tail runner changed after plan creation')
    for label in ('baseline', 'candidate', 'harness'):
        expected = manifest[label + 'Sha256']
        require(expected == plan['frozenHashes'][label], 'plan and manifest artifact hashes differ: ' + label)
        require(digest(Path(manifest[label]).read_bytes()) == expected, 'frozen input changed: ' + label)
    crate = Path(manifest['candidate']).parent
    for relative, expected in {**manifest['sourceHashes'], **manifest['cargoHashes']}.items():
        require(digest((crate / relative).read_bytes()) == expected, 'frozen source changed: ' + relative)
    require(manifest['measurementDeadlineUtc'] == plan['measurementDeadlineUtc'], 'measurement deadline changed')
    for key, value in EXPECTED.items():
        require(manifest[key] == value and plan['benchmarkSettings'][key] == value, 'frozen benchmark setting changed: ' + key)
    require(plan['batchSizesInPriorityOrder'] == [4, 2], 'tail batch-size policy changed')
    require(plan['minimumAdmissionSeconds'] == {'4': 600, '2': 300} and plan['historyFactor'] == FACTOR,
            'tail admission policy changed')
    require(plan['completedHistoryStatuses'] == list(HISTORY_STATUSES), 'history eligibility changed')


def next_cursor(state, order):
    require(len(order) == len(set(order)) and all(isinstance(seed, int) for seed in order), 'invalid secondary seed order')
    cursor = 0
    for batch in state.get('batches', []):
        if batch.get('kind') != 'secondary':
            continue
        start, count = batch.get('seedStart'), batch.get('seedCount')
        require(isinstance(start, int) and isinstance(count, int) and count > 0, 'invalid recorded secondary seed range')
        actual = list(range(start, start + count))
        require(order[cursor:cursor + count] == actual, 'secondary history has a gap, overlap or reordered range')
        require(batch['name'] == f'final-secondary-{start:03d}-{start + count - 1:03d}', 'secondary batch name does not match actual range')
        cursor += count
    return cursor


def admission(state, order, deadline):
    cursor = next_cursor(state, order)
    if cursor == len(order):
        return None, {'reason': 'predeclared_secondary_order_exhausted'}
    remaining = deadline - time.time()
    rates = []
    for batch in state.get('batches', []):
        if batch.get('status') not in HISTORY_STATUSES:
            continue
        seconds, count = batch.get('seconds'), batch.get('seedCount')
        if isinstance(seconds, (int, float)) and math.isfinite(seconds) and seconds >= 0 and isinstance(count, int) and count > 0:
            rates.append(seconds / count)
    max_per_seed = max(rates, default=0.0)
    attempts = []
    for count in SIZES:
        if cursor + count > len(order):
            attempts.append({'seedCount': count, 'reason': 'predeclared_seed_list_too_short'})
            continue
        required = max(FLOORS[count], FACTOR * max_per_seed * count)
        attempt = {'seedCount': count, 'remainingSeconds': remaining, 'requiredSeconds': required,
                   'maxCompletedBatchSecondsPerSeed': max_per_seed}
        attempts.append(attempt)
        if remaining >= required:
            start = order[cursor]
            require(order[cursor:cursor + count] == list(range(start, start + count)), 'manifest secondary order is not contiguous')
            return {'seedStart': start, 'seedCount': count, 'seedEnd': start + count - 1,
                    'remainingSecondsAtAdmission': remaining, 'requiredAdmissionSeconds': required,
                    'maxCompletedBatchSecondsPerSeed': max_per_seed, 'candidateSizesChecked': attempts}, None
    return None, {'reason': 'insufficient_clock_budget', 'remainingSeconds': remaining,
                  'maxCompletedBatchSecondsPerSeed': max_per_seed, 'candidateSizesChecked': attempts}


def stop_group(process):
    if process is None:
        return
    if process.poll() is None:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()


def read_terminal_summary(path):
    require(path.exists(), 'benchmark exited without a raw JSONL file')
    records = []
    for number, line in enumerate(path.read_bytes().splitlines(), 1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
        except (ValueError, UnicodeDecodeError) as error:
            raise ValueError(f'raw JSONL has no trustworthy terminal summary: line {number}: {error}') from error
        require(isinstance(record, dict), 'raw JSONL contains a non-object record')
        records.append(record)
    summaries = [record for record in records if record.get('kind') == 'summary']
    configs = [record for record in records if record.get('kind') == 'configuration']
    require(len(summaries) == 1 and records[-1].get('kind') == 'summary' and len(configs) == 1,
            'benchmark error without exactly one terminal summary; this range must not be rerun')
    return configs[0], summaries[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--root', type=Path, default=DEFAULT_ROOT)
    parser.add_argument('--plan', type=Path)
    args = parser.parse_args()
    root = args.root.resolve()
    plan_path = (args.plan or root / 'final-tail-plan.json').resolve()
    plan_raw = plan_path.read_bytes()
    plan = json.loads(plan_raw)
    manifest = json.loads((root / 'final-manifest.json').read_bytes())
    state_path = root / 'final-run-state.json'
    stopped_state_guard(json.loads(state_path.read_bytes()))
    verify_frozen(root, manifest, plan, plan_path, digest(plan_raw))
    deadline = datetime.fromisoformat(manifest['measurementDeadlineUtc']).timestamp()
    require(manifest['secondarySeedOrder'] == plan['secondarySeedOrder'], 'manifest seed order differs from predeclared tail plan')
    lock_path = root / 'final-run-state.tail.lock'
    with lock_path.open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError('another tail runner owns the state lock') from error
        state = json.loads(state_path.read_bytes())
        stopped_state_guard(state)
        initial_batches = copy.deepcopy(state.get('batches', []))
        primary = [batch for batch in initial_batches if batch.get('kind') == 'primary']
        require([batch['name'] for batch in primary] == [f'final-primary-{start:03d}-{start + 7:03d}' for start in range(16, 80, 8)],
                'all eight original primary ranges must already be recorded; tail never renames or replaces them')
        require(all(batch.get('status') == 'complete' for batch in primary),
                'all eight primary batches must be complete before tail takeover')
        cursor = next_cursor(state, manifest['secondarySeedOrder'])
        previous_status, previous_finished = state['status'], state['finishedUtc']
        if 'mainFinishedUtc' not in state:
            state['mainFinishedUtc'] = previous_finished
        run = {'phase': 'tail', 'status': 'running', 'startedUtc': utc_now(),
               'plan': str(plan_path), 'planSha256': digest(plan_raw), 'tailScriptSha256': plan['tailScriptSha256'],
               'previousCampaignStatus': previous_status, 'previousFinishedUtc': previous_finished,
               'firstUnexecutedSeed': manifest['secondarySeedOrder'][cursor] if cursor < len(manifest['secondarySeedOrder']) else None,
               'batchesAppended': 0}
        state.setdefault('tailRuns', []).append(run)
        state['status'] = 'running'
        state['phase'] = 'tail'
        state['activeProcessGroup'] = None
        state.pop('finishedUtc', None)

        def save():
            require(state['batches'][:len(initial_batches)] == initial_batches, 'pre-tail batch history was changed')
            temporary = state_path.with_name(f'.{state_path.name}.tail-{os.getpid()}.tmp')
            temporary.write_text(json.dumps(state, indent=2) + '\n')
            temporary.replace(state_path)

        def run_batch(choice):
            verify_frozen(root, manifest, plan, plan_path, digest(plan_raw))
            # Refresh the clock-only admission after the immutable-input reads.
            choice, stop = admission(state, manifest['secondarySeedOrder'], deadline)
            if choice is None:
                state['status'] = 'planned_batches_complete' if stop['reason'] == 'predeclared_secondary_order_exhausted' else 'stopped_for_final_checks'
                run['stopReason'] = stop
                return False
            start, count, end = choice['seedStart'], choice['seedCount'], choice['seedEnd']
            name = f'final-secondary-{start:03d}-{end:03d}'
            output = root / 'results' / (name + '.jsonl')
            require(not output.exists(), 'untracked raw file would be overwritten; no rerun permitted: ' + str(output))
            entry = {'name': name, 'kind': 'secondary', 'phase': 'tail', 'seedStart': start,
                     'seedCount': count, 'seedEnd': end, 'output': str(output), 'status': 'running',
                     'startedUtc': utc_now(), 'tailPlanSha256': digest(plan_raw), 'admission': choice}
            state['batches'].append(entry)
            run['batchesAppended'] += 1
            save()  # Record the attempted range before any child can write raw output.
            process = None
            started = time.monotonic()
            try:
                command = ['node', '--import', 'tsx', manifest['harness'],
                           '--baseline=' + manifest['baseline'], '--candidate=' + manifest['candidate'],
                           '--count=4', '--repeats=2', '--attempts=40', '--max-calls=8', '--max-ms=120000',
                           '--seed-start=' + str(start), '--seed-count=' + str(count), '--out=' + str(output)]
                print('Starting ' + name + ' (tail)', flush=True)
                process = subprocess.Popen(command, cwd=Path(manifest['harness']).parent.parent, start_new_session=True)
                state['activeProcessGroup'] = process.pid
                save()
                try:
                    process.wait(timeout=max(0.001, deadline - time.time()))
                except subprocess.TimeoutExpired:
                    stop_group(process)
                    entry['status'] = 'interrupted_at_measurement_deadline'
                    entry['returnCode'] = process.returncode
                    state['status'] = 'stopped_for_final_checks'
                    run['stopReason'] = 'measurement_deadline'
                    return False
                entry['returnCode'] = process.returncode
                config, summary = read_terminal_summary(output)
                for key, expected in EXPECTED.items():
                    require(config.get(key) == expected, 'tail harness setting mismatch: ' + key)
                expected_seeds = [f'geometry-31x23-{seed}' for seed in range(start, end + 1)]
                require(config['seeds'] == expected_seeds, 'tail raw seed range changed')
                require(config.get('trajectoryChangesAllowed') is False and not config.get('ignoredDiagnostics', []) and config.get('candidateMaskFamily') is None,
                        'tail strict parity/family settings changed')
                engines = {engine['label']: engine for engine in config['engines']}
                for label in ('baseline', 'candidate'):
                    require(engines[label]['path'] == manifest[label] and engines[label]['sha256'] == manifest[label + 'Sha256'],
                            'tail raw artifact differs from frozen manifest')
                entry['summary'] = summary
                entry['status'] = 'complete' if summary['allPackagesComplete'] and process.returncode == 0 else 'incomplete_packages'
                if process.returncode != 0 and summary['allPackagesComplete']:
                    raise ValueError('unexpected execution error after complete summary; no rerun permitted')
                verify_frozen(root, manifest, plan, plan_path, digest(plan_raw))
                return True  # A normal incomplete summary does not trigger outcome-based stopping.
            except BaseException as error:
                stop_group(process)
                entry['status'] = 'interrupted' if isinstance(error, (TailInterrupted, KeyboardInterrupt, SystemExit)) else 'validation_or_execution_failure'
                entry['error'] = str(error)
                entry['returnCode'] = process.returncode if process is not None else None
                raise
            finally:
                stop_group(process)
                state['activeProcessGroup'] = None
                entry['seconds'] = time.monotonic() - started
                entry['finishedUtc'] = utc_now()
                save()

        try:
            save()
            while True:
                verify_frozen(root, manifest, plan, plan_path, digest(plan_raw))
                choice, stop = admission(state, manifest['secondarySeedOrder'], deadline)
                if choice is None:
                    state['status'] = 'planned_batches_complete' if stop['reason'] == 'predeclared_secondary_order_exhausted' else 'stopped_for_final_checks'
                    run['stopReason'] = stop
                    break
                if not run_batch(choice):
                    break
        except BaseException as error:
            state['status'] = 'stopped_for_final_checks' if isinstance(error, (TailInterrupted, KeyboardInterrupt, SystemExit)) else 'failed'
            state['error'] = str(error)
            run['error'] = str(error)
            if isinstance(error, (TailInterrupted, KeyboardInterrupt, SystemExit)):
                run['stopReason'] = 'external_interrupt'
            raise
        finally:
            state['activeProcessGroup'] = None
            state['finishedUtc'] = utc_now()
            run['finishedUtc'] = state['finishedUtc']
            run['status'] = state['status']
            state['primaryBatchesExecuted'] = sum(batch.get('kind') == 'primary' for batch in state['batches'])
            save()
            print(json.dumps({'status': state['status'], 'phase': 'tail', 'batchesAppended': run['batchesAppended'],
                              'finishedUtc': state['finishedUtc']}), flush=True)
    return 0


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, signal_interrupt)
    signal.signal(signal.SIGINT, signal_interrupt)
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, json.JSONDecodeError, TailInterrupted) as error:
        print('Tail runner unavailable: ' + str(error), file=sys.stderr)
        raise SystemExit(1)
