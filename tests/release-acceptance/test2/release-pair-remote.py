#!/usr/bin/python3
"""Fixed stdin-only test2 handoff. Invoked by the committed release-pair.py transport.
No raw inspect, context probes, credential files, shell execution or retry.
"""
import hashlib
import io
import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tarfile
import time

ROOT = '/home/horde/cscb-release-pair'
KINDS = ('semantics', 'current_facts', 'admission', 'interpreter', 'socket', 'client', 'capsule_trust')


def need(ok):
    if not ok: raise ValueError('R116 remote handoff refused; collect only')


def read(path, limit=16 << 20):
    before = os.lstat(path)
    need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_uid == os.getuid() and before.st_size <= limit)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        opened = os.fstat(fd); need((opened.st_dev, opened.st_ino) == (before.st_dev, before.st_ino))
        with os.fdopen(os.dup(fd), 'rb') as stream: raw = stream.read(limit + 1)
        need(len(raw) <= limit)
        return raw
    finally: os.close(fd)


def sha(raw): return hashlib.sha256(raw).hexdigest()


def write(path, value):
    raw = (json.dumps(value, sort_keys=True) + '\n').encode()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(raw); stream.flush(); os.fsync(stream.fileno())
    fd = os.open(os.path.dirname(path), os.O_RDONLY | os.O_DIRECTORY)
    try: os.fsync(fd)
    finally: os.close(fd)


def utc(value):
    import datetime
    return datetime.datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()


def record_reference(value):
    # Standalone pre-transfer gate: same literal-ID contract as release-evidence.
    return (type(value) is str and 0 < len(value.encode('utf-8')) <= 1024 and value == value.strip()
            and re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029]', value) is None
            and re.fullmatch(r'(?:[a-f0-9]{40}|[a-f0-9]{64})', value, re.I) is None)


def admit(b, verb):
    need(b.get('schema') == 'r116-release-pair-binding-v1' and re.fullmatch('[a-z0-9-]{8,80}', b.get('run', '')))
    a = b['admission']
    need(record_reference(a.get('reference')) and record_reference(a.get('cost', {}).get('monitorReference')))
    need(set(a['authorities']) == set(KINDS))
    for r in a['authorities'].values():
        need(r['state'] == 'SEALED' and r['value'] is not None
             and sha(json.dumps(r['value'], sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()) == r['recordSha256'])
    expected = {'profile': 'release-pair', 'run': b['run'], 'source': b['source'], 'release': b['release'], 'c': b['c'], 'pack': b['pack'],
                **{k: a[k] for k in ('reference', 'windowStart', 'windowEnd', 'recoveryAfterWindowEnd', 'argvSha256')}}
    need(a['authorities']['admission']['value'] == expected)
    need(set(a['argvSha256']) == {'prepare', 'start', 'collect', 'stop'}
         and all(type(v) is str and re.fullmatch('[a-f0-9]{64}', v) for v in a['argvSha256'].values()))
    need(utc(a['windowStart']) <= time.time() and (time.time() < utc(a['windowEnd'])
         or (verb in ('collect', 'stop') and a['recoveryAfterWindowEnd'] is True)))
    need(a['context'] == {'callLimit': 16, 'timeoutMs': 2000, 'outputBytes': 4096, 'automaticRetry': False})
    need(a['cost']['owner'] == 'pgm' and a['cost']['hourlyStopUsd'] == 30 and a['cost']['accountWindowMinutes'] == 30)


def identity(pid):
    try:
        raw = open('/proc/%d/stat' % pid).read()
        fields = raw[raw.rfind(')') + 2:].split()
        if fields[0] == 'Z': return None
        return {'pid': pid, 'start': fields[19], 'group': os.getpgid(pid),
                'argv': open('/proc/%d/cmdline' % pid, 'rb').read().split(b'\0')[:-1]}
    except FileNotFoundError: return None


def owner(root, b):
    record = json.loads(read(root + '/owner.json'))
    need(record['run'] == b['run'] and record['bindingSha256'] == sha(read(root + '/binding.json'))
         and record['bootId'] == open('/proc/sys/kernel/random/boot_id').read().strip())
    observed = identity(record['pid'])
    if observed is None: return record, False
    need(observed['start'] == record['start'] and observed['group'] == record['pid']
         and [x.decode() for x in observed['argv']] == record['argv'])
    return record, True


def safe_workspace(source, target):
    """Private supported live-workspace transport, never an Agent/OAuth directory."""
    need(os.path.realpath(source) == source)
    for directory, dirs, files in os.walk(source, followlinks=False):
        info = os.lstat(directory)
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and info.st_mode & 0o077 == 0)
        need(all(not os.path.islink(os.path.join(directory, d)) for d in dirs))
        for name in files:
            path = os.path.join(directory, name)
            info = os.lstat(path)
            need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1 and info.st_mode & 0o077 == 0)
    shutil.copytree(source, target, symlinks=False)


