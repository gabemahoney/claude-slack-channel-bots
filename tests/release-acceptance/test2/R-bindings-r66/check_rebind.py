"""Offline positive/negative controls for rebind_builder.py. All fixtures are FAKE (see FAKE_* values:
repeated-digit hex and 'fake' names that cannot be a real release, host, boot or MI record).
Exit 0 only when every case passes. Reads the M kit (read only) and writes nothing."""
import copy
import hashlib
import json
import os
import sys

sys.path_importer_cache.clear()
HERE = os.path.dirname(os.path.abspath(__file__))
scope = {'__name__': 'rebind_builder_under_test', '__file__': HERE + '/rebind_builder.py'}
with open(HERE + '/rebind_builder.py', 'rb') as handle:
    exec(compile(handle.read(), HERE + '/rebind_builder.py', 'exec'), scope)
RB = type('RB', (), {})()
for k, v in scope.items():
    setattr(RB, k, v)
M = RB.M_IDENTITY
KIT_M_MANIFEST = hashlib.sha256(open(RB.KIT + '/manifest.json', 'rb').read()).hexdigest()
assert KIT_M_MANIFEST == RB.EXPECTED_M_MANIFEST, 'kit manifest differs from the builder constant'

FAKE_R = {'commit': 'f' * 39 + '1', 'tree': 'e' * 39 + '2', 'lane_plan_sha256': 'd' * 63 + '3',
          'native_wrapper_sha256': 'c' * 63 + '4', 'source_map_sha256': 'b' * 63 + '5',
          'source_map_file_count': 1657, 'source_dir': 'FAKE-native-R-not-real-v1',
          'source': '/FAKE-not-real/source-R-v1', 'native_folder': '/FAKE-not-real/scratch/FAKE-native-R-not-real-v1',
          'native_map_from_kit': '../FAKE-native-R-not-real-v1',
          # A complete R identity carries the generation-derived run roles together; without them the builder
          # withholds the binding, vectors and admission (source.run_identity missing).
          'run_suffix': '2' * 15 + 'c', 'run_tree_hash': '3' * 63 + 'd'}
FAKE_R2 = dict(FAKE_R, commit='a' * 39 + '6', tree='9' * 39 + '7', lane_plan_sha256='8' * 63 + '8',
               native_wrapper_sha256='7' * 63 + '9', source_map_sha256='6' * 63 + 'a', source_map_file_count=1655,
               source_dir='FAKE-native-R-not-real-v2', source='/FAKE-not-real/source-R-v2',
               native_folder='/FAKE-not-real/scratch/FAKE-native-R-not-real-v2',
               native_map_from_kit='../FAKE-native-R-not-real-v2',
               run_suffix='4' * 15 + 'e', run_tree_hash='5' * 63 + 'f')
FAKE_ROOT = '/FAKE-not-real/scratch'


def record(identity=FAKE_R, phase='R', **over):
    rec = {'schema': RB.RECORD_SCHEMA, 'fixture': 'FAKE', 'phase': phase,
           'source': {'identity': dict(identity),
                      'release_receipt': {'path': FAKE_ROOT + '/meta1-receipt.json', 'sha256': '1' * 64}},
           'originals': {'authority': {'path': FAKE_ROOT + '/R-bootstrap-authority.json', 'sha256': '2' * 64},
                         'native': {'path': FAKE_ROOT + '/R-native-qualification.json', 'sha256': '3' * 64}},
           'binding_values': {'dev2': {'hostname': 'fake-dev2.invalid', 'boot': '00000000-0000-4000-8000-00000000fa01'},
                              'test2_boot': '00000000-0000-4000-8000-00000000fa02',
                              'tools': {t: {'path': '/FAKE/bin/' + t, 'sha256': c * 64} for t, c in
                                        (('python', '4'), ('ssh', '5'), ('bash', '6'))}},
           'kit': {'root': FAKE_ROOT + '/R-kit', 'm_manifest_sha256': KIT_M_MANIFEST},
           'operator': {'python': '/FAKE/bin/python3', 'binding_path': FAKE_ROOT + '/binding.R.json'},
           'window': {'start_utc': '2026-12-27T08:00:00Z', 'end_utc': '2026-12-28T06:00:00Z'},
           'mi': {'approval_reference_identifier': 'FAKE-mi-reference-not-real', 'recovery_after_window_end': False}}
    for dotted, value in over.items():
        node = rec
        parts = dotted.split('__')
        for p in parts[:-1]:
            node = node.setdefault(p, {})
        if value is DELETE:
            node.pop(parts[-1], None)
        else:
            node[parts[-1]] = value
    return rec


