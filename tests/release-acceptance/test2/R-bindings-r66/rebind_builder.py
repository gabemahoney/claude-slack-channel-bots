"""R66 data-only D-to-R rebinding, vector and admission builder (DRAFT / HELD; not an operational entry).

Pure planning over explicit public RECORD DATA. It performs no Git, Source-helper import or exec,
host/tool/profile observation, SSH, Docker, staging, network or environment read, and writes nothing.
It reads only the own-scratch M kit members it pins (to rebuild an R derivative in memory) and an
optional record file named on the command line. Kit members run only after the kit manifest equals the
builtin EXPECTED_M_MANIFEST (Root-accepted M kit) and every member equals its manifest pin; a supplied
record pin must equal that same constant. The default plan executes only own authority.py and the
assembled literal header after the fixed M manifest check. assemble.py executes only for phase-R
regeneration, after the same checks.

Nothing here establishes truth. A digest-shaped or "reference" input is not proof of a release, a
current fact or an MI approval; Root/MI evidence review and MI's go are outside this builder. All seven
sealed authority kinds stay UNESTABLISHED and every operational verb stays HELD. A binding proposal
(separately labelled) needs every binding input. Proposed vectors and admission_proposed additionally
need BOTH preseal kit pins, present and matched: kit.m_manifest_sha256 == EXPECTED_M_MANIFEST, and
kit.manifest_sha256 == the reviewed kit the vectors name (phase M: the current M kit manifest, i.e.
EXPECTED_M_MANIFEST; phase R: the manifest of the UNESTABLISHED R derivative computed here, which Root
accepts after reviewing its bytes). Either pin missing gives a missing input and no vectors/admission;
either mismatched refuses. Vectors are always UNADMITTED_NOT_RELEASED.

Acyclic order: derive the UNESTABLISHED kit/data -> Root review and preseal code pin -> vectors ->
actual MI approval -> sealed authority and FINAL runtime-packet manifest. The preseal pin is not the
final admission-dependent sealed manifest, and the final manifest is never required before its own
vectors or approval.
"""
import ast
import base64
import hashlib
import json
import os
import re
import sys

# Kit and output locations follow this file inside the checked-in test2 tree.
B = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Retained scratch records, named below only as static references; never read or required.
RETAINED = '/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12'
KIT = B + '/M-native-recovery-a53d8130-r66'
# The reviewed M kit manifest. Enforced before any kit member is executed, so a changed and
# self-consistently repinned kit is refused rather than run.
EXPECTED_M_MANIFEST = 'c02f15e4c6904a38b03f6a78ad1ba2f75a525e764c0b95f53a8752488e1fc4eb'
OUT_DIR = B + '/R-bindings-r66'
STATUS = 'DRAFT_HELD_UNADMITTED'
VECTOR_LABEL = 'UNADMITTED_NOT_RELEASED_DO_NOT_RUN'
RECORD_SCHEMA = 'r66-rebind-record-v1'
RECORD_MAX = 65536
HEX40 = re.compile(r'[0-9a-f]{40}')
HEX64 = re.compile(r'[0-9a-f]{64}')
HEX16 = re.compile(r'[0-9a-f]{16}')
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
DIRNAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')
HOSTNAME = re.compile(r'[a-z0-9.-]{1,128}')

