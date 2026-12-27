#!/usr/bin/python3
"""Committed producer of the seven sealing proofs (R68), called only through ``generate-bindings.py prove``
and, for byte-for-byte re-derivation, ``generate-bindings.py seal``.

Every machine field comes from a selected record or an actual receipt; nothing is typed in:

  interpreter    the selected generation's binding tools.python (from its dev2 R59 collector receipt)
  admission      the re-derived admission.json admission_proposed.value
  client         the test2 current receipt's docker_public client (path, SHA256) and dpkg owner (package,
                 version), observed by test2/R-test2-current-r68/observe.py
  socket         that receipt's docker_public socket path
  current_facts  that receipt's client SHA256/version and socket, and the remote clock reading taken in the
                 same observation; run_bound is the policy expectation that exec-prologue rechecks the held
                 client/socket at run time, not a new observation
  semantics      Root's actual semantic-review decision (its item selection) over the observed client
                 version, which it must name
  capsule_trust  one reference per capsule kind (the current_facts and semantics proof digests, the MI
                 admission value digest, the generation's derived run-identity record digest and MI's selected
                 User-permission decision digest), each bound to the capsule's own public digest of the run
                 binding over that identity's remote
  run identity   the selected generation's source/run-identity.json: the collab1 remote suffix derived from
                 the commit and the validated bootstrap nonce, so it exists before launch and is not typed

Root's semantic review and MI's User-permission selection are explicit decision files, never hashes to
paste. Freshness invariant: the observation is the receipt's own remote reading on the binding's test2
boot; seal then requires bootstrap end <= observed_utc <= window start <= observed_utc + 24 h. No clock is
read here and no timestamp is copied from an older fact.
"""
import datetime
import hashlib
import json
import os
import re

PRODUCER = 'tests/release-acceptance/prove.py'
OBSERVER = 'tests/release-acceptance/test2/R-test2-current-r68/observe.py'
PROOF_SCHEMA = 'r68-authority-proof-v1'
PROVENANCE_SCHEMA = 'r68-proof-provenance-v1'
SEMANTIC_SCHEMA = 'r68-root-semantic-review-v1'
PERMISSION_SCHEMA = 'r68-mi-user-permission-v1'
RECEIPT_FILES = ('argv.json', 'exit', 'stderr', 'stdout')
KINDS = ('semantics', 'current_facts', 'admission', 'interpreter', 'socket', 'client', 'capsule_trust')
CAPSULE_KINDS = ('current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission')
CLASSES = ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')
HEX40 = re.compile(r'[0-9a-f]{40}')
HEX64 = re.compile(r'[0-9a-f]{64}')
HEX64_ANY = re.compile(r'[0-9a-f]{64}')
ISO = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z')
HEX16 = re.compile(r'[0-9a-f]{16}')
RUN_IDENTITY_SCHEMA = 'r68-run-identity-v1'
RUN_IDENTITY_KEYS = {'schema', 'commit', 'suffix', 'remote', 'treeHash', 'derivation'}
RUN_SUFFIX_TAG = b'cscb-r68-run-suffix-v1\0'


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


def load(raw, code):
    try:
        return json.loads(raw, object_pairs_hook=unique_object)
    except Refused:
        raise
    except (ValueError, UnicodeError):
        raise Refused(code)


def encode(doc):
    return (json.dumps(doc, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False) + '\n').encode()


def reference(value, code):
    need(type(value) is str and 0 < len(value.strip()) and len(value) <= 256 and HEX64_ANY.search(value) is None, code)
    return value


def receipt_bytes(parts):
    return json.dumps(parts, sort_keys=True, ensure_ascii=True).encode()


def test2_current(ctx):
    """The MI receipt of one admitted observe.py run, checked against the committed observer and route."""
    parts = ctx['receipt']
    argv = load(parts['argv.json'], 'MALFORMED:test2-current.argv')
    need(ctx['source_path'] is not None, 'TEST2_CURRENT_NEEDS_FROZEN_SOURCE')
    observer_path = os.path.join(ctx['source_path'], OBSERVER)
    need(argv == ['/usr/bin/python3', '-I', '-S', '-B', observer_path] + ctx['observe_argv'], 'TEST2_CURRENT_ROUTE:argv')
    need(ctx['observer_file_raw'] == ctx['observer_blob'], 'TEST2_CURRENT_ROUTE:observer_bytes')
    need(parts['exit'] == '0\n' and parts['stderr'] == '', 'TEST2_CURRENT_ROUTE:exit')
    stdout = parts['stdout']
    need(stdout.endswith('\n') and stdout.count('\n') == 1, 'OBSERVATION_SHAPE:test2-current')
    doc = load(stdout, 'OBSERVATION_SHAPE:test2-current')
    try:
        ctx['observer_validate'](doc)
    except ValueError:
        raise Refused('OBSERVATION_SHAPE:test2-current')
    obs = doc['observation']
    need(obs['state'] == 'OBSERVED_DATA_ONLY' and doc['errors'] == [] and doc['docker_public'] is not None,
         'OBSERVATION_STATE:test2-current')
    need(obs['host']['boot_uuid'] == ctx['binding']['test2_boot'], 'TEST2_CURRENT_BOOT_NOT_BOUND')
    return doc


