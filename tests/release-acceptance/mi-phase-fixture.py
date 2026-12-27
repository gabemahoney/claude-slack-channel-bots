#!/usr/bin/python3
"""Inert fixture harness for mi-phase.py (test-only; never an MI route).

Usage: mi-phase-fixture.py DRIVER WORK SCENARIO

Loads the real driver without running its __main__, rebinds only its location constants (WT, MAIN, B,
RECORDS, FETCH, FORMATION, PATCH, the guide User-OK path and the reviewed README/patch digests) to throwaway
Git repos under WORK: a bare ``origin.git``, a ``main`` checkout and a ``wt`` worktree on b.ptr. Real
/usr/bin/git performs every commit, fast-forward, push (to the local bare repo only) and tag; npm and bun are
FAKE children that print a chosen answer and exit with a chosen status. Earlier phases a scenario does not exercise are seeded as passing
records marked FIXTURE. The fixture base pins agent-director in package.json and bun.lock and the b.ptr worktree holds
an ignored installed client manifest at that version; no install or client runs. Prints one JSON document of observed
facts for the calling test to compare.
"""
import contextlib
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys


def successor_owner(driver, work, scenario, seed=None):
    """Own only the new successor invocation, including its inherited-group descendants.

    This dedicated supervisor is a Linux subreaper, not the Bun process. Keep the group leader
    waitable (WNOWAIT) until the last signal, reserving its pid/pgid against reuse. The only child
    inventory is our own kernel child list; no host process scan or signal after the leader's join.
    """
    import ctypes
    import selectors
    import signal
    import time

    WORK_SECONDS, TERM_GRACE_SECONDS, KILL_DRAIN_SECONDS = 3.0, 0.15, 0.7
    OUTPUT_LIMIT = 64 * 1024 * 1024
    started = time.monotonic()
    owner = {'pid': None, 'pgid': None, 'signals': [], 'events': [], 'reaped': [],
             'failure': None, 'error_type': None, 'error_errno': None, 'complete': False}
    output = {'stdout': bytearray(), 'stderr': bytearray()}
    child, selector = None, selectors.DefaultSelector()
    live_descendants = False

    def fail(code):
        if owner['failure'] is None:
            owner['failure'] = code

    def children():
        # Only this isolated supervisor's direct/adopted children. The fixture never creates a session.
        # The proc mount can use an ancestor PID namespace; its thread-self link resolves correctly
        # there, whereas interpolating Python's namespace-local getpid() into task/<pid> does not.
        with open('/proc/thread-self/children') as handle:
            proc_pids = handle.read().split()
        local_pids = []
        for pid in proc_pids:
            try:
                with open('/proc/' + pid + '/status') as handle:
                    # This fixture creates no nested PID namespaces. Translate only our own children
                    # from the proc mount's namespace to waitid/getpgid's current namespace.
                    fields = next(line.split()[1:] for line in handle if line.startswith('NSpid:'))
                local_pids.append(int(fields[-1]))
            except FileNotFoundError:
                continue  # An ordinary fixture parent has already reaped this child.
        return local_pids

    def quiet():
        nonlocal live_descendants
        live = False
        reaped = False
        live_descendants = False
        for pid in children():
            try:
                if os.getpgid(pid) != child.pid:
                    raise RuntimeError('OWNER_CHILD_LEFT_GROUP')
                status = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
            except (ChildProcessError, ProcessLookupError):
                continue  # A fixture parent reaped its own child during the read.
            if status is None:
                live = True
                live_descendants |= pid != child.pid
            elif pid == child.pid:
                if 'child-exit-observed' not in owner['events']:
                    owner['events'].append('child-exit-observed')
            else:
                waited, status = os.waitpid(pid, os.WNOHANG)
                if waited:
                    owner['reaped'].append([waited, os.waitstatus_to_exitcode(status)])
                    reaped = True
        # Refresh after a reap before declaring quiescence, including any newly adopted children.
        return not live and not reaped and not selector.get_map()

    def pump(timeout):
        for key, _mask in selector.select(timeout):
            ending = '-eof'
            try:
                raw = os.read(key.fd, 65536)
            except BlockingIOError:
                continue
            except OSError:
                fail('OWNER_OUTPUT_READ')
                raw = b''
                ending = '-read-error'
            if not raw:
                selector.unregister(key.fileobj)
                key.fileobj.close()
                owner['events'].append(key.data + ending)
                continue
            room = OUTPUT_LIMIT - sum(map(len, output.values()))
            output[key.data].extend(raw[:max(0, room)])
            if len(raw) > room:
                fail('OWNER_OUTPUT_LIMIT')  # Continue draining/discarding through shutdown.

    def until(deadline):
        while not quiet():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            pump(min(0.01, remaining))
        return True

    def send(sig):
        # No poll()/wait() has reaped the direct child, even if it already exited.
        try:
            os.killpg(child.pid, sig)
            owner['signals'].append(signal.Signals(sig).name)
        except ProcessLookupError:
            owner['events'].append('group-already-gone')
        except OSError:
            fail('OWNER_SIGNAL_FAILED')

    def interrupted(_signum, _frame):
        raise InterruptedError('OWNER_INTERRUPTED')

    try:
        # Fail before spawning if descendant adoption cannot be established; never assume orphan reaping.
        if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
            raise RuntimeError('OWNER_SUBREAPER_UNAVAILABLE')
        for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(sig, interrupted)
        if scenario.startswith('owner-control-'):
            argv = [sys.executable, '-I', '-S', '-B', __file__, '--successor-lifecycle', work,
                    scenario[len('owner-control-'):]]
        else:
            if not scenario.startswith('successor-'):
                raise ValueError('OWNER_SCENARIO')
            argv = [sys.executable, '-I', '-S', '-B', __file__, driver, work, scenario]
            if seed:
                argv.append(seed)
        child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, start_new_session=True, close_fds=True)
        owner.update(pid=child.pid, pgid=child.pid)
        owner['events'].append('spawned-session')
        for name in output:
            stream = getattr(child, name)
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_READ, name)
        while not quiet():
            if owner['failure'] is not None:
                break
            if 'child-exit-observed' in owner['events'] and live_descendants:
                fail('OWNER_DESCENDANTS_AFTER_EXIT')
                break
            remaining = started + WORK_SECONDS - time.monotonic()
            if remaining <= 0:
                fail('OWNER_DEADLINE')
                break
            pump(min(0.01, remaining))
    except BaseException as error:
        owner.update(error_type=type(error).__name__, error_errno=getattr(error, 'errno', None))
        fail('OWNER_INTERRUPTED' if isinstance(error, (InterruptedError, KeyboardInterrupt)) else 'OWNER_ERROR')
    finally:
        # A repeated external TERM must not interrupt this invocation's settlement.
        for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(sig, signal.SIG_IGN)
        if child is not None:
            settled = False
            try:
                settled = quiet()
            except BaseException:
                fail('OWNER_CHILD_STATE')
            if not settled:
                send(signal.SIGTERM)
                try:
                    settled = until(time.monotonic() + TERM_GRACE_SECONDS)
                except BaseException:
                    fail('OWNER_GRACE_ERROR')
                if not settled:
                    send(signal.SIGKILL)
            # All possible signals precede this join. Adopted children remain ours after leader exit.
            deadline = time.monotonic() + KILL_DRAIN_SECONDS
            try:
                code = child.wait(timeout=max(0, deadline - time.monotonic()))
                owner['reaped'].append([child.pid, code])
                if 'child-exit-observed' not in owner['events']:
                    owner['events'].append('child-exit-observed')
                owner['events'].append('child-joined')
                while True:
                    try:
                        pid, status = os.waitpid(-child.pid, os.WNOHANG)
                    except ChildProcessError:
                        pid = 0
                    if pid:
                        owner['reaped'].append([pid, os.waitstatus_to_exitcode(status)])
                        continue
                    if not children() and not selector.get_map():
                        owner['events'].append('children-and-output-settled')
                        owner['complete'] = True
                        break
                    if time.monotonic() >= deadline:
                        break
                    pump(min(0.01, max(0, deadline - time.monotonic())))
            except BaseException:
                fail('OWNER_JOIN_DRAIN_ERROR')
        else:
            owner['complete'] = not children()
        selector.close()
        for name in output:
            if child is not None:
                getattr(child, name).close()
        if not owner['complete']:
            fail('OWNER_SETTLEMENT_INCOMPLETE')
    code = child.returncode if child is not None else None
    return {'owner': owner, 'run': {'code': code if code is None or code >= 0 else None,
            'signal': signal.Signals(-code).name if code is not None and code < 0 else None,
            **{name: raw.decode('utf-8', 'replace') for name, raw in output.items()}}}


