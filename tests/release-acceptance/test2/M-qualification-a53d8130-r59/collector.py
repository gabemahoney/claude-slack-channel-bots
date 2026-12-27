#!/usr/bin/python3
"""MI-only factual collector, trusted-admin-configured-v1: configured private group, finite refusal codes."""
import ast
import hashlib
import errno
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import sys
from types import ModuleType, SimpleNamespace

HERE = Path(__file__).absolute().parent
OLD = HERE.parent / 'M-native-a53d8130-v2'
PINS = {
    'capture-bindings.py': '2bb197a1aeed977991951dde2103f552e701d28c881c5a33a8a0b6bb42ad7b56',
    'run-native.py': '43f990f27409b1ccc93af94e25f78724f40260575f377f4a53836a6d9da61148',
    'source-inputs.json': 'b4bd1f92cca3005df664cda5fb78d608afac4db360271313f7d642ebbbe501db',
}
PIN_ROLES = dict(zip(PINS, ('capture_code', 'guard_code', 'source_map')))
BOOT = Path('/proc/sys/kernel/random/boot_id')
MAX_FILE = 128 * 1024 * 1024
MAX_OUTPUT = 32768
STAGES = frozenset(('dispatch', 'static', 'pins', 'loader', 'host', 'boot',
                    'tool', 'old_source', 'old_tool', 'old_map', 'crosscheck',
                    'recheck', 'output', 'private_group'))
ROLES = frozenset(('packet', 'host', 'boot', 'source', 'capture_code',
                   'guard_code', 'source_map', 'python', 'ssh', 'bash',
                   'bun', 'git', 'tar', 'scp', 'public_accounts'))
PREDICATES = frozenset(('ARGV', 'AVAILABLE', 'MANIFEST', 'HASH', 'AST',
    'PATH', 'PHYSICAL', 'BOOT_PATH', 'OPEN_DIRECTORY', 'PARENT_DIRECTORY',
    'PARENT_OWNER', 'PARENT_MODE', 'STAT', 'REGULAR', 'OWNER', 'LINKS',
    'MODE', 'EXECUTABLE', 'OPEN_FILE', 'OPEN_IDENTITY', 'SIZE', 'READ', 'CLOSE',
    'READ_IDENTITY', 'LENGTH', 'OLD_FUNCTIONS', 'OLD_REQUIRE', 'SOURCE_SAFE',
    'SOURCE_STABLE', 'LOOKUP', 'PRESENT', 'ACCOUNT', 'HOSTNAME', 'BOOT_TEXT',
    'BOOT_UUID', 'OLD_KIND', 'SSH_MATCH', 'MAP_MATCH', 'HOST_STABLE',
    'BOOT_STABLE', 'SERIALIZE', 'OUTPUT_BOUND', 'WRITE', 'FLUSH', 'UNEXPECTED', 'PRIVATE_GROUP_UNESTABLISHED',
    'PRIVATE_GROUP_STALE', 'PARENT_IDENTITY', 'PARENT_ACL', 'PARENT_FILESYSTEM'))
WHERE = ('dispatch', 'packet', 'ARGV')
PROOF = None
POLICY = 'trusted-admin-configured-v1'
MEMBERS = frozenset(('collector.py', 'check-collector.py', 'CONTRACT.md',
    'lane-plan.json', 'source-pins.json', 'qualification-records.py',
    'sysadmin-facts.md', 'USER-ASK.md'))
PUBLIC_NAMES = ('nsswitch.conf', 'passwd', 'group')
PUBLIC_LIMIT = 1024 * 1024
MAX_PARENTS = 128


class Refused(Exception):
    pass


def mark(stage, role, predicate='AVAILABLE'):
    global WHERE
    if stage not in STAGES or role not in ROLES or predicate not in PREDICATES:
        raise Refused(('dispatch', 'packet', 'UNEXPECTED'))
    WHERE = (stage, role, predicate)


