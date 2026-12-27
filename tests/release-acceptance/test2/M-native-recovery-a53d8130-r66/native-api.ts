/** Exact original API composition (R64). Imports only built-ins and the kit's generated sealed
 * authority data until main's sealed gate passes. */
import { createHash } from 'node:crypto'
import * as nodefs from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SEALED_AUTHORITY_JSON } from './sealed-authority.generated.ts'

export const COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
export const MODEL = 'gpt-6.1-sol'
export const TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
export const SOURCE = '/home/horde/projects/claude-slack-channel-bots-project/claude-slack-channel-bots-main'
export const ROOT = dirname(new URL(import.meta.url).pathname)
export const CAP_MS = 90000
export const CLASSES = ['native_base', 'ci_direct', 'heavy_direct', 'heavy_base_builder'] as const
type Answer = { code: number; text: string }
type Transfer = { call(argv: string[], input?: Uint8Array): Promise<Answer> }
export function need(ok: unknown): asserts ok { if (!ok) throw new Error('native bridge refused; no retry') }
export function word(s: string): string { return `'${s.replaceAll("'", "'\\''")}'` }
export function sha(s: string | Uint8Array): string { return createHash('sha256').update(s).digest('hex') }
export function original(remote: string): { runner: string; launch: string } {
  need(new RegExp(`^cscb-sched-lanes/${COMMIT}-[a-f0-9]{16}$`).test(remote))
  const runner = `umask 022; export PATH="$HOME/.local/bin:$PATH"; exec bun "$HOME/${remote}/kit/scripts/sched-lanes/collab1-remote.ts" "$HOME/${remote}" ${COMMIT} ${MODEL} scripts/ci-run.ts "$(date -u +%Y%m%dt%H%M%Sz)-slcodex1"`
  return { runner, launch: `chmod -R u=rwX,go=rX ${word(remote + '/kit')} && (umask 077; nohup bash -lc ${word(runner)} >${word(remote + '/launch.log')} 2>&1 </dev/null &)` }
}
/** dev2's approved public per-class cwd map; no env value. */
export function publicClasses(remote: string): string {
  const classes: Record<string, { cwd: string }> = {}
  for (const name of CLASSES) classes[name] = { cwd: `/home/horde/${remote}/tree` }
  return Buffer.from(JSON.stringify({ classes })).toString('base64')
}
export function bridged(remote: string, command: string, prologue: string): string {
  const expected = original(remote)
  need(command === expected.launch && expected.runner.split('exec bun ').length === 2)
  // The original shell still expands the same original date expression ONCE.
  const runner = expected.runner.replace('exec bun ', `exec python3 -I -S -B -c ${word(prologue)} ${word(publicClasses(remote))} bun `)
  return `chmod -R u=rwX,go=rX ${word(remote + '/kit')} && (umask 077; nohup bash -lc ${word(runner)} 3>&1 4<&0 >${word(remote + '/launch.log')} 2>&1 </dev/null &)`
}
export type BridgeDeps = {
  state(): { commit: string; remote: string; phase: string; treeHash: string }
  prologue: string
  handshake(argv: string[], remote: string): Promise<Answer>
}
export function makeTransfer(plain: Transfer, deps: BridgeDeps): Transfer {
  let launched = false
  return { async call(argv, input) {
    if (argv[0] === 'ssh' && argv[1] === 'gmahoney-test2' && argv.length === 3 && argv[2]!.startsWith('chmod -R ')) {
      need(!launched && input === undefined)
      const state = deps.state()
      need(state.commit === COMMIT && state.phase === 'starting' && /^[a-f0-9]{64}$/.test(state.treeHash))
      const changed = bridged(state.remote, argv[2]!, deps.prologue)
      launched = true // a lost reply NEVER permits another dispatch
      return deps.handshake([argv[0]!, argv[1]!, changed], state.remote)
    }
    return plain.call(argv, input) // original archive/SCP/scan/collect untouched
  } }
}
export async function runAPI(api: { operatorTransport(): Transfer; runCollabPart(args: string[], transfer: Transfer, source: string): Promise<number> }, output: string, deps: BridgeDeps): Promise<number> {
  return api.runCollabPart([COMMIT, '--output', output], makeTransfer(api.operatorTransport(), deps), SOURCE)
}

