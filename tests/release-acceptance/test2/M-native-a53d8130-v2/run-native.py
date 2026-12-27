#!/usr/bin/python3
"""MI-only, one fresh full collab1 call. Root must finalize both literal pins.

No product module is imported here. No CLI option bypasses admission. This is
an external envelope, not a replacement for any existing native safety gate.
"""
import datetime
import hashlib
import json
import os
from pathlib import Path
import stat
import shutil
import subprocess
import sys

AUTH_PIN = None
NATIVE_PIN = None
HERE = Path('/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-native-a53d8130-v2')
AUTHORITY = HERE.parent / 'M-bootstrap-a53d8130-v5.gate-accepted.json'
NATIVE = HERE / 'native-qualification.accepted.json'
SOURCE = Path('/home/horde/projects/claude-slack-channel-bots-project/claude-slack-channel-bots-main')
OUTPUT = HERE / 'collab1-full-M-a53d8130-attempt1'
COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
EXPECTED = dict(accepted=True, commit=COMMIT, tree=TREE,
                job='j20261225174159-26cb83',
                packet_seal='3478c2a9e80e19d5f783b7493eabacbd278eb1531d4846b73b435cde51e3d9a4',
                context_seal='74c6a1529bf5b88d2812940d2742588c487e0b40226c3a2df3d2318c1a3a4a2a',
                ordered_M_provenance_credit=True, full_unit_credit=True)
START = datetime.datetime(2026, 12, 25, 17, 30, tzinfo=datetime.timezone.utc).timestamp()
END = datetime.datetime(2026, 12, 26, 6, 30, tzinfo=datetime.timezone.utc).timestamp()

EXTERNAL_EVIDENCE = ('source_exact_M', 'physical_host_separation',
                     'drain_and_residual_stop', 'operator_route',
                     'whole_run_window_and_cleanup_plan')
TOOL_ROLES = ('bun', 'git', 'tar', 'ssh', 'scp')


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read_file(path, *, tool=False):
    """Physical regular inputs; only pinned tools may belong to uid 0.

    Installed tools can have multiple links, whose count is pinned. Authority,
    map and Source files stay single-link and current-user owned.
    """
    require(path.is_absolute() and path.resolve() == path, 'nonphysical input')
    for parent in path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode), 'unsafe parent')
    before = path.lstat()
    def safe(info):
        owner = info.st_uid in (0, os.getuid()) if tool else info.st_uid == os.getuid()
        links = info.st_nlink >= 1 if tool else info.st_nlink == 1
        return (stat.S_ISREG(info.st_mode) and owner and links
                and not info.st_mode & 0o7022
                and (not tool or bool(info.st_mode & 0o111)))
    require(safe(before), 'unsafe file before open')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        require(safe(info) and (info.st_dev, info.st_ino, info.st_mode) ==
                (before.st_dev, before.st_ino, before.st_mode), 'unsafe opened file')
        raw = stream.read()
        after = os.fstat(stream.fileno())
    def identity(info):
        return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_nlink,
                info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    require(identity(before) == identity(info) == identity(after), 'input changed')
    return raw, info


def owned_file(path):
    return read_file(path)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate JSON key')
        result[key] = value
    return result


def pinned_json(path, pin):
    require(isinstance(pin, str) and len(pin) == 64
            and all(c in '0123456789abcdef' for c in pin), 'Root pin absent')
    raw, _ = owned_file(path)
    require(hashlib.sha256(raw).hexdigest() == pin, 'Root pin differs')
    value = json.loads(raw, object_pairs_hook=unique_object)
    require(isinstance(value, dict), 'not a JSON object')
    return value


def admit(now, authority, native):
    for key, expected in EXPECTED.items():
        require(type(authority.get(key)) is type(expected) and authority[key] == expected,
                'bootstrap fact differs: ' + key)
    require(native.get('accepted') is True and native.get('commit') == COMMIT
            and native.get('tree') == TREE, 'native qualification absent')
    require(native.get('source') == str(SOURCE) and native.get('output') == str(OUTPUT), 'native paths differ')
    evidence = native.get('external_evidence')
    require(isinstance(evidence, dict), 'external admission evidence absent')
    for key in EXTERNAL_EVIDENCE:
        require(isinstance(evidence.get(key), str) and bool(evidence[key].strip()),
                'external evidence absent: ' + key)
    # The admitted MI whole-run plan accounts for the real Source bounds,
    # unbounded preparation/builds, leases and remote cleanup. No new TTL,
    # collector-derived minimum, total timeout or qualification-only run.
    require(START <= now < END, 'outside granted window')


