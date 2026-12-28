#!/usr/bin/python3
"""Exact-R Source bootstrap producer and independent validator (checked-in route).

Lifted from the reviewed bootstrap-v5 construction (packet.py/mi.py templates under bootstrap/templates)
and from the reviewed Root acceptance algorithm that accepted the real PASS of job j20261225174159-26cb83.
Every per-build field is rendered from the full commit R and from machine receipts; nothing is typed.

Modes (prepare/submit/collect/retain are MI only, after review; validate and render are read-only):
  render   --repo REPO --commit HEX40
      Read-only: verify the committed templates/policy at R and print the per-build helper digests.
  prepare  --repo REPO --commit HEX40 --attempt NEW_DIR --apply
      MI only. Exports Source R from Git objects, bundles refs/heads/b.ptr (which must equal R), renders
      the packet and the scheduler context, and writes prepare-intent/packet/context-seal/prepared receipts.
  check-prepared --repo REPO --commit HEX40 --attempt DIR
      Read-only: re-run submit's own check_prepared over a prepared attempt and print its seals and argv digest.
  submit   --repo REPO --commit HEX40 --attempt DIR --apply
      MI only, once. Re-derives the canonical context, writes submit-intent before transport, never retries.
  collect  --attempt DIR --phase status|wait|results
      MI only. One scheduler public read per call, retained as <phase>-<n>.{json,stdout,stderr,exit.json}.
  retain   --attempt DIR
      MI only. Copies build.log, run.log and out/m-bootstrap-provenance.json named by the latest results
      record, plus a public-field projection of that job's canonical result.json when present.
      Never opens container inspection or environment data. Original scheduler stdout is unchanged.
  validate --repo REPO --commit HEX40 --attempt DIR --out NEW_FILE
      Read-only over the retained evidence. Writes the authority record that run-native.py AUTHORITY names,
      only when every original acceptance predicate holds; prints job, packet_seal and context_seal.

The authority record is data computed from evidence. It grants no gate: the seven sealed authorities stay
UNESTABLISHED and MI/Root approval, window and recovery choice remain separate decisions.
"""
import hashlib
import json
import os
import pwd
import re
import secrets
import stat
import subprocess
import sys
import tempfile
from collections import Counter
from datetime import datetime, timezone

ROUTE = 'tests/release-acceptance'
SELF = ROUTE + '/bootstrap.py'
POLICY = ROUTE + '/bootstrap/policy.json'
TEMPLATES = ROUTE + '/bootstrap/templates/'
SCHED = '/home/horde/projects/sysadmin-project/box_admin_dev/box_admin_horde/job-scheduler/bin/jobsched'
JOB_STORE_ROOT = '/home/horde/.job-scheduler/jobs'
BRANCH = 'b.ptr'
CHANNEL = 'C0B1ZJJLJ9M'
BOT = 'horde_dev_claude_slack_channel_bots'
AVOID = 'gmahoney-test2'
LIMITS = {'cpus': 4, 'memory': 12 * 1024 ** 3, 'disk': 10 * 1024 ** 3, 'network': 'off', 'cgroups': 'readonly'}
TIMEOUT_S = 3600
CONTEXT_MAX = 2 * 1024 ** 3
POLICY_SCHEMA = 'exact-r-bootstrap-policy-v1'
PACKET_SCHEMA = 'exact-r-bootstrap-packet-v1'
AUTHORITY_SCHEMA = 'exact-r-bootstrap-authority-v1'
AUTHORITY_KIND = 'MACHINE_VALIDATED_EXACT_R_BOOTSTRAP'
PROOF_KIND = 'REAL_BUILD_PUBLIC_CORE_AND_ACTUAL_BYTES'
PROOF_NAME = 'm-bootstrap-provenance.json'
PROOF_PREFIX = 'M-BOOT BUILD-PROOF '
# The v5 templates carry the M literals below; render replaces exactly these, nothing else.
M_COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
M_TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
M_BUNDLE_BYTES = 226138532
M_BUNDLE_SHA256 = '93c7b2a09e41619b38d817a96f21bf9aa1aa0236daeea6d3b306b674196e7d02'
BASE_HELPERS = ('ubuntu-apt-install.sh', 'ad-client-check.sh', 'install-real-agents.sh', 'install-real-codex.sh')
OWN_HELPERS = ('m-provenance.ts', 'build-source.py', 'runtime-entry.py', 'unit-role.py')
CONTEXT_COPIES = ('unit-entry.py', 'git_guard.py')
TEMPLATE_NAMES = OWN_HELPERS + CONTEXT_COPIES + ('generate-base.ts',)
PHASES = ('status', 'wait', 'results')
FIXED_RECEIPTS = ('prepare-intent.json', 'packet.json', 'generate-base.ts', 'context', 'context-seal.json',
                  'prepared.json', 'submit-intent.json', 'submit.stdout', 'submit.stderr', 'submit-result.json',
                  'retained', 'retained.json')
PHASE_RECORD = re.compile(r'(status|wait|results)-([1-9][0-9]{0,3})\.(json|stdout|stderr|exit\.json)')
# Per-phase record bound: the 60 min job timeout over 60 s waits needs about 61 waits; status and results a few.
PHASE_RECORDS_MAX = 128
IMAGE_ID = re.compile(r'sha256:[0-9a-f]{64}')
RETAINED = ('build.log', 'run.log', PROOF_NAME)
PUBLIC_RESULT = 'public-result-projection.json'
HEX40 = re.compile(r'[0-9a-f]{40}')
HEX64 = re.compile(r'[0-9a-f]{64}')
JOB = re.compile(r'j[0-9]{14}-[0-9a-f]{6}')
STEP = re.compile(r'Step ([0-9]+)/([0-9]+) : (.*)')
JSON_MAX = 1 << 24
LOG_MAX = 1 << 30
GIT_TIMEOUT_S = 300
BLOB_MAX = 64 << 20
TOTAL_MAX = 1 << 30
BLOB_MODES = ('100644', '100755')


class Refused(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise Refused(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def dt(text):
    need(type(text) is str, 'MALFORMED_TIME')
    value = datetime.fromisoformat(text.replace('Z', '+00:00'))
    need(value.tzinfo is not None, 'MALFORMED_TIME')
    return value


def now():
    return datetime.now(timezone.utc).isoformat()


def json_bytes(data):
    return (json.dumps(data, indent=2, sort_keys=True) + '\n').encode()


def unique_object(pairs):
    out = {}
    for key, value in pairs:
        need(key not in out, 'DUPLICATE_JSON_KEY')
        out[key] = value
    return out


def parse_json(raw, code):
    try:
        return json.loads(raw, object_pairs_hook=unique_object)
    except Refused:
        raise
    except (ValueError, UnicodeDecodeError):
        raise Refused(code)


# ------------------------------------------------------------------ physical files

def physical(path):
    need(type(path) is str and os.path.isabs(path) and os.path.realpath(path) == path, 'NONPHYSICAL_PATH')
    return path


def read_regular(path, bound=JSON_MAX, owned=True, rel=None):
    """Read one regular, single-link file without following links; absence names the receipt."""
    try:
        before = os.lstat(path)
    except FileNotFoundError:
        raise Refused('RECEIPT_MISSING:' + (rel or path))
    need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and (not owned or before.st_uid == os.getuid()),
         'UNSAFE_FILE:' + (rel or path))
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        need((info.st_dev, info.st_ino) == (before.st_dev, before.st_ino), 'UNSAFE_FILE:' + (rel or path))
        raw = stream.read(bound + 1)
    need(len(raw) <= bound, 'OVERSIZE:' + (rel or path))
    return raw


def digest(path):
    h = hashlib.sha256()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as stream:
        for part in iter(lambda: stream.read(1 << 20), b''):
            h.update(part)
    return h.hexdigest()


def inventory(root):
    """Lifted from packet.py: owned, link-free type/mode/size/sha population of one tree."""
    need(os.path.isdir(root) and not os.path.islink(root) and os.path.realpath(root) == root, 'CONTEXT_PATH')
    result = {}
    for top, dirs, files in os.walk(root):
        for name in sorted(dirs + files):
            path = os.path.join(top, name)
            info = os.lstat(path)
            need(info.st_uid == os.getuid() and not stat.S_ISLNK(info.st_mode), 'CONTEXT_LINK_OR_OWNER')
            rel = os.path.relpath(path, root)
            if stat.S_ISDIR(info.st_mode):
                result[rel] = {'mode': stat.S_IMODE(info.st_mode), 'type': 'd'}
            else:
                need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'CONTEXT_FILE_TYPE')
                result[rel] = {'bytes': info.st_size, 'mode': stat.S_IMODE(info.st_mode), 'sha256': digest(path), 'type': 'f'}
    info = os.lstat(root)
    result['.'] = {'mode': stat.S_IMODE(info.st_mode), 'type': 'd'}
    return result


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def durable_mkdir(path, mode=0o700):
    os.mkdir(path, mode)
    os.chmod(path, mode)
    fsync_dir(path)
    fsync_dir(os.path.dirname(path))


