"""Owned native wrapper: original guard reuse, durable event ACK, finite observation."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import time

ROOT=Path(__file__).absolute().parent


def load(name):
    path=ROOT/(name+'.py');scope={'__file__':str(path),'__name__':'bridge_'+name}
    exec(compile(path.read_bytes(),str(path),'exec'),scope)
    return scope


def gate(binding,pin,binding_path):
    """Old envelope declarations/verification unchanged; new factual pins and
    current approved window live here, never patched into the old packet."""
    c=load('recovery');need=c['need']
    need(c['sha'](c['pinned_file'](binding_path,pin))==pin,'binding-changed')
    raw=c['pinned_file'](c['OLD']/'run-native.py',binding['native_wrapper_sha256'])
    original={'__file__':str(c['OLD']/'run-native.py'),'__name__':'immutable_native_guard'}
    exec(compile(raw,original['__file__'],'exec'),original)  # stdlib declarations, no product import
    authority=original['pinned_json'](Path(binding['authority']['path']),binding['authority']['sha256'])
    native=original['pinned_json'](Path(binding['native']['path']),binding['native']['sha256'])
    for key,value in original['EXPECTED'].items():need(type(authority.get(key)) is type(value) and authority[key]==value,'bootstrap-fact')
    need(native.get('accepted') is True and native.get('commit')==c['COMMIT'] and native.get('tree')==c['TREE'],'native-facts-unaccepted')
    need(native.get('source')==str(c['SOURCE']) and native.get('output')==str(original['OUTPUT']),'native-paths')
    evidence=native.get('external_evidence',{})
    for key in original['EXTERNAL_EVIDENCE']:need(type(evidence.get(key)) is str and bool(evidence[key].strip()),'missing-external-evidence')
    now=datetime.datetime.now(datetime.timezone.utc)
    need(datetime.datetime(2026,12,25,17,30,tzinfo=datetime.timezone.utc)<=now<datetime.datetime(2026,12,26,20,tzinfo=datetime.timezone.utc),'outside-current-grant')
    # Exact original input verifier: same Source/map/ownership/tool resolution.
    bun=original['verify_inputs'](native)
    need(original['pinned_json'](Path(binding['native']['path']),binding['native']['sha256'])==native and original['pinned_json'](Path(binding['authority']['path']),binding['authority']['sha256'])==authority,'facts-raced')
    now=datetime.datetime.now(datetime.timezone.utc)
    need(now<datetime.datetime(2026,12,26,20,tzinfo=datetime.timezone.utc),'grant-ended-during-input-verification')
    need(not Path(native['output']).exists() and not Path(native['output']).is_symlink(),'output-collision-no-retry')
    return bun,native


def accept_frame(c,store,pin,binding,line,send=None):
    frame=c['decode'](line)
    c['need'](type(frame) is dict and set(frame)=={'type','root','argv','boot','owner','tools'} and frame['type']=='remote-exec-ready','event-shape')
    argv=frame['argv'];root=frame['root']
    c['need'](type(argv) is list and len(argv)==7 and argv[0]=='bun' and argv[1]==root+'/kit/scripts/sched-lanes/collab1-remote.ts' and argv[2]==root and argv[3]==c['COMMIT'] and argv[4]=='gpt-6.1-sol' and argv[5]=='scripts/ci-run.ts','original-native-argv')
    c['need'](frame['boot']==binding['test2_boot'] and frame['owner']['boot']==frame['boot'],'remote-boot-mismatch')
    c['need'](frame['owner']['argv_sha256']==hashlib.sha256(b'\0'.join(a.encode() for a in argv)+b'\0').hexdigest(),'original-exec-argv-hash')
    observations={}
    def put(key,value,producer):observations[key]={'value':value,'producer':producer,'phase':'staging'}
    put('remote_location',root,'original-launch-argv');put('remote_source',root+'/tree','original-exec-prologue')
    # TMPDIR is left null until its actual directory is independently observed.
    put('remote_boot',frame['boot'],'test2-boot');put('ci_run_id',argv[6],'original-launch-argv')
    put('ci_owner',frame['owner'],'original-exec-prologue');put('remote_tools',frame['tools'],'test2-runtime')
    ack=('GO '+hashlib.sha256(line).hexdigest()+'\n').encode()
    with store.exclusive():
        d=c['bind'](store,pin)
        c['need'](not d['stop_requested'] and d['local'] is not None,'stop-before-ACK')
        for key,field in observations.items():c['put'](d,key,field['value'],field['producer'],field['phase'])
        c['commit'](store,d)  # file + directory fsync before irreversible GO
        if send is not None:c['need'](send(ack)==len(ack),'ack-uncertain')
    return ack


def owner(binding_path,pin):
    c=load('recovery');binding=c['decode'](c['pinned_file'](binding_path,pin))
    host=load('host')['Host'](binding,pin,binding_path);host.check_host()
    store=c['Store']()
    try:
        record=c['bind'](store,pin)
        c['need'](record['local'] is not None and record['local']['pgid']==os.getpgrp() and record['local']['sid']==os.getsid(0) and not record['stop_requested'],'not-owned-session')
        bun,native=gate(binding,pin,binding_path)
        # Parent already durably admitted its Bash session before GO. Refuse a
        # collision immediately before Source API load; no resubmit/resume.
        c['need'](not Path(native['output']).exists() and not Path(native['output']).is_symlink(),'output-collision')
        event_read,event_write=os.pipe();ack_read,ack_write=os.pipe()
        # Move child endpoints to fixed FDs without changing this caller's FDs.
        prelude='import os,sys; a,b=int(sys.argv[1]),int(sys.argv[2]); x,y=os.dup(a),os.dup(b); os.dup2(x,3); os.dup2(y,4); os.set_inheritable(3,True); os.set_inheritable(4,True); [os.close(z) for z in set((a,b,x,y)) if z not in (3,4)]; os.execv(sys.argv[3],sys.argv[3:])'
        argv=[binding['tools']['python']['path'],'-I','-B','-c',prelude,str(event_write),str(ack_read),bun,'--no-env-file','--config=/dev/null',str(ROOT/'native-api.ts'),str(binding_path),pin]
        child=subprocess.Popen(argv,cwd=c['SOURCE'],stdin=subprocess.DEVNULL,pass_fds=(event_write,ack_read))
        os.close(event_write);os.close(ack_read)
        buffer=b'';last=0.0;uncertain=False
        try:
            while child.poll() is None:
                if select.select([event_read],[],[],1)[0]:
                    chunk=os.read(event_read,8193)
                    if chunk:
                        buffer+=chunk;c['need'](len(buffer)<=8192,'event-bound')
                        if b'\n' in buffer:
                            c['need'](buffer.count(b'\n')==1 and buffer.endswith(b'\n'),'event-frame')
                            accept_frame(c,store,pin,binding,buffer,lambda ack:os.write(ack_write,ack));buffer=b''
                now=time.monotonic()
                if now-last>=15:
                    record=c['bind'](store,pin)
                    if record['stop_requested']:last=now;continue
                    if record['observed']['ci_owner']['value'] is not None:
                        try:
                            facts=host.produce(record)
                            if facts:c['capture'](store,pin,facts)
                        except Exception:
                            # Never erase a prior identity or manufacture a
                            # stopped/lease result from an unavailable read.
                            uncertain=True
                    last=now
            with store.exclusive():
                record=c['bind'](store,pin)
                if not record['stop_requested']:
                    record['phase']='uncertain' if uncertain or buffer else 'collector-ended';c['commit'](store,record)
            return child.returncode
        finally:os.close(event_read);os.close(ack_write)
    finally:store.close()


if __name__=='__main__':
    try:raise SystemExit(owner(Path(sys.argv[1]),sys.argv[2]))
    except Exception:
        sys.stderr.write('NATIVE OWNER UNCERTAIN/REFUSED; retain record, no retry, remote closure unknown.\n')
        raise SystemExit(78)