DELETE = object()
RESULTS = []


def case(name):
    def wrap(fn):
        try:
            detail = fn()
            RESULTS.append({'id': name, 'ok': True, 'detail': detail})
        except Exception as error:  # noqa
            RESULTS.append({'id': name, 'ok': False, 'error': '%s: %s' % (type(error).__name__, error)})
        return fn
    return wrap


def refuses(rec, code, **kw):
    try:
        RB.plan(rec, **kw)
    except RB.Refused as refused:
        assert str(refused).startswith(code), 'got %s want %s' % (refused, code)
        return str(refused)
    raise AssertionError('accepted; wanted ' + code)


def pinned(rec):
    """Fill kit.manifest_sha256 with the derivative's own computed sha (FAKE: Root's receipt of the
    reviewed R kit bytes stands in). A first plan without the pin emits no vectors, so it never
    reaches the vector/admission checks."""
    first = RB.plan(dict(rec, kit=dict(rec['kit'], manifest_sha256=None)))
    assert first['vectors'] is None and first['admission_proposed'] is None
    return dict(rec, kit=dict(rec['kit'], manifest_sha256=first['r_derivative']['manifest_sha256']))


def complete(rec):
    rec = pinned(rec)
    return RB.plan(rec), rec


@case('P0-default-plan')
def p0():
    out = RB.plan(None)
    assert out['status'] == RB.STATUS and out['operational'] == 'HELD' and out['vectors'] is None
    assert out['admission_proposed'] is None and out['binding'] is None and out['complete_literal_commands'] is False
    assert set(out['gates'].values()) == {'UNESTABLISHED'} and len(out['gates']) == 7
    fields = [m['field'] for m in out['missing']]
    for f in ('source.identity', 'mi.approval_reference_identifier', 'mi.recovery_after_window_end', 'window.start_utc'):
        assert f in fields, f
    assert out['proposed_window_reference']['is_admission'] is False
    assert out['m_references']['bootstrap_authority'] == {
        'kind': 'RETAINED_ACCEPTED_M_BOOTSTRAP_ONLY_NOT_CURRENT_HOST_OR_R',
        'path': '/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-bootstrap-a53d8130-v5.gate-accepted.json',
        'sha256': '84df4083611289b72d8a1a8a53008ef04acc461e10d02493511dd096924ba163'}
    assert out['m_references']['native_qualification'].startswith('UNKNOWN')
    return {'missing': len(fields)}


@case('P1-fake-R-complete')
def p1():
    out, rec = complete(record())
    d = out['r_derivative']
    assert out['missing'] == [] and out['vectors']['label'] == RB.VECTOR_LABEL and d['written'] is False
    assert out['admission_proposed']['label'] == 'PROPOSED_UNADMITTED_NOT_SEALED'
    assert set(out['gates'].values()) == {'UNESTABLISHED'} and out['operational'] == 'HELD'
    assert d['capsule_sha256'] != M['capsule_sha256'] and d['manifest_sha256'] != KIT_M_MANIFEST
    b = out['binding']['value']
    assert b['commit'] == FAKE_R['commit'] and b['tree'] == FAKE_R['tree'] and 'admission' not in b
    assert b['authority']['path'].startswith(FAKE_ROOT) and not b['native']['path'].startswith(RB.KIT)
    assert hashlib.sha256(out['binding']['bytes_utf8'].encode()).hexdigest() == out['binding_sha256']
    for verb, v in out['vectors']['by_verb'].items():
        argv = v['argv']
        assert len(argv) == 9 and argv[1:4] == ['-I', '-S', '-B'] and argv[-1] == out['binding_sha256'] and argv[5] == verb
        assert v['argv_sha256'] == hashlib.sha256(b'\0'.join(a.encode() for a in argv) + b'\0').hexdigest()
    adm = out['admission_proposed']['value']
    assert adm['argv_sha256'] == {k: v['argv_sha256'] for k, v in out['vectors']['by_verb'].items()}
    assert adm['recovery_after_window_end'] is False
    sizes = d['argv_sizes']
    assert all(s <= 98304 for s in sizes.values())
    # Only catalogued literals changed (round trip/AST enforced inside); R literals present, M absent.
    return {'manifest': d['manifest_sha256'], 'capsule': d['capsule_sha256'], 'sizes': sizes,
            'binding_sha256': out['binding_sha256'], 'admission_digest': out['admission_proposed']['value_digest']}


