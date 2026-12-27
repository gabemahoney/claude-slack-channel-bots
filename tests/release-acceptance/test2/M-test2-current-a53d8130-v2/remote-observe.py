"""Fixed read-only stdin body, concatenated after capture.py; never staged."""
import json
import os
import pwd
import re
import socket
import stat
import sys

BASE = '/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12'
PATHS = (BASE + '/apt-commit-unit-attempt-r30-v2/context/repo',
         BASE + '/M-ordinary-local-a53d8130-v1',
         BASE + '/M-ordinary-local-a53d8130-v1-custody',
         BASE + '/M-ordinary-local-a53d8130-v1-runs')
PROCESSES = ('bun', 'node', 'npm', 'docker', 'dockerd', 'buildkitd', 'codex', 'codex-exec-serv', 'codex-code-mode')
LOCKS = ('codex-login.lock', 'admission.lock', 'performance.lock')
TOOLS = (('process_candidates', ['ps', '-e', '-o', 'pid=,ppid=,comm=']),
         ('visible_locks', ['lslocks', '--noheadings', '--notruncate', '--output', 'PID,TYPE,MODE,PATH']))


def metadata(st):
    return {'uid': st.st_uid, 'gid': st.st_gid, 'mode': format(stat.S_IMODE(st.st_mode), '04o'), 'dev': st.st_dev, 'ino': st.st_ino}


