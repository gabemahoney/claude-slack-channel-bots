import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type * as Ci from '../ci-run.ts'
import type * as Matrix from '../real-agent-matrix.ts'
import type * as Codex from '../codex-login.ts'
import { CODEX_MODEL, PARTS, type Part } from './settings.ts'

export interface Modules { ci: typeof Ci; matrix: typeof Matrix; codex: typeof Codex }
export async function commitModules(tree: string): Promise<Modules> {
  const load = (name: string) => import(pathToFileURL(join(tree, 'scripts', name)).href)
  const [ci, matrix, codex] = await Promise.all([load('ci-run.ts'), load('real-agent-matrix.ts'), load('codex-login.ts')])
  return { ci, matrix, codex }
}
export interface Job {
  key: string; part: Part; executor: 'scheduler' | 'collab1'; scripts: string[]; expectedSeconds: number
  memory: number; cpus: number; cgroups: 'readonly' | 'writable'; network: 'on' | 'off'
  timeoutMinutes: number; deadlineSeconds: number
  matrix?: Matrix.MatrixJob; codex?: Matrix.LocalAgentExtension
}
export interface Plan {
  commit: string; latest: string; parts: Part[]; model: string; aiModel: string; baseUrl: string
  codexModel: string; pids: number; canaryBytes: number; jobs: Job[]
  otherLanes: { lane1: string[]; lane2a: string[]; exclusive: string[] }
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
const LANE2B = [41, 44, 45, 48, ...Array.from({ length: 14 }, (_, i) => 51 + i)]
// A coverage oracle, not the planner. Changes need an explicit inventory review.
const HEAVY_COMMON = [
  ...['32-order', '33-keys', '34-compact', '35-restarts', '36-crash', '37-mcp', '38-cron', '39-fidelity', '40-downgrade']
    .map(s => `integration/test-${s.split('-')[0]}-fmk-real-${s.slice(3)}.sh:1:default`),
  ...['101-busy', '102-replies', '104-idle-compact'].map(s => `real-agent/test-${s.slice(0, 3)}-fmk-real-${s.slice(4)}.sh:1:default`),
]
const HEAVY_AI = [11, 12, 15, 20, 23, 91, 106].flatMap(ac => [1, 2, 3].map(t => `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh:${t}:opus`))
const HEAVY_CODEX = [11, 12, 15, 20, 106].flatMap(ac => [1, 2, 3].map(t => `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh:${t}:default`))

/** Independent inventory guard; planning still comes from the target commit. */
export function assertCoverage(plan: Plan, modules: Modules): void {
  const lane = plan.jobs.filter(j => !j.matrix && !j.codex)
  const numbers = lane.map(j => modules.ci.fileNameNumber(j.scripts[1]!)).sort((a, b) => a! - b!)
  if (JSON.stringify(numbers) !== JSON.stringify(LANE2B)) throw new Error('Lane 2b coverage drift: expected exactly 18 scripts (41,44,45,48,51–64)')
  if (lane.filter(j => j.part === 'bursts' && j.executor === 'scheduler').length !== 17
    || lane.filter(j => j.part === 'codex' && j.executor === 'collab1' && modules.ci.fileNameNumber(j.scripts[1]!) === 41).length !== 1) throw new Error('Lane 2b executor partition drift')
  const names = lane.map(j => j.scripts[1]!)
  const outside = Object.values(plan.otherLanes).flat()
  if (new Set(outside).size !== outside.length || names.some(n => outside.includes(n))) throw new Error('Lane overlap')
  if (lane.some(j => j.scripts.length !== 2 || modules.ci.fileNameNumber(j.scripts[0]!) !== 1)) throw new Error('Lane job must run test-1 and exactly one script')
  const claude = plan.jobs.filter(j => j.part === 'heavy')
  const codex = plan.jobs.filter(j => j.codex !== undefined)
  if (JSON.stringify(claude.map(j => j.matrix?.invocations.length)) !== '[12,34,12]' || codex.length !== 1 || codex[0]?.codex?.invocations.length !== 15) throw new Error('Heavy coverage drift: expected 58 Claude + 15 Codex invocations')
  if (new Set(plan.jobs.map(j => j.key)).size !== 22 || plan.jobs.length !== 22) throw new Error('Duplicate or missing planned job')
  if (claude.some(j => j.executor !== 'scheduler') || codex[0]!.executor !== 'collab1') throw new Error('Heavy executor partition drift')
  const required = [HEAVY_COMMON, [...HEAVY_COMMON, 'real-agent/test-103-fmk-real-latency100.sh:1:default', ...HEAVY_AI], HEAVY_COMMON, HEAVY_CODEX]
  const actual = [...claude, ...codex].map(j => (j.matrix?.invocations ?? j.codex!.invocations).map(i => `${i.script}:${i.trial}:${i.model}`))
  if (JSON.stringify(actual) !== JSON.stringify(required)) throw new Error('Heavy per-container invocation inventory drift')
  if (claude[0]!.matrix!.version !== '2.1.280' || claude[1]!.matrix!.version !== '2.1.296' || claude[2]!.matrix!.version !== plan.latest
    || claude.some((j, i) => j.matrix!.runtimeLatest !== (i === 2))) throw new Error('Heavy native-version/container drift')
  for (const job of [...claude, ...codex]) {
    const specs = (job.matrix?.invocations ?? job.codex!.invocations).map(i => `${i.script}:${i.trial}:${i.model}`)
    if (new Set(specs).size !== specs.length) throw new Error('Duplicate heavy invocation')
  }
}

export function makePlan(tree: string, modules: Modules, input: Omit<Plan, 'jobs' | 'otherLanes' | 'pids' | 'codexModel' | 'canaryBytes'>): Plan {
  const { ci, matrix, codex } = modules
  const names = ci.sortCanonical(readdirSync(join(tree, 'tests/integration')).filter(n => ci.SCRIPT_FILE_NAME_PATTERN.test(n)))
  const test1 = names.find(n => ci.fileNameNumber(n) === 1)
  if (!test1) throw new Error('No test-1')
  const bursts = names.filter(ci.isBurstDriverScript), codexScripts = names.filter(codex.isCodexScript)
  if (bursts.some(n => codexScripts.includes(n))) throw new Error('Burst/Codex overlap')
  const durations = ci.parseDurationTable({ kind: 'text', text: readFileSync(join(tree, 'tests/ci-durations.tsv'), 'utf8') }, names)
  const scriptObjects = names.map(fileName => ({ fileName, number: ci.fileNameNumber(fileName)!, numberForm: ci.fileNameNumberForm(fileName)! }))
  const prerequisites = ci.checkPrerequisiteHeaders(scriptObjects, names.map(n => ci.parsePrerequisiteLines(n, readFileSync(join(tree, 'tests/integration', n), 'utf8'))))
  if (!prerequisites.ok || [...bursts, ...codexScripts].some(n => (prerequisites.prerequisites.get(n) ?? []).length > 0)) throw new Error('Lane prerequisites changed')
  const lane = (script: string, isCodex: boolean): Job => {
    // Require measured entries, rather than silently accepting the planner's fallback.
    const estimate = (n: string) => durations.entries.get(ci.fileNameNumberForm(n)!) ?? NaN
    const expectedSeconds = estimate(test1) + estimate(script)
    return { key: `test-${ci.fileNameNumber(script)}`, part: isCodex ? 'codex' : 'bursts', executor: isCodex ? 'collab1' : 'scheduler', scripts: [test1, script], expectedSeconds,
      memory: ci.SHARD_MEMORY_CAP_BYTES + (isCodex ? codex.CODEX_EXTRA_MEMORY_BYTES : 0), cpus: ci.CPUS_PER_SHARD + (isCodex ? 0 : ci.DRIVER_CPUS),
      cgroups: isCodex ? 'readonly' : 'writable', network: isCodex ? 'on' : 'off', ...jobTimeout(expectedSeconds, ci) }
  }
  const heavyNames = readdirSync(join(tree, 'tests/real-agent'))
  const jobs: Job[] = [...bursts.map(n => lane(n, false)), ...codexScripts.map(n => lane(n, true))]
  const heavyBase = { scripts: [], expectedSeconds: 0, cpus: ci.CPUS_PER_SHARD, cgroups: 'readonly' as const, network: 'on' as const, timeoutMinutes: Math.ceil(matrix.MATRIX_TIMEOUT_MS / 60000), deadlineSeconds: Math.ceil(matrix.MATRIX_TIMEOUT_MS / 1000) }
  matrix.matrixPlan(input.latest, matrix.discoverGateScripts(names), heavyNames).forEach((job, index) => jobs.push({ ...heavyBase, key: `job-${index + 1}`, part: 'heavy', executor: 'scheduler', memory: ci.SHARD_MEMORY_CAP_BYTES, matrix: job }))
  jobs.push({ ...heavyBase, key: 'job-codex', part: 'codex', executor: 'collab1', memory: ci.SHARD_MEMORY_CAP_BYTES + codex.CODEX_EXTRA_MEMORY_BYTES, codex: matrix.localCodexExtension(heavyNames) })
  const remaining = names.filter(n => n !== test1 && !bursts.includes(n) && !codexScripts.includes(n))
  const lane2a = remaining.filter(n => n.includes('-fmk-real-') || [13, 47].includes(ci.fileNameNumber(n)!))
  const exclusive = remaining.filter(ci.isAckBurstScript)
  const plan: Plan = { ...input, commit: fullCommit(input.commit), codexModel: CODEX_MODEL, pids: ci.SHARD_PIDS_LIMIT, canaryBytes: ci.CANARY_BYTES, jobs,
    otherLanes: { lane1: remaining.filter(n => !lane2a.includes(n) && !exclusive.includes(n)), lane2a, exclusive } }
  assertCoverage(plan, modules)
  return plan
}