// ---- helper-attestation identity vectors: canonical decimal strings, BigInt only ----
export type Attestation = Map<string, string[]>
const DECIMAL = /^(0|[1-9][0-9]*)$/
export function parseAttestation(raw: Uint8Array): Attestation {
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  need(doc && doc.policy === 'trusted-admin-configured-v1' && Array.isArray(doc.entries) && Object.keys(doc).length === 2)
  const out: Attestation = new Map()
  for (const entry of doc.entries) {
    need(Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && entry[0].startsWith('/'))
    need(Array.isArray(entry[1]) && entry[1].length === 7 && entry[1].every((v: unknown) => typeof v === 'string' && DECIMAL.test(v)))
    need(!out.has(entry[0])); out.set(entry[0], entry[1])
  }
  return out
}
type Big = { dev: bigint; ino: bigint; mode: bigint; uid: bigint; gid: bigint; ctimeNs: bigint; mtimeNs: bigint; nlink: bigint; size: bigint; isFile(): boolean; isDirectory(): boolean }
export function sameVector(vector: string[], st: Big): boolean {
  const fields = [st.dev, st.ino, st.mode, st.uid, st.gid, st.ctimeNs, st.mtimeNs]
  return vector.length === 7 && fields.every((f, i) => typeof f === 'bigint' && DECIMAL.test(vector[i]!) && BigInt(vector[i]!) === f)
}
export type FsLike = {
  realpathSync(p: string): string
  openSync(p: string, flags: number): number
  fstatSync(fd: number, opts: { bigint: true }): Big
  lstatSync(p: string, opts: { bigint: true }): Big
  readFileSync(fd: number): Uint8Array
  closeSync(fd: number): void
  constants: { O_RDONLY: number; O_NOFOLLOW: number; O_DIRECTORY: number }
}
/** 0002 anywhere refuses; every 0020 directory is handed to ``groupWritable``, which decides. */
function walkAncestors(path: string, fs: FsLike, groupWritable: (dir: string, st: Big) => void): void {
  const parts = path.split('/').slice(1, -1)
  const dirs = ['/']; let current = ''
  for (const part of parts) { need(part !== '' && part !== '.' && part !== '..'); current += '/' + part; dirs.push(current) }
  for (const dir of dirs) {
    const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
    try {
      const st = fs.fstatSync(fd, { bigint: true })
      need(st.isDirectory() && !(st.mode & 0o002n))
      if (st.mode & 0o020n) groupWritable(dir, st)
    } finally { fs.closeSync(fd) }
  }
}
/** 0002 anywhere refuses; a 0020 ancestor passes only if equal to a fresh helper entry. */
export function ancestorsOk(path: string, attest: Attestation | null, fs: FsLike): void {
  walkAncestors(path, fs, (dir, st) => { const v = attest?.get(dir); need(v !== undefined && sameVector(v, st)) })
}
type Leaf = { raw: Uint8Array; dev: bigint; ino: bigint }
function checkedRead(fs: FsLike, uid: bigint, path: string, bound: number, tool: boolean, ancestors: (path: string) => void): Leaf {
  need(fs.realpathSync(path) === path)
  ancestors(path)
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const st = fs.fstatSync(fd, { bigint: true })
    need(st.isFile() && (tool ? st.nlink >= 1n : st.nlink === 1n) && (st.uid === uid || tool && st.uid === 0n) && st.size <= BigInt(bound) && !(st.mode & 0o022n))
    const raw = fs.readFileSync(fd), after = fs.fstatSync(fd, { bigint: true }), named = fs.lstatSync(path, { bigint: true })
    need(raw.length <= bound && st.ino === after.ino && st.dev === after.dev && st.ino === named.ino && st.dev === named.dev && st.mtimeNs === after.mtimeNs && st.ctimeNs === after.ctimeNs)
    return { raw, dev: st.dev, ino: st.ino }
  } finally { fs.closeSync(fd) }
}
export function makeChecked(fs: FsLike, uid: bigint, attestRef: { value: Attestation | null }) {
  return function checked(path: string, bound = 1048576, tool = false): Uint8Array {
    return checkedRead(fs, uid, path, bound, tool, p => ancestorsOk(p, attestRef.value, fs)).raw
  }
}
/** The attestation's own first read. Its 0020 ancestors cannot be judged before the list exists, so this
 * walk only COLLECTS their vectors (0002 and every strict leaf rule still refuse). Nothing is accepted
 * until the parent-pinned sha matches before parsing, every collected vector equals its listed entry,
 * and an ordinary checked() re-walk against the parsed list returns the same sha and leaf (dev, ino). */
