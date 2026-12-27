"""Verify (no write) that prologue.assembled.py needs no regeneration: its inputs other than the frozen
capsule are exec-prologue.py, trusted_admin_policy.py, assemble.assemble and
authority.sealed_prologue_constants(SEALED). Compares those between BEFORE (kit before-image) and K."""
import ast
import hashlib
import json
import os
import sys

K, BEFORE = sys.argv[1], sys.argv[2]


def rb(root, name):
    with open(os.path.join(root, name), 'rb') as f:
        return f.read()


def scope(root, name):
    ns = {'__name__': 'verify_' + name.replace('.', '_')}
    exec(compile(rb(root, name), os.path.join(root, name), 'exec'), ns)
    return ns


out = {}
for name in ('exec-prologue.py', 'trusted_admin_policy.py', 'assemble.py', 'prologue.assembled.py'):
    out[name + ' unchanged'] = rb(K, name) == rb(BEFORE, name)
old_auth, new_auth = scope(BEFORE, 'authority.py'), scope(K, 'authority.py')
old_c = old_auth['sealed_prologue_constants'](old_auth['SEALED'])
new_c = new_auth['sealed_prologue_constants'](new_auth['SEALED'])
out['sealed_prologue_constants equal'] = old_c == new_c
asm_nodes = {}
for root in (BEFORE, K):
    tree = ast.parse(rb(root, 'assemble.py'))
    asm_nodes[root] = [ast.dump(n) for n in tree.body if getattr(n, 'name', None) != 'sealed_ts']
out['assemble.py identical outside sealed_ts'] = asm_nodes[BEFORE] == asm_nodes[K]
del out['assemble.py unchanged']
out['constants_sha256'] = hashlib.sha256(repr(new_c).encode()).hexdigest()
sys.stdout.write(json.dumps(out, indent=1) + '\n')
sys.exit(0 if all(v for k, v in out.items() if k != 'constants_sha256') else 1)
