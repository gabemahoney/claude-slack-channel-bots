"""R66 connected fake controls. Exit 0 only when every case passes.

Interception boundary (checked before any kit code loads): all stdlib modules
the kit imports are preloaded, then an audit hook refuses every 'open' outside
the read-only allowlist (this kit's members and the frozen R53 v1
recovery.py / R59 collector.py, read as bytes only), and every subprocess,
exec, spawn, fork, socket, ctypes, xattr, directory-listing, chmod, rename,
link, remove, mkdir or environment-write event. Any violation fails the run.

Coverage limit: audit hooks do not observe os.stat/fstat/lstat, getcwd,
getuid/getpgrp/getsid, pipe, select or pwd/socket lookups. Those calls are
controlled only where a tested scope's module global is replaced: recovery and
remote-read scopes get a FakeKernel ``os`` and the policy seam; bridge scopes
get a FakeKernel or a deny-all ``os`` (bridge_scope); the real OS.identity runs
over IdOS with fake pwd/shutil/socket modules. Prologue entry paths run over
ProOps, not the real OS class. Untested real-os paths are not claimed.
"""
import base64
import copy
import datetime
import errno
import hashlib
import io
import json
import os as _real_os
from pathlib import Path, PurePosixPath
import stat
import sys
from types import SimpleNamespace as NS

# Preload everything kit code imports, so imports never touch the disk later.
import ast, contextlib, fcntl, re, select, selectors, shutil, signal, socket, subprocess, time, zlib, pwd, ctypes  # noqa
import _strptime  # noqa  (datetime.strptime imports it lazily; authority.parse_utc needs it)

ROOT = Path(__file__).absolute().parent
BASE = ROOT.parent
ALLOWED = {str(ROOT / n) for n in (
    'recovery.py', 'host.py', 'remote-read.py', 'bridge.py', 'exec-prologue.py', 'trusted_admin_policy.py',
    'authority.py', 'assemble.py', 'prologue.assembled.py', 'manifest.json', 'binding.template.json')} | {
    str(BASE / 'M-native-recovery-a53d8130-v1' / 'recovery.py'),
    str(BASE / 'M-qualification-a53d8130-r59' / 'collector.py')}
VIOLATIONS = []
DENY_PREFIX = ('subprocess.', 'os.exec', 'os.posix_spawn', 'os.spawn', 'os.fork', 'os.system', 'socket.',
               'ctypes.', 'os.getxattr', 'os.listxattr', 'os.listdir', 'os.scandir', 'os.chmod', 'os.chown',
               'os.rename', 'os.link', 'os.remove', 'os.unlink', 'os.mkdir', 'os.rmdir', 'os.putenv',
               'os.unsetenv', 'os.truncate', 'os.symlink', 'shutil.', 'pty.', 'os.kill', 'os.killpg', 'signal.')


def audit(event, args):
    if event == 'open':
        path, mode = str(args[0]), args[1]
        if path in ALLOWED and (mode in ('r', 'rb', None) or (isinstance(args[2], int) and args[2] & 3 == 0)):
            return
        VIOLATIONS.append(('open', path))
        raise RuntimeError('fake-boundary: open ' + path)
    if event.startswith(DENY_PREFIX):
        VIOLATIONS.append((event,))
        raise RuntimeError('fake-boundary: ' + event)


sys.addaudithook(audit)

UID, GID = 1000, 1000
DIR, REG = stat.S_IFDIR, stat.S_IFREG
EXT4, XFS, TMPFS, NFS = 0xef53, 0x58465342, 0x01021994, 0x6969
COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
LOCATION = '/home/horde/cscb-sched-lanes/' + COMMIT + '-' + 'f' * 16
BOOT = '11111111-2222-3333-4444-555555555555'
RUN = '20261226t010000z-slcodex1'
ARGV = ['bun', LOCATION + '/kit/scripts/sched-lanes/collab1-remote.ts', LOCATION, COMMIT, 'gpt-6.1-sol', 'scripts/ci-run.ts', RUN]
HEX = lambda c: c * 64
NSS = b'passwd: files\ngroup: files\nshadow: files\nhosts: files dns\n'
PASSWD = b'root:x:0:0:root:/root:/bin/bash\nhorde:x:1000:1000::/home/horde:/bin/bash\nsvc:x:1001:1001::/home/svc:/bin/sh\n'
GROUP = b'root:x:0:\nsudo:x:27:horde\nvideo:x:44:horde\ndocker:x:996:horde,svc\nhorde:x:1000:\nsvc:x:1001:\n'


def need(ok, why='control failed'):
    if not ok:
        raise AssertionError(why)


# ------------------------------------------------------------------ fake kernel

class Node:
    def __init__(self, kind, mode, uid, gid, ino, data=b'', magic=EXT4):
        self.kind, self.mode, self.uid, self.gid, self.ino = kind, mode, uid, gid, ino
        self.data = bytearray(data); self.nlink = 1; self.mtime = 10 ** 18 + ino; self.ctime = 10 ** 18 + ino
        self.children = {} if kind == DIR else None; self.magic = magic; self.acl = None; self.xerr = None


class FakeKernel:
    """Single in-memory filesystem + identity used as kit ``os`` and policy seam."""
    O_RDONLY, O_WRONLY, O_RDWR = _real_os.O_RDONLY, _real_os.O_WRONLY, _real_os.O_RDWR
    O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW = _real_os.O_CREAT, _real_os.O_EXCL, _real_os.O_DIRECTORY, _real_os.O_NOFOLLOW
    O_NONBLOCK, O_CLOEXEC = _real_os.O_NONBLOCK, _real_os.O_CLOEXEC
    path = _real_os.path
    platform = 'linux'

    def __init__(self):
        self._ino = 100; self.fds = {}; self.next_fd = 50; self.ids = ((UID,) * 3, (GID,) * 3)
        self.root = Node(DIR, 0o755, 0, 0, self.ino()); self.events = []; self.fail_fsync = None; self.fsyncs = 0
        self.links = {}

    def ino(self):
        self._ino += 1; return self._ino

    def _walk(self, path):
        node = self.root
        for part in [p for p in path.split('/') if p]:
            need(node.kind == DIR)
            if part not in node.children:
                raise FileNotFoundError(errno.ENOENT, 'fake')
            node = node.children[part]
        return node

    def mk(self, path, kind, mode, uid=UID, gid=GID, data=b'', magic=EXT4):
        parent, name = path.rsplit('/', 1)
        node = Node(kind, mode, uid, gid, self.ino(), data, magic)
        self._walk(parent or '/').children[name] = node
        return node

    def tree(self, path, mode=0o755, uid=0, gid=0):
        cur = ''
        for part in [p for p in path.split('/') if p]:
            cur += '/' + part
            try: self._walk(cur)
            except FileNotFoundError: self.mk(cur, DIR, mode, uid, gid)
        return self._walk(path)

    def _base(self, dir_fd):
        return self.root if dir_fd is None else self.fds[dir_fd][0]

    def _rel(self, name, dir_fd):
        if name.startswith('/'):
            return self._walk(name)
        node = self._base(dir_fd)
        need(node.kind == DIR)
        if name not in node.children:
            raise FileNotFoundError(errno.ENOENT, 'fake')
        return node.children[name]

    def _st(self, n):
        return NS(st_mode=n.kind | n.mode, st_ino=n.ino, st_dev=2049, st_uid=n.uid, st_gid=n.gid, st_nlink=n.nlink,
                  st_size=len(n.data), st_mtime_ns=n.mtime, st_ctime_ns=n.ctime)

    # os API used by the kit
    def open(self, name, flags, mode=0o777, *, dir_fd=None):
        self.events.append(('open', name))
        if flags & self.O_CREAT:
            parent = self._base(dir_fd) if not name.startswith('/') else self._walk(name.rsplit('/', 1)[0] or '/')
            leaf = name.rsplit('/', 1)[-1]
            if leaf in parent.children:
                if flags & self.O_EXCL: raise FileExistsError(errno.EEXIST, 'fake')
                node = parent.children[leaf]
            else:
                node = Node(REG, mode & 0o777, UID, GID, self.ino()); parent.children[leaf] = node
        else:
            node = self._rel(name, dir_fd)
        if flags & self.O_DIRECTORY and node.kind != DIR: raise NotADirectoryError(errno.ENOTDIR, 'fake')
        fd = self.next_fd; self.next_fd += 1; self.fds[fd] = [node, 0, flags]
        return fd

    def stat(self, name, *, dir_fd=None, follow_symlinks=True):
        return self._st(self._rel(name, dir_fd))

    def fstat(self, fd): return self._st(self.fds[fd][0])

    def read(self, fd, n):
        entry = self.fds[fd]; data = bytes(entry[0].data[entry[1]:entry[1] + n]); entry[1] += len(data); return data

    def pread(self, fd, n, off): return bytes(self.fds[fd][0].data[off:off + n])

    def write(self, fd, data):
        entry = self.fds[fd]; entry[0].data[entry[1]:entry[1] + len(data)] = data; entry[1] += len(data); return len(data)

    def close(self, fd):
        need(fd in self.fds, 'double close'); del self.fds[fd]

    def fsync(self, fd):
        self.fsyncs += 1
        if self.fail_fsync is not None and self.fsyncs >= self.fail_fsync:
            raise OSError(errno.EIO, 'fake fsync failure')

    def fdopen(self, fd, mode):
        kernel = self

        class Stream:
            def write(self, data): return kernel.write(fd, data)
            def flush(self): pass
            def fileno(self): return fd
            def __enter__(self): return self
            def __exit__(self, *a): kernel.close(fd)
        return Stream()

    def link(self, src, dst, *, src_dir_fd=None, dst_dir_fd=None, follow_symlinks=True):
        node = self._rel(src, src_dir_fd); parent = self._base(dst_dir_fd)
        if dst in parent.children: raise FileExistsError(errno.EEXIST, 'fake')
        parent.children[dst] = node; node.nlink += 1

    def unlink(self, name, *, dir_fd=None):
        parent = self._base(dir_fd); node = parent.children.pop(name); node.nlink -= 1

    def rename(self, src, dst, *, src_dir_fd=None, dst_dir_fd=None):
        node = self._base(src_dir_fd).children.pop(src); self._base(dst_dir_fd).children[dst] = node

    def readlink(self, path): return self.links[path]

    def getuid(self): return self.ids[0][0]
    def geteuid(self): return self.ids[0][1]
    def getgid(self): return self.ids[1][0]
    def getegid(self): return self.ids[1][1]
    def getresuid(self): return self.ids[0]
    def getresgid(self): return self.ids[1]

    def getxattr(self, fd, name):
        node = self.fds[fd][0]
        if node.xerr: raise OSError(node.xerr, 'fake')
        if node.acl is not None: return node.acl
        raise OSError(errno.ENODATA, 'fake')

    def __getattr__(self, name):
        VIOLATIONS.append(('kernel-unknown', name))
        raise AttributeError('fake kernel has no ' + name)


class KSys:
    """trusted_admin_policy seam adapter over one FakeKernel."""
    platform = 'linux'

    def __init__(self, k): self.k = k
    def open(self, path, flags, dir_fd=None): return self.k.open(path, flags, dir_fd=dir_fd)
    def fstat(self, fd): return self.k.fstat(fd)
    def stat(self, name, dir_fd): return self.k.stat(name, dir_fd=dir_fd, follow_symlinks=False)
    def read(self, fd, n): return self.k.read(fd, n)
    def close(self, fd): return self.k.close(fd)
    def getxattr(self, fd, name): return self.k.getxattr(fd, name)
    def resolve(self, path): self.k._walk(str(path)); return path
    def getresuid(self): return self.k.getresuid()
    def getresgid(self): return self.k.getresgid()
    def getuid(self): return self.k.getuid()
    def geteuid(self): return self.k.geteuid()
    def getgid(self): return self.k.getgid()
    def getegid(self): return self.k.getegid()
    def fstatfs_magic(self, fd): return self.k.fds[fd][0].magic


def world(dirmode=0o2770, dirgid=GID, diruid=UID, magic=EXT4):
    """/etc account files + caller-owned private-group 0020 work dir + kit path."""
    k = FakeKernel()
    k.tree('/etc')
    for name, data in (('nsswitch.conf', NSS), ('passwd', PASSWD), ('group', GROUP)):
        k.mk('/etc/' + name, REG, 0o644, 0, 0, data)
    k.tree('/home'); k.mk('/home/horde', DIR, 0o750)
    k.mk('/home/horde/work', DIR, dirmode, diruid, dirgid, magic=magic)
    k.mk('/home/horde/work/data.txt', REG, 0o640, data=b'fixture\n')
    k.tree(str(ROOT), 0o755, UID, GID); k._walk(str(ROOT)).mode = 0o2700
    return k


def load(path, name, **extra):
    scope = {'__file__': str(path), '__name__': name, **extra}
    exec(compile(Path(path).read_bytes(), str(path), 'exec'), scope)
    return scope


class DenyOS:
    """Bridge-scope ``os`` where a tested path must not touch the OS at all: any use is a violation."""
    def __getattr__(self, name):
        VIOLATIONS.append(('bridge-os', name))
        raise AttributeError('fake bridge os has no ' + name)


def bridge_scope(k=None):
    """bridge.py with its module ``os`` replaced (audit hooks do not see os.stat/fstat/getpgrp/pipe)."""
    b = load(ROOT / 'bridge.py', 'fake_bridge')
    b['os'] = k if k is not None else DenyOS()
    return b


def policy_on(k):
    P = load(ROOT / 'trusted_admin_policy.py', 'fake_policy')
    P['install'](KSys(k))
    return P


def recovery_on(k):
    c = load(ROOT / 'recovery.py', 'fake_recovery')
    c['os'] = k
    c['fcntl'] = NS(flock=lambda fd, op: None, LOCK_EX=fcntl.LOCK_EX, LOCK_UN=fcntl.LOCK_UN)
    c['POLICY_SCOPE'] = policy_on(k)
    return c


def code_of(fn):
    try:
        fn(); return 'ACCEPT'
    except Exception as e:
        if type(e).__name__ == 'Refused': return e.args[0][2]
        return 'ERR:' + str(e)


# ------------------------------------------------------------------ consumers

def consumers(k):
    """Run the same directory through every Python v2 consumer entry."""
    out = {}
    c = recovery_on(k)
    out['recovery.physical_dir'] = code_of(lambda: k.close(c['physical_dir']('/home/horde/work')))
    P = policy_on(k)
    b = bridge_scope()
    out['bridge.bracket'] = code_of(lambda: b['bracket'](P, [Path('/home/horde/work/data.txt')]))
    pro = load(ROOT / 'exec-prologue.py', 'fake_prologue')
    ops = pro['OS']()
    ops.policy((ROOT / 'trusted_admin_policy.py').read_bytes())
    ops.P['install'](KSys(k))
    out['prologue.OS.walk'] = code_of(lambda: ops.walk('/home/horde/work', True))
    r = load(ROOT / 'remote-read.py', 'fake_remote', POLICY_SOURCE=(ROOT / 'trusted_admin_policy.py').read_bytes())
    r['os'] = k
    r['policy']()['install'](KSys(k))
    out['remote-read.directory'] = code_of(lambda: k.close(r['directory']('/home/horde/work')))
    return out


CASES = []


def case(fid, label):
    def wrap(fn):
        CASES.append((fid, label, fn)); return fn
    return wrap


