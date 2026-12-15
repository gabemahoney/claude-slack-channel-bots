/** Async-local client ownership lets shared guards retain their production
 * classification while engine reconnects use the isolated client. */
import { createOperationScope } from './operation-scope.ts'
import type { Client } from 'agent-director'
export interface DeliveryAdScope {
  current(key: string): { client: Client; beforeCall(): void } | undefined
  run<T>(key: string, client: Client, beforeCall: () => void, work: () => Promise<T>): Promise<T>
}
export function createDeliveryAdScope(): DeliveryAdScope {
  const storage = createOperationScope<{ key: string; client: Client; beforeCall(): void }>()
  return {
    current(key) { const s = storage.getStore(); return s?.key === key ? s : undefined },
    run: (key, client, beforeCall, work) => storage.run({ key, client, beforeCall }, work),
  }
}
