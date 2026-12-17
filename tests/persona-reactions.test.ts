/**
 * persona-reactions.test.ts — each persona's Reactions In Force record
 * (src/persona-reactions.ts, SR-3.1): copied two-value records, Off kept as
 * Off, the applied persona's fallback for a key with no record, isolation of
 * persona keys, replacement, forgetting one key and the reset seam, and the
 * module's import safety.
 *
 * Who records when (the start record, a Launch Call's recorded end, teardown)
 * is pinned elsewhere: the start wiring in server-startup-wiring.test.ts, the
 * Launch Call ends in launch-contract.test.ts, and the runtime timing in
 * reaction-lifecycle.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { PersonaReaction } from '../src/config.ts'
import {
  _resetReactionsInForce,
  forgetReactionsInForce,
  reactionsInForceOf,
  recordReactionsInForce,
  type ReactionsInForce,
  type ReactionsSource,
} from '../src/persona-reactions.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, LEAK_SENTINEL, sentinelInMessage } from './test-helpers/credentials.ts'
import { makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { maskLiterals, stripComments } from './test-helpers/source-audit.ts'

const MODULE_PATH = join(import.meta.dir, '..', 'src', 'persona-reactions.ts')

/** A persona's key and its two Effective reactions, the record's whole source. */
function source(key: string, queued: PersonaReaction, delivered: PersonaReaction): ReactionsSource {
  return { key, queued_ack_reaction: queued, ack_reaction: delivered }
}

/** The pair a lookup should return. */
function pair(queued: PersonaReaction, delivered: PersonaReaction): ReactionsInForce {
  return { queued_ack_reaction: queued, ack_reaction: delivered }
}

/** An applied persona's Effective reactions, as `reactionsInForceOf` reads them for a key with no record. */
const applied = (queued: PersonaReaction, delivered: PersonaReaction) => ({ queued_ack_reaction: queued, ack_reaction: delivered })

beforeEach(() => _resetReactionsInForce())
afterEach(() => _resetReactionsInForce())

describe('Reactions In Force: one copied record per persona key', () => {
  test.each<[string, PersonaReaction, PersonaReaction]>([
    ['two emoji names', 'hourglass_flowing_sand', 'eyes'],
    ['the Queued Reaction Off', false, 'eyes'],
    ['the Delivered Reaction Off', 'hourglass_flowing_sand', false],
    ['both Off', false, false],
  ])('a record of %s is returned as recorded, a frozen copy that wins over the applied persona', (_label, queued, delivered) => {
    const persona = source('alpha', queued, delivered)
    recordReactionsInForce(persona)

    // The applied persona differs on both values, so a fallback would show.
    const recorded = reactionsInForceOf('alpha', applied('applied-queued', 'applied-delivered'))
    expect(recorded).toEqual(pair(queued, delivered))
    expect(recorded!.queued_ack_reaction).toBe(queued)
    expect(recorded!.ack_reaction).toBe(delivered)
    expect(Object.keys(recorded!).sort()).toEqual(['ack_reaction', 'queued_ack_reaction'])
    expect(recorded).not.toBe(persona as unknown as ReactionsInForce)
    expect(Object.isFrozen(recorded)).toBe(true)
    // No applied persona at all: the record still answers.
    expect(reactionsInForceOf('alpha', undefined)).toBe(recorded)
  })

  test('an explicit Off stays Off: never replaced by the applied value or a default', () => {
    recordReactionsInForce(source('alpha', false, false))

    for (const fallback of [applied('hourglass_flowing_sand', 'eyes'), applied(false, false), undefined]) {
      const recorded = reactionsInForceOf('alpha', fallback)
      expect(recorded!.queued_ack_reaction).toBe(false)
      expect(recorded!.ack_reaction).toBe(false)
    }
  })

  test("mutating the caller's persona or configuration object after recording changes no recorded value", () => {
    const config = makeMultiPersonaConfig([
      { name: 'alpha', queued_ack_reaction: 'own-queued', ack_reaction: false },
      { name: 'bravo' },
    ], '/nonexistent-reactions-base', { queued_ack_reaction: 'top-queued', ack_reaction: 'top-delivered' })
    for (const persona of config.personas) recordReactionsInForce(persona)
    const [alpha, bravo] = config.personas
    const before = { alpha: reactionsInForceOf(alpha!.key, undefined), bravo: reactionsInForceOf(bravo!.key, undefined) }
    expect(before).toEqual({ alpha: pair('own-queued', false), bravo: pair('top-queued', 'top-delivered') })

    alpha!.queued_ack_reaction = 'mutated-queued'
    alpha!.ack_reaction = 'mutated-delivered'
    config.personas[1] = { ...bravo!, queued_ack_reaction: false, ack_reaction: false }
    config.queued_ack_reaction = 'mutated-top'
    config.personas.splice(0)

    expect(reactionsInForceOf(alpha!.key, alpha)).toEqual(pair('own-queued', false))
    expect(reactionsInForceOf(bravo!.key, config.personas[1])).toEqual(pair('top-queued', 'top-delivered'))
    expect(reactionsInForceOf(alpha!.key, undefined)).toBe(before.alpha)
    expect(reactionsInForceOf(bravo!.key, undefined)).toBe(before.bravo)
  })

  test('a returned record is read-only: writing to it throws and changes nothing', () => {
    recordReactionsInForce(source('alpha', 'hourglass_flowing_sand', 'eyes'))
    const recorded = reactionsInForceOf('alpha', undefined) as { queued_ack_reaction: PersonaReaction; ack_reaction: PersonaReaction }

    expect(() => { recorded.queued_ack_reaction = false }).toThrow(TypeError)
    expect(() => { recorded.ack_reaction = 'other' }).toThrow(TypeError)
    expect(reactionsInForceOf('alpha', undefined)).toEqual(pair('hourglass_flowing_sand', 'eyes'))
  })

  test('the record is keyed by the persona key alone', () => {
    recordReactionsInForce({ ...source('alpha-key', 'keyed-queued', 'keyed-delivered'), name: 'alpha' } as ReactionsSource)

    expect(reactionsInForceOf('alpha-key', undefined)).toEqual(pair('keyed-queued', 'keyed-delivered'))
    expect(reactionsInForceOf('alpha', undefined)).toBeUndefined()
  })
})

