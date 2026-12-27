"""One-record operator recovery primitives (R64, identity schema v2).

No I/O at import; no Source imports. Directory walks use the shared
trusted-admin-configured-v1 policy; operational entries pass the sealed
authority gate before any host metadata, Source or OS action.
"""
import datetime
import ast
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

ROOT = Path(__file__).absolute().parent
BASE = ROOT.parent
RECORD = ROOT / 'identity.json'
OLD = BASE / 'M-native-a53d8130-v2'
SOURCE = Path('/home/horde/projects/claude-slack-channel-bots-project/claude-slack-channel-bots-main')
COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
REMOTE_HOST = 'gmahoney-test2'
RUN = r'[0-9]{8}t[0-9]{6}z-slcodex1'
HEX = r'[a-f0-9]{64}'
UNKNOWN = {'value': None, 'producer': 'original-native', 'phase': 'not-yet-observable'}
FIELDS = ('remote_location', 'remote_source', 'remote_tmpdir', 'remote_boot',
          'ci_run_id', 'ci_owner', 'ci_containers', 'ci_container_ids', 'matrix_id', 'containers', 'container_ids', 'remote_tools',
          'remote_interpreter', 'context_qualification')
VERSION = 2
POLICY_NAME = 'trusted-admin-configured-v1'
MEMBERS = frozenset(('recovery.py', 'native-launch.py', 'native-status.py', 'native-stop.py', 'host.py',
    'remote-read.py', 'binding.template.json', 'HANDOFF.md', 'SOURCE-GAP.md', 'check-fakes.py', 'bridge.py',
    'exec-prologue.py', 'native-api.ts', 'check-adapter.ts', 'trusted_admin_policy.py', 'authority.py',
    'assemble.py', 'prologue.assembled.py', 'sealed-authority.generated.ts'))
FRAME2_KEYS = frozenset(('type', 'schema', 'outcome', 'wrapper_code', 'stop', 'calls_made', 'cleanup',
                         'interval', 'pins', 'client_identity'))
POLICY_SCOPE = None
AUTHORITY_SCOPE = None


def load_member(name):
    path = ROOT / name
    scope = {'__file__': str(path), '__name__': 'r64_' + name.replace('-', '_').replace('.', '_')}
    exec(compile(path.read_bytes(), str(path), 'exec'), scope)
    return scope


def policy():
    global POLICY_SCOPE
    if POLICY_SCOPE is None:
        POLICY_SCOPE = load_member('trusted_admin_policy.py')
    return POLICY_SCOPE


def authority():
    global AUTHORITY_SCOPE
    if AUTHORITY_SCOPE is None:
        AUTHORITY_SCOPE = load_member('authority.py')
    return AUTHORITY_SCOPE


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)+'\n').encode()


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def unique(pairs):
    doc = {}
    for key, value in pairs:
        need(key not in doc, 'duplicate-field')
        doc[key] = value
    return doc


def decode(raw, bound=65536):
    need(len(raw) <= bound, 'record-bound')
    return json.loads(raw, object_pairs_hook=unique)


def physical_dir(path, private=False):
    """Open each component, comparing identities, never following a symlink.

    Every held component (root included) passes the shared policy's
    parent_safe; configured membership is established before the first 0020
    component and rechecked once after the walk.
    """
    path = Path(path)
    need(path.is_absolute() and '..' not in path.parts, 'absolute-physical-path')
    P = policy()
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        held = os.fstat(fd)
        seen20 = bool(held.st_mode & 0o020)
        P['held_parent'](fd, held)
        for name in path.parts[1:]:
            before = os.stat(name, dir_fd=fd, follow_symlinks=False)
            need(stat.S_ISDIR(before.st_mode) and not before.st_mode & 0o002, 'unsafe-ancestor')
            nxt = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            after = os.fstat(nxt)
            if (before.st_dev, before.st_ino) != (after.st_dev, after.st_ino):
                os.close(nxt)
                raise ValueError('ancestor-race')
            os.close(fd); fd = nxt
            seen20 |= bool(after.st_mode & 0o020)
            P['held_parent'](fd, after)
        P['finish'](seen20)
        st = os.fstat(fd)
        if private:
            need(st.st_uid == os.getuid() and stat.S_IMODE(st.st_mode) in (0o700,0o2700), 'private-directory-required')
        return fd
    except BaseException:
        os.close(fd)
        raise


