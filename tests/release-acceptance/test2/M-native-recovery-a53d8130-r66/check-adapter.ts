/** R64 connected TS fake controls for native-api.ts. Fakes give no acceptance credit.
 *
 * Imports only node built-ins and the kit's own native-api.ts (whose top level
 * imports only built-ins and the generated sealed data module). No Source
 * module, helper, host, network or env read.
 * The single subprocess is the kit's own pure assemble.py mirror (empty env),
 * run before the effect guards are installed; afterwards spawn/fetch/connect
 * are replaced by recorders and any call is a violation.
 * Usage: bun check-adapter.ts EVIDENCE_DIR CHECK_FAKES_STDOUT
 * CHECK_FAKES_STDOUT is a completed check-fakes.py run's stdout; its ATTEST-PY
 * detail (Python bridge.attestation bytes) feeds the TS parser control.
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as api from './native-api.ts'

const ROOT = api.ROOT
const REMOTE = `cscb-sched-lanes/${api.COMMIT}-0123456789abcdef`
const TREE_HASH = 'a'.repeat(64)
const out = process.argv[2]
const fakesOut = process.argv[3]
if (!out || !out.startsWith('/') || !fakesOut || !fakesOut.startsWith('/')) { process.stderr.write('usage: check-adapter.ts EVIDENCE_DIR CHECK_FAKES_STDOUT\n'); process.exit(2) }
const PY_ATTEST = (() => {
  try {
    const doc = JSON.parse(readFileSync(fakesOut, 'utf-8'))
    const row = doc.results.find((r: { id: string }) => r.id === 'ATTEST-PY')
    return row && row.ok ? row.detail as { raw: string; leaf: string; leaf_stat: string[]; leaf_data: string; dirs: Record<string, string[]>; uid: string } : null
  } catch { return null }
})()
const NATIVE_API_SRC = readFileSync(join(ROOT, 'native-api.ts'), 'utf-8')
const createHashHex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

// ---- Python mirror of bridged()/argv sizes (own kit code only, empty env) ----
const MIRROR = `import base64, json, sys
root, remote = sys.argv[1], sys.argv[2]
ns = {'__name__': 'assemble_mirror'}
path = root + '/assemble.py'
with open(path, 'rb') as f:
    exec(compile(f.read(), path, 'exec'), ns)
with open(root + '/prologue.assembled.py', encoding='utf-8') as f:
    prologue = f.read()
names = ('native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder')
public = base64.b64encode(json.dumps({'classes': {n: {'cwd': '/home/horde/%s/tree' % remote} for n in names}}, separators=(',', ':')).encode()).decode()
runner, launch = ns['bridged'](remote, prologue, public)
sizes, ok = ns['argv_sizes'](prologue, remote, public)
auth = {'__name__': 'authority_mirror'}
with open(root + '/authority.py', 'rb') as f:
    exec(compile(f.read(), root + '/authority.py', 'exec'), auth)
import datetime
def guarded(fn):
    try:
        fn()
        return 'ok'
    except auth['Unestablished'] as e:
        return str(e)
    except (ValueError, TypeError, KeyError):
        return 'refused-other'
def outcome(vec):
    now = datetime.datetime.strptime(vec['now'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=datetime.timezone.utc)
    return guarded(lambda: auth['gate'](vec['sealed'], now, purpose=vec['purpose']))
fed = json.loads(sys.stdin.buffer.read().decode('ascii'))
gates = [outcome(v) for v in fed['gates']]
extra = fed['extra']
def argv_sha(a):
    try:
        return auth['argv_sha256'](a)
    except auth['Unestablished'] as e:
        return str(e)
fx = extra['vectors']
sys.stdout.write(json.dumps({'launch': launch, 'original': ns['original'](remote)[1], 'public': public, 'sizes': sizes, 'ok': ok,
                             'sealed_ts': ns['sealed_ts'](auth), 'gates': gates,
                             'argvs': [argv_sha(a) for a in extra['argvs']],
                             'digests': [auth['admission_digest'](v) for v in extra['digests']],
                             'vectors': {v: auth['operator_argv'](fx['admission'], root, v, fx['path'], fx['pin']) for v in auth['OPERATOR_VERBS']}}))
`
// ---- sealed-gate vectors: fake catalogues only; evaluated by authority.gate (mirror) and api.sealedGate ----
type Sealed = Record<string, { status: unknown; record_sha256: unknown; value: unknown }>
const H = (c: string) => c.repeat(64)
const SEALED_WINDOW = { window_start_utc: '2030-01-01T11:00:00Z', window_end_utc: '2030-01-01T13:00:00Z' }
const AUTO = 'AUTO-DIGEST'
const FAKE_PY = '/fake/dev2/python3'
const FAKE_APPROVAL_ID = 'FAKE-MI-APPROVAL:fixture-only/not-a-real-record/0001'
/** Fake established catalogue; the admission record is the canonical value digest unless an edit sets it. */
function establishedSealed(edit: (v: Record<string, any>, s: Sealed) => void = () => {}, argv: Record<string, string> = { prepare: H('3'), launch: H('4'), status: H('5'), stop: H('6') }): Sealed {
  const cat = api.SEALED_AUTHORITY
  const v: Record<string, any> = {
    semantics: { client_version: 'fake-version', ...Object.fromEntries(cat.semantic_items.map(k => [k, true])) },
    current_facts: { client_sha256: H('c'), client_version: 'fake-version', socket: '/fake/docker.sock', run_bound: true, observed_utc: '2030-01-01T10:00:00Z' },
    admission: { argv_sha256: { ...argv }, mi_reference: api.sha(FAKE_APPROVAL_ID), operator_python: FAKE_PY, recovery_after_window_end: false, ...SEALED_WINDOW },
    interpreter: { path: '/fake/python3', sha256: H('f') },
    socket: { path: '/fake/docker.sock' },
    client: { package: 'fake-cli', path: '/usr/bin/docker', sha256: H('c'), version: 'fake-version' },
    capsule_trust: Object.fromEntries(cat.capsule_authority_kinds.map(k => [k, { [H('1')]: H('2') }])),
  }
  const s: Sealed = {}
  for (const k of cat.kinds) s[k] = { status: cat.established, record_sha256: k === 'admission' ? AUTO : H('a'), value: v[k] }
  edit(v, s)
  if (s.admission && s.admission.record_sha256 === AUTO) s.admission.record_sha256 = api.admissionDigest(s.admission.value)
  return s
}
const late = (edit: (v: Record<string, any>) => void = () => {}) => establishedSealed(v => { v.admission.recovery_after_window_end = true; edit(v) })
const catalogue = (sealed: Sealed): api.SealedCatalogue => ({ ...api.SEALED_AUTHORITY, sealed })
const IN = '2030-01-01T12:00:00Z'
const AFTER = '2030-01-02T00:00:00Z', END = '2030-01-01T13:00:00Z', BEFORE = '2030-01-01T10:59:59Z'
type GateVector = [string, Sealed, string, string, string]
// [name, sealed, now, purpose, expected]; expected is hand-derived from authority.gate's documented order.
const GATE_VECTORS: GateVector[] = [
  ['shipped-catalogue', api.SEALED_AUTHORITY.sealed as Sealed, IN, 'launch', 'authority-unestablished:semantics'],
  ['all-established-in-window', establishedSealed(), IN, 'launch', 'ok'],
  ['start-inclusive', establishedSealed(), '2030-01-01T11:00:00Z', 'launch', 'ok'],
  ['end-exclusive', establishedSealed(), END, 'launch', 'authority-unestablished:admission-window'],
  ['before-start', establishedSealed(), BEFORE, 'launch', 'authority-unestablished:admission-window'],
  ...api.SEALED_AUTHORITY.kinds.map(k => [`unestablished-${k}`, establishedSealed((_v, s) => { s[k]!.status = 'UNESTABLISHED' }), IN, 'launch', `authority-unestablished:${k}`] as GateVector),
  ['admission-record-null', establishedSealed((_v, s) => { s.admission!.record_sha256 = null }), IN, 'launch', 'authority-unestablished:admission'],
  ['admission-record-stale', establishedSealed((_v, s) => { s.admission!.record_sha256 = H('b') }), IN, 'launch', 'authority-unestablished:admission'],
  ['extra-kind', establishedSealed((_v, s) => { s.extra = { status: 'ESTABLISHED_REVIEWED', record_sha256: H('a'), value: {} } }), IN, 'launch', 'authority-unestablished:shape'],
  ['offset-format', establishedSealed(v => { v.admission.window_start_utc = '2030-01-01T11:00:00+00:00' }), IN, 'launch', 'authority-unestablished:admission'],
  ['feb-30', establishedSealed(v => { v.admission.window_start_utc = '2030-02-30T00:00:00Z'; v.admission.window_end_utc = '2030-03-02T00:00:00Z' }), '2030-03-01T00:00:00Z', 'launch', 'authority-unestablished:admission'],
  ['leap-second', establishedSealed(v => { v.admission.window_end_utc = '2030-01-01T12:59:60Z' }), IN, 'launch', 'authority-unestablished:admission'],
  ['reversed-window', establishedSealed(v => { v.admission.window_start_utc = '2030-01-01T13:00:00Z'; v.admission.window_end_utc = '2030-01-01T11:00:00Z' }), IN, 'launch', 'authority-unestablished:admission'],
  ['semantic-item-false', establishedSealed(v => { v.semantics.S3 = false }), IN, 'launch', 'authority-unestablished:semantics'],
  ['capsule-trust-empty', establishedSealed(v => { v.capsule_trust.mi_admission = {} }), IN, 'launch', 'authority-unestablished:capsule_trust'],
  ['client-path-other', establishedSealed(v => { v.client.path = '/usr/local/bin/docker' }), IN, 'launch', 'authority-unestablished:client'],
  ['semantics-version-mismatch', establishedSealed(v => { v.semantics.client_version = 'other' }), IN, 'launch', 'authority-unestablished:semantics-version'],
  ['client-facts-mismatch', establishedSealed(v => { v.current_facts.client_sha256 = H('9') }), IN, 'launch', 'authority-unestablished:client-facts'],
  ['socket-facts-mismatch', establishedSealed(v => { v.socket.path = '/fake/other.sock' }), IN, 'launch', 'authority-unestablished:socket-facts'],
  ['purpose-unknown', establishedSealed(), IN, 'restart', 'authority-unestablished:purpose'],
  ['purpose-empty', establishedSealed(), IN, '', 'authority-unestablished:purpose'],
  ['argv-scalar', establishedSealed(v => { v.admission.argv_sha256 = H('d') }), IN, 'launch', 'authority-unestablished:admission'],
  ['argv-missing-verb', establishedSealed(v => { delete v.admission.argv_sha256.prepare }), IN, 'launch', 'authority-unestablished:admission'],
  ['argv-extra-verb', establishedSealed(v => { v.admission.argv_sha256.restart = H('d') }), IN, 'launch', 'authority-unestablished:admission'],
  ['operator-python-alias', establishedSealed(v => { v.admission.operator_python = '/fake//dev2/python3' }), IN, 'launch', 'authority-unestablished:admission'],
  ['operator-python-relative', establishedSealed(v => { v.admission.operator_python = 'python3' }), IN, 'launch', 'authority-unestablished:admission'],
  ['recovery-missing', establishedSealed(v => { delete v.admission.recovery_after_window_end }), AFTER, 'stop', 'authority-unestablished:admission'],
  ['recovery-int', establishedSealed(v => { v.admission.recovery_after_window_end = 1 }), AFTER, 'stop', 'authority-unestablished:admission'],
  ['recovery-string', establishedSealed(v => { v.admission.recovery_after_window_end = 'true' }), AFTER, 'stop', 'authority-unestablished:admission'],
  ['admission-extra-key', establishedSealed(v => { v.admission.binding_sha256 = H('7') }), IN, 'launch', 'authority-unestablished:admission'],
  ...(['prepare', 'launch', 'status', 'stop'] as const).flatMap(p => [
    [`false-after-end-${p}`, establishedSealed(), AFTER, p, 'authority-unestablished:admission-window'],
    [`true-after-end-${p}`, late(), AFTER, p, p === 'status' || p === 'stop' ? 'ok' : 'authority-unestablished:admission-window'],
    [`true-at-end-${p}`, late(), END, p, p === 'status' || p === 'stop' ? 'ok' : 'authority-unestablished:admission-window'],
    [`true-before-start-${p}`, late(), BEFORE, p, 'authority-unestablished:admission-window'],
    [`true-in-window-${p}`, late(), IN, p, 'ok'],
  ] as GateVector[]),
]
// Python strptime rejects impossible calendar text with its own ValueError, not an Unestablished message.
const PY_DATE_VECTORS = new Set(['feb-30', 'leap-second'])
// Python's argv decoding is locale-dependent; escape non-ASCII so the JSON argument is pure ASCII.
const asciiJson = (o: unknown) => JSON.stringify(o).replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const GATE_ARG = GATE_VECTORS.map(([, sealed, now, purpose]) => ({ sealed, now, purpose }))
const ARGV_PARITY: unknown[] = [
  ['/usr/bin/python3', '-I', '-S', '-B', '/k/native-launch.py', 'launch', '--launch-native', '/b.json', H('a')],
  ['/opt/py\u00e9/python3', '-I', '-S', '-B', '/k/\u2028/native-stop.py', 'stop', '--stop-recorded-only', '/\ud83d\ude00.json', H('b')],
  ['a'], [], ['x\0y'], ['\ud800'], ['ok', '\udfff'], ['ok', 3], 'not-a-list',
]
const DIGEST_PARITY: unknown[] = [
  establishedSealed().admission!.value, late().admission!.value,
  { ...(establishedSealed().admission!.value as Record<string, unknown>), operator_python: '/opt/py\u00e9/\u2028/python3' },
  { z: 1, a: null, m: [-7, 'x', false, { q: '\u0000\u001f"\\' }], recovery_after_window_end: 1 },
]
const VECTOR_FIXTURE = { admission: establishedSealed().admission!.value, path: '/home/horde/fake/binding.json', pin: H('a') }
const EXTRA_ARG = { argvs: ARGV_PARITY, digests: DIGEST_PARITY, vectors: VECTOR_FIXTURE }
// The vectors exceed one argv string (MAX_ARG_STRLEN), so the checker feeds them to its mirror on stdin.
const MIRROR_STDIN = Buffer.from(asciiJson({ gates: GATE_ARG, extra: EXTRA_ARG }), 'ascii')
const mirrorRun = Bun.spawnSync(['/usr/bin/python3', '-I', '-S', '-B', '-c', MIRROR, ROOT, REMOTE], { env: {}, stdin: MIRROR_STDIN, stdout: 'pipe', stderr: 'pipe', timeout: 10000 })
const mirror = mirrorRun.exitCode === 0 ? JSON.parse(mirrorRun.stdout.toString()) : null
const mirrorErr = mirrorRun.exitCode === 0 ? '' : `exit ${mirrorRun.exitCode}: ${mirrorRun.stderr.toString().slice(-400)}`
const PROLOGUE = readFileSync(join(ROOT, 'prologue.assembled.py'), 'utf-8')

