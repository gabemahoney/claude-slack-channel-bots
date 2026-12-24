/** Fixture-owned lifecycle observations, importable without starting the driver. */
import { readAdFixture, type ReadRetryClock } from './ad-read-retry.ts'

/** A bounded read may finish late, but a late row cannot satisfy an observation. */
export async function readDriverRow<T>(
  read: () => Promise<T>,
  deadline: number,
  isBusy: (error: unknown) => boolean,
  clock: ReadRetryClock,
): Promise<T> {
  const row = await readAdFixture('get', read, deadline, isBusy, clock)
  if (clock.now() >= deadline) throw new Error('AD read deadline expired')
  return row
}

/** Retry busy reads within one observation window; other rejections still escape. */
export async function waitForDriverState<T extends { state: string }>(
  read: () => Promise<T>,
  allowed: readonly string[],
  deadline: number,
  isBusy: (error: unknown) => boolean,
  clock: ReadRetryClock,
): Promise<T> {
  while (clock.now() < deadline) {
    const row = await readDriverRow(read, deadline, isBusy, clock)
    if (allowed.includes(row.state)) return row
    const remaining = deadline - clock.now()
    if (remaining <= 0) break
    await clock.sleep(Math.min(250, remaining))
  }
  throw new Error('AD row never reached the expected state')
}