export function bootstrapAttestation(fs: FsLike, uid: bigint, path: string, pinned: string): Attestation {
  const seen = new Map<string, Big>()
  const first = checkedRead(fs, uid, path, 1048576, false, p => walkAncestors(p, fs, (dir, st) => { need(!seen.has(dir)); seen.set(dir, st) }))
  need(sha(first.raw) === pinned)
  const attest = parseAttestation(first.raw)
  for (const [dir, st] of seen) { const v = attest.get(dir); need(v !== undefined && sameVector(v, st)) }
  const full = checkedRead(fs, uid, path, 1048576, false, p => ancestorsOk(p, attest, fs))
  need(sha(full.raw) === pinned && full.dev === first.dev && full.ino === first.ino)
  return attest
}
export type ControlIO = { writeSync(fd: number, data: string): number; readSync(fd: number, buffer: Buffer, offset: number, length: number, position: null): number }
export function publish(line: string, index: number, io: ControlIO = nodefs as unknown as ControlIO): string {
  need(Buffer.byteLength(line) <= 8192 && line.endsWith('\n') && line.split('\n').length === 2)
  need(io.writeSync(3, line) === Buffer.byteLength(line))
  const response = Buffer.alloc(128), count = io.readSync(4, response, 0, response.length, null)
  const ack = response.subarray(0, count).toString()
  need(ack === `${index === 0 ? 'GO' : 'GO2'} ${sha(line)}\n`)
  return ack
}
type Child = { stdout: ReadableStream<Uint8Array>; stdin: { write(data: string): unknown; end(): unknown }; exited: Promise<number> }
/** Two frames, two durable ACKs; stdin stays open through GO2 and ends exactly once. */
export async function handshake(child: Child, remote: string, send: (line: string, index: number) => string = publish, alive: () => boolean = () => true): Promise<Answer> {
  const reader = child.stdout.getReader(); let buffer = '', frames = 0, ended = false
  const end = () => { if (!ended) { ended = true; child.stdin.end() } }
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += new TextDecoder('utf-8', { fatal: true }).decode(chunk.value)
      need(Buffer.byteLength(buffer) <= 8192)
      const at = buffer.indexOf('\n')
      if (at >= 0) {
        need(frames < 2 && at === buffer.length - 1)
        const frame = JSON.parse(buffer)
        if (frames === 0) need(frame.type === 'remote-exec-ready' && frame.root === '/home/horde/' + remote)
        else need(frame.type === 'context-qualification' && frame.schema === 'r63-context-frame-v1')
        need(alive()) // a frame arriving after the cap expired never earns a GO
        const ack = send(buffer, frames) // parent writes/fsyncs BEFORE returning GO/GO2
        child.stdin.write(ack); frames++; buffer = ''
        if (frames === 2) end()
      }
    }
    need(frames === 2 && buffer === '' && await child.exited === 0)
    return { code: 0, text: '' }
  } finally { end(); reader.releaseLock() }
}
export type Timers = { setTimeout(f: () => void, ms: number): unknown; clearTimeout(t: unknown): void }
/** The single unchanged 90 s cap over the whole two-frame handshake; never reset. */
export async function capped(start: (alive: () => boolean) => Promise<Answer>, child: { kill(sig: 'SIGTERM'): unknown }, timers: Timers = globalThis as unknown as Timers): Promise<Answer> {
  let timer: unknown, expired = false
  try {
    return await Promise.race([start(() => !expired), new Promise<never>((_, reject) => { timer = timers.setTimeout(() => { expired = true; child.kill('SIGTERM'); reject(new Error('handshake uncertain; no retry')) }, CAP_MS) })])
  } finally { if (timer !== undefined) timers.clearTimeout(timer) }
}