@case('F16', 'policy positive through every Python consumer (0020 private gid, files NSS, ext4/XFS/tmpfs, ENODATA, supp 27/44/996)')
def f16():
    results = {}
    for magic in (EXT4, XFS, TMPFS):
        k = world(magic=magic)
        k.ids = ((UID,) * 3, (GID,) * 3)
        got = consumers(k)
        need(set(got.values()) == {'ACCEPT'}, str(got)); results[hex(magic)] = got
    return {'consumers': sorted(results['0xef53'])}


def expect_all(k, code):
    got = consumers(k)
    need(set(got.values()) == {code}, 'expected %s got %s' % (code, got))
    return got


@case('F17', 'uid/gid mismatch, root-owned 0020, shared/nonmember gid refuse with retained R59 codes')
def f17():
    seen = {}
    for label, ids, code in (('saved-uid', ((UID, UID, 0), (GID,) * 3), 'PRIVATE_GROUP_UNESTABLISHED'),
                             ('saved-gid', ((UID,) * 3, (GID, GID, 27)), 'PRIVATE_GROUP_UNESTABLISHED'),
                             ('eff-gid', ((UID,) * 3, (GID, 1001, GID)), 'PRIVATE_GROUP_UNESTABLISHED'),
                             # Real uid unchanged, so parent ownership passes; parse_private_group
                             # requires uid == euid == suid and gid == egid == sgid.
                             ('eff-uid', ((UID, 1001, UID), (GID,) * 3), 'PRIVATE_GROUP_UNESTABLISHED'),
                             ('real-gid', ((UID,) * 3, (1001, GID, GID)), 'PRIVATE_GROUP_UNESTABLISHED'),
                             # A different real uid no longer owns /home/horde: R59 refuses earlier.
                             ('real-uid', ((1001, UID, UID), (GID,) * 3), 'PARENT_OWNER')):
        k = world(); k.ids = ids
        seen[label] = expect_all(k, code)['recovery.physical_dir']
    seen['root-owned'] = expect_all(world(diruid=0), 'PRIVATE_GROUP_UNESTABLISHED')['bridge.bracket']
    seen['shared-996'] = expect_all(world(dirgid=996), 'PRIVATE_GROUP_UNESTABLISHED')['bridge.bracket']
    seen['nonmember'] = expect_all(world(dirgid=1234), 'PRIVATE_GROUP_UNESTABLISHED')['bridge.bracket']
    return seen


@case('F18', 'malformed/non-files NSS/passwd/group unestablished; stale membership on recheck')
def f18():
    for path, data in (('/etc/nsswitch.conf', b'passwd: files systemd\ngroup: files\n'),
                       ('/etc/passwd', b'root:x:0:0:root:/root\n'),
                       ('/etc/group', GROUP.replace(b'horde:x:1000:', b'horde:x:1000:svc')),
                       ('/etc/passwd', PASSWD + b'dup:x:1002:1000::/x:/bin/sh\n')):
        k = world(); k._walk(path).data = bytearray(data)
        expect_all(k, 'PRIVATE_GROUP_UNESTABLISHED')
    stale = {}
    for name in ('recovery', 'remote'):
        k = world()
        if name == 'recovery':
            c = recovery_on(k); P = c['POLICY_SCOPE']; fn = lambda: k.close(c['physical_dir']('/home/horde/work'))
        else:
            r = load(ROOT / 'remote-read.py', 'fake_remote', POLICY_SOURCE=(ROOT / 'trusted_admin_policy.py').read_bytes())
            r['os'] = k; P = r['policy'](); P['install'](KSys(k)); fn = lambda: k.close(r['directory']('/home/horde/work'))
        P['ensure_proof']()
        node = k._walk('/etc/group'); node.data = bytearray(GROUP + b'extra:x:2000:\n'); node.ctime += 1
        stale[name] = code_of(fn)
        need(stale[name] == 'PRIVATE_GROUP_STALE', str(stale))
    return stale


@case('F19', 'ACL present, other xattr errno, unsupported fs magic, 0002 ancestor')
def f19():
    k = world(); k._walk('/home/horde/work').acl = b'\x02\x00\x00\x00'; expect_all(k, 'PARENT_ACL')
    k = world(); k._walk('/home/horde/work').xerr = errno.EIO; expect_all(k, 'PARENT_ACL')
    expect_all(world(magic=NFS), 'PARENT_FILESYSTEM')
    k = world(); k._walk('/home/horde').mode = 0o757
    got = consumers(k)
    need(got['bridge.bracket'] == 'PARENT_MODE' and got['prologue.OS.walk'] == 'PARENT_MODE', str(got))
    need(all(v != 'ACCEPT' for v in got.values()), str(got))  # recovery/remote-read refuse earlier with their own need
    return got


class FakePath(PurePosixPath):
    KERNEL = None
    def resolve(self, strict=False):
        FakePath.KERNEL._walk(str(self)); return self


@case('F20', 'extracted policy read_public == frozen R59 collector read_public on F16-F19 fixtures')
def f20():
    fixtures = {
        'positive': lambda: world(), 'root-owned': lambda: world(diruid=0), 'shared': lambda: world(dirgid=996),
        'acl': lambda: (lambda k: (setattr(k._walk('/home/horde/work'), 'acl', b'x'), k)[1])(world()),
        'nfs': lambda: world(magic=NFS), 'mode0002': lambda: (lambda k: (setattr(k._walk('/home/horde'), 'mode', 0o757), k)[1])(world()),
        'bad-nss': lambda: (lambda k: (setattr(k._walk('/etc/nsswitch.conf'), 'data', bytearray(b'passwd: ldap\n')), k)[1])(world()),
        'saved-uid': lambda: (lambda k: (setattr(k, 'ids', ((UID, UID, 0), (GID,) * 3)), k)[1])(world()),
        'xattr-eio': lambda: (lambda k: (setattr(k._walk('/home/horde/work'), 'xerr', errno.EIO), k)[1])(world()),
        'eff-gid': lambda: (lambda k: (setattr(k, 'ids', ((UID,) * 3, (GID, 1001, GID))), k)[1])(world()),
        'eff-uid': lambda: (lambda k: (setattr(k, 'ids', ((UID, 1001, UID), (GID,) * 3)), k)[1])(world()),
        'real-gid': lambda: (lambda k: (setattr(k, 'ids', ((UID,) * 3, (1001, GID, GID))), k)[1])(world()),
        'xfs': lambda: world(magic=XFS), 'tmpfs': lambda: world(magic=TMPFS),
    }
    # Fixtures whose consumer walk reaches the same predicate as read_public; mode0002 is
    # excluded because recovery/remote-read refuse it earlier by design (F19).
    consumer_parity = ('positive', 'root-owned', 'shared', 'acl', 'nfs', 'bad-nss', 'saved-uid',
                       'xattr-eio', 'eff-gid', 'eff-uid', 'real-gid', 'xfs', 'tmpfs')
    table = {}
    for name, make in fixtures.items():
        def run_new():
            k = make(); P = policy_on(k)
            def go():
                P['PROOF'] = P['establish_private_group']()
                return P['read_public'](Path('/home/horde/work/data.txt'))
            r = code_of(go); return r, P['WHERE']
        def run_old():
            k = make(); FakePath.KERNEL = k
            col = load(BASE / 'M-qualification-a53d8130-r59' / 'collector.py', 'frozen_r59_collector')
            col['os'] = k; col['Path'] = FakePath
            col['filesystem_kind'] = lambda fd: k.fds[fd][0].magic  # native ABI seam only
            def go():
                col['PROOF'] = col['establish_private_group']()
                return col['read_public'](FakePath('/home/horde/work/data.txt'))
            r = code_of(go); return r, col['WHERE']
        new, old = run_new(), run_old()
        need(new == old, '%s: new %s old %s' % (name, new, old)); table[name] = new[0]
        if name in consumer_parity:
            expect = 'ACCEPT' if isinstance(old[0], bytes) or old[0] == 'ACCEPT' else old[0]
            got = consumers(make())
            need(set(got.values()) == {expect}, '%s consumers %s collector %s' % (name, got, expect))
    table = {n: ('ACCEPT' if isinstance(v, bytes) else v) for n, v in table.items()}
    # Stale recheck: same mutation after proof, policy vs frozen collector, then every consumer.
    def mutate(k):
        node = k._walk('/etc/group'); node.data = bytearray(GROUP + b'extra:x:2000:\n'); node.ctime += 1
    k = world(); P = policy_on(k); P['PROOF'] = P['establish_private_group'](); mutate(k)
    new = (code_of(P['recheck_private_group']), P['WHERE'])
    k = world(); FakePath.KERNEL = k
    col = load(BASE / 'M-qualification-a53d8130-r59' / 'collector.py', 'frozen_r59_collector')
    col['os'] = k; col['Path'] = FakePath; col['filesystem_kind'] = lambda fd: k.fds[fd][0].magic
    col['PROOF'] = col['establish_private_group'](); mutate(k)
    old = (code_of(col['recheck_private_group']), col['WHERE'])
    need(new == old and new[0] == 'PRIVATE_GROUP_STALE', 'stale: new %s old %s' % (new, old))
    stale = {}
    for name in ('recovery.physical_dir', 'bridge.bracket', 'prologue.OS.walk', 'remote-read.directory'):
        k = world()
        if name == 'recovery.physical_dir':
            c = recovery_on(k); P = c['POLICY_SCOPE']; fn = lambda: k.close(c['physical_dir']('/home/horde/work'))
        elif name == 'bridge.bracket':
            P = policy_on(k); b = bridge_scope(); fn = lambda: b['bracket'](P, [Path('/home/horde/work/data.txt')])
        elif name == 'prologue.OS.walk':
            pro = load(ROOT / 'exec-prologue.py', 'fake_prologue'); ops = pro['OS']()
            ops.policy((ROOT / 'trusted_admin_policy.py').read_bytes()); P = ops.P; P['install'](KSys(k))
            fn = lambda: ops.walk('/home/horde/work', True)
        else:
            r = load(ROOT / 'remote-read.py', 'fake_remote', POLICY_SOURCE=(ROOT / 'trusted_admin_policy.py').read_bytes())
            r['os'] = k; P = r['policy'](); P['install'](KSys(k)); fn = lambda: k.close(r['directory']('/home/horde/work'))
        P['ensure_proof'](); mutate(k)
        stale[name] = code_of(fn)
    need(set(stale.values()) == {old[0]}, 'stale consumers %s collector %s' % (stale, old[0]))
    table['stale-recheck'] = old[0]
    return table


# ------------------------------------------------------------------ prologue

ASSEMBLED = (ROOT / 'prologue.assembled.py').read_bytes()
HEADER, BODY = ASSEMBLED.split(b'\n"""Test2 exec prologue', 1)
CAPSULE_TRUST_REF = HEX('7')


def prologue_scope(header=HEADER, sealed=None):
    scope = {'__name__': 'fake_assembled_prologue', '__file__': '<prologue>'}
    head = header
    if sealed is not None:
        head = re.sub(rb"SEALED_JSON='[^\n]*'", b'SEALED_JSON=' + repr(json.dumps(sealed, sort_keys=True, separators=(',', ':'))).encode(), header)
    exec(compile(head + b'\n"""Test2 exec prologue' + BODY, '<prologue>', 'exec'), scope)
    return scope