@case('P2-distinct-fake-R')
def p2():
    a, _ = complete(record())
    b, _ = complete(record(FAKE_R2))
    assert a['r_derivative']['manifest_sha256'] != b['r_derivative']['manifest_sha256']
    assert a['binding_sha256'] != b['binding_sha256'] and a['r_derivative']['capsule_sha256'] != b['r_derivative']['capsule_sha256']
    return {'r1': a['r_derivative']['manifest_sha256'], 'r2': b['r_derivative']['manifest_sha256']}


@case('P3-rebind-members')
def p3():
    members, _, authority = RB.load_kit()
    out, report, staged = RB.rebind(members, FAKE_R)
    for name, raw in out.items():
        text = raw.decode()
        for role in RB.BARE_ROLES:
            assert str(M[role]) not in text, (name, role)
    assert set(out) == {m for m, _, _ in RB.CATALOGUE}
    unchanged = sorted(set(members) - set(out) - {'prologue.assembled.py'})
    final, asm, prologue = RB.regenerate(members, out, authority)
    for name in unchanged:
        assert final[name] == members[name], name
    assert prologue.encode().endswith(out['exec-prologue.py'])
    assert members['<capsule>'] not in prologue.encode() and out['<capsule>'].decode() in eval(prologue.split('\n', 1)[0][len('CAPSULE='):]).decode()
    return {'rebound': sorted(out), 'unchanged': unchanged}


@case('P4-M-phase-reference')
def p4():
    rec = record({k: M[k] for k in RB.INPUT_ROLES}, phase='M')
    rec['kit'].pop('root', None)
    out = RB.plan(rec)
    assert out['r_derivative'] is None and out['binding']['value']['commit'] == M['commit']
    return {'missing': [m['field'] for m in out['missing']]}


@case('P5-incomplete-no-vectors')
def p5():
    out = RB.plan(record(binding_values__test2_boot=None))
    assert out['vectors'] is None and out['binding'] is None and out['admission_proposed'] is None
    assert 'binding_values.test2_boot' in [m['field'] for m in out['missing']]
    # Kit pin absent: no vectors and no admission, although every MI field is present.
    out = RB.plan(record(mi__recovery_after_window_end=None, kit__manifest_sha256=None))
    assert out['vectors'] is None and out['admission_proposed'] is None and out['binding'] is not None
    assert {'kit.manifest_sha256', 'mi.recovery_after_window_end'} <= {m['field'] for m in out['missing']}
    out, _ = complete(record(mi__recovery_after_window_end=None))
    assert out['vectors'] is not None and out['admission_proposed'] is None
    assert 'mi.recovery_after_window_end' in [m['field'] for m in out['missing']]
    out, _ = complete(record(mi__approval_reference_identifier=None))
    assert out['admission_proposed'] is None and 'mi.approval_reference_identifier' in [m['field'] for m in out['missing']]
    return 'ok'


def fields(out):
    return [m['field'] for m in out['missing']]