describe('Reactions In Force: a key with no record', () => {
  test.each<[string, PersonaReaction, PersonaReaction]>([
    ['two emoji names', 'applied-queued', 'applied-delivered'],
    ['the Queued Reaction Off', false, 'applied-delivered'],
    ['the Delivered Reaction Off', 'applied-queued', false],
    ['both Off', false, false],
  ])("uses the applied persona's Effective values (%s), as a frozen copy read at each call", (_label, queued, delivered) => {
    const persona = applied(queued, delivered)
    const first = reactionsInForceOf('newcomer', persona)

    expect(first).toEqual(pair(queued, delivered))
    expect(first).not.toBe(persona as unknown as ReactionsInForce)
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.keys(first!).sort()).toEqual(['ack_reaction', 'queued_ack_reaction'])
    // Nothing is recorded by a fallback: a later read takes the applied
    // persona as it is then, and the copy handed out earlier is unchanged.
    persona.queued_ack_reaction = 'later-queued'
    persona.ack_reaction = 'later-delivered'
    expect(reactionsInForceOf('newcomer', persona)).toEqual(pair('later-queued', 'later-delivered'))
    expect(first).toEqual(pair(queued, delivered))
    expect(reactionsInForceOf('newcomer', undefined)).toBeUndefined()
  })

  test('no record and no applied persona: no Reactions In Force at all', () => {
    expect(reactionsInForceOf('unknown', undefined)).toBeUndefined()
  })
})

describe('Reactions In Force: replacement, forgetting and reset', () => {
  test("two persona keys are isolated: one key's record, replacement or forgetting never touches the other's", () => {
    recordReactionsInForce(source('alpha', 'alpha-queued', 'alpha-delivered'))
    recordReactionsInForce(source('bravo', false, 'bravo-delivered'))
    const bravoRecord = reactionsInForceOf('bravo', undefined)

    expect(reactionsInForceOf('alpha', undefined)).toEqual(pair('alpha-queued', 'alpha-delivered'))
    expect(bravoRecord).toEqual(pair(false, 'bravo-delivered'))

    recordReactionsInForce(source('alpha', 'alpha-new-queued', false))
    expect(reactionsInForceOf('alpha', undefined)).toEqual(pair('alpha-new-queued', false))
    expect(reactionsInForceOf('bravo', undefined)).toBe(bravoRecord)

    forgetReactionsInForce('alpha')
    expect(reactionsInForceOf('alpha', applied('alpha-applied-queued', 'alpha-applied-delivered'))).toEqual(pair('alpha-applied-queued', 'alpha-applied-delivered'))
    expect(reactionsInForceOf('bravo', applied('bravo-applied-queued', 'bravo-applied-delivered'))).toBe(bravoRecord)
  })

  test('replacing a record keeps only the latest values; a copy handed out earlier keeps its own', () => {
    recordReactionsInForce(source('alpha', 'first-queued', 'first-delivered'))
    const first = reactionsInForceOf('alpha', undefined)
    recordReactionsInForce(source('alpha', false, 'second-delivered'))
    const second = reactionsInForceOf('alpha', undefined)

    expect(second).toEqual(pair(false, 'second-delivered'))
    expect(second).not.toBe(first)
    expect(first).toEqual(pair('first-queued', 'first-delivered'))
  })

  test("forgetting one key drops only its record, after which the applied persona's values answer; forgetting an unknown key is silent", () => {
    recordReactionsInForce(source('alpha', 'recorded-queued', 'recorded-delivered'))
    recordReactionsInForce(source('bravo', 'bravo-queued', 'bravo-delivered'))

    forgetReactionsInForce('alpha')
    expect(reactionsInForceOf('alpha', applied(false, 'applied-delivered'))).toEqual(pair(false, 'applied-delivered'))
    expect(reactionsInForceOf('alpha', undefined)).toBeUndefined()
    expect(() => forgetReactionsInForce('alpha')).not.toThrow()
    expect(() => forgetReactionsInForce('never-recorded')).not.toThrow()
    expect(reactionsInForceOf('bravo', undefined)).toEqual(pair('bravo-queued', 'bravo-delivered'))
  })

  test('the reset seam forgets every record', () => {
    for (const key of ['alpha', 'bravo', 'charlie']) recordReactionsInForce(source(key, `${key}-queued`, false))

    _resetReactionsInForce()

    for (const key of ['alpha', 'bravo', 'charlie']) {
      expect(reactionsInForceOf(key, undefined)).toBeUndefined()
      expect(reactionsInForceOf(key, applied('applied-queued', 'applied-delivered'))).toEqual(pair('applied-queued', 'applied-delivered'))
    }
  })
})

