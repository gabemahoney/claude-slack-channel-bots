#!/usr/bin/python3
"""R59 connected collector controls (stdout only); all runtime I/O is private memory."""
import ast
import builtins
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
from types import SimpleNamespace as NS

HERE = Path(__file__).absolute().parent
OLD = HERE.parent / 'M-native-a53d8130-v2'
# These are code reads only. No old control program, capture CLI or Source import.
SEALED = {n: (OLD / n).read_bytes() for n in ('capture-bindings.py', 'run-native.py')}
MEMBERS = ('collector.py', 'check-collector.py', 'CONTRACT.md', 'lane-plan.json',
           'source-pins.json', 'qualification-records.py', 'sysadmin-facts.md', 'USER-ASK.md')
POLICY = 'trusted-admin-configured-v1'
V3 = HERE.parent / 'M-recovery-facts-a53d8130-v3' / 'capture-facts.py'
V3_SHA256 = '71a11f8e79d0ce1ca4f9ee24e7c96c549166387c344b8d2a0e92417dfbc01126'
PACKET = {n: (HERE / n).read_bytes() for n in MEMBERS}
BOOT = '/proc/sys/kernel/random/boot_id'
BOOT_BYTES = b'00000000-0000-4000-8000-000000000001\n'
SOURCE = '/source-fixture'
TOOL = '/tools/python'
OLD_ATTESTATION = '--attest-admin-domain-v1=' + 'a' * 64


class Stream(io.StringIO):
    def __init__(self, fault=None):
        super().__init__()
        self.fault = fault
        self.writes = self.flushes = 0

    def write(self, text):
        self.writes += 1
        if self.fault == 'prewrite':
            raise OSError('PRIVATE_FIXTURE')
        if self.fault in ('partial', 'short'):
            super().write(text[:19])
            if self.fault == 'partial':
                raise OSError('PRIVATE_FIXTURE')
            return 19
        return super().write(text)

    def flush(self):
        self.flushes += 1
        if self.fault == 'flush':
            raise OSError('PRIVATE_FIXTURE')
        return super().flush()


