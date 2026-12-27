#!/usr/bin/python3
"""Pure data-only reducer for R59 qualification records; never admission.

Inputs are UNTRUSTED data. A record saying something is local, current or
authorised proves nothing by itself: origin review, MI admission and the
User's permission stay outside this function. The best possible result is
CONSISTENT_UNADMITTED with admission=None.
"""
import json
import re
import sys

M_COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
M_TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
POLICY = 'trusted-admin-configured-v1'
# Root-selected observation classes. ci_base_builder stays in the lane-plan
# inventory but is excluded by one fixed static Source proof (lane-plan.json
# static_exclusion): records cannot add, remove or justify exclusions.
INVENTORY_CLASSES = ('native_base', 'ci_direct', 'ci_base_builder', 'heavy_direct', 'heavy_base_builder')
CLASSES = ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')
STATIC_EXCLUSION = ('ci_base_builder', 'collab1-remote.ts:23-25,243; ci-run.ts:10204,10445-10446,10515-10516')
# sha256 of the finalized lane-plan.json; a record for any other plan is not this packet's.
LANE_PLAN_SHA256 = '18c063cb50856904d68e038c1ef71ee0eac4036250155ec923b27de77bd0f5ed'
# Supported unsigned 64-bit Linux stat ABI: data-shape bounds, not proof of a real socket.
U64 = 2 ** 64
# collector.tools and collector.old_capture are OPAQUE objects here: only their
# JSON-object type is checked. Content, dev2/target roles and provenance are
# Root's separate origin review, not this helper's.
TOPOLOGIES = ('systemd-socket-activated', 'service-listening')
HEX64 = re.compile(r'[0-9a-f]{64}')
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
HOST = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,252}')
CONTEXT = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}')
SOCKET = re.compile(r'/[A-Za-z0-9._/-]{1,200}')
REF = re.compile(r'[A-Za-z0-9._:/-]{1,200}')
MAX_RECORDS = 64


SELECTION_FIELDS = ('context', 'endpoint', 'host', 'boot', 'client_sha256', 'plan_sha256')


def _dict(value):
    """Exact JSON object or None, so later field access never meets another type."""
    return value if type(value) is dict else None


def _get(record, key, kind):
    value = record.get(key) if type(record) is dict else None
    return value if type(value) is kind else None


