"""R60 Docker-context diagnostic capsule (CLOSED; scratch preparation only).

The current command line is CLOSED: [] and ['--check'] run a static
self-check of this packet's member hashes and of this module's AST; every
other argv refuses before any file, host, account, environment, binary read
or process launch. No release, admission or execution entry exists here.

The fixed-argv sampler (qualify_attempt), the bounded subprocess backend
(run_bounded) and the private parser/comparator are real code behind
explicit injected interfaces. They are reachable only by a future, separately
sealed and MI-admitted release capsule. This packet exercises them only with
the fakes in check-diagnostic.py.
"""
import hashlib
import json
import re

KIND = 'CSCB_CONTEXT_DIAGNOSTIC_R60'
RESULT_SCHEMA = 'r60-context-result-v2'
BINDING_SCHEMA = 'r60-context-binding-v2'
SOURCE_COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
SOURCE_TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
LANE_PLAN_SHA256 = '18c063cb50856904d68e038c1ef71ee0eac4036250155ec923b27de77bd0f5ed'
REQUIRED_CLASSES = ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')
EXCLUDED_CLASS = 'ci_base_builder'
ENV_NAMES = ('HOME', 'PATH', 'TMPDIR')
V1_TAIL = ('context', 'show')
V2_TAIL = ('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}')
CALL_IDS = ('V1', 'V2')
PHASES = ('pre', 'post')
MAX_CALLS = 16
DEADLINE_S = 2.0
PIPE_CAP = 4096
READ_CHUNK = 4096
# Diagnostic-specific bound, not a native/test grace: after SIGKILL of the
# owned group, wait at most this long to reap the direct child, then report
# cleanup INCOMPLETE. Needs its own future MI admission.
CLEANUP_WAIT_S = 1.0
AUTHORITY_KINDS = ('current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission')
# PROPOSED temporal scope (Q-T, needs MI confirmation before any release): one
# pre/post pass of the 16 metadata calls, run entirely before native work.
# It proves only the span of that pass, never whole-run endpoint stability.
TEMPORAL_SCOPE = 'QUALIFICATION_PASS_ONLY_BEFORE_NATIVE_NOT_WHOLE_RUN'

CONTEXT_RE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}')
PATH_RE = re.compile(r'/(?:[A-Za-z0-9_.+-]+/)*[A-Za-z0-9_.+-]+')
HEX64_RE = re.compile(r'[0-9a-f]{64}')
PACKAGE_RE = re.compile(r'[a-z0-9][a-z0-9+.-]{0,127}')
VERSION_RE = re.compile(r'[A-Za-z0-9][A-Za-z0-9.+~:_-]{0,127}')
MEMBER_RE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}')
MAX_PATH = 4095
MAX_SOCKET_PATH = 107
MAX_ENV_VALUE = 4096
MAX_MEMBER_BYTES = 1 << 20

CLOSED_ENTRY_FORBIDDEN = frozenset({
    'qualify_attempt', 'run_bounded', 'RealSys', 'validate_binding', '_one_call',
    '_cleanup', 'os', 'subprocess', 'selectors', 'signal', 'time', 'socket',
    'SourceTupleAnchor', '_sealed_source_anchor',
})
# Builtin names that could reach the forbidden code without naming it; any
# dunder attribute (such as __dict__ or __globals__) is refused as well.
CLOSED_ENTRY_DYNAMIC = frozenset({
    'eval', 'exec', 'compile', 'globals', 'locals', 'vars', 'getattr', 'setattr', 'delattr',
    '__import__', '__builtins__', 'importlib', 'breakpoint',
})
# The only modules any load-time or CLI-reached code may import.
CLOSED_ENTRY_MODULES = frozenset({'ast', 'hashlib', 'json', 're', 'sys'})
CLOSED_ENTRY_ROOTS = frozenset({'main', '_static_check', '_refusal', '_static_fail', '_read_member'})


def _sealed_trust():
    # The sealed trust anchor of this closed capsule is empty: no User, MI,
    # semantics, facts or run-tuple record has been reviewed and bound.
    return {kind: {} for kind in AUTHORITY_KINDS}


def _sealed_source_anchor():
    # No approved Source profile has been bound into this closed capsule, so
    # there is no private Source-tuple anchor and every binding refuses.
    return None


def _pins():
    return {'source_commit': SOURCE_COMMIT, 'source_tree': SOURCE_TREE,
            'lane_plan_sha256': LANE_PLAN_SHA256}


def _nulls():
    return {'accepted': None, 'admission': None, 'native_admission': None, 'user_permission': None}


