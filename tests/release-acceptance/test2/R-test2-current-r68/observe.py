#!/usr/bin/python3
"""R68 test2 current observation: the existing one-call test2 body plus public Docker metadata.

The remote body is the unchanged M-test2-current-a53d8130-v2 capture.py + remote-observe.py (pinned by
that folder's manifest and run under a non-main name, so its own entry never runs), followed by a fixed
tail that adds only public metadata: /usr/bin/docker identity and SHA256 (read through O_NOFOLLOW), the
dpkg package that lists /usr/bin/docker with its version, and lstat metadata of the socket the kit's
runtime uses (logical /var/run/docker.sock, recorded with its resolved /run path), plus the
remote clock reading taken at the end of this same observation. It runs no docker command, never connects
to the socket or a daemon, uses no root/sudo/systemd bus, reads no environment value or private config.
It reuses the existing route (mi-qualify.py's SSH argv through ad-test-bastion to gmahoney-test2, one
call). Only MI runs ``observe`` after admitting the exact argv; ``check`` is static.
"""
import ast
import datetime
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OLD = os.path.join(os.path.dirname(HERE), 'M-test2-current-a53d8130-v2')
SCHEMA = 'r68-test2-current-v1'
HOST = 'gmahoney-test2'
OBSERVE_ARGV = ['observe', '--mi-observe-once', HOST]
OUT_MAX = 65536
ERR_MAX = 4096
SECONDS = 65
ISO = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z')
HEX64 = re.compile(r'[0-9a-f]{64}')
CLIENT_PATH = '/usr/bin/docker'
# The logical endpoint the sealed kit and the capsule's expected_socket use (authority.py socket_logical).
SOCKET_PATH = '/var/run/docker.sock'
CLIENT_PACKAGES = ('docker-ce-cli', 'docker.io', 'docker-cli', 'moby-cli')

TAIL = r'''
import datetime as _dt
import hashlib as _hl
import json as _js
import os as _os
import stat as _st
import sys as _sy
CLIENT_PATH = '/usr/bin/docker'
SOCKET_PATH = '/var/run/docker.sock'
CLIENT_PACKAGES = ('docker-ce-cli', 'docker.io', 'docker-cli', 'moby-cli')
CLIENT_MAX = 1 << 28
STATUS_MAX = 1 << 26
LIST_MAX = 1 << 20
_scope = {'__name__': 'r68_existing_observer'}
exec(compile(OBSERVE, 'existing-observer', 'exec'), _scope)


def _ident(st):
    return {'uid': st.st_uid, 'gid': st.st_gid, 'mode': format(_st.S_IMODE(st.st_mode), '04o'),
            'dev': st.st_dev, 'ino': st.st_ino}


def _read(path, bound):
    fd = _os.open(path, _os.O_RDONLY | _os.O_NOFOLLOW)
    try:
        st = _os.fstat(fd)
        if not _st.S_ISREG(st.st_mode) or st.st_size > bound:
            raise ValueError('public_file')
        chunks, size = [], 0
        while True:
            chunk = _os.read(fd, 1 << 20)
            if not chunk:
                break
            size += len(chunk)
            if size > bound:
                raise ValueError('public_file')
            chunks.append(chunk)
        after = _os.fstat(fd)
        if (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns) != (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns):
            raise ValueError('public_file_changed')
        return b''.join(chunks), st
    finally:
        _os.close(fd)


def _client():
    raw, st = _read(CLIENT_PATH, CLIENT_MAX)
    return dict({'path': CLIENT_PATH, 'sha256': _hl.sha256(raw).hexdigest(), 'size': len(raw)}, **_ident(st))


def _package():
    raw, _ = _read('/var/lib/dpkg/status', STATUS_MAX)
    owners = []
    for stanza in raw.decode('utf-8').split('\n\n'):
        fields = {}
        for line in stanza.split('\n'):
            if line[:1] not in (' ', '\t', '') and ':' in line:
                key, _, value = line.partition(':')
                fields[key] = value.strip()
        name = fields.get('Package')
        if name not in CLIENT_PACKAGES or fields.get('Status') != 'install ok installed':
            continue
        arch = fields.get('Architecture', '')
        for list_name in (name + '.list', name + ':' + arch + '.list'):
            try:
                listed, _ = _read('/var/lib/dpkg/info/' + list_name, LIST_MAX)
            except FileNotFoundError:
                continue
            if CLIENT_PATH in listed.decode('utf-8').split('\n'):
                owners.append({'package': name, 'version': fields.get('Version', ''), 'architecture': arch,
                               'list': list_name, 'status_sha256': _hl.sha256(raw).hexdigest()})
    if len(owners) != 1 or not owners[0]['version']:
        raise ValueError('package_owner')
    return owners[0]


def _socket():
    st = _os.stat(SOCKET_PATH, follow_symlinks=False)
    if not _st.S_ISSOCK(st.st_mode):
        raise ValueError('socket_kind')
    return dict({'path': SOCKET_PATH, 'resolved': _os.path.realpath(SOCKET_PATH), 'kind': 'socket'}, **_ident(st))


_obs = _scope['collect']()
_scope['validate'](_obs)
_out = {'schema': 'r68-test2-current-v1', 'observation': _obs, 'docker_public': None, 'errors': [], 'observed_utc': None}
if _obs['state'] == 'OBSERVED_DATA_ONLY':
    try:
        _out['docker_public'] = {'client': _client(), 'package': _package(), 'socket': _socket()}
    except (OSError, ValueError, UnicodeError):
        _out['errors'] = ['docker_public_refused']
_out['observed_utc'] = _dt.datetime.now(_dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
print(_js.dumps(_out, sort_keys=True, separators=(',', ':')))
_sy.exit(0 if _obs['state'] == 'OBSERVED_DATA_ONLY' and not _out['errors'] else 78)
'''


