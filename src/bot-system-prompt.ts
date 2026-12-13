/**
 * The generated system-prompt files, regenerated before launches.
 *
 * - Persona Prompt File (`personaPromptFilePath`, `bot-system-prompt.<key>.md`):
 *   one per persona, named by every plain and reuse spawn of it. The Tag
 *   Description, then the persona's Effective Operator Prompt File when its
 *   Effective `system_prompt_mode` is `append`.
 * - Shared Prompt File (`botSystemPromptPath`, `bot-system-prompt.md`): the
 *   Tag Description, then the applied top-level Operator Prompt File when the
 *   applied top-level mode is `append`. Only conversations started by an
 *   earlier release name it.
 *
 * `preparePersonaPromptFiles` writes the persona file and returns warning
 * lines. Genuine resume/reuse preparation also writes the shared file; a
 * speculative plain spawn privately checks and retains its shared candidate.
 * Settlement publishes it on success or a genuinely uncertain outcome after
 * native invocation, discarding it on known preflight refusals or local failures
 * before invocation. `createLaunchPromptPreparer` builds the one production
 * launch preparer over it, which the server and both integration drivers
 * install. Covered recovery skips this preparation; `writeSharedPromptFile`
 * initializes the shared file at server start only when missing.
 * Every Operator Prompt File is opened through `openOperatorPromptFile` and
 * read only through its descriptor; `operatorPromptFileProblem` is the reload
 * preview's check over the same opener. No import-time I/O.
 */
import * as fs from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  DEFAULT_PERSONA_CONFIG_FS,
  configReadFailurePredicate,
  readErrnoCode,
  type Persona,
  type PersonaConfig,
  type PersonaConfigFs,
} from './config.ts'
import { SYSTEM_PROMPT_UNWRITABLE, buildDeliveryDiagnostic, queueErrorCode } from './persona-diagnostics.ts'
import { personaPromptFilePath, renderPersonaRef } from './persona-identity.ts'
import { FACT_UNKNOWN, type FactUnknown } from './reload-plan.ts'
import { redactSlackLogText } from './slack-log-redaction.ts'
import { TAG_DESCRIPTION } from './tag-description.ts'
import { agentProfileFor, type SupportedPersonaAgentFields } from './agent-profiles.ts'
import { durableWriteFileSync, durableUnlinkSync, type DurableWriteFs } from './atomic-write.ts'

export const BOT_SYSTEM_PROMPT_FILENAME = 'bot-system-prompt.md'
export function botSystemPromptPath(stateDir: string): string {
  return join(stateDir, BOT_SYSTEM_PROMPT_FILENAME)
}

/** A unique, exclusively created 0600 sibling; rename never follows a stale target symlink. */
function writeProtectedPrompt(path: string, content: string): void {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, path)
  } finally {
    try { fs.unlinkSync(tmp) } catch { /* rename succeeded, or best-effort cleanup */ }
  }
}

// ---------------------------------------------------------------------------
// Opening an Operator Prompt File
// ---------------------------------------------------------------------------

/** The problem of an Operator Prompt File that opens but is a FIFO, directory, device or socket. */
export const OPERATOR_PROMPT_FILE_NOT_REGULAR = 'is not a regular file'

/**
 * An opened Operator Prompt File (its descriptor, already found to be a
 * regular file), or what is wrong with it: a predicate after the file's name
 * (`does not exist`, `cannot be read (<code>)`, `is not a regular file`), or
 * `FACT_UNKNOWN` when the failure carried no errno code.
 */
export type OperatorPromptFileOpen = { ok: true; fd: number } | { ok: false; problem: string | FactUnknown }

function closeQuietly(io: PersonaConfigFs, fd: number): void {
  try { io.closeFile(fd) } catch { /* the descriptor is gone either way */ }
}

/** A thrown open or fstat failure as a problem: worded from its safe errno code, or not known without one. */
function thrownOpenProblem(err: unknown): string | FactUnknown {
  try {
    if (typeof err !== 'object' || err === null || !('code' in err)) return FACT_UNKNOWN
    return configReadFailurePredicate(readErrnoCode(err))
  } catch {
    return FACT_UNKNOWN
  }
}