@case('P6-F2-missing-M-pin-withholds')
def p6():
    rec = pinned(record())
    rec = dict(rec, kit={k: v for k, v in rec['kit'].items() if k != 'm_manifest_sha256'})
    out = RB.plan(rec)
    assert out['vectors'] is None and out['admission_proposed'] is None
    assert out['binding']['label'] == 'PROPOSED_FOR_ROOT_ACCEPTANCE_NOT_WRITTEN'
    assert 'kit.m_manifest_sha256' in fields(out) and 'kit.manifest_sha256' not in fields(out)
    assert out['vector_gate']['kit_pins_matched'] is False
    return fields(out)


@case('P7-F2-missing-R-pin-withholds')
def p7():
    out = RB.plan(record())
    assert out['vectors'] is None and out['admission_proposed'] is None and out['binding'] is not None
    assert 'kit.manifest_sha256' in fields(out) and 'kit.m_manifest_sha256' not in fields(out)
    assert out['vector_gate']['kit_pins_matched'] is False
    return fields(out)


@case('P8-F2-missing-both-pins-withholds')
def p8():
    rec = record()
    rec['kit'].pop('m_manifest_sha256')
    out = RB.plan(rec)
    assert out['vectors'] is None and out['admission_proposed'] is None and out['binding'] is not None
    assert {'kit.manifest_sha256', 'kit.m_manifest_sha256'} <= set(fields(out))
    return fields(out)


@case('P9-F2-both-pins-matched-emits')
def p9():
    out, rec = complete(record())
    assert rec['kit']['m_manifest_sha256'] == RB.EXPECTED_M_MANIFEST
    assert rec['kit']['manifest_sha256'] == out['r_derivative']['manifest_sha256'] != RB.EXPECTED_M_MANIFEST
    assert out['vectors'] is not None and out['admission_proposed'] is not None and out['missing'] == []
    assert out['vector_gate']['kit_pins_matched'] is True
    return rec['kit']['manifest_sha256']


@case('P10-F2-M-phase-pins')
def p10():
    base = record({k: M[k] for k in RB.INPUT_ROLES}, phase='M')
    out = RB.plan(base)
    assert out['vectors'] is None and out['admission_proposed'] is None and 'kit.manifest_sha256' in fields(out)
    out = RB.plan(record({k: M[k] for k in RB.INPUT_ROLES}, phase='M', kit__manifest_sha256=RB.EXPECTED_M_MANIFEST))
    assert out['vectors'] is not None and out['admission_proposed'] is not None and out['r_derivative'] is None
    refused = refuses(record({k: M[k] for k in RB.INPUT_ROLES}, phase='M', kit__manifest_sha256='0' * 64),
                      'STALE_KIT_MANIFEST')
    return refused