def write_new(path, raw, mode=0o600):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(raw)
        stream.flush()
        os.fchmod(stream.fileno(), mode)
        os.fsync(stream.fileno())
    fsync_dir(os.path.dirname(path))


def outside(path, top):
    top = os.path.realpath(top)
    return path != top and not path.startswith(top + os.sep)


# ------------------------------------------------------------------ read-only Git source

class Git:
    """Read-only Git object access; only MI prepare's bundle call writes, and only the bundle file."""

    def __init__(self, repo, home):
        found = None
        for directory in ('/usr/bin', '/bin', '/usr/local/bin'):
            if os.access(os.path.join(directory, 'git'), os.X_OK):
                found = os.path.join(directory, 'git')
                break
        need(found is not None, 'GIT_UNAVAILABLE')
        self.argv0 = [found, '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', '-C', repo]
        self.env = {'PATH': '/usr/bin:/bin', 'HOME': home, 'LC_ALL': 'C', 'GIT_CONFIG_NOSYSTEM': '1',
                    'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_TERMINAL_PROMPT': '0', 'GIT_OPTIONAL_LOCKS': '0'}

    def run(self, args, stdin=b''):
        done = subprocess.run(self.argv0 + args, input=stdin, capture_output=True, env=self.env,
                              timeout=GIT_TIMEOUT_S, shell=False)
        need(done.returncode == 0, 'GIT_REFUSED:' + args[0])
        return done.stdout

    def commit(self, commit):
        need(type(commit) is str and HEX40.fullmatch(commit) is not None, 'MALFORMED:commit')
        got = self.run(['rev-parse', '--verify', '--end-of-options', commit + '^{commit}']).decode().strip()
        need(got == commit, 'COMMIT_NOT_EXACT')
        return self.run(['rev-parse', '--verify', '--end-of-options', commit + '^{tree}']).decode().strip()

    def ref(self, name):
        return self.run(['rev-parse', '--verify', '--end-of-options', name + '^{commit}']).decode().strip()

    def entries(self, commit):
        out = []
        for item in self.run(['ls-tree', '-r', '-z', '--full-tree', commit]).split(b'\0'):
            if not item:
                continue
            meta, _, path = item.partition(b'\t')
            mode, kind, oid = meta.decode('ascii').split(' ')
            need(kind == 'blob' and mode in BLOB_MODES, 'UNSUPPORTED_TREE_ENTRY')
            try:
                out.append((path.decode('utf-8'), mode, oid))
            except UnicodeDecodeError:
                raise Refused('UNSUPPORTED_PATH_ENCODING')
        need(out, 'EMPTY_TREE')
        return out

    def blobs(self, oids):
        unique = sorted(set(oids))
        raw = self.run(['cat-file', '--batch'], ('\n'.join(unique) + '\n').encode('ascii'))
        out, at, total = {}, 0, 0
        for oid in unique:
            end = raw.index(b'\n', at)
            head = raw[at:end].decode('ascii').split(' ')
            need(len(head) == 3 and head[0] == oid and head[1] == 'blob', 'GIT_BATCH_SHAPE')
            size = int(head[2])
            need(size <= BLOB_MAX, 'OVERSIZE_BLOB')
            total += size
            need(total <= TOTAL_MAX, 'OVERSIZE_TREE')
            out[oid] = raw[end + 1:end + 1 + size]
            need(len(out[oid]) == size and raw[end + 1 + size:end + 2 + size] == b'\n', 'GIT_BATCH_SHAPE')
            at = end + 2 + size
        need(at == len(raw), 'GIT_BATCH_SHAPE')
        return out


def load_source(git, commit):
    tree = git.commit(commit)
    entries = git.entries(commit)
    blobs = git.blobs(oid for _n, _m, oid in entries)
    return {'commit': commit, 'tree': tree, 'files': {name: (mode, blobs[oid]) for name, mode, oid in entries}}


def own_bytes():
    with open(os.path.abspath(__file__), 'rb') as handle:
        return handle.read()


def closure(source, self_raw):
    """The committed validator, policy and v5 templates at R; a running copy that differs is refused."""
    files = source['files']
    need(SELF in files and files[SELF][1] == self_raw, 'VALIDATOR_NOT_AT_COMMIT')
    need(POLICY in files, 'POLICY_ABSENT')
    policy_raw = files[POLICY][1]
    policy = parse_json(policy_raw, 'POLICY_SCHEMA')
    need(type(policy) is dict and policy.get('schema') == POLICY_SCHEMA
         and set(policy.get('v5_template_sha256') or {}) == set(TEMPLATE_NAMES), 'POLICY_SCHEMA')
    skips, hosts = policy.get('skip_titles'), policy.get('host_cases')
    need(type(skips) is list and skips and len(set(skips)) == len(skips) and all(type(s) is str and s.startswith('(skip) ') for s in skips)
         and type(hosts) is list and all(type(h) is str and h.startswith('(pass) ') for h in hosts), 'POLICY_SCHEMA')
    templates = {}
    for name in TEMPLATE_NAMES:
        row = files.get(TEMPLATES + name)
        need(row is not None and sha(row[1]) == policy['v5_template_sha256'][name], 'TEMPLATE_PIN:' + name)
        templates[name] = row[1]
    return {'policy': policy, 'policy_sha256': sha(policy_raw), 'templates': templates, 'self_sha256': sha(self_raw)}


# ------------------------------------------------------------------ rendering (pure)

def source_manifest(source):
    return {rel: {'bytes': len(raw), 'mode': mode, 'sha256': sha(raw)} for rel, (mode, raw) in source['files'].items()}


def replace_exact(text, pairs, label):
    out = text
    for before, after in pairs:
        if before == after:
            need(out.count(before) == 1, 'TEMPLATE_CONTEXT:' + label)
            continue
        need(out.count(before) == 1 and text.count(after) == 0, 'TEMPLATE_CONTEXT:' + label)
        out = out.replace(before, after)
    back = out
    for before, after in pairs:
        back = back.replace(after, before)
    need(back == text, 'TEMPLATE_NONBINDING_CHANGED:' + label)
    return out


def render_helpers(cl, commit, tree, bundle):
    t = cl['templates']
    runtime = replace_exact(t['runtime-entry.py'].decode(), [
        ("{'commit':'%s','tree':'%s'}" % (M_COMMIT, M_TREE), "{'commit':'%s','tree':'%s'}" % (commit, tree))],
        'runtime-entry.py')
    build = replace_exact(t['build-source.py'].decode(), [
        ('len(bundle)!=%d ' % M_BUNDLE_BYTES, 'len(bundle)!=%d ' % bundle['bytes']),
        ("!='%s'" % M_BUNDLE_SHA256, "!='%s'" % bundle['sha256'])], 'build-source.py')
    return {'m-provenance.ts': t['m-provenance.ts'], 'build-source.py': build.encode(),
            'runtime-entry.py': runtime.encode(), 'unit-role.py': t['unit-role.py']}