/**
 * Open an Operator Prompt File read-only and non-blocking (`fs.openFile`, as
 * `DEFAULT_PERSONA_CONFIG_FS` opens), so a FIFO never waits for a writer, and
 * check with `fs.fstatFile` that it is a regular file. A non-regular file is
 * closed and answers `OPERATOR_PROMPT_FILE_NOT_REGULAR`; a failed open or
 * fstat answers `configReadFailurePredicate` of its safe errno code, or
 * `FACT_UNKNOWN` for a throw with no `code`, closing any descriptor it
 * opened. There is no size cap. Never throws. The caller closes an `ok`
 * descriptor with the same `fs.closeFile`.
 */
export function openOperatorPromptFile(
  path: string,
  fileSystem: Partial<PersonaConfigFs> = DEFAULT_PERSONA_CONFIG_FS,
): OperatorPromptFileOpen {
  const io: PersonaConfigFs = { ...DEFAULT_PERSONA_CONFIG_FS, ...fileSystem }
  let fd: number
  try {
    fd = io.openFile(path)
  } catch (err) {
    return { ok: false, problem: thrownOpenProblem(err) }
  }
  try {
    if (io.fstatFile(fd).isFile()) return { ok: true, fd }
    closeQuietly(io, fd)
    return { ok: false, problem: OPERATOR_PROMPT_FILE_NOT_REGULAR }
  } catch (err) {
    closeQuietly(io, fd)
    return { ok: false, problem: thrownOpenProblem(err) }
  }
}

/**
 * The reload plan's fact about an Operator Prompt File
 * (`ChangePlanFacts.operatorPromptFileProblem`): the problem
 * `openOperatorPromptFile` answers, `FACT_UNKNOWN` included, or undefined when
 * it opens as a regular file, so the preview and the launch agree on what
 * readable means. An opened descriptor is closed with `fs.closeFile` without
 * reading from it; a failed close does not change the answer. Never blocks on
 * a FIFO (the opener opens non-blocking) and never throws.
 */
export function operatorPromptFileProblem(
  path: string,
  fileSystem: Partial<PersonaConfigFs> = DEFAULT_PERSONA_CONFIG_FS,
): string | FactUnknown | undefined {
  const io: PersonaConfigFs = { ...DEFAULT_PERSONA_CONFIG_FS, ...fileSystem }
  const opened = openOperatorPromptFile(path, io)
  if (!opened.ok) return opened.problem
  closeQuietly(io, opened.fd)
  return undefined
}

/** The whole file as UTF-8, read through the opener's descriptor; undefined when it is unreadable. */
function readOperatorPromptFile(path: string, io: PersonaConfigFs): string | undefined {
  const opened = openOperatorPromptFile(path, io)
  if (!opened.ok) return undefined
  try {
    return io.readFileFd(opened.fd, Infinity).toString('utf8')
  } catch {
    return undefined
  } finally {
    closeQuietly(io, opened.fd)
  }
}

// ---------------------------------------------------------------------------
// Warning lines
// ---------------------------------------------------------------------------

/** A persona's own `append_system_prompt_file` could not be read: its Persona Prompt File holds the Tag Description only. */
export function personaPromptFileUnreadableLine(name: string, key: string, path: string): string {
  return `[slack] system prompt: persona ${renderPersonaRef(name, key)} append_system_prompt_file not readable; its persona prompt file holds the tag description only: ${path}`
}

/** Inline instructions exceeded the whole argument's byte limit. */
export function personaPromptFileOversizedLine(name: string, key: string, path: string): string {
  return `[slack] system prompt: persona ${renderPersonaRef(name, key)} instructions exceed the 131072-byte launch argument limit; its persona prompt file holds the tag description only: ${path}`
}

/** The server-wide `append_system_prompt_file` could not be read: the files that include it omit it. */
export function serverWidePromptFileUnreadableLine(path: string): string {
  return `[slack] template: append_system_prompt_file not readable, omitting flag: ${path}`
}

// ---------------------------------------------------------------------------
// Writing the files
// ---------------------------------------------------------------------------

/** A prompt file could not be written: `path` names it, `cause` is the write's own error. */
export class PromptFileWriteError extends Error {
  readonly path: string
  override readonly cause: unknown

  constructor(path: string, cause: unknown) {
    super(`could not write the prompt file ${path}`)
    this.name = 'PromptFileWriteError'
    this.path = path
    this.cause = cause
  }
}