NEG = {
    'N-wrong-M-base': (lambda: record(dict({k: M[k] for k in RB.INPUT_ROLES}, tree='0' * 40), phase='M'), 'WRONG_M_BASE'),
    'N-R-equals-D': (lambda: record(dict(FAKE_R, commit=M['commit'])), 'R_EQUALS_D'),
    'N-old-map': (lambda: record(dict(FAKE_R, source_map_sha256=M['source_map_sha256'])), 'OLD_SOURCE_IDENTITY:source_map_sha256'),
    'N-old-wrapper': (lambda: record(dict(FAKE_R, native_wrapper_sha256=M['native_wrapper_sha256'])), 'OLD_SOURCE_IDENTITY:native_wrapper_sha256'),
    'N-old-source-dir': (lambda: record(dict(FAKE_R, source_dir=M['source_dir'])), 'OLD_SOURCE_IDENTITY:source_dir'),
    'N-malformed-commit': (lambda: record(dict(FAKE_R, commit='F' * 40)), 'MALFORMED:commit'),
    'N-missing-identity-key': (lambda: record({k: v for k, v in FAKE_R.items() if k != 'tree'}), 'MALFORMED:identity'),
    'N-capsule-sha-supplied': (lambda: record(dict(FAKE_R, capsule_sha256='0' * 64)), 'MALFORMED:identity'),
    'N-malformed-pin': (lambda: record(binding_values__tools__ssh={'path': '/FAKE/ssh', 'sha256': 'xyz'}), 'MALFORMED:tools.ssh'),
    'N-malformed-boot': (lambda: record(binding_values__test2_boot='not-a-boot'), 'MALFORMED:binding_values.test2_boot'),
    'N-stale-binding': (lambda: record(expected_binding_sha256='0' * 64, kit__manifest_sha256=None), 'STALE_BINDING_DIGEST'),
    'N-stale-kit-M': (lambda: record(kit__m_manifest_sha256='0' * 64), 'STALE_KIT_MANIFEST'),
    'N-stale-kit-R': (lambda: record(kit__manifest_sha256='0' * 64), 'STALE_KIT_MANIFEST'),
    'N-self-ref-original': (lambda: record(originals__native={'path': RB.KIT + '/manifest.json', 'sha256': '3' * 64}), 'SELF_REFERENCE:originals.native'),
    'N-self-ref-kit-root': (lambda: record(originals__authority={'path': FAKE_ROOT + '/R-kit/authority.py', 'sha256': '2' * 64}), 'SELF_REFERENCE:originals.authority'),
    'N-self-ref-out-dir': (lambda: record(source__release_receipt={'path': RB.OUT_DIR + '/x.json', 'sha256': '1' * 64}), 'SELF_REFERENCE:source.release_receipt'),
    'N-mi-self-ref': (lambda: pinned(record(mi__approval_reference_identifier='7' * 64)), 'SELF_REFERENCE:mi.approval_reference_identifier'),
    'N-recovery-not-bool': (lambda: pinned(record(mi__recovery_after_window_end='false')), 'MALFORMED:mi.recovery_after_window_end'),
    'N-window-reversed': (lambda: pinned(record(window__start_utc='2026-12-28T06:00:00Z', window__end_utc='2026-12-27T08:00:00Z')), 'MALFORMED:window'),
    'N-F2-M-pin-swapped-to-R': (lambda: (lambda r: dict(r, kit=dict(r['kit'], m_manifest_sha256=r['kit']['manifest_sha256'])))(pinned(record())), 'STALE_KIT_MANIFEST'),
    'N-F2-R-pin-swapped-to-M': (lambda: record(kit__manifest_sha256=KIT_M_MANIFEST), 'STALE_KIT_MANIFEST'),
    'N-F2-R-pin-malformed': (lambda: record(kit__manifest_sha256='Z' * 64), 'MALFORMED:kit.manifest_sha256'),
    'N-alias-python': (lambda: record(operator__python='/FAKE/bin/../bin/python3'), 'ALIAS_OR_MALFORMED:operator.python'),
    'N-alias-binding': (lambda: record(operator__binding_path=FAKE_ROOT + '//binding.json'), 'ALIAS_OR_MALFORMED:operator.binding_path'),
    'N-promote-status': (lambda: record(mi__status='ESTABLISHED_REVIEWED'), 'AUTHORITY_PROMOTION'),
    'N-promote-value': (lambda: record(mi__approval_reference_identifier='ESTABLISHED'), 'AUTHORITY_PROMOTION'),
    'N-promote-sealed-key': (lambda: record(kit__sealed=True), 'AUTHORITY_PROMOTION'),
    'N-extra-record-key': (lambda: dict(record(), admission={'x': 1}), 'MALFORMED:record-keys'),
    'N-fixture-tag': (lambda: record(fixture='MAYBE'), 'MALFORMED:fixture'),
    'N-oversize-record': (lambda: record(binding_values__dev2__hostname='a' * 70000), 'OVERSIZE_RECORD'),
}
for name, (build, code) in NEG.items():
    case(name)(lambda build=build, code=code: refuses(build(), code))


