from pathlib import Path
import datetime
import hashlib
import json
import os
import signal
import subprocess
import time


ROOT = Path('/tmp/megacross-grid-20261118')
SERVER = Path('/Users/macdark/Documents/js/megacross/cross/server')
MANIFEST = json.loads((ROOT / 'final-manifest.json').read_text())
STATE_PATH = ROOT / 'final-run-state.json'
DEADLINE = datetime.datetime.fromisoformat(MANIFEST['measurementDeadlineUtc']).timestamp()
state = {'status': 'running', 'startedUtc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
         'manifest': str(ROOT / 'final-manifest.json'), 'batches': [], 'activeProcessGroup': None}


def save():
    temporary = STATE_PATH.with_suffix('.tmp')
    temporary.write_text(json.dumps(state, indent=2) + '\n')
    temporary.replace(STATE_PATH)


def verify_frozen_inputs():
    for path_key, hash_key in [('baseline', 'baselineSha256'), ('candidate', 'candidateSha256'),
                               ('harness', 'harnessSha256')]:
        actual = hashlib.sha256(Path(MANIFEST[path_key]).read_bytes()).hexdigest()
        if actual != MANIFEST[hash_key]:
            raise RuntimeError('Frozen input changed: ' + path_key)


def stop_group(process):
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()


def run_batch(kind, start):
    verify_frozen_inputs()
    name = f'final-{kind}-{start:03d}-{start + 7:03d}'
    output = ROOT / 'results' / (name + '.jsonl')
    args = ['node', '--import', 'tsx', str(SERVER / 'scripts/template-geometry-benchmark.ts'),
            '--baseline=' + MANIFEST['baseline'], '--candidate=' + MANIFEST['candidate'],
            '--count=4', '--repeats=2', '--attempts=40', '--max-calls=8', '--max-ms=120000',
            '--seed-start=' + str(start), '--seed-count=8', '--out=' + str(output)]
    entry = {'name': name, 'kind': kind, 'seedStart': start, 'seedCount': 8,
             'output': str(output), 'status': 'running', 'startedUtc': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    state['batches'].append(entry)
    print('Starting ' + name, flush=True)
    started = time.monotonic()
    process = subprocess.Popen(args, cwd=SERVER, start_new_session=True)
    state['activeProcessGroup'] = process.pid
    save()
    try:
        process.wait(timeout=max(1, DEADLINE - time.time()))
    except subprocess.TimeoutExpired:
        stop_group(process)
        entry['status'] = 'interrupted_at_measurement_deadline'
        state['status'] = 'stopped_for_final_checks'
        return False
    except BaseException:
        stop_group(process)
        entry['status'] = 'interrupted'
        raise
    finally:
        state['activeProcessGroup'] = None
        entry['seconds'] = time.monotonic() - started
        entry['finishedUtc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        save()
    summaries = []
    for line in output.read_text().splitlines():
        record = json.loads(line)
        if record.get('kind') == 'summary':
            summaries.append(record)
    if not summaries:
        entry['status'] = 'validation_or_execution_failure'
        entry['returnCode'] = process.returncode
        save()
        raise RuntimeError('Benchmark did not complete validation: ' + name)
    entry['summary'] = summaries[-1]
    complete = entry['summary']['allPackagesComplete']
    entry['status'] = 'complete' if complete and process.returncode == 0 else 'incomplete_packages'
    entry['returnCode'] = process.returncode
    verify_frozen_inputs()
    save()
    if process.returncode != 0 and complete:
        raise RuntimeError('Unexpected benchmark error: ' + name)
    return True


def enough_time():
    previous = [b['seconds'] for b in state['batches'] if b['status'] in ('complete', 'incomplete_packages')]
    conservative = max(20 * 60, 1.25 * max(previous, default=0))
    return DEADLINE - time.time() >= conservative


save()
try:
    for kind, starts in [('primary', range(16, 80, 8)), ('secondary', range(80, 240, 8))]:
        for start in starts:
            if not enough_time() or not run_batch(kind, start):
                state['status'] = 'stopped_for_final_checks'
                break
        else:
            continue
        break
    else:
        state['status'] = 'planned_batches_complete'
except BaseException as error:
    state['status'] = 'failed'
    state['error'] = str(error)
    raise
finally:
    state['finishedUtc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    state['primaryBatchesExecuted'] = sum(b['kind'] == 'primary' for b in state['batches'])
    save()
    print(json.dumps({'status': state['status'], 'batches': len(state['batches']),
                      'primaryBatchesExecuted': state['primaryBatchesExecuted']}), flush=True)