def successor_lifecycle_control(work, mode):
    """Inert real processes: ACK only after handlers are ready, then wait for the owner's signal."""
    import signal
    ready = {'parent': os.getpid(), 'pgid': os.getpgrp()}
    if mode == 'normal':
        with open(work + '/owner-ready.json', 'w') as handle:
            json.dump(ready, handle)
        print('NORMAL-STDOUT', flush=True)
        print('NORMAL-STDERR', file=sys.stderr, flush=True)
        return
    read_fd, write_fd = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(read_fd)

        def finish(_sig, _frame):
            print('DESCENDANT-TERM-TAIL', flush=True)
            print('DESCENDANT-STDERR-TAIL', file=sys.stderr, flush=True)
            os._exit(0)

        signal.signal(signal.SIGTERM, finish if mode == 'term' else signal.SIG_IGN)
        print('DESCENDANT-ACK', flush=True)
        os.write(write_fd, b'READY')
        os.close(write_fd)
        while True:
            signal.pause()
    os.close(write_fd)
    signal.signal(signal.SIGTERM, (lambda _sig, _frame: None) if mode == 'term' else signal.SIG_IGN)
    with os.fdopen(read_fd, 'rb') as handle:
        if handle.read() != b'READY':
            raise RuntimeError('CONTROL_NO_ACK')
    ready['descendant'] = pid
    with open(work + '/owner-ready.json', 'w') as handle:
        json.dump(ready, handle)
    print('PARENT-ACK', flush=True)
    if mode == 'parent-error':
        os._exit(23)
    # This is the stalled parent. A graceful TERM ends the child and completes this actual wait.
    waited, status = os.waitpid(pid, 0)
    print('PARENT-JOINED:%d:%d' % (waited, os.waitstatus_to_exitcode(status)), flush=True)


if sys.argv[1] == '--successor-owner':
    print(json.dumps(successor_owner(*sys.argv[2:]), sort_keys=True))
    raise SystemExit(0)
if sys.argv[1] == '--successor-lifecycle':
    successor_lifecycle_control(*sys.argv[2:])
    raise SystemExit(0)

DRIVER, WORK, SCENARIO = sys.argv[1:4]
SUCCESSOR_SEED = sys.argv[4] if len(sys.argv) == 5 else None
GIT = '/usr/bin/git'
TRAILER = 'Co-authored-by: Codex <noreply@openai.com>'
ORIGIN, MAIN, WT, B = (os.path.join(WORK, n) for n in ('origin.git', 'main', 'wt', 'B'))
README_NEW = b'fixture README reviewed bytes\n'
GUIDE_OLD = b'line one\nline two\nline three\n'
PATCH = b'--- a/docs/testing-guide.md\n+++ b/docs/testing-guide.md\n@@ -1,3 +1,3 @@\n line one\n-line two\n+line two changed\n line three\n'
KIT = {'tests/release-acceptance/a.py': (b'print(1)\n', 0o644), 'tests/release-acceptance/run.sh': (b'#!/bin/sh\n', 0o755),
       'tests/test2-acceptance.test.ts': (b'// a\n', 0o644), 'tests/test2-generate-bindings.test.ts': (b'// g\n', 0o644),
       'tests/test2-bootstrap.test.ts': (b'// b\n', 0o644), 'tests/release-acceptance/test2/README.md': (b'# test2\n', 0o644)}
AD_PIN = '0.9.0'
AD_INSTALLED = 'node_modules/agent-director/package.json'
HELPER = 'scripts/sched-lanes/collab1-part.ts'
HELPER_OLD = b'// helper before\n'
HELPER_NEW = b'// helper with supplied suffix seam\n'
SCHED_TEST = 'tests/sched-lanes.test.ts'
SCHED_TEST_OLD = b'// sched-lanes tests before\n'
SCHED_TEST_NEW = b'// sched-lanes tests with supplied suffix controls\n'
OTHER_TEST = 'tests/other.test.ts'
PRE_BOOT = ['pre-' + v for v in ('render', 'prepare', 'check-prepared', 'submit', 'wait', 'status', 'results', 'retain',
                                  'validate')]


