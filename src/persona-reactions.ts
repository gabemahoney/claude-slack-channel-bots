/**
 * persona-reactions.ts — each persona's Reactions In Force: the Queued
 * Reaction and Delivered Reaction (an emoji name, or `false` for Off) the
 * server uses for the persona now.
 *
 * One in-memory record per persona key. `main()` sets every applied
 * persona's record from the start configuration's Effective values, right
 * after the start resolves and before queue replay, any callback or any
 * Launch Call. A Launch Call (`launchCallWithWindow`) replaces its persona's
 * record from the `Persona` it launched with, only when its end is recorded:
 * a return or a launch timeout while its window is still the persona's
 * latest. A refused call, CONFLICT, `PersonaEligibilityChanged`, a failed
 * prompt preparation and a stale window leave the record as it was. A
 * confirmed apply records nothing itself, so a reaction change reaches a
 * persona at its next Launch or the next server start, whichever comes
 * first. Teardown forgets the torn-down key's record (`forgetLaunchCalls`).
 *
 * A record holds copies of that persona's two Effective values only, never
 * the configuration object, credentials or any other setting.
 *
 * Import-safe: no I/O, timers, Slack client or configuration access.
 */
import type { PersonaFields, PersonaReaction } from './config.ts'

/** A persona's Queued and Delivered Reaction in force: each an emoji name or `false` (Off). */
export interface ReactionsInForce {
  readonly queued_ack_reaction: PersonaReaction
  readonly ack_reaction: PersonaReaction
}

/** The persona fields a record is copied from: its key and its two Effective reactions. */
export type ReactionsSource = Pick<PersonaFields, 'key' | 'queued_ack_reaction' | 'ack_reaction'>

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const reactionsInForce = new Map<string, ReactionsInForce>()

function reactionsCopyOf(persona: Pick<PersonaFields, 'queued_ack_reaction' | 'ack_reaction'>): ReactionsInForce {
  return Object.freeze({ queued_ack_reaction: persona.queued_ack_reaction, ack_reaction: persona.ack_reaction })
}

// ---------------------------------------------------------------------------
// Record, forget and look up
// ---------------------------------------------------------------------------

/** Set or replace persona `persona.key`'s record from that persona's Effective reactions. */
export function recordReactionsInForce(persona: ReactionsSource): void {
  reactionsInForce.set(persona.key, reactionsCopyOf(persona))
}

/** Drop persona `key`'s record, as its teardown does. Silent when none is kept. */
export function forgetReactionsInForce(key: string): void {
  reactionsInForce.delete(key)
}

/**
 * Persona `key`'s Reactions In Force: its record when one is kept; else the
 * Effective values of `applied`, the applied persona for `key` (a persona
 * with no record yet, such as one added by a confirmed apply before its
 * first recorded Launch Call); else undefined. An Off (`false`) value is
 * returned as Off, never replaced by a default. The one runtime per-persona
 * reaction lookup. Read-only.
 */
export function reactionsInForceOf(
  key: string,
  applied: Pick<PersonaFields, 'queued_ack_reaction' | 'ack_reaction'> | undefined,
): ReactionsInForce | undefined {
  const recorded = reactionsInForce.get(key)
  if (recorded !== undefined) return recorded
  return applied === undefined ? undefined : reactionsCopyOf(applied)
}

// ---------------------------------------------------------------------------
// Test-only
// ---------------------------------------------------------------------------

/** Forget every record, for test isolation. Production code never calls it. */
export function _resetReactionsInForce(): void {
  reactionsInForce.clear()
}