# ---------------------------------------------------------------- validator

def _is_str(value):
    return type(value) is str


def _abs_path(value, limit=MAX_PATH):
    if not _is_str(value) or not 1 < len(value) <= limit or not PATH_RE.fullmatch(value):
        return False
    return all(part not in ('.', '..') for part in value.split('/')[1:])


def _exact_keys(value, keys):
    return type(value) is dict and set(value) == set(keys) and all(_is_str(k) for k in value)


def exact_argv(client_path, call_id):
    """The only two argv vectors this capsule can ever spawn."""
    if call_id == 'V1':
        return (client_path,) + V1_TAIL
    if call_id == 'V2':
        return (client_path,) + V2_TAIL
    raise ValueError('call')


def _public_view(binding):
    return {
        'schema': binding['schema'],
        'source_commit': binding['source_commit'],
        'source_tree': binding['source_tree'],
        'lane_plan_sha256': binding['lane_plan_sha256'],
        'client': {k: binding['client'][k] for k in ('package', 'path', 'sha256', 'version')},
        'expected_socket': binding['expected_socket'],
        'argv_tails': {'V1': list(V1_TAIL), 'V2': list(V2_TAIL)},
        'temporal_scope': TEMPORAL_SCOPE,
        'limits': {'max_calls': MAX_CALLS, 'deadline_ms': int(DEADLINE_S * 1000),
                   'pipe_cap': PIPE_CAP, 'cleanup_wait_ms': int(CLEANUP_WAIT_S * 1000)},
        'classes': {c: {'cwd': binding['classes'][c]['cwd'],
                        'env_names': sorted(binding['classes'][c]['env'])}
                    for c in REQUIRED_CLASSES},
    }


def binding_public_digest(binding):
    """sha256 of the canonical public view (no environment values)."""
    text = json.dumps(_public_view(binding), sort_keys=True, separators=(',', ':'), ensure_ascii=True)
    return hashlib.sha256(text.encode('ascii')).hexdigest()


class ValidatedBinding:
    """One validator result, good for one accepted engine attempt.

    qualify_attempt marks it consumed before its first spawn, so a second
    attempt with the same object refuses BINDING_CONSUMED before any spawn,
    even after a failed or interrupted first attempt. This is a per-object
    guard inside one process, not durable once-only admission: validating
    again yields a new object and is not fresh MI authority (CONTRACT
    section 4).
    """
    __slots__ = ('_client', '_endpoint', '_tuples', '_consumed')

    def __init__(self, token, client, endpoint, tuples):
        if token is not _VALIDATOR_TOKEN:
            raise TypeError('ValidatedBinding is created only by validate_binding')
        self._client = client
        self._endpoint = endpoint
        self._tuples = tuples
        self._consumed = False

    def __repr__(self):
        return '<ValidatedBinding private>'

    def __reduce__(self):
        raise TypeError('private')


_VALIDATOR_TOKEN = object()


def _shape(binding):
    if type(binding) is not dict:
        return 'BINDING_TYPE'
    if not _exact_keys(binding, ('schema', 'source_commit', 'source_tree', 'lane_plan_sha256',
                                 'client', 'expected_socket', 'classes', 'authority')):
        return 'BINDING_KEYS'
    if binding['schema'] != BINDING_SCHEMA or not _is_str(binding['schema']):
        return 'BINDING_SCHEMA'
    if (binding['source_commit'] != SOURCE_COMMIT or binding['source_tree'] != SOURCE_TREE
            or binding['lane_plan_sha256'] != LANE_PLAN_SHA256
            or not all(_is_str(binding[k]) for k in ('source_commit', 'source_tree', 'lane_plan_sha256'))):
        return 'BINDING_SOURCE'
    client = binding['client']
    if (not _exact_keys(client, ('package', 'path', 'sha256', 'version'))
            or not _abs_path(client['path'])
            or not _is_str(client['sha256']) or not HEX64_RE.fullmatch(client['sha256'])
            or not _is_str(client['package']) or not PACKAGE_RE.fullmatch(client['package'])
            or not _is_str(client['version']) or not VERSION_RE.fullmatch(client['version'])):
        return 'BINDING_CLIENT'
    if not _abs_path(binding['expected_socket'], MAX_SOCKET_PATH):
        return 'BINDING_SOCKET'
    classes = binding['classes']
    if type(classes) is not dict or list(classes) != list(REQUIRED_CLASSES):
        return 'BINDING_CLASSES'
    for name in REQUIRED_CLASSES:
        row = classes[name]
        if not _exact_keys(row, ('cwd', 'env')) or not _abs_path(row['cwd']):
            return 'BINDING_TUPLE'
        env = row['env']
        if not _exact_keys(env, ENV_NAMES):
            return 'BINDING_TUPLE'
        for key in ENV_NAMES:
            value = env[key]
            if not _is_str(value) or not 0 < len(value) <= MAX_ENV_VALUE or '\x00' in value:
                return 'BINDING_TUPLE'
        if not _abs_path(env['HOME']) or not _abs_path(env['TMPDIR']):
            return 'BINDING_TUPLE'
    authority = binding['authority']
    if not _exact_keys(authority, AUTHORITY_KINDS):
        return 'BINDING_AUTHORITY_SHAPE'
    for kind in AUTHORITY_KINDS:
        ref = authority[kind]
        if not _is_str(ref) or not HEX64_RE.fullmatch(ref):
            return 'BINDING_AUTHORITY_SHAPE'
    return None


