/**
 * jsonl-safeguard-wiring.test.ts — Static audit of the start-time passes in
 * src/server.ts (regression guard).
 *
 * The fix is a NEW module whose value is realised only if main actually
 * invokes it BEFORE the resume path (the start bring-up, which runs
 * startupSessionManager) that silently deletes+fresh-spawns on
 * ErrJsonlMissing. If the call is dropped or reordered, the preventative
 * warning never fires and every bot can lose memory silently — exactly the
 * 2026-09-20 incident.
 *
 * widens the audit to every start-time pass: the trust patch, the
 * legacy-hook cleanup and the JSONL safeguard all run over the applied persona
 * config before the per-persona bring-up, the agent-director
 * template install takes no persona config and runs after the start
 * resolution sets the applied config, and the session manager's
 * pre-launch trust patcher is installed before anything can launch (the
 * persona Slack connections, Bun.serve, initRestart, the per-persona bring-up).
 *
 * routes the start through the reload controller: main resolves
 * the start (`const start = reload.resolveStart()`), sets the applied config
 * from it (`personaConfig = start.config`, the last-applied record's at a start
 * from the record, never the edited config file), and requests the bring-up
 * with `reload.runStartBringUp()`, which runs the controller's lifecycle
 * `startBringUp` (`startupSessionManager` over the config the controller
 * hands it). So every pass must come after that assignment and before that
 * invocation; `startupSessionManager`'s text now sits in the controller's
 * construction, above the passes, and is no ordering anchor (that its
 * argument is the controller's applied config is pinned in
 * tests/server-startup-wiring.test.ts). removes the pre-launch
 * reply guard; startup and launches remove only legacy settings entries.
 *
 * The launch preparer is built by createLaunchPromptPreparer
 * (src/bot-system-prompt.ts, whose behaviour tests/launch-prompt-preparer.test.ts
 * covers as a unit); server.ts only installs it, over the reload controller's
 * applied config and the legacy-reply-hook-cleanup import, and writes the
 * Shared Prompt File once from the start's applied config before the bring-up.
 * This file audits that installation and ordering, not the preparer's body.
 *
 * Why a static audit: main() cannot run in a unit test (the agent-director
 * startup gate, a real port, real Slack connections). Positions and arguments
 * are read from the source with every comment stripped, and anchor on names,
 * never on line numbers or whole lines.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  balancedAfter,
  callArguments,
  importSource,
  indicesOf,
  insideMain,
  loadedConfigName,
  mainBody,
  onlyCallArguments,
  objectProperties,
  splitTopLevel,
  startResolution,
  stripComments,
} from './test-helpers/source-audit.ts'

const SERVER_SRC = readFileSync(fileURLToPath(new URL('../src/server.ts', import.meta.url)), 'utf-8')

/** server.ts with every comment removed (see stripComments). */
const SERVER_CODE = stripComments(SERVER_SRC)

/** Offsets of every call of `name` in code (`name(`, whatever its argument). */
function callsOf(name: string): number[] {
  return indicesOf(new RegExp(`\\b${name}\\s*\\(`, 'g'), SERVER_CODE)
}

/** The first argument (trimmed source text) of every call of `name` in code. */
function firstArgsOf(name: string): string[] {
  return [...SERVER_CODE.matchAll(new RegExp(`\\b${name}\\s*\\(\\s*([^,)]*)`, 'g'))].map((m) => m[1]!.trim())
}

/** Offset of the first code call of `name`; fails the test if there is none. */
function firstCallOf(name: string): number {
  const calls = callsOf(name)
  expect(calls.length).toBeGreaterThan(0)
  return calls[0]!
}

/**
 * Offset of the start bring-up request in main(): `<controller>.runStartBringUp(`
 * (the one call; startResolution throws otherwise). Fails unless it is inside
 * main().
 */
function startBringUpAt(): number {
  const { bringUpAt } = startResolution(SERVER_CODE)
  expect(insideMain(SERVER_CODE, bringUpAt)).toBe(true)
  return bringUpAt
}

/** Every start-time pass that must run after the start resolution sets the applied config. */
const START_PASSES = [
  'installSlackChannelBotTemplate',
  'runJsonlPersistenceSafeguard',
] as const