/** Durable replacements create private files before any bytes are written. */
const protectedPromptFs: DurableWriteFs = {
  ...fs,
  openSync: (path, flags) => fs.openSync(path, flags, 0o600),
}

/** Capture generated bytes only; reject symlinks and nonregular files without reading them. */
function priorPromptBytes(path: string): Buffer | undefined {
  let fd: number
  try {
    fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW)
  } catch (err) {
    if (readErrnoCode(err) === 'ENOENT') return undefined
    throw new PromptFileWriteError(path, err)
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error('generated prompt is not a regular file'), { code: 'EINVAL' })
    return fs.readFileSync(fd)
  } catch (err) {
    throw new PromptFileWriteError(path, err)
  } finally {
    fs.closeSync(fd)
  }
}

interface SharedPromptWrites {
  pending: number
  order: number
  retainedOrder: number
  visibleOrder: number | undefined
  retained: Buffer | undefined
}

// One group per output path, retained only while probes overlap (or a failed
// shared restoration needs retry). A probe never snapshots another candidate.
const sharedPromptWrites = new Map<string, SharedPromptWrites>()

/** Test teardown only: discard coordination after every captured operation has settled. */
export function _resetPromptFileCollisions(): void {
  sharedPromptWrites.clear()
}

function restorePromptBytes(path: string, bytes: Buffer | undefined): void {
  try {
    if (bytes === undefined) durableUnlinkSync(path)
    else durableWriteFileSync(path, bytes, protectedPromptFs)
  } catch (err) {
    throw new PromptFileWriteError(path, err)
  }
}

/** Genuine preparation supersedes every earlier probe's retained shared bytes. */
function noteSharedPromptWrite(path: string, text: string): void {
  const group = sharedPromptWrites.get(path)
  if (!group) return
  group.retained = Buffer.from(text)
  group.retainedOrder = group.visibleOrder = ++group.order
  if (group.pending === 0) sharedPromptWrites.delete(path)
}

export type PromptFileCollision = (() => void) & {
  /** Retain the composed shared candidate privately, before calling AD. */
  prepared(text: string): void
  /** Keep a call not definitely refused as a collision, including unknown outcomes. */
  keep(): void
  /** Release a capture when preparation or a pre-call gate stopped the operation. */
  cancel(): void
}

/**
 * Retain generated files before any speculative plain spawn. Only its
 * definite collision invokes restoration, before any ladder read.
 * Bytes stay in this closure and never enter diagnostics. Restoring absence
 * removes the candidate file; existing bytes get a durable atomic 0600 write.
 * Try both restorations even if one fails, then report the first file failure.
 * The shared candidate stays private while AD is pending: fresh spawns read
 * their Persona Prompt File only, while covered legacy readers need the retained
 * shared bytes throughout the probe. Overlapping probes promote candidates only
 * on outcomes that may have launched. Genuine preparations supersede older candidates;
 * restoration never rolls them back, regardless of completion order.
 *
 * This is deliberately not a transaction: a crash can leave the persona
 * candidate unrestored, or shared publication incomplete after AD has launched.
 * An unresolved shared candidate is held only in memory and never published.
 * Earlier-release conversations also still share one path: another persona's
 * genuine Launch can advance the shared prompt before their covered recovery.
 */
export function capturePromptFilesForCollision(stateDir: string, key: string): PromptFileCollision {
  const personaPath = personaPromptFilePath(stateDir, key)
  const personaBytes = priorPromptBytes(personaPath)
  const sharedPath = botSystemPromptPath(stateDir)
  const group = sharedPromptWrites.get(sharedPath) ?? {
    pending: 0, order: 0, retainedOrder: 0, visibleOrder: 0, retained: priorPromptBytes(sharedPath),
  }
  sharedPromptWrites.set(sharedPath, group)
  group.pending++
  let order = 0, candidate: Buffer | undefined, prepared = false, settled = false
  const release = () => {
    settled = true
    if (--group.pending === 0 && group.visibleOrder === group.retainedOrder) sharedPromptWrites.delete(sharedPath)
  }
  const restoreShared = () => {
    group.visibleOrder = undefined
    restorePromptBytes(sharedPath, group.retained)
    group.visibleOrder = group.retainedOrder
  }
  const restore = () => {
    if (settled) return
    let failure: PromptFileWriteError | undefined
    try { restorePromptBytes(personaPath, personaBytes) } catch (err) { failure = err as PromptFileWriteError }
    try { restoreShared() } catch (err) { failure ??= err as PromptFileWriteError }
    release()
    if (failure) throw failure
  }
  return Object.assign(restore, {
    prepared(text: string) {
      candidate = Buffer.from(text)
      order = ++group.order
      prepared = true
    },
    keep() {
      if (settled) return
      if (prepared && order > group.retainedOrder) {
        group.retained = candidate
        group.retainedOrder = order
      }
      try {
        if (group.visibleOrder !== group.retainedOrder) restoreShared()
      } finally { release() }
    },
    cancel() {
      if (!settled) release()
    },
  })
}