def _trust_ok(trust):
    if not _exact_keys(trust, AUTHORITY_KINDS):
        return False
    for kind in AUTHORITY_KINDS:
        table = trust[kind]
        if type(table) is not dict:
            return False
        for ref, digest in table.items():
            if not (_is_str(ref) and HEX64_RE.fullmatch(ref) and _is_str(digest) and HEX64_RE.fullmatch(digest)):
                return False
    return True


class SourceTupleAnchor:
    """Private Source-tuple anchor: per required class, the cwd and the HOME,
    PATH and TMPDIR values of the approved Source profile.

    Built by the future admitted invoker from its own approved Source profile,
    never from the binding under validation. Values are copied into immutable
    exact-type strings at construction; repr is redacted, pickling and copying
    are refused, and nothing here hashes, prints or serializes a value. This
    Python object does not authenticate where its values came from: the origin
    of the profile is an external, separately reviewed step (CONTRACT section 3).
    """
    __slots__ = ('_rows',)

    def __init__(self, profile):
        if type(profile) is not dict or list(profile) != list(REQUIRED_CLASSES):
            raise ValueError('anchor classes')
        rows = []
        for name in REQUIRED_CLASSES:
            row = profile[name]
            if not _exact_keys(row, ('cwd', 'env')) or not _abs_path(row['cwd']):
                raise ValueError('anchor row')
            env = row['env']
            if not _exact_keys(env, ENV_NAMES):
                raise ValueError('anchor env')
            values = tuple(env[k] for k in ENV_NAMES)
            if not all(_is_str(v) and 0 < len(v) <= MAX_ENV_VALUE and '\x00' not in v for v in values):
                raise ValueError('anchor value')
            rows.append((name, str(row['cwd']), tuple(str(v) for v in values)))
        self._rows = tuple(rows)

    def __repr__(self):
        return '<SourceTupleAnchor private>'

    def __reduce__(self):
        raise TypeError('private')

    def __copy__(self):
        raise TypeError('private')

    def __deepcopy__(self, _memo):
        raise TypeError('private')

    def _matches(self, copied):
        if len(copied) != len(self._rows):
            return False
        same = True
        for (name, cwd, values), (c_name, c_cwd, c_env) in zip(self._rows, copied):
            c_values = tuple(c_env[k] for k in ENV_NAMES)
            # Compare every field so the result does not depend on which one differs.
            same = (name == c_name) & (cwd == c_cwd) & (values == c_values) & same
        return same


