#!/usr/bin/env bun
/** Fixed test2 entry: complete Unit, every /ci integration script, then the real release pair.
 * Ordinary full /ci plus required Test 78 retain their original reader classifications.
 * Every heavy variant runs once; this does not claim the historical repeated matrix.
 */
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, fsyncSync, openSync, closeSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import * as ci from '../../../scripts/ci-run.ts'
import * as reader from '../../../scripts/ci-verdict.ts'
import * as matrix from '../../../scripts/real-agent-matrix.ts'
import { admitPair, digest, requirePair, verifySuitePopulation, type PairBinding } from '../../../ci-live/lib/release-pair.ts'
import { retainedPack, writePairReceipt } from '../../../ci-live/lib/retained-pack.ts'
export { writePairReceipt } from '../../../ci-live/lib/retained-pack.ts'
import { privateText } from '../../../ci-live/lib/guided-files.ts'
import { scanOutputs } from '../../../ci-live/lib/secrecy-scan.ts'
import { retireProcessGroup, processGroupMembers, recoverPair, type KernelProcess } from './release-recovery.ts'
import { runLocalUnit } from './release-unit.ts'
import { safeDockerInspect } from '../../../scripts/safe-docker-inspect.ts'

let suiteWindowEnd = Infinity
const activeChildren = new Set<() => Promise<void>>()
export function childBudget(timeout: number, windowEnd: number, now: number) {
  const budget = Math.min(timeout, windowEnd - now)
  requirePair(budget > 0, 'PAIR_WINDOW')
  return budget
}

export function completeIntegrationScripts(root: string) {
  const names = readdirSync(join(root, 'tests/integration')).filter(n => ci.isScriptFileName(n)).sort((a, b) => ci.scriptNameNumber(a)! - ci.scriptNameNumber(b)!)
  requirePair(names.includes('test-41-fmk-real-codex.sh') && names.includes('test-78-fmk-real-codex-bot.sh')
    && names.some(n => n.startsWith('test-75-')) && names.some(n => n.startsWith('test-31-')), 'PAIR_SUITE_DISCOVERY')
  return names
}

/** The same named tuple as the reviewed qualifier. Ambient selectors refuse the
 * handoff before qualification; none is silently replaced with another endpoint.
 */
export function suiteEnvironment(env: NodeJS.ProcessEnv, temp: string): Record<string, string> {
  const result: Record<string, string> = { HOME: env.HOME ?? '', PATH: env.PATH ?? '', TMPDIR: temp,
    LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }
  requirePair(result.HOME.startsWith('/') && !!result.PATH, 'PAIR_ENVIRONMENT')
  requirePair(['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH',
    'DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT'].every(n => env[n] === undefined), 'PAIR_AMBIENT_DOCKER_SELECTOR')
  for (const name of ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL', 'CSCB_LIVE_CONFIG_DIR', 'CODEX_HOME']) {
    if (env[name]) result[name] = env[name]!
  }
  requirePair(!env.CI_ANTHROPIC_AUTH_TOKEN && !env.CI_CLAUDE_CODE_OAUTH_TOKEN, 'PAIR_API_ONLY')
  return result
}

async function child(argv: string[], cwd: string, env: Record<string, string>, log: string, timeout: number,
  onStart?: (pid: number) => void, cleanup = false) {
  const budget = childBudget(timeout, cleanup ? Infinity : suiteWindowEnd, Date.now())
  const fd = openSync(log, 'wx', 0o600)
  const command = argv[0] === 'bun' ? [process.execPath, ...argv.slice(1)] : argv
  const p = Bun.spawn(command, { cwd, env, stdin: 'ignore', stdout: fd, stderr: fd, detached: true })
  const identity = childIdentity(p.pid, 'active-child', argv) as KernelProcess
  onStart?.(p.pid)
  let timedOut = false
  let retirement: Promise<void> | undefined
  const stop = () => retirement ??= retireProcessGroup(identity)
  activeChildren.add(stop)
  const timer = setTimeout(() => {
    timedOut = true
    // Keep the promise handled while the awaited child is still joining.
    void stop().catch(() => {})
  }, budget)
  try {
    const code = await p.exited
    if (retirement) await retirement
    requirePair(processGroupMembers(p.pid).length === 0, 'PAIR_CHILD_NOT_DRAINED')
    fsyncSync(fd)
    requirePair(!timedOut, 'PAIR_SUITE_TIMEOUT')
    return code
  } finally { clearTimeout(timer); activeChildren.delete(stop); closeSync(fd) }
}

