/**
 * Exact-R bootstrap producer (tests/release-acceptance/bootstrap.py) wired into the commit-derived
 * generator (generate-bindings.py observe, qualify-native, attach-native, admit and seal), each run as a
 * real child process against a throwaway git repo whose commit carries a copy of the checked-in route.
 *
 * Attempts are built by bootstrap/fake_attempt.py through the committed prepare/submit/collect/retain
 * functions with the scheduler transport and results replaced by FAKES; nothing here is native credit.
 * The dev2 facts arrive as an R59 collector receipt directory, the native qualification is produced by the
 * committed producer over the generation's own source-inputs.json (bound by inode, never recreated) and
 * attached in place, and the seven proofs the committed producer (prove.py) derives from a FAKE test2-current
 * receipt and FAKE MI/Root decisions, with FAKE review decisions over their digests, reach the sealed kit, the populated
 * gate and the four operator commands. The positive controls show complete valid inputs reach each stage
 * while every gate stays UNESTABLISHED until sealing. The negative controls show each broken predicate,
 * missing input, stale or self-authorized proof, legacy route, moved source map or oversized literal is
 * refused or keeps the route HELD. Control IDs are listed in test2/check-map.json under producer_controls.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hostSafeChildEnv, resolveToolDir } from './test-helpers/host-safe-env.ts'
import { STAGE_DOC_BYTES as SETUP_DOC_BYTES, STAGE_DOC_KEYS as SETUP_DOC_KEYS, utf8Head, withStageDoc } from './release-acceptance/test2/stage-assertion.ts'
import { runCollabPart } from '../scripts/sched-lanes/collab1-part.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { treeDigest } from '../scripts/sched-lanes/context.ts'

const ROUTE = join(import.meta.dir, 'release-acceptance')
const MAP = JSON.parse(readFileSync(join(ROUTE, 'test2', 'check-map.json'), 'utf8')) as {
  producer_controls: { id: string; test: string; behavior: string }[]
  registry: { producer_controls: number }
}
const PYTHON = '/usr/bin/python3'
const PY_FLAGS = ['-I', '-S', '-B']
const TEST2 = 'tests/release-acceptance/test2'
const PINS = `${TEST2}/M-qualification-a53d8130-r59/source-pins.json`
const PIN_GROUPS = ['files', 'audited_dependency_files', 'swept_helper_files']
const BASE_HELPERS = ['ubuntu-apt-install.sh', 'ad-client-check.sh', 'install-real-agents.sh', 'install-real-codex.sh']
const VERSION = '9.9.9'
const TAG = `v${VERSION}`
const FAKE_JOB = 'j20300101000000-f1c7ed'
const EXTERNAL_EVIDENCE = ['source_exact_M', 'physical_host_separation', 'drain_and_residual_stop', 'operator_route',
  'whole_run_window_and_cleanup_plan']
const WINDOW = { start_utc: '2030-01-02T08:00:00Z', end_utc: '2030-01-03T06:00:00Z' }
const MI = { approval_reference_identifier: 'fixture-review-thread-1', recovery_after_window_end: false }
const MI_FIELDS = ['mi.approval_reference_identifier', 'mi.recovery_after_window_end']
// Same count as the generator test's full route: no kit member holds it as a bare number.
const FILE_COUNT = 1601
const COMMIT_TRAILER = 'Co-authored-by: Codex <noreply@openai.com>'
// The current R59 dev2 facts route and the M Source map its collector binds through its old capture.
const COLLECTOR = `${TEST2}/M-qualification-a53d8130-r59/collector.py`
const M_SOURCE_MAP_SHA256 = 'b4bd1f92cca3005df664cda5fb78d608afac4db360271313f7d642ebbbe501db'
const NATIVE_TOOLS = ['bun', 'git', 'tar', 'ssh', 'scp']
const SEMANTIC_ITEMS = [...Array.from({ length: 10 }, (_, i) => `S${i + 1}`), 'T2_heavy_tmpdir_irrelevant', 'T3_ci_cwd_equal']
const REVIEWER_OF: Record<string, string> = { semantics: 'Root', current_facts: 'Root', admission: 'MI', interpreter: 'Root',
  socket: 'Root', client: 'Root', capsule_trust: 'Root' }
// One hour before the window: after the fake bootstrap run, within the 24 h current-facts bound.
const OBSERVED_UTC = '2030-01-02T07:00:00Z'
const STRING_LIMIT = 98304
// Two copies (client and semantics) land in the populated prologue literal, so together they exceed the
// argv string limit while each proof file stays under the seal's 64 KiB proof bound.
const OVERSIZE_VERSION_CHARS = 50_000
const CLIENT_VERSION = '5:29.10.2-1~ubuntu.24.04~noble'
const SOCKET = '/var/run/docker.sock'
const DECIDED_UTC = '2030-01-02T07:30:00Z'

// One generate run reads every fixture object, re-validates the attempt (hashing its ~1600-file context)
// and regenerates the R66 kit twice; one attempt build exports Source, bundles it and writes the context.
const RUN_TIMEOUT_MS = 180_000
const FIXTURE_TIMEOUT_MS = 240_000
const GIT_TIMEOUT_MS = 60_000
const TEST_MARGIN_MS = 30_000
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

type Fixture = { root: string; home: string; repo: string }
type Run = { code: number | null; signal: string | null; stdout: string; stderr: string; doc: any }

const EXTRAS: Readonly<Record<string, string>> = Object.freeze({ GIT_CONFIG_NOSYSTEM: '1' })

function sha256(raw: Buffer | string): string {
  return createHash('sha256').update(raw).digest('hex')
}

let fx: Fixture
let counter = 0
const C: Record<string, string> = {}

function git(...args: string[]): string {
  return execFileSync('git', ['-C', fx.repo, ...args], {
    encoding: 'utf-8', stdio: 'pipe', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES,
    env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: EXTRAS }),
  })
}

function commitAll(message: string): string {
  git('add', '-A')
  git('commit', '-q', '-m', `${message}\n\n${COMMIT_TRAILER}`)
  return git('rev-parse', 'HEAD').trim()
}

function write(path: string, raw: string): void {
  mkdirSync(dirname(join(fx.repo, path)), { recursive: true })
  writeFileSync(join(fx.repo, path), raw)
}

// The raw spawn result rides on parsed()'s errors for setupOk. It is not enumerable, so a runner that prints an
// error's own properties still shows other callers only the existing message, never the unbounded output.
function withRun<E extends Error>(error: E, child: ReturnType<typeof spawnSync>): E {
  const run: Run = { code: child.status, signal: child.signal, stdout: String(child.stdout ?? ''), stderr: String(child.stderr ?? ''), doc: null }
  return Object.defineProperty(error, 'run', { value: run, enumerable: false, configurable: true })
}

function parsed(child: ReturnType<typeof spawnSync>): Run {
  if (child.error) throw withRun(child.error, child)
  const stdout = String(child.stdout)
  const stderr = String(child.stderr)
  const lines = stdout.trim().split('\n')
  let doc: any = null
  try {
    doc = JSON.parse(lines[lines.length - 1] ?? '')
  } catch {
    throw withRun(new Error(`unparseable stdout (exit ${child.status}): ${stdout.slice(0, 400)} ${stderr.slice(0, 800)}`), child)
  }
  return { code: child.status, signal: child.signal, stdout, stderr, doc }
}

// The native producer looks its five tools up on PATH: fixture files it binds. Qualification re-derives the
// generation's treeHash with git and tar from that same PATH, so those two forward to the real tools (stubTools).
function pythonWithTools(args: string[], stubBin: string): Run {
  return parsed(spawnSync(PYTHON, [...PY_FLAGS, ...args], {
    cwd: fx.root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: RUN_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
    env: hostSafeChildEnv(fx.home, { pathDirs: [stubBin], tools: ['git', 'tar'], extras: EXTRAS }),
  }))
}

function python(args: string[]): Run {
  return parsed(spawnSync(PYTHON, [...PY_FLAGS, ...args], {
    cwd: fx.root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: RUN_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
    env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: EXTRAS }),
  }))
}

// The generator extracts the commit with git archive | tar -x (Source archiveCommit) to derive treeHash.
function generatorPython(args: string[]): Run {
  return parsed(spawnSync(PYTHON, [...PY_FLAGS, ...args], {
    cwd: fx.root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: RUN_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
    env: hostSafeChildEnv(fx.home, { tools: ['git', 'tar'], extras: EXTRAS }),
  }))
}

function fresh(name: string): string {
  counter += 1
  return join(realpathSync(fx.root), `${name}-${counter}`)
}

function inputFile(name: string, value: unknown): string {
  const path = fresh(name)
  writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value)}\n`)
  return path
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
}

const routeIn = (name: string) => join(fx.repo, 'tests', 'release-acceptance', name)

function dev2Tools(): Record<string, { path: string; identity: number[]; sha256: string }> {
  return Object.fromEntries(['python', 'ssh', 'bash'].map((role, i) => [role,
    { path: `/usr/bin/${role === 'python' ? 'python3' : role}`, identity: [1, 100 + i, 0, 1, 0o755], sha256: sha256(role) }]))
}

/** A collector receipt directory as the MI dev2 command writes it: argv.json first, then exit, stderr, stdout. */
function dev2Receipt(change: { argv?: string[]; doc?: (doc: any) => void; exit?: string; stderr?: string } = {}): string {
  const tools = dev2Tools()
  const doc: any = {
    kind: 'DATA_ONLY_NOT_ADMISSION', status: 'UNACCEPTED', accepted: null, native_admission: null,
    dev2: { hostname: 'fixture-dev2', account: 'horde', uid: 1000, boot: '00000000-0000-4000-8000-000000000001' }, tools,
    old_capture: { kind: 'DATA_ONLY_NOT_ACCEPTANCE', source: '/fixture/m-source', source_identity: [1, 2],
      bindings: { ssh: tools.ssh, source_map: { path: '/fixture/source-inputs.json', identity: [1, 3, 1000, 1, 0o644], sha256: M_SOURCE_MAP_SHA256 } } },
  }
  change.doc?.(doc)
  const dir = fresh('dev2-receipt')
  mkdirSync(dir)
  const argv = change.argv ?? ['/usr/bin/python3', '-I', '-S', '-B', join(realpathSync(fx.repo), COLLECTOR), '--capture']
  writeFileSync(join(dir, 'argv.json'), `${JSON.stringify(argv)}\n`)
  writeFileSync(join(dir, 'exit'), change.exit ?? '0\n')
  writeFileSync(join(dir, 'stderr'), change.stderr ?? '')
  writeFileSync(join(dir, 'stdout'), `${JSON.stringify(doc)}\n`)
  return dir
}

// git and tar are run by qualify-native's archive re-derivation, so each is a fixture-owned file that execs the
// real tool (never a link to it, which the producer would resolve and bind); bun, ssh and scp are never run.
const FORWARDED_TOOLS = ['git', 'tar']

function stubTools(): string {
  const dir = fresh('stub-bin')
  mkdirSync(dir)
  for (const tool of NATIVE_TOOLS) {
    let body = `# fixture ${tool}: bound by identity, never run\n`
    if (FORWARDED_TOOLS.includes(tool)) {
      const real = resolveToolDir(tool)
      if (real === undefined) throw new Error(`stub ${tool}: no real ${tool} on PATH`)
      body = `exec '${join(real, tool).replaceAll("'", "'\\''")}' "$@"\n`
    }
    writeFileSync(join(dir, tool), `#!/bin/sh\n${body}`, { mode: 0o755 })
  }
  return dir
}

function inode(path: string): string {
  const st = statSync(path, { bigint: true })
  return `${st.dev}:${st.ino}`
}

function argvSha(argv: string[]): string {
  return sha256(Buffer.from(`${argv.join('\0')}\0`, 'utf8'))
}

function buildAttempt(mutation = 'none', commit = C.release!): { attempt: string; packet_seal: string; context_seal: string; run_ended_at: string } {
  const run = python([routeIn('bootstrap/fake_attempt.py'), 'attempt', '--bootstrap', routeIn('bootstrap.py'), '--repo', fx.repo,
    '--commit', commit, '--attempt', fresh(`attempt-${mutation}`), '--results', fresh(`results-${mutation}`), '--mutation', mutation])
  if (run.code !== 0) throw new Error(`fake attempt ${mutation} failed: ${run.stdout} ${run.stderr.slice(0, 2000)}`)
  return run.doc
}

function generator(mode: string, args: string[]): Run {
  return generatorPython([routeIn('generate-bindings.py'), mode, ...args])
}

function generate(out: string, extra: string[], mode = 'generate', commit = C.release!): Run {
  return generator(mode, ['--repo', fx.repo, '--commit', commit, '--out', out, ...extra])
}

function refused(code: string, extra: string[], mode = 'generate', commit = C.release!): void {
  const out = fresh('out')
  const run = generate(out, extra, mode, commit)
  expect(run.doc).toEqual({ status: 'REFUSED', code })
  expect(run.code).toBe(3)
  expect(existsSync(out)).toBe(false)
}

function stage(mode: string, generation: string, extra: string[]): Run {
  return generator(mode, ['--repo', fx.repo, '--commit', C.release!, '--generation', generation, ...extra])
}

function qualify(generation: string, stubBin: string, evidence: string, out: string): Run {
  return pythonWithTools([routeIn('generate-bindings.py'), 'qualify-native', '--repo', fx.repo, '--commit', C.release!,
    '--generation', generation, '--evidence', evidence, '--out', out], stubBin)
}

function evidenceFile(): string {
  return inputFile('evidence.json', { external_evidence: Object.fromEntries(EXTERNAL_EVIDENCE.map(k => [k, `FAKE fixture ${k}`])) })
}

function stageRefused(mode: string, generation: string, extra: string[], code: string): void {
  const run = stage(mode, generation, extra)
  expect(run.doc).toEqual({ status: 'REFUSED', code })
  expect(run.code).toBe(3)
}

type ProofChange = {
  omit?: string[]
  value?: Partial<Record<string, (value: any) => void>>
  proof?: Partial<Record<string, (doc: any) => void>>
  decision?: Partial<Record<string, (row: any) => void>>
  decisions?: boolean
}

const KINDS = ['semantics', 'current_facts', 'admission', 'interpreter', 'socket', 'client', 'capsule_trust']
const TEST2_BOOT = '00000000-0000-4000-8000-000000000002'
const TEST2_CURRENT = `${TEST2}/R-test2-current-r68/observe.py`
const PROVE = 'tests/release-acceptance/prove.py'
const SEMANTIC_REVIEW = { schema: 'r68-root-semantic-review-v1', reviewer: 'Root', decision: 'ACCEPTED',
  reference: 'fixture-root-semantic-review-thread', decided_utc: DECIDED_UTC, client_version: CLIENT_VERSION,
  items: Object.fromEntries(SEMANTIC_ITEMS.map(k => [k, true])) }
const USER_PERMISSION = { schema: 'r68-mi-user-permission-v1', selected_by: 'MI',
  user_permission_reference: 'fixture-user-permission-thread', decided_utc: DECIDED_UTC }

