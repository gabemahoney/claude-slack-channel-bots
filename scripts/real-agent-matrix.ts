#!/usr/bin/env bun
/** Local sequential heavy coordinator; never discovered by /ci.
 * Scheduler execution lives in scripts/sched-lanes/;
 * this reference runner deliberately submits no scheduler work. It can extend the
 * manifest with a local-only agent leg without changing Claude's contract.
 */
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { CPUS_PER_SHARD, SHARD_MEMORY_CAP_BYTES, SHARD_PIDS_LIMIT, checkShardRunList, maskScannedValues, scannedSecretValues } from './ci-run.ts'
import { codexTrialFrames, MATRIX_BUFFER_BYTES } from './codex-trial-frame.ts'
import { verifyCodexAuth } from './codex-auth-evidence.ts'
import { copyCheckedFile, readCheckedFile, requireInputFiles, stageAuthProof, stageCodexLoginHelpers, stageTestTree, strictNames } from './sched-lanes/context.ts'
import { CODEX_AUTH_PROOF, CODEX_LOGIN_HELPERS } from './sched-lanes/collab-proof.ts'
import { MATRIX_TRIAL_LABELS, matrixFailureLine, safeMatrixFailure, type MatrixFailure } from './sched-lanes/collab1-remote.ts'
import { checkBuildInputs, CODEX_TMPFS, CONTAINER_ID_PATTERN, verifiedCodexStorage, trackCodexConsumers } from './ci-run.ts'
import { CODEX_LOGIN_RECOVERY, codexLoginPids, serveCodexLogin, type LoginBridge, acquireCodexLogin, realCodexLoginDeps, assertCodexMounts, assertNoCodexLoginContainers, codexLoginContainerListArgs, isCodexScript, CODEX_LOGIN_CONTAINER_LABEL, CODEX_LOGIN_TARGET, CODEX_EXTRA_MEMORY_BYTES, CODEX_VERSION, CODEX_HOST_CONFIG_KEYS_ENV, type CodexLoginLease } from './codex-login.ts'
import { openLockFile, secretScan, withholdBatch, CODEX_RELEASE, IMAGE_ID_PATTERN, codexProbeArgs, parseCodexProbe, isCodexImageProof, type CodexImageProof } from './ci-run.ts'
import { isDockerInspectCommand, safeDockerInspect } from './safe-docker-inspect.ts'
import { CODEX_LOGIN_FAILURE_SITES } from '../ci-live/lib/codex-auth.ts'
import { codexCredentialName, containsCredential } from '../ci-live/lib/credential-text.ts'
import { AI_FAILURE_PREFIX, retainFailureLine } from '../tests/real-agent/ai-failure-diagnostics.ts'
import { debugEvidenceIncomplete } from '../tests/real-agent/real-debug-log.ts'
import { admitPair, requirePair, type PairBinding } from '../ci-live/lib/release-pair.ts'
import { retainedPack, writePairReceipt } from '../ci-live/lib/retained-pack.ts'
import { privateText } from '../ci-live/lib/guided-files.ts'

