"""Sealed public authority and semantics plug (R64). Pure data plus validators.

Every kind is UNESTABLISHED. Only a later Root-reviewed sealing change may
replace a SEALED entry (and with it the manifest pins); there is no flag,
environment variable, argument or fallback that enables an operational entry.
The admission value pins the four exact operator command vectors (one sha per
verb over the final binding sha), the operator Python path, the window, the MI
approval-reference digest and MI's explicit recovery_after_window_end choice.
The facts snapshot below is reference data, not run-bound current facts.
"""
import datetime
import hashlib
import json
import re

HEX = re.compile(r'[0-9a-f]{64}')
ISO = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z')
ESTABLISHED = 'ESTABLISHED_REVIEWED'
UNESTABLISHED = 'UNESTABLISHED'
KINDS = ('semantics', 'current_facts', 'admission', 'interpreter', 'socket', 'client', 'capsule_trust')
CAPSULE_AUTHORITY_KINDS = ('current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission')
SEMANTIC_ITEMS = tuple('S%d' % i for i in range(1, 11)) + ('T2_heavy_tmpdir_irrelevant', 'T3_ci_cwd_equal')

# The one operator catalogue (Root option A). Canonical vector per verb:
# [operator_python, *OPERATOR_OUTER_FLAGS, <kit>/<entry>, verb, flag, binding_path, binding_sha256].
# The binding carries no admission reference; the admission owns the binding
# through the binding sha in all four vectors.
OPERATOR_OUTER_FLAGS = ('-I', '-S', '-B')
OPERATOR_VERBS = {
    'prepare': {'entry': 'native-launch.py', 'flag': '--prepare-identity'},
    'launch': {'entry': 'native-launch.py', 'flag': '--launch-native'},
    'status': {'entry': 'native-status.py', 'flag': '--read-only'},
    'stop': {'entry': 'native-stop.py', 'flag': '--stop-recorded-only'},
}
RECOVERY_VERBS = ('status', 'stop')
ADMISSION_KEYS = ('argv_sha256', 'mi_reference', 'operator_python', 'recovery_after_window_end',
                  'window_end_utc', 'window_start_utc')

SEALED = {kind: {'status': UNESTABLISHED, 'record_sha256': None, 'value': None} for kind in KINDS}

# Root assessment r64-records/owner-facts-assessment.json (08:40Z snapshot).
# current_or_future_run_binding=false, admission=false, semantics pending:
# never consulted by any gate; it names what a later current-facts record must restate.
FACTS_SNAPSHOT_REFERENCE = {
    'record_sha256': '63b86a733b837e0dd3798d5a31175fc0035464eb96eaa9aab9fcfe3c38bc8e14',
    'kind': 'ROOT_FINITE_OWNER_FACT_ASSESSMENT_NOT_ADMISSION',
    'client_package': 'docker-ce-cli',
    'client_version': '5:29.10.2-1~ubuntu.24.04~noble',
    'client_path': '/usr/bin/docker',
    'client_sha256': '9fd32c4a21134b0ec2f88b81edbe67b22e7b0b0424fd98a96a0b3ce5cc9f537e',
    'socket_logical': '/var/run/docker.sock',
    'run_bound': False,
    'semantics': 'PARTIAL_EXACT_VERSION_RESEARCH_ELIGIBILITY_UNRESOLVED',
}


class Unestablished(ValueError):
    pass


def _need(ok, kind):
    if not ok:
        raise Unestablished('authority-unestablished:' + kind)


def _hex(v):
    return type(v) is str and HEX.fullmatch(v) is not None


def _abs(v):
    return type(v) is str and v.startswith('/') and '\x00' not in v and '..' not in v.split('/') and len(v) <= 4095


def _canon(v):
    """Absolute, normalized (no empty/'.'/'..' segment), NUL-free path; aliases refuse."""
    return (type(v) is str and v.startswith('/') and '\x00' not in v and len(v) <= 4095
            and (v == '/' or all(s not in ('', '.', '..') for s in v[1:].split('/'))))


def _exact(v, keys):
    return type(v) is dict and set(v) == set(keys)


def _time(text):
    _need(type(text) is str and ISO.fullmatch(text) is not None, 'admission')
    return datetime.datetime.strptime(text, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=datetime.timezone.utc)


VALUE_CHECKS = {
    'semantics': lambda v: _exact(v, ('client_version',) + SEMANTIC_ITEMS)
        and type(v['client_version']) is str and all(v[k] is True for k in SEMANTIC_ITEMS),
    'current_facts': lambda v: _exact(v, ('client_sha256', 'client_version', 'socket', 'run_bound', 'observed_utc'))
        and _hex(v['client_sha256']) and _abs(v['socket']) and v['run_bound'] is True
        and type(v['client_version']) is str and type(v['observed_utc']) is str and ISO.fullmatch(v['observed_utc']) is not None,
    'admission': lambda v: _exact(v, ADMISSION_KEYS) and _exact(v['argv_sha256'], tuple(OPERATOR_VERBS))
        and all(_hex(h) for h in v['argv_sha256'].values()) and _hex(v['mi_reference'])
        and _canon(v['operator_python']) and type(v['recovery_after_window_end']) is bool,
    'interpreter': lambda v: _exact(v, ('path', 'sha256')) and _abs(v['path']) and _hex(v['sha256']),
    'socket': lambda v: _exact(v, ('path',)) and _abs(v['path']),
    'client': lambda v: _exact(v, ('package', 'path', 'sha256', 'version')) and v['path'] == '/usr/bin/docker'
        and _hex(v['sha256']) and type(v['package']) is str and type(v['version']) is str,
    'capsule_trust': lambda v: _exact(v, CAPSULE_AUTHORITY_KINDS) and all(
        type(t) is dict and t and all(_hex(a) and _hex(b) for a, b in t.items()) for t in v.values()),
}


