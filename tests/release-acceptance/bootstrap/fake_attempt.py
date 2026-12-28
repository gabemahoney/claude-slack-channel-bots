#!/usr/bin/python3
"""FAKE exact-R bootstrap attempt and test2 observation builder for tests only.

Builds a retained attempt through the committed bootstrap.py prepare/submit/collect/retain functions,
with the canonical base generator, the scheduler transport and the scheduler's results directory
replaced by fakes. The build proof is the retained real v5 proof (reference-v5-*/provenance.json) with
only its per-build fields (Source, nonce, binding, times) re-rendered. Nothing here is evidence of a
real build; bootstrap.py validate still re-checks every original predicate over what it writes.

  fake_attempt.py attempt --bootstrap PY --repo REPO --commit HEX40 --attempt NEW_DIR --results NEW_DIR
                          [--mutation NAME]
  fake_attempt.py test2 --observer remote-observe.py --boot UUID
  fake_attempt.py test2-current --observer remote-observe.py --boot UUID --observed UTC --argv-observer ABS
                                --out NEW_DIR [--drop client|socket]
      A FAKE receipt directory (argv.json, exit, stderr, stdout) shaped like the MI receipt of one
      test2/R-test2-current-r68/observe.py run; the docker_public values are fixture data, never observed.
"""
import hashlib
import datetime
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REFERENCE = os.path.join(HERE, 'reference-v5-j20261225174159-26cb83')
JOB = 'j20300101000000-f1c7ed'

# Each mutation breaks one original predicate; the value is where it applies.
MUTATIONS = (
    'none', 'failed_job', 'bad_exit', 'failure_row', 'missing_skip', 'changed_skip', 'oom', 'timeout',
    'wait_timed_out', 'caps', 'network', 'host', 'cleanup', 'artifacts_truncated', 'truncated_run_log',
    'nonce_proof', 'job_mismatch', 'proof_pins', 'wrong_source_proof', 'stale_packet', 'context_extra',
    'retained_changed', 'cancelled', 'unit_summary_missing', 'image_malformed', 'image_mismatch', 'phase_records',
    'image_absent',
    'public_image', 'public_absent_key', 'public_null', 'public_wrong_job', 'public_wrong_context',
    'public_malformed_image', 'public_conflicting_image',
)


class Done:
    def __init__(self, stdout, returncode=0):
        self.stdout, self.stderr, self.returncode = stdout, b'', returncode


def load(path, name):
    scope = {'__name__': name, '__file__': path}
    with open(path, 'rb') as handle:
        exec(compile(handle.read(), path, 'exec'), scope)
    return scope


def stamp(moment):
    return moment.strftime('%Y-%m-%dT%H:%M:%S.%fZ')


