"""Own connected fakes only. Never run SSH, Docker, scheduler or Source.

The MI command controls render the checked-in argv templates through render-argv.py for this file's own
physical folder and require exact full-argv equality; the ROOT_BOUND_NEGATIVES show each wrong command fails it."""
import ast
import builtins
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import stat
import sys
import tempfile
from types import SimpleNamespace as NS
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent
RECEIPTS = ROOT.parent / 'r53-cw-receipts' / 'observer-v3-root-bound'
PHASES = (('check', ['check']), ('observe', ['observe', '--mi-observe-once', 'gmahoney-test2']))
ROOT_BOUND_NEGATIVES = ('wrong-full-path', 'same-basename-elsewhere', 'unrendered-argv', 'partially-rendered-argv',
                        'wrong-flag', 'missing-flag', 'extra-argument', 'missing-argument', 'reordered-arguments')


def own(name):
    s=importlib.util.spec_from_file_location('fake_'+name,ROOT/(name+'.py'))
    m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m


MI=own('mi-qualify'); REMOTE=own('remote-observe'); CAPTURE=own('capture'); RENDER=own('render-argv')
PASSED=[]
ROOT_BOUND=[]
DETAILS=[]
RENDERED={}


def check(name, fn, passed=PASSED):
    detail=fn();passed.append(name)
    if type(detail) is dict:
        DETAILS.append({'control':name,**detail})


def need(value):
    assert value


def captured(stdout=b'',code=0,stderr=b'',failure=None):
    return dict(stdout=stdout,code=code,stderr=stderr,failure=failure)


class FakeOS:
    O_RDONLY=0;O_DIRECTORY=1;O_NOFOLLOW=2
    def __init__(self,scenario='valid'):
        self.scenario=scenario;self.fds={};self.next=10;self.opened=[]
    @property
    def environ(self):
        # Fabricated unverified context could name test3; never read its values.
        raise AssertionError('No environment/config lookup, even to establish Docker locality')
    def meta(self,path):
        mode=stat.S_IFDIR|0o2775
        if self.scenario=='link' and path.endswith('/.scratch'):mode=stat.S_IFLNK|0o777
        if self.scenario=='collision' and path.endswith('/.scratch'):mode=stat.S_IFREG|0o600
        return NS(st_mode=mode,st_uid=1000,st_gid=1000,st_dev=1,st_ino=len(path)+1)
    def open(self,name,flags,dir_fd=None):
        need(flags & self.O_NOFOLLOW)
        path=name if dir_fd is None else self.fds[dir_fd].rstrip('/')+'/'+name
        need(path=='/' or path=='/proc/sys/kernel/random/boot_id' or any(p==path or p.startswith(path+'/') for p in REMOTE.PATHS))
        self.opened.append(path);self.next+=1;self.fds[self.next]=path;return self.next
    def stat(self,name,dir_fd,follow_symlinks):
        need(follow_symlinks is False)
        path=self.fds[dir_fd].rstrip('/')+'/'+name
        if self.scenario=='unknown' and path.endswith('/projects'):raise PermissionError()
        if self.scenario in ('missing_ancestor','missing_projects') and path.endswith('/projects'):raise FileNotFoundError()
        if path in REMOTE.PATHS and self.scenario!='existing':raise FileNotFoundError()
        return self.meta(path)
    def fstat(self,fd):
        s=self.meta(self.fds[fd])
        if self.scenario=='race' and self.fds[fd].endswith('/projects'):s.st_ino+=1
        return s
    def close(self,fd):del self.fds[fd]
    def read(self,fd,count):
        need(self.fds[fd]=='/proc/sys/kernel/random/boot_id' and count==65)
        return b'bad\n' if self.scenario=='boot' else b'11111111-2222-3333-4444-555555555555\n'
    def getuid(self):return 1000
    def getgid(self):return 1000
    def getgroups(self):return [1000]
    def sysconf(self,name):return {'SC_PAGE_SIZE':4096,'SC_PHYS_PAGES':1024,'SC_AVPHYS_PAGES':512}[name]
    def fstatvfs(self,fd):
        need(self.fds[fd]==('/home/horde' if self.scenario in ('missing_ancestor','missing_projects') else '/home/horde/projects'));return NS(f_bavail=1024,f_frsize=4096)
    def uname(self):return NS(sysname='Linux',machine='x86_64')
    def cpu_count(self):return 2
    def sched_getaffinity(self,pid):need(pid==0);return {0,1}