class World:
    O_RDONLY, O_DIRECTORY = os.O_RDONLY, os.O_DIRECTORY
    O_NOFOLLOW, O_NONBLOCK = os.O_NOFOLLOW, os.O_NONBLOCK

    def __init__(self, producer):
        self.raw = {'/sealed/' + n: b for n, b in SEALED.items()}
        self.raw['/sealed/source-inputs.json'] = b'inert-map'
        self.raw.update({'/tools/' + r: r.encode() for r in ('python', 'ssh', 'bash', 'bun', 'git', 'tar', 'scp')})
        self.raw[BOOT] = BOOT_BYTES
        self.raw['/etc/nsswitch.conf'] = b'passwd: files\ngroup: files\n'
        self.raw['/etc/passwd'] = b'root:x:0:0::/root:/bin/sh\nhorde:x:1000:1000::/home/horde:/bin/sh\n'
        self.raw['/etc/group'] = b'root:x:0:\nhorde:x:1000:\n'
        self.gid = self.euid = self.egid = 1000
        self.acl = {}
        self.fs = {}
        self.metadata_calls = 0
        self.imports = []
        self.abi = {}
        self.ctypes_import = None

        self.raw.update({'/packet/' + n: b for n, b in PACKET.items()})
        self.raw['/packet/collector.py'] = producer
        self.repin()
        self.handles = {}
        self.next_fd = 0
        self.events = []
        self.close_calls = []
        self.close_fail = set()
        self.close_retains = False
        self.read_fail = set()
        self.missing = set()
        self.alias = {'/tools/python-link': TOOL}
        self.fields = {}
        self.open_race = self.read_race = None
        self.source_fault = None
        self.source_calls = 0
        self.guard_calls = 0
        self.uid = 1000
        self.hostname = 'fixture-host'
        self.account = 'horde'
        world = self

        class MemoryPath(PurePosixPath):
            def resolve(self, strict=False):
                key = str(self)
                world.events.append(('resolve', key))
                if key in world.missing:
                    raise FileNotFoundError('PRIVATE_FIXTURE')
                return MemoryPath(world.alias.get(key, key))

            def read_bytes(self):
                world.events.append(('static', str(self)))
                return world.raw[str(self)]

            def lstat(self):
                assert str(self) == SOURCE
                world.source_calls += 1
                if world.source_fault == 'missing':
                    raise FileNotFoundError('PRIVATE_FIXTURE')
                if world.source_fault == 'runtime':
                    raise RuntimeError('PRIVATE_FIXTURE')
                info = world.info(SOURCE, True)
                if world.source_fault == 'race' and world.source_calls > 1:
                    info.st_ino += 1
                return info

        self.Path = MemoryPath

    def repin(self):
        self.raw['/packet/manifest.json'] = json.dumps(dict(policy=POLICY, members={n: hashlib.sha256(self.raw['/packet/' + n]).hexdigest() for n in MEMBERS})).encode()

    def getuid(self):
        return self.uid

    def getresuid(self):
        return (self.uid, self.euid, getattr(self,'saved_uid',self.uid))

    def getresgid(self):
        return (self.gid, self.egid, getattr(self,'saved_gid',self.gid))

    def geteuid(self):
        return self.euid

    def getgid(self):
        return self.gid

    def getegid(self):
        return self.egid

    def getxattr(self, fd, name):
        assert name == 'system.posix_acl_access'
        path = self.handles[fd][0]
        self.events.append(('acl', path))
        value = self.acl.get(path, 'absent')
        if value == 'absent':
            raise OSError(61, 'PRIVATE_FIXTURE')
        if isinstance(value, BaseException):
            raise value
        return value

    def fake_ctypes(self):
        world = self

        class Buffer:
            def __init__(self, size):
                assert size == 256
                self.magic = None

        class CLong:
            @staticmethod
            def from_buffer(buffer):
                return NS(value=buffer.magic)

        class Function:
            def __call__(self, fd, buffer):
                assert self.argtypes == ('c_int', 'c_void_p') and self.restype == 'c_int'
                path = world.handles[fd][0]
                world.events.append(('filesystem', path))
                value = world.fs.get(path, 0xef53)
                if isinstance(value, BaseException):
                    return -1
                buffer.magic = value
                return 0

        def CDLL(name, use_errno=False):
            assert name is None and use_errno is True
            return NS(fstatfs=Function())

        return NS(c_void_p='c_void_p', c_long=CLong, c_int='c_int', CDLL=CDLL,
                  create_string_buffer=Buffer, sizeof=lambda kind: world.abi.get(getattr(kind, '__name__', kind), 8))

    def guarded_import(self, name, *args, **kwargs):
        self.imports.append(name)
        if name == 'ctypes' and self.ctypes_import is None:
            return self.fake_ctypes()
        raise ImportError('PRIVATE_FIXTURE')

    def info(self, path, directory=False):
        info = NS(st_dev=1, st_ino=8, st_uid=0 if path in ('/', '/etc') or path.startswith('/etc/') else 1000, st_gid=0 if path in ('/', '/etc') or path.startswith('/etc/') else 1000, st_nlink=1,
                  st_mode=(0o42775 if path == SOURCE else 0o40755) if directory else 0o100644 if path.startswith('/etc/') else 0o100755,
                  st_size=len(self.raw.get(path, b'')), st_mtime_ns=1, st_ctime_ns=1)
        for key, value in self.fields.get(path, {}).items():
            setattr(info, key, value)
        return info

    def open(self, name, flags, dir_fd=None):
        assert flags & self.O_NOFOLLOW
        path = str(name) if dir_fd is None else self.handles[dir_fd][0].rstrip('/') + '/' + str(name)
        directory = bool(flags & self.O_DIRECTORY)
        self.events.append(('open', path))
        if path in self.missing or not directory and path not in self.raw:
            raise FileNotFoundError('PRIVATE_FIXTURE')
        self.next_fd += 1
        self.handles[self.next_fd] = [path, directory, 0]
        return self.next_fd

    def close(self, fd):
        assert fd not in self.close_calls, 'uncertain close retried'
        self.close_calls.append(fd)
        path = self.handles[fd][0]
        if path in self.close_fail and self.close_retains:
            raise OSError('PRIVATE_FIXTURE')
        del self.handles[fd]
        if path in self.close_fail:
            raise OSError('PRIVATE_FIXTURE')

    def fstat(self, fd):
        path, directory, position = self.handles[fd]
        info = self.info(path, directory)
        if path == self.open_race:
            info.st_ino += 1
        if path == self.read_race and position:
            info.st_ctime_ns += 1
        return info

    def stat(self, name, *, dir_fd, follow_symlinks):
        assert follow_symlinks is False
        path = self.handles[dir_fd][0].rstrip('/') + '/' + name
        if path in self.missing:
            raise FileNotFoundError('PRIVATE_FIXTURE')
        return self.info(path, path not in self.raw)

    def read(self, fd, size):
        path, _, position = self.handles[fd]
        if path in self.read_fail:
            raise OSError('PRIVATE_FIXTURE')
        chunk = self.raw[path][position:position + size]
        self.handles[fd][2] += len(chunk)
        return chunk


def setup(producer):
    # Functions bind builtins when created, so the import dispatch is installed
    # before module execution. Top-level stdlib imports and the sealed guard
    # declarations (other globals) pass through; every later import made by a
    # collector function (ctypes) is served by the fake world only.
    route = {'world': None}
    def dispatch(name, globals=None, *args, **kwargs):
        if route['world'] is None or globals is not g:
            return builtins.__import__(name, globals, *args, **kwargs)
        return route['world'].guarded_import(name)
    fake_builtins = dict(builtins.__dict__, __import__=dispatch)
    g = dict(__name__='fresh_inert_control_target', __file__='/packet/collector.py',
             __builtins__=fake_builtins)
    exec(compile(producer, g['__file__'], 'exec'), g)
    for name, raw in SEALED.items():
        assert hashlib.sha256(raw).hexdigest() == g['PINS'][name]
    w = World(producer)
    route['world'] = w
    pins = dict(g['PINS'])
    pins['source-inputs.json'] = hashlib.sha256(w.raw['/sealed/source-inputs.json']).hexdigest()
    # Producer functions use actual stdlib pure hash/stat/AST/JSON operations.
    # Every filesystem, account, tool, boot, host and stream edge is fake.
    g.update(HERE=w.Path('/packet'), OLD=w.Path('/sealed'), Path=w.Path,
             BOOT=w.Path(BOOT), os=w, PINS=pins,
             sys=NS(executable='/tools/python-link', stdout=Stream(), stderr=Stream(), platform='linux'),
             pwd=NS(getpwuid=lambda uid: NS(pw_name=w.account)),
             socket=NS(gethostname=lambda: w.hostname),
             shutil=NS(which=lambda role: '/tools/' + role))
    declarations = g['guard_declarations']

    def load(raw):
        w.guard_calls += 1
        guard = declarations(raw)  # Actual sealed guard declarations; main is inert.
        guard.os, guard.Path, guard.SOURCE = w, w.Path, w.Path(SOURCE)
        guard.shutil = g['shutil']
        return guard

    g['guard_declarations'] = load
    return g, w