// ---- effect guards: from here any spawn/network call is a violation ----
const violations: string[] = []
const B = Bun as unknown as Record<string, unknown>
for (const name of ['spawn', 'spawnSync', 'connect', 'listen', 'serve']) {
  try { B[name] = (..._a: unknown[]) => { violations.push('Bun.' + name); throw new Error('violation: Bun.' + name) } }
  catch { violations.push('guard-install-failed:Bun.' + name) }
}
;(globalThis as Record<string, unknown>).fetch = () => { violations.push('fetch'); throw new Error('violation: fetch') }

type Result = { id: string; label: string; ok: boolean; detail?: unknown; error?: string }
const results: Result[] = []
const cases: [string, string, () => Promise<unknown> | unknown][] = []
const kase = (id: string, label: string, fn: () => Promise<unknown> | unknown) => cases.push([id, label, fn])
function need(ok: unknown, msg = 'expectation failed'): asserts ok { if (!ok) throw new Error(msg) }
async function refuses(p: () => Promise<unknown> | unknown): Promise<string> {
  try { await p() } catch (e) { return (e as Error).message }
  throw new Error('expected refusal, got success')
}
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) }

// ---- fakes ----
function fakeChild() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const stdout = new ReadableStream<Uint8Array>({ start(c) { ctl = c } })
  let resolveExit!: (n: number) => void
  const exited = new Promise<number>(r => { resolveExit = r })
  const log: string[] = []
  let closed = false
  return {
    child: { stdout, exited, stdin: { write(d: string) { log.push('write:' + d.split(' ')[0]) }, end() { log.push('end') } }, kill(sig: string) { log.push('kill:' + sig) } },
    push(s: string) { if (!closed) ctl.enqueue(new TextEncoder().encode(s)) },
    close() { if (!closed) { closed = true; ctl.close() } },
    exit(n: number) { resolveExit(n) },
    log,
  }
}
function fakeSend() {
  const sent: [string, number][] = []
  return { sent, send: (line: string, index: number) => { sent.push([line, index]); return `${index === 0 ? 'GO' : 'GO2'} ${api.sha(line)}\n` } }
}
function fakeTimers() {
  const t = { ms: [] as number[], cleared: 0, fn: null as null | (() => void),
    setTimeout(f: () => void, ms: number) { t.ms.push(ms); t.fn = f; return t.ms.length },
    clearTimeout(_h: unknown) { t.cleared++ },
    fire() { need(t.fn, 'no timer'); t.fn!() } }
  return t
}
const F1 = JSON.stringify({ type: 'remote-exec-ready', root: '/home/horde/' + REMOTE }) + '\n'
const F2 = JSON.stringify({ type: 'context-qualification', schema: 'r63-context-frame-v1' }) + '\n'
const count = (log: string[], v: string) => log.filter(x => x === v).length