def public_b64():
    return base64.b64encode(json.dumps({'classes': {c: {'cwd': LOCATION + '/tree'} for c in
        ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')}}, separators=(',', ':')).encode()).decode()


# Opaque extra outer names for F10-XTRA: the six Docker selector names plus one unrelated name. The
# prologue must neither test, read nor forward any of them.
EXTRA_NAMES = ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH',
               'CSCB_OPAQUE_EXTRA_q9')
TELEMETRY = ('DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT', '://')
CANARY_PATH, CANARY_HOME = '/CANARY_PATH_q7/bin', '/home/CANARY_HOME_z3'


class EnvProbe:
    """Opaque inherited owner env: only the PATH/HOME getters are allowed. `extra` names are present
    in this fake mapping with opaque values, but every membership test, enumeration, copy, other-value
    get or write is a violation, so an extra name can be neither read nor forwarded."""
    def __init__(self, extra=None, home=CANARY_HOME, path=CANARY_PATH):
        self.gets = []; self.members = []; self._vals = {'PATH': path, 'HOME': home}
        self._extra = dict(extra or {})  # never returned: any access to an extra name is a violation
    def _bad(self, what): VIOLATIONS.append(('env-' + what,)); raise RuntimeError('env ' + what)
    def __getitem__(self, name):
        if name not in ('PATH', 'HOME'): self._bad('value-read:' + str(name))
        self.gets.append(name)
        return self._vals[name]
    def __contains__(self, name):
        self.members.append(name)
        self._bad('membership:' + str(name))
    def __iter__(self): self._bad('iterate')
    def keys(self): self._bad('keys')
    def get(self, *a): self._bad('get')
    def items(self): self._bad('items')
    def values(self): self._bad('values')
    def __len__(self): self._bad('len')
    def copy(self): self._bad('copy')
    def __copy__(self): self._bad('copy')
    def __deepcopy__(self, memo): self._bad('copy')
    def __reduce_ex__(self, proto): self._bad('serialize')
    def __setitem__(self, k, v): self._bad('write')
    def __delitem__(self, k): self._bad('write')
    def setdefault(self, *a): self._bad('write')
    def pop(self, *a): self._bad('write')
    def update(self, *a, **kw): self._bad('write')
    def __eq__(self, other): self._bad('compare')
    __hash__ = object.__hash__
    def __repr__(self): self._bad('repr')


class FakeBackend:
    """Capsule sysif fake: scripted stdout/stderr/exit per call."""
    SIGKILL = 9

    def __init__(self, script):
        self.script = script; self.calls = []; self.clock = 0.0; self.streams = {}; self.killed = []
    def monotonic(self): self.clock += 0.01; return self.clock
    def popen(self, argv, cwd, env):
        idx = len(self.calls); self.calls.append((tuple(argv), cwd, dict(env)))
        out, err, code = self.script(idx, argv)
        if isinstance(out, BaseException): raise out
        pid = 1000 + idx
        self.streams[(pid, 'o')] = [out, b'']; self.streams[(pid, 'e')] = [err, b'']
        return NS(pid=pid, stdout_fd=(pid, 'o'), stderr_fd=(pid, 'e'), code=code)
    def selector(self):
        backend = self
        class Sel:
            def __init__(self): self.fds = []
            def register(self, fd): self.fds.append(fd)
            def unregister(self, fd): self.fds.remove(fd)
            def select(self, t): return list(self.fds)
            def close(self): pass
        return Sel()
    def set_nonblocking(self, fd): pass
    def read(self, fd, size):
        q = self.streams[fd]
        if q[0]: chunk, q[0] = q[0][:size], q[0][size:]; return chunk
        return b''
    def wait(self, proc, timeout): return proc.code
    def killpg(self, pgid, sig): self.killed.append(pgid)
    def close(self, proc, name): pass


ENDPOINT = b'"unix:///var/run/docker.sock"\n'


def good_script(idx, argv):
    return (b'default\n' if argv[1:] == ('context', 'show') else ENDPOINT), b'', 0


def sealed_established(semantics=True):
    trust = {k: {CAPSULE_TRUST_REF: None} for k in ('current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission')}
    sem = {'client_version': 'FAKE'}
    sem.update({('S%d' % i): True for i in range(1, 11)})
    sem['T2_heavy_tmpdir_irrelevant'] = semantics; sem['T3_ci_cwd_equal'] = True
    return {'client': {'package': 'fake-cli', 'path': '/usr/bin/docker', 'sha256': HEX('c'), 'version': 'FAKE'},
            'socket': '/var/run/docker.sock', 'semantics': sem, 'trust': trust}


def fill_trust(scope, sealed):
    """Digest-bind the fake trust table to this run's public binding view."""
    cap = scope['load'](scope['pinned'](scope['CAPSULE'], scope['CAPSULE_SHA256']), 'digest_only')
    binding = {'schema': cap['BINDING_SCHEMA'], 'source_commit': cap['SOURCE_COMMIT'], 'source_tree': cap['SOURCE_TREE'],
               'lane_plan_sha256': cap['LANE_PLAN_SHA256'], 'client': sealed['client'], 'expected_socket': sealed['socket'],
               'classes': {c: {'cwd': LOCATION + '/tree', 'env': {'HOME': 'x', 'PATH': 'x', 'TMPDIR': 'x'}}
                           for c in cap['REQUIRED_CLASSES']}, 'authority': {}}
    d = cap['binding_public_digest'](binding)
    for kind in sealed['trust']: sealed['trust'][kind] = {CAPSULE_TRUST_REF: d}
    return sealed


class ProOps:
    def __init__(self, script=good_script, ack_mode='ok', change_client=False, interrupt=None):
        self.env = EnvProbe(); self.sent = []; self.actions = []; self.backend = FakeBackend(script)
        self.ack_mode = ack_mode; self.change_client = change_client; self.exit_code = None
        self.client_open = 0; self.interrupt = interrupt
    def policy(self, raw): self.actions.append('policy-loaded'); return {}
    def identity(self, argv, P, path_value):
        self.actions.append('identity'); self.identity_path = path_value
        return {'boot': BOOT, 'owner': {'pid': 440, 'pgid': 440, 'sid': 440, 'start': 9, 'boot': BOOT,
                'argv_sha256': hashlib.sha256(b'\0'.join(a.encode() for a in argv) + b'\0').hexdigest()},
                'tools': {'bun': {'path': '/FAKE/bun', 'sha256': HEX('b')}, 'docker': {'path': '/usr/bin/docker', 'sha256': HEX('c')}},
                'interpreter': {'path': '/usr/bin/python3.12', 'sha256': HEX('d')}}
    def send(self, raw): self.sent.append(raw)
    def ack(self):
        line = self.sent[-1]; n = len(self.sent)
        if self.ack_mode == 'eof-go2' and n == 2: return b''
        if self.ack_mode == 'bad-go2' and n == 2: return ('GO2 ' + HEX('0') + '\n').encode()
        return (('GO ' if n == 1 else 'GO2 ') + hashlib.sha256(line).hexdigest() + '\n').encode()
    def environ(self): self.actions.append('environ'); return self.env
    def open_client(self, pin):
        self.actions.append('client-open'); self.client_open += 1; need(pin == HEX('c'))
        return 77, (2049, 555, 4096, 1, 1)
    def client_identity(self, fd): return (2049, 556 if self.change_client else 555, 4096, 1, 1)
    def close_client(self, fd): self.client_open -= 1; self.actions.append('client-close')
    def sysif(self, capsule, fd): self.actions.append('sysif'); return self.backend
    def close(self): self.actions.append('control-fds-closed')
    def execute(self, path, argv): self.actions.append(('exec', path, tuple(argv)))
    def cleanup(self):
        self.actions.append('cleanup')
        if self.client_open: self.close_client(77)
    def exit(self, code): self.exit_code = code


def run_prologue(ops, sealed=None, header=HEADER):
    scope = prologue_scope(header, sealed)
    err = io.StringIO(); old = sys.stderr; sys.stderr = err
    try:
        scope['entry']([public_b64()] + ARGV, ops)
    finally:
        sys.stderr = old
    frames = [json.loads(s) for s in ops.sent]
    return scope, frames, err.getvalue()


def execed(ops): return [a for a in ops.actions if isinstance(a, tuple) and a[0] == 'exec']


@case('F6', 'capsule/policy literal or pin mismatch: 78 before policy load, identity, frames or spawn')
def f6():
    need(HEADER.count(b"\nCAPSULE=b'") + HEADER.startswith(b"CAPSULE=b'") == 1 and HEADER.count(b"\nPOLICY=b'") == 1,
         'literal header shape')
    variants = {
        'capsule-pin': re.sub(rb"CAPSULE_SHA256='[0-9a-f]{64}'", b"CAPSULE_SHA256='" + HEX('e').encode() + b"'", HEADER),
        'capsule-literal-byte': HEADER.replace(b"CAPSULE=b'", b"CAPSULE=b'#", 1),
        'policy-pin': re.sub(rb"POLICY_SHA256='[0-9a-f]{64}'", b"POLICY_SHA256='" + HEX('e').encode() + b"'", HEADER),
        'policy-literal-byte': HEADER.replace(b"\nPOLICY=b'", b"\nPOLICY=b'#", 1),
    }
    seen = {}
    for name, bad in variants.items():
        need(bad != HEADER, name + ': tamper not applied')
        ops = ProOps(); run_prologue(ops, header=bad)
        need(ops.exit_code == 78 and ops.sent == [] and ops.actions == ['cleanup'] and ops.backend.calls == [],
             '%s: %s' % (name, ops.actions))
        seen[name] = ops.actions
    return seen


@case('F7', 'env: exactly two named gets, once at entry, shared with identity (which path=) and qualify; TMPDIR from argv; anchor never sees binding dict')
def f7():
    sealed = fill_trust(prologue_scope(), sealed_established())
    ops = ProOps(); scope, frames, err = run_prologue(ops, sealed)
    need(ops.env.gets == ['PATH', 'HOME'], str(ops.env.gets))
    need(ops.env.members == [], 'env membership %s' % ops.env.members)
    need(ops.identity_path == '/CANARY_PATH_q7/bin', 'identity did not receive the captured PATH')
    need(ops.actions.index('environ') < ops.actions.index('policy-loaded') < ops.actions.index('identity'), 'env capture is not at entry')
    need(frames[1]['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED' and len(ops.backend.calls) == 16, str(frames[1]))
    tmp = {c[2]['TMPDIR'] for c in ops.backend.calls}
    need(tmp == {LOCATION + '/tmp'} and {c[1] for c in ops.backend.calls} == {LOCATION + '/tree'})
    # Static: anchor constructor argument is a dict literal built from argv/locals, never `binding`.
    tree = ast.parse(BODY.decode() if False else (ROOT / 'exec-prologue.py').read_text())
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Subscript)
             and getattr(n.func.slice, 'value', None) == 'SourceTupleAnchor']
    need(len(calls) == 1 and 'binding' not in {x.id for x in ast.walk(calls[0]) if isinstance(x, ast.Name)})
    return {'env_gets': ops.env.gets, 'env_members': ops.env.members, 'calls': len(ops.backend.calls),
            'execed': bool(execed(ops)), 'ast': env_ast(tree)}


def env_ast(tree):
    """Mandatory static env-access shape of exec-prologue.py (F7)."""
    names = ('environ', 'environb', 'getenv', 'putenv', 'unsetenv', 'getenvb')
    attrs = sorted((n.value.id if isinstance(n.value, ast.Name) else '?', n.attr) for n in ast.walk(tree)
                   if isinstance(n, ast.Attribute) and n.attr in names)
    need(attrs == [('ops', 'environ'), ('os', 'environ')], 'env attributes %s' % attrs)
    need(not any(isinstance(n, ast.Name) and n.id in names for n in ast.walk(tree)), 'bare env name')
    need(not any(isinstance(n, ast.Constant) and n.value in names for n in ast.walk(tree)), 'env name as string')
    funcs = {n.name: n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)}
    owner = [f for f, node in funcs.items() for n in ast.walk(node)
             if isinstance(n, ast.Attribute) and n.attr == 'environ']
    need(sorted(owner) == ['environ', 'start'], 'env owners %s' % owner)
    # OS.environ only returns os.environ; start (the actual entry) is the single caller.
    body = funcs['environ'].body
    need(len(body) == 1 and isinstance(body[0], ast.Return) and isinstance(body[0].value, ast.Attribute), 'OS.environ shape')
    callers = [f for f, node in funcs.items() for n in ast.walk(node) if isinstance(n, ast.Call)
               and isinstance(n.func, ast.Attribute) and n.func.attr == 'environ']
    need(callers == ['start'], 'environ callers %s' % callers)
    # The captured values reach identity and qualify only as parameters; neither touches `env`.
    for fname in ('identity', 'qualify'):
        need(not any(isinstance(n, ast.Name) and n.id == 'env' for n in ast.walk(funcs[fname])), fname + ' uses env')
    need([a.arg for a in funcs['qualify'].args.args][-2:] == ['path_value', 'home_value'], 'qualify private parameters')
    need([a.arg for a in funcs['identity'].args.args][-1] == 'path_value', 'identity private parameter')
    # Tool lookup uses the captured PATH explicitly: shutil.which without path= reads os.environ.
    which = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'which']
    need(len(which) == 1 and [(kw.arg, getattr(kw.value, 'id', None)) for kw in which[0].keywords] == [('path', 'path_value')]
         and len(which[0].args) == 1, 'shutil.which shape')
    entry_calls = [(n.func.attr, [getattr(a, 'id', None) for a in n.args]) for n in ast.walk(funcs['start'])
                   if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'identity'] + [
                  ('qualify', [getattr(a, 'id', None) for a in n.args]) for n in ast.walk(funcs['start'])
                   if isinstance(n, ast.Call) and getattr(n.func, 'id', None) == 'qualify']
    need(entry_calls == [('identity', ['argv', 'policy', 'path_value']),
                         ('qualify', ['argv', 'public_b64', 'capsule', 'sealed', 'ops', 'path_value', 'home_value'])], 'shared calls %s' % entry_calls)
    q = funcs['start']
    gets, other = [], []
    parents = {child: node for node in ast.walk(q) for child in ast.iter_child_nodes(node)}
    for n in ast.walk(q):
        if isinstance(n, ast.Name) and n.id == 'env':
            p = parents[n]
            if isinstance(n.ctx, ast.Store):
                other.append('store')
            elif isinstance(p, ast.Subscript) and p.value is n and isinstance(p.slice, ast.Constant):
                gets.append((p.lineno, p.slice.value))
            else:
                other.append('load:%d' % n.lineno)
    need([g[1] for g in sorted(gets)] == ['PATH', 'HOME'] and other == ['store', 'store'], 'env uses %s %s' % (gets, other))
    # In start (the only owner of the outer mapping) `env` has the two gets and two stores only: no
    # membership test, enumeration or other use. (HeldFdSys.popen's `env` is the projected child mapping.)
    need(not any(isinstance(n, ast.Compare) and any(isinstance(c, ast.Name) and c.id == 'env' for c in n.comparators)
                 for n in ast.walk(q)), 'env membership test')
    consts = {t.id: n.value for n in tree.body if isinstance(n, ast.Assign) for t in n.targets if isinstance(t, ast.Name)}
    need('SOURCE_SELECTORS' not in consts, 'selector catalogue present')
    need(ast.literal_eval(consts['TELEMETRY_ENV']) == TELEMETRY, 'telemetry term')
    stores = [n for n in ast.walk(q) if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'env' for t in n.targets)]
    need(len(stores) == 2 and isinstance(stores[0].value, ast.Call) and isinstance(stores[1].value, ast.Constant)
         and stores[1].value.value is None, 'env assignment shape')
    need(stores[0].lineno < min(g[0] for g in gets) and max(g[0] for g in gets) < stores[1].lineno, 'gets outside the env capture')
    tmp = [n for n in ast.walk(funcs['qualify']) if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'tmp_for_binding' for t in n.targets)]
    need(len(tmp) == 1 and isinstance(tmp[0].value, ast.BinOp) and isinstance(tmp[0].value.left, ast.Subscript)
         and getattr(tmp[0].value.left.value, 'id', None) == 'argv', 'TMPDIR source')
    return {'env_attributes': attrs, 'env_gets': [g[1] for g in sorted(gets)], 'tmpdir_from': 'argv[2]'}


@case('F8', 'canary env values absent from frames, stderr and the v2 record')
def f8():
    sealed = fill_trust(prologue_scope(), sealed_established())
    ops = ProOps(); _, frames, err = run_prologue(ops, sealed)
    blob = b''.join(ops.sent).decode() + err
    k, c, store, pin = record_world()
    bridge = bridge_scope(); auth = fake_auth()
    bridge['accept_frame'](c, store, pin, BINDING, auth, ops.sent[0], lambda a: len(a))
    bridge['accept_frame2'](c, store, pin, ops.sent[1], lambda a: len(a))
    record = bytes(k._walk(str(ROOT / 'identity.json')).data).decode()
    need('CANARY' not in blob and 'CANARY' not in record)
    return {'frames': len(frames)}


@case('F9', 'client identity change: wrapper CLIENT_CHANGED, capsule result unchanged, no GO2, no exec')
def f9():
    sealed = fill_trust(prologue_scope(), sealed_established())
    ops = ProOps(change_client=True); _, frames, _ = run_prologue(ops, sealed)
    need(frames[1]['wrapper_code'] == 'CLIENT_CHANGED' and frames[1]['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED')
    k, c, store, pin = record_world(); bridge = bridge_scope()
    bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), ops.sent[0], lambda a: len(a))
    sent = []
    need(bridge['accept_frame2'](c, store, pin, ops.sent[1], lambda a: sent.append(a) or len(a)) is False and sent == [])
    need(ops.exit_code == 78 and not execed(ops))
    return {'wrapper_code': frames[1]['wrapper_code']}


V1_ARGV = ('/usr/bin/docker', 'context', 'show')
V2_ARGV = ('/usr/bin/docker', 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}')
CHILD_ENV = {'HOME': CANARY_HOME, 'PATH': CANARY_PATH, 'TMPDIR': LOCATION + '/tmp'}


class FakeSP:
    """Fake `subprocess` module for the HeldFdSys.popen seam: records every Popen; never spawns."""
    DEVNULL, PIPE = subprocess.DEVNULL, subprocess.PIPE

    def __init__(self):
        self.calls = []

    def Popen(self, argv, **kw):
        self.calls.append((argv, kw))
        pid = 4242 + len(self.calls)
        return NS(pid=pid, stdout=NS(fileno=lambda: (pid, 'o')), stderr=NS(fileno=lambda: (pid, 'e')), returncode=None)


def held_pair(fd=9):
    scope = prologue_scope()
    capsule = scope['load'](scope['pinned'](scope['CAPSULE'], scope['CAPSULE_SHA256']), 'capsule_f10')
    real = capsule['RealSys'](); real._subprocess = FakeSP()
    held = scope['held_sys_class'](capsule)(fd); held._subprocess = FakeSP()
    return scope, capsule, real, held