def field(path, **values):
    return lambda g, w: w.fields.update({path: values})


def pair(*changes):
    def apply(g, w):
        for change in changes:
            change(g, w)
    return apply


def after_capture(change):
    def install(g, w):
        original = g['load_old']
        def load():
            capture = original()
            def execute():
                result = capture()
                change(g, w, result)
                return result
            return execute
        g['load_old'] = load
    return install


def suite(producer=None, *, expect_fixed=True):
    producer = PACKET['collector.py'] if producer is None else producer
    rows = []

    def case(name, change=lambda g, w: None, expected=None, *, argv=None,
             transport=None, uncertainty=False, remaining=0, diagnostic=True, imports=None):
        g, w = setup(producer)
        change(g, w)
        escaped = None
        try:
            exit_code = g['main'](['--capture'] if argv is None else argv)
        except Exception as error:
            exit_code, escaped = None, type(error).__name__
        out, err = g['sys'].stdout, g['sys'].stderr
        stdout, stderr = out.getvalue(), err.getvalue()
        result = {}
        try:
            frame = json.loads(stderr) if stderr else None
        except ValueError:
            frame = None
        actual = None if frame is None else (frame.get('stage'), frame.get('role'), frame.get('predicate'))
        ok = escaped is None and len(w.handles) == remaining
        if expected is None:
            ok &= exit_code == 0 and stderr == '' and out.flushes == 1
            try:
                result = json.loads(stdout)
                ok &= result['accepted'] is None and result['native_admission'] is None
                if argv is None:
                    ok &= result['kind'] == 'DATA_ONLY_NOT_ADMISSION' and result['status'] == 'UNACCEPTED'
                    ok &= w.source_calls == 2 and w.guard_calls == 1
                    ok &= result['old_capture']['kind'] == 'DATA_ONLY_NOT_ACCEPTANCE'
                else:
                    ok &= result['kind'] == 'STATIC_CHECK_ONLY' and w.guard_calls == 0
                    ok &= all(event[0] == 'static' for event in w.events)
            except (ValueError, KeyError):
                ok = False
        else:
            ok &= exit_code == 2 and (transport is not None or stdout == '')
            if diagnostic:
                ok &= actual == expected and err.writes == 1 and err.flushes == 1
                ok &= frame is not None and frame.get('stdout') == ('MAY_BE_PARTIAL' if transport else 'NOT_ATTEMPTED')
                if frame:
                    ok &= frame.get('accepted') is None and frame.get('native_admission') is None
            if transport:
                ok &= out.writes == 1 and out.flushes == (1 if transport == 'flush' else 0)
                ok &= len(stdout) == (0 if transport == 'prewrite' else 19 if transport in ('partial', 'short') else len(stdout))
                if transport == 'flush':
                    ok &= bool(stdout) and json.loads(stdout)['accepted'] is None
            if uncertainty:
                ok &= err.writes == 1
                ok &= err.flushes == (1 if err.fault == 'flush' else 0)
            if expected[0] == 'pins':
                ok &= w.guard_calls == 0
        if expected is None and argv is None:
            ok &= set(result) == {'kind','accepted','native_admission','status','dev2','tools','old_capture'}
            ok &= all(sum(event == ('open','/etc/'+name) for event in w.events) == 2
                      for name in ('nsswitch.conf','passwd','group'))
        if imports is not None:
            ok &= sorted(set(w.imports)) == imports
        if name.startswith('refused-argv-'):
            ok &= not w.events  # Refusal precedes even static checks and account reads.
        ok &= len(stderr.encode()) < 1024 and len(stdout.encode()) <= 32768
        ok &= set(w.imports) <= {'ctypes'}
        ok &= all(word not in stderr for word in ('PRIVATE_FIXTURE', 'Traceback', '/tools/', '/source-fixture', '/proc/'))
        rows.append(dict(name=name, pass_expected=bool(ok), exit=exit_code, diagnosis=actual,
                         stdout_bytes=len(stdout.encode()), stderr_bytes=len(stderr.encode()),
                         stdout_flushes=out.flushes, stderr_flushes=err.flushes,
                         escaped=escaped, descriptors_remaining=len(w.handles)))
        if expect_fixed:
            assert ok, rows[-1]

    pg = ('private_group','public_accounts','PRIVATE_GROUP_UNESTABLISHED')
    def db(name, raw):
        return lambda g,w:w.raw.update({'/etc/'+name:raw})
    def append_db(name, raw):
        return lambda g,w:w.raw.update({'/etc/'+name:w.raw['/etc/'+name]+raw})
    def throws(*args, **kwargs):
        raise OSError('PRIVATE_FIXTURE')
    for label, args in (
        ('old-attest-valid-shape', ['--capture', OLD_ATTESTATION]),
        ('old-attest-bare', ['--capture', '--attest-admin-domain-v1']),
        ('old-attest-empty', ['--capture', '--attest-admin-domain-v1=']),
        ('old-attest-reversed', [OLD_ATTESTATION, '--capture']),
        ('old-attest-split', ['--capture', '--attest-admin-domain-v1', 'a' * 64]),
        ('old-attest-alone', [OLD_ATTESTATION]),
        ('old-attest-check', ['--check', OLD_ATTESTATION]),
        ('capture-extra', ['--capture', '--extra']),
        ('capture-duplicate', ['--capture', '--capture']),
        ('check-then-capture', ['--check', '--capture']),
        ('capture-then-check', ['--capture', '--check']),
        ('capture-equals', ['--capture=1']),
        ('capture-uppercase', ['--CAPTURE']),
        ('capture-space', [' --capture']),
        ('capture-newline', ['--capture\n']),
        ('capture-nul', ['--capture\x00']),
        ('capture-bare-word', ['capture']),
        ('empty-string', ['']),
        ('check-extra', ['--check', 'extra'])):
        case('refused-argv-' + label, expected=('dispatch','packet','ARGV'), argv=args)
    case('refused-argv-tuple-not-list', expected=('dispatch','packet','ARGV'), argv=('--capture',))
    case('plain-capture-private-group-no-owner-certificate',field('/tools',st_mode=0o42775),imports=['ctypes'])
    case('plain-capture-no-groupwrite-no-ctypes',imports=[])
    case('ctypes-abi-32bit-refused',pair(field('/tools',st_mode=0o42775),lambda g,w:w.abi.update({'CLong':4})),('tool','python','PARENT_FILESYSTEM'))
    case('ctypes-import-refused',pair(field('/tools',st_mode=0o42775),lambda g,w:setattr(w,'ctypes_import','refuse')),('tool','python','UNEXPECTED'))
    for password in ('x', '!', '*'):
        case('public-group-locked-' + password, pair(
            field('/tools',st_mode=0o42775),
            db('group', ('root:x:0:\nhorde:' + password + ':1000:\n').encode())))
    for label, password in (('empty',''), ('hash','$6$fixture$hash'), ('unknown','?'),
                            ('double-lock','!!'), ('lock-prefix','!hash'), ('uppercase','X')):
        case('public-group-password-refuses-' + label, pair(
            field('/tools',st_mode=0o42775),
            db('group', ('root:x:0:\nhorde:' + password + ':1000:\n').encode())), pg)
    case('private-caller-group-2775-pass',field('/tools',st_mode=0o42775))
    case('private-caller-group-0775-pass',field('/tools',st_mode=0o40775))
    case('setgid-only-pass',field('/tools',st_mode=0o42755))
    case('0755-pass')
    case('gid-not-uid-pass',pair(
        lambda g,w:(setattr(w,'gid',2000),setattr(w,'egid',2000)),
        db('passwd',b'root:x:0:0::/:/sh\nhorde:x:1000:2000::/:/sh\n'),
        db('group',b'root:x:0:\nhorde:x:2000:\n'),
        field('/tools',st_mode=0o42775,st_gid=2000)))
    case('explicit-self-only-pass',db('group',b'root:x:0:\nhorde:x:1000:horde\n'))
    case('explicit-initgroups-files-pass',append_db('nsswitch.conf',b'initgroups: files\n'))
    for path, stage, role in (('/tools','tool','python'),('/sealed','pins','capture_code'),
                              ('/proc','boot','boot')):
        case('all-input-private-group-pass-'+path,field(path,st_mode=0o42775))
        for label,values,predicate in (
            ('otherwrite',dict(st_mode=0o40757),'PARENT_MODE'),
            ('group-other',dict(st_mode=0o42777),'PARENT_MODE'),
            ('root-groupwrite',dict(st_uid=0,st_mode=0o42775),'PRIVATE_GROUP_UNESTABLISHED'),
            ('wrong-owner',dict(st_uid=44,st_mode=0o42775),'PARENT_OWNER'),
            ('wrong-gid',dict(st_gid=999,st_mode=0o42775),'PRIVATE_GROUP_UNESTABLISHED')):
            case(label+path,field(path,**values),(stage,role,predicate))
    case('worldwrite-root-refused',field('/',st_mode=0o40777),('private_group','public_accounts','PARENT_MODE'))
    case('bootstrap-cannot-use-private-group',field('/etc',st_uid=1000,st_mode=0o42775),('private_group','public_accounts','PARENT_OWNER'))
    for path in ('/', '/etc'):
        case('bootstrap-root-0020-'+path,field(path,st_mode=0o42775),('private_group','public_accounts','PARENT_MODE'))
    for label,values,predicate in (
        ('owner',dict(st_uid=1000),'OWNER'),('mode',dict(st_mode=0o100664),'MODE'),
        ('nonpublic',dict(st_mode=0o100640),'MODE'),('links',dict(st_nlink=2),'LINKS'),
        ('oversize',dict(st_size=1048577),'SIZE')):
        case('bootstrap-leaf-'+label,field('/etc/passwd',**values),('private_group','public_accounts',predicate))
    for label,change in (
        ('other-primary',append_db('passwd',b'other:x:1001:1000::/:/sh\n')),
        ('explicit-other',pair(append_db('passwd',b'other:x:1001:1001::/:/sh\n'),db('group',b'root:x:0:\nhorde:x:1000:other\n'))),
        ('unknown-member',db('group',b'root:x:0:\nhorde:x:1000:unknown\n')),
        ('duplicate-gid',append_db('group',b'other:x:1000:\n')),
        ('duplicate-uid',append_db('passwd',b'other:x:1000:1001::/:/sh\n')),
        ('duplicate-user-name',append_db('passwd',b'horde:x:1001:1001::/:/sh\n')),
        ('duplicate-group-name',append_db('group',b'horde:x:1001:\n')),
        ('duplicate-member',db('group',b'root:x:0:\nhorde:x:1000:horde,horde\n')),
        ('wrong-group-name',db('group',b'root:x:0:\nother:x:1000:\n')),
        ('malformed-account',append_db('passwd',b'bad\n')),
        ('malformed-group',append_db('group',b'bad\n')),
        ('nonascii-account',append_db('passwd',b'\xff\n')),
        ('empty-nss',db('nsswitch.conf',b'')),
        ('nss-systemd',db('nsswitch.conf',b'passwd: files systemd\ngroup: files\n')),
        ('nss-ldap',db('nsswitch.conf',b'passwd: ldap\ngroup: files\n')),
        ('nss-compat',db('nsswitch.conf',b'passwd: compat\ngroup: files\n')),
        ('nss-partial',db('nsswitch.conf',b'passwd: files\n')),
        ('nss-action',db('nsswitch.conf',b'passwd: files [SUCCESS=return]\ngroup: files\n')),
        ('nss-duplicate',append_db('nsswitch.conf',b'group: files\n')),
        ('initgroups-remote',append_db('nsswitch.conf',b'initgroups: ldap\n')),
        ('wrong-effective-uid',lambda g,w:setattr(w,'euid',1001)),
        ('wrong-effective-gid',lambda g,w:setattr(w,'egid',1001)),
        ('wrong-saved-uid',lambda g,w:setattr(w,'saved_uid',0)),
        ('wrong-saved-gid',lambda g,w:setattr(w,'saved_gid',0)),
        ('wrong-primary-gid',lambda g,w:(setattr(w,'gid',2000),setattr(w,'egid',2000))),
        ('root-caller',lambda g,w:(setattr(w,'uid',0),setattr(w,'euid',0))),
        ('unsupported-platform',lambda g,w:setattr(g['sys'],'platform','unknown'))):
        case('proof-'+label,change,pg)
    for value,label in ((b'grant-named-write','present-grant'),(b'','empty-value'),
                        (OSError(95,'PRIVATE_FIXTURE'),'unsupported'),
                        (OSError(5,'PRIVATE_FIXTURE'),'io-error')):
        case('ACL-'+label,pair(field('/tools',st_mode=0o42775),
             lambda g,w,v=value:w.acl.update({'/tools':v})),('tool','python','PARENT_ACL'))
    case('ACL-unknown',pair(field('/tools',st_mode=0o42775),
         lambda g,w:w.acl.update({'/tools':RuntimeError('PRIVATE_FIXTURE')})),('tool','python','UNEXPECTED'))
    for value,label in ((0x794c7630,'overlay'),(0,'unknown'),(OSError('PRIVATE_FIXTURE'),'error')):
        case('filesystem-'+label,pair(field('/tools',st_mode=0o42775),
             lambda g,w,v=value:w.fs.update({'/tools':v})),('tool','python','PARENT_FILESYSTEM'))
    for name,change in (
        ('database-bytes',lambda g,w,v:w.raw.update({'/etc/group':w.raw['/etc/group']+b'new:x:1002:\n'})),
        ('database-gid',lambda g,w,v:w.fields.update({'/etc/group':dict(st_gid=10)})),
        ('database-inode',lambda g,w,v:w.fields.update({'/etc/group':dict(st_ino=99)})),
        ('caller-gid',lambda g,w,v:setattr(w,'egid',1001)),
        ('caller-uid',lambda g,w,v:setattr(w,'euid',1001))):
        case('stale-'+name,after_capture(change),('recheck','public_accounts','PRIVATE_GROUP_STALE'))
    def mutate_parent(key,value,*,named=False):
        def install(g,w):
            original=w.read
            def read(fd,size):
                result=original(fd,size)
                if w.handles[fd][0]==TOOL:
                    w.fields.setdefault('/tools',{})[key]=value
                return result
            w.read=read
            if named:
                original_stat=w.stat
                def stat(name,**kwargs):
                    result=original_stat(name,**kwargs)
                    if name=='tools' and any(h[0]==TOOL and h[2] for h in w.handles.values()):
                        result.st_ino+=1
                    return result
                w.stat=stat
        return install
    for key,value in (('st_gid',1001),('st_mode',0o40777),('st_uid',44),('st_ino',88),
                      ('st_nlink',2),('st_size',9),('st_mtime_ns',2),('st_ctime_ns',2)):
        case('parent-read-race-'+key,mutate_parent(key,value),('tool','python','PARENT_IDENTITY'))
    case('parent-named-entry-race',mutate_parent('st_gid',1000,named=True),('tool','python','PARENT_IDENTITY'))
    case('strict-leaf-under-private-parent',pair(field('/tools',st_mode=0o42775),field(TOOL,st_mode=0o100775)),('tool','python','MODE'))
    case('no-proof-fallback',pair(field('/tools',st_mode=0o42775),lambda g,w:g.update(establish_private_group=lambda:None)),('host','host','UNEXPECTED'))
    def acl_race(g,w):
        original=w.read
        def read(fd,size):
            value=original(fd,size)
            if w.handles[fd][0]==TOOL:
                w.acl['/tools']=b'new-named-writer'
            return value
        w.read=read
    case('ACL-changes-after-open',pair(field('/tools',st_mode=0o42775),acl_race),('tool','python','PARENT_ACL'))
    def ancestor_open_race(g,w):
        original=w.fstat
        def fstat(fd):
            value=original(fd)
            if w.handles[fd][0]=='/tools':
                value.st_gid+=1
            return value
        w.fstat=fstat
    case('ancestor-open-gid-race',ancestor_open_race,('tool','python','PARENT_IDENTITY'))
    def proof_cleanup_failure(g,w):
        w.read_fail.add('/etc/passwd')
        original=w.read
        def read(fd,size):
            if w.handles[fd][0]=='/etc/passwd':
                w.close_fail.update(('/etc/passwd','/etc','/'))
            return original(fd,size)
        w.read=read
    case('bootstrap-READ-preserved-through-all-cleanup',proof_cleanup_failure,('private_group','public_accounts','READ'))
    for value in (0x58465342,0x01021994):
        case('known-filesystem-'+str(value),pair(field('/tools',st_mode=0o42775),lambda g,w,v=value:w.fs.update({'/tools':v})))
    case('complete-emission-explicit-flush-Source2775')
    case('default-static-only', argv=[])
    case('check-static-only', argv=['--check'])
    for option in ('--diagnose', '--fake'):
        case('reject-' + option, expected=('dispatch', 'packet', 'ARGV'), argv=[option])
    case('manifest-shape', lambda g,w: w.raw.update({'/packet/manifest.json': b'{}'}), ('static','packet','MANIFEST'))
    def manifest(policy=POLICY, extra=None, drop=None, flat=False):
        def apply(g,w):
            members={n: hashlib.sha256(w.raw['/packet/' + n]).hexdigest() for n in MEMBERS if n != drop}
            if extra: members[extra]='0'*64
            w.raw['/packet/manifest.json']=json.dumps(members if flat else dict(policy=policy, members=members)).encode()
        return apply
    case('manifest-old-policy', manifest(policy='ADMIN-DOMAIN-v1'), ('static','packet','MANIFEST'))
    case('manifest-flat-v3-shape', manifest(flat=True), ('static','packet','MANIFEST'))
    case('manifest-extra-member', manifest(extra='INVARIANT.md'), ('static','packet','MANIFEST'))
    case('manifest-missing-member', manifest(drop='USER-ASK.md'), ('static','packet','MANIFEST'))
    case('static-member-hash', lambda g,w: w.raw.update({'/packet/USER-ASK.md': b'changed'}), ('static','packet','HASH'))
    case('refused-argv-old-flag-before-static', lambda g,w: w.raw.update({'/packet/manifest.json': b'{}'}), ('dispatch','packet','ARGV'), argv=['--capture', OLD_ATTESTATION])
    case('static-hash', lambda g,w: w.raw.update({'/packet/collector.py': b'inert-change'}), ('static','packet','HASH'))
    def bad_ast(g,w):
        w.raw['/packet/collector.py'] = b'def invalid(\n'
        w.repin()
    case('static-AST', bad_ast, ('static','packet','AST'))
    for name,role in (('capture-bindings.py','capture_code'),('run-native.py','guard_code'),('source-inputs.json','source_map')):
        case('closed-pin-' + role, lambda g,w,n=name: w.raw.update({'/sealed/'+n: b'changed'}), ('pins',role,'HASH'))
    case('missing-before-declarations', lambda g,w: w.missing.add('/sealed/capture-bindings.py'), ('pins','capture_code','PHYSICAL'))
    case('nonphysical-before-declarations', lambda g,w: w.alias.update({'/sealed/capture-bindings.py':'/elsewhere'}), ('pins','capture_code','PHYSICAL'))
    def fail(*args, **kwargs):
        raise RuntimeError('PRIVATE_FIXTURE')
    def os_fail(*args, **kwargs):
        raise OSError('PRIVATE_FIXTURE')
    case('unknown-declarations-runtime', lambda g,w: g.update(guard_declarations=fail), ('loader','guard_code','UNEXPECTED'))
    case('unknown-declarations-oserror', lambda g,w: g.update(guard_declarations=os_fail), ('loader','guard_code','UNEXPECTED'))
    case('account-not-required-host', lambda g,w: setattr(w,'account','other'))
    case('hostname', lambda g,w: setattr(w,'hostname','bad\n'), ('host','host','HOSTNAME'))
    case('unknown-host-runtime', lambda g,w: g.update(socket=NS(gethostname=fail)), ('host','host','UNEXPECTED'))
    case('missing-boot', lambda g,w: w.missing.add(BOOT), ('boot','boot','PHYSICAL'))
    case('boot-text', lambda g,w: w.raw.update({BOOT:b'\xff'}), ('boot','boot','BOOT_TEXT'))
    case('boot-uuid', lambda g,w: w.raw.update({BOOT:b'invalid'}), ('boot','boot','BOOT_UUID'))
    case('boot-bound', field(BOOT,st_size=129), ('boot','boot','SIZE'))
    case('python-missing', lambda g,w: w.missing.add(TOOL), ('tool','python','PHYSICAL'))
    case('python-relative', lambda g,w: setattr(g['sys'],'executable','relative'), ('tool','python','PATH'))
    case('ssh-lookup', lambda g,w: g.update(shutil=NS(which=lambda role:None)), ('tool','ssh','PATH'))
    for name,values,predicate in (
        ('owner',dict(st_uid=44),'OWNER'), ('mode',dict(st_mode=0o100775),'MODE'),
        ('setuid',dict(st_mode=0o104755),'MODE'), ('zero-links',dict(st_nlink=0),'LINKS'),
        ('symlink',dict(st_mode=0o120777),'REGULAR'), ('fifo',dict(st_mode=0o010600),'REGULAR'),
        ('executable',dict(st_mode=0o100644),'EXECUTABLE'), ('bound',dict(st_size=134217729),'SIZE'),
        ('length',dict(st_size=1),'LENGTH')):
        case('python-'+name, field(TOOL,**values), ('tool','python',predicate))
    for name,values,predicate in (
        ('mode2777',dict(st_mode=0o42777),'PARENT_MODE'),
        ('owner',dict(st_uid=44),'PARENT_OWNER'), ('type',dict(st_mode=0o100755),'PARENT_DIRECTORY')):
        case('tool-parent-'+name,field('/tools',**values),('tool','python',predicate))
    case('open-identity',lambda g,w:setattr(w,'open_race',TOOL),('tool','python','OPEN_IDENTITY'))
    case('read-identity',lambda g,w:setattr(w,'read_race',TOOL),('tool','python','READ_IDENTITY'))
    read = lambda g,w:w.read_fail.add(TOOL)
    close_file = lambda g,w:w.close_fail.add(TOOL)
    close_dir = lambda g,w:w.close_fail.add('/tools')
    case('read-first',read,('tool','python','READ'))
    case('READ-plus-file-and-dir-close',pair(read,close_file,close_dir),('tool','python','READ'))
    case('READ-plus-file-close',pair(read,close_file),('tool','python','READ'))
    case('READ-plus-dir-close',pair(read,close_dir),('tool','python','READ'))
    def unknown_read(g,w):
        original=w.read
        def read(fd,size):
            if w.handles[fd][0]==TOOL:
                return fail()
            return original(fd,size)
        w.read=read
    case('unknown-READ-plus-cleanup-failures',pair(unknown_read,close_file,close_dir),('tool','python','UNEXPECTED'))
    case('PARENT_MODE-plus-dir-close',pair(field('/tools',st_mode=0o42777),close_dir),('tool','python','PARENT_MODE'))
    case('OWNER-plus-dir-close',pair(field(TOOL,st_uid=44),close_dir),('tool','python','OWNER'))
    case('file-close-first',close_file,('tool','python','CLOSE'))
    case('file-and-dir-close-first',pair(close_file,close_dir),('tool','python','CLOSE'))
    case('dir-close-first',close_dir,('tool','python','CLOSE'))
    def acquire_then_fail(g,w):
        original = w.fstat
        def fstat(fd):
            if w.handles[fd][0] == '/tools':
                raise OSError('PRIVATE_FIXTURE')
            return original(fd)
        w.fstat = fstat
    case('acquired-child-owned-before-stat-failure',acquire_then_fail,('tool','python','STAT'))
    case('acquired-child-plus-cleanup-failures',pair(acquire_then_fail,close_dir),('tool','python','STAT'))
    case('uncertain-close-never-retried',pair(read,close_file,lambda g,w:setattr(w,'close_retains',True)),('tool','python','READ'),remaining=1)
    case('installed-tool-hardlinks',lambda g,w:w.fields.update({p:dict(st_nlink=2) for p in w.raw if p.startswith('/tools/')}))
    for name,values,predicate in (('owner',dict(st_uid=44),'SOURCE_SAFE'),('world-write',dict(st_mode=0o40777),'SOURCE_SAFE')):
        case('Source-'+name,field(SOURCE,**values),('old_source','source',predicate))
    case('Source-nonphysical',lambda g,w:w.alias.update({SOURCE:'/other'}),('old_source','source','PHYSICAL'))
    case('Source-race',lambda g,w:setattr(w,'source_fault','race'),('old_source','source','SOURCE_STABLE'))
    case('Source-lstat-missing-uncertain',lambda g,w:setattr(w,'source_fault','missing'),('old_source','source','UNEXPECTED'))
    case('Source-runtime-uncertain',lambda g,w:setattr(w,'source_fault','runtime'),('old_source','source','UNEXPECTED'))
    case('old-bun-missing',lambda g,w:g.update(shutil=NS(which=lambda role:None if role=='bun' else '/tools/'+role)),('old_tool','bun','PRESENT'))
    case('old-tool-mode',field('/tools/bun',st_mode=0o100777),('old_tool','bun','MODE'))
    case('map-owner',field('/sealed/source-inputs.json',st_uid=0),('old_map','source_map','OWNER'))
    case('map-single-link',field('/sealed/source-inputs.json',st_nlink=2),('old_map','source_map','LINKS'))
    def map_change(g,w):
        declarations=g['guard_declarations']
        def load(raw):
            guard=declarations(raw)
            w.raw['/sealed/source-inputs.json']=b'changed-after-pins'
            return guard
        g['guard_declarations']=load
    case('map-consumption-repin',map_change,('old_map','source_map','HASH'))
    case('kind-crosscheck',after_capture(lambda g,w,v:v.update(kind='other')),('crosscheck','source_map','OLD_KIND'))
    case('ssh-crosscheck',after_capture(lambda g,w,v:v['bindings']['ssh'].update(sha256='0'*64)),('crosscheck','ssh','SSH_MATCH'))
    case('map-crosscheck',after_capture(lambda g,w,v:v['bindings']['source_map'].update(sha256='0'*64)),('crosscheck','source_map','MAP_MATCH'))
    case('boot-recheck',after_capture(lambda g,w,v:w.raw.update({BOOT:BOOT_BYTES.replace(b'001',b'002')})),('recheck','boot','BOOT_STABLE'))
    case('host-recheck',after_capture(lambda g,w,v:setattr(w,'hostname','different')),('recheck','host','HOST_STABLE'))
    case('output-bound',lambda g,w:g.update(MAX_OUTPUT=200),('output','packet','OUTPUT_BOUND'))
    def bad_serialize(g,w):
        actual=g['json']
        def dumps(value,**kwargs):
            if value.get('kind')=='DATA_ONLY_NOT_ADMISSION':
                raise UnicodeError('PRIVATE_FIXTURE')
            return actual.dumps(value,**kwargs)
        g['json']=NS(dumps=dumps,loads=actual.loads,JSONDecodeError=actual.JSONDecodeError)
    case('serialization-distinct',bad_serialize,('output','packet','SERIALIZE'))
    for fault in ('prewrite','partial','short','flush'):
        predicate='FLUSH' if fault=='flush' else 'WRITE'
        case('stdout-'+fault,lambda g,w,f=fault:setattr(g['sys'],'stdout',Stream(f)),('output','packet',predicate),transport=fault)
    for fault in ('prewrite','partial','short','flush'):
        case('refusal-stderr-'+fault,lambda g,w,f=fault:setattr(g['sys'],'stderr',Stream(f)),('dispatch','packet','ARGV'),argv=['invalid'],uncertainty=True,diagnostic=False)
    # Exercise the actual terminal AST after all real interfaces have been faked.
    # No real low-level exit or process is used in these connected entry checks.
    terminal = ast.Module(body=[ast.parse(producer).body[-1]], type_ignores=[])
    for fault, refusal_fault in ((None,None),('short',None),(None,'prewrite'),(None,'flush')):
        g,w = setup(producer)
        g['__name__'] = '__main__'
        g['sys'].argv = ['collector.py', 'invalid'] if refusal_fault else ['collector.py','--capture']
        g['sys'].stdout, g['sys'].stderr = Stream(fault), Stream(refusal_fault)
        exits=[]
        class EntryExit(BaseException):
            pass
        def exit_once(code):
            exits.append(code)
            raise EntryExit()
        w._exit=exit_once
        escaped=None
        try:
            exec(compile(terminal,'fake-terminal','exec'),g)
        except EntryExit:
            pass
        except Exception as error:
            escaped=type(error).__name__
        wanted=2 if fault or refusal_fault else 0
        ok=exits==[wanted] and escaped is None and not w.handles
        row=dict(name='terminal-no-shutdown-retry-'+str(fault or refusal_fault or 'success'),
                 pass_expected=ok,exit=exits[0] if exits else None,escaped=escaped,
                 stdout_flushes=g['sys'].stdout.flushes,stderr_flushes=g['sys'].stderr.flushes)
        rows.append(row)
        if expect_fixed:
            assert ok,row
    return dict(kind='R59_CONNECTED_FAKE_ONLY', cases=rows, passed=sum(r['pass_expected'] for r in rows),
                total=len(rows), actual_capture_or_host_calls=0,
                failures=[r['name'] for r in rows if not r['pass_expected']])


