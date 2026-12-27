"""Owned native wrapper (R64): original guard reuse, policy ancestor bracket,
two-frame durable ACK and a producer gated until frame 2 commits and GO2 is written."""
import hashlib
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).absolute().parent
FRAME_MAX = 8192
ATTESTATION = 'helper-attestation.json'
CONSISTENT = 'CONSISTENT_LOCAL_MATCH_UNADMITTED'


def load(name):
    path = ROOT / (name + '.py'); scope = {'__file__': str(path), '__name__': 'bridge_' + name.replace('-', '_')}
    exec(compile(path.read_bytes(), str(path), 'exec'), scope)
    return scope


def guarded_paths(c, binding, native):
    """Every path the original verify_inputs reads, for the ancestor bracket."""
    paths = [Path(binding['authority']['path']), Path(binding['native']['path']),
             c['OLD'] / 'run-native.py', c['OLD'] / 'source-inputs.json', c['SOURCE'] / 'package.json']
    for role, item in sorted((native.get('bindings') or {}).items()):
        c['need'](type(item) is dict and type(item.get('path')) is str and item['path'].startswith('/'), 'tool-binding-path')
        paths.append(Path(item['path']))
    return paths


def bracket(P, paths):
    """Policy walk of every ancestor; identity vectors as decimal strings."""
    return {str(p): [list(e) for e in P['ancestors'](p)] for p in paths}


def gate(binding, pin, binding_path, auth, clock=None):
    """Old envelope declarations/verification unchanged; the window comes from
    the sealed admission record, never a constant in this file."""
    import datetime
    c = load('recovery'); need = c['need']; A = c['authority'](); P = c['policy']()
    now = clock or (lambda: datetime.datetime.now(datetime.timezone.utc))
    need(A['window_open'](auth, now()), 'outside-admission-window')
    need(c['sha'](c['pinned_file'](binding_path, pin)) == pin, 'binding-changed')
    raw = c['pinned_file'](c['OLD'] / 'run-native.py', binding['native_wrapper_sha256'])
    original = {'__file__': str(c['OLD'] / 'run-native.py'), '__name__': 'immutable_native_guard'}
    exec(compile(raw, original['__file__'], 'exec'), original)  # stdlib declarations, no product import
    authority = original['pinned_json'](Path(binding['authority']['path']), binding['authority']['sha256'])
    native = original['pinned_json'](Path(binding['native']['path']), binding['native']['sha256'])
    for key, value in original['EXPECTED'].items(): need(type(authority.get(key)) is type(value) and authority[key] == value, 'bootstrap-fact')
    need(native.get('accepted') is True and native.get('commit') == c['COMMIT'] and native.get('tree') == c['TREE'], 'native-facts-unaccepted')
    need(native.get('source') == str(c['SOURCE']) and native.get('output') == str(original['OUTPUT']), 'native-paths')
    evidence = native.get('external_evidence', {})
    for key in original['EXTERNAL_EVIDENCE']: need(type(evidence.get(key)) is str and bool(evidence[key].strip()), 'missing-external-evidence')
    paths = guarded_paths(c, binding, native)
    before = bracket(P, paths)
    # Exact original input verifier: same Source/map/ownership/tool resolution.
    bun = original['verify_inputs'](native)
    need(bracket(P, paths) == before, 'ancestor-changed-during-original-verify')
    need(original['pinned_json'](Path(binding['native']['path']), binding['native']['sha256']) == native and original['pinned_json'](Path(binding['authority']['path']), binding['authority']['sha256']) == authority, 'facts-raced')
    need(A['window_open'](auth, now()), 'window-ended-during-input-verification')
    need(not Path(native['output']).exists() and not Path(native['output']).is_symlink(), 'output-collision-no-retry')
    return bun, native


def attestation(c, P, binding, native, binding_path):
    """Fresh policy result for every ancestor of every file native-api.ts checks."""
    targets = {Path(binding_path), Path(binding['native']['path']), Path(binding['authority']['path']),
               c['OLD'] / 'source-inputs.json', ROOT / 'prologue.assembled.py', ROOT / ATTESTATION,
               Path(native['bindings']['bun']['path']), Path(native['output']) / 'collab1-state.json'}
    source_map = c['decode'](c['pinned_file'](c['OLD'] / 'source-inputs.json', binding['source_map_sha256'], bound=1048576), bound=1048576)
    targets |= {c['SOURCE'] / rel for rel in source_map['files']}
    parents = sorted({str(t.parent) for t in targets} - {str(Path(native['output']))})
    entries = {}
    for parent in parents:
        for path, vector in P['ancestors'](Path(parent), include_leaf=True):
            c['need'](entries.get(path, vector) == vector, 'attestation-raced')
            entries[path] = vector
    return (json.dumps({'policy': c['POLICY_NAME'], 'entries': sorted(entries.items())},
                       sort_keys=True, separators=(',', ':')) + '\n').encode()


