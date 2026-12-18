/**
 * launch-prompt-preparer.test.ts — Unit cases of `createLaunchPromptPreparer`
 * (src/bot-system-prompt.ts), the one production launch preparer the server
 * and both integration drivers install.
 *
 * Each case builds the factory over stub dependencies (a recording
 * `removeLegacyReplyHooks` and `log`, an `appliedConfig` the case controls, a
 * temp state directory, and `promptOverrides.writeFile` where a write must
 * fail) and calls the returned preparer directly: no launch, no harness. The
 * two-file content rules belong to tests/bot-system-prompt.test.ts; these
 * cases pin what the factory adds over `preparePersonaPromptFiles`: the
 * applied configuration read at each call (SR-4.5), the fail-closed
 * `system-prompt-unwritable` line and rethrow (SR-4.7), the legacy cleanup of
 * the passed persona, warning lines returned rather than logged (SR-4.8), and
 * no I/O before the first call. How server.ts installs it is audited in
 * tests/jsonl-safeguard-wiring.test.ts.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  botSystemPromptPath,
  createLaunchPromptPreparer,
  personaPromptFileUnreadableLine,
  PromptFileWriteError,
  serverWidePromptFileUnreadableLine,
  type LaunchPromptPersona,
  type LaunchPromptPreparerDeps,
  type SharedPromptKeys,
} from '../src/bot-system-prompt.ts'
import { SYSTEM_PROMPT_UNWRITABLE, buildDeliveryDiagnostic } from '../src/persona-diagnostics.ts'
import { personaPromptFilePath } from '../src/persona-identity.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import { LEAK_SENTINEL, assertNoLeak, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import { makeMultiPersonaConfig, type PersonaSpec } from './test-helpers/persona-config.ts'

let base: string
let stateDir: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'launch-prompt-preparer-'))
  stateDir = mkdtempSync(join(base, 'state-'))
})
afterEach(() => { rmSync(base, { recursive: true, force: true }) })

/** The recorded calls of the preparer's injected dependencies. */
interface Recorded {
  cleanups: (readonly (string | undefined)[])[]
  logs: string[]
  appliedReads: number
}

/** A preparer over recording stubs; `applied` answers each `appliedConfig()` read. */
function preparerWith(
  applied: () => SharedPromptKeys | undefined,
  extra: Partial<LaunchPromptPreparerDeps> = {},
): { prepare: (persona: LaunchPromptPersona) => string[]; recorded: Recorded } {
  const recorded: Recorded = { cleanups: [], logs: [], appliedReads: 0 }
  const prepare = createLaunchPromptPreparer({
    appliedConfig: () => {
      recorded.appliedReads++
      return applied()
    },
    stateDir,
    removeLegacyReplyHooks: (dirs) => { recorded.cleanups.push([...dirs]) },
    log: (line) => { recorded.logs.push(line) },
    ...extra,
  })
  return { prepare, recorded }
}

/** Resolved personas `alpha` and `beta`, each with its own claude_config_dir; `specs` adds to each. */
function personas(specs: [Extract<PersonaSpec, { agent?: 'claude' }>, Extract<PersonaSpec, { agent?: 'claude' }>] = [{}, {}], top: Partial<SharedPromptKeys> = {}): [LaunchPromptPersona, LaunchPromptPersona] {
  const config = makeMultiPersonaConfig(
    [
      { name: 'alpha', claude_config_dir: join(base, 'claude-alpha'), ...specs[0] },
      { name: 'beta', claude_config_dir: join(base, 'claude-beta'), ...specs[1] },
    ],
    base,
    top,
  )
  return [config.personas[0]!, config.personas[1]!]
}

/** An Operator Prompt File under `base` holding `text`. */
function operatorFile(name: string, text: string): string {
  const path = join(base, name)
  writeFileSync(path, text)
  return path
}

/** An error as a failed write throws it: an errno-style `code`. */
function writeError(code: string): Error & { code: string } {
  return Object.assign(new Error(`write failed (${code})`), { code })
}

/** The protected write's stand-in: fails `failPath` with `error`, writes every other path. */
function failingWrite(failPath: string, error: Error): (path: string, content: string) => void {
  return (path, content) => {
    if (path === failPath) throw error
    writeFileSync(path, content)
  }
}