export const MATRIX_VERSIONS = ['2.1.280', '2.1.296'] as const
export const GATE_SLUGS = ['order', 'keys', 'compact', 'restarts', 'crash', 'mcp', 'cron', 'fidelity', 'downgrade', 'memory'] as const
export const HEAVY_SCRIPTS = [
  'test-101-fmk-real-busy.sh', 'test-102-fmk-real-replies.sh', 'test-103-fmk-real-latency100.sh',
  'test-104-fmk-real-idle-compact.sh',
  'test-105-fmk-real-covered-current.sh', 'test-106-fmk-real-covered-abandon.sh',
  'test-107-fmk-real-legacy-input.sh',
  'test-108-fmk-real-idle-wake.sh',
  'test-109-fmk-real-burst.sh', 'test-110-fmk-real-delivery-switch.sh',
] as const
// AD 0.17.0 typed input is unqualified on this historical Claude fixture.
function qualifiedHeavyScript(version: string, script: string): boolean {
  return version !== '2.1.280' || script !== 'real-agent/test-107-fmk-real-legacy-input.sh'
}
export const AI_CRITERIA = [11, 12, 15, 20, 23, 91, 106] as const
export const AI_VERSION = MATRIX_VERSIONS[1]
export const CODEX_AI_CRITERIA = [11, 12, 15, 20, 106] as const
function codexScript(ac: number) {
  return `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`
}
export function localCodexExtension(names: readonly string[]): LocalAgentExtension {
  const invocations = CODEX_AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => ({ script: codexScript(ac), trial, model: 'default' as const })))
  if (invocations.some(item => !names.includes(basename(item.script)))) throw new Error('Required local Codex AI scenarios are absent')
  return { agent: 'codex', localOnly: true, invocations }
}
export function codexMatrixDockerArgs(name: string, image: string, extension: LocalAgentExtension, source: string): string[] {
  if (!IMAGE_ID_PATTERN.test(image) || extension.agent !== 'codex' || extension.localOnly !== true || /[,"\u0000-\u001f\u007f]/.test(source) || !source.startsWith('/')) throw new Error('Invalid local Codex job')
  return ['create', '--interactive', '--init', '--log-driver', 'none', '--name', name, '--label', CODEX_LOGIN_CONTAINER_LABEL, '--ulimit', 'core=0', '--tmpfs', CODEX_TMPFS,
    '--memory', String(Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES), '--memory-swap', String(Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES),
    '--cpus', String(MATRIX_CPUS), '--pids-limit', String(SHARD_PIDS_LIMIT), '--mount', `type=bind,source=${source},target=${CODEX_LOGIN_TARGET}`,
    '--env', 'CODEX_TEST_MODEL', '--env', CODEX_HOST_CONFIG_KEYS_ENV, '--pull=never', '--entrypoint', 'bash', image, '/opt/cscb-ci/real-agent-codex-job.sh', image, JSON.stringify(CODEX_RELEASE),
    ...extension.invocations.map(item => `${item.script}:${item.trial}`)]
}
export function assertCodexJobComplete(extension: LocalAgentExtension, results: readonly MatrixResult[], model: string, imageId = results[0]?.codexNative?.imageId): void {
  assertCodexExpectedComplete(extension, results, model, imageId, [1, 2, 3])
}
export function assertCodexOnceJobComplete(extension: LocalAgentExtension, results: readonly MatrixResult[], model: string, imageId = results[0]?.codexNative?.imageId): void {
  assertCodexExpectedComplete(extension, results, model, imageId, [1])
}
function assertCodexExpectedComplete(extension: LocalAgentExtension, results: readonly MatrixResult[], model: string, imageId: string | undefined, trials: readonly number[]) {
  const count = CODEX_AI_CRITERIA.length * trials.length
  if (extension.agent !== 'codex' || extension.invocations.length !== count || results.length !== count) throw new Error('Codex job omitted required scenarios/trials')
  const expected = new Set(CODEX_AI_CRITERIA.flatMap(ac => trials.map(trial => `${codexScript(ac)}:${trial}`)))
  for (const [index, result] of results.entries()) {
    const planned = extension.invocations[index]!
    const key =  `${result.script}:${result.trial}`
    if (planned.script !== result.script || planned.trial !== result.trial || !expected.delete(key) || !isCodexImageProof(result.codexNative) || result.codexNative.imageId !== imageId
      || result.version !== result.codexNative.install.version || result.model !== model || result.exit !== 0 || !result.reported || result.agent !== 'codex' || result.completed !== true || typeof result.duplicates !== 'number' || !Number.isSafeInteger(result.duplicates) || result.duplicates < 0 || !result.tokens || result.tokens.input + result.tokens.output <= 0) throw new Error('Codex scenario/trial did not pass its required contract')
  }
  if (expected.size) throw new Error('Codex job omitted required scenarios/trials')
}


/** The entrypoint verifies once, then each of the 15 trials verifies its selection. */
export function assertCodexJobLog(log: string, proof: CodexImageProof): void {
  assertCodexLogCount(log, proof, 15)
}
export function assertCodexOnceJobLog(log: string, proof: CodexImageProof): void {
  assertCodexLogCount(log, proof, CODEX_AI_CRITERIA.length)
}
function assertCodexLogCount(log: string, proof: CodexImageProof, required: number) {
  const invalid = 'Codex job or trial install evidence differs'
  if (!isCodexImageProof(proof)) throw new Error(invalid)
  const install = JSON.stringify(proof.install)
  let job = false, trial = false, count = 0
  const seen = new Set<string>()
  const auth: string[] = []
  for (const line of log.split('\n')) {
    if (line.startsWith('recorded: native Codex')) {
      if (job || line !== `recorded: native Codex ${install}`) throw new Error(invalid)
      job = true
    } else if (line.startsWith('recorded: codex-native')) {
      if (!job || trial || line !== `recorded: codex-native ${install}`) throw new Error(invalid)
      trial = true
    } else if (line.startsWith('recorded: codex-auth')) {
      if (!job || (!trial && !line.startsWith('recorded: codex-auth-contract '))) throw new Error(invalid)
      auth.push(line)
    } else if (line.startsWith('real-agent-result')) {
      const row = parseResultLine(line)
      if (!trial || !row || seen.has(`${row.script}:${row.trial}`) || row.codexNative?.imageId !== proof.imageId || !verifyCodexAuth(row.script, row.trial, auth).ok) throw new Error(invalid)
      seen.add(`${row.script}:${row.trial}`)
      auth.length = 0
      trial = false
      count++
    }
  }
  if (trial || auth.length || count !== required) throw new Error(invalid)
}
// Local and scheduler jobs obey the committed /ci shard CPU/memory caps.
export const MATRIX_MEMORY = String(SHARD_MEMORY_CAP_BYTES)
export const MATRIX_CPUS = CPUS_PER_SHARD
export const MATRIX_TIMEOUT_MS = 3 * 60 * 60 * 1000
export const SCHEDULER_JOB_CONTRACT = {
  kit: 'scripts/sched-lanes/sched-lanes.ts',
  memory: `${SHARD_MEMORY_CAP_BYTES / 1024 ** 3}GiB`, cpus: CPUS_PER_SHARD, timeout: '3h', network: 'on',
  secret: 'see scripts/sched-lanes/settings.ts (CLAUDE_SECRET)',
  plainEnv: ['CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL', 'CI_ANTHROPIC_AI_MODEL'],
  context: ['package.tgz', 'tests', 'docker', 'pinned agent-director binary and client'],
} as const
// Retain the manifest's historical 'opus' selector for compatibility. It now
// means the explicitly selected AI model, without imposing a model family.
export interface MatrixInvocation { script: string; trial: number; model: 'default' | 'opus' }
export interface MatrixJob { version: string; runtimeLatest: boolean; invocations: MatrixInvocation[] }
export interface LocalAgentExtension { agent: string; localOnly: true; invocations: readonly MatrixInvocation[] }
export interface MatrixResult {
  script: string; trial: number; version: string; model: string; exit: number; reported: boolean
  agent?: 'codex'; completed?: boolean; codexNative?: CodexImageProof
  duplicates: number | null; tokens: { input: number; output: number; cache_read: number; cache_creation: number } | null
}
function exactVersion(value: string): boolean { return /^[0-9]+\.[0-9]+\.[0-9]+$/.test(value) && !/[\r\n]/.test(value) }
// Gateway model path, optionally qualified by a version and a final pin.
export function safeModel(value: string): boolean {
  return value.length <= 128 && /^[A-Za-z0-9]+(?:[./-][A-Za-z0-9]+)*(?::[A-Za-z0-9.-]+)?(?:@[A-Za-z0-9.-]+)?$/.test(value)
}
function gateScript(value: string): boolean { return /^integration\/test-[0-9]+-fmk-real-[a-z0-9-]+\.sh$/.test(value) && GATE_SLUGS.some(slug => value.endsWith(`-fmk-real-${slug}.sh`)) }
function heavyScript(value: string): boolean { return [...HEAVY_SCRIPTS, ...AI_CRITERIA.map(ac => `test-${100 + ac}-fmk-real-ai-ac${ac}.sh`), ...CODEX_AI_CRITERIA.map(ac => `test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`)].some(file => value === `real-agent/${file}`) }
export function discoverGateScripts(names: readonly string[]): string[] {
  const real = names.filter(n => /^test-\d+-fmk-real-[a-z0-9-]+\.sh$/.test(n) && !isCodexScript(n))
  if (real.length !== GATE_SLUGS.length) throw new Error('Expected exactly ten Claude real gate scripts')
  return GATE_SLUGS.map(slug => {
    const found = real.filter(n => n.endsWith(`-fmk-real-${slug}.sh`))
    if (found.length !== 1) throw new Error(`Expected one real gate script for ${slug}`)
    return `integration/${found[0]}`
  })
}
export function matrixPlan(latest: string, gates: string[], heavyNames: readonly string[]): MatrixJob[] {
  if (!exactVersion(latest)) throw new Error('Runtime latest is not an exact version')
  if (gates.length !== GATE_SLUGS.length || gates.some((script, i) => !gateScript(script) || !script.endsWith(`-fmk-real-${GATE_SLUGS[i]}.sh`))) throw new Error('Invalid real gate script list')
  const available = new Set(heavyNames)
  const required = [...HEAVY_SCRIPTS, ...AI_CRITERIA.map(ac => `test-${100 + ac}-fmk-real-ai-ac${ac}.sh`)]
  for (const file of required) if (!available.has(file)) throw new Error(`Required heavy scenario is absent: ${file}`)
  const invocations: MatrixInvocation[] = [
    ...gates.map(script => ({ script, trial: 1, model: 'default' as const })),
    ...HEAVY_SCRIPTS.slice(0, 2).map(file => ({ script: `real-agent/${file}`, trial: 1, model: 'default' as const })),
    { script: `real-agent/${HEAVY_SCRIPTS[3]}`, trial: 1, model: 'default' as const },
    ...HEAVY_SCRIPTS.slice(4).map(file => ({ script: `real-agent/${file}`, trial: 1, model: 'default' as const })),
  ]
  // Keep three jobs even if latest equals a pin: runtime-latest remains an
  // independently executed job whose actual native version is recorded.
  return [...MATRIX_VERSIONS, latest].map((version, i) => ({ version, runtimeLatest: i === 2, invocations: [
    ...invocations.filter(item => qualifiedHeavyScript(version, item.script)).map(x => ({ ...x })),
    // The seven criteria have three trials total, on the stable gate version.
    // Runtime-latest never repeats them, even when it resolves to this pin.
    ...(i < 2 && version === AI_VERSION ? [
      { script: `real-agent/${HEAVY_SCRIPTS[2]}`, trial: 1, model: 'default' as const },
      ...AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => ({ script: `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`, trial, model: 'opus' as const }))),
    ] : []),
  ] }))
}
export function parseResultLine(line: string, secrets: readonly string[] = []): MatrixResult | null {
  if (!line.startsWith('real-agent-result: ')) return null
  let value: MatrixResult
  try { value = JSON.parse(line.slice('real-agent-result: '.length)) as MatrixResult }
  catch { throw new Error('Malformed real-agent-result record') }
  const codex = typeof value?.script === 'string' && /-fmk-real-codex-/.test(value.script)
  if (!value || Object.keys(value).sort().join(',') !== (codex ? 'agent,codexNative,completed,duplicates,exit,model,reported,script,tokens,trial,version' : 'duplicates,exit,model,reported,script,tokens,trial,version')
    || (codex && (line !== 'real-agent-result: ' + JSON.stringify(value) || value.agent !== 'codex' || typeof value.completed !== 'boolean' || !isCodexImageProof(value.codexNative) || value.version !== CODEX_VERSION))
    || typeof value.script !== 'string' || (!gateScript(value.script) && !heavyScript(value.script))
    || ![1, 2, 3].includes(value.trial) || typeof value.version !== 'string' || !exactVersion(value.version)
    || typeof value.model !== 'string' || !safeModel(value.model)
    || !Number.isSafeInteger(value.exit) || value.exit < 0 || value.exit > 255 || typeof value.reported !== 'boolean'
    || (value.duplicates === null ? value.reported : !Number.isSafeInteger(value.duplicates) || value.duplicates < 0)
    || (value.tokens === null ? value.reported : !value.tokens || Object.keys(value.tokens).sort().join(',') !== 'cache_creation,cache_read,input,output'
      || Object.values(value.tokens).some(v => !Number.isSafeInteger(v) || v < 0))
    || secrets.some(secret => secret && [value.script, value.version, value.model].some(field => field.includes(secret)))) throw new Error('Malformed real-agent-result record')
  return { ...(codex ? { agent: 'codex' as const, completed: value.completed, codexNative: value.codexNative } : {}), script: value.script, trial: value.trial, version: value.version, model: value.model, exit: value.exit,
    reported: value.reported, duplicates: value.duplicates, tokens: value.tokens === null ? null : { input: value.tokens.input, output: value.tokens.output,
      cache_read: value.tokens.cache_read, cache_creation: value.tokens.cache_creation } }
}
export function assertJobComplete(job: MatrixJob, results: readonly MatrixResult[], model: string, aiModel: string): void {
  if (results.length !== job.invocations.length) throw new Error('Matrix job omitted required scenarios/trials')
  job.invocations.forEach((invocation, i) => {
    const result = results[i]!
    if (result.script !== invocation.script || result.trial !== invocation.trial || result.version !== job.version
      || result.model !== (invocation.model === 'opus' ? aiModel : model) || result.exit !== 0 || !result.reported) throw new Error('Matrix scenario/trial did not pass its required contract')
  })
}
const CLAUDE_INPUTS = ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL', 'CI_ANTHROPIC_AI_MODEL'] as const
export function matrixDockerArgs(name: string, image: string, job: MatrixJob, keepGoing = false): string[] {
  return ['run', '--init', '--log-driver', 'none', '--name', name,
    '--memory', MATRIX_MEMORY, '--memory-swap', MATRIX_MEMORY, '--cpus', String(MATRIX_CPUS), '--pids-limit', String(SHARD_PIDS_LIMIT),
    ...CLAUDE_INPUTS.flatMap(key => ['--env', key]),
    image, job.version, job.runtimeLatest ? '1' : '0', ...(keepGoing ? ['--keep-going'] : []), ...job.invocations.map(i => `${i.script}:${i.trial}:${i.model}`)]
}
export interface MatrixOptions { output: string; repo: string; planOnly: boolean; codexOnly?: boolean; claudeVersions?: string[]; aiOnly?: boolean; aiCriteria?: number[]; heavyScripts?: string[]; keepGoing?: boolean; releasePairBinding?: string }