def write_private(c, raw):
    fd = c['physical_dir'](ROOT, private=True)
    try:
        leaf = os.open(ATTESTATION, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        with os.fdopen(leaf, 'wb') as stream:
            stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        os.fsync(fd)
    finally:
        os.close(fd)
    return hashlib.sha256(raw).hexdigest()


def accept_frame(c, store, pin, binding, auth, line, send=None):
    frame = c['decode'](line)
    c['need'](type(frame) is dict and set(frame) == {'type', 'root', 'argv', 'boot', 'owner', 'tools', 'interpreter'} and frame['type'] == 'remote-exec-ready', 'event-shape')
    argv = frame['argv']; root = frame['root']
    c['need'](type(argv) is list and len(argv) == 7 and argv[0] == 'bun' and argv[1] == root + '/kit/scripts/sched-lanes/collab1-remote.ts' and argv[2] == root and argv[3] == c['COMMIT'] and argv[4] == 'gpt-6.1-sol' and argv[5] == 'scripts/ci-run.ts', 'original-native-argv')
    c['need'](frame['boot'] == binding['test2_boot'] and frame['owner']['boot'] == frame['boot'], 'remote-boot-mismatch')
    c['need'](frame['owner']['argv_sha256'] == hashlib.sha256(b'\0'.join(a.encode() for a in argv) + b'\0').hexdigest(), 'original-exec-argv-hash')
    # Interpreter self-pin and held-client correspondence, both before GO1.
    c['need'](frame['interpreter'] == auth['interpreter']['value'], 'interpreter-pin')
    c['need'](type(frame['tools']) is dict and frame['tools'].get('docker') == {'path': auth['client']['value']['path'], 'sha256': auth['client']['value']['sha256']}, 'client-pin')
    observations = {}
    def put(key, value, producer): observations[key] = {'value': value, 'producer': producer, 'phase': 'staging'}
    put('remote_location', root, 'original-launch-argv'); put('remote_source', root + '/tree', 'original-exec-prologue')
    put('remote_boot', frame['boot'], 'test2-boot'); put('ci_run_id', argv[6], 'original-launch-argv')
    # Presence facts; the Bun argv hash is expected, not observed, until exec.
    put('ci_owner', frame['owner'], 'original-exec-prologue-presence'); put('remote_tools', frame['tools'], 'test2-runtime')
    put('remote_interpreter', frame['interpreter'], 'original-exec-prologue')
    ack = ('GO ' + hashlib.sha256(line).hexdigest() + '\n').encode()
    with store.exclusive():
        d = c['bind'](store, pin)
        c['need'](not d['stop_requested'] and d['local'] is not None, 'stop-before-ACK')
        for key, field in observations.items(): c['put'](d, key, field['value'], field['producer'], field['phase'])
        c['commit'](store, d)  # file + directory fsync before irreversible GO
        if send is not None: c['need'](send(ack) == len(ack), 'ack-uncertain')
    return ack


def accept_frame2(c, store, pin, line, send):
    """Commit frame 2 (D6); write GO2 only for a consistent result with no stop."""
    frame = c['decode'](line, bound=FRAME_MAX)
    c['need'](type(frame) is dict and set(frame) == c['FRAME2_KEYS'] and frame['type'] == 'context-qualification' and frame['schema'] == 'r63-context-frame-v1', 'frame2-shape')
    ack = ('GO2 ' + hashlib.sha256(line).hexdigest() + '\n').encode()
    with store.exclusive():
        d = c['bind'](store, pin)
        c['need'](d['observed']['ci_owner']['value'] is not None and d['observed']['context_qualification']['value'] is None, 'frame2-order')
        c['put'](d, 'context_qualification', frame, 'original-exec-prologue', 'staging')
        c['commit'](store, d)
        if d['stop_requested'] or frame['outcome'] != CONSISTENT or frame['wrapper_code'] is not None:
            return False
        c['need'](send(ack) == len(ack), 'ack-uncertain')
    return True


class RealLoopDeps:
    def __init__(self, child, event_read, ack_write):
        import select, time
        self.child = child; self.event_read = event_read; self.ack_write = ack_write
        self._select = select.select; self._time = time
        self.ack_open = True
    def poll(self): return self.child.poll()
    def read(self):
        if self._select([self.event_read], [], [], 1)[0]: return os.read(self.event_read, FRAME_MAX + 1)
        return None
    def write_ack(self, raw): return os.write(self.ack_write, raw)
    def close_ack(self):
        if self.ack_open: os.close(self.ack_write); self.ack_open = False
    def now(self): return self._time.monotonic()


def owner_loop(c, store, pin, binding, auth, host, deps):
    buffer = b''; frames = 0; gate_open = False; last = 0.0; uncertain = False
    while deps.poll() is None:
        chunk = deps.read()
        if chunk:
            buffer += chunk; c['need'](len(buffer) <= FRAME_MAX, 'event-bound')
            if b'\n' in buffer:
                c['need'](buffer.count(b'\n') == 1 and buffer.endswith(b'\n'), 'event-frame')
                if frames == 0:
                    accept_frame(c, store, pin, binding, auth, buffer, deps.write_ack)
                elif frames == 1:
                    if accept_frame2(c, store, pin, buffer, deps.write_ack):
                        gate_open = True; last = deps.now()  # first produce keeps the 15 s spacing after GO2
                    else:
                        deps.close_ack()  # no GO2: prologue sees EOF and exits 78 without exec
                else:
                    c['need'](False, 'extra-frame')
                frames += 1; buffer = b''
        if not gate_open:
            continue  # zero host.produce calls before D6 commit and GO2
        now = deps.now()
        if now - last >= 15:
            record = c['bind'](store, pin)
            if record['stop_requested']: last = now; continue
            if record['observed']['ci_owner']['value'] is not None:
                try:
                    facts = host.produce(record)
                    if facts: c['capture'](store, pin, facts)
                except Exception:
                    # Never erase a prior identity or manufacture a
                    # stopped/lease result from an unavailable read.
                    uncertain = True
            last = now
    with store.exclusive():
        record = c['bind'](store, pin)
        if not record['stop_requested']:
            record['phase'] = 'uncertain' if uncertain or buffer or not gate_open else 'collector-ended'; c['commit'](store, record)
    return deps.poll()


def owner(binding_path, pin):
    import datetime
    # Sealed authority first: no binding read, recovery/host load, host metadata or OS action before it passes.
    # Internal launch descendant: always the launch window, and the approved
    # operator LAUNCH vector is recomputed from the received B/P plus the SEALED
    # operator Python before the binding is read.
    A = load('authority'); auth = A['gate'](A['SEALED'], datetime.datetime.now(datetime.timezone.utc), purpose='launch')
    A['admit_launch'](auth, str(ROOT), binding_path, pin)
    import subprocess
    binding_path = Path(binding_path)
    c = load('recovery'); binding = c['decode'](c['pinned_file'](binding_path, pin))
    host = load('host')['Host'](binding, pin, str(binding_path), auth, purpose='launch'); host.check_host()
    auth = host.auth
    store = c['Store']()
    try:
        record = c['bind'](store, pin)
        c['need'](record['local'] is not None and record['local']['pgid'] == os.getpgrp() and record['local']['sid'] == os.getsid(0) and not record['stop_requested'], 'not-owned-session')
        bun, native = gate(binding, pin, binding_path, auth)
        attest_sha = write_private(c, attestation(c, c['policy'](), binding, native, binding_path))
        c['need'](not Path(native['output']).exists() and not Path(native['output']).is_symlink(), 'output-collision')
        event_read, event_write = os.pipe(); ack_read, ack_write = os.pipe()
        prelude = 'import os,sys; a,b=int(sys.argv[1]),int(sys.argv[2]); x,y=os.dup(a),os.dup(b); os.dup2(x,3); os.dup2(y,4); os.set_inheritable(3,True); os.set_inheritable(4,True); [os.close(z) for z in set((a,b,x,y)) if z not in (3,4)]; os.execv(sys.argv[3],sys.argv[3:])'
        argv = [binding['tools']['python']['path'], '-I', '-B', '-c', prelude, str(event_write), str(ack_read), bun, '--no-env-file', '--config=/dev/null', str(ROOT / 'native-api.ts'), str(binding_path), pin, attest_sha]
        child = subprocess.Popen(argv, cwd=c['SOURCE'], stdin=subprocess.DEVNULL, pass_fds=(event_write, ack_read))
        os.close(event_write); os.close(ack_read)
        deps = RealLoopDeps(child, event_read, ack_write)
        try:
            return owner_loop(c, store, pin, binding, auth, host, deps)
        finally:
            os.close(event_read); deps.close_ack()
    finally:
        store.close()


if __name__ == '__main__':
    try: raise SystemExit(owner(sys.argv[1], sys.argv[2]))
    except BaseException as error:
        if isinstance(error, SystemExit) and type(error.code) is int: raise
        sys.stderr.write('NATIVE OWNER UNCERTAIN/REFUSED; retain record, no retry, remote closure unknown.\n')
        raise SystemExit(78)
