/** Best-effort snapshot of CSCB's selected timing, never agent state or a gate. */
import { readFileSync, openSync, closeSync, fstatSync, constants } from 'node:fs'
import { join } from 'node:path'
import { durableWriteFileSync } from './atomic-write.ts'
import type { BusySendTiming } from './config.ts'

export const BUSY_SEND_TIMING_RECORD_FAILED = 'timing record I/O failed; using the applied configuration timing until it recovers'
export const BUSY_SEND_TIMING_RECORD_RECOVERED = 'timing record I/O recovered; launched timing is available again'
export function busySendTimingRecordLog(key: string, recovered: boolean): string {
  return `[slack] busy-send-timing: persona=${key} ${recovered ? BUSY_SEND_TIMING_RECORD_RECOVERED : BUSY_SEND_TIMING_RECORD_FAILED}`
}
type Entry = { timing: BusySendTiming }
interface TimingOptions {
  appliedTiming?(key: string): BusySendTiming
  log?(key: string, line: string): void
}
export interface BusySendTimingStore {
  timing(key: string): BusySendTiming
  begin(key: string, timing: BusySendTiming, deferPublication?: boolean): BusySendTimingAttempt
}
export interface BusySendTimingAttempt { publish(): void; rollback(): void }
export function createBusySendTimingStore(io: { read(): string | undefined; write(bytes: string): void }, options: TimingOptions = {}): BusySendTimingStore {
  let entries: Record<string, Entry> | undefined, readBaseline: Record<string, Entry> | undefined
  const updates = new Map<string, Entry | undefined>(), failures = new Set<string>()
  // Persist speculative intent before dispatch, but keep a still-authoritative
  // launch's timing until the caller publishes success or matching AD evidence.
  const unpublished = new Map<string, { selected: Entry; before: BusySendTiming }>()
  const emit = (key: string, recovered: boolean) => { try { options.log?.(key, busySendTimingRecordLog(key, recovered)) } catch { /* Reporting cannot gate delivery. */ } }
  const failed = (key: string) => { if (!failures.has(key)) { failures.add(key); emit(key, false) } }
  const recovered = () => { for (const key of failures) { failures.delete(key); emit(key, true) } }
  const fallback = (key: string): BusySendTiming => { try { return options.appliedTiming?.(key) ?? 'next_step' } catch { return 'next_step' } }
  function load(key: string): boolean {
    if (entries !== undefined) return true
    try {
      const bytes = io.read(), parsed = bytes === undefined ? {} : JSON.parse(bytes)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((e: any) =>
        !e || typeof e !== 'object' || Object.keys(e).length !== 1 || !Object.hasOwn(e, 'timing') ||
        !['next_step', 'after_turn'].includes(e.timing))) throw new Error()
      entries = parsed; readBaseline = parsed
      return true
    } catch { failed(key); return false }
  }
  const current = (key: string): Entry | undefined => updates.has(key) ? updates.get(key) : entries && Object.hasOwn(entries, key) ? entries[key] : undefined
  function persist(key: string): void {
    const next = { ...entries }
    for (const [name, entry] of updates) {
      if (entry) Object.defineProperty(next, name, { value: entry, enumerable: true, configurable: true, writable: true })
      else delete next[name]
    }
    try { io.write(JSON.stringify(next) + '\n'); entries = next; updates.clear(); recovered() }
    catch { failed(key) }
  }
  function timing(key: string): BusySendTiming {
      const pending = unpublished.get(key)
      if (pending) return pending.before
      if (!load(key)) return fallback(key)
      if (failures.has(key)) { if (updates.size) persist(key); else recovered() }
      return failures.has(key) ? fallback(key) : current(key)?.timing ?? fallback(key)
  }
  return {
    timing,
    begin(key, selectedTiming, deferPublication = false) {
      const beforeTiming = timing(key)
      const beforePublication = unpublished.get(key)
      const loaded = load(key), hadUpdate = updates.has(key), before = current(key), selected = { timing: selectedTiming }
      if (deferPublication) unpublished.set(key, { selected, before: beforeTiming })
      else unpublished.delete(key)
      updates.set(key, selected)
      if (loaded) persist(key)
      return { publish() {
        if (unpublished.get(key)?.selected === selected) unpublished.delete(key)
      }, rollback() {
        if (current(key) !== selected) return
        if (unpublished.get(key)?.selected === selected) {
          if (beforePublication) unpublished.set(key, beforePublication)
          else unpublished.delete(key)
        }
        // A sibling may have recovered the file and flushed this attempt.
        // Restore its first readable prior snapshot, never an invented absence.
        const readable = load(key)
        if (!loaded && !hadUpdate) {
          if (readable) updates.set(key, readBaseline && Object.hasOwn(readBaseline, key) ? readBaseline[key] : undefined)
          else updates.delete(key)
        } else updates.set(key, before)
        if (readable) persist(key)
      } }
    },
  }
}
export function openBusySendTimingStore(stateDir: string, options: TimingOptions = {}): BusySendTimingStore {
  const path = join(stateDir, 'busy-send-timing.json')
  return createBusySendTimingStore({
    read: () => {
      let fd: number | undefined
      try {
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        if (!fstatSync(fd).isFile()) throw new Error()
        return readFileSync(fd, 'utf8')
      } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e }
      finally { if (fd !== undefined) closeSync(fd) }
    },
    write: bytes => durableWriteFileSync(path, Buffer.from(bytes)),
  }, options)
}
let launchedTiming: BusySendTimingStore | undefined
export function setBusySendTimingStore(store: BusySendTimingStore | undefined): void { launchedTiming = store }
export function launchedBusySendTiming(key: string): BusySendTiming { return launchedTiming?.timing(key) ?? 'next_step' }
export function prepareLaunchedBusySendTiming(key: string, timing: BusySendTiming): BusySendTimingAttempt | undefined {
  return launchedTiming?.begin(key, timing, true)
}
export async function launchWithBusySendTiming<T>(key: string, timing: BusySendTiming, call: () => Promise<T>, uncertain: (error: unknown) => boolean): Promise<T> {
  const attempt = launchedTiming?.begin(key, timing)
  try { return await call() }
  catch (error) { if (!uncertain(error)) attempt?.rollback(); throw error }
}
