"""Connected fake controls for the R60 closed diagnostic capsule (repair: F1
private Source-tuple anchor, F2 spawn inside the budget, F3 first stderr wins,
D1 fixed qualification pass with external intervals refused, F4 owned cleanup
and controlled rethrow on KeyboardInterrupt/SystemExit; review repair: S1
closed-entry AST over load-time code and CLI-reached helpers, S2 one attempt
per ValidatedBinding, S3 no private env/tuple/stdout value in the frames of a
rethrown interruption).

Loads diagnostic.py source into an isolated namespace whose builtins carry a
guarded __import__ (host modules become tripwires) and a fake open() before
any target function runs. Every process, pipe, selector, clock, signal and
close interface the backend uses is a FakeSys object; the real run_bounded,
qualify_attempt, validators and closed main are exercised. stdout only; exit
0 only when every case passes. Touches no host proof interface or executable.
"""
import ast
import builtins
import hashlib
import io
import json
import copy
import pickle
import sys

HERE = __file__.rpartition('/')[0] + '/'


def _packet_read(name):
    with open(HERE + name, 'rb') as handle:
        return handle.read()


SOURCE = _packet_read('diagnostic.py')
MANIFEST = _packet_read('manifest.json')
MEMBERS = {name: _packet_read(name) for name in json.loads(MANIFEST)['members']}
MEMBERS['manifest.json'] = MANIFEST
FAKE_PACKET = '/fake-r60-packet/'
REAL_IMPORT = builtins.__import__
PURE_MODULES = {'json', 're', 'hashlib', 'ast'}
TRIP = []
# Filled only by the F4 RealSys controls, before load(), with fake host modules.
FAKE_MODULES = {}


class Tripwire:
    def __init__(self, name):
        object.__setattr__(self, '_name', name)

    def __getattr__(self, attr):
        TRIP.append(('attr', self._name, attr))
        raise RuntimeError('tripwire')


def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level == 0 and name in FAKE_MODULES:
        return FAKE_MODULES[name]
    if name.partition('.')[0] in PURE_MODULES and level == 0:
        return REAL_IMPORT(name, globals, locals, fromlist, level)
    TRIP.append(('import', name))
    return Tripwire(name)


class FakeFS:
    def __init__(self, files):
        self.files = files
        self.opened = []

    def open(self, path, mode='r', *args, **kwargs):
        self.opened.append((path, mode))
        if mode != 'rb' or args or kwargs or path not in self.files:
            raise OSError('fake fs refusal')
        return io.BytesIO(self.files[path])


def load(fs=None):
    """Fresh target namespace with every fake installed first."""
    TRIP.clear()
    fake_builtins = dict(vars(builtins))
    fake_builtins['__import__'] = guarded_import
    fs = fs or FakeFS({})
    fake_builtins['open'] = fs.open
    for name in ('input', 'breakpoint', 'exit', 'quit'):
        fake_builtins.pop(name, None)
    ns = {'__name__': 'r60_diagnostic_under_test', '__file__': FAKE_PACKET + 'diagnostic.py',
          '__builtins__': fake_builtins}
    exec(compile(SOURCE, 'diagnostic.py', 'exec'), ns)
    return ns, fs


# ------------------------------------------------------------- fake host

SOCKET = '/run/sentinelsock/docker.sock'
CLIENT = '/opt/sentinelclient/bin/docker'
CTX = b'ctxsentinel-a\n'
ENDPOINT = ('"unix://' + SOCKET + '"\n').encode()
SECRET_WORD = 'sentinel'


def spec(out=CTX, err=b'', t_out=0.25, t_eof=0.25, t_exit=0.5, code=0, chunks=None, err_chunks=None):
    out_events = chunks if chunks is not None else ([(t_out, out)] if out else [])
    err_events = err_chunks if err_chunks is not None else ([(t_out, err)] if err else [])
    return {'out': out_events + [(t_eof, b'')], 'err': err_events + [(t_eof, b'')],
            'exit': (t_exit, code)}


def good_specs():
    return [spec(CTX if i % 2 == 0 else ENDPOINT) for i in range(16)]


class FakeProc:
    def __init__(self, pid, start, sp):
        self.pid = pid
        self.stdout_fd = pid * 10 + 1
        self.stderr_fd = pid * 10 + 2
        self.queues = {self.stdout_fd: [[start + t, bytes(d)] for t, d in sp['out']],
                       self.stderr_fd: [[start + t, bytes(d)] for t, d in sp['err']]}
        self.exit_at = None if sp['exit'] is None else start + sp['exit'][0]
        self.code = None if sp['exit'] is None else sp['exit'][1]
        self.reaped = False


class FakeSelector:
    def __init__(self, host):
        self.host = host
        self.fds = []

    def register(self, fd):
        self.fds.append(fd)

    def unregister(self, fd):
        self.fds.remove(fd)

    def _head(self, fd):
        queue = self.host.by_fd[fd].queues[fd]
        return queue[0][0] if queue else None

    def select(self, timeout):
        self.host.events.append(('select', timeout))
        self.host._maybe('select')
        self.host.selects += 1
        if timeout <= 0 or timeout > 2.0 or self.host.selects > 10000:
            self.host.violations.append(('select', timeout))
            raise RuntimeError('fake selector misuse')
        if self.host.select_raises:
            raise RuntimeError('sentinel select failure')
        heads = {fd: self._head(fd) for fd in self.fds}
        times = [t for t in heads.values() if t is not None]
        ready = [fd for fd, t in heads.items() if t is not None and t <= self.host.now]
        if ready:
            return ready
        if times and min(times) <= self.host.now + timeout:
            self.host.now = min(times)
            return [fd for fd, t in heads.items() if t == self.host.now]
        self.host.now += timeout
        return []

    def close(self):
        self.host.events.append(('selector_close',))
        self.host._maybe('selector_close')
        if self.host.selector_close_raises:
            raise OSError('sentinel selector close')


class FakeSys:
    SIGKILL = 9

    def __init__(self, specs, kill='ok', close_raises=False, popen_raises_at=None,
                 select_raises=False, read_raises=False, selector_close_raises=False, spawn_delay=None,
                 overread=False, raise_on=None):
        self.overread = overread
        self.raise_on = dict(raise_on or {})
        self.counts = {}
        self.raised = []
        self.specs = list(specs)
        self.spawn_delay = spawn_delay or {}
        self.now = 0.0
        self.kill = kill
        self.close_raises = close_raises
        self.popen_raises_at = popen_raises_at
        self.select_raises = select_raises
        self.read_raises = read_raises
        self.selector_close_raises = selector_close_raises
        self.popens = []
        self.events = []
        self.by_fd = {}
        self.procs = []
        self.max_request = 0
        self.max_buffered = {}
        self.selects = 0
        self.violations = []

    def _maybe(self, step):
        """Raise the injected interruption on the n-th call of a step ('read#2')."""
        n = self.counts[step] = self.counts.get(step, 0) + 1
        make = self.raise_on.pop('%s#%d' % (step, n), None)
        if make is not None:
            exc = make()
            self.raised.append(exc)
            self.events.append(('interrupt', step, n))
            raise exc

    def monotonic(self):
        self._maybe('monotonic')
        return self.now

    def popen(self, argv, cwd, env):
        index = len(self.popens)
        self.popens.append((tuple(argv), cwd, dict(env)))
        self.now += self.spawn_delay.get(index, 0.0)
        self._maybe('popen')
        if self.popen_raises_at == index:
            raise OSError('sentinel spawn failure')
        proc = FakeProc(100 + index, self.now, self.specs[index])
        self.by_fd[proc.stdout_fd] = proc
        self.by_fd[proc.stderr_fd] = proc
        self.procs.append(proc)
        return proc

    def selector(self):
        self._maybe('selector')
        return FakeSelector(self)

    def set_nonblocking(self, fd):
        self.events.append(('nonblock', fd))
        self._maybe('set_nonblocking')

    def read(self, fd, size):
        self._maybe('read')
        if self.read_raises:
            raise RuntimeError('sentinel read failure')
        self.max_request = max(self.max_request, size)
        queue = self.by_fd[fd].queues[fd]
        if not queue or queue[0][0] > self.now:
            return None
        data = queue[0][1]
        if data == b'':
            queue.pop(0)
            return b''
        take = size + 1 if self.overread else size
        piece, queue[0][1] = data[:take], data[take:]
        if not queue[0][1]:
            queue.pop(0)
        self.max_buffered[fd] = self.max_buffered.get(fd, 0) + len(piece)
        return piece

    def wait(self, proc, timeout):
        self.events.append(('wait', proc.pid, timeout))
        self._maybe('wait')
        if proc.exit_at is not None and proc.exit_at <= self.now + timeout:
            self.now = max(self.now, proc.exit_at)
            proc.reaped = True
            return proc.code
        self.now += timeout
        return None

    def killpg(self, pgid, sig):
        self.events.append(('killpg', pgid, sig))
        self._maybe('killpg')
        proc = next(p for p in self.procs if p.pid == pgid)
        if self.kill == 'perm':
            raise PermissionError('sentinel kill denied')
        if self.kill == 'esrch':
            raise ProcessLookupError('sentinel gone')
        if self.kill == 'ok':
            proc.exit_at, proc.code = self.now, -9
            for queue in proc.queues.values():
                queue[:] = [[self.now, b'']]

    def close(self, proc, name):
        self.events.append(('close', proc.pid, name))
        self._maybe('close_' + name)
        if self.close_raises is True or self.close_raises == proc.pid:
            raise OSError('sentinel close failure')


# ----------------------------------------------------------- bindings

