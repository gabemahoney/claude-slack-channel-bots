/** Stable stuck-row scripts supply the initial and confirmation response. */
import { isPendingWithNoLaunchStart, type PendingRowFields } from '../../src/pending-row.ts'
import type { CannedResponse } from './agent-director-stub.ts'
export function confirmedPendingReads<T>(reads: CannedResponse<T>[]): CannedResponse<T>[] {
  return reads.flatMap(read => read.kind === 'resolve' && isPendingWithNoLaunchStart(read.value as PendingRowFields) ? [read, read] : [read])
}