# D = M: identity of the current main build, restated from retained records (reference data only,
# never a CURRENT_RUN_OBSERVATION): binding.template.json, M-native-a53d8130-v2/packet-sha256.json,
# the frozen R60 capsule constants and host.py/native-api.ts/remote-read.py's 1655-file map count.
M_IDENTITY = {
    'commit': 'a53d81300e9abe77d594042b0950b1e81d79bd4f',
    'tree': '19ec21dd7e68c73040abff79cfe7deb8958d5a51',
    'lane_plan_sha256': '18c063cb50856904d68e038c1ef71ee0eac4036250155ec923b27de77bd0f5ed',
    'native_wrapper_sha256': '43f990f27409b1ccc93af94e25f78724f40260575f377f4a53836a6d9da61148',
    'source_map_sha256': 'b4bd1f92cca3005df664cda5fb78d608afac4db360271313f7d642ebbbe501db',
    'source_map_file_count': 1655,
    'source_dir': 'M-native-a53d8130-v2',
    # Runtime path roles. SOURCE is the Source checkout the kit reads and imports; at R it is the frozen
    # b.ptr checkout, never the moving main checkout. The native folder is where the generation already
    # wrote run-native.py and the inode-bound source-inputs.json; the sealed kit points at it instead of
    # anything moving. native_folder is the Python form (pathlib keeps an absolute right operand);
    # native_map_from_kit is the TS form relative to the kit root (node path.join normalizes it).
    'source': '/home/horde/projects/claude-slack-channel-bots-project/claude-slack-channel-bots-main',
    'native_folder': 'M-native-a53d8130-v2',
    'native_map_from_kit': '../M-native-a53d8130-v2',
    'capsule_sha256': '94a04ab1669047fc7c1d77533d312b98ed9de3bfb1cb5066de5d63ab56192f98',
}
M_REFERENCES = {
    'kind': 'REFERENCE_FROM_RETAINED_RECORDS_NOT_CURRENT_OBSERVATION',
    'native_wrapper_path': B + '/M-native-a53d8130-v2/run-native.py',
    'source_map_path': B + '/M-native-a53d8130-v2/source-inputs.json',
    # Static reference copied from Root's retained record r66-records/m-retained-authority-reference.json;
    # the builder does not read or validate this file and it grants no native, current-host or R credit.
    'bootstrap_authority': {'kind': 'RETAINED_ACCEPTED_M_BOOTSTRAP_ONLY_NOT_CURRENT_HOST_OR_R',
                            'path': RETAINED + '/M-bootstrap-a53d8130-v5.gate-accepted.json',
                            'sha256': '84df4083611289b72d8a1a8a53008ef04acc461e10d02493511dd096924ba163'},
    'native_qualification': 'UNKNOWN: only INERT M-native-a53d8130-v2/native-qualification.template.json exists',
    'ordinary_R51': {'acceptance': RETAINED + '/r51-final-records/code-accepted.json',
                     'seal': 'e093e78967306974a99ad2625bd6a1d014475d4854384b276a1be74e756751d2',
                     'bound_commit': 'a53d81300e9abe77d594042b0950b1e81d79bd4f'},
}
# Source/ordinary/native references that the real R needs regenerated from R itself (later, by their
# own reviewed producers). This builder neither produces nor fakes any of them.
REGENERATE_FOR_R = (
    'META1 mechanical release receipt: Release 0.20.1 commit and local tag R (commit, tree)',
    'R Source map source-inputs.json (sha256 and file count) in a NEW <source_dir> for R',
    'R original native wrapper run-native.py (COMMIT/TREE for R) and its packet-sha256.json, same NEW <source_dir>',
    'R original native qualification acceptance (binding.native path+sha256), independent of this kit',
    'R original bootstrap authority acceptance (binding.authority path+sha256), independent of this kit',
    'R lane-plan sha256 (R59 lane plan over R) for the R capsule copy',
    'R ordinary R51 inputs and acceptance: R51 seal e093e789... binds commit D, so no D credit transfers',
)

# Allowlisted rebind catalogue: (member, exact context template, expected count). Templates name
# identity roles in braces; every other byte must stay identical. Before rebinding, the bare M literal
# count per role in each member must equal the catalogued total (no uncatalogued occurrence).
CATALOGUE = (
    ('exec-prologue.py', "COMMIT = '{commit}'", 1),
    ('recovery.py', "COMMIT = '{commit}'", 1),
    ('recovery.py', "TREE = '{tree}'", 1),
    ('recovery.py', "OLD = BASE / '{native_folder}'", 1),
    ('recovery.py', "SOURCE = Path('{source}')", 1),
    ('assemble.py', "CAPSULE_PIN = '{capsule_sha256}'", 1),
    ('assemble.py', "COMMIT = '{commit}'", 1),
    ('host.py', "len(source_map.get('files',{{}}))=={source_map_file_count},'source-map-identity'", 1),
    ('remote-read.py', "len(inventory)=={source_map_file_count})", 1),
    ('native-api.ts', "export const COMMIT = '{commit}'", 1),
    ('native-api.ts', "export const TREE = '{tree}'", 1),
    ('native-api.ts', "export const SOURCE = '{source}'", 1),
    ('native-api.ts', "join(ROOT, '{native_map_from_kit}/source-inputs.json')", 1),
    ('native-api.ts', "Object.keys(map.files).length === {source_map_file_count})", 1),
    ('native-api.ts', "runCollabPart(args: string[], transfer: Transfer, source: string{suffix_param}): Promise<number>", 1),
    ('native-api.ts', "makeTransfer(api.operatorTransport(), deps), SOURCE{suffix_arg})", 1),
    ('native-api.ts', "deps: BridgeDeps): Promise<number> {{{run_guard}\n  return api.runCollabPart(", 1),
    ('check-adapter.ts', "join(ROOT, '../{source_dir}')", 2),
    ('check-fakes.py', "COMMIT = '{commit}'", 1),
    ('check-fakes.py', "'commit': COMMIT, 'tree': '{tree}'", 1),
    ('binding.template.json', '"commit": "{commit}"', 1),
    ('binding.template.json', '"tree": "{tree}"', 1),
    ('binding.template.json', '"native_wrapper_sha256": "{native_wrapper_sha256}"', 1),
    ('binding.template.json', '"source_map_sha256": "{source_map_sha256}"', 1),
    ('manifest.json', '"capsule_diagnostic_sha256": "{capsule_sha256}"', 1),
    ('manifest.json', '"run_native_sha256": "{native_wrapper_sha256}"', 1),
    ('manifest.json', '"source_commit": "{commit}"', 1),
    ('manifest.json', '"source_inputs_sha256": "{source_map_sha256}"', 1),
    ('manifest.json', '"source_tree": "{tree}"', 1),
    ('<capsule>', "SOURCE_COMMIT = '{commit}'", 1),
    ('<capsule>', "SOURCE_TREE = '{tree}'", 1),
    ('<capsule>', "LANE_PLAN_SHA256 = '{lane_plan_sha256}'", 1),
)
# Roles whose bare literal is unique enough to count globally per member. source_map_file_count is
# deliberately not one: only its exact named count-field contexts (host.py, remote-read.py,
# native-api.ts rows above) are catalogued, and the R count may legitimately equal M's. There is no
# global bare-number scan, so a new uncatalogued count context needs the next catalogue check.
BARE_ROLES = ('commit', 'tree', 'lane_plan_sha256', 'native_wrapper_sha256', 'source_map_sha256',
              'source_dir', 'capsule_sha256', 'source')
