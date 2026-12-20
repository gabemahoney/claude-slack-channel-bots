import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type * as Ci from '../ci-run.ts'
import type * as Matrix from '../real-agent-matrix.ts'
import type * as Codex from '../codex-login.ts'
import { CODEX_MODEL, CODEX_GATE_SCRIPTS, PARTS, type Part } from './settings.ts'

export interface Modules { ci: typeof Ci; matrix: typeof Matrix; codex: typeof Codex }
export async function commitModules(tree: string): Promise<Modules> {
  const load = (name: string) => import(pathToFileURL(join(tree, 'scripts', name)).href)
  const [ci, matrix, codex] = await Promise.all([load('ci-run.ts'), load('real-agent-matrix.ts'), load('codex-login.ts')])
  return { ci, matrix, codex }
}
/** This kit must refuse historical runners before they can admit a login.
 * Archived contexts still use their own sources, including on candidate builds. */
export function requireCollabCodex({ ci, matrix, codex }: Modules): void {
  if (codex.CODEX_VERSION !== '0.179.0' || ci.CODEX_RELEASE?.version !== codex.CODEX_VERSION ||
      typeof ci.parseCodexProbe !== 'function' || typeof ci.hasCodexGateEvidence !== 'function' ||
      typeof matrix.assertCodexJobLog !== 'function') throw new Error('collab1 requires verified Codex 0.179.0')
}
export interface Job {
  key: string; part: Part; executor: 'scheduler' | 'collab1'; scripts: string[]; expectedSeconds: number
  memory: number; cpus: number; cgroups: 'readonly' | 'writable'; network: 'on' | 'off'
  timeoutMinutes: number; deadlineSeconds: number
  matrix?: Matrix.MatrixJob; codex?: Matrix.LocalAgentExtension
}
export interface Candidate {
  sourceDir: string; files: Record<string, string>; overlaySha256: string; clientFixtureSha256: string; buildNonce: string
}
export interface ScriptSelection { scripts?: string[]; claudeVersions?: string[]; heavyScripts?: string[]; aiCriteria?: number[] }
export interface Plan {
  commit: string; latest: string; parts: Part[]; model: string; aiModel: string; baseUrl: string
  codexModel: string; pids: number; canaryBytes: number; jobs: Job[]
  integrationScripts: string[] // Commit inventory, excluding the repeated test-1 prerequisite.
  otherLanes: { lane1: string[]; lane2a: string[]; exclusive: string[]; local: string[] }
  candidate?: Candidate
  selection?: ScriptSelection
  selectedBurstJob?: Job
  selectedHeavyJobs?: Job[]
}
export function fullCommit(value: string): string {
  if (!/^[a-fA-F0-9]{40}$/.test(value)) throw new Error('COMMIT must be a full 40-hex SHA')
  return value.toLowerCase()
}
export function selectedParts(text = 'bursts,heavy,codex'): Part[] {
  const names = text.split(',')
  if (!names.length || names.some(p => !PARTS.includes(p as Part)) || new Set(names).size !== names.length) throw new Error('Invalid or duplicate --parts')
  return PARTS.filter(p => names.includes(p))
}
export function jobTimeout(expected: number, ci: Pick<typeof Ci, 'shardLimitMs'>): { timeoutMinutes: number; deadlineSeconds: number } {
  if (!Number.isFinite(expected) || expected <= 0) throw new Error('Missing positive duration estimate')
  const deadlineSeconds = Math.ceil(ci.shardLimitMs(expected, null) / 1000)
  if (!Number.isSafeInteger(deadlineSeconds) || deadlineSeconds <= 0) throw new Error('Invalid committed shard limit')
  const timeoutMinutes = Math.ceil((deadlineSeconds + 600) / 60)
  if (timeoutMinutes > 720) throw new Error('Timeout exceeds scheduler limit')
  return { timeoutMinutes, deadlineSeconds }
}
const LANE2B = [31, 41, 44, 45, 48, ...Array.from({ length: 14 }, (_, i) => 51 + i), 78]
// Independent reviewed timing inventory; collab1 stages this kit without
// the host's ci-run module. The archive's classifiers are checked below.
const TIMING_NUMBERS = LANE2B.filter(number => number !== 41 && number !== 78)
const TIMING_BATCH_CPUS = 5
function scriptNumber(script: string): number { return Number(/^test-([1-9][0-9]*)-/.exec(script)?.[1]) }
const BATCH_SHAPE_REFUSAL = 'Lane job must run test-1 then one or more scripts'
export const TIMING_POLICY_REFUSAL = 'Timing batch requires exclusive burst isolation'
export function isTimingJob(job: Job): boolean {
  return job.part === 'bursts' || job.scripts.some(script => TIMING_NUMBERS.includes(scriptNumber(script)))
}
/** The only timing-job shape accepted at the submission boundary, including subsets. */
export function assertTimingBatch(job: Job): void {
  const scripts = job.scripts
  if (job.part !== 'bursts' || job.executor !== 'scheduler' || job.matrix || job.codex
    || scripts.length < 2 || !/^test-1-/.test(scripts[0]!) || new Set(scripts).size !== scripts.length
    || scripts.slice(1).some((script, index) => !TIMING_NUMBERS.includes(scriptNumber(script)) || (scriptNumber(script) === 31 && index !== scripts.length - 2))
    || job.cpus !== TIMING_BATCH_CPUS || job.cgroups !== 'writable' || job.network !== 'off') throw new Error(BATCH_SHAPE_REFUSAL)
  const numbers = scripts.slice(1).map(scriptNumber).filter(number => number !== 31)
  if (numbers.some((number, index) => index > 0 && number <= numbers[index - 1]!)) throw new Error(BATCH_SHAPE_REFUSAL)
}
const LOCAL_TEST_NUMBER = 75
// Reviewed coverage floor, independent of the commit's growing inventory.
const REVIEWED_GATE_SLUGS = ['order', 'keys', 'compact', 'restarts', 'crash', 'mcp', 'cron', 'fidelity', 'downgrade']
const HEAVY_COMMON = [
  ...['32-order', '33-keys', '34-compact', '35-restarts', '36-crash', '37-mcp', '38-cron', '39-fidelity', '40-downgrade']
    .map(s => `integration/test-${s.split('-')[0]}-fmk-real-${s.slice(3)}.sh:1:default`),
  ...['101-busy', '102-replies', '104-idle-compact'].map(s => `real-agent/test-${s.slice(0, 3)}-fmk-real-${s.slice(4)}.sh:1:default`),
]
const HEAVY_AI = [11, 12, 15, 20, 23, 91, 106].flatMap(ac => [1, 2, 3].map(t => `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh:${t}:opus`))
const HEAVY_CODEX = [11, 12, 15, 20, 106].flatMap(ac => [1, 2, 3].map(t => `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh:${t}:default`))
// Independent qualification guard: archived planners may not add Test 107 on 2.1.280.
function qualifiedHeavyScript(version: string, script: string): boolean {
  return version !== '2.1.280' || script !== 'real-agent/test-107-fmk-real-legacy-input.sh'
}
function qualifiedMatrices(matrices: Matrix.MatrixJob[]): Matrix.MatrixJob[] {
  return matrices.map(matrix => ({ ...matrix,
    invocations: matrix.invocations.filter(item => qualifiedHeavyScript(matrix.version, item.script)),
  })).filter(matrix => matrix.invocations.length > 0)
}
const LATENCY = 'test-103-fmk-real-latency100.sh'
const HEAVY_KEEP_GOING_REFUSAL = 'Commit lacks heavy keep-going support'
export const AI_SELECTION_REFUSALS = {
  invalid: 'Invalid or duplicate AI criteria selection',
  versions: 'AI criteria require Claude versions',
  unknown: 'Unknown AI criterion selection',
  planner: 'Commit lacks compatible AI-criteria selection',
} as const
export const COLLAB_RECOVERY_REFUSALS = {
  unlaunched: 'collab1 never launched; use a new empty sibling output directory, then merge --collab1-dir',
  orphanUpload: 'collab1-upload exists without collab1-state.json; use a new empty sibling output directory',
  noRun: 'collab1 has no recorded run to resume; use a new empty sibling output directory',
  neverStarted: 'collab1 runner never started; check launch.log in its run directory on collab1 if present, then use a new empty sibling output directory',
} as const
const HEAVY_REFUSALS = {
  constants: 'Heavy inventory constants drift',
  floor: 'Heavy reviewed inventory floor missing',
  disk: 'Heavy inventory disk closure drift: missing, unlisted or unsafe script',
  shape: 'Heavy coverage drift: expected three Claude containers and one Codex container',
  inventory: 'Heavy per-container invocation inventory drift',
  versions: 'Heavy native-version/container drift',
} as const
const PLANNING_REFUSALS = [
  ...Object.values(HEAVY_REFUSALS),
  ...Object.values(AI_SELECTION_REFUSALS),
  HEAVY_KEEP_GOING_REFUSAL,
  'COMMIT must be a full 40-hex SHA', 'Missing positive duration estimate', 'Invalid committed shard limit', 'Timeout exceeds scheduler limit',
  'Lane 2b coverage drift: expected exactly 20 scripts (31,41,44,45,48,51–64,78)', 'Lane 2b executor partition drift',
  'Lane overlap', 'Integration lane coverage drift', 'Local lane coverage drift', BATCH_SHAPE_REFUSAL, 'Duplicate or missing planned job', TIMING_POLICY_REFUSAL,
  'Heavy executor partition drift', 'Duplicate heavy invocation', 'No test-1', 'Burst/Codex overlap', 'Lane prerequisites changed',
  // Selectors and driver arguments.
  'Invalid or duplicate --parts', 'Invalid or duplicate script selection', 'Invalid script selection',
  'Heavy scripts and Claude versions must be selected together', 'Unknown or duplicate burst selection',
  'Unknown heavy script or Claude version selection', 'Empty script selection', 'Selected job inventory drift',
  'Unexpected selected-heavy job records', 'Duplicate selected job key', 'Commit lacks compatible heavy-script selection',
  'Duplicate option', '--ad-candidate-dist needs an absolute directory path', 'Invalid option', '--output required',
  'collab1 directory must be absolute', 'collab1 directory must differ from the scheduler directory', 'collab1 directory missing',
  'merge requires DIR', 'invalid merge option',
  // Runtime-latest, model inputs and output/resume preflight.
  'Runtime-latest endpoint drift', 'Runtime-latest lookup failed', 'Runtime-latest is not an exact version',
  'CI_ANTHROPIC_MODEL (and optional CI_ANTHROPIC_AI_MODEL) required', 'CI_ANTHROPIC_BASE_URL required', 'Invalid CI_ANTHROPIC_BASE_URL',
  'Merge requires an existing run', 'Collab1 overrides require explicit merge',
  'Output is not empty; use --resume with identical options', 'Cannot open run lock', 'Another driver holds this run',
  'Resume options differ', 'Burst isolation changed since this run; review before resume', 'Kit changed since this run; review before resume',
  'Invalid recorded kit hash', 'Recorded tree/context changed', 'Resume AD candidate options differ',
  'AD candidate dist changed since this run', 'Recorded plan differs from the commit',
  // Candidate/archive/context checks contain no inspected values.
  'AD candidate input missing, unreadable or not a regular file', 'Invalid AD candidate manifest',
  'AD candidate dist needs an absolute directory path', 'AD candidate optional input unreadable',
  'Recorded AD candidate manifest missing', 'Recorded AD candidate inputs changed', 'AD candidate dist changed during preparation',
  'AD candidate helper changed during preparation', 'AD candidate runtime client recipe drift', 'Invalid AD candidate build key',
  'COMMIT does not identify the requested commit', 'AD_PREV_VERSION needs a reviewed binary digest pin',
  'Generated Dockerfile still needs host build inputs', 'Context/archive contains a symlink',
  'Context/archive contains a non-regular file', 'npm pack produced no single package',
  // Scheduler helpers used by resume and dry-run preparation.
  'Invalid burst isolation mode', 'Codex jobs belong on collab1, never the scheduler', 'Unsupported non-GiB committed memory cap',
  'Unpinned burst cannot request a host', 'Burst has no assigned host', 'Missing persisted burst canary',
  // Operator and local collab1 checks, never a prefix match on remote text.
  ...Object.values(COLLAB_RECOVERY_REFUSALS),
  'invalid arguments', 'collab1 archived tree changed', 'collab1 resume identity differs',
  'collab1 already started; use --resume, never rerun', 'collab1 returned another commit',
  'collab1 proof requires two commits', 'Invalid collab1 run identity',
  'collab1 SSH/archive failed; check operator host-key, bastion and reachability (no retry)',
  'collab1 SCP kit failed (no retry)', 'collab1 launch unconfirmed; resume only, never relaunch',
  'collab1 unreachable or unfinished; verify operator SSH host key/bastion, then resume',
  'collab1 manifest missing or malformed', 'collab1 manifest identity differs', 'collab1 export hash missing',
  'Existing collab1 evidence differs; never overlay it', 'collab1 SCP evidence failed', 'Incomplete collab1 evidence transfer',
  'Unsafe collab1 evidence entry', 'collab1 proof scheduler commit differs', 'collab1 identity/model differs', 'collab1 times invalid',
  'collab1 evidence missing or changed', 'collab1 lane results malformed', 'collab1 test-1/test-41/test-78 incomplete',
  'collab1 requires verified Codex 0.179.0', 'collab1 gate native identity differs', 'collab1 heavy native identity differs',
  'Invalid Codex installer', 'Codex installer differs from archive',
  'collab1 lane verdict failed', 'collab1 heavy metadata differs', 'collab1 heavy log/results differ', 'collab1 heavy verdict missing or failed',
  // The complete finite COLLAB_PROOF_PATHS inventory, not an arbitrary path suffix.
  'collab1 proof tests differ: tests/integration', 'collab1 proof tests differ: tests/real-agent',
  'collab1 proof tests differ: tests/fixtures', 'collab1 proof tests differ: tests/test-helpers',
  'collab1 proof tests differ: tests/runner.sh', 'collab1 proof tests differ: tests/ci-durations.tsv',
  'collab1 proof tests differ: docker/install-real-codex.sh', 'collab1 proof tests differ: docker/real-agent-codex-job.sh',
]