type St = { dev: bigint; ino: bigint; mode: bigint; uid: bigint; gid: bigint; ctimeNs: bigint; mtimeNs: bigint; nlink: bigint; size: bigint }
const UID = 1001n
function stat(s: St) { return { ...s, isFile: () => (s.mode & 0o170000n) === 0o100000n, isDirectory: () => (s.mode & 0o170000n) === 0o040000n } }
function dir(ino: bigint, perm: bigint, extra: Partial<St> = {}): St { return { dev: 2049n, ino, mode: 0o040000n | perm, uid: 0n, gid: 0n, ctimeNs: 1600000000000000000n, mtimeNs: 1600000000000000000n, nlink: 3n, size: 4096n, ...extra } }
const LEAF = '/home/horde/r/kit/binding.json'
const DATA = new TextEncoder().encode('{"fake":true}\n')
// 0020 ancestor with an inode and ctime above 2**53.
const SHARED = dir(9007199254740993n, 0o2770n, { uid: UID, gid: 2001n, ctimeNs: 1700000000123456789n, mtimeNs: 1700000000987654321n })
function world(over: Record<string, Partial<St>> = {}) {
  const nodes = new Map<string, { st: St; data?: Uint8Array }>([
    ['/', { st: dir(2n, 0o755n) }], ['/home', { st: dir(3n, 0o755n) }], ['/home/horde', { st: dir(4n, 0o750n, { uid: UID, gid: UID }) }],
    ['/home/horde/r', { st: SHARED }], ['/home/horde/r/kit', { st: dir(6n, 0o700n, { uid: UID, gid: UID }) }],
    [LEAF, { st: { dev: 2049n, ino: 7n, mode: 0o100600n, uid: UID, gid: UID, ctimeNs: 1n, mtimeNs: 1n, nlink: 1n, size: BigInt(DATA.length) }, data: DATA }],
  ])
  for (const [p, d] of Object.entries(over)) nodes.get(p)!.st = { ...nodes.get(p)!.st, ...d }
  const ops: string[] = [], fds = new Map<number, string>(); let next = 10
  const fs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 0x20000, O_DIRECTORY: 0x10000 },
    realpathSync(p: string) { ops.push('realpath:' + p); return p },
    openSync(p: string, _f: number) { ops.push('open:' + p); need(nodes.has(p), 'ENOENT ' + p); fds.set(++next, p); return next },
    fstatSync(fd: number, _o: { bigint: true }) { return stat(nodes.get(fds.get(fd)!)!.st) },
    lstatSync(p: string, _o: { bigint: true }) { return stat(nodes.get(p)!.st) },
    readFileSync(fd: number) { ops.push('read:' + fds.get(fd)); return nodes.get(fds.get(fd)!)!.data! },
    closeSync(fd: number) { need(fds.delete(fd), 'double close') },
  }
  return { fs: fs as unknown as api.FsLike, ops, open: () => fds.size }
}
const vec = (s: St) => [s.dev, s.ino, s.mode, s.uid, s.gid, s.ctimeNs, s.mtimeNs].map(String)
// Same byte layout as bridge.attestation(): json.dumps(sort_keys, compact separators).
const attestRaw = (entries: [string, string[]][]) => new TextEncoder().encode(JSON.stringify({ entries, policy: 'trusted-admin-configured-v1' }) + '\n')
function checkedWith(w: ReturnType<typeof world>, entries: [string, string[]][] | null) {
  return api.makeChecked(w.fs, UID, { value: entries === null ? null : api.parseAttestation(attestRaw(entries)) })
}

// ---- transfer fakes ----
function transfer(state: Partial<{ commit: string; remote: string; phase: string; treeHash: string }>, handshake?: (argv: string[], remote: string) => Promise<{ code: number; text: string }>) {
  const plainCalls: string[][] = [], hs: string[][] = []
  const t = api.makeTransfer({ async call(argv) { plainCalls.push(argv); return { code: 0, text: 'plain' } } }, {
    prologue: PROLOGUE,
    state: () => ({ commit: api.COMMIT, remote: REMOTE, phase: 'starting', treeHash: TREE_HASH, ...state }),
    handshake: async (argv, remote) => { hs.push(argv); return handshake ? handshake(argv, remote) : { code: 0, text: '' } },
  })
  return { t, plainCalls, hs }
}
const LAUNCH = api.original(REMOTE).launch