# The two native-folder roles share source_dir's M literal; their contexts count toward source_dir's bare
# total through their M expansion (see rebind), so they need no separate global scan.
PATH_ROLES = ('native_folder',)
# Template-only roles for the R run identity (generation-derived, optional input roles run_suffix and
# run_tree_hash, always together). M and an R identity without them expand them to nothing, so those rows leave
# native-api.ts byte-identical. An R identity passes the suffix as runCollabPart's fourth argument, so the remote
# is fixed before launch, and runAPI refuses every transfer and the launch handshake, the first transfer included,
# unless Source's saved collab1-state.json names that commit, remote and archived treeHash. Argv and cwd are not changed.
RUN_ROLES = ('run_suffix', 'run_tree_hash')
NO_SUFFIX = {'suffix_param': '', 'suffix_arg': '', 'run_guard': ''}
RUN_GUARD = ("\n  const saved = () => { const run = deps.state()"
             "\n    need(run.commit === COMMIT && run.remote === `cscb-sched-lanes/${COMMIT}-%s` && run.treeHash === '%s') }"
             "\n  const operatorTransport = api.operatorTransport, handshake = deps.handshake"
             "\n  api = { ...api, operatorTransport: () => { const plain = operatorTransport()"
             "\n    return { async call(argv, input) { saved(); return plain.call(argv, input) } } } }"
             "\n  deps = { ...deps, async handshake(argv, remote) { saved(); return handshake(argv, remote) } }")


def suffix_roles(identity):
    suffix = identity.get('run_suffix')
    if suffix is None:
        return dict(NO_SUFFIX)
    return {'suffix_param': ', suffix: string', 'suffix_arg': ", '%s'" % suffix,
            'run_guard': RUN_GUARD % (suffix, identity['run_tree_hash'])}


# Regenerated, never substituted: the assembled prologue (from rebound members + R capsule) and pins.
REGENERATED = ('prologue.assembled.py', 'manifest.json files{}', 'SHA256SUMS', 'HANDOFF.md (prose, by a writer)')
SEALED_KINDS = 7
STRING_LIMIT = 98304