type ProveInputs = { drop?: string; boot?: string; semantic?: unknown; permission?: unknown }

/**
 * The inputs the committed producer reads besides the generation (which carries the derived run identity):
 * a FAKE MI receipt of one R68 test2 observe.py run (fixture docker_public values, never observed), Root's
 * semantic-review decision and MI's User-permission selection. None is real evidence, a real review or a
 * real permission.
 */
function proveArgs(over: ProveInputs = {}): string[] {
  const receipt = fresh('test2-current')
  const made = python([routeIn('bootstrap/fake_attempt.py'), 'test2-current',
    '--observer', routeIn('test2/M-test2-current-a53d8130-v2/remote-observe.py'), '--boot', over.boot ?? TEST2_BOOT,
    '--observed', OBSERVED_UTC, '--argv-observer', join(realpathSync(fx.repo), TEST2_CURRENT), '--out', receipt,
    ...(over.drop ? ['--drop', over.drop] : [])])
  if (made.code !== 0) throw new Error(`fake test2-current receipt failed: ${made.stdout} ${made.stderr.slice(0, 2000)}`)
  return ['--test2-current', receipt, '--semantic-review', inputFile('semantic-review.json', over.semantic ?? SEMANTIC_REVIEW),
    '--user-permission', inputFile('user-permission.json', over.permission ?? USER_PERMISSION)]
}

function proveRun(generation: string, admission: string, args: string[], out = fresh('proofs')): Run {
  return stage('prove', generation, ['--admission', admission, ...args, '--out', out])
}

/**
 * The seven proofs and provenance written by the committed producer (generate-bindings.py prove) from
 * proveArgs' receipts, then any change a negative control asks for, then one MI or Root decision per proof
 * naming its exact digest. A changed current_facts or semantics proof keeps capsule_trust naming it, so each
 * control reaches the check it is about.
 */
function proofsDir(generation: string, admission: string, change: ProofChange = {}): string {
  const dir = fresh('proofs')
  const run = proveRun(generation, admission, proveArgs(), dir)
  if (run.code !== 0) throw new Error(`prove failed: ${run.stdout} ${run.stderr.slice(0, 2000)}`)
  const docs: Record<string, any> = {}
  const raws: Record<string, string> = {}
  for (const kind of KINDS) {
    raws[kind] = readFileSync(join(dir, `${kind}.proof.json`), 'utf8')
    docs[kind] = JSON.parse(raws[kind]!)
  }
  const digests: Record<string, string> = {}
  const rewrite = (kind: string, changed: boolean) => {
    if (changed) {
      raws[kind] = `${JSON.stringify(docs[kind])}\n`
      writeFileSync(join(dir, `${kind}.proof.json`), raws[kind]!)
    }
    digests[kind] = sha256(raws[kind]!)
  }
  for (const kind of KINDS.slice(0, 6)) {
    const changed = change.value?.[kind] !== undefined || change.proof?.[kind] !== undefined
    change.value?.[kind]?.(docs[kind].value)
    change.proof?.[kind]?.(docs[kind])
    rewrite(kind, changed)
  }
  const trust = docs.capsule_trust.value
  const retarget = (key: string, ref: string) => {
    const [old, digest] = Object.entries(trust[key] as Record<string, string>)[0]!
    if (old === ref) return false
    trust[key] = { [ref]: digest }
    return true
  }
  const moved = [retarget('current_facts', digests.current_facts!), retarget('semantics_review', digests.semantics!)].some(Boolean)
  change.value?.capsule_trust?.(trust)
  change.proof?.capsule_trust?.(docs.capsule_trust)
  rewrite('capsule_trust', moved || change.value?.capsule_trust !== undefined || change.proof?.capsule_trust !== undefined)
  for (const kind of change.omit ?? []) rmSync(join(dir, `${kind}.proof.json`))
  if (change.decisions !== false) writeDecisions(dir, digests, change)
  return dir
}

function writeDecisions(dir: string, digests: Record<string, string>, change: ProofChange = {}): void {
  const reviews = Object.fromEntries(Object.keys(REVIEWER_OF).map(kind => {
    const row: any = { reviewer: REVIEWER_OF[kind], decision: 'ACCEPTED', proof_sha256: digests[kind],
      reference: `fixture-review-thread-${kind}`, decided_utc: DECIDED_UTC }
    change.decision?.[kind]?.(row)
    return [kind, row]
  }))
  writeFileSync(join(dir, 'review-decisions.json'), `${JSON.stringify({ schema: 'r68-seal-review-decisions-v1', reviews })}\n`)
}

function sealRun(generation: string, admission: string, proofs: string): Run {
  return stage('seal', generation, ['--admission', admission, '--proofs', proofs])
}

// The producer prints one JSON document (a result, or a REFUSED status and code) and writes only usage
// text or a Python traceback to stderr, so its diagnostic keys (SETUP_DOC_KEYS, shared with the stage
// assertions) and the output tails are its public diagnostic.
const SETUP_STDOUT_BYTES = 1024
// A spawn error's public OS code, such as ETIMEDOUT or ENOBUFS.
const SETUP_ERROR_CODE_BYTES = 64
// The whole failure message, step, exit, signal, doc, labels and both output tails, in UTF-8 bytes.
const SETUP_MESSAGE_BYTES = 4096

function utf8Tail(raw: string, max: number): string {
  const bytes = Buffer.from(raw, 'utf8')
  if (bytes.length <= max) return raw
  let start = bytes.length - max
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return bytes.subarray(start).toString('utf8')
}

/**
 * A setup step later controls depend on: a nonzero exit, a spawn error or output parsed() refuses fails here,
 * naming the step, before any dependent runs.
 */
function setupOk(step: string, start: () => Run): Run {
  let run: Run
  let failed = false
  let errorCode: string | null = null
  try {
    run = start()
  } catch (error: unknown) {
    const attached: unknown = error !== null && typeof error === 'object' ? (error as { run?: unknown }).run : undefined
    if (attached === null || typeof attached !== 'object') throw error
    run = attached as Run
    failed = true
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' || typeof code === 'number') errorCode = utf8Head(String(code), SETUP_ERROR_CODE_BYTES)
  }
  if (!failed && run.code === 0) return run
  const doc = run.doc !== null && typeof run.doc === 'object' && !Array.isArray(run.doc)
    ? Object.fromEntries(SETUP_DOC_KEYS.filter(key => key in run.doc).map(key => [key, run.doc[key]])) : null
  const head = `setup ${step} failed: exit ${run.code} signal ${run.signal} error ${errorCode} doc ${utf8Head(JSON.stringify(doc), SETUP_DOC_BYTES)}\n` +
    'stdout (last bytes): '
  const stderrLabel = '\nstderr (last bytes): '
  const room = Math.max(0, SETUP_MESSAGE_BYTES - Buffer.byteLength(head, 'utf8') - Buffer.byteLength(stderrLabel, 'utf8'))
  const stdout = utf8Tail(run.stdout, Math.min(SETUP_STDOUT_BYTES, room))
  const stderr = utf8Tail(run.stderr, room - Buffer.byteLength(stdout, 'utf8'))
  throw new Error(utf8Head(`${head}${stdout}${stderrLabel}${stderr}`, SETUP_MESSAGE_BYTES))
}

beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), 'test2-bootstrap-'))
  fx = { root, home: join(root, 'home'), repo: join(root, 'repo') }
  mkdirSync(fx.home)
  mkdirSync(fx.repo)
  git('init', '-q')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'tag.gpgsign', 'false')
  cpSync(ROUTE, join(fx.repo, 'tests', 'release-acceptance'), { recursive: true, filter: s => basename(s) !== '__pycache__' })
  write('README.md', 'fixture\n')
  write('package.json', `${JSON.stringify({ name: 'fixture', version: VERSION }, null, 2)}\n`)
  for (const name of BASE_HELPERS) write(`docker/${name}`, `#!/bin/sh\n# fixture ${name}\n`)
  // Named by the R wrapper's own Source inventory check (verify_source).
  write('src/atomic-write.ts', '// fixture\n')
  write('tsconfig.json', '{}\n')
  const pins = readJson(join(fx.repo, PINS))
  for (const group of PIN_GROUPS) {
    for (const path of Object.keys(pins[group])) {
      if (path === 'note') continue
      const raw = `fixture pinned ${path}\n`
      write(path, raw)
      pins[group][path] = sha256(raw)
    }
  }
  writeFileSync(join(fx.repo, PINS), `${JSON.stringify(pins, null, 2)}\n`)
  git('add', '-A')
  const tracked = git('ls-files', '-z').split('\0').filter(Boolean).length
  for (let i = tracked; i < FILE_COUNT; i++) write(`fill/${String(i).padStart(4, '0')}.txt`, `filler ${i}\n`)
  C.release = commitAll(`Release ${TAG}`)
  git('tag', '-a', '-m', `Release ${TAG}`, TAG, C.release)
  git('checkout', '-q', '--detach', C.release)
  appendFileSync(join(fx.repo, 'README.md'), 'unreleased\n')
  C.unreleased = commitAll('unreleased change')
  git('checkout', '-q', '--detach', C.release)
  git('branch', '-f', 'b.ptr', C.release)
}, FIXTURE_TIMEOUT_MS)

afterAll(() => {
  if (fx) rmSync(fx.root, { recursive: true, force: true })
})

const DECLARED: string[] = []
function control(id: string, name: string, body: () => void, timeout = RUN_TIMEOUT_MS + TEST_MARGIN_MS): void {
  DECLARED.push(id)
  test(`${id} ${name}`, body, timeout)
}