/** The R116 risk cut removes only repeat trials. Every version, script and model
 * variant remains in its original job and order, with ordinary assertions/timeouts. */
export function onceHeavyPlan(jobs: readonly MatrixJob[], extensions: readonly LocalAgentExtension[]) {
  return { jobs: jobs.map(job => ({ ...job, invocations: job.invocations.filter(i => i.trial === 1) })),
    localAgents: extensions.map(extension => ({ ...extension, invocations: extension.invocations.filter(i => i.trial === 1) })) }
}
const MATRIX_USAGE = 'bun scripts/real-agent-matrix.ts [--output DIR] [--plan] [--codex-only | --claude-versions V1,V2 [--ai-only [--ai-criteria 15,...] | --heavy-scripts FILE,...]] [--keep-going]'

function validHeavyScripts(scripts: readonly string[]): boolean {
  return scripts.length > 0 && new Set(scripts).size === scripts.length
    && scripts.every(script => HEAVY_SCRIPTS.some(known => known === script))
}

function validAICriteria(criteria: number[]): boolean {
  return criteria.length > 0 && new Set(criteria).size === criteria.length
    && criteria.every(ac => AI_CRITERIA.some(known => known === ac))
}

/** Explicit Claude gate: every gate, heavy scenario and AI criterion, three
 * trials per version. No Codex admission or host login access in this mode. */
export function selectedClaudePlan(versions: string[], gates: string[], heavyNames: readonly string[], aiOnly = false, aiCriteria?: number[], heavyScripts?: string[]): MatrixJob[] {
  if (!versions.length || versions.some(v => !exactVersion(v)) || new Set(versions).size !== versions.length)
    throw new Error('Claude versions must be unique exact versions')
  if (aiCriteria && (!aiOnly || !validAICriteria(aiCriteria))) throw new Error('Invalid AI criteria selection')
  if (heavyScripts && (aiOnly || aiCriteria || !validHeavyScripts(heavyScripts))) throw new Error('Invalid heavy script selection')
  const full = matrixPlan(versions[0]!, gates, heavyNames).find(job => job.version === AI_VERSION)!
  const jobs = versions.map(version => ({ version, runtimeLatest: false, invocations: full.invocations
    .filter(item => qualifiedHeavyScript(version, item.script) && item.trial === 1 && (!aiOnly || item.model === 'opus')
      && (!heavyScripts || heavyScripts.some(script => item.script === `real-agent/${script}`))
      && (!aiCriteria || aiCriteria.some(ac => item.script === `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`)))
    .flatMap(item => [1, 2, 3].map(trial => ({ ...item, trial }))) })).filter(job => job.invocations.length > 0)
  if (!jobs.length) throw new Error('No qualified Claude scenarios selected')
  return jobs
}
/** Resolve existing ancestors too: output need not exist yet, but a link may. */
function resolvedPath(path: string): string {
  let parent = resolve(path)
  const missing: string[] = []
  while (true) {
    try { lstatSync(parent); break }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Matrix output must be outside the checkout and /test-results in a writable directory')
      missing.unshift(basename(parent))
      const next = dirname(parent)
      if (next === parent) throw new Error('Matrix output directory cannot be resolved')
      parent = next
    }
  }
  try { return resolve(realpathSync(parent), ...missing) }
  catch { throw new Error('Matrix output must be outside the checkout and /test-results in a writable directory') }
}
function outputDirectory(output: string, repo: string): string {
  const lexical = resolve(output), physical = resolvedPath(lexical)
  const roots = [resolve(repo), resolvedPath(repo), '/test-results', resolvedPath('/test-results')]
  if (roots.some(root => [lexical, physical].some(path => path === root || path.startsWith(root + '/')))) throw new Error('Matrix output must be outside the checkout and /test-results')
  return physical
}

/** Only use after exclusive creation. Refuse a replacement at the same path. */
function ownsDirectory(path: string) {
  const owned = lstatSync(path)
  if (!owned.isDirectory()) throw new Error('Matrix directory changed')
  return () => {
    const current = lstatSync(path, { throwIfNoEntry: false })
    return current !== undefined && current.isDirectory() && current.dev === owned.dev && current.ino === owned.ino
  }
}

/** Latch before cleanup can replace the error. A later refusal to retain
 * evidence explains where the output went without changing the first site. */
class MatrixFailures {
  step: MatrixFailure['site'] = 'options'
  private first?: MatrixFailure['site']
  private withhold: MatrixFailure['withhold'] = 'none'
  private login?: MatrixFailure['login']
  private trial: MatrixFailure['trial'] = 'none'
  private outcome: MatrixFailure['outcome'] = 'fail'

  recordLogin = (site: typeof CODEX_LOGIN_FAILURE_SITES[number]) => {
    if (CODEX_LOGIN_FAILURE_SITES.includes(site)) this.login ??= site
  }

  recordTrial(outcome: NonNullable<MatrixFailure['outcome']>, planned?: MatrixInvocation) {
    if (this.first) return
    this.record('trials')
    this.outcome = outcome
    if (planned) {
      const ac = CODEX_AI_CRITERIA.find(ac => codexScript(ac) === planned.script)
      this.trial = MATRIX_TRIAL_LABELS.find(label => label === `ac${ac}:${planned.trial}`) ?? 'none'
    }
  }

  record(site = this.step, withhold: MatrixFailure['withhold'] = 'none'): false {
    this.first ??= site
    if (this.withhold === 'none') this.withhold = withhold
    return false
  }

  report(io: MatrixLoginIO, masks: readonly string[]) {
    try {
      const candidate: MatrixFailure = { site: this.first ?? this.step, withhold: this.withhold }
      if (this.login !== undefined) candidate.login = this.login
      if (candidate.site === 'trials') {
        candidate.trial = this.trial
        candidate.outcome = this.outcome
      }
      const failure = safeMatrixFailure(candidate, masks)
      if (!failure) return
      const result = io.onFailure?.(failure)
      void Promise.resolve(result).catch(() => {})
    } catch { /* A diagnostic sink must not change a refusal or its exit. */ }
  }
}

/** Discard is safe only inside a fresh run directory. Never adopt an existing
 * directory, even if it has no run.log, or a replacement at the same path. */
function claimMatrixOutput(options: MatrixOptions, env: NodeJS.ProcessEnv, failure: MatrixFailures) {
  const output = outputDirectory(options.output, options.repo)
  checkMatrixInputs(options.repo, options.output, env)
  mkdirSync(dirname(output), { recursive: true, mode: 0o700 })
  try { mkdirSync(output, { mode: 0o700 }) }
  catch { throw new Error('Matrix output must be a new private directory') }
  const ownsOutput = ownsDirectory(output)
  if (outputDirectory(output, options.repo) !== output) throw new Error('Matrix output directory changed')
  const path = join(output, 'run.log')
  const logFd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  let failed = false
  function ownsLog() {
    if (failed) return false
    try {
      const file = fstatSync(logFd), entry = lstatSync(path)
      if (file.isFile() && file.nlink === 1 && file.uid === process.getuid!() &&
          file.dev === entry.dev && file.ino === entry.ino && ownsOutput()) return true
    } catch { /* Withhold the log on any replacement or uncertainty. */ }
    failed = true
    return failure.record('log-ownership', 'log-ownership')
  }
  function discard() {
    if (ownsOutput()) withholdBatch(output)
    failed = true
  }
  function scan(masks: readonly string[], site: 'lease-scan' | 'final-scan' = 'final-scan') {
    // Never reopen an unverified log for diagnostics or adopt a replacement.
    failure.step = site
    if (!ownsOutput()) return failure.record('log-ownership', 'log-ownership')
    const clean = secretScan(output, masks, null, null, true).length === 0
    // The protected scan itself can remove run.log or withhold the batch.
    // Record that before the consequent ownership check.
    if (!clean) failure.record(site, 'final-scan-match')
    if (!ownsLog()) { discard(); return false }
    return clean
  }
  return { output, scan, discard, logFd, ownsLog }
}

