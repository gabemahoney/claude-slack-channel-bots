"""Actual bindings, activated only by explicit public effect/read flags.

No source/host/process/SSH/Docker operation at import. Native launch uses the
approved exact exported-API bridge after factual guards; no fallback or retry.
"""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import socket
import subprocess

# Loaded by recovery.py into a scope containing no Source modules.
def core():
    scope={'__file__':str(Path(__file__).parent/'recovery.py'),'__name__':'recovery_core'}
    exec(compile((Path(__file__).parent/'recovery.py').read_bytes(),scope['__file__'],'exec'),scope)
    return scope


class Host:
    def __init__(self,binding,pin,binding_path=None,authority=None,*,purpose):
        self.c=core();self.b=binding;self.pin=pin;self.binding_path=binding_path
        n=self.c['need']
        # The recovery entry passed the sealed gate already; re-gate here so a
        # Host can never be constructed from an unestablished authority. The
        # caller's verb is forwarded (no launch-only default) so a sealed
        # recovery_after_window_end choice reaches status/stop unchanged.
        A=self.c['authority']();n(authority is not None,'authority-unestablished:host')
        self.auth=A['gate'](authority,__import__('datetime').datetime.now(__import__('datetime').timezone.utc),purpose=purpose)
        # No admission back-reference: the sealed admission pins this binding's sha in every operator vector.
        n(set(binding)=={'version','accepted','role','dev2','test2_boot','commit','tree','native_wrapper_sha256','source_map_sha256','tools','authority','native'},'binding-shape')
        n(binding['version']==2 and binding['accepted'] is True and binding['role']=='dev2','binding-not-accepted')
        n(binding['commit']==self.c['COMMIT'] and binding['tree']==self.c['TREE'],'wrong-M')
        n(set(binding['dev2'])=={'hostname','account','uid','boot'} and binding['dev2']['account']=='horde' and binding['dev2']['uid']==1000,'dev2-account')
        n(type(binding['dev2']['hostname']) is str and re.fullmatch(r'[a-z0-9.-]{1,128}',binding['dev2']['hostname']) and 'test' not in binding['dev2']['hostname'],'dev2-host')
        for fact in (binding['authority'],binding['native']):
            n(type(fact) is dict and set(fact)=={'path','sha256'} and type(fact['path']) is str and Path(fact['path']).is_absolute() and type(fact['sha256']) is str and re.fullmatch(self.c['HEX'],fact['sha256']),'fact-pin')
        for boot in (binding['dev2']['boot'],binding['test2_boot']):n(type(boot) is str and re.fullmatch(r'[0-9a-f-]{36}',boot),'boot-pin')
        n(set(binding['tools'])=={'python','ssh','bash'},'tool-bindings')
        for item in binding['tools'].values():
            n(set(item)=={'path','sha256'} and Path(item['path']).is_absolute(),'tool-shape')
        self.remote=(Path(__file__).parent/'remote-read.py').read_bytes()
    def check_host(self):
        b=self.b['dev2'];n=self.c['need']
        n(socket.gethostname()==b['hostname'] and os.getuid()==b['uid'] and pwd.getpwuid(os.getuid()).pw_name==b['account'],'wrong-dev2')
        n(self.boot()==b['boot'],'stale-dev2-boot')
        self.c['pinned_file'](self.c['OLD']/'run-native.py',self.b['native_wrapper_sha256'])
        for item in self.b['tools'].values():self.c['pinned_file'](item['path'],item['sha256'],bound=134217728,tool=True)
    def boot(self):
        fd=os.open('/proc/sys/kernel/random/boot_id',os.O_RDONLY|os.O_NOFOLLOW)
        try:raw=os.read(fd,65)
        finally:os.close(fd)
        self.c['need'](re.fullmatch(rb'[0-9a-f-]{36}\n',raw),'boot-shape')
        return raw.decode().strip()
    def local_state(self,identity):
        if identity['boot']!=self.boot():return 'stale'
        try:
            now=self.proc(identity['pid'])
        except (FileNotFoundError,ProcessLookupError):return 'ended'
        return 'living' if now==identity else 'stale'
    def proc(self,pid):
        self.c['need'](type(pid) is int and pid>1,'pid')
        fd=os.open('/proc/'+str(pid),os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        def read(name,limit):
            leaf=os.open(name,os.O_RDONLY|os.O_NOFOLLOW,dir_fd=fd)
            try:return os.read(leaf,limit)
            finally:os.close(leaf)
        try:
            before=read('stat',4096);cmd=read('cmdline',32768);after=read('stat',4096)
        finally:os.close(fd)
        self.c['need'](b') ' in before and b') ' in after and cmd.endswith(b'\0') and len(cmd)<32768,'proc-shape')
        tail=before.rsplit(b') ',1)[1].split()
        later=after.rsplit(b') ',1)[1].split()
        self.c['need'](len(tail)>19 and len(later)>19 and [tail[i] for i in (2,3,19)]==[later[i] for i in (2,3,19)],'proc-race')
        if later[0] in (b'Z',b'X'):raise ProcessLookupError()
        return {'pid':pid,'pgid':int(tail[2]),'sid':int(tail[3]),'start':int(tail[19]),'boot':self.boot(),'argv_sha256':hashlib.sha256(cmd).hexdigest()}
    def remote_call(self,d,operation,name=None):
        obs={k:v['value'] for k,v in d['observed'].items()}
        self.c['need'](obs['remote_location'] is not None and obs['remote_boot']==self.b['test2_boot'],'remote-inputs-unknown')
        source_map=self.c['decode'](self.c['pinned_file'](self.c['OLD']/'source-inputs.json',self.b['source_map_sha256'],bound=1048576),bound=1048576)
        self.c['need'](source_map.get('commit')==self.c['COMMIT'] and source_map.get('tree')==self.c['TREE'] and len(source_map.get('files',{}))==1655,'source-map-identity')
        request={'operation':operation,'boot':self.b['test2_boot'],'observed':obs,'name':name,'source_inputs':source_map['files'] if operation!='producer' else {}}
        # Preserve the existing admitted alias/bastion route; no new config,
        # key, environment, endpoint discovery or retry. All output is bounded
        # by the existing own capture primitive, loaded from this new packet.
        # The shared policy travels as a bytes literal; remote-read loads it
        # into its own scope (no Source helper, no remote file).
        policy_raw=(Path(__file__).parent/'trusted_admin_policy.py').read_bytes()
        payload=b'POLICY_SOURCE='+repr(policy_raw).encode()+b'\n'+self.remote+b'\nmain('+repr(request).encode()+b')\n'
        argv=[self.b['tools']['ssh']['path'],'-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no','-o','ForwardAgent=no','-o','ConnectionAttempts=1','-o','ConnectTimeout=10',self.c['REMOTE_HOST'],'python3 -I -S -B -']
        # Capture has its own hard output/time bounds; no Source imports.
        scope={'__name__':'own_capture'}
        capture_raw=self.c['pinned_file'](self.c['BASE']/'M-test2-current-a53d8130-v2'/'capture.py','f86a976c8c1c3dd1407366df517761070ed44c4899ae7f394b8b9dd156eb6f61')
        exec(compile(capture_raw,'<own-capture>','exec'),scope)
        result=scope['bounded_run'](argv,payload,135,16384,1024)
        self.c['need'](result['failure'] is None and result['code']==0 and not result['stderr'],'remote-error-withheld-no-retry')
        doc=self.c['decode'](result['stdout'])
        if operation=='producer':
            self.c['need'](type(doc) is dict and set(doc)<=set(self.c['FIELDS']),'producer-projection')
            return doc
        self.c['need'](type(doc) is dict and set(doc)=={'owner','ci_wait','result'} and doc['owner'] in ('unknown','living','ended','stale','present-exec-unconfirmed') and doc['ci_wait'] in (None,0,10,11,12,13) and doc['result'] in ('unknown','done','running','stopped','absent','uncertain'),'remote-projection')
        return doc
    def observe(self,d):
        obs=d['observed']
        if obs['remote_location']['value'] is None or obs['ci_owner']['value'] is None:
            return {'owner':'unknown','ci_wait':None,'result':'unknown'}
        return self.remote_call(d,'status')
    def ci_stop(self,d):return self.remote_call(d,'ci-stop')['result']=='done'
    def container_state(self,d,name):return self.remote_call(d,'container-state',name)['result']
    def docker_stop(self,d,name):return self.remote_call(d,'docker-stop',name)['result']=='done'
    def group_term(self,identity):
        # Recheck immediately; never signal a reused group or the caller's own.
        self.c['need'](self.local_state(identity)=='living' and identity['pid']==identity['pgid']==identity['sid'] and identity['pgid']!=os.getpgrp() and identity['sid']!=os.getsid(0),'group-not-owned')
        # No KILL fallback: TERM can leave unknown descendants. Status and the
        # return value never claim closure, and a new stop never replays TERM.
        os.killpg(identity['pgid'],15)
        return True
    def start_blocked(self,argv):
        """Owned Bash session; no native command before the durable GO boundary."""
        self.c['need'](type(argv) is list and all(type(a) is str and '\0' not in a for a in argv),'native-argv')
        readfd,writefd=os.pipe()
        script='IFS= read -r -u "$1" permit || exit 78; shift; test "$permit" = GO || exit 78; "$@"; result=$?; exit "$result"'
        try:
            child=subprocess.Popen([self.b['tools']['bash']['path'],'--noprofile','--norc','-c',script,'recovery-owned',str(readfd),*argv],stdin=subprocess.DEVNULL,pass_fds=(readfd,),start_new_session=True)
        except BaseException:
            os.close(writefd);raise
        finally:os.close(readfd)
        return {'child':child,'gate':writefd}
    def child_identity(self,handle):return self.proc(handle['child'].pid)
    def protected_ids(self):return {os.getpid(),os.getppid(),os.getpgrp(),os.getsid(0)}
    def release(self,handle):
        self.c['need'](os.write(handle['gate'],b'GO\n')==3,'gate-write-uncertain')
    def close_gate(self,handle):os.close(handle['gate'])
    def native_argv(self):
        scope={'__file__':str(Path(__file__).parent/'bridge.py'),'__name__':'native_bridge'}
        exec(compile((Path(__file__).parent/'bridge.py').read_bytes(),scope['__file__'],'exec'),scope)
        scope['gate'](self.b,self.pin,Path(self.binding_path),self.auth)
        return [self.b['tools']['python']['path'],'-I','-B',scope['__file__'],self.binding_path,self.pin]
    def produce(self,d):return self.remote_call(d,'producer')
