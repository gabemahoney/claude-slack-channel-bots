"""R116 adapter over the unchanged reviewed R60 validator and R66 held-FD backend.
Only the existing three-pin rebind catalogue is applied, in fresh prepared outputs.
No legacy member is modified; no new observer or diagnostic command exists here.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil

SEMANTICS = ['S' + str(n) for n in range(1, 11)] + ['T2_heavy_tmpdir_irrelevant', 'T3_ci_cwd_equal']
TRUST = ('current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission')


def need(ok, code='PAIR_ENDPOINT'):
    if not ok: raise ValueError(code)


def sha(raw): return hashlib.sha256(raw).hexdigest()


def scope(raw, name):
    namespace = {'__name__': name, '__file__': '<' + name + '>'}
    exec(compile(raw, namespace['__file__'], 'exec'), namespace)
    return namespace


def render(files, commit, tree, remote):
    kit = 'tests/release-acceptance/test2/M-native-recovery-a53d8130-r66/'
    manifest = json.loads(files[kit + 'manifest.json'])
    for name in ('prologue.assembled.py', 'exec-prologue.py', 'trusted_admin_policy.py'):
        need(sha(files[kit + name]) == manifest['files'][name], 'PAIR_R66_PIN')
    head = scope(files[kit + 'prologue.assembled.py'].split(b'\n"""Test2 exec prologue', 1)[0], 'r116_header')
    capsule = head['CAPSULE']
    need(sha(capsule) == head['CAPSULE_SHA256'], 'PAIR_CAPSULE_PIN')
    old = scope(capsule, 'r116_original_capsule')
    plan = {'schema': 'r116-exact-source-profile-v1', 'commit': commit, 'tree': tree,
            'classes': {name: {'cwd': remote + '/tree', 'envNames': ['HOME', 'PATH', 'TMPDIR']}
                        for name in ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')},
            'actualCommands': ['UNFILTERED_FULL_UNIT', 'ORDINARY_FULL_CI', 'REQUIRED_TEST78',
                               'ALL_HEAVY_VARIANTS_ONCE', 'CI_LIVE_RELEASE_PAIR'],
            'sourceSha256': {p: sha(raw) for p, raw in sorted(files.items()) if p.startswith(('ci-live/', 'scripts/', 'docker/', 'tests/release-acceptance/test2/release-'))},
            'limits': {'calls': 16, 'secondsPerCall': 2, 'bytesPerPipe': 4096, 'retry': False},
            'temporalScope': old['TEMPORAL_SCOPE'], 'historicalMatrixCredit': False}
    plan_raw = (json.dumps(plan, sort_keys=True, separators=(',', ':')) + '\n').encode()
    changed = capsule
    # Exactly the existing R-bindings-r66 capsule catalogue; reverse check rejects drift.
    bindings = [('SOURCE_COMMIT', old['SOURCE_COMMIT'], commit), ('SOURCE_TREE', old['SOURCE_TREE'], tree),
                ('LANE_PLAN_SHA256', old['LANE_PLAN_SHA256'], sha(plan_raw))]
    for variable, before, after in bindings:
        a = ("%s = '%s'" % (variable, before)).encode()
        b = ("%s = '%s'" % (variable, after)).encode()
        need(changed.count(a) == 1 and b not in changed, 'PAIR_CAPSULE_CATALOGUE')
        changed = changed.replace(a, b)
    reverse = changed
    for variable, before, after in bindings:
        reverse = reverse.replace(("%s = '%s'" % (variable, after)).encode(), ("%s = '%s'" % (variable, before)).encode())
    need(reverse == capsule, 'PAIR_CAPSULE_NONBINDING_CHANGE')
    compile(changed, '<r116-capsule>', 'exec')
    return plan_raw, changed


def validate_authorities(binding):
    a = binding['admission']; r = a['authorities']
    sem, facts, client, sock = (r[k]['value'] for k in ('semantics', 'current_facts', 'client', 'socket'))
    need(all(sem.get(k) is True for k in SEMANTICS) and sem.get('profileSha256') == binding['endpoint']['profileSha256']
         and sem.get('sourceCommit') == binding['release']['commit'], 'PAIR_ENDPOINT_SEMANTICS')
    need(client.get('path') == '/usr/bin/docker' and client.get('package') and client.get('version')
         and sem.get('client_version') == facts.get('client_version') == client['version']
         and facts.get('client_sha256') == client.get('sha256') and facts.get('socket') == sock.get('path')
         and facts.get('run_bound') is True and facts.get('run') == binding['run'], 'PAIR_ENDPOINT_FACTS')
    trust = r['capsule_trust']['value']
    need(set(trust) == set(TRUST) and all(type(value) is dict and value for value in trust.values()), 'PAIR_ENDPOINT_TRUST')


def qualify(root, binding, path_value, home_value):
    """One consumed R60 qualification; only its held diagnostic children get scoped OTEL.
    The exact HOME/PATH/TMPDIR tuple returned privately is the actual Source-child tuple.
    Outer login selector names never select a different unqualified endpoint.
    """
    validate_authorities(binding)
    source = root + '/tree'
    kit = source + '/tests/release-acceptance/test2/M-native-recovery-a53d8130-r66/'
    original = Path(kit + 'exec-prologue.py').read_bytes()
    manifest = json.loads(Path(kit + 'manifest.json').read_bytes())
    need(sha(original) == manifest['files']['exec-prologue.py'], 'PAIR_R66_PIN')
    prologue = scope(original, 'r116_r66_prologue')
    capsule_raw = Path(root + '/context-capsule.py').read_bytes()
    need(sha(capsule_raw) == binding['endpoint']['capsuleSha256'], 'PAIR_CAPSULE_PIN')
    capsule = scope(capsule_raw, 'r116_rebound_capsule')
    need(capsule['SOURCE_COMMIT'] == binding['release']['commit'] and capsule['SOURCE_TREE'] == binding['release']['tree']
         and capsule['LANE_PLAN_SHA256'] == binding['endpoint']['profileSha256'], 'PAIR_CAPSULE_BINDING')
    need(os.path.realpath(shutil.which('docker', path=path_value) or '') == '/usr/bin/docker', 'PAIR_CLIENT_SELECTION')
    head = scope(Path(kit + 'prologue.assembled.py').read_bytes().split(b'\n"""Test2 exec prologue', 1)[0], 'r116_header')
    need(sha(head['POLICY']) == head['POLICY_SHA256'], 'PAIR_POLICY_PIN')
    ops = prologue['OS'](); policy = ops.policy(head['POLICY'])
    for directory in (root, source): ops.walk(directory, True)
    runtime = ops.identity(['bun', source + '/tests/release-acceptance/test2/release-suite.ts', root], policy, path_value)
    a = binding['admission']['authorities']
    sealed = {'client': a['client']['value'], 'socket': a['socket']['value']['path'],
              'semantics': a['semantics']['value'], 'trust': a['capsule_trust']['value']}
    public = base64.b64encode(json.dumps({'classes': {name: {'cwd': source} for name in prologue['CLASSES']}}).encode()).decode()
    result = prologue['qualify'](['bun', 'r116-release-suite', root], public, capsule, sealed, ops, path_value, home_value)
    need(result['outcome'] == 'CONSISTENT_LOCAL_MATCH_UNADMITTED' and result['wrapper_code'] is None
         and result['calls_made'] <= 16 and result['cleanup'] == 'COMPLETE', 'PAIR_CONTEXT_REFUSED')
    # prove.py's interpreter authority names the dev2/operator Python, not this
    # test2 process. Its own interpreter remains observed in runtime provenance.
    result['runtime'] = runtime
    return result


def guard_operator(binding):
    """Recheck prove.py's R59 operator pin locally, before any transport.

    Use the original public-file policy (held ancestors, no-follow bounded read),
    never a remote Python equality or an alternate interpreter selection.
    """
    kit = Path(__file__).parent / 'M-native-recovery-a53d8130-r66'
    manifest = json.loads((kit / 'manifest.json').read_bytes())
    raw = (kit / 'trusted_admin_policy.py').read_bytes()
    need(sha(raw) == manifest['files']['trusted_admin_policy.py'], 'PAIR_POLICY_PIN')
    policy = scope(raw, 'r118_operator_policy')
    return validate_operator(binding, policy, os.path.realpath(os.sys.executable))


def validate_operator(binding, policy, executable):
    pin = binding['admission']['authorities']['interpreter']['value']
    need(type(pin) is dict and set(pin) == {'path', 'sha256'}
         and executable == pin['path'], 'PAIR_OPERATOR_INTERPRETER_PIN')
    policy['mark']('tool', 'python')
    raw, _info = policy['read_public'](Path(executable), tool=True)
    need(sha(raw) == pin['sha256'], 'PAIR_OPERATOR_INTERPRETER_PIN')
    return {'path': executable, 'sha256': sha(raw)}


def guard_bun(root, recorded, path_value):
    """Same reviewed parent walk + bounded no-follow executable leaf hash. No
    invocation is used to discover a version; no PATH/runtime substitution.
    """
    import stat
    kit = Path(root + '/tree/tests/release-acceptance/test2/M-native-recovery-a53d8130-r66')
    manifest = json.loads((kit / 'manifest.json').read_bytes())
    raw = (kit / 'exec-prologue.py').read_bytes()
    need(sha(raw) == manifest['files']['exec-prologue.py'], 'PAIR_R66_PIN')
    header = scope((kit / 'prologue.assembled.py').read_bytes().split(b'\n"""Test2 exec prologue', 1)[0], 'r116_header')
    need(sha(header['POLICY']) == header['POLICY_SHA256'], 'PAIR_POLICY_PIN')
    ops = scope(raw, 'r116_runtime_guard')['OS'](); ops.policy(header['POLICY'])
    actual = os.path.realpath(shutil.which('bun', path=path_value) or '')
    need(actual == recorded['path'], 'PAIR_BUN_SELECTION')
    ops.walk(actual, False)
    need(ops.hash_path(actual, stat) == recorded['sha256'], 'PAIR_BUN_CHANGED')
    return actual