def validate_binding(binding, trust=None, source_anchor=None):
    """Pure. Returns (ValidatedBinding, None) or (None, fixed code).

    `trust` maps each authority kind to {reference sha256: bound public
    digest}. None means this capsule's sealed anchor, which is empty, so every
    binding is BINDING_AUTHORITY_UNESTABLISHED here. A self-claimed boolean or
    a name such as 'User' or 'MI' is never a reference.

    The public digest omits environment values, so it cannot bind them.
    `source_anchor` is the separate private SourceTupleAnchor; None means this
    capsule's sealed anchor, which does not exist, so BINDING_SOURCE_TUPLE_
    UNESTABLISHED. The binding's cwd and env values are copied once, compared
    privately with the anchor, and only the copied values reach ValidatedBinding.
    """
    try:
        code = _shape(binding)
        if code is not None:
            return None, code
        anchor = _sealed_trust() if trust is None else trust
        if not _trust_ok(anchor):
            return None, 'BINDING_TRUST_MALFORMED'
        digest = binding_public_digest(binding)
        for kind in AUTHORITY_KINDS:
            if anchor[kind].get(binding['authority'][kind]) != digest:
                return None, 'BINDING_AUTHORITY_UNESTABLISHED'
        tuple_anchor = _sealed_source_anchor() if source_anchor is None else source_anchor
        if tuple_anchor is None:
            return None, 'BINDING_SOURCE_TUPLE_UNESTABLISHED'
        if type(tuple_anchor) is not SourceTupleAnchor:
            return None, 'BINDING_SOURCE_ANCHOR_MALFORMED'
        client = binding['client']['path']
        tuples = tuple((name, str(binding['classes'][name]['cwd']),
                        {k: str(binding['classes'][name]['env'][k]) for k in ENV_NAMES})
                       for name in REQUIRED_CLASSES)
        if tuple_anchor._matches(tuples) is not True:
            return None, 'BINDING_SOURCE_TUPLE_MISMATCH'
        return ValidatedBinding(_VALIDATOR_TOKEN, client, 'unix://' + binding['expected_socket'], tuples), None
    except Exception:
        return None, 'BINDING_INTERNAL'


# ---------------------------------------------------------- private parsing

class _Private:
    """One call's private stdout bytes. Never printed, logged or serialized."""
    __slots__ = ('_raw',)

    def __init__(self, raw):
        self._raw = bytes(raw)

    def __repr__(self):
        return '<private>'

    def __reduce__(self):
        raise TypeError('private')

    def same(self, other):
        return type(other) is _Private and self._raw == other._raw


def _single_line(raw):
    try:
        text = bytes(raw).decode('utf-8', 'strict')
    except UnicodeDecodeError:
        return None, 'STDOUT_NOT_UTF8'
    if not text.endswith('\n') or text.count('\n') != 1 or '\r' in text:
        return None, 'STDOUT_SHAPE'
    return text[:-1], None


def parse_context_show(raw):
    """V1 stdout: exactly one context name and one newline."""
    line, code = _single_line(raw)
    if code:
        return code
    return None if CONTEXT_RE.fullmatch(line) else 'CONTEXT_SYNTAX'


def _no_constant(_name):
    raise ValueError('constant')


def parse_endpoint(raw, expected_endpoint):
    """V2 stdout: one JSON string equal to unix://<expected socket>."""
    line, code = _single_line(raw)
    if code:
        return code
    try:
        value = json.loads(line, parse_constant=_no_constant)
    except (ValueError, RecursionError):
        return 'ENDPOINT_JSON'
    if type(value) is not str:
        return 'ENDPOINT_NOT_STRING'
    return None if value == expected_endpoint else 'ENDPOINT_OTHER'


# ------------------------------------------------------- bounded backend

class CallOutcome:
    __slots__ = ('fail', 'stdout', 'cleanup')

    def __init__(self, fail, stdout, cleanup):
        self.fail = fail
        self.stdout = stdout
        self.cleanup = cleanup

    def __repr__(self):
        return '<CallOutcome private>'


def _cleanup(sysif, proc, selector, open_names, reaped):
    """Owned-process cleanup. Returns 'COMPLETE' or 'INCOMPLETE'.

    Invariant: SIGKILL goes only to the process group created for this spawn
    (start_new_session, pgid == child pid) and only while this backend has
    not reaped the direct child, so its pid (and group id) cannot have been
    reused. After a reap no signal is sent; a stream still open then means
    another group member may hold it, reported INCOMPLETE. No retry and no
    other process is signalled. This never changes the first failure.

    Each step still runs once when an earlier step raised. A controlled
    interruption (a BaseException that is not an Exception, such as
    KeyboardInterrupt or SystemExit) raised by a step makes cleanup INCOMPLETE
    without skipping the remaining steps; the first such interruption is
    returned for the caller to rethrow. Returns (state, interruption or None).
    """
    state = 'COMPLETE'
    interrupt = None
    if not reaped:
        try:
            sysif.killpg(proc.pid, sysif.SIGKILL)
        except ProcessLookupError:
            pass
        except Exception:
            state = 'INCOMPLETE'
        except BaseException as caught:
            state, interrupt = 'INCOMPLETE', interrupt or caught
        try:
            if sysif.wait(proc, CLEANUP_WAIT_S) is None:
                state = 'INCOMPLETE'
        except Exception:
            state = 'INCOMPLETE'
        except BaseException as caught:
            state, interrupt = 'INCOMPLETE', interrupt or caught
    elif open_names:
        state = 'INCOMPLETE'
    if selector is not None:
        try:
            selector.close()
        except Exception:
            state = 'INCOMPLETE'
        except BaseException as caught:
            state, interrupt = 'INCOMPLETE', interrupt or caught
    for name in ('stdout', 'stderr'):
        try:
            sysif.close(proc, name)
        except Exception:
            state = 'INCOMPLETE'
        except BaseException as caught:
            state, interrupt = 'INCOMPLETE', interrupt or caught
    return state, interrupt