def suffix(nonce):
    """The reviewed v5 Unit-descendant recipe after the canonical base, unchanged."""
    return '''RUN bash /opt/cscb-ci/ubuntu-apt-install.sh install bash procps rsync && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash unit
# Runtime unit must publish its verified proof BEFORE unchanged Unit dispatch.
# An empty ordinary scheduler volume inherits this image mountpoint ownership.
RUN install -d -o unit -g unit -m 0755 /out
COPY --chown=unit:unit repo /repo
COPY --chown=unit:unit repo.bundle /tmp/repo.bundle
COPY --chown=unit:unit expected-source.json /opt/expected-source.json
COPY --chown=unit:unit unit-entry.py /opt/unit-entry.py
COPY --chown=unit:unit git_guard.py /opt/git_guard.py
COPY --chown=unit:unit mi /opt/mi
USER unit
RUN env -i HOME=/home/unit PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 git clone -q --branch ''' + BRANCH + ''' /tmp/repo.bundle /tmp/clone && mv /tmp/clone/.git /repo/.git && rm -rf /tmp/clone
RUN python3 -I -B /opt/mi/build-source.py
USER root
ENV M_BOOTSTRAP_NONCE=''' + nonce + '''
RUN bun --no-env-file /opt/mi/m-provenance.ts
RUN python3 -I -B /opt/mi/unit-role.py
USER unit
WORKDIR /repo
RUN python3 -I -B /opt/unit-entry.py --install
ENTRYPOINT ["python3", "-I", "-B", "/opt/mi/runtime-entry.py"]
CMD ["all"]
'''


def dockerfile(base, nonce):
    need(type(nonce) is str and HEX64.fullmatch(nonce) is not None, 'NONCE_INVALID')
    need('--mount=' not in base and '--build-context' not in base, 'UNSUPPORTED_BASE')
    # Complete canonical base, never imageDockerfile (which already installs CSCB).
    return base + '\n' + suffix(nonce)


def job_name(commit):
    return 'ptr-R-%s-bootstrap-unit' % commit[:8]


def submit_args(context, commit):
    return [SCHED, 'submit', '--json', '--name', job_name(commit), '--channel', CHANNEL, '--bot', BOT,
            '--notify', 'all', '--receiver', 'channel', '--context', context,
            '--network', 'off', '--cpus', '4', '--memory', '12g', '--disk', '10g',
            '--timeout', '60m', '--avoid-host', AVOID, '--', 'all']


def phase_args(phase, job):
    argv = [SCHED, phase, '--json']
    if phase == 'wait':
        argv += ['--all', '--timeout', '60s']
    return argv + [job]


def packet(source, cl, bundle):
    """Per-build packet for R: its sha256 is the packet_seal run-native.py EXPECTED names."""
    need(type(bundle) is dict and set(bundle) == {'bytes', 'sha256'} and type(bundle['bytes']) is int
         and type(bundle['sha256']) is str and HEX64.fullmatch(bundle['sha256']), 'MALFORMED:bundle')
    manifest = source_manifest(source)
    for name in BASE_HELPERS:
        need('docker/' + name in manifest, 'SOURCE_HELPER_MISSING:' + name)
    smap = json_bytes(manifest)
    helpers = render_helpers(cl, source['commit'], source['tree'], bundle)
    doc = {'schema': PACKET_SCHEMA, 'source': {'commit': source['commit'], 'tree': source['tree']},
           'branch': BRANCH, 'source_map_sha256': sha(smap), 'source_file_count': len(manifest), 'bundle': dict(bundle),
           'helpers': {**{'mi/' + n: sha(r) for n, r in helpers.items()}, **{n: sha(cl['templates'][n]) for n in CONTEXT_COPIES}},
           'base_helpers': {'docker/' + n: manifest['docker/' + n]['sha256'] for n in BASE_HELPERS},
           'dockerfile_suffix_sha256': sha(suffix('{nonce}').encode()), 'argv': submit_args('{context}', source['commit']),
           'limits': dict(LIMITS), 'timeout_s': TIMEOUT_S, 'policy_sha256': cl['policy_sha256'],
           'validator_sha256': cl['self_sha256']}
    return json_bytes(doc), helpers, smap


def canonical_rows(source, cl, base, nonce, packet_seal, bundle, helpers, smap):
    """Expected context population; truth comes from Git objects at R and the receipts, never the seal."""
    rows = {'.': {'mode': 0o700, 'type': 'd'}, 'docker': {'mode': 0o700, 'type': 'd'},
            'mi': {'mode': 0o700, 'type': 'd'}, 'repo': {'mode': 0o755, 'type': 'd'}}
    contents = {}

    def put(rel, raw, mode):
        rows[rel] = {'bytes': len(raw), 'mode': mode, 'sha256': sha(raw), 'type': 'f'}
        contents[rel] = raw

    for rel, (mode, raw) in source['files'].items():
        parts = rel.split('/')
        for i in range(1, len(parts)):
            rows['repo/' + '/'.join(parts[:i])] = {'mode': 0o755, 'type': 'd'}
        put('repo/' + rel, raw, 0o755 if mode == '100755' else 0o644)
    rows['repo.bundle'] = {'bytes': bundle['bytes'], 'mode': 0o600, 'sha256': bundle['sha256'], 'type': 'f'}
    expected = json_bytes({'commit': source['commit'], 'tree': source['tree']})
    put('expected-source.json', expected, 0o600)
    for name in CONTEXT_COPIES:
        put(name, cl['templates'][name], 0o600)
    for name in BASE_HELPERS:
        mode, raw = source['files']['docker/' + name]
        put('docker/' + name, raw, 0o755 if mode == '100755' else 0o644)
    for name, raw in helpers.items():
        put('mi/' + name, raw, 0o600)
    put('mi/source-map.json', smap, 0o600)
    put('mi/nonce', (nonce + '\n').encode(), 0o600)
    binding = {'source': {'commit': source['commit'], 'tree': source['tree']}, 'nonce': nonce, 'packet_seal': packet_seal,
               'source_map_sha256': sha(smap), 'bundle_sha256': bundle['sha256'], 'expected_source_sha256': sha(expected)}
    put('mi/build-binding.json', json_bytes(binding), 0o600)
    if base is not None:
        put('Dockerfile', dockerfile(base, nonce).encode(), 0o600)
    return rows, contents