describe('Reactions In Force: a record holds two reaction values, never credentials or configuration', () => {
  test('a persona carrying credentials, paths and other settings yields a record (and a fallback copy) of its two reactions only', () => {
    const config = makeMultiPersonaConfig([
      { name: 'alpha', credentials_file: `/secret/${LEAK_SENTINEL}/credentials.json`, queued_ack_reaction: false },
    ], '/nonexistent-reactions-base', { ack_reaction: 'top-delivered' })
    const persona = Object.assign(config.personas[0]!, {
      bot_token: fakeToken(BOT_TOKEN_PREFIX, LEAK_SENTINEL),
      note: sentinelInMessage('persona note'),
    })
    recordReactionsInForce(persona)
    const recorded = reactionsInForceOf(persona.key, undefined)
    const fallback = reactionsInForceOf('newcomer', persona)

    for (const value of [recorded, fallback]) {
      expect(value).toEqual(pair(false, 'top-delivered'))
      expect(Object.keys(value!).sort()).toEqual(['ack_reaction', 'queued_ack_reaction'])
      expect(JSON.stringify(value)).not.toContain(LEAK_SENTINEL)
    }
    assertNoLeak({ recorded, fallback }, 'Reactions In Force records')
  })
})

describe('persona-reactions.ts: import-safe', () => {
  test('importing persona-reactions.ts afresh adds no unhandledRejection listener and records nothing', async () => {
    recordReactionsInForce(source('alpha', 'main-instance', 'main-instance'))
    const before = process.listenerCount('unhandledRejection')

    const fresh = await import(`../src/persona-reactions.ts?fresh=${crypto.randomUUID()}`)

    expect(process.listenerCount('unhandledRejection')).toBe(before)
    expect(fresh.reactionsInForceOf('alpha', undefined)).toBeUndefined()
    expect(reactionsInForceOf('alpha', undefined)).toEqual(pair('main-instance', 'main-instance'))
  })

  test('the module reads no environment, starts no timer, touches no file system, imports types only and nothing from agent-director', () => {
    const code = stripComments(readFileSync(MODULE_PATH, 'utf-8'))
    const executable = maskLiterals(code)
    expect(executable.match(/\bnew\s+Map\b/g)).toHaveLength(1)
    expect(executable).not.toMatch(/^(?:let|var)\s/gm)
    expect(executable).not.toMatch(/\b(?:queueMicrotask|process|globalThis|console)\b/)
    // Static, bare side-effect, dynamic and require forms of a module reference naming agent-director.
    const agentDirectorImport = /(?:from\s*|import\s*\(?\s*|require\s*\()['"][^'"]*agent-director/
    for (const form of [`import { x } from './agent-director-client.ts'`, `import './agent-director.ts'`, `await import('./agent-director-client.ts')`, `require("./agent-director")`]) {
      expect(form).toMatch(agentDirectorImport)
    }

    expect(code).not.toMatch(/process\.env|Bun\.env|import\.meta\.env/)
    expect(code).not.toMatch(/\bset(?:Timeout|Interval|Immediate)\s*\(|\bBun\.|\bfetch\s*\(/)
    expect(code).not.toMatch(/from ['"](?:node:)?fs(?:\/promises)?['"]/)
    expect(code).not.toMatch(agentDirectorImport)
    expect(code).not.toMatch(/\brequire\s*\(|\bimport\s*\(/)
    const imports = code.match(/^\s*import\b.*$/gm) ?? []
    expect(imports.length).toBeGreaterThan(0)
    expect(imports.filter(line => !/^\s*import type \{[^}]*\} from '\.\/config\.ts'$/.test(line))).toEqual([])
  })
})
