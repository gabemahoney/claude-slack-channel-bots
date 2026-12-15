/** First native input may create the transcript. Import-safe identity checks. */
export interface NativeInputTarget { instance: string; cwd: string; covered?: boolean }
function check(value: unknown, reason: string): asserts value { if (!value) throw new Error(reason) }
function identity(row: any, target: NativeInputTarget) {
  check(typeof target.instance === 'string' && target.instance.length > 0 && typeof target.cwd === 'string'
    && target.cwd.length > 0, 'native input target is absent')
  check(row?.instance_id === target.instance && row.agent === 'claude' && row.cwd === target.cwd
    && typeof row.session_id === 'string' && row.session_id.length > 0, 'native input has foreign identity/session/cwd')
  if (target.covered) check(row.busy_send === 'covered', 'native input lacks coverage')
}
export function nativeInputContinuity(before: any, row: any, target: NativeInputTarget) {
  identity(before, target); identity(row, target)
  check(row.session_id === before.session_id, 'native input changed session')
  // Null/absent paths are legitimate before the first input. Once AD has
  // published a path it cannot be discarded or replaced by this experiment.
  if (typeof before.jsonl_path === 'string' && before.jsonl_path.length > 0) {
    check(row.jsonl_path === before.jsonl_path, 'native input changed known transcript')
  }
}
export function nativeInputAdmission(row: any, target: NativeInputTarget, before?: any) {
  identity(row, target)
  check(row.state === 'waiting', 'native input agent is not waiting')
  if (before) nativeInputContinuity(before, row, target)
}
export function nativeInputObservation(before: any, row: any, target: NativeInputTarget) {
  nativeInputContinuity(before, row, target)
  check(typeof row.jsonl_path === 'string' && row.jsonl_path.length > 0, 'native input has no post-input transcript')
}
