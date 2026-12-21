/** Runs only on the operator-selected dedicated VM. No credential is transported. */
import { existsSync, mkdirSync, openSync, closeSync, writeFileSync, renameSync, lstatSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { evidenceFlagged } from './collab1-scan.ts'
import { checkCodexInstaller, copyCheckedTree, LOGIN_ENTRIES, readCheckedFile, requireOwnedDirectory, requireSeparateInputs, treeDigest } from './context.ts'
import { readCodexConfig as readBoundedText } from '../../ci-live/lib/codex-auth.ts'
import { readStrictNames } from '../codex-login.ts'
import { commitModules, requireCollabCodex, type Modules } from './plan.ts'
import { CODEX_HOST, CODEX_MODEL, CODEX_CI_ARGS } from './settings.ts'

export function verifyModel(selected: string, expected: string): void {
  if (selected !== expected) throw new Error('Codex model must be gpt-6.1-sol; config is never edited')
}
export function requireKeylessEnvironment(env: NodeJS.ProcessEnv): void {
  if (Object.keys(env).some(name => /^(CI_)?(?:ANTHROPIC_|OPENAI_)/.test(name) || name === 'GH_TOKEN')) {
    throw new Error('collab1 requires all CI_ANTHROPIC_*, ANTHROPIC_*, CI_OPENAI_*, OPENAI_* and GH_TOKEN variables unset')
  }
}
/** Children inherit tools and the local login home, never login-shell tokens. */
export function remoteChildEnvironment(env: NodeJS.ProcessEnv, tmp: string): NodeJS.ProcessEnv {
  return { PATH: env.PATH, HOME: env.HOME, TMPDIR: tmp }
}
export async function buildBase(root: string, tag: string, run: (argv: string[], log: string) => Promise<number>, env = process.env): Promise<void> {
  requireSeparateInputs(env, join(root, 'kit/base'))
  // Match ci-base-build.sh's uncapped build policy; only the runners cap containers.
  if (await run(['docker', 'build', '--network=host', '--progress=quiet', '-t', tag, join(root, 'kit/base')], 'base-build.log') !== 0) throw new Error('base build failed')
}
const LOGIN_REFUSAL = 'Codex evidence withheld. Check the runner and run codex login --device-auth on the host if refresh is uncertain.'
const LANE_TEST_FAILURE = 'Codex lane test failed'
export function requireRefreshableCodex(modules: Modules): void {
  requireCollabCodex(modules)
  if (typeof modules.ci.trackCodexConsumers !== 'function' || typeof modules.ci.verifyCodexAuth !== 'function' ||
      typeof modules.ci.checkBuildInputs !== 'function' ||
      typeof modules.codex.serveCodexLogin !== 'function') throw new Error(LOGIN_REFUSAL)
}
export function remoteFailureReason(error: unknown): string {
  // Only our fixed messages, never external output, config or token contents.
  const known = [LOGIN_REFUSAL, 'collab1 requires all CI_ANTHROPIC_*, ANTHROPIC_*, CI_OPENAI_*, OPENAI_* and GH_TOKEN variables unset', 'collab1 ci-run validation refused', 'Codex model must be gpt-6.1-sol; config is never edited', 'base build failed', 'secret scan refused evidence export']
  return error instanceof Error && known.includes(error.message) ? error.message : 'collab1 setup, runner or evidence failed; inspect locally'
}

// Check generations on untouched input before the separate pattern pass.
function detected(text: string, known?: ReadonlySet<string>): boolean {
  if (known?.size === 0) return false
  const detector: typeof import('../../ci-live/lib/credential-text.ts') = require('../../ci-live/lib/credential-text.ts')
  const result = detector.containsCredential(text, known ? { known, mode: 'values' } : {})
  if (typeof result === 'boolean') return result
  // A broken detector may reject with its input. Never let it reach stderr.
  void Promise.resolve(result).catch(() => {})
  throw new Error(LOGIN_REFUSAL)
}

/** The same pre-export refusal is callable by scratch-file transfer controls. */
export function assertExportableEvidence(dir: string, values: ReadonlySet<string> = new Set(), prefix = ''): void {
  const root = lstatSync(dir)
  if (!root.isDirectory() || root.uid !== process.getuid!()) throw new Error('unsafe evidence type')
  const listed = readStrictNames(dir)
  if (!listed.ok) throw new Error(listed.reason)
  for (const name of listed.names) {
    const relative = prefix ? prefix + '/' + name : name
    if (LOGIN_ENTRIES.includes(name) || [...values].some(secret => relative.includes(secret)) ||
        detected(name, values) || (prefix && detected(relative, values))) throw new Error('credential path refused in evidence')
    const path = join(dir, name), stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw new Error('credential path refused in evidence')
    if (stat.isDirectory()) assertExportableEvidence(path, values, relative)
    else if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!()) throw new Error('unsafe evidence type')
    else if (values.size && detected(readCheckedFile(path).toString('utf8'), values)) throw new Error(LOGIN_REFUSAL)
  }
}
export interface CollabManifest {
  version: 1; commit: string; hostname: string; model: string; startedAt: string; endedAt: string
  laneExit: number | null; reportExit: number | null; heavyExit: number | null
  outcome: 'PASS' | 'FAIL'; reason: string; exportHash: string | null
}
const MANIFEST_LIMIT = 64 * 1024
/** Project even a failed remote run to fixed fields before keeping its status.
 * No remote diagnostic or additional key becomes part of a scheduler record. */