def _match(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def reduce(records):
    """Validate and cross-bind a finite record set; return codes only.

    Every record is normalised to exact JSON types before any field access:
    a wrong type at any depth becomes a finite code, never an exception.
    """
    missing = []

    def need(ok, code):
        if not ok and code not in missing:
            missing.append(code)
        return bool(ok)

    if not need(type(records) is dict and set(records) <= {
            'collector', 'source_plan', 'service', 'selection', 'authority'}, 'SHAPE'):
        records = {}
    collector = _dict(records.get('collector'))
    plan = _dict(records.get('source_plan'))
    service = _dict(records.get('service'))
    selection = records.get('selection')
    authority = _dict(records.get('authority'))

    dev2 = _get(collector, 'dev2', dict)
    need(collector is not None and collector.get('kind') == 'DATA_ONLY_NOT_ADMISSION'
         and collector.get('status') == 'UNACCEPTED' and collector.get('accepted') is None
         and collector.get('native_admission') is None and dev2 is not None
         and set(collector) == {'kind', 'accepted', 'native_admission', 'status', 'dev2', 'tools', 'old_capture'}
         and _get(collector, 'tools', dict) is not None and _get(collector, 'old_capture', dict) is not None
         and _match(HOST, dev2.get('hostname')) and _match(UUID, dev2.get('boot'))
         and dev2.get('account') == 'horde' and _get(dev2, 'uid', int) == 1000, 'COLLECTOR')
    plan_ok = need(plan is not None and set(plan) == {'commit', 'tree', 'policy', 'classes', 'lane_plan_sha256'}
                   and plan.get('commit') == M_COMMIT and plan.get('tree') == M_TREE
                   and plan.get('policy') == POLICY and _get(plan, 'classes', list) == list(CLASSES)
                   and _get(plan, 'lane_plan_sha256', str) == LANE_PLAN_SHA256, 'SOURCE_PLAN')
    plan_sha = plan['lane_plan_sha256'] if plan_ok else None

    client = _get(service, 'docker_client', dict)
    sock = _get(service, 'socket', dict)
    dev, ino = _get(sock, 'dev', int), _get(sock, 'ino', int)
    service_ok = need(service is not None and _match(HOST, service.get('host'))
                      and _match(UUID, service.get('boot')) and client is not None
                      and _match(HEX64, client.get('sha256')) and _match(REF, client.get('version'))
                      and sock is not None and _match(SOCKET, sock.get('path'))
                      and dev is not None and 0 <= dev < U64 and ino is not None and 0 < ino < U64
                      and service.get('topology') in TOPOLOGIES, 'SERVICE')

    rows = selection if type(selection) is list and len(selection) <= MAX_RECORDS else None
    if need(rows is not None, 'SELECTION'):
        seen = {}
        for raw in rows:
            row = _dict(raw)
            cls, phase = _get(row, 'class', str), _get(row, 'phase', str)
            if not need(cls in CLASSES and phase in ('pre', 'post') and (cls, phase) not in seen
                        and _match(CONTEXT, row.get('context'))
                        and all(_get(row, k, str) is not None for k in SELECTION_FIELDS), 'SELECTION'):
                continue
            seen[(cls, phase)] = {k: row[k] for k in SELECTION_FIELDS}
        need(set(seen) == {(c, p) for c in CLASSES for p in ('pre', 'post')}, 'SELECTION_COVERAGE')
        for c in CLASSES:
            pre, post = seen.get((c, 'pre')), seen.get((c, 'post'))
            if pre is None or post is None:
                continue
            need(all(pre[k] == post[k] for k in SELECTION_FIELDS if k != 'plan_sha256'), 'SELECTION_STABLE')
            if service_ok:
                for row in (pre, post):
                    need(row['host'] == service['host'], 'FOREIGN_HOST')
                    need(row['boot'] == service['boot'], 'FOREIGN_BOOT')
                    need(row['client_sha256'] == client['sha256'], 'CLIENT_MISMATCH')
                    need(row['endpoint'] == 'unix://' + sock['path'], 'SOCKET_MISMATCH')
            need(plan_sha is not None and pre['plan_sha256'] == plan_sha == post['plan_sha256'], 'PLAN_MISMATCH')

    need(authority is not None and authority.get('user_permission_by') == 'User'
         and _match(REF, authority.get('user_permission_ref'))
         and authority.get('mi_admission_by') == 'MI' and _match(REF, authority.get('mi_admission_ref')),
         'AUTHORITY')
    return dict(kind='DATA_ONLY_NOT_ADMISSION', admission=None, accepted=None,
                origin='UNTRUSTED_DATA_ORIGIN_REVIEW_REQUIRED',
                status='CONSISTENT_UNADMITTED' if not missing else 'UNESTABLISHED',
                unestablished=sorted(missing))


def fake_records():
    """Tiny invented values; never actual host facts."""
    host, boot, client, plan = 'fixture-test2', '00000000-0000-4000-8000-000000000002', 'b' * 64, LANE_PLAN_SHA256
    collector = dict(kind='DATA_ONLY_NOT_ADMISSION', accepted=None, native_admission=None, status='UNACCEPTED',
                     dev2=dict(hostname='fixture-dev2', account='horde', uid=1000,
                               boot='00000000-0000-4000-8000-000000000001'), tools={}, old_capture={})
    selection = [dict(**{'class': c}, phase=p, context='default', endpoint='unix:///run/fixture.sock',
                      host=host, boot=boot, client_sha256=client, plan_sha256=plan)
                 for c in CLASSES for p in ('pre', 'post')]
    return dict(collector=collector,
                source_plan=dict(commit=M_COMMIT, tree=M_TREE, policy=POLICY, classes=list(CLASSES), lane_plan_sha256=plan),
                service=dict(host=host, boot=boot, docker_client=dict(sha256=client, version='fixture-1'),
                             socket=dict(path='/run/fixture.sock', dev=1, ino=2), topology='systemd-socket-activated'),
                selection=selection,
                authority=dict(user_permission_by='User', user_permission_ref='fixture-user',
                               mi_admission_by='MI', mi_admission_ref='fixture-mi'))


def self_check():
    rows = []

    def case(name, mutate, expected):
        records = fake_records()
        mutate(records)
        result = reduce(records)
        ok = result['admission'] is None and result['accepted'] is None and (
            result['status'] == 'CONSISTENT_UNADMITTED' and not result['unestablished'] if expected is None
            else result['status'] == 'UNESTABLISHED' and expected in result['unestablished'])
        rows.append(dict(name=name, ok=ok, status=result['status'], codes=result['unestablished']))

    def sel(key, value, index=0):
        return lambda r: r['selection'][index].update({key: value})
    case('positive-fake-consistent-unadmitted', lambda r: None, None)
    case('missing-collector', lambda r: r.pop('collector'), 'COLLECTOR')
    case('collector-extra-field', lambda r: r['collector'].update(proof='x'), 'COLLECTOR')
    case('collector-admission-claim', lambda r: r['collector'].update(native_admission=True), 'COLLECTOR')
    case('foreign-commit', lambda r: r['source_plan'].update(commit='0' * 40), 'SOURCE_PLAN')
    case('old-policy', lambda r: r['source_plan'].update(policy='ADMIN-DOMAIN-v1'), 'SOURCE_PLAN')
    case('missing-class', lambda r: r['source_plan'].update(classes=list(CLASSES[:3])), 'SOURCE_PLAN')
    case('five-class-inventory-as-plan', lambda r: r['source_plan'].update(classes=list(INVENTORY_CLASSES)), 'SOURCE_PLAN')
    case('plan-exclusions-field', lambda r: r['source_plan'].update(exclusions=['heavy_base_builder']), 'SOURCE_PLAN')
    case('top-level-exclusions-field', lambda r: r.update(excluded_classes=['heavy_base_builder']), 'SHAPE')
    case('superseded-lane-plan-first-revision', lambda r: r['source_plan'].update(
        lane_plan_sha256='cbc8a0b4b640fc0f295d8372b949302c87b17ea936e48913c32147b1e023d3d3'), 'SOURCE_PLAN')
    case('superseded-lane-plan-pre-review-repair', lambda r: r['source_plan'].update(
        lane_plan_sha256='96dd96730b7791e10786a7d5825d498054b0b9ffb644493ac077dc7f36c87fe9'), 'SOURCE_PLAN')
    case('lane-plan-hash-uppercase', lambda r: r['source_plan'].update(lane_plan_sha256=LANE_PLAN_SHA256.upper()), 'SOURCE_PLAN')
    case('excluded-class-row-pre', lambda r: r['selection'].append(dict(r['selection'][0], **{'class': 'ci_base_builder'})),
         'SELECTION')
    case('heavy-base-builder-dropped', lambda r: r.update(
        selection=[x for x in r['selection'] if x['class'] != 'heavy_base_builder']), 'SELECTION_COVERAGE')

    def sock(key, value):
        return lambda r: r['service']['socket'].update({key: value})
    case('socket-dev-zero-lower-bound', sock('dev', 0), None)
    case('socket-dev-u64-max', sock('dev', U64 - 1), None)
    case('socket-dev-negative', sock('dev', -1), 'SERVICE')
    case('socket-dev-u64-overflow', sock('dev', U64), 'SERVICE')
    case('socket-ino-zero', sock('ino', 0), 'SERVICE')
    case('socket-ino-one-lower-bound', sock('ino', 1), None)
    case('socket-ino-u64-max', sock('ino', U64 - 1), None)
    case('socket-ino-negative', sock('ino', -1), 'SERVICE')
    case('socket-ino-u64-overflow', sock('ino', U64), 'SERVICE')
    case('socket-ino-bool', sock('ino', True), 'SERVICE')
    case('socket-dev-float', sock('dev', 1.0), 'SERVICE')
    case('opaque-tools-content-consistency-only', lambda r: r['collector'].update(tools={'any': {'opaque': 1}}), None)
    case('opaque-old-capture-content-consistency-only', lambda r: r['collector'].update(old_capture={'k': [1]}), None)
    case('missing-service', lambda r: r.pop('service'), 'SERVICE')
    case('tcp-topology', lambda r: r['service'].update(topology='tcp-proxy'), 'SERVICE')
    case('foreign-host', sel('host', 'other-host'), 'FOREIGN_HOST')
    case('foreign-boot', sel('boot', '00000000-0000-4000-8000-000000000009'), 'FOREIGN_BOOT')
    case('client-mismatch', sel('client_sha256', 'd' * 64), 'CLIENT_MISMATCH')
    case('socket-mismatch', sel('endpoint', 'unix:///run/other.sock'), 'SOCKET_MISMATCH')
    case('tcp-endpoint', sel('endpoint', 'tcp://127.0.0.1:2375'), 'SOCKET_MISMATCH')
    case('plan-mismatch', sel('plan_sha256', 'e' * 64), 'PLAN_MISMATCH')
    case('pre-post-unstable', sel('context', 'other', 1), 'SELECTION_STABLE')
    case('missing-selection-row', lambda r: r['selection'].pop(), 'SELECTION_COVERAGE')
    case('duplicate-selection-row', lambda r: r['selection'].append(dict(r['selection'][0])), 'SELECTION')
    case('unknown-class', sel('class', 'other'), 'SELECTION')
    case('missing-selection', lambda r: r.pop('selection'), 'SELECTION')
    case('missing-authority', lambda r: r.pop('authority'), 'AUTHORITY')
    case('authority-not-user', lambda r: r['authority'].update(user_permission_by='MI'), 'AUTHORITY')
    case('authority-not-mi', lambda r: r['authority'].update(mi_admission_by='Root'), 'AUTHORITY')
    case('extra-top-level', lambda r: r.update(local=True), 'SHAPE')
    case('not-a-dict', lambda r: r.clear() or r.update(collector=[]), 'COLLECTOR')
    case('source-plan-list', lambda r: r.update(source_plan=['PRIVATE_FAKE']), 'SOURCE_PLAN')
    case('source-plan-string', lambda r: r.update(source_plan='PRIVATE_FAKE'), 'SOURCE_PLAN')
    case('records-list', lambda r: r.clear() or r.update(collector=None, service=['PRIVATE_FAKE'],
                                                         authority='PRIVATE_FAKE', selection={}), 'SERVICE')
    case('collector-tools-not-object', lambda r: r['collector'].update(tools=None), 'COLLECTOR')
    case('collector-uid-float', lambda r: r['collector']['dev2'].update(uid=1000.0), 'COLLECTOR')
    case('socket-dev-bool', lambda r: r['service']['socket'].update(dev=True), 'SERVICE')
    case('row-not-object', lambda r: r['selection'].__setitem__(0, ['PRIVATE_FAKE']), 'SELECTION')
    case('row-class-list', sel('class', ['native_base']), 'SELECTION')
    case('row-endpoint-nested', sel('endpoint', [['PRIVATE_FAKE']]), 'SELECTION')
    case('row-plan-missing', lambda r: r['selection'][0].pop('plan_sha256'), 'SELECTION')
    return dict(kind='R59_RECORDS_SELF_CHECK_FAKE_ONLY', total=len(rows), passed=sum(r['ok'] for r in rows),
                failures=[r['name'] for r in rows if not r['ok']], cases=rows)


if __name__ == '__main__':
    if sys.argv[1:] != ['--self-check']:
        sys.stderr.write('{"kind": "REFUSED", "predicate": "ARGV"}\n')
        raise SystemExit(2)
    result = self_check()
    print(json.dumps(result, sort_keys=True))
    raise SystemExit(0 if not result['failures'] else 1)