def bundle_head(path):
    """Parse the bundle header: exactly one complete ref refs/heads/b.ptr, no prerequisites."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as stream:
        head = stream.read(65536)
    need(b'\n\n' in head, 'BUNDLE_HEADER')
    lines = head.split(b'\n\n', 1)[0].decode('ascii', 'replace').split('\n')
    need(lines[0] in ('# v2 git bundle', '# v3 git bundle'), 'BUNDLE_HEADER')
    refs = []
    for line in lines[1:]:
        if line.startswith('@'):
            need(line in ('@object-format=sha1',), 'BUNDLE_HEADER')
            continue
        need(not line.startswith('-'), 'BUNDLE_PREREQUISITE')
        oid, _, ref = line.partition(' ')
        refs.append((oid, ref))
    need(len(refs) == 1 and refs[0][1] == 'refs/heads/' + BRANCH, 'BUNDLE_HEADER')
    return refs[0][0]


# ------------------------------------------------------------------ prepared-receipt checks

def receipt(attempt, rel, bound=JSON_MAX):
    return read_regular(os.path.join(attempt, rel), bound, rel=rel)


def receipt_json(attempt, rel, evidence=None):
    raw = receipt(attempt, rel)
    if evidence is not None:
        evidence[rel] = sha(raw)
    doc = parse_json(raw, 'RECEIPT_SHAPE:' + rel)
    need(type(doc) is dict, 'RECEIPT_SHAPE:' + rel)
    return doc


def attempt_population(attempt):
    names = sorted(os.listdir(attempt))
    for name in names:
        need(name in FIXED_RECEIPTS or PHASE_RECORD.fullmatch(name) is not None, 'RECEIPT_POPULATION:' + name)
    records = Counter(m.group(1) for m in map(PHASE_RECORD.fullmatch, names) if m and m.group(3) == 'json')
    for phase in PHASES:
        need(records[phase] <= PHASE_RECORDS_MAX, 'PHASE_RECORD_BOUND:' + phase)
    retained = os.path.join(attempt, 'retained')
    if os.path.lexists(retained):
        need(os.path.isdir(retained) and not os.path.islink(retained), 'RECEIPT_POPULATION:retained')
        for name in sorted(os.listdir(retained)):
            need(name in RETAINED + (PUBLIC_RESULT,), 'RECEIPT_POPULATION:retained/' + name)


def check_prepared(attempt, source, cl, evidence):
    commit, tree = source['commit'], source['tree']
    identity = {'commit': commit, 'tree': tree}
    attempt_population(attempt)
    intent = receipt_json(attempt, 'prepare-intent.json', evidence)
    prepared = receipt_json(attempt, 'prepared.json', evidence)
    need(intent.get('source') == identity and prepared.get('source') == identity, 'WRONG_SOURCE')
    nonce = intent.get('nonce')
    need(type(nonce) is str and HEX64.fullmatch(nonce) is not None, 'NONCE_INVALID')
    need(prepared.get('nonce') == nonce, 'NONCE_MISMATCH:prepared')
    context = os.path.join(attempt, 'context')
    need(intent.get('attempt') == attempt and prepared.get('context') == context, 'ATTEMPT_MOVED')
    need(prepared.get('classification') == 'PREPARED_ONLY_NO_GATE', 'RECEIPT_SHAPE:prepared.json')
    praw = receipt(attempt, 'packet.json')
    evidence['packet.json'] = sha(praw)
    expected_praw, helpers, smap = packet(source, cl, prepared.get('bundle'))
    need(praw == expected_praw and prepared.get('packet_seal') == sha(praw), 'STALE_PACKET')
    bundle = prepared['bundle']
    bundle_path = os.path.join(context, 'repo.bundle')
    need(os.path.isfile(bundle_path) and not os.path.islink(bundle_path), 'RECEIPT_MISSING:context/repo.bundle')
    need(os.lstat(bundle_path).st_size == bundle['bytes'] and digest(bundle_path) == bundle['sha256'], 'BUNDLE_BYTES')
    need(bundle_head(bundle_path) == commit, 'BUNDLE_HEAD')
    raw = receipt(attempt, 'context/Dockerfile').decode('utf-8', 'replace')
    tail = '\n' + suffix(nonce)
    need(raw.endswith(tail), 'DOCKERFILE_RECIPE')
    base = raw[:-len(tail)]
    need(sha(base.encode()) == prepared.get('base_dockerfile_sha256'), 'DOCKERFILE_BASE')
    rows, _contents = canonical_rows(source, cl, base, nonce, sha(praw), bundle, helpers, smap)
    seal_raw = receipt(attempt, 'context-seal.json', CONTEXT_MAX)
    evidence['context-seal.json'] = sha(seal_raw)
    need(prepared.get('context_seal') == sha(seal_raw), 'CONTEXT_SEAL')
    population = inventory(context)
    need(population == parse_json(seal_raw, 'CONTEXT_SEAL'), 'CONTEXT_POPULATION')
    need(population == rows, 'CONTEXT_NOT_CANONICAL')
    need(sum(r.get('bytes', 0) for r in population.values()) < CONTEXT_MAX, 'CONTEXT_OVERSIZE')
    need(prepared.get('argv') == submit_args(context, commit), 'ARGV')
    need(dt(intent.get('at')) <= dt(prepared.get('at')), 'RECEIPT_ORDER')
    return intent, prepared


# ------------------------------------------------------------------ scheduler public evidence (pure)

def same(doc, key, value, code):
    need(type(doc) is dict and key in doc and type(doc[key]) is type(value) and doc[key] == value, code + key)


def check_evidence(ev, policy, job_store_root=JOB_STORE_ROOT):
    """Original acceptance predicates over scheduler public outputs, retained logs and the build proof.

    ev keys: job, name, commit, tree, nonce, context, submitted_at, status, wait, results, build_log,
    run_log, proof_raw, binding. Returns the facts the authority record carries."""
    job, status, results = ev['job'], ev['status'], ev['results']
    need(type(status) is dict and status.get('id') == job, 'JOB_MISMATCH:status')
    for key, value in {'name': ev['name'], 'channel': CHANNEL, 'bot': BOT, 'notify': 'all', 'receiver': 'channel',
                       'state': 'succeeded', 'phase': 'succeeded', 'terminal': True, 'results_pending': False,
                       'exclusive': False, 'avoid_hosts': [AVOID], 'exit_code': 0, 'build_exit_code': 0,
                       'limits_source': 'applied', 'timeout_s': TIMEOUT_S, 'cleanup_state': 'done',
                       'cleanup_abandoned_at': None, 'cleanup_abandoned_reason': None, 'retired_cleanup': [],
                       'oom_notes': [], 'cancel_requested_at': None, 'cancel_pending': False, 'secret_names': [],
                       'context_dir': ev['context'], 'dockerfile': 'Dockerfile', **LIMITS}.items():
        same(status, key, value, 'STATUS:')
    host = status.get('remote_host')
    need(type(host) is str and host and host.split('.')[0] != AVOID, 'STATUS:remote_host')
    need(type(status.get('context_sha256')) is str and HEX64.fullmatch(status['context_sha256']), 'STATUS:context_sha256')
    for key in ('submitted_at', 'build_started_at', 'build_ended_at', 'run_started_at', 'run_ended_at'):
        dt(status.get(key))
    need(dt(ev['submitted_at']) <= dt(status['build_started_at']) <= dt(status['build_ended_at'])
         <= dt(status['run_started_at']) <= dt(status['run_ended_at']), 'STATUS:times')
    wait = ev['wait']
    need(type(wait) is dict and [j.get('id') for j in wait.get('jobs') or [] if type(j) is dict] == [job], 'JOB_MISMATCH:wait')
    need(wait == {'operation': 'wait', 'jobs': [{'id': job, 'state': 'succeeded'}], 'timed_out': False}, 'WAIT')
    need(type(results) is dict and results.get('id') == job, 'JOB_MISMATCH:results')
    same(results, 'state', 'succeeded', 'RESULTS:')
    same(results, 'terminal', True, 'RESULTS:')
    rdir = status.get('results_dir')
    need(type(rdir) is str and os.path.isabs(rdir) and results.get('results_dir') == rdir, 'RESULTS:results_dir')
    paths, present = results.get('paths') or {}, results.get('present') or {}
    need(paths.get('build_log') == rdir + '/build.log' and paths.get('run_log') == rdir + '/run.log'
         and present.get('build_log') is True and present.get('run_log') is True, 'RESULTS:paths')
    need(results.get('out_dir') == rdir + '/out', 'RESULTS:out_dir')
    proof_raw = ev['proof_raw']
    need(results.get('out_files') == [{'path': PROOF_NAME, 'size_bytes': len(proof_raw)}], 'RESULTS:out_files')
    art = results.get('artifacts') or {}
    need(art.get('truncated') is False and art.get('incomplete_reason') is None and art.get('skipped_unsafe_count') == 0
         and art.get('skipped_unsafe') == [] and art.get('kept_files') == 1, 'RESULTS_ARTIFACTS')
    # Build log: canonical base steps, then exactly the reviewed recipe in order, then scheduler labels.
    steps = []
    for line in ev['build_log'].decode('utf-8', 'replace').splitlines():
        m = STEP.fullmatch(line)
        if m:
            steps.append((int(m.group(1)), int(m.group(2)), m.group(3)))
    need(steps and [s[0] for s in steps] == list(range(1, len(steps) + 1)) and {s[1] for s in steps} == {len(steps)},
         'BUILD_LOG:steps')
    texts = [s[2] for s in steps]
    need(re.fullmatch(r'LABEL jobsched\.instance=[0-9a-f]{1,64}', texts[-2]) is not None
         and texts[-1] == 'LABEL jobsched.job=' + job, 'JOB_MISMATCH:build-log')
    recipe = [line for line in suffix(ev['nonce']).splitlines() if line and not line.startswith('#')]
    need(len(texts) > len(recipe) + 3 and texts[0].startswith('FROM '), 'BUILD_LOG:steps')
    got = texts[-2 - len(recipe):-2]
    nonce_line = 'ENV M_BOOTSTRAP_NONCE=' + ev['nonce']
    need(nonce_line in got or not any(t.startswith('ENV M_BOOTSTRAP_NONCE=') for t in got), 'NONCE_MISMATCH:build-log')
    need(got == recipe, 'BUILD_LOG:order')
    ad = policy['agent_director']
    need('ARG AD_VERSION=' + ad['version'] in texts and 'ARG AD_COMMIT=' + ad['commit'] in texts, 'BUILD_LOG:agent-director')
    # Build proof: the retained out file, the single logged proof line and the context binding agree.
    proof = parse_json(proof_raw, 'PROOF_SHAPE')
    try:
        lines = ev['run_log'].decode('utf-8').splitlines()
    except UnicodeDecodeError:
        raise Refused('RUN_LOG:encoding')
    proofs = [line for line in lines if line.startswith(PROOF_PREFIX)]
    need(len(proofs) == 1 and lines[0] == proofs[0], 'RUN_LOG:BUILD-PROOF')
    need(proofs[0] == PROOF_PREFIX + json.dumps(proof, sort_keys=True), 'PROOF_MISMATCH')
    try:
        need(proof.get('kind') == PROOF_KIND, 'PROOF_KIND')
        need(proof.get('source') == {'commit': ev['commit'], 'tree': ev['tree']}, 'WRONG_SOURCE:proof')
        need(proof.get('nonce') == ev['nonce'] and proof['binding'].get('nonce') == ev['nonce'], 'NONCE_MISMATCH:proof')
        need(proof.get('binding') == ev['binding'], 'PROOF_BINDING')
        public, actual = proof['publicResult'], proof['actual']
        pins, base, observed = public['pins'], public['base'], public['publicEvidence']
        for key, pin_key, base_key in (('admin', 'adminSha256', 'admin_sha256'), ('binary', 'binarySha256', 'binary_sha256'),
                                       ('client', 'clientTarballSha256', 'client_tarball_sha256'),
                                       ('installer', 'installerSha256', 'installer_sha256')):
            value = actual['hashes'][key]
            need(type(value) is str and HEX64.fullmatch(value) and value == pins[pin_key] == observed[pin_key] == base[base_key],
                 'PROOF_PINS:' + key)
        need(pins['version'] == observed['runtimeVersion'] == base['version'] == ad['version'], 'PROOF_PINS:version')
        need(pins['commit'] == observed['runtimeCommit'] == base['commit'] == ad['commit'], 'PROOF_PINS:commit')
        need(pins['clientVersion'] == observed['clientVersion'] == base['client_version'] == actual['client']['version']
             == ad['client_version'], 'PROOF_PINS:client')
        need(type(pins['clientIntegrity']) is str and pins['clientIntegrity'] == observed['clientIntegrity'], 'PROOF_PINS:integrity')
        native = policy['native']
        need(actual['native']['version'] == native['version'] and actual['native']['archiveSha256'] == native['archive_sha256'],
             'PROOF_NATIVE')
        need(dt(ev['submitted_at']) < dt(public['started']) <= dt(public['finished']) <= dt(proof['completed']), 'PROOF_TIME')
        need(dt(status['build_started_at']) <= dt(public['started']) and dt(proof['completed']) <= dt(status['build_ended_at']),
             'PROOF_TIME')
    except (KeyError, TypeError, AttributeError):
        raise Refused('PROOF_SHAPE')
    # Complete Unit: one summary, one final exit line, zero failures, the original skip identity.
    exits = [line for line in lines if line.startswith('UNIT-EXIT ')]
    content = [line for line in lines if line.strip()]
    need(len(exits) == 1 and content[-1] == exits[0], 'RUN_LOG:UNIT-EXIT')
    summaries = [line for line in lines if line.startswith('UNIT-SUMMARY ')]
    need(len(summaries) == 1 and lines.index(summaries[0]) < lines.index(exits[0]), 'RUN_LOG:UNIT-SUMMARY')
    summary = parse_json(summaries[0][len('UNIT-SUMMARY '):].encode(), 'RUN_LOG:UNIT-SUMMARY')
    codes = parse_json(exits[0][len('UNIT-EXIT '):].encode(), 'RUN_LOG:UNIT-EXIT')
    need(type(summary) is dict and set(summary) == {'tests', 'failure', 'error', 'skipped'}
         and all(type(v) is int and v >= 0 for v in summary.values()), 'RUN_LOG:UNIT-SUMMARY')
    need(type(codes) is list and len(codes) == 3 and all(type(c) is int for c in codes), 'RUN_LOG:UNIT-EXIT')
    need(codes == [0, 0, 0] and summary['failure'] == 0 and summary['error'] == 0
         and not any(line.startswith('(fail) ') for line in lines), 'UNIT_FAILED')
    titles = policy['skip_titles']
    need(Counter(line for line in lines if line.startswith('(skip) ')) == Counter({t: 2 for t in titles})
         and summary['skipped'] == len(titles), 'SKIP_SET')
    need(summary['tests'] > summary['skipped'], 'RUN_LOG:UNIT-SUMMARY')
    for title in policy['host_cases']:
        need(sum(1 for line in lines if line == title or line.startswith(title + ' [')) == 1, 'HOST_CASES')
    projection = ev.get('public_result')
    if projection is not None:
        need(rdir == os.path.join(job_store_root, job), 'PUBLIC_RESULT_STORE')
        need(type(projection) is dict and set(projection) == {'schema', 'source', 'source_sha256', 'public'}, 'PUBLIC_RESULT_SHAPE')
        need(projection['schema'] == 'scheduler-public-result-projection-v1'
             and projection['source'] == rdir + '/result.json'
             and HEX64.fullmatch(projection['source_sha256'] or ''), 'PUBLIC_RESULT_SHAPE')
        public = projection['public']
        need(type(public) is dict and set(public) == {'job_id', 'name', 'status', 'context_sha256', 'image_id'}, 'PUBLIC_RESULT_SHAPE')
        need(public['job_id'] == job and public['name'] == ev['name'], 'JOB_MISMATCH:public-result')
        need(public['status'] == 'succeeded' and public['context_sha256'] == status['context_sha256'], 'PUBLIC_RESULT_BINDING')
    # A supplied ID must always be well formed and consistent. A typed null in the public
    # ResultRecord means unavailable; null in an advertised status/results image field is malformed.
    images = [doc['image_id'] for doc in (status, results) if 'image_id' in doc]
    if projection is not None and projection['public']['image_id'] is not None:
        images.append(projection['public']['image_id'])
    need(all(type(i) is str and IMAGE_ID.fullmatch(i) for i in images) and len(set(images)) <= 1, 'IMAGE_ID')
    return {'image_id': images[0] if images else None,
            'image_identity_basis': ('SCHEDULER_PUBLIC_RESULT_PROJECTION' if projection is not None
                                     and projection['public']['image_id'] is not None else 'SCHEDULER_PUBLIC_STATUS_OR_RESULTS')
                                    if images else 'NOT_IN_SCHEDULER_PUBLIC_OUTPUTS',
            'unit': {'tests': summary['tests'], 'passed': summary['tests'] - summary['skipped'], 'skipped': summary['skipped'],
                     'failure': 0, 'error': 0, 'exits': codes, 'original_skip_set_identity': True},
            'backend_context_sha256': status['context_sha256'], 'remote_host': host,
            'proof_completed': proof['completed'], 'public_started': proof['publicResult']['started'],
            'public_finished': proof['publicResult']['finished'], 'submitted_at': status['submitted_at'],
            'run_ended_at': status['run_ended_at']}


def latest(attempt, phase):
    numbers = [int(m.group(2)) for m in map(PHASE_RECORD.fullmatch, os.listdir(attempt))
               if m and m.group(1) == phase and m.group(3) == 'json']
    need(numbers, 'RECEIPT_MISSING:' + phase)
    return '%s-%d' % (phase, max(numbers))


def validate(attempt, source, cl, *, job_store_root=JOB_STORE_ROOT):
    """Every original predicate over one retained attempt; returns (authority, authority_bytes)."""
    try:
        return _validate(attempt, source, cl, job_store_root=job_store_root)
    except Refused:
        raise
    except (KeyError, TypeError, AttributeError, IndexError, ValueError, UnicodeDecodeError):
        raise Refused('RECEIPT_SHAPE')


def _validate(attempt, source, cl, *, job_store_root=JOB_STORE_ROOT):
    physical(attempt)
    need(os.path.isdir(attempt), 'RECEIPT_MISSING:attempt')
    evidence = {}
    commit, tree = source['commit'], source['tree']
    intent, prepared = check_prepared(attempt, source, cl, evidence)
    nonce, context = prepared['nonce'], prepared['context']
    sintent = receipt_json(attempt, 'submit-intent.json', evidence)
    need(sintent.get('nonce') == nonce, 'NONCE_MISMATCH:submit-intent')
    need(sintent.get('argv') == prepared['argv'], 'ARGV')
    need(sintent.get('context_seal') == prepared['context_seal'], 'CONTEXT_SEAL')
    result = receipt_json(attempt, 'submit-result.json', evidence)
    need(result.get('state') == 'CONFIRMED' and result.get('automatic_retry') is False
         and type(result.get('job_id')) is str and JOB.fullmatch(result['job_id']), 'SUBMIT_UNCONFIRMED')
    job = result['job_id']
    submit_out = receipt(attempt, 'submit.stdout')
    evidence['submit.stdout'] = sha(submit_out)
    answer = parse_json(submit_out, 'JOB_MISMATCH:submit')
    need(type(answer) is dict and answer.get('id') == job, 'JOB_MISMATCH:submit')
    need(dt(prepared['at']) <= dt(sintent.get('at')) <= dt(result.get('at')), 'RECEIPT_ORDER')
    docs = {}
    for phase in PHASES:
        stem = latest(attempt, phase)
        record = receipt_json(attempt, stem + '.json', evidence)
        need(record.get('argv') == phase_args(phase, job), 'JOB_MISMATCH:%s-argv' % phase)
        need(receipt_json(attempt, stem + '.exit.json', evidence) == {'returncode': 0}, 'PHASE_EXIT:' + phase)
        raw = receipt(attempt, stem + '.stdout')
        evidence[stem + '.stdout'] = sha(raw)
        docs[phase] = parse_json(raw, 'RECEIPT_SHAPE:' + stem + '.stdout')
    retained = receipt_json(attempt, 'retained.json', evidence)
    results = docs['results']
    rdir = results.get('results_dir') if type(results) is dict else None
    sources = {'build.log': '%s/build.log' % rdir, 'run.log': '%s/run.log' % rdir, PROOF_NAME: '%s/out/%s' % (rdir, PROOF_NAME)}
    raws = {}
    for name in RETAINED:
        row = retained.get(name)
        need(type(row) is dict, 'RECEIPT_MISSING:retained/' + name)
        raw = receipt(attempt, 'retained/' + name, LOG_MAX)
        need(row == {'source': sources[name], 'bytes': len(raw), 'sha256': sha(raw)}, 'RETAINED_COPY:' + name)
        evidence['retained/' + name] = sha(raw)
        raws[name] = raw
    binding = parse_json(receipt(attempt, 'context/mi/build-binding.json'), 'RECEIPT_SHAPE:build-binding')
    public_result = None
    if PUBLIC_RESULT in retained:
        raw = receipt(attempt, 'retained/' + PUBLIC_RESULT)
        public_result = parse_json(raw, 'PUBLIC_RESULT_SHAPE')
        need(retained[PUBLIC_RESULT] == {'source': rdir + '/result.json', 'bytes': len(raw), 'sha256': sha(raw),
                                       'kind': 'PUBLIC_FIELDS_PROJECTION_NOT_RAW_STDOUT'}, 'RETAINED_COPY:' + PUBLIC_RESULT)
        evidence['retained/' + PUBLIC_RESULT] = sha(raw)
    need(set(retained) == set(RETAINED) | ({PUBLIC_RESULT} if public_result is not None else set()), 'RECEIPT_POPULATION:retained.json')
    facts = check_evidence({'job': job, 'name': job_name(commit), 'commit': commit, 'tree': tree, 'nonce': nonce,
                            'context': context, 'submitted_at': result['at'], 'status': docs['status'], 'wait': docs['wait'],
                            'results': results, 'build_log': raws['build.log'], 'run_log': raws['run.log'],
                            'proof_raw': raws[PROOF_NAME], 'binding': binding, 'public_result': public_result}, cl['policy'], job_store_root)
    need(dt(sintent['at']) <= dt(facts['submitted_at']), 'RECEIPT_ORDER')
    # R116: exact canonical context, nonce, Source/tree and actual build proof have all
    # passed above. Absence alone no longer refuses. Never synthesize an image identifier.
    if facts['image_id'] is None:
        facts['image_identity_basis'] = 'SEALED_CANONICAL_CONTEXT_AND_EXACT_SOURCE_TREE_BUILD_PROOF'
    authority = {
        'schema': AUTHORITY_SCHEMA, 'kind': AUTHORITY_KIND,
        'accepted': True, 'commit': commit, 'tree': tree, 'job': job, 'packet_seal': prepared['packet_seal'],
        'context_seal': prepared['context_seal'], 'ordered_M_provenance_credit': True, 'full_unit_credit': True,
        'nonce': nonce, 'applied_limits': dict(LIMITS), 'cleanup': {'state': 'done', 'abandoned': False, 'retired_cleanup': []},
        **facts, 'evidence_sha256': evidence,
        # The complete-population oracle is the unchanged all-tests Unit dispatch of the pinned v5 templates
        # (policy v5_template_sha256): its own summary is the population, never a fixed count kept here.
        'unit_population_basis': 'FIXED_PINNED_ALL_TESTS_RUNNER_V5_TEMPLATES',
        'validator': {'path': SELF, 'sha256': cl['self_sha256'], 'policy_sha256': cl['policy_sha256']},
        'counts_as_flake_sweep_run': False, 'native_qualification_or_trial_credit': False,
        'full_integration_credit': False, 'public_result_projection_opened': public_result is not None,
        'raw_inspect_or_environment_opened': False,
    }
    return authority, json_bytes(authority)


def expected_of(authority):
    """The run-native.py EXPECTED/admit() keys, in its exact types."""
    return {k: authority[k] for k in ('accepted', 'commit', 'tree', 'job', 'packet_seal', 'context_seal',
                                      'ordered_M_provenance_credit', 'full_unit_credit')}


# ------------------------------------------------------------------ MI phases (MI only, after review)

def clean_env():
    return {'HOME': pwd.getpwuid(os.getuid()).pw_dir, 'PATH': '/usr/local/bin:/usr/bin:/bin',
            'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'}


def mi_bundle(git, path):
    done = subprocess.run(git.argv0 + ['bundle', 'create', path, 'refs/heads/' + BRANCH], capture_output=True,
                          env=git.env, timeout=GIT_TIMEOUT_S, shell=False)
    need(done.returncode == 0, 'GIT_REFUSED:bundle')


def canonical_base(attempt, repo_root):
    done = subprocess.run(['bun', '--no-env-file', os.path.join(attempt, 'generate-base.ts'), repo_root],
                          env=clean_env(), capture_output=True, timeout=120)
    need(done.returncode == 0, 'BASE_GENERATION_FAILED')
    return done.stdout.decode()


def open_source(repo, commit, home):
    git = Git(repo, home)
    top = git.run(['rev-parse', '--show-toplevel']).decode().rstrip('\n')
    source = load_source(git, commit)
    return git, top, source, closure(source, own_bytes())


def materialize(context, rows, contents, only):
    for rel in sorted(rows):
        if rel == '.' or not only(rel):
            continue
        path = os.path.join(context, rel)
        if rows[rel]['type'] == 'd':
            durable_mkdir(path, rows[rel]['mode'])
        else:
            write_new(path, contents[rel], rows[rel]['mode'])


def prepare(repo, commit, attempt, base_runner=canonical_base, bundler=mi_bundle):
    with tempfile.TemporaryDirectory(prefix='bootstrap-') as home:
        git, top, source, cl = open_source(repo, commit, home)
        need(git.ref('refs/heads/' + BRANCH) == commit, 'BRANCH_NOT_AT_COMMIT')
        need(type(attempt) is str and os.path.isabs(attempt) and not os.path.lexists(attempt), 'ATTEMPT_EXISTS')
        parent = os.path.realpath(os.path.dirname(attempt))
        attempt = os.path.join(parent, os.path.basename(attempt))
        need(outside(attempt, top), 'ATTEMPT_INSIDE_REPOSITORY')
        durable_mkdir(attempt)
        nonce = secrets.token_hex(32)
        identity = {'commit': commit, 'tree': source['tree']}
        write_new(os.path.join(attempt, 'prepare-intent.json'),
                  json_bytes({'at': now(), 'attempt': attempt, 'nonce': nonce, 'source': identity}))
        context = os.path.join(attempt, 'context')
        durable_mkdir(context)
        bundle_path = os.path.join(context, 'repo.bundle')
        bundler(git, bundle_path)
        os.chmod(bundle_path, 0o600)
        need(bundle_head(bundle_path) == commit, 'BUNDLE_HEAD')
        bundle = {'bytes': os.lstat(bundle_path).st_size, 'sha256': digest(bundle_path)}
        praw, helpers, smap = packet(source, cl, bundle)
        write_new(os.path.join(attempt, 'packet.json'), praw)
        write_new(os.path.join(attempt, 'generate-base.ts'), cl['templates']['generate-base.ts'])
        rows, contents = canonical_rows(source, cl, None, nonce, sha(praw), bundle, helpers, smap)
        materialize(context, rows, contents, lambda rel: rel == 'repo' or rel.startswith('repo/'))
        base = base_runner(attempt, os.path.join(context, 'repo'))
        rows, contents = canonical_rows(source, cl, base, nonce, sha(praw), bundle, helpers, smap)
        materialize(context, rows, contents, lambda rel: rel != 'repo.bundle' and rel != 'repo' and not rel.startswith('repo/'))
        population = inventory(context)
        need(population == rows, 'CONTEXT_CONSTRUCTION')
        need(sum(r.get('bytes', 0) for r in population.values()) < CONTEXT_MAX, 'CONTEXT_OVERSIZE')
        seal = json_bytes(population)
        write_new(os.path.join(attempt, 'context-seal.json'), seal)
        write_new(os.path.join(attempt, 'prepared.json'), json_bytes({
            'at': now(), 'source': identity, 'nonce': nonce, 'packet_seal': sha(praw), 'context': context,
            'context_seal': sha(seal), 'argv': submit_args(context, commit), 'base_dockerfile_sha256': sha(base.encode()),
            'bundle': bundle, 'classification': 'PREPARED_ONLY_NO_GATE'}))
        return {'state': 'PREPARED_ONLY', 'attempt': attempt, 'packet_seal': sha(praw), 'context_seal': sha(seal)}


def submit(repo, commit, attempt, runner=subprocess.run):
    with tempfile.TemporaryDirectory(prefix='bootstrap-') as home:
        git, top, source, cl = open_source(repo, commit, home)
        need(git.ref('refs/heads/' + BRANCH) == commit, 'BRANCH_NOT_AT_COMMIT')
        physical(attempt)
        need(outside(attempt, top), 'ATTEMPT_INSIDE_REPOSITORY')
        need(not os.path.lexists(os.path.join(attempt, 'submit-intent.json')), 'SUBMIT_ONCE')
        _intent, prepared = check_prepared(attempt, source, cl, {})
    # O_EXCL+fsync before transport. Presence refuses every later call, crashes and timeouts included.
    write_new(os.path.join(attempt, 'submit-intent.json'), json_bytes({
        'at': now(), 'argv': prepared['argv'], 'context_seal': prepared['context_seal'], 'nonce': prepared['nonce']}))
    try:
        done = runner(prepared['argv'], env=clean_env(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        write_new(os.path.join(attempt, 'submit.stdout'), done.stdout)
        write_new(os.path.join(attempt, 'submit.stderr'), done.stderr)
        answer = json.loads(done.stdout)
        job = answer.get('id') if isinstance(answer, dict) else None
        need(done.returncode == 0 and isinstance(job, str) and JOB.fullmatch(job), 'BACKEND_IDENTITY_UNCONFIRMED')
    except BaseException:
        write_new(os.path.join(attempt, 'submit-result.json'),
                  json_bytes({'at': now(), 'state': 'UNCERTAIN', 'automatic_retry': False}))
        raise Refused('UNCERTAIN_SUBMISSION_NEVER_REPLAY')
    write_new(os.path.join(attempt, 'submit-result.json'),
              json_bytes({'at': now(), 'state': 'CONFIRMED', 'job_id': job, 'automatic_retry': False}))
    return {'state': 'CONFIRMED', 'job': job}


def collect(attempt, phase, runner=subprocess.run):
    physical(attempt)
    need(phase in PHASES, 'ARGV')
    result = parse_json(receipt(attempt, 'submit-result.json'), 'RECEIPT_SHAPE:submit-result.json')
    need(result.get('state') == 'CONFIRMED' and JOB.fullmatch(result.get('job_id') or ''), 'SUBMIT_UNCONFIRMED')
    argv = phase_args(phase, result['job_id'])
    i = 1
    while os.path.lexists(os.path.join(attempt, '%s-%d.json' % (phase, i))):
        i += 1
    need(i <= PHASE_RECORDS_MAX, 'PHASE_RECORD_BOUND:' + phase)
    stem = os.path.join(attempt, '%s-%d' % (phase, i))
    write_new(stem + '.json', json_bytes({'at': now(), 'argv': argv}))
    done = runner(argv, env=clean_env(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=80)
    write_new(stem + '.stdout', done.stdout)
    write_new(stem + '.stderr', done.stderr)
    write_new(stem + '.exit.json', json_bytes({'returncode': done.returncode}))
    return {'state': 'RETAINED', 'phase': phase, 'record': os.path.basename(stem), 'returncode': done.returncode}


def public_result_path(rdir, job, job_store_root=JOB_STORE_ROOT):
    # Compare the job-specific canonical store BEFORE any path walk/open of the
    # advertised directory. The optional root is an internal fake seam only.
    need(type(job) is str and JOB.fullmatch(job) and type(job_store_root) is str
         and os.path.isabs(job_store_root) and rdir == os.path.join(job_store_root, job), 'PUBLIC_RESULT_STORE')
    physical(rdir)
    return os.path.join(rdir, 'result.json')


def retain(attempt, *, job_store_root=JOB_STORE_ROOT):
    """Copy the scheduler's public logs and out file named by the latest results record; nothing else."""
    physical(attempt)
    result = parse_json(receipt(attempt, 'submit-result.json'), 'RECEIPT_SHAPE:submit-result.json')
    stem = latest(attempt, 'results')
    need(parse_json(receipt(attempt, stem + '.exit.json'), 'RECEIPT_SHAPE') == {'returncode': 0}, 'PHASE_EXIT:results')
    doc = parse_json(receipt(attempt, stem + '.stdout'), 'RECEIPT_SHAPE:' + stem)
    need(type(doc) is dict and doc.get('id') == result.get('job_id'), 'JOB_MISMATCH:results')
    rdir = doc.get('results_dir')
    need(type(rdir) is str and os.path.isabs(rdir), 'RESULTS:results_dir')
    public_path = public_result_path(rdir, result.get('job_id'), job_store_root)
    sources = {'build.log': doc['paths']['build_log'], 'run.log': doc['paths']['run_log']}
    need(sources == {'build.log': rdir + '/build.log', 'run.log': rdir + '/run.log'}, 'RESULTS:paths')
    if any(f.get('path') == PROOF_NAME for f in doc.get('out_files') or []):
        need(doc.get('out_dir') == rdir + '/out', 'RESULTS:out_dir')
        sources[PROOF_NAME] = rdir + '/out/' + PROOF_NAME
    # Only this linked job's canonical file, never an arbitrary caller-supplied path.
    # Read bounded regular/no-follow bytes and retain only public fields and its digest.
    projection = None
    if os.path.lexists(public_path):
        public_raw = read_regular(public_path, JSON_MAX, owned=False)
        public_doc = parse_json(public_raw, 'PUBLIC_RESULT_SHAPE')
        need(type(public_doc) is dict and public_doc.get('job_id') == result['job_id']
             and public_doc.get('name') == doc.get('name'), 'JOB_MISMATCH:public-result')
        keys = ('job_id', 'name', 'status', 'context_sha256')
        need(set(keys) <= set(public_doc), 'PUBLIC_RESULT_SHAPE')
        projection = json_bytes({'schema': 'scheduler-public-result-projection-v1', 'source': public_path,
                                 'source_sha256': sha(public_raw), 'public': {**{k: public_doc[k] for k in keys},
                                                                           'image_id': public_doc.get('image_id')}})
    target = os.path.join(attempt, 'retained')
    need(not os.path.lexists(target) and not os.path.lexists(os.path.join(attempt, 'retained.json')), 'RETAIN_ONCE')
    durable_mkdir(target)
    rows = {}
    for name, path in sorted(sources.items()):
        raw = read_regular(path, LOG_MAX, owned=False)
        write_new(os.path.join(target, name), raw)
        rows[name] = {'source': path, 'bytes': len(raw), 'sha256': sha(raw)}
    if projection is not None:
        write_new(os.path.join(target, PUBLIC_RESULT), projection)
        rows[PUBLIC_RESULT] = {'source': public_path, 'bytes': len(projection), 'sha256': sha(projection),
                               'kind': 'PUBLIC_FIELDS_PROJECTION_NOT_RAW_STDOUT'}
    write_new(os.path.join(attempt, 'retained.json'), json_bytes(rows))
    return {'state': 'RETAINED', 'files': sorted(rows)}