describe('complete valid inputs', () => {
  let attempt: ReturnType<typeof buildAttempt>
  let out = ''
  let real = ''
  let smap = ''
  let full: Run
  let qualified: Run
  let admitted: Run
  let dev2 = ''
  let test2 = ''
  let window = ''
  let native = ''
  let admission = ''
  let stub = ''
  let alt = ''
  let altNative = ''
  const inodes: Record<string, string> = {}

  beforeAll(() => {
    attempt = buildAttempt()
    window = inputFile('window.json', { window: WINDOW })
    dev2 = dev2Receipt()
    const observed = python([routeIn('bootstrap/fake_attempt.py'), 'test2', '--observer', routeIn('test2/M-test2-current-a53d8130-v2/remote-observe.py'),
      '--boot', '00000000-0000-4000-8000-000000000002'])
    test2 = inputFile('test2.json', `${JSON.stringify(observed.doc)}\n`)
    const observe = ['--bootstrap-attempt', attempt.attempt, '--decisions', window, '--dev2-facts', dev2, '--test2-observation', test2]
    // The final source-inputs.json is written once by this run; qualification binds that exact file.
    out = fresh('out')
    const first = generate(out, observe, 'observe')
    if (first.code !== 0) throw new Error(`observe failed: ${first.stdout}`)
    real = realpathSync(out)
    smap = join(real, 'source', `R-native-${C.release!.slice(0, 8)}-generated`, 'source-inputs.json')
    inodes.generated = inode(smap)
    stub = stubTools()
    native = fresh('native.json')
    qualified = setupOk('primary qualify', () => qualify(real, stub, evidenceFile(), native))
    inodes.qualified = inode(smap)
    full = setupOk('attach', () => stage('attach-native', real, ['--native-acceptance', native]))
    inodes.attached = inode(smap)
    admission = fresh('admission')
    admitted = setupOk('admit', () => stage('admit', real, ['--decisions', inputFile('mi.json', { mi: MI }), '--out', admission]))
    inodes.admitted = inode(smap)
    // A second generation, qualified but never attached, for the attach refusals.
    alt = fresh('out')
    setupOk('alternate observe', () => generate(alt, observe, 'observe'))
    altNative = fresh('native.json')
    setupOk('alternate qualify', () => qualify(alt, stub, evidenceFile(), altNative))
  }, 8 * RUN_TIMEOUT_MS + FIXTURE_TIMEOUT_MS)

  control('BOOT-POS-01', 'the committed validator accepts the attempt and names its job and seals', () => {
    const authority = fresh('authority.json')
    const run = python([routeIn('bootstrap.py'), 'validate', '--repo', fx.repo, '--commit', C.release!, '--attempt', attempt.attempt, '--out', authority])
    withStageDoc(run, () => expect(run.code).toBe(0))
    expect([run.doc.state, run.doc.job, run.doc.packet_seal, run.doc.context_seal])
      .toEqual(['VALIDATED_NOT_ADMISSION', FAKE_JOB, attempt.packet_seal, attempt.context_seal])
    expect(run.doc.unit_population_basis).toBe('FIXED_PINNED_ALL_TESTS_RUNNER_V5_TEMPLATES')
    const generated = readFileSync(join(out, 'source', `R-bootstrap-${C.release!.slice(0, 8)}.authority.json`))
    expect(sha256(readFileSync(authority))).toBe(sha256(generated))
  })

  control('DEV2-POS-01', 'dev2 facts come from the exact R59 collector receipt and test2 consumes only the host boot', () => {
    const generation = readJson(join(out, 'generation.json'))
    const argv = ['/usr/bin/python3', '-I', '-S', '-B', join(realpathSync(fx.repo), COLLECTOR), '--capture']
    const facts = generation.observations.dev2_facts
    expect([facts.observer, facts.policy, facts.argv]).toEqual([COLLECTOR, 'trusted-admin-configured-v1', argv])
    expect(facts.observer_sha256).toBe(sha256(readFileSync(routeIn(COLLECTOR.slice('tests/release-acceptance/'.length)))))
    expect(facts.stdout_sha256).toBe(sha256(readFileSync(join(dev2, 'stdout'))))
    expect(generation.inputs.dev2_facts.path).toBe(dev2)
    expect(generation.observations.test2_observation.consumed).toEqual(['host.boot_uuid'])
    expect(generation.observations.test2_observation.path_targets).toBe('M_RESIDUE_ABSENCE_CHECKS_NOT_R_EVIDENCE')
    expect(readJson(join(out, 'record.json')).binding_values.tools.python).toEqual({ path: '/usr/bin/python3', sha256: sha256('python') })
  })

  control('NAT-POS-01', 'the committed producer binds the existing source map by inode; attach and admit keep that inode', () => {
    withStageDoc(qualified, () => {
      expect(qualified.code).toBe(0)
      expect(qualified.doc.status).toBe('NATIVE_QUALIFIED_NOT_ADMISSION')
    })
    const doc = readJson(native)
    expect(Object.keys(doc.bindings).sort()).toEqual([...NATIVE_TOOLS, 'source_map'].sort())
    // The stub bin is first on the producer's PATH, so every called tool resolves there.
    for (const tool of NATIVE_TOOLS) expect(doc.bindings[tool].path).toBe(join(stub, tool))
    const st = statSync(smap)
    expect(doc.bindings.source_map).toEqual({ path: smap, identity: [st.dev, st.ino, st.uid, st.nlink, st.mode & 0o7777],
      sha256: sha256(readFileSync(smap)) })
    const source = statSync(realpathSync(fx.repo))
    expect(doc.source_identity).toEqual([source.dev, source.ino])
    expect([doc.source, doc.output]).toEqual([realpathSync(fx.repo), join(dirname(smap), `collab1-full-R-${C.release!.slice(0, 8)}-attempt1`)])
    expect([inodes.qualified, inodes.attached, inodes.admitted]).toEqual([inodes.generated, inodes.generated, inodes.generated])
    expect(full.doc.status).toBe('NATIVE_ATTACHED_UNADMITTED')
    expect(full.doc.native_wrapper_state).toBe('CATALOGUE_COMPLETE')
  })

  control('NAT-NEG-01', 'a source map moved to a new inode with the same bytes is refused at attach', () => {
    const target = join(alt, 'source', `R-native-${C.release!.slice(0, 8)}-generated`, 'source-inputs.json')
    const before = inode(target)
    const copy = `${target}.moved`
    copyFileSync(target, copy)
    renameSync(copy, target)
    expect(inode(target)).not.toBe(before)
    stageRefused('attach-native', alt, ['--native-acceptance', altNative], 'NATIVE_ACCEPTANCE:source_map_identity')
  })

  control('NAT-NEG-02', 'native acceptance is never a generate input and is never re-qualified after attach', () => {
    const run = generate(fresh('out'), ['--bootstrap-attempt', attempt.attempt, '--decisions', window, '--native-acceptance', native])
    expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code: 'ARGV' }, 2])
    const again = fresh('native.json')
    const run2 = qualify(real, stub, evidenceFile(), again)
    expect([run2.doc, run2.code]).toEqual([{ status: 'REFUSED', code: 'NATIVE_ALREADY_ATTACHED' }, 3])
    expect(existsSync(again)).toBe(false)
  })

  control('GEN-POS-01', 'the wrapper is CATALOGUE_COMPLETE with authority, expected, Source, native and window from evidence', () => {
    withStageDoc(full, () => expect(full.code).toBe(0))
    const generation = readJson(join(out, 'generation.json'))
    expect(generation.native_wrapper_state).toBe('CATALOGUE_COMPLETE')
    const c8 = C.release!.slice(0, 8)
    const wrapper = readFileSync(join(out, 'source', generation.source_dir, 'run-native.py'), 'utf8')
    const authorityRaw = readFileSync(join(out, 'source', `R-bootstrap-${c8}.authority.json`))
    const nativeRaw = readFileSync(join(out, 'source', generation.source_dir, 'native-qualification.accepted.json'))
    for (const line of [
      `AUTH_PIN = '${sha256(authorityRaw)}'`, `NATIVE_PIN = '${sha256(nativeRaw)}'`,
      `AUTHORITY = HERE.parent / 'R-bootstrap-${c8}.authority.json'`, `SOURCE = Path('${realpathSync(fx.repo)}')`,
      `job='${FAKE_JOB}',`, `packet_seal='${attempt.packet_seal}',`, `context_seal='${attempt.context_seal}',`,
      'START = datetime.datetime(2030, 1, 2, 8, 0, tzinfo', 'END = datetime.datetime(2030, 1, 3, 6, 0, tzinfo',
    ]) expect(`${line}:${wrapper.includes(line)}`).toBe(`${line}:true`)
    expect(readFileSync(native)).toEqual(nativeRaw)
    expect(generation.inputs.native_acceptance).toEqual({ path: native, sha256: sha256(nativeRaw) })
    expect(generation.bootstrap.job).toBe(FAKE_JOB)
    expect([generation.bootstrap.image_id, generation.bootstrap.image_identity_basis])
      .toEqual([`sha256:${'a'.repeat(64)}`, 'SCHEDULER_PUBLIC_STATUS_OR_RESULTS'])
    expect(generation.release_receipt.state).toBe('DERIVED')
    const receipt = readJson(join(out, 'source', 'release-receipt.json'))
    expect([receipt.commit, receipt.tag, receipt.version, receipt.publish_state]).toEqual([C.release, TAG, VERSION, null])
    expect(receipt.tag_object).toBe(git('rev-parse', `refs/tags/${TAG}`).trim())
  })

  control('GEN-POS-02', 'complete inputs produce the binding and four vectors; only MI decisions stay missing', () => {
    const plan = readJson(join(out, 'plan.json'))
    const record = readJson(join(out, 'record.json'))
    expect(plan.binding.value.commit).toBe(C.release)
    expect(Object.keys(plan.vectors.by_verb).length).toBe(4)
    expect(plan.missing.map((m: { field: string }) => m.field).sort()).toEqual(MI_FIELDS)
    expect(Object.values(plan.gates)).toEqual(Array(7).fill('UNESTABLISHED'))
    expect(plan.operational).toBe('HELD')
    // The vectors name the sealed kit beside the generation, which only seal writes.
    expect(record.kit.root).toBe(join(`${real}.sealed`, 'kit'))
    expect(record.kit.manifest_sha256).toBe(sha256(readFileSync(join(out, 'kit', 'manifest.json'))))
    expect(record.operator).toEqual({ binding_path: join(`${real}.sealed`, 'accepted-binding.json'), python: '/usr/bin/python3' })
    expect(record.window).toEqual(WINDOW)
    expect(record.mi).toBeUndefined()
  })

  control('ADM-POS-01', 'admit reproduces the selected generation and proposes admission with MI decisions alone', () => {
    withStageDoc(admitted, () => {
      expect(admitted.code).toBe(0)
      expect(admitted.doc.status).toBe('ADMISSION_PROPOSED_UNADMITTED')
      expect(admitted.doc.gates).toEqual(['UNESTABLISHED'])
    })
    const doc = readJson(join(admission, 'admission.json'))
    expect(doc.generation_sha256).toBe(sha256(readFileSync(join(out, 'generation.json'))))
    expect(doc.binding_sha256).toBe(readJson(join(out, 'plan.json')).binding_sha256)
    expect(doc.admission_proposed.value.window_start_utc).toBe(WINDOW.start_utc)
    expect(doc.admission_proposed.value.recovery_after_window_end).toBe(false)
    expect(doc.admission_proposed.value.operator_python).toBe('/usr/bin/python3')
    expect(doc.missing).toEqual([])
    expect(doc.operational).toBe('HELD')
  })

  control('ADM-NEG-01', 'admit refuses a generation whose bytes changed after review', () => {
    const target = join(out, 'record.json')
    const original = readFileSync(target)
    appendFileSync(target, ' ')
    try {
      const run = stage('admit', real, ['--decisions', inputFile('mi2.json', { mi: MI }), '--out', fresh('admission')])
      expect(run.doc).toEqual({ status: 'REFUSED', code: 'GENERATION_NOT_REPRODUCED' })
    } finally {
      writeFileSync(target, original)
    }
  })

  control('ADM-NEG-02', 'admit refuses window or derived values and digest-shaped approval references', () => {
    const cases: [unknown, string][] = [
      [{ mi: MI, window: WINDOW }, 'DECISION_IN_WRONG_MODE:window'],
      [{ originals: {} }, 'TYPED_DERIVED_INPUT:originals'],
      [{ mi: { ...MI, approval_reference_identifier: `review-${'a'.repeat(64)}` } }, 'SELF_REFERENCE:mi.approval_reference_identifier'],
    ]
    for (const [decisions, code] of cases) {
      const run = stage('admit', real, ['--decisions', inputFile('mi-bad.json', decisions), '--out', fresh('admission')])
      expect(run.doc).toEqual({ status: 'REFUSED', code })
    }
  })

  control('ADM-NEG-03', 'admit refuses a generation without a binding', () => {
    const partial = fresh('out')
    const generated = generate(partial, ['--bootstrap-attempt', attempt.attempt])
    withStageDoc(generated, () => expect(generated.code).toBe(0))
    const run = stage('admit', partial, ['--decisions', inputFile('mi3.json', { mi: MI }), '--out', fresh('admission')])
    expect(run.doc).toEqual({ status: 'REFUSED', code: 'GENERATION_NOT_BINDING_COMPLETE' })
  })

  // Every seal refusal and HELD result writes nothing, so they share the generation the positive seals.
  const sealAbsent = () => expect(existsSync(`${real}.sealed`)).toBe(false)

  control('SEAL-NEG-01', 'a missing proof or missing decisions keep the seal HELD and write nothing', () => {
    for (const [change, missing] of [
      [{ omit: ['client'] }, ['proof.client']],
      [{ decisions: false }, ['decisions']],
    ] as [ProofChange, string[]][]) {
      const run = sealRun(real, admission, proofsDir(real, admission, change))
      withStageDoc(run, () => expect([run.code, run.doc.status, run.doc.missing, run.doc.gates]).toEqual([0, 'SEAL_HELD', missing, ['UNESTABLISHED']]))
      expect(run.doc.commands).toEqual({})
      sealAbsent()
    }
  })

  control('SEAL-NEG-02', 'stale proofs, decisions, facts or admission bytes are refused', () => {
    const cases: [ProofChange, string][] = [
      [{ proof: { semantics: d => { d.generation_sha256 = sha256('other generation') } } }, 'SEAL:STALE_PROOF:semantics.generation_sha256'],
      [{ proof: { socket: d => { d.admission_sha256 = sha256('other admission') } } }, 'SEAL:STALE_PROOF:socket.admission_sha256'],
      [{ decision: { client: r => { r.proof_sha256 = sha256('older client proof') } } }, 'SEAL:STALE_DECISION:client'],
      [{ value: { current_facts: v => { v.observed_utc = '2029-12-31T07:00:00Z' } } }, 'SEAL:STALE_PROOF:current_facts.observed_utc'],
    ]
    for (const [change, code] of cases) {
      const run = sealRun(real, admission, proofsDir(real, admission, change))
      expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code }, 3])
      sealAbsent()
    }
    const target = join(admission, 'admission.json')
    const original = readFileSync(target)
    const proofs = proofsDir(real, admission)
    appendFileSync(target, ' ')
    try {
      const run = sealRun(real, admission, proofs)
      expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code: 'ADMISSION_NOT_REPRODUCED' }, 3])
    } finally {
      writeFileSync(target, original)
    }
  })

  control('SEAL-NEG-03', 'self-authorized proofs, wrong reviewers, digest references and refusals are refused', () => {
    const cases: [ProofChange, string][] = [
      [{ proof: { socket: d => { d.producer = 'Root' } } }, 'SEAL:SELF_AUTHORIZED:proof.socket'],
      [{ proof: { client: d => { d.evidence = { status: 'ESTABLISHED_REVIEWED' } } } }, 'SELF_AUTHORIZED:AUTHORITY_PROMOTION:proof.client.evidence.status'],
      [{ decision: { admission: r => { r.reviewer = 'Root' } } }, 'SEAL:WRONG_REVIEWER:admission'],
      [{ decision: { semantics: r => { r.reviewer = 'MI' } } }, 'SEAL:WRONG_REVIEWER:semantics'],
      [{ decision: { client: r => { r.reference = `review-${'b'.repeat(64)}` } } }, 'SEAL:SELF_REFERENCE:decision.client'],
      [{ decision: { socket: r => { r.decision = 'REFUSED' } } }, 'SEAL:REVIEW_REFUSED:socket'],
    ]
    for (const [change, code] of cases) {
      const run = sealRun(real, admission, proofsDir(real, admission, change))
      expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code }, 3])
      sealAbsent()
    }
  })

  control('SEAL-NEG-04', 'values failing their R66 predicate or the admitted bindings are refused', () => {
    const cases: [ProofChange, string][] = [
      [{ value: { client: v => { v.path = '/usr/local/bin/docker' } } }, 'SEAL:PREDICATE:client'],
      [{ value: { semantics: v => { v.S4 = false } } }, 'SEAL:PREDICATE:semantics'],
      [{ value: { interpreter: v => { v.sha256 = sha256('other python') } } }, 'SEAL:CROSS:interpreter-not-bound-python'],
      [{ value: { admission: v => { v.recovery_after_window_end = true } } }, 'SEAL:CROSS:admission-not-the-admitted-value'],
      [{ value: { socket: v => { v.path = '/run/other.sock' } } }, 'SEAL:CROSS:socket-facts'],
    ]
    for (const [change, code] of cases) {
      const run = sealRun(real, admission, proofsDir(real, admission, change))
      expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code }, 3])
      sealAbsent()
    }
  })

  control('SEAL-NEG-05', 'a populated prologue over the 98304-byte argv string limit is refused', () => {
    const long = 'v'.repeat(OVERSIZE_VERSION_CHARS)
    const run = sealRun(real, admission, proofsDir(real, admission, { value: {
      semantics: v => { v.client_version = long }, current_facts: v => { v.client_version = long }, client: v => { v.version = long },
    } }))
    expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code: 'SEAL:OVERSIZE_LITERAL' }, 3])
    sealAbsent()
  })

  control('PROVE-POS-01', 'the committed producer writes seven proofs and provenance from the receipts; a rerun is byte-identical', () => {
    const args = proveArgs()
    const first = fresh('proofs')
    const second = fresh('proofs')
    const run = proveRun(real, admission, args, first)
    withStageDoc(run, () => expect([run.code, run.doc.status]).toEqual([0, 'PROOFS_PRODUCED_UNREVIEWED']))
    const rerun = proveRun(real, admission, args, second)
    withStageDoc(rerun, () => expect(rerun.code).toBe(0))
    const names = [...KINDS.map(kind => `${kind}.proof.json`), 'provenance.json'].sort()
    expect(readdirSync(first).sort()).toEqual(names)
    for (const name of names) expect(`${name}:${sha256(readFileSync(join(first, name)))}`).toBe(`${name}:${sha256(readFileSync(join(second, name)))}`)
    const producerSha = sha256(readFileSync(routeIn('prove.py')))
    const prov = readJson(join(first, 'provenance.json'))
    expect(prov.producer).toEqual({ path: PROVE, sha256: producerSha })
    expect(run.doc.provenance_sha256).toBe(sha256(readFileSync(join(first, 'provenance.json'))))
    expect(Object.keys(prov.inputs).sort()).toEqual(['semantic_review', 'test2_current', 'user_permission'])
    const runRaw = readFileSync(join(real, 'source', 'run-identity.json'))
    expect(prov.run_identity).toEqual({ from: 'generation source/run-identity.json', sha256: sha256(runRaw) })
    for (const kind of KINDS) {
      const doc = readJson(join(first, `${kind}.proof.json`))
      expect(`${kind}:${doc.producer}`).toBe(`${kind}:${PROVE}@${producerSha}`)
      expect(prov.proofs[kind]).toBe(sha256(readFileSync(join(first, `${kind}.proof.json`))))
    }
    const value = (kind: string) => readJson(join(first, `${kind}.proof.json`)).value
    expect(value('client')).toEqual({ package: 'docker-ce-cli', path: '/usr/bin/docker', sha256: sha256('fixture docker client'), version: CLIENT_VERSION })
    expect(value('socket')).toEqual({ path: SOCKET })
    expect(value('current_facts')).toEqual({ client_sha256: sha256('fixture docker client'), client_version: CLIENT_VERSION, socket: SOCKET,
      run_bound: true, observed_utc: OBSERVED_UTC })
    expect(value('interpreter')).toEqual({ path: '/usr/bin/python3', sha256: sha256('python') })
    expect(value('admission')).toEqual(readJson(join(admission, 'admission.json')).admission_proposed.value)
    expect(value('semantics')).toEqual({ client_version: CLIENT_VERSION, ...SEMANTIC_REVIEW.items })
    const trust = value('capsule_trust')
    expect(Object.keys(trust.current_facts)).toEqual([prov.proofs.current_facts])
    expect(Object.keys(trust.semantics_review)).toEqual([prov.proofs.semantics])
    expect(new Set(Object.values(trust).map((t: any) => Object.values(t)[0])).size).toBe(1)
    expect(Object.keys(trust.run_tuple)).toEqual([sha256(runRaw)])
    const evidence = readJson(join(first, 'capsule_trust.proof.json')).evidence
    expect([evidence.run_remote, evidence.run_identity_sha256]).toEqual([JSON.parse(runRaw.toString()).remote, sha256(runRaw)])
  })

  control('PROVE-NEG-01', 'missing client or socket data, a missing or refused review, a wrong selector or boot are refused', () => {
    const cases: [ProveInputs, string][] = [
      [{ drop: 'client' }, 'PROVE:OBSERVATION_SHAPE:test2-current'],
      [{ drop: 'socket' }, 'PROVE:OBSERVATION_SHAPE:test2-current'],
      [{ boot: '00000000-0000-4000-8000-0000000000ff' }, 'PROVE:TEST2_CURRENT_BOOT_NOT_BOUND'],
      [{ semantic: { ...SEMANTIC_REVIEW, decision: 'REFUSED' } }, 'PROVE:REVIEW_REFUSED:semantic-review'],
      [{ semantic: { ...SEMANTIC_REVIEW, reviewer: 'MI' } }, 'PROVE:WRONG_REVIEWER:semantic-review'],
      [{ semantic: { ...SEMANTIC_REVIEW, client_version: 'other' } }, 'PROVE:SEMANTIC_REVIEW_NOT_OBSERVED_CLIENT'],
      [{ permission: { ...USER_PERMISSION, selected_by: 'Root' } }, 'PROVE:WRONG_SELECTOR:user-permission'],
    ]
    for (const [over, code] of cases) {
      const out = fresh('proofs')
      const run = proveRun(real, admission, proveArgs(over), out)
      expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code }, 3])
      expect(existsSync(out)).toBe(false)
    }
    const args = proveArgs()
    args[args.indexOf('--semantic-review') + 1] = fresh('absent-review.json')
    const out = fresh('proofs')
    expect(proveRun(real, admission, args, out).doc).toEqual({ status: 'REFUSED', code: 'DECISION_MISSING:semantic_review' })
    expect(existsSync(out)).toBe(false)
  })

  control('RUNID-POS-01', 'generate derives one run identity from R and the validated bootstrap nonce; record, kit, binding and the Source treeDigest of the archived commit agree', () => {
    const generation = readJson(join(out, 'generation.json'))
    const runRaw = readFileSync(join(out, 'source', 'run-identity.json'))
    const run = JSON.parse(runRaw.toString())
    const authorityRaw = readFileSync(join(out, 'source', `R-bootstrap-${C.release!.slice(0, 8)}.authority.json`))
    const nonce = JSON.parse(authorityRaw.toString()).nonce
    expect(nonce).toMatch(/^[0-9a-f]{64}$/)
    const suffix = sha256(`cscb-r68-run-suffix-v1\0${C.release}\0${nonce}`).slice(0, 16)
    expect(Object.keys(run).sort()).toEqual(['commit', 'derivation', 'remote', 'schema', 'suffix', 'treeHash'])
    expect([run.schema, run.commit, run.suffix, run.remote]).toEqual(['r68-run-identity-v1', C.release, suffix, `cscb-sched-lanes/${C.release}-${suffix}`])
    expect([run.derivation.nonce, run.derivation.authority_sha256]).toEqual([nonce, sha256(authorityRaw)])
    expect(generation.run_identity).toEqual({ ...run, sha256: sha256(runRaw) })
    expect(generation.outputs['source/run-identity.json']).toBe(sha256(runRaw))
    const recorded = readJson(join(out, 'record.json')).source.identity
    expect([recorded.run_suffix, recorded.run_tree_hash]).toEqual([suffix, run.treeHash])
    expect(readJson(join(out, 'plan.json')).binding.value.authority.sha256).toBe(sha256(authorityRaw))
    const api = readFileSync(join(out, 'kit', 'native-api.ts'), 'utf8')
    expect(api).toContain('runCollabPart(args: string[], transfer: Transfer, source: string, suffix: string): Promise<number>')
    expect(api.split(`makeTransfer(api.operatorTransport(), deps), SOURCE, '${suffix}')`).length).toBe(2)
    // The kit's runAPI checks Source's saved record before every transfer and the launch handshake (RUNID-NEG-02).
    expect(api.split(`run.remote === \`cscb-sched-lanes/\${COMMIT}-${suffix}\` && run.treeHash === '${run.treeHash}')`).length).toBe(2)
    expect(api.split('saved();').length).toBe(3)
    // Independent of the generator: Source treeDigest over the commit as archiveCommit extracts it
    // (git archive | tar -x under this process's umask, the same profile the generator child inherited).
    const tree = fresh('archived-tree')
    mkdirSync(tree)
    const archive = execFileSync('git', ['-C', fx.repo, 'archive', '--format=tar', C.release!], {
      maxBuffer: MAX_OUTPUT_BYTES, timeout: GIT_TIMEOUT_MS, env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: EXTRAS }) })
    execFileSync('tar', ['-x', '-C', tree], { input: archive, timeout: GIT_TIMEOUT_MS, env: hostSafeChildEnv(fx.home, { tools: ['tar'] }) })
    expect(treeDigest(tree, 'scanned-evidence')).toBe(run.treeHash)
  })

  control('RUNID-TSC-01', "the generated R kit's native-api.ts (run guard included), check-adapter.ts and sealed-authority.generated.ts pass the r66-tsc strict compile", () => {
    const repo = join(import.meta.dir, '..')
    const kit = join(out, 'kit')
    expect(readFileSync(join(kit, 'native-api.ts'), 'utf8')).toContain('const saved = () => { const run = deps.state()')
    // The same compiler argv as test2-acceptance r66-tsc, over the generation's own kit rather than the M kit.
    const child = spawnSync(process.execPath, ['--no-env-file', '--config=/dev/null', join(repo, 'node_modules/typescript/bin/tsc'),
      '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler',
      '--allowImportingTsExtensions', '--typeRoots', join(repo, 'node_modules/@types'), '--types', 'bun',
      join(kit, 'native-api.ts'), join(kit, 'check-adapter.ts'), join(kit, 'sealed-authority.generated.ts')], {
      cwd: fx.root, env: hostSafeChildEnv(fx.home, { tools: [] }), encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES,
      timeout: RUN_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (child.error) throw child.error
    expect(`${child.stdout}${child.stderr}`).toBe('')
    expect(child.status).toBe(0)
  })

  control('RUNID-POS-02', 'under another caller umask the generator hashes the actual extracted modes: equal to Source treeDigest of the same extraction, and equal to the generated identity exactly when the observed modes equal the default extraction', () => {
    const run = readJson(join(out, 'source', 'run-identity.json'))
    // The umask changes only in this isolated child, never the unit process. The child's own git archive | tar -x
    // into `tree` is the independent extraction under the same mask; the generator digest comes from its function.
    const harness = [
      'import json, os, subprocess, sys, tempfile',
      'previous = os.umask(0o077)',
      'mask = 0o077',
      'if previous == 0o077:',
      '    mask = 0o027',
      '    os.umask(mask)',
      "scope = {'__name__': 'generator_under_test', '__file__': sys.argv[1]}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), scope)",
      'repo, commit, tree = sys.argv[2], sys.argv[3], sys.argv[4]',
      "with tempfile.TemporaryDirectory(prefix='umask-control-') as work:",
      "    git = scope['Git'](repo, work)",
      '    entries = git.entries(commit)',
      '    blobs = git.blobs(oid for _n, _m, oid in entries)',
      "    digest = scope['archived_tree_digest'](repo, commit, entries, blobs, work)",
      "archive = subprocess.run(['git', '-C', repo, 'archive', '--format=tar', commit], check=True, capture_output=True).stdout",
      "subprocess.run(['tar', '-x', '-C', tree], input=archive, check=True, capture_output=True)",
      "print(json.dumps({'treeHash': digest, 'mask': mask}))",
    ].join('\n')
    const tree = fresh('archived-tree-umask')
    mkdirSync(tree)
    const generated = generatorPython(['-c', harness, routeIn('generate-bindings.py'), fx.repo, C.release!, tree])
    expect([generated.stderr, generated.code]).toEqual(['', 0])
    expect(generated.doc.treeHash).toBe(treeDigest(tree, 'scanned-evidence'))
    // The default-profile extraction (this process's umask, as RUNID-POS-01 and the generator child inherit it).
    const base = fresh('archived-tree-default')
    mkdirSync(base)
    const archive = execFileSync('git', ['-C', fx.repo, 'archive', '--format=tar', C.release!], {
      maxBuffer: MAX_OUTPUT_BYTES, timeout: GIT_TIMEOUT_MS, env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: EXTRAS }) })
    execFileSync('tar', ['-x', '-C', base], { input: archive, timeout: GIT_TIMEOUT_MS, env: hostSafeChildEnv(fx.home, { tools: ['tar'] }) })
    const modes = (root: string) => Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).sort()
      .map(rel => [rel, lstatSync(join(root, rel)).mode]))
    const seen = modes(tree)
    const defaults = modes(base)
    expect(Object.keys(seen)).toEqual(Object.keys(defaults))
    if (JSON.stringify(seen) === JSON.stringify(defaults)) {
      // tar restored the archived modes despite the mask (root's tar keeps permissions), so the digest is R's.
      expect(generated.doc.treeHash).toBe(run.treeHash)
    } else {
      // The mask applied: same entry types and owner bits, no masked bit left, and so a different digest.
      const mask = generated.doc.mask as number
      for (const [rel, mode] of Object.entries(seen)) {
        const want = defaults[rel]!
        expect(`${rel}:${mode & 0o170700}:${mode & mask}`).toBe(`${rel}:${want & 0o170700}:0`)
      }
      expect(generated.doc.treeHash).not.toBe(run.treeHash)
    }
  })

  control('RUNID-NEG-02', "the generated kit's runAPI refuses every transfer and the launch handshake unless Source's saved record names its commit, remote and treeHash; argv is unchanged", async () => {
    const run = readJson(join(out, 'source', 'run-identity.json'))
    const dir = fresh('guard-kit')
    mkdirSync(dir)
    copyFileSync(join(out, 'kit', 'native-api.ts'), join(dir, 'native-api.ts'))
    copyFileSync(routeIn('test2/M-native-recovery-a53d8130-r66/sealed-authority.generated.ts'), join(dir, 'sealed-authority.generated.ts'))
    const kit = await import(pathToFileURL(join(dir, 'native-api.ts')).href)
    const good = { commit: C.release!, remote: run.remote, phase: 'starting', treeHash: run.treeHash }
    const PLAIN = ['ssh', 'gmahoney-test2', 'mkdir -p fixture-only']
    const attempt = async (before: typeof good, after = before) => {
      const calls: string[][] = [], handshakes: string[][] = [], seen: unknown[] = []
      let state = before
      const api = {
        operatorTransport: () => ({ async call(argv: string[]) { calls.push(argv); return { code: 0, text: '' } } }),
        async runCollabPart(args: string[], transfer: any, source: string, suffix: string): Promise<number> {
          seen.push(args, source, suffix)
          await transfer.call([...PLAIN])
          state = after
          await transfer.call(['ssh', 'gmahoney-test2', kit.original(run.remote).launch])
          return 0
        },
      }
      const deps = { prologue: 'fixture prologue', state: () => state,
        handshake: async (argv: string[]) => { handshakes.push(argv); return { code: 0, text: '' } } }
      let result: unknown
      try {
        result = await kit.runAPI(api, '/FAKE/output', deps)
      } catch (error) {
        result = String(error)
      }
      return { result, calls, handshakes: handshakes.length, seen }
    }
    const refused = 'Error: native bridge refused; no retry'
    const ok = await attempt(good)
    expect(ok).toEqual({ result: 0, calls: [PLAIN], handshakes: 1, seen: [[C.release, '--output', '/FAKE/output'], kit.SOURCE, run.suffix] })
    const other = 'f'.repeat(16)
    for (const wrong of [{ ...good, commit: 'b'.repeat(40) }, { ...good, remote: `cscb-sched-lanes/${C.release}-${other}` }, { ...good, treeHash: 'c'.repeat(64) }]) {
      const before = await attempt(wrong)
      expect([before.result, before.calls, before.handshakes]).toEqual([refused, [], 0])
      const launch = await attempt(good, wrong)
      expect([launch.result, launch.calls, launch.handshakes]).toEqual([refused, [PLAIN], 0])
    }
  })

  control('RUNID-NEG-01', 'a hand-edited, other-commit, other-suffix, other-remote, other-nonce, other-authority, malformed, kit-unbound or kit-unguarded run identity is refused by prove and seal', () => {
    const target = join(real, 'source', 'run-identity.json')
    const original = readFileSync(target)
    const run = JSON.parse(original.toString())
    const otherSuffix = 'f'.repeat(16)
    writeFileSync(target, `${JSON.stringify({ ...run, suffix: otherSuffix, remote: `cscb-sched-lanes/${C.release}-${otherSuffix}` }, null, 1)}\n`)
    try {
      const edited = fresh('proofs')
      expect([proveRun(real, admission, proveArgs(), edited).doc, existsSync(edited)])
        .toEqual([{ status: 'REFUSED', code: 'GENERATION_NOT_REPRODUCED' }, false])
    } finally {
      writeFileSync(target, original)
    }
    const harness = [
      'import json, sys',
      'def load(path, name):',
      "    scope = {'__name__': name, '__file__': path}",
      "    exec(compile(open(path, 'rb').read(), path, 'exec'), scope)",
      '    return scope',
      "prove, seal = load(sys.argv[1], 'prove_under_test'), load(sys.argv[2], 'seal_under_test')",
      "commit, binding, api = sys.argv[3], json.loads(sys.argv[4]), open(sys.argv[5], 'rb').read()",
      'out = {}',
      'for name, doc in sorted(json.loads(sys.argv[6]).items()):',
      "    raw = (json.dumps(doc, indent=1, sort_keys=True) + '\\n').encode()",
      '    row = []',
      "    for check in (lambda: prove['run_identity'](raw, commit, binding), lambda: seal['run_identity_record'](raw, commit, binding, api)):",
      '        try:',
      '            check()',
      "            row.append('PASS')",
      "        except (prove['Refused'], seal['Refused']) as refused:",
      '            row.append(str(refused))',
      '    out[name] = row',
      'print(json.dumps(out, sort_keys=True))',
    ].join('\n')
    const binding = readJson(join(out, 'plan.json')).binding.value
    const check = (api: string, cases: Record<string, unknown>) =>
      python(['-c', harness, routeIn('prove.py'), routeIn('seal.py'), C.release!, JSON.stringify(binding), api, JSON.stringify(cases)])
    const both = (code: string) => [code, code]
    const direct = check(join(out, 'kit', 'native-api.ts'), {
      as_generated: run,
      other_commit: { ...run, commit: 'b'.repeat(40) },
      other_suffix: { ...run, suffix: otherSuffix, remote: `cscb-sched-lanes/${C.release}-${otherSuffix}` },
      other_remote: { ...run, remote: `cscb-sched-lanes/${C.release}-${otherSuffix}` },
      other_nonce: { ...run, derivation: { ...run.derivation, nonce: 'c'.repeat(64) } },
      other_authority: { ...run, derivation: { ...run.derivation, authority_sha256: sha256('other authority') } },
      malformed_nonce: { ...run, derivation: { ...run.derivation, nonce: 'x' } },
      hand_tuple: { ...run, phase: 'unlaunched' },
    })
    expect([direct.stderr, direct.code]).toEqual(['', 0])
    expect(direct.doc).toEqual({ as_generated: ['PASS', 'PASS'], other_commit: both('RUN_IDENTITY_COMMIT'),
      other_suffix: both('RUN_IDENTITY_DERIVATION'), other_remote: both('RUN_IDENTITY_REMOTE'), other_nonce: both('RUN_IDENTITY_DERIVATION'),
      other_authority: both('RUN_IDENTITY_AUTHORITY'), malformed_nonce: both('MALFORMED:run-identity'), hand_tuple: both('MALFORMED:run-identity') })
    // The frozen M kit's native-api.ts passes no suffix, so seal refuses a kit that would draw a random remote.
    const unbound = check(routeIn('test2/M-native-recovery-a53d8130-r66/native-api.ts'), { as_generated: run })
    expect(unbound.doc).toEqual({ as_generated: ['PASS', 'RUN_IDENTITY_NOT_IN_KIT'] })
    // A kit whose runAPI guard expects another treeHash, or skips the launch-handshake check, is refused too.
    const kitApi = readFileSync(join(out, 'kit', 'native-api.ts'), 'utf8')
    for (const changed of [kitApi.replace(`run.treeHash === '${run.treeHash}'`, `run.treeHash === '${'d'.repeat(64)}'`),
      kitApi.replace('{ saved(); return handshake(', '{ return handshake(')]) {
      expect(changed).not.toBe(kitApi)
      const path = inputFile('unguarded-native-api.ts', changed)
      expect(check(path, { as_generated: run }).doc).toEqual({ as_generated: ['PASS', 'RUN_IDENTITY_NOT_IN_KIT'] })
    }
    const cases: [ProofChange, string][] = [
      [{ value: { capsule_trust: t => { t.run_tuple = { [sha256('other run identity')]: Object.values(t.run_tuple)[0] } } } }, 'SEAL:CROSS:capsule_trust.run_tuple'],
      [{ proof: { capsule_trust: d => { d.evidence.run_remote = `cscb-sched-lanes/${C.release}-${otherSuffix}` } } }, 'SEAL:CROSS:capsule_trust.run_remote'],
    ]
    for (const [change, code] of cases) {
      const sealed = sealRun(real, admission, proofsDir(real, admission, change))
      expect([sealed.doc, sealed.code]).toEqual([{ status: 'REFUSED', code }, 3])
      sealAbsent()
    }
  })

  control('SEAL-NEG-06', 'edited, unrecorded or stale proofs are refused when seal re-runs the producer, and nothing is written', () => {
    const edited = proofsDir(real, admission, { proof: { client: d => { d.evidence.note = 'hand edited' } } })
    const handBuilt = proofsDir(real, admission, { proof: { interpreter: d => { d.producer = 'fixture-proof-producer' } } })
    const unrecorded = proofsDir(real, admission)
    const prov = readJson(join(unrecorded, 'provenance.json'))
    writeFileSync(join(unrecorded, 'provenance.json'), `${JSON.stringify({ ...prov, producer: { ...prov.producer, sha256: sha256('other producer') } })}\n`)
    const absent = proofsDir(real, admission)
    rmSync(join(absent, 'provenance.json'))
    const stale = proofsDir(real, admission)
    appendFileSync(readJson(join(stale, 'provenance.json')).inputs.semantic_review.path, ' ')
    for (const [dir, code] of [
      [edited, 'PROOF_NOT_REPRODUCED:client.proof.json'],
      [handBuilt, 'PROOF_NOT_REPRODUCED:interpreter.proof.json'],
      [unrecorded, 'UNRECORDED_PRODUCER'],
      [absent, 'PROOF_PROVENANCE_MISSING'],
      [stale, 'PROOF_NOT_REPRODUCED:capsule_trust.proof.json'],
    ] as [string, string][]) {
      const run = sealRun(real, admission, dir)
      expect([run.doc, run.code]).toEqual([{ status: 'REFUSED', code }, 3])
      sealAbsent()
    }
  })

  control('SEAL-POS-01', 'reviewed proofs seal the kit; the populated gate and all four commands pass', () => {
    const proofs = proofsDir(real, admission)
    const run = sealRun(real, admission, proofs)
    withStageDoc(run, () => expect([run.code, run.doc.status, run.doc.missing, run.doc.gates]).toEqual([0, 'SEALED_REVIEWED', [], ['ESTABLISHED_REVIEWED']]))
    const sealedRoot = `${real}.sealed`
    const result = readJson(join(sealedRoot, 'seal.json'))
    const plan = readJson(join(out, 'plan.json'))
    const adm = readJson(join(admission, 'admission.json'))
    expect(result.kit_root).toBe(join(sealedRoot, 'kit'))
    expect(result.kit_manifest_sha256).toBe(sha256(readFileSync(join(sealedRoot, 'kit', 'manifest.json'))))
    expect(Object.keys(result.commands).sort()).toEqual(['launch', 'prepare', 'status', 'stop'])
    for (const [verb, command] of Object.entries(result.commands) as [string, { argv: string[]; argv_sha256: string; shell: string }][]) {
      expect(command.argv).toEqual(plan.vectors.by_verb[verb].argv)
      expect(argvSha(command.argv)).toBe(adm.vectors[verb])
      expect(command.argv_sha256).toBe(adm.admission_proposed.value.argv_sha256[verb])
      expect(run.doc.commands[verb]).toBe(command.argv_sha256)
      expect(Buffer.byteLength(command.shell)).toBeLessThanOrEqual(STRING_LIMIT)
    }
    for (const size of Object.values(result.argv_sizes) as number[]) expect(size).toBeLessThanOrEqual(STRING_LIMIT)
    expect(result.static_check.operational).toBe('SEALED_REVIEW_REQUIRED')
    expect(sha256(readFileSync(join(sealedRoot, 'accepted-binding.json')))).toBe(plan.binding_sha256)
    expect(readFileSync(join(sealedRoot, 'kit', 'authority.py'), 'utf8')).toContain('SEALED = json.loads(')
    // The selected generation keeps its unqualified preseal kit and its qualified source map.
    expect(readFileSync(join(out, 'kit', 'authority.py'), 'utf8')).toContain("SEALED = {kind: {'status': UNESTABLISHED")
    expect(inode(smap)).toBe(inodes.generated)
    expect(result.runtime_identities).toBe('RECORDED_BY_NATIVE_LAUNCH_AT_RUNTIME_NOT_SEAL_INPUTS')
    const runRaw = readFileSync(join(real, 'source', 'run-identity.json'))
    const runId = JSON.parse(runRaw.toString())
    expect(result.run_identity).toEqual({ remote: runId.remote, treeHash: runId.treeHash, sha256: sha256(runRaw) })
    expect(readFileSync(join(sealedRoot, 'kit', 'native-api.ts'), 'utf8')).toContain(`makeTransfer(api.operatorTransport(), deps), SOURCE, '${runId.suffix}')`)
    // Every proof was re-derived by the committed producer, and every path the sealed host, bridge and
    // native-api read resolves to the frozen Source and the generation's own native folder, matching its pins.
    expect(result.provenance_sha256).toBe(sha256(readFileSync(join(proofs, 'provenance.json'))))
    const generation = readJson(join(out, 'generation.json'))
    expect(result.static_check.runtime_paths.native_folder).toBe(generation.native_paths.here)
    expect(result.static_check.runtime_paths.source).toBe(realpathSync(fx.repo))
    expect(result.static_check.runtime_paths.source_files).toBe(Object.keys(readJson(smap).files).length)
    // Resolved by the sealed host.py core() and bridge.py guarded_paths themselves, not by a copy of them.
    const binding = plan.binding.value
    expect(result.static_check.runtime_paths.bridge_guarded).toEqual([binding.authority.path, binding.native.path,
      join(generation.native_paths.here, 'run-native.py'), join(generation.native_paths.here, 'source-inputs.json'),
      join(realpathSync(fx.repo), 'package.json')])
  })

  control('SEAL-NEG-07', 'a sealed kit reading the wrong Source, native folder or map, or whose host or bridge reader resolves another path or map count, is refused by the connected path check', () => {
    const sealedKit = join(`${real}.sealed`, 'kit')
    const generation = readJson(join(out, 'generation.json'))
    const expected = { source: generation.native_paths.source, native_folder: generation.native_paths.here,
      binding: readJson(join(out, 'plan.json')).binding.value }
    const harness = [
      'import json, sys',
      'def load(path, name):',
      "    scope = {'__name__': name, '__file__': path}",
      "    exec(compile(open(path, 'rb').read(), path, 'exec'), scope)",
      '    return scope',
      "seal = load(sys.argv[1], 'seal_under_test')",
      'kit, expect = sys.argv[2], json.loads(sys.argv[3])',
      "recovery = load(kit + '/recovery.py', 'sealed_recovery')",
      'out = {}',
      'for name, over in sorted(json.loads(sys.argv[4]).items()):',
      "    e = dict(expect, **{k: v for k, v in over.items() if k != 'binding'})",
      "    e['binding'] = dict(expect['binding'], **over.get('binding', {}))",
      '    try:',
      "        seal['runtime_paths'](recovery, kit, e)",
      "        out[name] = 'PASS'",
      "    except seal['Refused'] as refused:",
      '        out[name] = str(refused)',
      'print(json.dumps(out, sort_keys=True))',
    ].join('\n')
    const check = (kit: string, cases: Record<string, unknown>) =>
      python(['-c', harness, routeIn('seal.py'), kit, JSON.stringify(expected), JSON.stringify(cases)])
    const direct = check(sealedKit, {
      as_sealed: {}, moving_main_source: { source: '/fixture/moving-main-checkout' },
      kit_relative_map_folder: { native_folder: join(`${real}.sealed`, generation.source_dir) },
      other_map: { binding: { source_map_sha256: sha256('other source map') } },
      other_wrapper: { binding: { native_wrapper_sha256: sha256('other wrapper') } },
    })
    expect([direct.stderr, direct.code]).toEqual(['', 0])
    expect(direct.doc).toEqual({ as_sealed: 'PASS', moving_main_source: 'SEALED_SOURCE_PATH', kit_relative_map_folder: 'SEALED_NATIVE_FOLDER',
      other_map: 'SEALED_PIN:source-inputs.json', other_wrapper: 'SEALED_PIN:run-native.py' })
    const mapFromKit = readJson(join(out, 'record.json')).source.identity.native_map_from_kit
    const count = Object.keys(readJson(smap).files).length
    for (const [label, member, from, to, code] of [
      ['wrong-map', 'native-api.ts', `join(ROOT, '${mapFromKit}/source-inputs.json')`, `join(ROOT, '../${generation.source_dir}/source-inputs.json')`, 'SEALED_TS_NATIVE_FOLDER'],
      ['wrong-source', 'native-api.ts', `export const SOURCE = '${generation.native_paths.source}'`, "export const SOURCE = '/fixture/moving-main-checkout'", 'SEALED_TS_SOURCE_PATH'],
      ['ts-count', 'native-api.ts', `Object.keys(map.files).length === ${count})`, `Object.keys(map.files).length === ${count + 1})`, 'SEALED_TS_MAP_COUNT'],
      ['host-count', 'host.py', `))==${count},'source-map-identity'`, `))==${count + 1},'source-map-identity'`, 'SEALED_HOST_MAP_COUNT'],
      ['bridge-package', 'bridge.py', "c['SOURCE'] / 'package.json'", "c['OLD'] / 'package.json'", 'SEALED_BRIDGE_PATHS'],
      // Same count, so only the exact tool tail comparison refuses these.
      ['bridge-tool-path', 'bridge.py', "paths.append(Path(item['path']))", "paths.append(Path(item['path'] + '.substituted'))", 'SEALED_BRIDGE_PATHS'],
      ['bridge-tool-order', 'bridge.py', "sorted((native.get('bindings') or {}).items())", "sorted((native.get('bindings') or {}).items(), reverse=True)", 'SEALED_BRIDGE_PATHS'],
    ] as [string, string, string, string, string][]) {
      const copy = join(`${real}.sealed`, `kit-${label}`)
      cpSync(sealedKit, copy, { recursive: true })
      const api = readFileSync(join(copy, member), 'utf8')
      expect(api.split(from).length).toBe(2)
      writeFileSync(join(copy, member), api.replace(from, to))
      const run = check(copy, { edited: {} })
      expect([run.doc, run.code]).toEqual([{ edited: code }, 0])
      rmSync(copy, { recursive: true, force: true })
    }
  })

  control('GEN-NEG-01', 'without a window the evidence stays HELD: wrapper.window missing, no binding', () => {
    const o = fresh('out')
    const run = generate(o, ['--bootstrap-attempt', attempt.attempt, '--dev2-facts', dev2, '--test2-observation', test2], 'observe')
    withStageDoc(run, () => expect(run.code).toBe(0))
    const generation = readJson(join(o, 'generation.json'))
    expect(generation.missing.map((m: { field: string }) => m.field)).toContain('wrapper.window')
    expect(generation.native_wrapper_state).toBe('PROVISIONAL_UNRESOLVED_FIELDS')
    expect(readJson(join(o, 'plan.json')).binding).toBeNull()
  })

  control('GEN-NEG-02', 'without bootstrap evidence authority and expected stay missing and decisions are withheld', () => {
    const o = fresh('out')
    const run = generate(o, ['--decisions', window])
    withStageDoc(run, () => expect(run.code).toBe(0))
    const generation = readJson(join(o, 'generation.json'))
    const fields = generation.missing.map((m: { field: string }) => m.field)
    for (const f of ['wrapper.authority', 'wrapper.expected', 'wrapper.native']) expect(fields).toContain(f)
    expect(generation.withheld_until_wrapper_resolved).toEqual(['decisions.window'])
    expect(generation.bootstrap).toBeNull()
  })

  control('GEN-NEG-03', 'window decisions that are malformed, unordered, partial or before the bootstrap run are refused', () => {
    const cases: [unknown, string][] = [
      [{ window: { ...WINDOW, start_utc: '2030-01-02 08:00' } }, 'MALFORMED:window.start_utc'],
      [{ window: { start_utc: WINDOW.end_utc, end_utc: WINDOW.start_utc } }, 'MALFORMED:window'],
      [{ window: { start_utc: WINDOW.start_utc } }, 'MALFORMED:window'],
      [{ window: { start_utc: '2000-01-01T00:00:00Z', end_utc: '2000-01-02T00:00:00Z' } }, 'WINDOW_BEFORE_BOOTSTRAP'],
    ]
    for (const [decisions, code] of cases) refused(code, ['--bootstrap-attempt', attempt.attempt, '--decisions', inputFile('w.json', decisions)])
  }, 4 * RUN_TIMEOUT_MS)

  control('GEN-NEG-04', 'typed authority, kit or MI values in generate decisions are refused', () => {
    refused('TYPED_DERIVED_INPUT:originals', ['--decisions', inputFile('d.json', { originals: { authority: { path: '/x', sha256: '0'.repeat(64) } } })])
    refused('TYPED_DERIVED_INPUT:operator', ['--decisions', inputFile('d.json', { operator: { binding_path: '/x' } })])
    refused('DECISION_IN_WRONG_MODE:mi', ['--decisions', inputFile('d.json', { mi: MI })])
  }, 3 * RUN_TIMEOUT_MS)

  control('GEN-NEG-05', 'a hand-written authority record is never accepted as bootstrap evidence', () => {
    const record = inputFile('authority-claim.json', { accepted: true, commit: C.release, job: FAKE_JOB })
    refused('MALFORMED:bootstrap-attempt', ['--bootstrap-attempt', record])
    const dir = fresh('claim-dir')
    mkdirSync(dir)
    writeFileSync(join(dir, 'authority.json'), readFileSync(record))
    refused('BOOTSTRAP:RECEIPT_POPULATION:authority.json', ['--bootstrap-attempt', dir])
  }, 2 * RUN_TIMEOUT_MS)

  control('GEN-NEG-06', 'native acceptance with wrong paths, identity, evidence or source map bytes is refused at attach', () => {
    const doc = readJson(altNative)
    const cases: [unknown, string][] = [
      [{ ...doc, output: `${doc.output}-other` }, 'NATIVE_ACCEPTANCE:paths'],
      [{ ...doc, accepted: 'yes' }, 'NATIVE_ACCEPTANCE:identity'],
      [{ ...doc, external_evidence: { ...doc.external_evidence, operator_route: ' ' } }, 'NATIVE_ACCEPTANCE:external_evidence'],
      [{ ...doc, bindings: { ...doc.bindings, source_map: { ...doc.bindings.source_map, sha256: sha256('other map') } } },
        'NATIVE_ACCEPTANCE:source_map_bytes'],
      [{ ...doc, bindings: { ...doc.bindings, scp: doc.bindings.ssh } }, 'NATIVE_ACCEPTANCE:bindings.scp'],
    ]
    for (const [value, code] of cases) stageRefused('attach-native', alt, ['--native-acceptance', inputFile('n.json', value)], code)
  }, 5 * RUN_TIMEOUT_MS)

  control('GEN-NEG-07', 'the attempt for R is the wrong Source for another commit', () => {
    refused('BOOTSTRAP:WRONG_SOURCE', ['--bootstrap-attempt', attempt.attempt], 'generate', C.unreleased!)
  })

  control('GEN-NEG-08', 'a commit without its annotated Release tag gets no release receipt', () => {
    const o = fresh('out')
    const run = generate(o, [], 'generate', C.unreleased!)
    withStageDoc(run, () => expect(run.code).toBe(0))
    const generation = readJson(join(o, 'generation.json'))
    expect(generation.release_receipt).toEqual({ state: 'ABSENT', reason: `local tag ${TAG} does not name R` })
    expect(generation.missing.map((m: { field: string }) => m.field)).toContain('source.release_receipt')
    expect(existsSync(join(o, 'source', 'release-receipt.json'))).toBe(false)
  })
})

