#!/usr/bin/env bun
/** Local sequential heavy coordinator; never discovered by /ci.
 * Scheduler execution lives in scripts/sched-lanes/;
 * this reference runner deliberately submits no scheduler work. It can extend the
 * manifest with a local-only agent leg without changing Claude's contract.
 */
import { closeSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { CPUS_PER_SHARD, SHARD_MEMORY_CAP_BYTES, SHARD_PIDS_LIMIT, checkShardRunList, maskScannedValues, scannedSecretValues } from './ci-run.ts'
import { acquireCodexLogin, realCodexLoginDeps, assertCodexMounts, assertNoCodexLoginContainers, codexLoginContainerListArgs, isCodexScript, CODEX_LOGIN_CONTAINER_LABEL, CODEX_LOGIN_TARGET, CODEX_EXTRA_MEMORY_BYTES, CODEX_VERSION, CODEX_HOST_CONFIG_KEYS_ENV, type CodexLoginLease } from './codex-login.ts'
import { openLockFile, secretScan, createRunnerLog, CODEX_RELEASE, IMAGE_ID_PATTERN, codexProbeArgs, parseCodexProbe, isCodexImageProof, type CodexImageProof } from './ci-run.ts'
import { isDockerInspectCommand, safeDockerInspect } from './safe-docker-inspect.ts'
import { retainFailureLine } from '../tests/real-agent/ai-failure-diagnostics.ts'
import { debugEvidenceIncomplete } from '../tests/real-agent/real-debug-log.ts'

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
export function localCodexExtension(names: readonly string[]): LocalAgentExtension {
  const invocations = CODEX_AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => ({ script: `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`, trial, model: 'default' as const })))
  if (invocations.some(item => !names.includes(basename(item.script)))) throw new Error('Required local Codex AI scenarios are absent')
  return { agent: 'codex', localOnly: true, invocations }
}
export function codexMatrixDockerArgs(name: string, image: string, extension: LocalAgentExtension, source: string): string[] {
  if (!IMAGE_ID_PATTERN.test(image) || extension.agent !== 'codex' || extension.localOnly !== true || /[,"\u0000-\u001f\u007f]/.test(source) || !source.startsWith('/')) throw new Error('Invalid local Codex job')
  return ['run', '--init', '--log-driver', 'none', '--name', name, '--label', CODEX_LOGIN_CONTAINER_LABEL, '--ulimit', 'core=0',
    '--memory', String(Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES), '--memory-swap', String(Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES),
    '--cpus', String(MATRIX_CPUS), '--pids-limit', String(SHARD_PIDS_LIMIT), '--mount', `type=bind,source=${source},target=${CODEX_LOGIN_TARGET}`,
    '--env', 'CODEX_TEST_MODEL', '--env', CODEX_HOST_CONFIG_KEYS_ENV, '--pull=never', '--entrypoint', 'bash', image, '/opt/cscb-ci/real-agent-codex-job.sh', image, JSON.stringify(CODEX_RELEASE),
    ...extension.invocations.map(item => `${item.script}:${item.trial}`)]
}
export function assertCodexJobComplete(extension: LocalAgentExtension, results: readonly MatrixResult[], model: string, imageId = results[0]?.codexNative?.imageId): void {
  if (extension.agent !== 'codex' || extension.invocations.length !== 15 || results.length !== 15) throw new Error('Codex job omitted required scenarios/trials')
  const expected = new Set(CODEX_AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh:${trial}`)))
  for (const result of results) {
    const key = `${result.script}:${result.trial}`
    if (!expected.delete(key) || !isCodexImageProof(result.codexNative) || result.codexNative.imageId !== imageId
      || result.version !== result.codexNative.install.version || result.model !== model || result.exit !== 0 || !result.reported || result.agent !== 'codex' || result.completed !== true || typeof result.duplicates !== 'number' || !Number.isSafeInteger(result.duplicates) || result.duplicates < 0 || !result.tokens || result.tokens.input + result.tokens.output <= 0) throw new Error('Codex scenario/trial did not pass its required contract')
  }
  if (expected.size) throw new Error('Codex job omitted required scenarios/trials')
}
/** The entrypoint verifies once, then each of the 15 trials verifies its selection. */
export function assertCodexJobLog(log: string, proof: CodexImageProof): void {
  const invalid = 'Codex job or trial install evidence differs'
  if (!isCodexImageProof(proof)) throw new Error(invalid)
  const install = JSON.stringify(proof.install)
  let job = false, trial = false, count = 0
  for (const line of log.split('\n')) {
    if (line.startsWith('recorded: native Codex')) {
      if (job || line !== `recorded: native Codex ${install}`) throw new Error(invalid)
      job = true
    } else if (line.startsWith('recorded: codex-native')) {
      if (!job || trial || line !== `recorded: codex-native ${install}`) throw new Error(invalid)
      trial = true
    } else if (line.startsWith('real-agent-result')) {
      if (!trial) throw new Error(invalid)
      trial = false
      count++
    }
  }
  if (trial || count !== 15) throw new Error(invalid)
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
export function safeModel(value: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$/.test(value) && !/[\r\n]/.test(value) }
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
    || (codex && (value.agent !== 'codex' || typeof value.completed !== 'boolean' || !isCodexImageProof(value.codexNative) || value.version !== CODEX_VERSION))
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
export function matrixDockerArgs(name: string, image: string, job: MatrixJob, keepGoing = false): string[] {
  return ['run', '--init', '--log-driver', 'none', '--name', name,
    '--memory', MATRIX_MEMORY, '--memory-swap', MATRIX_MEMORY, '--cpus', String(MATRIX_CPUS), '--pids-limit', String(SHARD_PIDS_LIMIT),
    ...['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'REAL_AGENT_AI_MODEL'].flatMap(key => ['--env', key]),
    image, job.version, job.runtimeLatest ? '1' : '0', ...(keepGoing ? ['--keep-going'] : []), ...job.invocations.map(i => `${i.script}:${i.trial}:${i.model}`)]
}
export interface MatrixOptions { output: string; repo: string; planOnly: boolean; codexOnly?: boolean; claudeVersions?: string[]; aiOnly?: boolean; aiCriteria?: number[]; heavyScripts?: string[]; keepGoing?: boolean }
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
  for (let i = 0; i < args.length; i++) {
    const option = args[i]!
    if (seen.has(option)) throw new Error(`Usage: ${MATRIX_USAGE}`)
    seen.add(option)
    if (option === '--plan') planOnly = true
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
    else if (option === '--output' && args[i + 1] && !args[i + 1]!.startsWith('-')) output = resolve(args[++i]!)
    else throw new Error(`Usage: ${MATRIX_USAGE}`)
  }
  // Never permit secrets/logs inside the source checkout, nor /test-results.
  outputDirectory(output, repo)
  if (codexOnly && claudeVersions || aiOnly && !claudeVersions || aiCriteria && !aiOnly
    || heavyScripts && (!claudeVersions || codexOnly || aiOnly || aiCriteria)) throw new Error(`Usage: ${MATRIX_USAGE}`)
  return { output, repo, planOnly, ...(codexOnly ? { codexOnly: true } : {}), ...(claudeVersions ? { claudeVersions } : {}), ...(aiOnly ? { aiOnly: true } : {}), ...(aiCriteria ? { aiCriteria } : {}), ...(heavyScripts ? { heavyScripts } : {}), ...(keepGoing ? { keepGoing: true } : {}) }
}
export async function runMatrix(options: MatrixOptions): Promise<boolean> {
  // focused acceptance uses the same local Codex lifecycle.
  // Its distinct verdict must never certify the unexecuted Claude matrix.
  const codexOnly = options.codexOnly === true
  const claudeOnly = options.claudeVersions !== undefined
  if (claudeOnly && codexOnly || options.aiOnly && !claudeOnly) throw new Error('Conflicting matrix selections')
  if (options.aiCriteria && (!options.aiOnly || !validAICriteria(options.aiCriteria))) throw new Error('Invalid AI criteria selection')
  if (options.heavyScripts && (!claudeOnly || codexOnly || options.aiOnly || options.aiCriteria || !validHeavyScripts(options.heavyScripts))) throw new Error('Invalid heavy script selection')
  const selection = codexOnly ? 'codex-only' : options.heavyScripts ? 'claude-heavy-selected' : options.aiCriteria ? 'claude-ai-selected' : options.aiOnly ? 'claude-ai-only' : claudeOnly ? 'claude-only' : 'full'
  const recordPrefix = codexOnly ? 'REAL-AGENT-CODEX' : options.heavyScripts ? 'REAL-AGENT-CLAUDE-HEAVY-SELECTED' : options.aiCriteria ? 'REAL-AGENT-CLAUDE-AI-SELECTED' : options.aiOnly ? 'REAL-AGENT-CLAUDE-AI' : claudeOnly ? 'REAL-AGENT-CLAUDE' : 'REAL-AGENT'
  const key = codexOnly ? '' : process.env.CI_ANTHROPIC_API_KEY ?? '', model = codexOnly ? '' : process.env.CI_ANTHROPIC_MODEL ?? ''
  // an owner-selected available model can run the AI trials.
  // This is explicit routing, never a refusal-triggered or hidden fallback.
  const explicitAiModel = codexOnly ? undefined : process.env.CI_ANTHROPIC_AI_MODEL
  const aiModel = explicitAiModel ?? model
  const secrets = [...scannedSecretValues(process.env, { shardVariables: { CI_ANTHROPIC_API_KEY: process.env.CI_ANTHROPIC_API_KEY } })]
  if (!codexOnly && !options.planOnly && (!key || !model || (!key.startsWith('sk-ant-') && !process.env.CI_ANTHROPIC_BASE_URL))) throw new Error('CI_ANTHROPIC_API_KEY, CI_ANTHROPIC_MODEL and gateway base URL are required')
  if ((model && !safeModel(model)) || (explicitAiModel !== undefined && !safeModel(explicitAiModel))
    || secrets.some(secret => [model, aiModel].some(value => value.includes(secret)))) throw new Error('Invalid matrix model identifier')
  let output = outputDirectory(options.output, options.repo)
  mkdirSync(output, { recursive: true, mode: 0o700 })
  output = outputDirectory(output, options.repo)
  const logFd = openSync(join(output, 'run.log'), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  // JSON-escaped copies are masked too, before any child line reaches a sink.
  const masks = [...secrets, ...secrets.map(secret => JSON.stringify(secret).slice(1, -1))]
  const redact = (value: string) => maskScannedValues(value, masks)
  let evidenceContext: Record<string, unknown> = {}
  const say = (line: string) => {
    if (retainFailureLine(output, line, redact, evidenceContext)) return
    const safe = redact(line); process.stdout.write(safe + '\n'); writeFileSync(logFd, safe + '\n')
  }
  const runId = `real-${Date.now()}-${process.pid}`
  const stage = mkdtempSync(join(tmpdir(), 'cscb-real-context-'))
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
  const childEnv: Record<string, string | undefined> = { ...process.env, TMPDIR: stage, ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: process.env.CI_ANTHROPIC_BASE_URL ?? '', ANTHROPIC_MODEL: model, REAL_AGENT_AI_MODEL: aiModel }
  const run = async (argv: string[], timeoutMs: number, collect = false, cleanup = false, privateOutput = false): Promise<{ code: number; text: string }> => {
    if (stopped && !cleanup) throw new Error('Matrix interrupted')
    if (!checkShardRunList(argv, secrets).ok) throw new Error('Matrix child argument list contains a secret')
    // Inspection must never enter the line-streaming path, including stderr.
    if (isDockerInspectCommand(argv)) {
      const result = await safeDockerInspect(argv, { cwd: options.repo, env: childEnv, timeoutMs, signal: aborted.signal })
      if (result.text) say(result.text.trimEnd())
      return { code: result.code, text: collect ? result.text : '' }
    }
    const child = Bun.spawn(argv, { cwd: options.repo, env: childEnv, stdout: 'pipe', stderr: 'pipe', detached: true })
    let finishTermination!: (code: number) => void, forced = false, consuming = true
    const termination = new Promise<number>(resolve => { finishTermination = resolve })
    const terminate = (signal: NodeJS.Signals, code: number) => {
      forced = true
      killGroup(child, signal)
      finishTermination(code)
    }
    const stop = () => terminate('SIGTERM', 143)
    terminateActive = stop
    const timer = setTimeout(() => terminate('SIGKILL', 124), timeoutMs)
    let output = '', bufferedBytes = 0
    const account = (bytes: number) => {
      bufferedBytes += bytes
      // Include both streams' unfinished lines and collected output. Check
      // each decoded chunk before appending, including unterminated output.
      if (bufferedBytes > 8 * 1024 ** 2) throw new Error('Matrix output exceeded private buffer limit')
    }
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = []
    const consume = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader(), decoder = new TextDecoder(); let pending = ''
      readers.push(reader)
      try {
        while (consuming) {
          const { done, value } = await reader.read()
          if (done || !consuming) break
          const decoded = decoder.decode(value, { stream: true })
          account(Buffer.byteLength(decoded))
          pending += decoded
          let n: number
          while ((n = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, n); pending = pending.slice(n + 1); if (!privateOutput) say(line); if (collect) output += line + '\n'; else bufferedBytes -= Buffer.byteLength(line + '\n') }
        }
        const tail = decoder.decode()
        account(Buffer.byteLength(tail))
        pending += tail
        if (consuming && pending) { if (!privateOutput) say(pending); if (collect) { account(1); output += pending + '\n' } else bufferedBytes -= Buffer.byteLength(pending) }
      } finally { reader.releaseLock() }
    }
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    const streams = Promise.all([consume(child.stdout), consume(child.stderr)])
    // A stream failure must kill the producer immediately, even when its
    // process has not exited and its wall-time limit is hours away.
    const streamFailure = streams.then(() => new Promise<never>(() => {}), error => {
      consuming = false
      killGroup(child, 'SIGKILL')
      for (const reader of readers) void reader.cancel().catch(() => {})
      throw error
    })
    try {
      const code = await Promise.race([child.exited, termination, streamFailure])
      let drained = false
      await Promise.race([
        streams.then(() => { drained = true }),
        new Promise<void>(resolve => { drainTimer = setTimeout(resolve, 1000) }),
      ])
      if (forced || !drained) {
        killGroup(child, 'SIGKILL')
        consuming = false
        for (const reader of readers) void reader.cancel().catch(() => {})
      }
      return { code: forced ? (stopped ? 143 : 124) : code, text: output }
    } catch (error) {
      killGroup(child, 'SIGKILL')
      throw error
    } finally {
      consuming = false
      for (const reader of readers) void reader.cancel().catch(() => {})
      clearTimeout(timer)
      clearTimeout(drainTimer)
      if (terminateActive === stop) terminateActive = undefined
    }
  }
  const interrupt = () => { stopped = true; aborted.abort(); terminateActive?.() }
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt)
  let passed = false, planned = false, jobFailed = false
  const totals = { input: 0, output: 0, cache_read: 0, cache_creation: 0, duplicates: 0 }
  try {
    if (!options.planOnly && !claudeOnly) {
      codexLogin = await acquireCodexLogin({ env: process.env, uid: process.getuid!(), cancelled: () => stopped, deps: realCodexLoginDeps(path => {
        const opened = openLockFile(path); if (!opened.ok) throw new Error('Codex lock unavailable'); return opened.value
      }) })
      secrets.push(...codexLogin.secretValues())
      masks.push(...secrets, ...secrets.map(value => JSON.stringify(value).slice(1, -1)))
      childEnv.CODEX_TEST_MODEL = codexLogin.model
      childEnv[CODEX_HOST_CONFIG_KEYS_ENV] = codexLogin.hostConfigKeys
      say(`recorded: codex-model ${codexLogin.model}`)
    }
    let latest: string | null = null
    if (!codexOnly && !claudeOnly) {
      const latestResponse = await fetch('https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases/latest', { signal: AbortSignal.any([aborted.signal, AbortSignal.timeout(30_000)]) })
      if (!latestResponse.ok) throw new Error('Could not resolve native runtime-latest')
      latest = (await latestResponse.text()).trim()
    }
    if (stopped) throw new Error('Matrix interrupted')
    const gates = codexOnly ? [] : discoverGateScripts(readdirSync(join(options.repo, 'tests/integration')))
    const heavyDir = join(options.repo, 'tests/real-agent')
    const heavyNames = existsSync(heavyDir) ? readdirSync(heavyDir) : []
    const jobs = codexOnly ? [] : claudeOnly ? selectedClaudePlan(options.claudeVersions!, gates, heavyNames, options.aiOnly, options.aiCriteria, options.heavyScripts) : matrixPlan(latest!, gates, heavyNames)
    const localAgents = claudeOnly ? [] : [localCodexExtension(heavyNames)]
    const totalInvocations = jobs.reduce((count, job) => count + job.invocations.length, 0) + localAgents.reduce((count, agent) => count + agent.invocations.length, 0)
    say(`recorded: matrix ${JSON.stringify({ runId, selection, totalInvocations, latest, model: codexOnly ? null : model, aiModel: codexOnly ? null : aiModel, jobs: jobs.map(j => ({ version: j.version, runtimeLatest: j.runtimeLatest, scenarios: j.invocations.length })) })}`)
    writePrivate(join(output, 'plan.json'), JSON.stringify({ runId, selection, totalInvocations, keepGoing: options.keepGoing === true, model: codexOnly ? null : model, aiModel: codexOnly ? null : aiModel, codexModel: codexLogin?.model ?? null, jobs, localAgents, scheduler: codexOnly ? null : SCHEDULER_JOB_CONTRACT }, null, 2) + '\n', secrets)
    if (options.planOnly) { planned = true; return true }
    if (!claudeOnly) {
      const survivors = await run(codexLoginContainerListArgs(), 30_000, true, false, true)
      assertNoCodexLoginContainers(survivors.code, survivors.text)
    }
    if ((await run(['docker', 'image', 'inspect', 'cscb-ci-base:v20', '--format', '{{.Id}}'], 30_000)).code !== 0) {
      if ((await run(['bash', 'scripts/ci-base-build.sh'], 30 * 60_000)).code !== 0) throw new Error('Heavy base build failed')
    }
    if ((await run(['bun', 'pm', 'pack', '--ignore-scripts', '--filename', join(stage, 'package.tgz'), '--quiet'], 120_000)).code !== 0) throw new Error('Packing production failed')
    const packageSha256 = createHash('sha256').update(readFileSync(join(stage, 'package.tgz'))).digest('hex')
    say(`recorded: packed production sha256=${packageSha256}`)
    cpSync(join(options.repo, 'tests'), join(stage, 'tests'), { recursive: true })
    cpSync(join(options.repo, 'docker'), join(stage, 'docker'), { recursive: true })
    const image = `cscb-real-agent:${runId}`
    const imageFile = join(output, 'codex-image.id')
    try {
      if ((await run(['docker', 'build', '-f', join(stage, 'docker/Dockerfile.real-agent'), '-t', image,
        ...(claudeOnly ? [] : ['--iidfile', imageFile]), stage], 15 * 60_000)).code !== 0) throw new Error('Heavy image build failed')
      // Pin the build output before either leg can run. A later tag change
      // cannot select a different image for the probe or the login mount.
      const imageId = claudeOnly ? '' : readFileSync(imageFile, 'utf8').trim()
      if (!claudeOnly && !IMAGE_ID_PATTERN.test(imageId)) throw new Error('Heavy image ID missing or invalid')
      for (let index = 0; index < jobs.length; index++) {
        if (stopped) throw new Error('Matrix interrupted')
        const job = jobs[index]!, name = `${runId}-${index + 1}`
        evidenceContext = { job: index + 1, version: job.version, runtimeLatest: job.runtimeLatest }
        say(`recorded: matrix-job ${JSON.stringify({ index: index + 1, version: job.version, runtimeLatest: job.runtimeLatest })}`)
        const results: MatrixResult[] = []
        let jobExit: number | null = null
        try {
          const answer = await run(['docker', ...matrixDockerArgs(name, image, job, options.keepGoing)], MATRIX_TIMEOUT_MS, true)
          jobExit = answer.code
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
            say('recorded: evidence incomplete (Claude debug)')
          } finally {
            const cleanup = await run(['docker', 'rm', '-f', name], 30_000, false, true)
            if (cleanup.code !== 0) throw new Error('Matrix container cleanup failed')
          }
        }
      }
      if (claudeOnly) { passed = !jobFailed; return passed }
      if (!codexLogin) throw new Error('Local Codex login was not admitted')
      const name = `${runId}-codex`, extension = localAgents[0]!
      const probeArgs = codexProbeArgs(options.repo, imageId)
      const uidProbe = `${name}-uid`
      let codexNative: CodexImageProof
      try {
        const uid = await run(['docker', 'run', '--name', uidProbe, ...probeArgs], 30_000, true, false, true)
        codexNative = parseCodexProbe(imageId, process.getuid!(), uid.code, uid.text)
        evidenceContext = { job: 'codex', version: codexNative.install.version }
        say(`recorded: codex-image ${JSON.stringify(codexNative)}`)
      } finally {
        if ((await run(['docker', 'rm', '-f', uidProbe], 30_000, false, true)).code !== 0) throw new Error('Codex UID probe cleanup failed')
      }
      let answer: { code: number; text: string } = { code: 1, text: '' }
      let retirementFailed = false
      const harvest = () => {
        try { codexLogin!.postcheck() } finally {
          secrets.push(...codexLogin!.secretValues())
          masks.push(...secrets, ...secrets.map(value => JSON.stringify(value).slice(1, -1)))
        }
      }
      harvest()
      codexRetired = false
      codexContainer = name
      try {
        answer = await run(['docker', ...codexMatrixDockerArgs(name, imageId, extension, codexLogin.source)], MATRIX_TIMEOUT_MS, true, false, true)
      } finally {
        try {
          const inspected = await safeDockerInspect(['docker', 'container', 'inspect', name], { cwd: options.repo, env: childEnv })
          if (inspected.code !== 0) throw new Error('Codex container inspection refused')
          const rows = JSON.parse(inspected.text) as { Image: string; Mounts: { Source: string; Destination: string; RW: boolean }[]; State: { Running: boolean; OOMKilled: boolean; ExitCode: number }; HostConfig: { Memory: number } }[]
          const row = rows[0]!
          assertCodexMounts(row.Mounts.map(mount => ({ source: mount.Source, target: mount.Destination, readOnly: !mount.RW })), codexLogin.source)
          if (rows.length !== 1 || row.Image !== imageId) throw new Error('Codex job image differs from verified image')
          const final = { imageId: row.Image, running: row.State.Running, oomKilled: row.State.OOMKilled, exitCode: row.State.ExitCode, memoryCapBytes: row.HostConfig.Memory }
          if (final.running && (await run(['docker', 'kill', '--signal', 'KILL', name], 30_000, false, true)).code !== 0) throw new Error('Codex container kill failed')
          harvest()
          // Save only masked output; both token generations are now known.
          writePrivate(join(output, 'codex-docker.log'), redact(answer.text), secrets)
          writePrivate(join(output, 'codex-final.json'), JSON.stringify(final) + '\n', secrets)
          if (final.oomKilled) throw new Error('Codex container was killed for out of memory')
          if (final.running || final.exitCode !== 0) throw new Error('Codex container did not exit successfully')
          if (final.memoryCapBytes !== Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES) throw new Error('Codex container memory cap does not match its reservation')
          say('recorded: codex-final-reading complete')
        } catch (error) {
          retirementFailed = true
          say(`FAIL: ${error instanceof Error ? error.message : 'Codex retirement failed'}`)
        } finally {
          try {
            if ((await run(['docker', 'rm', '-f', name], 30_000, false, true)).code !== 0) throw new Error('Codex container cleanup failed')
            const survivors = await run(codexLoginContainerListArgs(), 30_000, true, true, true)
            assertNoCodexLoginContainers(survivors.code, survivors.text)
            codexRetired = true
          } finally {
            harvest()
          }
        }
      }
      const leaked = secrets.some(secret => secret && (answer.text.includes(secret) || answer.text.includes(JSON.stringify(secret).slice(1, -1))))
      for (const line of answer.text.split('\n')) if (line) say(line)
      if (leaked) throw new Error('Codex job output contained a login token')
      const results = answer.text.split('\n').map(line => parseResultLine(line, secrets)).filter((result): result is MatrixResult => result !== null)
      for (const result of results) {
        if (result.duplicates !== null) totals.duplicates += result.duplicates
        if (result.tokens) for (const field of ['input', 'output', 'cache_read', 'cache_creation'] as const) totals[field] += result.tokens[field]
      }
      if (retirementFailed || answer.code !== 0 || stopped) throw new Error(`Codex job failed (exit ${answer.code})`)
      assertCodexJobComplete(extension, results, codexLogin.model, imageId)
      assertCodexJobLog(answer.text, codexNative)
      writePrivate(join(output, 'job-codex.json'), JSON.stringify({ selection, version: codexNative.install.version, codexNative, codexModel: codexLogin.model, packageSha256, results }, null, 2) + '\n', secrets)
      passed = !jobFailed
    } finally {
      if ((await run(['docker', 'image', 'rm', image], 30_000, false, true)).code !== 0) throw new Error('Matrix image cleanup failed')
    }
  } catch (error) { passed = false; say(`FAIL: real-agent-matrix: ${error instanceof Error ? error.message : 'unknown failure'}`) }
  finally {
    if (codexLogin) {
      // Retry unresolved removal independently of login validation. A prior
      // postcheck must never suppress cleanup, and a successful retry still
      // leaves this run failed for its earlier retirement error.
      if (!codexRetired && codexContainer) {
        try {
          if ((await run(['docker', 'rm', '-f', codexContainer], 30_000, false, true)).code !== 0) throw new Error('cleanup')
          const survivors = await run(codexLoginContainerListArgs(), 30_000, true, true, true)
          assertNoCodexLoginContainers(survivors.code, survivors.text)
          codexRetired = true
        } catch { passed = false }
      }
      try { codexLogin.postcheck() } catch { passed = false; say('FAIL: Codex login postcheck failed; run codex login --device-auth on the host') }
      secrets.push(...codexLogin.secretValues())
      masks.push(...secrets, ...secrets.map(value => JSON.stringify(value).slice(1, -1)))
      if (secretScan(output, secrets, null, createRunnerLog(join(output, 'run.log'))).length) { passed = false; say('FAIL: Codex login secret scan failed') }
      if (codexRetired) codexLogin.release()
      else { passed = false; say('FAIL: Codex container retirement unresolved; login lease held until runner exit; subsequent admission refuses surviving login containers') }
    }
    rmSync(stage, { recursive: true, force: true })
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt)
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
  try { const options = matrixOptions(process.argv.slice(2)); const passed = await runMatrix(options); process.exit(passed ? 0 : 1) }
  catch { console.error('FAIL: real-agent-matrix: preflight refused; check options, credentials, model and output directory'); console.error(`${process.argv.includes('--codex-only') ? 'REAL-AGENT-CODEX' : 'REAL-AGENT'}-VERDICT FAIL preflight`); process.exit(1) }
}
