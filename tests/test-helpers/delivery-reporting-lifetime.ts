/** A composed test may clean up its engine before its separately owned notice
 * harness. Dispose readers before that engine closes/removes its queue. */
import type { DeliveryQueue } from '../../src/delivery-queue.ts'
const readers = new WeakMap<DeliveryQueue, Set<() => void>>()
export function beforeDeliveryQueueClose(queue: DeliveryQueue, dispose: () => void): () => void {
  let set = readers.get(queue)
  if (!set) readers.set(queue, set = new Set())
  set.add(dispose)
  return () => { set.delete(dispose); if (!set.size && readers.get(queue) === set) readers.delete(queue) }
}
export function closeDeliveryQueueReaders(queue: DeliveryQueue): void {
  const set = readers.get(queue)
  readers.delete(queue)
  for (const dispose of set ?? []) dispose()
}
