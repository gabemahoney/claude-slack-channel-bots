/** Request-time latch ownership shared by row readers and delivery adapters. */
import { captureConflictLatchOwnership, type ConflictLatch } from './conflict-latch.ts'

type ObservationLatch = Pick<ConflictLatch, 'record'>
let installed: ObservationLatch | undefined

export function setOwnRowObservationLatch(latch: ObservationLatch | undefined): void { installed = latch }

export interface OwnRowObservation {
  /** True for the starting episode, or the first episode of an initially unlatched read. */
  ownsCurrent(): boolean
}

export function captureOwnRowObservation(key: string): OwnRowObservation {
  const latch = installed, record = latch?.record(key)
  const ownsEpisode = latch && captureConflictLatchOwnership(latch, key, record !== undefined)
  return { ownsCurrent: () => {
    if (!latch || installed !== latch) return false
    const current = latch.record(key)
    if (ownsEpisode === undefined) return record !== undefined && current === record
    return current !== undefined && ownsEpisode()
  } }
}