def sh(*argv, ok=True):
    done = subprocess.run(list(argv), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    if ok and done.returncode != 0:
        raise SystemExit('FIXTURE_COMMAND_FAILED %s %s' % (argv[:4], done.stderr.decode('utf-8', 'replace')[:300]))
    return done.stdout.decode('utf-8', 'replace').strip()


def g(repo, *args, ok=True):
    return sh(GIT, '-C', repo, *args, ok=ok)


def package_json(version, ad=AD_PIN):
    deps = '' if ad is None else ',\n  "dependencies": {\n    "agent-director": "%s"\n  }' % ad
    return ('{\n  "name": "fixture",\n  "version": "%s"%s\n}\n' % (version, deps)).encode()


def bun_lock(workspace=AD_PIN, resolved=AD_PIN):
    """A bun.lock in bun's text format (JSON with trailing commas) pinning agent-director."""
    lines = ['{', '  "lockfileVersion": 1,', '  "workspaces": {', '    "": {', '      "name": "fixture",',
             '      "dependencies": {']
    if workspace is not None:
        lines.append('        "agent-director": "%s",' % workspace)
    lines += ['      },', '    },', '  },', '  "packages": {']
    if resolved is not None:
        lines.append('    "agent-director": ["agent-director@%s", "", {}, "sha512-fixture"],' % resolved)
    lines += ['  }', '}', '']
    return '\n'.join(lines).encode()


def installed(version=AD_PIN, name='agent-director'):
    put(WT + '/' + AD_INSTALLED, json.dumps({'name': name, 'version': version}).encode())


def put(path, raw, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as handle:
        handle.write(raw)
    os.chmod(path, mode)


def fixture_commit(repo, message):
    g(repo, 'add', '-A')
    g(repo, 'commit', '-q', '-m', message + '\n\n' + TRAILER)
    return g(repo, 'rev-parse', 'HEAD')


def setup():
    os.makedirs(B)
    g(WORK, 'init', '-q', '--bare', '-b', 'main', ORIGIN)
    g(WORK, 'init', '-q', '-b', 'main', MAIN)
    for key, value in (('user.name', 'Fixture'), ('user.email', 'test@example.invalid'), ('commit.gpgsign', 'false'),
                       ('tag.gpgsign', 'false')):
        g(MAIN, 'config', key, value)
    put(MAIN + '/README.md', b'old README\n')
    put(MAIN + '/package.json', package_json('0.20.0'))
    put(MAIN + '/CHANGELOG.md', b'## Unreleased\n\n- note\n')
    put(MAIN + '/bun.lock', bun_lock())
    put(MAIN + '/.gitignore', b'node_modules/\n')
    put(MAIN + '/docs/testing-guide.md', GUIDE_OLD)
    put(MAIN + '/' + HELPER, HELPER_OLD)
    put(MAIN + '/' + SCHED_TEST, SCHED_TEST_OLD)
    put(MAIN + '/' + OTHER_TEST, b'// other tracked test\n')
    base = fixture_commit(MAIN, 'Fixture base')
    g(MAIN, 'remote', 'add', 'origin', ORIGIN)
    g(MAIN, 'push', '-q', 'origin', 'refs/heads/main:refs/heads/main')
    g(MAIN, 'worktree', 'add', '-q', '-b', 'b.ptr', WT, base)
    put(WT + '/README.md', README_NEW)
    put(WT + '/' + HELPER, HELPER_NEW)
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW)
    for path, (raw, mode) in KIT.items():
        put(os.path.join(WT, path), raw, mode)
    installed()
    put(B + '/guide.patch', PATCH)
    put(B + '/user-ok.json', json.dumps({'user_ok': {'patch_sha256': sha(PATCH), 'reference': 'fixture-user-ok-1'}}).encode())
    return base


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


scope = {'__name__': 'mi_phase_fixture', '__file__': DRIVER}
exec(compile(open(DRIVER, 'rb').read(), DRIVER, 'exec'), scope)


def copy_successor_seed():
    """Every case owns its Git metadata, records and mutations; the successful seed is read-only input.

    Git's linked-worktree pointers and local origin URL are the only absolute paths to relocate. Historical
    records stay opaque, byte-identical evidence, including the paths recorded by the original real dispatch.
    """
    shutil.copytree(SUCCESSOR_SEED, WORK, dirs_exist_ok=True)
    for path in (WT + '/.git', MAIN + '/.git/worktrees/wt/gitdir', MAIN + '/.git/config'):
        raw = open(path, 'rb').read()
        with open(path, 'wb') as handle:
            handle.write(raw.replace(SUCCESSOR_SEED.encode(), WORK.encode()))
    return json.load(open(B + '/successor-seed.json'))['base']


BASE = copy_successor_seed() if SUCCESSOR_SEED else setup()
FAKE_NPM = B + '/fake-npm'
scope.update(WT=WT, MAIN=MAIN, B=B, RA=os.path.dirname(os.path.realpath(DRIVER)), RECORDS=B + '/R-phases',
             FETCH=[GIT, '-C', WT, 'fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main'],
             FORMATION=B + '/R-formation-receipt.json', PATCH=B + '/guide.patch', README_SHA256=sha(README_NEW),
             PATCH_SHA256=sha(PATCH), HELPER_SHA256=sha(HELPER_NEW), SCHED_TEST_SHA256=sha(SCHED_TEST_NEW), DECISIONS=dict(scope['DECISIONS'], user_ok_guide=B + '/user-ok.json'),
             tool=lambda name: B + '/fake-' + name)
scope['SUCCESSOR_PATCH'] = B + '/R-successor-guide.patch'
scope['DECISIONS']['successor'] = B + '/R-successor-decision.json'
for folder in scope['HANDOFFS']:
    put(B + '/' + folder + '/inventory.json', b'{"seeded":"FIXTURE_IMMUTABLE"}\n')
put(scope['SUCCESSOR_PATCH'], b'--- a/docs/testing-guide.md\n+++ b/docs/testing-guide.md\n@@ -1,3 +1,3 @@\n line one\n-line two changed\n+line two successor fact\n line three\n')
scope['MESSAGES'] = scope['RA'] + '/commit-messages/'
# GUARD is derived when the real driver is loaded. Rebind its argv too, so
# this fixture always executes the committed copy beside DRIVER, never dev2.
scope['GUARD'] = [scope['PY'], '-I', '-S', '-B', scope['RA'] + '/shipped-bytes.py']
AD_LINE = b"SR-2.5 (preflight): host agent-director 0.9.0 at /fixture/agent-director meets the agent-director client's minimum 0.9.0.\n"


def answer(name, raw, code, err=b''):
    """A FAKE child for tool(name): prints the chosen stdout and stderr and exits with the chosen status."""
    put(B + '/' + name + '-answer', raw)
    put(B + '/' + name + '-stderr', err)
    put(B + '/fake-' + name, ('#!/usr/bin/python3 -I\nimport sys\nsys.stdout.buffer.write(open(%r, "rb").read())\n'
                              'sys.stderr.buffer.write(open(%r, "rb").read())\nsys.exit(%d)\n'
                              % (B + '/' + name + '-answer', B + '/' + name + '-stderr', code)).encode(), 0o755)


def npm_answer(raw, code):
    answer('npm', raw, code)


def records(path=None):
    path = path or scope['RECORDS']
    return sorted(os.listdir(path)) if os.path.isdir(path) else []


def use_records(tag):
    scope['RECORDS'] = B + '/R-phases-' + tag


def seed(name, derived=None, terminal=None, ok=True, result=True):
    os.makedirs(scope['RECORDS'], exist_ok=True)
    record = name if terminal is None else name + '.1'
    put(os.path.join(scope['RECORDS'], record + '.intent.json'), json.dumps({'phase': name, 'seeded': 'FIXTURE'}).encode())
    if result:
        doc = {'phase': name, 'record': record, 'ok': ok, 'derived': derived or {}, 'seeded': 'FIXTURE'}
        if terminal is not None:
            doc['terminal'] = terminal
        put(os.path.join(scope['RECORDS'], record + '.result.json'), json.dumps(doc).encode())


def seed_before(target, derived):
    """Seed every phase before target that has no record yet, as passing FIXTURE records."""
    for name in scope['ORDER'][:scope['ORDER'].index(target)]:
        if not any(r.split('.')[0] == name for r in records()):
            seed(name, derived.get(name), True if scope['PHASES'][name]['repeat'] else None)


def phase(name):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = scope['main']([name])
    doc = json.loads(out.getvalue().strip().splitlines()[-1])
    return {'exit': code, 'state': doc.get('state'), 'ok': doc.get('ok'), 'code': doc.get('code')}


def result(name):
    with open(os.path.join(scope['RECORDS'], name + '.result.json')) as handle:
        return json.load(handle)


def intent_first(name):
    """The intent exists and was durably written no later than the result."""
    folder = scope['RECORDS']
    intent, done = (os.stat(os.path.join(folder, name + kind)).st_mtime_ns for kind in ('.intent.json', '.result.json'))
    return intent <= done


def head(repo, ref='HEAD'):
    return g(repo, 'rev-parse', '--verify', '--quiet', ref, ok=False)


def successor_document(commit, validate_patch=True):
    return {'kind': 'R_SUCCESSOR_ADOPTION_V1', 'approval_reference': 'fixture-reviewed-successor',
            'guide_approval_reference': 'fixture-user-facts-ok', 'bindings': scope['successor_bindings'](commit, validate_patch=validate_patch)}


def seed_successor():
    """Old scenarios keep testing the original P. This prerequisite is explicitly FIXTURE, not adoption credit."""
    doc = successor_document(result('candidate-p')['derived']['P'], validate_patch=False)
    put(scope['DECISIONS']['successor'], json.dumps(doc).encode())
    made = scope['decision']('successor')
    bindings = doc['bindings']
    seed('successor-adopt', {'P': bindings['successor']['commit'], 'bindings_sha256': sha(scope['json_bytes'](bindings)),
                            'decision': made})
    path = scope['RECORDS'] + '/successor-adopt'
    put(path + '.intent.json', json.dumps({'seeded': 'FIXTURE', 'pre': {'decision': made, 'bindings': bindings}}).encode())
    done = result('successor-adopt')
    done.update(exit=0, state='DERIVED', code=None)
    put(path + '.result.json', json.dumps(done).encode())


ORIGIN_SEEN = {}


def drive(until):
    """Run the real happy route from the start up to (not including) phase ``until``."""
    sel = BASE
    steps = ['fetch-main', 'select-main', 'guide-apply', 'guide-commit', 'ff-bptr', 'readme-commit', 'kit-stage', 'kit-commit',
             'candidate-p', 'npm-unpublished', 'successor-adopt'] + PRE_BOOT + ['main-guard', 'local-main', 'push-main', 'main-verify', 'npm-auth',
                                                             'npm-registry', 'bun-whoami', 'host-ad', 'release-version',
                                                             'release-changelog', 'release-stage', 'release-commit', 'release-tag']
    seen = {}
    for name in steps:
        if name == until:
            break
        if name == 'select-main':
            seed(name, {'SEL': sel})
            # The historical population includes the child's two output files, even when seeded here.
            put(scope['RECORDS'] + '/select-main.stdout', b'')
            put(scope['RECORDS'] + '/select-main.stderr', b'')
            continue
        if name == 'successor-adopt':
            seed_successor()
            continue
        if name in PRE_BOOT:
            seed(name, None, True if name == 'pre-wait' else None)
            continue
        if name in ('release-version', 'release-changelog'):
            if name == 'release-version':
                put(WT + '/package.json', package_json('0.20.1'))
                put(WT + '/CHANGELOG.md', b'## Unreleased\n\n---\n\n## 0.20.1 (2030-01-01)\n\n- note\n')
            seed(name)
            continue
        if name == 'npm-unpublished':
            npm_answer(b'["0.19.0","0.20.0"]\n', 0)
        if name == 'npm-auth':
            npm_answer(b'fixture-maintainer\n', 0)
        if name == 'npm-registry':
            npm_answer(b'https://registry.npmjs.org/\n', 0)
        if name == 'bun-whoami':
            answer('bun', b'fixture-maintainer\n', 0)
        if name == 'host-ad':
            answer('bun', AD_LINE, 0, b'SR-2.5 (preflight) NOTE fixture\n')
        seen[name] = phase(name)
        ORIGIN_SEEN[name] = [head(ORIGIN, 'refs/heads/main'), head(MAIN, 'refs/heads/main')]
    return seen


def happy():
    seen = drive(None)
    real = [n for n in seen]
    p = result('candidate-p')['derived']['P']
    guide = result('guide-commit')['derived']['G']
    readme = result('readme-commit')['derived']['readme_commit']
    release = result('release-tag')['derived']['R']
    role = {BASE: 'SEL', guide: 'G', p: 'P'}
    gates = ('main-verify', 'npm-auth', 'npm-registry', 'bun-whoami', 'host-ad')
    gate_pre = [json.load(open(os.path.join(scope['RECORDS'], n + '.intent.json')))['pre'] for n in gates[1:]]
    return {'phases': {n: [seen[n]['exit'], seen[n]['ok']] for n in real},
            'chain': [head(WT, p + '^') == readme, head(WT, readme + '^') == guide, head(WT, guide + '^') == BASE,
                      g(WT, 'rev-list', '--count', '--merges', BASE + '..' + p)],
            'guide_delta': g(WT, 'diff', '--name-status', BASE, guide),
            'refs_after': {n: [role.get(c, 'OTHER') for c in ORIGIN_SEEN[n]] for n in real},
            'gates': [n for n in real if n in gates] == list(gates) and all(pre['P'] == pre['origin_main'] == p for pre in gate_pre),
            'intent_first': all(intent_first(n) for n in real),
            'kit_frozen': len(json.load(open(os.path.join(scope['RECORDS'], 'kit-stage.intent.json')))['pre']['expected_kit']),
            'kit_modes': sorted(e[0] for e in json.load(open(os.path.join(scope['RECORDS'], 'kit-stage.intent.json')))['pre']['expected_kit']),
            'tracked_frozen': [t[4] for t in json.load(open(os.path.join(scope['RECORDS'], 'kit-stage.intent.json')))['pre']['expected_tracked']],
            'helper_in_kit_commit': g(WT, 'diff', '--name-status', p + '^', p, '--', 'scripts'),
            'helper_not_in_readme_commit': g(WT, 'diff', '--name-status', p + '^^', p + '^', '--', 'scripts') == '',
            'sched_test_in_kit_commit': g(WT, 'diff', '--name-status', p + '^', p, '--', SCHED_TEST),
            'sched_test_not_in_readme_commit': g(WT, 'diff', '--name-status', p + '^^', p + '^', '--', SCHED_TEST) == '',
            'guide_frozen': sorted(json.load(open(os.path.join(scope['RECORDS'], 'guide-apply.intent.json')))['pre']['guide']),
            'p_parent_count': g(WT, 'rev-list', '--count', BASE + '..' + p),
            'local_main_is_p': head(MAIN) == p, 'origin_main_is_p': g(ORIGIN, 'rev-parse', 'refs/heads/main') == p,
            'release_parent_is_p': head(WT, release + '^') == p, 'tag_kind': g(WT, 'cat-file', '-t', 'refs/tags/v0.20.1'),
            'tag_commit_is_release': head(WT, 'refs/tags/v0.20.1^{commit}') == release,
            'origin_has_no_tag': g(ORIGIN, 'tag', '--list') == '', 'npm': result('npm-unpublished')['derived'],
            'messages_trailer': all(g(WT, 'log', '-1', '--format=%B', c).endswith(TRAILER)
                                    for c in (p, p + '^', p + '^^', release))}


def npm_pure():
    check = scope['npm_versions_absent']
    cases = {'absent': (0, b'["0.19.0","0.20.0"]\n'), 'present': (0, b'["0.20.0","0.20.1"]\n'), 'singleton': (0, b'"0.1.0"\n'),
             'singleton_present': (0, b'"0.20.1"\n'), 'malformed': (0, b'["0.20.0"'), 'nonstring': (0, b'["0.20.0",20]\n'),
             'not_version': (0, b'["latest"]\n'), 'empty': (0, b'[]\n'), 'object': (0, b'{"error":{"code":"E404"}}\n'),
             'nonzero': (1, b'["0.19.0"]\n'), 'e404': (1, b'{"error":{"code":"E404"}}\n'),
             'oversize': (0, b'["0.19.0"' + b',"0.19.0"' * 120000 + b']\n'), 'not_utf8': (0, b'["0.19.0\xff"]\n')}
    return {name: [r[0], r[1]] for name, r in ((n, check(*c)) for n, c in cases.items())}


def npm_dispatch():
    out = {}
    for tag, raw, code in (('absent', b'["0.19.0","0.20.0"]\n', 0), ('present', b'["0.20.0","0.20.1"]\n', 0),
                           ('nonzero', b'', 7), ('malformed', b'not json\n', 0)):
        use_records(tag)
        seed_before('npm-unpublished', {'candidate-p': {'P': 'a' * 40}, 'select-main': {'SEL': BASE}})
        npm_answer(raw, code)
        seen = phase('npm-unpublished')
        doc = result('npm-unpublished')
        intent = json.load(open(os.path.join(scope['RECORDS'], 'npm-unpublished.intent.json')))
        out[tag] = {'main_exit': seen['exit'], 'ok': doc['ok'], 'exit': doc['exit'], 'code': doc['code'],
                    'argv_tail': intent['argv'][1:], 'intent_first': intent_first('npm-unpublished')}
    return out


def no_replay():
    first = phase('fetch-main')
    before = records()
    again = phase('fetch-main')
    try:
        scope['write_new'](os.path.join(scope['RECORDS'], 'fetch-main.result.json'), b'{}')
        excl = 'OVERWROTE'
    except FileExistsError:
        excl = 'EXISTS_REFUSED'
    use_records('launch')
    scope['FETCH'] = ['/nonexistent/git-fixture', 'fetch']
    launch = phase('fetch-main')
    doc = result('fetch-main')
    return {'first': first, 'again': again, 'unchanged': records(scope['RECORDS'].replace('-launch', '')) == before,
            'o_excl': excl, 'launch': launch, 'launch_state': doc['state'], 'launch_intent_kept': 'fetch-main.intent.json' in records(),
            'then': phase('select-main')}


def prior_states():
    out = {}
    for tag, kind in (('failed', 'failed'), ('uncertain', 'uncertain'), ('missing', 'missing')):
        use_records(tag)
        os.makedirs(scope['RECORDS'])
        if kind == 'failed':
            seed('fetch-main', ok=False)
        if kind == 'uncertain':
            seed('fetch-main', result=False)
        before = records()
        out[tag] = dict(phase('select-main'), unchanged=records() == before)
    use_records('uncertain')
    out['uncertain_same_phase'] = phase('fetch-main')
    return out


def repeats():
    out = {}
    for tag in ('bound', 'complete', 'gap'):
        use_records(tag)
        seed_before('pre-wait', {'candidate-p': {'P': 'a' * 40}})
        folder = scope['RECORDS']
        for name in [r for r in records() if r.startswith('pre-wait.')]:
            os.unlink(os.path.join(folder, name))
        numbers = {'bound': range(1, scope['WAIT_MAX'] + 1), 'complete': [1], 'gap': [1, 3]}[tag]
        for n in numbers:
            for kind in ('intent', 'result'):
                doc = {'phase': 'pre-wait', 'record': 'pre-wait.%d' % n, 'ok': True, 'derived': {},
                       'terminal': tag == 'complete'}
                put(os.path.join(folder, 'pre-wait.%d.%s.json' % (n, kind)), json.dumps(doc).encode())
        before = records()
        out[tag] = dict(phase('pre-wait'), unchanged=records() == before)
    return out


def held_stop():
    drive('guide-apply')
    os.rename(B + '/user-ok.json', B + '/user-ok.moved')
    before = records()
    held = dict(phase('guide-apply'), unchanged=records() == before)
    os.rename(B + '/user-ok.moved', B + '/user-ok.json')
    put(B + '/guide.patch', PATCH + b' extra\n')
    stop = phase('guide-apply')
    doc = result('guide-apply')
    return {'held': held, 'stop': stop, 'stop_record': [doc['state'], doc['ok'], doc['code']],
            'stop_has_intent': 'guide-apply.intent.json' in records(), 'later': phase('guide-commit')}


def main_race():
    drive('main-guard')
    put(MAIN + '/stray.txt', b'stray\n')
    main_dirty = phase('main-guard')
    forget('main-guard')
    os.unlink(MAIN + '/stray.txt')
    other = os.path.join(WORK, 'other')
    g(WORK, 'clone', '-q', ORIGIN, other)
    g(other, 'config', 'user.name', 'Fixture')
    g(other, 'config', 'user.email', 'test@example.invalid')
    put(other + '/race.txt', b'race\n')
    moved = fixture_commit(other, 'Fixture race')
    g(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    guard = phase('main-guard')
    return {'guard_main_dirty': main_dirty, 'guard': guard, 'origin_moved': g(ORIGIN, 'rev-parse', 'refs/heads/main') == moved}


def push_race():
    drive('push-main')
    other = os.path.join(WORK, 'other')
    g(WORK, 'clone', '-q', ORIGIN, other)
    g(other, 'config', 'user.name', 'Fixture')
    g(other, 'config', 'user.email', 'test@example.invalid')
    put(other + '/race.txt', b'race\n')
    moved = fixture_commit(other, 'Fixture race')
    g(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    push = phase('push-main')
    doc = result('push-main')
    return {'push': push, 'record': [doc['exit'], doc['ok'], doc['state']],
            'origin_kept_race': g(ORIGIN, 'rev-parse', 'refs/heads/main') == moved, 'later': phase('main-verify')}


def local_main():
    out = {}
    drive('local-main')
    put(MAIN + '/stray.txt', b'stray\n')
    out['dirty'] = phase('local-main')
    out['dirty_record'] = result('local-main')['state']
    os.unlink(MAIN + '/stray.txt')
    os.unlink(os.path.join(scope['RECORDS'], 'local-main.result.json'))
    put(MAIN + '/extra.txt', b'extra\n')
    fixture_commit(MAIN, 'Fixture local extra')
    out['moved'] = phase('local-main')
    out['main_not_moved_to_p'] = head(MAIN) != result('candidate-p')['derived']['P']
    return out


def forget(name):
    """Fixture only: drop every record of one phase so the next case of the same scenario can run it."""
    for record in records():
        if record.split('.')[0] == name:
            os.unlink(os.path.join(scope['RECORDS'], record))


def origin_ref(commit):
    g(WT, 'update-ref', 'refs/remotes/origin/main', commit)


def guide_route():
    """The guide is applied and committed on the clean main checkout at SEL before b.ptr moves; G is never pushed
    alone, and a changed main, G or origin refuses before each effect."""
    out = {}
    drive('guide-apply')
    other = fixture_commit_detached()
    put(MAIN + '/stray.txt', b'stray\n')
    out['apply_main_dirty'] = phase('guide-apply')
    forget('guide-apply')
    os.unlink(MAIN + '/stray.txt')
    origin_ref(other)
    out['apply_origin_moved'] = phase('guide-apply')
    forget('guide-apply')
    origin_ref(BASE)
    out['apply'] = phase('guide-apply')
    out['apply_wt_untouched'] = [head(WT, 'refs/heads/b.ptr') == BASE,
                                 g(MAIN, 'status', '--porcelain=v1') == 'M  docs/testing-guide.md']
    origin_ref(other)
    out['commit_origin_moved'] = phase('guide-commit')
    forget('guide-commit')
    origin_ref(BASE)
    out['commit'] = phase('guide-commit')
    guide = result('guide-commit')['derived']['G']
    out['g_shape'] = [head(MAIN, guide + '^') == BASE, g(MAIN, 'rev-list', '--count', BASE + '..' + guide),
                      g(MAIN, 'diff', '--name-status', BASE, guide), head(ORIGIN, 'refs/heads/main') == BASE,
                      head(WT, 'refs/heads/b.ptr') == BASE]
    put(MAIN + '/stray.txt', b'stray\n')
    out['ff_main_dirty'] = phase('ff-bptr')
    forget('ff-bptr')
    os.unlink(MAIN + '/stray.txt')
    origin_ref(other)
    out['ff_origin_moved'] = phase('ff-bptr')
    forget('ff-bptr')
    origin_ref(BASE)
    out['ff'] = phase('ff-bptr')
    out['bptr_is_g'] = head(WT, 'refs/heads/b.ptr') == guide
    put(MAIN + '/extra.txt', b'extra\n')
    fixture_commit(MAIN, 'Fixture main moved off G')
    out['readme_main_moved'] = phase('readme-commit')
    return out


def fixture_commit_detached():
    """A commit object that is not on any branch, used only as a moved origin/main value."""
    tree = g(MAIN, 'rev-parse', 'HEAD^{tree}')
    return g(MAIN, 'commit-tree', tree, '-p', BASE, '-m', 'Fixture moved origin\n\n' + TRAILER)


def release_gates():
    """npm-auth and host-ad run in order after main-verify and before release-version, bound to P on b.ptr, local
    main and origin/main; a FAKE failure STOPs with its own exit and blocks release-version."""
    out = {}
    drive('npm-auth')
    p = result('candidate-p')['derived']['P']
    out['host_ad_first'] = phase('host-ad')
    out['version_first'] = phase('release-version')
    origin_ref(BASE)
    out['auth_origin_not_p'] = phase('npm-auth')
    forget('npm-auth')
    origin_ref(p)
    npm_answer(b'', 1)
    out['auth_fail'] = phase('npm-auth')
    out['auth_fail_record'] = [result('npm-auth')[k] for k in ('exit', 'ok', 'code')]
    out['auth_fail_blocks'] = phase('host-ad')
    forget('npm-auth')
    npm_answer(b'one\ntwo\n', 0)
    out['auth_shape'] = phase('npm-auth')
    forget('npm-auth')
    npm_answer(b'fixture-maintainer\n', 0)
    out['auth'] = phase('npm-auth')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'npm-auth.intent.json')))
    out['auth_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p, 'registry': 'https://registry.npmjs.org/'},
                          intent_first('npm-auth')]
    npm_answer(b'https://registry.npmjs.org/\n', 0)
    out['registry'] = phase('npm-registry')
    answer('bun', b'fixture-maintainer\n', 0)
    out['bun'] = phase('bun-whoami')
    answer('bun', b'', 15, b'SR-2.5 (preflight): fixture below the client minimum\n')
    out['ad_fail'] = phase('host-ad')
    out['ad_fail_record'] = [result('host-ad')[k] for k in ('exit', 'ok', 'code')]
    out['ad_fail_blocks'] = phase('release-version')
    forget('host-ad')
    answer('bun', b'agent-director ok\n', 0)
    out['ad_shape'] = phase('host-ad')
    forget('host-ad')
    answer('bun', AD_LINE, 0, b'SR-2.5 (preflight) NOTE fixture\n')
    out['ad'] = phase('host-ad')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'host-ad.intent.json')))
    out['ad_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p, 'agent_director': LOCKED},
                        intent_first('host-ad')]
    return out