describe('createLaunchPromptPreparer reads the applied configuration at each call (SR-4.5)', () => {
  test('the Shared Prompt File follows a change of the applied top-level keys between two calls', () => {
    const first = operatorFile('first.md', 'FIRST top-level prompt')
    const second = operatorFile('second.md', 'SECOND top-level prompt')
    let applied: SharedPromptKeys = { system_prompt_mode: 'append', append_system_prompt_file: first }
    const { prepare, recorded } = preparerWith(() => applied)
    const [alpha] = personas()

    prepare(alpha)
    expect(readFileSync(botSystemPromptPath(stateDir), 'utf8')).toBe(`${TAG_DESCRIPTION}\n\nFIRST top-level prompt`)

    applied = { system_prompt_mode: 'append', append_system_prompt_file: second }
    prepare(alpha)
    expect(readFileSync(botSystemPromptPath(stateDir), 'utf8')).toBe(`${TAG_DESCRIPTION}\n\nSECOND top-level prompt`)

    applied = { system_prompt_mode: 'none', append_system_prompt_file: second }
    prepare(alpha)
    expect(readFileSync(botSystemPromptPath(stateDir), 'utf8')).toBe(TAG_DESCRIPTION)
    // One read per call, none at creation.
    expect(recorded.appliedReads).toBe(3)
    expect(recorded.logs).toEqual([])
  })

  test('no applied configuration yet: throws, logs one system-prompt-unwritable line naming the Shared Prompt File, writes no file', () => {
    const { prepare, recorded } = preparerWith(() => undefined)
    const [alpha] = personas()

    expect(() => prepare(alpha)).toThrow()
    const sharedPath = botSystemPromptPath(stateDir)
    // An independent literal, and the builder.
    expect(recorded.logs).toEqual([`[slack] system-prompt-unwritable: persona=${alpha.key} path=${JSON.stringify(sharedPath)} code=unknown`])
    expect(recorded.logs).toEqual([buildDeliveryDiagnostic(SYSTEM_PROMPT_UNWRITABLE, alpha.key, `path=${JSON.stringify(sharedPath)} code=unknown`)])
    expect(readdirSync(stateDir)).toEqual([])
    assertNoLeak(recorded.logs)
  })
})