def start(root, b, header):
    need(not os.path.lexists(root))
    if not os.path.lexists(ROOT): os.mkdir(ROOT, 0o700)
    parent = os.lstat(ROOT)
    need(os.path.realpath(ROOT) == ROOT and parent.st_uid == os.getuid() and parent.st_mode & 0o077 == 0)
    os.mkdir(root, 0o700)
    write(root + '/handoff.intent.json', {'run': b['run'], 'preparedSha256': header['preparedSha256'], 'automaticRetry': False})
    files, seen, total = header['files'], set(), 0
    need(set(files) == {'repo.bundle', 'source-map.json', 'release-receipt.json', 'context-profile.json', 'context-capsule.py', 'pack/' + b['pack']['path'].split('/')[-1]})
    with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as archive:
        for member in archive:
            need(member.isfile() and member.name in files and member.name not in seen)
            seen.add(member.name); total += member.size
            need(0 <= member.size <= 2 * 1024 ** 3 and total <= 2 * 1024 ** 3)
            raw = archive.extractfile(member).read(member.size + 1)
            need(len(raw) == member.size and sha(raw) == files[member.name])
            target = root + '/' + member.name
            os.makedirs(os.path.dirname(target), mode=0o700, exist_ok=True)
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o444 if member.name.startswith('pack/') else 0o600)
            with os.fdopen(fd, 'wb') as stream: stream.write(raw); stream.flush(); os.fsync(stream.fileno())
    need(seen == set(files) and b['pack']['path'] == root + '/pack/' + b['pack']['path'].split('/')[-1])
    need(sha(read(b['pack']['path'], 256 << 20)) == b['pack']['sha256'])
    key = header.pop('apiKey', None)
    need(type(key) is str and 0 < len(key) <= 16384 and '\n' not in key and '\0' not in key)
    for name in ('evidence', 'tmp'): os.mkdir(root + '/' + name, 0o700)
    # Clone only the transferred exact bundle, under this run, with global config disabled.
    git_env = {'HOME': root, 'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8',
               'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_TERMINAL_PROMPT': '0'}
    for argv in (['git', 'clone', '--no-checkout', root + '/repo.bundle', root + '/tree'],
                 ['git', '-C', root + '/tree', 'checkout', '--detach', b['release']['commit']]):
        done = subprocess.run(argv, env=git_env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        need(done.returncode == 0)
    source_map = json.loads(read(root + '/source-map.json'))
    actual = set()
    for directory, dirs, names in os.walk(root + '/tree', followlinks=False):
        dirs[:] = [d for d in dirs if d != '.git']
        for name in names:
            path = os.path.join(directory, name); rel = os.path.relpath(path, root + '/tree'); actual.add(rel)
            row = source_map.get(rel); need(type(row) is dict)
            raw = read(path, 64 << 20)
            need(len(raw) == row['bytes'] and sha(raw) == row['sha256']
                 and bool(os.stat(path).st_mode & 0o111) == (row['mode'] == '100755'))
    need(actual == set(source_map))
    for expression, expected in (('HEAD', b['release']['commit']), ('HEAD^{tree}', b['release']['tree'])):
        got = subprocess.run(['git', '-C', root + '/tree', 'rev-parse', expression], env=git_env, capture_output=True, timeout=30)
        need(got.returncode == 0 and got.stdout.decode().strip() == expected)
    # Reuse the reviewed held-FD context qualifier. Its only diagnostics carry the scoped
    # OTEL override; Source/native/other Docker children receive no such override.
    import importlib.util
    need(all(n not in os.environ for n in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG',
         'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT')))
    path_value, home_value = os.environ['PATH'], os.environ['HOME']
    endpoint_spec = importlib.util.spec_from_file_location('r116_endpoint', root + '/tree/tests/release-acceptance/test2/release-endpoint.py')
    endpoint = importlib.util.module_from_spec(endpoint_spec); endpoint_spec.loader.exec_module(endpoint)
    qualification = endpoint.qualify(root, b, path_value, home_value)
    write(root + '/evidence/endpoint.json', qualification)
    runtime = qualification['runtime']['tools']['bun']
    # Durable before any Bun/native execution. Recovery resolves the same leaf,
    # policy-walks it and rehashes it rather than trusting a bare command name.
    write(root + '/runtime.json', runtime)
    write(root + '/evidence/runtime.json', runtime)
    # Existing test Slack workspace; no Agent credentials or private host config is copied.
    safe_workspace('/home/horde/.config/cscb-test', root + '/workspace')
    write(root + '/binding.json', b)
    env = {'HOME': home_value, 'PATH': path_value, 'TMPDIR': root + '/tmp', 'LANG': 'C.UTF-8',
           'LC_ALL': 'C.UTF-8', 'CI_ANTHROPIC_API_KEY': key, 'CI_ANTHROPIC_BASE_URL': b['models']['claudeBaseUrl'],
           'CI_ANTHROPIC_MODEL': b['models']['claude'], 'CSCB_LIVE_CONFIG_DIR': root + '/workspace'}
    executable = endpoint.guard_bun(root, runtime, path_value)
    argv = [executable, '--no-env-file', root + '/tree/tests/release-acceptance/test2/release-suite.ts', root + '/binding.json']
    with open(root + '/evidence/driver.log', 'xb') as log:
        process = subprocess.Popen(argv, env=env, cwd=root + '/tree', stdin=subprocess.DEVNULL,
                                   stdout=log, stderr=log, start_new_session=True)
    observed = identity(process.pid)
    need(observed and observed['group'] == process.pid)
    # Resolve bun's actual exec argv from the owned process; this is provenance, never environment.
    write(root + '/owner.json', {'run': b['run'], 'pid': process.pid, 'start': observed['start'],
                                'argv': [x.decode() for x in observed['argv']], 'bindingSha256': sha(read(root + '/binding.json')),
                                'tupleSha256': sha(json.dumps({k: env[k] for k in ('HOME', 'PATH', 'TMPDIR')}, sort_keys=True, separators=(',', ':')).encode()),
                                'startedAt': time.time(), 'bootId': open('/proc/sys/kernel/random/boot_id').read().strip()})
    return {'state': 'started', 'run': b['run'], 'owner': json.loads(read(root + '/owner.json')), 'automaticRetry': False}


