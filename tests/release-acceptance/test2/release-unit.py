#!/usr/bin/python3
"""Derive a fresh LOCAL_TEST2 Unit context; never submit or mutate canonical input.

The canonical role, guards and three command vectors stay intact. The derived
entry only retains their actual intents, exits, logs and JUnit before cleanup.
"""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def load(path):
    spec = importlib.util.spec_from_file_location('local_unit_bootstrap', path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


REPORTER = '''
def run_reported(command, env, root):
    import shutil
    binding=json.loads(Path('/opt/local-unit-binding.json').read_bytes())
    expected=json.loads(Path('/opt/expected-source.json').read_bytes())
    if expected!={key:binding['release'][key] for key in ('commit','tree')}:
        raise ValueError('LOCAL_TEST2 source mismatch')
    if command==['bun','--no-env-file','run','typecheck']: name='typecheck'
    elif command==['bun','--no-env-file','run','check:mocks']: name='mock-guard'
    elif command==['bun','--no-env-file','test','--reporter=junit','--reporter-outfile='+str(root/'junit.xml')]: name='unit'
    else: raise ValueError('LOCAL_TEST2 complete command required')
    def receipt(suffix,value):
        with (Path('/out')/(name+suffix)).open('x') as stream:
            json.dump(value,stream,sort_keys=True); stream.write('\\n'); stream.flush(); os.fsync(stream.fileno())
    receipt('.intent.json',{'argv':command,'release':binding['release'],'provenance':'LOCAL_TEST2'})
    with (Path('/out')/(name+'.log')).open('xb') as output:
        code=subprocess.run(command,env=env,stdout=output,stderr=subprocess.STDOUT).returncode
        output.flush(); os.fsync(output.fileno())
    receipt('.exit.json',{'code':code})
    if name=='unit' and (root/'junit.xml').is_file():
        with (root/'junit.xml').open('rb') as source, (Path('/out')/'unit.xml').open('xb') as target:
            shutil.copyfileobj(source,target); target.flush(); os.fsync(target.fileno())
    return code

'''


def derived_entry(bs, canonical):
    return bs.replace_exact(canonical.decode(), [
        ('def main():\n', REPORTER + 'def main():\n'),
        ('codes.append(subprocess.run(command,env=env).returncode)',
         'codes.append(run_reported(command,env,root))')], 'LOCAL_TEST2_REPORT_EXPORT').encode()


def derived_recipe(bs, canonical):
    return bs.replace_exact(canonical.decode(), [
        ('COPY --chown=unit:unit unit-entry.py /opt/unit-entry.py\n',
         'COPY --chown=unit:unit unit-entry.py /opt/unit-entry.py\nCOPY --chown=unit:unit local-unit-binding.json /opt/local-unit-binding.json\n')],
        'LOCAL_TEST2_BINDING').encode()


def qualified_base(attempt, repo_root, runner=subprocess.run):
    # Reuse the canonical generator, preserving the qualified host tuple rather
    # than bootstrap's scheduler-side clean_env HOME/PATH defaults.
    env = {name: os.environ[name] for name in ('HOME', 'PATH', 'TMPDIR')}
    env.update(LANG='C.UTF-8', LC_ALL='C.UTF-8')
    done = runner(['bun', '--no-env-file', os.path.join(attempt, 'generate-base.ts'), repo_root],
                  env=env, capture_output=True, timeout=120)
    if done.returncode: raise ValueError('PAIR_LOCAL_UNIT_BASE')
    return done.stdout.decode()


def prepare(repo, binding_path, attempt, base_runner=None):
    bs = load(Path(repo) / 'tests/release-acceptance/bootstrap.py')
    binding = json.loads(bs.read_regular(binding_path))
    bs.need(binding['schema'] == 'r116-release-pair-binding-v1', 'PAIR_LOCAL_UNIT_BINDING')
    bs.need(not os.path.lexists(attempt) and bs.outside(attempt, repo), 'PAIR_LOCAL_UNIT_EXISTS')
    bs.durable_mkdir(attempt)
    canonical = os.path.join(attempt, 'canonical-input')
    bs.prepare(repo, binding['release']['commit'], canonical, base_runner=base_runner or qualified_base)
    prepared = json.loads(bs.read_regular(os.path.join(canonical, 'prepared.json')))
    bs.need(prepared['source'] == {k: binding['release'][k] for k in ('commit', 'tree')}, 'PAIR_LOCAL_UNIT_SOURCE')
    # Canonical input keeps its own seal. This distinct directory gets its own
    # inventory after the exact report-only derivation, never the old seal.
    context = os.path.join(attempt, 'local-context')
    shutil.copytree(os.path.join(canonical, 'context'), context)
    entry = Path(context, 'unit-entry.py')
    original = entry.read_bytes(); entry.write_bytes(derived_entry(bs, original))
    recipe = Path(context, 'Dockerfile')
    recipe.write_bytes(derived_recipe(bs, recipe.read_bytes()))
    bs.write_new(os.path.join(context, 'local-unit-binding.json'), bs.json_bytes({'run': binding['run'], 'release': binding['release']}))
    seal = bs.json_bytes(bs.inventory(context))
    bs.write_new(os.path.join(attempt, 'local-context-seal.json'), seal)
    result = {'classification': 'LOCAL_TEST2', 'schedulerAuthority': False, 'run': binding['run'],
              'release': binding['release'], 'context': context, 'contextSeal': bs.sha(seal),
              'canonicalContextSeal': prepared['context_seal'], 'canonicalPacketSeal': prepared['packet_seal'],
              'entrySha256': bs.digest(str(entry)), 'canonicalEntrySha256': bs.sha(original)}
    bs.write_new(os.path.join(attempt, 'local-prepared.json'), bs.json_bytes(result))
    return result


if __name__ == '__main__':
    if len(sys.argv) != 4: raise SystemExit('repo binding fresh-attempt required')
    print(json.dumps(prepare(*sys.argv[1:]), sort_keys=True))
