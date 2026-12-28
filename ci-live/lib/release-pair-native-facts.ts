/** Native transcript/journal projection. Delivery records are classified by the installed package's parser. */
import { digest, requirePair } from './release-pair.ts'

export function nativePairFacts(raw: string, journalRaw: string, parse: (r: unknown) => { kind: string; text?: string },
  expected: { channel: string; ts: string; user: string; nonce: string; model: string; agent: 'codex' | 'claude' }) {
  requirePair(raw.endsWith('\n') && journalRaw.endsWith('\n'), 'PAIR_INCOMPLETE_NATIVE_FILES')
  const records = raw.trimEnd().split('\n').map(line => JSON.parse(line))
  const journal = journalRaw.trimEnd().split('\n').map(line => JSON.parse(line))
  const inputs = records.map(parse).filter(r => r.kind === 'take-in' && r.text?.startsWith('<channel ')
    && r.text.includes(`chat_id="${expected.channel}"`) && r.text.includes(`ts="${expected.ts}"`)
    && r.text.includes(`user_id="${expected.user}"`))
  const accepted = journal.filter(r => r.kind === 'accepted' && r.source === 'slack' && r.key?.chat_id === expected.channel
    && r.key.ts === expected.ts && r.user === expected.user)
  const durable = accepted.length === 1 && journal.some(r => r.kind === 'delivered' && r.seq === accepted[0].seq)
  let usage = 0, model = false, reply = false
  const matches = (name: unknown, value: any) => {
    if (typeof name === 'string' && name.endsWith('__reply') && value?.chat_id === expected.channel
      && value?.thread_ts === expected.ts && value?.text === expected.nonce) reply = true
  }
  for (const r of records) {
    if (expected.agent === 'claude' && r.type === 'assistant') {
      if (r.message?.model === expected.model || (expected.model.includes('/') && expected.model.endsWith('/' + r.message?.model))) model = true
      usage += Number(r.message?.usage?.output_tokens ?? 0)
      for (const part of Array.isArray(r.message?.content) ? r.message.content : []) if (part.type === 'tool_use') matches(part.name, part.input)
    }
    if (expected.agent === 'codex') {
      if (r.type === 'turn_context' && r.payload?.model === expected.model) model = true
      if (r.type === 'event_msg' && r.payload?.type === 'token_count') usage = Math.max(usage,
        Number(r.payload.info?.total_token_usage?.output_tokens ?? 0))
      if (r.type === 'response_item' && r.payload?.type === 'function_call') {
        let args: unknown
        try { args = JSON.parse(r.payload.arguments) } catch { /* an incomplete call proves nothing */ }
        matches(r.payload.name, args)
      }
    }
  }
  return { received: inputs.length === 1, durable, model, nativeTool: reply, usage,
    transcriptSha256: digest(raw), journalSha256: digest(journalRaw) }
}