export async function fullSuite(binding: PairBinding, root: string, evidence: string, env: Record<string, string>) {
  admitPair(binding, Date.now())
  const pack = retainedPack(binding.pack.path, binding.pack.sha256)
  pack.check()
  // Docker clients keep the qualified host tuple. Only the canonical Unit
  // entry creates its private /out environment inside the secret-free image.
  const unitHostEnv = { HOME: env.HOME!, PATH: env.PATH!, TMPDIR: env.TMPDIR!, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }
  const unitProvenance = await runLocalUnit(binding, root, evidence, {
    admit: () => { admitPair(binding, Date.now()); pack.check() },
    command: async (phase, argv, cleanup) => {
      const log = join(evidence, `unit-local-${phase}.log`)
      const code = await child(argv, root, unitHostEnv, log, cleanup ? 60_000 : phase === 'attach' ? 60 * 60_000 : 30 * 60_000, pid => {
        writePairReceipt(join(evidence, `recovery-unit-${phase}-child.json`), {
          ...childIdentity(pid, binding.run, argv), role: 'unit' })
      }, cleanup)
      return { code, stdout: phase.includes('find') || phase === 'cleanup-confirm' ? privateText(evidence, log) : '' }
    },
    inspect: async (kind, ref) => {
      const result = await safeDockerInspect(['docker', kind, 'inspect', ref], { env: unitHostEnv })
      requirePair(result.code === 0 && !result.stderr, 'PAIR_LOCAL_UNIT_INSPECTION')
      const rows = JSON.parse(result.text)
      requirePair(Array.isArray(rows) && rows.length === 1, 'PAIR_LOCAL_UNIT_INSPECTION')
      return rows[0]
    },
  })
  const unitProofPath = join(evidence, 'unit-proof.json')
  requirePair(await child(['/usr/bin/python3', '-I', '-S', '-B', join(root, 'tests/release-acceptance/release-evidence.py'),
    'unit', evidence, root], root, env, unitProofPath, 30_000) === 0, 'PAIR_UNIT_EVIDENCE')
  const unitProof = JSON.parse(privateText(evidence, unitProofPath))
  // Ordinary full /ci, then its separately required Test 78 operator leg.
  // Each original reader retains its true full/selective classification.
  const population = completeIntegrationScripts(root)
  const observedSecrets = new Set<string>([env.CI_ANTHROPIC_API_KEY ?? '', env.CI_ANTHROPIC_API_KEY?.slice(-20) ?? ''].filter(Boolean))
  const rawResults: ci.Results[] = [], reports: { profile: string; outcome: string; exitCode: number }[] = []
  for (const profile of ['full', 'codex-bot'] as const) {
    const argv = profile === 'full' ? [] : ['test-78-fmk-real-codex-bot.sh']
    const expected = profile === 'full' ? population.filter(p => p !== 'test-78-fmk-real-codex-bot.sh')
      : population.filter(p => p === 'test-78-fmk-real-codex-bot.sh' || p.startsWith('test-1-'))
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'z').replace('T', 't')
    const runId = stamp + '-' + crypto.randomUUID().replaceAll('-', '').slice(0, 8)
    const runDir = ci.runDirPath(env, runId)
    const ciArgv = ['bun', '--no-env-file', join(root, 'scripts/ci-run.ts'), runId, '--release-pair-retained', join(dirname(evidence), 'binding.json'), profile]
    writePairReceipt(join(evidence, `ci-${profile}.intent.json`), { argv: ciArgv, ciArgs: argv,
      release: binding.release, pack: binding.pack, completePopulation: expected, runDir, at: new Date().toISOString() })
    admitPair(binding, Date.now()); pack.check()
    const code = await child(ciArgv, root, env, join(evidence, `ci-${profile}-child.log`), 6 * 60 * 60_000, pid => {
      writePairReceipt(join(evidence, `recovery-ci-${profile}-child.json`), childIdentity(pid, binding.run, ciArgv))
    })
    requirePair(code === 0, 'PAIR_CI_RUNNER_FAILED')
    const parsed = ci.parseResults(privateText(runDir, join(runDir, 'results.json')))
    requirePair(parsed.ok, 'PAIR_CI_RESULTS')
    const results = parsed.value
    const unique = uniquePassingScripts(results.scripts)
    verifySuitePopulation(expected, unique)
    requirePair(results.packageSha256 === binding.pack.sha256 && results.cleanupFailures.length === 0
      && results.failures.length === 0 && results.skippedChecks.length === 0 && results.invocation.faults.length === 0
      && results.invocation.selective === (profile !== 'full') && JSON.stringify(results.invocation.args) === JSON.stringify(argv), 'PAIR_CI_INTEGRITY')
    const readerDeps = { ...reader.createRealReaderDeps(), env, worktreeRoot: root }
    const files = reader.readReportFiles(readerDeps, runDir, argv)
    const report = reader.decideReport({ files, judgement: reader.judgeVerdict(argv, files.verdict),
      grace: { kind: 'none' }, runnerPid: results.pid, pidArgument: String(results.pid) }, reader.secretMask(observedSecrets))
    requirePair(report.exitCode === (profile === 'full' ? 0 : 3)
      && report.outcome === (profile === 'full' ? 'full-pass' : 'selective-pass'), 'PAIR_CI_READER')
    rawResults.push(results); reports.push({ profile, outcome: report.outcome, exitCode: report.exitCode })
    writePairReceipt(join(evidence, `ci-results-${profile}.json`), results)
    const copyDiagnostics = (from: string, to: string) => {
      mkdirSync(to, { mode: 0o700 })
      for (const name of readdirSync(from)) {
        if (from === runDir && name === 'package') continue
        const src = join(from, name), dest = join(to, name), st = lstatSync(src)
        requirePair(!st.isSymbolicLink(), 'PAIR_CI_DIAGNOSTIC_ALIAS')
        if (st.isDirectory()) copyDiagnostics(src, dest)
        else {
          requirePair(st.isFile() && st.nlink === 1 && st.size <= 1024 ** 3, 'PAIR_CI_DIAGNOSTIC_FILE')
          writeFileSync(dest, readFileSync(src), { mode: 0o600, flag: 'wx' })
        }
      }
    }
    copyDiagnostics(runDir, join(evidence, `ci-details-${profile}`))
  }
  const scripts = uniquePassingScripts(rawResults.flatMap(r => [...r.scripts]))
  verifySuitePopulation(population, scripts)
  writePairReceipt(join(evidence, 'ci-results.json'), { schema: 'r116-combined-ci-v1', packageSha256: binding.pack.sha256,
    scripts: scripts.map(r => ({ script: r.fileName, result: r.result })), cleanupFailures: [], failures: [], skippedChecks: [], reports })
  const heavy = await runOnceHeavy(binding, root, evidence, env)
  pack.check()
  const suite = { schema: 'r116-full-suite-v1', producer: 'REAL_RUNNER', host: hostname().split('.')[0],
    source: binding.source, release: binding.release, pack: binding.pack,
    unit: { exit: 0, ...unitProof, provenance: unitProvenance },
    integration: { complete: true, cleanup: true, population, reports,
      fullResultsSha256: digest(readFileSync(join(evidence, 'ci-results-full.json'))),
      codexBotResultsSha256: digest(readFileSync(join(evidence, 'ci-results-codex-bot.json'))),
      classification: 'ORDINARY_FULL_CI_PLUS_REQUIRED_CODEX_BOT', historicalSchedLanesMatrixCredit: false }, heavy,
    outcome: 'FULL_POPULATION_PASS', finishedAt: new Date().toISOString() }
  writePairReceipt(binding.suite.path, suite)
  return { sha256: digest(readFileSync(binding.suite.path)), observedSecrets }
}

