"""Local static check by default. One explicit MI-only test2 observation.

Versioned successor of M-test2-current-a53d8130-v2 (ORIGIN): the same observer, with argv templates that name
no machine path and render-argv.py, the one step that renders them for this packet's physical folder."""
import ast
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

ROOT = Path(__file__).absolute().parent
ORIGIN = 'M-test2-current-a53d8130-v2'
HOST = 'gmahoney-test2'
OPTIONS = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
           '-o', 'UpdateHostKeys=no', '-o', 'ForwardAgent=no',
           '-o', 'ConnectionAttempts=1', '-o', 'ConnectTimeout=10',
           '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
           '-o', 'ClearAllForwardings=yes']
JUMP = ['ssh', *OPTIONS, '-W', '%h:%p', 'ad-test-bastion']
SSH = ['ssh', *OPTIONS, '-o', 'ProxyCommand=' + ' '.join(JUMP),
       '-o', 'HostName=gmahoney-test2.ov-agent-farm.svc.cluster.local',
       '-l', 'horde', '-p', '22', HOST, 'python3 -I -S -B -']
FILES = ('mi-qualify.py', 'capture.py', 'remote-observe.py', 'check-fakes.py', 'render-argv.py',
         'MI-HANDOFF.md', 'RECOVERY.md', 'mi-check.argv.json', 'mi-observe.argv.json')


def load_own(name):
    spec = importlib.util.spec_from_file_location('own_' + name, ROOT / (name + '.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def checked_bytes():
    """No imports, subprocesses, SSH or probes during check."""
    if {p.name for p in ROOT.iterdir()} != {*FILES, 'manifest.json', 'SHA256SUMS'}:
        raise ValueError('population')
    p = ROOT / 'manifest.json'
    if p.is_symlink() or p.stat().st_size > 16384:
        raise ValueError('manifest')
    m = json.loads(p.read_text())
    if (set(m) != {'version', 'origin', 'effect', 'files'} or m['version'] != 3 or m['origin'] != ORIGIN
            or m['effect'] != 'DATA_ONLY_NOT_ADMISSION' or set(m['files']) != set(FILES)):
        raise ValueError('manifest')
    sums = ROOT / 'SHA256SUMS'
    if sums.is_symlink() or sums.stat().st_size > 16384:
        raise ValueError('sums')
    pins = {**m['files'], 'manifest.json': hashlib.sha256(p.read_bytes()).hexdigest()}
    if sums.read_text() != ''.join('%s  %s\n' % (pins[n], n) for n in sorted(pins)):
        raise ValueError('sums')
    contents = {}
    for name in FILES:
        p = ROOT / name
        if p.is_symlink() or not p.is_file() or p.stat().st_size > 131072:
            raise ValueError('member')
        raw = p.read_bytes()
        if hashlib.sha256(raw).hexdigest() != m['files'][name]:
            raise ValueError('hash')
        if name.endswith('.py'):
            ast.parse(raw, filename=name)
        if name.endswith('.json'):
            json.loads(raw)
        contents[name] = raw
    return contents


def refusal(reason, **fields):
    return {'effect': 'DATA_ONLY_NOT_ADMISSION', 'state': 'REFUSED',
            'reason': reason, 'native_admission': None, **fields}


def validated(raw):
    if len(raw) > 49152 or not raw.endswith(b'\n') or raw.count(b'\n') != 1:
        raise ValueError('framing')
    doc = json.loads(raw)
    load_own('remote-observe').validate(doc)  # own declarations only, no probes
    return doc


def classify_stderr(raw):
    if not raw:
        return None
    # Keep the safe terminal refusal class even when SSH prefixes a warning;
    # every diagnostic byte remains withheld and every stderr still refuses.
    if raw.splitlines()[-1:] == [b'Host key verification failed.']:
        return 'host_key_refused'
    return {b'Host key verification failed.\r\n': 'host_key_refused',
            b'Host key verification failed.\n': 'host_key_refused',
            b'horde@gmahoney-test2.ov-agent-farm.svc.cluster.local: Permission denied (publickey).\r\n': 'authentication_refused'}.get(raw, 'unknown_stderr_withheld')


def observe(contents, run):
    body = contents['capture.py'] + b'\n' + contents['remote-observe.py']
    captured = run(SSH, body, 65, 49152, 4096)
    stderr = captured['stderr']
    if captured['failure'] or captured['code'] != 0 or stderr:
        partial = None
        try:
            partial = validated(captured['stdout'])
        except (ValueError, TypeError, KeyError, UnicodeError):
            pass
        return refusal(captured['failure'] or classify_stderr(stderr) or 'transport_refused',
                       stderr_bytes_withheld=len(stderr), partial=partial)
    try:
        return validated(captured['stdout'])
    except (ValueError, TypeError, KeyError, UnicodeError):
        return refusal('remote_shape_refused', stdout_bytes_withheld=len(captured['stdout']))


def main(argv):
    if argv not in ([], ['check'], ['observe', '--mi-observe-once', HOST]):
        print(json.dumps(refusal('input_refused'))); return 64
    try:
        contents = checked_bytes()
    except (OSError, ValueError, TypeError, KeyError, SyntaxError):
        print(json.dumps(refusal('static_check_refused'))); return 78
    if argv in ([], ['check']):
        print(json.dumps({'effect': 'DATA_ONLY_NOT_ADMISSION', 'state': 'STATIC_CHECK_OK',
                          'members': len(contents), 'host_calls': 0, 'native_admission': None}))
        return 0
    try:
        doc = observe(contents, load_own('capture').bounded_run)
    except (OSError, ValueError, TypeError, KeyError, UnicodeError):
        doc = refusal('observer_internal_refused')
    print(json.dumps(doc, sort_keys=True, separators=(',', ':')))
    return 0 if doc['state'] == 'OBSERVED_DATA_ONLY' else 78


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
