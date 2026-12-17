/**
 * SR-3.7 keeps reaction settings out of delivery, take-in, reminders,
 * lost-message recovery and notices. The record tests live in persona-reactions.test.ts.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments, wholeWord } from './test-helpers/source-audit.ts'

const SRC_DIR = join(import.meta.dir, '..', 'src')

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