def fake_body(body,scenario='valid',tool_case=None,configure=None):
    """Execute the actual transmitted declarations AND actual remote main block."""
    fakeos=FakeOS(scenario);calls=[]
    if configure:
        configure(fakeos)
    allowed={'json':json,'os':fakeos,'pwd':NS(getpwuid=lambda uid:NS(pw_name='horde')),
             're':__import__('re'),'socket':NS(gethostname=lambda:'wrong-host' if scenario=='host' else 'gmahoney-test2'),
             'stat':stat,'sys':sys,'selectors':__import__('selectors'),'subprocess':NS(Popen=lambda *a,**k:(_ for _ in ()).throw(AssertionError('unstubbed process'))),
             'time':__import__('time')}
    def importing(name,*a,**kw):
        need(name in allowed);return allowed[name]
    code=ast.parse(body); entry=code.body[-1];need(isinstance(entry,ast.If))
    ns={'__name__':'FAKE_BODY','__builtins__':{**vars(builtins),'__import__':importing}}
    exec(compile(ast.Module(code.body[:-1],type_ignores=[]),'<FAKE-remote-body>','exec'),ns)
    def tool(argv,stdin,seconds,outmax,errmax):
        need(argv in [a for _,a in REMOTE.TOOLS] and not stdin and (seconds,outmax,errmax)==(6,131072,1024))
        need(argv[0] not in ('docker','ssh'));calls.append(argv)
        if tool_case:
            return tool_case(argv)
        return captured(b'20 1 bun\n21 1 unrelated\n' if argv[0]=='ps' else b'20 FLOCK WRITE /private/not-emitted/admission.lock\n21 POSIX READ /private/unknown.lock\n')
    ns['bounded_run']=tool;ns['__name__']='__main__'
    output=io.StringIO();status=0
    try:
        with contextlib.redirect_stdout(output):exec(compile(ast.Module([entry],type_ignores=[]),'<FAKE-remote-main>','exec'),ns)
    except SystemExit as exc:status=exc.code
    need(not fakeos.fds)
    return captured(output.getvalue().encode(),status),calls,fakeos.opened


def exact_mi(argv,args):
    return argv==['python3','-I','-B',str(ROOT/'mi-qualify.py'),*args]


def wrong_commands(raw,argv):
    """Per negative, commands that differ from the correctly rendered argv in exactly that way."""
    template=json.loads(raw)
    return {'wrong-full-path':[RENDER.render(raw,ROOT.parent/'FAKE-wrong-root')],
            'same-basename-elsewhere':[RENDER.render(raw,ROOT.parent/'FAKE-elsewhere'/ROOT.name)],
            'unrendered-argv':[template],
            'partially-rendered-argv':[[a.replace('PACKET_ROOT',str(ROOT)) for a in template],
                                       [a.replace(RENDER.PLACEHOLDER,ROOT.name) for a in template]],
            'wrong-flag':[[argv[0],'-E',*argv[2:]],[*argv[:2],'-S',*argv[3:]]],
            'missing-flag':[[argv[0],*argv[2:]],[*argv[:2],*argv[3:]]],
            'extra-argument':[[*argv,'retry'],[*argv[:5],*argv[4:]]],
            'missing-argument':[argv[:-1],argv[:4]],
            'reordered-arguments':[[argv[0],argv[2],argv[1],*argv[3:]],[*argv[:3],argv[4],argv[3],*argv[5:]]]}