def run_bounded(sysif, argv, cwd, env):
    """Spawn one fixed argv and read both pipes under the caps and deadline.

    The 2 s deadline is fixed BEFORE the spawn, so spawn and setup time count
    against it; a spawn that returns at or after the deadline is DEADLINE and
    can never succeed. Each pipe is read in chunks that never let a buffer
    exceed PIPE_CAP + 1 bytes. The first observed failure wins: the first
    nonempty stderr read stops at once, ahead of any later stdout cap or
    deadline, and cleanup cannot replace it. No communicate(), no unbounded
    capture. A blocking OS call (spawn, wait) is only checked when it returns;
    no timeout observer exists and no universal wall-time bound is claimed.

    Controlled interruption: once popen has returned the owned child, a
    KeyboardInterrupt, SystemExit or other non-Exception BaseException still
    goes through the same owned cleanup, and then the first interruption is
    rethrown (never an outcome, so no success and no next call). Before the
    rethrow the private buffers are cleared, the locals holding the argv, cwd,
    env, child and interfaces are set to None, and the interruption's original
    traceback and chained exceptions are dropped; the rethrow itself creates
    new traceback frames for this function and its callers, whose private
    locals are likewise cleared. An interruption before or inside popen (no
    owned child yet) is rethrown the same way with nothing signalled or
    closed. The exception is never formatted or printed here.
    """
    try:
        deadline = sysif.monotonic() + DEADLINE_S
    except Exception:
        return CallOutcome('BACKEND_ERROR', None, 'NOT_NEEDED')
    except BaseException as caught:
        interrupt = caught
        sysif = argv = cwd = env = None
        interrupt.__context__ = None
        interrupt.__cause__ = None
        raise interrupt.with_traceback(None)
    fail = None
    selector = None
    reaped = False
    interrupt = None
    chunk = None
    buffers = {'stdout': bytearray(), 'stderr': bytearray()}
    fds = {}
    try:
        proc = sysif.popen(tuple(argv), cwd, env)
    except Exception:
        return CallOutcome('SPAWN_FAILED', None, 'NOT_NEEDED')
    except BaseException as caught:
        # No owned child is known yet, so nothing is signalled or closed.
        interrupt = caught
        sysif = argv = cwd = env = buffers = None
        interrupt.__context__ = None
        interrupt.__cause__ = None
        raise interrupt.with_traceback(None)
    try:
        if sysif.monotonic() >= deadline:
            fail = 'DEADLINE'
        else:
            selector = sysif.selector()
            for name, fd in (('stdout', proc.stdout_fd), ('stderr', proc.stderr_fd)):
                sysif.set_nonblocking(fd)
                selector.register(fd)
                fds[fd] = name
        while fds and fail is None:
            remaining = deadline - sysif.monotonic()
            if remaining <= 0:
                fail = 'DEADLINE'
                break
            for fd in selector.select(remaining):
                name = fds.get(fd)
                if name is None:
                    continue
                buf = buffers[name]
                request = min(READ_CHUNK, PIPE_CAP + 1 - len(buf))
                chunk = sysif.read(fd, request)
                if chunk is None:
                    continue
                if type(chunk) is not bytes or len(chunk) > request:
                    fail = 'BACKEND_ERROR'
                    break
                if not chunk:
                    selector.unregister(fd)
                    del fds[fd]
                    continue
                buf += chunk
                if name == 'stderr':
                    # Any stderr byte is already a failure; with at most
                    # PIPE_CAP bytes read here, STDERR_CAP cannot follow it.
                    fail = 'STDERR_NONEMPTY'
                    break
                if len(buf) > PIPE_CAP:
                    fail = 'STDOUT_CAP'
                    break
            if fail:
                break
        code = None
        while fail is None:
            remaining = deadline - sysif.monotonic()
            if remaining <= 0:
                fail = 'DEADLINE'
                break
            code = sysif.wait(proc, remaining)
            if code is not None:
                reaped = True
                if sysif.monotonic() >= deadline:
                    fail = 'DEADLINE'
                break
        if fail is None:
            if type(code) is not int:
                fail = 'BACKEND_ERROR'
            elif code < 0:
                fail = 'SIGNALED'
            elif code != 0:
                fail = 'NONZERO_EXIT'
    except Exception:
        fail = fail or 'BACKEND_ERROR'
    except BaseException as caught:
        interrupt = caught
    cleanup, cleanup_interrupt = _cleanup(sysif, proc, selector, list(fds.values()), reaped)
    interrupt = interrupt or cleanup_interrupt
    if interrupt is not None:
        chunk = None
        for buf in buffers.values():
            buf.clear()
        # The rethrow starts a new traceback through this frame and its
        # callers, so drop every local that holds the private tuple, the
        # child or the injected interfaces first.
        buf = proc = selector = code = sysif = argv = cwd = env = cleanup_interrupt = None
        interrupt.__context__ = None
        interrupt.__cause__ = None
        raise interrupt.with_traceback(None)
    if fail is None and cleanup != 'COMPLETE':
        fail = 'CLEANUP_INCOMPLETE'
    return CallOutcome(fail, None if fail else _Private(buffers['stdout']), cleanup)


