/**
 * Each persona's Reactions In Force: the Queued Reaction and Delivered
 * Reaction (an emoji name, or `false` for Off) the server uses for the
 * persona now. Set at server start from the start configuration's Effective
 * values, replaced by a Launch Call that returns or ends in a launch timeout
 * (`launchCallWithWindow`) with the values of the `Persona` it launched with,
 * and forgotten at teardown. A confirmed apply records nothing itself, so a
 * reaction change reaches a persona at its next Launch or the next server
 * start, whichever comes first.
 *
 * Import-safe: no I/O and no timers. State is one map keyed by persona key.
 *
 * SPDX-License-Identifier: MIT
 */
import type { Persona, PersonaReaction } from './config.ts'

/** A persona's Queued Reaction and Delivered Reaction in force: each an emoji name or `false` (Off). */
export interface ReactionsInForce {
  readonly queued_ack_reaction: PersonaReaction
  readonly ack_reaction: PersonaReaction
}

const reactionsInForce = new Map<string, ReactionsInForce>()

/** Set or replace persona `persona.key`'s record from that `Persona`'s Effective reactions. */
export function recordReactionsInForce(persona: Pick<Persona, 'key' | 'queued_ack_reaction' | 'ack_reaction'>): void {
  reactionsInForce.set(persona.key, {
    queued_ack_reaction: persona.queued_ack_reaction,
    ack_reaction: persona.ack_reaction,
  })
}

/** Drop persona `key`'s record, as its teardown does. Silent when none is kept. */
export function forgetReactionsInForce(key: string): void {
  reactionsInForce.delete(key)
}

/**
 * Persona `key`'s Reactions In Force: its record when one is kept; else the
 * Effective values of `applied`, the applied `Persona` for `key`, when given;
 * else undefined. The one per-persona reaction lookup at runtime. Read-only.
 */
export function reactionsInForceOf(
  key: string,
  applied: Pick<Persona, 'queued_ack_reaction' | 'ack_reaction'> | undefined,
): ReactionsInForce | undefined {
  const recorded = reactionsInForce.get(key)
  if (recorded !== undefined) return recorded
  if (applied === undefined) return undefined
  return { queued_ack_reaction: applied.queued_ack_reaction, ack_reaction: applied.ack_reaction }
}

/** Test isolation: forget every record. Production never calls it. */
export function _resetReactionsInForce(): void {
  reactionsInForce.clear()
}