def flow(scenario='valid',tool_case=None,transport=None,configure=None):
    calls=[]
    def fake_ssh(argv,body,seconds,outmax,errmax):
        need(argv==MI.SSH and (seconds,outmax,errmax)==(65,49152,4096))
        need(body==(ROOT/'capture.py').read_bytes()+b'\n'+(ROOT/'remote-observe.py').read_bytes())
        calls.append(argv)
        return transport if transport is not None else fake_body(body,scenario,tool_case,configure)[0]
    doc=MI.observe({'capture.py':(ROOT/'capture.py').read_bytes(),'remote-observe.py':(ROOT/'remote-observe.py').read_bytes()},fake_ssh)
    need(len(calls)==1 and doc['native_admission'] is None)
    return doc


def main():
    RECEIPTS.mkdir(mode=0o700,parents=True,exist_ok=True)
    check('connected-positive-actual-SSH-argv-and-remote-body',lambda:need(flow()['state']=='OBSERVED_DATA_ONLY'))
    positive=flow();text=json.dumps(positive)
    def missing_tree():
        d=flow('missing_projects')
        need(d['state']=='OBSERVED_DATA_ONLY' and len(d['paths'])==4 and len(d['inventories'])==2)
        need(all(f['state']=='missing_ancestor' and f['at']=='/home/horde/projects' and f['absent_suffix']==f['path'].split('/')[3:] and len(f['parents'])==2 for f in d['paths']))
        need(d['resources']['disk_anchor']['path']=='/home/horde')
        need(d['resources']['disk_anchor']['meaning']=='EXISTING_ANCHOR_ADVISORY_NOT_FUTURE_SOURCE_FILESYSTEM')
        return {'observation':d,'writes':0,'inventories_collected':2}
    check('R53-actual-body-and-wrapper-missing-pre-prep-continues-with-anchor',missing_tree)
    def missing_then_failure():
        d=flow('missing_projects',tool_case=lambda argv:captured(code=1))
        need(d['state']=='REFUSED' and len(d['partial']['paths'])==4 and d['partial']['resources']['disk_anchor']['path']=='/home/horde')
        return {'receiver':d,'writes':0}
    check('R53-absence-retained-on-later-utility-refusal',missing_then_failure)

    check('no-private-lock-path-or-unknown-comm-output',lambda:need('/private' not in text and 'unrelated' not in text and 'unknown.lock' not in text))
    check('Docker-held-no-client-call-even-positive',lambda:need(positive['docker']=={'state':'HELD_LOCALITY_UNKNOWN','calls':0}))
    check('Docker-host-context-locality-cannot-be-inferred',lambda:need('HELD_LOCALITY_UNKNOWN' in text and positive['native_admission'] is None))
    check('unverified-Docker-context-test3-no-client-or-env-access',lambda:need(flow('docker-context-test3')['docker']=={'state':'HELD_LOCALITY_UNKNOWN','calls':0}))
    check('SSH-warning-refusal-safe-class-all-bytes-withheld',lambda:need(flow(transport=captured(code=255,stderr=b'FAKE_SECRET_NEVER_EMIT\nHost key verification failed.\n'))['reason']=='host_key_refused'))
    for case,reason in [('host','identity_refused'),('boot','identity_refused'),('existing','path_existing_target_collision'),('link','path_link'),('collision','path_collision'),('unknown','path_unknown'),('race','path_unknown')]:
        def test(case=case,reason=reason):
            d=flow(case);need(d['state']=='REFUSED' and d['partial']['errors']==[reason])
        check('remote-'+case,test)
    check('managed-2775-remains-factual',lambda:need(positive['paths'][0]['parents'][-1]['mode']=='2775'))
    body=(ROOT/'capture.py').read_bytes()+b'\n'+(ROOT/'remote-observe.py').read_bytes()
    def partial(configure,reason,paths,host=True):
        c,calls,_=fake_body(body,configure=configure)
        need(c['code']==78 and not c['stderr'] and not calls)
        need(c['stdout'].count(b'\n')==1)
        d=MI.validated(c['stdout'])
        need(d['state']=='REFUSED' and d['errors']==[reason] and d['native_admission'] is None)
        need((d['host'] is not None)==host and len(d['paths'])==paths and d['resources'] is None and d['inventories']=={})
        need(d['host']==(positive['host'] if host else None) and d['paths']==positive['paths'][:paths])
        need(d['docker']=={'state':'HELD_LOCALITY_UNKNOWN','calls':0} and 'FAKE_SECRET' not in json.dumps(d))
        wrapped=flow(configure=configure)
        need(wrapped['partial']==d and wrapped['state']=='REFUSED')
        return {'remote_exit':c['code'],'remote_stdout_bytes':len(c['stdout']),
                'utility_calls':calls,'observation':d,'receiver':wrapped}
    # Every case executes the transmitted resource producer and main, with no
    # real OS interfaces or utilities. The MI receiver must retain the frame.
    for label,value in [('unknown',None),('boolean',True),('negative',-1),('overflow',2**64),('text','FAKE_SECRET'),('container',[])]:
        check('C1-actual-main-cpu-'+label,lambda value=value:partial(lambda o:setattr(o,'cpu_count',lambda:value),'resources_unknown',4))
    for key,value,label in [('SC_PAGE_SIZE',None,'page-unknown'),('SC_PHYS_PAGES',-1,'total-negative'),('SC_AVPHYS_PAGES',-1,'available-negative'),('SC_PAGE_SIZE',2**63,'product-overflow')]:
        def configure(o,key=key,value=value):
            original=o.sysconf
            o.sysconf=lambda name:value if name==key else original(name)
        check('C1-actual-main-'+label,lambda configure=configure:partial(configure,'resources_unknown',4))
    def negative_factors(o):
        o.sysconf=lambda name:-1
        o.fstatvfs=lambda fd:NS(f_bavail=-1,f_frsize=-1)
    check('C1-actual-main-invalid-factors-cannot-cancel',lambda:partial(negative_factors,'resources_unknown',4))
    for label,method,value in [('affinity-unknown','sched_getaffinity',None),('os-control','uname',NS(sysname='Linux\x00FAKE_SECRET',machine='x86_64')),('arch-unknown','uname',NS(sysname='Linux',machine=None)),('disk-negative','fstatvfs',NS(f_bavail=-1,f_frsize=4096)),('disk-factor-boolean','fstatvfs',NS(f_bavail=True,f_frsize=4096)),('disk-product-overflow','fstatvfs',NS(f_bavail=2**63,f_frsize=4096))]:
        check('C1-actual-main-'+label,lambda method=method,value=value:partial(lambda o:setattr(o,method,lambda *a:value),'resources_unknown',4))
    def resource_error(o):
        def fail():raise OSError('FAKE_SECRET')
        o.cpu_count=fail
    check('C1-actual-main-resource-error-withheld',lambda:partial(resource_error,'resources_unknown',4))
    for label,method,value in [('uid-boolean','getuid',True),('gid-unknown','getgid',None),('groups-bound','getgroups',[1000]*65),('group-negative','getgroups',[-1])]:
        check('C1-host-shape-'+label,lambda method=method,value=value:partial(lambda o:setattr(o,method,lambda:value),'identity_refused',0,False))
    def bad_path(o):
        original=o.meta
        def meta(path):
            value=original(path)
            if path.endswith('/context'):value.st_uid=True
            return value
        o.meta=meta
    check('C1-path-shape-keeps-host',lambda:partial(bad_path,'path_unknown',0))
    def later_path(o):
        original=o.stat
        def lookup(name,**kwargs):
            if name==REMOTE.PATHS[-1].rsplit('/',1)[-1]:raise TypeError('FAKE_SECRET')
            return original(name,**kwargs)
        o.stat=lookup
    check('C1-path-shape-keeps-earlier-three-paths',lambda:partial(later_path,'path_unknown',3))
    def process(raw):
        return lambda argv:captured(raw if argv[0]=='ps' else b'')
    def unknown_names():
        raw=b'10 1 (sd-pam)\n11 1 kworker/u8:0\n12 1 ordinary name\n13 1 bun extra\n14 1 bun \n15 1 BUN\n20 1 bun\n'
        c,calls,_=fake_body(body,tool_case=process(raw));need(c['code']==0 and len(calls)==2)
        d=MI.validated(c['stdout']);need(d['inventories']['process_candidates']['rows']==[[20,1,'bun']])
        need(d['inventories']['process_candidates']['other_rows_withheld']==6)
        need(all(name not in c['stdout'] for name in (b'(sd-pam)',b'kworker/u8:0',b'ordinary name',b'bun extra',b'BUN')))
        need(flow(tool_case=process(raw))==d)
        return {'remote_exit':c['code'],'utility_calls':calls,'observation':d}
    check('S1-actual-main-unknown-safe-names-before-bun',unknown_names)
    def exact_names():
        raw=b'1 0 '+b'x'*64+b'\n'+b''.join(('\t'+str(20+i)+'\t1\t'+name+'\n').encode() for i,name in enumerate(REMOTE.PROCESSES))
        c,calls,_=fake_body(body,tool_case=process(raw));need(c['code']==0 and len(calls)==2)
        d=MI.validated(c['stdout']);inventory=d['inventories']['process_candidates']
        need(inventory['rows']==[[20+i,1,name] for i,name in enumerate(REMOTE.PROCESSES)] and inventory['other_rows_withheld']==1)
        return {'remote_exit':c['code'],'utility_calls':calls,'process_inventory':inventory}
    check('S1-actual-main-all-exact-names-and-64-character-unknown',exact_names)
    for label,raw in [('bad-pid',b'x 1 bun\n'),('bad-ppid',b'1 x bun\n'),('pid-bound',b'11111111111 1 bun\n'),('negative-pid',b'-1 1 bun\n'),('control',b'1 0 bad\x1bname\n'),('tab-name',b'1 0 bad\tname\n'),('empty-name',b'1 0 \n'),('name-bound',b'1 0 '+b'x'*65+b'\n'),('banner',b'PID PPID COMMAND\n'),('unknown-then-banner',b'1 0 (sd-pam)\nBANNER\n')]:
        def malformed(raw=raw):
            c,calls,_=fake_body(body,tool_case=process(raw))
            d=MI.validated(c['stdout'])
            need(c['code']==78 and len(calls)==1 and d['errors']==['inventory_parse_refused'])
            need(len(d['paths'])==4 and d['resources'] is not None and d['inventories']=={})
            return {'remote_exit':c['code'],'utility_calls':calls,'observation':d,
                    'fake_inventory_sha256':hashlib.sha256(raw).hexdigest()}
        check('S1-actual-main-refuse-'+label,malformed)
    for name,response in [('refusal',captured(code=1)),('timeout',captured(failure='observation_timeout')),('oversize',captured(failure='observation_oversize')),('unsafe-stderr',captured(stderr=b'FAKE_SECRET_NEVER_EMIT')),('banner',captured(b'BANNER\n'))]:
        def test(response=response):
            d=flow(tool_case=lambda a:response);need(d['state']=='REFUSED' and 'FAKE_SECRET' not in json.dumps(d))
        check('utility-'+name,test)
    for name,response,reason in [('hostkey',captured(code=255,stderr=b'Host key verification failed.\n'),'host_key_refused'),('unsafe',captured(code=255,stderr=b'FAKE_SECRET_NEVER_EMIT'),'unknown_stderr_withheld'),('timeout',captured(failure='observation_timeout'),'observation_timeout'),('oversize',captured(failure='observation_oversize'),'observation_oversize'),('banner',captured(b'hello\n'+json.dumps(positive).encode()+b'\n'),'remote_shape_refused')]:
        def test(response=response,reason=reason):
            d=flow(transport=response);need(d['state']=='REFUSED' and d['reason']==reason and 'FAKE_SECRET' not in json.dumps(d))
        check('transport-'+name+'-one-call-no-retry',test)
    for raw in (b'1 0 bun\n'*65,b'bad\n',b'1 0 bun\x00\n',b'1 0 bun\n'*20000):
        check('process-shape-or-bound-'+str(len(raw)),lambda raw=raw:need(flow(tool_case=lambda a:captured(raw))['state']=='REFUSED'))
    check('empty-inventory-not-admission',lambda:need(flow(tool_case=lambda a:captured())['native_admission'] is None))
    for label,mutate in [('false-leaf',lambda d:d['paths'][0].update(at='/home')),('missing-parents',lambda d:d['paths'][0].update(parents=[])),('new-field',lambda d:d.update(secret='FAKE_SECRET_NEVER_EMIT')),('native-pass',lambda d:d.update(native_admission=True)),('wrong-host',lambda d:d['host'].update(hostname='gmahoney-test3'))]:
        def test(mutate=mutate):
            d=copy.deepcopy(positive);mutate(d)
            r=flow(transport=captured(json.dumps(d).encode()+b'\n'))
            need(r['state']=='REFUSED' and r['reason']=='remote_shape_refused' and 'FAKE_SECRET' not in json.dumps(r))
        check('remote-semantic-'+label,test)
    for hop in (MI.SSH,MI.JUMP):
        for option in ('BatchMode=yes','StrictHostKeyChecking=yes','UpdateHostKeys=no','ForwardAgent=no','ConnectionAttempts=1','ConnectTimeout=10','ControlMaster=no','ControlPath=none'):
            check('strict-hop-'+str(len(hop))+'-'+option,lambda hop=hop,option=option:need(option in hop))
    check('fixed-test2-route-and-no-endpoint-overrides',lambda:need(MI.SSH[-2:] == ['gmahoney-test2','python3 -I -S -B -'] and '-p' in MI.SSH and '22' in MI.SSH and MI.JUMP[-1]=='ad-test-bastion'))
    for phase,args in PHASES:
        def rendered(name='mi-'+phase+'.argv.json',args=args):
            argv=RENDER.render((ROOT/name).read_bytes(),ROOT);need(exact_mi(argv,args))
            RENDERED[name]={'root':str(ROOT),'argv':argv,'argv_sha256':RENDER.argv_sha256(argv)}
        check('exact-MI-'+phase+'-command-file',rendered)
    for label in ROOT_BOUND_NEGATIVES:
        def refused(label=label):
            for phase,args in PHASES:
                name='mi-'+phase+'.argv.json';argv=RENDERED[name]['argv']
                for wrong in wrong_commands((ROOT/name).read_bytes(),argv)[label]:
                    need(wrong!=argv and not exact_mi(wrong,args))
                    if label in ('wrong-full-path','same-basename-elsewhere'):
                        # Only the root differs, so the refusal comes from the full path, never a suffix.
                        need(wrong[:3]==argv[:3] and wrong[4:]==argv[4:] and wrong[3].endswith('/mi-qualify.py'))
                    if label=='same-basename-elsewhere':
                        need(wrong[3].endswith('/'+ROOT.name+'/mi-qualify.py'))
        check(label,refused,ROOT_BOUND)
    for args in (['observe'],['observe','--mi-observe-once','gmahoney-test3'],['observe','--mi-observe-once','gmahoney-test2','retry']):
        def test(args=args):
            with patch.object(MI,'checked_bytes',side_effect=AssertionError('input must precede files')),contextlib.redirect_stdout(io.StringIO()):need(MI.main(args)==64)
        check('input-refusal-'+str(len(args)),test)
    with patch.object(MI,'observe',side_effect=AssertionError('check contacted host')),contextlib.redirect_stdout(io.StringIO()):
        check('default-local-static-only',lambda:need(MI.main([])==0))
        check('explicit-check-local-static-only',lambda:need(MI.main(['check'])==0))
    with tempfile.TemporaryDirectory(prefix='FAKE-r52-',dir=RECEIPTS) as tmp:
        p=Path(tmp)
        for f in (*MI.FILES,'manifest.json','SHA256SUMS'):(p/f).write_bytes((ROOT/f).read_bytes())
        with patch.object(MI,'ROOT',p),contextlib.redirect_stdout(io.StringIO()):
            check('unaltered-copy-static-check',lambda:need(MI.main(['check'])==0))
        (p/'remote-observe.py').write_bytes(b'FAKE MODIFIED')
        with patch.object(MI,'ROOT',p),contextlib.redirect_stdout(io.StringIO()):
            check('tamper-before-transport-refused',lambda:need(MI.main(['observe','--mi-observe-once','gmahoney-test2'])==78))
        (p/'remote-observe.py').write_bytes((ROOT/'remote-observe.py').read_bytes())
        (p/'FAKE-extra').write_text('inert')
        with patch.object(MI,'ROOT',p),contextlib.redirect_stdout(io.StringIO()):
            check('extra-population-static-refused',lambda:need(MI.main(['check'])==78))
    # Real capture code, but only tiny inert Python fakes; no tools/host probes.
    for name,code,stdin,seconds,outmax,errmax,expected in [
        ('valid','import sys;sys.stdout.buffer.write(sys.stdin.buffer.read())',b'FAKE',1,32,32,None),
        ('oversize','import sys;sys.stdout.write("X"*100)',b'',1,16,32,'observation_oversize'),
        ('stderr-bound','import sys;sys.stderr.write("X"*100)',b'',1,32,16,'observation_oversize'),
        ('blocked-stdin','import time;time.sleep(1)',b'X'*100000,.03,32,32,'observation_timeout')]:
        def test(code=code,stdin=stdin,seconds=seconds,outmax=outmax,errmax=errmax,expected=expected):
            c=CAPTURE.bounded_run([sys.executable,'-I','-S','-B','-c',code],stdin,seconds,outmax,errmax);need(c['failure']==expected)
        check('capture-own-inert-'+name,test)
    check('capture-unavailable',lambda:need(CAPTURE.bounded_run(['/FAKE-NOT-A-UTILITY'],b'',1,32,32)['failure']=='utility_unavailable'))
    def io_error():
        class IOFailSelector:
            def register(self,*a):pass
            def get_map(self):return {'FAKE':1}
            def select(self,*a):raise OSError('FAKE_SECRET_NEVER_EMIT')
            def close(self):pass
        with patch.object(CAPTURE.selectors,'DefaultSelector',IOFailSelector):
            c=CAPTURE.bounded_run([sys.executable,'-I','-S','-B','-c','print("FAKE")'],b'',1,32,32)
        need(c['failure']=='observation_io_refused')
    check('capture-io-error-safe-refusal',io_error)
    # The rendered argv is runtime data kept here; the packet's pins bind only the unrendered templates.
    receipt={'effect':'FAKE_ONLY_NOT_ADMISSION','packet':ROOT.name,'origin':MI.ORIGIN,
             'passed':len(PASSED)+len(ROOT_BOUND),'controls':PASSED,'root_bound_controls':ROOT_BOUND,
             'detailed_controls':DETAILS,'rendered_argv':RENDERED,
             'bindings':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in ROOT.iterdir() if p.is_file()},'actual_host_or_Source_calls':0}
    (RECEIPTS/'fake-results.json').write_text(json.dumps(receipt,indent=2)+'\n')
    print(json.dumps({'passed':receipt['passed'],'receipt':str(RECEIPTS/'fake-results.json'),'actual_host_or_Source_calls':0}))


if __name__=='__main__':main()