def semantic_review(raw, version):
    doc = load(raw, 'MALFORMED:semantic-review')
    need(type(doc) is dict and set(doc) == {'schema', 'reviewer', 'decision', 'reference', 'decided_utc', 'client_version',
                                             'items'} and doc['schema'] == SEMANTIC_SCHEMA, 'MALFORMED:semantic-review')
    need(doc['reviewer'] == 'Root', 'WRONG_REVIEWER:semantic-review')
    need(doc['decision'] == 'ACCEPTED', 'REVIEW_REFUSED:semantic-review')
    reference(doc['reference'], 'SELF_REFERENCE:semantic-review')
    need(type(doc['decided_utc']) is str and ISO.fullmatch(doc['decided_utc']) is not None, 'MALFORMED:semantic-review')
    need(doc['client_version'] == version, 'SEMANTIC_REVIEW_NOT_OBSERVED_CLIENT')
    return doc


def user_permission(raw):
    doc = load(raw, 'MALFORMED:user-permission')
    need(type(doc) is dict and set(doc) == {'schema', 'selected_by', 'user_permission_reference', 'decided_utc'}
         and doc['schema'] == PERMISSION_SCHEMA, 'MALFORMED:user-permission')
    need(doc['selected_by'] == 'MI', 'WRONG_SELECTOR:user-permission')
    reference(doc['user_permission_reference'], 'SELF_REFERENCE:user-permission')
    need(type(doc['decided_utc']) is str and ISO.fullmatch(doc['decided_utc']) is not None, 'MALFORMED:user-permission')
    return doc


def run_identity(raw, commit, binding):
    """The generation's derived collab1 run identity. The suffix is recomputed from the commit and the
    bootstrap nonce, and that nonce's authority record must be the one the binding names."""
    doc = load(raw, 'MALFORMED:run-identity')
    need(type(doc) is dict and set(doc) == RUN_IDENTITY_KEYS and doc['schema'] == RUN_IDENTITY_SCHEMA,
         'MALFORMED:run-identity')
    need(doc['commit'] == commit, 'RUN_IDENTITY_COMMIT')
    derivation = doc['derivation']
    need(type(derivation) is dict and type(derivation.get('nonce')) is str and HEX64.fullmatch(derivation['nonce'])
         and type(doc['suffix']) is str and HEX16.fullmatch(doc['suffix'])
         and type(doc['treeHash']) is str and HEX64.fullmatch(doc['treeHash']), 'MALFORMED:run-identity')
    need(derivation.get('authority_sha256') == (binding.get('authority') or {}).get('sha256'), 'RUN_IDENTITY_AUTHORITY')
    need(doc['suffix'] == sha(RUN_SUFFIX_TAG + commit.encode() + b'\0' + derivation['nonce'].encode())[:16],
         'RUN_IDENTITY_DERIVATION')
    need(doc['remote'] == 'cscb-sched-lanes/%s-%s' % (commit, doc['suffix']), 'RUN_IDENTITY_REMOTE')
    return doc


def public_digest(capsule, client, socket, remote):
    """The capsule's own binding_public_digest over the binding exec-prologue builds for this run. The
    public view carries environment names only, so no environment value is needed or read."""
    root = '/home/horde/' + remote
    binding = {'schema': capsule['BINDING_SCHEMA'], 'source_commit': capsule['SOURCE_COMMIT'],
               'source_tree': capsule['SOURCE_TREE'], 'lane_plan_sha256': capsule['LANE_PLAN_SHA256'],
               'client': dict(client), 'expected_socket': socket,
               'classes': {c: {'cwd': root + '/tree', 'env': {'HOME': '', 'PATH': '', 'TMPDIR': ''}} for c in CLASSES},
               'authority': {k: '0' * 64 for k in CAPSULE_KINDS}}
    return capsule['binding_public_digest'](binding)


def proof(ctx, kind, value, evidence):
    doc = {'schema': PROOF_SCHEMA, 'kind': kind, 'commit': ctx['commit'], 'tree': ctx['tree'],
           'generation_sha256': ctx['generation_sha256'], 'admission_sha256': ctx['admission_sha256'],
           'producer': PRODUCER + '@' + ctx['producer_sha256'], 'value': value, 'evidence': evidence}
    return encode(doc)