def collect(root, b):
    status = monitor_status(root, b)
    if not os.path.exists(root): return dict(status, state='not-created-no-relaunch')
    if not os.path.exists(root + '/owner.json'): return dict(status, state='uncertain-prepare-collect-only', error='UNCERTAIN_PREPARE_COLLECT_ONLY')
    _record, alive = owner(root, b)
    identities = recovery_records(root, b)
    if alive: return dict(status, state='working', owner=_record, identities=identities)
    if not os.path.exists(root + '/evidence/export.json'): return dict(status, state='ended-without-certified-export', error='UNCERTIFIED_EXIT', owner=_record, identities=identities)
    export = json.loads(read(root + '/evidence/export.json'))
    need(export['run'] == b['run'] and export['producer'] == 'REAL_RUNNER')
    files = export['files']
    for rel, digest in files.items():
        need(not rel.startswith('/') and not any(p in ('', '.', '..') for p in rel.split('/')))
        need(sha(read(root + '/evidence/' + rel, 1 << 30)) == digest)
    sys.stdout.buffer.write((json.dumps(dict(status, state='export-ready', owner=_record, identities=identities)) + '\n').encode()); sys.stdout.buffer.flush()
    with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as archive:
        for rel in sorted(list(files) + ['export.json']):
            raw = read(root + '/evidence/' + rel, 1 << 30)
            info = tarfile.TarInfo(rel); info.size = len(raw); info.mode = 0o600
            archive.addfile(info, io.BytesIO(raw))
    return None