@case('F10', 'HeldFdSys.popen == RealSys.popen + executable/pass_fds + one fixed env term on a private copy; registration and _RealProc identical')
def f10():
    scope, capsule, real, held = held_pair()
    out = {}
    for argv in (V1_ARGV, V2_ARGV):
        real._subprocess.calls.clear(); held._subprocess.calls.clear()
        passed = dict(CHILD_ENV); before = dict(passed)
        a = real.popen(argv, '/cwd', dict(passed))
        b = held.popen(argv, '/cwd', passed)
        [(argv_a, kw_a)], [(argv_b, kw_b)] = real._subprocess.calls, held._subprocess.calls
        extra = {k: kw_b[k] for k in set(kw_b) - set(kw_a)}
        need(argv_a == argv_b == list(argv) and type(argv_b) is list, 'argv %s' % argv_b)
        need(all(kw_a[k] == kw_b[k] for k in kw_a if k != 'env'), 'non-env kwargs differ')
        need(extra == {'executable': '/proc/self/fd/9', 'pass_fds': (9,)}, str(extra))
        need(kw_b['shell'] is False and kw_b['stdin'] == subprocess.DEVNULL and kw_b['stdout'] == kw_b['stderr'] == subprocess.PIPE
             and kw_b['start_new_session'] is True and kw_b['close_fds'] is True and kw_b['bufsize'] == 0, 'held kwargs')
        want = dict(before); want[TELEMETRY[0]] = TELEMETRY[1]
        need(kw_a['env'] == before and kw_b['env'] == want and list(kw_b['env']) == list(want), 'child env %s' % sorted(kw_b['env']))
        need(kw_b['env'] is not passed and passed == before and TELEMETRY[0] not in passed, 'supplied mapping changed')
        need(type(a) is type(b) is capsule['_RealProc'] and set(real._children) == set(held._children), 'registration')
        out[argv[2]] = sorted(set(kw_b['env']) - set(before))
    # Refusals: no Popen call at all for any argv or mapping outside the two exact classes.
    bad_argv = {
        'v1-extra-arg': V1_ARGV + ('--quiet',), 'v1-duplicate': V1_ARGV + ('show',), 'v2-no-format': V2_ARGV[:3],
        'v2-other-format': V2_ARGV[:4] + ('{{json .}}',), 'v2-extra-arg': V2_ARGV + ('default',),
        'version': ('/usr/bin/docker', 'version'), 'info': ('/usr/bin/docker', 'info'), 'context-ls': ('/usr/bin/docker', 'context', 'ls'),
        'other-client': ('/opt/docker',) + V1_ARGV[1:], 'shell': ('/bin/sh', '-c', 'docker context show'),
        'list-not-tuple': list(V1_ARGV), 'empty': (), 'bytes-word': (b'/usr/bin/docker', 'context', 'show'),
    }
    bad_env = {
        'extra-key': dict(CHILD_ENV, DOCKER_HOST='x'), 'missing-tmpdir': {k: CHILD_ENV[k] for k in ('HOME', 'PATH')},
        'telemetry-preset': dict(CHILD_ENV, **{TELEMETRY[0]: 'http://x'}), 'other-names': {'HOME': 'a', 'PATH': 'b', 'USER': 'c'},
        'not-dict': NS(**CHILD_ENV),
    }
    refused = {}
    for name, argv in bad_argv.items():
        held._subprocess.calls.clear()
        refused['argv:' + name] = code_of(lambda: held.popen(argv, '/cwd', dict(CHILD_ENV)))
        need(refused['argv:' + name] == 'ERR:prologue-refused' and held._subprocess.calls == [], name)
    for name, env in bad_env.items():
        held._subprocess.calls.clear(); snap = copy.copy(env)
        refused['env:' + name] = code_of(lambda: held.popen(V1_ARGV, '/cwd', env))
        need(refused['env:' + name] == 'ERR:prologue-refused' and held._subprocess.calls == [] and
             (vars(env) == vars(snap) if isinstance(env, NS) else env == snap), name)
    return {'added_env': out, 'refused': sorted(refused)}


class HeldBackend:
    """Actual HeldFdSys (popen seam + its own registration) over a FakeSP; only the post-spawn
    pipe/clock/reap methods are replaced with FakeBackend's scripted streams."""

    def __new__(cls, capsule, fd, script, prepare=None):
        if prepare: prepare(capsule)
        scope_held = capsule['_r66_held'](fd)
        sp = FakeSP(); scope_held._subprocess = sp
        fake = FakeBackend(script)
        orig = sp.Popen

        def Popen(argv, **kw):
            child = orig(argv, **kw)
            out, err, code = script(len(sp.calls) - 1, tuple(argv))
            if isinstance(out, BaseException): raise out
            fake.streams[(child.pid, 'o')] = [out, b'']; fake.streams[(child.pid, 'e')] = [err, b'']
            child.code = code
            return child
        sp.Popen = Popen
        for name in ('monotonic', 'selector', 'set_nonblocking', 'read', 'killpg'):
            setattr(scope_held, name, getattr(fake, name))
        scope_held.wait = lambda proc, timeout: proc.child.code
        scope_held.close = lambda proc, name: None
        scope_held.sp = sp; scope_held.fake = fake
        return scope_held


class HeldOps(ProOps):
    def __init__(self, script=good_script, prepare=None, **kw):
        ProOps.__init__(self, script, **kw); self.script = script; self.prepare = prepare; self.held = None
    def sysif(self, capsule, fd):
        self.actions.append('sysif')
        capsule['_r66_held'] = self.held_class(capsule)
        self.held = HeldBackend(capsule, fd, self.script, self.prepare)
        return self.held


def connected(script=good_script, prepare=None, sealed=None, **kw):
    sealed = sealed or fill_trust(prologue_scope(), sealed_established())
    scope = prologue_scope(HEADER, sealed)
    ops = HeldOps(script, prepare, **kw); ops.script = script; ops.held_class = scope['held_sys_class']
    _, frames, err = run_prologue(ops, sealed)
    return ops, frames, err


@case('F10-TEL', 'connected prologue over the actual HeldFdSys.popen seam: 16 exact V1/V2 argv, child env = supplied 3 keys + one fixed term, shell=False/held fd, supplied mapping and exec unchanged')
def f10_tel():
    ops, frames, err = connected()
    calls = ops.held.sp.calls
    need(frames[1]['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED' and frames[1]['calls_made'] == 16 and len(calls) == 16, str(frames[1]))
    need([tuple(a) for a, _ in calls] == [V1_ARGV, V2_ARGV] * 8, 'argv order')
    for argv, kw in calls:
        need(type(argv) is list and kw['shell'] is False and kw['executable'] == '/proc/self/fd/77' and kw['pass_fds'] == (77,)
             and kw['stdin'] == subprocess.DEVNULL and kw['stdout'] == kw['stderr'] == subprocess.PIPE and kw['start_new_session'] is True
             and kw['close_fds'] is True and kw['bufsize'] == 0 and kw['cwd'] == LOCATION + '/tree', 'kwargs %s' % sorted(kw))
        need(kw['env'] == dict(CHILD_ENV, **{TELEMETRY[0]: TELEMETRY[1]}), 'child env keys %s' % sorted(kw['env']))
    need(len({id(kw['env']) for _, kw in calls}) == 16, 'child env object reused')
    need(ops.env.gets == ['PATH', 'HOME'] and ops.env.members == [], 'source env access')
    need(err == '' and ops.exit_code is None and execed(ops) == [('exec', '/FAKE/bun', tuple(ARGV))], 'exec %s' % execed(ops))
    need(not any(TELEMETRY[0] in s.decode() or 'CANARY' in s.decode() for s in ops.sent), 'term or value in frames')
    return {'calls': len(calls), 'child_env_keys': sorted(calls[0][1]['env']), 'term': calls[0][1]['env'][TELEMETRY[0]]}


@case('F10-CAP', 'connected seam keeps the capsule caps: first failure stops (no retry); a capsule-built argv outside the two classes or another client path is refused at the seam with zero Popen')
def f10_cap():
    out = {}
    ops, frames, _ = connected(STOP_SCRIPTS['NONZERO_EXIT'])
    need(frames[1]['stop']['code'] == 'NONZERO_EXIT' and len(ops.held.sp.calls) == 1 and frames[1]['calls_made'] == 1
         and ops.exit_code == 78 and not execed(ops), str(frames[1])); out['nonzero'] = len(ops.held.sp.calls)
    ops, frames, _ = connected(lambda i, a: good_script(i, a) if i != 5 else (b'x', b'warn\n', 0))
    need(frames[1]['stop']['code'] == 'STDERR_NONEMPTY' and len(ops.held.sp.calls) == 6, str(frames[1])); out['stderr_at_6'] = 6
    ops, frames, _ = connected(STOP_SCRIPTS['STDOUT_CAP'])
    need(frames[1]['stop']['code'] == 'STDOUT_CAP' and len(ops.held.sp.calls) == 1, str(frames[1])); out['cap'] = 1
    for label, tail in (('v1-extra', ('context', 'show', '--quiet')), ('v1-other', ('version',))):
        def prep(capsule, tail=tail): capsule['V1_TAIL'] = tail
        ops, frames, _ = connected(prepare=prep)
        need(frames[1]['stop']['code'] == 'SPAWN_FAILED' and ops.held.sp.calls == [] and ops.exit_code == 78 and not execed(ops),
             '%s %s' % (label, frames[1]['stop'])); out[label] = frames[1]['stop']['code']
    sealed = sealed_established(); sealed['client']['path'] = '/opt/docker'
    ops, frames, _ = connected(sealed=fill_trust(prologue_scope(), sealed))
    need(frames[1]['stop']['code'] == 'SPAWN_FAILED' and ops.held.sp.calls == [], str(frames[1]['stop'])); out['other-client'] = 'SPAWN_FAILED'
    return out


@case('F10-XTRA', 'opaque extra outer names (six Docker selector names and one unrelated name, opaque or empty fake values) are ignored: identical connected success, frames, child envs and exec; never tested, read or forwarded')
def f10_xtra():
    base_ops, _, _ = connected()
    base_envs = [kw['env'] for _, kw in base_ops.held.sp.calls]
    need(len(base_envs) == 16, 'baseline calls')
    out = {}
    for name in EXTRA_NAMES:
        for flavor in ('CANARY_EXTRA_v5', ''):
            sealed = fill_trust(prologue_scope(), sealed_established())
            ops = HeldOps(); ops.script = good_script; ops.held_class = prologue_scope(HEADER, sealed)['held_sys_class']
            ops.env = EnvProbe(extra={name: flavor})
            before = len(VIOLATIONS)
            _, frames, err = run_prologue(ops, sealed)
            need(len(VIOLATIONS) == before, '%s accessed %s' % (name, VIOLATIONS[before:]))
            need(ops.env.gets == ['PATH', 'HOME'] and ops.env.members == [], '%s env access %s %s' % (name, ops.env.gets, ops.env.members))
            need(ops.exit_code is None and err == '' and ops.sent == base_ops.sent and ops.actions == base_ops.actions, '%s flow differs' % name)
            envs = [kw['env'] for _, kw in ops.held.sp.calls]
            need(envs == base_envs and all(name not in e for e in envs), '%s forwarded or env changed' % name)
            need(not any(flavor and flavor in s.decode() for s in ops.sent), '%s value in frames' % name)
        out[name] = 'IGNORED_UNREAD_UNFORWARDED'
    return out

@case('F10-HOME', 'connected: empty, NUL or relative HOME from the existing two-value capture refuses before any client open or spawn (anchor value check or validate_binding BINDING_TUPLE); no further env read')
def f10_home():
    out = {}
    for anchored in (True, False):
        for label, home in (('empty', ''), ('relative', 'home/horde'), ('nul', '/home/\x00x')):
            sealed = fill_trust(prologue_scope(), sealed_established(semantics=anchored))
            ops = HeldOps(); ops.script = good_script; ops.held_class = prologue_scope(HEADER, sealed)['held_sys_class']
            ops.env = EnvProbe(home=home)
            _, frames, err = run_prologue(ops, sealed)
            need(ops.held is None and 'client-open' not in ops.actions and ops.exit_code == 78 and not execed(ops) and err == '', label)
            need(ops.env.gets == ['PATH', 'HOME'] and ops.env.members == [], label)
            if len(frames) == 2:
                need(frames[1]['stop']['code'] == 'BINDING_TUPLE' and frames[1]['calls_made'] == 0, '%s %s' % (label, frames[1]['stop']))
                got = frames[1]['stop']['code']
            else:
                # SourceTupleAnchor's own value check refuses first (ValueError): controlled 78 after frame 1, no frame 2.
                need(len(frames) == 1 and anchored and label != 'relative', '%s frames %d' % (label, len(frames)))
                got = 'ANCHOR_VALUE_REFUSED_78'
            out[('anchor:' if anchored else 'no-anchor:') + label] = got
    need(out['anchor:relative'] == out['no-anchor:relative'] == out['no-anchor:empty'] == out['no-anchor:nul'] == 'BINDING_TUPLE', str(out))
    return out


STOP_SCRIPTS = {
    'NONZERO_EXIT': lambda i, a: (b'default\n', b'', 1),
    'STDERR_NONEMPTY': lambda i, a: (b'default\n', b'warn\n', 0),
    'CONTEXT_SYNTAX': lambda i, a: (b'bad name!\n', b'', 0),
    'ENDPOINT_OTHER': lambda i, a: good_script(i, a) if i < 8 or a[1:] == ('context', 'show') else (b'"unix:///run/other.sock"\n', b'', 0),
    'ENDPOINT_CHANGED': lambda i, a: good_script(i, a) if i < 8 or a[1:] == ('context', 'show') else (b'"unix:\\/\\/\\/var\\/run\\/docker.sock"\n', b'', 0),
    'CONTEXT_CHANGED': lambda i, a: good_script(i, a) if i < 8 or a[1:] != ('context', 'show') else (b'other\n', b'', 0),
    'STDOUT_CAP': lambda i, a: (b'x' * 5000, b'', 0),
}


@case('F11', 'each capsule stop code -> frame 2 STOP, no GO2, no exec')
def f11():
    sealed = fill_trust(prologue_scope(), sealed_established()); seen = {}
    for code, script in STOP_SCRIPTS.items():
        ops = ProOps(script); _, frames, err = run_prologue(ops, copy.deepcopy(sealed))
        f2 = frames[1]
        need(f2['outcome'] == 'STOP' and f2['stop']['code'] == code, '%s: %s' % (code, f2['stop']))
        k, c, store, pin = record_world(); bridge = bridge_scope()
        bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), ops.sent[0], lambda a: len(a))
        need(bridge['accept_frame2'](c, store, pin, ops.sent[1], lambda a: len(a)) is False)
        need(ops.exit_code == 78 and not execed(ops) and err == '')
        seen[code] = f2['stop']['code']
    return seen