def attempt(opts):
    mutation = opts.get('--mutation', 'none')
    if mutation not in MUTATIONS:
        raise SystemExit('unknown mutation ' + mutation)
    bs = load(opts['--bootstrap'], 'fake_attempt_bootstrap')
    policy = json.load(open(os.path.join(HERE, 'policy.json')))
    ad = policy['agent_director']
    base = 'FROM fixture/base:fake\nARG AD_VERSION=%s\nARG AD_COMMIT=%s\nENV FIXTURE=1\n' % (ad['version'], ad['commit'])
    repo, commit, target, store = opts['--repo'], opts['--commit'], opts['--attempt'], opts['--results']
    os.mkdir(store, 0o700)
    results = os.path.join(store, JOB)
    prepared = bs['prepare'](repo, commit, target, base_runner=lambda _attempt, _repo: base)
    target = prepared['attempt']
    bs['submit'](repo, commit, target, runner=lambda argv, **_kw: Done(json.dumps({'id': JOB}).encode()))
    result = json.load(open(os.path.join(target, 'submit-result.json')))
    record = json.load(open(os.path.join(target, 'prepared.json')))
    nonce, context = record['nonce'], record['context']
    tree = record['source']['tree']
    t0 = datetime.datetime.fromisoformat(result['at']) + datetime.timedelta(seconds=1)
    at = [t0 + datetime.timedelta(seconds=i) for i in range(8)]
    os.mkdir(results, 0o700)
    os.mkdir(os.path.join(results, 'out'), 0o700)

    binding = json.load(open(os.path.join(context, 'mi', 'build-binding.json')))
    proof = json.load(open(os.path.join(REFERENCE, 'provenance.json')))
    proof['source'] = {'commit': commit, 'tree': tree}
    proof['nonce'] = 'f' * 64 if mutation == 'nonce_proof' else nonce
    proof['binding'] = binding
    proof['publicResult']['started'] = stamp(at[2])
    proof['publicResult']['finished'] = stamp(at[3])
    proof['completed'] = stamp(at[4])
    if mutation == 'proof_pins':
        proof['actual']['hashes']['binary'] = '0' * 64
    if mutation == 'wrong_source_proof':
        proof['source'] = {'commit': '0' * 40, 'tree': tree}
    proof_raw = (json.dumps(proof, indent=2, sort_keys=True) + '\n').encode()

    skips = list(policy['skip_titles'])
    if mutation == 'changed_skip':
        skips[0] = skips[0] + ' (renamed)'
    lines = [bs['PROOF_PREFIX'] + json.dumps(proof, sort_keys=True), '(pass) fixture case one [1.00ms]']
    lines += [title + ' [2.00ms]' for title in policy['host_cases']]
    lines += skips + skips
    if mutation == 'missing_skip':
        lines.remove(skips[0])
    if mutation == 'failure_row':
        lines.append('(fail) fixture case two [3.00ms]')
    summary = {'tests': 100, 'failure': 0, 'error': 0, 'skipped': len(skips)}
    if mutation != 'unit_summary_missing':
        lines.append('UNIT-SUMMARY ' + json.dumps(summary))
    if mutation != 'truncated_run_log':
        lines.append('UNIT-EXIT ' + json.dumps([0, 1, 0] if mutation == 'bad_exit' else [0, 0, 0]))
    run_log = ('\n'.join(lines) + '\n').encode()

    steps = [line for line in base.splitlines() if line]
    steps += [line for line in bs['suffix'](nonce).splitlines() if line and not line.startswith('#')]
    steps += ['LABEL jobsched.instance=f1c7ed00', 'LABEL jobsched.job=' + JOB]
    build_log = ''.join('Step %d/%d : %s\n ---> fake\n' % (i + 1, len(steps), s) for i, s in enumerate(steps)).encode()

    for name, raw in (('build.log', build_log), ('run.log', run_log), ('out/' + bs['PROOF_NAME'], proof_raw)):
        with open(os.path.join(results, name), 'wb') as handle:
            handle.write(raw)

    status = {'id': JOB, 'name': bs['job_name'](commit), 'channel': bs['CHANNEL'], 'bot': bs['BOT'], 'notify': 'all',
              'receiver': 'channel', 'state': 'succeeded', 'phase': 'succeeded', 'terminal': True,
              'results_pending': False, 'exclusive': False, 'avoid_hosts': [bs['AVOID']], 'exit_code': 0,
              'build_exit_code': 0, 'limits_source': 'applied', 'timeout_s': bs['TIMEOUT_S'], 'cleanup_state': 'done',
              'cleanup_abandoned_at': None, 'cleanup_abandoned_reason': None, 'retired_cleanup': [], 'oom_notes': [],
              'cancel_requested_at': None, 'cancel_pending': False, 'secret_names': [], 'context_dir': context,
              'dockerfile': 'Dockerfile', **bs['LIMITS'], 'remote_host': 'fixture-host.example',
              'context_sha256': 'c' * 64, 'results_dir': results, 'submitted_at': stamp(at[0]),
              'build_started_at': stamp(at[1]), 'build_ended_at': stamp(at[5]), 'run_started_at': stamp(at[6]),
              'run_ended_at': stamp(at[7])}
    wait = {'operation': 'wait', 'jobs': [{'id': JOB, 'state': 'succeeded'}], 'timed_out': False}
    res = {'id': JOB, 'name': status['name'], 'state': 'succeeded', 'terminal': True, 'results_dir': results,
           'paths': {'build_log': results + '/build.log', 'run_log': results + '/run.log'},
           'present': {'build_log': True, 'run_log': True}, 'out_dir': results + '/out',
           'out_files': [{'path': bs['PROOF_NAME'], 'size_bytes': len(proof_raw)}],
           'artifacts': {'truncated': False, 'incomplete_reason': None, 'skipped_unsafe_count': 0,
                         'skipped_unsafe': [], 'kept_files': 1}, 'image_id': 'sha256:' + 'a' * 64}
    edits = {'failed_job': (status, {'state': 'failed', 'phase': 'failed', 'exit_code': 1}),
             'oom': (status, {'oom_notes': ['memory.events oom_kill 1']}), 'timeout': (status, {'timeout_s': 60}),
             'caps': (status, {'cpus': 8}), 'network': (status, {'network': 'bridge'}),
             'host': (status, {'remote_host': bs['AVOID'] + '.example'}), 'cleanup': (status, {'cleanup_state': 'abandoned'}),
             'cancelled': (status, {'cancel_requested_at': stamp(at[6])}), 'wait_timed_out': (wait, {'timed_out': True}),
             'job_mismatch': (wait, {'jobs': [{'id': 'j20300101000000-000000', 'state': 'succeeded'}]}),
             'artifacts_truncated': (res['artifacts'], {'truncated': True}),
             'image_malformed': (res, {'image_id': 'sha256:' + 'A' * 64}),
             'image_mismatch': (status, {'image_id': 'sha256:' + 'b' * 64})}
    if mutation in edits:
        edits[mutation][0].update(edits[mutation][1])
    if mutation == 'image_absent' or mutation.startswith('public_'):
        del res['image_id']
    if mutation.startswith('public_'):
        public = {'job_id': JOB, 'name': status['name'], 'status': 'succeeded', 'context_sha256': status['context_sha256'],
                  'image_id': 'sha256:' + 'a' * 64}
        if mutation == 'public_absent_key': del public['image_id']
        if mutation == 'public_null': public['image_id'] = None
        if mutation == 'public_wrong_job': public['job_id'] = 'j20300101000000-000000'
        if mutation == 'public_wrong_context': public['context_sha256'] = '0' * 64
        if mutation == 'public_malformed_image': public['image_id'] = 'invalid'
        if mutation == 'public_conflicting_image': status['image_id'] = 'sha256:' + 'b' * 64
        with open(os.path.join(results, 'result.json'), 'x') as handle:
            json.dump(public, handle)
    docs = {'status': status, 'wait': wait, 'results': res}
    for phase in bs['PHASES']:
        bs['collect'](target, phase, runner=lambda argv, **_kw: Done(json.dumps(docs[argv[1]]).encode()))
    bs['retain'](target, job_store_root=store)
    if mutation == 'stale_packet':
        with open(os.path.join(target, 'packet.json'), 'ab') as handle:
            handle.write(b'\n')
    if mutation == 'context_extra':
        with open(os.path.join(context, 'extra'), 'wb') as handle:
            handle.write(b'extra\n')
    if mutation == 'phase_records':
        for i in range(2, bs['PHASE_RECORDS_MAX'] + 2):
            with open(os.path.join(target, 'wait-%d.json' % i), 'xb') as handle:
                handle.write(b'{}\n')
    if mutation == 'retained_changed':
        with open(os.path.join(target, 'retained', 'run.log'), 'ab') as handle:
            handle.write(b'appended\n')
    return {'attempt': target, 'job': JOB, 'mutation': mutation, 'packet_seal': prepared['packet_seal'],
            'context_seal': prepared['context_seal'], 'run_ended_at': status['run_ended_at']}