class RealSys:
    """Host binding of the backend. Never constructed by this closed CLI."""

    def __init__(self):
        import os
        import selectors
        import signal
        import subprocess
        import time
        self._os = os
        self._selectors = selectors
        self._subprocess = subprocess
        self._time = time
        self.SIGKILL = signal.SIGKILL
        self._children = {}

    def popen(self, argv, cwd, env):
        sp = self._subprocess
        child = sp.Popen(list(argv), stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.PIPE,
                         cwd=cwd, env=dict(env), shell=False, close_fds=True,
                         start_new_session=True, bufsize=0)
        self._children[child.pid] = child
        return _RealProc(child)

    def monotonic(self):
        return self._time.monotonic()

    def selector(self):
        return _RealSelector(self._selectors)

    def set_nonblocking(self, fd):
        self._os.set_blocking(fd, False)

    def read(self, fd, size):
        try:
            return self._os.read(fd, size)
        except BlockingIOError:
            return None

    def wait(self, proc, timeout):
        try:
            return proc.child.wait(timeout=timeout)
        except self._subprocess.TimeoutExpired:
            return None

    def killpg(self, pgid, sig):
        # Popen.wait handles KeyboardInterrupt by waiting briefly, possibly
        # reaping, and then re-raising, so the backend may still believe the
        # child unreaped. Never signal the group of an already reaped leader.
        if self._children[pgid].returncode is not None:
            raise ProcessLookupError('reaped')
        self._os.killpg(pgid, sig)

    def close(self, proc, name):
        getattr(proc.child, name).close()


class _RealProc:
    __slots__ = ('child', 'pid', 'stdout_fd', 'stderr_fd')

    def __init__(self, child):
        self.child = child
        self.pid = child.pid
        self.stdout_fd = child.stdout.fileno()
        self.stderr_fd = child.stderr.fileno()


class _RealSelector:
    def __init__(self, selectors):
        self._event = selectors.EVENT_READ
        self._sel = selectors.DefaultSelector()

    def register(self, fd):
        self._sel.register(fd, self._event)

    def unregister(self, fd):
        self._sel.unregister(fd)

    def select(self, timeout):
        return [key.fd for key, _ in self._sel.select(timeout)]

    def close(self):
        self._sel.close()


# ----------------------------------------------------------------- engine

class _Budget:
    __slots__ = ('left',)

    def __init__(self, limit):
        self.left = limit

    def take(self):
        if self.left <= 0:
            return False
        self.left -= 1
        return True


def _one_call(sysif, budget, vb, cls_cwd, cls_env, call_id):
    if not budget.take():
        return CallOutcome('BUDGET_EXCEEDED', None, 'NOT_NEEDED'), False
    argv = exact_argv(vb._client, call_id)
    if argv[1:] not in (V1_TAIL, V2_TAIL):
        return CallOutcome('ARGV_MISMATCH', None, 'NOT_NEEDED'), False
    try:
        return run_bounded(sysif, argv, cls_cwd, dict(cls_env)), True
    except BaseException:
        sysif = budget = vb = cls_cwd = cls_env = argv = None
        raise


def _result(outcome, calls, cleanup, stop=None, rows=None):
    result = {'kind': KIND, 'schema': RESULT_SCHEMA, 'status': 'DATA_ONLY_NOT_ADMISSION',
              'outcome': outcome, 'stop': stop, 'rows': rows, 'calls_made': calls,
              'cleanup': cleanup, 'interval': TEMPORAL_SCOPE,
              'temporal_scope_confirmed': None, 'whole_run_stability': None,
              'pins': _pins()}
    result.update(_nulls())
    return result


