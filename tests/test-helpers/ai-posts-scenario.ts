/** Execute only real read-back/post shell tails. Native/receipt work is inert;
 * posts execute the actual fixture CLI via its existing image-boundary seam. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { hostSafeChildEnv } from './host-safe-env.ts'
import { assertNoLeak } from './credentials.ts'

export type PostTailLeg = { name: string; criterion: number; kind: 'corpus' | 'ac106' | 'ac23' | 'ac91'; phase?: 'fresh' | 'resumed'; n?: number; diagnostic?: boolean; stage?: string }
export const POST_TAIL_LEGS: readonly PostTailLeg[] = [
  { name: 'AC11 ordinary', criterion: 11, kind: 'corpus', n: 2 },
  { name: 'AC11 case_03', criterion: 11, kind: 'corpus', n: 3 },
  ...(['fresh', 'resumed'] as const).flatMap(phase => [
    { name: `AC12 ${phase}`, criterion: 12, kind: 'corpus' as const, n: 2, phase },
    { name: `AC20 ordinary ${phase}`, criterion: 20, kind: 'corpus' as const, n: 2, phase },
    { name: `AC20 diagnostic ${phase}`, criterion: 20, kind: 'corpus' as const, n: 2, phase, diagnostic: true },
  ]),
  { name: 'AC106', criterion: 106, kind: 'ac106' },
  { name: 'AC23 compact', criterion: 23, kind: 'ac23', stage: 'compact' },
  { name: 'AC23 resume', criterion: 23, kind: 'ac23', stage: 'resume' },
  { name: 'AC91', criterion: 91, kind: 'ac91' },
]

function tail(source: string, leg: PostTailLeg): string {
  let start: number, end: number
  if (leg.kind === 'corpus') {
    start = source.indexOf('        if [[ "${AI_CRITERION}" == 11 && "${n}" == 3 ]]; then\n            wait_until')
    end = source.indexOf('        if [[ "${FIXTURE}" == hz_*', start)
  } else if (leg.kind === 'ac106') {
    start = source.indexOf("        printf '{\"case\":\"AC106\",\"messages\":1}")
    end = source.indexOf('    elif [[ "${AI_CRITERION}" == 23 ]]', start)
  } else if (leg.kind === 'ac23') {
    start = source.indexOf('            real_dm "${REAL_LABEL}" "Read the outer sender attributes')
    end = source.indexOf('        done', start)
  } else {
    start = source.indexOf('        for kind in dm thread; do')
    end = source.indexOf('    fi\nfi\nprintf', start)
  }
  if (start < 0 || end <= start) throw new Error('missing read-back/post tail: ' + leg.name)
  return source.slice(start, end)
}

type WantedPost = { channel: string; json?: Record<string, unknown>; text?: string; threadRule?: string; thread_ts?: string }
type PostCall = { args: string[]; wanted: unknown; code: number }

/** One synchronous child costs about 50 ms. No scenario is sourced, no native
 * agent is on PATH, and wait_until evaluates once instead of sleeping. Receipt
 * races/re-polling remain covered by test33-receipt-boundary's actual waits. */