ENV = {'HOME': '/home/sentinelhome', 'PATH': '/sentinelpath/bin:/usr/bin', 'TMPDIR': '/sentineltmp/tmp'}
KINDS = ('current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission')
CLASSES = ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')
COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
PLAN = '18c063cb50856904d68e038c1ef71ee0eac4036250155ec923b27de77bd0f5ed'
V2_TAIL = ('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}')


def make_binding():
    return {
        'schema': 'r60-context-binding-v2', 'source_commit': COMMIT, 'source_tree': TREE,
        'lane_plan_sha256': PLAN,
        'client': {'package': 'docker-ce-cli', 'path': CLIENT, 'sha256': 'a' * 64, 'version': '5.0.0'},
        'expected_socket': SOCKET,
        'classes': {c: {'cwd': '/home/sentinelhome/cscb-sched-lanes/run/tree', 'env': dict(ENV)} for c in CLASSES},
        'authority': {k: hashlib.sha256(k.encode()).hexdigest() for k in KINDS},
    }


def independent_digest(binding):
    view = {
        'schema': binding['schema'], 'source_commit': binding['source_commit'],
        'source_tree': binding['source_tree'], 'lane_plan_sha256': binding['lane_plan_sha256'],
        'client': binding['client'], 'expected_socket': binding['expected_socket'],
        'argv_tails': {'V1': ['context', 'show'], 'V2': list(V2_TAIL)},
        'temporal_scope': TEMPORAL_SCOPE,
        'limits': {'max_calls': 16, 'deadline_ms': 2000, 'pipe_cap': 4096, 'cleanup_wait_ms': 1000},
        'classes': {c: {'cwd': binding['classes'][c]['cwd'], 'env_names': ['HOME', 'PATH', 'TMPDIR']}
                    for c in CLASSES},
    }
    return hashlib.sha256(json.dumps(view, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def trust_for(binding):
    digest = independent_digest(binding)
    return {k: {binding['authority'][k]: digest} for k in KINDS}


TEMPORAL_SCOPE = 'QUALIFICATION_PASS_ONLY_BEFORE_NATIVE_NOT_WHOLE_RUN'


def profile_for(binding):
    """A separate approved-profile stand-in, copied once, never the binding object."""
    return {c: {'cwd': str(binding['classes'][c]['cwd']), 'env': dict(binding['classes'][c]['env'])}
            for c in CLASSES}


def anchor_for(ns, binding):
    return ns['SourceTupleAnchor'](profile_for(binding))


# --------------------------------------------------------------- runner

RESULTS = []


def case(name, ok, detail=''):
    RESULTS.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else ': ' + detail))


def leak_free(obj):
    return SECRET_WORD not in json.dumps(obj, sort_keys=True).lower()


NULLS = ('accepted', 'admission', 'native_admission', 'user_permission')


def nulls_ok(result):
    return all(k in result and result[k] is None for k in NULLS) and result['status'] == 'DATA_ONLY_NOT_ADMISSION'


def attempt(specs, binding=None, **fake):
    ns, _ = load()
    b = binding or make_binding()
    vb, code = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
    assert code is None, code
    host = FakeSys(specs, **fake)
    result = ns['qualify_attempt'](vb, host)
    return result, host, ns


def stop_is(result, code, phase, cls, call):
    return result['outcome'] == 'STOP' and result['stop'] == {'code': code, 'phase': phase, 'class': cls, 'call': call}


def bounded(spec_one, **fake):
    ns, _ = load()
    host = FakeSys([spec_one], **fake)
    out = ns['run_bounded'](host, (CLIENT, 'context', 'show'), '/cwd', dict(ENV))
    return out, host


# ----------------------------------------------------------------- cases

def cli_cases():
    refused = [['--capture'], ['--run'], ['--execute'], ['--qualify'], ['--sample'], ['--live'],
               ['--binding', '/x'], ['--client', CLIENT], ['--socket', SOCKET], ['--check', '--capture'],
               ['--capture', '--check'], ['--check', '--check'], ['check'], ['-c'], ['--CHECK'],
               ['--check '], ['--check=1'], ['--dry-run'], ['--self-check'], ['--attest-admin-domain-v1'],
               ['--help'], ['-h'], ['--version'], ['--'], [''], ['--release'], ['--admit'],
               ['--context', 'default'], ['-H', 'unix:///x'], ['--format', 'json'], ['--env', 'A=B'],
               ['--interval'], ['--pre'], ['--post'], ['--user', 'User'], ['--mi', 'MI'], ['--authority', 'true']]
    expected = json.dumps({'accepted': None, 'admission': None, 'code': 'dispatch/ARGV', 'execution': 'CLOSED',
                           'kind': 'CSCB_CONTEXT_DIAGNOSTIC_R60', 'native_admission': None,
                           'status': 'REFUSED', 'user_permission': None}, sort_keys=True) + '\n'
    for argv in refused:
        ns, fs = load()
        out = []
        code = ns['main'](list(argv), out.append)
        case('cli refuses %r before any read/import' % (argv,),
             code == 2 and out == [expected] and not fs.opened and not TRIP, repr((code, out, fs.opened, TRIP)))
    for bad in ('--check', ('--check',), None, [b'--check'], [1]):
        ns, fs = load()
        out = []
        code = ns['main'](bad, out.append)
        case('cli refuses non-list/non-str argv %r' % (bad,), code == 2 and out == [expected] and not fs.opened and not TRIP)
    files = {FAKE_PACKET + n: d for n, d in MEMBERS.items()}
    for argv in ([], ['--check']):
        ns, fs = load(FakeFS(dict(files)))
        out = []
        code = ns['main'](argv, out.append)
        body = json.loads(out[0]) if out else {}
        opened = {p for p, _ in fs.opened}
        case('cli %r static check passes on fake packet' % (argv,),
             code == 0 and body.get('status') == 'STATIC_OK_CLOSED' and body.get('execution') == 'CLOSED'
             and all(body.get(k, 0) is None for k in NULLS) and not TRIP
             and opened == {FAKE_PACKET + n for n in MEMBERS if n != 'SHA256SUMS'}, repr((code, out, TRIP)))
    tampered = dict(files)
    tampered[FAKE_PACKET + 'CONTRACT.md'] = files[FAKE_PACKET + 'CONTRACT.md'] + b' '
    ns, fs = load(FakeFS(tampered))
    out = []
    code = ns['main']([], out.append)
    case('static check fails on tampered member', code == 1 and json.loads(out[0])['code'] == 'MEMBER_HASH')
    missing = dict(files)
    del missing[FAKE_PACKET + 'manifest.json']
    ns, fs = load(FakeFS(missing))
    out = []
    code = ns['main']([], out.append)
    case('static check fails closed on unreadable manifest', code == 1 and json.loads(out[0])['code'] == 'STATIC_READ')


def ast_cases():
    tree = ast.parse(SOURCE)
    attrs = {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
    kws = [(k.arg, k.value) for n in ast.walk(tree) if isinstance(n, ast.Call) for k in n.keywords]
    case('no communicate/check_output/run/system/kill/terminate attribute',
         not attrs & {'communicate', 'check_output', 'check_call', 'run', 'system', 'kill', 'terminate',
                      'send_signal', 'environ', 'getenv', 'putenv', 'execv', 'execve', 'fork'})
    case('no capture_output keyword', all(k != 'capture_output' for k, _ in kws))
    popen = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
             and n.func.attr == 'Popen']
    ok = len(popen) == 1
    if ok:
        kw = {k.arg: k.value for k in popen[0].keywords}
        ok = (isinstance(kw.get('shell'), ast.Constant) and kw['shell'].value is False
              and isinstance(kw.get('start_new_session'), ast.Constant) and kw['start_new_session'].value is True
              and isinstance(kw.get('close_fds'), ast.Constant) and kw['close_fds'].value is True
              and isinstance(kw.get('stdin'), ast.Attribute) and kw['stdin'].attr == 'DEVNULL'
              and set(kw) == {'stdin', 'stdout', 'stderr', 'cwd', 'env', 'shell', 'close_fds',
                              'start_new_session', 'bufsize'})
    case('single Popen: stdin DEVNULL, shell False, new session, close_fds', ok)
    top_imports = {a.name for n in tree.body if isinstance(n, ast.Import) for a in n.names}
    case('top-level imports are pure only', top_imports == {'hashlib', 'json', 're'})
    ns, _ = load()
    case('closed-entry AST check accepts the module', ns['_closed_entry_ok'](SOURCE) and not TRIP)
    bad = SOURCE.replace(b'return _static_check(write)', b'return qualify_attempt(None, None, None) or _static_check(write)')
    case('closed-entry AST check rejects a reachable sampler', bad != SOURCE and not ns['_closed_entry_ok'](bad))
    closed_entry_mutation_cases(ns)
    case('module load touched no host module', not TRIP)