def read_at(fd, name, private=True, bound=65536, tool=False):
    leaf = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    try:
        st = os.fstat(leaf)
        need(stat.S_ISREG(st.st_mode) and (st.st_nlink >= 1 if tool else st.st_nlink == 1) and st.st_uid in ((os.getuid(),) if private else (0, os.getuid())), 'unsafe-file')
        need(not st.st_mode & (0o077 if private else 0o022), 'unsafe-file-mode')
        need(st.st_size <= bound, 'file-bound')
        raw = b''
        while len(raw) <= bound:
            chunk = os.read(leaf, min(8192, bound+1-len(raw)))
            if not chunk: break
            raw += chunk
        after = os.fstat(leaf)
        named = os.stat(name, dir_fd=fd, follow_symlinks=False)
        signature = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_mode, s.st_uid, s.st_nlink)
        need(len(raw) <= bound and signature(st) == signature(after) == signature(named), 'file-race')
        return raw
    finally:
        os.close(leaf)


def pinned_file(path, pin, bound=65536, tool=False):
    need(isinstance(pin, str) and re.fullmatch(HEX, pin), 'missing-pin')
    p = Path(path); fd = physical_dir(p.parent)
    try: raw = read_at(fd, p.name, private=False, bound=bound, tool=tool)
    finally: os.close(fd)
    need(sha(raw) == pin, 'pin-changed')
    return raw


class Store:
    """Directory lock serializes producer and stop; status never takes it."""
    def __init__(self, path=RECORD):
        self.path = Path(path)
        self.fd = physical_dir(self.path.parent, private=True)
    def close(self): os.close(self.fd)
    @contextlib.contextmanager
    def exclusive(self):
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        try: yield
        finally: fcntl.flock(self.fd, fcntl.LOCK_UN)
    def read(self):
        envelope = decode(read_at(self.fd, self.path.name))
        need(set(envelope) == {'body', 'sha256'} and sha(encoded(envelope['body'])) == envelope['sha256'], 'record-corruption')
        validate(envelope['body'])
        return envelope['body']
    def write(self, body, create=False):
        validate(body)
        if not create:
            old = self.read()
            need(body['sequence'] == old['sequence']+1 and body['binding'] == old['binding'], 'stale-update')
            need(body['local'] == old['local'] or old['local'] is None, 'local-identity-immutable')
            for key in FIELDS:
                before=old['observed'][key];after=body['observed'][key]
                if key in ('container_ids','ci_container_ids') and before['value'] is not None:
                    need(after['producer']==before['producer'] and after['phase']==before['phase'] and all(after['value'].get(k)==v for k,v in before['value'].items()),'container-identity-immutable')
                else:
                    need(before['value'] is None or before==after, 'producer-identity-immutable')
            need(not old['stop_requested'] or body['stop_requested'], 'stop-request-immutable')
            need(all(body['effects'].get(k) == v or (v == 'intent' and body['effects'].get(k) in ('done', 'uncertain')) for k,v in old['effects'].items()), 'effect-journal-rollback')
        temporary = '.'+self.path.name+'.atomic'
        leaf = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.fd)
        try:
            raw = encoded({'body':body, 'sha256':sha(encoded(body))})
            with os.fdopen(leaf, 'wb') as stream:
                stream.write(raw); stream.flush(); os.fsync(stream.fileno())
            if create:
                # Atomic no-replace publication. The temporary hard link is
                # removed before directory fsync; readers require nlink == 1.
                os.link(temporary, self.path.name, src_dir_fd=self.fd, dst_dir_fd=self.fd, follow_symlinks=False)
                os.unlink(temporary, dir_fd=self.fd)
            else:
                os.rename(temporary, self.path.name, src_dir_fd=self.fd, dst_dir_fd=self.fd)
            os.fsync(self.fd)
        except BaseException:
            # Preserve a failed atomic temporary; a new attempt must refuse it.
            raise