def path_fact(path):
    # FDs pin physical ancestors; no listing, link traversal, creation or chmod.
    parts = path.strip('/').split('/')
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    parents = []
    try:
        for i, part in enumerate(parts):
            prefix = '/' + '/'.join(parts[:i + 1])
            try:
                st = os.stat(part, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                return {'path': path, 'state': 'missing_leaf' if i == len(parts)-1 else 'missing_ancestor', 'at': prefix, 'parents': parents, 'absent_suffix': parts[i:]}
            except OSError:
                return {'path': path, 'state': 'unknown', 'at': prefix, 'parents': parents}
            if stat.S_ISLNK(st.st_mode):
                return {'path': path, 'state': 'link', 'at': prefix, 'parents': parents}
            if not stat.S_ISDIR(st.st_mode):
                return {'path': path, 'state': 'collision', 'at': prefix, 'parents': parents}
            parents.append({'path': prefix, **metadata(st)})
            try:
                nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                held = os.fstat(nxt)
                if (held.st_dev, held.st_ino) != (st.st_dev, st.st_ino):
                    os.close(nxt)
                    return {'path': path, 'state': 'unknown', 'at': prefix, 'parents': parents}
            except OSError:
                return {'path': path, 'state': 'unknown', 'at': prefix, 'parents': parents}
            os.close(fd); fd = nxt
        return {'path': path, 'state': 'existing_target_collision', 'at': path, 'parents': parents}
    finally:
        os.close(fd)


def host_fact():
    fd = os.open('/proc/sys/kernel/random/boot_id', os.O_RDONLY | os.O_NOFOLLOW)
    try:
        boot = os.read(fd, 65).decode('ascii')
    finally:
        os.close(fd)
    if not re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\n', boot):
        raise ValueError('boot')
    name = socket.gethostname()
    account = pwd.getpwuid(os.getuid()).pw_name
    if name != 'gmahoney-test2' or account != 'horde':
        raise ValueError('identity')
    return {'hostname': name, 'boot_uuid': boot.strip(), 'account': account, 'uid': os.getuid(), 'gid': os.getgid(), 'groups': sorted(os.getgroups())}


def resource_fact():
    # The disk observation belongs only to the deepest existing physical
    # ancestor. A missing projects tree says nothing about its future mount.
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    anchor = '/'
    try:
        for part in ('home', 'horde', 'projects'):
            try:
                st = os.stat(part, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                break
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            held = os.fstat(nxt)
            if (held.st_dev, held.st_ino) != (st.st_dev, st.st_ino):
                os.close(nxt)
                raise ValueError('disk_anchor_race')
            os.close(fd); fd = nxt
            anchor = anchor.rstrip('/') + '/' + part
        disk = os.fstatvfs(fd)
        disk_anchor = {'path': anchor, **metadata(os.fstat(fd)),
                       'meaning': 'EXISTING_ANCHOR_ADVISORY_NOT_FUTURE_SOURCE_FILESYSTEM'}
    finally:
        os.close(fd)
    page = os.sysconf('SC_PAGE_SIZE'); machine = os.uname()
    total = os.sysconf('SC_PHYS_PAGES'); available = os.sysconf('SC_AVPHYS_PAGES')
    # Validate factors too: multiplying two invalid negatives could look valid.
    if not all(number(n) for n in (page, total, available, disk.f_bavail, disk.f_frsize)):
        raise ValueError('resources')
    fact = {'cpu_count': os.cpu_count(), 'affinity_count': len(os.sched_getaffinity(0)),
            'memory_total_bytes': page * total,
            'memory_available_advisory_bytes': page * available,
            'disk_available_bytes': disk.f_bavail * disk.f_frsize, 'disk_anchor': disk_anchor, 'os': machine.sysname, 'architecture': machine.machine}
    validate_resources(fact)
    return fact


def number(n):
    return type(n) is int and 0 <= n < 2**64


def validate_resources(r):
    if not (type(r) is dict and set(r)=={'cpu_count','affinity_count','memory_total_bytes','memory_available_advisory_bytes','disk_available_bytes','disk_anchor','os','architecture'}
            and all(number(v) for k,v in r.items() if k not in ('os','architecture','disk_anchor'))
            and all(type(r[k]) is str and re.fullmatch(r'[A-Za-z0-9_.-]{1,64}',r[k]) is not None for k in ('os','architecture'))):
        raise ValueError('resources')
    a=r['disk_anchor']
    if not (type(a) is dict and set(a)=={'path','uid','gid','mode','dev','ino','meaning'} and a['path'] in ('/','/home','/home/horde','/home/horde/projects') and a['meaning']=='EXISTING_ANCHOR_ADVISORY_NOT_FUTURE_SOURCE_FILESYSTEM' and all(number(a[k]) for k in ('uid','gid','dev','ino')) and type(a['mode']) is str and re.fullmatch(r'[0-7]{4}',a['mode'])):
        raise ValueError('disk_anchor')


def parse_inventory(kind, raw):
    if len(raw) > 131072 or any(c not in (9,10) and not 32 <= c <= 126 for c in raw):
        raise ValueError('inventory')
    lines = raw.decode('ascii').splitlines()
    if len(lines) > 4096:
        raise ValueError('rows')
    rows = []; withheld = 0
    for line in lines:
        if kind == 'process_candidates':
            # comm can contain spaces, parentheses and slashes. Keep it whole;
            # only exact allowlisted names may leave this parser.
            fields = line.split(None, 2)
            if len(fields) != 3 or not all(re.fullmatch(r'[0-9]{1,10}', n) for n in fields[:2]) or not re.fullmatch(r'[ -~]{1,64}', fields[2]):
                raise ValueError('process_shape')
            if fields[2] in PROCESSES:
                rows.append([int(fields[0]),int(fields[1]),fields[2]])
            else:
                withheld += 1
        else:
            fields = line.split()
            if len(fields) < 3 or not re.fullmatch(r'[0-9]{1,10}',fields[0]):
                raise ValueError('lock_shape')
            basename = fields[-1].rsplit('/',1)[-1] if len(fields) == 4 else None
            if basename in LOCKS:
                if fields[1] != 'FLOCK' or not re.fullmatch(r'(?:READ|WRITE)\*?',fields[2]):
                    raise ValueError('lock_metadata')
                rows.append([int(fields[0]),fields[1],fields[2],basename])
            else:
                withheld += 1
        if len(rows) > 64:
            raise ValueError('row_bound')
    return {'rows':rows,'other_rows_withheld':withheld,'meaning':'CANDIDATES_NOT_OWNER_OR_LEASE_PROOF'}


def collect(host=host_fact, path=path_fact, resources=resource_fact, run=None):
    if run is None:
        run = bounded_run
    d = {'effect':'DATA_ONLY_NOT_ADMISSION','state':'OBSERVED_DATA_ONLY','native_admission':None,
         'host':None,'paths':[],'resources':None,'inventories':{},'errors':[],
         'docker':{'state':'HELD_LOCALITY_UNKNOWN','calls':0}}
    def fail(reason):
        d['state']='REFUSED'; d['errors'].append(reason); return d
    def retain(field, value):
        # Commit a producer's data only after schema validation. A later
        # refusal then keeps every earlier validated observation.
        validate({**d, field:value}, complete=False)
        d[field]=value
    invalid = (OSError,ValueError,TypeError,KeyError,UnicodeError,AttributeError,OverflowError)
    try:
        retain('host', host())
        if d['host'] is None:
            return fail('identity_refused')
    except invalid:
        return fail('identity_refused')
    for target in PATHS:
        try:
            fact=path(target)
            retain('paths', [*d['paths'], fact])
        except invalid:
            return fail('path_unknown')
        if fact['state'] not in ('missing_leaf', 'missing_ancestor'):
            return fail('path_'+fact['state'])
    try:
        value=resources()
        validate_resources(value)
        retain('resources', value)
    except invalid:
        return fail('resources_unknown')
    for key,argv in TOOLS:
        try:
            c=run(argv,b'',6,131072,1024)
            if c['failure'] or c['code'] != 0 or c['stderr']:
                reason=c['failure'] or ('utility_stderr_withheld' if c['stderr'] else 'utility_refused')
                validate({**d, 'state':'REFUSED', 'errors':[reason]}, complete=False)
                return fail(reason)
            retain('inventories', {**d['inventories'], key:parse_inventory(key,c['stdout'])})
        except invalid:
            return fail('inventory_parse_refused')
    return d


def validate(d, *, complete=True):
    """Whitelist all fields of both successful and partial observations."""
    def need(ok):
        if not ok: raise ValueError('shape')
    need(type(d) is dict and set(d)=={'effect','state','native_admission','host','paths','resources','inventories','errors','docker'})
    need(d['effect']=='DATA_ONLY_NOT_ADMISSION' and d['state'] in ('OBSERVED_DATA_ONLY','REFUSED') and d['native_admission'] is None)
    need(d['docker']=={'state':'HELD_LOCALITY_UNKNOWN','calls':0})
    errors=('identity_refused','path_unknown','path_missing_ancestor','path_link','path_collision','path_existing_target_collision','resources_unknown','utility_unavailable','utility_refused','utility_stderr_withheld','inventory_parse_refused','observation_timeout','observation_oversize','observation_child_exit_unknown','observation_io_refused')
    need(type(d['errors']) is list and len(d['errors'])<=1 and all(e in errors for e in d['errors']))
    need(bool(d['errors'])==(d['state']=='REFUSED'))
    h=d['host']
    if h is not None:
        need(type(h) is dict and set(h)=={'hostname','boot_uuid','account','uid','gid','groups'})
        need(h['hostname']=='gmahoney-test2' and h['account']=='horde' and type(h['boot_uuid']) is str and re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}',h['boot_uuid']) is not None)
        need(number(h['uid']) and number(h['gid']) and type(h['groups']) is list and len(h['groups'])<=64 and all(number(x) for x in h['groups']))
    need(type(d['paths']) is list and len(d['paths'])<=4)
    for i,f in enumerate(d['paths']):
        need(type(f) is dict and set(f)==({'path','state','at','parents','absent_suffix'} if f['state'] in ('missing_leaf','missing_ancestor') else {'path','state','at','parents'}) and f['path']==PATHS[i])
        need(f['state'] in ('missing_leaf','missing_ancestor','link','collision','unknown','existing_target_collision'))
        parts=PATHS[i].strip('/').split('/'); prefixes=['/'+'/'.join(parts[:j]) for j in range(1,len(parts)+1)]
        need(f['at'] in prefixes and type(f['parents']) is list and len(f['parents'])<=len(prefixes))
        at = prefixes.index(f['at'])
        if f['state'] in ('missing_leaf','missing_ancestor'):
            need(f['absent_suffix']==parts[at:])
        need(len(f['parents']) in (at,at+1))
        if f['state']=='missing_leaf':
            need(f['at']==f['path'] and len(f['parents'])==len(parts)-1)
        if f['state']=='missing_ancestor':
            need(f['at']!=f['path'] and len(f['parents'])==at)
        if f['state'] in ('link','collision'):
            need(len(f['parents'])==at)
        if f['state']=='existing_target_collision':
            need(f['at']==f['path'] and len(f['parents'])==len(parts))
        for j,p in enumerate(f['parents']):
            need(type(p) is dict and set(p)=={'path','uid','gid','mode','dev','ino'} and p['path']==prefixes[j])
            need(all(number(p[n]) for n in ('uid','gid','dev','ino')) and type(p['mode']) is str and re.fullmatch(r'[0-7]{4}',p['mode']) is not None)
    r=d['resources']
    if r is not None:
        validate_resources(r)
    need(type(d['inventories']) is dict and set(d['inventories']) <= {x[0] for x in TOOLS})
    for kind,inv in d['inventories'].items():
        need(type(inv) is dict and set(inv)=={'rows','other_rows_withheld','meaning'} and inv['meaning']=='CANDIDATES_NOT_OWNER_OR_LEASE_PROOF')
        need(number(inv['other_rows_withheld']) and inv['other_rows_withheld']<=4096 and type(inv['rows']) is list and len(inv['rows'])<=64)
        for row in inv['rows']:
            need(type(row) is list)
            if kind=='process_candidates':
                need(len(row)==3 and number(row[0]) and number(row[1]) and row[2] in PROCESSES)
            else:
                need(len(row)==4 and number(row[0]) and row[1]=='FLOCK' and row[2] in ('READ','WRITE','READ*','WRITE*') and row[3] in LOCKS)
    if complete and d['state']=='OBSERVED_DATA_ONLY':
        need(h is not None and len(d['paths'])==4 and all(p['state'] in ('missing_leaf','missing_ancestor') for p in d['paths']) and r is not None and len(d['inventories'])==2)


if __name__=='__main__':
    try:
        observation=collect(); validate(observation)
        print(json.dumps(observation,sort_keys=True,separators=(',',':')))
        sys.exit(0 if observation['state']=='OBSERVED_DATA_ONLY' else 78)
    except (OSError,ValueError,TypeError,KeyError,UnicodeError):
        sys.exit(78)  # no exception/raw diagnostics escape
