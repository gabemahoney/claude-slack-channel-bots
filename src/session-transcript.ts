/** Locates a Claude transcript for exact delivery receipt matching. */
import type { GetResult, PriorSession } from 'agent-director'
import { renderLogMessageText } from './persona-connection-errors.ts'

/** The agent-director row fields the transcript is located from (`GetResult`). */
export type TranscriptRowFields = Partial<Pick<GetResult,
  'jsonl_path' | 'session_id' | 'cwd' | 'transcript_status'
>> & {
  prior_sessions?: readonly Partial<Pick<PriorSession, 'jsonl_path' | 'session_id'>>[]
}

/** The current transcript path reported by agent-director, without native-layout assumptions. Pure. */
export function locateTranscript(row: TranscriptRowFields): string | undefined {
  return row.jsonl_path || undefined
}

/** AD's transcript references, without inferring file health or conversation loss. Pure. */
export function describeTranscriptReference(row: TranscriptRowFields): string {
  const status = renderLogMessageText(row.transcript_status) || '(not reported)'
  const path = renderLogMessageText(row.jsonl_path) || '(not recorded)'
  const history = Array.isArray(row.prior_sessions) ? row.prior_sessions.length : '(not reported)'
  return `agent-director transcript_status=${status}, jsonl_path=${path}, prior_sessions=${history}; recorded references do not verify that transcript files remain readable`
}
