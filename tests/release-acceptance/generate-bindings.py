#!/usr/bin/python3
"""Commit-derived R binding generator for the checked-in test2 release-acceptance route.

Takes one full 40-hex commit, validates it with read-only Git, and derives every Source identity the
R66 rebind builder needs from that commit alone: tree, tracked file/mode/content-hash inventory and
count (the Source map), the R native wrapper, the R lane plan and Source pins, and through the R66
rebind_builder algorithms (executed from the bytes committed at that commit) the R capsule, kit
derivative and manifests, and any binding/vector/admission proposal the explicit inputs allow.

Modes (no other mode exists; no mode runs native, Docker, SSH, capture, staging or a job):
  generate --repo REPO --commit HEX40 --out NEW_DIR [--decisions FILE] [--bootstrap-attempt DIR]
      Data-only. Reads Git objects and the committed acceptance closure; writes NEW_DIR once. Its
      source/<source_dir>/source-inputs.json is the one file native qualification binds by inode.
  observe  (generate's flags) [--dev2-facts DIR] [--test2-observation FILE]
      Same as generate, plus ingestion of what the checked-in observers produced under their own MI
      admission: the dev2 receipt directory (argv.json, exit, stderr, stdout) of the current R59
      trusted-admin-configured-v1 collector (M-qualification-a53d8130-r59/collector.py --capture), and
      the stdout of M-test2-current-a53d8130-v2/mi-qualify.py observe. This program never runs an
      observer; it validates each against the committed observer's route and schema.
  qualify-native --repo REPO --commit HEX40 --generation DIR --evidence FILE --out NEW_FILE
      Native qualification producer (committed native-qualify.py over the generation's own R wrapper
      run-native.py): binds bun/git/tar/ssh/scp and DIR's existing source-inputs.json by dev/ino/uid/
      nlink/mode and sha256 plus the Source identity, then passes the wrapper's verify_inputs. Reads only.
  attach-native --repo REPO --commit HEX40 --generation DIR --native-acceptance FILE
      Re-derives DIR, then rewrites DIR in place with the native acceptance attached. The qualified
      source-inputs.json is neither recreated nor moved; its inode is checked before and after.
  admit    --repo REPO --commit HEX40 --generation DIR --decisions FILE --out NEW_DIR
      Re-derives the selected generation DIR from its recorded inputs, refuses unless every byte in DIR
      is reproduced, then adds only the MI decisions (approval reference, recovery choice) and writes the
      admission proposal to NEW_DIR.
  prove    --repo REPO --commit HEX40 --generation DIR --admission DIR --test2-current DIR
           --semantic-review FILE --user-permission FILE --out NEW_DIR
      Re-derives the generation and the admission, then runs the committed prove.py over the actual
      test2/R-test2-current-r68/observe.py receipt (argv.json, exit, stderr, stdout), Root's semantic
      review decision, MI's User-permission selection and the generation's own derived run identity
      (source/run-identity.json), and writes the seven <kind>.proof.json records plus provenance.json to
      NEW_DIR. No field is typed.
  seal     --repo REPO --commit HEX40 --generation DIR --admission DIR --proofs DIR
      Re-derives the generation and the admission byte for byte, validates the seven proof records and
      their MI/Root review decisions (committed seal.py), re-runs prove.py on the inputs provenance.json
      records and requires every proof byte for byte, and writes the sealed R kit and the accepted
      binding to DIR.sealed, the kit root and binding path the admitted vectors already name. Missing
      proofs or decisions leave it HELD and write nothing.
  pin-observer-successor --repo REPO
      Finite in-tree pin step for the test2 observer's root-bound successor (OBSERVE_SUCCESSOR_DIR): writes
      its manifest.json and SHA256SUMS over the checked-in, unrendered members, and its case-map rows in
      test2/check-map.json and check-map.md. Reads no Git object and runs no observer, render or check.

The R wrapper's run-native.py fields come from evidence, never from typed values:
  AUTHORITY/AUTH_PIN  the record the committed bootstrap.py validator writes over the retained exact-R
                      bootstrap attempt (--bootstrap-attempt), re-validated here;
  EXPECTED            that record's job, packet_seal and context_seal;
  SOURCE              the frozen work tree --repo, only when its HEAD is the commit;
  NATIVE/NATIVE_PIN   the native qualification acceptance file (attach-native), checked against the
                      run-native.py admit() predicate and the verify_inputs binding set;
  START/END           the MI window decision (decisions.window), an explicit UTC interval, no default.
The release receipt is derived from Git (package version, annotated local tag, Release subject) and is
not publish state. Kit root/preseal manifest, binding path and operator Python derive from the output
directory, the generated kit and the dev2 observation.

Nothing generate, observe or admit writes is acceptance: all seven sealed authority statuses stay
UNESTABLISHED and every operational verb stays HELD until seal validates real proofs and actual review
decisions. Outputs lie outside the repository work tree, so the commit never contains its own outputs
(no hash cycle); pin-observer-successor alone writes in the tree, and only the successor pins and map rows.
"""
import datetime
import hashlib
import json
import os
import re
import shutil
import stat as statmod
import subprocess
import sys
import tempfile