// ---- sealed authority: generated from authority.py; mirrors authority.gate ----
type Entry = { status: unknown; record_sha256: unknown; value: unknown }
export type OperatorCatalogue = { outer_flags: string[]; recovery_verbs: string[]; verbs: Record<string, { entry: string; flag: string }> }
export type SealedCatalogue = { admission_keys: string[]; capsule_authority_kinds: string[]; established: string; kinds: string[]; operator: OperatorCatalogue; sealed: Record<string, Entry>; semantic_items: string[] }
export const SEALED_AUTHORITY: SealedCatalogue = JSON.parse(SEALED_AUTHORITY_JSON)
export type Admission = { record_sha256: string; argv_sha256: Record<string, string>; mi_reference: string; operator_python: string; recovery_after_window_end: boolean; window_start_utc: string; window_end_utc: string }
const HEX = /^[0-9a-f]{64}$/
const ISO = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/
function gateNeed(ok: unknown, kind: string): asserts ok { if (!ok) throw new Error('authority-unestablished:' + kind) }
const str = (v: unknown): v is string => typeof v === 'string'
const hex = (v: unknown) => str(v) && HEX.test(v)
const abs = (v: unknown) => str(v) && v.startsWith('/') && !v.includes('\0') && !v.split('/').includes('..') && [...v].length <= 4095
/** authority._canon: absolute, normalized (no empty/'.'/'..' segment), NUL-free; aliases refuse. */
const canon = (v: unknown): v is string => str(v) && v.startsWith('/') && !v.includes('\0') && [...v].length <= 4095
  && (v === '/' || v.slice(1).split('/').every(s => s !== '' && s !== '.' && s !== '..'))
const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === new Set(keys).size && keys.every(k => Object.hasOwn(v, k))
/** Strict UTC second: the text must round-trip, so calendar rollovers and leap seconds refuse. */
function isoMs(text: unknown): number {
  gateNeed(str(text) && ISO.test(text), 'admission')
  const ms = Date.parse(text)
  gateNeed(Number.isFinite(ms) && new Date(ms).toISOString() === text.slice(0, 19) + '.000Z', 'admission')
  return ms
}
const VALUE: Record<string, (v: unknown, cat: SealedCatalogue) => boolean> = {
  semantics: (v, cat) => exact(v, ['client_version', ...cat.semantic_items]) && str(v.client_version) && cat.semantic_items.every(k => v[k] === true),
  current_facts: v => exact(v, ['client_sha256', 'client_version', 'socket', 'run_bound', 'observed_utc']) && hex(v.client_sha256) && abs(v.socket)
    && v.run_bound === true && str(v.client_version) && str(v.observed_utc) && ISO.test(v.observed_utc),
  admission: (v, cat) => exact(v, cat.admission_keys) && exact(v.argv_sha256, Object.keys(cat.operator.verbs))
    && Object.values(v.argv_sha256).every(hex) && hex(v.mi_reference) && canon(v.operator_python) && typeof v.recovery_after_window_end === 'boolean',
  interpreter: v => exact(v, ['path', 'sha256']) && abs(v.path) && hex(v.sha256),
  socket: v => exact(v, ['path']) && abs(v.path),
  client: v => exact(v, ['package', 'path', 'sha256', 'version']) && v.path === '/usr/bin/docker' && hex(v.sha256) && str(v.package) && str(v.version),
  capsule_trust: (v, cat) => exact(v, cat.capsule_authority_kinds) && Object.values(v).every(t =>
    typeof t === 'object' && t !== null && !Array.isArray(t) && Object.keys(t).length > 0 && Object.entries(t).every(([a, b]) => hex(a) && hex(b))),
}
/** Python json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=True) over JSON values
 * whose numbers are safe integers (floats refuse: their Python repr differs). */