LOCKED = {'package_json_pin': AD_PIN, 'bun_lock_pin': AD_PIN, 'installed_version': AD_PIN, 'installed_path': AD_INSTALLED}


def git_in(repo, args, stdin):
    done = subprocess.run([GIT, '-C', repo] + args, input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    if done.returncode != 0:
        raise SystemExit('FIXTURE_COMMAND_FAILED %s %s' % (args[:2], done.stderr.decode('utf-8', 'replace')[:300]))
    return done.stdout.decode('utf-8', 'replace').strip()


def tree_of(entries):
    """A tree object holding exactly entries {path: (mode, oid)}, built level by level with mktree."""
    here, sub = [], {}
    for path, (mode, oid) in entries.items():
        top, _sep, rest = path.partition('/')
        if rest:
            sub.setdefault(top, {})[rest] = (mode, oid)
        else:
            here.append('%s %s %s\t%s' % (mode, 'commit' if mode == '160000' else 'blob', oid, top))
    here.extend('040000 tree %s\t%s' % (tree_of(inner), name) for name, inner in sub.items())
    return git_in(MAIN, ['mktree'], ('\n'.join(here) + '\n').encode())


def tree_commit(files):
    """A commit on no branch whose tree is exactly files {path: (mode, bytes, or a commit id for a gitlink)}: a
    pure input for the driver's commit readers, never a route commit."""
    entries = {path: (mode, raw if mode == '160000' else git_in(MAIN, ['hash-object', '-w', '--stdin'], raw))
               for path, (mode, raw) in files.items()}
    return git_in(MAIN, ['commit-tree', tree_of(entries), '-p', BASE, '-m', 'Fixture pure input\n\n' + TRAILER], None)


def pure(check, *args):
    try:
        return ['PASS', check(*args)]
    except scope['Stop'] as stop:
        return ['STOP', str(stop)]


def ad_lock():
    """host-ad refuses before the agent-director check unless the installed client is exactly the version P pins in
    both package.json and bun.lock; the pin and the installed version are frozen in its intent."""
    out = {}
    check = scope['installed_ad_locked']

    def pinned(package=package_json('0.20.0'), lock=bun_lock()):
        return tree_commit({'package.json': ('100644', package), 'bun.lock': ('100644', lock)})
    good = pinned()
    out['pinned'] = pure(check, good)
    out['package_range'] = pure(check, pinned(package=package_json('0.20.0', '^' + AD_PIN)))
    out['package_missing'] = pure(check, pinned(package=package_json('0.20.0', None)))
    out['package_malformed'] = pure(check, pinned(package=b'{"dependencies": '))
    out['lock_workspace_other'] = pure(check, pinned(lock=bun_lock(workspace='0.9.1')))
    out['lock_resolved_other'] = pure(check, pinned(lock=bun_lock(resolved='0.9.1')))
    out['lock_missing'] = pure(check, pinned(lock=bun_lock(None, None)))
    out['lock_not_utf8'] = pure(check, pinned(lock=b'\xff\n'))
    os.rename(WT + '/' + AD_INSTALLED, WT + '/' + AD_INSTALLED + '.moved')
    out['installed_missing'] = pure(check, good)
    os.rename(WT + '/' + AD_INSTALLED + '.moved', WT + '/' + AD_INSTALLED)
    put(WT + '/' + AD_INSTALLED, b'{"name": "agent-director", "version": ')
    out['installed_malformed'] = pure(check, good)
    installed(name='other-client')
    out['installed_other_name'] = pure(check, good)
    installed('0.9.0-rc.3')
    out['installed_rc'] = pure(check, good)
    installed()
    drive('host-ad')
    p = result('candidate-p')['derived']['P']
    installed('0.9.0-rc.3')
    answer('bun', AD_LINE, 0)
    out['route_mismatch'] = phase('host-ad')
    out['route_record'] = [result('host-ad')[k] for k in ('state', 'ok', 'code')]
    out['route_no_effect'] = [r for r in records() if r.startswith('host-ad.')] == ['host-ad.result.json']
    out['route_blocks'] = phase('release-version')
    forget('host-ad')
    installed()
    out['route'] = phase('host-ad')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'host-ad.intent.json')))
    out['route_intent'] = intent['pre'] == {'P': p, 'origin_main': p, 'agent_director': LOCKED}
    return out