# ------------------------------------------------------------------ read-only entries

def validate_cli(repo, commit, attempt, out):
    with tempfile.TemporaryDirectory(prefix='bootstrap-') as home:
        _git, top, source, cl = open_source(repo, commit, home)
        physical(attempt)
        need(outside(attempt, top), 'ATTEMPT_INSIDE_REPOSITORY')
        need(type(out) is str and os.path.isabs(out) and not os.path.lexists(out), 'OUT_EXISTS')
        real = os.path.join(os.path.realpath(os.path.dirname(out)), os.path.basename(out))
        need(os.path.isdir(os.path.dirname(real)), 'OUT_PARENT_MISSING')
        need(outside(real, attempt), 'OUT_INSIDE_ATTEMPT')
        need(outside(real, top), 'OUT_INSIDE_REPOSITORY')
        authority, raw = validate(attempt, source, cl)
        write_new(real, raw)
        return {'state': 'VALIDATED_NOT_ADMISSION', 'authority': real, 'authority_sha256': sha(raw),
                **{k: authority[k] for k in ('commit', 'tree', 'job', 'packet_seal', 'context_seal')},
                'unit': authority['unit'], 'unit_population_basis': authority['unit_population_basis']}


def check_prepared_cli(repo, commit, attempt):
    with tempfile.TemporaryDirectory(prefix='bootstrap-') as home:
        git, top, source, cl = open_source(repo, commit, home)
        need(git.ref('refs/heads/' + BRANCH) == commit, 'BRANCH_NOT_AT_COMMIT')
        physical(attempt)
        need(outside(attempt, top), 'ATTEMPT_INSIDE_REPOSITORY')
        need(not os.path.lexists(os.path.join(attempt, 'submit-intent.json')), 'SUBMIT_ONCE')
        _intent, prepared = check_prepared(attempt, source, cl, {})
        return {'state': 'PREPARED_CHECKED_NOT_SUBMITTED', 'commit': commit, 'packet_seal': prepared['packet_seal'],
                'context_seal': prepared['context_seal'], 'argv_sha256': sha(json_bytes(prepared['argv']))}