describe('server.ts wires the JSONL-persistence safeguard', () => {
  test('passes the restart module\'s live shutdown query to the per-persona safeguard', () => {
    const args = splitTopLevel(onlyCallArguments(SERVER_CODE, 'runJsonlPersistenceSafeguard'))
    expect(args).toHaveLength(3)
    const safeguard = objectProperties(args[2]!)
    const restartArgs = splitTopLevel(onlyCallArguments(SERVER_CODE, 'initRestart'))
    const restart = objectProperties(restartArgs[0]!)
    const query = safeguard.get('isShuttingDown')
    expect(query).toMatch(/^\(\) => \w+$/)
    expect(query).toBe(restart.get('isShuttingDown'))
  })

  test('imports runJsonlPersistenceSafeguard from the safeguard module', () => {
    // The import regex subsumes a bare `toContain` name check.
    expect(SERVER_SRC).toMatch(
      /import\s*\{[^}]*runJsonlPersistenceSafeguard[^}]*\}\s*from\s*['"]\.\/jsonl-persistence-check\.ts['"]/,
    )
  })

  test('calls the safeguard in main() BEFORE the start bring-up (the resume/wipe path)', () => {
    const safeguardIdx = SERVER_CODE.indexOf('runJsonlPersistenceSafeguard(')
    // safeguardIdx > -1 proves the call exists (subsumes a separate "is called"
    // test); startBringUpAt() anchors the ordering on the bring-up request in
    // main(); safeguard must precede resume.
    expect(safeguardIdx).toBeGreaterThan(mainBody(SERVER_CODE)[0])
    expect(safeguardIdx).toBeLessThan(startBringUpAt())
  })
})

describe('server.ts runs every start-time pass over the applied personas', () => {
  test.each(['runJsonlPersistenceSafeguard'])(
    'every %s call comes BEFORE the start bring-up (`<controller>.runStartBringUp()` in main())',
    (pass) => {
      const passCalls = callsOf(pass)
      const bringUp = startBringUpAt()
      expect(passCalls.length).toBeGreaterThan(0)
      for (const p of passCalls) expect(p).toBeLessThan(bringUp)
    },
  )

  test.each([...START_PASSES])(
    'every %s call comes AFTER the start resolution sets the applied config (`<loaded> = <outcome>.config`)',
    (pass) => {
      const { assignAt } = startResolution(SERVER_CODE)
      const passCalls = callsOf(pass)
      expect(passCalls.length).toBeGreaterThan(0)
      for (const p of passCalls) expect(p).toBeGreaterThan(assignAt)
    },
  )

  test('runJsonlPersistenceSafeguard takes exactly the loaded persona config', () => {
    const loaded = loadedConfigName(SERVER_CODE)
    const args = firstArgsOf('runJsonlPersistenceSafeguard')
    expect(args.length).toBeGreaterThan(0)
    for (const arg of args) expect(arg).toBe(loaded)
  })
})

test('AD owns pre-trust: server installs no native trust writer', () => {
  expect(SERVER_CODE).not.toMatch(/\b(?:trustBootstrap|trustPatchPersona|setPreLaunchTrustPatcher)\b/)
})