export function checkedManifest(text: string): CollabManifest {
  if (Buffer.byteLength(text) > MANIFEST_LIMIT) throw new Error('collab1 manifest missing or malformed')
  let m: CollabManifest
  try { m = JSON.parse(text) } catch { throw new Error('collab1 manifest missing or malformed') }
  if (!m || m.version !== 1 || m.hostname !== CODEX_HOST || m.model !== CODEX_MODEL ||
      typeof m.commit !== 'string' || !/^[a-f0-9]{40}$/.test(m.commit) ||
      ![m.startedAt, m.endedAt].every(t => typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(t) && Number.isFinite(Date.parse(t))) ||
      Date.parse(m.endedAt) < Date.parse(m.startedAt) ||
      ![m.laneExit, m.reportExit, m.heavyExit].every(n => n === null || Number.isSafeInteger(n)) ||
      (m.outcome !== 'PASS' && m.outcome !== 'FAIL')) throw new Error('collab1 manifest identity differs')
  const { version, hostname, commit, model, startedAt, endedAt, laneExit, reportExit, heavyExit, outcome, exportHash } = m
  // Earlier failed manifests could carry a digest without a certified close.
  const passed = outcome === 'PASS'
  if (passed || exportHash !== null) {
    const validExits = passed ? reportExit === 3 && heavyExit === 0
      : reportExit === 1 && heavyExit === null && m.reason === LANE_TEST_FAILURE
    if (laneExit !== 0 || !validExits || typeof exportHash !== 'string' || !/^[a-f0-9]{64}$/.test(exportHash)) {
      throw new Error('collab1 export hash missing')
    }
  }
  const reason = passed ? 'all Codex runners passed' : exportHash !== null ? LANE_TEST_FAILURE
    : remoteFailureReason(new Error(typeof m.reason === 'string' ? m.reason : ''))
  return { version, hostname, commit, model, startedAt, endedAt, laneExit, reportExit, heavyExit, outcome, reason, exportHash }
}
export function readManifest(root: string): CollabManifest {
  requireOwnedDirectory(root)
  // The bounded UTF-8 reader checks the opened descriptor and entry identity.
  return checkedManifest(readBoundedText(join(root, 'manifest.json'), MANIFEST_LIMIT))
}

/** Recheck even on resume. Only the projection and a still-intact, previously
 * scanned export may leave this host. No login or raw diagnostics are read. */