@case('F12', 'consistent result + stop_requested before commit: no GO2')
def f12():
    sealed = fill_trust(prologue_scope(), sealed_established())
    ops = ProOps(); run_prologue(ops, sealed)
    k, c, store, pin = record_world(); bridge = bridge_scope()
    bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), ops.sent[0], lambda a: len(a))
    with store.exclusive():
        d = c['bind'](store, pin); d['stop_requested'] = True; d['phase'] = 'stopping'; c['commit'](store, d)
    sent = []
    need(bridge['accept_frame2'](c, store, pin, ops.sent[1], lambda a: sent.append(a) or len(a)) is False and sent == [])
    need(c['bind'](store, pin)['observed']['context_qualification']['value']['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED')
    return {'go2': False}


@case('F13', 'GO2 digest mismatch or EOF: prologue 78, no exec')
def f13():
    sealed = fill_trust(prologue_scope(), sealed_established())
    for mode in ('bad-go2', 'eof-go2'):
        ops = ProOps(ack_mode=mode); run_prologue(ops, copy.deepcopy(sealed))
        need(ops.exit_code == 78 and not execed(ops) and 'control-fds-closed' not in ops.actions and ops.client_open == 0)
    ok = ProOps(); run_prologue(ok, copy.deepcopy(sealed))
    need(ok.exit_code is None and execed(ok) == [('exec', '/FAKE/bun', tuple(ARGV))]
         and ok.actions.index('control-fds-closed') == len(ok.actions) - 2)
    return {'positive_exec_argv_unchanged': True}


@case('F14', 'heavy class with T2 unresolved; sealed (empty) trust: binding refused, zero spawn')
def f14():
    sealed = fill_trust(prologue_scope(), sealed_established(semantics=False))
    ops = ProOps(); _, frames, _ = run_prologue(ops, sealed)
    need(frames[1]['stop']['code'] == 'BINDING_SOURCE_TUPLE_UNESTABLISHED' and ops.backend.calls == [] and 'client-open' not in ops.actions)
    ops2 = ProOps(); _, frames2, _ = run_prologue(ops2)  # the real sealed constants of this kit
    need(frames2[1]['stop']['code'] == 'BINDING_AUTHORITY_UNESTABLISHED' and ops2.backend.calls == [])
    return {'t2': frames[1]['stop']['code'], 'sealed': frames2[1]['stop']['code']}


@case('F15', 'KeyboardInterrupt/SystemExit/BaseException during spawn, and during read/select with a live child: capsule cleanup, client closed, no frame/traceback/GO2/exec, 78')
def f15():
    sealed = fill_trust(prologue_scope(), sealed_established()); seen = []
    for exc in (KeyboardInterrupt, SystemExit, BaseException):
        def script(i, a, exc=exc):
            if i == 3: return (exc('FAKE_SECRET_TRACE'), b'', 0)
            return good_script(i, a)
        ops = ProOps(script); _, frames, err = run_prologue(ops, copy.deepcopy(sealed))
        need(ops.exit_code == 78 and len(frames) == 1 and err == '' and ops.client_open == 0 and 'cleanup' in ops.actions)
        need(not execed(ops)); seen.append(exc.__name__)
    live = {}
    for at in ('read', 'select'):
        for exc in (KeyboardInterrupt, SystemExit, BaseException):
            ops = ProOps(); ops.backend = LiveBackend(at, exc)
            _, frames, err = run_prologue(ops, copy.deepcopy(sealed))
            b = ops.backend; target = b.target
            mine = [e for e in b.events if e[1] == target]
            # Capsule _cleanup on the still-living owned child, in its order: group kill, reap, selector, both streams.
            need(mine == [('killpg', target, 9), ('wait', target), ('selector-close', target), ('close', target, 'stdout'), ('close', target, 'stderr')],
                 '%s/%s cleanup %s' % (at, exc.__name__, mine))
            need(b.raised == 1 and len(b.calls) == 4, '%s/%s raised %d calls %d' % (at, exc.__name__, b.raised, len(b.calls)))
            need(ops.exit_code == 78 and len(frames) == 1 and len(ops.sent) == 1 and err == '', '%s/%s exit/frames' % (at, exc.__name__))
            need(ops.client_open == 0 and 'client-close' in ops.actions and 'control-fds-closed' not in ops.actions and not execed(ops),
                 '%s/%s client/exec %s' % (at, exc.__name__, ops.actions))
            live['%s/%s' % (at, exc.__name__)] = [e[0] for e in mine]
    return {'interrupts': seen, 'live_child': live}


class LiveBackend(FakeBackend):
    """The 4th spawned child stays alive until its group is killed; one read or select on it raises ``exc``."""
    def __init__(self, at, exc, index=3):
        FakeBackend.__init__(self, good_script)
        self.at, self.exc, self.target = at, exc, 1000 + index
        self.events = []; self.dead = set(); self.raised = 0
    def _interrupt(self):
        self.raised += 1
        raise self.exc('FAKE_SECRET_TRACE')
    def selector(self):
        backend = self
        class Sel:
            def __init__(self): self.fds = []; self.pids = set()
            def register(self, fd): self.fds.append(fd); self.pids.add(fd[0])
            def unregister(self, fd): self.fds.remove(fd)
            def select(self, t):
                if backend.at == 'select' and backend.target in self.pids: backend._interrupt()
                return list(self.fds)
            def close(self):
                for pid in sorted(self.pids): backend.events.append(('selector-close', pid))
        return Sel()
    def read(self, fd, size):
        if self.at == 'read' and fd[0] == self.target: self._interrupt()
        return FakeBackend.read(self, fd, size)
    def wait(self, proc, timeout):
        self.events.append(('wait', proc.pid))
        if proc.pid == self.target: return -9 if proc.pid in self.dead else None
        return proc.code
    def killpg(self, pgid, sig): self.events.append(('killpg', pgid, sig)); self.dead.add(pgid)
    def close(self, proc, name): self.events.append(('close', proc.pid, name))


# ------------------------------------------------------------------ dev2 records / bridge

BINDING = {'test2_boot': BOOT}


def fake_auth():
    return {'interpreter': {'value': {'path': '/usr/bin/python3.12', 'sha256': HEX('d')}},
            'client': {'value': {'path': '/usr/bin/docker', 'sha256': HEX('c'), 'package': 'fake-cli', 'version': 'FAKE'}}}


LOCAL = {'pid': 240, 'pgid': 240, 'sid': 240, 'start': 500, 'boot': BOOT, 'argv_sha256': HEX('a')}


def record_world(k=None):
    k = k or world(); c = recovery_on(k); pin = HEX('9')
    store = c['Store'](); c['prepare'](store, pin)
    with store.exclusive():
        d = c['bind'](store, pin); d['phase'] = 'launch-intent'; c['commit'](store, d)
        d['local'] = dict(LOCAL); d['phase'] = 'local-ready'; c['commit'](store, d)
        d['phase'] = 'running'; c['commit'](store, d)
    return k, c, store, pin


def frame1(**over):
    f = {'type': 'remote-exec-ready', 'root': LOCATION, 'argv': ARGV, 'boot': BOOT,
         'owner': {'pid': 440, 'pgid': 440, 'sid': 440, 'start': 9, 'boot': BOOT,
                   'argv_sha256': hashlib.sha256(b'\0'.join(a.encode() for a in ARGV) + b'\0').hexdigest()},
         'tools': {'bun': {'path': '/FAKE/bun', 'sha256': HEX('b')}, 'docker': {'path': '/usr/bin/docker', 'sha256': HEX('c')}},
         'interpreter': {'path': '/usr/bin/python3.12', 'sha256': HEX('d')}}
    f.update(over)
    return (json.dumps(f, sort_keys=True, separators=(',', ':')) + '\n').encode()


def frame2(outcome='CONSISTENT_LOCAL_MATCH_UNADMITTED', **over):
    f = {'type': 'context-qualification', 'schema': 'r63-context-frame-v1', 'outcome': outcome, 'wrapper_code': None,
         'stop': None, 'calls_made': 16, 'cleanup': 'COMPLETE', 'interval': 'QUALIFICATION_PASS_ONLY_BEFORE_NATIVE_NOT_WHOLE_RUN',
         'pins': {}, 'client_identity': {'dev': '1', 'ino': '2', 'size': '3'}}
    f.update(over)
    return (json.dumps(f, sort_keys=True, separators=(',', ':')) + '\n').encode()


@case('F5', 'frame 1 wrong keys/boot/argv hash/interpreter or client pin: no GO1; missing pins refuse launch')
def f5():
    bridge = bridge_scope(); seen = {}
    bad = {'keys': frame1(extra=1), 'boot': frame1(boot='99999999-2222-3333-4444-555555555555'),
           'argv-hash': frame1(owner={**json.loads(frame1())['owner'], 'argv_sha256': HEX('0')}),
           'interpreter': frame1(interpreter={'path': '/usr/bin/python3.12', 'sha256': HEX('e')}),
           'client': frame1(tools={'bun': {'path': '/FAKE/bun', 'sha256': HEX('b')}, 'docker': {'path': '/usr/bin/docker', 'sha256': HEX('e')}})}
    for name, line in bad.items():
        k, c, store, pin = record_world(); sent = []
        r = code_of(lambda: bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), line, lambda a: sent.append(a) or len(a)))
        need(r.startswith('ERR:') and sent == [] and c['bind'](store, pin)['observed']['ci_owner']['value'] is None, name)
        seen[name] = r
    # Missing interpreter/client pins: real recovery entry refuses before any binding/host read.
    k = world(); c = recovery_on(k)
    out = io.StringIO(); old = sys.stdout; sys.stdout = out
    try:
        code = c['entry']('launch', ['launch', '--launch-native', '/nonexistent/binding.json', HEX('1')])
    finally:
        sys.stdout = old
    res = json.loads(out.getvalue())
    need(code == 78 and res['reason'] == 'authority-unestablished' and k.events == [], str(res))
    seen['sealed-entry'] = res['reason']
    return seen


@case('F21', 'v1 record refused by v2 kit; v2 record refused by frozen v1 validate')
def f21():
    k, c, store, pin = record_world()
    v2 = c['bind'](store, pin)
    v1 = copy.deepcopy(v2); v1['version'] = 1; del v1['policy']
    for key in ('remote_interpreter', 'context_qualification'): del v1['observed'][key]
    r = code_of(lambda: c['validate'](v1)); need(r == 'ERR:record-version', r)
    old = load(BASE / 'M-native-recovery-a53d8130-v1' / 'recovery.py', 'frozen_v1_recovery')
    r2 = code_of(lambda: old['validate'](v2)); need(r2 == 'ERR:record-shape', r2)
    need(old['RECORD'] != c['RECORD'])
    return {'v2_reads_v1': r, 'v1_reads_v2': r2}


class StopOps:
    def __init__(self, owner='living', wait=13, local='living'):
        self.events = []; self.owner = owner; self.wait = wait; self.local = local
    def check_host(self): self.events.append('host-read')
    def produce(self, d): self.events.append('producer-read'); return {}
    def observe(self, d): self.events.append('ci-wait'); return {'owner': self.owner, 'ci_wait': self.wait, 'result': 'unknown'}
    def local_state(self, p): self.events.append('local-read'); return self.local
    def ci_stop(self, d): self.events.append('ci-stop'); self.owner = 'ended'; return True
    def container_state(self, d, name): self.events.append('container-read:' + name); return 'running'
    def docker_stop(self, d, name): self.events.append('docker-stop:' + name); return True
    def group_term(self, p): self.events.append('group-term'); self.local = 'ended'; return True


def terms(ev): return [e for e in ev if e in ('ci-stop', 'group-term') or e.startswith('docker-stop:')]


@case('F22', 'stop before D5 / between D5-D6 (presence) / after exec wait 0, 11, 13')
def f22():
    bridge = bridge_scope(); seen = {}
    for label, owner, wait, after_f1 in (('before-D5', 'unknown', None, False), ('D5-D6', 'present-exec-unconfirmed', None, True),
                                         ('wait0', 'living', 0, True), ('wait11', 'living', 11, True), ('wait13', 'living', 13, True)):
        k, c, store, pin = record_world()
        if after_f1: bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), frame1(), lambda a: len(a))
        ops = StopOps(owner, wait)
        res = c['stop'](store, pin, ops)
        need(res['state'] == 'INCOMPLETE' and res['whole_stopped'] is False)
        t = terms(ops.events)
        if label == 'wait13':
            need(t == ['ci-stop', 'group-term'], str(t))  # no recorded container names yet -> no Docker stop
        else:
            need(t == [], '%s %s' % (label, t))
        seen[label] = t
    return seen


@case('F23', 'repeated stop with existing intent observes, never re-dispatches')
def f23():
    bridge = bridge_scope()
    k, c, store, pin = record_world(); bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), frame1(), lambda a: len(a))
    ops = StopOps('living', 13); c['stop'](store, pin, ops)
    ops2 = StopOps('living', 13); res = c['stop'](store, pin, ops2)
    need(terms(ops2.events) == [] and res['reason'] == 'prior-stop-intent-no-retry', str(res))
    return {'second': res['reason']}


@case('F24', 'fsync failure at D1/D2/D5/D6: first failure kept, no later irreversible step')
def f24():
    bridge = bridge_scope(); seen = {}
    k = world(); c = recovery_on(k); k.fail_fsync = 1
    need(code_of(lambda: c['prepare'](c['Store'](), HEX('9'))).startswith('ERR:'))
    need('identity.json' not in k._walk(str(ROOT)).children); seen['D1'] = 'no-record'
    k = world(); c = recovery_on(k); store = c['Store'](); c['prepare'](store, HEX('9'))
    released = []
    class LaunchOps(StopOps):
        def start_blocked(self, argv): return 'child'
        def child_identity(self, h): return dict(LOCAL)
        def protected_ids(self): return {1}
        def release(self, h): released.append('GO')
        def close_gate(self, h): released.append('closed')
    k.fail_fsync = k.fsyncs + 3  # launch-intent commit (file+dir fsync) ok, local-ready file fsync fails
    need(code_of(lambda: c['spawn_owned'](store, HEX('9'), LaunchOps(), ['x'])).startswith('ERR:'))
    need(released == ['closed']); seen['D2'] = released
    k, c, store, pin = record_world(); k.fail_fsync = k.fsyncs + 1; sent = []
    need(code_of(lambda: bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), frame1(), lambda a: sent.append(a) or len(a))).startswith('ERR:') and sent == [])
    seen['D5'] = 'no-GO1'
    k, c, store, pin = record_world(); bridge['accept_frame'](c, store, pin, BINDING, fake_auth(), frame1(), lambda a: len(a))
    k.fail_fsync = k.fsyncs + 1; sent = []
    need(code_of(lambda: bridge['accept_frame2'](c, store, pin, frame2(), lambda a: sent.append(a) or len(a))).startswith('ERR:') and sent == [])
    seen['D6'] = 'no-GO2'
    return seen


class LoopDeps:
    """Fake owner-loop channel with a fake monotonic clock (1 s per tick)."""
    def __init__(self, chunks, ticks):
        self.chunks = list(chunks); self.t = 0.0; self.ticks = ticks; self.acks = []; self.ack_closed = False; self.log = []
    def poll(self): return None if self.t < self.ticks else 0
    def read(self):
        self.t += 1.0
        return self.chunks.pop(0) if self.chunks else None
    def write_ack(self, raw): self.acks.append((self.t, raw)); return len(raw)
    def close_ack(self): self.ack_closed = True
    def now(self): return self.t


class ProduceHost:
    def __init__(self, deps, mode='ok'): self.deps = deps; self.calls = []; self.mode = mode
    def produce(self, d):
        self.calls.append(self.deps.t)
        if self.mode == 'prologue': raise ValueError('remote-producer-projection')
        return {}


@case('F26', 'frame 2 > 8192 bytes or two newlines refused, no GO2')
def f26():
    bridge = bridge_scope(); seen = {}
    for name, chunk in (('two-newlines', frame2() + b'\n'), ('oversize', frame2(pins={'x': 'y' * 9000}))):
        k, c, store, pin = record_world()
        deps = LoopDeps([frame1(), b'', b'', chunk], 40); host = ProduceHost(deps)
        r = code_of(lambda: bridge['owner_loop'](c, store, pin, BINDING, fake_auth(), host, deps))
        need(r in ('ERR:event-frame', 'ERR:event-bound') and len(deps.acks) == 1 and host.calls == [], r)
        seen[name] = r
    pro = prologue_scope()
    need(code_of(lambda: pro['encode']({'x': 'y' * 9000})) == 'ERR:prologue-refused')
    return seen


