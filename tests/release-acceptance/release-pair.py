#!/usr/bin/python3
"""R116 fixed MI handoff. All effects remain HELD until the new exact argv is admitted.

prepare --repo REPO --source FULL40 --release FULL40 --c-lineage DIR --run ID --out NEW_DIR
commands --prepared DIR --admission FILE
start|collect|stop --prepared DIR --admission FILE [--out NEW_DIR (collect only)]
accept --prepared DIR --collected DIR --c-authority FILE --out NEW_FILE

prepare derives R through generate-bindings.release_receipt; it never forms a release or tag.
start binds a submitted C, NOT a green C. accept requires the independently revalidated C
and complete test2 evidence. Uncertain start is collect-only; start is never replayed.
"""
import importlib.util
import io
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
HOST = 'gmahoney-test2'
REMOTE_ROOT = '/home/horde/cscb-release-pair'
PY = '/usr/bin/python3'
SSH = ['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no',
       '-o', 'ForwardAgent=no', '-o', 'ConnectionAttempts=1', '-o', 'ConnectTimeout=10', '-J', 'ad-test-bastion', '-p', '22']
SSH_TARGET = 'horde@gmahoney-test2.ov-agent-farm.svc.cluster.local'
KINDS = ('semantics', 'current_facts', 'admission', 'interpreter', 'socket', 'client', 'capsule_trust')
MAX_TRANSFER = 2 * 1024 ** 3


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bs = load('release_pair_bootstrap', 'bootstrap.py')
pc = load('release_pair_precheck', 'precheck.py')
gb = load('release_pair_bindings', 'generate-bindings.py')
ev = load('release_pair_evidence', 'release-evidence.py')


def doc(path):
    return bs.parse_json(bs.read_regular(path), 'PAIR_JSON')


def file_ref(path):
    return {'path': path, 'sha256': bs.digest(path)}


def prepare(repo, source, release, lineage, run, out):
    bs.need(bs.HEX40.fullmatch(source or '') and bs.HEX40.fullmatch(release or ''), 'PAIR_FULL_COMMIT')
    bs.need(re.fullmatch('[a-z0-9-]{8,80}', run or ''), 'PAIR_RUN_ID')
    # Fresh C selection, context and submitted identity. No C terminal read or import.
    selection = pc.selected(repo, source, lineage, intended=False)
    submitted = doc(os.path.join(selection['attempt'], 'submit-result.json'))
    bs.need(submitted.get('state') == 'CONFIRMED' and submitted.get('automatic_retry') is False
            and bs.JOB.fullmatch(submitted.get('job_id') or ''), 'PAIR_C_NOT_SUBMITTED')
    with tempfile.TemporaryDirectory(prefix='pair-source-') as home:
        git, top, s, closure = bs.open_source(repo, source, home)
        bs.check_prepared(selection['attempt'], s, closure, {})
        bs.need(git.ref('HEAD') == release and git.ref('refs/heads/' + bs.BRANCH) == release
                and git.run(['status', '--porcelain=v1', '--untracked-files=all']) == b'', 'PAIR_INTENDED_RELEASE')
        tree = git.commit(release)
        bs.need(git.run(['rev-list', '--parents', '-n', '1', release]).decode().strip().split() == [release, source], 'PAIR_RELEASE_PARENT')
        changed = git.run(['diff-tree', '--no-commit-id', '--name-only', '-r', source, release]).decode().splitlines()
        bs.need(sorted(changed) == ['CHANGELOG.md', 'package.json'], 'PAIR_RELEASE_METADATA_ONLY')
        entries = git.entries(release)
        blobs = git.blobs([e[2] for e in entries])
        by_path = {path: blobs[oid] for path, _mode, oid in entries}
        # This is the existing checked-in mechanical binding algorithm, not an MI assertion.
        receipt_raw, gap = gb.release_receipt(git, release, tree, by_path)
        bs.need(receipt_raw is not None, 'PAIR_RELEASE_UNFORMED:' + str(gap))
        receipt = json.loads(receipt_raw)
        bs.need(receipt['version'] == '0.20.1' and json.loads(s['files']['package.json'][1])['version'] == '0.20.0', 'PAIR_RELEASE_VERSION')
        bs.need(os.path.isabs(out) and not os.path.lexists(out) and bs.outside(out, top), 'PAIR_OUTPUT_EXISTS')
        bs.physical(os.path.dirname(out))
        # Every admission check above precedes this first durable write.
        bs.durable_mkdir(out)
        bs.write_new(os.path.join(out, 'release-receipt.json'), receipt_raw)
        source_map = {path: {'mode': mode, 'bytes': len(blobs[oid]), 'sha256': bs.sha(blobs[oid])} for path, mode, oid in entries}
        bs.write_new(os.path.join(out, 'source-map.json'), bs.json_bytes(source_map))
        bundle = os.path.join(out, 'repo.bundle')
        bs.mi_bundle(git, bundle)
        bs.need(bs.bundle_head(bundle) == release, 'PAIR_BUNDLE_HEAD')
        packdir = os.path.join(out, 'pack')
        bs.durable_mkdir(packdir)
        with tempfile.TemporaryDirectory(prefix='pair-pack-') as stage:
            for path, mode, oid in entries:
                destination = os.path.join(stage, path)
                os.makedirs(os.path.dirname(destination), exist_ok=True)
                bs.write_new(destination, blobs[oid], 0o755 if mode == '100755' else 0o644)
            packed = subprocess.run(['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', packdir],
                                    cwd=stage, env=bs.clean_env(), capture_output=True, timeout=300)
            bs.need(packed.returncode == 0, 'PAIR_PACK_FAILED')
            result = bs.parse_json(packed.stdout, 'PAIR_PACK_RESULT')
            bs.need(type(result) is list and len(result) == 1 and re.fullmatch(r'[a-z0-9._+-]+\.tgz', result[0].get('filename', '')), 'PAIR_PACK_RESULT')
            filename = result[0]['filename']
        packpath = os.path.join(packdir, filename)
        os.chmod(packpath, 0o444)
        remote = REMOTE_ROOT + '/' + run
        ep_path = os.path.join(HERE, 'test2/release-endpoint.py')
        ep_raw = bs.read_regular(ep_path)
        bs.need(ep_raw == by_path[bs.ROUTE + '/test2/release-endpoint.py'], 'PAIR_ENDPOINT_SOURCE')
        ep = gb.blob_scope(ep_raw, ep_path, 'r116_endpoint_render')
        profile_raw, capsule_raw = ep['render'](by_path, release, tree, remote)
        bs.write_new(os.path.join(out, 'context-profile.json'), profile_raw)
        bs.write_new(os.path.join(out, 'context-capsule.py'), capsule_raw)
        bootstrap_prepared = doc(os.path.join(selection['attempt'], 'prepared.json'))
        binding = {'schema': 'r116-release-pair-binding-v1', 'run': run,
                   'source': {'commit': source, 'tree': s['tree']},
                   'release': {'commit': release, 'tree': tree, 'version': '0.20.1', 'receiptSha256': bs.sha(receipt_raw)},
                   'c': {'lineage': lineage, 'selectionSha256': bs.digest(os.path.join(lineage, 'selection.json')),
                         'job': submitted['job_id'], 'commit': source, 'submittedAt': submitted['at'],
                         'submitSha256': bs.digest(os.path.join(selection['attempt'], 'submit-result.json')),
                         'contextSeal': bootstrap_prepared['context_seal'], 'packetSeal': bootstrap_prepared['packet_seal']},
                   'pack': {'path': remote + '/pack/' + filename, 'sha256': bs.digest(packpath)},
                   'suite': {'path': remote + '/evidence/suite.json', 'sha256': '0' * 64},
                   'endpoint': {'profileSha256': bs.sha(profile_raw), 'capsuleSha256': bs.sha(capsule_raw)},
                   'models': {'codex': 'gpt-6.1-sol', 'claude': 'azure/anthropic/claude-opus-5-5',
                              'claudeBaseUrl': 'https://inference-api.nvidia.com'}}
        files = {'repo.bundle': file_ref(bundle), 'pack/' + filename: file_ref(packpath),
                 'source-map.json': file_ref(os.path.join(out, 'source-map.json')),
                 'release-receipt.json': file_ref(os.path.join(out, 'release-receipt.json'))}
        files.update({name: file_ref(os.path.join(out, name)) for name in ('context-profile.json', 'context-capsule.py')})
        prepared = {'schema': 'r116-pair-prepared-v1', 'directory': out, 'repo': top, 'remote': remote,
                    'binding': binding, 'files': files, 'remoteBootstrapSha256': bs.sha(by_path[bs.ROUTE + '/test2/release-pair-remote.py']),
                    'sourceMapSha256': files['source-map.json']['sha256'], 'createdAt': bs.now()}
        bs.write_new(os.path.join(out, 'prepared.json'), bs.json_bytes(prepared))
        bs.write_new(os.path.join(out, 'prepared.sha256'), (bs.sha(bs.json_bytes(prepared)) + '\n').encode())
        return {'state': 'PREPARED_NOT_ADMITTED', 'prepared': out, 'source': source, 'release': release,
                'packSha256': binding['pack']['sha256'], 'c': binding['c'], 'releaseAcceptance': False}