def run_once(now, verify, launch):
    """Single decision/call seam; controls inject synthetic records and no process."""
    authority = pinned_json(AUTHORITY, AUTH_PIN)
    native = pinned_json(NATIVE, NATIVE_PIN)
    admit(now(), authority, native)
    bun = verify(native)
    # Verify may take time; do not carry an old window reading into launch.
    require(pinned_json(AUTHORITY, AUTH_PIN) == authority
            and pinned_json(NATIVE, NATIVE_PIN) == native, 'admission changed')
    admit(now(), authority, native)
    require(not OUTPUT.exists() and not OUTPUT.is_symlink(), 'fresh output required; no retry')
    return launch([bun, '--no-env-file', '--config=/dev/null',
                   str(SOURCE / 'scripts/sched-lanes/collab1-part.ts'), COMMIT,
                   '--output', str(OUTPUT)])


def verify_inputs(native):
    # Finite local route: full committed Source map plus five called tools.
    # Existing MI shell/bastion qualification is retained in operator_route;
    # never discover config, credentials or a universal environment inventory.
    bindings = native.get('bindings')
    require(isinstance(bindings, dict) and set(bindings) == {*TOOL_ROLES, 'source_map'},
            'required tool/map bindings differ')
    paths = set()
    for role, item in bindings.items():
        path = Path(item['path'])
        require(str(path) not in paths, 'duplicate binding')
        paths.add(str(path))
        raw, info = read_file(path, tool=role in TOOL_ROLES)
        require([info.st_dev, info.st_ino, info.st_uid, info.st_nlink,
                 stat.S_IMODE(info.st_mode)] == item['identity']
                and hashlib.sha256(raw).hexdigest() == item['sha256'], 'binding changed')
        if role == 'source_map':
            require(path == HERE / 'source-inputs.json', 'source map path differs')
        elif role != 'bun':
            resolved = shutil.which(role)
            require(resolved is not None and Path(resolved).resolve() == path,
                    'called tool route differs')
    verify_source(native)
    return bindings['bun']['path']


def verify_source(native):
    require(SOURCE.resolve() == SOURCE, 'nonphysical source')
    s = SOURCE.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid()
            and not s.st_mode & 0o002
            and [s.st_dev, s.st_ino] == native.get('source_identity'), 'source identity changed')
    raw, _ = owned_file(HERE / 'source-inputs.json')
    inventory = json.loads(raw, object_pairs_hook=unique_object)
    require(inventory.get('commit') == COMMIT and inventory.get('tree') == TREE,
            'source inventory identity differs')
    files = inventory.get('files')
    require(isinstance(files, dict) and len(files) == 1655
            and all(name in files for name in ('scripts/sched-lanes/collab1-part.ts',
                'scripts/ci-run.ts', 'scripts/real-agent-matrix.ts',
                'src/atomic-write.ts', 'package.json', 'tsconfig.json')),
            'source inventory incomplete')
    for relative, expected in files.items():
        require(isinstance(relative, str) and not Path(relative).is_absolute()
                and all(part not in ('..', '.', '.git') for part in relative.split('/')),
                'unsafe source inventory path')
        raw, s = owned_file(SOURCE / relative)
        require(len(raw) == expected['bytes']
                and hashlib.sha256(raw).hexdigest() == expected['sha256']
                and bool(s.st_mode & 0o111) == (expected['mode'] == '100755'), 'source input changed')


def main():
    require(len(sys.argv) == 1, 'no options supported')
    # Do not inspect environment values or sanitize unknown inputs. Root owns
    # the actual shell/tool/SSH qualification; existing product guards remain.
    def launch(argv):
        return subprocess.run(argv, cwd=SOURCE, check=False).returncode
    return run_once(lambda: datetime.datetime.now(datetime.timezone.utc).timestamp(), verify_inputs, launch)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, KeyError, TypeError, json.JSONDecodeError):
        sys.stderr.write('REFUSED: M native admission or input binding failed; stop, no retry.\n')
        sys.exit(2)