export function uniquePassingScripts(rows: readonly { script: string; result: string }[]) {
  const names = new Set<string>()
  for (const row of rows) {
    requirePair(row.result === 'pass', 'PAIR_CI_CASE_FAILED')
    requirePair(!names.has(row.script) || row.script.startsWith('test-1-'), 'PAIR_CI_DUPLICATE_WORKLOAD')
    names.add(row.script)
  }
  return [...names].map(fileName => ({ fileName, result: 'pass' }))
}

async function runOnceHeavy(binding: PairBinding, root: string, evidence: string, env: Record<string, string>) {
  const output = join(evidence, 'heavy')
  const argv = ['bun', '--no-env-file', join(root, 'scripts/real-agent-matrix.ts'), '--release-pair-once',
    join(dirname(evidence), 'binding.json'), '--output', output]
  writePairReceipt(join(evidence, 'heavy.intent.json'), { argv, release: binding.release, pack: binding.pack,
    repeatedTrialsOnlyRemoved: true, at: new Date().toISOString() })
  admitPair(binding, Date.now())
  const exit = await child(argv, root, env, join(evidence, 'heavy-child.log'), 12 * 60 * 60_000, pid => {
    writePairReceipt(join(evidence, 'recovery-heavy-child.json'), childIdentity(pid, binding.run, argv))
  })
  requirePair(exit === 0, 'PAIR_HEAVY_FAILED')
  return verifyOnceHeavy(binding, root, output)
}
export function verifyOnceHeavy(binding: PairBinding, root: string, output: string) {
  const planRaw = privateText(output, join(output, 'plan.json')), plan = JSON.parse(planRaw)
  requirePair(plan.selection === 'release-pair-once' && plan.keepGoing === false && plan.jobs.length === 3
    && plan.jobs[2].runtimeLatest === true && plan.model === binding.models.claude
    && plan.aiModel === binding.models.claude && plan.codexModel === binding.models.codex, 'PAIR_HEAVY_PLAN')
  const gates = matrix.discoverGateScripts(readdirSync(join(root, 'tests/integration')))
  const names = readdirSync(join(root, 'tests/real-agent'))
  const expected = matrix.onceHeavyPlan(matrix.matrixPlan(plan.jobs[2].version, gates, names), [matrix.localCodexExtension(names)])
  requirePair(JSON.stringify(plan.jobs) === JSON.stringify(expected.jobs)
    && JSON.stringify(plan.localAgents) === JSON.stringify(expected.localAgents), 'PAIR_HEAVY_POPULATION')
  for (let i = 0; i < expected.jobs.length; i++) {
    const result = JSON.parse(privateText(output, join(output, `job-${i + 1}.json`)))
    requirePair(result.selection === 'release-pair-once' && result.packageSha256 === binding.pack.sha256, 'PAIR_HEAVY_PACK')
    matrix.assertJobComplete(expected.jobs[i]!, result.results, binding.models.claude, binding.models.claude)
  }
  const codex = JSON.parse(privateText(output, join(output, 'job-codex.json')))
  requirePair(codex.selection === 'release-pair-once' && codex.packageSha256 === binding.pack.sha256, 'PAIR_HEAVY_PACK')
  matrix.assertCodexOnceJobComplete(expected.localAgents[0]!, codex.results, binding.models.codex)
  matrix.assertCodexOnceJobLog(privateText(output, join(output, 'codex-docker.log')), codex.codexNative)
  requirePair(privateText(output, join(output, 'run.log')).includes(`R116-HEAVY-VERDICT PASS ${plan.runId}`), 'PAIR_HEAVY_VERDICT')
  return { outcome: 'ALL_VARIANTS_ONCE_PASS', historicalRepeatedMatrixCredit: false,
    planSha256: digest(planRaw), jobs: expected.jobs, localAgents: expected.localAgents }
}