def monitor_status(root, b):
    import datetime
    phase, error = 'not-started', None
    for name, signal_file in (('dependencies', 'dependencies.log'), ('live-dependencies', 'live-dependencies.log'),
         ('typecheck', 'typecheck.intent.json'), ('mock-guard', 'mock-guard.intent.json'), ('unit', 'unit.intent.json'),
         ('ci-full', 'ci-full.intent.json'), ('ci-codex-bot', 'ci-codex-bot.intent.json'), ('heavy', 'heavy.intent.json'), ('live-pair', 'live-child.log')):
        if os.path.exists(root + '/evidence/' + signal_file): phase = name
    if os.path.exists(root + '/evidence/run.exit.json'):
        ended = json.loads(read(root + '/evidence/run.exit.json'))
        if ended.get('passed') is True: phase = 'complete'
        else: error = 'STOP_REQUIRES_MI_RECOVERY'
    return {'run': b['run'], 'observedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'phase': phase, 'error': error}


def stop(root, b):
    record, alive = owner(root, b)
    # Stop the wrapper's admission of further phases first. Its signal handler
    # joins the owned active child while this supported recovery retires CI and
    # recorded containers independently.
    if alive: os.killpg(record['pid'], signal.SIGTERM)
    # Reuse ci-verdict's owned stop/grace, then stop only the recorded containers.
    # This remains available when the wrapper has died; no wrapper signal can
    # establish child/container retirement by itself.
    recovery = recover(root, b, 'stop')
    end = time.monotonic() + 30
    while time.monotonic() < end:
        _r, alive = owner(root, b)
        if not alive: return {'state': 'runner-ended-review-owned-cleanup', 'run': b['run'], 'recovery': recovery}
        time.sleep(1)
    # Recheck exact process start, argv and group before this final owned signal.
    _r, alive = owner(root, b)
    if alive: os.killpg(record['pid'], signal.SIGKILL)
    return {'state': 'owned-stop-sent-cleanup-unestablished', 'run': b['run'], 'recovery': recovery}


def recovery_records(root, b):
    rows = []
    for directory in (root + '/evidence', root + '/evidence/live'):
        if not os.path.isdir(directory): continue
        for name in sorted(os.listdir(directory)):
            if re.fullmatch(r'recovery-[a-z0-9-]+\.json|release-pair-owner(?:-started|-probe)?\.json', name):
                row = json.loads(read(directory + '/' + name))
                need(row.get('run') == b['run'])
                rows.append({'file': os.path.relpath(directory + '/' + name, root), 'identity': row})
    return rows


def recover(root, b, verb):
    # Same HOME/PATH/TMPDIR tuple that passed qualification. No selector/OTEL override.
    need(all(n not in os.environ for n in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG',
         'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT')))
    env = {'HOME': os.environ['HOME'], 'PATH': os.environ['PATH'], 'TMPDIR': root + '/tmp'}
    need(sha(json.dumps(env, sort_keys=True, separators=(',', ':')).encode()) == json.loads(read(root + '/owner.json'))['tupleSha256'])
    import importlib.util
    module_path = root + '/tree/tests/release-acceptance/test2/release-endpoint.py'
    need(sha(read(module_path)) == json.loads(read(root + '/source-map.json'))['tests/release-acceptance/test2/release-endpoint.py']['sha256'])
    spec = importlib.util.spec_from_file_location('r116_recovery_endpoint', module_path)
    endpoint = importlib.util.module_from_spec(spec); spec.loader.exec_module(endpoint)
    executable = endpoint.guard_bun(root, json.loads(read(root + '/runtime.json')), env['PATH'])
    argv = [executable, '--no-env-file', root + '/tree/tests/release-acceptance/test2/release-recovery.ts', verb, root + '/binding.json']
    p = subprocess.run(argv, cwd=root + '/tree', env=env, capture_output=True, timeout=300)
    need(p.returncode == 0 and len(p.stdout) <= 1 << 20)
    result = json.loads(p.stdout); need(result['run'] == b['run'])
    return result


def main():
    need(len(sys.argv) == 3 and sys.argv[1] in ('start', 'collect', 'stop'))
    verb, root = sys.argv[1:]
    header = json.loads(sys.stdin.buffer.readline(1 << 20)); b = header['binding']
    admit(b, verb)
    need(socket.gethostname().split('.')[0] == 'gmahoney-test2' and root == ROOT + '/' + b['run'] and os.getuid() != 0)
    answer = start(root, b, header) if verb == 'start' else collect(root, b) if verb == 'collect' else stop(root, b)
    if answer is not None: print(json.dumps(answer, sort_keys=True))


if __name__ == '__main__':
    try: main()
    except Exception:
        # No exception string can carry a credential, response body, environment or raw diagnostic.
        print('{"state":"refused-collect-only"}'); sys.exit(3)