/**
 * The `system-prompt-unwritable` line of a failed preparation or server-start
 * write for `key`: `path=` names the file of a `PromptFileWriteError` (else
 * the Shared Prompt File), and `code=` is the redacted code of its cause
 * (else of `err`).
 */
export function promptFileFailureLine(key: string, err: unknown, stateDir: string): string {
  const failed = err instanceof PromptFileWriteError
  const path = failed ? err.path : botSystemPromptPath(stateDir)
  const code = redactSlackLogText(queueErrorCode(failed ? err.cause : err))
  return buildDeliveryDiagnostic(SYSTEM_PROMPT_UNWRITABLE, key, `path=${JSON.stringify(path)} code=${code}`)
}

/** Test seams of the prompt-file writers; production passes none. */
export type PromptFileOverrides = Partial<{ fs: Partial<PersonaConfigFs>; writeFile: (path: string, content: string) => void }>

/** The applied top-level prompt keys the Shared Prompt File is built from. */
export type SharedPromptKeys = Pick<PersonaConfig, 'system_prompt_mode' | 'append_system_prompt_file'>

/** The `Persona` fields a Persona Prompt File is built from. */
export type PromptFilePersona = Pick<Persona, 'agent' | 'name' | 'key' | 'system_prompt_mode' | 'append_system_prompt_file' | 'own_settings'>

/** Warning-array compatibility, with the exact text written for this call. */
export type LaunchPromptPreparation = readonly string[] & { readonly personaPromptText?: string }

export interface LaunchPromptContext {
  readonly verb: 'spawn' | 'resume'
  /** The plain-spawn boundary owns promotion/rollback of this preparation. */
  readonly retainSharedCandidate?: (text: string) => void
}

/**
 * One preparation's reads of server-wide Operator Prompt Files: each distinct
 * path is read at most once, and each unreadable path gives one warning line,
 * in first-read order.
 */
function serverWideReads(io: PersonaConfigFs): { read: (path: string) => string | undefined; lines: string[] } {
  const reads = new Map<string, string | undefined>()
  const lines: string[] = []
  return {
    read: (path) => {
      if (reads.has(path)) return reads.get(path)
      const text = readOperatorPromptFile(path, io)
      reads.set(path, text)
      if (text === undefined) lines.push(serverWidePromptFileUnreadableLine(path))
      return text
    },
    lines,
  }
}

function withOperatorText(text: string | undefined): string {
  return text === undefined ? TAG_DESCRIPTION : `${TAG_DESCRIPTION}\n\n${text}`
}

function sharedPromptContent(shared: SharedPromptKeys, read: (path: string) => string | undefined): string {
  const file = shared.append_system_prompt_file
  return withOperatorText(shared.system_prompt_mode === 'append' && file !== undefined ? read(file) : undefined)
}

function writePromptFile(writeFile: (path: string, content: string) => void, path: string, content: string): void {
  try {
    writeFile(path, content)
  } catch (err) {
    throw new PromptFileWriteError(path, err)
  }
}

/**
 * Check shared-output writeability without publishing speculative bytes. The
 * private temporary sibling's cleanup is attempted before AD is called and is
 * best effort; the sibling is never an argument or a retained prompt source.
 * Publication still uses durable writes.
 */