def test2(opts):
    observer = load(opts['--observer'], 'fake_attempt_observer')
    boot = opts['--boot']

    def host():
        return {'hostname': 'gmahoney-test2', 'boot_uuid': boot, 'account': 'horde', 'uid': 1000, 'gid': 1000,
                'groups': [1000]}

    def path(target):
        parts = target.strip('/').split('/')
        parents = [{'path': '/' + '/'.join(parts[:j]), 'uid': 1000, 'gid': 1000, 'mode': '0755', 'dev': 1, 'ino': j}
                   for j in range(1, len(parts))]
        return {'path': target, 'state': 'missing_leaf', 'at': target, 'parents': parents, 'absent_suffix': parts[-1:]}

    def resources():
        return {'cpu_count': 4, 'affinity_count': 4, 'memory_total_bytes': 1 << 34,
                'memory_available_advisory_bytes': 1 << 33, 'disk_available_bytes': 1 << 36,
                'disk_anchor': {'path': '/home', 'uid': 0, 'gid': 0, 'mode': '0755', 'dev': 1, 'ino': 2,
                                'meaning': 'EXISTING_ANCHOR_ADVISORY_NOT_FUTURE_SOURCE_FILESYSTEM'},
                'os': 'Linux', 'architecture': 'x86_64'}

    def run(_argv, *_args):
        return {'failure': None, 'code': 0, 'stdout': b'', 'stderr': b''}

    doc = observer['collect'](host=host, path=path, resources=resources, run=run)
    observer['validate'](doc)
    return doc


def test2_current(opts):
    ident = {'uid': 0, 'gid': 0, 'mode': '0755', 'dev': 1, 'ino': 41}
    public = {'client': dict({'path': '/usr/bin/docker', 'sha256': hashlib.sha256(b'fixture docker client').hexdigest(),
                              'size': 21}, **ident),
              'package': {'package': 'docker-ce-cli', 'version': '5:29.10.2-1~ubuntu.24.04~noble', 'architecture': 'amd64',
                          'list': 'docker-ce-cli.list', 'status_sha256': hashlib.sha256(b'fixture dpkg status').hexdigest()},
              'socket': dict({'path': '/var/run/docker.sock', 'resolved': '/run/docker.sock', 'kind': 'socket'},
                             **dict(ident, mode='0660', gid=999, ino=42))}
    drop = opts.get('--drop')
    if drop:
        del public[drop]
    doc = {'schema': 'r68-test2-current-v1', 'observation': test2(opts), 'docker_public': public, 'errors': [],
           'observed_utc': opts['--observed']}
    out = opts['--out']
    os.mkdir(out)
    argv = ['/usr/bin/python3', '-I', '-S', '-B', opts['--argv-observer'], 'observe', '--mi-observe-once', 'gmahoney-test2']
    for name, body in (('argv.json', json.dumps(argv) + '\n'), ('exit', '0\n'), ('stderr', ''),
                       ('stdout', json.dumps(doc, sort_keys=True, separators=(',', ':')) + '\n')):
        with open(os.path.join(out, name), 'x') as handle:
            handle.write(body)
    return {'receipt': out}


def main(argv):
    mode, opts = argv[0], dict(zip(argv[1::2], argv[2::2]))
    out = attempt(opts) if mode == 'attempt' else test2_current(opts) if mode == 'test2-current' else test2(opts)
    sys.stdout.write(json.dumps(out, sort_keys=True) + '\n')


if __name__ == '__main__':
    main(sys.argv[1:])