def process_shape(p):
    need(type(p) is dict and set(p) == {'pid','pgid','sid','start','boot','argv_sha256'}, 'process-shape')
    need(all(type(p[k]) is int and p[k] > 1 for k in ('pid','pgid','sid','start')), 'process-numbers')
    need(type(p['boot']) is str and re.fullmatch(r'[0-9a-f-]{36}',p['boot']) and re.fullmatch(HEX,p['argv_sha256']), 'process-identity')


def validate(d):
    need(type(d) is dict and 'version' in d and d['version']==VERSION, 'record-version')
    need(set(d) == {'version','policy','binding','sequence','phase','local','observed','stop_requested','effects'}, 'record-shape')
    need(type(d['policy']) is dict and set(d['policy'])=={'name','helper_sha256'} and d['policy']['name']==POLICY_NAME and type(d['policy']['helper_sha256']) is str and re.fullmatch(HEX,d['policy']['helper_sha256']), 'record-policy')
    need(d['version']==VERSION and type(d['sequence']) is int and d['sequence']>=0 and re.fullmatch(HEX,d['binding']), 'record-version')
    need(d['phase'] in ('prepared','launch-intent','local-ready','running','collector-ended','stopping','uncertain'), 'record-phase')
    need(type(d['stop_requested']) is bool and type(d['effects']) is dict and len(d['effects']) <= 8, 'effect-shape')
    need(all((k in ('ci-stop','dev2-term','dev2-kill') or re.fullmatch(r'docker:(?:real-[0-9]+-[0-9]+-codex(?:-uid)?|cscb-ci-[0-9]{8}t[0-9]{6}z-slcodex1-[0-9]+-s[12](?:-uid)?)',k)) and v in ('intent','done','uncertain') for k,v in d['effects'].items()), 'effect-journal')
    if d['local'] is not None:
        process_shape(d['local'])
        need(d['local']['pid']==d['local']['pgid']==d['local']['sid'], 'private-session-required')
    need(type(d['observed']) is dict and set(d['observed']) == set(FIELDS), 'observations-shape')
    for key, field in d['observed'].items():
        need(type(field) is dict and set(field)=={'value','producer','phase'} and type(field['producer']) is str and field['producer'] in ('original-native','collab1-state.json','remote-status.json','matrix-plan.json','test2-boot','test2-runtime','test2-exact-container-list','original-launch-argv','original-exec-prologue','original-exec-prologue-presence','original-ci-name-contract'), 'producer-shape')
        need(field['phase'] in ('not-yet-observable','staging','ci','heavy'), 'producer-phase')
        value = field['value']
        if value is None:
            need(field == UNKNOWN, 'unknown-metadata')
        elif key in ('remote_location','remote_source','remote_tmpdir'):
            suffix={'remote_location':'','remote_source':'/tree','remote_tmpdir':'/tmp'}[key]
            need(type(value) is str and re.fullmatch('/home/horde/cscb-sched-lanes/'+COMMIT+r'-[a-f0-9]{16}'+suffix,value), 'remote-path')
        elif key == 'remote_boot': need(type(value) is str and re.fullmatch(r'[0-9a-f-]{36}',value), 'remote-boot')
        elif key == 'ci_run_id': need(type(value) is str and re.fullmatch(RUN,value), 'ci-run-id')
        elif key == 'ci_owner': process_shape(value)
        elif key == 'ci_containers':
            run=d['observed']['ci_run_id']['value'];owner=d['observed']['ci_owner']['value']
            need(run is not None and owner is not None,'ci-container-owner')
            prefix='cscb-ci-'+run+'-'+str(owner['pid'])
            need(value==[prefix+'-s1',prefix+'-s2',prefix+'-s1-uid'],'exact-original-ci-names')
        elif key == 'matrix_id': need(type(value) is str and re.fullmatch(r'real-[0-9]{10,16}-[0-9]{1,10}',value), 'matrix-id')
        elif key == 'containers':
            matrix=d['observed']['matrix_id']['value']
            need(matrix is not None and value==[matrix+'-codex',matrix+'-codex-uid'], 'exact-original-names')
        elif key in ('container_ids','ci_container_ids'):
            names=d['observed']['ci_containers' if key=='ci_container_ids' else 'containers']['value'] or []
            need(type(value) is dict and set(value)<=set(names) and all(type(v) is str and re.fullmatch(HEX,v) for v in value.values()), 'container-id-binding')
        elif key == 'remote_interpreter':
            need(type(value) is dict and set(value)=={'path','sha256'} and type(value['path']) is str and re.fullmatch(r'/[A-Za-z0-9_./-]{1,256}',value['path']) and re.fullmatch(HEX,value['sha256']), 'remote-interpreter')
        elif key == 'context_qualification':
            need(type(value) is dict and set(value)==FRAME2_KEYS and value['type']=='context-qualification' and type(value['outcome']) is str and value['wrapper_code'] in (None,'CLIENT_CHANGED'), 'context-qualification')
        elif key == 'remote_tools':
            need(type(value) is dict and set(value)=={'bun','docker'}, 'remote-tools')
            for tool in value.values():
                need(type(tool) is dict and set(tool)=={'path','sha256'} and type(tool['path']) is str and re.fullmatch(r'/[A-Za-z0-9_./-]{1,256}',tool['path']) and '..' not in Path(tool['path']).parts and re.fullmatch(HEX,tool['sha256']), 'remote-tool-binding')
    obs={k:v['value'] for k,v in d['observed'].items()}
    if obs['remote_location'] is not None:
        need(obs['remote_source']==obs['remote_location']+'/tree' and obs['remote_tmpdir'] in (None,obs['remote_location']+'/tmp'), 'remote-layout')
    allnames=(obs['ci_containers'] or [])+(obs['containers'] or [])
    need(all(not k.startswith('docker:') or k[7:] in allnames for k in d['effects']),'unrecorded-effect-name')
    if obs['ci_owner'] is not None:
        need(obs['ci_run_id'] is not None and obs['ci_owner']['boot']==obs['remote_boot'], 'remote-owner-binding')


