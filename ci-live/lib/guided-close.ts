import { realCollectorClock, type CollectorClock, type ContainerLogsSink } from './container-logs.ts'
import type { ContainerExec } from './container.ts'
import { CODEX_LOGIN_RECOVERY } from './codex-auth.ts'
import { rawViolations } from './guided-files.ts'

/** Stage only the collector's masked copies. Check every raw read first,
 * including stderr and Docker logs, and publish nothing after a timeout.
 * Once the pair is sealed there are no more login writers. */
export function guidedLogCopies(sink: ContainerLogsSink, secrets: () => readonly string[]) {
  const pending = new Map<string, string>()
  let refused = false, published = false
  function withhold() { refused = true; pending.clear() }
  function check(text: string) {
    if (!refused && rawViolations(text, secrets())) withhold()
    if (refused) throw new Error(CODEX_LOGIN_RECOVERY)
  }
  return {
    withhold, check,
    sink: { dir: sink.dir, write(name: string, text: string) {
      check(name)
      check(text)
      if (!published) pending.set(name, text)
    } },
    source(container: Pick<ContainerExec, 'exec'>): Pick<ContainerExec, 'exec'> {
      return { async exec(argv, options) {
        try {
          const result = await container.exec(argv, options)
          check(result.stdout)
          check(result.stderr)
          return result
        } catch { withhold(); throw new Error(CODEX_LOGIN_RECOVERY) }
      } }
    },
    publish() {
      check('')
      if (published) return
      // A later observation may have added a secret since collection.
      // Validate the entire batch before writing even its first copy.
      check(sink.dir)
      for (const [name, text] of pending) {
        check(name)
        check(text)
      }
      published = true
      for (const [name, text] of pending) sink.write(name, text)
      pending.clear()
    },
  }
}

/** One total allowance for raw certification and diagnostic collection.
 * Timeout permanently fences late continuations and withholds diagnostics;
 * the caller can retire the container immediately, retaining its lease. */
export class GuidedClose {
  private readonly abort = new AbortController()
  private collection: Promise<void> | undefined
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
    if (this.failed || this.certified) return
    const clock = this.deps.clock ?? realCollectorClock, now = this.deps.now ?? Date.now
    const deadline = now() + waitMs
    let timer: unknown
    const expired = new Promise<void>(resolve => {
      timer = clock.setTimeout(() => { this.invalidate(); resolve() }, waitMs)
    })
    const work = this.collection ??= (async () => {
      const clean = await this.deps.close(this.abort.signal)
      if (this.failed) return
      if (!clean || now() >= deadline) { this.invalidate(); return }
      this.deps.refresh()
      await this.deps.collect(clean, Math.max(0, deadline - now()))
      if (this.failed) return
      if (now() >= deadline) { this.invalidate(); return }
      this.certified = true
    })().catch(() => { this.invalidate() })
    try { await Promise.race([work, expired]) }
    finally { clock.clearTimeout(timer) }
  }
}