MAIN_LINE = b'    sys.exit(main(sys.argv[1:], sys.stdout.write))'
# S1: each mutation is an exact edit of the shipped source; (label, old, new, accepted?).
ENTRY_MUTATIONS = [
    ('reviewer: __main__ block reaching RealSys/qualify_attempt', MAIN_LINE,
     b'    sys.exit(main(sys.argv[1:], sys.stdout.write) or qualify_attempt(None, RealSys()))', False),
    ('reviewer: module-level assignment RealSys()', b'_VALIDATOR_TOKEN = object()',
     b'_VALIDATOR_TOKEN = object()\n_X = RealSys()', False),
    ('reviewer: CLI helper _nulls constructing RealSys', b'def _nulls():\n    return {',
     b'def _nulls():\n    RealSys()\n    return {', False),
    ('module-level call of a helper that constructs RealSys', b'_VALIDATOR_TOKEN = object()',
     b'def _helper_x():\n    return RealSys()\n\n\n_VALIDATOR_TOKEN = object()\n_Y = _helper_x()', False),
    ('class-body statement constructing RealSys', b'class _Budget:\n',
     b'class _Budget:\n    _x = RealSys()\n', False),
    ('default argument naming run_bounded', b'def _pins():', b'def _pins(_x=run_bounded):', False),
    ('decorator naming qualify_attempt', b'def _pins():', b'@qualify_attempt\ndef _pins():', False),
    ('two-level CLI helper chain reaching validate_binding', b'def _is_str(value):\n',
     b'def _is_str(value):\n    _two()\n', False),
    ('__main__ block dynamic getattr', MAIN_LINE,
     b"    getattr(sys.modules[__name__], 'Real' + 'Sys')()\n" + MAIN_LINE, False),
    ('__main__ block importing os', b'    import sys\n', b'    import sys\n    import os\n', False),
    ('CLI helper using a dunder attribute', b'def _nulls():\n    return {',
     b'def _nulls():\n    _f = _pins.__globals__\n    return {', False),
    ('harmless module-level constant', b'_VALIDATOR_TOKEN = object()',
     b'_VALIDATOR_TOKEN = object()\n_EXTRA = 1', True),
    ('unreached helper naming RealSys (not load-time, not CLI-reached)', b'_VALIDATOR_TOKEN = object()',
     b'def _unreached():\n    return RealSys()\n\n\n_VALIDATOR_TOKEN = object()', True),
    ('pure CLI-reached helper', b'def _nulls():\n    return {', b'def _nulls():\n    _is_str(KIND)\n    return {', True),
]


def closed_entry_mutation_cases(ns):
    ok = ns['_closed_entry_ok']
    for label, old, new, accepted in ENTRY_MUTATIONS:
        mutated = SOURCE.replace(old, new, 1)
        if label.startswith('two-level'):
            mutated = mutated.replace(b'def _nulls():', b'def _two():\n    return validate_binding\n\n\ndef _nulls():', 1)
        changed = SOURCE.count(old) >= 1 and mutated != SOURCE
        case('S1 closed-entry AST %s %s' % ('accepts' if accepted else 'rejects', label),
             changed and ok(mutated) is accepted, repr((changed, accepted)))


def binding_cases():
    ns, _ = load()
    validate = ns['validate_binding']
    b = make_binding()
    case('independent digest equals module digest', ns['binding_public_digest'](b) == independent_digest(b))
    anchor = anchor_for(ns, b)
    vb, code = validate(b, trust_for(b), anchor)
    case('valid binding with test trust and private anchor validates',
         code is None and type(vb).__name__ == 'ValidatedBinding')
    vb, code = validate(b)
    case('sealed (empty) trust: authority UNESTABLISHED', vb is None and code == 'BINDING_AUTHORITY_UNESTABLISHED')
    vb, code = validate(b, None, anchor)
    case('sealed (empty) trust with an anchor: authority UNESTABLISHED',
         vb is None and code == 'BINDING_AUTHORITY_UNESTABLISHED')

    def mutated(fn):
        m = make_binding()
        fn(m)
        return m

    bad = {
        'non-dict': (['x'], 'BINDING_TYPE'),
        'extra key': (mutated(lambda m: m.update(extra=1)), 'BINDING_KEYS'),
        'missing authority': (mutated(lambda m: m.pop('authority')), 'BINDING_KEYS'),
        'schema': (mutated(lambda m: m.update(schema='v0')), 'BINDING_SCHEMA'),
        'commit': (mutated(lambda m: m.update(source_commit='0' * 40)), 'BINDING_SOURCE'),
        'tree': (mutated(lambda m: m.update(source_tree='0' * 40)), 'BINDING_SOURCE'),
        'old plan': (mutated(lambda m: m.update(lane_plan_sha256='0' * 64)), 'BINDING_SOURCE'),
        'relative client': (mutated(lambda m: m['client'].update(path='docker')), 'BINDING_CLIENT'),
        'dotdot client': (mutated(lambda m: m['client'].update(path='/opt/../docker')), 'BINDING_CLIENT'),
        'client sha': (mutated(lambda m: m['client'].update(sha256='A' * 64)), 'BINDING_CLIENT'),
        'client version bool': (mutated(lambda m: m['client'].update(version=True)), 'BINDING_CLIENT'),
        'client extra': (mutated(lambda m: m['client'].update(args='--host')), 'BINDING_CLIENT'),
        'socket long': (mutated(lambda m: m.update(expected_socket='/' + 'a' * 107)), 'BINDING_SOCKET'),
        'socket tcp': (mutated(lambda m: m.update(expected_socket='tcp://1.2.3.4')), 'BINDING_SOCKET'),
        'three classes': (mutated(lambda m: m['classes'].pop('heavy_base_builder')), 'BINDING_CLASSES'),
        'ci_base_builder added': (mutated(lambda m: m['classes'].update(ci_base_builder=m['classes']['ci_direct'])), 'BINDING_CLASSES'),
        'class order': (mutated(lambda m: m.update(classes=dict(reversed(list(m['classes'].items()))))), 'BINDING_CLASSES'),
        'GH_TOKEN env': (mutated(lambda m: m['classes']['ci_direct']['env'].update(GH_TOKEN='x')), 'BINDING_TUPLE'),
        'DOCKER_HOST env': (mutated(lambda m: m['classes']['native_base']['env'].update(DOCKER_HOST='x')), 'BINDING_TUPLE'),
        'DOCKER_CONTEXT env': (mutated(lambda m: m['classes']['heavy_direct']['env'].update(DOCKER_CONTEXT='x')), 'BINDING_TUPLE'),
        'missing TMPDIR': (mutated(lambda m: m['classes']['heavy_direct']['env'].pop('TMPDIR')), 'BINDING_TUPLE'),
        'NUL env': (mutated(lambda m: m['classes']['native_base']['env'].update(PATH='/a\x00b')), 'BINDING_TUPLE'),
        'relative cwd': (mutated(lambda m: m['classes']['native_base'].update(cwd='tree')), 'BINDING_TUPLE'),
        'authority User string': (mutated(lambda m: m['authority'].update(user_permission='User')), 'BINDING_AUTHORITY_SHAPE'),
        'authority MI string': (mutated(lambda m: m['authority'].update(mi_admission='MI')), 'BINDING_AUTHORITY_SHAPE'),
        'authority bool': (mutated(lambda m: m['authority'].update(semantics_review=True)), 'BINDING_AUTHORITY_SHAPE'),
        'authority extra': (mutated(lambda m: m['authority'].update(granted=True)), 'BINDING_AUTHORITY_SHAPE'),
    }
    for name, (binding, want) in bad.items():
        trust = trust_for(make_binding())
        vb, code = validate(binding, trust, anchor)
        case('binding refuses %s' % name, vb is None and code == want, repr(code))
    other = mutated(lambda m: m['classes']['native_base'].update(cwd='/other/tree'))
    vb, code = validate(other, trust_for(make_binding()), anchor)
    case('trusted refs bound to another binding refuse', vb is None and code == 'BINDING_AUTHORITY_UNESTABLISHED')
    unknown = trust_for(b)
    unknown['mi_admission'] = {'f' * 64: independent_digest(b)}
    vb, code = validate(b, unknown, anchor)
    case('unknown MI reference refuses', vb is None and code == 'BINDING_AUTHORITY_UNESTABLISHED')
    vb, code = validate(b, {'user_permission': True}, anchor)
    case('malformed trust refuses', vb is None and code == 'BINDING_TRUST_MALFORMED')
    try:
        ns['ValidatedBinding'](object(), CLIENT, 'x', ())
        forged = True
    except TypeError:
        forged = False
    case('ValidatedBinding cannot be forged outside the validator', not forged)
    host = FakeSys(good_specs())
    result = ns['qualify_attempt']({'client': CLIENT}, host)
    case('unvalidated binding: no spawn', stop_is(result, 'BINDING_UNVALIDATED', None, None, None)
         and not host.popens and result['calls_made'] == 0 and nulls_ok(result))
    case('binding checks touched no host module', not TRIP)


