/** Private failure-only evidence. Reads a frozen summary, never a rollout. */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { boundedInteger, fixedObject, IDENTITY_FIELDS, MAX_ROLLOUT_BYTES, projectCodexFailure, type CodexFailure } from './codex-failure.ts'

export const CODEX_FAILURE_MODES = ['ai', 'gate', 'observe', 'crash-worker', 'start', 'deliver', 'recover', 'unknown'] as const
export type CodexFailureMode = typeof CODEX_FAILURE_MODES[number]
export const CODEX_FAILURE_STATES = ['pending', 'waiting', 'working', 'ask_user', 'check_permission', 'ended', 'missing', 'paused', 'unreadable'] as const
export const CODEX_RECORD_KINDS = ['session_meta', 'turn_context', 'message', 'task_started', 'task_complete', 'token_count',
  'item_completed', 'thread_settings_applied', 'world_state', 'error', 'turn_aborted', 'function_call', 'function_call_output',
  'custom_tool_call', 'custom_tool_call_output', 'user_shell_command', 'unknown'] as const
export interface CodexRolloutSummary {
  size: number; incomplete: boolean | null; recordCount: number
  lastRecordKind: typeof CODEX_RECORD_KINDS[number] | null; lastRecordOffset: number | null
}
export interface CodexRowSummary {
  state: typeof CODEX_FAILURE_STATES[number]; matched: Record<typeof IDENTITY_FIELDS[number], boolean>
  jsonlPathPresent: boolean; sessionIdPresent: boolean
}
export interface CodexFailureSnapshot {
  version: 1; mode: CodexFailureMode; failure: CodexFailure
  rollout: CodexRolloutSummary | null; row: CodexRowSummary | null
}
const MAX_SNAPSHOT_BYTES = 4096, MAX_SIZE = 2147483647
export function codexFailureMode(value: unknown): CodexFailureMode {
  return CODEX_FAILURE_MODES.includes(value as any) ? value as CodexFailureMode : 'unknown'
}
export function codexRecordKind(value: unknown): typeof CODEX_RECORD_KINDS[number] {
  return CODEX_RECORD_KINDS.includes(value as any) ? value as typeof CODEX_RECORD_KINDS[number] : 'unknown'
}
export function emptyRolloutSummary(size: number): CodexRolloutSummary {
  return { size: Math.min(size, MAX_SIZE), incomplete: null, recordCount: 0, lastRecordKind: null, lastRecordOffset: null }
}
export function projectCodexRowSummary(row: any, instance: string, work: string): CodexRowSummary | null {
  if (!row || typeof row !== 'object') return null
  return { state: CODEX_FAILURE_STATES.includes(row.state) ? row.state : 'unreadable',
    matched: { instance_id: row.instance_id === instance, agent: row.agent === 'codex', 'labels.tag_prompt': row.labels?.tag_prompt === '1',
      relay_mode: row.relay_mode === 'on', cwd: row.cwd === work },
    jsonlPathPresent: !!row.jsonl_path, sessionIdPresent: !!row.session_id }
}
export function projectCodexFailureSnapshot(value: unknown): CodexFailureSnapshot {
  const v = fixedObject(value, ['version', 'mode', 'failure', 'rollout', 'row'])
  if (v.version !== 1 || !CODEX_FAILURE_MODES.includes(v.mode)) throw new Error('invalid failure snapshot')
  let rollout: CodexRolloutSummary | null = null, row: CodexRowSummary | null = null
  if (v.rollout !== null) {
    const r = fixedObject(v.rollout, ['size', 'incomplete', 'recordCount', 'lastRecordKind', 'lastRecordOffset'])
    if (!boundedInteger(r.size, MAX_SIZE) || !boundedInteger(r.recordCount, MAX_ROLLOUT_BYTES)
      || (r.incomplete !== null && typeof r.incomplete !== 'boolean')
      || (r.lastRecordKind !== null && !CODEX_RECORD_KINDS.includes(r.lastRecordKind))
      || (r.lastRecordOffset !== null && !boundedInteger(r.lastRecordOffset, MAX_ROLLOUT_BYTES))) throw new Error('invalid failure snapshot')
    rollout = { size: r.size, incomplete: r.incomplete, recordCount: r.recordCount, lastRecordKind: r.lastRecordKind, lastRecordOffset: r.lastRecordOffset }
  }
  if (v.row !== null) {
    const r = fixedObject(v.row, ['state', 'matched', 'jsonlPathPresent', 'sessionIdPresent'])
    const matched = fixedObject(r.matched, IDENTITY_FIELDS)
    if (!CODEX_FAILURE_STATES.includes(r.state) || IDENTITY_FIELDS.some(field => typeof matched[field] !== 'boolean')
      || typeof r.jsonlPathPresent !== 'boolean' || typeof r.sessionIdPresent !== 'boolean') throw new Error('invalid failure snapshot')
    row = { state: r.state, matched: matched as CodexRowSummary['matched'], jsonlPathPresent: r.jsonlPathPresent, sessionIdPresent: r.sessionIdPresent }
  }
  return { version: 1, mode: v.mode, failure: projectCodexFailure(v.failure), rollout, row }
}
function privateFolder(path: string) {
  const stat = lstatSync(path)
  // Ignore inherited S_ISGID under a setgid parent, as in the Codex home check.
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o700 || realpathSync(path) !== resolve(path)) throw new Error('unsafe failure snapshot directory')
}
function privateFile(stat: import('node:fs').Stats) {
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || (stat.mode & 0o7777) !== 0o600) throw new Error('unsafe failure snapshot file')
}
export function publishCodexFailureSnapshot(stateDir: string, value: unknown): void {
  const safe = projectCodexFailureSnapshot(value), text = JSON.stringify(safe)
  if (Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) throw new Error('failure snapshot exceeds bound')
  // The driver supplies its already-contained stateDir; reject redirected parents.
  const parent = lstatSync(stateDir)
  if (!parent.isDirectory() || parent.uid !== process.getuid!() || realpathSync(stateDir) !== resolve(stateDir)) throw new Error('unsafe failure snapshot parent')
  const folder = join(stateDir, 'failure-evidence')
  try { mkdirSync(folder, { mode: 0o700 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  privateFolder(folder)
  const file = join(folder, `codex-failure-${safe.mode}.json`)
  try { privateFile(lstatSync(file)) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const temporary = join(folder, `.failure-${randomBytes(12).toString('hex')}.tmp`)
  let fd: number | undefined
  try {
    fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    privateFile(fstatSync(fd))
    writeFileSync(fd, text)
    closeSync(fd); fd = undefined
    privateFolder(folder)
    renameSync(temporary, file)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(temporary) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}
export function readCodexFailureSnapshot(file: string): { status: 'valid' | 'missing' | 'invalid'; value?: CodexFailureSnapshot } {
  let fd: number | undefined
  try {
    privateFolder(dirname(file))
    const before = lstatSync(file)
    privateFile(before)
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(fd)
    privateFile(opened)
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size > MAX_SNAPSHOT_BYTES) return { status: 'invalid' }
    const bytes = Buffer.alloc(MAX_SNAPSHOT_BYTES + 1), n = readSync(fd, bytes, 0, bytes.length, 0), after = fstatSync(fd)
    if (n !== opened.size || n > MAX_SNAPSHOT_BYTES || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) return { status: 'invalid' }
    const value = projectCodexFailureSnapshot(JSON.parse(bytes.subarray(0, n).toString('utf8')))
    if (basename(file) !== `codex-failure-${value.mode}.json`) return { status: 'invalid' }
    return { status: 'valid', value }
  } catch (error) { return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid' } }
  finally { if (fd !== undefined) closeSync(fd) }
}
