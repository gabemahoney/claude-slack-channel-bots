#!/usr/bin/python3
"""R116 evidence checks shared by the actual runner and MI acceptance. No native effects."""
import collections
import hashlib
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
from datetime import datetime

PAIR_CASES = ('RP-01', 'RP-02', 'RP-CX-01', 'RP-CL-01', 'RP-CX-02', 'RP-CL-02',
              'RP-CX-03', 'RP-CL-03', 'RP-CX-04', 'RP-CL-04', 'RP-09')


def need(ok, code):
    if not ok: raise ValueError(code)


def record_reference(value):
    """Literal approval/monitor record identifier; fingerprints have other fields."""
    return (type(value) is str and 0 < len(value.encode('utf-8')) <= 1024 and value == value.strip()
            and re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029]', value) is None
            and re.fullmatch(r'(?:[a-f0-9]{40}|[a-f0-9]{64})', value, re.I) is None)


def start_proof(binding, launch):
    a = launch.get('binding', {}).get('admission')
    need(type(a) is dict and launch.get('automaticRetry') is False
         and launch.get('binding') == dict(binding, admission=a)
         and type(launch.get('argv')) is list and launch['argv']
         and all(type(s) is str for s in launch['argv']), 'PAIR_START_BINDING')
    return a


def case_population(cases):
    need(type(cases) is list and sorted(cases) == sorted(PAIR_CASES), 'PAIR_INCOMPLETE_CASES')


def monitoring_proof(history, binding, admission, binding_sha, admission_sha, started, stopped):
    def stamp(s):
        value = datetime.fromisoformat(s.replace('Z', '+00:00'))
        need(value.tzinfo is not None, 'PAIR_MONITOR_TIME')
        return value.timestamp()
    first, last = stamp(started), stamp(stopped)
    need(stamp(admission['windowStart']) <= first <= last < stamp(admission['windowEnd']), 'PAIR_RUN_OUTSIDE_WINDOW')
    need(first <= last and history and history[-1]['status']['state'] == 'export-ready', 'PAIR_MONITOR_HISTORY')
    observed = []
    for row in history:
        i, s = row['intent'], row['status']
        argv_sha = hashlib.sha256(('\0'.join(i['argv']) + '\0').encode()).hexdigest()
        need(i['run'] == s['run'] == binding['run'] and i['bindingSha256'] == binding_sha
             and i['admissionSha256'] == admission_sha and i['automaticLaunchRetry'] is False
             and argv_sha == admission['argvSha256']['collect'], 'PAIR_MONITOR_BINDING')
        need(type(s['phase']) is str and s['phase'] and (s['error'] is None or type(s['error']) is str), 'PAIR_MONITOR_STATUS')
        observed.append(stamp(s['observedAt']))
        need(stamp(i['at']) <= observed[-1], 'PAIR_MONITOR_TIME')
    need(observed == sorted(observed) and observed[-1] >= last, 'PAIR_MONITOR_TIME')
    # Observations after retirement do not create an uncovered post-run gap or
    # substitute for missing in-run observations. Short runs need no idle wait.
    coverage = [first] + [at for at in observed if first <= at <= last] + [last]
    need(all(b - a <= 30 * 60 for a, b in zip(coverage, coverage[1:])), 'PAIR_MONITOR_GAP_OVER_30_MINUTES')


def unit_proof(read, source_map, policy):
    """Unfiltered invocation + complete Source test-file population + raw JUnit,
    not a caller-supplied exit code. Documented environment-dependent skips retain
    their actual counts; an added or renamed skip refuses.
    """
    doc = lambda p: json.loads(read(p))
    intent = doc('unit.intent.json')
    argv = intent['argv']
    need(len(argv) == 5 and argv[:4] == ['bun', '--no-env-file', 'test', '--reporter=junit']
         and argv[4].startswith('--reporter-outfile=/')
         and (argv[4].endswith('/unit.xml') or (intent.get('provenance') == 'LOCAL_TEST2'
              and re.fullmatch(r'--reporter-outfile=/out/cscb-unit-[^/]+/junit.xml', argv[4]))), 'PAIR_UNIT_SELECTIVE')
    need(doc('unit.exit.json') == {'code': 0}, 'PAIR_UNIT_EXIT')
    for name, expected in (('typecheck', ['bun', '--no-env-file', 'run', 'typecheck']),
                           ('mock-guard', ['bun', '--no-env-file', 'run', 'check:mocks'])):
        need(doc(name + '.intent.json')['argv'] == expected and doc(name + '.exit.json') == {'code': 0}, 'PAIR_UNIT_PRECHECK')
    raw = read('unit.xml')
    need(b'<!DOCTYPE' not in raw and b'<!ENTITY' not in raw, 'PAIR_UNIT_XML')
    root = ET.fromstring(raw)
    need(root.tag == 'testsuites' and root.get('name') == 'bun test', 'PAIR_UNIT_XML')
    suites = list(root.findall('testsuite'))
    expected = sorted(p for p in source_map if re.search(r'(?:\.|_)(?:test|spec)\.(?:[cm]?[jt]sx?)$', p))
    observed = [s.get('file') for s in suites]
    need(expected and sorted(observed) == expected and len(set(observed)) == len(observed), 'PAIR_UNIT_FILE_POPULATION')
    cases = [c for s in suites for c in s.findall('.//testcase')]
    need(len(cases) > 0 and int(root.get('tests', '-1')) == len(cases), 'PAIR_UNIT_CASE_POPULATION')
    skipped = [c for c in cases if c.find('skipped') is not None]
    need(root.get('failures') == '0' and int(root.get('skipped', '-1')) == len(skipped)
         and not root.findall('.//failure') and not root.findall('.//error'), 'PAIR_UNIT_FAILED')
    log = read('unit.log').decode('utf-8', 'strict')
    need('\x1b' not in log and not any(x.startswith('(fail) ') for x in log.splitlines()), 'PAIR_UNIT_LOG')
    actual_skips = collections.Counter(x for x in log.splitlines() if x.startswith('(skip) '))
    need(all(t in policy['skip_titles'] and n == 2 for t, n in actual_skips.items())
         and len(actual_skips) == len(skipped), 'PAIR_UNIT_SKIP_SET')
    for s in suites:
        children = list(s.findall('.//testcase'))
        need(int(s.get('tests', '-1')) == len(children) and s.get('failures') == '0'
             and int(s.get('skipped', '-1')) == sum(c.find('skipped') is not None for c in children), 'PAIR_UNIT_SUITE')
    return {'classification': 'UNFILTERED_FULL_UNIT', 'files': expected, 'tests': len(cases),
            'skipped': len(skipped), 'skipTitles': sorted(actual_skips), 'failures': 0,
            'junitSha256': hashlib.sha256(raw).hexdigest(), 'logSha256': hashlib.sha256(read('unit.log')).hexdigest()}


if __name__ == '__main__':
    need(len(sys.argv) == 4 and sys.argv[1] == 'unit', 'PAIR_EVIDENCE_ARGV')
    evidence, source = sys.argv[2:]
    with open(os.path.dirname(evidence) + '/source-map.json', 'rb') as f: source_map = json.load(f)
    with open(source + '/tests/release-acceptance/bootstrap/policy.json', 'rb') as f: policy = json.load(f)
    proof = unit_proof(lambda p: open(evidence + '/' + p, 'rb').read(), source_map, policy)
    print(json.dumps(proof, sort_keys=True))
