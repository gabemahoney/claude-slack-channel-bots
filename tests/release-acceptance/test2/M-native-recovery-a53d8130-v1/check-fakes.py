"""Tiny connected own controls. No Source module or real host interface runs."""
import ast
import builtins
import contextlib
import copy
import hashlib
import io
import json
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace as NS
from unittest.mock import patch

ROOT=Path(__file__).absolute().parent
OUT=ROOT.parent/'r53-f1-cw'/'native'


def own(name):
    p=ROOT/(name+'.py');ns={'__file__':str(p),'__name__':'own_fake_'+name}
    exec(compile(p.read_bytes(),str(p),'exec'),ns)
    return NS(**ns),ns


C,GLOBALS=own('recovery');H,HG=own('host');R,RG=own('remote-read');B,BG=own('bridge');P,PG=own('exec-prologue')
DONE=[];DETAILS=[]
BOOT='11111111-2222-3333-4444-555555555555'
PROC={'pid':240,'pgid':240,'sid':240,'start':500,'boot':BOOT,'argv_sha256':'a'*64}
REMOTE={**PROC,'pid':440,'pgid':440,'sid':440}
LOCATION='/home/horde/cscb-sched-lanes/'+C.COMMIT+'-'+'f'*16
MATRIX='real-1798000000000-440'
TOOLS={k:{'path':'/FAKE/'+k,'sha256':'c'*64} for k in ('bun','docker')}


def need(ok):assert ok


def check(name,fn):
    value=fn();DONE.append(name)
    if value is not None:DETAILS.append({'control':name,**value})


class Ops:
    def __init__(self,*a):
        self.events=[];self.wait=13;self.owner='living';self.local='living';self.fail=None;self.containers='running'
    def check_host(self):self.events.append('host-read')
    def produce(self,d):self.events.append('producer-read');return {}
    def observe(self,d):self.events.append('ci-wait');return {'owner':self.owner,'ci_wait':self.wait,'result':'unknown'}
    def local_state(self,p):self.events.append('local-read');return self.local
    def ci_stop(self,d):
        self.events.append('ci-stop')
        if self.fail=='ci-stop':raise OSError('FAKE_SECRET_NO_LEAK')
        self.owner='ended';return True
    def container_state(self,d,name):self.events.append('container-read:'+name);return self.containers
    def docker_stop(self,d,name):
        self.events.append('docker-stop:'+name)
        if self.fail=='docker':raise OSError('FAKE_SECRET_NO_LEAK')
        return True
    def group_term(self,p):self.events.append('group-term');self.local='ended';return True
    def native_argv(self):self.events.append('original-admission-and-input-checks');return ['/FAKE/own-bridge']
    def start_blocked(self,argv):self.events.append('inert-child-created');return object()
    def child_identity(self,child):self.events.append('child-identity');return copy.deepcopy(PROC)
    def protected_ids(self):return {999}
    def release(self,child):self.events.append('GO-after-durable')
    def close_gate(self,child):self.events.append('gate-closed')


def terms(events):return [e for e in events if e=='ci-stop' or e=='group-term' or e.startswith('docker-stop:')]


def ready(store,pin):
    C.prepare(store,pin)
    with store.exclusive():
        d=store.read();d['local']=copy.deepcopy(PROC);d['phase']='running';C.commit(store,d)
    obs={}
    def put(key,value,producer,phase):obs[key]={'value':value,'producer':producer,'phase':phase}
    for key,suffix in [('remote_location',''),('remote_source','/tree'),('remote_tmpdir','/tmp')]:put(key,LOCATION+suffix,'collab1-state.json','staging')
    put('remote_boot',BOOT,'test2-boot','staging')
    put('ci_run_id','20261226t010000z-slcodex1','remote-status.json','ci')
    put('ci_owner',REMOTE,'remote-status.json','ci')
    put('matrix_id',MATRIX,'matrix-plan.json','heavy')
    put('containers',[MATRIX+'-codex',MATRIX+'-codex-uid'],'matrix-plan.json','heavy')
    put('container_ids',{MATRIX+'-codex':'b'*64,MATRIX+'-codex-uid':'c'*64},'test2-exact-container-list','heavy')
    put('remote_tools',TOOLS,'test2-runtime','staging')
    C.capture(store,pin,obs)


def public(script,args,storepath,ops,bindingpath,pin):
    entry,_=own(script)
    output=io.StringIO()
    runtime={'ops_factory':lambda *a:ops,'store_factory':lambda:C.Store(storepath)}
    with contextlib.redirect_stdout(output):code=entry.main([*args,str(bindingpath),pin],runtime)
    doc=json.loads(output.getvalue());need('FAKE_SECRET' not in output.getvalue())
    return code,doc