describe('dev2 facts route', () => {
  control('DEV2-NEG-01', 'the retired ADMIN-DOMAIN route and legacy v3 fact documents are refused', () => {
    const legacy = ['/usr/bin/python3', '-I', '-S', '-B', join(realpathSync(fx.repo), TEST2, 'M-recovery-facts-a53d8130-v3/capture-facts.py'),
      '--attest-admin-domain-v1']
    refused('LEGACY_ATTESTATION_ROUTE', ['--dev2-facts', dev2Receipt({ argv: legacy })], 'observe')
    refused('LEGACY_ATTESTATION_ROUTE', ['--dev2-facts', dev2Receipt({ doc: d => { d.policy = 'ADMIN-DOMAIN' } })], 'observe')
    const v3 = inputFile('dev2-v3.json', { kind: 'DATA_ONLY_NOT_ADMISSION', status: 'UNACCEPTED', accepted: null, native_admission: null,
      dev2: { hostname: 'fixture-dev2', account: 'horde', uid: 1000, boot: '00000000-0000-4000-8000-000000000001' }, tools: {} })
    refused('MALFORMED:dev2-facts', ['--dev2-facts', v3], 'observe')
  }, 3 * RUN_TIMEOUT_MS)

  control('DEV2-NEG-02', 'a receipt off the exact collector argv, exit, policy binding or shape is refused', () => {
    const argv = ['/usr/bin/python3', '-S', '-B', join(realpathSync(fx.repo), COLLECTOR), '--capture']
    const cases: [string, string][] = [
      [dev2Receipt({ argv }), 'DEV2_ROUTE:argv'],
      [dev2Receipt({ exit: '1\n' }), 'DEV2_ROUTE:exit'],
      [dev2Receipt({ stderr: 'warning\n' }), 'DEV2_ROUTE:exit'],
      [dev2Receipt({ doc: d => { d.old_capture.bindings.source_map.sha256 = sha256('other M map') } }), 'DEV2_ROUTE:binding'],
      [dev2Receipt({ doc: d => { d.dev2.uid = 0 } }), 'OBSERVATION_SHAPE:dev2'],
    ]
    for (const [dir, code] of cases) refused(code, ['--dev2-facts', dir], 'observe')
    const extra = dev2Receipt()
    writeFileSync(join(extra, 'notes'), 'extra\n')
    refused('DEV2_RECEIPT_POPULATION', ['--dev2-facts', extra], 'observe')
  }, 6 * RUN_TIMEOUT_MS)
})
// Each mutation breaks one original acceptance predicate; the generator re-validates and refuses.
const MUTATION_CODES: [string, string, string][] = [
  ['BOOT-NEG-01', 'failed_job', 'STATUS:state'],
  ['BOOT-NEG-02', 'bad_exit', 'UNIT_FAILED'],
  ['BOOT-NEG-03', 'failure_row', 'UNIT_FAILED'],
  ['BOOT-NEG-04', 'missing_skip', 'SKIP_SET'],
  ['BOOT-NEG-05', 'changed_skip', 'SKIP_SET'],
  ['BOOT-NEG-06', 'oom', 'STATUS:oom_notes'],
  ['BOOT-NEG-07', 'timeout', 'STATUS:timeout_s'],
  ['BOOT-NEG-08', 'wait_timed_out', 'WAIT'],
  ['BOOT-NEG-09', 'caps', 'STATUS:cpus'],
  ['BOOT-NEG-10', 'network', 'STATUS:network'],
  ['BOOT-NEG-11', 'host', 'STATUS:remote_host'],
  ['BOOT-NEG-12', 'cleanup', 'STATUS:cleanup_state'],
  ['BOOT-NEG-13', 'artifacts_truncated', 'RESULTS_ARTIFACTS'],
  ['BOOT-NEG-14', 'truncated_run_log', 'RUN_LOG:UNIT-EXIT'],
  ['BOOT-NEG-15', 'nonce_proof', 'NONCE_MISMATCH:proof'],
  ['BOOT-NEG-16', 'job_mismatch', 'JOB_MISMATCH:wait'],
  ['BOOT-NEG-17', 'proof_pins', 'PROOF_PINS:binary'],
  ['BOOT-NEG-18', 'wrong_source_proof', 'WRONG_SOURCE:proof'],
  ['BOOT-NEG-19', 'stale_packet', 'STALE_PACKET'],
  ['BOOT-NEG-20', 'context_extra', 'CONTEXT_POPULATION'],
  ['BOOT-NEG-21', 'retained_changed', 'RETAINED_COPY:run.log'],
  ['BOOT-NEG-22', 'cancelled', 'STATUS:cancel_requested_at'],
  ['BOOT-NEG-23', 'unit_summary_missing', 'RUN_LOG:UNIT-SUMMARY'],
  ['BOOT-NEG-24', 'image_malformed', 'IMAGE_ID'],
  ['BOOT-NEG-25', 'image_mismatch', 'IMAGE_ID'],
  ['BOOT-NEG-26', 'phase_records', 'PHASE_RECORD_BOUND:wait'],
]

