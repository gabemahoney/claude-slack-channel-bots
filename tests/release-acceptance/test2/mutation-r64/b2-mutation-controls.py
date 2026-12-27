"""B2 mutation controls (pure, in-memory, kit bytes only).
1. Each source mutant of recovery/bridge/host/authority.py is fed to the named check-fakes B2/S1 cases
   through a substituted ``load``; at least one named case must fail, and every case passes unmutated.
2. recovery.static_check must refuse a hand-edited sealed-authority.generated.ts even when the manifest
   is re-pinned to the mutant bytes."""
import hashlib
import json
import sys
from pathlib import Path

K = sys.argv[1]


def rb(name):
    with open(K + '/' + name, 'rb') as f:
        return f.read()


# Every kit byte is read before check-fakes.py installs its audit hook.
NAMES = list(json.loads(rb('manifest.json'))['files'])
FILES = {n: rb(n) for n in NAMES + ['manifest.json']}
scope = {'__name__': 'b2_mutation', '__file__': K + '/check-fakes.py'}
exec(compile(FILES['check-fakes.py'], K + '/check-fakes.py', 'exec'), scope)
CASES = {fid: fn for fid, _label, fn in scope['CASES']}
MUT = {}


def mload(path, name, **extra):
    s = {'__file__': str(path), '__name__': name, **extra}
    leaf = Path(path).name
    exec(compile(MUT.get(leaf, FILES[leaf]), str(path), 'exec'), s)
    return s


scope['load'] = mload


def run(fid):
    before = len(scope['VIOLATIONS'])
    try:
        CASES[fid]()
    except Exception as e:
        return 'FAILED: %s: %s' % (type(e).__name__, str(e)[:120])
    return 'PASS' if len(scope['VIOLATIONS']) == before else 'FAILED: violations %s' % (scope['VIOLATIONS'][before:][:2],)


ALL = ('S1-OWNER', 'B2-FORWARD', 'B2-CLI', 'B2-BRIDGE', 'B2-RECOVERY')
MUTANTS = [
    ('recovery-no-operator-admission', 'recovery.py', "    admitted=A['admit_operator'](sealed,args[0],str(ROOT),list(sys.orig_argv if orig_argv is None else orig_argv))\n",
     "    admitted=(args[2],args[3])\n", ('B2-CLI',)),
    ('recovery-static-before-admission', 'recovery.py', "    need(list(admitted)==args[2:],'argv-refused')\n    static_check()\n",
     "    need(list(admitted)==args[2:],'argv-refused')\n", ('B2-CLI',)),
    ('recovery-gate-launch-only', 'recovery.py', "utc)))(),purpose=args[0])", "utc)))(),purpose='launch')", ('B2-RECOVERY',)),
    ('recovery-host-purpose-launch', 'recovery.py', "ops=ops_factory(binding,args[3],args[2],sealed,purpose=args[0])",
     "ops=ops_factory(binding,args[3],args[2],sealed,purpose='launch')", ('B2-RECOVERY',)),
    ('bridge-no-admit-launch', 'bridge.py', "    A['admit_launch'](auth, str(ROOT), binding_path, pin)\n", "", ('B2-BRIDGE', 'S1-OWNER')),
    ('bridge-admit-after-binding-read', 'bridge.py',
     "    A['admit_launch'](auth, str(ROOT), binding_path, pin)\n    import subprocess\n    binding_path = Path(binding_path)\n    c = load('recovery'); binding = c['decode'](c['pinned_file'](binding_path, pin))\n",
     "    import subprocess\n    c = load('recovery'); binding = c['decode'](c['pinned_file'](Path(binding_path), pin))\n    A['admit_launch'](auth, str(ROOT), binding_path, pin)\n    binding_path = Path(binding_path)\n",
     ('B2-BRIDGE', 'S1-OWNER')),
    ('host-default-purpose', 'host.py', "*,purpose):", "*,purpose='launch'):", ('B2-RECOVERY',)),
    ('authority-no-digest-check', 'authority.py', "            _need(entry['record_sha256'] == admission_digest(entry['value']), kind)\n", "            pass\n", ('B2-FORWARD',)),
    ('authority-recovery-all-verbs', 'authority.py', "    if purpose in RECOVERY_VERBS and adm['recovery_after_window_end'] is True:",
     "    if adm['recovery_after_window_end'] is True:", ('B2-RECOVERY',)),
    ('authority-recovery-before-start', 'authority.py', "        _need(start <= now, 'admission-window')\n", "        pass\n", ('B2-RECOVERY',)),
    ('authority-recovery-not-bool', 'authority.py', " and type(v['recovery_after_window_end']) is bool", "", ('B2-RECOVERY',)),
    ('authority-binding-alias', 'authority.py', "_canon(binding_path) and _hex(binding_sha256)", "_abs(binding_path) and _hex(binding_sha256)", ('B2-FORWARD',)),
    ('authority-r63-flags', 'authority.py', "OPERATOR_OUTER_FLAGS = ('-I', '-S', '-B')", "OPERATOR_OUTER_FLAGS = ('-I', '-B')", ('B2-FORWARD',)),
    ('authority-no-argv-sha', 'authority.py', "    _need(argv_sha256(actual) == adm['argv_sha256'][verb], 'admission-argv')\n", "", ('B2-FORWARD',)),
    ('authority-admit-launch-status-vector', 'authority.py', "operator_argv(adm, kit_root, 'launch', binding_path, binding_sha256)",
     "operator_argv(adm, kit_root, 'status', binding_path, binding_sha256)", ('B2-FORWARD', 'B2-BRIDGE')),
]
out = {'baseline': {fid: run(fid) for fid in ALL}, 'mutants': {}, 'static': {}}
for name, leaf, old, new, cases in MUTANTS:
    src = FILES[leaf].decode()
    assert src.count(old) == 1, name
    MUT.clear(); MUT[leaf] = src.replace(old, new, 1).encode()
    got = {fid: run(fid) for fid in cases}
    out['mutants'][name] = {'detected': any(v != 'PASS' for v in got.values()), 'cases': got}