export function canonicalJson(v: unknown): string {
  if (v === null) return 'null'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') { gateNeed(Number.isSafeInteger(v), 'admission'); return String(v) }
  if (typeof v === 'string') return JSON.stringify(v).replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']'
  gateNeed(typeof v === 'object' && v !== null, 'admission')
  return '{' + Object.keys(v).sort().map(k => canonicalJson(k) + ':' + canonicalJson((v as Record<string, unknown>)[k])).join(',') + '}'
}
/** authority.admission_digest: the admission entry's record_sha256. */
export function admissionDigest(value: unknown): string { return sha(canonicalJson(value)) }
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
/** authority.argv_bytes: NUL-joined UTF-8 plus trailing NUL; NUL, non-strings and non-UTF-8 refuse. */
export function argvBytes(argv: unknown): Uint8Array {
  gateNeed(Array.isArray(argv) && argv.length > 0 && argv.every(a => str(a) && !a.includes('\0') && !LONE_SURROGATE.test(a)), 'admission-argv')
  return Buffer.from((argv as string[]).map(a => a + '\0').join(''), 'utf-8')
}
/** authority.operator_argv: the exact canonical operator command for one verb. */
export function operatorArgv(cat: SealedCatalogue, adm: Admission, kitRoot: string, verb: string, bindingPath: unknown, bindingSha: unknown): string[] {
  gateNeed(str(verb) && Object.hasOwn(cat.operator.verbs, verb), 'admission-argv')
  gateNeed(canon(adm.operator_python) && canon(kitRoot) && kitRoot !== '/' && canon(bindingPath) && hex(bindingSha), 'admission-argv')
  const spec = cat.operator.verbs[verb]!
  return [adm.operator_python, ...cat.operator.outer_flags, kitRoot + '/' + spec.entry, verb, spec.flag, bindingPath, bindingSha as string]
}
/** authority.admit_launch: recompute the approved operator LAUNCH vector from B/P and the SEALED operator Python. */
export function admitLaunch(cat: SealedCatalogue, adm: Admission, kitRoot: string, bindingPath: unknown, bindingSha: unknown): void {
  gateNeed(sha(argvBytes(operatorArgv(cat, adm, kitRoot, 'launch', bindingPath, bindingSha))) === adm.argv_sha256.launch, 'admission-argv')
}
/** Refuses unless every sealed kind is ESTABLISHED and valid, the admission value digest matches
 * and the SEALED window rule for ``purpose`` holds (status/stop may outlive the end only when MI
 * sealed recovery_after_window_end=true). The clock is consulted only after every kind has passed. */