export function exportManifest(remote: string): CollabManifest {
  const root = resolve(remote)
  requireSeparateInputs(process.env, root)
  const manifest = readManifest(root)
  if (!remote.startsWith(`cscb-sched-lanes/${manifest.commit}-`)) throw new Error('collab1 returned another commit')
  if (manifest.exportHash !== null) {
    const evidence = join(root, 'evidence')
    assertExportableEvidence(evidence)
    if (evidenceFlagged(evidence, detected)) throw new Error(LOGIN_REFUSAL)
    if (treeDigest(evidence, 'scanned-evidence') !== manifest.exportHash) throw new Error('collab1 evidence missing or changed')
  }
  return manifest
}

export async function remoteMain(root: string, commit: string, model: string): Promise<void> {
  const startedAt = new Date().toISOString(), tree = join(root, 'tree'), evidence = join(root, 'evidence')
  const manifest = { version: 1, commit, hostname: hostname(), model, startedAt, endedAt: '', laneExit: null as number | null,
    reportExit: null as number | null, heavyExit: null as number | null, outcome: 'FAIL', reason: 'remote setup failed', exportHash: null as string | null }
  // No re-execution, even after a lost SSH response.
  closeSync(openSync(join(root, 'started'), 'wx', 0o600))
  const env = remoteChildEnvironment(process.env, join(root, 'tmp'))
  const logs = join(root, 'logs')
  mkdirSync(env.TMPDIR!, { recursive: true }); mkdirSync(logs, { recursive: true })
  const run = async (argv: string[], log: string): Promise<number> => {
    const fd = openSync(join(logs, log), 'wx', 0o600)
    try {
      const child = Bun.spawn(argv, { cwd: tree, env, stdout: fd, stderr: fd })
      return await child.exited
    } finally { closeSync(fd) }
  }
  try {
    // Check the original login-shell environment before installing or running
    // anything; silently stripping an unexpected credential is not admission.
    requireKeylessEnvironment(process.env)
    if (hostname() !== CODEX_HOST || model !== CODEX_MODEL || !/^[a-f0-9]{40}$/.test(commit)) throw new Error('remote identity/model refused')
    // In-process runners admit against process.cwd(), including when SSH's
    // login shell started us from HOME. Check that cwd before any install.
    process.chdir(tree)
    requireSeparateInputs(env, root, tree, join(root, 'kit/base'), process.cwd())
    checkCodexInstaller(tree, join(root, 'kit/base'))
    // Bun 1.4.5 on the Codex host satisfies engines.bun >=1.4.1.
    if (await run(['bun', 'install', '--frozen-lockfile', '--ignore-scripts'], 'install.log') !== 0) throw new Error('dependency installation failed')
    const modules = await commitModules(tree)
    requireRefreshableCodex(modules)
    const { ci, codex, matrix } = modules
    if (!ci.checkBuildInputs(env, tree, root, join(root, 'kit/base'), process.cwd()).ok) throw new Error(LOGIN_REFUSAL)
    const args = CODEX_CI_ARGS
    if (!ci.validateRun(args, tree, env).ok) throw new Error('collab1 ci-run validation refused')
    const deps = codex.realCodexLoginDeps(path => {
      const opened = ci.openLockFile(path)
      if (!opened.ok) throw new Error('Codex lease unavailable')
      return opened.value
    })
    const checkModel = () => verifyModel(codex.codexModelFromConfig(deps.readConfig(join(env.HOME!, '.codex/config.toml')), 'collab1 config.toml'), model)
    checkModel()
    const tag = ci.baseImageNameOf(readCheckedFile(join(tree, 'docker/Dockerfile.test')).toString())
    if (!tag.ok) throw new Error('base image name missing')
    // Public pinned assets eliminate the local builder's AD checkout/gh-token
    // prerequisites. No inspection is needed; the local runner checks the base.
    await buildBase(root, tag.name, run, env)
    mkdirSync(evidence, { recursive: true, mode: 0o700 })
    // Run both owners in this process. Keep every generation locally through
    // the export scan, with no extra login acquisition, read or transport.
    const runId = process.argv[6]!
    if (!ci.isRunId(runId) || !ci.isRunnerCommandLine(process.argv, runId)) throw new Error('remote identity/model refused')
    const secrets = new Set<string>()
    const retain = (values: readonly string[]) => {
      for (const value of values) {
        secrets.add(value)
        secrets.add(JSON.stringify(value).slice(1, -1))
      }
    }
    const scan = (dir: string) => {
      assertExportableEvidence(dir, secrets)
      if (!secrets.size || ci.secretScan(dir, secrets, null, ci.createRunnerLog(join(root, 'export-scan.log'))).length) throw new Error(LOGIN_REFUSAL)
    }
    checkModel()
    const runner = ci.createRealRunnerDeps()
    let testFailed = false
    manifest.laneExit = await ci.main([runId, ...args], {
      ...runner, env, retainCodexSecrets: retain,
      onCodexTestFailure() { testFailed = true },
      readAdBaseRecord: image => ci.readRealAdBaseRecord(image, { spawn: runner.spawn, env, worktreeRoot: tree }),
      writeStderr() { /* No external diagnostic belongs in the export. */ },
    })
    const laneDir = ci.runDirPath(env, runId)
    // A zero runner exit means a verdict was written. Verify that verdict
    // before another login user can start, even if a report would clean it up.
    if (manifest.laneExit !== 0 || !existsSync(laneDir)) throw new Error(LOGIN_REFUSAL)
    scan(laneDir)
    const lane = ci.parseResults(readCheckedFile(join(laneDir, 'results.json')).toString())
    if (!lane.ok || (lane.value.failures.length > 0) !== testFailed ||
        lane.value.cleanupFailures.length || lane.value.codexModel !== model) throw new Error(LOGIN_REFUSAL)
    copyCheckedTree(laneDir, join(evidence, 'lane'))
    manifest.reportExit = await run(['bun', 'scripts/ci-verdict.ts', 'report', runId, '-', 'none', ...args], 'lane-report.log')
    if (manifest.reportExit !== (testFailed ? 1 : 3)) throw new Error(LOGIN_REFUSAL)
    scan(logs)
    if (testFailed) {
      // Exit 1 also covers an invalid verdict and a dead runner. Require
      // the archived reader's judgement and its actual selective-fail report.
      const reader: typeof import('../ci-verdict.ts') = await import(pathToFileURL(join(tree, 'scripts/ci-verdict.ts')).href)
      const result = reader.judgeFirstLine(args, lane.value.verdict)
      const report = readCheckedFile(join(logs, 'lane-report.log')).toString('utf8')
      if (!result.valid || result.injected || !result.selective || result.pass || result.failLine === null ||
          !report.startsWith(reader.selectiveFailLine(result.failLine) + '\n')) throw new Error(LOGIN_REFUSAL)
    }
    if (!testFailed) {
      checkModel()
      const heavy = join(root, 'tmp/heavy')
      const passed = await matrix.runMatrix({ repo: tree, output: heavy, planOnly: false, codexOnly: true },
        { env, priorSecrets: secrets, retainSecrets: retain, writeLine() { /* run.log holds the same safe lines */ } })
      manifest.heavyExit = passed ? 0 : 1
      if (!passed) throw new Error(LOGIN_REFUSAL)
      scan(heavy)
      scan(logs)
      copyCheckedTree(heavy, join(evidence, 'heavy'))
    }
    copyCheckedTree(logs, join(evidence, 'logs'))
    scan(evidence)
    if (evidenceFlagged(evidence, detected)) throw new Error(LOGIN_REFUSAL)
    manifest.exportHash = treeDigest(evidence, 'scanned-evidence')
    manifest.outcome = testFailed ? 'FAIL' : 'PASS'
    manifest.reason = testFailed ? LANE_TEST_FAILURE : 'all Codex runners passed'
  } catch (error) {
    manifest.reason = manifest.laneExit === null ? remoteFailureReason(error) : LOGIN_REFUSAL
  } finally {
    manifest.endedAt = new Date().toISOString()
    writeFileSync(join(root, 'manifest.json.tmp'), JSON.stringify(manifest) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(join(root, 'manifest.json.tmp'), join(root, 'manifest.json'))
  }
}
if (import.meta.main) await remoteMain(resolve(process.argv[2]!), process.argv[3]!, process.argv[4]!)
