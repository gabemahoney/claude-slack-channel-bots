/** Shared appended system prompt, regenerated before launches. */
import * as fs from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  configReadFailurePredicate,
  DEFAULT_PERSONA_CONFIG_FS,
  FILE_TOO_LARGE_CODE,
  readErrnoCode,
  type PersonaConfig,
  type PersonaConfigFs,
} from './config.ts'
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

export interface BotSystemPromptDeps {
  readFile: (path: string) => string
  writeFile: (path: string, content: string) => void
  log: (line: string) => void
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

/** Throws on any write failure, even if an old readable prompt remains. No import-time I/O. */
export function prepareBotSystemPrompt(
  config: Pick<PersonaConfig, 'system_prompt_mode' | 'append_system_prompt_file'>,
  stateDir: string,
  overrides: Partial<BotSystemPromptDeps> = {},
): string {
  const d: BotSystemPromptDeps = {
    readFile: path => fs.readFileSync(path, 'utf8'),
    writeFile: writeProtectedPrompt,
    log: line => console.error(line),
    ...overrides,
  }
  let content = TAG_DESCRIPTION
  if (config.system_prompt_mode === 'append' && config.append_system_prompt_file !== undefined) {
    try {
      content += '\n\n' + d.readFile(config.append_system_prompt_file)
    } catch {
      d.log(`[slack] template: append_system_prompt_file not readable, omitting flag: ${config.append_system_prompt_file}`)
    }
  }
  const path = botSystemPromptPath(stateDir)
  d.writeFile(path, content)
  return path
}
