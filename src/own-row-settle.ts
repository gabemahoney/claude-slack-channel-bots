/** Injectable timing for own-row settle qualification. No read, wait or decision on import. */
import { AD_STATE_SETTLE_MAX_MS, adSettleWaitMsInEffect, armNeverEarlyWait, type NeverEarlyWaitClock } from './ad-settings.ts'
import { isPendingWithNoLaunchStart, parseLaunchStart, type PendingRowFields } from './pending-row.ts'
import { renderLogMessageText } from './persona-connection-errors.ts'

/** Read-local evidence only: never a persona-wide stuck-row cache. */
const qualified = new WeakSet<object>()
const waits = new Map<unknown, Set<() => void>>()
// Identity tokens belong to the current lifecycle. Deleting one invalidates
// every snapshot permanently, even if the same key is installed again.
const ownerTokens = new Map<unknown, object>()
const objectTokens = new WeakMap<object, object>()
const tokensFor = (owner: unknown): Map<unknown, object> | WeakMap<object, object> =>
  (typeof owner === 'object' && owner !== null) || typeof owner === 'function' ? objectTokens : ownerTokens
/** Registry cardinality for teardown regressions; exposes no owner data. */
export function ownRowReadOwnerCount(): number { return ownerTokens.size }
let cancellationGeneration = 0
let closed = false
let shutdownOnly = false
let composition = {}
let readService: object | undefined
export class OwnRowSettleCancelled extends Error {}

/** Capture composition authority independently of read cancellation/mode changes. */
export function captureOwnRowReadComposition(): () => boolean {
  const captured = composition
  return () => composition === captured
}
/** Installing a replacement service permanently revokes its predecessor's
 * deferred-close authority, even after either service removes its observer. */
export function claimOwnRowReadService(): () => boolean {
  const inComposition = captureOwnRowReadComposition()
  const service = {}
  readService = service
  return () => inComposition() && readService === service
}

/** Captured before the initial AD await, including for non-ambiguous answers. */
export interface OwnRowReadOwnership { current(): boolean; check(): void; readonly owners: readonly unknown[] }
export function beginOwnRowRead(owner: unknown, additionalOwners: readonly unknown[] = []): OwnRowReadOwnership {
  return beginRead(owner, additionalOwners, false)
}
/** Only the bounded delivery shutdown continuation uses this admission. It
 * cannot bypass full process closure or revive any pre-cancellation read. */
export function beginShutdownOwnRowRead(owner: unknown, additionalOwners: readonly unknown[] = []): OwnRowReadOwnership {
  return beginRead(owner, additionalOwners, true)
}
function beginRead(owner: unknown, additionalOwners: readonly unknown[], shutdown: boolean): OwnRowReadOwnership {
  const admitted = () => !closed && (!shutdownOnly || shutdown)
  const owners = [owner, ...additionalOwners], global = cancellationGeneration, startedOpen = admitted()
  const snapshots = (startedOpen ? owners : []).map(key => {
    const tokens = tokensFor(key)
    let token = tokens.get(key as object)
    if (!token) { token = {}; tokens.set(key as object, token) }
    return { key, token }
  })
  const current = () => startedOpen && admitted() && global === cancellationGeneration && snapshots.every(({ key, token }) => tokensFor(key).get(key as object) === token)
  return { owners, current, check: () => { if (!current()) throw new OwnRowSettleCancelled() } }
}
/** A new installed server composition may read again; old requests stay cancelled. */
export function openOwnRowReads(): void {
  composition = {}; readService = undefined
  cancelAllOwnRowSettles()
  closed = false; shutdownOnly = false
}
export function closeOwnRowReads(): void { closed = true; cancelAllOwnRowSettles() }
/** Cancel every current read/wait now and refuse all new ordinary readers.
 * Full closure still follows the bounded delivery shutdown opportunity. */
export function quiesceOwnRowReads(): void { shutdownOnly = true; cancelAllOwnRowSettles() }

/** Whether this exact response completed the one required confirmation read. */
export function launchStartQualified(row: object): boolean { return qualified.has(row) }

/** Stop outstanding qualification waits belonging to a caller/persona. */
export function cancelOwnRowSettles(owner: unknown): void {
  tokensFor(owner).delete(owner as object)
  for (const cancel of [...(waits.get(owner) ?? [])]) cancel()
}
export function cancelAllOwnRowSettles(): void {
  cancellationGeneration++
  ownerTokens.clear()
  for (const owner of [...waits.keys()]) cancelOwnRowSettles(owner)
}

/** Release a detached operation's resources immediately when its read life ends. */
export function onOwnRowReadCancelled(ownership: OwnRowReadOwnership, cancel: () => void): () => void {
  const owners = new Set(ownership.owners)
  let listening = true
  const detach = (): void => {
    if (!listening) return
    listening = false
    for (const owner of owners) {
      const owned = waits.get(owner)
      owned?.delete(cancelled)
      if (owned?.size === 0) waits.delete(owner)
    }
  }
  const cancelled = (): void => { detach(); cancel() }
  if (!ownership.current()) { cancelled(); return detach }
  for (const owner of owners) {
    const owned = waits.get(owner) ?? new Set<() => void>()
    waits.set(owner, owned)
    owned.add(cancelled)
  }
  return detach
}

/** A caller's stop owns only this qualification wait, never all reads of the persona. */
export interface OwnRowWaitStop {
  goes(): boolean
  onStop(listener: () => void): () => void
}