def identity_gates():
    """npm-registry (SR-2.4a) and bun-whoami (SR-2.4b) run read-only after npm-auth and before host-ad and
    release-version, bound to P; a non-canonical registry, a FAKE nonzero exit or a skipped gate STOPs."""
    out = {}
    drive('npm-registry')
    p = result('candidate-p')['derived']['P']
    out['bun_first'] = phase('bun-whoami')
    out['ad_first'] = phase('host-ad')
    out['version_first'] = phase('release-version')
    origin_ref(BASE)
    out['registry_origin_not_p'] = phase('npm-registry')
    forget('npm-registry')
    origin_ref(p)
    npm_answer(b'https://registry.example.invalid/\n', 0)
    out['registry_other'] = phase('npm-registry')
    forget('npm-registry')
    npm_answer(b'https://registry.npmjs.org.example.invalid/\n', 0)
    out['registry_lookalike'] = phase('npm-registry')
    forget('npm-registry')
    npm_answer(b'', 1)
    out['registry_fail'] = phase('npm-registry')
    out['registry_fail_blocks'] = phase('bun-whoami')
    forget('npm-registry')
    npm_answer(b'https://registry.npmjs.org\n', 0)
    out['registry_no_slash'] = phase('npm-registry')
    forget('npm-registry')
    npm_answer(b'  https://registry.npmjs.org/ \n', 0)
    out['registry'] = phase('npm-registry')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'npm-registry.intent.json')))
    out['registry_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p, 'registry_accepted': [
        'https://registry.npmjs.org/', 'https://registry.npmjs.org']}, intent_first('npm-registry')]
    out['registry_output_kept'] = [r for r in records() if r.startswith('npm-registry.')]
    out['registry_digest'] = result('npm-registry')['stdout'] == {'bytes': 31, 'sha256': sha(b'  https://registry.npmjs.org/ \n')}
    answer('bun', b'', 1)
    out['bun_fail'] = phase('bun-whoami')
    out['bun_fail_blocks'] = phase('host-ad')
    forget('bun-whoami')
    answer('bun', b'fixture-maintainer\n', 0)
    out['bun'] = phase('bun-whoami')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'bun-whoami.intent.json')))
    out['bun_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p}, intent_first('bun-whoami')]
    answer('bun', AD_LINE, 0)
    out['ad'] = phase('host-ad')
    return out


def select_main():
    """The real select-main phase runs the committed shipped-bytes.py select-main over the throwaway repos, writes
    the formation receipt once and derives SEL, which the next real phase consumes."""
    fetched = phase('fetch-main')
    seen = phase('select-main')
    if seen != {'exit': 0, 'state': 'EXITED', 'ok': True, 'code': None}:
        raise RuntimeError('FIXTURE_SELECT_MAIN_FAILED:' + json.dumps(seen, sort_keys=True))
    with open(scope['FORMATION'], 'rb') as handle:
        receipt = json.loads(handle.read())
    with open(os.path.join(scope['RA'], 'shipped-bytes.py'), 'rb') as handle:
        producer = sha(handle.read())
    intent = json.load(open(os.path.join(scope['RECORDS'], 'select-main.intent.json')))
    return {'fetch': fetched, 'select': seen, 'derived': result('select-main')['derived'] == {'SEL': BASE},
            'receipt': [receipt['kind'], receipt['selected_main']['ref'], receipt['selected_main']['commit'] == BASE,
                        receipt['selected_main']['tree'] == head(MAIN, BASE + '^{tree}'), receipt['producer']['sha256'] == producer],
            'intent': [intent['argv'] == scope['GUARD'] + ['select-main', '--repo', WT, '--ref', 'refs/remotes/origin/main', '--out',
                                                           scope['FORMATION']], intent['pre'] == {'origin_main': BASE},
                       intent_first('select-main')],
            'again': phase('select-main'), 'guide_apply': phase('guide-apply')}


def select_refusals():
    """select-main refuses before any receipt when the main checkout is dirty, ahead of, behind or diverged from
    the just-fetched origin main."""
    out = {}
    out['fetch'] = phase('fetch-main')
    put(MAIN + '/stray.txt', b'stray\n')
    out['dirty'] = phase('select-main')
    out['dirty_record'] = [result('select-main')[k] for k in ('state', 'ok')]
    forget('select-main')
    os.unlink(MAIN + '/stray.txt')
    put(MAIN + '/ahead.txt', b'ahead\n')
    fixture_commit(MAIN, 'Fixture local main ahead')
    out['ahead'] = phase('select-main')
    forget('select-main')
    g(MAIN, 'reset', '-q', '--hard', BASE)
    other = os.path.join(WORK, 'other')
    g(WORK, 'clone', '-q', ORIGIN, other)
    g(other, 'config', 'user.name', 'Fixture')
    g(other, 'config', 'user.email', 'test@example.invalid')
    put(other + '/moved.txt', b'moved\n')
    fixture_commit(other, 'Fixture origin moved')
    g(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    use_records('behind')
    out['behind_fetch'] = phase('fetch-main')
    out['behind'] = phase('select-main')
    use_records('divergent')
    put(MAIN + '/diverged.txt', b'diverged\n')
    fixture_commit(MAIN, 'Fixture local main diverged')
    out['divergent_fetch'] = phase('fetch-main')
    out['divergent'] = phase('select-main')
    out['later'] = phase('guide-apply')
    out['no_receipt'] = not os.path.lexists(scope['FORMATION'])
    return out


def link_target():
    """candidate-p requires the guide's link target as an ordinary file committed in P."""
    target = scope['GUIDE_LINK_TARGET']
    check = scope['link_target_in']
    out = {name: check(tree_commit(files)) for name, files in (
        ('regular', {target: ('100644', b'# test2\n')}), ('executable', {target: ('100755', b'# test2\n')}),
        ('absent', {'README.md': ('100644', b'x\n')}), ('directory', {target + '/inner.md': ('100644', b'x\n')}),
        ('symlink', {target: ('120000', b'../README.md')}), ('gitlink', {target: ('160000', BASE)}))}
    drive('kit-stage')
    os.unlink(os.path.join(WT, target))
    out['stage'] = phase('kit-stage')
    out['commit'] = phase('kit-commit')
    out['candidate'] = phase('candidate-p')
    out['later'] = phase('npm-unpublished')
    return out


def kit_guide():
    out = {}
    seen = drive('guide-commit')
    out['guide_apply'] = seen['guide-apply']
    put(MAIN + '/docs/testing-guide.md', GUIDE_OLD.replace(b'line two', b'line two other'))
    g(MAIN, 'add', '--', 'docs/testing-guide.md')
    out['guide_blob_changed'] = phase('guide-commit')
    forget('guide-commit')
    put(MAIN + '/docs/testing-guide.md', GUIDE_OLD.replace(b'line two', b'line two changed'))
    g(MAIN, 'add', '--', 'docs/testing-guide.md')
    out['guide_commit'] = phase('guide-commit')
    for name in ('ff-bptr', 'readme-commit'):
        need_pass = phase(name)
        if need_pass['ok'] is not True:
            raise SystemExit('FIXTURE_ROUTE_FAILED ' + name)
    put(WT + '/stray.txt', b'stray\n')
    out['extra_untracked'] = phase('kit-stage')
    os.unlink(WT + '/stray.txt')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-stage.result.json'))
    out['stage'] = phase('kit-stage')
    os.chmod(WT + '/tests/release-acceptance/a.py', 0o755)
    g(WT, 'add', '--', 'tests/release-acceptance/a.py')
    out['mode_changed'] = phase('kit-commit')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-commit.result.json'))
    os.chmod(WT + '/tests/release-acceptance/a.py', 0o644)
    put(WT + '/tests/release-acceptance/a.py', b'print(2)\n')
    g(WT, 'add', '--', 'tests/release-acceptance/a.py')
    out['blob_changed'] = phase('kit-commit')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-commit.result.json'))
    put(WT + '/tests/release-acceptance/a.py', b'print(1)\n')
    put(WT + '/tests/release-acceptance/extra.py', b'extra\n')
    g(WT, 'add', '--', 'tests/release-acceptance')
    out['extra_staged'] = phase('kit-commit')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-commit.result.json'))
    g(WT, 'rm', '-q', '--cached', '--', 'tests/release-acceptance/extra.py')
    os.unlink(WT + '/tests/release-acceptance/extra.py')
    out['commit'] = phase('kit-commit')
    return out


def helper_guard():
    """Exactly the reviewed helper and sched-lanes test modifications may ride the README pre-state and the kit
    commit; another tracked test, script or file refuses."""
    out = {}
    drive('readme-commit')

    def refused(name):
        seen = phase(name)
        os.unlink(os.path.join(scope['RECORDS'], name + '.result.json'))
        return seen
    put(WT + '/' + HELPER, HELPER_OLD)
    out['readme_helper_unmodified'] = refused('readme-commit')
    put(WT + '/' + HELPER, HELPER_NEW + b'// other\n')
    out['readme_helper_other_bytes'] = refused('readme-commit')
    put(WT + '/' + HELPER, HELPER_NEW)
    put(WT + '/package.json', package_json('0.20.9'))
    out['readme_other_tracked'] = refused('readme-commit')
    put(WT + '/package.json', package_json('0.20.0'))
    put(WT + '/' + SCHED_TEST, SCHED_TEST_OLD)
    out['readme_sched_test_unmodified'] = refused('readme-commit')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW + b'// other\n')
    out['readme_sched_test_other_bytes'] = refused('readme-commit')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW)
    put(WT + '/' + OTHER_TEST, b'// other tracked test changed\n')
    out['readme_other_test'] = refused('readme-commit')
    put(WT + '/' + OTHER_TEST, b'// other tracked test\n')
    out['readme'] = phase('readme-commit')
    put(WT + '/CHANGELOG.md', b'## Unreleased\n\n- other\n')
    out['kit_other_tracked'] = refused('kit-stage')
    put(WT + '/CHANGELOG.md', b'## Unreleased\n\n- note\n')
    put(WT + '/' + HELPER, HELPER_NEW + b'// other\n')
    out['kit_helper_other_bytes'] = refused('kit-stage')
    put(WT + '/' + HELPER, HELPER_NEW)
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW + b'// other\n')
    out['kit_sched_test_other_bytes'] = refused('kit-stage')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW, 0o755)
    out['kit_sched_test_mode'] = refused('kit-stage')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW)
    put(WT + '/' + OTHER_TEST, b'// other tracked test changed\n')
    out['kit_other_test'] = refused('kit-stage')
    put(WT + '/' + OTHER_TEST, b'// other tracked test\n')
    out['stage'] = phase('kit-stage')
    out['commit'] = phase('kit-commit')
    out['kit_commit_scripts'] = g(WT, 'diff', '--name-status', 'HEAD^', 'HEAD', '--', 'scripts')
    out['kit_commit_tracked_tests'] = g(WT, 'diff', '--name-status', '--diff-filter=M', 'HEAD^', 'HEAD', '--', 'tests')
    out['clean'] = g(WT, 'status', '--porcelain=v1', '--untracked-files=all') == ''
    return out