@case('F27', 'producer gated until GO2: 0 calls during long pass; none at 0 s; first at 15 s; still-prologue UNCERTAIN')
def f27():
    bridge = bridge_scope(); seen = {}
    gap = [None] * 30  # a 30 s qualification pass between frame 1 and frame 2
    k, c, store, pin = record_world()
    deps = LoopDeps([frame1()] + gap + [frame2()], 80); host = ProduceHost(deps)
    bridge['owner_loop'](c, store, pin, BINDING, fake_auth(), host, deps)
    go2_time = deps.acks[1][0]
    need(deps.acks[1][1].startswith(b'GO2 ') and all(t >= go2_time + 15 for t in host.calls) and host.calls)
    need(host.calls[0] == go2_time + 15, str((go2_time, host.calls[:2])))
    need(c['bind'](store, pin)['phase'] == 'collector-ended')
    seen['first_produce_after_GO2_s'] = host.calls[0] - go2_time
    k, c, store, pin = record_world()
    deps = LoopDeps([frame1()] + gap + [frame2()], 60); host = ProduceHost(deps, 'prologue')
    bridge['owner_loop'](c, store, pin, BINDING, fake_auth(), host, deps)
    need(c['bind'](store, pin)['phase'] == 'uncertain'); seen['still_prologue'] = 'uncertain'
    k, c, store, pin = record_world()
    deps = LoopDeps([frame1()] + gap + [frame2('STOP', stop={'code': 'DEADLINE', 'phase': 'pre', 'class': 'native_base', 'call': 'V1'})], 60)
    host = ProduceHost(deps)
    bridge['owner_loop'](c, store, pin, BINDING, fake_auth(), host, deps)
    need(host.calls == [] and deps.ack_closed and len(deps.acks) == 1 and c['bind'](store, pin)['phase'] == 'uncertain')
    seen['stop_frame'] = 'no-GO2-no-produce'
    return seen


def proc_world(cmdline, start=9, boot=BOOT):
    k = world()
    k.tree('/proc/sys/kernel/random'); k.mk('/proc/sys/kernel/random/boot_id', REG, 0o444, 0, 0, (boot + '\n').encode())
    k.tree('/proc/440', 0o555, UID, GID)
    st = ('440 (python3) S 1 440 440 0 -1 0 0 0 0 0 0 0 0 0 0 1 0 0 %d 0 0\n' % start).encode()
    k.links['/proc/440/cwd'] = LOCATION + '/tree'
    k.mk('/proc/440/stat', REG, 0o444, UID, GID, st); k.mk('/proc/440/cmdline', REG, 0o444, UID, GID, cmdline)
    return k


def remote_on(k):
    r = load(ROOT / 'remote-read.py', 'fake_remote', POLICY_SOURCE=(ROOT / 'trusted_admin_policy.py').read_bytes())
    r['os'] = k; r['policy']()['install'](KSys(k))
    r['socket'] = NS(gethostname=lambda: 'gmahoney-test2')
    r['pwd'] = NS(getpwuid=lambda u: NS(pw_name='horde'))
    r['subprocess'] = NS(Popen=lambda *a, **kw: VIOLATIONS.append(('remote-subprocess',)) or (_ for _ in ()).throw(RuntimeError('spawn')))
    return r


def request(op):
    owner = json.loads(frame1())['owner']
    obs = {'remote_location': LOCATION, 'remote_source': LOCATION + '/tree', 'remote_tmpdir': None, 'remote_boot': BOOT,
           'ci_run_id': RUN, 'ci_owner': owner, 'ci_containers': None, 'ci_container_ids': None, 'matrix_id': None,
           'containers': None, 'container_ids': None, 'remote_tools': {}}
    return {'operation': op, 'boot': BOOT, 'observed': obs, 'name': None, 'source_inputs': {}}


def remote_main(r, op):
    out = io.StringIO(); old = sys.stdout; sys.stdout = out
    try: r['main'](request(op))
    finally: sys.stdout = old
    return json.loads(out.getvalue())


PROLOGUE_CMD = b'python3\0-I\0-S\0-B\0-c\0PROLOGUE\0' + b'\0'.join(a.encode() for a in ARGV) + b'\0'
BUN_CMD = b'\0'.join(a.encode() for a in ARGV) + b'\0'


@case('F28', 'status during pre-exec pass: present/exec unconfirmed, never living, zero effects')
def f28():
    r = remote_on(proc_world(PROLOGUE_CMD))
    res = remote_main(r, 'status')
    need(res == {'owner': 'present-exec-unconfirmed', 'ci_wait': None, 'result': 'unknown'}, str(res))
    need(not any(v[0] == 'remote-subprocess' for v in VIOLATIONS))
    k, c, store, pin = record_world()
    bridge_scope()['accept_frame'](c, store, pin, BINDING, fake_auth(), frame1(), lambda a: len(a))
    ops = StopOps('present-exec-unconfirmed', None)
    ops.observe = lambda d: res
    st = c['status'](store, pin, ops)
    need(st['native_exec'] == 'unconfirmed' and st['remote']['owner'] != 'living')
    return {'remote': res['owner'], 'status_native_exec': st['native_exec']}


@case('F29', 'after GO2: prologue cmdline / differing start / boot mismatch -> no terminating effect')
def f29():
    seen = {}
    for label, k in (('prologue-cmdline', proc_world(PROLOGUE_CMD)), ('start-differs', proc_world(BUN_CMD, start=10)),
                     ('boot-differs', proc_world(BUN_CMD, boot='99999999-2222-3333-4444-555555555555'))):
        r = remote_on(k)
        for op in ('ci-stop', 'producer'):
            res = remote_main(r, op)
            need(res.get('result') in ('unknown', 'uncertain', None) and res.get('owner') != 'living', '%s %s %s' % (label, op, res))
        seen[label] = remote_main(r, 'ci-stop')
    r = remote_on(proc_world(BUN_CMD))
    living = remote_main(r, 'status')
    need(living['owner'] == 'living')  # remote_tmpdir unset -> no ci-verdict call yet
    seen['bun-cmdline'] = living
    need(not any(v[0] == 'remote-subprocess' for v in VIOLATIONS))
    return seen


@case('ATTEST-PY', 'bridge.attestation() under the fake kernel: entries equal kernel vectors; raw bytes exported for the TS parser control')
def attest_py():
    k = world()
    work = k._walk('/home/horde/work')
    work.ino = 9007199254740993; work.ctime = 1700000000123456789; work.mtime = 1700000000987654321
    c = recovery_on(k); P = c['POLICY_SCOPE']
    old = c['OLD']; source = c['SOURCE']
    k.tree(str(old), 0o755, UID, GID); k.tree(str(source), 0o755, UID, GID); k.tree('/home/horde/.bun/bin', 0o755, UID, GID)
    smap = json.dumps({'commit': COMMIT, 'files': {'package.json': {}}}, sort_keys=True).encode()
    k.mk(str(old / 'source-inputs.json'), REG, 0o644, data=smap)
    for name in ('binding.json', 'native.json', 'authority.json'):
        k.mk('/home/horde/work/' + name, REG, 0o600, data=b'{}\n')
    binding = {'native': {'path': '/home/horde/work/native.json'}, 'authority': {'path': '/home/horde/work/authority.json'},
               'source_map_sha256': hashlib.sha256(smap).hexdigest()}
    native = {'bindings': {'bun': {'path': '/home/horde/.bun/bin/bun'}}, 'output': '/home/horde/work/out'}
    bridge = bridge_scope()
    raw = bridge['attestation'](c, P, binding, native, '/home/horde/work/binding.json')
    doc = json.loads(raw)
    need(raw.endswith(b'\n') and raw.count(b'\n') == 1 and set(doc) == {'policy', 'entries'} and doc['policy'] == 'trusted-admin-configured-v1')
    def vec(path):
        n = k._walk(path); return [str(x) for x in (2049, n.ino, n.kind | n.mode, n.uid, n.gid, n.ctime, n.mtime)]
    entries = dict(doc['entries'])
    need(all(v == vec(p) for p, v in entries.items()), 'attestation vectors differ from kernel')
    leaf = '/home/horde/work/binding.json'
    chain = ['/', '/home', '/home/horde', '/home/horde/work']
    need(all(p in entries for p in chain) and int(entries['/home/horde/work'][1]) > 2 ** 53)
    n = k._walk(leaf)
    leaf_st = [str(x) for x in (2049, n.ino, n.kind | n.mode, n.uid, n.gid, n.ctime, n.mtime, n.nlink, len(n.data))]
    return {'raw': raw.decode(), 'leaf': leaf, 'leaf_stat': leaf_st, 'leaf_data': n.data.decode(),
            'dirs': {p: vec(p) for p in chain}, 'uid': str(UID), 'entries': len(entries)}


