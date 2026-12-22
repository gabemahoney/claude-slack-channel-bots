#!/usr/bin/env bun
/** Clean-commit lane 2b + heavy scheduler kit. Importing does no work.
 * Exit 0: ordinary complete PASS or dry run; 3: selective PASS/dry run;
 * 1: FAIL; 2: incomplete or driver failure;
 * 64: bad arguments. Subsets always have an overall FAIL, never a gate PASS.
 */
import { createHash } from 'node:crypto'
import { proveCollabCommit, readCollabEvidence, type CollabEvidence } from './collab1.ts'
import { closeSync, existsSync, lstatSync, mkdirSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkBuildInputs, openLockFile } from '../ci-run.ts'
import { archiveCommit, copyCheckedFile, inventory, LOGIN_ENTRIES, openCheckedFile, preparationEnv, readCheckedFile, requireInputFiles, requireOwnedDirectory, requireSeparateInputs, schedulerInputs, snapshotCandidate, treeDigest, verifyCandidateContexts, verifyContexts } from './context.ts'
import { AI_SELECTION_REFUSALS, commitModules, fullCommit, inventoryCounts, makePlan, planningRefusalReason, selectedJobs, selectionMatches, selectedParts, type Modules, type Plan, type ScriptSelection } from './plan.ts'
import { assertTimingSubmission, evidenceStatus, EXCLUSIVE_LIST_UNAVAILABLE, hasUnfinishedJobs, newState, recordedIsolation, runJobs, saveJson, saveText, SchedulerListError, submitArgs, unpinnedBursts, type RunState, type Scheduler, type Status } from './scheduler.ts'
import { containsCredential, evidenceReader } from '../../ci-live/lib/credential-text.ts'
import { retainFailureLine } from '../../tests/real-agent/ai-failure-diagnostics.ts'
import { BURST_ISOLATION, CLAUDE_SECRET, JOBSCHED, type BurstIsolation } from './settings.ts'
import { mergeVerdict, type CandidateIdentity, type Evidence, type Verdict } from './verdict.ts'

const USAGE = 'bun scripts/sched-lanes/sched-lanes.ts COMMIT --output DIR [--parts bursts,heavy,codex] [--scripts N,...] [--claude-versions V1,V2 (--heavy-scripts FILE,... [--ai-criteria N,...] | --ai-criteria N,...)] [--ad-candidate-dist ABSOLUTE_DIR] [--dry-run] [--resume]\nbun scripts/sched-lanes/sched-lanes.ts merge DIR [--collab1-dir ABSOLUTE_DIR] [--collab1-commit FULL_SHA (proof only)]'
export interface Options { commit: string; output: string; parts: Plan['parts']; dryRun: boolean; resume: boolean; adCandidateDist?: string; selection?: ScriptSelection }
export interface MergeOptions { collab1Commit?: string; collab1Dir?: string }
export interface KitProvenance { runKitHash: string; mergingKitHash: string; label?: 'merged by a later kit' }
interface DriverDeps { scheduler?: Scheduler; collect?: typeof collect; burstIsolation?: BurstIsolation }
export function parseArgs(argv: string[]): Options {
  const commit = fullCommit(argv[0] ?? '')
  let output = '', parts = selectedParts(), dryRun = false, resume = false
  let adCandidateDist: string | undefined
  const selection: ScriptSelection = {}
  const seen = new Set<string>()
  for (let i = 1; i < argv.length; i++) {
    const key = argv[i]!
    if (seen.has(key)) throw new Error('Duplicate option')
    seen.add(key)
    if (key === '--dry-run') dryRun = true
    else if (key === '--resume') resume = true
    else if (key === '--output' && argv[i + 1] && !argv[i + 1]!.startsWith('--')) output = resolve(argv[++i]!)
    else if (key === '--parts' && argv[i + 1]) parts = selectedParts(argv[++i]!)
    else if (['--scripts', '--claude-versions', '--heavy-scripts'].includes(key) && argv[i + 1]) {
      const values = argv[++i]!.split(',')
      if (values.some(value => !value || /[\x00-\x20\x7f]/.test(value)) || new Set(values).size !== values.length) throw new Error('Invalid or duplicate script selection')
      if (key === '--scripts') selection.scripts = values
      else if (key === '--claude-versions') selection.claudeVersions = values
      else selection.heavyScripts = values
    }
    else if (key === '--ai-criteria' && argv[i + 1] && !argv[i + 1]!.startsWith('--')) {
      const values = argv[++i]!.split(','), criteria = values.map(Number)
      if (values.some((value, index) => !/^[1-9][0-9]*$/.test(value) || value !== String(criteria[index])) || criteria.some(criterion => !Number.isSafeInteger(criterion) || !Number.isSafeInteger(100 + criterion))
        || new Set(criteria).size !== criteria.length) throw new Error(AI_SELECTION_REFUSALS.invalid)
      selection.aiCriteria = criteria
    }
    else if (key === '--ad-candidate-dist' && argv[i + 1]) {
      const value = argv[++i]!
      if (!isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) throw new Error('--ad-candidate-dist needs an absolute directory path')
      adCandidateDist = value
    }
    else throw new Error('Invalid option')
  }
  if (!output) throw new Error('--output required')
  if (selection.aiCriteria !== undefined && selection.claudeVersions === undefined) throw new Error(AI_SELECTION_REFUSALS.versions)
  if (selection.aiCriteria === undefined && (selection.claudeVersions === undefined) !== (selection.heavyScripts === undefined)) throw new Error('Heavy scripts and Claude versions must be selected together')
  return { commit, output, parts, dryRun, resume, ...(adCandidateDist === undefined ? {} : { adCandidateDist }), ...(Object.keys(selection).length ? { selection } : {}) }
}
function collabDirectory(output: string, directory: string): string {
  if (!isAbsolute(directory)) throw new Error('collab1 directory must be absolute')
  if (resolve(directory) === resolve(output)) throw new Error('collab1 directory must differ from the scheduler directory')
  if (!existsSync(directory) || !statSync(directory).isDirectory()) throw new Error('collab1 directory missing')
  const canonical = realpathSync(directory)
  if (existsSync(output) && canonical === realpathSync(output)) throw new Error('collab1 directory must differ from the scheduler directory')
  return canonical
}
export function parseMergeArgs(argv: string[]): MergeOptions & { output: string } {
  if (argv[0] !== 'merge' || !argv[1] || argv[1].startsWith('--')) throw new Error('merge requires DIR')
  const options: MergeOptions & { output: string } = { output: resolve(argv[1]) }, seen = new Set<string>()
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i]!, value = argv[i + 1]
    if (seen.has(key) || !value || value.startsWith('--')) throw new Error('invalid merge option')
    seen.add(key)
    if (key === '--collab1-commit') options.collab1Commit = fullCommit(value)
    else if (key === '--collab1-dir') options.collab1Dir = collabDirectory(options.output, value)
    else throw new Error('invalid merge option')
  }
  return options
}