def successor_setup():
    if SUCCESSOR_SEED:
        saved = json.load(open(B + '/successor-seed.json'))
        return saved['old'], saved['candidate'], saved['decision']
    drive('successor-adopt')
    old = result('candidate-p')['derived']['P']
    put(scope['FORMATION'], json.dumps({'selected_main': {'commit': BASE}}).encode())
    put(WT + '/tests/release-acceptance/mi-phase.py', open(DRIVER, 'rb').read())
    put(WT + '/docs/testing-guide.md', b'line one\nline two successor fact\nline three\n')
    candidate = fixture_commit(WT, 'Fixture reviewed successor')
    doc = successor_document(candidate)
    put(scope['DECISIONS']['successor'], json.dumps(doc).encode())
    return old, candidate, doc


def successor_seed():
    old, candidate, doc = successor_setup()
    # The seed has a real npm PASS and a valid unadopted successor; no case can change this directory.
    put(B + '/successor-seed.json', json.dumps({'base': BASE, 'old': old, 'candidate': candidate,
                                               'decision': doc}).encode())
    return {'ready': len(scope['historical_bindings']()) == 38 and candidate != old}


def successor_adoption():
    old, candidate, doc = successor_setup()
    before = scope['historical_bindings']()
    handoffs = scope['handoff_bindings']()
    refs = [head(WT), head(MAIN), head(ORIGIN, 'refs/heads/main')]
    first = phase('successor-adopt')
    intent = json.load(open(scope['RECORDS'] + '/successor-adopt.intent.json'))
    out = {'adopt': first, 'no_child': intent['argv'] is None,
           'new_records': sorted(set(records()) - set(before)),
           'refs_unchanged': refs == [head(WT), head(MAIN), head(ORIGIN, 'refs/heads/main')],
           'history_unchanged': before == scope['historical_bindings'](),
           'handoffs_unchanged': handoffs == scope['handoff_bindings'](),
           'distinct': candidate != old, 'tree': doc['bindings']['successor']['tree'] == head(WT, 'HEAD^{tree}'),
           'full_entries': doc['bindings']['successor']['entries'] == sorted(
               [line.split('\t', 1)[0].split(' ') + [line.split('\t', 1)[1]]
                for line in g(WT, 'ls-tree', '-r', '--full-tree', candidate).splitlines()], key=lambda e: e[3]),
           'replay': phase('successor-adopt'),
           'selections': {'current_candidate': scope['current_candidate']() == candidate,
                          'pre-render': scope['bootstrap']('pre', 'render')()['pre']['commit'] == candidate}}
    return out