export function sealedGate(cat: SealedCatalogue, now: () => number, purpose: string): Admission {
  gateNeed(str(purpose) && Object.hasOwn(cat.operator.verbs, purpose), 'purpose')
  const auth = cat.sealed
  gateNeed(exact(auth, cat.kinds), 'shape')
  for (const kind of cat.kinds) {
    const entry = auth[kind]
    gateNeed(exact(entry, ['status', 'record_sha256', 'value']), kind)
    gateNeed(entry.status === cat.established && hex(entry.record_sha256), kind)
    gateNeed(Object.hasOwn(VALUE, kind) && VALUE[kind]!(entry.value, cat) === true, kind)
    if (kind === 'admission') gateNeed(entry.record_sha256 === admissionDigest(entry.value), kind)
  }
  const adm = auth.admission!.value as Admission
  const start = isoMs(adm.window_start_utc), end = isoMs(adm.window_end_utc)
  gateNeed(start < end, 'admission')
  const t = now()
  const recovery = cat.operator.recovery_verbs.includes(purpose) && adm.recovery_after_window_end === true
  gateNeed(Number.isFinite(t) && start <= t && (recovery || t < end), 'admission-window')
  const sem = auth.semantics!.value as Record<string, unknown>, facts = auth.current_facts!.value as Record<string, unknown>, client = auth.client!.value as Record<string, unknown>
  gateNeed(sem.client_version === client.version && client.version === facts.client_version, 'semantics-version')
  gateNeed(facts.client_sha256 === client.sha256, 'client-facts')
  gateNeed(facts.socket === (auth.socket!.value as Record<string, unknown>).path, 'socket-facts')
  return { ...adm, record_sha256: auth.admission!.record_sha256 as string }
}
/** Launch window only, taken from the sealed admission, never from the binding; the recovery bit never widens it. */
export function windowOpen(admission: { window_start_utc: string; window_end_utc: string }, now: number): boolean {
  return isoMs(admission.window_start_utc) <= now && now < isoMs(admission.window_end_utc)
}