def put(d, key, value, producer, phase):
    old=d['observed'][key]
    new={'value':value, 'producer':producer, 'phase':phase}
    if key in ('container_ids','ci_container_ids') and old['value'] is not None:
        need(old['producer']==producer and old['phase']==phase and all(value.get(k)==v for k,v in old['value'].items()), 'changed-container-identity')
    else:
        need(old['value'] is None or old==new, 'changed-original-identity')
    d['observed'][key]=new


def fresh(binding, helper_sha256):
    return {'version':VERSION,'policy':{'name':POLICY_NAME,'helper_sha256':helper_sha256},'binding':binding,'sequence':0,'phase':'prepared','local':None,
            'observed':{k:dict(UNKNOWN) for k in FIELDS},'stop_requested':False,'effects':{}}


def commit(store, d):
    d['sequence'] += 1
    store.write(d)


def bind(store, pin):
    d=store.read(); need(d['binding']==pin,'wrong-record-binding'); return d


def prepare(store, pin):
    with store.exclusive():
        d=fresh(pin, sha((ROOT/'trusted_admin_policy.py').read_bytes())); store.write(d,create=True)
    return {'state':'PREPARED_NOT_LAUNCHED','identity_path':str(store.path),'unknown':list(FIELDS),'native_admission':None}


def capture(store, pin, observation):
    """Producer-only merge of original observations; never accepts caller IDs."""
    with store.exclusive():
        d=bind(store,pin)
        need(not d['stop_requested'] and d['local'] is not None, 'producer-stopped-or-unlaunched')
        for key, field in observation.items():
            need(key in FIELDS and field['value'] is not None,'producer-field')
            put(d,key,field['value'],field['producer'],field['phase'])
        commit(store,d)