/** Return our literal, never a commit exception's message or a matching prefix. */
export function planningRefusalReason(error: unknown): string | undefined {
  return error instanceof Error ? PLANNING_REFUSALS.find(reason => reason === error.message) : undefined
}
function uniqueValues<T>(values: readonly T[], valid: (value: T) => boolean): boolean {
  return Array.isArray(values) && values.every(valid) && new Set(values).size === values.length
}
/** Kit composition from constants and archive names: never consult the commit's planner. */
function heavyInventory(matrix: Modules['matrix'], latest: string, integrationNames: readonly string[]): string[][] {
  const { MATRIX_VERSIONS, GATE_SLUGS, HEAVY_SCRIPTS, AI_VERSION, AI_CRITERIA, CODEX_AI_CRITERIA } = matrix
  const criterion = (ac: number) => Number.isSafeInteger(ac) && ac > 0 && Number.isSafeInteger(100 + ac)
  if (JSON.stringify(MATRIX_VERSIONS) !== '["2.1.280","2.1.296"]' || AI_VERSION !== MATRIX_VERSIONS[1]
    || !/^\d+\.\d+\.\d+$/.test(latest) || /[\r\n]/.test(latest)
    || !uniqueValues(GATE_SLUGS, slug => typeof slug === 'string' && /^[a-z0-9-]+$/.test(slug) && !/\s/.test(slug)) || REVIEWED_GATE_SLUGS.some((slug, i) => GATE_SLUGS[i] !== slug)
    || !uniqueValues(HEAVY_SCRIPTS, file => typeof file === 'string' && /^test-[0-9]+-fmk-real-[a-z0-9-]+\.sh$/.test(file) && !/\s/.test(file))
    || !uniqueValues(AI_CRITERIA, criterion) || !uniqueValues(CODEX_AI_CRITERIA, criterion)) throw new Error(HEAVY_REFUSALS.constants)
  const common = [
    ...GATE_SLUGS.map(slug => {
      const matches = integrationNames.filter(name =>
        /^test-(?:0|[1-9][0-9]*)-fmk-real-([a-z0-9-]+)\.sh$/.exec(name)?.[1] === slug)
      if (matches.length !== 1) throw new Error(HEAVY_REFUSALS.disk)
      return 'integration/' + matches[0] + ':1:default'
    }),
    ...HEAVY_SCRIPTS.filter(file => file !== LATENCY).map(file => `real-agent/${file}:1:default`),
  ]
  const required = [...MATRIX_VERSIONS, latest].map((version, i) => [
    ...common.filter(spec => qualifiedHeavyScript(version, spec.split(':')[0]!)),
    ...(i < MATRIX_VERSIONS.length && version === AI_VERSION ? [
      `real-agent/${LATENCY}:1:default`,
      ...AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh:${trial}:opus`)),
    ] : []),
  ])
  required.push(CODEX_AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh:${trial}:default`)))
  const floor = [HEAVY_COMMON, [...HEAVY_COMMON, `real-agent/${LATENCY}:1:default`, ...HEAVY_AI], HEAVY_COMMON, HEAVY_CODEX]
  if (!HEAVY_SCRIPTS.some(file => file === LATENCY) || floor.some((entries, i) => entries.some(entry => !required[i]!.includes(entry)))) throw new Error(HEAVY_REFUSALS.floor)
  if (required.some(entries => new Set(entries).size !== entries.length)) throw new Error('Duplicate heavy invocation')
  return required
}
function assertScriptFiles(tree: string, scripts: Iterable<string>): void {
  for (const script of scripts) {
    if (!/^(?:integration|real-agent)\/test-[a-z0-9-]+\.sh$/.test(script) || /\s/.test(script)) throw new Error(HEAVY_REFUSALS.disk)
    try {
      if (!lstatSync(join(tree, 'tests', script)).isFile()) throw new Error(HEAVY_REFUSALS.disk)
    } catch { throw new Error(HEAVY_REFUSALS.disk) }
  }
}
function assertDiskInventory(tree: string, inventory: string[][], heavyNames: string[]): void {
  const scripts = new Set(inventory.flat().map(spec => spec.split(':')[0]!))
  const real = new Set([...scripts].filter(script => script.startsWith('real-agent/')).map(script => script.slice('real-agent/'.length)))
  const disk = heavyNames.filter(name => /^test-.*-fmk-real-.*\.sh$/.test(name))
  if (disk.length !== real.size || disk.some(name => !real.has(name))) throw new Error(HEAVY_REFUSALS.disk)
  assertScriptFiles(tree, scripts)
}
/** Numeric summaries are derived output, never an inventory oracle or saved input. */
export function inventoryCounts(plan: Plan): { claudeByContainer: number[]; claude: number; codex: number; total: number } {
  const claudeByContainer = plan.jobs.filter(job => job.matrix).map(job => job.matrix!.invocations.length)
  const claude = claudeByContainer.reduce((sum, count) => sum + count, 0)
  const codex = plan.jobs.reduce((sum, job) => sum + (job.codex?.invocations.length ?? 0), 0)
  return { claudeByContainer, claude, codex, total: claude + codex }
}

function selectedList(values: string[] | undefined): void {
  if (values !== undefined && (!Array.isArray(values) || !values.length || !uniqueValues(values, value => typeof value === 'string' && value.length > 0 && !/[\x00-\x20\x7f]/.test(value)))) throw new Error('Invalid or duplicate script selection')
}
/** Resume preflight derives availability from the saved full inventory only. */
function plannedAICriteria(plan: Plan): number[] {
  const criteria = new Set<number>()
  for (const job of plan.jobs) for (const invocation of job.matrix?.invocations ?? []) {
    const match = /^real-agent\/test-([1-9][0-9]*)-fmk-real-ai-ac([1-9][0-9]*)\.sh$/.exec(invocation.script)
    if (invocation.model !== 'opus' || !match || match[0] !== invocation.script) continue
    const criterion = Number(match[2])
    if (Number.isSafeInteger(criterion) && Number.isSafeInteger(100 + criterion) && Number(match[1]) === 100 + criterion) criteria.add(criterion)
  }
  return [...criteria]
}
/** Resolve aliases before comparing/persisting; never silently deduplicate requests. */
function normalizedSelection(plan: Plan, selection?: ScriptSelection, heavyNames?: readonly string[], aiCriteria?: readonly number[]): ScriptSelection | undefined {
  if (selection === undefined) return undefined
  if (!selection || Object.keys(selection).some(key => !['scripts', 'claudeVersions', 'heavyScripts', 'aiCriteria'].includes(key))) throw new Error('Invalid script selection')
  for (const values of [selection.scripts, selection.claudeVersions, selection.heavyScripts]) selectedList(values)
  if (selection.aiCriteria !== undefined && (!Array.isArray(selection.aiCriteria) || !selection.aiCriteria.length
    || !uniqueValues(selection.aiCriteria, criterion => Number.isSafeInteger(criterion) && criterion > 0 && Number.isSafeInteger(100 + criterion)))) throw new Error(AI_SELECTION_REFUSALS.invalid)
  if (selection.aiCriteria !== undefined && selection.claudeVersions === undefined) throw new Error(AI_SELECTION_REFUSALS.versions)
  if (selection.aiCriteria === undefined && (selection.claudeVersions === undefined) !== (selection.heavyScripts === undefined)) throw new Error('Heavy scripts and Claude versions must be selected together')
  const result: ScriptSelection = {}
  if (selection.scripts) {
    const scripts = plan.jobs.filter(job => job.part === 'bursts' && job.executor === 'scheduler').flatMap(job => job.scripts.slice(1))
    const resolved = selection.scripts.map(value => scripts.find(script => script === value || (/^[1-9][0-9]*$/.test(value) && script.startsWith(`test-${value}-`))))
    if (resolved.some(script => !script) || new Set(resolved).size !== resolved.length) throw new Error('Unknown or duplicate burst selection')
    result.scripts = scripts.filter(script => resolved.includes(script))
  }
  if (selection.claudeVersions) {
    const versions = [...new Set(plan.jobs.flatMap(job => job.matrix ? [job.matrix.version] : []))]
    const available = heavyNames ?? [...new Set(plan.jobs.flatMap(job => job.matrix?.invocations.filter(i => i.model === 'default' && i.script.startsWith('real-agent/')).map(i => i.script.slice('real-agent/'.length)) ?? []))]
    if (selection.claudeVersions.some(version => !versions.includes(version)) || selection.heavyScripts?.some(file => !available.includes(file))) throw new Error('Unknown heavy script or Claude version selection')
    result.claudeVersions = versions.filter(version => selection.claudeVersions!.includes(version))
    if (selection.heavyScripts) result.heavyScripts = available.filter(file => selection.heavyScripts!.includes(file))
  }
  if (selection.aiCriteria) {
    const available = aiCriteria ?? plannedAICriteria(plan)
    if (selection.aiCriteria.some(criterion => !available.includes(criterion))) throw new Error(AI_SELECTION_REFUSALS.unknown)
    result.aiCriteria = available.filter(criterion => selection.aiCriteria!.includes(criterion))
  }
  if (!Object.keys(result).length) throw new Error('Empty script selection')
  return result
}
/** This preflight uses the full saved inventory and makes no scheduler calls. */
export function selectionMatches(plan: Plan, request?: ScriptSelection): boolean {
  try { return JSON.stringify(normalizedSelection(plan, request)) === JSON.stringify(normalizedSelection(plan, plan.selection)) }
  catch { return false }
}
function selectedMatrices(selection: ScriptSelection): Matrix.MatrixJob[] {
  return (selection.claudeVersions ?? []).map(version => ({ version, runtimeLatest: false,
    invocations: [
      ...(selection.heavyScripts ?? []).filter(file => qualifiedHeavyScript(version, `real-agent/${file}`)).flatMap(file => [1, 2, 3].map(trial => ({ script: `real-agent/${file}`, trial, model: 'default' as const }))),
      ...(selection.aiCriteria ?? []).flatMap(criterion => [1, 2, 3].map(trial => ({ script: `real-agent/test-${100 + criterion}-fmk-real-ai-ac${criterion}.sh`, trial, model: 'opus' as const }))),
    ] })).filter(job => job.invocations.length > 0)
}
/** Compare exact invocation multisets without changing the archived execution order. */
function selectedMatrixContents(matrices: Matrix.MatrixJob[]): string {
  return JSON.stringify(matrices.map(matrix => ({ ...matrix, invocations: matrix.invocations.map(item => {
    if (Object.keys(item).sort().join(',') !== 'model,script,trial') throw new Error('Selected job inventory drift')
    return JSON.stringify([item.script, item.trial, item.model])
  }).sort() })))
}
function selectedHeavyRecords(plan: Plan, matrices: Matrix.MatrixJob[]): Job[] {
  return matrices.map((matrix, index) => {
    const counterpart = plan.jobs.find(job => job.matrix?.version === matrix.version)!
    return { ...counterpart, key: `sel-${index + 1}`, matrix }
  })
}
/** Full inventory lives in jobs; this is the shared scheduler/parts projection. */
export function selectedJobs(plan: Plan): Job[] {
  const jobs = plan.selection
    ? [...(plan.selectedBurstJob ? [plan.selectedBurstJob] : []), ...(plan.selectedHeavyJobs ?? [])]
    : plan.jobs
  return jobs.filter(job => job.executor === 'scheduler' && plan.parts.includes(job.part))
}
export function assertSelection(plan: Plan, modules: Modules): void {
  if (plan.selection === undefined) {
    if (plan.selectedHeavyJobs !== undefined) throw new Error('Unexpected selected-heavy job records')
    if (plan.selectedBurstJob !== undefined) throw new Error('Selected job inventory drift')
    return
  }
  const normalized = normalizedSelection(plan, plan.selection, modules.matrix.HEAVY_SCRIPTS, modules.matrix.AI_CRITERIA)
  const selected = plan.selectedBurstJob
  if (normalized!.scripts) {
    const full = plan.jobs.find(job => job.part === 'bursts')!
    if (!selected || !(selected.expectedSeconds > 0) || selected.expectedSeconds > full.expectedSeconds
      || JSON.stringify(selected) !== JSON.stringify({ ...full, key: 'sel-bursts', scripts: [full.scripts[0]!, ...normalized!.scripts],
        expectedSeconds: selected.expectedSeconds, ...jobTimeout(selected.expectedSeconds, modules.ci) })) throw new Error('Selected job inventory drift')
    assertTimingBatch(selected)
  } else if (selected !== undefined) throw new Error('Selected job inventory drift')
  const matrices = (plan.selectedHeavyJobs ?? []).map(job => job.matrix!)
  if (JSON.stringify(normalized) !== JSON.stringify(plan.selection)
    || selectedMatrixContents(matrices) !== selectedMatrixContents(selectedMatrices(normalized!))
    || JSON.stringify(plan.selectedHeavyJobs ?? []) !== JSON.stringify(selectedHeavyRecords(plan, matrices))
    || !selectedJobs(plan).length) throw new Error('Selected job inventory drift')
  const keys = [...plan.jobs, ...(selected ? [selected] : []), ...(plan.selectedHeavyJobs ?? [])].map(job => job.key)
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate selected job key')
}
function assertHeavyKeepGoing(tree: string): void {
  const runner = join(tree, 'docker', 'real-agent-job.sh')
  try {
    if (!lstatSync(tree).isDirectory() || !lstatSync(join(tree, 'docker')).isDirectory() || !lstatSync(runner).isFile()) throw new Error(HEAVY_KEEP_GOING_REFUSAL)
    const support = 'if [[ "${1:-}" == --keep-going ]]; then keep_going=1; shift; fi'
    if (readFileSync(runner, 'utf8').split('\n').filter(line => line === support).length !== 1) throw new Error(HEAVY_KEEP_GOING_REFUSAL)
  } catch { throw new Error(HEAVY_KEEP_GOING_REFUSAL) }
}
function selectedAIMatrices(modules: Modules, selection: ScriptSelection, gates: string[], names: readonly string[]): Matrix.MatrixJob[] {
  try {
    if (typeof modules.matrix.selectedClaudePlan !== 'function') throw new Error(AI_SELECTION_REFUSALS.planner)
    const matrices = modules.matrix.selectedClaudePlan(selection.claudeVersions!, gates, names, true, selection.aiCriteria)
    if (selectedMatrixContents(matrices) !== selectedMatrixContents(selectedMatrices({ claudeVersions: selection.claudeVersions, aiCriteria: selection.aiCriteria }))) throw new Error(AI_SELECTION_REFUSALS.planner)
    return matrices
  } catch { throw new Error(AI_SELECTION_REFUSALS.planner) }
}
function applySelection(tree: string, plan: Plan, modules: Modules, request: ScriptSelection): void {
  const selection = normalizedSelection(plan, request, modules.matrix.HEAVY_SCRIPTS, modules.matrix.AI_CRITERIA)!
  plan.selection = selection
  if (selection.scripts) {
    const full = plan.jobs.find(job => job.part === 'bursts')!
    const scripts = [full.scripts[0]!, ...selection.scripts]
    const ci = modules.ci
    const durations = ci.parseDurationTable({ kind: 'text', text: readFileSync(join(tree, 'tests/ci-durations.tsv'), 'utf8') }, plan.integrationScripts.concat(full.scripts[0]!))
    const expectedSeconds = scripts.reduce((sum, script) => sum + (durations.entries.get(ci.fileNameNumberForm(script)!) ?? NaN), 0)
    plan.selectedBurstJob = { ...full, key: 'sel-bursts', scripts, expectedSeconds, ...jobTimeout(expectedSeconds, ci) }
  }
  if (selection.heavyScripts || selection.aiCriteria) {
    assertHeavyKeepGoing(tree)
    const gates = modules.matrix.discoverGateScripts(readdirSync(join(tree, 'tests/integration'))), names = readdirSync(join(tree, 'tests/real-agent'))
    let matrices: Matrix.MatrixJob[] = []
    if (selection.heavyScripts) {
      const select = modules.matrix.selectedClaudePlan as (versions: string[], gates: string[], names: readonly string[], aiOnly: boolean, criteria: undefined, scripts: string[]) => Matrix.MatrixJob[]
      if (selectedMatrices({ claudeVersions: selection.claudeVersions, heavyScripts: selection.heavyScripts }).length)
        matrices = qualifiedMatrices(select(selection.claudeVersions!, gates, names, false, undefined, selection.heavyScripts))
      // Old planners ignore argument six; their extra gates/AI invocations fail this check.
      if (selectedMatrixContents(matrices) !== selectedMatrixContents(selectedMatrices({ claudeVersions: selection.claudeVersions, heavyScripts: selection.heavyScripts }))) throw new Error('Commit lacks compatible heavy-script selection')
    }
    if (selection.aiCriteria) {
      const ai = selectedAIMatrices(modules, selection, gates, names)
      matrices = selection.heavyScripts ? selection.claudeVersions!.map(version => ({ version, runtimeLatest: false,
        invocations: [...(matrices.find(matrix => matrix.version === version)?.invocations ?? []), ...ai.find(matrix => matrix.version === version)!.invocations],
      })) : ai
    }
    plan.selectedHeavyJobs = selectedHeavyRecords(plan, matrices)
    assertScriptFiles(tree, matrices.flatMap(job => job.invocations.map(i => i.script)))
  }
  assertSelection(plan, modules)
}

/** Independent inventory guard; planning still comes from the target commit. */
export function assertCoverage(plan: Plan, modules: Modules): void {
  const lane = plan.jobs.filter(j => !j.matrix && !j.codex)
  const numbers = lane.flatMap(j => j.scripts.slice(1).map(modules.ci.fileNameNumber)).sort((a, b) => a! - b!)
  if (JSON.stringify(numbers) !== JSON.stringify(LANE2B)) throw new Error('Lane 2b coverage drift: expected exactly 20 scripts (31,41,44,45,48,51–64,78)')
  const batches = lane.filter(j => j.part === 'bursts' && j.executor === 'scheduler')
  if (batches.length !== 1 || batches[0]!.key !== 'bursts' || batches[0]!.scripts.length !== 19
    || !modules.ci.isAckBurstScript(batches[0]!.scripts.at(-1)!)
    || plan.otherLanes.exclusive.length !== 0
    || CODEX_GATE_SCRIPTS.some(script => lane.filter(j => j.part === 'codex' && j.executor === 'collab1' && j.scripts.length === 2
      && j.key === `test-${modules.ci.fileNameNumber(script)}` && j.scripts[1] === script).length !== 1)) throw new Error('Lane 2b executor partition drift')
  assertTimingBatch(batches[0]!)
  const names = lane.flatMap(j => j.scripts.slice(1))
  const local = plan.otherLanes.local
  if (!Array.isArray(plan.integrationScripts)) throw new Error('Integration lane coverage drift')
  const expectedLocal = plan.integrationScripts.filter(n => modules.ci.fileNameNumber(n) === LOCAL_TEST_NUMBER)
  if (!Array.isArray(local) || JSON.stringify(local) !== JSON.stringify(expectedLocal)) throw new Error('Local lane coverage drift')
  const outside = Object.values(plan.otherLanes).flat()
  if (new Set(outside).size !== outside.length || names.some(n => outside.includes(n))) throw new Error('Lane overlap')
  if (lane.some(j => j.scripts.length < 2 || modules.ci.fileNameNumber(j.scripts[0]!) !== 1 || new Set(j.scripts).size !== j.scripts.length)) throw new Error(BATCH_SHAPE_REFUSAL)
  const claude = plan.jobs.filter(j => j.part === 'heavy')
  const codex = plan.jobs.filter(j => j.codex !== undefined)
  if (claude.length !== 3 || claude.some(j => !j.matrix || j.codex) || codex.length !== 1 || codex[0]!.matrix
    || codex[0]!.part !== 'codex' || codex[0]!.codex!.agent !== 'codex' || codex[0]!.codex!.localOnly !== true) throw new Error(HEAVY_REFUSALS.shape)
  if (new Set(plan.jobs.map(j => j.key)).size !== 7 || plan.jobs.length !== 7) throw new Error('Duplicate or missing planned job')
  if (claude.some(j => j.executor !== 'scheduler') || codex[0]!.executor !== 'collab1') throw new Error('Heavy executor partition drift')
  const required = heavyInventory(modules.matrix, plan.latest, [...names, ...outside])
  const actual = [...claude, ...codex].map(j => (j.matrix?.invocations ?? j.codex!.invocations).map(i => `${i.script}:${i.trial}:${i.model}`))
  if (JSON.stringify(actual) !== JSON.stringify(required)) throw new Error(HEAVY_REFUSALS.inventory)
  if (claude[0]!.matrix!.version !== '2.1.280' || claude[1]!.matrix!.version !== '2.1.296' || claude[2]!.matrix!.version !== plan.latest
    || claude.some((j, i) => j.matrix!.runtimeLatest !== (i === 2))) throw new Error(HEAVY_REFUSALS.versions)
  for (const job of [...claude, ...codex]) {
    const specs = (job.matrix?.invocations ?? job.codex!.invocations).map(i => `${i.script}:${i.trial}:${i.model}`)
    if (new Set(specs).size !== specs.length) throw new Error('Duplicate heavy invocation')
  }
  if (new Set(plan.integrationScripts).size !== plan.integrationScripts.length
    || JSON.stringify([...names, ...outside].sort()) !== JSON.stringify([...plan.integrationScripts].sort())) throw new Error('Integration lane coverage drift')
}

export function makePlan(tree: string, modules: Modules, input: Omit<Plan, 'jobs' | 'integrationScripts' | 'otherLanes' | 'pids' | 'codexModel' | 'canaryBytes'>): Plan {
  const { selection, selectedBurstJob: _selectedBurstJob, selectedHeavyJobs: _selectedHeavyJobs, ...baseInput } = input
  const { ci, matrix, codex } = modules
  const names = ci.sortCanonical(readdirSync(join(tree, 'tests/integration')).filter(n => ci.SCRIPT_FILE_NAME_PATTERN.test(n)))
  const test1 = names.find(n => ci.fileNameNumber(n) === 1)
  if (!test1) throw new Error('No test-1')
  const bursts = names.filter(ci.isBurstDriverScript), ack = names.filter(ci.isAckBurstScript), codexScripts = names.filter(codex.isCodexScript)
  if (bursts.some(n => codexScripts.includes(n))) throw new Error('Burst/Codex overlap')
  const durations = ci.parseDurationTable({ kind: 'text', text: readFileSync(join(tree, 'tests/ci-durations.tsv'), 'utf8') }, names)
  const scriptObjects = names.map(fileName => ({ fileName, number: ci.fileNameNumber(fileName)!, numberForm: ci.fileNameNumberForm(fileName)! }))
  const prerequisites = ci.checkPrerequisiteHeaders(scriptObjects, names.map(n => ci.parsePrerequisiteLines(n, readFileSync(join(tree, 'tests/integration', n), 'utf8'))))
  if (!prerequisites.ok || [...bursts, ...ack, ...codexScripts].some(n => (prerequisites.prerequisites.get(n) ?? []).length > 0)) throw new Error('Lane prerequisites changed')
  const lane = (workloads: string[], isCodex: boolean): Job => {
    // Timing gates require measured entries. Native Codex gates use /ci's
    // supported missing-duration estimate until a contained run measures them.
    const estimate = (n: string) => isCodex ? durations.estimates.get(n) ?? NaN : durations.entries.get(ci.fileNameNumberForm(n)!) ?? NaN
    const expectedSeconds = estimate(test1) + workloads.reduce((sum, script) => sum + estimate(script), 0)
    return { key: isCodex ? `test-${ci.fileNameNumber(workloads[0]!)}` : 'bursts', part: isCodex ? 'codex' : 'bursts', executor: isCodex ? 'collab1' : 'scheduler', scripts: [test1, ...workloads], expectedSeconds,
      memory: ci.SHARD_MEMORY_CAP_BYTES + (isCodex ? codex.CODEX_EXTRA_MEMORY_BYTES : 0), cpus: ci.CPUS_PER_SHARD + (isCodex ? 0 : ci.DRIVER_CPUS),
      cgroups: isCodex ? 'readonly' : 'writable', network: isCodex ? 'on' : 'off', ...jobTimeout(expectedSeconds, ci) }
  }
  const heavyNames = readdirSync(join(tree, 'tests/real-agent'))
  assertDiskInventory(tree, heavyInventory(matrix, input.latest, names), heavyNames)
  const jobs: Job[] = [lane([...bursts, ...ack], false), ...codexScripts.map(n => lane([n], true))]
  const heavyBase = { scripts: [], expectedSeconds: 0, cpus: ci.CPUS_PER_SHARD, cgroups: 'readonly' as const, network: 'on' as const, timeoutMinutes: Math.ceil(matrix.MATRIX_TIMEOUT_MS / 60000), deadlineSeconds: Math.ceil(matrix.MATRIX_TIMEOUT_MS / 1000) }
  qualifiedMatrices(matrix.matrixPlan(input.latest, matrix.discoverGateScripts(names), heavyNames)).forEach((job, index) => jobs.push({ ...heavyBase, key: `job-${index + 1}`, part: 'heavy', executor: 'scheduler', memory: ci.SHARD_MEMORY_CAP_BYTES, matrix: job }))
  jobs.push({ ...heavyBase, key: 'job-codex', part: 'codex', executor: 'collab1', memory: ci.SHARD_MEMORY_CAP_BYTES + codex.CODEX_EXTRA_MEMORY_BYTES, codex: matrix.localCodexExtension(heavyNames) })
  const remaining = names.filter(n => n !== test1 && !bursts.includes(n) && !ack.includes(n) && !codexScripts.includes(n))
  const lane2a = remaining.filter(n => n.includes('-fmk-real-') || [13, 47].includes(ci.fileNameNumber(n)!))
  const exclusive = remaining.filter(ci.isAckBurstScript)
  // The upgrade scenario needs registry and historical-artifact network access.
  const local = remaining.filter(n => ci.fileNameNumber(n) === LOCAL_TEST_NUMBER)
  const plan: Plan = { ...baseInput, commit: fullCommit(input.commit), codexModel: CODEX_MODEL, pids: ci.SHARD_PIDS_LIMIT, canaryBytes: ci.CANARY_BYTES, jobs,
    otherLanes: { lane1: remaining.filter(n => !lane2a.includes(n) && !exclusive.includes(n) && !local.includes(n)), lane2a, exclusive, local },
    integrationScripts: names.filter(n => n !== test1) }
  assertCoverage(plan, modules)
  assertScriptFiles(tree, plan.jobs.flatMap(job => job.matrix?.invocations.map(i => i.script) ?? job.codex?.invocations.map(i => i.script) ?? job.scripts.map(script => `integration/${script}`)))
  if (selection !== undefined) applySelection(tree, plan, modules, selection)
  return plan
}
