/** Persona and shared appended system prompts, regenerated before launches. */
import * as fs from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  configReadFailurePredicate,
  DEFAULT_PERSONA_CONFIG_FS,
  FILE_TOO_LARGE_CODE,
  readErrnoCode,
  type Persona,
  type PersonaConfig,
  type PersonaConfigFs,
} from './config.ts'
import { personaSystemPromptPath, renderPersonaRef } from './persona-identity.ts'
import { FACT_UNKNOWN, type FactUnknown } from './reload-plan.ts'
import { TAG_DESCRIPTION } from './tag-description.ts'

export const OPERATOR_PROMPT_FILE_NOT_REGULAR = 'is not a regular file'
export type OperatorPromptFileOpen =
  | { ok: true; fd: number }
  | { ok: false; problem: string | FactUnknown }

function closeOperatorPromptFile(fd: number, io: PersonaConfigFs): void {
  try { io.closeFile(fd) } catch { /* best-effort cleanup */ }
}

/** Non-blocking open followed by a regular-file check on that descriptor.
 * On success the caller owns fd and must read and close it without reopening the path. */
export function openOperatorPromptFile(path: string, fileSystem?: Partial<PersonaConfigFs>): OperatorPromptFileOpen {
  let io = DEFAULT_PERSONA_CONFIG_FS
  let fd: number | undefined
  let problem: string | FactUnknown
  try {
    io = { ...DEFAULT_PERSONA_CONFIG_FS, ...fileSystem }
    fd = io.openFile(path)
    if (io.fstatFile(fd).isFile()) return { ok: true, fd }
    problem = OPERATOR_PROMPT_FILE_NOT_REGULAR
  } catch (err) {
    const code = readErrnoCode(err)
    // The config reader reserves EFBIG for its size limit. Prompt files have no such limit.
    problem = code === undefined || code === FILE_TOO_LARGE_CODE ? FACT_UNKNOWN : configReadFailurePredicate(code)
  }
  if (fd !== undefined) closeOperatorPromptFile(fd, io)
  return { ok: false, problem }
}

/** Preview checks readability without ever reading operator text. */
export function operatorPromptFileProblem(path: string, fileSystem?: Partial<PersonaConfigFs>): string | FactUnknown | undefined {
  let io: PersonaConfigFs
  try { io = { ...DEFAULT_PERSONA_CONFIG_FS, ...fileSystem } } catch { return FACT_UNKNOWN }
  const opened = openOperatorPromptFile(path, io)
  if (!opened.ok) return opened.problem
  closeOperatorPromptFile(opened.fd, io)
  return undefined
}

export const BOT_SYSTEM_PROMPT_FILENAME = 'bot-system-prompt.md'
export function botSystemPromptPath(stateDir: string): string {
  return join(stateDir, BOT_SYSTEM_PROMPT_FILENAME)
}

type PromptConfig = Pick<PersonaConfig, 'system_prompt_mode' | 'append_system_prompt_file'>

export interface SystemPromptFileDeps {
  fileSystem: Partial<PersonaConfigFs>
  writeFile: (path: string, content: string) => void
}

export interface BotSystemPromptDeps extends SystemPromptFileDeps {
  log: (line: string) => void
}

function promptLogText(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]/g, ' ')
}

export function buildOwnPromptFileWarning(persona: Pick<Persona, 'name' | 'key'>, path: string): string {
  const ref = renderPersonaRef(persona.name, persona.key)
  return promptLogText(`[slack] system prompt: persona ${ref} append_system_prompt_file not readable; its persona prompt file holds the tag description only: ${path}`)
}

export function buildServerPromptFileWarning(path: string): string {
  return promptLogText(`[slack] template: append_system_prompt_file not readable, omitting flag: ${path}`)
}

/** Read the checked descriptor without the config reader's default byte limit. */
function readOperatorPromptFile(path: string, fileSystem?: Partial<PersonaConfigFs>): string | undefined {
  try {
    const io = { ...DEFAULT_PERSONA_CONFIG_FS, ...fileSystem }
    const opened = openOperatorPromptFile(path, io)
    if (!opened.ok) return undefined
    try {
      return io.readFileFd(opened.fd, Infinity).toString('utf8')
    } finally {
      closeOperatorPromptFile(opened.fd, io)
    }
  } catch {
    return undefined
  }
}

/** Share even a failed read within one call. An explicit own path can equal
 * the server path, but the two warnings still describe different omissions. */
function createPromptComposer(fileSystem: Partial<PersonaConfigFs> | undefined, warn: (line: string) => void) {
  const reads = new Map<string, string | undefined>()
  const warnedServerPaths = new Set<string>()
  return (config: PromptConfig, owner?: Persona): string => {
    const path = config.append_system_prompt_file
    if (config.system_prompt_mode !== 'append' || path === undefined) return TAG_DESCRIPTION
    if (!reads.has(path)) reads.set(path, readOperatorPromptFile(path, fileSystem))
    const text = reads.get(path)
    if (text !== undefined) return TAG_DESCRIPTION + '\n\n' + text
    if (owner) {
      warn(buildOwnPromptFileWarning(owner, path))
    } else if (!warnedServerPaths.has(path)) {
      warnedServerPaths.add(path)
      warn(buildServerPromptFileWarning(path))
    }
    return TAG_DESCRIPTION
  }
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

/** Never carry the filesystem error's message, temporary path or cause. */
export class SystemPromptWriteError extends Error {
  readonly code: string | undefined

  constructor(readonly path: string, error: unknown) {
    super('Could not write system prompt file')
    this.code = readErrnoCode(error)
  }
}

function writePrompt(path: string, content: string, writeFile = writeProtectedPrompt): void {
  try {
    writeFile(path, content)
  } catch (err) {
    throw new SystemPromptWriteError(path, err)
  }
}

/** Both writes must succeed before launch. A confirmed edit can separate
 * the captured Persona's inherited path from the currently applied one. */
export function preparePersonaSystemPrompts(
  persona: Persona,
  appliedPromptConfig: PromptConfig,
  stateDir: string,
  overrides: Partial<SystemPromptFileDeps> = {},
): readonly string[] {
  const path = personaSystemPromptPath(stateDir, persona.key)
  const warnings: string[] = []
  const compose = createPromptComposer(overrides.fileSystem, line => warnings.push(line))
  const personal = compose(persona, persona.own_settings.append_system_prompt_file ? persona : undefined)
  const shared = compose(appliedPromptConfig)
  writePrompt(path, personal, overrides.writeFile)
  writePrompt(botSystemPromptPath(stateDir), shared, overrides.writeFile)
  return warnings
}

/** At server start only the shared file is needed and warnings are immediate. */
export function prepareBotSystemPrompt(
  config: PromptConfig,
  stateDir: string,
  overrides: Partial<BotSystemPromptDeps> = {},
): string {
  const compose = createPromptComposer(overrides.fileSystem, overrides.log ?? (line => console.error(line)))
  const path = botSystemPromptPath(stateDir)
  writePrompt(path, compose(config), overrides.writeFile)
  return path
}