MUT.clear()

rec = {'__name__': 'b2_static_mutation', '__file__': K + '/recovery.py'}
exec(compile(FILES['recovery.py'], K + '/recovery.py', 'exec'), rec)


class Leaf:
    def __init__(self, data): self.data = data
    def read_bytes(self): return self.data
    def is_symlink(self): return False


class Root:
    def __init__(self, files): self.files = files
    def __truediv__(self, name): return Leaf(self.files[name])


rec['ROOT'] = Root(dict(FILES))
out['static']['baseline'] = rec['static_check']()['state']
GEN = 'sealed-authority.generated.ts'
for name, edit in (('flipped-status', lambda b: b.replace(b'UNESTABLISHED', b'ESTABLISHED_REVIEWED', 1)),
                   ('operator-flag-hand-edit', lambda b: b.replace(b'--launch-native', b'--launch', 1)),
                   ('outer-flags-hand-edit', lambda b: b.replace(b'[\\"-I\\",\\"-S\\",\\"-B\\"]', b'[\\"-I\\",\\"-B\\"]', 1)),
                   ('recovery-verbs-hand-edit', lambda b: b.replace(b'[\\"status\\",\\"stop\\"]', b'[\\"launch\\",\\"status\\",\\"stop\\"]', 1)),
                   ('trailing-byte', lambda b: b + b'\n')):
    mutant = dict(FILES); mutant[GEN] = edit(FILES[GEN])
    assert mutant[GEN] != FILES[GEN], name
    m = json.loads(FILES['manifest.json']); m['files'][GEN] = hashlib.sha256(mutant[GEN]).hexdigest()
    mutant['manifest.json'] = (json.dumps(m, indent=2, sort_keys=True) + '\n').encode()
    rec['ROOT'] = Root(mutant)
    try:
        rec['static_check'](); out['static'][name] = 'NOT-DETECTED'
    except ValueError as e:
        out['static'][name] = 'REFUSED: ' + str(e)
ok = (all(v == 'PASS' for v in out['baseline'].values()) and all(m['detected'] for m in out['mutants'].values())
      and out['static']['baseline'] == 'STATIC_CHECK_OK' and all(v.startswith('REFUSED') for k, v in out['static'].items() if k != 'baseline'))
out['violations_during_mutants'] = len(scope['VIOLATIONS'])
out['ok'] = ok
sys.stdout.write(json.dumps(out, indent=1) + '\n')
sys.exit(0 if ok else 1)
