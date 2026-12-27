"""Create one TS mutant kit: copy K to OUT (must not exist) and apply exactly one replacement in
native-api.ts. Prints the mutant name, the replaced text and the mutant file sha256."""
import hashlib
import json
import shutil
import sys

K, OUT, NAME = sys.argv[1], sys.argv[2], sys.argv[3]
MUTANTS = {
    'main-no-admit-launch': ("  admitLaunch(authority, admission, ROOT, args[0], args[1])\n", ""),
    'main-gate-purpose-status': ("const admission = sealedGate(authority, () => deps.now(), 'launch')",
                                 "const admission = sealedGate(authority, () => deps.now(), 'status')"),
    'gate-recovery-all-verbs': ("const recovery = cat.operator.recovery_verbs.includes(purpose) && adm.recovery_after_window_end === true",
                                "const recovery = adm.recovery_after_window_end === true"),
    'gate-no-digest-check': ("    if (kind === 'admission') gateNeed(entry.record_sha256 === admissionDigest(entry.value), kind)\n", ""),
    'argv-binding-alias': ("canon(kitRoot) && kitRoot !== '/' && canon(bindingPath) && hex(bindingSha)",
                           "canon(kitRoot) && kitRoot !== '/' && abs(bindingPath) && hex(bindingSha)"),
    'digest-no-ascii-escape': (".replace(/[\\u0080-\\uffff]/g, c => '\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))\n  if (Array.isArray(v))",
                               "\n  if (Array.isArray(v))"),
    'admit-launch-status-vector': ("operatorArgv(cat, adm, kitRoot, 'launch', bindingPath, bindingSha)", "operatorArgv(cat, adm, kitRoot, 'status', bindingPath, bindingSha)"),
}
old, new = MUTANTS[NAME]
shutil.copytree(K, OUT, symlinks=True)
path = OUT + '/native-api.ts'
with open(path, 'rb') as f:
    src = f.read().decode('utf-8')
assert src.count(old) == 1, NAME
data = src.replace(old, new, 1).encode('utf-8')
with open(path, 'wb') as f:
    f.write(data)
sys.stdout.write(json.dumps({'mutant': NAME, 'old': old, 'new': new, 'native_api_sha256': hashlib.sha256(data).hexdigest()}, indent=1) + '\n')