/** Qualify only ambiguous reads; the caller supplies its original client/error/budget path. */
export async function qualifyOwnRowRead<T extends PendingRowFields & { readonly state_changed_at?: unknown }>(
  initial: T,
  read: () => Promise<T>,
  options: { owner: unknown; additionalOwners?: readonly unknown[]; goes: () => boolean; services?: Partial<OwnRowSettleServices>; ownership?: OwnRowReadOwnership; readSettleEvidence?: () => Promise<{ readonly state_changed_at?: unknown }>; waitStops?: () => readonly OwnRowWaitStop[] },
): Promise<T> {
  const ownership = options.ownership ?? beginOwnRowRead(options.owner)
  ownership.check()
  const goes = (): boolean => { try { return options.goes() === true } catch { return false } }
  if (!goes()) throw new OwnRowSettleCancelled()
  if (!isPendingWithNoLaunchStart(initial)) return initial
  const services = getOwnRowSettleServices(options.services)
  const firstCompletedAt = services.clock.now()
  const waitMs = services.effectiveWaitMs()
  const owners = [...new Set([options.owner, ...(options.additionalOwners ?? []), ...ownership.owners])]
  let cancelled = false
  let stopTimer = (): void => {}
  let wake = (): void => {}
  const cancel = (): void => { cancelled = true; stopTimer(); wake() }
  for (const owner of owners) {
    const owned = waits.get(owner) ?? new Set<() => void>()
    waits.set(owner, owned)
    owned.add(cancel)
  }
  const check = (): void => { ownership.check(); if (cancelled || !goes()) throw new OwnRowSettleCancelled() }
  const wait = async (ms: number): Promise<void> => {
    const stops = options.waitStops?.() ?? []
    const subscriptions: (() => void)[] = []
    const detach = (): void => { for (const unsubscribe of subscriptions.splice(0)) unsubscribe() }
    const checkStops = (): void => {
      try { if (stops.every(stop => stop.goes())) return } catch { /* fail closed */ }
      throw new OwnRowSettleCancelled()
    }
    try {
      checkStops()
      if (ms > 0) await new Promise<void>(resolve => {
        wake = resolve
        for (const stop of stops) {
          if (cancelled) break
          const unsubscribe = stop.onStop(() => { detach(); cancel() })
          if (cancelled) unsubscribe()
          else subscriptions.push(unsubscribe)
        }
        if (!cancelled) {
          checkStops()
          stopTimer = armNeverEarlyWait(services.clock, services.clock.now(), ms, resolve)
        }
      })
      checkStops()
      check()
    } finally { detach() }
  }
  try {
    await wait(waitMs)
    let fresh: T
    let evidenceRead = false
    for (;;) {
      check()
      // Compare AD's raw-change timestamp to the read being judged, even
      // when get supplies the timestamp after a slow status has completed.
      const invokedAt = services.clock.now()
      try { fresh = await read() } catch (error) { check(); throw error }
      check()
      if (!isPendingWithNoLaunchStart(fresh) || services.clock.now() - firstCompletedAt > AD_STATE_SETTLE_MAX_MS) break
      let changedAt = parseLaunchStart(fresh.state_changed_at)
      // Status has no raw-change timestamp. Borrow evidence once from get,
      // but leave every state/launch-start verdict to a fresh status answer.
      if (waitMs > 0 && fresh.state_changed_at == null && options.readSettleEvidence && !evidenceRead) {
        evidenceRead = true
        try { changedAt = parseLaunchStart((await options.readSettleEvidence()).state_changed_at) }
        catch (error) { check(); throw error }
        check()
        if (services.clock.now() - firstCompletedAt > AD_STATE_SETTLE_MAX_MS) break
      }
      if (waitMs <= 0) break
      if (changedAt === undefined || changedAt <= 0 || invokedAt - changedAt >= waitMs) break
      const extensionMs = Math.max(0, changedAt + waitMs - services.clock.now())
      const persona = typeof options.owner === 'string' ? renderLogMessageText(options.owner) : 'unknown'
      console.error(`[slack] own-row-settle: persona=${persona} T=${waitMs} X=${new Date(changedAt).toISOString()} wait_ms=${extensionMs}`)
      await wait(extensionMs)
    }
    qualified.add(fresh)
    return fresh
  } finally {
    stopTimer()
    for (const owner of owners) {
      const owned = waits.get(owner)
      owned?.delete(cancel)
      if (owned?.size === 0) waits.delete(owner)
    }
  }
}

/** Shared by own-row get/status readers, the startup sweep and delivery reads. */
export interface OwnRowSettleServices {
  /** AD's configured settle time, or its documented maximum when unknown. */
  readonly effectiveWaitMs: () => number
  /** Timers used only when a caller later requests qualification. */
  readonly clock: NeverEarlyWaitClock
}

const systemClock: NeverEarlyWaitClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (callback: () => void, delayMs: number) => setTimeout(callback, delayMs),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
})

const defaults: OwnRowSettleServices = Object.freeze({
  effectiveWaitMs: adSettleWaitMsInEffect,
  clock: systemClock,
})

let installed: OwnRowSettleServices = defaults

/** Install shared reader timing; undefined restores production defaults. Arms no timer. */
export function setOwnRowSettleServices(services?: Partial<OwnRowSettleServices>): void {
  installed = Object.freeze({
    effectiveWaitMs: services?.effectiveWaitMs ?? defaults.effectiveWaitMs,
    clock: services?.clock ?? defaults.clock,
  })
}

/** Resolve shared timing with optional per-engine overrides, without reading settings or waiting. */
export function getOwnRowSettleServices(overrides?: Partial<OwnRowSettleServices>): OwnRowSettleServices {
  return {
    effectiveWaitMs: overrides?.effectiveWaitMs ?? installed.effectiveWaitMs,
    clock: overrides?.clock ?? installed.clock,
  }
}