def source_anchor_cases():
    """F1: one anchor formed once; binding values mutated afterwards must refuse."""
    ns, _ = load()
    validate = ns['validate_binding']
    original = make_binding()
    anchor = anchor_for(ns, original)
    codes = []
    vb, code = validate(original, trust_for(original), anchor)
    case('F1 baseline validates under the once-formed anchor', code is None and vb is not None)
    for cls in CLASSES:
        for key in ('HOME', 'PATH', 'TMPDIR'):
            m = make_binding()
            m['classes'][cls]['env'][key] = m['classes'][cls]['env'][key] + 'x'
            same_digest = ns['binding_public_digest'](m) == ns['binding_public_digest'](original)
            vb, code = validate(m, trust_for(m), anchor)
            codes.append(code)
            case('F1 %s %s mutation: same public digest, refused by private anchor' % (cls, key),
                 same_digest and vb is None and code == 'BINDING_SOURCE_TUPLE_MISMATCH', repr(code))
        m = make_binding()
        m['classes'][cls]['cwd'] = '/home/sentinelhome/other/tree'
        vb, code = validate(m, trust_for(m), anchor)
        codes.append(code)
        case('F1 %s cwd mutation with matching public trust: refused by private anchor' % cls,
             vb is None and code == 'BINDING_SOURCE_TUPLE_MISMATCH', repr(code))
    vb, code = validate(original, trust_for(original), anchor)
    case('F1 baseline still validates after the mutation probes', code is None and vb is not None)
    vb, code = validate(original, trust_for(original))
    case('F1 no anchor (sealed none): SOURCE_TUPLE_UNESTABLISHED',
         vb is None and code == 'BINDING_SOURCE_TUPLE_UNESTABLISHED')
    for bogus_name, bogus in (('plain profile dict', profile_for(original)), ('True', True),
                              ('digest string', independent_digest(original))):
        vb, code = validate(original, trust_for(original), bogus)
        case('F1 anchor stand-in %s refused as malformed' % bogus_name,
             vb is None and code == 'BINDING_SOURCE_ANCHOR_MALFORMED', repr(code))
    profile = profile_for(original)
    held = ns['SourceTupleAnchor'](profile)
    profile['ci_direct']['env']['PATH'] = '/changed/after/construction'
    profile['native_base']['cwd'] = '/changed/after/construction'
    vb, code = validate(original, trust_for(original), held)
    case('F1 anchor copies its profile: later profile edits do not change it', code is None and vb is not None)

    class Sneaky(str):
        def __eq__(self, other):
            return True

        __hash__ = str.__hash__

    bad_profiles = []
    p = profile_for(original)
    del p['heavy_direct']
    bad_profiles.append(('missing class', p))
    p = profile_for(original)
    p['native_base']['env']['GH_TOKEN'] = 'x'
    bad_profiles.append(('extra env name', p))
    p = profile_for(original)
    p['native_base']['env']['PATH'] = Sneaky('/x')
    bad_profiles.append(('str subclass value', p))
    p = profile_for(original)
    p['native_base']['cwd'] = 'relative'
    bad_profiles.append(('relative cwd', p))
    for label, p in bad_profiles:
        try:
            ns['SourceTupleAnchor'](p)
            built = True
        except ValueError:
            built = False
        case('F1 anchor construction refuses %s' % label, not built)
    m = make_binding()
    m['classes']['ci_direct']['env']['PATH'] = Sneaky(m['classes']['ci_direct']['env']['PATH'] + 'x')
    vb, code = validate(m, trust_for(make_binding()), anchor)
    case('F1 str-subclass binding value refused before comparison', vb is None and code == 'BINDING_TUPLE', repr(code))
    b = make_binding()
    vb, code = validate(b, trust_for(b), anchor)
    b['classes']['native_base']['env']['PATH'] = '/mutated/after/validation'
    b['classes']['native_base']['cwd'] = '/mutated/after/validation'
    host = FakeSys(good_specs())
    result = ns['qualify_attempt'](vb, host)
    case('F1 spawns use the copied compared values, not later binding edits',
         host.popens and all(p[1] == '/home/sentinelhome/cscb-sched-lanes/run/tree' and p[2] == ENV for p in host.popens)
         and result['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED')
    copies = []
    for fn in (pickle.dumps, copy.copy, copy.deepcopy):
        try:
            fn(anchor)
            copies.append(True)
        except TypeError:
            copies.append(False)
    case('F1 anchor repr redacted; pickle, copy and deepcopy refused',
         repr(anchor) == '<SourceTupleAnchor private>' and copies == [False, False, False])
    case('F1 refusal codes carry no private value', leak_free(codes) and all(c == 'BINDING_SOURCE_TUPLE_MISMATCH' for c in codes))
    case('F1 checks touched no host module', not TRIP)


def success_cases():
    ns, _ = load()
    b = make_binding()
    vb, _ = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
    host = FakeSys(good_specs())
    result = ns['qualify_attempt'](vb, host)
    want_argv = []
    for _phase in range(2):
        for c in CLASSES:
            want_argv.append(((CLIENT, 'context', 'show'), b['classes'][c]['cwd'], ENV))
            want_argv.append(((CLIENT,) + V2_TAIL, b['classes'][c]['cwd'], ENV))
    case('success: exactly 16 calls, exact argv/cwd/env in class order', host.popens == want_argv, repr(host.popens[:2]))
    pids = [e[1] for e in host.events if e[0] == 'wait']
    case('D1 success: post pass follows pre directly, one fixed 16-call sequence',
         pids == list(range(100, 116)) and len(host.popens) == 16)
    case('success: DATA_ONLY_NOT_ADMISSION with null admission fields',
         result['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED' and nulls_ok(result)
         and result['calls_made'] == 16 and result['cleanup'] == 'COMPLETE' and result['stop'] is None)
    case('D1 outward label: qualification pass only, MI confirmation and whole-run stability null',
         result['interval'] == TEMPORAL_SCOPE and result['temporal_scope_confirmed'] is None
         and result['whole_run_stability'] is None)
    case('success: rows are fixed classes only',
         result['rows'] == [{'class': c, 'context_syntax': 'VALID', 'endpoint': 'LOCAL_MATCH', 'pre_post': 'STABLE'}
                            for c in CLASSES])
    case('success: no private value in output', leak_free(result))
    case('success: no kill sent', not [e for e in host.events if e[0] == 'killpg'])
    case('success: every pipe closed', sum(1 for e in host.events if e[0] == 'close') == 32)
    case('success: no host module touched', not TRIP)


def budget_cases():
    ns, _ = load()
    budget = ns['_Budget'](16)
    takes = [budget.take() for _ in range(17)]
    case('budget allows 16 and refuses the 17th', takes == [True] * 16 + [False])
    b = make_binding()
    vb, _ = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
    host = FakeSys(good_specs())
    spent = ns['_Budget'](0)
    outcome, spawned = ns['_one_call'](host, spent, vb, '/cwd', ENV, 'V1')
    case('exhausted budget refuses before spawn', outcome.fail == 'BUDGET_EXCEEDED' and not spawned and not host.popens)
    try:
        ns['exact_argv'](CLIENT, 'V3')
        extra = True
    except ValueError:
        extra = False
    case('no third argv vector exists', not extra)


def stream_cases():
    out, host = bounded(spec(out=b'x' * 4096))
    case('stdout 4096 bytes accepted', out.fail is None)
    out, host = bounded(spec(out=b'x' * 4097))
    case('stdout 4097 bytes: STDOUT_CAP', out.fail == 'STDOUT_CAP' and host.max_request <= 4097
         and host.max_buffered.get(1001, 0) <= 4097)
    # Corrected oracles (F3): any stderr byte is the first observed failure, so
    # 4096 and 4097 stderr bytes both stop STDERR_NONEMPTY at the first read,
    # before exit, with the read request still bounded by the pipe cap.
    out, host = bounded(spec(out=b'', err=b'e' * 4096))
    case('stderr 4096 bytes: first-byte STDERR_NONEMPTY before exit, bounded read',
         out.fail == 'STDERR_NONEMPTY' and host.max_request <= 4097 and host.max_buffered.get(1002, 0) <= 4096
         and host.now < 0.5 and [e for e in host.events if e[0] == 'killpg'] == [('killpg', 100, 9)])
    out, host = bounded(spec(out=b'', err=b'e' * 4097))
    case('stderr 4097 bytes: first-byte STDERR_NONEMPTY (not a later STDERR_CAP), bounded read',
         out.fail == 'STDERR_NONEMPTY' and host.max_request <= 4097 and host.max_buffered.get(1002, 0) <= 4096
         and out.cleanup == 'COMPLETE')
    out, host = bounded(spec(out=b'', err_chunks=[(0.125, b'e')], t_eof=1.5, t_exit=1.75))
    case('one stderr byte stops at once (0.125 s), not at exit',
         out.fail == 'STDERR_NONEMPTY' and host.now < 1.5 and out.cleanup == 'COMPLETE')
    out, host = bounded(spec(out=b'x' * 5000), overread=True)
    case('read returning more bytes than requested: BACKEND_ERROR, owned group killed',
         out.fail == 'BACKEND_ERROR' and [e for e in host.events if e[0] == 'killpg'] == [('killpg', 100, 9)])
    chunks = [(0.125 * (i + 1), b'y' * 1000) for i in range(5)]
    out, host = bounded(spec(chunks=chunks, t_eof=0.75, t_exit=0.875))
    case('chunked stdout over time crossing cap stops at first excess chunk',
         out.fail == 'STDOUT_CAP' and host.max_buffered.get(1001, 0) <= 4097 and host.now <= 0.625 + 1.0)
    huge, host = bounded(spec(out=b'z' * 100000))
    case('100000-byte burst never buffered past cap+1', huge.fail == 'STDOUT_CAP' and host.max_buffered[1001] == 4097)
    chunks = [(0.125 * (i + 1), b'y' * 512) for i in range(8)]
    out, host = bounded(spec(chunks=chunks, t_eof=1.25, t_exit=1.5))
    case('chunked exactly 4096 bytes accepted', out.fail is None and len(out.stdout._raw) == 4096)


def deadline_cases():
    out, host = bounded(spec(t_out=1.5, t_eof=1.75, t_exit=1.9375))
    case('completion before 2 s accepted', out.fail is None)
    out, host = bounded(spec(t_out=0.25, t_eof=0.25, t_exit=2.0))
    case('exit exactly at 2 s: DEADLINE', out.fail == 'DEADLINE' and not host.violations)
    out, host = bounded(spec(t_out=2.0, t_eof=2.0, t_exit=2.0))
    case('output exactly at 2 s: DEADLINE', out.fail == 'DEADLINE')
    out, host = bounded(spec(t_out=0.25, t_eof=5.0, t_exit=5.0))
    kills = [e for e in host.events if e[0] == 'killpg']
    case('open pipe past deadline: DEADLINE, own group SIGKILLed, reaped',
         out.fail == 'DEADLINE' and kills == [('killpg', 100, 9)] and host.procs[0].reaped and out.cleanup == 'COMPLETE')
    case('deadline is global across chunks (no reset per read)', host.now <= 2.0 + 1.0 + 1e-9)
    chunks = [(0.5 * (i + 1), b'a') for i in range(6)]
    out, host = bounded(spec(chunks=chunks, t_eof=3.5, t_exit=3.5))
    case('slow trickle output stops at the 2 s global deadline', out.fail == 'DEADLINE' and not host.violations)
    # F2: the budget starts before popen, so spawn time counts.
    out, host = bounded(spec(), spawn_delay={0: 2.25})
    case('F2 spawn returning at 2.25 s: DEADLINE, no success, owned group killed, cleanup COMPLETE',
         out.fail == 'DEADLINE' and out.stdout is None and out.cleanup == 'COMPLETE'
         and [e for e in host.events if e[0] == 'killpg'] == [('killpg', 100, 9)]
         and not [e for e in host.events if e[0] == 'select'])
    out, host = bounded(spec(), spawn_delay={0: 2.0})
    case('F2 spawn returning at exactly 2 s: DEADLINE', out.fail == 'DEADLINE' and out.stdout is None)
    out, host = bounded(spec(t_out=0.25, t_eof=0.25, t_exit=0.5), spawn_delay={0: 1.5})
    case('F2 spawn 1.5 s + exit 0.5 s reaches 2 s total: DEADLINE', out.fail == 'DEADLINE' and not host.violations)
    out, host = bounded(spec(t_out=0.25, t_eof=0.25, t_exit=0.5), spawn_delay={0: 1.0})
    selects = [e[1] for e in host.events if e[0] == 'select']
    case('F2 spawn 1.0 s + exit 0.5 s: success, first select bounded by the remaining 1.0 s',
         out.fail is None and selects and selects[0] <= 1.0 + 1e-9)
    out, host = bounded(spec(), spawn_delay={0: 2.25}, kill='perm')
    case('F2 late spawn with failed kill keeps DEADLINE first, cleanup INCOMPLETE',
         out.fail == 'DEADLINE' and out.cleanup == 'INCOMPLETE')
    result, host, _ = attempt(good_specs(), spawn_delay={3: 2.25})
    case('F2 late spawn inside an attempt stops DEADLINE at that call, no further spawn',
         stop_is(result, 'DEADLINE', 'pre', 'ci_direct', 'V2') and len(host.popens) == 4)


def failure_cases():
    cls_index = {c: i for i, c in enumerate(CLASSES)}

    def at(index, replacement, **fake):
        specs = good_specs()
        specs[index] = replacement
        return attempt(specs, **fake)

    table = [
        ('nonzero exit', spec(code=1), 'NONZERO_EXIT'),
        ('signaled exit', spec(code=-15), 'SIGNALED'),
        ('stderr nonempty', spec(err=b'sentinel warning\n'), 'STDERR_NONEMPTY'),
        ('V1 invalid UTF-8', spec(out=b'\xff\xfe\n'), 'STDOUT_NOT_UTF8'),
        ('V1 no newline', spec(out=b'ctx'), 'STDOUT_SHAPE'),
        ('V1 two lines', spec(out=b'a\nb\n'), 'STDOUT_SHAPE'),
        ('V1 CRLF', spec(out=b'ctx\r\n'), 'STDOUT_SHAPE'),
        ('V1 bad syntax space', spec(out=b'my ctx\n'), 'CONTEXT_SYNTAX'),
        ('V1 bad syntax leading dash', spec(out=b'-ctx\n'), 'CONTEXT_SYNTAX'),
        ('V1 name 65 chars', spec(out=b'a' * 65 + b'\n'), 'CONTEXT_SYNTAX'),
        ('V1 empty', spec(out=b'\n'), 'CONTEXT_SYNTAX'),
    ]
    for name, sp, want in table:
        result, host, _ = at(2, sp)
        case('STOP %s at ci_direct pre V1' % name,
             stop_is(result, want, 'pre', 'ci_direct', 'V1') and len(host.popens) == 3
             and result['calls_made'] == 3 and nulls_ok(result) and leak_free(result), repr(result['stop']))
    v2 = [
        ('V2 invalid UTF-8', spec(out=b'"unix://\xff"\n'), 'STDOUT_NOT_UTF8'),
        ('V2 invalid JSON', spec(out=b'unix:///run/x\n'), 'ENDPOINT_JSON'),
        ('V2 trailing JSON garbage', spec(out=ENDPOINT[:-1] + b' x\n'), 'ENDPOINT_JSON'),
        ('V2 NaN', spec(out=b'NaN\n'), 'ENDPOINT_JSON'),
        ('V2 JSON number', spec(out=b'5\n'), 'ENDPOINT_NOT_STRING'),
        ('V2 JSON null', spec(out=b'null\n'), 'ENDPOINT_NOT_STRING'),
        ('V2 tcp endpoint', spec(out=b'"tcp://10.0.0.1:2375"\n'), 'ENDPOINT_OTHER'),
        ('V2 other unix socket', spec(out=b'"unix:///var/run/sentinel-other.sock"\n'), 'ENDPOINT_OTHER'),
        ('V2 socket prefix only', spec(out=('"unix://' + SOCKET + 'x"\n').encode()), 'ENDPOINT_OTHER'),
        ('V2 no newline', spec(out=ENDPOINT[:-1]), 'STDOUT_SHAPE'),
    ]
    for name, sp, want in v2:
        result, host, _ = at(5, sp)
        case('STOP %s at heavy_direct pre V2' % name,
             stop_is(result, want, 'pre', 'heavy_direct', 'V2') and len(host.popens) == 6
             and leak_free(result), repr(result['stop']))
    specs = good_specs()
    specs[8 + 2] = spec(out=b'ctxsentinel-b\n')
    result, host, _ = attempt(specs)
    case('STOP CONTEXT_CHANGED post ci_direct V1',
         stop_is(result, 'CONTEXT_CHANGED', 'post', 'ci_direct', 'V1') and len(host.popens) == 11 and leak_free(result))
    specs = good_specs()
    specs[8 + 7] = spec(out=('"unix:\\/\\/' + SOCKET.replace('/', '\\/') + '"\n').encode())
    result, host, _ = attempt(specs)
    case('STOP ENDPOINT_CHANGED (same decoded value, different private bytes)',
         stop_is(result, 'ENDPOINT_CHANGED', 'post', 'heavy_base_builder', 'V2') and len(host.popens) == 16
         and leak_free(result))
    # D1: the former interval-callback cases become before-spawn rejection controls.
    invoked = []

    def boom():
        invoked.append('boom')
        raise RuntimeError('sentinel interval')

    def native_like():
        invoked.append('native')
        return True

    supplied = [('False callback', (lambda: invoked.append('f') or False,), {}),
                ('exception callback', (boom,), {}),
                ('truthy non-True callback', (lambda: invoked.append('y') or 'yes',), {}),
                ('True callback (old success form)', (native_like,), {}),
                ('explicit None', (None,), {}),
                ('keyword interval', (), {'interval': native_like})]
    for label, args, kwargs in supplied:
        ns, _ = load()
        b = make_binding()
        vb, _ = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
        host = FakeSys(good_specs())
        result = ns['qualify_attempt'](vb, host, *args, **kwargs)
        case('D1 supplied %s rejected before any spawn' % label,
             stop_is(result, 'EXTERNAL_INTERVAL_REJECTED', None, None, None) and not host.popens
             and result['calls_made'] == 0 and nulls_ok(result) and leak_free(result))
    case('D1 no supplied callback was ever invoked', invoked == [])
    # F3: Root's timed competing-output regression.
    specs = good_specs()
    specs[0] = spec(chunks=[(0.4, b'x' * 5000)], err_chunks=[(0.1, b'sentinel warning\n')], t_eof=9.0, t_exit=9.0)
    result, host, _ = attempt(specs)
    case('F3 stderr at 0.1 s then stdout overflow at 0.4 s: STDERR_NONEMPTY wins',
         stop_is(result, 'STDERR_NONEMPTY', 'pre', 'native_base', 'V1') and host.max_buffered.get(1001, 0) == 0
         and result['cleanup'] == 'COMPLETE' and leak_free(result), repr(result['stop']))
    specs = good_specs()
    specs[0] = spec(chunks=[(0.5 * (i + 1), b'a') for i in range(6)], err_chunks=[(1.875, b'e')], t_eof=9.0, t_exit=9.0)
    result, host, _ = attempt(specs)
    case('F3 stderr at 1.875 s beats the later 2 s deadline', stop_is(result, 'STDERR_NONEMPTY', 'pre', 'native_base', 'V1'))
    specs = good_specs()
    specs[0] = spec(chunks=[(0.1, b'x' * 5000)], err_chunks=[(0.4, b'e')], t_eof=9.0, t_exit=9.0)
    result, host, _ = attempt(specs)
    case('F3 reverse order: stdout overflow at 0.1 s beats stderr at 0.4 s',
         stop_is(result, 'STDOUT_CAP', 'pre', 'native_base', 'V1'))
    specs = good_specs()
    specs[0] = spec(chunks=[(0.1, b'x' * 5000)], err_chunks=[(0.1, b'e')], t_eof=9.0, t_exit=9.0)
    result, host, _ = attempt(specs, kill='perm')
    case('F3 first failure survives failed cleanup (kill denied): INCOMPLETE recorded, code kept',
         result['stop']['code'] in ('STDOUT_CAP', 'STDERR_NONEMPTY') and result['cleanup'] == 'INCOMPLETE')
    result, host, _ = attempt(good_specs(), popen_raises_at=4)
    case('STOP SPAWN_FAILED, no retry, no kill',
         stop_is(result, 'SPAWN_FAILED', 'pre', 'heavy_direct', 'V1') and len(host.popens) == 5
         and not [e for e in host.events if e[0] == 'killpg'] and leak_free(result))
    result, host, _ = attempt(good_specs(), read_raises=True)
    case('read exception: BACKEND_ERROR, owned group killed, no leak',
         stop_is(result, 'BACKEND_ERROR', 'pre', 'native_base', 'V1') and leak_free(result)
         and [e for e in host.events if e[0] == 'killpg'] == [('killpg', 100, 9)])
    result, host, _ = attempt(good_specs(), select_raises=True)
    case('selector exception: BACKEND_ERROR', stop_is(result, 'BACKEND_ERROR', 'pre', 'native_base', 'V1'))
    _ = cls_index


def cleanup_cases():
    hang = spec(t_out=0.25, t_eof=9.0, t_exit=9.0)

    def run(**fake):
        specs = good_specs()
        specs[1] = hang
        return attempt(specs, **fake)

    result, host, _ = run(kill='perm')
    case('kill PermissionError: first failure DEADLINE preserved, cleanup INCOMPLETE',
         stop_is(result, 'DEADLINE', 'pre', 'native_base', 'V2') and result['cleanup'] == 'INCOMPLETE'
         and len(host.popens) == 2 and leak_free(result))
    result, host, _ = run(kill='ignore')
    waits = [e for e in host.events if e[0] == 'wait' and e[1] == 101]
    case('kill ignored: bounded cleanup wait then INCOMPLETE, DEADLINE preserved',
         stop_is(result, 'DEADLINE', 'pre', 'native_base', 'V2') and result['cleanup'] == 'INCOMPLETE'
         and waits and waits[-1][2] == 1.0)
    result, host, _ = run(kill='esrch')
    case('kill ESRCH tolerated, still bounded reap attempt', stop_is(result, 'DEADLINE', 'pre', 'native_base', 'V2'))
    result, host, _ = run(close_raises=101)
    case('close failure after DEADLINE: first failure preserved, INCOMPLETE',
         stop_is(result, 'DEADLINE', 'pre', 'native_base', 'V2') and result['cleanup'] == 'INCOMPLETE')
    result, host, _ = attempt(good_specs(), close_raises=True)
    case('close failure on a clean call: CLEANUP_INCOMPLETE stop',
         stop_is(result, 'CLEANUP_INCOMPLETE', 'pre', 'native_base', 'V1') and result['cleanup'] == 'INCOMPLETE'
         and len(host.popens) == 1)
    result, host, _ = attempt(good_specs(), selector_close_raises=True)
    case('selector close failure: CLEANUP_INCOMPLETE stop', stop_is(result, 'CLEANUP_INCOMPLETE', 'pre', 'native_base', 'V1'))
    orphan = spec(t_out=0.25, t_eof=9.0, t_exit=0.5)
    out, host = bounded(orphan)
    case('leader exited but unreaped while pipe held: own group SIGKILLed (pid still reserved)',
         out.fail == 'DEADLINE' and [e for e in host.events if e[0] == 'killpg'] == [('killpg', 100, 9)]
         and out.cleanup == 'COMPLETE')
    ns, _ = load()
    host = FakeSys([spec()])
    proc = host.popen((CLIENT, 'context', 'show'), '/cwd', ENV)
    state, interrupt = ns['_cleanup'](host, proc, None, ['stdout'], True)
    case('after reap: no signal, open pipe reported INCOMPLETE',
         state == 'INCOMPLETE' and interrupt is None and not [e for e in host.events if e[0] == 'killpg'])
    host = FakeSys([spec()])
    proc = host.popen((CLIENT, 'context', 'show'), '/cwd', ENV)
    state, interrupt = ns['_cleanup'](host, proc, None, [], True)
    case('after reap with pipes at EOF: no signal, COMPLETE',
         state == 'COMPLETE' and interrupt is None and not [e for e in host.events if e[0] == 'killpg'])
    specs = good_specs()
    specs[0] = spec(out=b'x' * 5000, t_eof=9.0, t_exit=9.0)
    result, host, _ = attempt(specs, kill='perm')
    case('cap stop with failed kill keeps STDOUT_CAP', stop_is(result, 'STDOUT_CAP', 'pre', 'native_base', 'V1')
         and result['cleanup'] == 'INCOMPLETE')


def temporal_scope_cases():
    ns, _ = load()
    b = make_binding()
    view = ns['_public_view'](b)
    case('D1 temporal-scope constant bound in the public authority view',
         view.get('temporal_scope') == TEMPORAL_SCOPE and ns['TEMPORAL_SCOPE'] == TEMPORAL_SCOPE)
    old_view = dict(view)
    del old_view['temporal_scope']
    old_digest = hashlib.sha256(json.dumps(old_view, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    old_trust = {k: {b['authority'][k]: old_digest} for k in KINDS}
    vb, code = ns['validate_binding'](b, old_trust, anchor_for(ns, b))
    case('D1 trust formed over a view without the temporal scope refuses',
         vb is None and code == 'BINDING_AUTHORITY_UNESTABLISHED')
    dumped = json.dumps(view, sort_keys=True)
    case('D1 public view holds env names only, no env values',
         all(set(r) == {'cwd', 'env_names'} for r in view['classes'].values())
         and ENV['PATH'] not in dumped and ENV['TMPDIR'] not in dumped and '"HOME":' not in dumped)
    case('D1 checks touched no host module', not TRIP)


def privacy_cases():
    ns, _ = load()
    private = ns['_Private'](CTX)
    try:
        pickle.dumps(private)
        pickled = True
    except Exception:
        pickled = False
    case('private bytes repr redacted and unpicklable', repr(private) == '<private>' and not pickled)
    b = make_binding()
    vb, _ = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
    try:
        pickle.dumps(vb)
        pickled = True
    except Exception:
        pickled = False
    case('validated binding repr redacted and unpicklable', repr(vb) == '<ValidatedBinding private>' and not pickled)
    case('privacy checks touched no host module', not TRIP)


# ------------------------------------------------- F4 controlled interruption

PRIVATE_MARKS = (b'ctxsentinel', SOCKET.encode())


def _holds_private(value, depth=0):
    if isinstance(value, (bytes, bytearray)):
        return any(mark in value for mark in PRIVATE_MARKS)
    kind = type(value).__name__
    if kind == '_Private':
        return _holds_private(value._raw, depth + 1)
    if kind == 'CallOutcome':
        return _holds_private(value.stdout, depth + 1)
    if depth < 3 and isinstance(value, dict):
        return any(_holds_private(v, depth + 1) for v in value.values())
    if depth < 3 and isinstance(value, (list, tuple)):
        return any(_holds_private(v, depth + 1) for v in value)
    return False


def private_in_traceback(exc):
    """Target frames (diagnostic.py) on the escaping traceback holding child stdout bytes."""
    found = []
    tb = exc.__traceback__
    while tb is not None:
        frame = tb.tb_frame
        if frame.f_code.co_filename == 'diagnostic.py':
            found += [(frame.f_code.co_name, k) for k, v in frame.f_locals.items() if _holds_private(v)]
        tb = tb.tb_next
    return found


def catch_interrupt(fn):
    try:
        fn()
    except (KeyboardInterrupt, SystemExit) as exc:
        return exc
    return None


def bounded_interrupt(spec_one, raise_on, **fake):
    ns, _ = load()
    host = FakeSys([spec_one], raise_on=raise_on, **fake)
    exc = catch_interrupt(lambda: ns['run_bounded'](host, (CLIENT, 'context', 'show'), '/cwd', dict(ENV)))
    return exc, host


def ev(host, kind):
    return [e for e in host.events if e[0] == kind]


def rethrown_clean(exc, host):
    """The injected interruption object itself, with no chained context and no private frame data."""
    return (exc is not None and bool(host.raised) and exc is host.raised[0] and exc.__context__ is None
            and exc.__cause__ is None and not private_in_traceback(exc) and SECRET_WORD not in repr(exc.args))


def owned_cleanup_done(host, pid=100, killed=True, selector=True, selector_closes=None):
    kills = ev(host, 'killpg')
    waits = [e for e in ev(host, 'wait') if e[1] == pid and e[2] == 1.0]
    closes = [e for e in ev(host, 'close') if e[1] == pid]
    signal_ok = (kills == [('killpg', pid, 9)] and len(waits) == 1) if killed else (not kills and not waits)
    return (signal_ok and closes == [('close', pid, 'stdout'), ('close', pid, 'stderr')]
            and len(ev(host, 'selector_close')) == (selector_closes if selector_closes is not None
                                                   else (1 if selector else 0)))


def interrupt_cases():
    KI = KeyboardInterrupt

    def exit7():
        return SystemExit(7)

    clean = spec(out=CTX, t_out=0.25, t_eof=0.75, t_exit=1.0)
    hang = spec(t_out=0.25, t_eof=9.0, t_exit=9.0)
    exc, host = bounded_interrupt(clean, {'monotonic#2': KI})
    case('F4 KeyboardInterrupt immediately after owned spawn: owned group killed, bounded wait, both pipes closed, rethrown',
         rethrown_clean(exc, host) and type(exc) is KI and owned_cleanup_done(host, selector=False)
         and len(host.popens) == 1, repr(host.events))
    exc, host = bounded_interrupt(clean, {'selector#1': KI})
    case('F4 interruption creating the selector: owned cleanup, rethrown',
         rethrown_clean(exc, host) and owned_cleanup_done(host, selector=False))
    exc, host = bounded_interrupt(clean, {'set_nonblocking#2': KI})
    case('F4 interruption during pipe setup: selector closed too, rethrown',
         rethrown_clean(exc, host) and owned_cleanup_done(host))
    exc, host = bounded_interrupt(clean, {'select#1': exit7})
    case('F4 SystemExit(7) in select: same object and exit code rethrown after owned cleanup',
         rethrown_clean(exc, host) and type(exc) is SystemExit and exc.code == 7 and owned_cleanup_done(host))
    exc, host = bounded_interrupt(clean, {'read#2': KI})
    case('F4 interruption after stdout bytes were read: rethrown with no private bytes in target frames',
         rethrown_clean(exc, host) and owned_cleanup_done(host) and host.max_buffered.get(1001) == len(CTX),
         repr(private_in_traceback(exc) if exc else None))
    exc, host = bounded_interrupt(clean, {'wait#1': exit7})
    case('F4 SystemExit in the exit wait (child unreaped): owned group killed, rethrown, no outcome',
         rethrown_clean(exc, host) and exc.code == 7 and owned_cleanup_done(host))
    exc, host = bounded_interrupt(clean, {'popen#1': KI})
    case('F4 boundary: interruption inside popen (no owned child returned) propagates with no signal or close',
         exc is not None and exc is host.raised[0] and not ev(host, 'killpg') and not ev(host, 'close'))
    exc, host = bounded_interrupt(clean, {'monotonic#1': KI})
    case('F4 boundary: interruption before spawn propagates, nothing spawned',
         exc is not None and not host.popens and not ev(host, 'killpg'))
    # Cleanup-step interruptions: every remaining step still runs once.
    exc, host = bounded_interrupt(hang, {'killpg#1': KI})
    case('F4 interruption in cleanup kill after DEADLINE: bounded wait and both closes still run, rethrown',
         rethrown_clean(exc, host) and owned_cleanup_done(host))
    exc, host = bounded_interrupt(hang, {'wait#1': exit7})
    case('F4 SystemExit in the cleanup wait: selector and both pipes still closed, rethrown',
         rethrown_clean(exc, host) and exc.code == 7 and owned_cleanup_done(host))
    exc, host = bounded_interrupt(clean, {'close_stdout#1': KI})
    case('F4 interruption closing stdout on a reaped clean call: stderr still closed, no signal, rethrown',
         rethrown_clean(exc, host) and owned_cleanup_done(host, killed=False))
    exc, host = bounded_interrupt(clean, {'close_stderr#1': exit7})
    case('F4 SystemExit closing stderr after a clean exit: rethrown, never a success outcome',
         rethrown_clean(exc, host) and exc.code == 7 and owned_cleanup_done(host, killed=False))
    exc, host = bounded_interrupt(clean, {'selector_close#1': KI})
    case('F4 interruption closing the selector: both pipes still closed, rethrown',
         rethrown_clean(exc, host) and owned_cleanup_done(host, killed=False))
    exc, host = bounded_interrupt(clean, {'read#2': KI, 'killpg#1': exit7})
    case('F4 body interruption then a second one in cleanup kill: the first is rethrown, remaining steps run',
         rethrown_clean(exc, host) and type(exc) is KI and len(host.raised) == 2 and owned_cleanup_done(host))
    # Through the engine: the third call is interrupted in its exit wait.
    ns, _ = load()
    b = make_binding()
    vb, _ = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
    host = FakeSys(good_specs(), raise_on={'wait#3': KI})
    exc = catch_interrupt(lambda: ns['qualify_attempt'](vb, host))
    case('F4 engine: interruption in call 3 is rethrown (no STOP/success), call 3 owned group cleaned, no 4th spawn',
         rethrown_clean(exc, host) and len(host.popens) == 3 and owned_cleanup_done(host, pid=102, selector_closes=3),
         repr(private_in_traceback(exc) if exc else None))
    case('F4 checks touched no host module', not TRIP)
    real_sys_interrupt_cases()


class FakeRealPipe:
    def __init__(self, fd, name, log):
        self.fd = fd
        self.name = name
        self.log = log

    def fileno(self):
        return self.fd

    def close(self):
        self.log.append(('close', self.name))


class FakeChild:
    def __init__(self, mode, log, timeout_error):
        self.mode = mode
        self.log = log
        self.timeout_error = timeout_error
        self.pid = 4242
        self.returncode = None
        self.killed = False
        self.stdout = FakeRealPipe(51, 'stdout', log)
        self.stderr = FakeRealPipe(52, 'stderr', log)

    def wait(self, timeout=None):
        self.log.append(('wait', timeout))
        if self.returncode is not None:
            return self.returncode
        if self.mode == 'ki_reaped':
            # Mirrors stdlib Popen.wait: on KeyboardInterrupt it waits briefly, may reap, then re-raises.
            self.mode = 'done'
            self.returncode = 0
            raise KeyboardInterrupt()
        if self.mode == 'ki_unreaped':
            self.mode = 'stuck'
            raise KeyboardInterrupt()
        if self.mode == 'stuck' and not self.killed:
            raise self.timeout_error()
        self.returncode = -9 if self.killed else 0
        return self.returncode


def fake_host_modules(mode, log):
    import types
    children = []

    class TimeoutExpired(Exception):
        pass

    def popen(argv, **kwargs):
        log.append(('popen', tuple(argv)))
        children.append(FakeChild(mode, log, TimeoutExpired))
        return children[-1]

    queues = {51: [CTX, b''], 52: [b'']}

    def read(fd, size):
        return queues[fd].pop(0)

    def killpg(pgid, sig):
        log.append(('os.killpg', pgid, sig))
        children[-1].killed = True

    class Selector:
        def __init__(self):
            self.fds = []

        def register(self, fd, _event):
            self.fds.append(fd)

        def unregister(self, fd):
            self.fds.remove(fd)

        def select(self, _timeout):
            return [(types.SimpleNamespace(fd=fd), 1) for fd in list(self.fds)]

        def close(self):
            log.append(('selector_close',))

    return {
        'os': types.SimpleNamespace(set_blocking=lambda fd, flag: None, read=read, killpg=killpg),
        'selectors': types.SimpleNamespace(EVENT_READ=1, DefaultSelector=Selector),
        'signal': types.SimpleNamespace(SIGKILL=9),
        'subprocess': types.SimpleNamespace(Popen=popen, DEVNULL=-3, PIPE=-1, TimeoutExpired=TimeoutExpired),
        'time': types.SimpleNamespace(monotonic=lambda: 0.0),
    }


def real_sys_run(mode):
    log = []
    FAKE_MODULES.clear()
    FAKE_MODULES.update(fake_host_modules(mode, log))
    try:
        ns, _ = load()
        sysif = ns['RealSys']()
        box = []
        exc = catch_interrupt(lambda: box.append(ns['run_bounded'](sysif, (CLIENT, 'context', 'show'), '/cwd', dict(ENV))))
    finally:
        FAKE_MODULES.clear()
    return exc, (box[0] if box else None), log


def real_sys_interrupt_cases():
    closes = [('close', 'stdout'), ('close', 'stderr')]
    exc, out, log = real_sys_run('ok')
    case('F4 RealSys over fake host modules: clean call succeeds, no signal, both pipes closed',
         exc is None and out is not None and out.fail is None and out.cleanup == 'COMPLETE'
         and not [e for e in log if e[0] == 'os.killpg'] and [e for e in log if e[0] == 'close'] == closes
         and not TRIP, repr(log))
    exc, out, log = real_sys_run('ki_reaped')
    case('F4 RealSys: KeyboardInterrupt after Popen.wait reaped the leader: no group signal, pipes closed, rethrown',
         type(exc) is KeyboardInterrupt and out is None and not [e for e in log if e[0] == 'os.killpg']
         and ('wait', 1.0) in log and [e for e in log if e[0] == 'close'] == closes
         and not private_in_traceback(exc), repr(log))
    exc, out, log = real_sys_run('ki_unreaped')
    case('F4 RealSys: KeyboardInterrupt with the leader unreaped: owned group SIGKILLed, bounded reap, pipes closed, rethrown',
         type(exc) is KeyboardInterrupt and out is None and [e for e in log if e[0] == 'os.killpg'] == [('os.killpg', 4242, 9)]
         and ('wait', 1.0) in log and [e for e in log if e[0] == 'close'] == closes, repr(log))
    case('F4 RealSys checks imported only the fake host modules', not TRIP)

# ------------------------------------------------- S2 one-shot binding

def fresh_vb(ns):
    """A fresh validated synthetic fixture for each independent case."""
    b = make_binding()
    vb, code = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
    assert code is None, code
    return b, vb


def reuse_refused(ns, vb):
    host = FakeSys(good_specs())
    result = ns['qualify_attempt'](vb, host)
    return (stop_is(result, 'BINDING_CONSUMED', None, None, None) and not host.popens
            and result['calls_made'] == 0 and result['cleanup'] == 'NOT_NEEDED' and nulls_ok(result)
            and leak_free(result) and not ev(host, 'killpg'))


def consume_cases():
    ns, _ = load()
    _, vb = fresh_vb(ns)
    host = FakeSys(good_specs())
    first = ns['qualify_attempt'](vb, host)
    case('S2 valid 16-call attempt succeeds once',
         first['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED' and len(host.popens) == 16)
    case('S2 valid16calls then reuse of the same ValidatedBinding: BINDING_CONSUMED before any spawn',
         reuse_refused(ns, vb))
    case('S2 a third use is still refused before any spawn', reuse_refused(ns, vb))
    _, vb = fresh_vb(ns)
    specs = good_specs()
    specs[2] = spec(code=1)
    host = FakeSys(specs)
    first = ns['qualify_attempt'](vb, host)
    case('S2 first attempt fails NONZERO_EXIT at call 3',
         stop_is(first, 'NONZERO_EXIT', 'pre', 'ci_direct', 'V1') and len(host.popens) == 3)
    case('S2 firstfailure then reuse: BINDING_CONSUMED before any spawn', reuse_refused(ns, vb))
    _, vb = fresh_vb(ns)
    host = FakeSys(good_specs(), popen_raises_at=0)
    first = ns['qualify_attempt'](vb, host)
    case('S2 first attempt SPAWN_FAILED at call 1 then reuse refused before any spawn',
         stop_is(first, 'SPAWN_FAILED', 'pre', 'native_base', 'V1') and reuse_refused(ns, vb))
    _, vb = fresh_vb(ns)
    host = FakeSys(good_specs(), raise_on={'wait#3': KeyboardInterrupt})
    exc = catch_interrupt(lambda: ns['qualify_attempt'](vb, host))
    case('S2 interrupted first attempt (rethrown) then reuse refused before any spawn',
         exc is not None and len(host.popens) == 3 and reuse_refused(ns, vb))
    _, vb = fresh_vb(ns)
    invoked = []
    host = FakeSys(good_specs())
    rejected = ns['qualify_attempt'](vb, host, lambda: invoked.append('cb'))
    case('S2 an external callback is refused without execution and is not an accepted attempt',
         stop_is(rejected, 'EXTERNAL_INTERVAL_REJECTED', None, None, None) and not host.popens and not invoked)
    host = FakeSys(good_specs())
    first = ns['qualify_attempt'](vb, host)
    case('S2 the binding is consumed by the first accepted attempt, not by the refused callback',
         first['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED' and len(host.popens) == 16)
    host = FakeSys(good_specs())
    again = ns['qualify_attempt'](vb, host, lambda: invoked.append('cb2'))
    case('S2 an external callback on a consumed binding is still refused without execution',
         stop_is(again, 'EXTERNAL_INTERVAL_REJECTED', None, None, None) and not host.popens and not invoked)
    case('S2 consumed binding refuses after the callback probes', reuse_refused(ns, vb))
    b, vb = fresh_vb(ns)
    ns['qualify_attempt'](vb, FakeSys(good_specs()))
    vb2, code = ns['validate_binding'](b, trust_for(b), anchor_for(ns, b))
    host = FakeSys(good_specs())
    second = ns['qualify_attempt'](vb2, host)
    case('S2 boundary (documented): a new validator object is a new per-object attempt, not durable once-only',
         code is None and vb2 is not vb and second['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED'
         and reuse_refused(ns, vb))
    case('S2 checks touched no host module', not TRIP)


# --------------------------------- S3 private values on the rethrow traceback

PRIVATE_TEXT = (SECRET_WORD,)
PRIVATE_BYTES = (b'ctxsentinel', SOCKET.encode(), SECRET_WORD.encode())


def _deep_private(value, seen, depth=0):
    """Any reachable str/bytes holding a sentinel (env values, cwd, socket, client stdout)."""
    if depth > 8 or id(value) in seen:
        return False
    seen.add(id(value))
    if isinstance(value, str):
        return any(mark in value for mark in PRIVATE_TEXT)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return any(mark in bytes(value) for mark in PRIVATE_BYTES)
    if isinstance(value, BaseException):
        return _deep_private(value.args, seen, depth + 1)
    if isinstance(value, (type, type(len), type(_deep_private), type(sys))) or callable(value) and not hasattr(value, '__dict__'):
        return False
    if isinstance(value, dict):
        return any(_deep_private(k, seen, depth + 1) or _deep_private(v, seen, depth + 1) for k, v in value.items())
    if isinstance(value, (list, tuple, set, frozenset)):
        return any(_deep_private(v, seen, depth + 1) for v in value)
    if type(value).__name__ == 'function':
        return False
    slots = []
    for klass in type(value).__mro__:
        names = getattr(klass, '__slots__', ())
        slots += [names] if isinstance(names, str) else list(names)
    for name in slots:
        try:
            if _deep_private(object.__getattribute__(value, name), seen, depth + 1):
                return True
        except AttributeError:
            pass
    held = getattr(value, '__dict__', None)
    return isinstance(held, dict) and _deep_private(held, seen, depth + 1)


def frames_holding_private(exc):
    found = []
    tb = exc.__traceback__ if exc is not None else None
    while tb is not None:
        frame = tb.tb_frame
        if frame.f_code.co_filename == 'diagnostic.py':
            for key, value in frame.f_locals.items():
                if key == 'stop':
                    continue
                if _deep_private(value, set()):
                    found.append('%s.%s' % (frame.f_code.co_name, key))
        tb = tb.tb_next
    return found


def target_frames(exc):
    names = []
    tb = exc.__traceback__ if exc is not None else None
    while tb is not None:
        if tb.tb_frame.f_code.co_filename == 'diagnostic.py':
            names.append(tb.tb_frame.f_code.co_name)
        tb = tb.tb_next
    return names


def private_frame_cases():
    clean = spec(out=CTX, t_out=0.25, t_eof=0.75, t_exit=1.0)
    hang = spec(t_out=0.25, t_eof=9.0, t_exit=9.0)
    # Through the engine: interruption at several points of call 3 (and in its cleanup).
    points = [('popen#3', None), ('selector#3', None), ('set_nonblocking#6', None), ('select#5', None),
              ('read#8', None), ('wait#3', None), ('close_stdout#3', None), ('selector_close#3', None),
              ('killpg#1', 2)]
    for point, hang_at in points:
        ns, _ = load()
        _, vb = fresh_vb(ns)
        specs = good_specs()
        if hang_at is not None:
            specs[hang_at] = hang
        host = FakeSys(specs, raise_on={point: KeyboardInterrupt})
        exc = catch_interrupt(lambda: ns['qualify_attempt'](vb, host))
        leaks = frames_holding_private(exc)
        frames = target_frames(exc)
        case('S3 engine interruption at %s: rethrown, frames %s hold no env/tuple/stdout value' % (point, '/'.join(frames)),
             exc is not None and exc is host.raised[0] and not leaks and exc.__context__ is None
             and exc.__cause__ is None and len(host.popens) == 3 and 'qualify_attempt' in frames
             and '_one_call' in frames and 'run_bounded' in frames,
             repr((leaks, frames, len(host.popens))))
        case('S2 binding stays consumed after the engine interruption at %s' % point, reuse_refused(ns, vb))
    ns, _ = load()
    _, vb = fresh_vb(ns)
    host = FakeSys(good_specs(), raise_on={'wait#3': lambda: SystemExit(9)})
    exc = catch_interrupt(lambda: ns['qualify_attempt'](vb, host))
    case('S3 engine SystemExit(9): code kept, frames hold no private value, owned group of call 3 cleaned',
         exc is not None and exc.code == 9 and not frames_holding_private(exc)
         and owned_cleanup_done(host, pid=102, selector_closes=3))
    # Direct backend, including interruptions before any owned child exists.
    for point in ('monotonic#1', 'popen#1', 'monotonic#2', 'read#2', 'wait#1'):
        exc, host = bounded_interrupt(clean, {point: KeyboardInterrupt})
        leaks = frames_holding_private(exc)
        case('S3 run_bounded interruption at %s: same object, original traceback and context dropped, no private local'
             % point, exc is not None and exc is host.raised[0] and not leaks and exc.__context__ is None
             and target_frames(exc) == ['run_bounded'], repr((leaks, target_frames(exc))))
    exc, host = bounded_interrupt(clean, {'popen#1': KeyboardInterrupt})
    case('S3 interruption inside popen still signals and closes nothing',
         exc is not None and not ev(host, 'killpg') and not ev(host, 'close'))
    exc, host = bounded_interrupt(hang, {'killpg#1': KeyboardInterrupt})
    case('S3 interruption in cleanup kill after DEADLINE: owned cleanup unchanged, no private local',
         exc is not None and owned_cleanup_done(host) and not frames_holding_private(exc))
    exc, out, log = real_sys_run('ki_unreaped')
    case('S3 RealSys over fake modules: KeyboardInterrupt rethrown with only the run_bounded frame, no private local',
         type(exc) is KeyboardInterrupt and target_frames(exc) == ['run_bounded'] and not frames_holding_private(exc)
         and [e for e in log if e[0] == 'os.killpg'] == [('os.killpg', 4242, 9)])
    # A normal first failure is still an outcome, not affected by the clearing.
    ns, _ = load()
    _, vb = fresh_vb(ns)
    specs = good_specs()
    specs[1] = hang
    result = ns['qualify_attempt'](vb, FakeSys(specs, kill='perm'))
    case('S3 normal first failure kept: DEADLINE with cleanup INCOMPLETE',
         stop_is(result, 'DEADLINE', 'pre', 'native_base', 'V2') and result['cleanup'] == 'INCOMPLETE')
    case('S3 checks touched no host module', not TRIP)


def main():
    for group in (cli_cases, ast_cases, binding_cases, source_anchor_cases, temporal_scope_cases, success_cases,
                  budget_cases, stream_cases, deadline_cases, failure_cases, cleanup_cases, interrupt_cases,
                  privacy_cases, consume_cases, private_frame_cases):
        try:
            group()
        except Exception as error:
            case(group.__name__ + ' raised', False, type(error).__name__)
    failed = [n for n, ok in RESULTS if not ok]
    print('SUMMARY total=%d passed=%d failed=%d' % (len(RESULTS), len(RESULTS) - len(failed), len(failed)))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