@case('F31', 'static fully serialized argv: every single string <= 98304 bytes')
def f31():
    asm = load(ROOT / 'assemble.py', 'fake_assemble')
    sizes, fits = asm['argv_sizes'](ASSEMBLED.decode(), 'cscb-sched-lanes/' + COMMIT + '-' + 'f' * 16, public_b64())
    need(fits and max(sizes.values()) <= 98304, str(sizes))
    head = {}
    exec(compile(HEADER, 'header', 'exec'), {}, head)
    need(set(head) == {'CAPSULE', 'CAPSULE_SHA256', 'POLICY', 'POLICY_SHA256', 'SEALED_JSON'}, 'header keys')
    need(type(head['CAPSULE']) is bytes and hashlib.sha256(head['CAPSULE']).hexdigest() == head['CAPSULE_SHA256'] == asm['CAPSULE_PIN'])
    need(head['POLICY'] == (ROOT / 'trusted_admin_policy.py').read_bytes()
         and hashlib.sha256(head['POLICY']).hexdigest() == head['POLICY_SHA256'])
    tree = ast.parse(BODY.decode() if False else (ROOT / 'exec-prologue.py').read_text())
    mods = {a.name for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names} | {
        n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    need(not mods & {'zlib', 'gzip', 'bz2', 'lzma'} and b'decompress' not in ASSEMBLED, 'compression in prologue')
    sizes['capsule_literal_bytes'] = len(repr(head['CAPSULE']).encode())
    sizes['policy_literal_bytes'] = len(repr(head['POLICY']).encode())
    return sizes


@case('AUTH', 'sealed authority: every kind UNESTABLISHED; gate refuses; no switch reaches an operational entry')
def auth():
    A = load(ROOT / 'authority.py', 'fake_authority')
    now = datetime.datetime(2026, 12, 26, 12, tzinfo=datetime.timezone.utc)
    for purpose in A['OPERATOR_VERBS']:
        need(code_of(lambda: A['gate'](A['SEALED'], now, purpose=purpose)) == 'ERR:authority-unestablished:semantics')
    need(all(A['SEALED'][k]['status'] == 'UNESTABLISHED' for k in A['KINDS']))
    need(A['FACTS_SNAPSHOT_REFERENCE']['run_bound'] is False)
    seen = {}
    for kind in ('launch', 'status', 'stop'):
        k = world(); c = recovery_on(k)
        flags = {'launch': ['launch', '--launch-native'], 'status': ['status', '--read-only'], 'stop': ['stop', '--stop-recorded-only']}[kind]
        out = io.StringIO(); old = sys.stdout; sys.stdout = out
        try: code = c['entry'](kind, flags + ['/x', HEX('1')])
        finally: sys.stdout = old
        res = json.loads(out.getvalue()); need(code == 78 and res['reason'] == 'authority-unestablished' and k.events == [])
        seen[kind] = res['reason']
    return seen


@case('S1-OWNER', 'bridge.owner: the sealed gate is its first action; the shipped catalogue refuses authority-unestablished with zero kernel events and no recovery/host load or binding read')
def s1_owner():
    binding = '/home/horde/work/binding.json'
    real = load(ROOT / 'authority.py', 'fake_authority')
    def run(authority):
        k = world(); k.mk(binding, REG, 0o600, data=b'{}\n'); loads = []
        def fake_load(name):
            loads.append(name)
            if name == 'authority': return authority
            if name == 'recovery': return recovery_on(k)
            VIOLATIONS.append(('bridge-load', name)); raise RuntimeError('unexpected load ' + name)
        b = bridge_scope(k); b['load'] = fake_load
        return code_of(lambda: b['owner'](binding, HEX('9'))), loads, list(k.events)
    refused, loads, events = run(real)
    need(refused == 'ERR:authority-unestablished:semantics' and loads == ['authority'] and events == [],
         'shipped: %s %s %s' % (refused, loads, events))
    # Control: gate and launch-admission stubs that pass show the binding pin read is the first kernel action after them.
    gate_calls = []
    passing = dict(real); passing['gate'] = lambda a, now, purpose: gate_calls.append((type(now).__name__, purpose)) or a
    passing['admit_launch'] = lambda a, root, path, pin: gate_calls.append(('admit', root == str(ROOT), path, pin))
    ctl, ctl_loads, ctl_events = run(passing)
    need(gate_calls == [('datetime', 'launch'), ('admit', True, binding, HEX('9'))] and ctl_loads == ['authority', 'recovery'] and ctl_events[:1] == [('open', '/')]
         and ctl.startswith('ERR:') and 'host' not in ctl_loads, 'control: %s %s %s' % (ctl, ctl_loads, ctl_events[:3]))
    return {'shipped': {'refused': refused, 'loads': loads, 'kernel_events': len(events)},
            'gate-stub-control': {'refused': ctl, 'loads': ctl_loads, 'first_kernel_event': ctl_events[0]}}


class IdOS:
    """Fake ``os`` for the real exec-prologue OS.identity; any other attribute (environ included) is a violation."""
    O_RDONLY, O_NOFOLLOW = _real_os.O_RDONLY, _real_os.O_NOFOLLOW

    def __init__(self):
        self.calls = []; self.fds = {}; self.next_fd = 30
        self.files = {'/proc/sys/kernel/random/boot_id': (BOOT + '\n').encode(),
                      '/proc/self/stat': b'440 (python3) S ' + b' '.join(b'%d' % i for i in range(1, 40)),
                      '/FAKE/real/bun': b'FAKE-BUN', '/FAKE/real/docker': b'FAKE-DOCKER', '/proc/self/exe': b'FAKE-PY'}
        real = {'/CANARY_PATH_q7/bin/bun': '/FAKE/real/bun', '/CANARY_PATH_q7/bin/docker': '/FAKE/real/docker', '/FAKE/python3': '/FAKE/python3'}
        self.path = NS(realpath=lambda p: self.calls.append(('realpath', p)) or real[p])
    def getuid(self): self.calls.append(('getuid',)); return 1000
    def getcwd(self): self.calls.append(('getcwd',)); return '/home/horde'
    def open(self, p, flags): self.calls.append(('open', p)); self.next_fd += 1; self.fds[self.next_fd] = p; return self.next_fd
    def read(self, fd, n): return self.files[self.fds[fd]][:n]
    def pread(self, fd, n, off): return self.files[self.fds[fd]][off:off + n]
    def fstat(self, fd): return NS(st_mode=stat.S_IFREG | 0o755, st_uid=0, st_size=len(self.files[self.fds[fd]]))
    def close(self, fd): del self.fds[fd]
    def getpid(self): return 440
    def getpgrp(self): return 440
    def getsid(self, n): return 440
    def __getattr__(self, name):
        VIOLATIONS.append(('identity-os', name)); raise AttributeError('fake identity os has no ' + name)


@case('S3-IDENTITY', 'real exec-prologue OS.identity over fake os/pwd/shutil/socket: shutil.which gets the captured PATH explicitly, no environ access, private value never in the result')
def s3_identity():
    pro = load(ROOT / 'exec-prologue.py', 'fake_prologue')
    def run(which_result):
        fos = IdOS(); pro['os'] = fos; pro['sys'] = NS(executable='/FAKE/python3'); which = []
        fakes = {'pwd': NS(getpwuid=lambda uid: NS(pw_name='horde')), 'socket': NS(gethostname=lambda: 'gmahoney-test2'),
                 'shutil': NS(which=lambda role, **kw: which.append((role, sorted(kw.items()))) or which_result(role, kw))}
        ops = pro['OS'](); ops.P = {'ancestors': lambda path, include_leaf: [(str(path), ['2049', '5', '16877', '1000', '1000', '1', '1'])]}
        saved = {m: sys.modules[m] for m in fakes}
        sys.modules.update(fakes)
        try:
            return code_of(lambda: run.out.append(ops.identity(ARGV, ops.P, '/CANARY_PATH_q7/bin'))), which, fos
        finally:
            sys.modules.update(saved)
    run.out = []
    r, which, fos = run(lambda role, kw: kw['path'] + '/' + role)
    need(r == 'ACCEPT' and len(run.out) == 1, r)
    ident = run.out[0]
    need(which == [('bun', [('path', '/CANARY_PATH_q7/bin')]), ('docker', [('path', '/CANARY_PATH_q7/bin')])], str(which))
    need(ident['tools'] == {'bun': {'path': '/FAKE/real/bun', 'sha256': hashlib.sha256(b'FAKE-BUN').hexdigest()},
                            'docker': {'path': '/FAKE/real/docker', 'sha256': hashlib.sha256(b'FAKE-DOCKER').hexdigest()}}, str(ident['tools']))
    need(ident['interpreter'] == {'path': '/FAKE/python3', 'sha256': hashlib.sha256(b'FAKE-PY').hexdigest()} and ident['boot'] == BOOT
         and ident['owner']['argv_sha256'] == hashlib.sha256(b'\0'.join(a.encode() for a in ARGV) + b'\0').hexdigest() and ident['owner']['start'] == 19)
    need('CANARY' not in json.dumps(ident) and not fos.fds, 'private PATH leaked or fd left open')
    refused, which2, _ = run(lambda role, kw: None)
    need(refused == 'ERR:prologue-refused' and which2 == [('bun', [('path', '/CANARY_PATH_q7/bin')])], 'missing tool: %s %s' % (refused, which2))
    return {'which_calls': [w[0] for w in which], 'which_kw': ['path'], 'os_calls': len(fos.calls), 'missing_tool': refused}


# ------------------------------------------------------------------ B2: exact operator admission (Root option A)

B2_PATH = '/home/horde/work/binding.json'
B2_PY = '/usr/bin/python3'  # fake sealed operator Python for fixtures only
B2_APPROVAL_ID = 'FAKE-MI-APPROVAL:fixture-only/not-a-real-record/0001'
B2_START, B2_END = '2030-01-01T11:00:00Z', '2030-01-01T13:00:00Z'
B2_T = {k: datetime.datetime.strptime(v, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=datetime.timezone.utc) for k, v in (
    ('before', '2030-01-01T10:59:59Z'), ('start', B2_START), ('in', '2030-01-01T12:00:00Z'), ('end', B2_END), ('after', '2030-01-02T00:00:00Z'))}
# The bridge has no clock seam; its fixtures use a window around the real clock.
B2_REAL = ('2026-01-01T00:00:00Z', '2036-01-01T00:00:00Z')
KIND_OF = {'prepare': 'launch', 'launch': 'launch', 'status': 'status', 'stop': 'stop'}


def b2_authority():
    return load(ROOT / 'authority.py', 'b2_authority')


def b2_binding_raw(**over):
    """Fake accepted binding with every v2 field and no admission back-reference."""
    b = {'version': 2, 'accepted': True, 'role': 'dev2', 'dev2': {'hostname': 'fake-dev2', 'account': 'horde', 'uid': 1000, 'boot': BOOT},
         'test2_boot': BOOT, 'commit': COMMIT, 'tree': '19ec21dd7e68c73040abff79cfe7deb8958d5a51', 'native_wrapper_sha256': HEX('4'),
         'source_map_sha256': HEX('5'), 'tools': {t: {'path': '/FAKE/' + t, 'sha256': HEX('6')} for t in ('python', 'ssh', 'bash')},
         'authority': {'path': '/FAKE/original/bootstrap-authority.json', 'sha256': HEX('7')},
         'native': {'path': '/FAKE/original/native-qualification.json', 'sha256': HEX('8')}}
    b.update(over)
    return (json.dumps(b, sort_keys=True, indent=1) + '\n').encode()


def b2_catalogue(A, pin, path=B2_PATH, python=B2_PY, recovery=False, window=(B2_START, B2_END), edit=None, digest=True):
    """Forward order, once: binding pin -> four canonical vectors -> fake public approval id
    -> mi_reference -> admission value -> canonical value digest -> sealed catalogue."""
    vectors = {v: A['operator_argv']({'operator_python': python}, str(ROOT), v, path, pin) for v in A['OPERATOR_VERBS']}
    value = {'argv_sha256': {v: A['argv_sha256'](x) for v, x in vectors.items()}, 'mi_reference': A['mi_reference'](B2_APPROVAL_ID),
             'operator_python': python, 'recovery_after_window_end': recovery, 'window_start_utc': window[0], 'window_end_utc': window[1]}
    record = A['admission_digest'](value)
    if edit: edit(value)
    if digest: record = A['admission_digest'](value)
    sem = {'client_version': 'FAKE'}; sem.update({k: True for k in A['SEMANTIC_ITEMS']})
    values = {'semantics': sem, 'admission': value,
              'current_facts': {'client_sha256': HEX('c'), 'client_version': 'FAKE', 'socket': '/var/run/docker.sock', 'run_bound': True, 'observed_utc': '2030-01-01T10:00:00Z'},
              'interpreter': {'path': '/usr/bin/python3.12', 'sha256': HEX('d')}, 'socket': {'path': '/var/run/docker.sock'},
              'client': {'package': 'fake-cli', 'path': '/usr/bin/docker', 'sha256': HEX('c'), 'version': 'FAKE'},
              'capsule_trust': {k: {HEX('1'): HEX('2')} for k in A['CAPSULE_AUTHORITY_KINDS']}}
    sealed = {k: {'status': A['ESTABLISHED'], 'record_sha256': record if k == 'admission' else HEX('a'), 'value': values[k]} for k in A['KINDS']}
    return sealed, vectors


@case('B2-FORWARD', 'option A forward fixture: binding (no admission ref) -> 4 exact operator vectors -> fake approval id -> value digest -> catalogue, once; all verbs and the internal launch recomputation admit; mutated B/P/interpreter/flags/verb/args/MI-ref/value refuse')
def b2_forward():
    A = b2_authority(); raw = b2_binding_raw(); pin = hashlib.sha256(raw).hexdigest()
    sealed, vectors = b2_catalogue(A, pin)
    adm = sealed['admission']['value']
    need('admission' not in json.loads(raw), 'binding carries an admission field')
    for token in [sealed['admission']['record_sha256'], adm['mi_reference']] + list(adm['argv_sha256'].values()):
        need(token.encode() not in raw, 'binding depends on the admission')
    need(adm['mi_reference'] == hashlib.sha256(B2_APPROVAL_ID.encode('utf-8')).hexdigest())
    need(sealed['admission']['record_sha256'] == hashlib.sha256(json.dumps(adm, sort_keys=True, separators=(',', ':')).encode()).hexdigest())
    for verb, vec in vectors.items():
        spec = A['OPERATOR_VERBS'][verb]
        need(vec == [B2_PY, '-I', '-S', '-B', str(ROOT) + '/' + spec['entry'], verb, spec['flag'], B2_PATH, pin], 'canonical %s' % vec)
        need(adm['argv_sha256'][verb] == hashlib.sha256(b'\0'.join(a.encode() for a in vec) + b'\0').hexdigest())
        need(A['gate'](sealed, B2_T['in'], purpose=verb) is sealed)
        need(A['admit_operator'](sealed, verb, str(ROOT), list(vec)) == (B2_PATH, pin))
    need(len(set(adm['argv_sha256'].values())) == 4, 'per-verb hashes must differ')
    A['admit_launch'](sealed, str(ROOT), B2_PATH, pin)
    L = vectors['launch']
    mut = {'binding-path-other': L[:7] + ['/home/horde/work/other.json', pin], 'binding-path-alias-dslash': L[:7] + ['/home/horde//work/binding.json', pin],
           'binding-path-alias-dot': L[:7] + ['/home/horde/work/./binding.json', pin], 'binding-relative': L[:7] + ['binding.json', pin],
           'binding-sha-other': L[:8] + [HEX('7')], 'interpreter-other': ['/usr/bin/python3.12'] + L[1:], 'interpreter-relative': ['python3'] + L[1:],
           'flags-r63-template': [L[0], '-I', '-B'] + L[4:], 'flags-extra': L[:4] + ['-E'] + L[4:], 'flags-reordered': [L[0], '-S', '-I', '-B'] + L[4:],
           'entry-other': L[:4] + [str(ROOT) + '/native-status.py'] + L[5:], 'verb-alias': L[:5] + ['Launch'] + L[6:], 'flag-alias': L[:6] + ['--launch'] + L[7:],
           'missing-arg': L[:-1], 'extra-arg': L + ['--force'], 'nul': L[:7] + [B2_PATH + '\x00', pin], 'non-utf8': L[:7] + ['/home/horde/work/\udcff.json', pin],
           'non-string': L[:8] + [None], 'stop-vector-for-launch': vectors['stop'], 'empty': []}
    seen = {}
    for name, vec in mut.items():
        seen[name] = code_of(lambda: A['admit_operator'](sealed, 'launch', str(ROOT), vec))
        need(seen[name] == 'ERR:authority-unestablished:admission-argv', '%s %s' % (name, seen[name]))
    seen['launch-vector-for-stop'] = code_of(lambda: A['admit_operator'](sealed, 'stop', str(ROOT), L))
    seen['unknown-verb'] = code_of(lambda: A['admit_operator'](sealed, 'restart', str(ROOT), L))
    for path, p in (('/home/horde/work/other.json', pin), ('/home/horde//work/binding.json', pin), (B2_PATH, HEX('7')), (Path(B2_PATH), pin)):
        seen['internal:%s:%s' % (path, p[:4])] = code_of(lambda: A['admit_launch'](sealed, str(ROOT), path, p))
    s_py, _ = b2_catalogue(A, pin, edit=lambda v: v.__setitem__('operator_python', '/usr/bin/python3.12'))
    seen['internal-sealed-interpreter-other'] = code_of(lambda: A['admit_launch'](s_py, str(ROOT), B2_PATH, pin))
    s_swap, _ = b2_catalogue(A, pin, edit=lambda v: v['argv_sha256'].__setitem__('launch', v['argv_sha256']['status']))
    seen['internal-launch-hash-is-status'] = code_of(lambda: A['admit_launch'](s_swap, str(ROOT), B2_PATH, pin))
    seen['internal-kit-root-other'] = code_of(lambda: A['admit_launch'](sealed, '/home/horde/elsewhere', B2_PATH, pin))
    # Aliased or malformed inputs cannot even produce a canonical vector, so no admission can name them.
    for name, path, python, p in (('construct-binding-alias', '/home/horde//work/binding.json', B2_PY, pin), ('construct-binding-dot', '/home/horde/work/./binding.json', B2_PY, pin),
                                  ('construct-binding-dotdot', '/home/horde/x/../work/binding.json', B2_PY, pin), ('construct-binding-relative', 'binding.json', B2_PY, pin),
                                  ('construct-binding-trailing-slash', B2_PATH + '/', B2_PY, pin), ('construct-python-alias', B2_PATH, '/usr//bin/python3', pin),
                                  ('construct-pin-upper', B2_PATH, B2_PY, pin.upper())):
        seen[name] = code_of(lambda: b2_catalogue(A, p, path=path, python=python))
    seen['construct-kit-root-alias'] = code_of(lambda: A['operator_argv']({'operator_python': B2_PY}, str(ROOT).replace('/', '//', 1), 'launch', B2_PATH, pin))
    for k2, v2 in seen.items():
        need(v2 == 'ERR:authority-unestablished:admission-argv', '%s %s' % (k2, v2))
    # The admission digest binds the sealed value: an MI-ref/value/window change without a new digest refuses at the gate.
    for name, edit in (('mi-reference', lambda v: v.__setitem__('mi_reference', HEX('e'))), ('window', lambda v: v.__setitem__('window_end_utc', '2031-01-01T00:00:00Z')),
                       ('argv-map', lambda v: v['argv_sha256'].__setitem__('stop', HEX('0'))), ('recovery-bit', lambda v: v.__setitem__('recovery_after_window_end', True))):
        s_bad, _ = b2_catalogue(A, pin, edit=edit, digest=False)
        seen['stale-digest:' + name] = code_of(lambda: A['gate'](s_bad, B2_T['in'], purpose='launch'))
        need(seen['stale-digest:' + name] == 'ERR:authority-unestablished:admission', name)
    for name, edit in (('scalar-argv', lambda v: v.__setitem__('argv_sha256', HEX('d'))), ('missing-verb', lambda v: v['argv_sha256'].pop('prepare')),
                       ('extra-verb', lambda v: v['argv_sha256'].__setitem__('restart', HEX('d'))), ('python-alias', lambda v: v.__setitem__('operator_python', '/usr//bin/python3')),
                       ('python-relative', lambda v: v.__setitem__('operator_python', 'python3')), ('mi-reference-not-hex', lambda v: v.__setitem__('mi_reference', B2_APPROVAL_ID)),
                       ('extra-key', lambda v: v.__setitem__('binding_sha256', pin))):
        s_bad, _ = b2_catalogue(A, pin, edit=edit)
        seen['malformed:' + name] = code_of(lambda: A['gate'](s_bad, B2_T['in'], purpose='launch'))
        need(seen['malformed:' + name] == 'ERR:authority-unestablished:admission', name)
    # Host: a binding that still carries an admission back-reference fails the exact shape; one without passes shape.
    H = load(ROOT / 'host.py', 'b2_host')
    s_real, _ = b2_catalogue(A, pin, window=B2_REAL)
    with_adm = json.loads(raw); with_adm['admission'] = {'record_sha256': s_real['admission']['record_sha256'], 'window_start_utc': B2_REAL[0], 'window_end_utc': B2_REAL[1]}
    seen['host-binding-with-admission'] = code_of(lambda: H['Host'](with_adm, pin, B2_PATH, s_real, purpose='launch'))
    need(seen['host-binding-with-admission'] == 'ERR:binding-shape', seen['host-binding-with-admission'])
    unaccepted = json.loads(b2_binding_raw(accepted=False))
    seen['host-binding-no-admission'] = code_of(lambda: H['Host'](unaccepted, pin, B2_PATH, s_real, purpose='launch'))
    need(seen['host-binding-no-admission'] == 'ERR:binding-not-accepted', seen['host-binding-no-admission'])
    template = json.loads((ROOT / 'binding.template.json').read_bytes())
    need('admission' not in template and 'r64 kit' not in json.dumps(template) and 'must not pin this kit' in template['native']['path'], 'template')
    return {'vectors': {v: adm['argv_sha256'][v][:12] for v in vectors}, 'record_sha256': sealed['admission']['record_sha256'][:12], 'refused': seen}


@case('B2-CLI', 'operator CLI: actual orig_argv (code seam only) must equal the sealed per-verb vector before static check, binding read or host; default sys.orig_argv refuses; all four verbs admit and then reach the binding walk')
def b2_cli():
    A = b2_authority(); raw = b2_binding_raw(); pin = hashlib.sha256(raw).hexdigest()
    sealed, vectors = b2_catalogue(A, pin)
    def run(verb, args, orig, kind=None):
        k = world(); c = recovery_on(k); statics = []
        c['static_check'] = lambda: statics.append('static') or {}
        r = code_of(lambda: c['command'](kind or KIND_OF[verb], args, authority_record=sealed, clock=lambda: B2_T['in'], orig_argv=orig,
                                         ops_factory=lambda *a, **kw: VIOLATIONS.append(('ops-constructed',)), store_factory=lambda: VIOLATIONS.append(('store',))))
        return r, statics, list(k.events)
    seen = {}
    for verb, vec in vectors.items():
        args = vec[5:]
        r, statics, events = run(verb, args, list(vec))
        need(statics == ['static'] and events[:1] == [('open', '/')] and r.startswith('ERR:'), '%s positive %s %s %s' % (verb, r, statics, events[:2]))
        seen['positive:' + verb] = {'refused_after_admission': r, 'first_kernel_event': events[0]}
    L = vectors['launch']; args = L[5:]
    for name, orig in (('default-sys-orig-argv', None), ('interpreter-other', ['/usr/bin/python3.12'] + L[1:]), ('flags-r63-template', [L[0], '-I', '-B'] + L[4:]),
                       ('binding-alias', L[:7] + ['/home/horde//work/binding.json', pin]), ('status-vector', vectors['status']), ('extra-arg', L + ['x'])):
        r, statics, events = run('launch', args, orig)
        need(r == 'ERR:authority-unestablished:admission-argv' and statics == [] and events == [], '%s %s %s %s' % (name, r, statics, events[:2]))
        seen[name] = r
    # The admitted vector names B/P; sys.argv must name the same ones.
    r, statics, events = run('launch', ['launch', '--launch-native', B2_PATH, HEX('7')], list(L))
    need(r == 'ERR:argv-refused' and statics == [] and events == [], 'argv/orig mismatch %s' % r); seen['args-differ-from-orig'] = r
    r, statics, events = run('stop', vectors['stop'][5:], list(vectors['stop']), kind='status')
    need(r == 'ERR:argv-refused' and events == [], r); seen['stop-through-status-entry'] = r
    return seen


@case('B2-BRIDGE', 'bridge.owner (internal launch descendant): sealed launch window, then the operator launch vector recomputed from received B/P and the SEALED operator Python before any binding read; mutated B/P/interpreter/hash or expired window with recovery=true make zero kernel events')
def b2_bridge():
    real = b2_authority(); raw = b2_binding_raw(); pin = hashlib.sha256(raw).hexdigest()
    def run(sealed, path=B2_PATH, p=pin):
        k = world(); k.mk(B2_PATH, REG, 0o644, data=raw); loads = []
        A = dict(real); A['SEALED'] = sealed
        class HostReached(Exception): pass
        def fake_load(name):
            loads.append(name)
            if name == 'authority': return A
            if name == 'recovery': return recovery_on(k)
            if name == 'host': return {'Host': lambda *a, **kw: (_ for _ in ()).throw(HostReached('host-reached:' + kw.get('purpose', '?')))}
            VIOLATIONS.append(('bridge-load', name)); raise RuntimeError('unexpected load ' + name)
        b = bridge_scope(k); b['load'] = fake_load
        return code_of(lambda: b['owner'](path, p)), loads, list(k.events)
    good, _ = b2_catalogue(real, pin, window=B2_REAL)
    r, loads, events = run(good)
    need(r == 'ERR:host-reached:launch' and loads == ['authority', 'recovery', 'host'] and events[:1] == [('open', '/')], 'positive %s %s %s' % (r, loads, events[:2]))
    seen = {'positive': {'result': r, 'loads': loads}}
    cases = {'binding-sha-other': (good, B2_PATH, HEX('7')), 'binding-path-other': (good, '/home/horde/work/other.json', pin),
             'binding-path-alias': (good, '/home/horde//work/binding.json', pin), 'binding-path-object': (good, Path(B2_PATH), pin),
             'sealed-interpreter-other': (b2_catalogue(real, pin, window=B2_REAL, edit=lambda v: v.__setitem__('operator_python', '/usr/bin/python3.12'))[0], B2_PATH, pin),
             'launch-hash-is-stop': (b2_catalogue(real, pin, window=B2_REAL, edit=lambda v: v['argv_sha256'].__setitem__('launch', v['argv_sha256']['stop']))[0], B2_PATH, pin),
             'expired-recovery-true': (b2_catalogue(real, pin, recovery=True, window=('2020-01-01T00:00:00Z', '2021-01-01T00:00:00Z'))[0], B2_PATH, pin),
             'shipped-catalogue': (real['SEALED'], B2_PATH, pin)}
    for name, (sealed, path, p) in cases.items():
        r, loads, events = run(sealed, path, p)
        want = {'expired-recovery-true': 'ERR:authority-unestablished:admission-window', 'shipped-catalogue': 'ERR:authority-unestablished:semantics'}.get(name, 'ERR:authority-unestablished:admission-argv')
        need(r == want and loads == ['authority'] and events == [], '%s %s %s %s' % (name, r, loads, events[:2]))
        seen[name] = r
    return seen


@case('B2-RECOVERY', 'sealed recovery_after_window_end: false closes all verbs after end; true admits only status/stop and only at/after start; launch/prepare/internal never widened; Host forwards the verb; recorded-only stop repeats without new effects; wrong binding / no owned record refuse')
def b2_recovery():
    A = b2_authority(); raw = b2_binding_raw(); pin = hashlib.sha256(raw).hexdigest()
    matrix = {}
    for rec in (False, True):
        sealed, _ = b2_catalogue(A, pin, recovery=rec)
        for when, t in B2_T.items():
            for verb in A['OPERATOR_VERBS']:
                got = code_of(lambda: A['gate'](sealed, t, purpose=verb))
                inside = B2_T['start'] <= t < B2_T['end']
                ok = inside or (rec and verb in ('status', 'stop') and t >= B2_T['start'])
                need(got == ('ACCEPT' if ok else 'ERR:authority-unestablished:admission-window'), '%s %s %s %s' % (rec, when, verb, got))
                matrix['%s/%s/%s' % (rec, when, verb)] = got
    for name, edit in (('missing', lambda v: v.pop('recovery_after_window_end')), ('int-1', lambda v: v.__setitem__('recovery_after_window_end', 1)),
                       ('string-true', lambda v: v.__setitem__('recovery_after_window_end', 'true')), ('none', lambda v: v.__setitem__('recovery_after_window_end', None))):
        sealed, _ = b2_catalogue(A, pin, edit=edit)
        got = code_of(lambda: A['gate'](sealed, B2_T['after'], purpose='stop'))
        need(got == 'ERR:authority-unestablished:admission', name + ' ' + got); matrix['malformed:' + name] = got
    need(code_of(lambda: A['gate'](b2_catalogue(A, pin, recovery=True)[0], B2_T['in'], purpose='restart')) == 'ERR:authority-unestablished:purpose')
    need(code_of(lambda: A['gate'](b2_catalogue(A, pin, recovery=True)[0], B2_T['in'])).startswith('ERR:'), 'purpose has a default')
    need(A['window_open'](b2_catalogue(A, pin, recovery=True)[0], B2_T['after']) is False, 'launch window widened')
    # Host forwards the caller's verb; no launch-only default and no default at all.
    H = load(ROOT / 'host.py', 'b2_host')
    late, _ = b2_catalogue(A, pin, recovery=True, window=('2020-01-01T00:00:00Z', '2021-01-01T00:00:00Z'))
    unaccepted = json.loads(b2_binding_raw(accepted=False))
    host = {p: code_of(lambda: H['Host'](unaccepted, pin, B2_PATH, late, purpose=p)) for p in A['OPERATOR_VERBS']}
    need(host == {'prepare': 'ERR:authority-unestablished:admission-window', 'launch': 'ERR:authority-unestablished:admission-window',
                  'status': 'ERR:binding-not-accepted', 'stop': 'ERR:binding-not-accepted'}, str(host))
    need(code_of(lambda: H['Host'](unaccepted, pin, B2_PATH, late)).startswith('ERR:') and 'purpose' in code_of(lambda: H['Host'](unaccepted, pin, B2_PATH, late)))
    matrix['host'] = host
    # Through recovery.command after the window end with recovery=true (and false), fake ops/store, real record.
    def setup(record_pin=pin, with_record=True, binding_raw=raw):
        k = world(); k.mk(B2_PATH, REG, 0o644, data=binding_raw); c = recovery_on(k)
        c['static_check'] = lambda: {}
        if with_record:
            store = c['Store'](); c['prepare'](store, record_pin)
            with store.exclusive():
                d = c['bind'](store, record_pin); d['phase'] = 'launch-intent'; c['commit'](store, d)
                d['local'] = dict(LOCAL); d['phase'] = 'local-ready'; c['commit'](store, d)
                d['phase'] = 'running'; c['commit'](store, d)
            store.close()
        return k, c
    def cmd(k, c, verb, sealed, when, ops, vectors, args=None):
        purposes = []
        def factory(binding, p, path, auth, *, purpose):
            purposes.append(purpose); need(auth is sealed and p == pin and path == B2_PATH); return ops
        out = io.StringIO(); old = sys.stdout; sys.stdout = out
        before = len(k.events)
        try:
            code = c['entry'](KIND_OF[verb], args or vectors[verb][5:], {'authority_record': sealed, 'clock': lambda: B2_T[when], 'orig_argv': list(vectors[verb]),
                                                               'ops_factory': factory, 'store_factory': lambda: c['Store']()})
        finally:
            sys.stdout = old
        return code, json.loads(out.getvalue()), purposes, len(k.events) - before
    true_s, true_v = b2_catalogue(A, pin, recovery=True)
    false_s, false_v = b2_catalogue(A, pin, recovery=False)
    k, c = setup()
    ops1 = StopOps('living', 13); code, res, purposes, _ = cmd(k, c, 'stop', true_s, 'after', ops1, true_v)
    need(code == 78 and res['state'] == 'INCOMPLETE' and res['reason'] == 'recorded-effects-only-remote-custody-remains' and purposes == ['stop']
         and terms(ops1.events) == ['ci-stop', 'group-term'] and res['effects'] == {'ci-stop': 'done', 'dev2-term': 'done'}, '%s %s %s' % (res, purposes, ops1.events))
    matrix['stop-after-end-true'] = {'reason': res['reason'], 'terms': terms(ops1.events)}
    ops2 = StopOps('living', 13); code, res2, purposes, _ = cmd(k, c, 'stop', true_s, 'after', ops2, true_v)
    need(res2['reason'] == 'prior-stop-intent-no-retry' and terms(ops2.events) == [] and res2['effects'] == res['effects'], str(res2))
    matrix['repeat-stop-after-end-true'] = {'reason': res2['reason'], 'terms': terms(ops2.events)}
    ops3 = StopOps('living', 13); code, res3, purposes, _ = cmd(k, c, 'status', true_s, 'after', ops3, true_v)
    need(res3['state'] == 'OBSERVED_NOT_CLOSED' and terms(ops3.events) == [] and res3['effects'] == res['effects'] and purposes == ['status'], str(res3))
    matrix['status-after-end-true'] = res3['state']
    record_before = c['Store']().read()
    for verb, sealed, vectors, when in (('stop', false_s, false_v, 'after'), ('status', false_s, false_v, 'after'), ('launch', true_s, true_v, 'after'),
                                        ('prepare', true_s, true_v, 'after'), ('stop', true_s, true_v, 'before')):
        ops = StopOps('living', 13)
        code, r, purposes, new_events = cmd(k, c, verb, sealed, when, ops, vectors)
        need(code == 78 and r['reason'] == 'authority-unestablished' and purposes == [] and ops.events == [] and new_events == 0, '%s %s %s' % (verb, when, r))
        matrix['refused:%s/%s/%s' % (verb, when, sealed is true_s)] = r['reason']
    need(c['Store']().read() == record_before, 'refused calls changed the record')
    # Wrong binding: the catalogue admits a different binding whose file exists, but the owned record is bound to this pin.
    other_raw = b2_binding_raw(native_wrapper_sha256=HEX('3')); other_pin = hashlib.sha256(other_raw).hexdigest()
    k2, c2 = setup(record_pin=pin, binding_raw=other_raw)
    other_s, other_v = b2_catalogue(A, other_pin, recovery=True)
    ops4 = StopOps('living', 13); out = io.StringIO(); old = sys.stdout; sys.stdout = out
    try:
        code = c2['entry']('stop', other_v['stop'][5:], {'authority_record': other_s, 'clock': lambda: B2_T['after'], 'orig_argv': list(other_v['stop']),
                                                        'ops_factory': lambda *a, **kw: ops4, 'store_factory': lambda: c2['Store']()})
    finally:
        sys.stdout = old
    r4 = json.loads(out.getvalue())
    need(code == 78 and r4['state'] == 'REFUSED' and terms(ops4.events) == [], str(r4)); matrix['wrong-record-binding'] = r4['reason']
    # Unadmitted binding pin on the CLI: refused at admission, zero kernel events.
    ops5 = StopOps(); code, r5, purposes, new_events = cmd(k, c, 'stop', true_s, 'after', ops5, true_v, args=['stop', '--stop-recorded-only', B2_PATH, other_pin])
    need(r5['reason'] in ('authority-unestablished', 'binding-record-or-interface-refused') and new_events == 0 and ops5.events == [], str(r5)); matrix['cli-pin-not-admitted'] = r5['reason']
    # No owned record: stop/status after end with recovery=true refuse without effects.
    k3, c3 = setup(with_record=False)
    for verb in ('stop', 'status'):
        ops6 = StopOps('living', 13); code, r6, purposes, _ = cmd(k3, c3, verb, true_s, 'after', ops6, true_v)
        need(code == 78 and r6['state'] == 'REFUSED' and terms(ops6.events) == [], str(r6)); matrix['no-owned-record:' + verb] = r6['reason']
    return matrix

def main():
    results, failed = [], 0
    for fid, label, fn in CASES:
        before = len(VIOLATIONS)
        try:
            detail = fn(); ok = len(VIOLATIONS) == before
            results.append({'id': fid, 'ok': ok, 'label': label, 'detail': detail if ok else VIOLATIONS[before:]})
        except Exception as error:
            ok = False
            results.append({'id': fid, 'ok': False, 'label': label, 'error': type(error).__name__ + ': ' + str(error)[:300]})
        failed += not ok
    summary = {'kind': 'OWN_CONNECTED_FAKES_NOT_ADMISSION', 'cases': len(results), 'failed': failed,
               'violations': len(VIOLATIONS), 'results': results}
    sys.stdout.write(json.dumps(summary, sort_keys=True, indent=1, default=str) + '\n')
    return 1 if failed or VIOLATIONS else 0


if __name__ == '__main__':
    raise SystemExit(main())