export function runPostTail(source: string, leg: PostTailLeg, hasPost: boolean, otherPhaseOnly = false) {
  const root = mkdtempSync(join(tmpdir(), 'ai-post-tail-'))
  const current = join(root, leg.phase ?? 'fresh'), other = join(root, leg.phase === 'resumed' ? 'fresh' : 'resumed')
  const expected = join(current, 'expected')
  mkdirSync(expected, { recursive: true }); mkdirSync(other)
  const files: Record<string, Record<string, unknown>> = { '1.json': { case: 'decoy', body: 'wrong row' } }
  const dm = 'D0CURRENT', channel = `C0ROW${leg.criterion}${leg.n ?? 1}`, thread = '9.000001'
  let wanted: WantedPost[], readbacks: string[], failure: string
  if (leg.kind === 'corpus') {
    const n = leg.n!, label = `case_${String(n).padStart(2, '0')}`
    files[`${n}.json`] = { case: label, attributes: { chat_id: channel, user_id: 'U0CURRENT', via: 'mention' }, body: ' current row <&> \n ' }
    writeFileSync(join(expected, 'corpus.json'), JSON.stringify(Array.from({ length: n }, (_, i) => ({ msg: { chat_id: i === n - 1 ? channel : 'C0DECOY' } }))))
    wanted = [{ channel, json: files[`${n}.json`]!, threadRule: 'any' }]
    readbacks = [`${n}.json:${n}`, `${n}.json:${n}`]
    failure = `recorded: AC${leg.criterion} FAIL plain-text-only read-back (${label}): no reply-tool post`
  } else if (leg.kind === 'ac106') {
    files['1.json'] = { case: 'AC106', messages: 1 }
    wanted = [{ channel: dm, json: files['1.json'], threadRule: 'any' }]
    readbacks = ['1.json:2']
    failure = 'recorded: AC106 FAIL plain-text-only read-back (AC106): no reply-tool post'
  } else if (leg.kind === 'ac23') {
    files[`${leg.stage}.json`] = { case: `AC23-${leg.stage}`, user: 'stub-u0current', user_id: 'U0CURRENT', chat_id: dm, via: 'dm' }
    wanted = [{ channel: dm, json: files[`${leg.stage}.json`]! }]
    readbacks = [`${leg.stage}.json:${leg.stage === 'compact' ? 2 : 3}`]
    failure = 'AC23 readback was not posted using reply'
  } else {
    files['dm.json'] = { case: 'AC91-DM', destination: 'dm' }
    files['thread.json'] = { case: 'AC91-thread', destination: 'thread' }
    wanted = [{ channel: dm, text: JSON.stringify(files['dm.json']) }, { channel, thread_ts: thread, text: JSON.stringify(files['thread.json']) }]
    readbacks = ['dm.json:1', 'thread.json:2']
    failure = 'AC91 reply destination/thread mismatch'
  }
  const record = join(current, 'posts.jsonl'), calls = join(root, 'calls.jsonl'), events = join(root, 'events')
  const matching = wanted.map(w => ({ event: 'api', method: 'chat.postMessage', channel: w.channel,
    text: w.text ?? JSON.stringify(w.json), thread_ts: w.threadRule === 'any' ? '8.000001' : w.thread_ts }))
  const rows = hasPost ? matching : [{ type: 'assistant', text: JSON.stringify(wanted[0]!.json ?? wanted[0]!.text) }]
  const driver = join(root, 'posts-driver.ts'), script = join(root, 'tail.sh')
  try {
    for (const [name, value] of Object.entries(files)) writeFileSync(join(expected, name), JSON.stringify(value))
    writeFileSync(record, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    writeFileSync(join(other, 'posts.jsonl'), (otherPhaseOnly ? matching : []).map(row => JSON.stringify(row)).join('\n') + '\n')
    writeFileSync(calls, ''); writeFileSync(events, '')
    writeFileSync(driver, `import { appendFileSync, readFileSync } from 'node:fs'
import { runFixture } from ${JSON.stringify(new URL('./test33-receipt-boundary.ts', import.meta.url).pathname)}
const args = process.argv.slice(2)
if (args[0] !== 'posts') throw new Error('unexpected assertion command')
const result = await runFixture('fixtures/real-case-assertions.ts', [args[0], process.env.HOME!, 'current', '', '', ...args.slice(1)])
appendFileSync(process.env.POST_CALLS!, JSON.stringify({ args, wanted: JSON.parse(readFileSync(args[2]!, 'utf8')), code: result.code }) + '\\n')
appendFileSync(process.env.TAIL_EVENTS!, 'posts\\n')
for (const line of result.err) console.error(line)
process.exitCode = result.code
`)
    writeFileSync(script, `set -euo pipefail
fail() { printf '%s\\n' "$*" >&2; exit 1; }
ai_readback() { printf 'readback:%s:%s\\n' "\${1##*/}" "$2" >> "$TAIL_EVENTS"; }
ai_spoof_readback() { printf 'spoof:%s\\n' "\${1:-guard}" >> "$TAIL_EVENTS"; ai_readback "$EXPECTED/3.json" 3; }
real_ac20_diagnostic_readback() { printf 'diagnostic\\n' >> "$TAIL_EVENTS"; ai_readback "$@"; }
real_wait_idle() { printf 'idle\\n' >> "$TAIL_EVENTS"; }
real_dm() { :; }
real_wait_delivery() { printf 'delivery\\n' >> "$TAIL_EVENTS"; if [[ "\${3:-}" == -- ]]; then "\${@:4}"; fi; }
wait_until() { local reason="$2"; shift 2; "$@" || fail "$reason"; }
case_assert() { if [[ "$1" == posts ]]; then bun "$POST_DRIVER" "$@"; else printf '%s\\n' "$1" >> "$TAIL_EVENTS"; fi; }
${tail(source, leg)}
`)
    const syntax = spawnSync('bash', ['-n', script], { env: hostSafeChildEnv(root, { tools: ['bash'] }),
      encoding: 'utf8', timeout: 1000 })
    const child = spawnSync('bash', [script], { env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'bun'], extras: {
      EXPECTED: expected, SCENARIO_SLACK_RECORD: record, REAL_KEY: 'current', REAL_LABEL: 'current', REAL_USER: 'U0CURRENT',
      REAL_CHANNEL: channel, THREAD: thread, stage: leg.stage ?? 'compact', n: String(leg.n ?? 1),
      CASE_DIAGNOSTIC: 'current-case fixture=synthetic',
      AI_CRITERION: String(leg.criterion), AI_DELIVERY_PHASE: leg.phase ?? 'fresh', REAL_AGENT_AC20_DIAGNOSTICS: leg.diagnostic ? 'decision21c' : '',
      POST_DRIVER: driver, POST_CALLS: calls, TAIL_EVENTS: events,
    } }), encoding: 'utf8', timeout: 4000 })
    const posts: PostCall[] = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const result = { code: child.status, signal: child.signal, error: child.error, stderr: child.stderr, stdout: child.stdout,
      syntax: { code: syntax.status, signal: syntax.signal, error: syntax.error, stderr: syntax.stderr },
      posts: posts.map(p => ({ ...p, args: p.args.map(arg => arg.startsWith(current) ? relative(current, arg) : arg) })),
      events: readFileSync(events, 'utf8').trim().split('\n'), wanted, readbacks, failure,
      otherPhasePosts: readFileSync(join(other, 'posts.jsonl'), 'utf8').trim().split('\n').filter(Boolean).length }
    assertNoLeak(result)
    return result
  } finally { rmSync(root, { recursive: true, force: true }) }
}