describe('broken bootstrap evidence', () => {
  control('BOOT-NEG-27', 'absent image with exact seals accepts; a wrong seal still refuses (R116)', () => {
    const built = buildAttempt('image_absent')
    const out = fresh('image-absent-positive')
    const run = generate(out, ['--bootstrap-attempt', built.attempt, '--decisions', inputFile('w.json', { window: WINDOW })])
    expect(run.code).toBe(0)
    const generation = readJson(join(out, 'generation.json'))
    expect(generation.bootstrap.image_id).toBeNull()
    expect(generation.bootstrap.image_identity_basis).toBe('SEALED_CANONICAL_CONTEXT_AND_EXACT_SOURCE_TREE_BUILD_PROOF')
    appendFileSync(join(built.attempt, 'context-seal.json'), '\n')
    refused('BOOTSTRAP:CONTEXT_SEAL', ['--bootstrap-attempt', built.attempt, '--decisions', inputFile('w.json', { window: WINDOW })])
    assertNoLeak(run)
  }, 4 * RUN_TIMEOUT_MS + TEST_MARGIN_MS)
  for (const [id, mutation, code] of MUTATION_CODES) {
    control(id, `${mutation} is refused as BOOTSTRAP:${code}`, () => {
      const built = buildAttempt(mutation)
      refused(`BOOTSTRAP:${code}`, ['--bootstrap-attempt', built.attempt, '--decisions', inputFile('w.json', { window: WINDOW })])
    }, 2 * RUN_TIMEOUT_MS + TEST_MARGIN_MS)
  }
})

