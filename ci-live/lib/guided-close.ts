import { realCollectorClock, type CollectorClock } from './container-logs.ts'

/** One total allowance for raw certification and diagnostic collection.
 * Timeout permanently fences late continuations and withholds diagnostics;
 * the caller can retire the container immediately, retaining its lease. */
export class GuidedClose {
  private readonly abort = new AbortController()
  private certification: Promise<boolean> | undefined
  private certified = false
  private failed = false

  constructor(private readonly deps: {
    close(signal: AbortSignal): Promise<boolean>
    refresh(): void
    collect(certified: boolean, waitMs: number): Promise<void>
    withhold(): void
    now?: () => number
    clock?: CollectorClock
  }) {}

  complete(): boolean { return this.certified && !this.failed }

  private invalidate(): void {
    this.failed = true
    this.certified = false
    this.abort.abort()
    this.deps.withhold()
  }

  async collect(waitMs: number): Promise<void> {
    const clock = this.deps.clock ?? realCollectorClock, now = this.deps.now ?? Date.now
    const deadline = now() + waitMs
    let timer: unknown
    const expired = new Promise<void>(resolve => {
      timer = clock.setTimeout(() => { this.invalidate(); resolve() }, waitMs)
    })
    const work = (async () => {
      this.certification ??= (async () => {
        const clean = await this.deps.close(this.abort.signal)
        if (this.failed) return false
        if (!clean) { this.invalidate(); return false }
        this.deps.refresh()
        this.certified = true
        return true
      })()
      const clean = await this.certification
      if (this.failed) return
      await this.deps.collect(clean, Math.max(0, deadline - now()))
    })().catch(() => { this.invalidate() })
    try { await Promise.race([work, expired]) }
    finally { clock.clearTimeout(timer) }
  }
}
