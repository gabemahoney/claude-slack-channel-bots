/**
 * tests/reactions-in-force.test.ts — each persona's Reactions In Force
 * (src/reactions-in-force.ts): the record set, replaced and forgotten per
 * key, the one lookup (`reactionsInForceOf`) over the record and the applied
 * persona, the reset seam, the module's import safety (SR-3.1), and the
 * source check that no delivery, take-in, reply-reminder, lost-message
 * recovery or delivery-notice module reads a reaction setting (SR-3.7).
 * Each Launch Call's record is tests/session-manager.test.ts's.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Persona } from '../src/config.ts'
import {
  _resetReactionsInForce,
  forgetReactionsInForce,
  reactionsInForceOf,
  recordReactionsInForce,
  type ReactionsInForce,
} from '../src/reactions-in-force.ts'
import { maskLiterals, runtimeSpecifiers, stripComments, wholeWord } from './test-helpers/source-audit.ts'

afterEach(() => {
  _resetReactionsInForce()
})

const SRC_DIR = join(import.meta.dir, '..', 'src')

/** Persona A's first record: an emoji Queued Reaction, the Delivered Reaction Off. */
const A_FIRST: ReactionsInForce = { queued_ack_reaction: 'eyes', ack_reaction: false }
/** Persona A's replacing record: the Queued Reaction Off, an emoji Delivered Reaction. */
const A_REPLACED: ReactionsInForce = { queued_ack_reaction: false, ack_reaction: 'white_check_mark' }
/** Persona B's record. */
const B_RECORD: ReactionsInForce = { queued_ack_reaction: 'hourglass', ack_reaction: 'tada' }

/** An applied persona for `key` carrying `reactions` and other `Persona` fields the record must not keep. */
function appliedWith(key: string, reactions: ReactionsInForce): Pick<Persona, 'key' | 'name' | 'working_directory' | 'queued_ack_reaction' | 'ack_reaction'> {
  return { key, name: `Persona ${key}`, working_directory: `/work/${key}`, ...reactions }
}

describe('the Reactions In Force record, per persona key', () => {
  test('a record is set from the Persona\'s two Effective reactions only, and replaced by the next record for the key', () => {
    recordReactionsInForce(appliedWith('a', A_FIRST))
    expect(reactionsInForceOf('a', undefined)).toStrictEqual(A_FIRST)

    recordReactionsInForce(appliedWith('a', A_REPLACED))
    expect(reactionsInForceOf('a', undefined)).toStrictEqual(A_REPLACED)
  })

  test('a record is kept per key: recording, replacing or forgetting one persona\'s leaves another\'s as it was', () => {
    recordReactionsInForce({ key: 'b', ...B_RECORD })
    const bRecord = reactionsInForceOf('b', undefined)

    recordReactionsInForce({ key: 'a', ...A_FIRST })
    recordReactionsInForce({ key: 'a', ...A_REPLACED })
    expect(reactionsInForceOf('b', undefined)).toBe(bRecord)

    forgetReactionsInForce('a')
    expect(reactionsInForceOf('a', undefined)).toBeUndefined()
    expect(reactionsInForceOf('b', undefined)).toBe(bRecord)
    expect(bRecord).toStrictEqual(B_RECORD)
  })

  test('forgetting a key with no record is silent and changes no other record', () => {
    recordReactionsInForce({ key: 'b', ...B_RECORD })
    const bRecord = reactionsInForceOf('b', undefined)

    expect(() => forgetReactionsInForce('a')).not.toThrow()
    forgetReactionsInForce('a')

    expect(reactionsInForceOf('a', undefined)).toBeUndefined()
    expect(reactionsInForceOf('b', undefined)).toBe(bRecord)
  })

  test('_resetReactionsInForce() leaves no record for any key', () => {
    recordReactionsInForce({ key: 'a', ...A_FIRST })
    recordReactionsInForce({ key: 'b', ...B_RECORD })

    _resetReactionsInForce()

    expect(reactionsInForceOf('a', undefined)).toBeUndefined()
    expect(reactionsInForceOf('b', undefined)).toBeUndefined()
  })
})

describe('reactionsInForceOf: the record, else the applied persona\'s Effective values, else undefined', () => {
  test('a kept record answers over an applied persona carrying different values', () => {
    recordReactionsInForce({ key: 'a', ...A_FIRST })

    expect(reactionsInForceOf('a', appliedWith('a', A_REPLACED))).toStrictEqual(A_FIRST)
  })

  test.each([
    ['emoji names', B_RECORD],
    ['the Queued Reaction Off', A_REPLACED],
    ['the Delivered Reaction Off', A_FIRST],
    ['both Off', { queued_ack_reaction: false, ack_reaction: false }],
  ] as const)('with no record, the applied persona\'s Effective values (%s), exactly the two reactions', (_what, reactions) => {
    expect(reactionsInForceOf('a', appliedWith('a', reactions))).toStrictEqual(reactions)
  })

  test('a lookup from the applied persona records nothing: the key still has no record afterwards', () => {
    reactionsInForceOf('a', appliedWith('a', B_RECORD))

    expect(reactionsInForceOf('a', undefined)).toBeUndefined()
  })

  test('with neither a record nor an applied persona: undefined, also when another key has a record', () => {
    recordReactionsInForce({ key: 'b', ...B_RECORD })

    expect(reactionsInForceOf('a', undefined)).toBeUndefined()
  })
})