ROUTE = 'tests/release-acceptance'
SELF = ROUTE + '/generate-bindings.py'
BOOTSTRAP = ROUTE + '/bootstrap.py'
TEST2 = ROUTE + '/test2'
KIT_DIR = 'M-native-recovery-a53d8130-r66'
M_SOURCE_DIR = 'M-native-a53d8130-v2'
QUAL_DIR = 'M-qualification-a53d8130-r59'
FACTS_DIR = 'M-recovery-facts-a53d8130-v3'
OBSERVE_DIR = 'M-test2-current-a53d8130-v2'
# The observer's versioned, root-bound successor (origin OBSERVE_DIR, which stays byte-identical). Its argv
# templates name mi-qualify.py only as OBSERVE_SUCCESSOR_MEMBER; its render-argv.py binds that member to the
# packet's physical folder at run time. pin-observer-successor writes its pins and its case-map rows.
OBSERVE_SUCCESSOR_DIR = 'M-test2-current-a53d8130-v3-root-bound'
OBSERVE_SUCCESSOR_TEMPLATES = ('mi-check.argv.json', 'mi-observe.argv.json')
OBSERVE_SUCCESSOR_STEPS = ('mi-qualify.py', 'render-argv.py', 'check-fakes.py')
OBSERVE_SUCCESSOR_MEMBER = '{PACKET_ROOT}/mi-qualify.py'
OBSERVE_SUCCESSOR_PINS = ('manifest.json', 'SHA256SUMS')
OBSERVE_SUCCESSOR_RUNNER = 'test2-observer-root-bound'
OBSERVE_SUCCESSOR_RUNNERS = (('test2-observer-fakes', 'check-fakes.py'), ('test2-observer-static', 'mi-qualify.py'))
# Each runs once in the successor's check-fakes.py over both templates (check and observe), against the argv
# rendered for the packet's own physical folder; the receipt lists them as root_bound_controls.
OBSERVE_SUCCESSOR_CONTROLS = (
    ('wrong-full-path', 'the argv rendered for another full root, with the same flags and arguments, fails exact '
                        'full-argv equality'),
    ('same-basename-elsewhere', 'the argv rendered for a folder of the same name under another parent (same '
                                'mi-qualify.py basename and suffix) fails exact full-argv equality'),
    ('unrendered-argv', 'the checked-in template, with its {PACKET_ROOT} member, fails exact full-argv equality'),
    ('partially-rendered-argv', 'a template with only the placeholder name replaced (braces kept) or with only the '
                                'packet folder name rendered (a relative path) fails exact full-argv equality'),
    ('wrong-flag', '-E in place of -I, and -S in place of -B, each fail exact full-argv equality'),
    ('missing-flag', 'dropping -I, and dropping -B, each fail exact full-argv equality'),
    ('extra-argument', 'an appended argument, and a repeated first argument, each fail exact full-argv equality'),
    ('missing-argument', 'dropping the last argument, and dropping every argument, each fail exact full-argv equality'),
    ('reordered-arguments', 'swapping -I and -B, and swapping the mi-qualify.py path with the first argument, each '
                            'fail exact full-argv equality'),
)
CHECK_MAP_MAX = 1 << 20
CHECK_MAP_MD_HEADING = '## test2 observer successor'
CHECK_MAP_MD_BEFORE = '## Map integrity'
HEX40 = re.compile(r'[0-9a-f]{40}')
HEX64 = re.compile(r'[0-9a-f]{64}')
HEX64_ANY = re.compile(r'[0-9a-f]{64}')
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
WINDOW_TIME = re.compile(r'([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z')
VERSION = re.compile(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?')
INPUT_MAX = 65536
GENERATION_MAX = 1 << 22
BLOB_MAX = 64 << 20
TOTAL_MAX = 1 << 30
GIT_TIMEOUT_S = 300
BLOB_MODES = ('100644', '100755')
GENERATION_KIND = 'COMMIT_DERIVED_UNADMITTED_NOT_ACCEPTANCE'
ADMISSION_KIND = 'SELECTED_GENERATION_ADMISSION_PROPOSAL_UNADMITTED_NOT_SEALED'
RELEASE_RECEIPT_SCHEMA = 'git-mechanical-release-receipt-v1'
AUTHORITY_NAME = 'R-bootstrap-{c8}.authority.json'
NATIVE_NAME = 'native-qualification.accepted.json'
BINDING_NAME = 'accepted-binding.json'
SEAL = ROUTE + '/seal.py'
NATIVE_QUALIFY = ROUTE + '/native-qualify.py'
PROVE = ROUTE + '/prove.py'
TEST2_CURRENT = TEST2 + '/R-test2-current-r68/observe.py'
BUILDER = TEST2 + '/R-bindings-r66/rebind_builder.py'
# The sealed kit and accepted binding live beside the generation, so the generation stays reproducible.
SEALED_SUFFIX = '.sealed'
COLLECTOR = TEST2 + '/' + QUAL_DIR + '/collector.py'
COLLECTOR_POLICY = 'trusted-admin-configured-v1'
# The retired R53/R56 route: the v3 observer and its ADMIN-DOMAIN attestation flag or policy name.
LEGACY_MARKERS = ('--attest-admin-domain-v1', 'capture-facts.py', 'ADMIN-DOMAIN')
DEV2_RECEIPT_FILES = ('argv.json', 'exit', 'stderr', 'stdout')
DEV2_STDOUT_MAX = 32768
DEV2_KEYS = {'kind', 'accepted', 'native_admission', 'status', 'dev2', 'tools', 'old_capture'}
NATIVE_TOOL_ROLES = ('bun', 'git', 'tar', 'ssh', 'scp')
NATIVE_KEYS = {'accepted', 'commit', 'tree', 'source', 'output', 'external_evidence', 'source_identity', 'bindings'}

# Finite reviewed catalogue for the R native wrapper (M-native-a53d8130-v2/run-native.py): exact
# context template and expected count. Every other byte stays identical (round trip enforced).
WRAPPER_CATALOGUE = (
    ("\nAUTH_PIN = {auth_pin}\n", 1),
    ("\nNATIVE_PIN = {native_pin}\n", 1),
    ("HERE = Path('{here}')", 1),
    ("AUTHORITY = HERE.parent / '{authority_name}'", 1),
    ("SOURCE = Path('{source}')", 1),
    ("OUTPUT = HERE / 'collab1-full-{run_tag}-attempt1'", 1),
    ("COMMIT = '{commit}'", 1),
    ("TREE = '{tree}'", 1),
    ("job='{job}',", 1),
    ("packet_seal='{packet_seal}',", 1),
    ("context_seal='{context_seal}',", 1),
    ("\nSTART = datetime.datetime({start}, tzinfo", 1),
    ("\nEND = datetime.datetime({end}, tzinfo", 1),
    ("len(files) == {count}", 1),
)
# Where each wrapper field comes from while it still holds its M value.
WRAPPER_UNRESOLVED = {
    'wrapper.authority': '--bootstrap-attempt: retained exact-R bootstrap attempt the committed bootstrap.py validates',
    'wrapper.expected': '--bootstrap-attempt: job, packet_seal and context_seal of that validated record',
    'wrapper.window': 'decisions.window: MI-decided R native window (explicit UTC start_utc/end_utc)',
    'wrapper.source': '--repo: the frozen work tree checked out at the commit (its HEAD must equal the commit)',
    'wrapper.native': 'qualify-native then attach-native: R native qualification binding this generation\'s source-inputs.json',
}
# Lifted from run-native.py admit(): the native acceptance must carry each of these, non-empty.
EXTERNAL_EVIDENCE = ('source_exact_M', 'physical_host_separation', 'drain_and_residual_stop', 'operator_route',
                     'whole_run_window_and_cleanup_plan')
# Lane plan and Source pins (M-qualification-a53d8130-r59): catalogue rows over their exact text.
LANE_CATALOGUE = (('"source": "source-pins.json (commit {c8}, tree {t8}):', 1),)
PINS_CATALOGUE = (('"commit": "{commit}"', 1), ('"tree": "{tree}"', 1), ('"archive": "{archive}"', 1),
                  ('"scripts/sched-lanes/collab1-part.ts": "{collab_part}"', 1))
PIN_GROUPS = ('files', 'audited_dependency_files', 'swept_helper_files')
# The one reviewed pinned-Source change: the optional supplied-suffix seam in runCollabPart (lines 22-55;
# the lane plan's collab1-part.ts:17 citation is unchanged). Exactly these R bytes are accepted for that
# path; any other change to any pinned file still withholds the lane plan.
REVIEWED_PIN_CHANGES = {'scripts/sched-lanes/collab1-part.ts': (
    '2f076fdb0bd9fd1075550590e5d914d96149b142a3ad38e6c19c36be50c1989f',
    '0900ad863c95e6228f3444d5fd1ad4cf4cc9491dcad928a1081283343145e3fa')}
# Run identity: the collab1 remote suffix is derived, not drawn at launch, from the commit and the nonce of
# the validated bootstrap authority (which exists before this generation), so it is fixed before the kit,
# binding, vectors, proofs and seal that name it. treeHash is the Source treeDigest ('cscb-tree-v2') of the
# commit as runCollabPart's archiveCommit extracts it, measured from an actual local extraction under the caller's
# current profile (see archived_tree_digest); the kit refuses any transfer whose saved Source record differs.
RUN_IDENTITY_SCHEMA = 'r68-run-identity-v1'
RUN_IDENTITY_NAME = 'source/run-identity.json'
RUN_SUFFIX_TAG = b'cscb-r68-run-suffix-v1\0'
ARCHIVE_MAX = 128 * 1024 ** 2
ARCHIVE_TIMEOUT_S = 120
R_ARCHIVE = 'GIT_COMMIT_BLOBS_READ_BY_GENERATE_BINDINGS'
# Decisions per mode. Everything else is derived or observed and refused when typed.
DECISION_KEYS = {'window': {'start_utc', 'end_utc'}}
ADMIT_DECISION_KEYS = {'mi': {'approval_reference_identifier', 'recovery_after_window_end'}}
DERIVED_SECTIONS = ('source', 'originals', 'kit', 'operator', 'binding_values', 'wrapper', 'authority', 'expected')
class Refused(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise Refused(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class Git:
    """Read-only Git object access for one repository; no command here writes refs, index or tree."""

    def __init__(self, repo, home):
        found = shutil.which('git', path='/usr/bin:/bin:/usr/local/bin')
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
        tree = self.run(['rev-parse', '--verify', '--end-of-options', commit + '^{tree}']).decode().strip()
        need(HEX40.fullmatch(tree) is not None, 'MALFORMED:tree')
        return tree

    def has_commit(self, commit):
        done = subprocess.run(self.argv0 + ['cat-file', '-e', commit + '^{commit}'], capture_output=True,
                              env=self.env, timeout=GIT_TIMEOUT_S, shell=False)
        return done.returncode == 0

    def entries(self, commit):
        raw = self.run(['ls-tree', '-r', '-z', '--full-tree', commit])
        out = []
        for item in raw.split(b'\0'):
            if not item:
                continue
            meta, _, path = item.partition(b'\t')
            mode, kind, oid = meta.decode('ascii').split(' ')
            need(kind == 'blob' and mode in BLOB_MODES, 'UNSUPPORTED_TREE_ENTRY')
            try:
                name = path.decode('utf-8')
            except UnicodeDecodeError:
                raise Refused('UNSUPPORTED_PATH_ENCODING')
            out.append((name, mode, oid))
        need(out, 'EMPTY_TREE')
        return out

    def blobs(self, oids):
        """Return {oid: bytes} via one cat-file --batch call, bounded per blob and in total."""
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


def source_map(commit, tree, entries, blobs):
    """The Source map format of M-native-a53d8130-v2/source-inputs.json (reproduces its b4bd1f92 bytes
    from Git at a53d8130)."""
    files = {name: {'bytes': len(blobs[oid]), 'mode': mode, 'sha256': sha(blobs[oid])} for name, mode, oid in entries}
    return (json.dumps({'commit': commit, 'files': files, 'tree': tree}, indent=2, sort_keys=True) + '\n').encode()


def substitute(text, rows, old, new, label):
    """Strict catalogue substitution: each M context occurs exactly count times before, the R context
    exactly count times after, and reversing only those contexts restores the exact M bytes."""
    out = text
    for template, count in rows:
        before, after = template.format(**old), template.format(**new)
        if before == after:
            # A role whose R value equals M (a file count may) keeps its context; only its count is checked.
            need(out.count(before) == count, 'CATALOGUE_COUNT:%s:%s' % (label, template))
            continue
        need(text.count(after) == 0, 'R_LITERAL_PREEXISTS:%s:%s' % (label, template))
        need(out.count(before) == count, 'CATALOGUE_COUNT:%s:%s' % (label, template))
        out = out.replace(before, after)
        need(out.count(after) == count, 'CATALOGUE_RESULT:%s:%s' % (label, template))
    back = out
    for template, _count in rows:
        back = back.replace(template.format(**new), template.format(**old))
    need(back == text, 'NONBINDING_CHANGED:' + label)
    return out


def load_builder(closure):
    path = os.path.join(closure, TEST2, 'R-bindings-r66', 'rebind_builder.py')
    with open(path, 'rb') as handle:
        raw = handle.read()
    scope = {'__name__': 'generate_bindings_builder', '__file__': path}
    exec(compile(raw, path, 'exec'), scope)
    return scope, raw


def stable_references(doc, closure, source_path):
    """The builder runs from this invocation's scratch closure, so its m_references paths start with that scratch
    copy of the test2 tree. Serialized plans must not depend on the scratch name, so that prefix is rebased onto the
    same committed layout in the frozen Source, or the logical '/<test2>' root (as blob_scope gives) without one.
    Only m_references changes; any reference outside the scratch tree is left as is."""
    scratch = os.path.join(closure, TEST2)
    stable = os.path.join(source_path, TEST2) if source_path is not None else '/' + TEST2

    def rebase(value):
        if type(value) is dict:
            return {k: rebase(v) for k, v in value.items()}
        if type(value) is list:
            return [rebase(v) for v in value]
        if type(value) is str and (value == scratch or value.startswith(scratch + '/')):
            return stable + value[len(scratch):]
        return value

    return dict(doc, m_references=rebase(doc['m_references']))


def read_input(path, label):
    need(type(path) is str and os.path.isabs(path), 'MALFORMED:' + label)
    with open(path, 'rb') as handle:
        raw = handle.read(INPUT_MAX + 1)
    need(len(raw) <= INPUT_MAX, 'OVERSIZE_INPUT:' + label)
    return raw


def decisions_record(raw, keys=DECISION_KEYS, other=ADMIT_DECISION_KEYS):
    """MI decisions only. Anything the generator derives (Source identity, release receipt, bootstrap
    authority, kit pins, paths) or observes (binding_values) is refused, so no derived value can be typed
    in. Window decisions belong to generate/observe, MI approval decisions to admit."""
    try:
        doc = json.loads(raw, object_pairs_hook=unique_object)
    except Refused:
        raise
    except ValueError:
        raise Refused('MALFORMED:decisions')
    need(type(doc) is dict, 'MALFORMED:decisions')
    need(not ({'binding_values', 'phase', 'schema', 'fixture', 'expected_binding_sha256'} & set(doc)),
         'TYPED_DERIVED_INPUT')
    for section, value in doc.items():
        need(section not in DERIVED_SECTIONS, 'TYPED_DERIVED_INPUT:' + str(section))
        need(section not in other, 'DECISION_IN_WRONG_MODE:' + str(section))
        need(section in keys and type(value) is dict, 'MALFORMED:decisions.' + str(section))
        need(set(value) <= keys[section], 'TYPED_DERIVED_INPUT:' + section)
    return doc


def unique_object(pairs):
    out = {}
    for key, value in pairs:
        need(key not in out, 'DUPLICATE_JSON_KEY')
        out[key] = value
    return out

def dev2_receipt(path):
    """The MI receipt directory of one collector run (argv.json written before the run, then exit,
    stderr, stdout) as one canonical byte string, so its fingerprint covers the route and the output."""
    need(type(path) is str and os.path.isabs(path) and os.path.realpath(path) == path and os.path.isdir(path),
         'MALFORMED:dev2-facts')
    need(sorted(os.listdir(path)) == list(DEV2_RECEIPT_FILES), 'DEV2_RECEIPT_POPULATION')
    parts = {}
    for name in DEV2_RECEIPT_FILES:
        full = os.path.join(path, name)
        need(os.path.isfile(full) and not os.path.islink(full), 'DEV2_RECEIPT_POPULATION')
        try:
            parts[name] = read_input(full, 'dev2-facts.' + name).decode('utf-8')
        except UnicodeDecodeError:
            raise Refused('MALFORMED:dev2-facts.' + name)
    return json.dumps(parts, sort_keys=True, ensure_ascii=True).encode()


def dev2_route(closure_files, receipt, source_path, m_source_map_sha256):
    """The current R59 route only: the exact collector argv from the frozen Source, exit 0, empty stderr,
    the committed collector under its sealed trusted-admin-configured-v1 manifest, and the collector's
    own old-capture binding. The retired ADMIN-DOMAIN route is refused by name."""
    need(not any(m in receipt['argv.json'] or m in receipt['stdout'] for m in LEGACY_MARKERS), 'LEGACY_ATTESTATION_ROUTE')
    try:
        argv = json.loads(receipt['argv.json'], object_pairs_hook=unique_object)
    except ValueError:
        raise Refused('MALFORMED:dev2-facts.argv')
    need(source_path is not None, 'DEV2_NEEDS_FROZEN_SOURCE')
    need(argv == ['/usr/bin/python3', '-I', '-S', '-B', os.path.join(source_path, COLLECTOR), '--capture'], 'DEV2_ROUTE:argv')
    need(receipt['exit'] == '0\n' and receipt['stderr'] == '', 'DEV2_ROUTE:exit')
    named = os.path.join(source_path, COLLECTOR)
    need(os.path.isfile(named) and not os.path.islink(named), 'DEV2_ROUTE:collector_bytes')
    with open(named, 'rb') as handle:
        need(handle.read(BLOB_MAX + 1) == closure_files[COLLECTOR], 'DEV2_ROUTE:collector_bytes')
    manifest = json.loads(closure_files[TEST2 + '/' + QUAL_DIR + '/manifest.json'])
    collector_sha256 = sha(closure_files[COLLECTOR])
    kit = json.loads(closure_files[TEST2 + '/' + KIT_DIR + '/manifest.json'])
    need(manifest.get('policy') == COLLECTOR_POLICY and manifest['members'].get('collector.py') == collector_sha256
         and kit['frozen'].get('r59_collector_sha256') == collector_sha256, 'DEV2_ROUTE:policy')
    stdout = receipt['stdout']
    need(len(stdout.encode()) <= DEV2_STDOUT_MAX and stdout.endswith('\n') and stdout.count('\n') == 1,
         'OBSERVATION_SHAPE:dev2')
    try:
        doc = json.loads(stdout, object_pairs_hook=unique_object)
    except ValueError:
        raise Refused('OBSERVATION_SHAPE:dev2')
    need(type(doc) is dict and set(doc) == DEV2_KEYS, 'OBSERVATION_SHAPE:dev2')
    tools = doc['tools']
    need(type(tools) is dict and set(tools) == {'python', 'ssh', 'bash'} and all(
        type(t) is dict and set(t) == {'path', 'identity', 'sha256'} and type(t['identity']) is list
        and len(t['identity']) == 5 and all(type(v) is int for v in t['identity']) for t in tools.values()),
        'OBSERVATION_SHAPE:dev2.tools')
    old = doc['old_capture']
    bindings = old.get('bindings') if type(old) is dict else None
    need(type(old) is dict and old.get('kind') == 'DATA_ONLY_NOT_ACCEPTANCE' and type(bindings) is dict
         and bindings.get('ssh') == tools['ssh'] and type(bindings.get('source_map')) is dict
         and bindings['source_map'].get('sha256') == m_source_map_sha256, 'DEV2_ROUTE:binding')
    return doc, {'observer': COLLECTOR, 'observer_sha256': collector_sha256, 'policy': COLLECTOR_POLICY,
                 'stdout_sha256': sha(stdout.encode()), 'argv': argv}


def observation_values(closure, dev2_raw, test2_raw, closure_files=None, source_path=None, m_source_map_sha256=None):
    """Validate observer output against the committed observers' own routes and schemas and derive the
    binding values they carry plus their fingerprints. Never runs an observer."""
    values, prints = {}, {}
    if dev2_raw is not None:
        doc, route = dev2_route(closure_files, json.loads(dev2_raw), source_path, m_source_map_sha256)
        need(type(doc) is dict and doc.get('kind') == 'DATA_ONLY_NOT_ADMISSION' and doc.get('status') == 'UNACCEPTED'
             and doc.get('accepted') is None and doc.get('native_admission') is None, 'OBSERVATION_SHAPE:dev2')
        dev2 = doc.get('dev2')
        need(type(dev2) is dict and set(dev2) == {'hostname', 'account', 'uid', 'boot'} and dev2['account'] == 'horde'
             and dev2['uid'] == 1000 and type(dev2['boot']) is str and UUID.fullmatch(dev2['boot']), 'OBSERVATION_SHAPE:dev2')
        values['dev2'] = {'hostname': dev2['hostname'], 'boot': dev2['boot']}
        tools = doc.get('tools')
        need(type(tools) is dict, 'OBSERVATION_SHAPE:dev2.tools')
        picked = {}
        for role in ('python', 'ssh', 'bash'):
            fact = tools.get(role)
            if fact is not None:
                need(type(fact) is dict and type(fact.get('path')) is str and type(fact.get('sha256')) is str
                     and HEX64.fullmatch(fact['sha256']), 'OBSERVATION_SHAPE:dev2.tools.' + role)
                picked[role] = {'path': fact['path'], 'sha256': fact['sha256']}
        if picked:
            values['tools'] = picked
        prints['dev2_facts'] = dict(route, receipt_sha256=sha(dev2_raw), bytes=len(dev2_raw))
    if test2_raw is not None:
        need(test2_raw.endswith(b'\n') and test2_raw.count(b'\n') == 1, 'OBSERVATION_SHAPE:test2')
        doc = json.loads(test2_raw)
        program = os.path.join(closure, TEST2, OBSERVE_DIR, 'remote-observe.py')
        scope = {'__name__': 'generate_bindings_observe_schema', '__file__': program}
        exec(compile(open(program, 'rb').read(), program, 'exec'), scope)
        scope['validate'](doc)
        need(doc['state'] == 'OBSERVED_DATA_ONLY' and doc['host'] is not None, 'OBSERVATION_STATE:test2')
        values['test2_boot'] = doc['host']['boot_uuid']
        # Only the host boot is consumed. The observer's fixed path targets are the reviewed M-residue
        # absence checks, never R-current evidence.
        prints['test2_observation'] = {'sha256': sha(test2_raw), 'bytes': len(test2_raw),
                                       'observer': TEST2 + '/' + OBSERVE_DIR + '/remote-observe.py',
                                       'observer_sha256': sha(open(program, 'rb').read()),
                                       'consumed': ['host.boot_uuid'],
                                       'path_targets': 'M_RESIDUE_ABSENCE_CHECKS_NOT_R_EVIDENCE'}
    return values, prints



def outside(path, top):
    top = os.path.realpath(top)
    return path != top and not path.startswith(top + os.sep)


def out_dir_ok(out, repo_top, existing=False):
    need(type(out) is str and os.path.isabs(out), 'MALFORMED:out')
    if existing:
        need(os.path.isdir(out) and not os.path.islink(out) and os.path.realpath(out) == out, 'GENERATION_NOT_PHYSICAL')
    else:
        need(not os.path.lexists(out), 'OUT_EXISTS')
    parent = os.path.realpath(os.path.dirname(out))
    need(os.path.isdir(parent), 'OUT_PARENT_MISSING')
    real = os.path.join(parent, os.path.basename(out))
    need(outside(real, repo_top), 'OUT_INSIDE_REPOSITORY')
    return real


def write_tree(root, files):
    os.mkdir(root, 0o755)
    for rel in sorted(files):
        path = os.path.join(root, rel)
        os.makedirs(os.path.dirname(path), mode=0o755, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        with os.fdopen(fd, 'wb') as handle:
            handle.write(files[rel])


def attach_tree(root, files, keep, native):
    """Rewrite one generation in place: every changed file but `keep` is replaced through a
    same-directory temporary name; `keep` (the qualified source map) stays the same inode and bytes."""
    prior = read_tree(root)
    need(set(prior) <= set(files), 'ATTACH_DROPS_FILES')
    need(prior.get(keep) == files[keep], 'ATTACH_SOURCE_MAP_CHANGED')
    path = os.path.join(root, keep)
    held, _raw = held_source_map(path)
    need(held == native['bindings']['source_map']['identity'], 'NATIVE_ACCEPTANCE:source_map_identity')
    for rel in sorted(files):
        if rel == keep or prior.get(rel) == files[rel]:
            continue
        target = os.path.join(root, rel)
        os.makedirs(os.path.dirname(target), mode=0o755, exist_ok=True)
        temp = os.path.join(os.path.dirname(target), '.attach-' + os.path.basename(target))
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        with os.fdopen(fd, 'wb') as handle:
            handle.write(files[rel])
        os.replace(temp, target)
    after, raw = held_source_map(path)
    need(after == held and raw == files[keep], 'ATTACH_SOURCE_MAP_MOVED')
    need(read_tree(root) == files, 'ATTACH_NOT_REPRODUCED')


def read_tree(root):
    """Every regular file under one generation directory; links and other types are refused."""
    files = {}
    for top, dirs, names in os.walk(root):
        for name in dirs:
            need(not os.path.islink(os.path.join(top, name)), 'GENERATION_NOT_PHYSICAL')
        for name in names:
            path = os.path.join(top, name)
            need(not os.path.islink(path) and os.path.isfile(path), 'GENERATION_NOT_PHYSICAL')
            with open(path, 'rb') as handle:
                raw = handle.read(TOTAL_MAX + 1)
            need(len(raw) <= TOTAL_MAX, 'OVERSIZE_INPUT:generation')
            files[os.path.relpath(path, root)] = raw
    return files


def load_bootstrap(closure):
    path = os.path.join(closure, BOOTSTRAP)
    with open(path, 'rb') as handle:
        raw = handle.read()
    scope = {'__name__': 'generate_bindings_bootstrap', '__file__': path}
    exec(compile(raw, path, 'exec'), scope)
    return scope, raw


def bootstrap_authority(closure, closure_files, source, attempt, top, real_out):
    """Re-run the committed exact-R bootstrap validator over one retained attempt. Its record is the
    only AUTHORITY the R wrapper names; EXPECTED is that record's run-native.py keys."""
    need(type(attempt) is str and os.path.isabs(attempt) and os.path.realpath(attempt) == attempt
         and os.path.isdir(attempt), 'MALFORMED:bootstrap-attempt')
    need(outside(attempt, top), 'BOOTSTRAP_ATTEMPT_INSIDE_REPOSITORY')
    need(outside(real_out, attempt) and outside(attempt, real_out), 'BOOTSTRAP_ATTEMPT_OVERLAPS_OUT')
    need(BOOTSTRAP in closure_files, 'BOOTSTRAP_VALIDATOR_NOT_AT_COMMIT')
    bs, raw = load_bootstrap(closure)
    need(raw == closure_files[BOOTSTRAP], 'BOOTSTRAP_VALIDATOR_NOT_AT_COMMIT')
    try:
        cl = bs['closure'](source, raw)
        authority, authority_raw = bs['validate'](attempt, source, cl)
    except bs['Refused'] as refused:
        raise Refused('BOOTSTRAP:' + str(refused))
    expected = bs['expected_of'](authority)
    need(expected['accepted'] is True and expected['commit'] == source['commit'] and expected['tree'] == source['tree']
         and expected['ordered_M_provenance_credit'] is True and expected['full_unit_credit'] is True
         and authority.get('kind') == bs['AUTHORITY_KIND'] and authority['validator']['sha256'] == sha(raw)
         and type(expected['job']) is str and HEX64.fullmatch(expected['packet_seal'])
         and HEX64.fullmatch(expected['context_seal']), 'BOOTSTRAP_AUTHORITY_SHAPE')
    return authority, authority_raw, expected


def utc(text):
    return datetime.datetime.fromisoformat(text.replace('Z', '+00:00'))


def window_literals(window, authority):
    """The MI window as run-native.py START/END literals. Explicit, ordered, after the bootstrap run."""
    need(type(window) is dict and set(window) == {'start_utc', 'end_utc'}, 'MALFORMED:window')
    moments = []
    for key in ('start_utc', 'end_utc'):
        value = window[key]
        match = WINDOW_TIME.fullmatch(value) if type(value) is str else None
        need(match is not None, 'MALFORMED:window.' + key)
        try:
            moments.append(datetime.datetime(*map(int, match.groups()), tzinfo=datetime.timezone.utc))
        except ValueError:
            raise Refused('MALFORMED:window.' + key)
    start, end = moments
    need(start < end, 'MALFORMED:window')
    if authority is not None:
        need(utc(authority['run_ended_at']) <= start, 'WINDOW_BEFORE_BOOTSTRAP')

    def literal(moment):
        parts = [moment.year, moment.month, moment.day, moment.hour, moment.minute]
        return ', '.join(str(p) for p in parts + ([moment.second] if moment.second else []))

    return literal(start), literal(end)


def release_receipt(git, commit, tree, by_path):
    """Mechanical release metadata from Git alone: package version at R, the annotated local tag
    v<version> on R, and R's 'Release v<version>' subject. Not publish state; pack/smoke follow gates."""
    raw = by_path.get('package.json')
    if raw is None:
        return None, 'package.json absent at R'
    try:
        version = json.loads(raw).get('version')
    except (ValueError, AttributeError):
        return None, 'package.json unreadable at R'
    if type(version) is not str or VERSION.fullmatch(version) is None:
        return None, 'package.json version malformed at R'
    tag = 'v' + version
    try:
        kind = git.run(['cat-file', '-t', 'refs/tags/' + tag]).decode().strip()
    except Refused:
        return None, 'local tag %s absent' % tag
    if kind != 'tag':
        return None, 'local tag %s is not annotated' % tag
    head = git.run(['cat-file', 'tag', 'refs/tags/' + tag]).split(b'\n\n', 1)[0].decode('utf-8', 'replace')
    fields = dict(line.split(' ', 1) for line in head.split('\n') if ' ' in line)
    if (fields.get('object'), fields.get('type'), fields.get('tag')) != (commit, 'commit', tag):
        return None, 'local tag %s does not name R' % tag
    tag_object = git.run(['rev-parse', '--verify', '--end-of-options', 'refs/tags/' + tag]).decode().strip()
    body = git.run(['cat-file', 'commit', commit]).split(b'\n\n', 1)
    subject = body[1].decode('utf-8', 'replace').split('\n', 1)[0] if len(body) == 2 else ''
    if subject != 'Release ' + tag:
        return None, 'R subject is not "Release %s"' % tag
    doc = {'schema': RELEASE_RECEIPT_SCHEMA, 'kind': 'MECHANICAL_METADATA_COMMIT_AND_LOCAL_TAG',
           'commit': commit, 'tree': tree, 'version': version, 'tag': tag, 'tag_object': tag_object,
           'subject': subject, 'package_json_sha256': sha(raw),
           'publish_state': None, 'pack_and_smoke': 'FOLLOW_GATES_NOT_INPUTS'}
    return (json.dumps(doc, indent=1, sort_keys=True) + '\n').encode(), None


def file_identity(fd):
    info = os.fstat(fd)
    return [info.st_dev, info.st_ino, info.st_uid, info.st_nlink, info.st_mode & 0o7777]


def held_source_map(path):
    """Held-FD read of the generation's source-inputs.json: (identity, bytes) from one open file."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = file_identity(fd)
        with os.fdopen(os.dup(fd), 'rb') as handle:
            raw = handle.read(TOTAL_MAX + 1)
        need(file_identity(fd) == before, 'NATIVE_ACCEPTANCE:source_map_changed')
        return before, raw
    finally:
        os.close(fd)


def native_acceptance(raw, commit, tree, source_path, output_path, source_map_path=None, smap=None):
    """The run-native.py admit() native predicate plus the binding set its verify_inputs checks, applied
    before the file is pinned. The source map binding must name the generation's existing
    source-inputs.json by its current inode and bytes; the Source identity must be the frozen Source."""
    try:
        doc = json.loads(raw, object_pairs_hook=unique_object)
    except Refused:
        raise
    except ValueError:
        raise Refused('NATIVE_ACCEPTANCE:shape')
    need(type(doc) is dict, 'NATIVE_ACCEPTANCE:shape')
    need(doc.get('accepted') is True and doc.get('commit') == commit and doc.get('tree') == tree,
         'NATIVE_ACCEPTANCE:identity')
    need(doc.get('source') == source_path and doc.get('output') == output_path, 'NATIVE_ACCEPTANCE:paths')
    evidence = doc.get('external_evidence')
    need(type(evidence) is dict and all(type(evidence.get(k)) is str and evidence[k].strip() for k in EXTERNAL_EVIDENCE),
         'NATIVE_ACCEPTANCE:external_evidence')
    need(set(doc) == NATIVE_KEYS, 'NATIVE_ACCEPTANCE:shape')
    bindings = doc['bindings']
    need(type(bindings) is dict and set(bindings) == set(NATIVE_TOOL_ROLES) | {'source_map'}, 'NATIVE_ACCEPTANCE:bindings')
    seen = set()
    for role in NATIVE_TOOL_ROLES + ('source_map',):
        item = bindings[role]
        need(type(item) is dict and set(item) == {'path', 'identity', 'sha256'} and type(item['path']) is str
             and os.path.isabs(item['path']) and item['path'] not in seen and type(item['identity']) is list
             and len(item['identity']) == 5 and all(type(v) is int and v >= 0 for v in item['identity'])
             and type(item['sha256']) is str and HEX64.fullmatch(item['sha256']) is not None,
             'NATIVE_ACCEPTANCE:bindings.' + role)
        seen.add(item['path'])
    sid = doc['source_identity']
    need(type(sid) is list and len(sid) == 2 and all(type(v) is int and v >= 0 for v in sid),
         'NATIVE_ACCEPTANCE:source_identity')
    need(bindings['source_map']['path'] == source_map_path, 'NATIVE_ACCEPTANCE:source_map_path')
    identity, held = held_source_map(source_map_path)
    need(held == smap and bindings['source_map']['sha256'] == sha(smap), 'NATIVE_ACCEPTANCE:source_map_bytes')
    need(bindings['source_map']['identity'] == identity, 'NATIVE_ACCEPTANCE:source_map_identity')
    fd = os.open(source_path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
    finally:
        os.close(fd)
    need([info.st_dev, info.st_ino] == sid, 'NATIVE_ACCEPTANCE:source_identity')
    return doc


def preparation_env(home):
    """Source preparationEnv (scripts/sched-lanes/context.ts:172-174): the caller's PATH unchanged plus a private
    pack HOME/TMPDIR with empty npm config. No other caller variable, configuration or credential reaches the child.
    In this file's own code this is the one caller-environment read: the PATH value, here only, and the result is
    passed only to the git rev-parse, git archive and tar -x children of archived_tree_digest. With PATH unset it
    refuses with RUN_ARCHIVE_PATH_UNSET, so no archive child ever runs without the caller's PATH. Separately, the
    standard tempfile module chooses the generator's own scratch directories from the caller's TMPDIR at the
    tempfile sites that pass no dir=; that location is scratch only, never reaches an output, and appears in a
    child env only as the prefix of a generator-owned work directory (the Git children's HOME and this
    prepare-home)."""
    caller_path = os.environ.get('PATH')
    need(caller_path is not None, 'RUN_ARCHIVE_PATH_UNSET')
    env = {'HOME': home, 'TMPDIR': home, 'npm_config_cache': os.path.join(home, 'npm-cache'),
           'npm_config_userconfig': os.path.join(home, 'empty-user.npmrc'),
           'npm_config_globalconfig': os.path.join(home, 'empty-global.npmrc'), 'PATH': caller_path}
    return env


def archive_command(label, argv, cwd, env, stdin=None):
    """Source command() (context.ts:175-180): argv[0] is found on the child env's PATH, output is bounded to 128 MiB
    and time to 120 s, and the child's output and argv are never echoed."""
    with subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL if stdin is None else subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, shell=False) as child:
        try:
            out, _ = child.communicate(stdin, timeout=ARCHIVE_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            child.kill()
            child.communicate()
            raise Refused('RUN_ARCHIVE_REFUSED:' + label)
    need(child.returncode == 0 and len(out) <= ARCHIVE_MAX, 'RUN_ARCHIVE_REFUSED:' + label)
    return out


def extracted_tree_digest(root, entries, blobs):
    """Source treeDigest (context.ts digest/inventory) over an extracted tree, from the actual lstat modes and bytes:
    'cscb-tree-v2\\0', then per entry in sorted (UTF-16 code unit) pre-order 'd|f\\0rel\\0mode\\0' (st_mode & 0o777 in
    decimal) and, for files, 'size\\0' + bytes + '\\0'. Like Source inventory it refuses a symlink, a non-regular
    file, a hard link or another owner. The extracted files must be exactly the commit's Git blobs."""
    uid = os.getuid()
    digest = hashlib.sha256(b'cscb-tree-v2\0')
    seen = {}

    def visit(path, prefix):
        for name in sorted(os.listdir(path), key=lambda n: n.encode('utf-16-be', 'surrogatepass')):
            full, rel = os.path.join(path, name), prefix + name
            info = os.lstat(full)
            need(not statmod.S_ISLNK(info.st_mode), 'RUN_ARCHIVE_ENTRY')
            mode = str(info.st_mode & 0o777).encode()
            if statmod.S_ISDIR(info.st_mode):
                digest.update(b'd\0' + rel.encode() + b'\0' + mode + b'\0')
                visit(full, rel + '/')
                continue
            need(statmod.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid
                 and info.st_size <= BLOB_MAX, 'RUN_ARCHIVE_ENTRY')
            fd = os.open(full, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                with os.fdopen(fd, 'rb', closefd=False) as handle:
                    raw = handle.read(BLOB_MAX + 1)
            finally:
                os.close(fd)
            need(len(raw) == info.st_size, 'RUN_ARCHIVE_ENTRY')
            digest.update(b'f\0' + rel.encode() + b'\0' + mode + b'\0')
            digest.update(str(len(raw)).encode() + b'\0' + raw + b'\0')
            seen[rel] = raw

    visit(root, '')
    need(seen == {name: blobs[oid] for name, _mode, oid in entries}, 'RUN_ARCHIVE_NOT_COMMIT')
    return digest.hexdigest()


def archived_tree_digest(repo, commit, entries, blobs, work):
    """treeHash: Source treeDigest(archiveCommit(repo, commit)) as BUILD DATA. Mirrors archiveCommit
    (context.ts:181-191): a private scratch prepare-home, preparationEnv, git rev-parse --verify, git archive
    --format=tar and tar -x of those bytes with cwd repo, then hashes the actual extracted modes and bytes. Nothing
    sets, masks or normalizes a mode, so the result is what Source extracts under the caller's current profile (its
    umask and Git configuration); reproducing under another profile gives another digest and refuses. The scratch is
    this generator's own and is removed after the digest. A .gitattributes export-* rule would make the archive
    differ from the commit's blobs, so it refuses."""
    for name, _mode, oid in entries:
        need(name.rsplit('/', 1)[-1] != '.gitattributes' or b'export-' not in blobs[oid], 'RUN_TREE_EXPORT_ATTRIBUTES')
    output = tempfile.mkdtemp(prefix='run-archive-', dir=work)
    try:
        tree, home = os.path.join(output, 'tree'), os.path.join(output, 'prepare-home')
        os.makedirs(tree)
        os.makedirs(home, mode=0o700)
        env = preparation_env(home)
        actual = archive_command('rev-parse', ['git', '-C', repo, 'rev-parse', '--verify', commit + '^{commit}'],
                                 repo, env).decode('ascii', 'replace').strip()
        need(actual == commit, 'RUN_ARCHIVE_COMMIT')
        archive = archive_command('archive', ['git', '-C', repo, 'archive', '--format=tar', commit], repo, env)
        archive_command('tar', ['tar', '-x', '-C', tree], repo, env, archive)
        return extracted_tree_digest(tree, entries, blobs)
    finally:
        shutil.rmtree(output, ignore_errors=True)


def run_suffix(commit, nonce):
    need(HEX40.fullmatch(commit or '') is not None and type(nonce) is str and HEX64.fullmatch(nonce) is not None,
         'RUN_IDENTITY_INPUTS')
    return hashlib.sha256(RUN_SUFFIX_TAG + commit.encode() + b'\0' + nonce.encode()).hexdigest()[:16]


def run_identity(commit, authority, authority_raw, entries, blobs, repo, work):
    """The collab1 run identity the sealed kit passes to runCollabPart, from the validated bootstrap record."""
    need(authority.get('commit') == commit, 'RUN_IDENTITY_INPUTS')
    suffix = run_suffix(commit, authority.get('nonce'))
    doc = {'schema': RUN_IDENTITY_SCHEMA, 'commit': commit, 'suffix': suffix,
           'remote': 'cscb-sched-lanes/%s-%s' % (commit, suffix), 'treeHash': archived_tree_digest(repo, commit, entries, blobs, work),
           'derivation': {'suffix': "sha256('cscb-r68-run-suffix-v1\\0' + commit + '\\0' + nonce)[:16]",
                          'nonce': authority['nonce'], 'authority_sha256': sha(authority_raw),
                          'tree_hash': ('Source treeDigest cscb-tree-v2 of an actual local git archive extraction with Source '
                                        'preparationEnv under the generating caller\'s current profile')}}
    return doc, (json.dumps(doc, indent=1, sort_keys=True) + '\n').encode()


def m_literal(text, pattern):
    match = re.search(pattern, text, re.M)
    need(match is not None, 'M_WRAPPER_PIN')
    return match.group(1)


def input_print(path, raw):
    return None if raw is None else {'path': path, 'sha256': sha(raw)}


def generate(repo, commit, out, decisions_path=None, dev2_path=None, test2_path=None, observe=False,
             self_path=None, bootstrap_path=None, native_path=None, reproduce=False, admission=None, attach=False):
    """Derive one generation. reproduce=True re-derives an existing generation directory in memory and
    returns its files without writing; admission (MI decisions) is only accepted with reproduce.
    attach=True rewrites an existing, already re-derived generation in place with its native acceptance,
    keeping its qualified source-inputs.json file (same inode, same bytes)."""
    need(observe or (dev2_path is None and test2_path is None), 'OBSERVATION_NEEDS_OBSERVE_MODE')
    need(admission is None or reproduce, 'ADMISSION_NEEDS_SELECTED_GENERATION')
    need(not (attach and reproduce) and (not attach or native_path is not None), 'ARGV')
    need(type(repo) is str and os.path.isabs(repo) and os.path.isdir(repo), 'MALFORMED:repo')
    with tempfile.TemporaryDirectory(prefix='generate-bindings-') as work:
        git = Git(repo, work)
        top = git.run(['rev-parse', '--show-toplevel']).decode().rstrip('\n')
        real_out = out_dir_ok(out, top, existing=reproduce or attach)
        sealed_root = real_out + SEALED_SUFFIX
        need(outside(sealed_root, top), 'OUT_INSIDE_REPOSITORY')
        tree = git.commit(commit)
        entries = git.entries(commit)
        blobs = git.blobs(oid for _n, _m, oid in entries)
        by_path = {name: blobs[oid] for name, _mode, oid in entries}
        # The generator runs only as committed at this commit.
        need(SELF in by_path, 'GENERATOR_NOT_AT_COMMIT')
        with open(self_path or os.path.abspath(__file__), 'rb') as handle:
            need(handle.read() == by_path[SELF], 'GENERATOR_NOT_AT_COMMIT')
        closure_files = {p: raw for p, raw in by_path.items() if p.startswith(ROUTE + '/')}
        closure = os.path.join(work, 'closure')
        write_tree(closure, closure_files)
        builder, builder_raw = load_builder(closure)
        M = builder['M_IDENTITY']
        missing = []

        def miss(field, supplied_by):
            missing.append({'field': field, 'supplied_by': supplied_by})

        # Source map, count and Source dir for R.
        smap = source_map(commit, tree, entries, blobs)
        count = len(entries)
        c8, t8 = commit[:8], tree[:8]
        source_dir = 'R-native-%s-generated' % c8
        source_root = os.path.join(real_out, 'source', source_dir)
        output_path = os.path.join(source_root, 'collab1-full-R-%s-attempt1' % c8)
        # M control: the same algorithm over the M commit must reproduce the retained M map.
        if git.has_commit(M['commit']):
            m_entries = git.entries(M['commit'])
            m_blobs = git.blobs(oid for _n, _m, oid in m_entries)
            m_map = source_map(M['commit'], git.commit(M['commit']), m_entries, m_blobs)
            need(sha(m_map) == M['source_map_sha256'] and len(m_entries) == M['source_map_file_count'],
                 'M_CONTROL_MISMATCH')
            m_control = {'state': 'REPRODUCED', 'source_map_sha256': sha(m_map), 'file_count': len(m_entries)}
        else:
            m_control = {'state': 'M_COMMIT_ABSENT_NOT_CHECKED'}

        # Explicit inputs: decisions, observations, bootstrap evidence, native acceptance.
        decisions_raw = read_input(decisions_path, 'decisions') if decisions_path else None
        decisions = decisions_record(decisions_raw) if decisions_raw is not None else {}
        dev2_raw = dev2_receipt(dev2_path) if dev2_path else None
        test2_raw = read_input(test2_path, 'test2-observation') if test2_path else None
        native_raw = read_input(native_path, 'native-acceptance') if native_path else None
        head = git.run(['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}']).decode().strip()
        source_path = os.path.realpath(top) if head == commit else None
        values, prints = observation_values(closure, dev2_raw, test2_raw, closure_files, source_path,
                                            M['source_map_sha256'])
        source = {'commit': commit, 'tree': tree, 'files': {name: (mode, blobs[oid]) for name, mode, oid in entries}}
        authority = authority_raw = expected = None
        if bootstrap_path is not None:
            authority, authority_raw, expected = bootstrap_authority(closure, closure_files, source, bootstrap_path,
                                                                     top, real_out)
        run = run_raw = None
        if authority is not None:
            run, run_raw = run_identity(commit, authority, authority_raw, entries, blobs, repo, work)
        window = decisions.get('window')
        literals = window_literals(window, authority) if window is not None else None
        native = None
        if native_raw is not None:
            need(source_path is not None, 'NATIVE_NEEDS_FROZEN_SOURCE')
            # Native qualification binds the generation's existing source-inputs.json, so it can only be
            # attached to (or re-derived over) a generation that already wrote that file.
            need(reproduce or attach, 'NATIVE_ATTACH_ONLY')
            native = native_acceptance(native_raw, commit, tree, source_path, output_path,
                                       os.path.join(source_root, 'source-inputs.json'), smap)

        # R native wrapper from the committed M wrapper, through the finite catalogue.
        m_wrapper = closure_files[TEST2 + '/' + M_SOURCE_DIR + '/run-native.py']
        need(sha(m_wrapper) == M['native_wrapper_sha256'], 'M_WRAPPER_PIN')
        m_text = m_wrapper.decode()
        old = {'here': m_literal(m_text, r"^HERE = Path\('([^']+)'\)$"), 'run_tag': 'M-' + M['commit'][:8],
               'commit': M['commit'], 'tree': M['tree'], 'count': str(M['source_map_file_count']),
               'auth_pin': m_literal(m_text, r'^AUTH_PIN = (None)$'), 'native_pin': m_literal(m_text, r'^NATIVE_PIN = (None)$'),
               'authority_name': m_literal(m_text, r"^AUTHORITY = HERE\.parent / '([^']+)'$"),
               'source': m_literal(m_text, r"^SOURCE = Path\('([^']+)'\)$"),
               'job': m_literal(m_text, r"^\s+job='([^']+)',$"),
               'packet_seal': m_literal(m_text, r"^\s+packet_seal='([0-9a-f]{64})',$"),
               'context_seal': m_literal(m_text, r"^\s+context_seal='([0-9a-f]{64})',$"),
               'start': m_literal(m_text, r'^START = datetime\.datetime\(([0-9, ]+), tzinfo'),
               'end': m_literal(m_text, r'^END = datetime\.datetime\(([0-9, ]+), tzinfo')}
        new = dict(old, here=source_root, run_tag='R-' + c8, commit=commit, tree=tree, count=str(count))
        authority_name = AUTHORITY_NAME.format(c8=c8)
        if authority is not None:
            new.update(auth_pin=repr(sha(authority_raw)), authority_name=authority_name, job=expected['job'],
                       packet_seal=expected['packet_seal'], context_seal=expected['context_seal'])
        else:
            miss('wrapper.authority', WRAPPER_UNRESOLVED['wrapper.authority'])
            miss('wrapper.expected', WRAPPER_UNRESOLVED['wrapper.expected'])
        if literals is not None:
            new.update(start=literals[0], end=literals[1])
        else:
            miss('wrapper.window', WRAPPER_UNRESOLVED['wrapper.window'])
        if source_path is not None:
            new.update(source=source_path)
        else:
            miss('wrapper.source', WRAPPER_UNRESOLVED['wrapper.source'])
        if native is not None:
            new.update(native_pin=repr(sha(native_raw)))
        else:
            miss('wrapper.native', WRAPPER_UNRESOLVED['wrapper.native'])
        r_wrapper = substitute(m_text, WRAPPER_CATALOGUE, old, new, 'run-native.py').encode()
        provisional = any(m['field'].startswith('wrapper.') for m in missing)

        # R lane plan and Source pins: carried only when every pinned Source file is byte-identical at R.
        qual = TEST2 + '/' + QUAL_DIR + '/'
        pins_raw, lane_raw = closure_files[qual + 'source-pins.json'], closure_files[qual + 'lane-plan.json']
        need(sha(lane_raw) == M['lane_plan_sha256'], 'M_LANE_PLAN_PIN')
        pins = json.loads(pins_raw)
        need(pins['commit'] == M['commit'] and pins['tree'] == M['tree'], 'M_SOURCE_PINS')
        changed = []
        for group in PIN_GROUPS:
            for path, pinned in sorted((pins.get(group) or {}).items()):
                if path == 'note':
                    continue
                if path not in by_path or sha(by_path[path]) != pinned:
                    if REVIEWED_PIN_CHANGES.get(path) == (pinned, sha(by_path.get(path, b''))):
                        continue
                    changed.append(path)
        lane = None
        if changed:
            miss('source.lane_plan', 'new reviewed R59 lane plan: pinned Source changed at R: ' + ', '.join(changed))
        else:
            part = 'scripts/sched-lanes/collab1-part.ts'
            r_pins = substitute(pins_raw.decode(), PINS_CATALOGUE,
                                {'commit': M['commit'], 'tree': M['tree'], 'archive': pins['archive'],
                                 'collab_part': pins['files'][part]},
                                {'commit': commit, 'tree': tree, 'archive': R_ARCHIVE,
                                 'collab_part': sha(by_path[part])}, 'source-pins.json').encode()
            r_lane = substitute(lane_raw.decode(), LANE_CATALOGUE, {'c8': M['commit'][:8], 't8': M['tree'][:8]},
                                {'c8': c8, 't8': t8}, 'lane-plan.json').encode()
            lane = {'lane-plan.json': r_lane, 'source-pins.json': r_pins}
        # Kit M pin: derived from the committed kit bytes (the builder still enforces its constant).
        kit_manifest = closure_files[TEST2 + '/' + KIT_DIR + '/manifest.json']
        record = {'schema': builder['RECORD_SCHEMA'], 'fixture': 'REAL', 'phase': 'R',
                  'kit': {'m_manifest_sha256': sha(kit_manifest)}}
        identity = final = None
        if lane is not None and source_path is not None:
            # The sealed kit lives at <out>.sealed/kit and reads the frozen Source plus the native folder
            # this generation wrote; both path roles are bound here, so nothing is moved or recreated.
            identity = {'commit': commit, 'tree': tree, 'lane_plan_sha256': sha(lane['lane-plan.json']),
                        'native_wrapper_sha256': sha(r_wrapper), 'source_map_sha256': sha(smap),
                        'source_map_file_count': count, 'source_dir': source_dir, 'source': source_path,
                        'native_folder': source_root,
                        'native_map_from_kit': os.path.relpath(source_root, os.path.join(sealed_root, 'kit'))}
            if run is not None:
                identity['run_suffix'] = run['suffix']
                identity['run_tree_hash'] = run['treeHash']
            record['source'] = {'identity': identity}
            try:
                members, _manifest, kit_authority = builder['load_kit'](os.path.join(closure, TEST2, KIT_DIR),
                                                                        sha(kit_manifest))
                rebound, _report, _staged = builder['rebind'](members, identity)
                final, _asm, _prologue = builder['regenerate'](members, rebound, kit_authority)
            except builder['Refused'] as refused:
                raise Refused('BUILDER:' + str(refused))
        receipt_raw, receipt_gap = release_receipt(git, commit, tree, by_path)
        files = {}
        if receipt_raw is not None:
            files['source/release-receipt.json'] = receipt_raw
            record.setdefault('source', {})['release_receipt'] = {
                'path': os.path.join(real_out, 'source', 'release-receipt.json'), 'sha256': sha(receipt_raw)}
        withheld = []
        if provisional:
            # A provisional wrapper must never reach a binding proposal.
            withheld = sorted(['decisions.' + k for k in decisions] + ['observations.' + k for k in values])
        else:
            record['window'] = dict(window)
            files['source/' + authority_name] = authority_raw
            files['source/%s/%s' % (source_dir, NATIVE_NAME)] = native_raw
            record['originals'] = {
                'authority': {'path': os.path.join(real_out, 'source', authority_name), 'sha256': sha(authority_raw)},
                'native': {'path': os.path.join(source_root, NATIVE_NAME), 'sha256': sha(native_raw)}}
            if values:
                record['binding_values'] = values
            operator = {'binding_path': os.path.join(sealed_root, BINDING_NAME)}
            if (values.get('tools') or {}).get('python'):
                operator['python'] = values['tools']['python']['path']
            record['operator'] = operator
            if final is not None:
                record['kit'].update(root=os.path.join(sealed_root, 'kit'), manifest_sha256=sha(final['manifest.json']))
        try:
            result = builder['plan'](record, kit=os.path.join(closure, TEST2, KIT_DIR))
        except builder['Refused'] as refused:
            raise Refused('BUILDER:' + str(refused))
        result = stable_references(result, closure, source_path)
        need(len(result['gates']) == 7 and set(result['gates'].values()) == {'UNESTABLISHED'}
             and result['operational'] == 'HELD', 'AUTHORITY_ESTABLISHED_DURING_GENERATION')
        files['record.json'] = (json.dumps(record, indent=1, sort_keys=True) + '\n').encode()
        files['plan.json'] = (json.dumps(result, indent=1, sort_keys=True) + '\n').encode()
        if run_raw is not None:
            files[RUN_IDENTITY_NAME] = run_raw
        files['source/%s/source-inputs.json' % source_dir] = smap
        files['source/%s/run-native.py' % source_dir] = r_wrapper
        if lane is not None:
            for name, raw in lane.items():
                files['qualification/' + name] = raw
        if final is not None:
            need('r_derivative' in result
                 and {n: sha(r) for n, r in sorted(final.items())} == result['r_derivative']['members'],
                 'KIT_DERIVATIVE_DRIFT')
            for name, raw in final.items():
                files['kit/' + name] = raw
        else:
            need(result.get('r_derivative') is None, 'KIT_DERIVATIVE_DRIFT')
        summary = {
            'kind': GENERATION_KIND, 'mode': 'observe' if observe else 'generate',
            'commit': commit, 'tree': tree, 'source_map_file_count': count,
            'source_map_sha256': sha(smap), 'native_wrapper_sha256': sha(r_wrapper),
            'native_wrapper_state': 'PROVISIONAL_UNRESOLVED_FIELDS' if provisional else 'CATALOGUE_COMPLETE',
            'native_paths': {'source': source_path, 'output': output_path, 'here': source_root},
            'bootstrap': None if authority is None else {
                'authority_sha256': sha(authority_raw), 'job': expected['job'], 'packet_seal': expected['packet_seal'],
                'context_seal': expected['context_seal'], 'run_ended_at': authority['run_ended_at'],
                'image_id': authority['image_id'], 'image_identity_basis': authority['image_identity_basis'],
                'validator_sha256': authority['validator']['sha256']},
            'release_receipt': {'state': 'DERIVED', 'sha256': sha(receipt_raw)} if receipt_raw is not None
            else {'state': 'ABSENT', 'reason': receipt_gap},
            'lane_plan_sha256': identity and identity['lane_plan_sha256'], 'source_dir': source_dir,
            'run_identity': None if run is None else dict(run, sha256=sha(run_raw)),
            'capsule_sha256': (result.get('r_derivative') or {}).get('capsule_sha256'),
            'kit_derivative_manifest_sha256': (result.get('r_derivative') or {}).get('manifest_sha256'),
            'kit_m_manifest_sha256': sha(kit_manifest), 'binding_sha256': result['binding_sha256'],
            'vectors': None if result['vectors'] is None else {v: d['argv_sha256'] for v, d in result['vectors']['by_verb'].items()},
            'admission_value_digest': (result['admission_proposed'] or {}).get('value_digest'),
            'gates': result['gates'], 'operational': result['operational'],
            'generator_sha256': sha(by_path[SELF]), 'rebind_builder_sha256': sha(builder_raw),
            'closure': {p[len(ROUTE) + 1:]: sha(r) for p, r in sorted(closure_files.items())},
            'm_control': m_control, 'observations': prints, 'withheld_until_wrapper_resolved': withheld,
            'inputs': {'decisions': input_print(decisions_path, decisions_raw),
                       'dev2_facts': input_print(dev2_path, dev2_raw),
                       'test2_observation': input_print(test2_path, test2_raw),
                       'native_acceptance': input_print(native_path, native_raw),
                       'bootstrap_attempt': None if authority is None else {
                           'path': bootstrap_path, 'authority_sha256': sha(authority_raw)}},
            'missing': missing + [m for m in result['missing'] if m not in missing],
            'outputs': {n: sha(r) for n, r in sorted(files.items())},
        }
        files['generation.json'] = (json.dumps(summary, indent=1, sort_keys=True) + '\n').encode()
        if attach:
            attach_tree(real_out, files, 'source/%s/source-inputs.json' % source_dir, native)
            return summary, sha(files['generation.json']), None
        if not reproduce:
            write_tree(real_out, files)
            return summary, sha(files['generation.json']), None
        need(read_tree(real_out) == files, 'GENERATION_NOT_REPRODUCED')
        if admission is None:
            return summary, sha(files['generation.json']), None
        need(result['vectors'] is not None, 'GENERATION_NOT_BINDING_COMPLETE')
        mi = admission['mi']
        identifier = mi.get('approval_reference_identifier')
        need(identifier is None or (type(identifier) is str and HEX64_ANY.search(identifier) is None),
             'SELF_REFERENCE:mi.approval_reference_identifier')
        admitted = dict(record, mi=dict(mi))
        try:
            proposal = builder['plan'](admitted, kit=os.path.join(closure, TEST2, KIT_DIR))
        except builder['Refused'] as refused:
            raise Refused('BUILDER:' + str(refused))
        proposal = stable_references(proposal, closure, source_path)
        need(len(proposal['gates']) == 7 and set(proposal['gates'].values()) == {'UNESTABLISHED'}
             and proposal['operational'] == 'HELD', 'AUTHORITY_ESTABLISHED_DURING_GENERATION')
        need(proposal['binding_sha256'] == result['binding_sha256'] and proposal['vectors'] == result['vectors'],
             'ADMISSION_CHANGED_SELECTED_BYTES')
        return summary, sha(files['generation.json']), proposal


def selected_generation(generation, commit):
    need(type(generation) is str and os.path.isabs(generation), 'MALFORMED:generation')
    path = os.path.join(generation, 'generation.json')
    need(os.path.isfile(path) and not os.path.islink(path), 'GENERATION_MISSING')
    with open(path, 'rb') as handle:
        raw = handle.read(GENERATION_MAX + 1)
    need(len(raw) <= GENERATION_MAX, 'OVERSIZE_INPUT:generation')
    gen = json.loads(raw)
    need(type(gen) is dict and gen.get('kind') == GENERATION_KIND and gen.get('commit') == commit, 'GENERATION_MISMATCH')
    return gen, raw


def recorded_inputs(gen):
    """generate() keyword arguments from a generation's recorded inputs, each re-read unchanged."""
    inputs = gen['inputs']
    for name in ('decisions', 'dev2_facts', 'test2_observation', 'native_acceptance'):
        row = inputs.get(name)
        if row is not None:
            raw = dev2_receipt(row['path']) if name == 'dev2_facts' else read_input(row['path'], name)
            need(sha(raw) == row['sha256'], 'INPUT_CHANGED:' + name)
    return {'decisions_path': (inputs.get('decisions') or {}).get('path'),
            'dev2_path': (inputs.get('dev2_facts') or {}).get('path'),
            'test2_path': (inputs.get('test2_observation') or {}).get('path'),
            'observe': gen.get('mode') == 'observe',
            'bootstrap_path': (inputs.get('bootstrap_attempt') or {}).get('path'),
            'native_path': (inputs.get('native_acceptance') or {}).get('path')}


def reproduced(repo, commit, generation, self_path=None, admission=None):
    gen, raw = selected_generation(generation, commit)
    summary, generation_sha256, proposal = generate(repo, commit, generation, self_path=self_path, reproduce=True,
                                                    admission=admission, **recorded_inputs(gen))
    need(generation_sha256 == sha(raw), 'GENERATION_NOT_REPRODUCED')
    return gen, raw, summary, proposal


def native_pending(gen):
    """A generation whose only unresolved wrapper field is the native qualification."""
    need(gen['inputs'].get('native_acceptance') is None, 'NATIVE_ALREADY_ATTACHED')
    need([m['field'] for m in gen['missing'] if m['field'].startswith('wrapper.')] == ['wrapper.native'],
         'NATIVE_NEEDS_ONLY_NATIVE_MISSING')


def commit_blob(repo, commit, rel):
    with tempfile.TemporaryDirectory(prefix='generate-bindings-blob-') as work:
        git = Git(repo, work)
        git.commit(commit)
        return git.run(['cat-file', 'blob', commit + ':' + rel])


def blob_scope(raw, rel, name):
    scope = {'__name__': name, '__file__': '/' + rel}
    exec(compile(raw, rel, 'exec'), scope)
    return scope


def qualify_native(repo, commit, generation, evidence_path, out, self_path=None):
    """Produce the R native qualification for one generation from the committed producer and the
    generation's own R wrapper (the run-native.py consumer), binding its existing source-inputs.json."""
    gen, _raw, summary, _ = reproduced(repo, commit, generation, self_path)
    native_pending(gen)
    with tempfile.TemporaryDirectory(prefix='generate-bindings-native-') as work:
        top = Git(repo, work).run(['rev-parse', '--show-toplevel']).decode().rstrip('\n')
    real = out_dir_ok(out, top)
    need(outside(real, generation), 'OUT_INSIDE_GENERATION')
    evidence = json.loads(read_input(evidence_path, 'evidence'), object_pairs_hook=unique_object)
    need(type(evidence) is dict and set(evidence) == {'external_evidence'} and type(evidence['external_evidence']) is dict
         and set(evidence['external_evidence']) == set(EXTERNAL_EVIDENCE), 'MALFORMED:evidence')
    here = summary['native_paths']['here']
    wrapper_path = os.path.join(here, 'run-native.py')
    with open(wrapper_path, 'rb') as handle:
        wrapper_raw = handle.read(INPUT_MAX)
    need(sha(wrapper_raw) == summary['native_wrapper_sha256'], 'WRAPPER_NOT_REPRODUCED')
    producer = blob_scope(commit_blob(repo, commit, NATIVE_QUALIFY), NATIVE_QUALIFY, 'generate_bindings_native_qualify')
    try:
        doc = producer['qualify'](wrapper_path, wrapper_raw, evidence['external_evidence'])
    except (producer['Refused'], ValueError, OSError) as error:
        raise Refused('NATIVE_QUALIFY:' + (str(error) if isinstance(error, producer['Refused']) else type(error).__name__))
    raw = (json.dumps(doc, indent=1, sort_keys=True) + '\n').encode()
    with open(os.path.join(here, 'source-inputs.json'), 'rb') as handle:
        smap = handle.read(TOTAL_MAX + 1)
    native_acceptance(raw, commit, gen['tree'], summary['native_paths']['source'], summary['native_paths']['output'],
                      os.path.join(here, 'source-inputs.json'), smap)
    fd = os.open(real, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(raw)
    return doc, sha(raw)


def attach_native(repo, commit, generation, native_path, self_path=None):
    gen, _raw, _summary, _ = reproduced(repo, commit, generation, self_path)
    native_pending(gen)
    kwargs = dict(recorded_inputs(gen), native_path=native_path)
    return generate(repo, commit, generation, self_path=self_path, attach=True, **kwargs)


def admission_files(repo, commit, generation, decisions_path, self_path=None):
    """The admission proposal bytes for one selected, re-derived generation and the MI decisions."""
    decisions_raw = read_input(decisions_path, 'decisions')
    decisions = decisions_record(decisions_raw, ADMIT_DECISION_KEYS, DECISION_KEYS)
    need('mi' in decisions, 'MALFORMED:decisions.mi')
    gen, raw, summary, proposal = reproduced(repo, commit, generation, self_path, admission=decisions)
    generation_sha256 = sha(raw)
    doc = {'kind': ADMISSION_KIND, 'commit': commit, 'generation': generation, 'generation_sha256': generation_sha256,
           'binding_sha256': proposal['binding_sha256'],
           'vectors': {v: d['argv_sha256'] for v, d in proposal['vectors']['by_verb'].items()},
           'admission_proposed': proposal['admission_proposed'], 'missing': proposal['missing'],
           'mi_decisions': {'sha256': sha(decisions_raw), 'path': decisions_path},
           'gates': proposal['gates'], 'operational': proposal['operational']}
    return doc, (json.dumps(doc, indent=1, sort_keys=True) + '\n').encode()


def admit(repo, commit, generation, decisions_path, out, self_path=None):
    """Select one reviewed generation, prove its bytes are what the committed generator derives from its
    recorded inputs, then propose admission with the MI decisions alone."""
    need(type(generation) is str and os.path.isabs(generation), 'MALFORMED:generation')
    with tempfile.TemporaryDirectory(prefix='generate-bindings-admit-') as work:
        top = Git(repo, work).run(['rev-parse', '--show-toplevel']).decode().rstrip('\n')
    real = out_dir_ok(out, top)
    need(outside(real, generation), 'OUT_INSIDE_GENERATION')
    doc, raw = admission_files(repo, commit, generation, decisions_path, self_path)
    write_tree(real, {'admission.json': raw})
    return doc, sha(raw)


def selected_admission(repo, commit, generation, admission_dir, self_path=None):
    """The selected generation and its admission, both re-derived byte for byte, plus the frozen Source path
    (the work tree when its HEAD is the commit) and Git top."""
    need(type(admission_dir) is str and os.path.isabs(admission_dir), 'MALFORMED:admission')
    path = os.path.join(admission_dir, 'admission.json')
    need(os.path.isfile(path) and not os.path.islink(path), 'ADMISSION_MISSING')
    with open(path, 'rb') as handle:
        raw = handle.read(GENERATION_MAX + 1)
    need(len(raw) <= GENERATION_MAX, 'OVERSIZE_INPUT:admission')
    adm = json.loads(raw)
    need(type(adm) is dict and adm.get('kind') == ADMISSION_KIND and adm.get('commit') == commit
         and adm.get('generation') == generation, 'ADMISSION_MISMATCH')
    doc, rederived = admission_files(repo, commit, generation, adm['mi_decisions']['path'], self_path)
    need(rederived == raw, 'ADMISSION_NOT_REPRODUCED')
    tree_files = read_tree(generation)
    with tempfile.TemporaryDirectory(prefix='generate-bindings-selected-') as work:
        git = Git(repo, work)
        top = git.run(['rev-parse', '--show-toplevel']).decode().rstrip('\n')
        head = git.run(['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}']).decode().strip()
    return doc, raw, tree_files, top, (os.path.realpath(top) if head == commit else None)


def receipt_dir(path, label):
    """One MI receipt directory (argv.json written before the run, then exit, stderr, stdout)."""
    need(type(path) is str and os.path.isabs(path) and os.path.realpath(path) == path and os.path.isdir(path),
         'MALFORMED:' + label)
    need(sorted(os.listdir(path)) == list(DEV2_RECEIPT_FILES), 'RECEIPT_POPULATION:' + label)
    parts = {}
    for name in DEV2_RECEIPT_FILES:
        full = os.path.join(path, name)
        need(os.path.isfile(full) and not os.path.islink(full), 'RECEIPT_POPULATION:' + label)
        try:
            parts[name] = read_input(full, label + '.' + name).decode('utf-8')
        except UnicodeDecodeError:
            raise Refused('MALFORMED:%s.%s' % (label, name))
    return parts


def proof_inputs(repo, commit, generation, admission_dir, paths, self_path=None):
    """Everything the committed producer reads, from the selected records, the receipts and the decision
    files named in ``paths``; plus the producer scope itself, from the commit's blob."""
    need(type(paths) is dict and all(type(paths.get(name)) is str for name in PROVE_INPUTS), 'MALFORMED:prove_inputs')
    for name in ('semantic_review', 'user_permission'):
        need(os.path.isabs(paths[name]) and os.path.isfile(paths[name]) and not os.path.islink(paths[name]),
             'DECISION_MISSING:' + name)
    doc, adm_raw, tree_files, top, source_path = selected_admission(repo, commit, generation, admission_dir, self_path)
    gen_raw = tree_files['generation.json']
    gen = json.loads(gen_raw)
    plan_doc = json.loads(tree_files['plan.json'])
    need(plan_doc.get('binding') is not None, 'GENERATION_NOT_BINDING_COMPLETE')
    need(RUN_IDENTITY_NAME in tree_files and (gen.get('run_identity') or {}).get('sha256') == sha(tree_files[RUN_IDENTITY_NAME]),
         'RUN_IDENTITY_NOT_GENERATED')
    producer_raw = commit_blob(repo, commit, PROVE)
    producer = blob_scope(producer_raw, PROVE, 'generate_bindings_prove')
    observer_blob = commit_blob(repo, commit, TEST2_CURRENT)
    observer = blob_scope(observer_blob, TEST2_CURRENT, 'generate_bindings_test2_current')
    old_schema = blob_scope(commit_blob(repo, commit, TEST2 + '/' + OBSERVE_DIR + '/remote-observe.py'),
                            TEST2 + '/' + OBSERVE_DIR + '/remote-observe.py', 'generate_bindings_observe_schema')
    observer_file_raw = None
    if source_path is not None:
        with open(os.path.join(source_path, TEST2_CURRENT), 'rb') as handle:
            observer_file_raw = handle.read(BLOB_MAX + 1)
    kit_files = {rel[len('kit/'):]: body for rel, body in tree_files.items() if rel.startswith('kit/')}
    head = {}
    exec(compile(kit_files['prologue.assembled.py'].split(b'\n"""Test2 exec prologue', 1)[0], 'header', 'exec'), {}, head)
    need(sha(head['CAPSULE']) == gen['capsule_sha256'], 'CAPSULE_NOT_GENERATED')
    capsule = {'__name__': 'generate_bindings_capsule'}
    exec(compile(head['CAPSULE'], 'capsule', 'exec'), capsule)
    raws = {name: read_input(paths[name], name.replace('_', '-')) for name in ('semantic_review', 'user_permission')}
    ctx = {'commit': commit, 'tree': gen['tree'], 'generation_sha256': sha(gen_raw), 'admission_sha256': sha(adm_raw),
           'producer_sha256': sha(producer_raw), 'binding': plan_doc['binding']['value'],
           'binding_sha256': plan_doc['binding_sha256'], 'admission_doc': doc,
           'dev2_receipt_sha256': (gen['inputs'].get('dev2_facts') or {}).get('sha256'),
           'receipt': receipt_dir(paths['test2_current'], 'test2-current'), 'source_path': source_path,
           'observe_argv': list(observer['OBSERVE_ARGV']), 'observer_blob': observer_blob,
           'observer_file_raw': observer_file_raw,
           'observer_validate': lambda d: observer['validate'](d, old_schema['validate']),
           'semantic_raw': raws['semantic_review'], 'permission_raw': raws['user_permission'],
           'run_identity_raw': tree_files[RUN_IDENTITY_NAME], 'capsule': capsule, 'paths': dict(paths)}
    return producer, ctx, top


def produced(producer, ctx):
    try:
        return producer['produce'](ctx)
    except producer['Refused'] as refused:
        raise Refused('PROVE:' + str(refused))


def prove(repo, commit, generation, admission_dir, paths, out, self_path=None):
    """Write the seven proofs and their provenance for one admitted generation (committed prove.py)."""
    producer, ctx, top = proof_inputs(repo, commit, generation, admission_dir, paths, self_path)
    real = out_dir_ok(out, top)
    need(outside(real, generation), 'OUT_INSIDE_GENERATION')
    files = produced(producer, ctx)
    write_tree(real, files)
    return json.loads(files['provenance.json']), sha(files['provenance.json'])


def reproduce_proofs(repo, commit, generation, admission_dir, proofs_dir, self_path=None):
    """Re-run the committed producer on the inputs provenance.json records and require every proof and
    the provenance itself byte for byte. A proof from another producer or an edited proof refuses."""
    path = os.path.join(proofs_dir, 'provenance.json')
    need(os.path.isfile(path) and not os.path.islink(path), 'PROOF_PROVENANCE_MISSING')
    prov = json.loads(read_input(path, 'provenance'), object_pairs_hook=unique_object)
    need(type(prov) is dict and type(prov.get('inputs')) is dict and type(prov.get('producer')) is dict, 'MALFORMED:provenance')
    need(prov['producer'] == {'path': PROVE, 'sha256': sha(commit_blob(repo, commit, PROVE))}, 'UNRECORDED_PRODUCER')
    names = ('test2_current', 'semantic_review', 'user_permission')
    need(set(prov['inputs']) == set(names) and all(type(prov['inputs'][n]) is dict for n in names),
         'MALFORMED:provenance.inputs')
    paths = {name: prov['inputs'][name].get('path') for name in names}
    producer, ctx, _top = proof_inputs(repo, commit, generation, admission_dir, paths, self_path)
    files = produced(producer, ctx)
    for name, raw in sorted(files.items()):
        with open(os.path.join(proofs_dir, name), 'rb') as handle:
            need(handle.read() == raw, 'PROOF_NOT_REPRODUCED:' + name)
    return files


def seal(repo, commit, generation, admission_dir, proofs_dir, self_path=None):
    """Seal one admitted generation from its seven reviewed proofs (committed seal.py). The generation and
    the admission are both re-derived byte for byte first, every proof is re-derived by the committed
    producer after the sealing checks pass, and nothing is written while anything is HELD."""
    doc, raw, tree_files, top, _source = selected_admission(repo, commit, generation, admission_dir, self_path)
    gen_raw = tree_files['generation.json']
    gen = json.loads(gen_raw)
    kit_files = {rel[len('kit/'):]: body for rel, body in tree_files.items() if rel.startswith('kit/')}
    plan_doc = json.loads(tree_files['plan.json'])
    sealed_root = generation + SEALED_SUFFIX
    need(not os.path.lexists(sealed_root), 'OUT_EXISTS')
    need(outside(sealed_root, top), 'OUT_INSIDE_REPOSITORY')
    sealer = blob_scope(commit_blob(repo, commit, SEAL), SEAL, 'generate_bindings_seal')
    builder = blob_scope(commit_blob(repo, commit, BUILDER), BUILDER, 'generate_bindings_seal_builder')

    def scan(value, label):
        try:
            builder['scan_promotion'](value, label)
        except builder['Refused'] as refused:
            raise Refused('SELF_AUTHORIZED:' + str(refused))

    bound = {'commit': commit, 'tree': gen['tree'], 'generation_sha256': sha(gen_raw), 'admission_sha256': sha(raw)}
    bootstrap_end = utc(gen['bootstrap']['run_ended_at']) if gen.get('bootstrap') else None
    expect = {'source': gen['native_paths']['source'], 'native_folder': gen['native_paths']['here'],
              'binding': (plan_doc.get('binding') or {}).get('value')}
    run_raw = tree_files.get(RUN_IDENTITY_NAME)
    need(run_raw is not None and (gen.get('run_identity') or {}).get('sha256') == sha(run_raw), 'RUN_IDENTITY_NOT_GENERATED')
    try:
        result, files = sealer['plan'](kit_files, plan_doc, doc, bound, bootstrap_end, proofs_dir, scan, sealed_root,
                                       run_raw)
        if files is None:
            return result
        need(sorted(r for r in files if not r.startswith(sealer['KIT_DIR'] + '/')) == [BINDING_NAME], 'SEAL_OUTPUT_SHAPE')
        produced_files = reproduce_proofs(repo, commit, generation, admission_dir, proofs_dir, self_path)
        result['provenance_sha256'] = sha(produced_files['provenance.json'])
        write_tree(sealed_root, files)
        result['static_check'] = sealer['verify_written'](sealed_root, result, expect)
    except Refused:
        raise
    except sealer['Refused'] as refused:
        raise Refused('SEAL:' + str(refused))
    except ValueError as error:
        # The sealed kit's own static check, gate or operator admission refused.
        raise Refused('SEAL:SEALED_RUNTIME:' + str(error)[:120])
    fd = os.open(os.path.join(sealed_root, 'seal.json'), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, 'wb') as handle:
        handle.write((json.dumps(result, indent=1, sort_keys=True) + '\n').encode())
    return result


def successor_map_rows():
    d, o = OBSERVE_SUCCESSOR_DIR, OBSERVE_DIR
    return {
        'packet': d, 'origin': o, 'render_step': d + '/render-argv.py',
        'templates': [d + '/' + t for t in OBSERVE_SUCCESSOR_TEMPLATES], 'placeholder_member': OBSERVE_SUCCESSOR_MEMBER,
        'pins': [d + '/' + p for p in OBSERVE_SUCCESSOR_PINS],
        'generator': SELF[len(ROUTE) + 1:] + ' pin-observer-successor',
        'old_to_new': [{'runner': r, 'old': o + '/' + f, 'new': d + '/' + f} for r, f in OBSERVE_SUCCESSOR_RUNNERS],
        'runner': OBSERVE_SUCCESSOR_RUNNER, 'producer': d + '/check-fakes.py receipt root_bound_controls[]',
        'test_names': 'tests/test2-acceptance.test.ts \u203a ' + OBSERVE_SUCCESSOR_RUNNER + ' <id>',
        'controls': [{'id': i, 'behavior': b} for i, b in OBSERVE_SUCCESSOR_CONTROLS],
    }


def successor_map_md(rows):
    lines = [CHECK_MAP_MD_HEADING, '',
             'Written by `%s`. `%s` is the versioned, root-bound successor of `%s` (its origin, kept byte-identical). '
             'Its argv templates %s name `mi-qualify.py` only as `%s`; `%s` is the one render step, binding that member '
             'to the folder where `check-fakes.py` runs. `manifest.json` and `SHA256SUMS` pin the unrendered bytes; the '
             'check-fakes receipt records each rendered argv and its sha256.' % (
                 rows['generator'], rows['packet'], rows['origin'],
                 ' and '.join('`%s`' % t.rsplit('/', 1)[1] for t in rows['templates']), rows['placeholder_member'],
                 rows['render_step']), '',
             '| Runner | Old | New |', '|---|---|---|']
    lines += ['| %s | `%s` | `%s` |' % (m['runner'], m['old'], m['new']) for m in rows['old_to_new']]
    lines += ['', 'The runners keep their IDs (105 and 1). The %d root-bound negatives below run in the same '
              'check-fakes run (`%s`), each as one test named `%s <id>`. They are counted as `registry.successor_controls`, '
              'outside the legacy and retained totals.' % (len(rows['controls']), rows['producer'], rows['runner']), '',
              '| ID | Behaviour |', '|---|---|']
    lines += ['| `%s` | %s |' % (c['id'], c['behavior']) for c in rows['controls']]
    return '\n'.join(lines) + '\n\n'


def replace_pinned(test2, path, raw):
    temp = os.path.join(test2, '.pin-' + os.path.basename(path))
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(raw)
    os.replace(temp, path)


def bounded_file(path, limit, label):
    need(os.path.isfile(path) and not os.path.islink(path) and os.path.getsize(path) <= limit, label)
    with open(path, 'rb') as handle:
        return handle.read()


def pin_observer_successor(repo):
    """Write the successor's manifest.json and SHA256SUMS over its checked-in, unrendered members and its case-map
    rows (check-map.json `successor` and `registry.successor_controls`, and the check-map.md section). Nothing
    else is read or written; no observer, render or check runs."""
    need(type(repo) is str and os.path.isabs(repo), 'MALFORMED:repo')
    need(os.path.samefile(os.path.join(repo, SELF), os.path.abspath(__file__)), 'SUCCESSOR_ROUTE_NOT_SELF')
    test2 = os.path.join(repo, TEST2)
    packet = os.path.join(test2, OBSERVE_SUCCESSOR_DIR)
    need(os.path.isdir(packet) and not os.path.islink(packet), 'SUCCESSOR_PACKET')
    members = sorted(n for n in os.listdir(packet) if n not in OBSERVE_SUCCESSOR_PINS)
    need(set(OBSERVE_SUCCESSOR_TEMPLATES + OBSERVE_SUCCESSOR_STEPS) <= set(members), 'SUCCESSOR_POPULATION')
    files = {n: bounded_file(os.path.join(packet, n), INPUT_MAX * 2, 'SUCCESSOR_MEMBER:' + n) for n in members}
    for name in OBSERVE_SUCCESSOR_TEMPLATES:
        argv = json.loads(files[name])
        need(type(argv) is list and all(type(a) is str for a in argv) and argv.count(OBSERVE_SUCCESSOR_MEMBER) == 1
             and not any(a != OBSERVE_SUCCESSOR_MEMBER and ('/' in a or '{' in a or '}' in a) for a in argv),
             'SUCCESSOR_TEMPLATE:' + name)
    manifest = {'version': 3, 'origin': OBSERVE_DIR, 'effect': 'DATA_ONLY_NOT_ADMISSION',
                'files': {n: sha(files[n]) for n in members}}
    manifest_raw = (json.dumps(manifest, indent=2) + '\n').encode()
    pins = dict(manifest['files'], **{'manifest.json': sha(manifest_raw)})
    sums_raw = ''.join('%s  %s\n' % (pins[n], n) for n in sorted(pins)).encode()

    map_path = os.path.join(test2, 'check-map.json')
    map_raw = bounded_file(map_path, CHECK_MAP_MAX, 'CHECK_MAP').decode()
    cmap = json.loads(map_raw)
    need(json.dumps(cmap, indent=1) + '\n' == map_raw, 'CHECK_MAP_NOT_CANONICAL')
    need(all(r in cmap['runners'] for r, _ in OBSERVE_SUCCESSOR_RUNNERS) and OBSERVE_SUCCESSOR_RUNNER not in cmap['runners'],
         'CHECK_MAP_RUNNERS')
    rows = successor_map_rows()
    cmap['successor'] = rows
    cmap['registry']['successor_controls'] = len(rows['controls'])
    md_path = os.path.join(test2, 'check-map.md')
    md = bounded_file(md_path, CHECK_MAP_MAX, 'CHECK_MAP_MD').decode()
    need(md.count('\n' + CHECK_MAP_MD_HEADING + '\n') <= 1 and md.count('\n' + CHECK_MAP_MD_BEFORE + '\n') == 1,
         'CHECK_MAP_MD_SECTIONS')
    if '\n' + CHECK_MAP_MD_HEADING + '\n' in md:
        head, rest = md.split('\n' + CHECK_MAP_MD_HEADING + '\n')
        tail = rest[rest.index('\n## ') + 1:]
        md = head + '\n' + successor_map_md(rows) + tail
    else:
        head, tail = md.split('\n' + CHECK_MAP_MD_BEFORE + '\n')
        md = head + '\n' + successor_map_md(rows) + CHECK_MAP_MD_BEFORE + '\n' + tail
    writes = ((os.path.join(packet, 'manifest.json'), manifest_raw), (os.path.join(packet, 'SHA256SUMS'), sums_raw),
              (map_path, (json.dumps(cmap, indent=1) + '\n').encode()), (md_path, md.encode()))
    for path, raw in writes:
        replace_pinned(test2, path, raw)
    return {'status': 'OBSERVER_SUCCESSOR_PINNED_NOT_ADMISSION', 'packet': TEST2 + '/' + OBSERVE_SUCCESSOR_DIR,
            'members': len(members), 'successor_controls': len(rows['controls']),
            'written': {os.path.relpath(path, repo): sha(raw) for path, raw in writes}}


USAGE = ('usage: generate-bindings.py generate --repo REPO --commit HEX40 --out NEW_DIR [--decisions FILE]'
         ' [--bootstrap-attempt DIR]\n'
         '       generate-bindings.py observe (generate flags) [--dev2-facts DIR] [--test2-observation FILE]\n'
         '       generate-bindings.py qualify-native --repo REPO --commit HEX40 --generation DIR --evidence FILE --out NEW_FILE\n'
         '       generate-bindings.py attach-native --repo REPO --commit HEX40 --generation DIR --native-acceptance FILE\n'
         '       generate-bindings.py admit --repo REPO --commit HEX40 --generation DIR --decisions FILE --out NEW_DIR\n'
         '       generate-bindings.py prove --repo REPO --commit HEX40 --generation DIR --admission DIR'
         ' --test2-current DIR --semantic-review FILE --user-permission FILE --out NEW_DIR\n'
         '       generate-bindings.py seal --repo REPO --commit HEX40 --generation DIR --admission DIR --proofs DIR\n'
         '       generate-bindings.py pin-observer-successor --repo REPO\n')
FIXED_FLAGS = {
    'admit': {'--repo', '--commit', '--generation', '--decisions', '--out'},
    'qualify-native': {'--repo', '--commit', '--generation', '--evidence', '--out'},
    'attach-native': {'--repo', '--commit', '--generation', '--native-acceptance'},
    'seal': {'--repo', '--commit', '--generation', '--admission', '--proofs'},
    'prove': {'--repo', '--commit', '--generation', '--admission', '--test2-current', '--semantic-review',
              '--user-permission', '--out'},
    'pin-observer-successor': {'--repo'},
}
PROVE_INPUTS = {'test2_current': '--test2-current', 'semantic_review': '--semantic-review',
                'user_permission': '--user-permission'}


def parse(argv):
    need(len(argv) >= 1 and argv[0] in ('generate', 'observe') + tuple(FIXED_FLAGS), 'ARGV')
    if argv[0] in FIXED_FLAGS:
        allowed = required = FIXED_FLAGS[argv[0]]
    else:
        allowed = {'--repo', '--commit', '--out', '--decisions', '--bootstrap-attempt'}
        required = {'--repo', '--commit', '--out'}
    if argv[0] == 'observe':
        allowed |= {'--dev2-facts', '--test2-observation'}
    opts = {}
    rest = argv[1:]
    need(len(rest) % 2 == 0, 'ARGV')
    for flag, value in zip(rest[0::2], rest[1::2]):
        need(flag in allowed and flag not in opts, 'ARGV')
        opts[flag] = value
    need(required <= set(opts), 'ARGV')
    if argv[0] == 'observe':
        need('--dev2-facts' in opts or '--test2-observation' in opts, 'OBSERVE_WITHOUT_OBSERVATION')
    return argv[0], opts


def main(argv, write=sys.stdout.write):
    try:
        mode, opts = parse(argv)
    except Refused as refused:
        write(json.dumps({'status': 'REFUSED', 'code': str(refused)}) + '\n')
        sys.stderr.write(USAGE)
        return 2
    if mode == 'qualify-native':
        doc, native_sha256 = qualify_native(opts['--repo'], opts['--commit'], opts['--generation'], opts['--evidence'],
                                            opts['--out'])
        write(json.dumps({'status': 'NATIVE_QUALIFIED_NOT_ADMISSION', 'out': opts['--out'], 'native_sha256': native_sha256,
                          'source_map': doc['bindings']['source_map']}, sort_keys=True) + '\n')
        return 0
    if mode == 'attach-native':
        summary, generation_sha256, _ = attach_native(opts['--repo'], opts['--commit'], opts['--generation'],
                                                      opts['--native-acceptance'])
        write(json.dumps({'status': 'NATIVE_ATTACHED_UNADMITTED', 'generation': opts['--generation'],
                          'generation_sha256': generation_sha256, 'missing': [m['field'] for m in summary['missing']],
                          'native_wrapper_state': summary['native_wrapper_state'],
                          'gates': sorted(set(summary['gates'].values()))}, sort_keys=True) + '\n')
        return 0
    if mode == 'prove':
        prov, provenance_sha256 = prove(opts['--repo'], opts['--commit'], opts['--generation'], opts['--admission'],
                                        {name: opts[flag] for name, flag in PROVE_INPUTS.items()}, opts['--out'])
        write(json.dumps({'status': 'PROOFS_PRODUCED_UNREVIEWED', 'out': opts['--out'],
                          'provenance_sha256': provenance_sha256, 'proofs': prov['proofs']}, sort_keys=True) + '\n')
        return 0
    if mode == 'seal':
        result = seal(opts['--repo'], opts['--commit'], opts['--generation'], opts['--admission'], opts['--proofs'])
        write(json.dumps({'status': result['state'], 'missing': result['missing'],
                          'kit_root': result.get('kit_root'), 'kit_manifest_sha256': result.get('kit_manifest_sha256'),
                          'commands': {v: c['argv_sha256'] for v, c in (result.get('commands') or {}).items()},
                          'gates': sorted(set(result['gates'].values()))}, sort_keys=True) + '\n')
        return 0
    if mode == 'pin-observer-successor':
        write(json.dumps(pin_observer_successor(opts['--repo']), sort_keys=True) + '\n')
        return 0
    if mode == 'admit':
        doc, admission_sha256 = admit(opts['--repo'], opts['--commit'], opts['--generation'], opts['--decisions'],
                                      opts['--out'])
        proposed = doc['admission_proposed']
        write(json.dumps({'status': 'ADMISSION_PROPOSED_UNADMITTED' if proposed else 'ADMISSION_HELD',
                          'out': opts['--out'], 'admission_sha256': admission_sha256,
                          'value_digest': (proposed or {}).get('value_digest'),
                          'missing': [m['field'] for m in doc['missing']],
                          'gates': sorted(set(doc['gates'].values()))}, sort_keys=True) + '\n')
        return 0
    summary, generation_sha256, _ = generate(
        opts['--repo'], opts['--commit'], opts['--out'], opts.get('--decisions'), opts.get('--dev2-facts'),
        opts.get('--test2-observation'), observe=mode == 'observe', bootstrap_path=opts.get('--bootstrap-attempt'))
    write(json.dumps({'status': 'GENERATED_UNADMITTED', 'out': opts['--out'],
                      'generation_sha256': generation_sha256, 'missing': [m['field'] for m in summary['missing']],
                      'native_paths': summary['native_paths'],
                      'gates': sorted(set(summary['gates'].values()))}, sort_keys=True) + '\n')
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
