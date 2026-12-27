"""trusted-admin-configured-v1 policy: semantic closure extracted from frozen R59 collector.py.

Source: M-qualification-a53d8130-r59/collector.py (parent_safe, caller_identity,
filesystem_kind, access_acl_absent, read_public, public_snapshot,
parse_private_group, establish_private_group, recheck_private_group,
close_owned and the support they use). Semantics, codes and PREDICATES are
unchanged. The only structural delta is that every OS/filesystem/identity
operation goes through the narrow seam ``SYS`` so connected fakes can drive
the same code; the default seam calls the real functions lazily, so importing
this module performs no host call.
"""
import errno
import json
import os
from pathlib import Path
import re
import stat
import sys as _sys

BOOT = Path('/proc/sys/kernel/random/boot_id')
MAX_FILE = 128 * 1024 * 1024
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
PUBLIC_NAMES = ('nsswitch.conf', 'passwd', 'group')
PUBLIC_LIMIT = 1024 * 1024
MAX_PARENTS = 128
FS_MAGIC = (0xef53, 0x58465342, 0x01021994)
VECTOR = ('st_dev', 'st_ino', 'st_mode', 'st_uid', 'st_gid', 'st_ctime_ns', 'st_mtime_ns')


class RealSys:
    """Default seam: each method is the exact call R59 makes, bound at call time."""
    platform = _sys.platform

    def open(self, path, flags, dir_fd=None):
        return os.open(path, flags) if dir_fd is None else os.open(path, flags, dir_fd=dir_fd)

    def fstat(self, fd):
        return os.fstat(fd)

    def stat(self, name, dir_fd):
        return os.stat(name, dir_fd=dir_fd, follow_symlinks=False)

    def read(self, fd, size):
        return os.read(fd, size)

    def close(self, fd):
        return os.close(fd)

    def getxattr(self, fd, name):
        return os.getxattr(fd, name)

    def resolve(self, path):
        return path.resolve(strict=True)

    def getresuid(self):
        return os.getresuid()

    def getresgid(self):
        return os.getresgid()

    def getuid(self):
        return os.getuid()

    def geteuid(self):
        return os.geteuid()

    def getgid(self):
        return os.getgid()

    def getegid(self):
        return os.getegid()

    def fstatfs_magic(self, fd):
        # Linux native ABI only. No process/environment/config inspection.
        import ctypes
        require(_sys.platform == 'linux', 'PARENT_FILESYSTEM')
        require(ctypes.sizeof(ctypes.c_void_p) == ctypes.sizeof(ctypes.c_long) == 8, 'PARENT_FILESYSTEM')
        libc = ctypes.CDLL(None, use_errno=True)
        buffer = ctypes.create_string_buffer(256)
        function = libc.fstatfs
        function.argtypes = (ctypes.c_int, ctypes.c_void_p)
        function.restype = ctypes.c_int
        require(function(fd, buffer) == 0, 'PARENT_FILESYSTEM')
        return ctypes.c_long.from_buffer(buffer).value


SYS = RealSys()


def install(seam):
    """Replace the seam (connected fakes only); resets module proof state."""
    global SYS, PROOF, WHERE
    SYS = seam
    PROOF = None
    WHERE = ('dispatch', 'packet', 'ARGV')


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
        attempt('CLOSE', SYS.close, fd)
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


def vector(info):
    """(dev, ino, mode, uid, gid, ctime_ns, mtime_ns) as canonical decimal strings."""
    values = tuple(getattr(info, key) for key in VECTOR)
    require(all(type(v) is int and v >= 0 for v in values), 'STAT')
    return [str(v) for v in values]


def caller_identity():
    uid, euid, suid = SYS.getresuid()
    gid, egid, sgid = SYS.getresgid()
    require((uid, euid, gid, egid) ==
            (SYS.getuid(), SYS.geteuid(), SYS.getgid(), SYS.getegid()),
            'PRIVATE_GROUP_UNESTABLISHED')
    return (uid, euid, gid, egid, suid, sgid)


def filesystem_kind(fd):
    return SYS.fstatfs_magic(fd)


def access_acl_absent(fd):
    point('PARENT_ACL')
    try:
        SYS.getxattr(fd, 'system.posix_acl_access')
    except OSError as error:
        require(error.errno == errno.ENODATA, 'PARENT_ACL')
    else:
        # Any value, including empty/malformed ACL bytes, refuses.
        require(False, 'PARENT_ACL')


def parent_safe(fd, info, bootstrap):
    require(stat.S_ISDIR(info.st_mode), 'PARENT_DIRECTORY')
    uid = SYS.getuid()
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
        require(attempt('PARENT_FILESYSTEM', filesystem_kind, fd) in FS_MAGIC, 'PARENT_FILESYSTEM')
        access_acl_absent(fd)