def successor_main_transitions():
    _old, candidate, _doc = successor_setup()
    adopted = phase('successor-adopt')
    if adopted['ok'] is not True:
        raise SystemExit('FIXTURE_ROUTE_FAILED successor-adopt')
    for name in PRE_BOOT:
        seed(name, None, True if name == 'pre-wait' else None)
    seen, selections = {}, {}
    for name in ('main-guard', 'local-main', 'push-main', 'main-verify'):
        seen[name] = phase(name)
        if seen[name]['ok'] is not True:
            raise SystemExit('FIXTURE_ROUTE_FAILED ' + name)
        # The dispatcher already built this plan. Observe its actual intent, without building it twice.
        selections[name] = scope['intent_pre'](name, 'P', 'FIXTURE') == candidate
    return {'phases': seen, 'selections': selections}


def successor_release_gates():
    successor_main_transitions()
    candidate = json.load(open(B + '/successor-seed.json'))['candidate']
    selections = {}
    for name in ('npm-auth', 'npm-registry', 'bun-whoami', 'host-ad', 'release-version', 'release-changelog'):
        selections[name] = scope['PHASES'][name]['build']()['pre']['P'] == candidate
        seed(name)
    return {'selections': selections}


def successor_release_transitions():
    successor_main_transitions()
    candidate = json.load(open(B + '/successor-seed.json'))['candidate']
    for name in ('npm-auth', 'npm-registry', 'bun-whoami', 'host-ad', 'release-version', 'release-changelog'):
        seed(name)
    put(WT + '/package.json', package_json('0.20.1'))
    put(WT + '/CHANGELOG.md', b'## Unreleased\n\n---\n\n## 0.20.1 (2030-01-01)\n\n- note\n')
    seen, selections = {}, {}
    for name in ('release-stage', 'release-commit', 'release-tag'):
        seen[name] = phase(name)
        if seen[name]['ok'] is not True:
            raise SystemExit('FIXTURE_ROUTE_FAILED ' + name)
        if name != 'release-tag':
            selections[name] = scope['intent_pre'](name, 'P', 'FIXTURE') == candidate
    shipped = scope['p_shipped_guard']()
    release = shipped['pre']['R']
    old, _candidate, doc = successor_setup()
    out = {'phases': seen, 'selections': selections, 'release_parent': head(WT, release + '^') == candidate,
           'shipped_candidate': shipped['argv'][shipped['argv'].index('--candidate') + 1] == release,
           'npm_still_original': scope['intent_pre']('npm-unpublished', 'P', 'FIXTURE') == old}
    # Preserve the original post-release replacement check: the decision cannot retarget a consumer at R.
    doc['approval_reference'] = 'fixture-replaced-decision'
    put(scope['DECISIONS']['successor'], json.dumps(doc).encode())
    out['changed_decision'] = pure(scope['current_candidate'])
    return out


def successor_negative(case):
    _old, candidate, doc = successor_setup()
    baseline = scope['RECORDS']
    scope['RECORDS'] = B + '/negative-' + case
    shutil.copytree(baseline, scope['RECORDS'])
    changed = json.loads(json.dumps(doc))
    binding = changed['bindings']
    if case == 'missing-npm':
        for name in records():
            if name.startswith('npm-unpublished.'):
                os.unlink(scope['RECORDS'] + '/' + name)
    elif case == 'failed-npm':
        done = result('npm-unpublished')
        done['ok'] = False
        put(scope['RECORDS'] + '/npm-unpublished.result.json', json.dumps(done).encode())
    elif case == 'uncertain-npm':
        os.unlink(scope['RECORDS'] + '/npm-unpublished.result.json')
    elif case == 'missing-decision':
        os.unlink(scope['DECISIONS']['successor'])
    elif case == 'reference':
        changed['approval_reference'] = 'a' * 64
    elif case == 'commit':
        binding['successor']['commit'] = candidate[:12]
    elif case == 'tree':
        binding['successor']['tree'] = '0' * 40
    elif case in ('blob', 'mode'):
        binding['successor']['entries'][0][2 if case == 'blob' else 0] = '0' * 40 if case == 'blob' else '100755'
    elif case == 'history-binding':
        binding['old_records']['candidate-p.result.json'] = '0' * 64
    elif case == 'handoff-binding':
        binding['handoffs'][next(iter(binding['handoffs']))] = '0' * 64
    elif case == 'patch-binding':
        binding['guide_patch_sha256'] = '0' * 64
    elif case == 'history-bytes':
        put(scope['RECORDS'] + '/fetch-main.stdout', b'changed historical evidence\n')
    elif case == 'patch-bytes':
        put(scope['SUCCESSOR_PATCH'], b'changed patch\n')
    elif case == 'same-commit':
        binding['successor'] = scope['commit_bindings'](_old)
    elif case == 'unrelated-commit':
        binding['successor'] = scope['commit_bindings'](fixture_commit_detached())
    elif case in ('effective-mode', 'outside-scope'):
        if case == 'effective-mode':
            os.chmod(WT + '/tests/release-acceptance/a.py', 0o755)
        else:
            put(WT + '/outside-scope.txt', b'not an acceptance change\n')
        binding['successor'] = scope['commit_bindings'](fixture_commit(WT, 'Fixture refused successor delta'))
    elif case == 'npm-bytes':
        put(scope['RECORDS'] + '/npm-unpublished.stdout', b'["0.20.1"]\n')
    elif case == 'handoff-bytes':
        put(B + '/' + scope['HANDOFFS'][0] + '/inventory.json', b'changed frozen handoff\n')
    elif case == 'entry-omitted':
        binding['successor']['entries'].pop()
    elif case == 'commit-replaced':
        binding['successor']['commit'] = _old
    elif case == 'guide-not-patch':
        put(scope['SUCCESSOR_PATCH'], open(B + '/successor-patch-saved', 'rb').read().replace(
            b'+line two successor fact', b'+line two other fact'))
        binding['guide_patch_sha256'] = sha(open(scope['SUCCESSOR_PATCH'], 'rb').read())
    elif case == 'driver-not-committed':
        put(WT + '/tests/release-acceptance/mi-phase.py', b'# other driver bytes\n')
        binding['successor'] = scope['commit_bindings'](fixture_commit(WT, 'Fixture refused driver bytes'))
    if case != 'missing-decision':
        put(scope['DECISIONS']['successor'], json.dumps(changed).encode())
    before = {name: sha(open(scope['RECORDS'] + '/' + name, 'rb').read()) for name in records()}
    out = phase('successor-adopt')
    out['old_unchanged'] = all(sha(open(scope['RECORDS'] + '/' + n, 'rb').read()) == h for n, h in before.items())
    out['no_intent'] = 'successor-adopt.intent.json' not in records()
    # No restoration/reset is needed: this case owns the whole copied WORK, removed by the Bun afterAll.
    return out


def recovery_command(argv):
    """Use the actual checked-in CLI parser/dispatcher; never a second consumer."""
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        code = scope['main'](argv)
    return {'exit': code, 'doc': json.loads(output.getvalue())}


def ordinary_reruns(case):
    drive('guide-apply')
    put(MAIN + '/unrelated-prestate.txt', b'fixture preflight obstruction\n')
    first = phase('guide-apply')
    failures = [first]
    custody = {}
    def retain():
        for name in records():
            if name.startswith('guide-apply.'):
                custody.setdefault(name, open(scope['RECORDS'] + '/' + name, 'rb').read())
    retain()
    if case == 'generic-repeated':
        failures += [phase('guide-apply'), phase('guide-apply')]
        retain()
    os.unlink(MAIN + '/unrelated-prestate.txt')
    final = phase('guide-apply')
    done = scope['phase_records'](scope['records'](), 'guide-apply')
    return {'failures': failures, 'final': final,
            'links': [result(name).get('retry_of') for name in done[1:]],
            'failed_files_identical': all(open(scope['RECORDS'] + '/' + name, 'rb').read() == raw
                                          for name, raw in custody.items()),
            'latest_complete': scope['complete'](scope['records'](), 'guide-apply'),
            'latest_intent': scope['intent_pre']('guide-apply', 'guide', 'FIXTURE')['path'] == 'docs/testing-guide.md'}