def qualify_attempt(vb, sysif, *external, **external_kw):
    """One four-class pre/post qualification pass, at most 16 calls, run as
    one fixed sequence BEFORE any native work (TEMPORAL_SCOPE, proposed Q-T).

    pre: for each required class in fixed order, V1 then V2; post: the same
    eight calls immediately after. No interval or callback runs between them:
    any extra argument (an external interval, callback, or even None) is
    refused before any spawn. The binding is consumed before the first
    spawn; reusing it refuses BINDING_CONSUMED before any spawn. Private
    V1/V2 bytes stay in this frame and are compared pre versus post per class. Pre/post means the ends of this pass
    only; nothing is claimed about the native run. Output is fixed classes and
    pinned public constants only. Stops at the first failure.
    """
    calls = 0
    cleanup = 'NOT_NEEDED'
    private = {}
    outcome = None

    def stop(code, phase=None, cls=None, call=None):
        return _result('STOP', calls, cleanup,
                       {'code': code, 'phase': phase, 'class': cls, 'call': call})

    try:
        if external or external_kw:
            return stop('EXTERNAL_INTERVAL_REJECTED')
        if type(vb) is not ValidatedBinding:
            return stop('BINDING_UNVALIDATED')
        if vb._consumed is not False:
            return stop('BINDING_CONSUMED')
        vb._consumed = True
        budget = _Budget(MAX_CALLS)
        rows = []
        for phase in PHASES:
            for cls, cwd, env in vb._tuples:
                for call_id in CALL_IDS:
                    outcome, spawned = _one_call(sysif, budget, vb, cwd, env, call_id)
                    if spawned:
                        calls += 1
                        if outcome.cleanup == 'INCOMPLETE' or cleanup == 'INCOMPLETE':
                            cleanup = 'INCOMPLETE'
                        elif outcome.cleanup == 'COMPLETE':
                            cleanup = 'COMPLETE'
                    if outcome.fail:
                        return stop(outcome.fail, phase, cls, call_id)
                    if call_id == 'V1':
                        code = parse_context_show(outcome.stdout._raw)
                    else:
                        code = parse_endpoint(outcome.stdout._raw, vb._endpoint)
                    if code:
                        return stop(code, phase, cls, call_id)
                    key = (cls, call_id)
                    if phase == 'pre':
                        private[key] = outcome.stdout
                    elif not private[key].same(outcome.stdout):
                        return stop('CONTEXT_CHANGED' if call_id == 'V1' else 'ENDPOINT_CHANGED',
                                    phase, cls, call_id)
                if phase == 'post':
                    rows.append({'class': cls, 'context_syntax': 'VALID', 'endpoint': 'LOCAL_MATCH',
                                 'pre_post': 'STABLE'})
        private.clear()
        return _result('CONSISTENT_LOCAL_MATCH_UNADMITTED', calls, cleanup, None, rows)
    except Exception:
        return stop('INTERNAL')
    except BaseException:
        # A controlled interruption is rethrown, never made a STOP or a
        # success; first drop the private bytes and tuple values this frame
        # still holds. The binding stays consumed.
        private.clear()
        outcome = vb = sysif = cwd = env = budget = None
        raise


# ------------------------------------------------------------ closed CLI

def _refusal():
    body = {'kind': KIND, 'status': 'REFUSED', 'code': 'dispatch/ARGV', 'execution': 'CLOSED'}
    body.update(_nulls())
    return json.dumps(body, sort_keys=True) + '\n'


def _static_fail(code):
    body = {'kind': KIND, 'status': 'STATIC_FAIL', 'code': code, 'execution': 'CLOSED'}
    body.update(_nulls())
    return json.dumps(body, sort_keys=True) + '\n'


def _read_member(packet, name):
    with open(packet + name, 'rb') as handle:
        data = handle.read(MAX_MEMBER_BYTES + 1)
    if len(data) > MAX_MEMBER_BYTES:
        raise ValueError('size')
    return data


