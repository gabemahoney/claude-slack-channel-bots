"""Test2 exec prologue (R66): frame 1, bounded context qualification, frame 2, exec.

Assembled form = header (CAPSULE, CAPSULE_SHA256, POLICY, POLICY_SHA256,
SEALED_JSON) + this file. CAPSULE and POLICY are complete uncompressed bytes
literals. Control FDs: 3 = frames out, 4 = ACKs in. argv[1] is
dev2's public per-run class cwd map (base64 JSON); argv[2:] is the original
Bun argv, passed to execv unchanged. No env value, private byte, endpoint
text or traceback ever leaves this process.
"""
import base64
import hashlib
import json
import os
import re
import sys

COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
MODEL = 'gpt-6.1-sol'
FRAME_MAX = 8192
FRAME2_SCHEMA = 'r63-context-frame-v1'
CLIENT = '/usr/bin/docker'
CLIENT_MAX = 134217728
CLASSES = ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')
NO_REF = '0' * 64
# The only two diagnostic argv the held client may run (capsule V1/V2 tails).
CONTEXT_ARGV = ((CLIENT, 'context', 'show'),
                (CLIENT, 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'))
CHILD_ENV_NAMES = ('HOME', 'PATH', 'TMPDIR')
# Approved telemetry-off term, added only to each diagnostic child's private
# copy of its supplied mapping. The leading ':' makes url.Parse fail ("missing
# protocol scheme"), so the CLI builds no OTLP exporter for this endpoint.
TELEMETRY_ENV = ('DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT', '://')


def need(ok):
    if not ok:
        raise ValueError('prologue-refused')


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(frame):
    raw = (json.dumps(frame, sort_keys=True, separators=(',', ':')) + '\n').encode()
    need(len(raw) <= FRAME_MAX and raw.count(b'\n') == 1)
    return raw


def pinned(raw, pin, bound=1 << 20):
    need(type(raw) is bytes and len(raw) <= bound and digest(raw) == pin)
    return raw


def load(raw, name):
    scope = {'__name__': name, '__file__': '<' + name + '>'}
    exec(compile(raw, scope['__file__'], 'exec'), scope)
    return scope


def held_sys_class(capsule):
    """HeldFdSys: capsule RealSys with only popen restated (R63 2.3 item 2; R66 env term)."""
    RealSys = capsule['RealSys']
    RealProc = capsule['_RealProc']

    class HeldFdSys(RealSys):
        def __init__(self, fd):
            RealSys.__init__(self)
            self._held_fd = fd

        def popen(self, argv, cwd, env):
            need(type(argv) is tuple and all(type(a) is str for a in argv) and argv in CONTEXT_ARGV)
            need(type(env) is dict and len(env) == len(CHILD_ENV_NAMES)
                 and all(name in env for name in CHILD_ENV_NAMES))
            child_env = dict(env)
            child_env[TELEMETRY_ENV[0]] = TELEMETRY_ENV[1]
            sp = self._subprocess
            child = sp.Popen(list(argv), stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.PIPE,
                             cwd=cwd, env=child_env, shell=False, close_fds=True,
                             start_new_session=True, bufsize=0,
                             executable='/proc/self/fd/%d' % self._held_fd,
                             pass_fds=(self._held_fd,))
            self._children[child.pid] = child
            return RealProc(child)

    return HeldFdSys


def public_classes(public_b64, root):
    raw = base64.b64decode(public_b64.encode('ascii'), validate=True)
    need(len(raw) <= 4096)
    doc = json.loads(raw)
    need(type(doc) is dict and set(doc) == {'classes'} and type(doc['classes']) is dict
         and list(doc['classes']) == list(CLASSES))
    for name in CLASSES:
        row = doc['classes'][name]
        need(type(row) is dict and set(row) == {'cwd'} and type(row['cwd']) is str)
    return {name: doc['classes'][name]['cwd'] for name in CLASSES}


def qualify(argv, public_b64, capsule, sealed, ops, path_value, home_value):
    """Return the public frame-2 dict. Private values stay in locals of this frame."""
    root = argv[2]
    cwds = public_classes(public_b64, root)
    client = sealed['client']
    semantics = sealed['semantics'] or {}
    trust = sealed['trust']
    tmp_for_binding = argv[2] + '/tmp'
    binding = {
        'schema': capsule['BINDING_SCHEMA'], 'source_commit': capsule['SOURCE_COMMIT'],
        'source_tree': capsule['SOURCE_TREE'], 'lane_plan_sha256': capsule['LANE_PLAN_SHA256'],
        'client': client if client is not None else {'package': 'unestablished', 'path': CLIENT,
                                                     'sha256': NO_REF, 'version': 'unestablished'},
        'expected_socket': sealed['socket'] or '/unestablished',
        'classes': {name: {'cwd': cwds[name], 'env': {'HOME': home_value, 'PATH': path_value,
                                                      'TMPDIR': tmp_for_binding}} for name in CLASSES},
        'authority': {kind: (next(iter(trust[kind])) if trust[kind] else NO_REF) for kind in trust},
    }
    anchor = None
    if semantics.get('T3_ci_cwd_equal') is True and semantics.get('T2_heavy_tmpdir_irrelevant') is True:
        anchor_root = argv[2]
        anchor = capsule['SourceTupleAnchor']({name: {'cwd': anchor_root + '/tree', 'env': {
            'HOME': home_value, 'PATH': path_value, 'TMPDIR': anchor_root + '/tmp'}} for name in CLASSES})
    validated, code = capsule['validate_binding'](binding, trust, anchor)
    path_value = home_value = binding = anchor = None
    frame = {'type': 'context-qualification', 'schema': FRAME2_SCHEMA, 'wrapper_code': None,
             'interval': capsule['TEMPORAL_SCOPE'], 'pins': capsule['_pins'](), 'client_identity': None}
    if validated is None:
        frame.update(outcome='STOP', stop={'code': code, 'phase': None, 'class': None, 'call': None},
                     calls_made=0, cleanup='NOT_NEEDED')
        return frame
    fd, before = ops.open_client(client['sha256'])
    try:
        result = capsule['qualify_attempt'](validated, ops.sysif(capsule, fd))
        after = ops.client_identity(fd)
    finally:
        ops.close_client(fd)
    frame.update(outcome=result['outcome'], stop=result['stop'], calls_made=result['calls_made'],
                 cleanup=result['cleanup'],
                 client_identity={'dev': str(before[0]), 'ino': str(before[1]), 'size': str(before[2])})
    if after != before:
        frame['wrapper_code'] = 'CLIENT_CHANGED'
    return frame


def start(args, ops):
    need(type(args) is list and len(args) == 8)
    public_b64, argv = args[0], args[1:]
    need(argv[0] == 'bun' and argv[3] == COMMIT and argv[4] == MODEL and argv[5] == 'scripts/ci-run.ts'
         and re.fullmatch(r'[0-9]{8}t[0-9]{6}z-slcodex1', argv[6]) is not None)
    root = argv[2]
    need(re.fullmatch('/home/horde/cscb-sched-lanes/' + COMMIT + r'-[a-f0-9]{16}', root) is not None
         and argv[1] == root + '/kit/scripts/sched-lanes/collab1-remote.ts')
    # Code integrity precedes every host read and every spawn.
    capsule_raw = pinned(CAPSULE, CAPSULE_SHA256)
    policy_raw = pinned(POLICY, POLICY_SHA256)
    sealed = json.loads(SEALED_JSON)
    # The process environment is read here only: two named values, once, kept
    # private and shared with identity (tool lookup) and qualify (binding/anchor).
    # Other inherited names are never read. Only the diagnostic children get
    # exactly the three projected keys HOME/PATH/TMPDIR plus the one approved
    # telemetry term. Relevant Source Docker children derive from the same
    # HOME/PATH/TMPDIR base plus Source-added non-selector names (S5); outer
    # login extras do not reach them. The native owner, Bun, bun install and the
    # ci-run parent may inherit the outer environment.
    env = ops.environ()
    path_value = env['PATH']
    home_value = env['HOME']
    env = None
    policy = ops.policy(policy_raw)
    capsule = load(capsule_raw, 'r60_capsule_release')
    identity = ops.identity(argv, policy, path_value)
    frame1 = {'type': 'remote-exec-ready', 'root': root, 'argv': argv, **identity}
    line1 = encode(frame1)
    ops.send(line1)
    need(ops.ack() == ('GO ' + digest(line1) + '\n').encode())
    frame2 = qualify(argv, public_b64, capsule, sealed, ops, path_value, home_value)
    path_value = home_value = None
    line2 = encode(frame2)
    ops.send(line2)
    need(ops.ack() == ('GO2 ' + digest(line2) + '\n').encode())
    need(frame2['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED' and frame2['wrapper_code'] is None)
    ops.close()  # fds 3/4 close once, immediately before native exec
    ops.execute(identity['tools']['bun']['path'], argv)


def entry(args, ops):
    try:
        start(args, ops)
        return  # a real execv never returns here
    except BaseException:
        # Controlled cleanup only: capsule children were already handled by
        # the capsule; close the held client fd. No frame, traceback or value.
        try:
            ops.cleanup()
        except BaseException:
            pass
    ops.exit(78)


class OS:
    """Real test2 bindings; constructed only by the __main__ entry."""

    def __init__(self):
        self.client_fds = []

    def policy(self, raw):
        scope = load(raw, 'trusted_admin_policy')
        self.P = scope
        return scope

    def walk(self, path, leaf):
        from pathlib import Path
        return self.P['ancestors'](Path(path), include_leaf=leaf)

    def identity(self, argv, policy, path_value):
        import pwd
        import shutil
        import socket
        import stat
        need(socket.gethostname() == 'gmahoney-test2' and os.getuid() == 1000
             and pwd.getpwuid(1000).pw_name == 'horde')
        root = argv[2]
        need(os.getcwd() == '/home/horde')
        for directory in (root, root + '/tree'):
            need(self.walk(directory, True)[-1][1][3] == '1000')

        def read(path, bound):
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                return os.read(fd, bound)
            finally:
                os.close(fd)
        boot = read('/proc/sys/kernel/random/boot_id', 65).decode().strip()
        need(re.fullmatch(r'[a-f0-9-]{36}', boot) is not None)
        tail = read('/proc/self/stat', 4096).rsplit(b') ', 1)[1].split()
        tools = {}
        for role in ('bun', 'docker'):
            found = shutil.which(role, path=path_value)  # the captured PATH; never a second env read
            need(found is not None)
            found = os.path.realpath(found)
            self.walk(found, False)
            tools[role] = {'path': found, 'sha256': self.hash_path(found, stat)}
        exe = os.path.realpath(sys.executable)
        fd = os.open('/proc/self/exe', os.O_RDONLY)
        try:
            interpreter = {'path': exe, 'sha256': self.hash_fd(fd)}
        finally:
            os.close(fd)
        argv_sha = digest(b'\0'.join(x.encode() for x in argv) + b'\0')
        return {'boot': boot, 'owner': {'pid': os.getpid(), 'pgid': os.getpgrp(), 'sid': os.getsid(0),
                'start': int(tail[19]), 'boot': boot, 'argv_sha256': argv_sha},
                'tools': tools, 'interpreter': interpreter}

    def hash_fd(self, fd):
        h = hashlib.sha256()
        offset = 0
        while True:
            block = os.pread(fd, 65536, offset)
            if not block:
                return h.hexdigest()
            h.update(block)
            offset += len(block)
            need(offset <= CLIENT_MAX)

    def hash_path(self, path, stat):
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            st = os.fstat(fd)
            need(stat.S_ISREG(st.st_mode) and st.st_uid in (0, 1000) and not st.st_mode & 0o022
                 and st.st_mode & 0o111 and st.st_size <= CLIENT_MAX)
            return self.hash_fd(fd)
        finally:
            os.close(fd)

    def environ(self):
        return os.environ

    def open_client(self, pin):
        import stat
        fd = os.open(CLIENT, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        self.client_fds.append(fd)
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022
             and st.st_mode & 0o111 and st.st_size <= CLIENT_MAX)
        need(self.hash_fd(fd) == pin)
        return fd, self.client_identity(fd)

    def client_identity(self, fd):
        st = os.fstat(fd)
        return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)

    def close_client(self, fd):
        self.client_fds.remove(fd)
        os.close(fd)

    def sysif(self, capsule, fd):
        return held_sys_class(capsule)(fd)

    def send(self, raw):
        need(len(raw) <= FRAME_MAX and os.write(3, raw) == len(raw))

    def ack(self):
        import select
        need(select.select([4], [], [], 60)[0] == [4])
        return os.read(4, 128)

    def close(self):
        os.close(3)
        os.close(4)

    def execute(self, path, argv):
        os.execv(path, argv)

    def cleanup(self):
        for fd in list(self.client_fds):
            self.close_client(fd)

    def exit(self, code):
        os._exit(code)


if __name__ == '__main__':
    entry(sys.argv[1:], OS())