def gate(authority, now, *, purpose):
    """Return the validated public authority or raise before any host action.

    ``now`` is an aware UTC datetime; ``purpose`` is the operator verb whose
    window rule applies (internal launch descendants pass 'launch'). A user
    permission reference alone never passes: every kind, including MI
    admission, its value digest and its window, is required.
    """
    _need(type(purpose) is str and purpose in OPERATOR_VERBS, 'purpose')
    _need(type(authority) is dict and set(authority) == set(KINDS), 'shape')
    for kind in KINDS:
        entry = authority[kind]
        _need(_exact(entry, ('status', 'record_sha256', 'value')), kind)
        _need(entry['status'] == ESTABLISHED and _hex(entry['record_sha256']), kind)
        _need(VALUE_CHECKS[kind](entry['value']), kind)
        if kind == 'admission':
            _need(entry['record_sha256'] == admission_digest(entry['value']), kind)
    adm = authority['admission']['value']
    start, end = _time(adm['window_start_utc']), _time(adm['window_end_utc'])
    _need(start < end and type(now) is datetime.datetime and now.tzinfo is not None, 'admission')
    if purpose in RECOVERY_VERBS and adm['recovery_after_window_end'] is True:
        # MI's explicit sealed choice: status/stop only, never before start;
        # every recorded-ownership guard downstream still applies.
        _need(start <= now, 'admission-window')
    else:
        _need(start <= now < end, 'admission-window')
    sem, facts, client = (authority[k]['value'] for k in ('semantics', 'current_facts', 'client'))
    _need(sem['client_version'] == client['version'] == facts['client_version'], 'semantics-version')
    _need(facts['client_sha256'] == client['sha256'], 'client-facts')
    _need(facts['socket'] == authority['socket']['value']['path'], 'socket-facts')
    return authority


def window_open(authority, now):
    """Launch window only (start <= now < end); the recovery bit never widens it."""
    adm = authority['admission']['value']
    return _time(adm['window_start_utc']) <= now < _time(adm['window_end_utc'])


def admission_digest(value):
    """record_sha256 of the admission entry: sha256 of canonical public value JSON."""
    raw = json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def mi_reference(identifier):
    """sha256 of the UTF-8 stable public MI approval-reference identifier."""
    _need(type(identifier) is str and identifier and '\x00' not in identifier, 'admission')
    try:
        raw = identifier.encode('utf-8')
    except UnicodeError:
        raise Unestablished('authority-unestablished:admission') from None
    return hashlib.sha256(raw).hexdigest()


def argv_bytes(argv):
    """NUL-joined UTF-8 plus trailing NUL; non-strings, NUL and non-UTF-8 refuse."""
    _need(type(argv) in (list, tuple) and argv and all(type(a) is str and '\x00' not in a for a in argv), 'admission-argv')
    try:
        return b'\x00'.join(a.encode('utf-8') for a in argv) + b'\x00'
    except UnicodeError:
        raise Unestablished('authority-unestablished:admission-argv') from None


def argv_sha256(argv):
    return hashlib.sha256(argv_bytes(argv)).hexdigest()


def operator_argv(admission_value, kit_root, verb, binding_path, binding_sha256):
    """The exact canonical operator command for one verb (Root option A)."""
    _need(type(verb) is str and verb in OPERATOR_VERBS, 'admission-argv')
    python = admission_value['operator_python']
    _need(_canon(python) and _canon(kit_root) and kit_root != '/' and _canon(binding_path) and _hex(binding_sha256), 'admission-argv')
    spec = OPERATOR_VERBS[verb]
    return [python, *OPERATOR_OUTER_FLAGS, kit_root + '/' + spec['entry'], verb, spec['flag'], binding_path, binding_sha256]


def admit_operator(authority, verb, kit_root, actual):
    """Operator CLI: the ACTUAL process argv must hash to the sealed per-verb
    sha and equal the canonical vector it names. Returns (binding_path, pin)."""
    _need(type(verb) is str and verb in OPERATOR_VERBS, 'admission-argv')
    adm = authority['admission']['value']
    _need(type(actual) in (list, tuple) and len(actual) == 6 + len(OPERATOR_OUTER_FLAGS), 'admission-argv')
    _need(argv_sha256(actual) == adm['argv_sha256'][verb], 'admission-argv')
    path, pin = actual[-2], actual[-1]
    _need(list(actual) == operator_argv(adm, kit_root, verb, path, pin), 'admission-argv')
    return path, pin


def admit_launch(authority, kit_root, binding_path, binding_sha256):
    """Internal launch descendants: recompute the approved operator LAUNCH
    vector from the received binding path/pin and the SEALED operator Python."""
    adm = authority['admission']['value']
    _need(type(binding_path) is str and argv_sha256(operator_argv(adm, kit_root, 'launch', binding_path, binding_sha256)) == adm['argv_sha256']['launch'], 'admission-argv')


def sealed_prologue_constants(authority):
    """Public constants embedded in the assembled prologue. Unestablished
    kinds embed None/empty, so the prologue's validate_binding refuses."""
    def value(kind):
        entry = authority[kind]
        return entry['value'] if entry['status'] == ESTABLISHED else None
    trust = value('capsule_trust') or {k: {} for k in CAPSULE_AUTHORITY_KINDS}
    return {'client': value('client'), 'socket': (value('socket') or {}).get('path'),
            'semantics': value('semantics'), 'trust': trust}