def status(store, pin, ops):
    d=bind(store,pin); ops.check_host()
    local='unknown' if d['local'] is None else ops.local_state(d['local'])
    remote=ops.observe(d)
    # Observation is deliberately not merged or written by this reader.
    # Pre-exec presence is never a native-owner proof (R63 4.4).
    native_exec='unconfirmed' if remote.get('owner') in ('present-exec-unconfirmed','unknown','stale') else 'observed' if remote.get('owner')=='living' else 'ended-or-unknown'
    return {'state':'OBSERVED_NOT_CLOSED','dev2_group':local,'remote':remote,'native_exec':native_exec,
            'phase':d['phase'],'unknown':[k for k,v in d['observed'].items() if v['value'] is None],
            'first_known':{k:{'producer':v['producer'],'phase':v['phase']} for k,v in d['observed'].items()},
            'stop_requested':d['stop_requested'],'effects':d['effects'],'whole_stopped':False,'native_admission':None}


def effect(store,d,key,call):
    if key in d['effects']:
        return False  # intent/uncertainty is never an automatic retry authority
    d['effects'][key]='intent';commit(store,d)
    try: ok=call()
    except Exception:
        d['effects'][key]='uncertain';commit(store,d);raise ValueError('effect-uncertain-no-retry') from None
    d['effects'][key]='done' if ok else 'uncertain';commit(store,d)
    need(ok,'effect-unconfirmed-no-retry')
    return True


def stop(store,pin,ops):
    """CI eligibility is transitive over ALL three terminating authorities."""
    ops.check_host()
    with store.exclusive():
        d=bind(store,pin)
        # Persist the request before observation; block any later launch/update,
        # even when CI grace forbids all terminating effects.
        if not d['stop_requested']:
            d['stop_requested']=True;d['phase']='stopping';commit(store,d)
        # A quiet MI owner may have missed a later original output. Read ONLY
        # this record's bound native root and durably fill observed nulls/IDs;
        # this never starts work or acquires a lease. Status does not do this.
        if d['observed']['ci_owner']['value'] is not None:
            facts=ops.produce(d)
            if facts:
                for key,field in facts.items():put(d,key,field['value'],field['producer'],field['phase'])
                commit(store,d)
        # No group/container termination before an original, bound CI wait.
        reading=ops.observe(d)
        result={'state':'INCOMPLETE','whole_stopped':False,'effects':d['effects'],
                'remote_owner':reading['owner'],'reason':'unknown-stage','native_admission':None}
        if reading['ci_wait'] not in (10,12,13) or reading['owner'] in ('unknown','stale','present-exec-unconfirmed'):
            result['reason']='ci-grace-not-eligible-or-stage-unknown'
            return result
        # Code 10 proves only the CI verdict exists, not whole remote closure.
        # Refusal (11) is not an eligibility grant; grace (13) is the sole
        # authority for ci-verdict stop. Gone (12) never authorizes a PID signal.
        d['stop_requested']=True;d['phase']='stopping';commit(store,d)
        if reading['ci_wait']==13:
            if not effect(store,d,'ci-stop',lambda:ops.ci_stop(d)):
                result['reason']='prior-stop-intent-no-retry';return result
        unknown_names=[]
        for names_key,ids_key in (('ci_containers','ci_container_ids'),('containers','container_ids')):
            for name in d['observed'][names_key]['value'] or []:
                if name not in (d['observed'][ids_key]['value'] or {}):
                    unknown_names.append(name);continue  # no identity, no Docker stop
                state=ops.container_state(d,name)
                if state=='running':
                    if not effect(store,d,'docker:'+name,lambda name=name:ops.docker_stop(d,name)):
                        result['reason']='prior-container-intent-no-retry';return result
                elif state not in ('stopped','absent'):
                    result['reason']='container-identity-uncertain';return result
        result['unknown_container_identities']=unknown_names
        if d['local'] is not None:
            local=ops.local_state(d['local'])
            if local=='living':
                if not effect(store,d,'dev2-term',lambda:ops.group_term(d['local'])):
                    result['reason']='prior-group-intent-no-retry';return result
            elif local != 'ended':
                result['reason']='local-identity-uncertain';return result
        # Remote install/build, leases, scans, cleanup and unknown names are
        # never declared closed by killing a collector or named containers.
        result.update(reason='recorded-effects-only-remote-custody-remains',effects=d['effects'])
        return result