def _closed_entry_ok(source):
    """Closed-entry static check of this module's own pinned source.

    Scans everything that executes when the module is loaded or run as the
    CLI: every top-level statement that is not a def or class (including the
    __main__ block and module-level assignments), the load-time parts of defs
    and classes (decorators, defaults, annotations, bases, class-body
    statements), and, transitively, the body of every top-level function or
    class those parts or the CLI functions name. None of it may name the
    sampler, backend, validator or a host module, name a dynamic-dispatch
    builtin, use a dunder attribute, or import a module outside
    CLOSED_ENTRY_MODULES.
    This is a bounded check of a hash-pinned file, not an analyser for
    arbitrary hostile code: the member pins stay the integrity boundary.
    """
    import ast
    tree = ast.parse(source)
    defs = {}
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if node.name in defs:
                return False
            defs[node.name] = node
    if not CLOSED_ENTRY_ROOTS <= set(defs):
        return False
    if not all(isinstance(defs[name], ast.FunctionDef) for name in CLOSED_ENTRY_ROOTS):
        return False

    def load_time_parts(statements):
        parts = []
        for node in statements:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                args = node.args
                parts += node.decorator_list + args.defaults + [d for d in args.kw_defaults if d is not None]
                parts += [a.annotation for a in args.posonlyargs + args.args + args.kwonlyargs
                          if a.annotation is not None]
                parts += [a.annotation for a in (args.vararg, args.kwarg) if a is not None and a.annotation is not None]
                if node.returns is not None:
                    parts.append(node.returns)
            elif isinstance(node, ast.ClassDef):
                parts += node.decorator_list + node.bases + [k.value for k in node.keywords]
                parts += load_time_parts(node.body)
            else:
                parts.append(node)
        return parts

    for node in tree.body:
        if isinstance(node, ast.Expr) and not isinstance(node.value, ast.Constant):
            return False
    pending = load_time_parts(tree.body) + [defs[name] for name in sorted(CLOSED_ENTRY_ROOTS)]
    reached = set(CLOSED_ENTRY_ROOTS)
    while pending:
        for sub in ast.walk(pending.pop()):
            if isinstance(sub, ast.Name):
                if sub.id in CLOSED_ENTRY_FORBIDDEN or sub.id in CLOSED_ENTRY_DYNAMIC:
                    return False
                if sub.id in defs and sub.id not in reached:
                    reached.add(sub.id)
                    pending.append(defs[sub.id])
            elif isinstance(sub, ast.Attribute):
                if sub.attr in CLOSED_ENTRY_FORBIDDEN or (sub.attr.startswith('__') and sub.attr.endswith('__')):
                    return False
            elif isinstance(sub, (ast.Import, ast.ImportFrom)):
                modules = [a.name for a in sub.names] if isinstance(sub, ast.Import) else [sub.module or '']
                if any(m.partition('.')[0] not in CLOSED_ENTRY_MODULES for m in modules):
                    return False
    return True


def _static_check(write):
    packet = __file__.rpartition('/')[0] + '/'
    try:
        manifest = json.loads(_read_member(packet, 'manifest.json').decode('utf-8'))
        members = manifest['members']
        if type(members) is not dict or not {'diagnostic.py', 'check-diagnostic.py', 'CONTRACT.md',
                                             'SEMANTICS-PLAN.md'} <= set(members):
            write(_static_fail('MANIFEST_SHAPE'))
            return 1
        own = None
        for name in sorted(members):
            if not _is_str(name) or not MEMBER_RE.fullmatch(name):
                write(_static_fail('MANIFEST_SHAPE'))
                return 1
            data = _read_member(packet, name)
            if hashlib.sha256(data).hexdigest() != members[name]:
                write(_static_fail('MEMBER_HASH'))
                return 1
            if name == 'diagnostic.py':
                own = data
        if manifest.get('lane_plan_sha256') != LANE_PLAN_SHA256 or not _closed_entry_ok(own):
            write(_static_fail('CLOSED_ENTRY'))
            return 1
    except Exception:
        write(_static_fail('STATIC_READ'))
        return 1
    body = {'kind': KIND, 'status': 'STATIC_OK_CLOSED', 'execution': 'CLOSED',
            'members_verified': len(members), 'required_classes': list(REQUIRED_CLASSES),
            'excluded_class': EXCLUDED_CLASS, 'max_calls': MAX_CALLS,
            'temporal_scope': TEMPORAL_SCOPE, 'pins': _pins()}
    body.update(_nulls())
    write(json.dumps(body, sort_keys=True) + '\n')
    return 0


def main(argv, write):
    if type(argv) is not list or not (len(argv) == 0 or (len(argv) == 1 and type(argv[0]) is str
                                                         and argv[0] == '--check')):
        write(_refusal())
        return 2
    return _static_check(write)


if __name__ == '__main__':
    import sys
    sys.exit(main(sys.argv[1:], sys.stdout.write))