function writePrivate(path: string, content: string, secrets: readonly string[]): void {
  if (secrets.some(secret => content.includes(secret) || content.includes(JSON.stringify(secret).slice(1, -1)))) throw new Error('Matrix artifact contains a secret')
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { writeFileSync(fd, content) } finally { closeSync(fd) }
}
export function matrixOptions(args: readonly string[], repo = resolve(dirname(import.meta.path), '..')): MatrixOptions {
  let output = join(tmpdir(), `cscb-real-agent-${new Date().toISOString().replace(/[^0-9]/g, '')}`), planOnly = false, codexOnly = false, keepGoing = false, aiOnly = false
  const seen = new Set<string>()
  let claudeVersions: string[] | undefined
  let aiCriteria: number[] | undefined
  let heavyScripts: string[] | undefined
  let releasePairBinding: string | undefined
  for (let i = 0; i < args.length; i++) {
    const option = args[i]!
    if (seen.has(option)) throw new Error(`Usage: ${MATRIX_USAGE}`)
    seen.add(option)
    if (option === '--release-pair-once' && args[i + 1]?.startsWith('/')) releasePairBinding = args[++i]
    else if (option === '--plan') planOnly = true
    else if (option === '--codex-only') codexOnly = true
    else if (option === '--keep-going') keepGoing = true
    else if (option === '--ai-only') aiOnly = true
    else if (option === '--heavy-scripts' && args[i + 1]) {
      heavyScripts = args[++i]!.split(',')
      if (!validHeavyScripts(heavyScripts)) throw new Error(`Usage: ${MATRIX_USAGE}`)
    }
    else if (option === '--ai-criteria' && args[i + 1]) {
      const values = args[++i]!.split(',')
      aiCriteria = values.map(Number)
      if (values.some((value, index) => value !== String(aiCriteria![index])) || !validAICriteria(aiCriteria))
        throw new Error(`Usage: ${MATRIX_USAGE}`)
    }
    else if (option === '--claude-versions' && args[i + 1]) {
      claudeVersions = args[++i]!.split(',')
      if (claudeVersions.some(v => !exactVersion(v)) || new Set(claudeVersions).size !== claudeVersions.length)
        throw new Error(`Usage: ${MATRIX_USAGE}`)
    }
    else if (option === '--output' && args[i + 1] && !args[i + 1]!.startsWith('-')) {
      // Preserve link/.. segments for the physical overlap check at claim.
      const value = args[++i]!
      output = isAbsolute(value) ? value : `${process.cwd()}/${value}`
    }
    else throw new Error(`Usage: ${MATRIX_USAGE}`)
  }
  // Never permit secrets/logs inside the source checkout, nor /test-results.
  outputDirectory(output, repo)
  if (codexOnly && claudeVersions || aiOnly && !claudeVersions || aiCriteria && !aiOnly
    || heavyScripts && (!claudeVersions || codexOnly || aiOnly || aiCriteria)) throw new Error(`Usage: ${MATRIX_USAGE}`)
  if (releasePairBinding && (codexOnly || claudeVersions || aiOnly || aiCriteria || heavyScripts || keepGoing || planOnly)) throw new Error(`Usage: ${MATRIX_USAGE}`)
  return { output, repo, planOnly, ...(releasePairBinding ? { releasePairBinding } : {}), ...(codexOnly ? { codexOnly: true } : {}), ...(claudeVersions ? { claudeVersions } : {}), ...(aiOnly ? { aiOnly: true } : {}), ...(aiCriteria ? { aiCriteria } : {}), ...(heavyScripts ? { heavyScripts } : {}), ...(keepGoing ? { keepGoing: true } : {}) }
}
export interface MatrixLoginIO {
  serve?: typeof serveCodexLogin
  /** For the local, same-process collab1 evidence scan only. */
  retainSecrets?(values: readonly string[]): void
  priorSecrets?: ReadonlySet<string>
  /** At most once after cleanup on false or rejection, if the labels are safe. */
  onFailure?(failure: MatrixFailure): void
  writeLine?(line: string): void
  env?: NodeJS.ProcessEnv
}

interface TrialControl {
  frames: ReturnType<typeof codexTrialFrames>
  current(): MatrixInvocation | undefined
  recordFailure(): void
  connect(): Promise<void>
  approve(text: string, line: string): void
}

/** The attachment supplies a complete frame only after both stream fences.
 * Collect first, then scan all output against every generation before
 * advancing the single host-owned consumer sequence. */
export function createCodexTrialApproval(input: {
  login: Pick<CodexLoginLease, 'collect' | 'model'>
  consumers: Pick<ReturnType<typeof trackCodexConsumers>, 'complete' | 'next'>
  invocations: readonly MatrixInvocation[]
  proof: CodexImageProof
  masks: readonly string[]
  secrets: readonly string[]
  cancelled(): boolean
}) {
  const { login, consumers, invocations, proof, masks, secrets } = input
  const install = JSON.stringify(proof.install)
  let trial = 0, offset = 0
  function approve(text: string, line: string) {
    login.collect()
    if (input.cancelled() || masks.some(value => text.includes(value)) || !consumers.complete()) throw new Error(CODEX_LOGIN_RECOVERY)
    const row = parseResultLine(line, secrets), expected = invocations[trial]
    const lines = text.slice(offset).split('\n')
    const auth = lines.filter(line => line.startsWith('recorded: codex-auth'))
    const native = lines.filter(line => line.startsWith('recorded: codex-native'))
    const job = lines.filter(line => line.startsWith('recorded: native Codex'))
    if (trial === 0 ? job.length !== 1 || job[0] !== `recorded: native Codex ${install}` : job.length !== 0) throw new Error(CODEX_LOGIN_RECOVERY)
    if (!row || !expected || row.script !== expected.script || row.trial !== expected.trial ||
        row.model !== login.model || row.codexNative?.imageId !== proof.imageId ||
        native.length !== 1 || native[0] !== `recorded: codex-native ${install}` ||
        !verifyCodexAuth(row.script, row.trial, auth).ok) throw new Error(CODEX_LOGIN_RECOVERY)
    const next = invocations[trial + 1]
    consumers.next(next?.script, next?.trial)
    trial++
    offset = text.length
  }
  // Only a successful approval advances the host's planned position. Never
  // use the result row or the incoming fence to identify a failed trial.
  return { approve, current: () => invocations[trial], complete: () => trial === invocations.length }
}

interface MatrixInspection {
  Id: string; Name: string; Image: string; Config: { Labels: Record<string, string> }
  Mounts: { Type: string; Source: string; Destination: string; RW: boolean }[]
  State: { Running: boolean; Status: string; OOMKilled: boolean; ExitCode: number }
  HostConfig: { Memory: number; MemorySwap: number; NanoCpus: number; PidsLimit: number; Tmpfs: unknown; Ulimits: unknown
    NetworkMode: string; IpcMode: string; PidMode: string; Privileged: boolean; AutoRemove: boolean; LogConfig: { Type: string } }
}

function checkedCodexContainer(text: string, id: string, name: string, image: string, source: string): MatrixInspection {
  const rows = JSON.parse(text) as MatrixInspection[]
  const row = rows[0]!, host = row.HostConfig
  const cap = Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES
  if (!Array.isArray(rows) || rows.length !== 1 || row.Id !== id || row.Name !== '/' + name || row.Image !== image ||
      row.Config.Labels['cscb.codex-login'] !== 'true' || !verifiedCodexStorage(host.Tmpfs, host.Ulimits) ||
      host.Privileged !== false || host.AutoRemove !== false || host.LogConfig.Type !== 'none' ||
      [host.NetworkMode, host.IpcMode, host.PidMode].some(mode => typeof mode !== 'string' || mode === 'host' || mode.startsWith('container:')) ||
      row.Mounts.some(mount => mount.Type !== 'bind') ||
      host.Memory !== cap || host.MemorySwap !== cap || host.PidsLimit !== SHARD_PIDS_LIMIT || host.NanoCpus !== MATRIX_CPUS * 1e9) throw new Error(CODEX_LOGIN_RECOVERY)
  assertCodexMounts(row.Mounts.map(mount => ({ source: mount.Source, target: mount.Destination, readOnly: mount.RW !== true })), source)
  return row
}

/** Stage the executable test tree and the exact heavy image recipe inputs.
 * Staging is also used by Claude-only runs, without taking a login lease. */
const HEAVY_DOCKER_FILES = ['Dockerfile.real-agent', 'Dockerfile.real-agent.dockerignore', 'install-real-codex.sh', 'real-agent-job.sh', 'real-agent-codex-job.sh']
// Staging and the UID probe check the same release checkout the builder receives.
function matrixBuildEnv({ HOME, CODEX_HOME, CSCB_AD_SRC_DIR }: NodeJS.ProcessEnv) {
  return { HOME, CODEX_HOME, CSCB_AD_SRC_DIR }
}
function checkMatrixInputs(repo: string, stage: string, env: NodeJS.ProcessEnv) {
  const checked = checkBuildInputs(matrixBuildEnv(env), repo, stage)
  if (!checked.ok) throw new Error(checked.reason)
}
export function stageMatrixInputs(repo: string, stage: string, env: NodeJS.ProcessEnv) {
  checkMatrixInputs(repo, stage, env)
  requireInputFiles(env, [...HEAVY_DOCKER_FILES.map(name => join(repo, 'docker', name)),
    ...CODEX_LOGIN_HELPERS.map(name => join(repo, name)), join(repo, CODEX_AUTH_PROOF)])
  stageTestTree(repo, stage, 'tests', env)
  mkdirSync(join(stage, 'docker'))
  for (const name of HEAVY_DOCKER_FILES) {
    copyCheckedFile(join(repo, 'docker', name), join(stage, 'docker', name))
  }
  stageCodexLoginHelpers(repo, stage, env)
  stageAuthProof(repo, stage, env)
}