def spawn_owned(store,pin,ops,argv):
    """Independent launch primitive: child blocked on a pipe until fsync.

    Public native launch uses this primitive after the original factual/input
    gate; connected inert controls exercise its durability boundary separately.
    """
    with store.exclusive():
        d=bind(store,pin)
        need(d['phase']=='prepared' and not d['stop_requested'] and d['local'] is None, 'no-relaunch')
        d['phase']='launch-intent';commit(store,d)
        child=ops.start_blocked(argv)
        try:
            identity=ops.child_identity(child)
            process_shape(identity)
            need(identity['pid']==identity['pgid']==identity['sid'] and identity['pid'] not in ops.protected_ids(), 'shared-session-refused')
            d['local']=identity;d['phase']='local-ready';commit(store,d)
            ops.release(child)
            d['phase']='running';commit(store,d)
        finally:
            ops.close_gate(child)  # EOF without GO aborts the inert child
    return {'state':'LOCAL_GROUP_STARTED_REMOTE_UNKNOWN','whole_stopped':False}


def launch(store,pin,ops):
    ops.check_host(); d=bind(store,pin)
    need(d['phase']=='prepared' and not d['stop_requested'],'no-relaunch')
    # Root-approved exported-API bridge keeps Source/test bytes untouched.
    # The actual gate binds original authority/native receipts and verifies
    # original Source/tools before any Source module is loaded.
    argv=ops.native_argv()
    result=spawn_owned(store,pin,ops,argv)
    result.update(identity_path=str(store.path),native_admission=None)
    return result


def static_check():
    """Only own immutable bytes/AST/JSON. Never examines runtime identity."""
    m=decode((ROOT/'manifest.json').read_bytes())
    need(set(m)=={'version','files','frozen'} and m['version']==VERSION,'manifest-shape')
    need(set(m['files'])==MEMBERS,'manifest-members')
    raws={}
    for name,pin in m['files'].items():
        p=ROOT/name
        need(not p.is_symlink(),'member-symlink')
        raw=p.read_bytes();need(sha(raw)==pin,'member-hash');raws[name]=raw
        if name.endswith('.py'):compile(raw,name,'exec',dont_inherit=True)
        if name.endswith('.json'):decode(raw)
    # Embedded capsule/policy/sealed constants: in-memory decode only.
    asm={'__name__':'r64_assemble'};exec(compile(raws['assemble.py'],'assemble.py','exec'),asm)
    head={};exec(compile(raws['prologue.assembled.py'].split(b'\n"""Test2 exec prologue',1)[0],'header','exec'),{},head)
    need(set(head)=={'CAPSULE','CAPSULE_SHA256','POLICY','POLICY_SHA256','SEALED_JSON'},'prologue-header')
    need(head['CAPSULE_SHA256']==asm['CAPSULE_PIN']==m['frozen']['capsule_diagnostic_sha256'],'capsule-pin')
    need(head['POLICY_SHA256']==sha(raws['trusted_admin_policy.py']),'policy-pin')
    need(head['POLICY']==raws['trusted_admin_policy.py'],'policy-literal')
    import base64
    for lit,pin in ((head['CAPSULE'],head['CAPSULE_SHA256']),(head['POLICY'],head['POLICY_SHA256'])):
        need(type(lit) is bytes and sha(lit)==pin,'embedded-hash')
    need(raws['prologue.assembled.py'].endswith(raws['exec-prologue.py']),'prologue-body')
    auth={'__name__':'r64_authority'};exec(compile(raws['authority.py'],'authority.py','exec'),auth)
    need(json.loads(head['SEALED_JSON'])==json.loads(json.dumps(auth['sealed_prologue_constants'](auth['SEALED']))),'sealed-constants')
    # native-api.ts reads the one sealed catalogue only through this generated module.
    need(raws['sealed-authority.generated.ts']==asm['sealed_ts'](auth).encode(),'sealed-ts-generation')
    remote='cscb-sched-lanes/'+COMMIT+'-'+'f'*16
    public=base64.b64encode(json.dumps({'classes':{c:{'cwd':'/home/horde/'+remote+'/tree'} for c in ('native_base','ci_direct','heavy_direct','heavy_base_builder')}},separators=(',',':')).encode()).decode()
    sizes,fits=asm['argv_sizes'](raws['prologue.assembled.py'].decode(),remote,public)
    need(fits,'argv-size-gate')
    unestablished=[k for k in auth['KINDS'] if auth['SEALED'][k]['status']!=auth['ESTABLISHED']]
    return {'state':'STATIC_CHECK_OK','host_calls':0,'members':len(m['files']),'argv_sizes':sizes,
            'authority_unestablished':unestablished,'operational':'HELD' if unestablished else 'SEALED_REVIEW_REQUIRED','native_admission':None}