describe('server.ts removes legacy hooks without installing a pre-launch hook', () => {
  test('cleans only supported loaded personas before bring-up', () => {
    const loaded = loadedConfigName(SERVER_CODE)
    const calls = callsOf('removeLegacyReplyHooks')
    expect(calls).toHaveLength(1)
    expect(SERVER_CODE).toContain(`const legacyHookPersonas = ${loaded}.personas.filter(isSupportedPersona)\n    .filter(persona => agentProfileFor(persona.agent).maintenance.retiredStopHookCleanup)`)
    expect(splitTopLevel(callArguments(SERVER_CODE, calls[0]!))).toEqual(['legacyHookPersonas.map(persona => persona[agentProfileFor(persona.agent).agentFolder.settingKey])'])
    expect(calls[0]).toBeLessThan(startBringUpAt())
    expect(SERVER_CODE).not.toMatch(/\b(?:setPreLaunchReplyGuard|preLaunchReplyGuard|stopHookBootstrap)\s*\(/)
  })

  test('installs the one launch preparer, createLaunchPromptPreparer over the reload controller\'s applied config', () => {
    const installAt = callsOf('setSystemPromptPreparer')
    expect(installAt).toHaveLength(1)
    expect(insideMain(SERVER_CODE, installAt[0]!)).toBe(true)
    const installed = splitTopLevel(callArguments(SERVER_CODE, installAt[0]!))
    expect(installed).toHaveLength(1)
    // The whole argument is the factory call: no arrow, function or wrapper around it.
    expect(installed[0]).toMatch(/^createLaunchPromptPreparer\s*\(/)
    expect(balancedAfter(installed[0]!, 0, '(', ')')[1]).toBe(installed[0]!.length - 1)
    expect(importSource(SERVER_CODE, 'createLaunchPromptPreparer')).toBe('./bot-system-prompt.ts')
    const { controller, loaded } = startResolution(SERVER_CODE)
    const appliedConfig = preparerProps().get('appliedConfig')
    expect(appliedConfig).toBe(`() => ${controller}.applied()?.config`)
    expect(appliedConfig).not.toMatch(new RegExp(`\\b${loaded}\\b`))
  })

  test('the launch preparer\'s removeLegacyReplyHooks is the legacy-reply-hook-cleanup import itself', () => {
    expect(preparerProps().get('removeLegacyReplyHooks')).toBe('removeLegacyReplyHooks')
    expect(importSource(SERVER_CODE, 'removeLegacyReplyHooks')).toBe('./legacy-reply-hook-cleanup.ts')
    // No local binding shadows the import.
    expect(SERVER_CODE).not.toMatch(/\b(?:const|let|var|function)\s+removeLegacyReplyHooks\b/)
  })

  test('the launch preparer writes under the server state directory the start write uses, and logs only to console.error', () => {
    const props = preparerProps()
    expect([...props.keys()].sort()).toEqual(['appliedConfig', 'log', 'removeLegacyReplyHooks', 'stateDir'])
    expect(SERVER_CODE).toMatch(/^const\s+STATE_DIR\s*=\s*resolveServerStateDir\s*\(\s*\)/m)
    const startWrite = splitTopLevel(onlyCallArguments(SERVER_CODE, 'writeSharedPromptFile'))
    expect(startWrite).toHaveLength(2)
    expect(startWrite[1]).toBe('STATE_DIR')
    expect(props.get('stateDir')).toBe(startWrite[1])
    expect(props.get('log')).toMatch(/^\(?\s*(\w+)\s*\)?\s*=>\s*console\.error\(\s*\1\s*\)$/)
  })

  test('holds no preparer body of its own', () => {
    // The factory is called only as setSystemPromptPreparer's argument.
    expect(callsOf('createLaunchPromptPreparer')).toHaveLength(1)
    expect(callsOf('preparePersonaPromptFiles')).toEqual([])
    expect(SERVER_CODE).not.toMatch(/\bprepare(?:BotSystemPrompt|SystemPrompt)\b/)
  })

  test('initializes a missing Shared Prompt File at start from the start\'s applied config, after the start assignment and before the bring-up', () => {
    const { outcome, assignAt } = startResolution(SERVER_CODE)
    const writeAt = callsOf('writeSharedPromptFile')
    expect(writeAt).toHaveLength(1)
    expect(importSource(SERVER_CODE, 'writeSharedPromptFile')).toBe('./bot-system-prompt.ts')
    expect(splitTopLevel(callArguments(SERVER_CODE, writeAt[0]!))[0]).toBe(`${outcome}.config`)
    expect(writeAt[0]).toBeGreaterThan(assignAt)
    expect(writeAt[0]).toBeLessThan(startBringUpAt())
  })
})

/** The properties of the one `createLaunchPromptPreparer({ … })` call's object argument. */
function preparerProps(): Map<string, string> {
  const args = splitTopLevel(onlyCallArguments(SERVER_CODE, 'createLaunchPromptPreparer'))
  expect(args).toHaveLength(1)
  return objectProperties(args[0]!)
}