function safeGateway(value: string): boolean {
  // Check the raw spelling too. URL normalizes dot segments, backslashes,
  // whitespace and empty userinfo, query and fragment delimiters.
  if (value.length > 4096 || !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?(?:\/[a-z0-9][a-z0-9._-]*)*\/?$/i.test(value)) return false
  try { return !!new URL(value).hostname } catch { return false }
}

/** Check both the plan inputs and the actual environment behind Docker's
 * bare --env names. Only the key may carry the Claude credential itself. */
function checkedMatrixEnv(env: NodeJS.ProcessEnv, codexValues: ReadonlySet<string>, secrets: readonly string[]) {
  for (const [name, input] of Object.entries(env)) {
    if (!input) continue
    const key = name === 'CI_ANTHROPIC_API_KEY', gateway = name === 'CI_ANTHROPIC_BASE_URL'
    const model = name === 'CI_ANTHROPIC_MODEL' || name === 'CI_ANTHROPIC_AI_MODEL'
    if ((model && !safeModel(input)) || (gateway && !safeGateway(input)) || (key && !input.trim())
      || containsCredential(input, { known: model || gateway ? secrets : codexValues, mode: key ? 'key' : model || gateway ? undefined : 'values' })) {
      throw new Error('Conflicting matrix credentials')
    }
  }
  return env
}

// Compute the usual masks before even CLI option parsing or an output claim
// can fail. Login retention updates the same arrays through lease close.
function matrixProtection(io: MatrixLoginIO) {
  const env = io.env ?? process.env
  const secrets = [...scannedSecretValues(env, { shardVariables: { CI_ANTHROPIC_API_KEY: env.CI_ANTHROPIC_API_KEY } })]
  // A value already masked as the Claude key can also be a Codex grant.
  const codexValues = new Set(io.priorSecrets)
  for (const name of Object.keys(env)) {
    if (!codexCredentialName(name)) continue
    const value = env[name]
    if (value) codexValues.add(value)
  }
  for (const value of codexValues) {
    if (value.trim()) codexValues.add(value.trim())
  }
  secrets.push(...codexValues)
  const masks = [...secrets, ...secrets.map(secret => JSON.stringify(secret).slice(1, -1))]
  return { env, secrets, codexValues, masks }
}

export function runMatrix(options: MatrixOptions, io: MatrixLoginIO = {}): Promise<boolean> {
  return runWithDiagnostics(() => options, io)
}

async function runWithDiagnostics(options: () => MatrixOptions, io: MatrixLoginIO): Promise<boolean> {
  const failure = new MatrixFailures()
  const protection = matrixProtection(io)
  let passed = false
  try {
    passed = await executeMatrix(options(), io, failure, protection)
    return passed
  } finally {
    if (!passed) failure.report(io, protection.masks)
  }
}