def adoption_recovery(case):
    if case.startswith('generic'):
        return ordinary_reruns(case)
    old, candidate, _doc = successor_setup()
    plain = open(scope['SUCCESSOR_PATCH'], 'rb').read()
    # Real standard Git output in disposable repos, the same argv contract Root uses; no renderer.
    code, patch = scope['git_bytes'](WT, 'diff', '--binary', '--full-index', old, candidate,
                                     '--', 'docs/testing-guide.md')
    if code:
        raise SystemExit('FIXTURE_GIT_DIFF_FAILED')
    if case == 'plain':
        patch = plain
    metadata = {
        'patch-rename': b'rename from docs/testing-guide.md\nrename to docs/testing-guide.md\n',
        'patch-mode': b'old mode 100644\nnew mode 100755\n',
        'patch-new-file': b'new file mode 100644\n',
        'patch-deleted-file': b'deleted file mode 100644\n',
        'patch-binary': b'GIT binary patch\nliteral 1\n',
    }
    if case == 'patch-prologue-a':
        patch = patch.replace(b'diff --git a/docs/testing-guide.md', b'diff --git a/docs/other.md', 1)
    elif case == 'patch-prologue-b':
        patch = patch.replace(b' b/docs/testing-guide.md\n', b' b/docs/other.md\n', 1)
    elif case == 'patch-header-a':
        patch = patch.replace(b'--- a/docs/testing-guide.md', b'--- a/docs/other.md', 1)
    elif case == 'patch-header-b':
        patch = patch.replace(b'+++ b/docs/testing-guide.md', b'+++ b/docs/other.md', 1)
    elif case == 'patch-two-files':
        patch += patch
    elif case in metadata:
        patch = patch.replace(b'--- a/docs/testing-guide.md', metadata[case] + b'--- a/docs/testing-guide.md', 1)
    elif case in ('patch-index-old', 'patch-index-new'):
        lines = patch.splitlines(keepends=True)
        before, after = lines[1][len(b'index '):].split(b'..', 1)
        lines[1] = b'index ' + (b'0' * 40 if case == 'patch-index-old' else before) + b'..' + (
            b'0' * 40 + after[40:] if case == 'patch-index-new' else after)
        patch = b''.join(lines)
    put(scope['SUCCESSOR_PATCH'], patch)
    bad = {'kind': 'R_SUCCESSOR_ADOPTION_V1', 'approval_reference': 'fixture-prior-review',
           'guide_approval_reference': 'fixture-prior-guide-ok',
           'bindings': scope['successor_bindings'](candidate, validate_patch=False)}
    put(scope['DECISIONS']['successor'], json.dumps(bad).encode())
    # Historical evidence from the pre-amendment parser, which rejected Git prologues. Never invoke
    # amended adoption to invent this old failure: the amended parser must accept Root's Git output.
    failed_path = scope['RECORDS'] + '/successor-adopt.result.json'
    prior_failure = {'phase': 'successor-adopt', 'record': 'successor-adopt', 'ok': False,
                     'state': 'STOP_BEFORE_EFFECT', 'code': 'GUIDE_PATCH_SHAPE'}
    put(failed_path, json.dumps(prior_failure).encode())
    put(B + '/r68-mi-handoff-v3/provenance.json', b'{"kind":"FIXTURE_OLD_V3_NEVER_ADOPTED"}\n')
    put(B + '/r68-mi-handoff-v3/frozen-files.sha256', b'FIXTURE_OLD_V3_MANIFEST\n')
    if case == 'intent':
        put(scope['RECORDS'] + '/successor-adopt.intent.json', b'{"phase":"successor-adopt"}\n')
    elif case in ('post-effect', 'success'):
        prior_failure.update(state='POST_CHECK_ERROR' if case == 'post-effect' else 'DERIVED', ok=case == 'success')
        put(failed_path, json.dumps(prior_failure).encode())
    elif case == 'record-phase':
        prior_failure['phase'] = 'other-phase'
        put(failed_path, json.dumps(prior_failure).encode())
    immutable_paths = [scope['SUCCESSOR_PATCH'], scope['DECISIONS']['successor']]
    immutable_paths += [scope['RECORDS'] + '/' + n for n in records()]
    immutable_paths += [B + '/r68-mi-handoff-v3/' + n for n in ('provenance.json', 'frozen-files.sha256')]
    before = {p: open(p, 'rb').read() for p in immutable_paths}
    history, handoffs = scope['historical_bindings'](), scope['handoff_bindings']()
    out = {'preview': recovery_command(['successor-bindings', candidate]),
           'new_decision_absent_after_preview': not os.path.lexists(scope['attempt_paths'](2)['decision']),
           'patch_is_original': scope['attempt_paths'](2)['patch'] == scope['SUCCESSOR_PATCH']}
    if case.startswith('patch-'):
        pass  # Invalid preview writes no decision, attempt or freeze.
    elif case in ('intent', 'post-effect', 'success', 'record-phase'):
        out['attempt'] = recovery_command(['successor-adopt'])
    else:
        frozen = recovery_command(['successor-freeze-v3', candidate])
        out['freeze_exit'] = frozen['exit']
        out['old_v3_retained'] = all(open(p, 'rb').read() == raw for p, raw in before.items()
                                     if '/r68-mi-handoff-v3/' in p)
        if frozen['exit'] != 0:
            raise SystemExit('RECOVERY_FIXTURE_FREEZE_FAILED:' + json.dumps(frozen))
        references = ['0' * 64, '0' * 64, 'fixture-approved-final'] if case == 'repeat-stops' else [
            '0' * 64 if case == 'latest-stop' else 'fixture-review-attempt2']
        attempts, links, decisions = [], [], []
        for reference in references:
            bindings = recovery_command(['successor-bindings', candidate, '--next-attempt'])
            out['preview_exit'] = bindings['exit']
            if bindings['exit'] != 0:
                raise SystemExit('RECOVERY_FIXTURE_PREVIEW_FAILED:' + json.dumps(bindings))
            inputs = bindings['doc']['inputs']
            approved = {'kind': 'R_SUCCESSOR_ADOPTION_V1', 'approval_reference': reference,
                        'guide_approval_reference': 'fixture-guide-ok', 'bindings': bindings['doc']}
            with open(inputs['decision'], 'xb') as handle:
                handle.write(json.dumps(approved).encode())
            decisions.append(inputs['decision'])
            if case == 'uncertain':
                write_new = scope['write_new']
                def lose_result(path, raw):
                    if path.endswith('/successor-adopt.2.result.json'):
                        raise OSError('FIXTURE_LOST_RESULT')
                    write_new(path, raw)
                scope['write_new'] = lose_result
            attempts.append(recovery_command(['successor-adopt']))
            current = scope['latest_record'](scope['records'](), 'successor-adopt')
            doc = (result(current) if case != 'uncertain' else
                   json.load(open(scope['RECORDS'] + '/' + current + '.intent.json')))
            links.append(doc.get('retry_of'))
            # Every failed record/decision is added to custody before the next rerun.
            if doc.get('state') == 'STOP_BEFORE_EFFECT':
                before[scope['RECORDS'] + '/' + current + '.result.json'] = open(
                    scope['RECORDS'] + '/' + current + '.result.json', 'rb').read()
                before[inputs['decision']] = open(inputs['decision'], 'rb').read()
        out['attempts'], out['links'] = attempts, links
        out['attempt'] = attempts[-1]
        out['ordinary'] = phase('successor-adopt')
        out['latest_complete'] = (scope['complete'](scope['records'](), 'successor-adopt')
                                  if case != 'uncertain' else None)
        selection = pure(scope['current_candidate']) if case != 'uncertain' else pure(scope['stopped'], scope['records']())
        out['candidate'] = ['PASS', selection[1] == candidate] if selection[0] == 'PASS' else selection
        out['pre_candidate'] = (scope['bootstrap']('pre', 'render')()['pre']['commit'] == candidate
                                if case in ('pass', 'plain', 'repeat-stops') else None)
        out['new_records'] = sorted(n for n in records() if n.startswith('successor-adopt.') and
                                    not n.startswith('successor-adopt.result'))
        out['new_paths_bound'] = all(path == scope['attempt_paths'](n)['decision']
                                     for n, path in enumerate(decisions, 2))
        out['freeze_again'] = recovery_command(['successor-freeze-v3', candidate])['exit']
    out['failed_files_identical'] = all(open(p, 'rb').read() == raw for p, raw in before.items())
    out['history_identical'] = history == scope['historical_bindings']()
    out['handoffs_identical'] = handoffs == scope['handoff_bindings']()
    out['failed_intent_absent'] = not os.path.exists(scope['RECORDS'] + '/successor-adopt.intent.json')
    out['attempt2_intent'] = os.path.exists(scope['RECORDS'] + '/successor-adopt.2.intent.json')
    out['new_attempt_present'] = any(n.startswith('successor-adopt.2.') for n in records())
    return out


SCENARIOS = {'happy': happy, 'npm-pure': npm_pure, 'npm-dispatch': npm_dispatch, 'no-replay': no_replay,
             'prior': prior_states, 'repeats': repeats, 'held-stop': held_stop, 'main-race': main_race,
             'push-race': push_race, 'local-main': local_main, 'kit-guide': kit_guide, 'helper-guard': helper_guard,
             'guide-route': guide_route, 'release-gates': release_gates, 'ad-lock': ad_lock, 'identity-gates': identity_gates,
             'select-main': select_main, 'select-refusals': select_refusals, 'link-target': link_target,
             'successor-seed': successor_seed, 'successor-adoption': successor_adoption,
             'successor-main': successor_main_transitions, 'successor-release-gates': successor_release_gates,
             'successor-release': successor_release_transitions}
put(B + '/successor-patch-saved', open(scope['SUCCESSOR_PATCH'], 'rb').read())
print(json.dumps(adoption_recovery(SCENARIO[len('successor-recovery-'):])
                 if SCENARIO.startswith('successor-recovery-') else successor_negative(SCENARIO[len('successor-negative-'):])
                 if SCENARIO.startswith('successor-negative-') else SCENARIOS[SCENARIO](), sort_keys=True))