def prepared(path):
    bs.physical(path)
    raw = bs.read_regular(os.path.join(path, 'prepared.json'))
    bs.need(bs.read_regular(os.path.join(path, 'prepared.sha256')) == (bs.sha(raw) + '\n').encode(), 'PAIR_PREPARED_SEAL')
    p = bs.parse_json(raw, 'PAIR_PREPARED')
    bs.need(p.get('schema') == 'r116-pair-prepared-v1' and p.get('directory') == path
            and p.get('remote') == REMOTE_ROOT + '/' + p['binding']['run'], 'PAIR_PREPARED_BINDING')
    for name, ref in p['files'].items():
        bs.need(ref['path'] == os.path.join(path, name) and bs.digest(ref['path']) == ref['sha256'], 'PAIR_INPUT_SEAL')
    return p


def vectors(p, admission, collect_out=None):
    base = [PY, '-I', '-S', '-B', os.path.join(HERE, 'release-pair.py')]
    tail = ['--prepared', p['directory'], '--admission', admission]
    return {v: base + [v] + tail + (['--out', collect_out or p['directory'] + '/collect'] if v == 'collect' else [])
            for v in ('prepare', 'start', 'collect', 'stop')}


def gate(p, path, verb, actual=None):
    authority = validate_gate(p, doc(path), verb, actual, datetime.now(timezone.utc))
    endpoint = load('r118_operator_gate', 'test2/release-endpoint.py')
    try:
        endpoint.guard_operator(dict(p['binding'], admission=authority))
    except Exception:
        raise bs.Refused('PAIR_OPERATOR_INTERPRETER_PIN') from None
    return authority


