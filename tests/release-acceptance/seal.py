#!/usr/bin/python3
"""Committed sealing step for the checked-in test2 release-acceptance route.

Called only through ``generate-bindings.py seal``. It never runs native, Docker, SSH, capture, staging,
a job or Git writes. Order (acyclic):

  selected generation -> admission proposal (both re-derived byte for byte here)
  -> seven proof records, each passing its existing R66 predicate (authority.VALUE_CHECKS plus the
     cross-kind checks authority.gate applies) and bound to this commit/generation/admission
  -> one actual review decision per proof from MI or Root, naming the proof's exact digest
  -> sealed authority.py, sealed-authority.generated.ts, assembled prologue, re-pinned manifest and
     SHA256SUMS for the R kit, written into the kit root the admitted vectors already name
  -> the populated authority.gate for every verb, the populated argv size gate (98304 bytes) and
     the four complete operator commands, each checked against the admitted per-verb digest.

Missing proofs or decisions leave the result HELD with the missing names; nothing is defaulted and no
digest-shaped claim stands in for a proof. Launch PID/container identities stay runtime records written
by native-launch, never sealing inputs.
"""
import datetime
import hashlib
import json
import os
import re

SEAL_KIND = 'SEALED_R_RUNTIME_CATALOGUE_FROM_REVIEWED_PROOFS'
PROOF_SCHEMA = 'r68-authority-proof-v1'
DECISION_SCHEMA = 'r68-seal-review-decisions-v1'
DECISIONS_NAME = 'review-decisions.json'
# Written by the committed producer (prove.py) beside the proofs; generate-bindings seal re-derives every
# proof from it byte for byte after the checks here pass.
PROVENANCE_NAME = 'provenance.json'
SOURCE_FILE_MAX = 64 << 20
PROOF_MAX = 65536
HEX40 = re.compile(r'[0-9a-f]{40}')
HEX64 = re.compile(r'[0-9a-f]{64}')
HEX16 = re.compile(r'[0-9a-f]{16}')
RUN_IDENTITY_SCHEMA = 'r68-run-identity-v1'
RUN_IDENTITY_KEYS = {'schema', 'commit', 'suffix', 'remote', 'treeHash', 'derivation'}
RUN_SUFFIX_TAG = b'cscb-r68-run-suffix-v1\0'
ISO = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z')
REVIEWERS = ('MI', 'Root')
# Who may review each kind. MI owns its own admission; Root reviews the evidence kinds.
REVIEWER_OF = {'semantics': 'Root', 'current_facts': 'Root', 'admission': 'MI', 'interpreter': 'Root',
               'socket': 'Root', 'client': 'Root', 'capsule_trust': 'Root'}
PROOF_KEYS = ('schema', 'kind', 'commit', 'tree', 'generation_sha256', 'admission_sha256', 'producer',
              'value', 'evidence')
DECISION_KEYS = ('reviewer', 'decision', 'proof_sha256', 'reference', 'decided_utc')
# Current facts older than this before the admitted window start are stale.
FACTS_MAX_AGE = datetime.timedelta(hours=24)
SEALED_LINE = "SEALED = {kind: {'status': UNESTABLISHED, 'record_sha256': None, 'value': None} for kind in KINDS}\n"
KIT_DIR = 'kit'
# admission.value.argv_sha256 is keyed by the preseal authority's OPERATOR_VERBS (VALUE_CHECKS['admission']),
# so its keys are verb names fixed by code, not claims; every other position keeps the name scan.
TYPED_KEY_POSITIONS = {'admission': ('argv_sha256', 'OPERATOR_VERBS')}