UNCHANGED = ('mark', 'point', 'require', 'attempt', 'close_owned', 'identity',
             'caller_identity', 'filesystem_kind', 'access_acl_absent', 'read_public',
             'public_snapshot', 'recheck_private_group', 'guard_declarations', 'load_old',
             'tool_fact', 'capture', 'refusal')


def sealed_ast():
    """Compare the collector AST with frozen v3 code bytes; code reads only."""
    old_raw = V3.read_bytes()
    assert hashlib.sha256(old_raw).hexdigest() == V3_SHA256
    old = {n.name: ast.dump(n) for n in ast.parse(old_raw).body if isinstance(n, ast.FunctionDef)}
    tree = ast.parse(PACKET['collector.py'])
    new = {n.name: ast.dump(n) for n in tree.body if isinstance(n, ast.FunctionDef)}
    names = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}
    strings = [n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
    assigned = {t.id: n.value for n in tree.body if isinstance(n, ast.Assign)
                for t in n.targets if isinstance(t, ast.Name)}
    checks = dict(
        same_function_names=set(old) == set(new),
        unchanged_functions_identical=all(old[n] == new[n] for n in UNCHANGED),
        changed_functions=sorted(n for n in new if old.get(n) != new[n]),
        no_domain_attested='DOMAIN_ATTESTED' not in names,
        no_attest_strings=not any('attest' in s for s in strings),
        policy_constant=isinstance(assigned.get('POLICY'), ast.Constant) and assigned['POLICY'].value == POLICY,
        members_match=sorted(ast.literal_eval(assigned['MEMBERS'].args[0])) == sorted(MEMBERS),
        no_exec_besides_sealed_loader=sorted({c.func.id for c in ast.walk(tree) if isinstance(c, ast.Call)
            and isinstance(c.func, ast.Name) and c.func.id in ('exec', 'eval', 'compile')}) == ['compile', 'exec'],
        sealed_pins_unchanged=PINS_OK)
    checks['changed_functions_expected'] = checks['changed_functions'] == sorted(
        ('parent_safe', 'parse_private_group', 'establish_private_group', 'check', 'main'))
    return checks


g0 = {'__name__': 'pin_probe', '__file__': '/packet/collector.py'}
exec(compile(PACKET['collector.py'], g0['__file__'], 'exec'), g0)
PINS_OK = all(hashlib.sha256(raw).hexdigest() == g0['PINS'][n] for n, raw in SEALED.items())


if __name__ == '__main__':
    # stdout only: the caller's harness alone decides whether to keep a receipt.
    result = suite()
    structure = sealed_ast()
    bad = [k for k, v in structure.items() if k != 'changed_functions' and v is not True]
    result.update(ast_checks=structure, ast_failures=bad)
    print(json.dumps(result, sort_keys=True))
    raise SystemExit(0 if not result['failures'] and not bad else 1)
