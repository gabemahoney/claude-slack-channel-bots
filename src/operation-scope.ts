/** Private caller contexts share one exit boundary for independently owned work.
 * Each scope has its own key; no registry retains engine or client instances. */
import { AsyncLocalStorage } from 'node:async_hooks'

const contexts = new AsyncLocalStorage<ReadonlyMap<symbol, unknown>>()

export function createOperationScope<T>() {
  const key = Symbol('operation scope')
  return {
    getStore: (): T | undefined => contexts.getStore()?.get(key) as T | undefined,
    run<R>(value: T, work: () => R): R {
      return contexts.run(new Map([...(contexts.getStore() ?? []), [key, value]]), work)
    },
  }
}

/** Leave every private operation/client frame, including across queued awaits. */
export function runOutsideOperationScopes<T>(work: () => T): T { return contexts.exit(work) }