def point(predicate):
    mark(WHERE[0], WHERE[1], predicate)


def require(ok, predicate):
    if not ok:
        raise Refused((WHERE[0], WHERE[1], predicate))


def attempt(predicate, function, *args, **kwargs):
    point(predicate)
    try:
        return function(*args, **kwargs)
    except (OSError, KeyError, UnicodeError, SyntaxError, json.JSONDecodeError):
        # Preserve the failed operation before descriptor cleanup runs.
        raise Refused(WHERE) from None


def close_owned(fd, failed):
    """Attempt one close; an earlier failure and its diagnostic own the result."""
    global WHERE
    previous = WHERE
    try:
        attempt('CLOSE', os.close, fd)
    except BaseException:
        if not failed:
            raise
    finally:
        if failed:
            WHERE = previous


def identity(info):
    return tuple(getattr(info, key) for key in (
        'st_dev', 'st_ino', 'st_uid', 'st_gid', 'st_nlink', 'st_mode', 'st_size',
        'st_mtime_ns', 'st_ctime_ns'))


def caller_identity():
    uid, euid, suid = os.getresuid()
    gid, egid, sgid = os.getresgid()
    require((uid, euid, gid, egid) ==
            (os.getuid(), os.geteuid(), os.getgid(), os.getegid()),
            'PRIVATE_GROUP_UNESTABLISHED')
    return (uid, euid, gid, egid, suid, sgid)


def filesystem_kind(fd):
    # Linux native ABI only. No process/environment/config inspection.
    import ctypes
    require(sys.platform == 'linux', 'PARENT_FILESYSTEM')
    require(ctypes.sizeof(ctypes.c_void_p) == ctypes.sizeof(ctypes.c_long) == 8, 'PARENT_FILESYSTEM')
    libc = ctypes.CDLL(None, use_errno=True)
    buffer = ctypes.create_string_buffer(256)
    function = libc.fstatfs
    function.argtypes = (ctypes.c_int, ctypes.c_void_p)
    function.restype = ctypes.c_int
    require(function(fd, buffer) == 0, 'PARENT_FILESYSTEM')
    return ctypes.c_long.from_buffer(buffer).value


def access_acl_absent(fd):
    point('PARENT_ACL')
    try:
        os.getxattr(fd, 'system.posix_acl_access')
    except OSError as error:
        require(error.errno == errno.ENODATA, 'PARENT_ACL')
    else:
        # Any value, including empty/malformed ACL bytes, refuses.
        require(False, 'PARENT_ACL')


def parent_safe(fd, info, bootstrap):
    require(stat.S_ISDIR(info.st_mode), 'PARENT_DIRECTORY')
    uid = os.getuid()
    require(info.st_uid == 0 if bootstrap else info.st_uid in (0, uid), 'PARENT_OWNER')
    require(not info.st_mode & 0o002, 'PARENT_MODE')
    if bootstrap:
        require(not info.st_mode & 0o020, 'PARENT_MODE')
    elif info.st_mode & 0o020:
        # Trusted box admins and the caller account are the administrative
        # boundary; the configured-membership proof is the group premise.
        require(PROOF is not None and info.st_uid == uid
                and info.st_gid == PROOF['caller'][2], 'PRIVATE_GROUP_UNESTABLISHED')
        # Known local Linux POSIX ACL implementations; other filesystem types refuse.
        require(attempt('PARENT_FILESYSTEM', filesystem_kind, fd) in
                (0xef53, 0x58465342, 0x01021994), 'PARENT_FILESYSTEM')
        access_acl_absent(fd)