/** No environment dumps, shell, native credential forwarding or raw child errors. */
export async function schedulerCall(args: string[], home: string): Promise<{ code: number; text: string }> {
  const child = Bun.spawn([JOBSCHED, ...args], { env: preparationEnv(home), stdout: 'pipe', stderr: 'ignore' })
  const text = await new Response(child.stdout).text()
  return { code: await child.exited, text }
}
export function realScheduler(home: string): Scheduler {
  return {
    async list() {
      const result = await schedulerCall(['list', '--json', '--limit', '0'], home)
      if (result.code !== 0) throw new Error('Scheduler list unavailable')
      return JSON.parse(result.text) as unknown
    },
    async submit(args) {
      const result = await schedulerCall(args, home)
      if (result.code !== 0) throw new Error(`Scheduler submit refused/failed (exit ${result.code}); intent retained`)
      return result.text.split('\n')[0]!.trim()
    },
    async status(id) {
      const result = await schedulerCall(['status', '--json', id], home)
      if (result.code !== 0) throw new Error('Scheduler status unavailable')
      return JSON.parse(result.text) as Status
    },
    async wait(ids) {
      const result = await schedulerCall(['wait', '--json', '--timeout', '20m', ...ids], home)
      if (result.code !== 0) throw new Error('Scheduler wait unavailable')
      // A timeout simply returns control; runJobs keeps the same recorded IDs.
      const value = JSON.parse(result.text)
      if (typeof value !== 'object' || value === null) throw new Error('Invalid scheduler wait response')
    },
  }
}

/** The same pinned agent-director release check as ad-latest-check.ts and /ci admission.
 * No local base image is involved: the generated remote image checks its pins.
 */