def main():
    OUT.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='FAKE-r53-',dir=OUT) as t:
        work=Path(t);pinfile=work/'binding.json';pinfile.write_text('{"FAKE":"bounded binding, Host replaced"}\n');pinfile.chmod(0o600)
        pin=C.sha(pinfile.read_bytes());counter=0
        @contextlib.contextmanager
        def fixture(populate=True):
            nonlocal counter
            counter+=1;p=work/str(counter);p.mkdir(mode=0o700);path=p/'identity.json';store=C.Store(path)
            try:
                if populate:ready(store,pin)
                yield store,path
            finally:store.close()
        def prep():
            with fixture(False) as (s,p):
                o=Ops();code,d=public('native-launch',['prepare','--prepare-identity'],p,o,pinfile,pin)
                need(code==0 and d['state']=='PREPARED_NOT_LAUNCHED' and s.read()['local'] is None and not terms(o.events))
                code,d=public('native-launch',['prepare','--prepare-identity'],p,o,pinfile,pin)
                need(code==78 and d['state']=='REFUSED')
        check('public-prepare-private-one-record-and-new-attempt-collision',prep)
        def launch_positive():
            with fixture(False) as(s,p):
                C.prepare(s,pin);o=Ops()
                code,d=public('native-launch',['launch','--launch-native'],p,o,pinfile,pin)
                need(code==0 and d['state']=='LOCAL_GROUP_STARTED_REMOTE_UNKNOWN' and s.read()['local']==PROC and not terms(o.events))
                need(o.events.index('original-admission-and-input-checks')<o.events.index('inert-child-created')<o.events.index('GO-after-durable'))
                again,_=public('native-launch',['launch','--launch-native'],p,o,pinfile,pin);need(again==78)
                return {'calls':o.events,'state':d['state'],'remote_native_admission':None}
        check('public-functional-launch-after-injected-genuine-fact-contracts-no-duplicate',launch_positive)
        def refused_facts():
            with fixture(False) as(s,p):
                C.prepare(s,pin);o=Ops();before=p.read_bytes()
                def refused():raise ValueError('FAKE-unaccepted-native-facts')
                o.native_argv=refused
                code,d=public('native-launch',['launch','--launch-native'],p,o,pinfile,pin)
                need(code==78 and p.read_bytes()==before and 'inert-child-created' not in o.events and not terms(o.events))
        check('public-unaccepted-factual-admission-no-child-or-Source-import',refused_facts)
        def read_status():
            with fixture() as(s,p):
                before=p.read_bytes();o=Ops()
                with patch.object(GLOBALS['os'],'fsync',side_effect=AssertionError('status-fsync')),patch.object(GLOBALS['fcntl'],'flock',side_effect=AssertionError('status-lock')):
                    code,d=public('native-status',['status','--read-only'],p,o,pinfile,pin)
                need(code==0 and d['dev2_group']=='living' and not d['whole_stopped'] and p.read_bytes()==before and not terms(o.events))
                return {'status':d,'calls':o.events,'record_bytes_unchanged':True}
        check('public-live-status-no-write-no-lock-no-terminating-effects',read_status)
        for wait,owner,label in [(0,'living','positive-live-running'),(11,'living','refused-status'),(None,'unknown','unknown-early-stage'),(13,'stale','reused-remote-owner')]:
            def early(wait=wait,owner=owner):
                with fixture() as(s,p):
                    o=Ops();o.wait=wait;o.owner=owner
                    code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                    need(code==78 and d['state']=='INCOMPLETE' and not d['whole_stopped'] and terms(o.events)==[] and s.read()['stop_requested'])
                    return {'ci_wait':wait,'remote_owner':owner,'calls':o.events,'terminating_effects':terms(o.events),'result':d}
            check('public-stop-transitive-grace-'+label,early)
        def stop_all():
            with fixture() as(s,p):
                o=Ops();code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                events=terms(o.events)
                need(code==78 and len(events)==4 and events[0]=='ci-stop' and events[-1]=='group-term' and not d['whole_stopped'])
                need(all(v=='done' for v in s.read()['effects'].values()))
                o.events=[];code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                need(not terms(o.events) and d['state']=='INCOMPLETE')
                return {'ordered_terminating_effects':events,'retry_terminating_effects':terms(o.events),'whole_stopped':False}
        check('public-stop-three-record-bound-authorities-ordered-and-no-repeat',stop_all)
        def ci_names_bound():
            with fixture() as(s,p):
                prefix='cscb-ci-20261226t010000z-slcodex1-440';names=[prefix+'-s1',prefix+'-s2',prefix+'-s1-uid']
                C.capture(s,pin,{'ci_containers':{'value':names,'producer':'original-ci-name-contract','phase':'ci'},'ci_container_ids':{'value':{name:str(i+1)*64 for i,name in enumerate(names)},'producer':'test2-exact-container-list','phase':'ci'}})
                o=Ops();o.wait=0
                code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin);need(code==78 and not terms(o.events))
                o.events=[];o.wait=13
                code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                need(code==78 and len(terms(o.events))==7 and terms(o.events)[0]=='ci-stop' and terms(o.events)[-1]=='group-term' and all('docker-stop:'+name in o.events for name in names))
                return {'exact_CI_names':names,'ordered_effects':terms(o.events),'whole_stopped':False}
        check('original-CI-two-shards-plus-UID-and-heavy-names-bound-grace-transitive',ci_names_bound)
        for wait in (10,12):
            def terminal_ci(wait=wait):
                with fixture() as(s,p):
                    o=Ops();o.wait=wait;o.owner='ended' if wait==12 else 'living'
                    code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                    need(code==78 and 'ci-stop' not in terms(o.events) and 'group-term' in terms(o.events) and not d['whole_stopped'])
            check('CI-'+str(wait)+'-never-signals-ci-owner-or-claims-whole-closure',terminal_ci)
        def uncertain():
            with fixture() as(s,p):
                o=Ops();o.fail='ci-stop'
                code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                need(code==78 and terms(o.events)==['ci-stop'] and s.read()['effects']=={'ci-stop':'uncertain'})
                o.events=[];code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                need(not terms(o.events))
        check('remote-error-preserves-custody-and-no-auto-retry-or-raw-leak',uncertain)
        for local in ('stale','unknown'):
            def stale_local(local=local):
                with fixture() as(s,p):
                    o=Ops();o.wait=12;o.owner='ended';o.local=local;o.containers='stopped'
                    code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                    need(code==78 and not terms(o.events) and not d['whole_stopped'])
            check('no-group-signal-'+local,stale_local)
        def readonly_unknown():
            with fixture(False) as(s,p):
                C.prepare(s,pin);o=Ops();o.wait=None;o.owner='unknown';before=p.read_bytes()
                code,d=public('native-status',['status','--read-only'],p,o,pinfile,pin)
                need(code==0 and d['dev2_group']=='unknown' and len(d['unknown'])==len(C.FIELDS) and not d['whole_stopped'] and before==p.read_bytes())
        check('unknown-stage-explicit-nulls-and-producer-phase-no-false-stop',readonly_unknown)
        for bad in ('corruption','partial-json','mode','symlink','hardlink'):
            def corrupt(bad=bad):
                with fixture() as(s,p):
                    if bad=='corruption':
                        envelope=json.loads(p.read_text());envelope['body']['local']['pid']=777;p.write_text(json.dumps(envelope))
                    elif bad=='partial-json':p.write_text('{')
                    elif bad=='mode':p.chmod(0o644)
                    elif bad=='hardlink':(p.parent/'fake-hardlink').hardlink_to(p)
                    else:
                        target=p.parent/'fake-target';p.rename(target);p.symlink_to(target)
                    o=Ops();code,d=public('native-stop',['stop','--stop-recorded-only'],p,o,pinfile,pin)
                    need(code==78 and not terms(o.events))
            check('record-'+bad+'-refused-before-effects',corrupt)
        def update_race():
            with fixture() as(s,p):
                old=s.read();new=copy.deepcopy(old);C.commit(s,new)
                try:C.commit(s,old)
                except ValueError:pass
                else:raise AssertionError('stale update accepted')
                changed=s.read();changed['local']['start']+=1
                try:C.commit(s,changed)
                except ValueError:pass
                else:raise AssertionError('identity changed')
        check('stale-partial-update-and-immutable-identity-refused',update_race)
        def stop_update_race():
            with fixture() as(s,p):
                o=Ops();o.wait=0;C.stop(s,pin,o)
                try:C.capture(s,pin,{'ci_run_id':copy.deepcopy(s.read()['observed']['ci_run_id'])})
                except ValueError:pass
                else:raise AssertionError('producer crossed stop')
        check('stop-request-blocks-later-producer-launch-race',stop_update_race)
        def names():
            with fixture() as(s,p):
                d=s.read();d['observed']['containers']['value'].append('unrecorded-name')
                try:C.commit(s,d)
                except ValueError:pass
                else:raise AssertionError('unrecorded accepted')
        check('unrecorded-container-name-rejected',names)
        def durable_spawn():
            with fixture(False) as(s,p):
                C.prepare(s,pin);o=Ops()
                original=o.release
                def release(child):
                    need(s.read()['phase']=='local-ready' and s.read()['local']==PROC)
                    original(child)
                o.release=release;C.spawn_owned(s,pin,o,['/FAKE/inert'])
                need(o.events.index('child-identity')<o.events.index('GO-after-durable') and s.read()['phase']=='running')
                try:C.spawn_owned(s,pin,o,['/FAKE/inert'])
                except ValueError:pass
                else:raise AssertionError('duplicate launch')
                return {'calls':o.events,'native_or_host_calls':0,'scope':'independent-custody-primitive-only'}
        check('own-launch-primitive-durable-identity-before-GO-no-double-launch',durable_spawn)
        def failure_before_go():
            with fixture(False) as(s,p):
                C.prepare(s,pin);o=Ops();original=s.write
                def write(d,*a,**kw):
                    if d['phase']=='local-ready':raise OSError('FAKE-fsync')
                    return original(d,*a,**kw)
                s.write=write
                try:C.spawn_owned(s,pin,o,['/FAKE/inert'])
                except OSError:pass
                else:raise AssertionError('durability ignored')
                need('GO-after-durable' not in o.events and 'gate-closed' in o.events)
        check('durability-failure-aborts-blocked-child-no-unstaged-native',failure_before_go)
        def remote_early():
            obs={k:v['value'] for k,v in (lambda d:d)(C.fresh(pin))['observed'].items()}
            obs.update(remote_source=LOCATION+'/tree',remote_location=LOCATION,remote_tmpdir=LOCATION+'/tmp',ci_run_id='20261226t010000z-slcodex1',ci_owner=REMOTE,remote_boot=BOOT,remote_tools=TOOLS,containers=[MATRIX+'-codex',MATRIX+'-codex-uid'],container_ids={MATRIX+'-codex':'b'*64,MATRIX+'-codex-uid':'c'*64})
            writes=[]
            def fake_run(argv,cwd,seconds,env=None):
                if 'wait' in argv:return 0,b'wait: running phase=build pid=440 runner=alive deadline=2026-12-26T02:00:00.000Z minutes=90 grace-ends=2026-12-26T02:10:00.000Z\n'
                writes.append(argv);raise AssertionError('early terminating command')
            patched={'owner_state':lambda p,b:'living','verified':lambda r:(obs,TOOLS),'rawfile':lambda p,*a,**kw:BOOT.encode()+b'\n' if p.endswith('boot_id') else b'bun\0scripts/ci-run.ts\020261226t010000z-slcodex1\0','run':fake_run}
            # Give the actual remote commandline check proper NUL fields.
            patched['rawfile']=lambda p,*a,**kw:BOOT.encode()+b'\n' if p.endswith('boot_id') else b'\0'.join([b'bun',b'scripts/ci-run.ts',obs['ci_run_id'].encode(),b''])
            with patch.dict(RG,patched),patch.object(RG['socket'],'gethostname',return_value='gmahoney-test2'),patch.object(RG['os'],'getuid',return_value=1000),patch.object(RG['os'],'readlink',return_value=LOCATION+'/tree'),patch.object(RG['pwd'],'getpwuid',return_value=NS(pw_name='horde')):
                for op in ('ci-stop','docker-stop'):
                    try:R.act({'operation':op,'boot':BOOT,'observed':obs,'name':MATRIX+'-codex'})
                    except ValueError:pass
                    else:raise AssertionError('early remote stop passed')
            need(writes==[])
        check('actual-remote-entry-early-live-wait-zero-terminating-commands',remote_early)
        def container_reuse():
            obs={'remote_source':LOCATION+'/tree','containers':[MATRIX+'-codex'],'container_ids':{MATRIX+'-codex':'b'*64}}
            calls=[]
            def fake(argv,*a):
                calls.append(argv);return 0,('d'*64+'|'+MATRIX+'-codex|running\n').encode()
            with patch.dict(RG,{'run':fake}):
                try:R.container(obs,TOOLS,MATRIX+'-codex')
                except ValueError:pass
                else:raise AssertionError('reused name accepted')
            need(len(calls)==1 and '--host=unix:///var/run/docker.sock' in calls[0] and 'inspect' not in calls[0])
        check('actual-Docker-list-local-socket-reused-name-ID-refused-no-inspection',container_reuse)
        def prologue_flow(failure=None):
            with fixture(False) as(s,p):
                C.prepare(s,pin);C.spawn_owned(s,pin,Ops(),['/FAKE/inert'])
                argv=['bun',LOCATION+'/kit/scripts/sched-lanes/collab1-remote.ts',LOCATION,C.COMMIT,'gpt-6.1-sol','scripts/ci-run.ts','20261226t010000z-slcodex1']
                actions=[];received=[];syncs=[];expected={**REMOTE,'argv_sha256':C.sha(b'\0'.join(a.encode() for a in argv)+b'\0')}
                class PrologueOps:
                    def identity(self,actual):
                        need(actual==argv);return {'boot':BOOT,'owner':expected,'tools':TOOLS}
                    def send(self,frame):
                        actions.append('remote-frame')
                        if failure=='boot':frame['boot']='ffffffff-ffff-ffff-ffff-ffffffffffff'
                        if failure=='model':frame['argv'][4]='wrong'
                        def delivered(ack):
                            need(s.read()['observed']['ci_run_id']['value']==argv[-1] and s.read()['observed']['ci_owner']['value']==expected and syncs[-2:]==['file','directory'])
                            received.append(ack);actions.append('durable-file-before-ACK');return len(ack)
                        if failure=='durability':
                            original=s.write
                            def failed(d,*a,**kw):
                                if d['observed']['ci_owner']['value'] is not None:raise OSError('FAKE-fsync')
                                return original(d,*a,**kw)
                            s.write=failed
                        B.accept_frame(vars(C),s,pin,{'test2_boot':BOOT},C.encoded(frame),delivered)
                    def ack(self):
                        if failure=='timeout':raise TimeoutError('FAKE-timeout')
                        return b'GO WRONG\n' if failure=='ACK' else received[-1]
                    def close(self):actions.append('control-FDs-closed')
                    def execute(self,path,actual):
                        need(actions[-1]=='control-FDs-closed' and actual==argv and path==TOOLS['bun']['path']);actions.append('original-exec')
                original_sync=GLOBALS['os'].fsync
                def sync(fd):
                    syncs.append('directory' if stat.S_ISDIR(GLOBALS['os'].fstat(fd).st_mode) else 'file');return original_sync(fd)
                def start():
                    with patch.object(GLOBALS['os'],'fsync',side_effect=sync):P.start(argv,PrologueOps())
                if failure:
                    try:start()
                    except (ValueError,OSError,TimeoutError):pass
                    else:raise AssertionError('bad bridge executed')
                    need('original-exec' not in actions)
                else:
                    start()
                    need(actions==['remote-frame','durable-file-before-ACK','control-FDs-closed','original-exec'] and s.read()['observed']['remote_tmpdir']['value'] is None)
                return {'mode':failure or 'positive','events':actions,'actual_Source_or_host_calls':0}
        check('actual-prologue-to-actual-dev2-publisher-fsync-before-ACK-before-original-exec',lambda:prologue_flow())
        for failure in ('boot','model','durability','timeout','ACK'):
            check('actual-prologue-'+failure+'-no-original-exec',lambda failure=failure:prologue_flow(failure))
        def default_no_factory():
            for kind in ('launch','status','stop'):
                with patch.dict(GLOBALS,{'pinned_file':lambda *a,**kw:(_ for _ in ()).throw(AssertionError('default read host'))}):
                    d,code=C.command(kind,[]);need(code==0 and d['host_calls']==0)
        check('all-default-public-checks-never-load-host-bindings',default_no_factory)
        def remote_positive(op):
            obs={'remote_location':LOCATION,'remote_source':LOCATION+'/tree','remote_tmpdir':LOCATION+'/tmp','remote_boot':BOOT,'ci_owner':REMOTE,'ci_run_id':'20261226t010000z-slcodex1','remote_tools':TOOLS,'containers':[MATRIX+'-codex'],'container_ids':{MATRIX+'-codex':'b'*64}}
            calls=[];stopped=False
            def run(argv,cwd,seconds,env=None):
                nonlocal stopped
                calls.append(argv)
                if 'wait' in argv:
                    need(env=={'HOME':'/home/horde','PATH':'/usr/bin:/bin','TMPDIR':LOCATION+'/tmp'})
                    return 13,b'wait: grace phase=build pid=440 runner=alive deadline=2026-12-26T02:00:00.000Z minutes=90 grace-ends=2026-12-26T02:10:00.000Z\n'
                if argv[0]=='/FAKE/bun':return 20,b'stop: sent SIGTERM to runner 440; grace term:90\n'
                need(argv[0]=='/FAKE/docker' and '--host=unix:///var/run/docker.sock' in argv and 'inspect' not in argv)
                if 'ls' in argv:return 0,('b'*64+'|'+MATRIX+'-codex|'+('exited' if stopped else 'running')+'\n').encode()
                need(argv[-1]=='b'*64 and argv[-3:-1]==['--time','30']);stopped=True;return 0,('b'*64+'\n').encode()
            patched={'owner_state':lambda *a:'ended' if op=='ci-stop' and any(call[0]=='/FAKE/bun' and 'stop' in call for call in calls) else 'living','verified':lambda r:(obs,TOOLS),'run':run,'rawfile':lambda p,*a,**kw:BOOT.encode()+b'\n' if p.endswith('boot_id') else b'\0'.join([b'bun',b'scripts/ci-run.ts',obs['ci_run_id'].encode(),b''])}
            with patch.dict(RG,patched),patch.object(RG['socket'],'gethostname',return_value='gmahoney-test2'),patch.object(RG['os'],'getuid',return_value=1000),patch.object(RG['os'],'readlink',return_value=LOCATION+'/tree'),patch.object(RG['pwd'],'getpwuid',return_value=NS(pw_name='horde')):
                d=R.act({'operation':op,'boot':BOOT,'observed':obs,'name':MATRIX+'-codex'})
            need(d['result']=='done' and 'wait' in calls[0] and len(calls)==(2 if op=='ci-stop' else 4))
            return {'calls':calls,'actual_host_calls':0}
        for op in ('ci-stop','docker-stop'):
            check('actual-remote-'+op+'-wait13-before-exact-original-authority',lambda op=op:remote_positive(op))
        def real_group_guard():
            h=object.__new__(H.Host);h.c={'need':C.need};h.local_state=lambda identity:'living';signals=[]
            with patch.object(HG['os'],'getpgrp',return_value=999),patch.object(HG['os'],'getsid',return_value=999),patch.object(HG['os'],'killpg',side_effect=lambda *a:signals.append(a)):
                need(h.group_term(PROC) is True and signals==[(240,15)])
            signals=[]
            with patch.object(HG['os'],'getpgrp',return_value=240),patch.object(HG['os'],'getsid',return_value=240),patch.object(HG['os'],'killpg',side_effect=lambda *a:signals.append(a)):
                try:h.group_term(PROC)
                except ValueError:pass
                else:raise AssertionError('shared group signalled')
            need(signals==[])
        check('actual-dev2-group-signal-guard-refuses-caller-shared-session',real_group_guard)
        def host_start():
            # Actual Host method with every process/FD/identity interface stubbed.
            h=object.__new__(H.Host);h.c={'need':C.need};h.b={'tools':{'bash':{'path':'/FAKE/bash'}}};calls=[]
            def popen(argv,**kw):calls.append((argv,kw));return NS(pid=240)
            with patch.object(HG['os'],'pipe',return_value=(31,32)),patch.object(HG['os'],'close',side_effect=lambda fd:calls.append(('close',fd))),patch.object(HG['subprocess'],'Popen',side_effect=popen):
                child=h.start_blocked(['/FAKE/ORIGINAL','whole41+78+all15'])
            argv,kw=calls[0];need(kw['start_new_session'] is True and kw['pass_fds']==(31,) and argv[-2:]==['/FAKE/ORIGINAL','whole41+78+all15'] and child['gate']==32)
        check('actual-Host-spawn-owns-session-and-preserves-original-argv',host_start)
        def runtime_roundtrip(size=70000000,links=1,wait=13,unsafe=None):
            # File sizes/link counts are synthetic metadata; only tiny tokens
            # are read/hashed. No large allocation, host file, process or tool.
            with fixture(False) as(s,p):
                C.prepare(s,pin)
                need(public('native-launch',['launch','--launch-native'],p,Ops(),pinfile,pin)[0]==0)
                argv=['bun',LOCATION+'/kit/scripts/sched-lanes/collab1-remote.ts',LOCATION,C.COMMIT,'gpt-6.1-sol','scripts/ci-run.ts','20261226t010000z-slcodex1']
                commands=[];execs=[];signals=[];acks=[];dead=False;stopped=set()
                names=['cscb-ci-'+argv[-1]+'-440'+suffix for suffix in ('-s1','-s2','-s1-uid')]+[MATRIX+'-codex',MATRIX+'-codex-uid']
                ids={name:str(i+1)*64 for i,name in enumerate(names)}
                class Files:
                    O_RDONLY=0;O_DIRECTORY=65536;O_NOFOLLOW=131072;O_NONBLOCK=2048
                    def __init__(self):self.fds={};self.seq=80;self.bad=None;self.bytes_read=0
                    path=NS(realpath=lambda path:path)
                    def getuid(self):return 1000
                    def getcwd(self):return '/home/horde'
                    def getpid(self):return 440
                    def getpgrp(self):return 440
                    def getsid(self,pid):return 440
                    def readlink(self,path):need(path=='/proc/440/cwd');return LOCATION+'/tree'
                    def data(self,path):
                        if path.endswith('/boot_id'):return (BOOT+'\n').encode()
                        if path.endswith('/stat'):
                            if dead:raise FileNotFoundError()
                            return ('440 (bun) '+' '.join(['S','1','440','440']+['0']*15+['500'])+'\n').encode()
                        if path.endswith('/cmdline'):return b'\0'.join(a.encode() for a in argv)+b'\0'
                        if path in ('/FAKE/bun','/FAKE/docker'):return path.encode()
                        if path.endswith('/status.json'):return C.encoded({'runId':argv[-1],'pid':440,'phase':'shards'})
                        if path.endswith('/plan.json'):return C.encoded({'runId':MATRIX})
                        need('/tree/file' in path);return b'x'
                    def metadata(self,path,directory=False):
                        raw=b'' if directory else self.data(path)
                        tool=path in ('/FAKE/bun','/FAKE/docker')
                        st=NS(st_dev=1,st_ino=7,st_uid=1000,st_nlink=links if tool else 1,
                              st_mode=0o40755 if directory else 0o100755 if tool else 0o100644,
                              st_size=size if tool else len(raw),st_mtime_ns=1,st_ctime_ns=1)
                        if self.bad and tool:
                            key,value=self.bad;setattr(st,key,value)
                        if self.bad==('source-links',2) and '/tree/file' in path:st.st_nlink=2
                        return st
                    def open(self,name,flags,dir_fd=None):
                        need(flags & self.O_NOFOLLOW)
                        path=(self.fds[dir_fd][0].rstrip('/')+'/'+name) if dir_fd is not None else name
                        self.seq+=1;self.fds[self.seq]=[path,0,bool(flags & self.O_DIRECTORY)]
                        return self.seq
                    def close(self,fd):del self.fds[fd]
                    def stat(self,name,dir_fd=None,follow_symlinks=True):
                        need(not follow_symlinks)
                        path=self.fds[dir_fd][0].rstrip('/')+'/'+name
                        return self.metadata(path,directory=True) if name not in ('bun','docker','stat','cmdline','boot_id','status.json','plan.json') and not name.startswith('file') else self.metadata(path)
                    def fstat(self,fd):return self.metadata(self.fds[fd][0],self.fds[fd][2])
                    def read(self,fd,bound):
                        path,pos,_=self.fds[fd];raw=self.data(path)[pos:pos+bound]
                        self.fds[fd][1]+=len(raw);self.bytes_read+=len(raw);return raw
                files=Files();identities={'os':files,'socket':NS(gethostname=lambda:'gmahoney-test2'),'pwd':NS(getpwuid=lambda uid:NS(pw_name='horde'))}
                class Launch(P.OS):
                    def send(self,frame):B.accept_frame(vars(C),s,pin,{'test2_boot':BOOT},C.encoded(frame),lambda ack:acks.append(ack) or len(ack))
                    def ack(self):return acks[-1]
                    def close(self):pass
                    def execute(self,path,actual):need(actual==argv);execs.append(path)
                with patch.dict(PG,{**identities,'shutil':NS(which=lambda role:'/FAKE/'+role)}):P.start(argv,Launch())
                need(execs==['/FAKE/bun'] and not files.fds)
                inventory={'file'+str(i):{'bytes':1,'mode':'100644','sha256':C.sha(b'x')} for i in range(1655)}
                source_map=C.encoded({'commit':C.COMMIT,'tree':C.TREE,'files':inventory})
                def command(args,cwd,seconds,env=None):
                    nonlocal dead
                    commands.append(args)
                    if 'wait' in args:
                        if wait is None:raise ValueError('FAKE unknown CI state')
                        code=12 if dead else wait;state={0:'running',11:'refused',12:'gone',13:'grace'}[code]
                        return code,('wait: '+state+' phase=shards pid=440 runner='+('gone' if dead else 'alive')+' deadline=2026-12-26T02:00:00Z minutes=90 grace-ends=2026-12-26T02:10:00Z\n').encode()
                    if args[0]=='/FAKE/bun':
                        need(wait==13 and args[-3:]==['stop',argv[-1],'440']);dead=True
                        return 20,b'stop: sent SIGTERM to runner 440; grace term:90\n'
                    need(args[0]=='/FAKE/docker' and args[1]=='--host=unix:///var/run/docker.sock' and 'inspect' not in args)
                    if 'ls' in args:
                        name=args[args.index('--filter')+1][7:-1];need(name in ids)
                        return 0,(ids[name]+'|'+name+'|'+('exited' if ids[name] in stopped else 'running')+'\n').encode()
                    need(wait==13 and args[-4:-1]==['stop','--time','30'] and args[-1] in ids.values())
                    stopped.add(args[-1]);return 0,(args[-1]+'\n').encode()
                def transport(args,payload,seconds,outlimit,errlimit):
                    need(args[-2:]==['gmahoney-test2','python3 -I -S -B -'])
                    tree=ast.parse(payload);ns={'__name__':'FAKE_transmitted_helper'}
                    exec(compile(ast.Module(body=tree.body[:-1],type_ignores=[]),'<own-helper>','exec'),ns)
                    ns.update(identities,run=command)
                    output=io.StringIO()
                    with contextlib.redirect_stdout(output):exec(compile(ast.Module(body=tree.body[-1:],type_ignores=[]),'<own-request>','exec'),ns)
                    raw=output.getvalue().encode();need(len(raw)<=outlimit and not files.fds)
                    return {'failure':None,'code':0,'stdout':raw,'stderr':b''}
                def pinned(path,*a,**kw):
                    if str(path).endswith('source-inputs.json'):return source_map
                    need(str(path).endswith('capture.py'));return b'def bounded_run(*args): return _r53_f1_transport(*args)\n'
                h=object.__new__(H.Host);h.c={**GLOBALS,'pinned_file':pinned}
                h.b={'test2_boot':BOOT,'source_map_sha256':'b'*64,'tools':{'ssh':{'path':'/FAKE/ssh'}}}
                h.remote=(ROOT/'remote-read.py').read_bytes()
                h.check_host=lambda:None;h.local_state=lambda identity:'living'
                group_os=NS(getpgrp=lambda:999,getsid=lambda pid:999,killpg=lambda *a:signals.append(a))
                with patch.object(builtins,'_r53_f1_transport',transport,create=True),patch.dict(HG,{'os':group_os}):
                    # Producer must accept exactly the same installed tools.
                    C.capture(s,pin,h.produce(s.read()))
                    if unsafe:files.bad=unsafe
                    before=p.read_bytes();code,status=public('native-status',['status','--read-only'],p,h,pinfile,pin)
                    need(code==0 and p.read_bytes()==before)
                    if unsafe:
                        need(status['remote']=={'owner':'unknown','ci_wait':None,'result':'uncertain'})
                        code,result=public('native-stop',['stop','--stop-recorded-only'],p,h,pinfile,pin)
                    else:
                        need(status['remote']['ci_wait']==wait)
                        code,result=public('native-stop',['stop','--stop-recorded-only'],p,h,pinfile,pin)
                    terminating=[a for a in commands if 'stop' in a]
                    need(code==78 and not result.get('whole_stopped',False))
                    if unsafe or wait!=13:need(not terminating and not signals)
                    else:
                        need(len(terminating)==6 and len(stopped)==5 and signals==[(240,15)])
                        need(terminating[0][0]=='/FAKE/bun')
                        need(all(a[1]=='--host=unix:///var/run/docker.sock' and a[-1] in ids.values() for a in terminating[1:]))
                need(files.bytes_read<1000000 and not files.fds)
                return {'synthetic_tool_bytes':size,'synthetic_tool_nlink':links,'CI_wait':wait,'unsafe':unsafe,'actual_bytes_read':files.bytes_read,'real_host_calls':0,'terminating_commands':terminating,'group_signals':signals}
        check('F1-connected-70000000-byte-runtime-launch-producer-status-all-stop',runtime_roundtrip)
        check('F1-connected-hardlinked-runtime-launch-producer-status-all-stop',lambda:runtime_roundtrip(size=100,links=2))
        check('F1-connected-128MiB-boundary-hardlinked-runtime',lambda:runtime_roundtrip(size=134217728,links=2))
        for wait in (0,11,None):
            check('F1-connected-large-hardlinked-wait-'+str(wait)+'-zero-termination',lambda wait=wait:runtime_roundtrip(links=2,wait=wait))
        for label,unsafe in [('over128MiB',('st_size',134217729)),('unsafe-owner',('st_uid',123)),('unsafe-mode',('st_mode',0o100777)),('nonexecutable',('st_mode',0o100644)),('symlink',('st_mode',0o120777)),('zero-links',('st_nlink',0)),('Source-hardlink',('source-links',2))]:
            check('F1-connected-runtime-'+label+'-refused-before-termination',lambda unsafe=unsafe:runtime_roundtrip(links=2,unsafe=unsafe))
        for script in ('native-launch','native-status','native-stop'):
            entry,_=own(script)
            for args in ([],['check']):
                with patch.object(HG['subprocess'],'Popen',side_effect=AssertionError('default process')),contextlib.redirect_stdout(io.StringIO()):need(entry.main(args)==0)
            for args in (['stop'],['launch','--launch-native','/FAKE/not-opened','BAD']):
                with contextlib.redirect_stdout(io.StringIO()):need(entry.main(args)==78)
            DONE.append(script+'-default-check-and-invalid-argv-no-host')
    for p in ROOT.glob('*.py'):ast.parse(p.read_bytes(),filename=str(p))
    receipt={'kind':'OWN_CONNECTED_FAKES_NOT_ADMISSION','passed':len(DONE),'controls':DONE,'details':DETAILS,'bindings':{p.name:C.sha(p.read_bytes()) for p in ROOT.iterdir() if p.is_file()},'actual_host_Source_network_calls':0,'public_native_launch':'CONNECTED_FAKE_AFTER_FACTUAL_ADMISSION_CONTRACTS_NOT_ACTUAL_ADMISSION'}
    (OUT/'results.json').write_text(json.dumps(receipt,indent=2)+'\n')
    print(json.dumps({'passed':len(DONE),'receipt':str(OUT/'results.json'),'native_launch':'CONNECTED_FAKE_ONLY'}))


if __name__=='__main__':main()