async function executeMatrix(options: MatrixOptions, io: MatrixLoginIO, failure: MatrixFailures,
  { env, secrets, codexValues, masks }: ReturnType<typeof matrixProtection>): Promise<boolean> {
  // focused acceptance uses the same local Codex lifecycle.
  // Its distinct verdict must never certify the unexecuted Claude matrix.
  const codexOnly = options.codexOnly === true
  const pairBinding = options.releasePairBinding ? JSON.parse(privateText(dirname(options.releasePairBinding), options.releasePairBinding)) as PairBinding : undefined
  if (pairBinding) admitPair(pairBinding, Date.now())
  const adopted = pairBinding ? retainedPack(pairBinding.pack.path, pairBinding.pack.sha256) : undefined
  const claudeOnly = options.claudeVersions !== undefined
  if (claudeOnly && codexOnly || options.aiOnly && !claudeOnly) throw new Error('Conflicting matrix selections')
  if (options.aiCriteria && (!options.aiOnly || !validAICriteria(options.aiCriteria))) throw new Error('Invalid AI criteria selection')
  if (options.heavyScripts && (!claudeOnly || codexOnly || options.aiOnly || options.aiCriteria || !validHeavyScripts(options.heavyScripts))) throw new Error('Invalid heavy script selection')
  const selection = pairBinding ? 'release-pair-once' : codexOnly ? 'codex-only' : options.heavyScripts ? 'claude-heavy-selected' : options.aiCriteria ? 'claude-ai-selected' : options.aiOnly ? 'claude-ai-only' : claudeOnly ? 'claude-only' : 'full'
  const recordPrefix = pairBinding ? 'R116-HEAVY' : codexOnly ? 'REAL-AGENT-CODEX' : options.heavyScripts ? 'REAL-AGENT-CLAUDE-HEAVY-SELECTED' : options.aiCriteria ? 'REAL-AGENT-CLAUDE-AI-SELECTED' : options.aiOnly ? 'REAL-AGENT-CLAUDE-AI' : claudeOnly ? 'REAL-AGENT-CLAUDE' : 'REAL-AGENT'
  const key = codexOnly ? '' : env.CI_ANTHROPIC_API_KEY ?? '', model = codexOnly ? '' : env.CI_ANTHROPIC_MODEL ?? ''
  // an owner-selected available model can run the AI trials.
  // This is explicit routing, never a refusal-triggered or hidden fallback.
  const explicitAiModel = codexOnly ? undefined : env.CI_ANTHROPIC_AI_MODEL
  const aiModel = explicitAiModel ?? model
  if (!codexOnly && !options.planOnly && (!key || !model || (!key.startsWith('sk-ant-') && !env.CI_ANTHROPIC_BASE_URL))) throw new Error('CI_ANTHROPIC_API_KEY, CI_ANTHROPIC_MODEL and gateway base URL are required')
  // Syntax errors precede filesystem effects. Credential conflicts need the
  // admitted values and therefore run inside the lease cleanup below.
  if ((model && !safeModel(model)) || (explicitAiModel !== undefined && !safeModel(explicitAiModel))) throw new Error('Invalid matrix model identifier')
  failure.step = 'output-claim'
  const { output, scan, discard, logFd, ownsLog } = claimMatrixOutput(options, env, failure)
  // JSON-escaped copies are masked too, before any child line reaches a sink.
  const redact = (value: string) => maskScannedValues(value, masks)
  let evidenceContext: Record<string, unknown> = {}
  const say = (line: string) => {
    if (line.startsWith(AI_FAILURE_PREFIX)) {
      if (ownsLog()) retainFailureLine(output, line, redact, evidenceContext, secrets)
      return
    }
    const safe = redact(line)
    if (io.writeLine) io.writeLine(safe)
    else process.stdout.write(safe + '\n')
    if (ownsLog()) writeFileSync(logFd, safe + '\n')
  }
  const runId = `real-${Date.now()}-${process.pid}`
  failure.step = 'stage'
  const stage = mkdtempSync(join(tmpdir(), 'cscb-real-context-'))
  const ownsStage = ownsDirectory(stage)
  function checkStage() {
    failure.step = 'stage-changed'
    if (!ownsStage()) throw new Error('Matrix staging directory changed')
    failure.step = 'inputs'
    checkMatrixInputs(options.repo, stage, env)
  }
  let codexLogin: CodexLoginLease | null = null, codexRetired = true, codexContainer: string | null = null
  let stopped = false
  let terminateActive: (() => void) | undefined
  const aborted = new AbortController()
  // Every child is its own process-group leader. Killing only bash leaves
  // docker (and inherited pipe descriptors) alive after a build timeout.
  const killGroup = (child: ReturnType<typeof Bun.spawn>, signal: NodeJS.Signals) => {
    if (Number.isSafeInteger(child.pid) && child.pid > 0) {
      try { process.kill(-child.pid, signal) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
    try { child.kill(signal) } catch { /* the group may have already exited */ }
  }
  // Own nested mktemp contexts too (notably ci-base-build.sh's extracted
  // install script), even when SIGKILL prevents a shell's normal cleanup.
  const childEnv = { PATH: env.PATH, HOME: env.HOME, TMPDIR: stage }
  const claudeInputs = { CI_ANTHROPIC_API_KEY: key, CI_ANTHROPIC_BASE_URL: codexOnly ? '' : env.CI_ANTHROPIC_BASE_URL ?? '',
    CI_ANTHROPIC_MODEL: model, CI_ANTHROPIC_AI_MODEL: aiModel } satisfies Record<typeof CLAUDE_INPUTS[number], string>
  // Only the model container creation calls receive their named inputs.
  // Builds, packaging, inspection, attachment and cleanup stay keyless.
  function environmentFor(argv: string[]) {
    if (argv[0] === 'bash' && argv[1] === 'scripts/ci-base-build.sh') return { ...childEnv, CSCB_AD_SRC_DIR: env.CSCB_AD_SRC_DIR }
    if (argv[0] === 'docker' && argv[1] === 'create' && codexLogin) {
      return { ...childEnv, CODEX_TEST_MODEL: codexLogin.model, [CODEX_HOST_CONFIG_KEYS_ENV]: codexLogin.hostConfigKeys }
    }
    if (!codexOnly && argv[0] === 'docker' && argv[1] === 'run' && argv.includes('CI_ANTHROPIC_API_KEY')) {
      return { ...childEnv, ...claudeInputs }
    }
    return childEnv
  }
  const run = async (argv: string[], timeoutMs: number, collect = false, cleanup = false, privateOutput = false, trials?: TrialControl): Promise<{ code: number; text: string }> => {
    if (stopped && !cleanup) throw new Error('Matrix interrupted')
    if (pairBinding && !cleanup) { admitPair(pairBinding, Date.now()); adopted!.check() }
    if (pairBinding && argv[0] === 'docker' && ['run', 'create'].includes(argv[1]!) && argv.includes('--name')) {
      const name = argv[argv.indexOf('--name') + 1]!
      requirePair(/^real-[0-9-]+-(?:[0-9]+|codex(?:-uid)?)$/.test(name), 'PAIR_HEAVY_CONTAINER_NAME')
      const receipt = join(dirname(pairBinding.suite.path), `recovery-container-${name}.json`)
      if (!existsSync(receipt)) writePairReceipt(receipt, { run: pairBinding.run, kind: 'heavy', name,
        label: `cscb-release-pair=${pairBinding.run}`, ownerPid: process.pid, matrixId: runId,
        bootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), at: new Date().toISOString() })
      argv = [...argv.slice(0, 2), '--label', `cscb-release-pair=${pairBinding.run}`, ...argv.slice(2)]
    }
    let launchEnv: NodeJS.ProcessEnv
    try {
      if (!checkShardRunList(argv, secrets).ok) throw new Error('Matrix child argument list contains a secret')
      launchEnv = checkedMatrixEnv(environmentFor(argv), codexValues, secrets)
    } catch (error) {
      // Cleanup callers decide which errors are fatal. In particular, a
      // failed Claude debug copy cannot become the cause of a later refusal.
      if (!cleanup) failure.record('inputs')
      throw error
    }
    // Inspection must never enter the line-streaming path, including stderr.
    if (isDockerInspectCommand(argv)) {
      const result = await safeDockerInspect(argv, { cwd: options.repo, env: launchEnv, timeoutMs, signal: aborted.signal })
      if (!privateOutput && result.text) say(result.text.trimEnd())
      return { code: result.code, text: collect ? result.text : '' }
    }
    const child = Bun.spawn(argv, { cwd: options.repo, env: launchEnv, stdin: trials ? 'pipe' : 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true })
    let finishTermination!: (code: number) => void, forced = false, consuming = true
    const termination = new Promise<number>(resolve => { finishTermination = resolve })
    const terminate = (signal: NodeJS.Signals, code: number) => {
      forced = true
      killGroup(child, signal)
      finishTermination(code)
    }
    const stop = () => terminate('SIGTERM', 143)
    const previousStop = terminateActive
    terminateActive = stop
    const timer = setTimeout(() => {
      // Killing the producer can itself deliver a premature EOF on either pipe.
      if (trials) failure.recordTrial('timeout', trials.current())
      terminate('SIGKILL', 124)
    }, timeoutMs)
    let output = '', bufferedBytes = 0
    const account = (bytes: number) => {
      bufferedBytes += bytes
      // Include both streams' unfinished lines and collected output. Check
      // each decoded chunk before appending, including unterminated output.
      if (bufferedBytes > MATRIX_BUFFER_BYTES) throw new Error('Matrix output exceeded private buffer limit')
    }
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = []
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    let finishDrain!: () => void
    const drain = new Promise<void>(resolve => { finishDrain = resolve })
    function startDrain() {
      // Share the existing post-exit bound with a half-closed attachment.
      // A later EOF/exit or a split fence must never restart its deadline.
      drainTimer ??= setTimeout(finishDrain, 1000)
    }
    function refuseFrame(): never {
      // Both pipes can deliver a bad frame before the bridge connects.
      failure.recordTrial('frame-refused', trials?.current())
      throw new Error(CODEX_LOGIN_RECOVERY)
    }
    const consume = async (stream: ReadableStream<Uint8Array>, stdout = false) => {
      const reader = stream.getReader(), decoder = new TextDecoder(); let pending = ''
      readers.push(reader)
      try {
        while (consuming) {
          const { done, value } = await reader.read()
          if (!consuming) break
          if (done && trials) {
            if (!trials.frames.endStream(stdout ? 'stdout' : 'stderr')) refuseFrame()
            startDrain()
          }
          if (done || !consuming) break
          if (trials) {
            const read = trials.frames.push(stdout ? 'stdout' : 'stderr', value)
            if (!read.ok) {
              if (read.stop) failure.recordTrial(read.stop, trials.current())
              refuseFrame()
            }
            if (read.frame) {
              await connected
              if (!consuming || forced || stopped || !child.stdin || typeof child.stdin === 'number') throw new Error(CODEX_LOGIN_RECOVERY)
              output += read.frame.text
              try { trials.approve(output, read.frame.result) }
              catch (error) {
                failure.recordTrial('approve-refused', trials.current())
                throw error
              }
              child.stdin.write('next\n')
              await child.stdin.flush()
            }
            continue
          }
          const decoded = decoder.decode(value, { stream: true })
          account(Buffer.byteLength(decoded))
          pending += decoded
          let n: number
          while ((n = pending.indexOf('\n')) >= 0) {
            const line = pending.slice(0, n)
            pending = pending.slice(n + 1)
            if (!privateOutput) say(line)
            if (collect) output += line + '\n'
            else bufferedBytes -= Buffer.byteLength(line + '\n')
          }
        }
        const tail = decoder.decode()
        account(Buffer.byteLength(tail))
        pending += tail
        if (consuming && pending) { if (!privateOutput) say(pending); if (collect) { account(1); output += pending + '\n' } else bufferedBytes -= Buffer.byteLength(pending) }
      } catch (error) {
        // The other pipe can advance the plan before Promise.all rejects.
        trials?.recordFailure()
        throw error
      } finally { reader.releaseLock() }
    }
    const connected = trials?.connect()
    void connected?.catch(() => failure.record('container-start'))
    const streams = Promise.all([consume(child.stdout, true), consume(child.stderr), connected])
    // A stream failure must kill the producer immediately, even when its
    // process has not exited and its wall-time limit is hours away.
    const streamFailure = streams.then(() => new Promise<never>(() => {}), error => {
      trials?.recordFailure()
      consuming = false
      killGroup(child, 'SIGKILL')
      for (const reader of readers) void reader.cancel().catch(() => {})
      throw error
    })
    try {
      const code = await Promise.race([child.exited, termination, streamFailure,
        ...(trials ? [drain.then(() => refuseFrame())] : [])])
      let drained = false
      startDrain()
      await Promise.race([
        streams.then(() => { drained = true }),
        drain,
      ])
      if (forced || !drained) {
        killGroup(child, 'SIGKILL')
        consuming = false
        for (const reader of readers) void reader.cancel().catch(() => {})
      }
      if (trials && (forced || !drained || !trials.frames.complete())) throw new Error(CODEX_LOGIN_RECOVERY)
      return { code: forced ? (stopped ? 143 : 124) : code, text: output }
    } catch (error) {
      trials?.recordFailure()
      killGroup(child, 'SIGKILL')
      throw error
    } finally {
      consuming = false
      for (const reader of readers) void reader.cancel().catch(() => {})
      clearTimeout(timer)
      clearTimeout(drainTimer)
      if (connected) await connected.catch(() => {})
      if (terminateActive === stop) terminateActive = previousStop
    }
  }
  const interrupt = () => { failure.record('interrupted'); stopped = true; aborted.abort(); terminateActive?.() }
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt)
  let passed = false, planned = false, jobFailed = false
  const totals = { input: 0, output: 0, cache_read: 0, cache_creation: 0, duplicates: 0 }
  try {
    if (!options.planOnly) checkStage()
    if (!options.planOnly && !claudeOnly) {
      failure.step = 'lease-acquire'
      codexLogin = await acquireCodexLogin({ env, uid: process.getuid!(), cancelled: () => stopped,
        onFailure: failure.recordLogin,
        retainSecrets(values) {
          for (const value of new Set(values.flatMap(secret => [secret, secret.trim()]).filter(Boolean))) {
            codexValues.add(value)
            if (secrets.includes(value)) continue
            secrets.push(value)
            masks.push(value, JSON.stringify(value).slice(1, -1))
          }
          io.retainSecrets?.(values)
        },
        deps: realCodexLoginDeps(path => {
        const opened = openLockFile(path); if (!opened.ok) throw new Error('Codex lock unavailable'); return opened.value
      }) })
    }
    // Refuse before recording the plan or entering a keep-going job loop.
    failure.step = 'inputs'
    if (!codexOnly) checkedMatrixEnv(claudeInputs, codexValues, secrets)
    if (codexLogin) say(`recorded: codex-model ${codexLogin.model}`)
    let latest: string | null = null
    if (!codexOnly && !claudeOnly) {
      failure.step = 'runtime-latest'
      const latestResponse = await fetch('https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases/latest', { signal: AbortSignal.any([aborted.signal, AbortSignal.timeout(30_000)]) })
      if (!latestResponse.ok) throw new Error('Could not resolve native runtime-latest')
      latest = (await latestResponse.text()).trim()
    }
    if (stopped) throw new Error('Matrix interrupted')
    failure.step = 'plan'
    const gates = codexOnly ? [] : discoverGateScripts(strictNames(join(options.repo, 'tests/integration')))
    const heavyDir = join(options.repo, 'tests/real-agent')
    const heavyNames = existsSync(heavyDir) ? strictNames(heavyDir) : []
    let jobs = codexOnly ? [] : claudeOnly ? selectedClaudePlan(options.claudeVersions!, gates, heavyNames, options.aiOnly, options.aiCriteria, options.heavyScripts) : matrixPlan(latest!, gates, heavyNames)
    let localAgents = claudeOnly ? [] : [localCodexExtension(heavyNames)]
    if (pairBinding) ({ jobs, localAgents } = onceHeavyPlan(jobs, localAgents))
    const totalInvocations = jobs.reduce((count, job) => count + job.invocations.length, 0) + localAgents.reduce((count, agent) => count + agent.invocations.length, 0)
    say(`recorded: matrix ${JSON.stringify({ runId, selection, totalInvocations, latest, model: codexOnly ? null : model, aiModel: codexOnly ? null : aiModel, jobs: jobs.map(j => ({ version: j.version, runtimeLatest: j.runtimeLatest, scenarios: j.invocations.length })) })}`)
    writePrivate(join(output, 'plan.json'), JSON.stringify({ runId, selection, totalInvocations, keepGoing: options.keepGoing === true, model: codexOnly ? null : model, aiModel: codexOnly ? null : aiModel, codexModel: codexLogin?.model ?? null, jobs, localAgents, scheduler: codexOnly ? null : SCHEDULER_JOB_CONTRACT }, null, 2) + '\n', secrets)
    if (options.planOnly) { planned = true; return true }
    if (!claudeOnly) {
      failure.step = 'survivors'
      const survivors = await run(codexLoginContainerListArgs(), 30_000, true, false, true)
      assertNoCodexLoginContainers(survivors.code, survivors.text)
    }
    failure.step = 'base-build'
    if ((await run(['docker', 'image', 'inspect', 'cscb-ci-base:v23', '--format', '{{.Id}}'], 30_000)).code !== 0) {
      if ((await run(['bash', 'scripts/ci-base-build.sh'], 30 * 60_000)).code !== 0) throw new Error('Heavy base build failed')
    }
    checkStage()
    failure.step = 'pack'
    if (adopted) {
      adopted.check()
      writeFileSync(join(stage, 'package.tgz'), readCheckedFile(adopted.path), { mode: 0o444, flag: 'wx' })
      adopted.check()
    } else if ((await run(['bun', 'pm', 'pack', '--ignore-scripts', '--filename', join(stage, 'package.tgz'), '--quiet'], 120_000)).code !== 0) throw new Error('Packing production failed')
    checkStage()
    failure.step = 'pack'
    const packageSha256 = createHash('sha256').update(readCheckedFile(join(stage, 'package.tgz'))).digest('hex')
    if (adopted) requirePair(packageSha256 === adopted.sha256, 'PAIR_HEAVY_PACK')
    say(`recorded: packed production sha256=${packageSha256}`)
    failure.step = 'stage-changed'
    if (!ownsStage()) throw new Error('Matrix staging directory changed')
    failure.step = 'stage'
    stageMatrixInputs(options.repo, stage, env)
    const image = `cscb-real-agent:${runId}`
    const imageFile = join(output, 'codex-image.id')
    checkStage()
    try {
      failure.step = 'build'
      if ((await run(['docker', 'build', '-f', join(stage, 'docker/Dockerfile.real-agent'), '-t', image,
        ...(claudeOnly ? [] : ['--iidfile', imageFile]), stage], 15 * 60_000)).code !== 0) throw new Error('Heavy image build failed')
      // Pin the build output before either leg can run. A later tag change
      // cannot select a different image for the probe or the login mount.
      failure.step = 'image-proof'
      const imageId = claudeOnly ? '' : readCheckedFile(imageFile).toString().trim()
      if (!claudeOnly && !IMAGE_ID_PATTERN.test(imageId)) throw new Error('Heavy image ID missing or invalid')
      for (let index = 0; index < jobs.length; index++) {
        failure.step = 'claude-job'
        if (stopped) throw new Error('Matrix interrupted')
        const job = jobs[index]!, name = `${runId}-${index + 1}`
        evidenceContext = { job: index + 1, version: job.version, runtimeLatest: job.runtimeLatest }
        say(`recorded: matrix-job ${JSON.stringify({ index: index + 1, version: job.version, runtimeLatest: job.runtimeLatest })}`)
        const results: MatrixResult[] = []
        let jobExit: number | null = null
        try {
          const answer = await run(['docker', ...matrixDockerArgs(name, image, job, options.keepGoing)], MATRIX_TIMEOUT_MS, true)
          jobExit = answer.code
          failure.step = 'job-results'
          for (const line of answer.text.split('\n')) {
            const result = parseResultLine(line, secrets)
            if (!result) continue
            results.push(result)
            // Failed jobs still spent tokens: retain every valid usage report.
            if (result.duplicates !== null) totals.duplicates += result.duplicates
            if (result.tokens !== null) for (const field of ['input', 'output', 'cache_read', 'cache_creation'] as const) totals[field] += result.tokens[field]
            if (result.tokens === null || result.duplicates === null) say('recorded: matrix usage report incomplete; totals include observed reports only')
          }
          if (answer.code !== 0 || stopped) throw new Error(`Matrix job ${index + 1} failed (exit ${answer.code})`)
          assertJobComplete(job, results, model, aiModel)
          writePrivate(join(output, `job-${index + 1}.json`), JSON.stringify({ selection, version: job.version, runtimeLatest: job.runtimeLatest, packageSha256, results }, null, 2) + '\n', secrets)
        } catch (error) {
          failure.record()
          if (!options.keepGoing || stopped) throw error
          jobFailed = true
          // Diagnosis continues once per invocation; failures are never retried
          // or converted to passing jobs. Cleanup failures still stop the run.
          say(`FAIL: matrix job ${index + 1}; continuing remaining invocations for diagnosis`)
          writePrivate(join(output, `failed-job-${index + 1}.json`), JSON.stringify({ selection, version: job.version,
            runtimeLatest: job.runtimeLatest, packageSha256, exit: jobExit,
            error: error instanceof Error ? error.message : 'Matrix job failed', results }, null, 2) + '\n', secrets)
        } finally {
          // Scenario HOME teardown leaves the job-owned evidence untouched.
          // Copy it before removal on success and failure, including interrupts.
          // It never goes through stdout/run.log or /test-results ownership.
          try {
            const destination = join(output, `evidence-job-${index + 1}`)
            mkdirSync(destination, { mode: 0o700 })
            const evidence = await run(['docker', 'cp', `${name}:/tmp/cscb-real-evidence/.`, destination], 30_000, false, true)
            if (evidence.code !== 0 || debugEvidenceIncomplete(destination)) say('recorded: evidence incomplete (Claude debug)')
          } catch {
            try { say('recorded: evidence incomplete (Claude debug)') }
            catch (error) { failure.record('report'); throw error }
          } finally {
            failure.step = 'container-cleanup'
            const cleanup = await run(['docker', 'rm', '-f', name], 30_000, false, true)
            if (cleanup.code !== 0) throw new Error('Matrix container cleanup failed')
          }
        }
      }
      if (claudeOnly) { passed = !jobFailed && scan(masks); return passed }
      failure.step = 'lease-acquire'
      if (!codexLogin) throw new Error('Local Codex login was not admitted')
      failure.step = 'image-proof'
      const name = `${runId}-codex`, extension = localAgents[0]!
      const probeArgs = codexProbeArgs(options.repo, imageId, matrixBuildEnv(env))
      const uidProbe = `${name}-uid`
      let codexNative: CodexImageProof
      try {
        const uid = await run(['docker', 'run', '--name', uidProbe, ...probeArgs], 30_000, true, false, true)
        codexNative = parseCodexProbe(imageId, process.getuid!(), uid.code, uid.text)
        evidenceContext = { job: 'codex', version: codexNative.install.version }
        say(`recorded: codex-image ${JSON.stringify(codexNative)}`)
      } catch (error) {
        failure.record()
        throw error
      } finally {
        failure.step = 'container-cleanup'
        if ((await run(['docker', 'rm', '-f', uidProbe], 30_000, false, true)).code !== 0) throw new Error('Codex UID probe cleanup failed')
      }
      failure.step = 'trials'
      const login = codexLogin
      const first = extension.invocations[0]!
      const consumers = trackCodexConsumers(login, first.script, first.trial)
      let answer: { code: number; text: string }
      let bridge: LoginBridge | undefined
      const approval = createCodexTrialApproval({ login, consumers, invocations: extension.invocations,
        proof: codexNative, masks, secrets, cancelled: () => stopped })
      function recordAttachmentFailure(current: MatrixInvocation | undefined) {
        if (failure.step !== 'trials') return failure.record()
        failure.recordTrial('fail', current)
      }
      const inspect = async () => {
        const result = await safeDockerInspect(['docker', 'container', 'inspect', codexContainer!],
          { cwd: options.repo, env: checkedMatrixEnv(childEnv, codexValues, secrets), timeoutMs: 5000, signal: aborted.signal })
        if (result.code !== 0) throw new Error()
        return checkedCodexContainer(result.text, codexContainer!, name, imageId, login.source)
      }
      const trials: TrialControl = {
        frames: codexTrialFrames(extension.invocations),
        current: approval.current,
        recordFailure: () => recordAttachmentFailure(approval.current()),
        async connect() {
          // docker start and the first inspect race. Never trust an unrelated
          // process just because it is a same-uid Bun process.
          const deadline = Date.now() + 30_000
          for (;;) {
            const { State } = await inspect()
            if (State.Running === true) break
            if (State.Status !== 'created' || stopped || Date.now() >= deadline) throw new Error()
            await Bun.sleep(100)
          }
          bridge = await (io.serve ?? serveCodexLogin)(consumers.control, '/tmp', {
            async pids() {
              const top = await run(['docker', 'top', codexContainer!, '-eo', 'pid,uid,comm'], 5000, true, false, true)
              if (top.code !== 0) throw new Error()
              return codexLoginPids(top.text)
            },
            cancelled: () => stopped, now: Date.now, sleep: ms => Bun.sleep(ms),
            onAbort() {
              // The bridge can abort before the first frame. Only a prior
              // approval tells us which trial the host granted to the bridge.
              const current = approval.current()
              recordAttachmentFailure(current === first ? undefined : current)
            },
          })
          failure.step = 'trials'
        },
        approve: approval.approve,
      }
      try {
        failure.step = 'lease-postcheck'
        login.postcheck()
        codexRetired = false
        failure.step = 'container-create'
        const created = await run(['docker', ...codexMatrixDockerArgs(name, imageId, extension, login.source)], 30_000, true, false, true)
        if (created.code !== 0 || !CONTAINER_ID_PATTERN.test(created.text.trim())) throw new Error()
        codexContainer = created.text.trim()
        try {
          failure.step = 'container-start'
          answer = await run(['docker', 'start', '--attach', '--interactive', codexContainer], MATRIX_TIMEOUT_MS, true, false, true, trials)
        } catch (error) {
          failure.record()
          throw error
        } finally {
          // On an interrupted attachment, collect while the private file is
          // still pinned. An unsealed bridge fails and cannot bless a retry.
          failure.step = 'trials'
          try { login.collect() } finally { await bridge?.close() }
        }
        if (!bridge || !approval.complete()) throw new Error()
        failure.step = 'final-reading'
        const row = await inspect()
        const final = { imageId: row.Image, running: row.State.Running, oomKilled: row.State.OOMKilled,
          exitCode: row.State.ExitCode, memoryCapBytes: row.HostConfig.Memory, codexTmpfs: CODEX_TMPFS }
        if (final.running !== false || final.oomKilled !== false || final.exitCode !== answer.code) throw new Error()
        failure.step = 'container-cleanup'
        if ((await run(['docker', 'rm', '-f', codexContainer], 30_000, false, true, true)).code !== 0) throw new Error()
        const survivors = await run(codexLoginContainerListArgs(), 30_000, true, true, true)
        assertNoCodexLoginContainers(survivors.code, survivors.text)
        codexRetired = true
        failure.step = 'lease-postcheck'
        login.postcheck()
        // Rescan against every earlier generation before even
        // the failure-evidence projector sees a single line.
        failure.step = 'final-scan'
        if (masks.some(value => answer.text.includes(value)) || !scan(masks)) throw new Error()
        failure.step = 'job-results'
        writePrivate(join(output, 'codex-docker.log'), answer.text, secrets)
        writePrivate(join(output, 'codex-final.json'), JSON.stringify(final) + '\n', secrets)
        say('recorded: codex-final-reading complete')
      } catch { failure.record(); return login.fail() }
      for (const line of answer.text.split('\n')) if (line) say(line)
      const results = answer.text.split('\n').map(line => parseResultLine(line, secrets)).filter((result): result is MatrixResult => result !== null)
      for (const result of results) {
        if (result.duplicates !== null) totals.duplicates += result.duplicates
        if (result.tokens) for (const field of ['input', 'output', 'cache_read', 'cache_creation'] as const) totals[field] += result.tokens[field]
      }
      if (answer.code !== 0 || stopped) throw new Error(`Codex job failed (exit ${answer.code})`)
      if (pairBinding) { assertCodexOnceJobComplete(extension, results, codexLogin.model, imageId); assertCodexOnceJobLog(answer.text, codexNative) }
      else { assertCodexJobComplete(extension, results, codexLogin.model, imageId); assertCodexJobLog(answer.text, codexNative) }
      writePrivate(join(output, 'job-codex.json'), JSON.stringify({ selection, version: codexNative.install.version, codexNative, codexModel: codexLogin.model, packageSha256, results }, null, 2) + '\n', secrets)
      passed = !jobFailed
    } catch (error) {
      failure.record()
      throw error
    } finally {
      failure.step = 'image-cleanup'
      if ((await run(['docker', 'image', 'rm', image], 30_000, false, true, !!codexLogin)).code !== 0) throw new Error('Matrix image cleanup failed')
    }
  } catch (error) {
    failure.record()
    passed = false
    say(`FAIL: real-agent-matrix: ${error instanceof Error ? error.message : 'unknown failure'}`)
  }
  finally {
    if (codexLogin) {
      let scanned = false
      try {
        failure.step = 'lease-close'
        await codexLogin.close({
          async retire() {
            failure.step = 'lease-retire'
            // A failed first retirement remains fatal even if containment
            // succeeds on retry. Do not remove another owner's name.
            if (!codexRetired && codexContainer) await run(['docker', 'rm', '-f', codexContainer], 30_000, false, true, true)
            const survivors = await run(codexLoginContainerListArgs(), 30_000, true, true, true)
            assertNoCodexLoginContainers(survivors.code, survivors.text)
            if (codexRetired) failure.step = 'lease-close'
            return codexRetired
          },
          async scan() {
            const clean = scan(masks, 'lease-scan')
            scanned = true
            failure.step = 'lease-close'
            return clean
          },
        })
      } catch {
        failure.record(failure.step, scanned ? 'none' : 'discard-after-lease-close')
        passed = false
        if (!scanned) discard()
        say('FAIL: ' + CODEX_LOGIN_RECOVERY)
      }
    } else if (!planned && !passed) scan(masks)
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt)
    failure.step = 'stage-changed'
    if (!ownsStage()) {
      closeSync(logFd)
      throw new Error('Matrix staging directory changed')
    }
    failure.step = 'stage'
    rmSync(stage, { recursive: true, force: true })
    failure.step = 'report'
    if (!ownsLog()) passed = false
    if (planned) say(`${recordPrefix}-PLAN ${runId}`)
    else {
      say(`tokens: ${JSON.stringify(totals)}`)
      say(`${recordPrefix}-VERDICT ${passed ? 'PASS' : 'FAIL'} ${runId}`)
    }
    closeSync(logFd)
  }
  return passed
}
if (import.meta.main) {
  if (process.argv.length === 3 && process.argv[2] === '--help') { console.log(MATRIX_USAGE); process.exit(0) }
  let failure: MatrixFailure | null = null
  try {
    if (await runWithDiagnostics(() => matrixOptions(process.argv.slice(2)), { onFailure(value) { failure = value } })) process.exit(0)
  } catch {
    console.error('FAIL: real-agent-matrix: preflight refused; check options, credentials, model and output directory')
    console.error(`${process.argv.includes('--codex-only') ? 'REAL-AGENT-CODEX' : 'REAL-AGENT'}-VERDICT FAIL preflight`)
  }
  console.error(matrixFailureLine(failure))
  process.exit(1)
}