export async function strictLatestAd(tree: string): Promise<void> {
  const lib: typeof import('../lib/ad-latest.ts') = await import(pathToFileURL(join(tree, 'scripts/lib/ad-latest.ts')).href)
  const pins = lib.parseAdPins({ dockerfile: readCheckedFile(join(tree, 'docker/Dockerfile.test.base')).toString(),
    packageJson: readCheckedFile(join(tree, 'package.json')).toString(), lockfile: readCheckedFile(join(tree, 'bun.lock')).toString() })
  if (!pins.ok) throw new Error(`Pinned AD admission: ${lib.formatAdCheckError(pins.error)}`)
  const result = await lib.checkLatestAd(pins.value, { fetchAd: lib.fetchReleasedAd,
    clock: { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) } })
  if (!result.ok) throw new Error(`Pinned AD admission: ${lib.formatAdCheckError(result.error)}`)
}
export async function resolveLatest(tree: string): Promise<string> {
  // Historical proof commits predate an exported resolver. Read their exact
  // endpoint from the matrix; do not import the working tree's moving policy.
  const text = readCheckedFile(join(tree, 'scripts/real-agent-matrix.ts')).toString()
  const urls = [...text.matchAll(/https:\/\/storage\.googleapis\.com\/claude-code-dist-[a-z0-9-]+\/claude-code-releases\/latest/g)]
  if (urls.length !== 1) throw new Error('Runtime-latest endpoint drift')
  const response = await fetch(urls[0]![0], { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error('Runtime-latest lookup failed')
  const version = (await response.text()).trim()
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Runtime-latest is not an exact version')
  return version
}
function modelInputs(modules: Modules, parts: Plan['parts']): Pick<Plan, 'model' | 'aiModel' | 'baseUrl'> {
  // Read only the named non-secret inputs. Secret values belong to jobsched.
  const model = process.env.CI_ANTHROPIC_MODEL ?? '', aiModel = process.env.CI_ANTHROPIC_AI_MODEL ?? model, baseUrl = process.env.CI_ANTHROPIC_BASE_URL ?? ''
  if (parts.includes('heavy')) {
    if (!modules.matrix.safeModel(model) || !modules.matrix.safeModel(aiModel)) throw new Error('CI_ANTHROPIC_MODEL (and optional CI_ANTHROPIC_AI_MODEL) required')
    let url: URL
    try { url = new URL(baseUrl) } catch { throw new Error('CI_ANTHROPIC_BASE_URL required') }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || Buffer.byteLength(baseUrl) > 4096 || /[\r\n]/.test(baseUrl)) throw new Error('Invalid CI_ANTHROPIC_BASE_URL')
  }
  return { model: parts.includes('heavy') ? model : '', aiModel: parts.includes('heavy') ? aiModel : '', baseUrl: parts.includes('heavy') ? baseUrl : '' }
}

/** Stream the whole source even after a marker. Keep the decoding limits
 * per read while joining credential field names only within one line. */
export function hasRedaction(path: string): boolean {
  if (!lstatSync(path).isFile()) throw new Error('Retrieved evidence is not a regular file')
  const fd = openCheckedFile(path)
  try {
    const block = Buffer.alloc(64 * 1024), decoder = new TextDecoder(), inspect = evidenceReader()
    let n: number
    while ((n = readSync(fd, block, 0, block.length, null)) > 0) {
      const text = decoder.decode(block.subarray(0, n), { stream: true })
      // Keep LF for whitespace checks. The pipe survives every decoder and
      // stops both field compaction and prefix carry without acting as a delimiter.
      inspect(text.replaceAll('\n', '\n|'))
    }
    const tail = decoder.decode()
    if (tail) inspect(tail)
    return inspect('')
  } finally { closeSync(fd) }
}
const RESULT_FILES = [['run_log', 'run.log'], ['build_log', 'build.log'], ['result', 'result.json']] as const
const resultStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string')
function resultRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
class ResultMetadataError extends Error {
  constructor(reason: 'Invalid scheduler result metadata' | 'Unexpected scheduler secret declarations') { super(reason) }
}
function resultPropertyCount(value: unknown): number {
  if (typeof value !== 'object' || value === null) return 0
  return Object.entries(value).reduce((count, [, entry]) => count + resultPropertyCount(entry), Array.isArray(value) ? 0 : Object.keys(value).length)
}
interface InspectedResult {
  redacted: boolean
  value: { oom_killed: boolean; oom_notes: string[]; run_log?: { truncated: boolean } } | null
}
/** Only the validated top-level declaration array is metadata. Scan the
 * original spelling of every other byte, so escaped or shadowed fields
 * cannot disappear through JSON.parse/stringify before inspection. */
function inspectResult(path: string, state: RunState, key: string, id: string): InspectedResult {
  const bytes = readCheckedFile(path)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new ResultMetadataError('Invalid scheduler result metadata') }
  let value: unknown
  try { value = JSON.parse(text) }
  catch {
    // Preserve checked logs on disk for a later malformed-result refusal,
    // while never returning that partial evidence as a usable run log.
    return { redacted: hasRedaction(path), value: null }
  }
  // Validate only identity, the declaration and fields used by the retained
  // projection. Unrelated scheduler metadata can evolve; its original text
  // still has to pass the same scanner as every other non-declaration byte.
  if (!resultRecord(value) || typeof value.oom_killed !== 'boolean' || !resultStrings(value.oom_notes)
    || ('secret_names' in value && !resultStrings(value.secret_names))
    || ('run_log' in value && (!resultRecord(value.run_log) || typeof value.run_log.truncated !== 'boolean'))
    || ('job_id' in value && value.job_id !== id)) throw new ResultMetadataError('Invalid scheduler result metadata')
  const job = selectedJobs(state.plan).find(job => job.key === key)
  if (!job || (job.part === 'heavy' && state.claudeSecret !== CLAUDE_SECRET)) throw new ResultMetadataError('Invalid scheduler result metadata')
  const expected = job.part === 'heavy' ? [CLAUDE_SECRET.split(':')[1]!] : []
  const names = value.secret_names ?? []
  if (!Array.isArray(names) || names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
    throw new ResultMetadataError('Unexpected scheduler secret declarations')
  }
  let depth = 0, fields = 0, lastString = '', declaration = false, start = -1, end = -1
  // JSON.parse has already checked syntax. Whole string tokens keep escaped
  // quotes and punctuation in values out of structural/key counting.
  for (const match of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}[\]:,]/g)) {
    const token = match[0]
    if (token.startsWith('"')) lastString = JSON.parse(token)
    else if (token === ':') { fields++; declaration = depth === 1 && lastString === 'secret_names' }
    else if (token === '{' || token === '[') {
      if (declaration && token === '[') start = match.index
      declaration = false
      depth++
    } else if (token === '}' || token === ']') {
      depth--
      if (depth === 1 && start >= 0 && end < 0) end = match.index + token.length
    }
  }
  // A duplicate key would hide its earlier value in the parsed object.
  if (fields !== resultPropertyCount(value)) throw new ResultMetadataError('Invalid scheduler result metadata')
  if (start >= 0) text = text.slice(0, start) + '[]' + text.slice(end)
  const inspect = evidenceReader()
  for (let offset = 0; offset < text.length; offset += 64 * 1024) inspect(text.slice(offset, offset + 64 * 1024))
  return { redacted: inspect(''), value: value as unknown as InspectedResult['value'] }
}
interface ResultPaths {
  results_dir?: unknown; paths?: Record<string, unknown>; present?: Record<string, unknown>; out_dir?: unknown
}
/** preparationEnv supplies HOME and no scheduler data-dir override. Derive
 * the job directory independently of the command's response. Finish the
 * entire source inventory before creating even the first retained file. */
