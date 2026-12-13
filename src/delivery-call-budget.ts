import { DELIVERY_MAX_AD_CALLS_PER_S } from './delivery-constants.ts'

export class DeliveryBudgetWait extends Error { constructor(readonly delayMs: number) { super('Delivery call budget') } }
/** Calling it records one call. `cover` records nothing: it throws until a
 * step's `calls` all fit the window together. */
export interface DeliveryCallBudget { (): void; cover(calls: number): void }
/** The sliding ten-second window counts every engine and deferred call. */
export function createDeliveryCallBudget(now: () => number, callsPerSecond = DELIVERY_MAX_AD_CALLS_PER_S): DeliveryCallBudget {
  const calls: number[] = [], limit = callsPerSecond * 10
  function check(at: number, count: number): void {
    while (calls.length && calls[0]! <= at - 10000) calls.shift()
    // Calls leave in age order: wait for the one whose expiry makes room for all.
    const over = calls.length + Math.min(count, limit) - limit
    if (over > 0) throw new DeliveryBudgetWait(calls[over - 1]! + 10000 - at)
  }
  return Object.assign(() => { const at = now(); check(at, 1); calls.push(at) }, { cover: (count: number) => check(now(), count) })
}
