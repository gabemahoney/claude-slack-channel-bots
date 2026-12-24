/** Harness-only bounded read retry shared by the receipt and recovery fixtures. */
export interface ReadRetryClock {
  now(): number
  sleep(ms: number): Promise<unknown>
}

export async function retryAdRead<T>(
  verb: string,
  read: () => Promise<T>,
  isBusy: (error: unknown) => boolean,
  deadline: number,
  expired: () => T,
  clock: ReadRetryClock,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if (clock.now() >= deadline) return expired()
    try { return await read() }
    catch (error) {
      if (!['get', 'get-many', 'list', 'status'].includes(verb) || !isBusy(error) || attempt >= 5) throw error
      await clock.sleep(Math.min(250, Math.max(0, deadline - clock.now())))
    }
  }
}

/** Only native AD error envelopes qualify; callers supply their loaded AD class. */
export function isStoreBusyEnvelope(error: unknown, errorClass: { prototype: object }): boolean {
  return error instanceof (errorClass as typeof Error) && (error as { errName?: unknown }).errName === 'ErrStoreBusy'
}

/** Fixture-owned reads share the caller's absolute deadline or per-call allowance. */
export function readAdFixture<T>(
  verb: string,
  read: () => Promise<T>,
  deadline: number,
  isBusy: (error: unknown) => boolean,
  clock: ReadRetryClock = { now: Date.now, sleep: Bun.sleep },
): Promise<T> {
  return retryAdRead(verb, read, isBusy, deadline, () => { throw new Error('AD read deadline expired') }, clock)
}

/** The receipt's row read, with the same absolute deadline as its observation. */
export function readReceiptRow<T>(
  read: () => Promise<T>,
  deadline: number,
  isBusy: (error: unknown) => boolean,
  clock: ReadRetryClock = { now: Date.now, sleep: Bun.sleep },
): Promise<T> {
  return readAdFixture('get', read, deadline, isBusy, clock)
}