@case('N-extra-argv')
def n_extra_argv():
    out, _ = complete(record())
    members, _, authority = RB.load_kit()
    value = out['admission_proposed']['value']
    auth = {'admission': {'value': value}}
    good = out['vectors']['by_verb']['launch']['argv']
    authority['admit_operator'](auth, 'launch', FAKE_ROOT + '/R-kit', good)
    refused = []
    for bad in (good + ['--extra'], good[:4] + ['-E'] + good[4:], ['/FAKE/bin//python3'] + good[1:],
                good[:-1] + ['0' * 64]):
        try:
            authority['admit_operator'](auth, 'launch', FAKE_ROOT + '/R-kit', bad)
        except authority['Unestablished']:
            refused.append(len(bad))
            continue
        raise AssertionError('accepted %s' % bad)
    return {'refused': refused}


@case('N-oversize-literal')
def n_oversize():
    members, _, authority = RB.load_kit()
    out, _, staged = RB.rebind(members, FAKE_R)
    final, asm, prologue = RB.regenerate(members, out, authority)
    RB.size_gate(asm, prologue, FAKE_R['commit'])
    try:
        RB.size_gate(asm, prologue + '#' * 30000, FAKE_R['commit'])
    except RB.Refused as refused:
        assert str(refused) == 'OVERSIZE_LITERAL'
        return 'OVERSIZE_LITERAL'
    raise AssertionError('oversize accepted')


@case('N-unallowlisted-occurrence')
def n_unallowlisted():
    members, _, _ = RB.load_kit()
    bad = dict(members)
    bad['recovery.py'] = members['recovery.py'] + ('\n# stray %s\n' % M['commit']).encode()
    try:
        RB.rebind(bad, FAKE_R)
    except RB.Refused as refused:
        assert str(refused) == 'UNALLOWLISTED_OCCURRENCE:recovery.py:commit', refused
        return str(refused)
    raise AssertionError('stray literal accepted')


@case('N-nonbinding-change-detected')
def n_nonbinding():
    members, _, _ = RB.load_kit()
    bad = dict(members)
    # An R literal already present elsewhere would make the substitution ambiguous.
    bad['host.py'] = members['host.py'] + ('\n# %s\n' % FAKE_R['source_dir']).encode()
    try:
        RB.rebind(bad, FAKE_R)
    except RB.Refused as refused:
        assert str(refused) == 'R_LITERAL_PREEXISTS:host.py:source_dir', refused
        return str(refused)
    raise AssertionError('ambiguous literal accepted')


@case('N-authority-not-held')
def n_held():
    members, manifest, authority = RB.load_kit()
    promoted = members['authority.py'].replace(b"SEALED = {kind: {'status': UNESTABLISHED,", b"SEALED = {kind: {'status': ESTABLISHED,")
    assert promoted != members['authority.py']
    repinned = copy.deepcopy(manifest)
    repinned['files']['authority.py'] = hashlib.sha256(promoted).hexdigest()
    repinned_raw = json.dumps(repinned).encode()
    real_read = scope['read']
    out = {}
    for label, files in (('promoted-member', {'authority.py': promoted}),
                         ('promoted-and-repinned', {'authority.py': promoted, 'manifest.json': repinned_raw})):
        scope['read'] = lambda path, bound=1 << 21, files=files: files.get(path.rsplit('/', 1)[1]) or real_read(path, bound)
        try:
            RB.plan(None)
            raise AssertionError(label + ' accepted')
        except RB.Refused as refused:
            out[label] = str(refused)
        finally:
            scope['read'] = real_read
    assert out == {'promoted-member': 'STALE_KIT_MEMBER:authority.py', 'promoted-and-repinned': 'UNACCEPTED_KIT_MANIFEST'}, out
    # The SEALED check itself, reached only under a builder whose accepted constant is the repinned one.
    saved = scope['EXPECTED_M_MANIFEST']
    scope['EXPECTED_M_MANIFEST'] = hashlib.sha256(repinned_raw).hexdigest()
    scope['read'] = lambda path, bound=1 << 21: {'authority.py': promoted, 'manifest.json': repinned_raw}.get(
        path.rsplit('/', 1)[1]) or real_read(path, bound)
    try:
        RB.plan(None)
        raise AssertionError('promoted authority accepted')
    except RB.Refused as refused:
        out['promoted-under-other-constant'] = str(refused)
    finally:
        scope['read'] = real_read
        scope['EXPECTED_M_MANIFEST'] = saved
    assert out['promoted-under-other-constant'] == 'AUTHORITY_NOT_HELD', out
    try:
        RB.plan(None, kit=RB.KIT)
    except RB.Refused:
        raise AssertionError('restore')
    return out