class Refused(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise Refused(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def unique_object(pairs):
    out = {}
    for key, value in pairs:
        need(key not in out, 'DUPLICATE_JSON_KEY')
        out[key] = value
    return out


def load_json(raw, code):
    try:
        return json.loads(raw, object_pairs_hook=unique_object)
    except Refused:
        raise
    except ValueError:
        raise Refused(code)


def utc(text, code):
    need(type(text) is str and ISO.fullmatch(text) is not None, code)
    return datetime.datetime.strptime(text, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=datetime.timezone.utc)


def read_bounded(path, code):
    need(os.path.isfile(path) and not os.path.islink(path), code)
    with open(path, 'rb') as handle:
        raw = handle.read(PROOF_MAX + 1)
    need(len(raw) <= PROOF_MAX, 'OVERSIZE_INPUT:' + code)
    return raw


def read_proofs(proofs_dir, kinds):
    """Each present ``<kind>.proof.json`` plus ``review-decisions.json``; absent ones are reported."""
    need(type(proofs_dir) is str and os.path.isabs(proofs_dir) and os.path.realpath(proofs_dir) == proofs_dir
         and os.path.isdir(proofs_dir), 'MALFORMED:proofs')
    allowed = {k + '.proof.json' for k in kinds} | {DECISIONS_NAME, PROVENANCE_NAME}
    names = set(os.listdir(proofs_dir))
    need(names <= allowed, 'UNEXPECTED_PROOF_FILE')
    proofs, missing = {}, []
    for kind in kinds:
        path = os.path.join(proofs_dir, kind + '.proof.json')
        if os.path.lexists(path):
            proofs[kind] = read_bounded(path, 'proof.' + kind)
        else:
            missing.append('proof.' + kind)
    decisions = None
    path = os.path.join(proofs_dir, DECISIONS_NAME)
    if os.path.lexists(path):
        decisions = read_bounded(path, 'decisions')
    else:
        missing.append('decisions')
    return proofs, decisions, missing


def proof_record(raw, kind, bound, authority, scan):
    doc = load_json(raw, 'MALFORMED:proof.' + kind)
    need(type(doc) is dict and set(doc) == set(PROOF_KEYS), 'MALFORMED:proof.' + kind)
    need(doc['schema'] == PROOF_SCHEMA and doc['kind'] == kind, 'MALFORMED:proof.' + kind)
    for key in ('commit', 'tree', 'generation_sha256', 'admission_sha256'):
        need(doc[key] == bound[key], 'STALE_PROOF:%s.%s' % (kind, key))
    need(type(doc['producer']) is str and doc['producer'].strip() and doc['producer'] not in REVIEWERS,
         'SELF_AUTHORIZED:proof.' + kind)
    need(type(doc['evidence']) is dict and doc['evidence'], 'MALFORMED:proof.%s.evidence' % kind)
    # A proof states facts; it never claims its own acceptance.
    value, typed = doc['value'], TYPED_KEY_POSITIONS.get(kind)
    if (typed is not None and authority['VALUE_CHECKS'][kind](value)
            and set(value[typed[0]]) == set(authority[typed[1]])):
        for name, digest in value[typed[0]].items():
            scan(digest, 'proof.%s.value.%s.%s' % (kind, typed[0], name))
        scan(dict(doc, value={k: v for k, v in value.items() if k != typed[0]}), 'proof.' + kind)
    else:
        scan(doc, 'proof.' + kind)
    need(authority['VALUE_CHECKS'][kind](doc['value']), 'PREDICATE:' + kind)
    return doc


def decision_record(raw, proof_digests):
    doc = load_json(raw, 'MALFORMED:decisions')
    need(type(doc) is dict and set(doc) == {'schema', 'reviews'} and doc['schema'] == DECISION_SCHEMA
         and type(doc['reviews']) is dict, 'MALFORMED:decisions')
    need(set(doc['reviews']) <= set(REVIEWER_OF), 'MALFORMED:decisions.reviews')
    out, missing = {}, []
    refs = set(proof_digests.values())
    for kind in REVIEWER_OF:
        row = doc['reviews'].get(kind)
        if row is None or kind not in proof_digests:
            # A decision without its proof is HELD with the proof named missing.
            if row is None:
                missing.append('decision.' + kind)
            continue
        need(type(row) is dict and set(row) == set(DECISION_KEYS), 'MALFORMED:decision.' + kind)
        need(row['reviewer'] == REVIEWER_OF[kind], 'WRONG_REVIEWER:' + kind)
        need(row['decision'] in ('ACCEPTED', 'REFUSED'), 'MALFORMED:decision.' + kind)
        need(row['proof_sha256'] == proof_digests.get(kind), 'STALE_DECISION:' + kind)
        reference = row['reference']
        need(type(reference) is str and reference.strip() and HEX64.search(reference) is None
             and reference not in refs, 'SELF_REFERENCE:decision.' + kind)
        utc(row['decided_utc'], 'MALFORMED:decision.%s.decided_utc' % kind)
        need(row['decision'] == 'ACCEPTED', 'REVIEW_REFUSED:' + kind)
        out[kind] = row
    return out, missing


def cross_checks(values, admitted, binding, bootstrap_end):
    """The cross-kind rules authority.gate applies, plus the bindings the admitted generation fixes."""
    sem, facts, client = values['semantics'], values['current_facts'], values['client']
    need(sem['client_version'] == client['version'] == facts['client_version'], 'CROSS:semantics-version')
    need(facts['client_sha256'] == client['sha256'], 'CROSS:client-facts')
    need(facts['socket'] == values['socket']['path'], 'CROSS:socket-facts')
    need(values['admission'] == admitted, 'CROSS:admission-not-the-admitted-value')
    python = (binding.get('tools') or {}).get('python')
    need(type(python) is dict and values['interpreter'] == {'path': python['path'], 'sha256': python['sha256']},
         'CROSS:interpreter-not-bound-python')
    need(values['interpreter']['path'] == admitted['operator_python'], 'CROSS:interpreter-not-operator-python')
    observed = utc(facts['observed_utc'], 'PREDICATE:current_facts')
    start = utc(admitted['window_start_utc'], 'PREDICATE:admission')
    need(observed <= start and start - observed <= FACTS_MAX_AGE, 'STALE_PROOF:current_facts.observed_utc')
    if bootstrap_end is not None:
        need(bootstrap_end <= observed, 'STALE_PROOF:current_facts.before-bootstrap')


def sealed_entries(authority, proofs):
    out = {}
    for kind in authority['KINDS']:
        value = proofs[kind]['value']
        digest = authority['admission_digest'](value) if kind == 'admission' else proofs[kind]['_sha256']
        out[kind] = {'status': authority['ESTABLISHED'], 'record_sha256': digest, 'value': value}
    return out


def sealed_authority_source(raw, sealed):
    """authority.py with only its SEALED line replaced by the reviewed literal."""
    text = raw.decode('utf-8')
    need(text.count(SEALED_LINE) == 1, 'AUTHORITY_SEALED_LINE')
    literal = 'SEALED = json.loads(%r)\n' % json.dumps(sealed, sort_keys=True, separators=(',', ':'),
                                                       ensure_ascii=True, allow_nan=False)
    return text.replace(SEALED_LINE, literal).encode('utf-8')


def run_identity_record(raw, commit, binding, native_api):
    """The generation's derived run identity: recomputed suffix, the binding's own bootstrap authority, and
    the preseal kit's native-api.ts passing exactly that suffix to runCollabPart."""
    doc = load_json(raw, 'MALFORMED:run-identity')
    need(type(doc) is dict and set(doc) == RUN_IDENTITY_KEYS and doc['schema'] == RUN_IDENTITY_SCHEMA
         and type(doc['derivation']) is dict, 'MALFORMED:run-identity')
    need(doc['commit'] == commit, 'RUN_IDENTITY_COMMIT')
    nonce, suffix = doc['derivation'].get('nonce'), doc['suffix']
    need(type(nonce) is str and HEX64.fullmatch(nonce) and type(suffix) is str and HEX16.fullmatch(suffix)
         and type(doc['treeHash']) is str and HEX64.fullmatch(doc['treeHash']), 'MALFORMED:run-identity')
    need(doc['derivation'].get('authority_sha256') == (binding.get('authority') or {}).get('sha256'), 'RUN_IDENTITY_AUTHORITY')
    need(suffix == sha(RUN_SUFFIX_TAG + commit.encode() + b'\0' + nonce.encode())[:16], 'RUN_IDENTITY_DERIVATION')
    need(doc['remote'] == 'cscb-sched-lanes/%s-%s' % (commit, suffix), 'RUN_IDENTITY_REMOTE')
    text = native_api.decode('utf-8')
    need(text.count("makeTransfer(api.operatorTransport(), deps), SOURCE, '%s')" % suffix) == 1
         and text.count('api.runCollabPart(') == 1, 'RUN_IDENTITY_NOT_IN_KIT')
    # runAPI must refuse any transfer or launch handshake unless Source's saved record is this commit, remote
    # and archived treeHash.
    need(text.count("run.remote === `cscb-sched-lanes/${COMMIT}-%s` && run.treeHash === '%s')" % (suffix, doc['treeHash'])) == 1
         and text.count('saved();') == 2, 'RUN_IDENTITY_NOT_IN_KIT')
    return doc


def capsule_trust_checks(trust, digests, admission_digest, run_digest):
    """exec-prologue picks the single reference per kind; the references that name records this seal
    holds must be those records' digests."""
    need(all(type(t) is dict and len(t) == 1 for t in trust.values()), 'PREDICATE:capsule_trust.single-reference')
    ref = {kind: next(iter(table)) for kind, table in trust.items()}
    need(ref['current_facts'] == digests['current_facts'], 'CROSS:capsule_trust.current_facts')
    need(ref['semantics_review'] == digests['semantics'], 'CROSS:capsule_trust.semantics_review')
    need(ref['mi_admission'] == admission_digest, 'CROSS:capsule_trust.mi_admission')
    need(ref['run_tuple'] == run_digest, 'CROSS:capsule_trust.run_tuple')
    need(len(set(ref.values())) == len(ref), 'CROSS:capsule_trust.distinct')
    # validate_binding compares every kind's referenced digest with the one public digest of the run binding.
    need(len({next(iter(table.values())) for table in trust.values()}) == 1, 'CROSS:capsule_trust.public_digest')


def scope_of(raw, name):
    scope = {'__name__': 'seal_' + name.replace('.', '_').replace('-', '_')}
    exec(compile(raw, name, 'exec'), scope)
    return scope


def word(text):
    return "'" + text.replace("'", "'\\''") + "'"


def plan(kit_files, plan_doc, admission_doc, bound, bootstrap_end, proofs_dir, scan, sealed_root, run_raw=None):
    """Validate everything and return (result, files). files is None while anything is HELD.

    kit_files: the reproduced preseal R kit (generation kit/), plan_doc: the reproduced plan.json,
    admission_doc: the reproduced admission.json, bound: commit/tree/generation_sha256/admission_sha256,
    run_raw: the reproduced generation's source/run-identity.json bytes.
    """
    preseal = scope_of(kit_files['authority.py'], 'authority.py')
    need(all(preseal['SEALED'][k]['status'] == preseal['UNESTABLISHED'] for k in preseal['KINDS']),
         'PRESEAL_AUTHORITY_NOT_HELD')
    proposed = admission_doc.get('admission_proposed')
    need(type(proposed) is dict and admission_doc.get('missing') == [] and plan_doc.get('binding') is not None,
         'ADMISSION_NOT_COMPLETE')
    admitted = proposed['value']
    need(proposed['value_digest'] == preseal['admission_digest'](admitted), 'ADMISSION_DIGEST')
    need(run_raw is not None, 'RUN_IDENTITY_MISSING')
    run = run_identity_record(run_raw, bound['commit'], plan_doc['binding']['value'], kit_files['native-api.ts'])
    kinds = tuple(preseal['KINDS'])
    raws, decisions_raw, missing = read_proofs(proofs_dir, kinds)
    proofs, digests = {}, {}
    for kind, raw in raws.items():
        proofs[kind] = proof_record(raw, kind, bound, preseal, scan)
        digests[kind] = sha(raw)
    reviews = {}
    if decisions_raw is not None:
        reviews, gaps = decision_record(decisions_raw, digests)
        missing += gaps
    result = {'kind': SEAL_KIND, 'commit': bound['commit'], 'generation_sha256': bound['generation_sha256'],
              'admission_sha256': bound['admission_sha256'], 'missing': sorted(missing),
              'proofs': {k: digests[k] for k in sorted(digests)}}
    if missing:
        result.update(state='SEAL_HELD', gates={k: preseal['UNESTABLISHED'] for k in kinds}, operational='HELD')
        return result, None
    values = {k: proofs[k]['value'] for k in kinds}
    binding = plan_doc['binding']['value']
    cross_checks(values, admitted, binding, bootstrap_end)
    adm_digest = preseal['admission_digest'](admitted)
    capsule_trust_checks(values['capsule_trust'], digests, adm_digest, sha(run_raw))
    need(proofs['capsule_trust']['evidence'].get('run_remote') == run['remote'], 'CROSS:capsule_trust.run_remote')
    for kind in kinds:
        proofs[kind]['_sha256'] = digests[kind]
    sealed = sealed_entries(preseal, proofs)
    authority_raw = sealed_authority_source(kit_files['authority.py'], sealed)
    auth = scope_of(authority_raw, 'authority.py')
    need(all(auth['SEALED'][k]['status'] == auth['ESTABLISHED'] for k in kinds), 'SEAL_NOT_POPULATED')
    start = utc(admitted['window_start_utc'], 'PREDICATE:admission')
    for verb in auth['OPERATOR_VERBS']:
        try:
            auth['gate'](auth['SEALED'], start, purpose=verb)
        except auth['Unestablished'] as error:
            raise Refused('POPULATED_GATE:' + str(error))
    asm = scope_of(kit_files['assemble.py'], 'assemble.py')
    head = {}
    exec(compile(kit_files['prologue.assembled.py'].split(b'\n"""Test2 exec prologue', 1)[0], 'header', 'exec'), {}, head)
    prologue = asm['assemble'](kit_files['exec-prologue.py'], head['CAPSULE'], kit_files['trusted_admin_policy.py'],
                               auth['sealed_prologue_constants'](auth['SEALED']))
    remote = run['remote']
    public = __import__('base64').b64encode(json.dumps({'classes': {c: {'cwd': '/home/horde/' + remote + '/tree'} for c in (
        'native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')}}, separators=(',', ':')).encode()).decode()
    sizes, fits = asm['argv_sizes'](prologue, remote, public)
    need(fits and all(v <= asm['STRING_LIMIT'] for v in sizes.values()), 'OVERSIZE_LITERAL')
    files = {name: raw for name, raw in kit_files.items() if name not in ('manifest.json', 'SHA256SUMS')}
    files['authority.py'] = authority_raw
    files['sealed-authority.generated.ts'] = asm['sealed_ts'](auth).encode('utf-8')
    files['prologue.assembled.py'] = prologue.encode('utf-8')
    manifest = json.loads(kit_files['manifest.json'])
    need(set(manifest['files']) == set(files), 'KIT_MEMBERS')
    manifest['files'] = {name: sha(files[name]) for name in sorted(files)}
    manifest_raw = (json.dumps(manifest, indent=2, sort_keys=True) + '\n').encode()
    files['manifest.json'] = manifest_raw
    files['SHA256SUMS'] = (''.join('%s  %s\n' % (manifest['files'][n], n) for n in sorted(manifest['files']))
                           + '%s  manifest.json\n' % sha(manifest_raw)).encode()
    kit_root = os.path.join(sealed_root, KIT_DIR)
    binding_raw = plan_doc['binding']['bytes_utf8'].encode('utf-8')
    need(sha(binding_raw) == plan_doc['binding_sha256'] == admission_doc['binding_sha256'], 'BINDING_DIGEST')
    commands = {}
    for verb in auth['OPERATOR_VERBS']:
        argv = auth['operator_argv'](admitted, kit_root, verb, plan_doc['vectors']['by_verb'][verb]['argv'][-2],
                                     plan_doc['binding_sha256'])
        need(argv == plan_doc['vectors']['by_verb'][verb]['argv'], 'VECTOR_NOT_SEALED_KIT:' + verb)
        need(auth['argv_sha256'](argv) == admitted['argv_sha256'][verb], 'VECTOR_NOT_ADMITTED:' + verb)
        line = ' '.join(word(a) for a in argv)
        need(all(len(a.encode('utf-8')) <= asm['STRING_LIMIT'] for a in argv)
             and len(line.encode('utf-8')) <= asm['STRING_LIMIT'], 'OVERSIZE_COMMAND:' + verb)
        commands[verb] = {'argv': argv, 'argv_sha256': auth['argv_sha256'](argv), 'shell': line}
    result.update(state='SEALED_REVIEWED', gates={k: auth['ESTABLISHED'] for k in kinds}, operational='SEALED',
                  kit_root=kit_root, kit_manifest_sha256=sha(manifest_raw), argv_sizes=sizes, commands=commands,
                  binding={'path': plan_doc['vectors']['by_verb']['launch']['argv'][-2], 'sha256': sha(binding_raw)},
                  reviews={k: {'reviewer': r['reviewer'], 'reference': r['reference']} for k, r in sorted(reviews.items())},
                  run_identity={'remote': run['remote'], 'treeHash': run['treeHash'], 'sha256': sha(run_raw)},
                  runtime_identities='RECORDED_BY_NATIVE_LAUNCH_AT_RUNTIME_NOT_SEAL_INPUTS')
    out = {KIT_DIR + '/' + name: raw for name, raw in files.items()}
    out[os.path.relpath(result['binding']['path'], sealed_root)] = binding_raw
    return result, out


def pinned_bytes(path, pin, code, bound=SOURCE_FILE_MAX):
    """Read-only, no link following; the trusted-admin policy walk itself runs at command time on dev2."""
    need(type(path) is str and os.path.isabs(path) and os.path.isfile(path) and not os.path.islink(path), code)
    with open(path, 'rb') as handle:
        raw = handle.read(bound + 1)
    need(len(raw) <= bound and sha(raw) == pin, code)
    return raw


def runtime_paths(scope, kit_root, expect):
    """Resolve every real input path the sealed kit's host.py, bridge.py and native-api.ts read, from the
    kit's own constants, and verify each against the binding's pins: the native wrapper and Source map in
    the generation's native folder, both original acceptances, and every Source file the map names under
    the frozen Source checkout (package.json included)."""
    binding = expect['binding']
    old, source = str(scope['OLD']), str(scope['SOURCE'])
    need(old == expect['native_folder'], 'SEALED_NATIVE_FOLDER')
    need(source == expect['source'], 'SEALED_SOURCE_PATH')
    with open(os.path.join(kit_root, 'native-api.ts'), 'rb') as handle:
        ts = handle.read().decode('utf-8')
    ts_source = re.findall(r"^export const SOURCE = '([^'\n]*)'$", ts, re.M)
    need(ts_source == [source], 'SEALED_TS_SOURCE_PATH')
    ts_map = re.findall(r"checked\(join\(ROOT, '([^'\n]*)/source-inputs\.json'\)\)", ts)
    need(len(ts_map) == 1 and os.path.normpath(os.path.join(kit_root, ts_map[0])) == old, 'SEALED_TS_NATIVE_FOLDER')
    pinned_bytes(os.path.join(old, 'run-native.py'), binding['native_wrapper_sha256'], 'SEALED_PIN:run-native.py')
    smap = json.loads(pinned_bytes(os.path.join(old, 'source-inputs.json'), binding['source_map_sha256'],
                                   'SEALED_PIN:source-inputs.json'))
    need(smap.get('commit') == binding['commit'] and smap.get('tree') == binding['tree'], 'SEALED_PIN:source-map-identity')
    native = json.loads(pinned_bytes(binding['native']['path'], binding['native']['sha256'], 'SEALED_PIN:native'))
    pinned_bytes(binding['authority']['path'], binding['authority']['sha256'], 'SEALED_PIN:authority')
    need(native.get('source') == source, 'SEALED_PIN:native-source')
    need('package.json' in smap['files'], 'SEALED_PIN:package.json')
    for rel, row in sorted(smap['files'].items()):
        need(not rel.startswith('/') and not any(s in ('', '.', '..', '.git') for s in rel.split('/')), 'SEALED_PIN:source-path')
        raw = pinned_bytes(os.path.join(source, rel), row['sha256'], 'SEALED_PIN:source:' + rel)
        need(len(raw) == row['bytes'], 'SEALED_PIN:source:' + rel)
    # The consumers' own resolution, not a copy of it: host.py's core() loads the kit's recovery by its own
    # __file__, and bridge.py's guarded_paths names every path its ancestor bracket and verify_inputs read.
    readers = {}
    for name in ('host', 'bridge'):
        path = os.path.join(kit_root, name + '.py')
        with open(path, 'rb') as handle:
            raw = handle.read()
        readers[name] = {'__file__': path, '__name__': 'seal_reader_' + name, 'raw': raw.decode('utf-8')}
        exec(compile(raw, path, 'exec'), readers[name])
    core = readers['host']['core']()
    need([str(core['OLD']), str(core['SOURCE'])] == [old, source], 'SEALED_HOST_PATHS')
    count = str(len(smap['files']))
    host_count = re.findall(r"len\(source_map\.get\('files',\{\}\)\)==(\d+),'source-map-identity'", readers['host']['raw'])
    need(host_count == [count], 'SEALED_HOST_MAP_COUNT')
    need(re.findall(r"Object\.keys\(map\.files\)\.length === (\d+)\)", ts) == [count], 'SEALED_TS_MAP_COUNT')
    guarded = [str(p) for p in readers['bridge']['guarded_paths'](core, binding, native)]
    # The tool tail in the pinned native document's own binding order (sorted by role, as the bridge walks it),
    # compared path for path, so a substituted or reordered tool path of the same count is refused.
    tools = []
    for _role, item in sorted((native.get('bindings') or {}).items()):
        need(type(item) is dict and type(item.get('path')) is str and item['path'].startswith('/'), 'SEALED_BRIDGE_PATHS')
        tools.append(item['path'])
    need(guarded == [binding['authority']['path'], binding['native']['path'], os.path.join(old, 'run-native.py'),
                     os.path.join(old, 'source-inputs.json'), os.path.join(source, 'package.json')] + tools,
         'SEALED_BRIDGE_PATHS')
    return {'native_folder': old, 'source': source, 'source_files': len(smap['files']), 'bridge_guarded': guarded[:5]}


def verify_written(sealed_root, result, expect):
    """Load the written sealed kit's own recovery.py and pass its static check, populated gate and
    operator admission for all four commands, the pinned binding read and the connected runtime paths.
    No host action."""
    kit_root = result['kit_root']
    path = os.path.join(kit_root, 'recovery.py')
    with open(path, 'rb') as handle:
        raw = handle.read()
    scope = {'__file__': path, '__name__': 'seal_recovery'}
    exec(compile(raw, path, 'exec'), scope)
    check = scope['static_check']()
    need(check['authority_unestablished'] == [] and check['operational'] == 'SEALED_REVIEW_REQUIRED',
         'SEALED_STATIC_CHECK')
    auth = scope['authority']()
    start = utc(auth['SEALED']['admission']['value']['window_start_utc'], 'PREDICATE:admission')
    for verb, command in result['commands'].items():
        auth['gate'](auth['SEALED'], start, purpose=verb)
        got = auth['admit_operator'](auth['SEALED'], verb, kit_root, command['argv'])
        need(list(got) == [result['binding']['path'], result['binding']['sha256']], 'SEALED_ADMIT:' + verb)
    # The host-policy binding reader (recovery.pinned_file) runs at command time on dev2; here only the
    # written bytes are re-read against the admitted pin.
    with open(result['binding']['path'], 'rb') as handle:
        need(sha(handle.read()) == result['binding']['sha256'], 'SEALED_BINDING_BYTES')
    check = dict(check, runtime_paths=runtime_paths(scope, kit_root, expect))
    return check
