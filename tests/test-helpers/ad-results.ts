import { createHash } from 'node:crypto'
import type { DeliveryFacts, ReadPaneResult } from 'agent-director'

/** An idle delivery block; cases override the durable facts they exercise. */
export function cannedDeliveryFacts(overrides: Partial<DeliveryFacts> = {}): DeliveryFacts {
  return { held_count: 0, held_bytes: 0, first_wait: null, handover_count: 0,
    startup_wait: null, force: null, awaiting_turn_start: 0, ...overrides }
}

/** A pane capture with the hash the released CLI returns for its bytes. */
export function cannedReadPaneResult(pane: string): ReadPaneResult {
  return { pane, pane_sha256: createHash('sha256').update(pane).digest('hex') }
}
