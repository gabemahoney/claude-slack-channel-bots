"""Mutation controls for the R66 telemetry seam and the corrected (selector-free) env projection. For each mutant of exec-prologue.py, build a
private kit copy under ROOT/<mutant>/ (with read-only copies of the two frozen BASE files check-fakes
allowlists), splice the mutant body onto the unchanged assembled header, run check-fakes.py there and
require every expected case to fail. Exit 0 only when every mutant is caught.

Usage: mutation-controls.py ROOT KIT BASE
  ROOT  new directory for the mutant kits and their raw outputs (must not exist)
  KIT   the R66 kit directory to mutate (read only)
  BASE  the test2 directory holding the frozen BASE_FILES"""
import json
import os
import shutil
import subprocess
import sys

ROOT, K, B = sys.argv[1], sys.argv[2], sys.argv[3]
BASE_FILES = ('M-native-recovery-a53d8130-v1/recovery.py', 'M-qualification-a53d8130-r59/collector.py')
FORWARD_DEF = "TELEMETRY_ENV = ('DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT', '://')\n"
MUTANTS = {
    'baseline': (None, None, set()),
    'no-telemetry': ("            child_env[TELEMETRY_ENV[0]] = TELEMETRY_ENV[1]\n", "", {'F10', 'F10-TEL'}),
    'telemetry-value': ("TELEMETRY_ENV = ('DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT', '://')",
                        "TELEMETRY_ENV = ('DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:1')", {'F7', 'F10', 'F10-TEL'}),
    'mutate-supplied': ("            child_env = dict(env)\n", "            child_env = env\n", {'F10'}),
    'no-argv-guard': ("            need(type(argv) is tuple and all(type(a) is str for a in argv) and argv in CONTEXT_ARGV)\n", "", {'F10', 'F10-CAP'}),
    'no-env-guard': ("            need(type(env) is dict and len(env) == len(CHILD_ENV_NAMES)\n                 and all(name in env for name in CHILD_ENV_NAMES))\n", "", {'F10'}),
    'shell-true': ("cwd=cwd, env=child_env, shell=False,", "cwd=cwd, env=child_env, shell=True,", {'F10', 'F10-TEL'}),
    'no-pass-fds': ("                             pass_fds=(self._held_fd,))", "                             pass_fds=())", {'F10', 'F10-TEL'}),
    # Improper read + forward of an opaque extra outer name into every diagnostic child env.
    'extra-key-forward': ((FORWARD_DEF, "    home_value = env['HOME']\n", "            child_env[TELEMETRY_ENV[0]] = TELEMETRY_ENV[1]\n"),
                          (FORWARD_DEF + "FORWARD = {}\n", "    home_value = env['HOME']\n    if 'DOCKER_HOST' in env:\n        FORWARD['DOCKER_HOST'] = env['DOCKER_HOST']\n",
                           "            child_env[TELEMETRY_ENV[0]] = TELEMETRY_ENV[1]\n            child_env.update(FORWARD)\n"),
                          {'F7', 'F10-TEL', 'F10-XTRA'}),
}

def rb(path):
    with open(path, 'rb') as f:
        return f.read()


body = rb(K + '/exec-prologue.py')
assembled = rb(K + '/prologue.assembled.py')
assert assembled.endswith(body)
header = assembled[:-len(body)]
os.mkdir(ROOT)
for rel in BASE_FILES:
    os.makedirs(os.path.join(ROOT, os.path.dirname(rel)))
    shutil.copyfile(os.path.join(B, rel), os.path.join(ROOT, rel))
summary, ok_all = {}, True
for name, (old, new, expect) in MUTANTS.items():
    kit = os.path.join(ROOT, 'kit-' + name)
    shutil.copytree(K, kit, symlinks=True)
    text = body.decode()
    pairs = [] if old is None else ([(old, new)] if isinstance(old, str) else list(zip(old, new)))
    for o, n in pairs:
        assert text.count(o) == 1, name + ': anchor count %d' % text.count(o)
        text = text.replace(o, n)
    mb = text.encode()
    with open(os.path.join(kit, 'exec-prologue.py'), 'wb') as f:
        f.write(mb)
    with open(os.path.join(kit, 'prologue.assembled.py'), 'wb') as f:
        f.write(header + mb)
    run = subprocess.run([sys.executable, '-I', '-S', '-B', os.path.join(kit, 'check-fakes.py')],
                         stdin=subprocess.DEVNULL, capture_output=True, timeout=60, env={})
    with open(os.path.join(ROOT, name + '.stdout'), 'wb') as f:
        f.write(run.stdout)
    with open(os.path.join(ROOT, name + '.stderr'), 'wb') as f:
        f.write(run.stderr)
    try:
        doc = json.loads(run.stdout)
        failed = sorted(r['id'] for r in doc['results'] if not r['ok'])
    except Exception:
        failed = ['UNPARSEABLE']
    caught = expect <= set(failed) and (run.returncode != 0) == bool(expect) and run.stderr == b''
    if name == 'baseline':
        caught = failed == [] and run.returncode == 0 and run.stderr == b''
    ok_all &= caught
    summary[name] = {'expect': sorted(expect), 'failed': failed, 'exit': run.returncode, 'stderr_bytes': len(run.stderr), 'caught': caught}
sys.stdout.write(json.dumps({'all_caught': ok_all, 'mutants': summary}, indent=1, sort_keys=True) + '\n')
sys.exit(0 if ok_all else 1)