// ---- dependency seam: real defaults are the original implementations ----
export type Spawned = Child & { kill(sig: 'SIGTERM'): unknown }
export type SpawnOptions = { env: Record<string, string | undefined>; stdin: 'pipe'; stdout: 'pipe'; stderr: 'ignore' }
export type SpawnLike = (cmd: string[], opts: SpawnOptions) => Spawned
export type Publish = (line: string, index: number) => string
export const SSH_OPTIONS = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no', '-o', 'ForwardAgent=no', '-o', 'ConnectionAttempts=1', '-o', 'ConnectTimeout=10'] as const
export type HandshakeDeps = { spawn: SpawnLike; publish: Publish; timers: Timers; ssh: string; env: () => Record<string, string | undefined> }
/** The launch handshake main() installs: one spawn, the single 90 s cap, the two-frame exchange. */
export function makeHandshake(d: HandshakeDeps): (argv: string[], remote: string) => Promise<Answer> {
  return async (argv, remote) => {
    // Exactly original operatorTransport's environment construction. No PATH
    // shim or persistent configuration/credential alteration is involved.
    const child = d.spawn([d.ssh, ...SSH_OPTIONS, ...argv.slice(1)], { env: d.env(), stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
    return capped(alive => handshake(child, remote, d.publish, alive), child, d.timers)
  }
}
export type MainDeps = {
  now(): number
  fs: FsLike
  getuid(): number
  execPath(): string
  env(name: string): string | undefined
  importModule(url: string): Promise<any>
  spawn: SpawnLike
  publish: Publish
  timers: Timers
}
export function realDeps(): MainDeps {
  return {
    now: () => Date.now(),
    fs: nodefs as unknown as FsLike,
    getuid: () => process.getuid!(),
    execPath: () => process.execPath,
    env: name => process.env[name],
    importModule: url => import(url),
    spawn: (cmd, opts) => Bun.spawn(cmd, opts),
    publish,
    timers: globalThis as unknown as Timers,
  }
}
export async function main(args: string[], deps: MainDeps = realDeps(), authority: SealedCatalogue = SEALED_AUTHORITY): Promise<number> {
  // Sealed authority first: argv, clock, fs, uid, env, import and spawn are untouched until it passes.
  const admission = sealedGate(authority, () => deps.now(), 'launch')
  need(args.length === 3 && /^[a-f0-9]{64}$/.test(args[1]!) && /^[a-f0-9]{64}$/.test(args[2]!))
  // Launch descendant: the approved operator launch vector, recomputed from B/P and the sealed operator Python, before any read.
  admitLaunch(authority, admission, ROOT, args[0], args[1])
  const fs = deps.fs, uid = BigInt(deps.getuid())
  const attestRef: { value: Attestation | null } = { value: null }
  const checked = makeChecked(fs, uid, attestRef)
  // No other path is read until the pinned bootstrap, list match and full re-walk have all passed.
  attestRef.value = bootstrapAttestation(fs, uid, join(ROOT, 'helper-attestation.json'), args[2]!)
  const bindingRaw = checked(args[0]!), binding = JSON.parse(new TextDecoder().decode(bindingRaw))
  need(sha(bindingRaw) === args[1] && binding.accepted === true && binding.version === 2)
  const nativeRaw = checked(binding.native.path), authorityRaw = checked(binding.authority.path)
  need(sha(nativeRaw) === binding.native.sha256 && sha(authorityRaw) === binding.authority.sha256)
  const native = JSON.parse(new TextDecoder().decode(nativeRaw)), bootstrap = JSON.parse(new TextDecoder().decode(authorityRaw))
  need(native.accepted === true && bootstrap.accepted === true && native.commit === COMMIT && native.source === SOURCE)
  need(windowOpen(admission, deps.now()))
  // Repeat committed-byte and runtime checks immediately before Source import.
  const mapRaw = checked(join(ROOT, '../M-native-a53d8130-v2/source-inputs.json'))
  need(sha(mapRaw) === binding.source_map_sha256)
  const map = JSON.parse(new TextDecoder().decode(mapRaw))
  need(map.commit === COMMIT && map.tree === TREE && Object.keys(map.files).length === 1655)
  for (const [relative, expected] of Object.entries(map.files) as [string, { bytes: number; sha256: string; mode: string }][]) {
    need(!relative.startsWith('/') && !relative.split('/').some(s => s === '..' || s === '.git'))
    const path = join(SOURCE, relative), raw = checked(path, expected.bytes)
    need(raw.length === expected.bytes && sha(raw) === expected.sha256 && Boolean(fs.lstatSync(path, { bigint: true }).mode & 0o111n) === (expected.mode === '100755'))
  }
  const runtime = native.bindings.bun
  need(fs.realpathSync(deps.execPath()) === runtime.path && sha(checked(runtime.path, 134217728, true)) === runtime.sha256)
  need(windowOpen(admission, deps.now()) && sha(checked(args[0]!)) === args[1] && sha(checked(binding.native.path)) === binding.native.sha256 && sha(checked(binding.authority.path)) === binding.authority.sha256)
  const api = await deps.importModule(pathToFileURL(join(SOURCE, 'scripts/sched-lanes/collab1-part.ts')).href)
  const context = await deps.importModule(pathToFileURL(join(SOURCE, 'scripts/sched-lanes/context.ts')).href)
  const prologue = new TextDecoder().decode(checked(join(ROOT, 'prologue.assembled.py')))
  return runAPI(api, native.output, {
    prologue,
    state: () => JSON.parse(new TextDecoder().decode(checked(join(native.output, 'collab1-state.json')))),
    handshake: makeHandshake({
      spawn: deps.spawn, publish: deps.publish, timers: deps.timers, ssh: native.bindings.ssh.path,
      env: () => ({ ...context.preparationEnv(deps.env('HOME')!), SSH_AUTH_SOCK: deps.env('SSH_AUTH_SOCK') }),
    }),
  })
}
if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)) }
  catch { process.stderr.write('NATIVE BRIDGE UNCERTAIN/REFUSED; preserve custody, no retry.\n'); process.exitCode = 78 }
}