function resultSources(home: string, id: string, doc: ResultPaths, item: Evidence, output: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(id) || !/^[A-Za-z0-9_-]+$/.test(item.key)) throw new Error('Invalid job identity')
  const root = resolve(home, '.job-scheduler/jobs', id), out = join(root, 'out')
  if ((doc.results_dir !== undefined && doc.results_dir !== root) || (doc.out_dir != null && doc.out_dir !== out)) {
    throw new Error('Invalid result directory')
  }
  const files = RESULT_FILES.flatMap(([field, name]) => {
    const path = join(root, name)
    if (doc.paths?.[field] !== undefined && doc.paths[field] !== path) throw new Error('Invalid result path')
    if (doc.present?.[field] === true && doc.paths?.[field] === path) return [{ field, name, path }]
    item.collectionProblems.push(`Missing ${name}`)
    return []
  })
  requireSeparateInputs(process.env, root, out, output)
  requireOwnedDirectory(root)
  requireInputFiles(process.env, files.map(file => file.path))
  if (doc.out_dir === out) requireOwnedDirectory(out)
  return { files, entries: doc.out_dir === out ? inventory(out) : null }
}
function checkEvidenceTree(entries: ReturnType<typeof inventory>): boolean {
  let redacted = false
  for (const { rel, stat } of entries) {
    if (rel.split('/').some(name => LOGIN_ENTRIES.includes(name)) || stat.uid !== process.getuid!()) throw new Error('Unsafe scheduler evidence')
    if (containsCredential(rel)) throw new Error('Unsafe scheduler evidence')
    if (rel.includes('[REDACTED:')) redacted = true
  }
  for (const { path, stat } of entries) if (stat.isFile()) redacted = hasRedaction(path) || redacted
  return redacted
}
function collectTree(entries: ReturnType<typeof inventory>, target: string) {
  mkdirSync(target, { mode: 0o700 })
  for (const { path, rel, stat } of entries) {
    const dst = join(target, rel)
    if (stat.isDirectory()) mkdirSync(dst, { mode: 0o700 })
    else copyCheckedFile(path, dst)
  }
}
export async function collect(output: string, state: RunState, scheduler: Scheduler, home: string, call = schedulerCall): Promise<Evidence[]> {
  const evidence: Evidence[] = []
  for (const [key, record] of Object.entries(state.jobs)) {
    if (!record.id) continue
    const item: Evidence = { key, id: record.id, status: null, runLog: null, oomKilled: null, oomNotes: [], redacted: false, collectionProblems: [] }
    evidence.push(item)
    try {
      const status = await scheduler.status(record.id)
      const result = await call(['results', '--json', record.id], home)
      if (result.code !== 0) throw new Error('Results unavailable')
      const doc = JSON.parse(result.text)
      if (doc.id !== record.id || status.id !== record.id) throw new Error('Result identity differs')
      const { files, entries } = resultSources(home, record.id, doc, item, output)
      if (entries) item.redacted = checkEvidenceTree(entries)
      let inspected: InspectedResult | undefined
      for (const { field, path } of files) {
        if (field === 'result') {
          inspected = inspectResult(path, state, key, record.id)
          item.redacted = inspected.redacted || item.redacted
        } else item.redacted = hasRedaction(path) || item.redacted
      }
      item.status = evidenceStatus(output, state, key, status)
      const dest = join(output, 'jobs', key)
      requireOwnedDirectory(output)
      requireOwnedDirectory(join(output, 'jobs'), true)
      requireOwnedDirectory(dest, true)
      checkEvidenceTree(inventory(dest))
      saveJson(join(dest, 'status.json'), item.status)
      for (const { field, name, path } of files) {
        // Refresh a previous collection without following its destination.
        const retained = join(dest, name), pending = retained + '.tmp'
        if (field === 'result') {
          const r = inspected?.value
          if (!r) throw new ResultMetadataError('Invalid scheduler result metadata')
          item.oomKilled = typeof r.oom_killed === 'boolean' ? r.oom_killed : null
          item.oomNotes = r.oom_notes?.length ? ['OOM'] : []
          const truncated = !!r.run_log?.truncated
          if (truncated) item.collectionProblems.push('Truncated run.log')
          saveJson(retained, { oom_killed: item.oomKilled, oom_notes: item.oomNotes, run_log: { truncated } })
          continue
        }
        rmSync(pending, { force: true })
        copyCheckedFile(path, pending)
        renameSync(pending, retained)
        if (field === 'run_log') item.runLog = readCheckedFile(retained).toString()
      }
      if (entries) {
        // A partial re-collection must not borrow files from an older copy.
        rmSync(join(dest, 'out'), { recursive: true, force: true })
        collectTree(entries, join(dest, 'out'))
      }
      else item.collectionProblems.push('Missing /out evidence')
      const stats = doc.artifacts
      if (!stats || stats.truncated || stats.incomplete_reason || stats.skipped_unsafe_count > 0) item.collectionProblems.push('Incomplete /out collection')
    } catch (error) {
      item.runLog = null
      item.collectionProblems.push(error instanceof ResultMetadataError ? error.message
        : error instanceof Error && error.message === 'Unsafe scheduler evidence' ? 'Unsafe scheduler evidence' : 'Evidence collection failed')
    }
  }
  return evidence
}
function kitReport(kit?: KitProvenance): string[] {
  return kit ? [`Kit: ${kit.runKitHash}${kit.label ? `; ${kit.label}: ${kit.mergingKitHash}` : ''}`, ''] : []
}
// Script selection will use this same non-gate result path when implemented.
function selectiveRun(plan?: Plan): boolean { return plan?.candidate !== undefined || plan?.selection !== undefined }
function resultLine(commit: string, outcome: string, selective: boolean, identity?: CandidateIdentity | null, candidateMode = selective): string {
  const candidate = identity ? `AD candidate ${identity.runtime} ${identity.commit}; client ${identity.client}` : 'AD candidate identity pending build'
  return `SCHED-LANES ${selective ? 'SELECTIVE ' : ''}${outcome} ${commit}${candidateMode ? ` (${candidate})` : ''}`
}
function resultExit(passed: boolean, selective: boolean): number { return passed ? (selective ? 3 : 0) : 1 }
export async function writeVerdict(output: string, _tree: string, plan: Plan, verdict: Verdict, evidence: Evidence[], packageSha256: string, collab: CollabEvidence, kit?: KitProvenance): Promise<void> {
  const failurePath = join(output, 'real-agent-failures.jsonl')
  // Merging a resumed run replaces its derived evidence, never appends twice.
  saveText(failurePath, '')
  for (const job of (plan.selection ? selectedJobs(plan) : plan.jobs).filter(j => j.matrix || j.codex)) {
    saveJson(join(output, `${job.key}.json`), { selection: job.executor, commit: job.executor === 'scheduler' ? plan.commit : collab.manifest?.commit, packageSha256: job.executor === 'scheduler' ? packageSha256 : undefined, ...job.matrix,
      ...(job.codex ? { codexModel: plan.codexModel, codexNative: collab.native?.heavy, version: collab.native?.heavy.install.version } : {}),
      results: verdict.results[job.key] ?? [] })
    for (const line of evidence.find(e => e.key === job.key)?.runLog?.split('\n') ?? []) {
      // Even a historical archive must use the merging kit's checked sink.
      try { retainFailureLine(output, line, value => value, { job: job.key }) } catch { verdict.outcome = 'FAIL'; verdict.reasons.push('Malformed failure diagnostic') }
    }
  }
  const directory = collab.directory ?? join(output, 'collab1')
  const counts = inventoryCounts(plan)
  const selective = selectiveRun(plan)
  const executedCounts = plan.selection ? inventoryCounts({ ...plan, jobs: selectedJobs(plan) }) : counts
  saveJson(join(output, 'verdict.json'), { ...verdict, inventoryCounts: counts, kit, proofOnly: !!collab.proof,
    ...(selective ? { selective: true } : {}),
    ...(plan.candidate ? { candidate: { ...plan.candidate, identity: verdict.candidate ?? null, collab1: 'not on candidate' } } : {}),
    ...(plan.selection ? { selection: plan.selection, selectedCounts: executedCounts } : {}),
    collab1: { directory, manifest: collab.manifest, proof: collab.proof, native: collab.native, problems: collab.problems },
    evidence: evidence.map(({ key, id, status, oomKilled, oomNotes, redacted, collectionProblems }) => ({
      key, id, oomKilled, oomNotes, redacted, collectionProblems,
      status: status && { state: status.state, terminal: status.terminal, exit_code: status.exit_code },
    })) })
  const heavyLine = `REAL-AGENT-VERDICT ${selective ? 'SELECTIVE ' : ''}${verdict.heavy} (${executedCounts.claude} Claude + ${executedCounts.codex} Codex invocations${plan.candidate ? '; Codex not on candidate' : ''})`
  const last = `${resultLine(plan.commit, verdict.outcome, selective, verdict.candidate, !!plan.candidate)}${verdict.reasons.length ? ` ${verdict.reasons.join('; ')}` : ''}`
  saveText(join(output, 'report.md'), [`# Scheduler lanes: ${plan.commit}`, '', heavyLine, '',
    ...kitReport(kit), `Collab1 directory: ${directory}`, '',
    ...selectedJobs(plan).filter(job => job.part === 'bursts').flatMap(job => [
      `Timing batch ${job.key}: ${job.cpus} CPUs, ${job.expectedSeconds} expected seconds, ${job.timeoutMinutes} minute timeout; scheduler exclusivity required.`,
      `Scripts in execution order: ${job.scripts.join(', ')}`, '',
    ]),
    ...(plan.candidate ? ['Candidate run: non-gate evidence. Collab1 Codex: not on candidate.', ''] : []),
    ...(plan.selection ? [`Selection (non-gate): ${JSON.stringify(plan.selection)}`, '', ...Object.entries(verdict.jobs ?? {}).map(([key, result]) => `- ${key}: ${result}`), ''] : []),
    ...(collab.proof ? [`Proof only: collab1 ran ${collab.proof.collab1Commit}; executed test trees/inputs are byte-identical to scheduler commit ${plan.commit}. This is not a release gate.`, ''] : []),
    ...Object.entries(verdict.parts).map(([p, result]) => `- ${p}: ${result}`), '', ...verdict.reasons.map(r => `- ${r}`), '', last, ''].join('\n'))
  process.stdout.write(`${heavyLine}\n${last}\n`)
}