function checkSharedCandidateWrite(path: string, content: string, writeFile: (path: string, content: string) => void): void {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    try {
      if (!fs.lstatSync(path).isFile()) throw Object.assign(new Error('generated prompt is not a regular file'), { code: 'EINVAL' })
    } catch (err) {
      if (readErrnoCode(err) !== 'ENOENT') throw err
    }
    writePromptFile(writeFile, tmp, content)
  } catch (err) {
    throw new PromptFileWriteError(path, err instanceof PromptFileWriteError ? err.cause : err)
  } finally {
    try { fs.unlinkSync(tmp) } catch { /* no candidate remains after successful cleanup */ }
  }
}

/**
 * Write `persona`'s Persona Prompt File with the protected write and return
 * warning lines without logging them (the caller logs them once per Launch).
 * Without `retainSharedCandidate`, also write the Shared Prompt File before
 * the genuine resume/reuse call. A speculative plain spawn instead checks a
 * private temporary sibling and retains the composed shared candidate while
 * the live shared bytes remain unchanged. Its call boundary publishes on
 * success or an uncertain outcome after native invocation, discards on known
 * preflight refusals or local failures before invocation, and preserves the
 * coordinated retained shared value on collision. Publication respects newer
 * genuine preparations regardless of completion order.
 *
 * The Persona Prompt File holds the Tag Description, then, when the persona's
 * Effective `system_prompt_mode` is `append` and it has an Effective
 * `append_system_prompt_file`, a blank line and that file's content. With
 * Effective mode `none` no file is opened. An unreadable own file gives the
 * Tag Description only and one `personaPromptFileUnreadableLine`, never the
 * server-wide file; an unreadable inherited file gives the Tag Description
 * only and the server-wide line.
 *
 * The Shared Prompt File is built from `shared`, the applied configuration's
 * top-level keys. Each distinct server-wide path is read once, and each
 * unreadable one gives one `serverWidePromptFileUnreadableLine` whichever
 * files omit it. Lines come own-file line first, then server-wide lines in
 * first-read order.
 *
 * Throws `PromptFileWriteError` naming the file whose write failed first; the
 * other file may then be left unwritten. Deletes no file.
 */
export function preparePersonaPromptFiles(
  persona: PromptFilePersona,
  shared: SharedPromptKeys,
  stateDir: string,
  overrides: PromptFileOverrides = {},
  context: LaunchPromptContext = { verb: 'spawn' },
): string[] & LaunchPromptPreparation {
  const io: PersonaConfigFs = { ...DEFAULT_PERSONA_CONFIG_FS, ...overrides.fs }
  const writeFile = overrides.writeFile ?? writeProtectedPrompt
  const serverWide = serverWideReads(io)
  const ownLines: string[] = []
  let personaText: string | undefined
  const file = persona.append_system_prompt_file
  if (persona.system_prompt_mode === 'append' && file !== undefined) {
    if (persona.own_settings.append_system_prompt_file) {
      personaText = readOperatorPromptFile(file, io)
      if (personaText === undefined) ownLines.push(personaPromptFileUnreadableLine(persona.name, persona.key, file))
    } else {
      personaText = serverWide.read(file)
    }
  }
  const sharedContent = sharedPromptContent(shared, serverWide.read)
  const composed = withOperatorText(personaText)
  const selectText = agentProfileFor(persona.agent).prepareLaunchPromptText
  const selected = context.verb === 'spawn' && selectText
    ? selectText(composed, TAG_DESCRIPTION) : { text: composed, overflow: false }
  if (selected.overflow) ownLines.push(personaPromptFileOversizedLine(persona.name, persona.key, file!))
  writePromptFile(writeFile, personaPromptFilePath(stateDir, persona.key), selected.text)
  if (context.retainSharedCandidate) {
    checkSharedCandidateWrite(botSystemPromptPath(stateDir), sharedContent, writeFile)
    context.retainSharedCandidate(sharedContent)
  }
  else {
    writePromptFile(writeFile, botSystemPromptPath(stateDir), sharedContent)
    noteSharedPromptWrite(botSystemPromptPath(stateDir), sharedContent)
  }
  return Object.defineProperty([...ownLines, ...serverWide.lines], 'personaPromptText', { value: selected.text })
}

/**
 * Initialize the Shared Prompt File at server start only when absent. Existing
 * bytes belong to retained conversations; genuine Launch preparation still
 * refreshes them. Logs the server-wide warning line
 * through `log` (default `console.error`); throws `PromptFileWriteError` on a
 * failed write.
 */
