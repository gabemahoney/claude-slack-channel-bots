/** Cancellation fence shared by container start and retirement. Preflights
 * create no login mount. Once committed, retirement waits for that launch. */
export class ContainerStart {
  private stopped = false
  private attempted = false
  private pending: Promise<unknown> | undefined

  private check(): void {
    if (this.stopped) throw new Error('the run is stopping: no container is started')
  }

  async start<T>(preflight: readonly (() => Promise<void>)[], launch: () => Promise<T>): Promise<T> {
    this.check()
    for (const check of preflight) {
      await check()
      this.check()
    }
    // No await between this check, committing the attempt and recording its
    // promise. stop() either fences it out or waits for the committed launch.
    this.check()
    this.attempted = true
    const pending = launch()
    this.pending = pending.catch(() => undefined)
    const result = await pending
    this.check()
    return result
  }

  async stop(): Promise<boolean> {
    this.stopped = true
    if (this.pending) await this.pending
    return this.attempted
  }
}