export async function admitAndRun(output: string, tree: string, state: RunState, scheduler: Scheduler, save: () => void, check = strictLatestAd): Promise<void> {
  if (!state.latestChecked) { await check(tree); state.latestChecked = true; save() }
  await runJobs(output, state, scheduler, save)
}
function reportIncomplete(output: string, commit: string, reason: string, selective = false, candidateMode = selective): number {
  // A prior premature merge is derived output, never the resumable state.
  for (const name of ['verdict.json', 'report.md']) rmSync(join(output, name), { force: true })
  process.stdout.write(`${resultLine(commit, 'INCOMPLETE', selective, null, candidateMode)} ${reason}; resume with --resume\n`)
  return 2
}
interface PreparationFailure {
  output: string; commit: string; reason: string; selective: boolean; candidateMode: boolean
  collabOutput?: string; collab1Commit?: string; kit?: KitProvenance
  candidate?: Plan['candidate']; selection?: ScriptSelection
}
function preparationFailureLine(failure: PreparationFailure): string {
  return `${resultLine(failure.commit, 'FAIL', failure.selective, null, failure.candidateMode)} ${failure.reason}`
}
/** Callers supply a canonical reason and only an already validated selection. */
async function writePreparationFailure(failure: PreparationFailure): Promise<void> {
  const { output, commit, reason, selective, candidateMode, collab1Commit, kit, candidate, selection } = failure
  const directory = join(failure.collabOutput ?? output, 'collab1')
  saveJson(join(output, 'verdict.json'), { outcome: 'FAIL', commit, reasons: [reason], kit, collab1: { directory }, proofOnly: !!collab1Commit, requestedCollab1Commit: collab1Commit,
    ...(selective ? { selective: true } : {}),
    ...(candidateMode ? { candidate: { ...candidate, identity: null, collab1: 'not on candidate' } } : {}),
    ...(selection ? { selection } : {}) })
  saveText(join(output, 'report.md'), [...kitReport(kit), `Collab1 directory: ${directory}`, '', ...(candidateMode ? ['Non-gate candidate run; Collab1 Codex: not on candidate.', ''] : []), preparationFailureLine(failure), ''].join('\n'))
}
/** Preflight can fail before execute owns a lock. Never replace another run. */
async function writeOuterPreparationFailure(failure: PreparationFailure): Promise<void> {
  try {
    mkdirSync(failure.output, { recursive: true, mode: 0o700 })
    requireOwnedDirectory(failure.output)
    const opened = openLockFile(join(failure.output, '.lock'))
    if (!opened.ok) return
    try {
      if (opened.value.tryLock().kind !== 'taken') return
      const records = ['jobs.json', 'plan.json', 'commands.json', 'verdict.json', 'report.md', 'collab1-state.json', 'collab1']
      // Directory entries protect dangling links too, without reading saved state.
      if (readdirSync(failure.output).some(name => records.includes(name))) return
      await writePreparationFailure(failure)
    } finally { opened.value.release() }
  } catch { /* Preserve the original safe failure if reports cannot be saved. */ }
}
export async function execute(options: Options, mergeOnly = false, merge: MergeOptions = {}, deps: DriverDeps = {}): Promise<number> {
  const { output, commit } = options, repo = resolve(import.meta.dir, '../..')
  const burstIsolation = deps.burstIsolation ?? BURST_ISOLATION
  const { collab1Commit, collab1Dir } = merge
  if (mergeOnly && (!options.resume || options.dryRun)) throw new Error('Merge requires an existing run')
  if (!mergeOnly && (collab1Commit || collab1Dir)) throw new Error('Collab1 overrides require explicit merge')
  const collabOutput = collab1Dir === undefined ? output : collabDirectory(output, collab1Dir)
  if (!mergeOnly) {
    const { HOME, CODEX_HOME } = process.env
    const inputs = checkBuildInputs({ HOME, CODEX_HOME }, repo, output, join(output, 'tree'), options.adCandidateDist)
    if (!inputs.ok) throw new Error(inputs.reason)
  }
  if (!options.resume && existsSync(output) && readdirSync(output).length) throw new Error('Output is not empty; use --resume with identical options')
  mkdirSync(output, { recursive: true, mode: 0o700 })
  requireOwnedDirectory(output)
  const lock = openLockFile(join(output, '.lock'))
  if (!lock.ok) throw new Error('Cannot open run lock')
  if (lock.value.tryLock().kind !== 'taken') { lock.value.release(); throw new Error('Another driver holds this run') }
  let state: RunState | undefined, modules: Modules | undefined, kit: KitProvenance | undefined
  let validatedSelection: ScriptSelection | undefined
  const tree = join(output, 'tree'), statePath = join(output, 'jobs.json')
  const save = () => saveJson(statePath, state)
  // jobsched needs its real data directory, never the packaging scratch HOME.
  // Passing HOME here selects scheduler records only; native credentials are
  // neither read nor forwarded. ANTHROPIC_* are absent from preparationEnv.
  const schedulerHome = process.env.HOME!
  const scheduler = deps.scheduler ?? realScheduler(schedulerHome)
  try {
    if (options.resume) {
      state = JSON.parse(readCheckedFile(statePath).toString()) as RunState
      // A new batch cannot reuse old job IDs, canaries or retained evidence.
      // Refuse before any status/collection call or replacement report write.
      const batches = state.plan.jobs.filter(job => job.part === 'bursts')
      if (batches.length !== 1 || batches[0]!.key !== 'bursts') {
        process.stdout.write(`${resultLine(commit, 'FAIL', selectiveRun(state.plan), null, !!state.plan.candidate)} Recorded plan differs from the commit; finish old runs with their original kit\n`)
        return 2
      }
      if (!mergeOnly && !selectionMatches(state.plan, options.selection)) {
        process.stdout.write(`${resultLine(commit, 'FAIL', selectiveRun(state.plan) || options.selection !== undefined, null, !!state.plan.candidate)} Resume script selection differs\n`)
        return 2
      }
      if (state.version !== 1 || state.plan.commit !== commit || JSON.stringify(state.plan.parts) !== JSON.stringify(options.parts)) throw new Error('Resume options differ')
      if (!mergeOnly && recordedIsolation(state) !== burstIsolation) throw new Error('Burst isolation changed since this run; review before resume')
      if (!mergeOnly) assertTimingSubmission(state)
      const mergingKitHash = treeDigest(import.meta.dir)
      if (!mergeOnly && mergingKitHash !== state.kitHash) throw new Error('Kit changed since this run; review before resume')
      // Explicit merge is read-only with respect to submissions and jobs.json.
      // Admit a later kit only after every recorded job/intent is confirmed ended.
      if (mergeOnly && await hasUnfinishedJobs(state, scheduler)) return reportIncomplete(output, commit, 'recorded jobs are unfinished or unconfirmed', selectiveRun(state.plan), !!state.plan.candidate)
      if (!/^[a-f0-9]{64}$/.test(state.kitHash)) throw new Error('Invalid recorded kit hash')
      kit = { runKitHash: state.kitHash, mergingKitHash, ...(mergingKitHash !== state.kitHash ? { label: 'merged by a later kit' as const } : {}) }
      verifyContexts(output, state.contexts)
      if (treeDigest(tree) !== state.treeHash) throw new Error('Recorded tree/context changed')
      if (!mergeOnly) {
        if (options.adCandidateDist !== state.plan.candidate?.sourceDir) throw new Error('Resume AD candidate options differ')
        if (state.plan.candidate && JSON.stringify(snapshotCandidate(tree, options.adCandidateDist!, state.plan.candidate.buildNonce)) !== JSON.stringify(state.plan.candidate)) throw new Error('AD candidate dist changed since this run')
      }
      verifyCandidateContexts(tree, output, state.plan.candidate)
      modules = await commitModules(tree)
      const rebuilt = makePlan(tree, modules, state.plan)
      if (JSON.stringify(rebuilt) !== JSON.stringify(state.plan)) throw new Error('Recorded plan differs from the commit')
      validatedSelection = rebuilt.selection
    } else {
      archiveCommit(repo, commit, output)
      const inputs = schedulerInputs(tree, output, options.adCandidateDist)
      const { kitHash, treeHash } = inputs.hashes()
      modules = await commitModules(tree)
      const candidate = options.adCandidateDist === undefined ? undefined : snapshotCandidate(tree, options.adCandidateDist)
      const models = options.selection ? { model: '', aiModel: '', baseUrl: '' } : modelInputs(modules, options.parts)
      const plan = makePlan(tree, modules, { commit, latest: await resolveLatest(tree), parts: options.parts, ...models, ...(candidate ? { candidate } : {}), ...(options.selection ? { selection: options.selection } : {}) })
      validatedSelection = plan.selection
      if (options.selection) Object.assign(plan, modelInputs(modules, selectedJobs(plan).map(job => job.part)))
      state = newState(plan, treeHash, inputs.prepare(plan), burstIsolation)
      state.kitHash = kitHash
      state.packageSha256 = createHash('sha256').update(readCheckedFile(join(output, 'lane/package.tgz'))).digest('hex')
      save()
      kit = { runKitHash: state.kitHash, mergingKitHash: state.kitHash }
      saveJson(join(output, 'plan.json'), { ...plan, inventoryCounts: inventoryCounts(plan) })
    }
    if (!mergeOnly) assertTimingSubmission(state)
    if (options.dryRun) {
      // Record commands privately: stdout prints no caller environment values.
      saveJson(join(output, 'commands.json'), selectedJobs(state.plan).map(j => submitArgs(output, state!, j, j.part === 'bursts' && !unpinnedBursts(recordedIsolation(state!)) && state!.mutex === null ? state!.hosts[0]! : null)))
      const selective = selectiveRun(state.plan)
      process.stdout.write(selective ? `${resultLine(commit, 'DRY-RUN', true, null, !!state.plan.candidate)}: contexts and plan ready; no jobs submitted\n` : `SCHED-LANES DRY-RUN ${commit}: contexts and plan ready; no jobs submitted\n`)
      return resultExit(true, selective)
    }
    let failure: string | undefined
    try { if (!mergeOnly) await admitAndRun(output, tree, state, scheduler, save) } catch (error) {
      if (error instanceof SchedulerListError) return reportIncomplete(output, commit, EXCLUSIVE_LIST_UNAVAILABLE, selectiveRun(state.plan), !!state.plan.candidate)
      failure = 'scheduler driver failed'
    }
    if (!mergeOnly && await hasUnfinishedJobs(state, scheduler)) return reportIncomplete(output, commit, failure ?? 'recorded jobs are unfinished or unconfirmed', selectiveRun(state.plan), !!state.plan.candidate)
    const proof = collab1Commit ? proveCollabCommit(repo, commit, collab1Commit, join(output, 'prepare-home')) : undefined
    const evidence = await (deps.collect ?? collect)(output, state, scheduler, schedulerHome)
    const collab: CollabEvidence = state.plan.selection
      ? { results: [], problems: existsSync(join(collabOutput, 'collab1')) || collab1Dir || collab1Commit ? ['evidence for unselected collab1 part'] : [] }
      : await readCollabEvidence(collabOutput, state.plan, modules, tree, proof)
    const verdict = mergeVerdict(output, state.plan, evidence, modules, collab, state)
    if (failure) { verdict.outcome = 'FAIL'; verdict.reasons.unshift(failure) }
    await writeVerdict(output, tree, state.plan, verdict, evidence, state.packageSha256, collab, kit)
    return failure ? 2 : resultExit(verdict.outcome === 'PASS', selectiveRun(state.plan))
  } catch (error) {
    const reason = planningRefusalReason(error) ?? 'preparation/resume failed'
    const selective = selectiveRun(state?.plan) || options.adCandidateDist !== undefined || options.selection !== undefined
    const candidateMode = state?.plan.candidate !== undefined || options.adCandidateDist !== undefined
    if ((options.resume && !state) || (state && await hasUnfinishedJobs(state, scheduler))) return reportIncomplete(output, commit, reason, selective, candidateMode)
    const failure: PreparationFailure = { output, commit, reason, selective, candidateMode, collabOutput, collab1Commit, kit, candidate: state?.plan.candidate, selection: validatedSelection }
    process.stdout.write(preparationFailureLine(failure) + '\n')
    try { await writePreparationFailure(failure) } catch { /* Report writes cannot replace the primary safe reason. */ }
    return 2
  } finally { lock.value.release() }
}
export async function runSchedLanes(argv: string[], deps: DriverDeps = {}): Promise<number> {
  if (argv.length === 1 && argv[0] === '--help') { process.stdout.write(`${USAGE}\n`); return 0 }
  if (argv[0] === 'merge') {
    let selective = false
    try {
      const { output, ...merge } = parseMergeArgs(argv), state: RunState = JSON.parse(readCheckedFile(join(output, 'jobs.json')).toString())
      selective = selectiveRun(state.plan)
      return await execute({ output, commit: fullCommit(state.plan.commit), parts: state.plan.parts, resume: true, dryRun: false }, true, merge, deps)
    } catch (error) { process.stdout.write(`SCHED-LANES ${selective ? 'SELECTIVE ' : ''}FAIL ${planningRefusalReason(error) ?? 'invalid merge directory'}\n`); return 2 }
  }
  let options: Options
  try { options = parseArgs(argv) } catch (error) { process.stderr.write(`${(error as Error).message}\n${USAGE}\n`); return 64 }
  try { return await execute(options, false, {}, deps) }
  catch (error) {
    const selective = options.adCandidateDist !== undefined || options.selection !== undefined
    const failure: PreparationFailure = { output: options.output, commit: options.commit, reason: planningRefusalReason(error) ?? 'preparation/resume failed', selective, candidateMode: options.adCandidateDist !== undefined }
    process.stderr.write(`sched-lanes: ${failure.reason}\n`)
    process.stdout.write(preparationFailureLine(failure) + '\n')
    await writeOuterPreparationFailure(failure)
    return 2
  }
}
if (import.meta.main) process.exit(await runSchedLanes(process.argv.slice(2)))