@case('N-F6-repinned-kit-not-executed')
def n_f6_canary():
    """A changed, self-consistently repinned kit must be refused before any of its code runs:
    authority.py, assemble.py and the assembled header each carry a canary that would record exec."""
    import builtins
    members, manifest, _ = RB.load_kit()
    def canary(label):
        return ("import builtins as _b\n_b.__dict__.setdefault('R66_F6_CANARY', []).append(%r)\n" % label).encode()
    files = {n: canary(n) + members[n] for n in ('authority.py', 'assemble.py', 'prologue.assembled.py')}
    fake = copy.deepcopy(manifest)
    for n, raw in files.items():
        fake['files'][n] = hashlib.sha256(raw).hexdigest()
    files['manifest.json'] = (json.dumps(fake, indent=2, sort_keys=True) + '\n').encode()
    fake_sha = hashlib.sha256(files['manifest.json']).hexdigest()
    real_read = scope['read']
    scope['read'] = lambda path, bound=1 << 21: files.get(path.rsplit('/', 1)[1]) or real_read(path, bound)
    got = {}
    try:
        for label, rec in (('default-plan-no-record', None),
                           ('record-pin-equals-fake', dict(record(), kit=dict(record()['kit'], m_manifest_sha256=fake_sha))),
                           ('record-pin-equals-accepted', record())):
            try:
                RB.plan(rec)
                raise AssertionError(label + ' accepted')
            except RB.Refused as refused:
                got[label] = str(refused)
            assert not hasattr(builtins, 'R66_F6_CANARY'), label + ' executed kit code'
    finally:
        scope['read'] = real_read
    assert got == {'default-plan-no-record': 'UNACCEPTED_KIT_MANIFEST',
                   'record-pin-equals-fake': 'STALE_KIT_MANIFEST',
                   'record-pin-equals-accepted': 'UNACCEPTED_KIT_MANIFEST'}, got
    # Positive control: the same canary does fire when the fake manifest is the accepted constant.
    saved = scope['EXPECTED_M_MANIFEST']
    scope['EXPECTED_M_MANIFEST'] = fake_sha
    scope['read'] = lambda path, bound=1 << 21: files.get(path.rsplit('/', 1)[1]) or real_read(path, bound)
    try:
        try:
            RB.plan(None)
        except RB.Refused:
            pass
        fired = sorted(set(getattr(builtins, 'R66_F6_CANARY', [])))
    finally:
        scope['read'] = real_read
        scope['EXPECTED_M_MANIFEST'] = saved
        if hasattr(builtins, 'R66_F6_CANARY'):
            del builtins.R66_F6_CANARY
    assert fired, 'canary never fires; control is vacuous'
    got['canary_fires_when_accepted'] = fired
    return got


@case('P11-F6-default-plan-accepted-kit')
def p11():
    out = RB.plan(None)
    assert out['vectors'] is None and out['admission_proposed'] is None and out['binding'] is None
    assert 'kit.m_manifest_sha256' in fields(out)
    refuses(dict(record(), kit=dict(record()['kit'], m_manifest_sha256='0' * 64)), 'STALE_KIT_MANIFEST')
    return RB.EXPECTED_M_MANIFEST


@case('S-frozen-untouched')
def s_frozen():
    before = KIT_M_MANIFEST
    complete(record())
    after = hashlib.sha256(open(RB.KIT + '/manifest.json', 'rb').read()).hexdigest()
    assert before == after
    return before


failed = [r['id'] for r in RESULTS if not r['ok']]
sys.stdout.write(json.dumps({'cases': len(RESULTS), 'failed': failed, 'results': RESULTS}, indent=1, sort_keys=True) + '\n')
sys.exit(1 if failed else 0)