def render_cli(repo, commit):
    with tempfile.TemporaryDirectory(prefix='bootstrap-') as home:
        _git, _top, source, cl = open_source(repo, commit, home)
        manifest = source_manifest(source)
        for name in BASE_HELPERS:
            need('docker/' + name in manifest, 'SOURCE_HELPER_MISSING:' + name)
        return {'state': 'RENDER_PREVIEW_NO_BUNDLE', 'commit': commit, 'tree': source['tree'],
                'source_file_count': len(manifest), 'source_map_sha256': sha(json_bytes(manifest)),
                'templates': {n: sha(r) for n, r in sorted(cl['templates'].items())},
                'policy_sha256': cl['policy_sha256'], 'validator_sha256': cl['self_sha256'], 'job_name': job_name(commit)}


MODES = {
    'render': ({'--repo', '--commit'}, set()),
    'prepare': ({'--repo', '--commit', '--attempt'}, {'--apply'}),
    'check-prepared': ({'--repo', '--commit', '--attempt'}, set()),
    'submit': ({'--repo', '--commit', '--attempt'}, {'--apply'}),
    'collect': ({'--attempt', '--phase'}, set()),
    'retain': ({'--attempt'}, set()),
    'validate': ({'--repo', '--commit', '--attempt', '--out'}, set()),
}