class Refused(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise Refused(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def read(path, bound=1 << 21):
    with open(path, 'rb') as handle:
        raw = handle.read(bound + 1)
    need(len(raw) <= bound, 'OVERSIZE_FILE')
    return raw


def kit_scope(name, raw):
    scope = {'__name__': 'rebind_' + name.replace('.', '_').replace('-', '_')}
    exec(compile(raw, KIT + '/' + name, 'exec'), scope)
    return scope


def load_kit(kit=KIT, manifest_sha256=None):
    """Read the M kit members named by its manifest. Before anything is executed, the manifest must
    equal EXPECTED_M_MANIFEST (always) and the caller's pin (when given), and every member must match
    its manifest pin."""
    if manifest_sha256 is not None:
        need(manifest_sha256 == EXPECTED_M_MANIFEST, 'STALE_KIT_MANIFEST')
    manifest_raw = read(kit + '/manifest.json')
    need(sha(manifest_raw) == EXPECTED_M_MANIFEST, 'UNACCEPTED_KIT_MANIFEST')
    manifest = json.loads(manifest_raw)
    members = {'manifest.json': manifest_raw}
    for name, pin in manifest['files'].items():
        raw = read(kit + '/' + name)
        need(sha(raw) == pin, 'STALE_KIT_MEMBER:' + name)
        members[name] = raw
    head = {}
    assembled = members['prologue.assembled.py']
    exec(compile(assembled.split(b'\n"""Test2 exec prologue', 1)[0], 'header', 'exec'), {}, head)
    need(sha(head['CAPSULE']) == M_IDENTITY['capsule_sha256'], 'CAPSULE_PIN')
    members['<capsule>'] = head['CAPSULE']
    authority = kit_scope('authority.py', members['authority.py'])
    sealed = authority['SEALED']
    need(len(sealed) == SEALED_KINDS and all(e['status'] == authority['UNESTABLISHED'] and e['value'] is None
                                            for e in sealed.values()), 'AUTHORITY_NOT_HELD')
    return members, manifest, authority


def literal(identity, role):
    value = identity[role]
    return str(value)


def expand(template, identity):
    roles = {k: literal(identity, k) for k in identity if k not in RUN_ROLES}
    roles.update(suffix_roles(identity))
    return template.format(**roles)


INPUT_ROLES = tuple(k for k in M_IDENTITY if k != 'capsule_sha256')  # the R capsule sha is computed


def check_identity(identity, phase):
    need(type(identity) is dict and set(identity) in (set(INPUT_ROLES), set(INPUT_ROLES) | set(RUN_ROLES)),
         'MALFORMED:identity')
    if 'run_suffix' in identity:
        need(phase == 'R' and type(identity['run_suffix']) is str and HEX16.fullmatch(identity['run_suffix']),
             'MALFORMED:run_suffix')
        need(type(identity['run_tree_hash']) is str and HEX64.fullmatch(identity['run_tree_hash']),
             'MALFORMED:run_tree_hash')
    need(type(identity['commit']) is str and HEX40.fullmatch(identity['commit']), 'MALFORMED:commit')
    need(type(identity['tree']) is str and HEX40.fullmatch(identity['tree']), 'MALFORMED:tree')
    for k in ('lane_plan_sha256', 'native_wrapper_sha256', 'source_map_sha256'):
        need(type(identity[k]) is str and HEX64.fullmatch(identity[k]), 'MALFORMED:' + k)
    need(type(identity['source_map_file_count']) is int and 0 < identity['source_map_file_count'] < 100000,
         'MALFORMED:source_map_file_count')
    need(type(identity['source_dir']) is str and DIRNAME.fullmatch(identity['source_dir']), 'MALFORMED:source_dir')
    need(canon(identity['source']), 'MALFORMED:source')
    if phase == 'M':
        need(identity == {k: M_IDENTITY[k] for k in INPUT_ROLES}, 'WRONG_M_BASE')
        return
    need(phase == 'R', 'MALFORMED:phase')
    need(identity['commit'] != M_IDENTITY['commit'] and identity['tree'] != M_IDENTITY['tree'], 'R_EQUALS_D')
    for k in ('lane_plan_sha256', 'native_wrapper_sha256', 'source_map_sha256', 'source_dir'):
        need(identity[k] != M_IDENTITY[k], 'OLD_SOURCE_IDENTITY:' + k)
    need(identity['source'] != M_IDENTITY['source'], 'OLD_SOURCE_IDENTITY:source')
    folder = identity['native_folder']
    need(canon(folder) and folder.rsplit('/', 1)[1] == identity['source_dir'], 'MALFORMED:native_folder')
    need(not (folder == identity['source'] or folder.startswith(identity['source'] + '/')),
         'MALFORMED:native_folder-inside-source')
    rel = identity['native_map_from_kit']
    parts = rel.split('/') if type(rel) is str else []
    ups = len(parts) - len([p for p in parts if p != '..'])
    need(type(rel) is str and len(rel) <= 4095 and '\x00' not in rel and 0 < ups < len(parts)
         and parts[:ups] == ['..'] * ups and all(p not in ('', '.', '..') for p in parts[ups:])
         and parts[-1] == identity['source_dir'], 'MALFORMED:native_map_from_kit')
    bare = [str(identity[k]) for k in BARE_ROLES if k != 'capsule_sha256']
    need(len(set(bare)) == len(bare), 'MALFORMED:identity-collision')


def rebind(members, r_identity):
    """Strict substitution of the catalogued literals for a NEW R derivative, in memory.

    Returns ({member: new bytes}, report). The R capsule's sha is not an input: it is computed here from
    the rebound capsule and then itself substituted into assemble.py/manifest.json."""
    out = {}
    report = {}
    by_member = {}
    for member, template, count in CATALOGUE:
        by_member.setdefault(member, []).append((template, count))
    staged = dict(r_identity)
    order = ['<capsule>'] + sorted(m for m in by_member if m != '<capsule>')
    for member in order:
        text = members[member].decode('utf-8')
        rows = by_member[member]
        for role in BARE_ROLES:
            m_bare = literal(M_IDENTITY, role)
            # Each catalogued context accounts for the M bare literal as often as its M expansion holds it.
            expected = sum(c * expand(t, M_IDENTITY).count(m_bare) for t, c in rows)
            need(text.count(m_bare) == expected, 'UNALLOWLISTED_OCCURRENCE:%s:%s' % (member, role))
            if role in staged:  # the R capsule sha exists only after the capsule row
                need(text.count(literal(staged, role)) == 0, 'R_LITERAL_PREEXISTS:%s:%s' % (member, role))
        new = text
        for template, count in rows:
            before, after = expand(template, M_IDENTITY), expand(template, staged)
            need(new.count(before) == count, 'CATALOGUE_COUNT:%s:%s' % (member, template))
            new = new.replace(before, after)
            need(new.count(after) == count, 'CATALOGUE_RESULT:%s:%s' % (member, template))
        for role in BARE_ROLES:
            need(new.count(literal(M_IDENTITY, role)) == 0, 'RESIDUAL_M_LITERAL:%s:%s' % (member, role))
        # Round trip: reversing only the catalogued contexts gives back the exact M bytes.
        back = new
        for template, count in rows:
            back = back.replace(expand(template, staged), expand(template, M_IDENTITY))
        need(back == text, 'NONBINDING_CHANGED:' + member)
        if member == 'native-api.ts' and 'run_suffix' in staged:
            need(text.count(staged['run_suffix']) == 0 and new.count("'%s'" % staged['run_suffix']) == 1,
                 'RUN_SUFFIX_NOT_BOUND_ONCE')
            need(text.count(staged['run_tree_hash']) == 0 and new.count("'%s'" % staged['run_tree_hash']) == 1
                 and new.count('api.operatorTransport') == 2 and new.count('deps.handshake') == 2,
                 'RUN_GUARD_NOT_BOUND_ONCE')
        out[member] = new.encode('utf-8')
        report[member] = {'before_sha256': sha(members[member]), 'after_sha256': sha(out[member]),
                          'rows': [[t, c] for t, c in rows]}
        if member == '<capsule>':
            staged['capsule_sha256'] = sha(out[member])
            need(staged['capsule_sha256'] != M_IDENTITY['capsule_sha256'], 'CAPSULE_UNCHANGED')
    for name, raw in out.items():
        if name.endswith('.py') or name == '<capsule>':
            m_tree = ast.dump(ast.parse(members[name]))
            r_tree = ast.dump(ast.parse(raw))
            for role in BARE_ROLES + PATH_ROLES + ('source_map_file_count',):
                r_tree = r_tree.replace(repr(literal(staged, role)), repr(literal(M_IDENTITY, role)))
                r_tree = r_tree.replace('value=%s)' % literal(staged, role), 'value=%s)' % literal(M_IDENTITY, role))
            need(r_tree == m_tree, 'AST_CHANGED:' + name)
    return out, report, staged


def regenerate(members, rebound, authority):
    """Rebuild the R assembled prologue with the REBOUND assemble.py (its CAPSULE_PIN is the R capsule
    sha) and re-pin manifest files{} and SHA256SUMS. Frozen M bytes are never touched."""
    asm = kit_scope('assemble.py', rebound['assemble.py'])
    prologue = asm['assemble'](rebound['exec-prologue.py'], rebound['<capsule>'], members['trusted_admin_policy.py'],
                               authority['sealed_prologue_constants'](authority['SEALED']))
    files = {}
    final = {}
    for name in json.loads(members['manifest.json'])['files']:
        raw = prologue.encode('utf-8') if name == 'prologue.assembled.py' else rebound.get(name, members[name])
        final[name] = raw
        files[name] = sha(raw)
    manifest = json.loads(rebound['manifest.json'])
    manifest['files'] = files
    manifest_raw = (json.dumps(manifest, indent=2, sort_keys=True) + '\n').encode()
    sums = ''.join('%s  %s\n' % (files[n], n) for n in sorted(files)) + '%s  manifest.json\n' % sha(manifest_raw)
    final['manifest.json'] = manifest_raw
    final['SHA256SUMS'] = sums.encode()
    return final, asm, prologue


def size_gate(asm, prologue, commit, run_suffix='f' * 16):
    remote = 'cscb-sched-lanes/' + commit + '-' + run_suffix
    location = '/home/horde/' + remote
    public = base64.b64encode(json.dumps({'classes': {c: {'cwd': location + '/tree'} for c in (
        'native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')}}, separators=(',', ':')).encode()).decode()
    sizes, ok = asm['argv_sizes'](prologue, remote, public)
    need(ok and all(v <= STRING_LIMIT for v in sizes.values()), 'OVERSIZE_LITERAL')
    return sizes


# ------------------------------------------------------------------ binding / vectors / admission

FORBIDDEN_KEYS = frozenset(('status', 'established', 'sealed', 'record_sha256', 'admitted', 'approved', 'go'))
FORBIDDEN_VALUES = frozenset(('ESTABLISHED_REVIEWED', 'ESTABLISHED', 'ADMITTED', 'SEALED'))
RECORD_KEYS = ('schema', 'fixture', 'phase', 'source', 'originals', 'binding_values', 'kit', 'operator',
               'window', 'mi', 'expected_binding_sha256')
# Each missing slot names who supplies it and when it becomes known.
MISSING_NOTES = {
    'source.identity': 'META1 mechanical release receipt for R, then R Source map/wrapper/lane plan regeneration',
    'source.release_receipt': 'META1 publish-prepare receipt (path+sha256) for commit/tag R',
    'originals.authority': 'R original bootstrap authority acceptance, independent of this kit',
    'originals.native': 'R original native qualification acceptance, independent of this kit',
    'binding_values.dev2.hostname': 'Root-reviewed dev2 current-facts record (pre-launch)',
    'binding_values.dev2.boot': 'Root-reviewed dev2 current-facts record (pre-launch)',
    'binding_values.test2_boot': 'Root-reviewed test2 current-facts record (pre-launch)',
    'binding_values.tools.python': 'Root-reviewed dev2 tool pin (path+sha256)',
    'binding_values.tools.ssh': 'Root-reviewed dev2 tool pin (path+sha256)',
    'binding_values.tools.bash': 'Root-reviewed dev2 tool pin (path+sha256)',
    'source.run_identity': 'generation-derived run suffix (sha256 over commit and the validated bootstrap nonce)',
    'kit.m_manifest_sha256': "Root's accepted receipt for this M kit manifest (must equal EXPECTED_M_MANIFEST)",
    'kit.root': ('Phase M: a staged copy of the reviewed M kit whose manifest SHA equals EXPECTED_M_MANIFEST; '
                 'phase R: the NEW R kit directory holding the computed derivative. Root preseal review verifies '
                 'the actual named root bytes match kit.manifest_sha256; this pure builder does not read kit.root.'),
    'kit.manifest_sha256': ("Root's accepted PRESEAL receipt for the kit the vectors name (phase M: current M "
                            'manifest; phase R: computed UNESTABLISHED R derivative manifest); not the final sealed manifest'),
    'operator.python': 'Root-reviewed dev2 operator Python path (absolute, canonical)',
    'operator.binding_path': 'absolute path Root will write the accepted binding to',
    'window.start_utc': 'MI admission window start (proposed Dec27 08:00Z is NOT admission)',
    'window.end_utc': 'MI admission window end (proposed Dec28 06:00Z is NOT admission)',
    'mi.approval_reference_identifier': 'MI actual stable public approval-reference identifier',
    'mi.recovery_after_window_end': 'MI explicit true/false choice; never defaulted',
}


def scan_promotion(value, path='record'):
    if type(value) is dict:
        for key, item in value.items():
            need(type(key) is str and key.lower() not in FORBIDDEN_KEYS, 'AUTHORITY_PROMOTION:' + path + '.' + str(key))
            scan_promotion(item, path + '.' + key)
    elif type(value) is list:
        for item in value:
            scan_promotion(item, path)
    elif type(value) is str:
        need(value.upper() not in FORBIDDEN_VALUES, 'AUTHORITY_PROMOTION:' + path)


def canon(value):
    # LEXICAL only. Physical alias (symlink/bind) exclusion belongs to the later held-FD, Source and
    # operator validation; it is never claimed from this offline check.
    return (type(value) is str and value.startswith('/') and '\x00' not in value and len(value) <= 4095
            and value != '/' and all(s not in ('', '.', '..') for s in value[1:].split('/')))


def pin(value, field):
    if value is None:
        return None
    need(type(value) is dict and set(value) == {'path', 'sha256'} and canon(value['path'])
         and type(value['sha256']) is str and HEX64.fullmatch(value['sha256']), 'MALFORMED:' + field)
    return value


def get(record, dotted):
    node = record
    for part in dotted.split('.'):
        if type(node) is not dict or node.get(part) is None:
            return None
        node = node[part]
    return node


def not_self(path, field, kit_root):
    roots = [KIT, OUT_DIR] + ([kit_root] if kit_root else [])
    need(not any(path == r or path.startswith(r + '/') for r in roots), 'SELF_REFERENCE:' + field)


def plan(record=None, kit=KIT):
    """Return the DRAFT/HELD package for one record (None: the effect-free default plan)."""
    record = {} if record is None else record
    need(type(record) is dict and set(record) <= set(RECORD_KEYS), 'MALFORMED:record-keys')
    need(len(json.dumps(record)) <= RECORD_MAX, 'OVERSIZE_RECORD')
    scan_promotion(record)
    if record:
        need(record.get('schema') == RECORD_SCHEMA, 'MALFORMED:schema')
        need(record.get('fixture') in ('FAKE', 'REAL'), 'MALFORMED:fixture')
    phase = record.get('phase', 'R')
    kit_info = record.get('kit') or {}
    need(type(kit_info) is dict and set(kit_info) <= {'root', 'manifest_sha256', 'm_manifest_sha256'}, 'MALFORMED:kit')
    m_pin = kit_info.get('m_manifest_sha256')
    need(m_pin is None or (type(m_pin) is str and HEX64.fullmatch(m_pin)), 'MALFORMED:kit.m_manifest_sha256')
    members, manifest, authority = load_kit(kit, m_pin)
    out = {'status': STATUS, 'phase': phase, 'fixture': record.get('fixture'),
           'gates': {k: authority['SEALED'][k]['status'] for k in authority['KINDS']},
           'operational': 'HELD', 'operator_catalogue': {
               'outer_flags': list(authority['OPERATOR_OUTER_FLAGS']), 'verbs': authority['OPERATOR_VERBS']},
           'm_identity': M_IDENTITY, 'm_references': M_REFERENCES, 'regenerate_for_r': list(REGENERATE_FOR_R),
           'rebind_catalogue': [list(row) for row in CATALOGUE], 'regenerated_not_substituted': list(REGENERATED),
           'proposed_window_reference': {'start_utc': '2026-12-27T08:00:00Z', 'end_utc': '2026-12-28T06:00:00Z',
                                         'admission_cutoff_utc': '2026-12-27T07:00:00Z', 'is_admission': False},
           'missing': [], 'binding': None, 'binding_sha256': None, 'vectors': None, 'admission_proposed': None}
    missing = out['missing']

    def miss(field):
        missing.append({'field': field, 'supplied_by': MISSING_NOTES[field]})

    if m_pin is None:
        miss('kit.m_manifest_sha256')
    identity = get(record, 'source.identity')
    kit_root = get(record, 'kit.root')
    if kit_root is not None:
        need(canon(kit_root) and kit_root != KIT, 'MALFORMED:kit.root')
    staged = None
    if identity is None:
        miss('source.identity')
    else:
        check_identity(identity, phase)
        if phase == 'R':
            rebound, report, staged = rebind(members, identity)
            final, asm, prologue = regenerate(members, rebound, authority)
            out['rebind_report'] = report
            out['r_derivative'] = {'manifest_sha256': sha(final['manifest.json']), 'capsule_sha256': staged['capsule_sha256'],
                                   'members': {n: sha(r) for n, r in sorted(final.items())},
                                   'argv_sizes': size_gate(asm, prologue, identity['commit'],
                                                           identity.get('run_suffix', 'f' * 16)), 'written': False}
        else:
            staged = dict(M_IDENTITY)
            out['r_derivative'] = None
    receipt = pin(get(record, 'source.release_receipt'), 'source.release_receipt')
    if phase == 'R' and receipt is None:
        miss('source.release_receipt')
    if receipt is not None:
        not_self(receipt['path'], 'source.release_receipt', kit_root)
    originals = {}
    for name in ('authority', 'native'):
        value = pin(get(record, 'originals.' + name), 'originals.' + name)
        if value is None:
            miss('originals.' + name)
        else:
            not_self(value['path'], 'originals.' + name, kit_root)
            need(not value['path'].endswith(('/manifest.json', '/authority.py', '/sealed-authority.generated.ts')),
                 'SELF_REFERENCE:originals.' + name)
            originals[name] = value
    bv = record.get('binding_values') or {}
    need(type(bv) is dict and set(bv) <= {'dev2', 'test2_boot', 'tools'}, 'MALFORMED:binding_values')
    dev2 = bv.get('dev2') or {}
    need(type(dev2) is dict and set(dev2) <= {'hostname', 'boot'}, 'MALFORMED:binding_values.dev2')
    host = dev2.get('hostname')
    if host is None:
        miss('binding_values.dev2.hostname')
    else:
        need(type(host) is str and HOSTNAME.fullmatch(host) and 'test' not in host, 'MALFORMED:dev2.hostname')
    boots = {}
    for field, value in (('binding_values.dev2.boot', dev2.get('boot')), ('binding_values.test2_boot', bv.get('test2_boot'))):
        if value is None:
            miss(field)
        else:
            need(type(value) is str and UUID.fullmatch(value), 'MALFORMED:' + field)
            boots[field] = value
    tools = bv.get('tools') or {}
    need(type(tools) is dict and set(tools) <= {'python', 'ssh', 'bash'}, 'MALFORMED:binding_values.tools')
    for role in ('python', 'ssh', 'bash'):
        if pin(tools.get(role), 'tools.' + role) is None:
            miss('binding_values.tools.' + role)
    if kit_root is None:
        miss('kit.root')
    kit_pin = get(record, 'kit.manifest_sha256')
    if kit_pin is None:
        miss('kit.manifest_sha256')
    else:
        need(type(kit_pin) is str and HEX64.fullmatch(kit_pin), 'MALFORMED:kit.manifest_sha256')
        if staged is not None and phase == 'R':
            need(kit_pin == out['r_derivative']['manifest_sha256'], 'STALE_KIT_MANIFEST')
        elif staged is not None:
            need(kit_pin == EXPECTED_M_MANIFEST, 'STALE_KIT_MANIFEST')
    kit_pins_matched = staged is not None and m_pin is not None and kit_pin is not None
    python = get(record, 'operator.python')
    binding_path = get(record, 'operator.binding_path')
    for field, value in (('operator.python', python), ('operator.binding_path', binding_path)):
        if value is None:
            miss(field)
        else:
            need(canon(value), 'ALIAS_OR_MALFORMED:' + field)
    if binding_path is not None and kit_root is not None:
        not_self(binding_path, 'operator.binding_path', None)

    binding_complete = staged is not None and not [m for m in missing if m['field'].startswith(
        ('source.', 'originals.', 'binding_values.'))]
    if binding_complete and phase == 'R' and 'run_suffix' not in identity:
        # Without a bound suffix the sealed kit's runCollabPart would draw a random remote at launch.
        miss('source.run_identity')
        binding_complete = False
    if binding_complete:
        binding = {'version': 2, 'accepted': True, 'role': 'dev2',
                   'dev2': {'hostname': host, 'account': 'horde', 'uid': 1000, 'boot': boots['binding_values.dev2.boot']},
                   'test2_boot': boots['binding_values.test2_boot'], 'commit': staged['commit'], 'tree': staged['tree'],
                   'native_wrapper_sha256': staged['native_wrapper_sha256'], 'source_map_sha256': staged['source_map_sha256'],
                   'tools': {r: dict(tools[r]) for r in ('python', 'ssh', 'bash')},
                   'authority': dict(originals['authority']), 'native': dict(originals['native'])}
        raw = (json.dumps(binding, indent=2, sort_keys=True) + '\n').encode()
        out['binding'] = {'label': 'PROPOSED_FOR_ROOT_ACCEPTANCE_NOT_WRITTEN', 'value': binding,
                          'bytes_utf8': raw.decode()}
        out['binding_sha256'] = sha(raw)
        expected = record.get('expected_binding_sha256')
        if expected is not None:
            need(expected == out['binding_sha256'], 'STALE_BINDING_DIGEST')
    out['vector_gate'] = {'requires': ['binding', 'operator.python', 'operator.binding_path', 'kit.root',
                                       'kit.m_manifest_sha256', 'kit.manifest_sha256'],
                          'kit_pins_matched': kit_pins_matched}
    if binding_complete and python and binding_path and kit_root and kit_pins_matched:
        partial = {'operator_python': python}
        vectors = {}
        for verb in authority['OPERATOR_VERBS']:
            argv = authority['operator_argv'](partial, kit_root, verb, binding_path, out['binding_sha256'])
            vectors[verb] = {'argv': argv, 'argv_sha256': authority['argv_sha256'](argv)}
        out['vectors'] = {'label': VECTOR_LABEL, 'by_verb': vectors}
        identifier = get(record, 'mi.approval_reference_identifier')
        choice = (record.get('mi') or {}).get('recovery_after_window_end')
        start, end = get(record, 'window.start_utc'), get(record, 'window.end_utc')
        for field, value in (('window.start_utc', start), ('window.end_utc', end),
                             ('mi.approval_reference_identifier', identifier)):
            if value is None:
                miss(field)
        if choice is None:
            miss('mi.recovery_after_window_end')
        else:
            need(type(choice) is bool, 'MALFORMED:mi.recovery_after_window_end')
        if identifier is not None:
            refs = {out['binding_sha256']} | {v['argv_sha256'] for v in vectors.values()}
            need(type(identifier) is str and identifier not in refs and not HEX64.fullmatch(identifier),
                 'SELF_REFERENCE:mi.approval_reference_identifier')
        if None not in (start, end, identifier, choice):
            value = {'argv_sha256': {v: vectors[v]['argv_sha256'] for v in vectors},
                     'mi_reference': authority['mi_reference'](identifier), 'operator_python': python,
                     'recovery_after_window_end': choice, 'window_end_utc': end, 'window_start_utc': start}
            need(authority['VALUE_CHECKS']['admission'](value), 'MALFORMED:admission')
            need(authority['_time'](start) < authority['_time'](end), 'MALFORMED:window')
            need(value['mi_reference'] not in refs, 'SELF_REFERENCE:mi_reference')
            out['admission_proposed'] = {'label': 'PROPOSED_UNADMITTED_NOT_SEALED', 'value': value,
                                         'value_digest': authority['admission_digest'](value)}
    elif binding_complete:
        for field in ('window.start_utc', 'window.end_utc', 'mi.approval_reference_identifier',
                      'mi.recovery_after_window_end'):
            if field not in [m['field'] for m in missing]:
                miss(field)
    else:
        for field in ('window.start_utc', 'window.end_utc', 'mi.approval_reference_identifier',
                      'mi.recovery_after_window_end'):
            miss(field)
    seen = []
    for m in missing:
        if m not in seen:
            seen.append(m)
    out['missing'] = seen
    out['complete_literal_commands'] = False
    out['readiness'] = {
        'offline_packet': 'BUILDER_OUTPUT_ONLY; offline review-ready only after Root checks and fresh HIGH review',
        'fully_sealed_R': 'NOT_READY',
        'why_not_sealed': 'needs real R inputs, current facts, MI approval/window/recovery choice, Root sealing review; '
                          'all seven gates stay UNESTABLISHED in this builder by construction',
    }
    return out


def main(argv, write=sys.stdout.write):
    if len(argv) == 1 and argv[0] == 'plan':
        result = plan(None)
    elif len(argv) == 2 and argv[0] == 'plan':
        raw = read(argv[1], RECORD_MAX)
        result = plan(json.loads(raw))
    else:
        write(json.dumps({'status': 'REFUSED', 'code': 'ARGV'}) + '\n')
        return 2
    write(json.dumps(result, indent=1, sort_keys=True) + '\n')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Refused as refused:
        sys.stdout.write(json.dumps({'status': 'REFUSED', 'code': str(refused)}) + '\n')
        sys.exit(3)