describe('src/reactions-in-force.ts is import-safe', () => {
  const code = maskLiterals(stripComments(readFileSync(join(SRC_DIR, 'reactions-in-force.ts'), 'utf-8')))

  test('it loads no module at run time: its only import is type-only', () => {
    expect(runtimeSpecifiers(code)).toEqual([])
  })

  test('it names no timer, process, file, network or console call, and keeps its state in one module-level Map', () => {
    expect(code.match(/\b(?:setTimeout|setInterval|setImmediate|queueMicrotask|process|Bun|fetch|require|globalThis|console)\b/g)).toBeNull()
    expect(code.match(/\bnew\s+Map\b/g)).toHaveLength(1)
    expect(code.match(/^(?:let|var)\s/gm)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// SR-3.7: no delivery, take-in, reply-reminder, lost-message recovery or
// delivery-notice module reads a reaction setting. A deny-list of the files
// named here, not a glob over `src/delivery-*`: a module added later is not
// swept in, and src/delivery-queue.ts (the journal field and
// `rememberQueuedReaction`) is not on it.
// ---------------------------------------------------------------------------

/** The modules that must name no reaction setting. */
const NO_REACTION_READER_FILES: readonly string[] = [
  'delivery-engine.ts',
  'delivery-intake.ts',
  'delivery-decision.ts',
  'delivery-notices.ts',
  'delivery-lifecycle.ts',
  'delivery-policy.ts',
  'delivery-receipt.ts',
  'delivery-ad-scope.ts',
  'delivery-constants.ts',
  'reply-reminder.ts',
  'lost-message.ts',
]

/** A reaction setting named in code: either reaction key, the journal's Off field, or the per-persona lookup. */
const REACTION_SETTING = wholeWord(['queued_ack_reaction', 'ack_reaction', 'queued_ack_reaction_off', 'reactionsInForceOf'])

/**
 * Each reaction-setting name `source` uses outside comments. A name in a
 * string or template counts, so a read like `item['ack_reaction']` is caught.
 */
function reactionSettingsNamedIn(source: string): string[] {
  return stripComments(source).match(REACTION_SETTING) ?? []
}

describe('SR-3.7: no delivery, take-in, reply-reminder, lost-message recovery or delivery-notice module names a reaction setting', () => {
  test('the check counts a name in code, a string or a template, not in a comment, and never ack_reaction inside queued_ack_reaction', () => {
    expect(reactionSettingsNamedIn([
      '// record.queued_ack_reaction is read elsewhere',
      '/** ack_reaction */',
      '/* queued_ack_reaction_off */',
    ].join('\n'))).toEqual([])
    expect(reactionSettingsNamedIn('const a = item[\'queued_ack_reaction\']')).toEqual(['queued_ack_reaction'])
    expect(reactionSettingsNamedIn('const b = `ack_reaction ${1}`')).toEqual(['ack_reaction'])
    expect(reactionSettingsNamedIn('const c = "queued_ack_reaction_off"')).toEqual(['queued_ack_reaction_off'])
    expect(reactionSettingsNamedIn('const n = record.queued_ack_reaction')).toEqual(['queued_ack_reaction'])
    expect(reactionSettingsNamedIn('const { ack_reaction } = settings')).toEqual(['ack_reaction'])
    expect(reactionSettingsNamedIn('if (record.queued_ack_reaction_off) return')).toEqual(['queued_ack_reaction_off'])
    expect(reactionSettingsNamedIn('const r = reactionsInForceOf(key, persona)')).toEqual(['reactionsInForceOf'])
    expect(reactionSettingsNamedIn('const t = `${record.ack_reaction}`')).toEqual(['ack_reaction'])
  })

  test.each(NO_REACTION_READER_FILES.map((name) => [name] as const))('src/%s exists and names none', (name) => {
    const path = join(SRC_DIR, name)
    expect(existsSync(path)).toBe(true)
    expect(reactionSettingsNamedIn(readFileSync(path, 'utf-8'))).toEqual([])
  })

  test('src/delivery-queue.ts, not on the list, names queued_ack_reaction (the journal field)', () => {
    expect(NO_REACTION_READER_FILES).not.toContain('delivery-queue.ts')
    expect(reactionSettingsNamedIn(readFileSync(join(SRC_DIR, 'delivery-queue.ts'), 'utf-8'))).toContain('queued_ack_reaction')
  })
})