export function writeSharedPromptFile(
  shared: SharedPromptKeys,
  stateDir: string,
  overrides: PromptFileOverrides & Partial<{ log: (line: string) => void }> = {},
): void {
  try {
    fs.lstatSync(botSystemPromptPath(stateDir))
    return
  } catch (err) {
    if (readErrnoCode(err) !== 'ENOENT') throw new PromptFileWriteError(botSystemPromptPath(stateDir), err)
  }
  const io: PersonaConfigFs = { ...DEFAULT_PERSONA_CONFIG_FS, ...overrides.fs }
  const writeFile = overrides.writeFile ?? writeProtectedPrompt
  const log = overrides.log ?? ((line: string) => console.error(line))
  const serverWide = serverWideReads(io)
  const content = sharedPromptContent(shared, serverWide.read)
  for (const line of serverWide.lines) log(line)
  writePromptFile(writeFile, botSystemPromptPath(stateDir), content)
  noteSharedPromptWrite(botSystemPromptPath(stateDir), content)
}

// ---------------------------------------------------------------------------
// The launch preparer
// ---------------------------------------------------------------------------

/** The `Persona` fields the launch preparer reads; a `Persona` fits. */
export type LaunchPromptPersona = PromptFilePersona & SupportedPersonaAgentFields

/** What `createLaunchPromptPreparer` builds the launch preparer over. */
export interface LaunchPromptPreparerDeps {
  /** The applied configuration's top-level prompt keys. Read at every call; `undefined` until the start resolved. */
  appliedConfig: () => SharedPromptKeys | undefined
  stateDir: string
  removeLegacyReplyHooks: (dirs: readonly (string | undefined)[]) => void
  /** Receives the `system-prompt-unwritable` line of a failed preparation. */
  log: (line: string) => void
  /** Passed through to `preparePersonaPromptFiles`; production passes none. */
  promptOverrides?: PromptFileOverrides
}

/** The launch preparer, with the state directory it writes both files into. */
export type LaunchPromptPreparer = ((persona: LaunchPromptPersona, context?: LaunchPromptContext) => string[] & LaunchPromptPreparation) & { readonly stateDir: string }

/**
 * The production launch preparer, installed with the session manager's
 * `setSystemPromptPreparer` by the server and both integration drivers.
 * Creating it does no I/O. Before each Launch Call it invokes retired
 * Stop-hook cleanup for the persona's configured Agent Folder only when its profile
 * requests retired Stop-hook cleanup, then prepares the Persona Prompt File
 * from the passed `persona`'s Effective prompt keys. It reads
 * `deps.appliedConfig()` at that call for shared prompt input and delegates
 * the shared-output policy, including private speculative candidates and
 * conditional publication, to `preparePersonaPromptFiles`. It returns the
 * warning lines without logging them. If prompt preparation or an injected
 * dependency throws, the factory logs one `system-prompt-unwritable` line for
 * the persona, `path=` naming the file whose write failed (else the Shared
 * Prompt File), and rethrows the same error. Production retired Stop-hook
 * cleanup handles ordinary cleanup failures internally and continues.
 *
 * The preparer carries `deps.stateDir` as its `stateDir`, which the session
 * manager's spawn params name the Persona Prompt File under, so a spawn names
 * the file this preparer writes.
 */
export function createLaunchPromptPreparer(deps: LaunchPromptPreparerDeps): LaunchPromptPreparer {
  const prepare = (persona: LaunchPromptPersona, context: LaunchPromptContext = { verb: 'spawn' }): string[] & LaunchPromptPreparation => {
    try {
      const profile = agentProfileFor(persona.agent)
      if (profile.maintenance.retiredStopHookCleanup) {
        deps.removeLegacyReplyHooks([persona[profile.agentFolder.settingKey]])
      }
      const applied = deps.appliedConfig()
      if (applied === undefined) throw new Error('persona configuration unavailable')
      return preparePersonaPromptFiles(persona, applied, deps.stateDir, deps.promptOverrides, context)
    } catch (err) {
      deps.log(promptFileFailureLine(persona.key, err, deps.stateDir))
      throw err
    }
  }
  return Object.assign(prepare, { stateDir: deps.stateDir })
}