def parse(argv):
    need(len(argv) >= 1 and argv[0] in MODES, 'ARGV')
    valued, flags = MODES[argv[0]]
    opts, rest = {}, argv[1:]
    while rest:
        flag = rest.pop(0)
        need(flag not in opts, 'ARGV')
        if flag in flags:
            opts[flag] = True
        else:
            need(flag in valued and rest, 'ARGV')
            opts[flag] = rest.pop(0)
    need(valued <= set(opts) and flags <= set(opts), 'ARGV')
    return argv[0], opts


def main(argv, write=sys.stdout.write):
    try:
        mode, o = parse(argv)
    except Refused as refused:
        write(json.dumps({'status': 'REFUSED', 'code': str(refused)}) + '\n')
        return 2
    if mode == 'render':
        out = render_cli(o['--repo'], o['--commit'])
    elif mode == 'prepare':
        out = prepare(o['--repo'], o['--commit'], o['--attempt'])
    elif mode == 'check-prepared':
        out = check_prepared_cli(o['--repo'], o['--commit'], o['--attempt'])
    elif mode == 'submit':
        out = submit(o['--repo'], o['--commit'], o['--attempt'])
    elif mode == 'collect':
        out = collect(o['--attempt'], o['--phase'])
    elif mode == 'retain':
        out = retain(o['--attempt'])
    else:
        out = validate_cli(o['--repo'], o['--commit'], o['--attempt'], o['--out'])
    write(json.dumps(out, sort_keys=True) + '\n')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Refused as refused:
        sys.stdout.write(json.dumps({'status': 'REFUSED', 'code': str(refused)}) + '\n')
        sys.exit(3)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.stdout.write(json.dumps({'status': 'REFUSED', 'code': 'ERROR:' + type(error).__name__}) + '\n')
        sys.exit(4)
