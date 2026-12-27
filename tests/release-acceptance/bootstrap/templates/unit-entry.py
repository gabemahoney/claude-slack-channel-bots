import importlib.util, json, os, pwd, subprocess, sys, tempfile
from pathlib import Path
import xml.etree.ElementTree as ET

# The existing image recipe makes /out unit-owned and non-world-writable.
# TemporaryDirectory creates a private child and removes it before publishing
# final artifacts. Keep positive guard fixtures outside /repo and account HOME.
SCRATCH_BASE = Path('/out')

def child_environment(root):
    for name in ['home','tmp','cache']: (root/name).mkdir(mode=0o700)
    return {'HOME':str(root/'home'),'SLACK_STATE_DIR':str(root/'home/state'),'TMPDIR':str(root/'tmp'),
        'XDG_CONFIG_HOME':str(root/'home/.config'),'XDG_CACHE_HOME':str(root/'cache'),
        'BUN_INSTALL_CACHE_DIR':str(root/'cache/bun'),'NODE_OPTIONS':'--max-old-space-size=6144',
        'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C.UTF-8','LC_ALL':'C.UTF-8','CI':'1'}
def main():
    spec=importlib.util.spec_from_file_location('unit_git_guard',Path(__file__).parent/'git_guard.py')
    guard=importlib.util.module_from_spec(spec); spec.loader.exec_module(guard)
    guard.environment_guard()
    uid=pwd.getpwnam('unit').pw_uid
    binding=guard.physical_binding('/repo','/repo/.git','/repo/.git',uid)
    git=guard.BoundGit({'/repo':binding})
    os.chdir('/repo')
    expected=json.loads(Path('/opt/expected-source.json').read_text())
    for expression,key in [('HEAD','commit'),('HEAD^{tree}','tree')]:
        actual=git.read(Path('/repo'),'rev-parse',expression).decode().strip()
        if actual!=expected[key]: raise SystemExit('UNIT SELF-CHECK FAIL: immutable source identity')
    if git.read(Path('/repo'),'status','--porcelain=v1','--untracked-files=all'):
        raise SystemExit('UNIT SELF-CHECK FAIL: source dirty')
    with tempfile.TemporaryDirectory(prefix='cscb-unit-',dir=SCRATCH_BASE) as directory:
        root=Path(directory); env=child_environment(root)
        if sys.argv[1:]==['--install']:
            raise SystemExit(subprocess.run(['bun','--no-env-file','install','--frozen-lockfile','--ignore-scripts'],env=env).returncode)
        if sys.argv[1:]!=['all']: raise SystemExit('UNIT SELF-CHECK FAIL: complete Unit command required')
        codes=[]
        for command in [['bun','--no-env-file','run','typecheck'],['bun','--no-env-file','run','check:mocks'],
            ['bun','--no-env-file','test','--reporter=junit','--reporter-outfile='+str(root/'junit.xml')]]:
            codes.append(subprocess.run(command,env=env).returncode)
        try:
            cases=list(ET.parse(root/'junit.xml').getroot().iter('testcase'))
            counts={name:sum(case.find(name) is not None for case in cases) for name in ['failure','error','skipped']}
            print('UNIT-SUMMARY '+json.dumps({'tests':len(cases),**counts}),flush=True)
        except Exception:
            codes.append(1); print('UNIT-SUMMARY unavailable',flush=True)
        print('UNIT-EXIT '+json.dumps(codes),flush=True)
        raise SystemExit(0 if not any(codes) else 1)
if __name__=='__main__': main()