def read_public(path, *, tool=False, boot=False, bootstrap=False):
    """Pin every ancestor until final read/recheck, with a strict proof bootstrap."""
    point('PHYSICAL')
    require(path.is_absolute() and path == attempt('PHYSICAL', SYS.resolve, path), 'PHYSICAL')
    require(not boot or path == BOOT, 'BOOT_PATH')
    parts = path.parts
    require(2 <= len(parts) <= MAX_PARENTS + 1, 'PATH')
    owned = []
    failed = True
    try:
        root = attempt('OPEN_DIRECTORY', SYS.open, '/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        owned.append(root)  # Ownership precedes every operation that may fail.
        root_info = attempt('STAT', SYS.fstat, root)
        parent_safe(root, root_info, bootstrap)
        parents = [(root, root_info, None, None)]
        directory = root
        for part in parts[1:-1]:
            named = attempt('STAT', SYS.stat, part, directory)
            child = attempt('OPEN_DIRECTORY', SYS.open, part,
                            os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            owned.append(child)
            info = attempt('STAT', SYS.fstat, child)
            require(identity(named) == identity(info), 'PARENT_IDENTITY')
            parent_safe(child, info, bootstrap)
            parents.append((child, info, directory, part))
            directory = child
        before = attempt('STAT', SYS.stat, parts[-1], directory)

        def safe(info):
            require(stat.S_ISREG(info.st_mode), 'REGULAR')
            require(info.st_uid == 0 if bootstrap else info.st_uid in (0, SYS.getuid()), 'OWNER')
            require(info.st_nlink == 1 if bootstrap else info.st_nlink >= 1, 'LINKS')
            require(not info.st_mode & 0o7022, 'MODE')
            require(not bootstrap or bool(info.st_mode & 0o004), 'MODE')
            require(not tool or bool(info.st_mode & 0o111), 'EXECUTABLE')

        safe(before)
        fd = attempt('OPEN_FILE', SYS.open, parts[-1],
                     os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        owned.append(fd)
        opened = attempt('STAT', SYS.fstat, fd)
        safe(opened)
        require(identity(before) == identity(opened), 'OPEN_IDENTITY')
        limit = PUBLIC_LIMIT if bootstrap else 128 if boot else MAX_FILE
        require(0 <= opened.st_size <= limit, 'SIZE')
        data = bytearray()
        while True:
            chunk = attempt('READ', SYS.read, fd, min(65536, limit + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
            require(len(data) <= limit, 'SIZE')
        after = attempt('STAT', SYS.fstat, fd)
        named = attempt('STAT', SYS.stat, parts[-1], directory)
        require(identity(before) == identity(after) == identity(named), 'READ_IDENTITY')
        require(boot or len(data) == opened.st_size, 'LENGTH')
        for ancestor, original, parent, name in reversed(parents):
            current = attempt('STAT', SYS.fstat, ancestor)
            require(identity(original) == identity(current), 'PARENT_IDENTITY')
            if parent is not None:
                named = attempt('STAT', SYS.stat, name, parent)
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
    require(SYS.platform == 'linux', code)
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


# ---- consumer entry points (R63 3.2): establish before first 0020, recheck after walk ----

def ensure_proof():
    """Establish configured membership once; consumers call this before any 0020 ancestor."""
    global PROOF
    if PROOF is None:
        saved = WHERE
        PROOF = establish_private_group()
        globals()['WHERE'] = saved
    return PROOF


def held_parent(fd, info):
    """Consumer check for one held ancestor fd (recovery.physical_dir, prologue, remote-read)."""
    if stat.S_ISDIR(info.st_mode) and info.st_mode & 0o020 and not info.st_mode & 0o002:
        ensure_proof()
    parent_safe(fd, info, False)


def finish(walked_0020):
    """After a consumer walk: one-snapshot configured-membership recheck if any 0020 qualified."""
    if walked_0020:
        saved = WHERE
        recheck_private_group()
        globals()['WHERE'] = saved


def ancestors(path, include_leaf=False):
    """Held-fd walk of every ancestor of ``path`` (and the leaf directory itself
    when ``include_leaf``) under the policy.

    Returns [(name, vector)] with vectors as canonical decimal strings. Refuses
    with the retained R59 codes. Used by the bridge pre/post bracket and the
    TS helper-attestation list.
    """
    mark('tool', 'source', 'PHYSICAL')
    require(isinstance(path, Path) and path.is_absolute(), 'PHYSICAL')
    require(path == attempt('PHYSICAL', SYS.resolve, path), 'PHYSICAL')
    parts = path.parts
    require(2 <= len(parts) <= MAX_PARENTS + 1, 'PATH')
    owned, out, seen20 = [], [], False
    failed = True
    try:
        fd = attempt('OPEN_DIRECTORY', SYS.open, '/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        owned.append(fd)
        info = attempt('STAT', SYS.fstat, fd)
        seen20 |= bool(info.st_mode & 0o020)
        held_parent(fd, info)
        out.append(('/', vector(info)))
        held = [(fd, info, None, None)]
        current = '/'
        for part in (parts[1:] if include_leaf else parts[1:-1]):
            named = attempt('STAT', SYS.stat, part, fd)
            child = attempt('OPEN_DIRECTORY', SYS.open, part,
                            os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            owned.append(child)
            info = attempt('STAT', SYS.fstat, child)
            require(identity(named) == identity(info), 'PARENT_IDENTITY')
            seen20 |= bool(info.st_mode & 0o020)
            held_parent(child, info)
            current = str(Path(current) / part)
            out.append((current, vector(info)))
            held.append((child, info, fd, part))
            fd = child
        for ancestor, original, parent, name in reversed(held):
            now = attempt('STAT', SYS.fstat, ancestor)
            require(identity(original) == identity(now), 'PARENT_IDENTITY')
            if parent is not None:
                named = attempt('STAT', SYS.stat, name, parent)
                require(identity(original) == identity(named), 'PARENT_IDENTITY')
        finish(seen20)
        failed = False
    finally:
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
    return out