describe('retained real reference evidence', () => {
  // The public bytes of the real v5 job (an M-era attempt) through the same evidence parser. A shape
  // control only: it yields parsed facts, never an authority record or R acceptance credit.
  control('BOOT-REF-01', 'the retained real v5 scheduler outputs, logs and proof pass check_evidence without credit', () => {
    const harness = [
      'import json, os, sys',
      "bs = {'__name__': 'reference_shape', '__file__': sys.argv[1]}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), bs)",
      'ref = sys.argv[2]',
      'def doc(name): return json.load(open(os.path.join(ref, name)))',
      "def raw(name): return open(os.path.join(ref, name), 'rb').read()",
      "prepared, result = doc('prepared.json'), doc('submit-result.json')",
      "argv = prepared['argv']",
      "facts = bs['check_evidence']({'job': result['job_id'], 'name': argv[argv.index('--name') + 1],",
      "    'commit': prepared['source']['commit'], 'tree': prepared['source']['tree'], 'nonce': prepared['nonce'],",
      "    'context': prepared['context'], 'submitted_at': result['at'], 'status': doc('status.stdout'),",
      "    'wait': doc('wait.stdout'), 'results': doc('results.stdout'), 'build_log': raw('build.log'),",
      "    'run_log': raw('run.log'), 'proof_raw': raw('provenance.json'), 'binding': doc('build-binding.json')},",
      "    json.load(open(sys.argv[3])))",
      'print(json.dumps(facts, sort_keys=True))',
    ].join('\n')
    const reference = join(ROUTE, 'bootstrap', 'reference-v5-j20261225174159-26cb83')
    const run = python(['-c', harness, join(ROUTE, 'bootstrap.py'), reference, join(ROUTE, 'bootstrap', 'policy.json')])
    expect(run.stderr).toBe('')
    expect(run.code).toBe(0)
    expect(run.doc.unit).toEqual({ tests: 70220, passed: 70195, skipped: 25, failure: 0, error: 0, exits: [0, 0, 0],
      original_skip_set_identity: true })
    expect(run.doc.remote_host).toBe('gmahoney-test.ov-agent-farm.svc.cluster.local')
    expect(run.doc.image_id).toBeNull()
    expect(run.doc.image_identity_basis).toBe('NOT_IN_SCHEDULER_PUBLIC_OUTPUTS')
    for (const key of ['accepted', 'full_unit_credit', 'ordered_M_provenance_credit', 'commit']) expect(key in run.doc).toBe(false)
  })
})