/** The only operational entry; tests call pure policy or implemented dependencies, never this default. */
export async function runTest2(path: string) {
  const binding = JSON.parse(privateText(dirname(path), path)) as PairBinding
  admitPair(binding, Date.now())
  suiteWindowEnd = Date.parse(binding.admission.windowEnd)
  requirePair(hostname().split('.')[0] === 'gmahoney-test2', 'PAIR_TEST2_ONLY')
  const run = dirname(path), root = join(run, 'tree'), evidence = join(run, 'evidence')
  requirePair(!existsReceipt(join(evidence, 'run.intent.json')), 'PAIR_START_ONCE')
  const env = suiteEnvironment(process.env, join(run, 'tmp'))
  requirePair(env.CI_ANTHROPIC_BASE_URL === binding.models.claudeBaseUrl && env.CI_ANTHROPIC_MODEL === binding.models.claude
    && !!env.CI_ANTHROPIC_API_KEY, 'PAIR_PROVIDER')
  writePairReceipt(join(evidence, 'run.intent.json'), { run: binding.run, release: binding.release, c: binding.c,
    pack: binding.pack, startedAt: new Date().toISOString(), automaticRetry: false })
  // Only named transport values become this dedicated runner's environment. No host config changes.
  let passed = false
  let interrupted = false
  const stop = () => {
    interrupted = true
    suiteWindowEnd = 0 // no later phase/child is admitted
    for (const end of activeChildren) void end().catch(() => {})
  }
  process.on('SIGTERM', stop); process.on('SIGINT', stop); process.on('SIGHUP', stop)
  const expiry = setTimeout(stop, childBudget(Number.MAX_SAFE_INTEGER, suiteWindowEnd, Date.now()))
  try {
    const install = await child(['bun', '--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts'], root,
      { HOME: env.HOME, PATH: env.PATH, TMPDIR: env.TMPDIR, LANG: 'C.UTF-8' }, join(evidence, 'dependencies.log'), 15 * 60_000)
    requirePair(install === 0, 'PAIR_DEPENDENCIES')
    const liveDependencies = await child(['bun', '--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts'], join(root, 'ci-live'),
      { HOME: env.HOME, PATH: env.PATH, TMPDIR: env.TMPDIR, LANG: 'C.UTF-8' }, join(evidence, 'live-dependencies.log'), 15 * 60_000)
    requirePair(liveDependencies === 0, 'PAIR_LIVE_DEPENDENCIES')
    const suite = await fullSuite(binding, root, evidence, env)
    binding.suite.sha256 = suite.sha256
    const nativeBinding = join(run, 'native-binding.json')
    writePairReceipt(nativeBinding, binding)
    admitPair(binding, Date.now())
    const liveDir = join(evidence, 'live')
    const liveArgv = ['bun', '--no-env-file', join(root, 'ci-live/run.ts'), '--release-pair', nativeBinding, '--pair-results', liveDir]
    const liveExit = await child(liveArgv, root, env, join(evidence, 'live-child.log'), 2 * 60 * 60_000, pid => {
      writePairReceipt(join(evidence, 'recovery-live-child.json'), childIdentity(pid, binding.run, liveArgv))
    })
    requirePair(liveExit === 0, 'PAIR_LIVE_FAILED')
    const native = JSON.parse(privateText(liveDir, join(liveDir, 'release-pair-final.json')))
    requirePair(native.outcome === 'TEST2_PASS_PENDING_C' && native.run === binding.run, 'PAIR_FINAL_NATIVE')
    const scan = scanOutputs([evidence], [], [...suite.observedSecrets])
    requirePair(scan.total === 0, 'PAIR_FINAL_EXPORT_SCAN')
    // Synchronous final scans can delay the timer callback; check the actual clock too.
    admitPair(binding, Date.now())
    writePairReceipt(join(evidence, 'test2-result.json'), { schema: 'r116-test2-result-v1', run: binding.run,
      producer: 'REAL_RUNNER', source: binding.source, release: binding.release, c: binding.c, pack: binding.pack,
      suite: { ...binding.suite }, nativeSha256: digest(privateText(liveDir, join(liveDir, 'release-pair-final.json'))),
      cleanup: native.cleanup, outcome: 'TEST2_PASS_PENDING_C', stoppedAt: new Date().toISOString() })
    requirePair(!interrupted, 'PAIR_INTERRUPTED')
    passed = true
  } finally {
    clearTimeout(expiry)
    if (!passed && (interrupted || Date.now() >= Date.parse(binding.admission.windowEnd))) {
      const retired = await recoverPair('stop', path, process.pid)
      writePairReceipt(join(evidence, 'window-stop.json'), retired)
    }
    // Workspace credentials and copied Source are owned by this run. Preserve public
    // receipts, retained pack and CI diagnostics; never remove another run or host config.
    if (passed) {
      rmSync(join(run, 'workspace'), { recursive: true, force: true })
      rmSync(root, { recursive: true, force: true })
    }
    writePairReceipt(join(evidence, 'run.exit.json'), { passed, stoppedAt: new Date().toISOString(),
      releaseAcceptance: false, reason: passed ? 'C_MUST_ALSO_PASS' : 'STOP_REQUIRES_MI_RECOVERY' })
    if (passed) {
      const files: Record<string, string> = {}
      const inventory = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name), st = lstatSync(path)
          requirePair(!st.isSymbolicLink(), 'PAIR_EXPORT_ALIAS')
          if (st.isDirectory()) inventory(path)
          else { requirePair(st.isFile() && st.nlink === 1 && st.size <= 1024 ** 3, 'PAIR_EXPORT_FILE'); files[path.slice(evidence.length + 1)] = digest(readFileSync(path)) }
        }
      }
      inventory(evidence)
      writePairReceipt(join(evidence, 'export.json'), { producer: 'REAL_RUNNER', run: binding.run, files })
    }
    process.off('SIGTERM', stop); process.off('SIGINT', stop); process.off('SIGHUP', stop)
  }
}
function existsReceipt(path: string) { try { lstatSync(path); return true } catch (e) { if ((e as any).code === 'ENOENT') return false; throw e } }

function childIdentity(pid: number, run: string, argv: string[]) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), tail = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const actual = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
  requirePair(actual.length > 0, 'PAIR_CHILD_IDENTITY')
  return { run, pid, matrixId: run, startTicks: tail[19], state: tail[0], argv: actual,
    bootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), at: new Date().toISOString() }
}

if (import.meta.main) {
  try {
    if (process.argv[2] === 'verify-heavy') {
      requirePair(process.argv.length === 6, 'PAIR_ARGV')
      const binding = JSON.parse(privateText(dirname(process.argv[3]!), process.argv[3]!)) as PairBinding
      console.log(JSON.stringify(verifyOnceHeavy(binding, process.argv[4]!, process.argv[5]!)))
    } else { requirePair(process.argv.length === 3, 'PAIR_ARGV'); await runTest2(resolve(process.argv[2]!)) }
  }
  catch { process.stderr.write('R116 test2 stopped; collect the owned run, never relaunch.\n'); process.exitCode = 1 }
}