def load(path, name):
    scope = {'__name__': name, '__file__': path}
    with open(path, 'rb') as handle:
        exec(compile(handle.read(), path, 'exec'), scope)
    return scope


def existing():
    """The pinned existing observer folder: mi-qualify's own manifest check, its route and its body."""
    qualify = load(os.path.join(OLD, 'mi-qualify.py'), 'r68_mi_qualify')
    contents = qualify['checked_bytes']()
    return qualify, contents


def body(contents):
    observe = contents['capture.py'] + b'\n' + contents['remote-observe.py']
    return b'OBSERVE = ' + repr(observe).encode('ascii') + b'\n' + TAIL.encode('ascii')


def exact(value, keys):
    return type(value) is dict and set(value) == set(keys)


def number(value):
    return type(value) is int and 0 <= value < 2 ** 64


def validate(doc, observer_validate):
    """Whitelist the whole output; the inner observation keeps the existing observer's own validator."""
    def need(ok, what):
        if not ok:
            raise ValueError('shape:' + what)
    need(exact(doc, ('schema', 'observation', 'docker_public', 'errors', 'observed_utc')) and doc['schema'] == SCHEMA, 'top')
    observer_validate(doc['observation'])
    need(type(doc['observed_utc']) is str and ISO.fullmatch(doc['observed_utc']) is not None, 'observed_utc')
    need(doc['errors'] in ([], ['docker_public_refused']), 'errors')
    pub = doc['docker_public']
    if doc['errors'] or doc['observation']['state'] != 'OBSERVED_DATA_ONLY':
        need(pub is None, 'docker_public')
        return doc
    ident = ('uid', 'gid', 'mode', 'dev', 'ino')
    need(exact(pub, ('client', 'package', 'socket')), 'docker_public')
    c, p, s = pub['client'], pub['package'], pub['socket']
    need(exact(c, ('path', 'sha256', 'size') + ident) and c['path'] == CLIENT_PATH and type(c['sha256']) is str
         and HEX64.fullmatch(c['sha256']) is not None and number(c['size']), 'client')
    need(exact(p, ('package', 'version', 'architecture', 'list', 'status_sha256')) and p['package'] in CLIENT_PACKAGES
         and all(type(p[k]) is str and 0 < len(p[k]) <= 256 for k in ('version', 'architecture', 'list'))
         and HEX64.fullmatch(p['status_sha256'] or '') is not None, 'package')
    need(exact(s, ('path', 'resolved', 'kind') + ident) and s['path'] == SOCKET_PATH and s['kind'] == 'socket'
         and type(s['resolved']) is str and s['resolved'].startswith('/') and len(s['resolved']) <= 4095, 'socket')
    for item in (c, s):
        need(all(number(item[k]) for k in ('uid', 'gid', 'dev', 'ino')) and type(item['mode']) is str
             and re.fullmatch(r'[0-7]{4}', item['mode']) is not None, 'identity')
    return doc


def main(argv):
    if argv not in (['check'], OBSERVE_ARGV):
        print(json.dumps({'schema': SCHEMA, 'state': 'REFUSED', 'reason': 'input_refused'}))
        return 64
    try:
        qualify, contents = existing()
        observer = load(os.path.join(OLD, 'remote-observe.py'), 'r68_observer_schema')
        program = body(contents)
        ast.parse(program)
    except (OSError, ValueError, TypeError, KeyError, SyntaxError):
        print(json.dumps({'schema': SCHEMA, 'state': 'REFUSED', 'reason': 'static_check_refused'}))
        return 78
    if argv == ['check']:
        print(json.dumps({'schema': SCHEMA, 'state': 'STATIC_CHECK_OK', 'host_calls': 0, 'body_bytes': len(program)}))
        return 0
    capture = load(os.path.join(OLD, 'capture.py'), 'r68_capture')
    got = capture['bounded_run'](qualify['SSH'], program, SECONDS, OUT_MAX, ERR_MAX)
    if got['failure'] or got['code'] != 0 or got['stderr']:
        print(json.dumps({'schema': SCHEMA, 'state': 'REFUSED',
                          'reason': got['failure'] or qualify['classify_stderr'](got['stderr']) or 'transport_refused',
                          'code': got['code'], 'stderr_bytes_withheld': len(got['stderr'])}))
        return 78
    try:
        raw = got['stdout']
        if not raw.endswith(b'\n') or raw.count(b'\n') != 1:
            raise ValueError('framing')
        doc = validate(json.loads(raw), observer['validate'])
    except (ValueError, TypeError, KeyError, UnicodeError):
        print(json.dumps({'schema': SCHEMA, 'state': 'REFUSED', 'reason': 'remote_shape_refused'}))
        return 78
    print(json.dumps(doc, sort_keys=True, separators=(',', ':')))
    return 0 if not doc['errors'] and doc['observation']['state'] == 'OBSERVED_DATA_ONLY' else 78


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