describe('MI phase driver', () => {
  // Static only: loads the driver without running a phase; every phase effect stays with MI.
  control('MIPH-POS-01', 'mi-phase.py exposes exactly the fixed phase order, runs no shell and emits or records no environment value', () => {
    const harness = [
      'import json, sys',
      "scope = {'__name__': 'mi_phase_static', '__file__': sys.argv[1]}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), scope)",
      "print(json.dumps({'order': scope['ORDER'], 'repeat': sorted(n for n, p in scope['PHASES'].items() if p['repeat']),",
      "    'decisions': sorted(scope['DECISIONS'])}))",
    ].join('\n')
    const run = python(['-c', harness, routeIn('mi-phase.py')])
    expect([run.stderr, run.code]).toEqual(['', 0])
    const boot = (which: string) => ['render', 'prepare', 'check-prepared', 'submit', 'wait', 'status', 'results', 'retain', 'validate']
      .map(verb => `${which}-${verb}`)
    expect(run.doc.order).toEqual(['fetch-main', 'select-main', 'guide-apply', 'guide-commit', 'ff-bptr', 'readme-commit', 'kit-stage',
      'kit-commit', 'candidate-p', 'npm-unpublished', 'successor-adopt', ...boot('pre'), 'main-guard', 'local-main', 'push-main', 'main-verify',
      'npm-auth', 'npm-registry', 'bun-whoami', 'host-ad', 'release-version', 'release-changelog', 'release-stage', 'release-commit',
      'release-tag', 'shipped-guard', ...boot('r'),
      'dev2-capture', 'test2-capture', 'test2-observation', 'generate', 'qualify-native', 'attach-native', 'admit', 'prove', 'seal'])
    expect(run.doc.repeat).toEqual(['pre-wait', 'r-wait'])
    expect(run.doc.decisions).toEqual(['mi', 'native_evidence', 'review_decisions', 'semantic_review', 'successor', 'user_ok_guide',
      'user_permission', 'window'])
    const source = readFileSync(routeIn('mi-phase.py'), 'utf8')
    for (const banned of ['shell=True', 'os.environ', 'getenv', '--force', '--no-verify', 'git config', 'npm publish', "'publish'",
      'rmtree', 'kit_prune', "'set'", "'login'", "'install'"]) {
      expect(`${banned}:${source.includes(banned)}`).toBe(`${banned}:false`)
    }
    // The one config argv is SR-2.4a's read of the npm registry; nothing changes configuration.
    expect(source.split('\n').filter(line => line.includes("'config'"))).toEqual(["NPM_REGISTRY_READ = ['config', 'get', 'registry']"])
  })

  // Behavioural: the real driver over throwaway repos (bare origin, main checkout, b.ptr worktree) through
  // real local /usr/bin/git only; npm is a FAKE child. Seeded earlier records are FIXTURE, never MI evidence.
  const STOP = (code: string) => ({ exit: 3, state: 'STOP', ok: null, code })
  const PASSED = { exit: 0, state: 'EXITED', ok: true, code: null }
  function miFixture(scenario: string): any {
    const work = fresh(`miph-${scenario}`)
    mkdirSync(work)
    const run = python([routeIn('mi-phase-fixture.py'), routeIn('mi-phase.py'), work, scenario])
    expect([run.stderr, run.code]).toEqual(['', 0])
    return run.doc
  }

  describe('successor adoption', () => {
    // The isolated supervisor owns a fresh fixture session: 3 s work + 150 ms TERM grace + 700 ms
    // KILL/join/drain, leaving startup/response margin under Bun's default 5 s. No outer direct-child
    // timeout may abandon that ownership. All legacy Python/MI-scenario bounds stay with their callers.
    let successorSeed = ''

    function ownedSuccessor(work: string, scenario: string, seed?: string): { child: ReturnType<typeof spawnSync>; doc: any } {
      mkdirSync(work)
      const child = spawnSync(PYTHON, [...PY_FLAGS, routeIn('mi-phase-fixture.py'), '--successor-owner', routeIn('mi-phase.py'), work,
        scenario, ...(seed ? [seed] : [])], {
        cwd: fx.root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES * 6 + 65536,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: EXTRAS }),
      })
      let doc: any
      try { doc = JSON.parse(String(child.stdout)) } catch { /* fail closed below */ }
      if (child.error || child.status !== 0 || String(child.stderr) !== '' || doc?.owner?.complete !== true) {
        // No ordinary throw/afterAll cleanup while the supervisor's join/drain proof is unavailable.
        console.error('successor fixture owner did not establish settlement; refusing fixture cleanup')
        console.error(JSON.stringify({ status: child.status, errorCode: child.error && 'code' in child.error ? child.error.code : undefined, owner: doc?.owner,
          supervisorStderr: String(child.stderr) }))
        process.exit(1)
      }
      return { child, doc }
    }

    function successorRun(work: string, scenario: string, seed?: string): Run {
      const { child, doc } = ownedSuccessor(work, scenario, seed)
      if (doc.owner.failure !== null) throw new Error(doc.owner.failure)
      return parsed({ ...child, status: doc.run.code, signal: doc.run.signal,
        stdout: doc.run.stdout, stderr: doc.run.stderr })
    }

    function successorCase(scenario: string): any {
      const run = successorRun(fresh(`miph-${scenario}`), scenario, successorSeed)
      expect([run.stderr, run.code]).toEqual(['', 0])
      return run.doc
    }

    beforeAll(() => {
      successorSeed = fresh('miph-successor-seed')
      const run = successorRun(successorSeed, 'successor-seed')
      expect([run.stderr, run.code, run.doc]).toEqual(['', 0, { ready: true }])
    })

    test.each([
      ['normal', null, 0, null, []],
      ['term', 'OWNER_DEADLINE', 0, null, ['SIGTERM']],
      ['kill', 'OWNER_DEADLINE', null, 'SIGKILL', ['SIGTERM', 'SIGKILL']],
      ['parent-error', 'OWNER_DESCENDANTS_AFTER_EXIT', 23, null, ['SIGTERM', 'SIGKILL']],
    ] as const)('owner control %s joins its group and drains output before cleanup', (mode, failure, code, signal, signals) => {
      const work = fresh(`miph-owner-${mode}`)
      const { child, doc } = ownedSuccessor(work, `owner-control-${mode}`)
      const { owner, run } = doc
      try {
        const ready = readJson(join(work, 'owner-ready.json'))
        expect([ready.parent, ready.pgid]).toEqual([owner.pid, owner.pgid])
        expect(owner.pid).toBe(owner.pgid)
        expect([owner.failure, run.code, run.signal, owner.signals]).toEqual([failure, code, signal, [...signals]])
        expect(owner.events).toContain('child-exit-observed')
        expect(owner.events).toContain('stdout-eof')
        expect(owner.events).toContain('stderr-eof')
        expect(owner.events.at(-1)).toBe('children-and-output-settled')
        expect(owner.events.indexOf('child-joined')).toBeGreaterThan(owner.events.indexOf('spawned-session'))
        expect(owner.reaped).toContainEqual([owner.pid, signal === 'SIGKILL' ? -9 : code])
        // Actual pid probes cover both Python generations, plus the acknowledged descendant (zombies fail).
        for (const pid of [child.pid, owner.pid, ...(ready.descendant ? [ready.descendant] : [])]) {
          let errorCode: string | undefined
          try { process.kill(pid, 0) } catch (error) { errorCode = (error as NodeJS.ErrnoException).code }
          expect(errorCode).toBe('ESRCH')
        }
        if (mode === 'normal') {
          expect([run.stdout, run.stderr]).toEqual(['NORMAL-STDOUT\n', 'NORMAL-STDERR\n'])
        } else {
          expect(run.stdout.startsWith('DESCENDANT-ACK\nPARENT-ACK\n')).toBe(true)
          if (mode === 'term') {
            expect(run.stdout).toBe(`DESCENDANT-ACK\nPARENT-ACK\nDESCENDANT-TERM-TAIL\nPARENT-JOINED:${ready.descendant}:0\n`)
            expect(run.stderr).toBe('DESCENDANT-STDERR-TAIL\n')
          } else {
            expect(owner.reaped).toContainEqual([ready.descendant, -9])
            expect([run.stdout, run.stderr]).toEqual(['DESCENDANT-ACK\nPARENT-ACK\n', ''])
          }
        }
        // These checks run with the directory still present, after real waits/EOF and before any removal.
        expect(existsSync(join(work, 'owner-ready.json'))).toBe(true)
      } finally {
        rmSync(work, { recursive: true, force: true })
      }
      expect(existsSync(work)).toBe(false)
    })

    test('has no child or ref effect, preserves all 38 original files and handoffs, and binds C to one descendant', () => {
      expect(successorCase('successor-adoption')).toEqual({
        adopt: { exit: 0, state: 'DERIVED', ok: true, code: null }, no_child: true,
        new_records: ['successor-adopt.intent.json', 'successor-adopt.result.json'], refs_unchanged: true,
        history_unchanged: true, handoffs_unchanged: true, distinct: true, tree: true, full_entries: true,
        replay: STOP('PHASE_ALREADY_RUN_NEVER_REPLAY'), selections: { current_candidate: true, 'pre-render': true },
      })
    })

    test('main transitions select the descendant in all four dispatched intents', () => {
      const names = ['main-guard', 'local-main', 'push-main', 'main-verify']
      expect(successorCase('successor-main')).toEqual({
        phases: Object.fromEntries(names.map(name => [name, PASSED])),
        selections: Object.fromEntries(names.map(name => [name, true])),
      })
    })

    test('release gate builders select the same descendant for all six consumers', () => {
      const names = ['npm-auth', 'npm-registry', 'bun-whoami', 'host-ad', 'release-version', 'release-changelog']
      expect(successorCase('successor-release-gates')).toEqual({ selections: Object.fromEntries(names.map(name => [name, true])) })
    })

    test('release stage and commit intents select the descendant and the tagged child reaches the shipped guard', () => {
      expect(successorCase('successor-release')).toEqual({
        phases: Object.fromEntries(['release-stage', 'release-commit', 'release-tag'].map(name => [name, PASSED])),
        selections: { 'release-stage': true, 'release-commit': true }, release_parent: true, shipped_candidate: true,
        npm_still_original: true, changed_decision: ['STOP', 'SUCCESSOR_NOT_ADOPTED'],
      })
    })

    const refusals = [
      ['missing-npm', 'PRIOR_INCOMPLETE:npm-unpublished', 'STOP'],
      ['failed-npm', 'STOPPED:npm-unpublished', 'STOP'],
      ['uncertain-npm', 'UNCERTAIN_NEVER_REPLAY:npm-unpublished', 'STOP'],
      ['missing-decision', 'DECISION_MISSING:successor', 'HELD'],
      ['reference', 'SUCCESSOR_DECISION', 'STOP'],
      ['commit', 'SUCCESSOR_FULL_COMMIT', 'STOP'],
      ['tree', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['blob', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['mode', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['history-binding', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['handoff-binding', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['patch-binding', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['history-bytes', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['patch-bytes', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['same-commit', 'SUCCESSOR_NOT_DESCENDANT', 'STOP'],
      ['unrelated-commit', 'SUCCESSOR_NOT_DESCENDANT', 'STOP'],
      ['effective-mode', 'SUCCESSOR_SCOPE_OR_MODE', 'STOP'],
      ['outside-scope', 'SUCCESSOR_SCOPE_OR_MODE', 'STOP'],
      ['npm-bytes', 'SUCCESSOR_NPM_EVIDENCE', 'STOP'],
      ['handoff-bytes', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['entry-omitted', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['commit-replaced', 'SUCCESSOR_BINDING_MISMATCH', 'STOP'],
      ['guide-not-patch', 'SUCCESSOR_GUIDE_PATCH', 'STOP'],
      ['driver-not-committed', 'SUCCESSOR_DRIVER_NOT_COMMITTED', 'STOP'],
    ] as const
    test.each(refusals)('refuses %s with exact %s / %s and no record effect', (cause, code, state) => {
      expect(successorCase(`successor-negative-${cause}`)).toEqual({ exit: 3, state, ok: null, code,
        old_unchanged: true, no_intent: true })
    })
  })

  control('MIPH-RUN-01', 'the real route commits G on main at SEL, then README and kit on b.ptr at G, fast-forwards local main G to P, pushes SEL to P once to a local bare origin and tags R, each intent before its effect', () => {
    const doc = miFixture('happy')
    const real = ['fetch-main', 'guide-apply', 'guide-commit', 'ff-bptr', 'readme-commit', 'kit-stage', 'kit-commit', 'candidate-p',
      'npm-unpublished', 'main-guard', 'local-main', 'push-main', 'main-verify', 'npm-auth', 'npm-registry', 'bun-whoami', 'host-ad',
      'release-stage', 'release-commit', 'release-tag']
    expect(doc.phases).toEqual(Object.fromEntries(real.map(name => [name, [0, true]])))
    // Real chain SEL -> G -> README -> kit P, no merge; G's only delta is the guide file.
    expect([doc.chain, doc.guide_delta]).toEqual([[true, true, true, '0'], 'M\tdocs/testing-guide.md'])
    // [origin main, local main] after each real phase: G stays local and unpublished until the one SEL -> P push.
    const atG = ['guide-commit', 'ff-bptr', 'readme-commit', 'kit-stage', 'kit-commit', 'candidate-p', 'npm-unpublished', 'main-guard']
    const atP = ['push-main', 'main-verify', 'npm-auth', 'npm-registry', 'bun-whoami', 'host-ad', 'release-stage', 'release-commit',
      'release-tag']
    expect(doc.refs_after).toEqual({ 'fetch-main': ['SEL', 'SEL'], 'guide-apply': ['SEL', 'SEL'], ...Object.fromEntries(atG.map(n => [n, ['SEL', 'G']])),
      'local-main': ['SEL', 'P'], ...Object.fromEntries(atP.map(n => [n, ['P', 'P']])) })
    expect(doc.gates).toBe(true)
    expect(doc.intent_first).toBe(true)
    expect([doc.kit_frozen, doc.kit_modes]).toEqual([6, ['100644', '100644', '100644', '100644', '100644', '100755']])
    expect([doc.tracked_frozen, doc.helper_in_kit_commit, doc.helper_not_in_readme_commit])
      .toEqual([['scripts/sched-lanes/collab1-part.ts', 'tests/sched-lanes.test.ts'], 'M\tscripts/sched-lanes/collab1-part.ts', true])
    expect([doc.sched_test_in_kit_commit, doc.sched_test_not_in_readme_commit]).toEqual(['M\ttests/sched-lanes.test.ts', true])
    expect(doc.guide_frozen).toEqual(['mode', 'new_blob', 'new_sha256', 'old_blob', 'path'])
    expect([doc.p_parent_count, doc.local_main_is_p, doc.origin_main_is_p, doc.release_parent_is_p]).toEqual(['3', true, true, true])
    expect([doc.tag_kind, doc.tag_commit_is_release, doc.origin_has_no_tag, doc.messages_trailer]).toEqual(['tag', true, true, true])
    expect(doc.npm).toEqual({ published_versions: 2, versions_sha256: sha256('["0.19.0","0.20.0"]\n') })
  })

  control('MIPH-NPM-01', 'the pure npm versions check passes only a bounded valid version list without the target; present, malformed, non-string, nonzero and oversize STOP', () => {
    const fail = (code: string) => [false, code]
    expect(miFixture('npm-pure')).toEqual({
      absent: [true, null], present: fail('VERSION_ALREADY_PUBLISHED'), singleton: [true, null],
      singleton_present: fail('VERSION_ALREADY_PUBLISHED'), malformed: fail('NPM_VIEW_MALFORMED'), nonstring: fail('NPM_VIEW_SHAPE'),
      not_version: fail('NPM_VIEW_SHAPE'), empty: fail('NPM_VIEW_SHAPE'), object: fail('NPM_VIEW_SHAPE'), nonzero: fail('NPM_VIEW_EXIT'),
      e404: fail('NPM_VIEW_EXIT'), oversize: fail('NPM_VIEW_OVERSIZE'), not_utf8: fail('NPM_VIEW_MALFORMED'),
    })
  })

  control('MIPH-NPM-02', 'npm-unpublished queries the canonical registry as JSON through the dispatcher and propagates a FAKE npm nonzero exit exactly', () => {
    const argvTail = ['view', 'claude-slack-channel-bots', 'versions', '--json', '--registry=https://registry.npmjs.org/']
    const row = (mainExit: number, ok: boolean, exit: number, code: string | null) =>
      ({ main_exit: mainExit, ok, exit, code, argv_tail: argvTail, intent_first: true })
    expect(miFixture('npm-dispatch')).toEqual({ absent: row(0, true, 0, null), present: row(3, false, 0, 'VERSION_ALREADY_PUBLISHED'),
      nonzero: row(7, false, 7, 'EXITED'), malformed: row(3, false, 0, 'NPM_VIEW_MALFORMED') })
  })

  control('MIPH-NEG-01', 'a passed phase never replays, records are O_EXCL, and a launch failure keeps its intent and STOPs every later phase', () => {
    expect(miFixture('no-replay')).toEqual({ first: PASSED, again: STOP('PHASE_ALREADY_RUN_NEVER_REPLAY'), unchanged: true,
      o_excl: 'EXISTS_REFUSED', launch: { exit: 3, state: 'LAUNCH_FAILED', ok: false, code: 'LAUNCH_FAILED' },
      launch_state: 'LAUNCH_FAILED', launch_intent_kept: true, then: STOP('STOPPED:fetch-main') })
  })

  control('MIPH-NEG-02', 'a prior failed, uncertain (intent without result) or missing record refuses the next phase and writes nothing', () => {
    const unchanged = (code: string) => ({ ...STOP(code), unchanged: true })
    expect(miFixture('prior')).toEqual({ failed: unchanged('STOPPED:fetch-main'), uncertain: unchanged('UNCERTAIN_NEVER_REPLAY:fetch-main'),
      missing: unchanged('PRIOR_INCOMPLETE:fetch-main'), uncertain_same_phase: STOP('UNCERTAIN_NEVER_REPLAY:fetch-main') })
  })

  control('MIPH-NEG-03', 'a repeatable wait phase stops at its record bound, after a terminal record and on a numbering gap', () => {
    const unchanged = (code: string) => ({ ...STOP(code), unchanged: true })
    expect(miFixture('repeats')).toEqual({ bound: unchanged('PHASE_RECORD_BOUND'), complete: unchanged('PHASE_COMPLETE'),
      gap: unchanged('RECORD_GAP:pre-wait') })
  })

  control('MIPH-NEG-04', 'a missing decision is HELD with nothing recorded, while a failed pre-state is a recorded STOP_BEFORE_EFFECT that blocks later phases', () => {
    expect(miFixture('held-stop')).toEqual({
      held: { exit: 3, state: 'HELD', ok: null, code: 'DECISION_MISSING:user_ok_guide', unchanged: true },
      stop: STOP('GUIDE_PATCH_NOT_REVIEWED_BYTES'), stop_record: ['STOP_BEFORE_EFFECT', false, 'GUIDE_PATCH_NOT_REVIEWED_BYTES'],
      stop_has_intent: false, later: STOP('STOPPED:guide-apply'),
    })
  })

  control('MIPH-NEG-05', 'origin main moving after selection fails main-guard, and a push racing a new origin commit propagates git\'s exit and blocks main-verify', () => {
    expect(miFixture('main-race')).toEqual({ guard_main_dirty: STOP('MAIN_CHECKOUT_NOT_CLEAN'),
      guard: { exit: 3, state: 'EXITED', ok: false, code: 'MAIN_MOVED_SINCE_SELECTION' }, origin_moved: true })
    expect(miFixture('push-race')).toEqual({ push: { exit: 1, state: 'EXITED', ok: false, code: 'EXITED' }, record: [1, false, 'EXITED'],
      origin_kept_race: true, later: STOP('STOPPED:push-main') })
  })

  control('MIPH-NEG-06', 'local-main refuses a dirty main checkout or a local main other than the guide commit G before any fast-forward', () => {
    expect(miFixture('local-main')).toEqual({ dirty: STOP('MAIN_CHECKOUT_NOT_CLEAN'), dirty_record: 'STOP_BEFORE_EFFECT',
      moved: STOP('LOCAL_MAIN_NOT_GUIDE'), main_not_moved_to_p: true })
  })

  control('MIPH-NEG-07', 'full raw Git IDs and exact guide rows reject wrong blobs, mode, path and status; kit and guide phases refuse an extra untracked file, a changed staged kit mode, blob or extra entry, and a changed staged guide blob in the main checkout', () => {
    const rawWork = fresh('raw-diff-regression')
    mkdirSync(rawWork)
    const raw = python([routeIn('raw-diff-regression.py'), routeIn('mi-phase.py'), rawWork])
    expect([raw.stderr, raw.code, raw.doc.successful ? '' : raw.doc.log]).toEqual(['', 0, ''])
    expect([raw.doc.tests, raw.doc.failures, raw.doc.errors, raw.doc.successful]).toEqual([7, 0, 0, true])
    expect(miFixture('kit-guide')).toEqual({ guide_apply: PASSED, guide_blob_changed: STOP('GUIDE_STAGE_NOT_EXPECTED'), guide_commit: PASSED,
      extra_untracked: STOP('KIT_PRE_STATE_NOT_KIT_ONLY'), stage: PASSED,
      mode_changed: STOP('KIT_STAGE_NOT_EXPECTED'), blob_changed: STOP('KIT_STAGE_NOT_EXPECTED'), extra_staged: STOP('KIT_STAGE_NOT_EXPECTED'),
      commit: PASSED })
  })

  control('MIPH-GUIDE-01', 'guide-apply and guide-commit run on the clean main checkout at SEL before b.ptr moves; G has sole parent SEL and only the guide delta and is not pushed; a dirty main, moved origin or main moved off G refuses before each effect', () => {
    const moved = STOP('MAIN_MOVED_SINCE_SELECTION')
    expect(miFixture('guide-route')).toEqual({ apply_main_dirty: STOP('MAIN_CHECKOUT_NOT_CLEAN'), apply_origin_moved: moved, apply: PASSED,
      apply_wt_untouched: [true, true], commit_origin_moved: moved, commit: PASSED,
      g_shape: [true, '1', 'M\tdocs/testing-guide.md', true, true],
      ff_main_dirty: STOP('MAIN_CHECKOUT_NOT_CLEAN'), ff_origin_moved: moved, ff: PASSED, bptr_is_g: true,
      readme_main_moved: STOP('LOCAL_MAIN_NOT_GUIDE') })
  })

  control('MIPH-GATE-01', 'npm-auth (npm whoami on the canonical registry) and host-ad (bun scripts/ad-version-check.ts patch) run after main-verify and before release-version, bound to P on b.ptr, local main and origin main; a FAKE failure STOPs with its own exit and blocks release-version', () => {
    const auth = ['whoami', '--registry=https://registry.npmjs.org/']
    const ad = ['scripts/ad-version-check.ts', 'patch']
    const exited = (exit: number, code: string) => ({ exit, state: 'EXITED', ok: false, code })
    expect(miFixture('release-gates')).toEqual({
      host_ad_first: STOP('PRIOR_INCOMPLETE:npm-auth'), version_first: STOP('PRIOR_INCOMPLETE:npm-auth'),
      auth_origin_not_p: STOP('MAIN_NOT_P'), auth_fail: exited(1, 'EXITED'), auth_fail_record: [1, false, 'EXITED'],
      auth_fail_blocks: STOP('STOPPED:npm-auth'), auth_shape: exited(3, 'NPM_AUTH_SHAPE'), auth: PASSED, auth_intent: [auth, true, true],
      registry: PASSED, bun: PASSED, ad_fail: exited(15, 'EXITED'), ad_fail_record: [15, false, 'EXITED'], ad_fail_blocks: STOP('STOPPED:host-ad'),
      ad_shape: exited(3, 'HOST_AD_PASS_LINE'), ad: PASSED, ad_intent: [ad, true, true],
    })
  })

  control('MIPH-AD-01', 'host-ad refuses before the agent-director check unless the installed client is exactly the version P pins in both package.json and bun.lock, and freezes that pin and version in its intent', () => {
    const LOCKED = { package_json_pin: '0.9.0', bun_lock_pin: '0.9.0', installed_version: '0.9.0',
      installed_path: 'node_modules/agent-director/package.json' }
    const lock = (why: string) => ['STOP', `INSTALLED_AD_NOT_LOCKED:${why}`]
    expect(miFixture('ad-lock')).toEqual({
      pinned: ['PASS', LOCKED], package_range: lock('package_pin'), package_missing: lock('package_pin'), package_malformed: lock('package_pin'),
      lock_workspace_other: lock('lock_pin'), lock_resolved_other: lock('lock_pin'), lock_missing: lock('lock_pin'), lock_not_utf8: lock('lock_pin'),
      installed_missing: lock('installed_missing'), installed_malformed: lock('installed_malformed'),
      installed_other_name: lock('installed_malformed'), installed_rc: lock('installed_version'),
      route_mismatch: STOP('INSTALLED_AD_NOT_LOCKED:installed_version'),
      route_record: ['STOP_BEFORE_EFFECT', false, 'INSTALLED_AD_NOT_LOCKED:installed_version'], route_no_effect: true,
      route_blocks: STOP('STOPPED:host-ad'), route: PASSED, route_intent: true,
    })
  })

  control('MIPH-GATE-02', 'npm-registry (SR-2.4a npm config get registry) and bun-whoami (SR-2.4b bun pm whoami) run read-only after npm-auth and before host-ad and release-version, bound to P; a non-canonical registry, a FAKE nonzero exit or a skipped gate STOPs, and the registry answer is kept only as a digest', () => {
    const exited = (exit: number, code: string) => ({ exit, state: 'EXITED', ok: false, code })
    const first = STOP('PRIOR_INCOMPLETE:npm-registry')
    expect(miFixture('identity-gates')).toEqual({
      bun_first: first, ad_first: first, version_first: first, registry_origin_not_p: STOP('MAIN_NOT_P'),
      registry_other: exited(3, 'NPM_REGISTRY_NOT_CANONICAL'), registry_lookalike: exited(3, 'NPM_REGISTRY_NOT_CANONICAL'),
      registry_fail: exited(1, 'EXITED'), registry_fail_blocks: STOP('STOPPED:npm-registry'), registry_no_slash: PASSED, registry: PASSED,
      registry_intent: [['config', 'get', 'registry'], true, true],
      registry_output_kept: ['npm-registry.intent.json', 'npm-registry.result.json'], registry_digest: true,
      bun_fail: exited(1, 'EXITED'), bun_fail_blocks: STOP('STOPPED:bun-whoami'), bun: PASSED, bun_intent: [['pm', 'whoami'], true, true],
      ad: PASSED,
    })
  })

  control('MIPH-SEL-01', 'the real select-main phase runs the committed shipped-bytes.py select-main on a clean main checkout at the fetched origin main, writes the formation receipt once and derives SEL for the next real phase', () => {
    expect(miFixture('select-main')).toEqual({ fetch: PASSED, select: PASSED, derived: true,
      receipt: ['R_FORMATION_RECEIPT_V1', 'refs/remotes/origin/main', true, true, true], intent: [true, true, true],
      again: STOP('PHASE_ALREADY_RUN_NEVER_REPLAY'), guide_apply: PASSED })
  })

  control('MIPH-SEL-02', 'select-main refuses a dirty main checkout or a local main ahead of, behind or diverged from the fetched origin main before any receipt', () => {
    const notOrigin = STOP('LOCAL_MAIN_NOT_ORIGIN')
    expect(miFixture('select-refusals')).toEqual({ fetch: PASSED, dirty: STOP('MAIN_CHECKOUT_NOT_CLEAN'), dirty_record: ['STOP_BEFORE_EFFECT', false],
      ahead: notOrigin, behind_fetch: PASSED, behind: notOrigin, divergent_fetch: PASSED, divergent: notOrigin,
      later: STOP('STOPPED:select-main'), no_receipt: true })
  })

  control('MIPH-LINK-01', 'candidate-p requires the guide patch link target tests/release-acceptance/test2/README.md as an ordinary file committed in P; absent, a directory, a symlink or a gitlink refuses', () => {
    expect(miFixture('link-target')).toEqual({ regular: true, executable: true, absent: false, directory: false, symlink: false, gitlink: false,
      stage: PASSED, commit: PASSED, candidate: { exit: 3, state: 'DERIVED', ok: false, code: 'GUIDE_LINK_TARGET_NOT_IN_P' },
      later: STOP('STOPPED:candidate-p') })
  })

  control('MIPH-NEG-08', 'only the reviewed collab1-part.ts and sched-lanes.test.ts modifications ride the README pre-state and the kit commit; their absence, other bytes, a mode change or any other tracked change STOP', () => {
    expect(miFixture('helper-guard')).toEqual({
      readme_helper_unmodified: STOP('HELPER_NOT_REVIEWED_BYTES'), readme_helper_other_bytes: STOP('HELPER_NOT_REVIEWED_BYTES'),
      readme_other_tracked: STOP('README_PRE_STATE'),
      readme_sched_test_unmodified: STOP('SCHED_TEST_NOT_REVIEWED_BYTES'), readme_sched_test_other_bytes: STOP('SCHED_TEST_NOT_REVIEWED_BYTES'),
      readme_other_test: STOP('README_PRE_STATE'), readme: PASSED,
      kit_other_tracked: STOP('KIT_PRE_STATE_NOT_KIT_ONLY'), kit_helper_other_bytes: STOP('HELPER_NOT_REVIEWED_BYTES'),
      kit_sched_test_other_bytes: STOP('SCHED_TEST_NOT_REVIEWED_BYTES'), kit_sched_test_mode: STOP('SCHED_TEST_MODE_CHANGED'),
      kit_other_test: STOP('KIT_PRE_STATE_NOT_KIT_ONLY'),
      stage: PASSED, commit: PASSED, kit_commit_scripts: 'M\tscripts/sched-lanes/collab1-part.ts',
      kit_commit_tracked_tests: 'M\ttests/sched-lanes.test.ts', clean: true,
    })
  })
})

describe('run identity', () => {
  // runCollabPart's supplied suffix is checked first, so a malformed one leaves no output and makes no call.
  control('RUNID-SRC-01', 'a malformed supplied run suffix refuses before any output directory, archive or transfer', async () => {
    for (const suffix of ['0123456789ABCDEF', '0123456789abcde', 'g123456789abcdef', '']) {
      const output = join(realpathSync(tmpdir()), `test2-runid-absent-${process.pid}-${counter++}`)
      const calls: string[][] = []
      const write = process.stdout.write
      let stdout = ''
      process.stdout.write = ((chunk: string | Uint8Array) => { stdout += String(chunk); return true }) as typeof process.stdout.write
      let code: number
      try {
        code = await runCollabPart(['a'.repeat(40), '--output', output], { async call(argv) { calls.push(argv); return { code: 0, text: '' } } },
          '/nonexistent/source', suffix)
      } finally {
        process.stdout.write = write
      }
      assertNoLeak({ code, stdout, calls })
      expect([code, stdout, calls, existsSync(output)]).toEqual([1, 'SCHED-LANES-COLLAB1 FAIL invalid invalid arguments\n', [], false])
    }
  })
})
describe('control map', () => {
  // Compares the declared registry, not executed tests, so a filtered run of other controls still passes.
  test('every producer control declared here is mapped once in check-map.json and every mapped ID is declared', () => {
    const all = MAP.producer_controls.map(row => row.id)
    expect(new Set(all).size).toBe(all.length)
    expect(new Set(DECLARED).size).toBe(DECLARED.length)
    const here = MAP.producer_controls.filter(row => row.test === 'tests/test2-bootstrap.test.ts').map(row => row.id).sort()
    expect([...DECLARED].sort()).toEqual(here)
    // The supplied-suffix controls run in the existing Source fixture; each is one test title there.
    const sched = readFileSync(join(import.meta.dir, 'sched-lanes.test.ts'), 'utf8')
    const others = MAP.producer_controls.filter(row => row.test !== 'tests/test2-bootstrap.test.ts')
    expect(others.map(row => [row.id, row.test])).toEqual(['02', '03', '04', '05'].map(n => [`RUNID-SRC-${n}`, 'tests/sched-lanes.test.ts']))
    for (const row of others) expect(`${row.id}:${sched.split(`'${row.id} `).length}`).toBe(`${row.id}:2`)
    expect(MAP.registry.producer_controls).toBe(all.length)
  })
})