def read_public(path, *, tool=False, boot=False, bootstrap=False):
    """Pin every ancestor until final read/recheck, with a strict proof bootstrap."""
    point('PHYSICAL')
    require(path.is_absolute() and path == attempt('PHYSICAL', path.resolve, strict=True), 'PHYSICAL')
    require(not boot or path == BOOT, 'BOOT_PATH')
    parts = path.parts
    require(2 <= len(parts) <= MAX_PARENTS + 1, 'PATH')
    owned = []
    failed = True
    try:
        root = attempt('OPEN_DIRECTORY', os.open, '/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        owned.append(root)  # Ownership precedes every operation that may fail.
        root_info = attempt('STAT', os.fstat, root)
        parent_safe(root, root_info, bootstrap)
        parents = [(root, root_info, None, None)]
        directory = root
        for part in parts[1:-1]:
            named = attempt('STAT', os.stat, part, dir_fd=directory, follow_symlinks=False)
            child = attempt('OPEN_DIRECTORY', os.open, part,
                            os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            owned.append(child)
            info = attempt('STAT', os.fstat, child)
            require(identity(named) == identity(info), 'PARENT_IDENTITY')
            parent_safe(child, info, bootstrap)
            parents.append((child, info, directory, part))
            directory = child
        before = attempt('STAT', os.stat, parts[-1], dir_fd=directory, follow_symlinks=False)

        def safe(info):
            require(stat.S_ISREG(info.st_mode), 'REGULAR')
            require(info.st_uid == 0 if bootstrap else info.st_uid in (0, os.getuid()), 'OWNER')
            require(info.st_nlink == 1 if bootstrap else info.st_nlink >= 1, 'LINKS')
            require(not info.st_mode & 0o7022, 'MODE')
            require(not bootstrap or bool(info.st_mode & 0o004), 'MODE')
            require(not tool or bool(info.st_mode & 0o111), 'EXECUTABLE')

        safe(before)
        fd = attempt('OPEN_FILE', os.open, parts[-1],
                     os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        owned.append(fd)
        opened = attempt('STAT', os.fstat, fd)
        safe(opened)
        require(identity(before) == identity(opened), 'OPEN_IDENTITY')
        limit = PUBLIC_LIMIT if bootstrap else 128 if boot else MAX_FILE
        require(0 <= opened.st_size <= limit, 'SIZE')
        data = bytearray()
        while True:
            chunk = attempt('READ', os.read, fd, min(65536, limit + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
            require(len(data) <= limit, 'SIZE')
        after = attempt('STAT', os.fstat, fd)
        named = attempt('STAT', os.stat, parts[-1], dir_fd=directory, follow_symlinks=False)
        require(identity(before) == identity(after) == identity(named), 'READ_IDENTITY')
        require(boot or len(data) == opened.st_size, 'LENGTH')
        for ancestor, original, parent, name in reversed(parents):
            current = attempt('STAT', os.fstat, ancestor)
            require(identity(original) == identity(current), 'PARENT_IDENTITY')
            if parent is not None:
                named = attempt('STAT', os.stat, name, dir_fd=parent, follow_symlinks=False)
                require(identity(original) == identity(named), 'PARENT_IDENTITY')
            parent_safe(ancestor, current, bootstrap)
        failed = False
    finally:
        # Close all acquired descriptors exactly once, preserving first failure
        # across the entire cleanup, including a first close failure on success.
        first = None
        saved = WHERE
        for descriptor in reversed(owned):
            try:
                close_owned(descriptor, failed or first is not None)
            except BaseException as error:
                first = error
                saved = WHERE
        if first is not None and not failed:
            globals()['WHERE'] = saved
            raise first
    return bytes(data), opened


def public_snapshot():
    records = []
    for name in PUBLIC_NAMES:
        raw, info = read_public(Path('/etc') / name, bootstrap=True)
        records.append((raw, identity(info)))
    return tuple(records)


def parse_private_group(snapshot, caller):
    code = 'PRIVATE_GROUP_UNESTABLISHED'
    require(sys.platform == 'linux', code)
    uid, euid, gid, egid, suid, sgid = caller
    require(uid > 0 and uid == euid == suid and gid == egid == sgid, code)
    # Accept only a small fully parsed files-only NSS routing grammar.
    routing = {}
    nss = snapshot[0][0].decode('ascii')
    require(nss.endswith('\n') and all(c in '\n\t' or 32 <= ord(c) <= 126 for c in nss), code)
    for line in nss.splitlines():
        line = line.split('#', 1)[0].strip()
        if not line:
            continue
        require(':' in line and '\\' not in line, code)
        name, services = line.split(':', 1)
        name = name.strip()
        require(re.fullmatch(r'[a-z_]+', name) is not None, code)
        if name in ('passwd', 'group', 'initgroups'):
            require(name not in routing and services.split() == ['files'], code)
            routing[name] = 'files'
    require(routing.get('passwd') == routing.get('group') == 'files', code)
    accounts, groups = {}, {}
    locked_groups = set()
    uids, gids = set(), set()
    valid_name = r'[A-Za-z_][A-Za-z0-9_.-]{0,63}[$]?'
    def number(text):
        require(re.fullmatch(r'0|[1-9][0-9]{0,9}', text) is not None, code)
        value = int(text)
        require(value < 4294967295, code)
        return value
    for index, target, ids, width in ((1, accounts, uids, 7), (2, groups, gids, 4)):
        text = snapshot[index][0].decode('ascii')
        require(text.endswith('\n') and '\x00' not in text and '\r' not in text, code)
        for line in text.splitlines():
            fields = line.split(':')
            require(len(fields) == width and re.fullmatch(valid_name, fields[0]) is not None, code)
            name = fields[0]
            record_id = number(fields[2])
            require(name not in target and record_id not in ids, code)
            ids.add(record_id)
            if index == 1:
                target[name] = (record_id, number(fields[3]))
            else:
                members = [] if not fields[3] else fields[3].split(',')
                require(len(set(members)) == len(members)
                        and all(re.fullmatch(valid_name, m) is not None for m in members), code)
                target[name] = (record_id, members)
                # Only these exact public lock/sentinel values are supported.
                # gshadow/newgrp/sg grants remain an independent owner premise.
                if fields[1] in ('x', '!', '*'):
                    locked_groups.add(name)
            # No password value is emitted or used as a credential.
    names = [name for name, entry in accounts.items() if entry == (uid, gid)]
    require(len(names) == 1, code)
    name = names[0]
    require(name in groups and groups[name][0] == gid and name in locked_groups, code)
    require(all(user == name for user, entry in accounts.items() if entry[1] == gid), code)
    require(all(member in accounts for _, members in groups.values() for member in members), code)
    require(all(member == name for member in groups[name][1]), code)
    return name


def establish_private_group():
    mark('private_group', 'public_accounts', 'PRIVATE_GROUP_UNESTABLISHED')
    caller = attempt('PRIVATE_GROUP_UNESTABLISHED', caller_identity)
    snapshot = public_snapshot()
    point('PRIVATE_GROUP_UNESTABLISHED')
    name = attempt('PRIVATE_GROUP_UNESTABLISHED', parse_private_group, snapshot, caller)
    return dict(caller=caller, snapshot=snapshot, account=name)


def recheck_private_group():
    mark('recheck', 'public_accounts', 'PRIVATE_GROUP_STALE')
    require(PROOF is not None and caller_identity() == PROOF['caller'], 'PRIVATE_GROUP_STALE')
    current = public_snapshot()
    require(current == PROOF['snapshot'], 'PRIVATE_GROUP_STALE')
    point('PRIVATE_GROUP_STALE')
    require(parse_private_group(current, caller_identity()) == PROOF['account'], 'PRIVATE_GROUP_STALE')


def guard_declarations(raw):
    guard = ModuleType('sealed_native_declarations')
    guard.__file__ = str(OLD / 'run-native.py')
    exec(compile(raw, guard.__file__, 'exec'), guard.__dict__)
    return guard


def load_old():
    raw = {}
    for name, pin in PINS.items():
        mark('pins', PIN_ROLES[name])
        raw[name], _ = read_public(OLD / name)
        require(hashlib.sha256(raw[name]).hexdigest() == pin, 'HASH')
    mark('loader', 'guard_code', 'AST')
    guard = guard_declarations(raw['run-native.py'])

    def bounded_reader(path, *, tool=False):
        mark('old_tool' if tool else 'old_map', WHERE[1] if tool else 'source_map')
        data, info = read_public(path, tool=tool)
        require(tool or info.st_uid == os.getuid(), 'OWNER')
        require(tool or info.st_nlink == 1, 'LINKS')
        if path == OLD / 'source-inputs.json':
            require(hashlib.sha256(data).hexdigest() == PINS['source-inputs.json'], 'HASH')
        return data, info

    def old_require(ok, reason):
        codes = {'nonphysical source': 'PHYSICAL', 'unsafe source directory': 'SOURCE_SAFE',
                 'source directory changed': 'SOURCE_STABLE', 'required tool missing': 'PRESENT'}
        require(ok, codes.get(reason, 'OLD_REQUIRE'))

    def old_which(role):
        mark('old_tool', role, 'LOOKUP')
        return shutil.which(role)

    guard.read_file = bounded_reader
    guard.require = old_require
    mark('loader', 'capture_code', 'AST')
    tree = attempt('AST', ast.parse, raw['capture-bindings.py'])
    functions = [node for node in tree.body if isinstance(node, ast.FunctionDef)
                 and node.name in ('source_identity', 'capture')]
    require([node.name for node in functions] == ['source_identity', 'capture'], 'OLD_FUNCTIONS')
    namespace = dict(guard=guard, HERE=OLD, Path=Path, stat=stat, hashlib=hashlib,
                     shutil=SimpleNamespace(which=old_which))
    exec(compile(ast.Module(body=functions, type_ignores=[]),
                 str(OLD / 'capture-bindings.py'), 'exec'), namespace)
    original_source_identity = namespace['source_identity']

    def source_identity():
        # The sealed function performs resolve, lstat and runtime operations.
        # Its explicit requirements stay precise; unmarked failures are unknown.
        mark('old_source', 'source', 'UNEXPECTED')
        return original_source_identity()

    namespace['source_identity'] = source_identity
    return namespace['capture']


def tool_fact(path):
    require(isinstance(path, str) and path.startswith('/') and '\x00' not in path, 'PATH')
    point('PHYSICAL')
    physical = attempt('PHYSICAL', Path(path).resolve, strict=True)
    raw, info = read_public(physical, tool=True)
    return dict(path=str(physical), identity=[info.st_dev, info.st_ino,
                info.st_uid, info.st_nlink, stat.S_IMODE(info.st_mode)],
                sha256=hashlib.sha256(raw).hexdigest())


def capture():
    global PROOF
    PROOF = establish_private_group()
    old_capture = load_old()
    mark('host', 'host', 'ACCOUNT')
    uid = os.getuid()
    account = PROOF['account']
    require(account == 'horde' and uid == 1000, 'ACCOUNT')
    point('HOSTNAME')
    hostname = attempt('HOSTNAME', socket.gethostname)
    require(isinstance(hostname, str) and
            re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,252}', hostname), 'HOSTNAME')
    mark('boot', 'boot')
    boot_raw, _ = read_public(BOOT, boot=True)
    point('BOOT_TEXT')
    boot = attempt('BOOT_TEXT', boot_raw.decode, 'ascii').strip()
    require(re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', boot), 'BOOT_UUID')
    mark('tool', 'python', 'PATH')
    tools = {'python': tool_fact(sys.executable)}
    for role in ('ssh', 'bash'):
        mark('tool', role, 'LOOKUP')
        tools[role] = tool_fact(shutil.which(role))
    original = old_capture()
    mark('crosscheck', 'source_map')
    require(isinstance(original, dict) and original.get('kind') == 'DATA_ONLY_NOT_ACCEPTANCE', 'OLD_KIND')
    mark('crosscheck', 'ssh')
    require(original['bindings']['ssh'] == tools['ssh'], 'SSH_MATCH')
    mark('crosscheck', 'source_map')
    require(original['bindings']['source_map']['sha256'] == PINS['source-inputs.json'], 'MAP_MATCH')
    mark('recheck', 'boot')
    boot_after, _ = read_public(BOOT, boot=True)
    require(boot_raw == boot_after, 'BOOT_STABLE')
    mark('recheck', 'host', 'HOST_STABLE')
    require(os.getuid() == uid and socket.gethostname() == hostname
            and PROOF['account'] == account, 'HOST_STABLE')
    recheck_private_group()
    return dict(kind='DATA_ONLY_NOT_ADMISSION', accepted=None, native_admission=None,
                status='UNACCEPTED', dev2=dict(hostname=hostname, account=account,
                uid=uid, boot=boot), tools=tools, old_capture=original)


def check():
    mark('static', 'packet', 'MANIFEST')
    manifest_raw = attempt('READ', (HERE / 'manifest.json').read_bytes)
    manifest = attempt('MANIFEST', json.loads, manifest_raw)
    require(isinstance(manifest, dict) and set(manifest) == {'policy', 'members'}
            and manifest['policy'] == POLICY and isinstance(manifest['members'], dict)
            and set(manifest['members']) == MEMBERS, 'MANIFEST')
    for name, pin in sorted(manifest['members'].items()):
        point('READ')
        raw = attempt('READ', (HERE / name).read_bytes)
        require(hashlib.sha256(raw).hexdigest() == pin, 'HASH')
        if name.endswith('.py'):
            point('AST')
            attempt('AST', ast.parse, raw, filename=name)


def refusal(where, output_attempted=False):
    stage, role, predicate = where
    if stage not in STAGES or role not in ROLES or predicate not in PREDICATES:
        stage, role, predicate = 'dispatch', 'packet', 'UNEXPECTED'
    return dict(kind='REFUSED_NOT_ADMISSION', status='UNACCEPTED', stage=stage,
                role=role, predicate=predicate, accepted=None, native_admission=None,
                stdout='MAY_BE_PARTIAL' if output_attempted else 'NOT_ATTEMPTED')


def main(argv):
    global PROOF
    PROOF = None
    mark('dispatch', 'packet', 'ARGV')
    output_attempted = False
    try:
        require(type(argv) is list and argv in ([], ['--check'], ['--capture'])
                and all(type(item) is str for item in argv), 'ARGV')
        check()
        if not argv or argv == ['--check']:
            result = dict(kind='STATIC_CHECK_ONLY', accepted=None, native_admission=None)
        else:
            result = capture()
        mark('output', 'packet', 'SERIALIZE')
        output = attempt('SERIALIZE', json.dumps, result, sort_keys=True) + '\n'
        require(len(output.encode('utf-8')) <= MAX_OUTPUT, 'OUTPUT_BOUND')
        point('WRITE')
        output_attempted = True
        written = attempt('WRITE', sys.stdout.write, output)
        require(type(written) is int and written == len(output), 'WRITE')
        attempt('FLUSH', sys.stdout.flush)
        return 0
    except Refused as error:
        code = error.args[0]
    except Exception:
        code = (WHERE[0], WHERE[1], 'UNEXPECTED')
    # One bounded refusal attempt; neither stream can be rolled back or retried.
    # A broken refusal transport leaves the caller with an uncertain frame.
    try:
        message = json.dumps(refusal(code, output_attempted), sort_keys=True) + '\n'
        written = sys.stderr.write(message)
        if type(written) is int and written == len(message):
            sys.stderr.flush()
    except Exception:
        pass
    return 2


if __name__ == '__main__':
    # Both transports are explicitly completed above. Avoid interpreter shutdown
    # flushing a failed/partial stream again or printing its raw exception.
    os._exit(main(sys.argv[1:]))