describe('a failed write fails the call closed (SR-4.7)', () => {
  // Exercise the real writer's error wrapper and the preparer's diagnostic together.
  const privateText = 'private operator instruction'
  const injected = () => Object.assign(new Error(`${privateText} ${sentinelInMessage('prompt-write')}`),
    { path: LEAK_SENTINEL, cause: LEAK_SENTINEL })
  test.each([
    ['safe persona errno', 'persona', () => Object.assign(injected(), { code: 'EACCES' }), 'EACCES'],
    ['safe shared errno', 'shared', () => Object.assign(injected(), { code: 'ENOSPC' }), 'ENOSPC'],
    ['unsafe errno', 'persona', () => Object.assign(injected(), { code: 'EIO ' + sentinelInMessage('code') }), undefined],
    ['no errno', 'persona', injected, undefined],
    ['throwing errno getter', 'persona', () => Object.defineProperty(injected(), 'code', {
      get() { throw Object.assign(injected(), { code: 'EIO' }) },
    }), undefined],
  ] as const)('%s: the failed write exposes only the target and safe code in the error and diagnostic', (_label, target, error, code) => {
    const file = operatorFile('operator.md', privateText)
    const shared = { system_prompt_mode: 'append' as const, append_system_prompt_file: file }
    const [, beta] = personas([{}, {}], shared)
    const failPath = target === 'persona' ? personaPromptFilePath(stateDir, beta.key) : botSystemPromptPath(stateDir)
    const { prepare, recorded } = preparerWith(() => shared, {
      promptOverrides: { writeFile: failingWrite(failPath, error()) },
    })

    let thrown: unknown
    try { prepare(beta) } catch (err) { thrown = err }
    assertNoLeak({ logs: recorded.logs, thrown, files: writtenFile(stateDir) })
    expect(JSON.stringify([recorded.logs, thrown]).includes(privateText)).toBe(false)
    expect(thrown).toBeInstanceOf(PromptFileWriteError)
    expect(thrown).toMatchObject({ path: failPath, code, message: 'Could not write system prompt file' })
    expect(thrown).not.toHaveProperty('cause')
    const detail = `path=${JSON.stringify(failPath)} code=${code ?? 'unknown'}`
    expect(recorded.logs).toEqual([`[slack] system-prompt-unwritable: persona=${beta.key} ${detail}`])
    expect(recorded.logs).toEqual([buildDeliveryDiagnostic(SYSTEM_PROMPT_UNWRITABLE, beta.key, detail)])
  })

  test('any other failure (here the cleanup) rethrows that very error object, logged against the Shared Prompt File', () => {
    const failure = writeError('EPERM')
    const [alpha] = personas()
    const { prepare, recorded } = preparerWith(
      () => ({ system_prompt_mode: 'append' }),
      { removeLegacyReplyHooks: () => { throw failure } },
    )

    let thrown: unknown
    try {
      prepare(alpha)
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBe(failure)
    const sharedPath = botSystemPromptPath(stateDir)
    expect(recorded.logs).toEqual([buildDeliveryDiagnostic(SYSTEM_PROMPT_UNWRITABLE, alpha.key, `path=${JSON.stringify(sharedPath)} code=EPERM`)])
    expect(readdirSync(stateDir)).toEqual([])
  })
})

describe('legacy reply-hook cleanup', () => {
  test('removeLegacyReplyHooks is called once per call with exactly the passed persona\'s claude_config_dir', () => {
    const { prepare, recorded } = preparerWith(() => ({ system_prompt_mode: 'append' }))
    const [alpha, beta] = personas()
    expect(alpha.claude_config_dir).not.toBe(beta.claude_config_dir)

    prepare(beta)
    expect(recorded.cleanups).toEqual([[beta.claude_config_dir]])
    prepare(alpha)
    expect(recorded.cleanups).toEqual([[beta.claude_config_dir], [alpha.claude_config_dir]])
  })
})

describe('warning lines are returned, not logged (SR-4.8)', () => {
  test('an unreadable own append_system_prompt_file: the own-file line is returned and log gets nothing', () => {
    const missing = join(base, 'missing-own.md')
    const [alpha] = personas([{ system_prompt_mode: 'append', append_system_prompt_file: missing }, {}])
    expect(alpha.own_settings.append_system_prompt_file).toBe(true)
    const { prepare, recorded } = preparerWith(() => ({ system_prompt_mode: 'none' }))

    const lines = prepare(alpha)
    expect(lines).toEqual([personaPromptFileUnreadableLine(alpha.name, alpha.key, missing)])
    expect(recorded.logs).toEqual([])
    assertNoLeak(lines)
  })

  test('an unreadable server-wide append_system_prompt_file: its one line is returned and log gets nothing', () => {
    const missing = join(base, 'missing-top.md')
    const top: SharedPromptKeys = { system_prompt_mode: 'append', append_system_prompt_file: missing }
    const [alpha] = personas(undefined, top)
    expect(alpha.own_settings.append_system_prompt_file).toBe(false)
    const { prepare, recorded } = preparerWith(() => top)

    const lines = prepare(alpha)
    // Inherited by the persona and named by the Shared Prompt File: one line.
    expect(lines).toEqual([serverWidePromptFileUnreadableLine(missing)])
    expect(recorded.logs).toEqual([])
    assertNoLeak(lines)
  })
})

describe('no I/O at import or creation', () => {
  test('a fresh import of the module and creating the preparer call no dependency and touch no file', async () => {
    const watched = [stateDir, process.env.HOME, process.env.SLACK_STATE_DIR].filter((d): d is string => d !== undefined)
    const listing = (): Record<string, string[] | null> =>
      Object.fromEntries(watched.map((d) => {
        try {
          return [d, readdirSync(d).sort()]
        } catch {
          return [d, null]
        }
      }))
    const before = listing()
    const fresh = (await import(`../src/bot-system-prompt.ts?launch-prompt-preparer-import=${Date.now()}`)) as typeof import('../src/bot-system-prompt.ts')
    expect(fresh.createLaunchPromptPreparer).not.toBe(createLaunchPromptPreparer)

    const called: string[] = []
    const prepare = fresh.createLaunchPromptPreparer({
      appliedConfig: () => {
        called.push('appliedConfig')
        return { system_prompt_mode: 'append' }
      },
      stateDir,
      removeLegacyReplyHooks: () => { called.push('removeLegacyReplyHooks') },
      log: () => { called.push('log') },
      promptOverrides: { writeFile: (path, content) => { called.push('writeFile'); writeFileSync(path, content) } },
    })
    expect(called).toEqual([])
    expect(listing()).toEqual(before)
    expect(readdirSync(stateDir)).toEqual([])

    // The stubs are live: the first call reaches them.
    const [alpha] = personas()
    prepare(alpha)
    expect(called).toEqual(['removeLegacyReplyHooks', 'appliedConfig', 'writeFile', 'writeFile'])
  })
})
