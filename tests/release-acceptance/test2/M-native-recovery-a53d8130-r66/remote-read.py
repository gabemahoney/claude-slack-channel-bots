"""Test2-only stdin helper. No execution until main(request); no Source import.

Only full committed bytes authorize the original ci-verdict CLI. Docker uses
an explicit per-invocation local Unix socket, never an implicit context.
"""
import hashlib
import json
import os
import pwd
import re
import socket
import stat
import subprocess

TOOL_LIMIT = 134217728
POLICY = None


def need(ok):
    if not ok: raise ValueError('remote-refused')


def policy():
    # POLICY_SOURCE is the dev2 kit's trusted_admin_policy.py bytes literal,
    # prepended to this helper by host.remote_call.
    global POLICY
    if POLICY is None:
        POLICY={'__name__':'trusted_admin_policy','__file__':'<trusted_admin_policy>'}
        exec(compile(POLICY_SOURCE,POLICY['__file__'],'exec'),POLICY)
    return POLICY


def directory(path):
    need(type(path) is str and path.startswith('/') and '..' not in path.split('/'))
    P=policy()
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        held=os.fstat(fd);seen20=bool(held.st_mode & 0o020);P['held_parent'](fd,held)
        for component in path.strip('/').split('/'):
            before=os.stat(component,dir_fd=fd,follow_symlinks=False)
            need(stat.S_ISDIR(before.st_mode) and not before.st_mode & 0o002)
            nxt=os.open(component,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            after=os.fstat(nxt)
            if (before.st_dev,before.st_ino)!=(after.st_dev,after.st_ino):
                os.close(nxt);raise ValueError('ancestor-race')
            os.close(fd);fd=nxt
            seen20|=bool(after.st_mode & 0o020);P['held_parent'](fd,after)
        P['finish'](seen20)
        return fd
    except BaseException:os.close(fd);raise


def rawfile(path,limit,proc=False,executable=None,tool=False):
    parent,name=path.rsplit('/',1);fd=directory(parent)
    try:
        leaf=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
        try:
            before=os.fstat(leaf)
            need(stat.S_ISREG(before.st_mode))
            if not proc:need(before.st_uid in (0,os.getuid()) and (before.st_nlink>=1 if tool else before.st_nlink==1) and not before.st_mode & 0o022 and before.st_size<=limit)
            if executable is not None:need(bool(before.st_mode & 0o111)==executable)
            chunks=[];size=0
            while size<=limit:
                chunk=os.read(leaf,min(8192,limit+1-size))
                if not chunk:break
                chunks.append(chunk);size+=len(chunk)
            after=os.fstat(leaf)
            named=os.stat(name,dir_fd=fd,follow_symlinks=False)
            need(size<=limit and (before.st_dev,before.st_ino)==(after.st_dev,after.st_ino)==(named.st_dev,named.st_ino))
            if not proc:need((before.st_size,before.st_mtime_ns,before.st_ctime_ns)==(after.st_size,after.st_mtime_ns,after.st_ctime_ns))
            return b''.join(chunks)
        finally:os.close(leaf)
    finally:os.close(fd)


def run(argv,cwd,seconds,env=None):
    # Only known single-line projections or ci-verdict's documented line may
    # escape this process. Full stdout/stderr are bounded before collection.
    import selectors
    import time
    child=subprocess.Popen(argv,cwd=cwd,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env)
    selector=selectors.DefaultSelector();output=bytearray();err=bytearray()
    for stream,sink in ((child.stdout,output),(child.stderr,err)):
        os.set_blocking(stream.fileno(),False);selector.register(stream,selectors.EVENT_READ,sink)
    deadline=time.monotonic()+seconds
    try:
        while selector.get_map():
            need(time.monotonic()<deadline)
            for key,_ in selector.select(min(.2,max(0,deadline-time.monotonic()))):
                chunk=os.read(key.fileobj.fileno(),4096)
                if not chunk:selector.unregister(key.fileobj)
                else:key.data.extend(chunk);need(len(output)<=4096 and len(err)<=1024)
        code=child.wait(timeout=max(.01,deadline-time.monotonic()))
        need(not err)
        return code,bytes(output)
    finally:
        selector.close();child.stdout.close();child.stderr.close()
        # These are ONLY the helper's own CLI children, never the native owner.
        # A collection failure is uncertainty, never retry or stopped proof.
        if child.poll() is None:
            child.kill();child.wait()


def owner_state(p,boot):
    need(p['boot']==boot)
    path='/proc/'+str(p['pid'])
    try:
        before=rawfile(path+'/stat',4096,True)
        cmd=rawfile(path+'/cmdline',32768,True)
        after=rawfile(path+'/stat',4096,True)
    except FileNotFoundError:return 'ended'
    a=before.rsplit(b') ',1)[1].split();b=after.rsplit(b') ',1)[1].split()
    if len(a)<20 or len(b)<20 or [a[i] for i in (2,3,19)]!=[b[i] for i in (2,3,19)]:return 'stale'
    if b[0] in (b'Z',b'X'):return 'ended'
    if (int(b[2]),int(b[3]),int(b[19]))!=(p['pgid'],p['sid'],p['start']):return 'stale'
    # Same recorded process (pgid/sid/start/boot) whose argv is not yet the
    # expected Bun argv: presence only, never a native-owner proof.
    return 'living' if hashlib.sha256(cmd).hexdigest()==p['argv_sha256'] else 'present-exec-unconfirmed'


def verified(request):
    obs=request['observed'];root=obs['remote_source']
    need(type(root) is str and root==obs['remote_location']+'/tree' and obs['remote_tmpdir']==obs['remote_location']+'/tmp')
    fd=directory(root);st=os.fstat(fd);os.close(fd);need(st.st_uid==os.getuid())
    inventory=request['source_inputs'];need(type(inventory) is dict and len(inventory)==1655)
    for relative,item in inventory.items():
        need(type(relative) is str and re.fullmatch(r'[A-Za-z0-9_./@+-]+',relative) and not relative.startswith('/') and '..' not in relative.split('/') and '.git' not in relative.split('/'))
        data=rawfile(root+'/'+relative,item['bytes'],executable=item['mode']=='100755')
        need(len(data)==item['bytes'] and hashlib.sha256(data).hexdigest()==item['sha256'])
    tools=obs['remote_tools'];need(type(tools) is dict and set(tools)=={'bun','docker'})
    for item in tools.values():need(hashlib.sha256(rawfile(item['path'],TOOL_LIMIT,executable=True,tool=True)).hexdigest()==item['sha256'])
    return obs,tools


def wait(obs,tools):
    need(re.fullmatch(r'[0-9]{8}t[0-9]{6}z-slcodex1',obs['ci_run_id']))
    argv=[tools['bun']['path'],'--no-env-file','--config=/dev/null',obs['remote_source']+'/scripts/ci-verdict.ts','wait',obs['ci_run_id'],str(obs['ci_owner']['pid'])]
    # Original TMPDIR is a Source-required per-child argument. This affects
    # only this reader child; the native process environment is untouched.
    childenv={'HOME':'/home/horde','PATH':'/usr/bin:/bin','TMPDIR':obs['remote_tmpdir']}
    code,line=run(argv,obs['remote_source'],100,childenv)
    need(code in (0,10,11,12,13) and re.fullmatch(rb'wait: (running|verdict|refused|gone|grace) phase=[a-z]+ pid=[0-9]+ runner=(alive|gone) deadline=[0-9TZ:.+-]+ minutes=[0-9]+ grace-ends=[0-9TZ:.+-]+\n',line))
    expected={0:b'running',10:b'verdict',11:b'refused',12:b'gone',13:b'grace'}[code]
    need(line.startswith(b'wait: '+expected+b' ') and (' pid='+str(obs['ci_owner']['pid'])+' ').encode() in line)
    if code==13:need(b' runner=alive ' in line)
    return code,childenv


def container(obs,tools,name):
    ids={**(obs.get('ci_container_ids') or {}),**(obs['container_ids'] or {})}
    need(name in ((obs.get('ci_containers') or [])+(obs['containers'] or [])) and name in ids)
    ident=ids[name];need(re.fullmatch(r'[a-f0-9]{64}',ident))
    argv=[tools['docker']['path'],'--host=unix:///var/run/docker.sock','container','ls','--all','--no-trunc','--filter','name=^/'+name+'$','--format','{{.ID}}|{{.Names}}|{{.State}}']
    code,line=run(argv,obs['remote_source'],15);need(code==0)
    if not line:return 'absent'
    parts=line.decode('ascii').strip().split('|')
    need(len(parts)==3 and parts[0]==ident and parts[1]==name and parts[2] in ('running','exited','created','dead','paused','restarting','removing'))
    return 'running' if parts[2]=='running' else 'stopped' if parts[2] in ('exited','dead','created') else 'uncertain'


def act(request):
    need(socket.gethostname()=='gmahoney-test2' and os.getuid()==1000 and pwd.getpwuid(os.getuid()).pw_name=='horde')
    boot=rawfile('/proc/sys/kernel/random/boot_id',65,True).decode().strip();need(boot==request['boot'])
    obs=request['observed'];need(obs['remote_boot']==boot)
    state=owner_state(obs['ci_owner'],boot)
    result={'owner':state,'ci_wait':None,'result':'unknown'}
    if state in ('unknown','stale','present-exec-unconfirmed'):return result
    if state=='living':
        need(os.readlink('/proc/'+str(obs['ci_owner']['pid'])+'/cwd')==obs['remote_source'])
        commandline=rawfile('/proc/'+str(obs['ci_owner']['pid'])+'/cmdline',32768,True).split(b'\0')
        need(b'scripts/ci-run.ts' in commandline and obs['ci_run_id'].encode() in commandline)
    if obs['remote_tmpdir'] is None:return result
    obs,tools=verified(request)
    code,childenv=wait(obs,tools);result['ci_wait']=code
    op=request['operation']
    if op=='status':return result
    # Every remote terminating entry rechecks wait, even when dev2 already
    # saw 13. Unknown/refused/running never authorizes ANY terminating effect.
    need(code in (10,12,13))
    if op=='ci-stop':
        need(code==13 and owner_state(obs['ci_owner'],boot)=='living')
        argv=[tools['bun']['path'],'--no-env-file','--config=/dev/null',obs['remote_source']+'/scripts/ci-verdict.ts','stop',obs['ci_run_id'],str(obs['ci_owner']['pid'])]
        stopped,line=run(argv,obs['remote_source'],40,childenv)
        need(stopped in (0,20,21) and re.fullmatch(rb'stop: [A-Za-z0-9 ,:;-]+\n',line))
        result['owner']=owner_state(obs['ci_owner'],boot)
        result['result']='done' if result['owner']=='ended' else 'uncertain'
        return result
    name=request['name'];state=container(obs,tools,name)
    if op=='container-state':result['result']=state;return result
    need(op=='docker-stop')
    if state=='running':
        # Address the immutable full ID for the recorded exact name. A name
        # reuse after the check cannot redirect the stop to another container.
        ident={**(obs.get('ci_container_ids') or {}),**(obs['container_ids'] or {})}[name]
        code,line=run([tools['docker']['path'],'--host=unix:///var/run/docker.sock','container','stop','--time','30',ident],obs['remote_source'],40)
        need(code==0 and line.strip()==ident.encode())
    need(container(obs,tools,name) in ('stopped','absent'))
    result['result']='done';return result


def producer(request):
    need(socket.gethostname()=='gmahoney-test2' and os.getuid()==1000 and pwd.getpwuid(1000).pw_name=='horde')
    obs=request['observed'];boot=rawfile('/proc/sys/kernel/random/boot_id',65,True).decode().strip()
    need(boot==request['boot']==obs['remote_boot'])
    need(owner_state(obs['ci_owner'],boot) in ('living','ended'))
    root=obs['remote_location'];need(obs['remote_source']==root+'/tree')
    facts={}
    if obs['remote_tmpdir'] is None:
        try:
            fd=directory(root+'/tmp');info=os.fstat(fd);os.close(fd)
            need(info.st_uid==1000)
            facts['remote_tmpdir']={'value':root+'/tmp','producer':'original-exec-prologue','phase':'staging'}
        except FileNotFoundError:return facts
    tool=obs['remote_tools']['docker']
    need(hashlib.sha256(rawfile(tool['path'],TOOL_LIMIT,executable=True,tool=True)).hexdigest()==tool['sha256'])
    def observe_names(names,key):
        ids=dict(obs[key] or {})
        for name in names:
            code,line=run([tool['path'],'--host=unix:///var/run/docker.sock','container','ls','--all','--no-trunc','--filter','name=^/'+name+'$','--format','{{.ID}}|{{.Names}}|{{.State}}'],root+'/tree',15)
            need(code==0)
            if not line:continue
            parts=line.decode('ascii').strip().split('|')
            need(len(parts)==3 and re.fullmatch(r'[a-f0-9]{64}',parts[0]) and parts[1]==name and parts[2] in ('running','exited','created','dead','paused','restarting','removing'))
            need(name not in ids or ids[name]==parts[0]);ids[name]=parts[0]
        if ids and ids!=obs[key]:facts[key]={'value':ids,'producer':'test2-exact-container-list','phase':'ci' if key=='ci_container_ids' else 'heavy'}
    # Original ci-run.ts:11998-12000,17016 supplies these exact native names.
    # Bind the original status RUN_ID/PID first; ownership still requires an
    # actually observed full ID. No global Docker/label inventory is used.
    try:status=json.loads(rawfile(root+'/tmp/cscb-ci-'+obs['ci_run_id']+'/status.json',65536))
    except FileNotFoundError:status=None
    if status is not None:
        need(status.get('runId')==obs['ci_run_id'] and type(status.get('pid')) is int and status['pid']==obs['ci_owner']['pid'] and status.get('phase') in ('build','shards','merge','refused'))
        prefix='cscb-ci-'+obs['ci_run_id']+'-'+str(obs['ci_owner']['pid'])
        names=[prefix+'-s1',prefix+'-s2',prefix+'-s1-uid']
        if obs['ci_containers'] is None:facts['ci_containers']={'value':names,'producer':'original-ci-name-contract','phase':'ci'}
        else:need(obs['ci_containers']==names)
        observe_names(names,'ci_container_ids')
    try:plan=json.loads(rawfile(root+'/tmp/heavy/plan.json',65536))
    except FileNotFoundError:return facts
    matrix=plan.get('runId');need(type(matrix) is str and re.fullmatch(r'real-[0-9]{10,16}-'+str(obs['ci_owner']['pid']),matrix))
    if obs['matrix_id'] is None:
        facts['matrix_id']={'value':matrix,'producer':'matrix-plan.json','phase':'heavy'}
        facts['containers']={'value':[matrix+'-codex',matrix+'-codex-uid'],'producer':'matrix-plan.json','phase':'heavy'}
    else:need(obs['matrix_id']==matrix)
    observe_names([matrix+'-codex',matrix+'-codex-uid'],'container_ids')

    return facts


def main(request):
    try:result=producer(request) if request['operation']=='producer' else act(request)
    except Exception:result={'owner':'unknown','ci_wait':None,'result':'uncertain'}
    print(json.dumps(result,sort_keys=True,separators=(',',':')))