def validate_gate(p, a, verb, actual, moment):
    bs.need(set(a.get('authorities', {})) == set(KINDS), 'PAIR_AUTHORITIES')
    for kind in KINDS:
        r = a['authorities'][kind]
        canonical = json.dumps(r.get('value'), sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()
        bs.need(r.get('state') == 'SEALED' and r.get('value') is not None and r.get('recordSha256') == bs.sha(canonical), 'PAIR_AUTHORITY:' + kind)
    endpoint = load('r116_endpoint_gate', 'test2/release-endpoint.py')
    try: endpoint.validate_authorities(dict(p['binding'], admission=a))
    except ValueError as error: raise bs.Refused(str(error))
    expected = {'profile': 'release-pair', 'run': p['binding']['run'], 'source': p['binding']['source'],
                'release': p['binding']['release'], 'c': p['binding']['c'], 'pack': p['binding']['pack'], 'reference': a.get('reference'),
                'windowStart': a.get('windowStart'), 'windowEnd': a.get('windowEnd'),
                'recoveryAfterWindowEnd': a.get('recoveryAfterWindowEnd'), 'argvSha256': a.get('argvSha256')}
    bs.need(a['authorities']['admission']['value'] == expected and ev.record_reference(a.get('reference')), 'PAIR_ADMISSION_BINDING')
    bs.need(a.get('cost') == {'owner': 'pgm', 'monitorReference': a.get('cost', {}).get('monitorReference'),
                            'hourlyStopUsd': 30, 'accountWindowMinutes': 30}
            and ev.record_reference(a['cost']['monitorReference']), 'PAIR_COST_MONITOR')
    bs.need(a.get('context') == {'callLimit': 16, 'timeoutMs': 2000, 'outputBytes': 4096, 'automaticRetry': False}, 'PAIR_CONTEXT_LIMITS')
    bs.need(type(a.get('recoveryAfterWindowEnd')) is bool, 'PAIR_RECOVERY_CHOICE')
    bs.need(set(a.get('argvSha256', {})) == {'prepare', 'start', 'collect', 'stop'}
            and all(type(value) is str and bs.HEX64.fullmatch(value) for value in a['argvSha256'].values()), 'PAIR_ARGV')
    if actual is not None:
        bs.need(bs.sha(('\0'.join(actual) + '\0').encode()) == a['argvSha256'][verb], 'PAIR_ARGV')
    start, end = bs.dt(a.get('windowStart')), bs.dt(a.get('windowEnd'))
    bs.need(start < end and (verb == 'prepare' or moment >= start)
            and (moment < end or (verb in ('collect', 'stop') and a['recoveryAfterWindowEnd'])), 'PAIR_WINDOW')
    return a


def remote_script(p):
    path = os.path.join(HERE, 'test2/release-pair-remote.py')
    raw = bs.read_regular(path)
    bs.need(bs.sha(raw) == p['remoteBootstrapSha256'], 'PAIR_REMOTE_SOURCE')
    return raw.decode()


def transport(p, authority, verb, output, key=None):
    command = shlex.join([PY, '-I', '-S', '-B', '-c', remote_script(p), verb, p['remote']])
    binding = dict(p['binding'], admission=authority)
    header = bs.json_bytes({'binding': binding, 'preparedSha256': bs.digest(p['directory'] + '/prepared.json'),
                            'files': {k: v['sha256'] for k, v in p['files'].items()},
                            'apiKey': key}).replace(b'\n', b'') + b'\n'
    # The credential travels only on this private stdin stream, never argv or a file.
    proc = subprocess.Popen(SSH + [SSH_TARGET, command], stdin=subprocess.PIPE, stdout=output, stderr=subprocess.DEVNULL,
                            env=bs.clean_env(), start_new_session=True)
    try:
        proc.stdin.write(header)
        if verb == 'start':
            with tarfile.open(fileobj=proc.stdin, mode='w|') as archive:
                for name, ref in sorted(p['files'].items()):
                    raw = bs.read_regular(ref['path'], MAX_TRANSFER)
                    bs.need(bs.sha(raw) == ref['sha256'], 'PAIR_TRANSFER_SEAL')
                    info = tarfile.TarInfo(name); info.size = len(raw); info.mode = 0o444 if name.startswith('pack/') else 0o600
                    archive.addfile(info, io.BytesIO(raw))
        proc.stdin.close()
        return proc.wait(timeout=120)
    except BaseException:
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
        raise bs.Refused('PAIR_UNCERTAIN_TRANSPORT_COLLECT_ONLY')


def start(path, admission, actual):
    p = prepared(path)
    a = gate(p, admission, 'start', actual)
    bs.need(not os.path.lexists(path + '/start.intent.json'), 'PAIR_START_ONCE_COLLECT_ONLY')
    # Named credential read only after admission. No fallback to OAuth/Enterprise.
    key = os.environ.get('CI_ANTHROPIC_API_KEY')
    bs.need(type(key) is str and re.fullmatch(r'[!-~]{1,16384}', key), 'PAIR_API_KEY_REQUIRED')
    bs.write_new(path + '/start.intent.json', bs.json_bytes({'at': bs.now(), 'binding': dict(p['binding'], admission=a), 'argv': actual, 'automaticRetry': False}))
    with open(path + '/start.stdout', 'xb') as output:
        code = transport(p, a, 'start', output, key)
        output.flush(); os.fsync(output.fileno())
    response = doc(path + '/start.stdout') if code == 0 else {}
    state = 'START_CONFIRMED' if code == 0 and response.get('state') == 'started' and response.get('run') == p['binding']['run'] else 'UNCERTAIN_COLLECT_ONLY'
    bs.write_new(path + '/start.result.json', bs.json_bytes({'state': state, 'automaticRetry': False, 'exit': code, 'at': bs.now()}))
    bs.need(state == 'START_CONFIRMED', 'PAIR_UNCERTAIN_LAUNCH_COLLECT_ONLY')
    bs.write_new(path + '/dev2-identity.json', bs.json_bytes({'run': p['binding']['run'], 'remote': p['remote'],
        'source': p['binding']['source'], 'release': p['binding']['release'], 'c': p['binding']['c'],
        'owner': response['owner'], 'route': {'ssh': SSH, 'target': SSH_TARGET}, 'at': bs.now()}))
    return {'state': state, 'run': p['binding']['run'], 'remote': p['remote'], 'c': p['binding']['c'], 'releaseAcceptance': False}


def validate_formation_decision(decision, source, actual):
    bs.need(decision == {'approved': True, 'source': source, 'version': '0.20.1', 'reference': decision.get('reference'),
                        'argv_sha256': bs.sha(('\0'.join(actual) + '\0').encode()),
                        'c_and_test2_concurrent': True,
                        'deferred_gates': ['FULL_UNIT_ON_EXACT_R_TEST2', 'FULL_CI_AND_ONCE_HEAVY_ON_EXACT_R_TEST2']}
            and ev.record_reference(decision['reference']), 'PAIR_FORMATION_DECISION')
    return decision


# Closed public diagnostic vocabulary; no backend fields or values are retained.
PUBLIC_AD_CODES = frozenset('''PINS_UNREADABLE PINS_INVALID PACKAGE_PIN_MISMATCH LOCK_PIN_MISMATCH
HTTP_FAILED HTTP_STATUS HTTP_TIMEOUT HTTP_BODY_TOO_LARGE METADATA_INVALID RUNTIME_NOT_PUBLISHED
CLIENT_NOT_PUBLISHED COMMIT_MISMATCH RELEASE_DIGEST_MISMATCH INSTALLER_DIGEST_MISMATCH
CLIENT_INTEGRITY_MISMATCH CLIENT_DIGEST_MISMATCH GITHUB_CREDENTIAL_MISSING
GITHUB_CREDENTIAL_INVALID GITHUB_CREDENTIAL_REJECTED PUBLIC_CHECK_INTERNAL'''.split())
STDERR_LINE_LIMIT = 256


def formation_stderr(name, raw):
    if not raw:
        return None, None
    # Validate the entire public response, not a line extracted from arbitrary text.
    if len(raw) <= STDERR_LINE_LIMIT:
        if name == 'ad-pinned-recheck':
            for code in PUBLIC_AD_CODES:
                line = 'AD_PUBLIC_CHECK: ' + code
                if raw == (line + '\n').encode():
                    return code, line
        elif name.startswith('npm-'):
            # A closed npm error vocabulary excludes usernames and token-shaped codes.
            for code in ('E401', 'E403', 'E404', 'ENEEDAUTH', 'EOTP', 'ENOTFOUND', 'ECONNRESET'):
                for prefix in ('npm error code ', 'npm ERR! code '):
                    line = prefix + code
                    if raw == (line + '\n').encode():
                        return code, line
    return None, 'UNVALIDATED_STDERR_WITHHELD bytes=%d sha256=%s' % (len(raw), bs.sha(raw))


def formation_step(out, source, top, name, argv, check=None, timeout=300,
                   runner=None, resolve=lambda tool: tool, post_check=None):
    bs.need(re.fullmatch(r'[a-z][a-z0-9-]{0,63}', name or ''), 'PAIR_STEP_NAME')
    bs.write_new(out + '/' + name + '.intent.json', bs.json_bytes({
        'argv': argv, 'source': source, 'at': bs.now(), 'automaticRetry': False}))
    code, passed, failure, stderr = None, False, None, b''
    try:
        command = [resolve(argv[0]) if not os.path.isabs(argv[0]) else argv[0], *argv[1:]]
        result = (runner or subprocess.run)(command, cwd=top, capture_output=True, timeout=timeout)
        code, stderr = result.returncode, result.stderr
        if code != 0:
            failure = 'STEP_NONZERO_EXIT'
        else:
            try:
                passed = bool(check(result.stdout)) if check else True
                if passed and post_check is not None:
                    post_check()
                if not passed:
                    failure = 'STEP_CHECK_REJECTED'
            except Exception:
                passed, failure = False, 'STEP_CHECK_EXCEPTION'
    except subprocess.TimeoutExpired as error:
        failure, stderr = 'STEP_TIMEOUT_UNCERTAIN_NO_RETRY', error.stderr or b''
    except Exception:
        failure = 'STEP_LAUNCH_EXCEPTION_NO_RETRY'
    except BaseException:
        # Preserve uncertainty even for interruption; do not convert it to success/retry.
        bs.write_new(out + '/' + name + '.result.json', bs.json_bytes({
            'exit': code, 'passed': False, 'failure_code': 'STEP_INTERRUPTED_UNCERTAIN_NO_RETRY',
            'stderr_line': formation_stderr(name, stderr)[1], 'automaticRetry': False, 'at': bs.now()}))
        raise
    public_code, line = formation_stderr(name, stderr)
    receipt = {'exit': code, 'passed': passed, 'failure_code': public_code if failure == 'STEP_NONZERO_EXIT' and public_code else failure,
               'stderr_line': line, 'automaticRetry': False, 'at': bs.now()}
    bs.write_new(out + '/' + name + '.result.json', bs.json_bytes(receipt))
    bs.need(passed, 'PAIR_FORMATION_STEP:' + name)
    return receipt


def form(repo, source, lineage, decision_path, out, actual):
    """MI-only metadata formation from F. Uses the existing scripts' checks and rewrite;
    no main push, scheduler/native launch, publish, live install or old phase selector.
    """
    selection = pc.selected(repo, source, lineage)
    submitted = doc(selection['attempt'] + '/submit-result.json')
    bs.need(submitted.get('state') == 'CONFIRMED' and submitted.get('automatic_retry') is False, 'PAIR_C_NOT_SUBMITTED')
    decision = doc(decision_path)
    validate_formation_decision(decision, source, actual)
    bs.need(os.path.isabs(out) and not os.path.lexists(out), 'PAIR_FORMATION_OUTPUT_EXISTS')
    with tempfile.TemporaryDirectory(prefix='pair-form-git-') as home:
        git, top, s, closure = bs.open_source(repo, source, home)
        bs.check_prepared(selection['attempt'], s, closure, {})
        bs.need(json.loads(s['files']['package.json'][1])['version'] == '0.20.0', 'PAIR_FORMATION_VERSION')
        bs.need(bs.outside(out, top), 'PAIR_FORMATION_OUTPUT')
        tag = subprocess.run(git.argv0 + ['show-ref', '--verify', '--quiet', 'refs/tags/v0.20.1'], env=git.env)
        bs.need(tag.returncode == 1, 'PAIR_FORMATION_TAG_EXISTS_OR_UNKNOWN')
        bs.durable_mkdir(out)
        bs.write_new(out + '/decision.json', bs.json_bytes(decision))
        phase = load('r116_formation_literals', 'mi-phase.py')
        def step(name, argv, check=None, timeout=300, post_check=None):
            return formation_step(out, source, top, name, argv, check, timeout,
                                  resolve=phase.tool, post_check=post_check)
        step('fetch-main', ['/usr/bin/git', '-C', top, 'fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main'],
             post_check=lambda: bs.need(git.ref('refs/remotes/origin/main') == source and git.ref('refs/heads/main') == source,
                                        'PAIR_FORMATION_MAIN_NOT_AT_F'))
        step('ad-pinned-recheck', ['bun', '--no-env-file', 'tests/release-acceptance/ad-public-check.ts'])
        step('npm-auth', ['npm', 'whoami'])
        step('npm-registry', ['npm', 'config', 'get', 'registry'], lambda raw: raw.strip() in (b'https://registry.npmjs.org', b'https://registry.npmjs.org/'))
        step('bun-auth', ['bun', 'pm', 'whoami'])
        step('npm-unpublished', ['npm', 'view', 'claude-slack-channel-bots', 'versions', '--json'],
             lambda raw: type(bs.parse_json(raw, 'PAIR_NPM_VERSIONS')) is list and '0.20.1' not in json.loads(raw))
        # SR-2.2 consistency remains; full Unit/integration at R are the explicit R116
        # deferred gates above, never silently skipped or represented as already passed.
        step('dependencies', ['bun', '--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts'],
             post_check=lambda: bs.need(git.run(['status', '--porcelain=v1', '--untracked-files=all']) == b''
                                        and git.ref('HEAD') == source, 'PAIR_FORMATION_SOURCE_CHANGED'))
        step('version', ['npm', 'version', 'patch', '--no-git-tag-version'])
        step('changelog', ['node', '-e', phase.CHANGELOG_JS, '0.20.1', bs.now()[:10]],
             post_check=lambda: bs.need(git.run(['status', '--porcelain=v1']).decode()
                                        == ' M CHANGELOG.md\n M package.json\n', 'PAIR_FORMATION_CHANGESET'))
        message = out + '/release-message.txt'
        bs.write_new(message, b'Release v0.20.1\n\nCo-authored-by: Codex <noreply@openai.com>\n')
        step('stage', ['/usr/bin/git', '-C', top, 'add', '--', 'package.json', 'CHANGELOG.md'])
        def commit_parent():
            release = git.ref('HEAD')
            bs.need(git.run(['rev-list', '--parents', '-n', '1', release]).decode().strip().split()
                    == [release, source], 'PAIR_FORMATION_PARENT')
        step('commit', ['/usr/bin/git', '-C', top, 'commit', '-F', message], post_check=commit_parent)
        release = git.ref('HEAD')
        def retain_release():
            raw, gap = gb.release_receipt(git, release, git.commit(release), {'package.json': git.run(['show', release + ':package.json'])})
            bs.need(raw is not None and git.run(['status', '--porcelain=v1', '--untracked-files=all']) == b'',
                    'PAIR_FORMATION_RECEIPT:' + str(gap))
            bs.write_new(out + '/release-receipt.json', raw)
        step('tag', ['/usr/bin/git', '-C', top, 'tag', '-a', 'v0.20.1', '-m', 'Release v0.20.1'], post_check=retain_release)
        return {'state': 'R_FORMED_LOCAL_NOT_RELEASE_ACCEPTED', 'source': source, 'release': release, 'receipt': out + '/release-receipt.json'}


def collect(path, admission, out, actual):
    p = prepared(path); a = gate(p, admission, 'collect', actual)
    bs.need(os.path.isabs(out), 'PAIR_COLLECT_ROOT')
    if not os.path.lexists(out): bs.durable_mkdir(out)
    bs.physical(out)
    prior = sorted(os.listdir(out))
    bs.need(len(prior) < bs.PHASE_RECORDS_MAX and prior == ['snapshot-%04d' % i for i in range(1, len(prior) + 1)], 'PAIR_COLLECT_POPULATION')
    out = out + '/snapshot-%04d' % (len(prior) + 1)
    bs.durable_mkdir(out)
    bs.write_new(out + '/collect.intent.json', bs.json_bytes({'run': p['binding']['run'], 'at': bs.now(), 'argv': actual,
        'bindingSha256': bs.sha(bs.json_bytes(p['binding'])), 'admissionSha256': bs.sha(bs.json_bytes(a)), 'automaticLaunchRetry': False}))
    with open(out + '/transport.stdout', 'xb') as output:
        code = transport(p, a, 'collect', output)
        output.flush(); os.fsync(output.fileno())
    bs.need(code == 0, 'PAIR_COLLECT_TRANSPORT')
    with open(out + '/transport.stdout', 'rb') as stream:
        header = bs.parse_json(stream.readline((1 << 20) + 1), 'PAIR_COLLECT_HEADER')
        bs.need(header.get('run') == p['binding']['run'], 'PAIR_COLLECT_IDENTITY')
        if header.get('state') != 'export-ready':
            bs.write_new(out + '/status.json', bs.json_bytes(header))
            return dict(header, snapshot=out)
        with tarfile.open(fileobj=stream, mode='r|') as archive:
            total, names = 0, set()
            for member in archive:
                bs.need(member.isfile() and not member.name.startswith('/') and all(x not in ('', '.', '..') for x in member.name.split('/'))
                        and member.name not in names and len(names) < 20000, 'PAIR_EXPORT_ENTRY')
                names.add(member.name); total += member.size
                bs.need(total <= MAX_TRANSFER and member.size <= bs.LOG_MAX, 'PAIR_EXPORT_BOUND')
                target = out + '/evidence/' + member.name
                os.makedirs(os.path.dirname(target), mode=0o700, exist_ok=True)
                bs.write_new(target, archive.extractfile(member).read(member.size + 1))
    bs.write_new(out + '/status.json', bs.json_bytes(header))
    return {'state': 'COLLECTED_NOT_RELEASE_ACCEPTED', 'snapshot': out, 'run': p['binding']['run']}


def stop(path, admission, actual):
    p = prepared(path); a = gate(p, admission, 'stop', actual)
    with tempfile.TemporaryFile() as output:
        code = transport(p, a, 'stop', output)
        output.seek(0); response = bs.parse_json(output.read(65537), 'PAIR_STOP_RESULT')
    bs.need(code == 0 and response.get('run') == p['binding']['run'], 'PAIR_STOP_IDENTITY')
    return response


def read_unit_artifact(evidence, rel):
    # A role allowlist keeps raw budgets from spilling into JSON receipts and
    # rejects traversal before any filesystem call, including in fake controls.
    raw = rel in ('unit.log', 'unit.xml')
    receipts = tuple(name + suffix for name in ('unit', 'typecheck', 'mock-guard')
                     for suffix in ('.intent.json', '.exit.json'))
    bs.need(raw or rel in receipts, 'PAIR_UNIT_ARTIFACT_PATH')
    return bs.read_regular(os.path.join(evidence, rel), bs.LOG_MAX if raw else bs.JSON_MAX)


def local_unit_proof(evidence, binding, source_map, canonical_entry):
    """Local execution has its own truthful custody; never scheduler credit."""
    read_doc = lambda name: doc(os.path.join(evidence, name))
    proof, context = read_doc('unit-provenance.json'), read_doc('unit-context.json')
    release, run = binding['release'], binding['run']
    bs.need(proof.get('classification') == context.get('classification') == 'LOCAL_TEST2'
            and proof.get('schedulerAuthority') is context.get('schedulerAuthority') is False
            and proof.get('host') == HOST and proof.get('run') == context.get('run') == run
            and proof.get('release') == context.get('release') == release
            and proof.get('complete') is True and proof.get('network') == 'none', 'PAIR_LOCAL_UNIT_PROVENANCE')
    canonical = read_doc('unit-canonical-prepared.json')
    bs.need(canonical['source'] == {k: release[k] for k in ('commit', 'tree')}
            and canonical['context_seal'] == context['canonicalContextSeal'] == proof['canonicalContextSeal']
            and canonical['packet_seal'] == context['canonicalPacketSeal'], 'PAIR_LOCAL_UNIT_CANONICAL')
    inventories = []
    for name, expected in (('unit-context-seal.json', context['contextSeal']),
                           ('unit-canonical-context-seal.json', canonical['context_seal'])):
        raw = bs.read_regular(os.path.join(evidence, name))
        bs.need(bs.sha(raw) == expected, 'PAIR_LOCAL_UNIT_SEAL')
        inventories.append(bs.parse_json(raw, 'PAIR_LOCAL_UNIT_SEAL'))
    derived, original = inventories
    unchanged = lambda rows: {k: v for k, v in rows.items() if k not in ('unit-entry.py', 'Dockerfile', 'local-unit-binding.json')}
    unit_helper = load('release_pair_local_unit', 'test2/release-unit.py')
    original_recipe = bs.read_regular(os.path.join(evidence, 'unit-canonical-Dockerfile'))
    local_recipe = bs.read_regular(os.path.join(evidence, 'unit-local-Dockerfile'))
    bs.need(original['Dockerfile'] == {'type': 'f', 'mode': 0o600, 'bytes': len(original_recipe), 'sha256': bs.sha(original_recipe)}
            and derived['Dockerfile'] == {'type': 'f', 'mode': 0o600, 'bytes': len(local_recipe), 'sha256': bs.sha(local_recipe)}
            and local_recipe == unit_helper.derived_recipe(bs, original_recipe), 'PAIR_LOCAL_UNIT_RECIPE')
    bs.need(bs.sha(canonical_entry) == source_map[bs.ROUTE + '/bootstrap/templates/unit-entry.py']['sha256']
            and proof['contextSeal'] == context['contextSeal'] and context['context'] != canonical['context']
            and unchanged(derived) == unchanged(original) and set(derived) == set(original) | {'local-unit-binding.json'}
            and derived['unit-entry.py']['sha256'] == context['entrySha256'] == bs.sha(unit_helper.derived_entry(bs, canonical_entry))
            and original['unit-entry.py']['sha256'] == context['canonicalEntrySha256'] == bs.sha(canonical_entry), 'PAIR_LOCAL_UNIT_DERIVATION')
    for rows in inventories:
        actual = {k[5:]: {field: v[field] for field in ('bytes', 'mode', 'sha256')} for k, v in rows.items()
                  if k.startswith('repo/') and v.get('type') == 'f'}
        expected = {k: dict(v, mode=0o755 if v['mode'] == '100755' else 0o644) for k, v in source_map.items()}
        bs.need(actual == expected, 'PAIR_LOCAL_UNIT_COMPLETE_SOURCE')
    image, container = read_doc('unit-image.json'), read_doc('unit-container.json')
    cleanup = read_doc('unit-cleanup.json')
    bs.need(re.fullmatch(r'sha256:[a-f0-9]{64}', proof.get('imageId', ''))
            and re.fullmatch(r'[a-f0-9]{64}', proof.get('containerId', ''))
            and proof['containerName'] == 'cscb-ci-unit-' + run
            and image == {'run': run, 'id': proof['imageId'], 'contextSeal': context['contextSeal']}
            and container == {'run': run, 'name': proof['containerName'], 'kind': 'unit', 'id': proof['containerId'],
                              'image': proof['imageId'], 'contextSeal': context['contextSeal']}
            and proof['cleanup'] == {'name': proof['containerName'], 'id': proof['containerId'], 'state': 'removed'}
            and cleanup == {'run': run, 'container': proof['cleanup']}, 'PAIR_LOCAL_UNIT_CUSTODY')
    build = read_doc('unit-build-provenance.json')
    bs.need(build.get('kind') == 'REAL_BUILD_PUBLIC_CORE_AND_ACTUAL_BYTES'
            and build.get('source') == canonical['source']
            and build.get('binding', {}).get('packet_seal') == canonical['packet_seal'], 'PAIR_LOCAL_UNIT_BUILD')
    return proof


def accept(path, collected, authority, out):
    p = prepared(path); b = p['binding']
    launch = doc(path + '/start.intent.json')
    admitted = ev.start_proof(b, launch)
    validate_gate(p, admitted, 'start', launch.get('argv'), bs.dt(launch.get('at')))
    # An uncertain response may later be established by collection, but neither
    # an invented export nor a TEST2-only verdict can replace the durable intent.
    bs.need(doc(collected + '/status.json').get('state') == 'export-ready', 'PAIR_COLLECTION_STATE')
    # Independently recalculate fresh C. A supplied accepted:true or a copied C2 cannot grant credit.
    with tempfile.TemporaryDirectory(prefix='pair-accept-') as home:
        _git, _top, source, closure = bs.open_source(p['repo'], b['source']['commit'], home)
        calculated, raw = bs.validate(os.path.join(b['c']['lineage'], 'bootstrap'), source, closure)
        bs.need(bs.read_regular(authority) == raw and calculated['job'] == b['c']['job'], 'PAIR_C_NOT_GREEN')
    evidence = os.path.join(collected, 'evidence')
    export = doc(evidence + '/export.json')
    bs.need(export.get('run') == b['run'] and export.get('producer') == 'REAL_RUNNER', 'PAIR_EXPORT_PRODUCER')
    for rel, expected in export['files'].items():
        bs.need(not os.path.isabs(rel) and '..' not in rel.split('/')
                and bs.digest(evidence + '/' + rel) == expected, 'PAIR_EXPORT_SEAL')
    result = doc(evidence + '/test2-result.json')
    suite = doc(evidence + '/suite.json')
    native_raw = bs.read_regular(evidence + '/live/release-pair-final.json')
    native = bs.parse_json(native_raw, 'PAIR_NATIVE_RESULT')
    for value in (result, suite, native):
        bs.need(value.get('producer') == 'REAL_RUNNER' and value.get('release') == b['release']
                and value.get('pack') == b['pack'] and value.get('source') == b['source'], 'PAIR_RESULT_BINDING')
    bs.need(result.get('run') == native.get('run') == b['run'] and result.get('c') == native.get('c') == b['c']
            and result.get('nativeSha256') == bs.sha(native_raw) and result.get('outcome') == native.get('outcome') == 'TEST2_PASS_PENDING_C'
            and result['suite']['sha256'] == bs.digest(evidence + '/suite.json')
            and result['suite']['path'] == b['suite']['path'] and native.get('suite') == result['suite'], 'PAIR_RESULT_IDENTITY')
    bs.need(suite.get('outcome') == 'FULL_POPULATION_PASS' and suite.get('host') == HOST and suite['unit']['exit'] == 0
            and suite['integration']['complete'] is True and suite['integration']['cleanup'] is True, 'PAIR_INCOMPLETE_SUITE')
    source_map = doc(path + '/source-map.json')
    with tempfile.TemporaryDirectory(prefix='pair-unit-policy-') as home:
        git = bs.Git(p['repo'], home)
        policy = json.loads(git.run(['show', b['release']['commit'] + ':' + bs.ROUTE + '/bootstrap/policy.json']))
        canonical_entry = git.run(['show', b['release']['commit'] + ':' + bs.ROUTE + '/bootstrap/templates/unit-entry.py'])
    unit = ev.unit_proof(lambda rel: read_unit_artifact(evidence, rel), source_map, policy)
    local = local_unit_proof(evidence, b, source_map, canonical_entry)
    bs.need(suite['unit'] == dict(unit, exit=0, provenance=local) and doc(evidence + '/unit-proof.json') == unit, 'PAIR_UNIT_EVIDENCE')
    for name in ('unit', 'typecheck', 'mock-guard'):
        bs.need(doc(evidence + '/' + name + '.intent.json').get('release') == b['release'], 'PAIR_UNIT_RELEASE')
    intent = doc(evidence + '/run.intent.json')
    bs.need(intent.get('run') == b['run'] and intent.get('release') == b['release'] and intent.get('c') == b['c']
            and intent.get('pack') == b['pack'] and intent.get('automaticRetry') is False
            and bs.dt(admitted['windowStart']) <= bs.dt(intent['startedAt']) < bs.dt(admitted['windowEnd'])
            and bs.dt(intent['startedAt']) >= bs.dt(launch['at']), 'PAIR_REMOTE_START_BINDING')
    history = []
    parent = os.path.dirname(collected)
    bs.physical(collected)
    snapshots = sorted(os.listdir(parent))
    bs.need(len(snapshots) <= bs.PHASE_RECORDS_MAX and snapshots == ['snapshot-%04d' % i for i in range(1, len(snapshots) + 1)], 'PAIR_MONITOR_POPULATION')
    for name in snapshots:
        where = parent + '/' + name
        if os.path.exists(where + '/status.json'):
            capture = doc(where + '/collect.intent.json')
            bs.need(capture['argv'].count('--out') == 1 and capture['argv'][capture['argv'].index('--out') + 1] == parent, 'PAIR_MONITOR_ROOT')
            history.append({'intent': capture, 'status': doc(where + '/status.json')})
        if where == collected: break
    ev.monitoring_proof(history, b, admitted, bs.sha(bs.json_bytes(b)), bs.sha(bs.json_bytes(admitted)),
                        intent['startedAt'], doc(evidence + '/run.exit.json')['stoppedAt'])
    bs.need(suite['integration'].get('reports') == [{'profile': 'full', 'outcome': 'full-pass', 'exitCode': 0},
            {'profile': 'codex-bot', 'outcome': 'selective-pass', 'exitCode': 3}]
            and suite['integration'].get('classification') == 'ORDINARY_FULL_CI_PLUS_REQUIRED_CODEX_BOT', 'PAIR_CI_CLASSIFICATION')
    for profile, selectors in (('full', []), ('codex-bot', ['test-78-fmk-real-codex-bot.sh'])):
        raw_result = bs.read_regular(evidence + '/ci-results-' + profile + '.json')
        original = bs.parse_json(raw_result, 'PAIR_CI_RESULTS')
        key = 'fullResultsSha256' if profile == 'full' else 'codexBotResultsSha256'
        bs.need(suite['integration'][key] == bs.sha(raw_result)
                and original['invocation']['args'] == selectors and original['invocation']['selective'] == bool(selectors)
                and original['packageSha256'] == b['pack']['sha256'] and not original['cleanupFailures']
                and not original['failures'] and not original['skippedChecks'] and not original['invocation']['faults'], 'PAIR_CI_ORIGINAL_EVIDENCE')
    population = sorted(k.split('/')[-1] for k in doc(path + '/source-map.json')
                        if k.startswith('tests/integration/') and k.count('/') == 2 and re.fullmatch(r'test-\d+-[a-z0-9-]+\.sh', k.split('/')[-1]))
    bs.need(sorted(suite['integration']['population']) == population, 'PAIR_INCOMPLETE_SUITE')
    for profile in ('full', 'codex-bot'):
        original = doc(evidence + '/ci-results-' + profile + '.json')
        expected = [s for s in population if s != 'test-78-fmk-real-codex-bot.sh'] if profile == 'full' else [s for s in population if s == 'test-78-fmk-real-codex-bot.sh' or s.startswith('test-1-')]
        rows = original.get('scripts', [])
        names = [r.get('script') for r in rows]
        bs.need(sorted(set(names)) == expected and all(r.get('result') == 'pass' for r in rows)
                and all(names.count(n) == 1 or n.startswith('test-1-') for n in set(names)), 'PAIR_CI_ORIGINAL_POPULATION')
    # The existing matrix validators check all version/script/model variants and
    # native Codex receipts. Run only their import-safe evidence entry, from the
    # exact committed implementation; this cannot launch a matrix or native Agent.
    with tempfile.TemporaryDirectory(prefix='pair-heavy-proof-') as home:
        git = bs.Git(p['repo'], home)
        for rel, row in source_map.items():
            if rel.startswith(('ci-live/', 'scripts/', 'src/')) or rel == bs.ROUTE + '/test2/release-suite.ts':
                bs.need(bs.digest(p['repo'] + '/' + rel) == row['sha256'], 'PAIR_VALIDATOR_SOURCE')
        bound = home + '/binding.json'; bs.write_new(bound, bs.json_bytes(b))
        proof = subprocess.run(['bun', '--no-env-file', HERE + '/test2/release-suite.ts', 'verify-heavy', bound,
                                p['repo'], evidence + '/heavy'], env=bs.clean_env(), capture_output=True, timeout=60)
        bs.need(proof.returncode == 0 and bs.parse_json(proof.stdout, 'PAIR_HEAVY_EVIDENCE') == suite.get('heavy'), 'PAIR_HEAVY_EVIDENCE')
    ci_result = doc(evidence + '/ci-results.json')
    rows = ci_result.get('scripts', [])
    bs.need(sorted(r.get('script') for r in rows) == population and all(r.get('result') == 'pass' for r in rows)
            and ci_result.get('packageSha256') == b['pack']['sha256'] and ci_result.get('cleanupFailures') == []
            and ci_result.get('failures') == [] and ci_result.get('skippedChecks') == [], 'PAIR_CI_EVIDENCE')
    installed = doc(evidence + '/live/release-pair-installed.json')
    bs.need(installed.get('version') == '0.20.1' and installed.get('tarballSha256') == b['pack']['sha256']
            and bs.HEX64.fullmatch(installed.get('inventorySha256') or ''), 'PAIR_INSTALLED_IDENTITY')
    cleanup = {'stopped': True, 'scanned': True, 'retired': True, 'credentialsClosed': True, 'hostUnchanged': True}
    bs.need(native.get('cleanup') == result.get('cleanup') == cleanup and doc(evidence + '/run.exit.json').get('passed') is True, 'PAIR_INCOMPLETE_CLEANUP')
    observations = native.get('observations')
    ev.case_population(native.get('cases'))
    bs.need(type(observations) is list and len(observations) == 6, 'PAIR_INCOMPLETE_CASES')
    setup = doc(evidence + '/live/release-pair-setup.json')
    sessions, messages = {}, set()
    for o in observations:
        agent = o.get('agent'); letter = 'a' if agent == 'codex' else 'b'
        bs.need(agent in ('codex', 'claude') and o.get('producer') == 'INSTALLED_NATIVE_PAIR', 'PAIR_FAKE_NO_CREDIT')
        row, inp, reply = o['row'], o['input'], o['reply']
        peer = setup['ids']['bots'][letter]
        channel = setup['ids']['aHome'] if letter == 'a' else setup['ids']['coordination']
        expected_row = setup[agent]
        bs.need(row['instance_id'] == expected_row['instance_id'] == 'cscb_persona_' + letter and row['agent'] == agent
                and row['started_at'] == expected_row['started_at'] and row['session_id']
                and row['labels']['service'] == 'cscb' and row['labels']['persona'] == 'persona_' + letter
                and row['labels']['cscb_server'] == bs.sha(b'/home/testuser/.config/claude-slack-channel-bots')[:12]
                and row['labels']['config_dir'] == bs.sha(('/home/testuser/cscb-live/guided/release-pair/' + agent + '-home').encode())[:12]
                and row['labels']['model'] == bs.sha(b['models'][agent].encode())
                and row['cwd'] == '/home/testuser/cscb-live/' + letter, 'PAIR_OWNERSHIP')
        sessions.setdefault(agent, row['session_id'])
        bs.need(sessions[agent] == row['session_id'], 'PAIR_RETAINED_SESSION')
        bs.need(o.get('provider') == ('codex-login' if agent == 'codex' else 'inferencehub-api') and o.get('apiOnly') is True
                and o.get('model') == b['models'][agent] and o.get('usage', 0) > 0, 'PAIR_PROVIDER_MODEL')
        bs.need(inp['channel'] == reply['channel'] == channel and inp['user'] == setup['ids']['humanUserId']
                and inp['received'] is True and inp['durable'] is True and reply['thread'] == inp['ts']
                and reply['user'] == peer['userId'] and reply['bot'] == peer['botId'] and reply['count'] == 1
                and reply['text'] == inp['nonce'] and reply['nativeTool'] is True and reply['ts'] > inp['ts']
                and (agent, inp['ts']) not in messages, 'PAIR_CORRELATION')
        messages.add((agent, inp['ts']))
        bs.need(bs.HEX64.fullmatch(o.get('transcriptSha256') or '') and bs.HEX64.fullmatch(o.get('journalSha256') or ''), 'PAIR_NATIVE_EVIDENCE')
    bs.need(all(sum(o['agent'] == a for o in observations) == 3 for a in ('claude', 'codex')), 'PAIR_INCOMPLETE_OBSERVATIONS')
    answer = {'schema': 'r116-release-acceptance-v1', 'outcome': 'C_AND_TEST2_PASS', 'source': b['source'],
              'release': b['release'], 'pack': b['pack'], 'c': b['c'], 'test2ExportSha256': bs.digest(evidence + '/export.json'),
              'releaseOrPublishExecuted': False, 'at': bs.now()}
    bs.write_new(out, bs.json_bytes(answer))
    return answer


def main(argv):
    bs.need(argv and len(argv[1:]) % 2 == 0, 'PAIR_ARGV')
    pairs = list(zip(argv[1::2], argv[2::2])); o = dict(pairs)
    bs.need(len(o) == len(pairs), 'PAIR_ARGV')
    verb = argv[0]
    if verb == 'prepare' and '--repo' in o:
        bs.need(set(o) == {'--repo', '--source', '--release', '--c-lineage', '--run', '--out'}, 'PAIR_ARGV')
        answer = prepare(o['--repo'], o['--source'], o['--release'], o['--c-lineage'], o['--run'], o['--out'])
    elif verb in ('form', 'formation-command'):
        bs.need(set(o) == {'--repo', '--source', '--c-lineage', '--decision', '--out'}, 'PAIR_ARGV')
        if verb == 'form':
            answer = form(o['--repo'], o['--source'], o['--c-lineage'], o['--decision'], o['--out'], sys.orig_argv)
        else:
            bs.need(bs.HEX40.fullmatch(o['--source'] or ''), 'PAIR_FULL_COMMIT')
            command = [PY, '-I', '-S', '-B', os.path.abspath(__file__), 'form'] + [x for pair in pairs for x in pair]
            answer = {'state': 'HELD_NO_FORMATION', 'argv': command, 'decision': {
                'approved': False, 'source': o['--source'], 'version': '0.20.1', 'reference': None,
                'argv_sha256': bs.sha(('\0'.join(command) + '\0').encode()), 'c_and_test2_concurrent': True,
                'deferred_gates': ['FULL_UNIT_ON_EXACT_R_TEST2', 'FULL_CI_AND_ONCE_HEAVY_ON_EXACT_R_TEST2']}}
    elif verb == 'commands':
        bs.need(set(o) == {'--prepared', '--admission'}, 'PAIR_ARGV')
        p = prepared(o['--prepared']); v = vectors(p, o['--admission'])
        answer = {'state': 'HELD', 'vectors': v, 'argvSha256': {k: bs.sha(('\0'.join(a) + '\0').encode()) for k, a in v.items()},
                  'admissionBinding': {k: p['binding'][k] for k in ('source', 'release', 'c', 'run')}}
    elif verb == 'accept':
        bs.need(set(o) == {'--prepared', '--collected', '--c-authority', '--out'}, 'PAIR_ARGV')
        answer = accept(o['--prepared'], o['--collected'], o['--c-authority'], o['--out'])
    else:
        bs.need(verb in ('prepare', 'start', 'collect', 'stop') and set(o) == {'--prepared', '--admission'} | ({'--out'} if verb == 'collect' else set()), 'PAIR_ARGV')
        actual = sys.orig_argv
        if verb == 'prepare':
            p = prepared(o['--prepared']); gate(p, o['--admission'], verb, actual); answer = {'state': 'PREPARED_CHECKED_NO_NATIVE_EFFECT'}
        elif verb == 'start': answer = start(o['--prepared'], o['--admission'], actual)
        elif verb == 'collect': answer = collect(o['--prepared'], o['--admission'], o['--out'], actual)
        else: answer = stop(o['--prepared'], o['--admission'], actual)
    print(json.dumps(answer, sort_keys=True))


if __name__ == '__main__':
    try: main(sys.argv[1:])
    except (bs.Refused, pc.bs.Refused, gb.Refused) as error:
        print(json.dumps({'state': 'REFUSED', 'code': str(error), 'releaseAcceptance': False})); sys.exit(3)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(json.dumps({'state': 'REFUSED', 'code': 'ERROR:' + type(error).__name__, 'releaseAcceptance': False})); sys.exit(4)