// ---- cases ----
kase('MIRROR', 'TS bridged()/publicClasses() byte-equal to Python assemble mirror; original launch equal', () => {
  need(mirror, 'mirror failed: ' + mirrorErr)
  need(mirror.original === LAUNCH, 'original launch differs')
  need(mirror.public === api.publicClasses(REMOTE), 'public map differs')
  need(mirror.launch === api.bridged(REMOTE, LAUNCH, PROLOGUE), 'bridged differs')
  need(mirror.ok === true, 'argv gate')
  return { launch_sha256: api.sha(mirror.launch), sizes: mirror.sizes }
})
kase('F1', 'launch with state != starting (or wrong commit/tree hash): refuse, no dispatch', async () => {
  const d: Record<string, string> = {}
  for (const [name, st] of [['phase-running', { phase: 'running' }], ['phase-stopping', { phase: 'stopping' }], ['commit', { commit: 'b'.repeat(40) }], ['tree-hash', { treeHash: 'xyz' }]] as const) {
    const x = transfer(st); d[name] = await refuses(() => x.t.call(['ssh', 'gmahoney-test2', LAUNCH]))
    need(x.hs.length === 0 && x.plainCalls.length === 0, name + ' dispatched')
  }
  return d
})
kase('F2', 'launch string != original :96 shape: refuse before substitution', async () => {
  const d: Record<string, string> = {}
  const other = api.original(`cscb-sched-lanes/${api.COMMIT}-fedcba9876543210`).launch
  for (const [name, cmd] of [['trailing-space', LAUNCH + ' '], ['other-remote', other], ['altered-runner', LAUNCH.replace('collab1-remote.ts', 'collab1-remote2.ts')]] as const) {
    const x = transfer({}); d[name] = await refuses(() => x.t.call(['ssh', 'gmahoney-test2', cmd]))
    need(x.hs.length === 0 && x.plainCalls.length === 0, name + ' dispatched')
  }
  const y = transfer({}); d['stdin-input'] = await refuses(() => y.t.call(['ssh', 'gmahoney-test2', LAUNCH], new Uint8Array(1)))
  need(y.hs.length === 0)
  return d
})
kase('F3', 'second launch call after a lost reply (or success): refuse, handshake dispatched once', async () => {
  const x = transfer({}, async () => { throw new Error('reply lost') })
  const first = await refuses(() => x.t.call(['ssh', 'gmahoney-test2', LAUNCH]))
  const second = await refuses(() => x.t.call(['ssh', 'gmahoney-test2', LAUNCH]))
  need(x.hs.length === 1, 'dispatched ' + x.hs.length)
  const y = transfer({}); await y.t.call(['ssh', 'gmahoney-test2', LAUNCH])
  const afterOk = await refuses(() => y.t.call(['ssh', 'gmahoney-test2', LAUNCH]))
  need(y.hs.length === 1)
  return { first, second, after_success: afterOk }
})
kase('F1-F3+', 'positive control: valid launch dispatched once with exact mirror argv; non-launch argv untouched to plain transfer', async () => {
  need(mirror, 'mirror failed')
  const x = transfer({})
  const r = await x.t.call(['ssh', 'gmahoney-test2', LAUNCH])
  need(r.code === 0 && x.hs.length === 1 && x.hs[0]!.length === 3 && x.hs[0]![0] === 'ssh' && x.hs[0]![1] === 'gmahoney-test2' && x.hs[0]![2] === mirror.launch)
  const scp = ['scp', '-q', 'a', 'b'], probe = ['ssh', 'gmahoney-test2', 'true']
  await x.t.call(scp); await x.t.call(probe)
  need(JSON.stringify(x.plainCalls) === JSON.stringify([scp, probe]))
  return { dispatched: 1, plain: x.plainCalls.length }
})
kase('F4', 'frame-1 root != /home/horde/+remote: no GO1, stdin ended once (prologue EOF -> 78)', async () => {
  const d: Record<string, unknown> = {}
  for (const [name, line] of [['root', JSON.stringify({ type: 'remote-exec-ready', root: '/home/horde/other' }) + '\n'], ['type', F2]] as const) {
    const c = fakeChild(), s = fakeSend()
    const p = api.handshake(c.child, REMOTE, s.send); c.push(line)
    d[name] = await refuses(() => p)
    need(s.sent.length === 0 && !c.log.some(x => x.startsWith('write')) && count(c.log, 'end') === 1, name + ': ' + c.log.join(','))
  }
  return d
})
kase('F26-ts', 'TS side: frame > 8192 bytes / two newlines in one chunk / nonzero exit refused, no GO2', async () => {
  const d: Record<string, unknown> = {}
  { const c = fakeChild(), s = fakeSend(); const p = api.handshake(c.child, REMOTE, s.send); c.push(F1); await tick(); c.push('x'.repeat(8193)); d.oversize = await refuses(() => p); need(s.sent.length === 1) }
  { const c = fakeChild(), s = fakeSend(); const p = api.handshake(c.child, REMOTE, s.send); c.push(F1 + F2); d.two_newlines = await refuses(() => p); need(s.sent.length === 0) }
  { const c = fakeChild(), s = fakeSend(); const p = api.handshake(c.child, REMOTE, s.send); c.push(F1); await tick(); c.push(F2); await tick(); c.close(); c.exit(1); d.exit1 = await refuses(() => p); need(s.sent.length === 2) }
  { const c = fakeChild(), s = fakeSend(); const p = api.handshake(c.child, REMOTE, s.send); c.push(F1); await tick(); c.close(); c.exit(0); d.eof_after_go1 = await refuses(() => p); need(s.sent.length === 1 && count(c.log, 'end') === 1) }
  return d
})
kase('F30', 'single 90 s cap over whole handshake: expiry at frame 1 / GO1->frame 2 / GO2->exit, late frames get no GO, never success; stdin ends once, only after GO2', async () => {
  const d: Record<string, unknown> = {}
  { // positive control
    const c = fakeChild(), s = fakeSend(), t = fakeTimers()
    const p = api.capped(alive => api.handshake(c.child, REMOTE, s.send, alive), c.child, t)
    c.push(F1); await tick(); need(JSON.stringify(c.log) === '["write:GO"]', 'after GO1: ' + c.log.join(','))
    c.push(F2); await tick(); need(JSON.stringify(c.log) === '["write:GO","write:GO2","end"]', 'after GO2: ' + c.log.join(','))
    c.close(); c.exit(0)
    const r = await p; need(r.code === 0 && JSON.stringify(t.ms) === '[90000]' && t.cleared === 1 && count(c.log, 'end') === 1)
    d.success = { timers: t.ms, log: c.log }
  }
  for (const at of ['frame1', 'go1-frame2', 'go2-exit'] as const) {
    const c = fakeChild(), s = fakeSend(), t = fakeTimers()
    let settled = 'pending'
    const p = api.capped(alive => api.handshake(c.child, REMOTE, s.send, alive), c.child, t)
    p.then(() => { settled = 'success' }, e => { settled = 'refused:' + (e as Error).message })
    if (at !== 'frame1') { c.push(F1); await tick() }
    if (at === 'go2-exit') { c.push(F2); await tick() }
    const before = s.sent.length
    t.fire(); await tick()
    need(settled.startsWith('refused:') && settled.includes('uncertain'), at + ' ' + settled)
    need(count(c.log, 'kill:SIGTERM') === 1)
    if (at === 'frame1') c.push(F1)
    if (at === 'go1-frame2') c.push(F2)
    await tick()
    need(s.sent.length === before, at + ': late frame earned a GO')
    c.close(); c.exit(0); await tick()
    need(settled.startsWith('refused:'), at + ': became ' + settled)
    need(count(c.log, 'end') === 1 && JSON.stringify(t.ms) === '[90000]', at + ': ' + c.log.join(','))
    const go2 = c.log.indexOf('write:GO2'), end = c.log.indexOf('end')
    need(go2 === -1 || end > go2, at + ': stdin ended before GO2')
    d[at] = { acks: s.sent.length, log: c.log, result: settled }
  }
  return d
})
kase('F16-ts', 'TS checked positive: caller-owned 0020 ancestor equal to fresh helper entry (inode/ctime > 2**53) accepted', () => {
  const w = world()
  const raw = checkedWith(w, [['/home/horde/r', vec(SHARED)]])(LEAF)
  need(new TextDecoder().decode(raw) === new TextDecoder().decode(DATA) && w.open() === 0)
  return { ino: String(SHARED.ino), ctime_ns: String(SHARED.ctimeNs), reads: w.ops.filter(o => o.startsWith('read')).length }
})
kase('F25', 'TS checked refuses: 0020 ancestor absent/unattested, ctime/mtime differ, inode/ctime > 2**53 differing beyond Number precision, 0002 ancestor', async () => {
  const d: Record<string, unknown> = {}
  const good = vec(SHARED)
  const lowIno = '9007199254740992', lowCtime = '1700000000123456768'
  need(Number(lowIno) === Number(SHARED.ino) && Number(lowCtime) === Number(SHARED.ctimeNs), 'precision trap not constructed')
  const variants: [string, [string, string[]][] | null, Record<string, Partial<St>>][] = [
    ['absent', [['/home/horde', vec(dir(4n, 0o750n, { uid: UID, gid: UID }))]], {}],
    ['no-attestation', null, {}],
    ['ctime+1ns', [['/home/horde/r', good.map((v, i) => i === 5 ? String(BigInt(v) + 1n) : v)]], {}],
    ['mtime+1ns', [['/home/horde/r', good.map((v, i) => i === 6 ? String(BigInt(v) + 1n) : v)]], {}],
    ['ino>2**53-number-equal', [['/home/horde/r', good.map((v, i) => i === 1 ? lowIno : v)]], {}],
    ['ctime>2**53-number-equal', [['/home/horde/r', good.map((v, i) => i === 5 ? lowCtime : v)]], {}],
    ['0002-ancestor-attested', [['/home/horde/r', good], ['/home', vec(dir(3n, 0o757n))]], { '/home': { mode: 0o040757n } }],
    ['leaf-nlink2', [['/home/horde/r', good]], { [LEAF]: { nlink: 2n } }],
    ['leaf-mode-0020', [['/home/horde/r', good]], { [LEAF]: { mode: 0o100620n } }],
  ]
  for (const [name, entries, over] of variants) {
    const w = world(over)
    d[name] = await refuses(() => checkedWith(w, entries)(LEAF))
    need(w.open() === 0, name + ' leaked fd')
    if (!name.startsWith('leaf-')) need(!w.ops.includes('read:' + LEAF), name + ' read the leaf')
  }
  return d
})
kase('F25-parse', 'helper attestation parse: numbers, non-canonical decimals, short vectors, duplicates, extra keys refused', async () => {
  const d: Record<string, string> = {}
  const g = vec(SHARED)
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))
  const bad: [string, unknown][] = [
    ['number-not-string', { entries: [['/home/horde/r', g.map((v, i) => i === 1 ? Number(v) : v)]], policy: 'trusted-admin-configured-v1' }],
    ['leading-zero', { entries: [['/home/horde/r', g.map((v, i) => i === 0 ? '0' + v : v)]], policy: 'trusted-admin-configured-v1' }],
    ['six-fields', { entries: [['/home/horde/r', g.slice(1)]], policy: 'trusted-admin-configured-v1' }],
    ['duplicate', { entries: [['/home/horde/r', g], ['/home/horde/r', g]], policy: 'trusted-admin-configured-v1' }],
    ['extra-key', { entries: [], policy: 'trusted-admin-configured-v1', x: 1 }],
    ['other-policy', { entries: [], policy: 'trusted-admin-v0' }],
    ['relative-path', { entries: [['home/horde/r', g]], policy: 'trusted-admin-configured-v1' }],
  ]
  for (const [name, doc] of bad) d[name] = await refuses(() => api.parseAttestation(enc(doc)))
  need(api.parseAttestation(attestRaw([['/home/horde/r', g]])).get('/home/horde/r')!.join() === g.join())
  return d
})
kase('ATTEST-X', 'Python bridge.attestation() bytes -> TS parseAttestation/makeChecked: accepted; 0020 vector drift or tampered entry refused', async () => {
  need(PY_ATTEST, 'no passing ATTEST-PY detail in ' + fakesOut)
  const a = PY_ATTEST!
  const raw = new TextEncoder().encode(a.raw)
  const parsed = api.parseAttestation(raw)
  for (const [p, v] of Object.entries(a.dirs)) need(parsed.get(p)?.join() === v.join(), 'entry ' + p)
  const toSt = (v: string[], extra: Partial<St> = {}): St => ({ dev: BigInt(v[0]!), ino: BigInt(v[1]!), mode: BigInt(v[2]!), uid: BigInt(v[3]!), gid: BigInt(v[4]!), ctimeNs: BigInt(v[5]!), mtimeNs: BigInt(v[6]!), nlink: 2n, size: 4096n, ...extra })
  const uid = BigInt(a.uid)
  function pyWorld(drift: Record<string, Partial<St>> = {}) {
    const nodes = new Map<string, { st: St; data?: Uint8Array }>()
    for (const [p, v] of Object.entries(a.dirs)) nodes.set(p, { st: { ...toSt(v), ...(drift[p] ?? {}) } })
    const l = a.leaf_stat
    nodes.set(a.leaf, { st: toSt(l, { nlink: BigInt(l[7]!), size: BigInt(l[8]!) }), data: new TextEncoder().encode(a.leaf_data) })
    const fds = new Map<number, string>(); let next = 10
    const fs = {
      constants: { O_RDONLY: 0, O_NOFOLLOW: 0x20000, O_DIRECTORY: 0x10000 },
      realpathSync(p: string) { return p },
      openSync(p: string, _f: number) { need(nodes.has(p), 'ENOENT ' + p); fds.set(++next, p); return next },
      fstatSync(fd: number, _o: { bigint: true }) { return stat(nodes.get(fds.get(fd)!)!.st) },
      lstatSync(p: string, _o: { bigint: true }) { return stat(nodes.get(p)!.st) },
      readFileSync(fd: number) { return nodes.get(fds.get(fd)!)!.data! },
      closeSync(fd: number) { need(fds.delete(fd), 'double close') },
    }
    return { fs: fs as unknown as api.FsLike, open: () => fds.size }
  }
  const w = pyWorld()
  const got = api.makeChecked(w.fs, uid, { value: parsed })(a.leaf)
  need(new TextDecoder().decode(got) === a.leaf_data && w.open() === 0, 'positive')
  const work = a.dirs['/home/horde/work']!
  need((BigInt(work[2]!) & 0o020n) === 0o020n && BigInt(work[1]!) > 2n ** 53n, 'fixture lacks a >2**53 0020 ancestor')
  const d: Record<string, string> = {}
  const drifted = pyWorld({ '/home/horde/work': { ctimeNs: BigInt(work[5]!) + 1n } })
  d['kernel-ctime+1ns'] = await refuses(() => api.makeChecked(drifted.fs, uid, { value: parsed })(a.leaf))
  const tampered = a.raw.replace(JSON.stringify(work), JSON.stringify(work.map((v, i) => i === 6 ? String(BigInt(v) + 1n) : v)))
  need(tampered !== a.raw, 'tamper not applied')
  const w2 = pyWorld()
  d['attested-mtime+1ns'] = await refuses(() => api.makeChecked(w2.fs, uid, { value: api.parseAttestation(new TextEncoder().encode(tampered)) })(a.leaf))
  return { entries: parsed.size, refused: d }
})
kase('SEALED-GEN', 'sealed-authority.generated.ts byte-equal to a fresh assemble.sealed_ts(authority.py); data-only module; all 7 kinds UNESTABLISHED', () => {
  need(mirror, 'mirror failed: ' + mirrorErr)
  const src = readFileSync(join(ROOT, 'sealed-authority.generated.ts'), 'utf-8')
  need(src === mirror.sealed_ts, 'generated module differs from fresh generation')
  need(!/\bimport\b/.test(src) && src.split('export ').length === 2, 'generated module is not data-only')
  const cat = api.SEALED_AUTHORITY
  need(cat.kinds.length === 7 && cat.kinds.every(k => cat.sealed[k]!.status === 'UNESTABLISHED' && cat.sealed[k]!.record_sha256 === null && cat.sealed[k]!.value === null))
  return { sha256: api.sha(src), kinds: cat.kinds }
})
kase('SEALED-PARITY', 'api.sealedGate and Python authority.gate agree with hand-derived outcomes on fake catalogues (kinds, record, shape, window edges, calendar, cross-checks)', () => {
  need(mirror && Array.isArray(mirror.gates) && mirror.gates.length === GATE_VECTORS.length, 'mirror gate outcomes missing: ' + mirrorErr)
  const d: Record<string, { ts: string; py: string }> = {}
  GATE_VECTORS.forEach(([name, sealed, now, purpose, expected], i) => {
    let clock = 0
    let ts: string
    try { api.sealedGate(catalogue(sealed), () => { clock++; return Date.parse(now) }, purpose); ts = 'ok' } catch (e) { ts = (e as Error).message }
    const py = mirror.gates[i] as string
    need(ts === expected, `${name}: ts ${ts} != ${expected}`)
    need(py === expected || (PY_DATE_VECTORS.has(name) && py === 'refused-other'), `${name}: py ${py} != ${expected}`)
    // The clock is consulted only once every kind and the window text have passed.
    need(clock === (expected === 'ok' || expected.startsWith('authority-unestablished:admission-window') || /-(version|facts)$/.test(expected) ? 1 : 0), `${name}: clock read ${clock}`)
    d[name] = { ts, py }
  })
  const sealed = establishedSealed()
  const adm = api.sealedGate(catalogue(sealed), () => Date.parse(IN), 'launch')
  need(adm.record_sha256 === api.admissionDigest(sealed.admission!.value) && adm.window_start_utc === SEALED_WINDOW.window_start_utc && adm.window_end_utc === SEALED_WINDOW.window_end_utc
    && adm.operator_python === FAKE_PY && adm.recovery_after_window_end === false && adm.argv_sha256.launch === H('4'))
  return d
})
kase('ARGV-PARITY', 'canonical argv bytes/sha, admission value digest and the four operator vectors: TS equals Python authority.py (NUL, lone surrogate, non-string, empty refuse in both); vectors use the generated catalogue', () => {
  need(mirror && Array.isArray(mirror.argvs) && Array.isArray(mirror.digests), 'mirror extras missing: ' + mirrorErr)
  const d: Record<string, unknown> = {}
  ARGV_PARITY.forEach((argv, i) => {
    let ts: string
    try { ts = api.sha(api.argvBytes(argv)) } catch (e) { ts = (e as Error).message }
    need(ts === mirror.argvs[i], `argv ${i}: ts ${ts} py ${mirror.argvs[i]}`)
    d['argv-' + i] = ts.startsWith('authority-') ? ts : ts.slice(0, 12)
  })
  need(mirror.argvs[0] === createHashHex(Buffer.from((ARGV_PARITY[0] as string[]).map(a => a + '\0').join(''), 'utf-8')), 'independent byte layout')
  DIGEST_PARITY.forEach((v, i) => { need(api.admissionDigest(v) === mirror.digests[i], `digest ${i}`); d['digest-' + i] = mirror.digests[i].slice(0, 12) })
  const cat = api.SEALED_AUTHORITY
  // sealed_ts serializes with sort_keys, so verbs arrive in key order; the table is compared whole.
  need(JSON.stringify(cat.operator.verbs) === JSON.stringify({ launch: { entry: 'native-launch.py', flag: '--launch-native' }, prepare: { entry: 'native-launch.py', flag: '--prepare-identity' },
    status: { entry: 'native-status.py', flag: '--read-only' }, stop: { entry: 'native-stop.py', flag: '--stop-recorded-only' } }) && JSON.stringify(cat.operator.outer_flags) === '["-I","-S","-B"]'
    && JSON.stringify(cat.operator.recovery_verbs) === '["status","stop"]', 'generated catalogue')
  for (const verb of Object.keys(cat.operator.verbs)) {
    const ts = api.operatorArgv(cat, VECTOR_FIXTURE.admission as api.Admission, ROOT, verb, VECTOR_FIXTURE.path, VECTOR_FIXTURE.pin)
    need(JSON.stringify(ts) === JSON.stringify(mirror.vectors[verb]), 'vector ' + verb)
    need(ts.length === 9 && ts[0] === FAKE_PY && ts[4] === ROOT + '/' + cat.operator.verbs[verb]!.entry && ts[5] === verb, 'shape ' + verb)
  }
  // Aliased or malformed inputs cannot even produce a canonical vector.
  const fx = VECTOR_FIXTURE, adm0 = fx.admission as api.Admission
  const construct: [string, api.Admission, string, unknown, unknown][] = [
    ['binding-alias', adm0, ROOT, '/home/horde//fake/binding.json', fx.pin], ['binding-dot', adm0, ROOT, '/home/horde/./fake/binding.json', fx.pin],
    ['binding-dotdot', adm0, ROOT, '/home/horde/x/../fake/binding.json', fx.pin], ['binding-relative', adm0, ROOT, 'fake/binding.json', fx.pin],
    ['binding-trailing-slash', adm0, ROOT, fx.path + '/', fx.pin], ['binding-non-string', adm0, ROOT, 7, fx.pin],
    ['python-alias', { ...adm0, operator_python: '/fake//dev2/python3' }, ROOT, fx.path, fx.pin], ['kit-root-alias', adm0, ROOT.replace('/', '//'), fx.path, fx.pin],
    ['pin-upper', adm0, ROOT, fx.path, fx.pin.toUpperCase()],
  ]
  for (const [name, adm, root, path, pin] of construct) {
    let got = 'ACCEPT'
    try { api.operatorArgv(cat, adm, root, 'launch', path, pin) } catch (e) { got = (e as Error).message }
    need(got === 'authority-unestablished:admission-argv', 'construct ' + name + ' ' + got)
    d['construct-' + name] = got
  }
  return d
})
// ---- main(): instrumented dependencies; every host/fs/clock/import/spawn touch is an event ----
type MainEvents = { deps: api.MainDeps; events: string[] }
function recorder(): MainEvents {
  const events: string[] = []
  const rec = (name: string) => (..._a: unknown[]): never => { events.push(name); throw new Error('recorded:' + name) }
  const watch = <T,>(name: string) => new Proxy({}, { get(_t, p) { events.push(name + '.' + String(p)); return rec(name + '.' + String(p) + '()') } }) as unknown as T
  return { events, deps: { now: rec('now'), fs: watch<api.FsLike>('fs'), getuid: rec('getuid'), execPath: rec('execPath'), env: rec('env'),
    importModule: rec('importModule'), spawn: rec('spawn'), publish: rec('publish'), timers: watch<api.Timers>('timers') } }
}
const MAIN_ARGS = ['/home/horde/fake/binding.json', H('a'), H('b')]
kase('MAIN-CLOSED', 'connected main() with the shipped sealed catalogue refuses authority-unestablished with ZERO clock/fs/uid/env/import/spawn/timer events; default deps refuse with no guard violation', async () => {
  const d: Record<string, unknown> = {}
  for (const [name, args] of [['valid-shape', MAIN_ARGS], ['empty-argv', []], ['garbage-argv', ['x', 'y', 'z', 'w']]] as const) {
    const r = recorder()
    const msg = await refuses(() => api.main([...args], r.deps))
    need(msg === 'authority-unestablished:semantics', name + ': ' + msg)
    need(r.events.length === 0, name + ' events: ' + r.events.join(','))
    d[name] = { refused: msg, events: r.events.length }
  }
  const before = violations.length
  d['default-deps'] = await refuses(() => api.main([...MAIN_ARGS]))
  need(d['default-deps'] === 'authority-unestablished:semantics' && violations.length === before, 'default deps: ' + d['default-deps'])
  return d
})
kase('MAIN-STATIC', 'native-api.ts: top-level imports are built-ins plus the generated data module; sealedGate is main\'s first statement; CLI entry passes argv only (no catalogue/flag override)', () => {
  const imports = NATIVE_API_SRC.split('\n').filter(l => l.startsWith('import '))
  need(JSON.stringify(imports) === JSON.stringify(["import { createHash } from 'node:crypto'", "import * as nodefs from 'node:fs'", "import { dirname, join } from 'node:path'",
    "import { pathToFileURL } from 'node:url'", "import { SEALED_AUTHORITY_JSON } from './sealed-authority.generated.ts'"]), 'imports: ' + imports.join(' | '))
  const body = NATIVE_API_SRC.split('export async function main(')[1]!.split('\n').slice(1).filter(l => !l.trim().startsWith('//'))
  need(body[0]!.trim() === "const admission = sealedGate(authority, () => deps.now(), 'launch')", 'first statement: ' + body[0])
  need(body[2]!.trim() === 'admitLaunch(authority, admission, ROOT, args[0], args[1])', 'launch admission must precede every read: ' + body[2])
  need(NATIVE_API_SRC.split('await main(').length === 2 && NATIVE_API_SRC.includes('process.exitCode = await main(process.argv.slice(2))'), 'entry call')
  need(!NATIVE_API_SRC.includes('windowOpen(binding'), 'binding-derived window remains')
  need(!NATIVE_API_SRC.includes('bindingAdmissionOk') && !NATIVE_API_SRC.includes('binding.admission'), 'binding admission back-reference remains')
  return { imports: imports.length }
})
type Nodes = Map<string, { st: St; data?: Uint8Array }>
function mainWorld(files: Record<string, Uint8Array>, times: string[], over: Record<string, Partial<St>> = {}, onOpen: (p: string, nodes: Nodes) => void = () => {}) {
  const events: string[] = []
  const nodes: Nodes = new Map([['/', { st: dir(2n, 0o755n) }]])
  let ino = 100n
  for (const [p, data] of Object.entries(files)) {
    let cur = ''
    for (const part of p.split('/').slice(1, -1)) { cur += '/' + part; if (!nodes.has(cur)) nodes.set(cur, { st: dir(++ino, 0o755n) }) }
    nodes.set(p, { st: { dev: 2049n, ino: ++ino, mode: 0o100600n, uid: UID, gid: UID, ctimeNs: 1n, mtimeNs: 1n, nlink: 1n, size: BigInt(data.length) }, data })
  }
  for (const [p, d] of Object.entries(over)) { need(nodes.has(p), 'no fixture node ' + p); nodes.get(p)!.st = { ...nodes.get(p)!.st, ...d } }
  const fds = new Map<number, string>(); let next = 10
  const rec = (name: string) => (..._a: unknown[]): never => { events.push(name); throw new Error('recorded:' + name) }
  const fs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 0x20000, O_DIRECTORY: 0x10000 },
    realpathSync(p: string) { return p },
    openSync(p: string, _f: number) { events.push('open:' + p); onOpen(p, nodes); need(nodes.has(p), 'ENOENT ' + p); fds.set(++next, p); return next },
    fstatSync(fd: number, _o: { bigint: true }) { return stat(nodes.get(fds.get(fd)!)!.st) },
    lstatSync(p: string, _o: { bigint: true }) { return stat(nodes.get(p)!.st) },
    readFileSync(fd: number) { return nodes.get(fds.get(fd)!)!.data! },
    closeSync(fd: number) { need(fds.delete(fd), 'double close') },
  }
  const deps: api.MainDeps = {
    now: () => { events.push('now'); need(times.length > 0, 'unexpected clock read'); return Date.parse(times.shift()!) },
    fs: fs as unknown as api.FsLike, getuid: () => { events.push('getuid'); return Number(UID) }, execPath: rec('execPath'), env: rec('env'),
    importModule: rec('importModule'), spawn: rec('spawn'), publish: rec('publish'), timers: { setTimeout: rec('setTimeout'), clearTimeout: rec('clearTimeout') },
  }
  return { deps, events, open: () => fds.size }
}
kase('WINDOW-ADMIT', 'main(): forward fixture (binding without admission ref -> pin -> four exact operator vectors -> catalogue); the launch vector recomputed from B/P and the SEALED operator Python admits; mutated B/P/interpreter/flags/hash refuse with only the gate clock read; the launch window ignores recovery=true', async () => {
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))
  const FAKE = '/home/horde/fake', NATIVE = FAKE + '/native.json', BOOT = FAKE + '/authority.json', B_PATH = MAIN_ARGS[0]!
  // The fake world has no old-kit directory, so the source-map read refuses at its parent's open.
  const SOURCE_INPUTS = join(ROOT, '../M-native-a53d8130-v2')
  const attest = attestRaw([]), nativeRaw = enc({ accepted: true, commit: api.COMMIT, source: api.SOURCE, output: FAKE + '/out', bindings: {} }), bootRaw = enc({ accepted: true })
  const bindingRaw = enc({ accepted: true, version: 2, native: { path: NATIVE, sha256: api.sha(nativeRaw) }, authority: { path: BOOT, sha256: api.sha(bootRaw) }, source_map_sha256: H('9') })
  const PIN = api.sha(bindingRaw), cat0 = api.SEALED_AUTHORITY
  const vectorsFor = (python: string, flags: string[] = cat0.operator.outer_flags, path = B_PATH, pin = PIN) => Object.fromEntries(Object.entries(cat0.operator.verbs).map(([verb, spec]) =>
    [verb, [python, ...flags, ROOT + '/' + spec.entry, verb, spec.flag, path, pin]]))
  const hashes = (vectors: Record<string, string[]>) => Object.fromEntries(Object.entries(vectors).map(([v, a]) => [v, api.sha(api.argvBytes(a))]))
  const good = hashes(vectorsFor(FAKE_PY))
  need(!new TextDecoder().decode(bindingRaw).includes('admission'), 'binding must not reference the admission')
  async function run(cat: api.SealedCatalogue, times: string[], path = B_PATH, pin = PIN) {
    const w = mainWorld({ [join(ROOT, 'helper-attestation.json')]: attest, [B_PATH]: bindingRaw, [NATIVE]: nativeRaw, [BOOT]: bootRaw }, times)
    const refused = await refuses(() => api.main([path, pin, api.sha(attest)], w.deps, cat))
    need(w.open() === 0, 'leaked fd')
    need(!w.events.some(e => ['importModule', 'spawn', 'publish', 'setTimeout', 'execPath', 'env'].includes(e)), 'effect beyond reads: ' + w.events.join(','))
    return { refused, events: w.events, nows: w.events.filter(e => e === 'now').length, nativeOpened: w.events.includes('open:' + NATIVE), sourceInputsOpened: w.events.includes('open:' + SOURCE_INPUTS) }
  }
  const d: Record<string, unknown> = {}
  const cat = catalogue(establishedSealed(() => {}, good))
  const pos = await run(cat, [IN, IN])
  need(pos.refused === 'ENOENT ' + SOURCE_INPUTS && pos.nativeOpened && pos.sourceInputsOpened && pos.nows === 2, 'positive control: ' + JSON.stringify(pos))
  d['positive-control'] = { refused: pos.refused, nows: pos.nows }
  const ARGV = 'authority-unestablished:admission-argv'
  const mutants: [string, api.SealedCatalogue, string, string][] = [
    ['binding-sha-other', cat, B_PATH, H('7')],
    ['binding-path-other', cat, FAKE + '/other.json', PIN],
    ['binding-path-alias', cat, '/home/horde//fake/binding.json', PIN],
    ['binding-path-relative', cat, 'fake/binding.json', PIN],
    ['sealed-interpreter-other', catalogue(establishedSealed(v => { v.admission.operator_python = '/fake/dev2/python3.12' }, good)), B_PATH, PIN],
    ['admitted-with-r63-flags', catalogue(establishedSealed(() => {}, hashes(vectorsFor(FAKE_PY, ['-I', '-B'])))), B_PATH, PIN],
    ['launch-hash-is-status', catalogue(establishedSealed(() => {}, { ...good, launch: good.status! })), B_PATH, PIN],
    ['admitted-other-binding', catalogue(establishedSealed(() => {}, hashes(vectorsFor(FAKE_PY, cat0.operator.outer_flags, B_PATH, H('8'))))), B_PATH, PIN],
  ]
  for (const [name, c, path, pin] of mutants) {
    const r = await run(c, [IN], path, pin)
    need(r.refused === ARGV && JSON.stringify(r.events) === '["now"]', name + ': ' + JSON.stringify(r))
    d[name] = r.refused
  }
  // The launch window never uses the recovery bit; a binding cannot reopen it.
  const expired = await run(catalogue(establishedSealed(v => { v.admission.recovery_after_window_end = true }, good)), [AFTER])
  need(expired.refused === 'authority-unestablished:admission-window' && JSON.stringify(expired.events) === '["now"]', 'expired: ' + JSON.stringify(expired))
  d['expired-recovery-true'] = { refused: expired.refused, events: expired.events }
  const closes = await run(catalogue(establishedSealed(v => { v.admission.recovery_after_window_end = true }, good)), [IN, END])
  need(closes.refused === 'native bridge refused; no retry' && closes.nativeOpened && !closes.sourceInputsOpened, 'mid-run close: ' + JSON.stringify(closes))
  d['window-closes-before-source-map-recovery-true'] = { refused: closes.refused, source_inputs_opened: closes.sourceInputsOpened }
  return d
})
kase('BOOTSTRAP-0020', 'main(): caller-owned 02770 ancestor of ROOT, and separately of the binding path, with its exact BigInt vector in the attestation reaches the source-map gate; missing/drifted/wrong-inode/0002 vectors, sha mismatch (refused before parse), malformed list, invalid leaf, leaf swapped or ancestor changed between bootstrap and full re-walk all refuse before the binding is opened', async () => {
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))
  const FAKE = '/home/horde/fake', NATIVE = FAKE + '/native.json', BOOT = FAKE + '/authority.json', B_PATH = MAIN_ARGS[0]!
  const ATTEST = join(ROOT, 'helper-attestation.json'), UP = dirname(ROOT), SOURCE_INPUTS = join(ROOT, '../M-native-a53d8130-v2')
  const nativeRaw = enc({ accepted: true, commit: api.COMMIT, source: api.SOURCE, output: FAKE + '/out', bindings: {} }), bootRaw = enc({ accepted: true })
  const bindingRaw = enc({ accepted: true, version: 2, native: { path: NATIVE, sha256: api.sha(nativeRaw) }, authority: { path: BOOT, sha256: api.sha(bootRaw) }, source_map_sha256: H('9') })
  const PIN = api.sha(bindingRaw), cat0 = api.SEALED_AUTHORITY, spec = cat0.operator.verbs.launch!
  const launchVector = [FAKE_PY, ...cat0.operator.outer_flags, ROOT + '/' + spec.entry, 'launch', spec.flag, B_PATH, PIN]
  const cat = catalogue(establishedSealed(() => {}, { prepare: H('3'), launch: api.sha(api.argvBytes(launchVector)), status: H('5'), stop: H('6') }))
  // Caller-owned setgid 0020 directories whose inode and timestamps exceed 2**53.
  const G_UP: St = { dev: 2049n, ino: 2n ** 53n + 101n, mode: 0o042770n, uid: UID, gid: 2001n, ctimeNs: 1700000000123456789n, mtimeNs: 1700000000987654321n, nlink: 3n, size: 4096n }
  const G_FAKE: St = { ...G_UP, ino: 2n ** 53n + 103n, ctimeNs: 1700000000222222229n, mtimeNs: 1700000000333333331n }
  const PRIVATE: Partial<St> = { mode: 0o040700n, uid: UID, gid: UID }
  const UP_GOOD = attestRaw([[UP, vec(G_UP)]])
  type Run = { attest: Uint8Array; pin?: string; over?: Record<string, Partial<St>>; onOpen?: (p: string, nodes: Nodes) => void; times?: string[] }
  async function run(o: Run) {
    const w = mainWorld({ [ATTEST]: o.attest, [B_PATH]: bindingRaw, [NATIVE]: nativeRaw, [BOOT]: bootRaw }, o.times ?? [IN, IN], { [ROOT]: PRIVATE, ...o.over }, o.onOpen)
    const refused = await refuses(() => api.main([B_PATH, PIN, o.pin ?? api.sha(o.attest)], w.deps, cat))
    need(w.open() === 0, 'leaked fd')
    need(!w.events.some(e => ['importModule', 'spawn', 'publish', 'setTimeout', 'execPath', 'env'].includes(e)), 'effect beyond reads: ' + w.events.join(','))
    return { refused, nows: count(w.events, 'now'), attestOpens: count(w.events, 'open:' + ATTEST), walks: count(w.events, 'open:/'), bindingOpened: w.events.includes('open:' + B_PATH),
      nativeOpened: w.events.includes('open:' + NATIVE), sourceInputsOpened: w.events.includes('open:' + SOURCE_INPUTS), firstOpen: w.events.find(e => e.startsWith('open:')) }
  }
  const d: Record<string, unknown> = {}
  const positives: [string, Run, string, St][] = [
    ['root-ancestor', { attest: UP_GOOD, over: { [UP]: G_UP } }, UP, G_UP],
    ['binding-ancestor', { attest: attestRaw([[FAKE, vec(G_FAKE)]]), over: { [FAKE]: G_FAKE } }, FAKE, G_FAKE],
  ]
  for (const [name, o, where, st] of positives) {
    const r = await run(o)
    need(r.refused === 'ENOENT ' + SOURCE_INPUTS && r.walks >= 3 && r.bindingOpened && r.nativeOpened && r.sourceInputsOpened && r.nows === 2 && r.attestOpens === 2, name + ': ' + JSON.stringify(r))
    d['positive-' + name] = { refused: r.refused, nows: r.nows, attest_reads: r.attestOpens, dir: where, vector: vec(st) }
  }
  const NOT = 'native bridge refused; no retry'
  const up = vec(G_UP), bump = (i: number, by = 1n) => up.map((v, j) => j === i ? String(BigInt(v) + by) : v)
  const trap = (x: bigint) => { for (let k = 1n; k <= 1024n; k++) for (const y of [x + k, x - k]) if (Number(y) === Number(x)) return String(y); throw new Error('no trap') }
  const ctimeTrap = trap(G_UP.ctimeNs), inoTrap = trap(G_UP.ino)
  need(Number(ctimeTrap) === Number(G_UP.ctimeNs) && Number(inoTrap) === Number(G_UP.ino), 'precision trap not constructed')
  const malformed = enc({ entries: [[UP, up.map((v, i) => i === 1 ? Number(v) : v)]], policy: 'trusted-admin-configured-v1' })
  const nthOpen = (path: string, n: number, change: (st: St) => Partial<St>) => { let seen = 0; return (p: string, nodes: Nodes) => { if (p === path && ++seen === n) nodes.get(p)!.st = { ...nodes.get(p)!.st, ...change(nodes.get(p)!.st) } } }
  // [name, run, expected refusal (null: any), attestation leaf opens, ancestor walks begun ('/' opens)]
  const negatives: [string, Run, string | null, number, number][] = [
    ['missing-vector', { attest: attestRaw([[FAKE, vec(G_FAKE)]]), over: { [UP]: G_UP } }, NOT, 1, 1],
    ['empty-list', { attest: attestRaw([]), over: { [UP]: G_UP } }, NOT, 1, 1],
    ['ctime+1ns', { attest: attestRaw([[UP, bump(5)]]), over: { [UP]: G_UP } }, NOT, 1, 1],
    ['mtime+1ns', { attest: attestRaw([[UP, bump(6)]]), over: { [UP]: G_UP } }, NOT, 1, 1],
    ['ctime>2**53-number-equal', { attest: attestRaw([[UP, up.map((v, i) => i === 5 ? ctimeTrap : v)]]), over: { [UP]: G_UP } }, NOT, 1, 1],
    ['wrong-inode>2**53-number-equal', { attest: attestRaw([[UP, up.map((v, i) => i === 1 ? inoTrap : v)]]), over: { [UP]: G_UP } }, NOT, 1, 1],
    ['0002-ancestor-listed', { attest: attestRaw([[UP, vec({ ...G_UP, mode: 0o042772n })]]), over: { [UP]: { ...G_UP, mode: 0o042772n } } }, NOT, 0, 1],
    ['sha-mismatch-before-parse', { attest: new TextEncoder().encode('{'), pin: api.sha(UP_GOOD), over: { [UP]: G_UP } }, NOT, 1, 1],
    ['malformed-list', { attest: malformed, over: { [UP]: G_UP } }, NOT, 1, 1],
    ['malformed-json', { attest: new TextEncoder().encode('{'), over: { [UP]: G_UP } }, null, 1, 1],
    ['leaf-nlink2', { attest: UP_GOOD, over: { [UP]: G_UP, [ATTEST]: { nlink: 2n } } }, NOT, 1, 1],
    ['leaf-mode-0620', { attest: UP_GOOD, over: { [UP]: G_UP, [ATTEST]: { mode: 0o100620n } } }, NOT, 1, 1],
    ['leaf-other-uid', { attest: UP_GOOD, over: { [UP]: G_UP, [ATTEST]: { uid: UID + 1n } } }, NOT, 1, 1],
    ['leaf-not-regular', { attest: UP_GOOD, over: { [UP]: G_UP, [ATTEST]: { mode: 0o040600n } } }, NOT, 1, 1],
    ['leaf-swapped-between-reads', { attest: UP_GOOD, over: { [UP]: G_UP }, onOpen: nthOpen(ATTEST, 2, st => ({ ino: st.ino + 1000n })) }, NOT, 2, 2],
    ['ancestor-changed-before-rewalk', { attest: UP_GOOD, over: { [UP]: G_UP }, onOpen: nthOpen(UP, 2, st => ({ ctimeNs: st.ctimeNs + 1n })) }, NOT, 1, 2],
  ]
  for (const [name, o, expected, opens, walks] of negatives) {
    const r = await run({ ...o, times: [IN] })
    need((expected === null || r.refused === expected) && !r.bindingOpened && r.nows === 1 && r.attestOpens === opens && r.walks === walks, name + ': ' + JSON.stringify(r))
    d[name] = { refused: r.refused, attest_reads: r.attestOpens, walks: r.walks }
  }
  // Same malformed bytes: pinned, they reach the parser (JSON error); unpinned they refuse with NOT, so the sha is checked before parse.
  need((d['malformed-json'] as { refused: string }).refused !== NOT, 'malformed json did not reach the parser')
  return d
})// ---- makeHandshake (the composition main() installs) over fake spawn/publish/timers ----
function hsHarness(publish?: api.Publish) {
  const c = fakeChild(), t = fakeTimers(), s = fakeSend(), spawned: { cmd: string[]; opts: api.SpawnOptions }[] = []
  const hs = api.makeHandshake({ spawn: (cmd, opts) => { spawned.push({ cmd, opts }); return c.child }, publish: publish ?? s.send, timers: t, ssh: '/fake/ssh', env: () => ({ HOME: '/fake/home', SSH_AUTH_SOCK: undefined }) })
  return { c, t, s, spawned, hs }
}
const HS_ARGV = ['ssh', 'gmahoney-test2', 'FAKE-BRIDGED-COMMAND']
kase('S2-HANDSHAKE', 'makeHandshake: one spawn with exact ssh argv/stdio; frame1/GO1 -> frame2/GO2 -> exit; single 90 s timer; expiry at each stage sends one SIGTERM and never succeeds; stdin ends once', async () => {
  const d: Record<string, unknown> = {}
  {
    const h = hsHarness()
    const p = h.hs(HS_ARGV, REMOTE)
    need(h.spawned.length === 1 && JSON.stringify(h.spawned[0]!.cmd) === JSON.stringify(['/fake/ssh', ...api.SSH_OPTIONS, 'gmahoney-test2', 'FAKE-BRIDGED-COMMAND']), 'argv')
    const o = h.spawned[0]!.opts
    need(o.stdin === 'pipe' && o.stdout === 'pipe' && o.stderr === 'ignore' && o.env.HOME === '/fake/home', 'opts')
    h.c.push(F1); await tick(); h.c.push(F2); await tick(); h.c.close(); h.c.exit(0)
    const r = await p
    need(r.code === 0 && JSON.stringify(h.c.log) === '["write:GO","write:GO2","end"]' && JSON.stringify(h.t.ms) === '[90000]' && h.t.cleared === 1, 'success: ' + h.c.log.join(','))
    d.success = { log: h.c.log, timers: h.t.ms }
  }
  for (const at of ['frame1', 'go1-frame2', 'go2-exit'] as const) {
    const h = hsHarness()
    let settled = 'pending'
    const p = h.hs(HS_ARGV, REMOTE); p.then(() => { settled = 'success' }, e => { settled = 'refused:' + (e as Error).message })
    if (at !== 'frame1') { h.c.push(F1); await tick() }
    if (at === 'go2-exit') { h.c.push(F2); await tick() }
    const acks = h.s.sent.length
    h.t.fire(); await tick()
    if (at === 'frame1') h.c.push(F1)
    if (at === 'go1-frame2') h.c.push(F2)
    await tick(); h.c.close(); h.c.exit(0); await tick()
    need(settled.startsWith('refused:') && settled.includes('uncertain'), at + ': ' + settled)
    need(h.s.sent.length === acks && count(h.c.log, 'kill:SIGTERM') === 1 && count(h.c.log, 'end') === 1 && h.spawned.length === 1 && JSON.stringify(h.t.ms) === '[90000]', at + ': ' + h.c.log.join(','))
    d[at] = { log: h.c.log, result: settled }
  }
  return d
})
kase('S2-PUBLISH', 'publish failure: at frame 1 no GO is written; at frame 2 GO1 only, no GO2; refusal, stdin ends once, timer cleared; publish() over fake fd 3/4 checks the exact ack', async () => {
  const d: Record<string, unknown> = {}
  for (const failAt of [0, 1]) {
    const s = fakeSend()
    const h = hsHarness((line, index) => { if (index === failAt) throw new Error('publish write/fsync failed'); return s.send(line, index) })
    const refusal = refuses(() => h.hs(HS_ARGV, REMOTE)) // handler attached before the failing frame arrives
    h.c.push(F1); await tick()
    if (failAt === 1) { h.c.push(F2); await tick() }
    const msg = await refusal
    need(msg === 'publish write/fsync failed', 'message ' + msg)
    const expect = failAt === 0 ? '["end"]' : '["write:GO","end"]'
    need(JSON.stringify(h.c.log) === expect && h.t.cleared === 1, `fail@${failAt}: ` + h.c.log.join(','))
    d['fail-at-frame' + (failAt + 1)] = { log: h.c.log, refused: msg }
  }
  const io = (ack: string) => { const ops: string[] = []; return { ops, io: { writeSync(fd: number, data: string) { ops.push('write:' + fd); return Buffer.byteLength(data) },
    readSync(fd: number, buf: Buffer, off: number, _len: number, _pos: null) { ops.push('read:' + fd); return buf.write(ack, off) } } } }
  const good = io(`GO ${api.sha(F1)}\n`)
  need(api.publish(F1, 0, good.io) === `GO ${api.sha(F1)}\n` && JSON.stringify(good.ops) === '["write:3","read:4"]', 'publish positive')
  const wrongIndex = io(`GO ${api.sha(F2)}\n`), wrongSha = io(`GO2 ${H('0')}\n`)
  d['publish-ack-wrong-kind'] = await refuses(() => api.publish(F2, 1, wrongIndex.io))
  d['publish-ack-wrong-sha'] = await refuses(() => api.publish(F2, 1, wrongSha.io))
  return d
})
kase('F30-compose', 'main() installs makeHandshake({spawn, publish, timers}) from its deps; makeHandshake is the tested capped(handshake(..., alive)) form; the only Bun.spawn is realDeps()', () => {
  const composition = 'return capped(alive => handshake(child, remote, d.publish, alive), child, d.timers)'
  need(NATIVE_API_SRC.split(composition).length === 2, 'makeHandshake composition changed')
  need(NATIVE_API_SRC.split('handshake: makeHandshake({').length === 2 && NATIVE_API_SRC.includes('spawn: deps.spawn, publish: deps.publish, timers: deps.timers,'), 'main composition changed')
  need(NATIVE_API_SRC.split('Bun.spawn(').length === 2 && NATIVE_API_SRC.includes('spawn: (cmd, opts) => Bun.spawn(cmd, opts),'), 'expected exactly one Bun.spawn, in realDeps()')
  need(NATIVE_API_SRC.split('CAP_MS').length === 3 && NATIVE_API_SRC.includes('export const CAP_MS = 90000'), '90 s cap')
  return { composition, untested: ['real Bun.spawn child', 'publish() over the real fds 3/4', 'globalThis timers'] }
})

for (const [id, label, fn] of cases) {
  try { results.push({ id, label, ok: true, detail: await fn() }) }
  catch (e) { results.push({ id, label, ok: false, error: String((e as Error).message ?? e) }) }
}
const report = { checker: 'check-adapter.ts', credit: 'none (fakes)', mirror_error: mirrorErr || null, cases: results, violations: violations.length, violation_list: violations }
const body = JSON.stringify(report, null, 1) + '\n'
writeFileSync(join(out, 'adapter-result.json'), body, { flag: 'wx' })
process.stdout.write(body)
process.exitCode = results.every(r => r.ok) && violations.length === 0 ? 0 : 1