def command(kind,args,ops_factory=None,store_factory=None,authority_record=None,clock=None,orig_argv=None):
    if args in ([],['check']): return static_check(),0
    A=authority()
    # Verbs and flags come from the one sealed operator catalogue in authority.py.
    flags={verb:spec['flag'] for verb,spec in A['OPERATOR_VERBS'].items() if spec['entry']=='native-%s.py'%kind}
    need(len(args)==4 and args[0] in flags and args[1]==flags[args[0]],'argv-refused')
    # Sealed authority first: missing facts/semantics/admission/window refuse
    # before any binding read, host metadata, Source import or OS action.
    sealed=A['SEALED'] if authority_record is None else authority_record
    A['gate'](sealed,(clock or (lambda:datetime.datetime.now(datetime.timezone.utc)))(),purpose=args[0])
    # The ACTUAL process argv (interpreter, outer flags, entry, verb, flag, B, P)
    # must be the sealed admitted vector for this verb. orig_argv is a code-level
    # test seam only; the CLI entries never pass it.
    admitted=A['admit_operator'](sealed,args[0],str(ROOT),list(sys.orig_argv if orig_argv is None else orig_argv))
    need(list(admitted)==args[2:],'argv-refused')
    static_check()
    raw=pinned_file(args[2],args[3]);binding=decode(raw)
    if ops_factory is None:
        scope={'__file__':str(ROOT/'host.py'),'__name__':'recovery_host'}
        exec(compile((ROOT/'host.py').read_bytes(),str(ROOT/'host.py'),'exec'),scope)
        ops_factory=scope['Host']
    ops=ops_factory(binding,args[3],args[2],sealed,purpose=args[0]);ops.check_host()
    store=(store_factory or Store)()
    try:
        fn={'prepare':lambda:prepare(store,args[3]),'launch':lambda:launch(store,args[3],ops),
            'status':lambda:status(store,args[3],ops),'stop':lambda:stop(store,args[3],ops)}[args[0]]
        result=fn();return result, (78 if result['state'] in ('HELD','INCOMPLETE') else 0)
    finally:store.close()


def entry(kind,args,_runtime=None):
    try: result,code=command(kind,args,**(_runtime or {}))
    except (OSError,ValueError,TypeError,KeyError,UnicodeError,OverflowError) as error:
        reason='authority-unestablished' if str(error).startswith('authority-unestablished') else 'binding-record-or-interface-refused'
        result={'state':'REFUSED','reason':reason,'native_admission':None};code=78
    except Exception:
        # Includes the policy's Refused: fixed text, never its code/values.
        result={'state':'REFUSED','reason':'policy-or-interface-refused','native_admission':None};code=78
    print(json.dumps(result,sort_keys=True,separators=(',',':')))
    return code
