/** Retry policy for a server's opted-in logical Full Row read. */
import { callWithAdTries } from './ad-call-tries.ts'
import { isAdErrorInstance } from './ad-error-class.ts'
import { ErrStoreBusy } from './agent-director-errors.ts'
import { getOwnRowSettleServices, onOwnRowReadCancelled, OwnRowSettleCancelled, type OwnRowReadOwnership } from './own-row-settle.ts'
import { createOperationScope } from './operation-scope.ts'

/** Only this retry's failed continuation gate becomes a skipped own-row read. */
export class StoreBusyReadCancelled extends OwnRowSettleCancelled {}

/** An operation may stop new tries without revoking an already-dispatched answer. */
export interface StoreBusyReadStop {
  goes(): boolean
  onStop(listener: () => void): () => void
}
const retryStops = createOperationScope<readonly StoreBusyReadStop[]>()

/** Directly awaited reads inherit the exact stop; independently owned work leaves this private scope. */
export function runWithStoreBusyReadStop<T>(stop: StoreBusyReadStop, work: () => T): T {
  return retryStops.run([...(retryStops.getStore() ?? []), stop], work)
}

/** Recheck the original operation after an awaited busy outcome, without refreshing its authority. */
export function storeBusyReadGoes(): boolean {
  try { return (retryStops.getStore() ?? []).every(stop => stop.goes()) } catch { return false }
}

/** Capture once for a logical read; later qualification waits retain these exact operation stops. */
export function captureStoreBusyReadStops(): readonly StoreBusyReadStop[] {
  return retryStops.getStore() ?? []
}

/** A busy attempt supplies no row; only the standing answer reaches qualification. */
export function retryStoreBusyRead<T>(
  read: () => Promise<T>,
  ownership: OwnRowReadOwnership,
  goes: () => boolean,
  onBusy?: () => void,
): Promise<T> {
  const stops = retryStops.getStore() ?? []
  // Keep the successful path out of the retry machinery and its awaits.
  return read().catch(error => {
    if (!isAdErrorInstance(error, ErrStoreBusy)) throw error
    onBusy?.()
    return continueStoreBusyRead(read, error, ownership, goes, stops)
  })
}

async function continueStoreBusyRead<T>(read: () => Promise<T>, error: unknown, ownership: OwnRowReadOwnership, goes: () => boolean, stops: readonly StoreBusyReadStop[]): Promise<T> {
  const check = (): void => {
    ownership.check()
    try { if (goes()) return } catch { /* fail closed */ }
    throw new StoreBusyReadCancelled()
  }
  const checkRetry = (): void => {
    check()
    try { if (stops.every(stop => stop.goes())) return } catch { /* fail closed */ }
    throw new StoreBusyReadCancelled()
  }
  type Answer = { ok: true; value: T } | { ok: false; error: unknown }
  const answer = await callWithAdTries<Answer>(async () => {
    checkRetry()
    try {
      const value = await read()
      check()
      return { ok: true, value }
    } catch (error) {
      check()
      return { ok: false, error }
    }
  }, result => {
    if (result.ok || !isAdErrorInstance(result.error, ErrStoreBusy)) return false
    checkRetry()
    return true
  }, async ms => {
    checkRetry()
    await waitForStoreBusyRetry(ms, ownership, stops)
    checkRetry()
  }, undefined, { answer: { ok: false, error } })
  if (!answer.ok && isAdErrorInstance(answer.error, ErrStoreBusy)) checkRetry()
  if (!answer.ok) throw answer.error
  return answer.value
}

/** Cancel this wait only, never the caller's shared persona read ownership. */
function waitForStoreBusyRetry(ms: number, ownership: OwnRowReadOwnership, stops: readonly StoreBusyReadStop[]): Promise<void> {
  const { clock } = getOwnRowSettleServices()
  return new Promise<void>((resolve, reject) => {
    let done = false, timer: unknown
    const subscriptions: (() => void)[] = []
    const cleanup = (): void => {
      if (timer !== undefined) clock.clearTimeout(timer)
      for (const unsubscribe of subscriptions.splice(0)) unsubscribe()
    }
    const finish = (): void => {
      if (done) return
      done = true
      cleanup()
      resolve()
    }
    const subscribe = (onStop: (listener: () => void) => () => void): void => {
      if (done) return
      const unsubscribe = onStop(finish)
      if (done) unsubscribe()
      else subscriptions.push(unsubscribe)
    }
    try {
      subscribe(listener => onOwnRowReadCancelled(ownership, listener))
      for (const stop of stops) subscribe(listener => stop.onStop(listener))
      if (!done) timer = clock.setTimeout(finish, ms)
    } catch (error) { done = true; cleanup(); reject(error) }
  })
}