def produce(ctx):
    """Return {file name: bytes}: the seven ``<kind>.proof.json`` records and ``provenance.json``."""
    need(HEX40.fullmatch(ctx['commit'] or '') and HEX64.fullmatch(ctx['producer_sha256'] or ''), 'MALFORMED:producer')
    binding, admitted = ctx['binding'], ctx['admission_doc']['admission_proposed']
    need(type(admitted) is dict and ctx['admission_doc'].get('missing') == [], 'ADMISSION_NOT_COMPLETE')
    current = test2_current(ctx)
    pub = current['docker_public']
    version = pub['package']['version']
    review = semantic_review(ctx['semantic_raw'], version)
    permission = user_permission(ctx['permission_raw'])
    run = run_identity(ctx['run_identity_raw'], ctx['commit'], binding)
    receipt_sha256 = sha(receipt_bytes(ctx['receipt']))
    python = (binding.get('tools') or {}).get('python')
    need(type(python) is dict and set(python) == {'path', 'sha256'}, 'BINDING_WITHOUT_PYTHON')
    client = {'package': pub['package']['package'], 'path': pub['client']['path'], 'sha256': pub['client']['sha256'],
              'version': version}
    socket = pub['socket']['path']
    seen = {'receipt_sha256': receipt_sha256, 'observer': OBSERVER, 'observer_sha256': sha(ctx['observer_blob']),
            'test2_boot': current['observation']['host']['boot_uuid']}
    out, digests = {}, {}

    def put(kind, value, evidence):
        out[kind + '.proof.json'] = proof(ctx, kind, value, evidence)
        digests[kind] = sha(out[kind + '.proof.json'])

    put('interpreter', {'path': python['path'], 'sha256': python['sha256']},
        {'from': 'generation plan.json binding.tools.python', 'binding_sha256': ctx['binding_sha256'],
         'dev2_facts_sha256': ctx['dev2_receipt_sha256']})
    put('admission', admitted['value'], {'from': 'admission.json admission_proposed.value',
                                         'value_digest': admitted['value_digest']})
    put('client', client, dict(seen, fields='docker_public.client.{path,sha256} + docker_public.package.{package,version}',
                               client_identity=[pub['client'][k] for k in ('dev', 'ino', 'uid', 'gid')],
                               client_mode=pub['client']['mode'], package_list=pub['package']['list']))
    put('socket', {'path': socket}, dict(seen, fields='docker_public.socket.path', socket_mode=pub['socket']['mode'],
                                         socket_resolved=pub['socket']['resolved'],
                                         socket_identity=[pub['socket'][k] for k in ('dev', 'ino', 'uid', 'gid')]))
    put('current_facts', {'client_sha256': client['sha256'], 'client_version': version, 'socket': socket,
                          'run_bound': True, 'observed_utc': current['observed_utc']},
        dict(seen, observed_utc='REMOTE_CLOCK_IN_THIS_RECEIPT',
             run_bound='POLICY_EXPECTATION_RECHECKED_BY_EXEC_PROLOGUE_HELD_CLIENT_SOCKET_AT_RUN_TIME'))
    put('semantics', dict({'client_version': version}, **review['items']),
        {'from': 'Root semantic review decision + observed client version', 'review_sha256': sha(ctx['semantic_raw']),
         'review_reference': review['reference'], 'decided_utc': review['decided_utc']})
    digest = public_digest(ctx['capsule'], client, socket, run['remote'])
    refs = {'current_facts': digests['current_facts'], 'mi_admission': admitted['value_digest'],
            'run_tuple': sha(ctx['run_identity_raw']), 'semantics_review': digests['semantics'],
            'user_permission': sha(ctx['permission_raw'])}
    need(len(set(refs.values())) == len(refs), 'CROSS:capsule_trust.distinct')
    put('capsule_trust', {k: {refs[k]: digest} for k in CAPSULE_KINDS},
        {'binding_public_digest': digest, 'run_remote': run['remote'], 'run_identity_sha256': sha(ctx['run_identity_raw']),
         'user_permission_reference': permission['user_permission_reference'],
         'user_permission_selected_by': 'MI'})
    provenance = {'schema': PROVENANCE_SCHEMA, 'producer': {'path': PRODUCER, 'sha256': ctx['producer_sha256']},
                  'bound': {k: ctx[k] for k in ('commit', 'tree', 'generation_sha256', 'admission_sha256')},
                  'inputs': {name: {'path': ctx['paths'][name], 'sha256': value} for name, value in (
                      ('test2_current', receipt_sha256), ('semantic_review', sha(ctx['semantic_raw'])),
                      ('user_permission', sha(ctx['permission_raw'])))},
                  'run_identity': {'from': 'generation source/run-identity.json', 'sha256': sha(ctx['run_identity_raw'])},
                  'proofs': dict(sorted(digests.items()))}
    out['provenance.json'] = encode(provenance)
    return out
