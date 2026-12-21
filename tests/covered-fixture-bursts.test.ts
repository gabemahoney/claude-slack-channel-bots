import { expect, test } from 'bun:test'
import { redactSlackLogText } from '../src/slack-log-redaction.ts'
import { assertNoLeak, sentinelInMessage, LEAK_SENTINEL, REDACTED_SENTINEL_TAIL } from './test-helpers/credentials.ts'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { formatFixtureError, coveredScenarioAssertion, pairReceipt, textHash, type HookRecord } from './integration/fixtures/stub-submission-audit.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import ts from 'typescript'

function burst(groups: number[][] = [[2, 3], [4], [5], [6], [7], [8]]) {
  const row = { busy_send: 'covered', instance_id: 'cscb_burst', session_id: 'session' }
  const seqs = groups.flat(), queue: any[] = [], hooks: HookRecord[] = []
  const reference = seqs.map(seq => ({ kind: 'accepted', seq, ts: `${seq}.001` }))
  queue.push(...reference, ...seqs.map(seq => ({ kind: 'fixed', seq, parts: [`part-${seq}`] })))
  seqs.forEach((seq, i) => queue.push({ kind: 'submitted', seq, part: 1, attempt: 1, at: 1000 + i * 10,
    ...row, caller_uuid: 'caller', delivery_request_id: `request-${seq}` }))
  groups.forEach((group, g) => {
    const base = 2000 + g * 1000
    group.forEach((seq, i) => hooks.push({ command: 'covered-take-in', event: 'FileChanged',
      text_hash: textHash(`part-${seq}`), ...row, at: String((base + i) / 1000) }))
    group.forEach((seq, i) => {
      const hook = { text_hash: textHash(`part-${seq}`), ...row }
      hooks.push({ ...hook, command: 'submitted', event: 'none', at: String((base + 20 + i * 20) / 1000) },
        { ...hook, command: 'ordinary-receipt', event: 'none', at: String((base + 30 + i * 20) / 1000) })
      queue.push({ kind: 'delivered', seq, part: 1, at: base + 500 + i,
        receipt: { path: 'agent-director:get-delivery', uuid: `request-${seq}` }, ad: { session_id: row.session_id } })
    })
    hooks.push({ ...row, command: 'ordinary-stop', event: 'Stop', at: String((base + 400) / 1000),
      text_hash: textHash(`part-${group.at(-1)}`) })
  })
  const results: any[] = []
  const check = (mode = 'fifo', args = ['open', 'reference']) => coveredScenarioAssertion(mode, row, queue, hooks, args, reference, results)
  return { row, queue, hooks, reference, results, check }
}

function heldBurst() {
  const f = burst([[5, 6, 7], [8, 9, 10], [11]])
  f.queue.splice(0, f.queue.length, ...f.queue.filter(r => r.kind !== 'delivered'))
  f.hooks.splice(0, f.hooks.length, ...f.hooks.filter(h => ['submitted', 'covered-take-in'].includes(h.command)))
  f.hooks.filter(h => h.command === 'submitted').forEach(h => { h.event = 'UserPromptSubmit' })
  return f
}

test('b.vz1 accept: recorded test-47 burst shape shares its first Stop', () => {
  expect(burst().check()).toBe(true)
})
test('b.vz1 accept: exact synthetic replay of j20261211235623-4f4faa run.log:38', () => {
  const f = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/covered-fifo-burst.json'), 'utf8'))
  expect(coveredScenarioAssertion('fifo', f.row, f.queue, f.hooks, ['open', 'reference'], f.reference)).toBe(true)
})
test('b.vz1 accept: test-66 two three-Message wakes preserve Pair completion order', () => {
  expect(burst([[5, 6, 7], [8, 9, 10], [11]]).check()).toBe(true)
})
test('b.vz1 accept: test-66 Held sees both wakes before any receipt', () => {
  expect(heldBurst().check('held', ['5.001', '-', '7'])).toBe(true)
})
test('b.vz1 accept: Held take-in callback can precede its later worker record', () => {
  const f = heldBurst()
  f.hooks.splice(0, f.hooks.length, ...f.hooks.filter(h => h.command !== 'submitted' || h.text_hash === textHash('part-5')))
  expect(f.check('held', ['5.001', '-', '7'])).toBe(true)
})
test('b.vz1 accept: physical Pair order may differ from queue order after Memory Hold release', () => {
  expect(burst([[2, 3, 1]]).check()).toBe(true)
})
test('b.vz1 shared snapshots retain physical Pair and delivery order across a compacted suffix', () => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/fmk-texts.ts'), 'utf8')
  const start = source.indexOf('function sharedMergeQueueRecords('), end = source.indexOf('async function sharedQueueRecords(', start)
  const code = ts.transpile(source.slice(start, end), { target: ts.ScriptTarget.ES2022 })
  const merge = new Function(code + '\nreturn sharedMergeQueueRecords')()
  const prior = [{ kind: 'submitted', seq: 2 }, { kind: 'submitted', seq: 3 }, { kind: 'delivered', seq: 2 }]
  const current = [{ kind: 'submitted', seq: 3 }, { kind: 'submitted', seq: 1 }, { kind: 'delivered', seq: 3 }, { kind: 'delivered', seq: 1 }]
  const merged = merge([current, prior], () => '')
  expect(merged.filter((r: any) => r.kind === 'submitted').map((r: any) => r.seq)).toEqual([2, 3, 1])
  expect(merged.filter((r: any) => r.kind === 'delivered').map((r: any) => r.seq)).toEqual([2, 3, 1])
  const damaged = merge([[...current.slice(0, 2), current[3], current[2]], prior], () => '')
  // The snapshot must preserve a planted ordering fault for its caller to see.
  expect(damaged.filter((r: any) => r.kind === 'delivered').map((r: any) => r.seq)).toEqual([2, 1, 3])
})
test('b.vz1 accept: test-46 tail intent before head take-in has its own Held Result', () => {
  const f = heldBurst()
  f.hooks.splice(0, f.hooks.length, ...f.hooks.filter(h => h.text_hash === textHash('part-5')))
  f.queue.splice(0, f.queue.length, ...f.queue.filter(r => r.seq === 5 || r.seq === 6))
  f.results.push({ caller_uuid: 'caller', delivery_request_id: 'request-6', at: 9000, lookup: 'found', result: {
    caller_uuid: 'caller', request_id: 'request-6', instance_id: f.row.instance_id, class: 'held', final: false, resend_safe: false, launch_token: null } })
  expect(f.check('held', ['5.001', '6.001', '2'])).toBe(true)
})
test('b.vz1 accept: test-50 seq 11-13 intents behind an open holder remain untaken', () => {
  const f = burst([[10, 11, 12, 13]])
  f.queue.splice(0, f.queue.length, ...f.queue.filter(r => r.kind !== 'delivered'))
  f.hooks.splice(0, f.hooks.length, ...f.hooks.filter(h => h.command === 'submitted' && h.text_hash === textHash('part-10')))
  f.hooks[0]!.event = 'UserPromptSubmit'
  expect(f.check('held-items', ['10', '11', '12', '13'])).toBe(true)
  for (const mode of ['undispatched', 'pending']) expect(f.check(mode, mode === 'pending' ? ['11.001'] : ['11'])).toBe(false)
})

test.each(['missing-first-stop', 'reversed-stops'] as const)('review CR2 ordinary wake ownership: %s', fault => {
  const f = burst([[2], [3]])
  f.hooks.forEach(h => { h.wake_id = h.text_hash === textHash('part-2') ? 'wake-one' : 'wake-two' })
  expect(f.check()).toBe(true)
  const one = f.hooks.find(h => h.command === 'ordinary-stop' && h.wake_id === 'wake-one')!
  if (fault === 'missing-first-stop') f.hooks.splice(f.hooks.indexOf(one), 1)
  else { one.at = '5'; f.hooks.find(h => h.command === 'ordinary-stop' && h.wake_id === 'wake-two')!.at = '4' }
  let reason = ''
  expect(coveredScenarioAssertion('fifo', f.row, f.queue, f.hooks, ['open', 'reference'], f.reference, [], r => { reason = r })).toBe(false)
  expect(reason).toBe(fault === 'reversed-stops' ? 'overtake' : 'count/head-binding')
})
test('review CR2 recorded legacy replay cannot borrow a later wake Stop', () => {
  const f = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/covered-fifo-burst.json'), 'utf8'))
  expect(coveredScenarioAssertion('fifo', f.row, f.queue, f.hooks, ['open', 'reference'], f.reference)).toBe(true)
  f.hooks.splice(f.hooks.findIndex((h: HookRecord) => h.command === 'ordinary-stop'), 1)
  expect(coveredScenarioAssertion('fifo', f.row, f.queue, f.hooks, ['open', 'reference'], f.reference)).toBe(false)
})
test('review CR2 legacy wake boundaries use record order when callback timestamps tie', () => {
  const f = burst([[2], [3]])
  const first = f.hooks.find(h => h.command === 'submitted')!
  f.hooks.find(h => h.command === 'covered-take-in' && h.text_hash === textHash('part-3'))!.at = first.at
  f.hooks.splice(f.hooks.findIndex(h => h.command === 'ordinary-stop'), 1)
  expect(f.check()).toBe(false)
})
test('review CR2 one ordinary wake shares its own explicitly bound Stop', () => {
  const f = burst([[2, 3]])
  f.hooks.forEach(h => { h.wake_id = 'shared-wake' })
  expect(f.check()).toBe(true)
})

test.each(['covered-take-in', 'submitted', 'ordinary-receipt', 'delivered', 'stop', 'duplicate-delivery',
  'missing-delivery', 'duplicate-submission', 'refused', 'sent', 'submission-blocked'])(
  'b.vz1 FIFO planted fault rejects %s', fault => {
    const f = burst([[2, 3]])
    if (['covered-take-in', 'submitted', 'ordinary-receipt'].includes(fault)) {
      const first = f.hooks.find(h => h.command === fault && h.text_hash === textHash('part-2'))!
      const next = f.hooks.find(h => h.command === fault && h.text_hash === textHash('part-3'))!
      ;[first.at, next.at] = [next.at, first.at]
    }
    if (fault === 'delivered') {
      const i = f.queue.findIndex(r => r.kind === 'delivered'), next = f.queue[i + 1]
      ;[f.queue[i], f.queue[i + 1]] = [next, f.queue[i]]
    }
    if (fault === 'stop') {
      // A successor's own Stop before the predecessor's receipt cannot borrow
      // the later common Stop to hide an early completion.
      const h = f.hooks.find(h => h.command === 'ordinary-receipt' && h.text_hash === textHash('part-3'))!
      f.hooks.push({ ...h, command: 'ordinary-stop', event: 'Stop', at: '2.025' })
    }
    if (fault === 'duplicate-delivery') f.queue.push({ ...f.queue.find(r => r.kind === 'delivered') })
    if (fault === 'missing-delivery') f.queue.splice(f.queue.findIndex(r => r.kind === 'delivered'), 1)
    if (fault === 'duplicate-submission') f.hooks.push({ ...f.hooks.find(h => h.command === 'submitted')! })
    if (['refused', 'sent', 'submission-blocked'].includes(fault)) f.queue.push({ kind: fault, seq: 3, attempt: 1 })
    expect(f.check()).toBe(false)
  })

test.each(['covered-take-in', 'submitted', 'receipt', 'delivered', 'duplicate-submission', 'unproven-head',
  'refused', 'sent', 'submission-blocked'])(
  'b.vz1 Held planted fault rejects %s', fault => {
    const f = heldBurst()
    if (['covered-take-in', 'submitted'].includes(fault)) {
      const head = f.hooks.find(h => h.command === fault)!, next = f.hooks.find(h => h.command === fault && h.text_hash === textHash('part-6'))!
      ;[head.at, next.at] = [next.at, head.at]
    }
    if (fault === 'receipt') f.hooks.push({ ...f.hooks.find(h => h.command === 'submitted' && h.text_hash === textHash('part-6'))!, command: 'receipt', event: 'Stop', at: '9' })
    if (fault === 'delivered') f.queue.push({ kind: 'delivered', seq: 6, part: 1, at: 9000,
      receipt: { path: 'agent-director:get-delivery', uuid: 'request-6' }, ad: { session_id: f.row.session_id } })
    if (fault === 'duplicate-submission') f.hooks.push({ ...f.hooks.find(h => h.command === 'submitted')! })
    if (fault === 'unproven-head') f.hooks.splice(0, f.hooks.length, ...f.hooks.filter(h => h.text_hash !== textHash('part-5')))
    if (['refused', 'sent', 'submission-blocked'].includes(fault)) f.queue.push({ kind: fault, seq: 6, attempt: 1 })
    expect(f.check('held', ['5.001', '-', '7'])).toBe(false)
  })

test.each(['covered-take-in', 'submitted', 'receipt', 'delivered', 'refused', 'sent', 'submission-blocked'])(
  'b.vz1 held-items planted fault rejects %s', fault => {
    const f = heldBurst()
    f.hooks.splice(0, f.hooks.length, ...f.hooks.filter(h => h.text_hash === textHash('part-5')))
    if (['covered-take-in', 'submitted', 'receipt'].includes(fault)) f.hooks.push({ ...f.hooks[0]!, command: fault, text_hash: textHash('part-6') })
    else f.queue.push({ kind: fault, seq: 6, part: 1 })
    expect(f.check('held-items', ['5', '6'])).toBe(false)
  })

test.each(['undispatched', 'pending'])('b.vz1 strict %s never permits covered intent, input or delivery', mode => {
  for (const kind of ['submitted', 'sent', 'delivered']) {
    const f = burst([[2]])
    f.queue.splice(0, f.queue.length, ...f.queue.filter(r => !['submitted', 'sent', 'delivered'].includes(r.kind)))
    f.hooks.length = 0
    const args = mode === 'pending' ? ['2.001'] : ['2']
    expect(f.check(mode, args)).toBe(true)
    f.queue.push({ kind, seq: 2, part: 1 })
    expect(f.check(mode, args)).toBe(false)
  }
})

test('b.vz1 covered manual receipt-only advances pairing within a wake; Typed semantics stay unchanged', () => {
  const f = heldBurst(), head = f.hooks.find(h => h.command === 'submitted')!
  f.hooks.push({ ...head, command: 'receipt-only' })
  expect(pairReceipt(f.queue, f.hooks, undefined, f.row)?.text_hash).toBe(textHash('part-6'))
  // Uncovered callers still recognize only their existing receipt command.
  expect(pairReceipt(f.queue, f.hooks, undefined, { ...f.row, busy_send: undefined })?.text_hash).toBe(textHash('part-5'))
})

test.each(['46-held', '66-held', '66-fifo', '47-fifo'] as const)('b.vz1 unchanged Typed jq rejects send-ahead: %s', site => {
  const root = mkdtempSync(join(tmpdir(), 'typed-oracle-'))
  try {
    const file = site.startsWith('46') ? 'test-46-shared-channel-recovery.sh' : site.startsWith('47')
      ? 'test-47-shared-channel-upgrade.sh' : 'test-66-shared-channel-recovery-own-post.sh'
    const source = readFileSync(join(import.meta.dir, 'integration', file), 'utf8')
    const name = site === '46-held' ? 'head_only' : site === '66-held' ? 'live_head_only' : site === '66-fifo' ? 'live_fifo_order' : 'old_queue_delivered'
    const body = source.slice(source.indexOf(`\n${name}() {`), source.indexOf('\n}', source.indexOf(`\n${name}() {`)))
    const predicate = /jq -se[^']*'([\s\S]*?)'\s+"\$\{SNAP/.exec(body)?.[1]
    if (!predicate) throw Error('missing real legacy jq predicate')
    const rows: any[] = Array.from({ length: 7 }, (_, i) => ({ kind: 'accepted', seq: i + 1, ts: `${i + 1}.001` }))
    const reference = join(root, 'reference.jsonl')
    writeFileSync(reference, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    rows.push({ kind: 'sent', seq: 1, at: 1000 })
    if (site.endsWith('fifo')) for (let seq = 1; seq <= 7; seq++) {
      rows.push({ kind: 'delivered', seq, at: seq * 2000 })
      if (seq > 1) rows.push({ kind: 'sent', seq, at: (seq - 1) * 2000 + 1 })
    }
    const args = ['-se', '--arg', 'head', '1.001', '--arg', 'tail', '2.001', '--arg', 'ts', '1.001', '--arg', 'route', 'legacy', '--slurpfile', 'ref', reference, predicate]
    const invoke = () => spawnSync('jq', args, { input: rows.map(r => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8', timeout: 3000, env: hostSafeChildEnv(root, { tools: ['jq'] }) })
    const good = invoke()
    expect(good.stderr).toBe(''); expect(good.status).toBe(0)
    if (site.endsWith('held')) rows.push({ kind: 'sent', seq: 2, at: 1500 })
    else rows.find(r => r.kind === 'sent' && r.seq === 2)!.at = 1999
    const bad = invoke()
    expect(bad.stderr).toBe(''); expect(bad.status).toBe(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// Keep predicate/reason controls separate from the complete main-wiring case,
// while poisoning the same forbidden diagnostic fields in their error inputs.
function diagnosticError(error: Error): Error {
  error.message += ` (${sentinelInMessage('covered-fixture')})`
  return Object.assign(error, { errDetails: LEAK_SENTINEL, data: LEAK_SENTINEL,
    original: { message: LEAK_SENTINEL }, headers: { authorization: LEAK_SENTINEL },
    body: LEAK_SENTINEL, stack: LEAK_SENTINEL })
}

test.each(['overtake', undefined] as const)('b.vz1 CLI prints assertion reason or generic evidence error: %s', reason => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-submission-audit.ts'), 'utf8')
  const catchBody = source.slice(source.lastIndexOf('  catch (error) {') + '  catch (error) {'.length, source.lastIndexOf('    process.exitCode = 1'))
  // Only execute the real diagnostic statements with inert process/console;
  // never invoke its image-only observer or CLI entrypoint on the host.
  const body = catchBody.replace('(error as { evidenceReason?: string })?', 'error?')
  const lines: string[] = []
  new Function('scenarioReason', 'assertionReason', 'scenarioEvidence', 'process', 'scenarioFailureEvidence', 'error', 'console', 'describeError', body)(
    reason, reason, {}, { argv: ['', '', 'worker-scenario'] }, () => ({}), diagnosticError(Error('private error')), { error: (line: string) => lines.push(line) }, (error: unknown) => formatFixtureError(error, redactSlackLogText))
  assertNoLeak(lines)
  expect(lines.at(-1)?.startsWith('FAIL: stub-submission-audit: ' + (reason ?? 'unreadable or invalid fixture evidence') + ': ')).toBe(true)
  expect(lines.at(-1)).toContain(`private error (${REDACTED_SENTINEL_TAIL})`)
})

test.each(['undispatched', 'fifo-count', 'fifo-argument'] as const)('review CR3 real predicate-to-catch path: %s', fault => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-submission-audit.ts'), 'utf8')
  const start = source.indexOf('        if (!coveredScenarioAssertion('), end = source.indexOf("        console.log('covered')", start)
  const catchBody = source.slice(source.lastIndexOf('  catch (error) {') + '  catch (error) {'.length, source.lastIndexOf('    process.exitCode = 1'))
  const code = ts.transpile(`let scenarioReason, assertionReason; try { ${source.slice(start, end)} } catch (error) { diagnosticError(error); ${catchBody} }`, { target: ts.ScriptTarget.ES2022 })
  const f = burst([[2]]), lines: string[] = []
  const mode = fault === 'undispatched' ? 'undispatched' : 'fifo'
  const args = fault === 'undispatched' ? ['2'] : fault === 'fifo-count' ? ['2.001', '9'] : ['absent', '1']
  new Function('coveredScenarioAssertion', 'mode', 'row', 'queue', 'hooks', 'args', 'reference', 'results', 'scenarioEvidence', 'process', 'scenarioFailureEvidence', 'console', 'describeError', 'diagnosticError', code)(
    coveredScenarioAssertion, mode, f.row, f.queue, f.hooks, args, f.reference, [], {}, { argv: ['', '', 'worker-scenario'] }, () => ({}), { error: (line: string) => lines.push(line) }, (error: unknown) => formatFixtureError(error, redactSlackLogText), diagnosticError)
  assertNoLeak(lines)
  expect(lines.at(-1)?.startsWith('FAIL: stub-submission-audit: count/head-binding: ')).toBe(true)
  expect(lines.at(-1)).toContain(`covered scenario evidence failed (${REDACTED_SENTINEL_TAIL})`)
})

// Inert declaration extraction only: no stub entrypoint, AD, tmux, image,
// lifecycle hook or client is executed on the host.
test.each(['distinct', 'duplicate'] as const)('b.vz1 manual wake: %s Messages', kind => {
  const root = mkdtempSync(join(tmpdir(), 'manual-wake-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
    const declaration = (name: string) => {
      const start = source.indexOf(`\n${name}() {`) + 1
      const end = source.indexOf('\n}\n', start)
      if (start <= 0 || end < start) throw Error('missing declaration')
      return source.slice(start, end + 3)
    }
    const setup = source.slice(source.indexOf('DISPLAY_TEXT=""'), source.indexOf('display_record() {'))
    const shell = join(root, 'manual.sh')
    writeFileSync(shell, `set -euo pipefail
STUB_DIR="$1"; SESSION_ID=own; REALCWD="$1"; TRANSCRIPT="$1/transcript"; HOOK_FILE="$1/payload"
MODE=displayed-states; MODE_DISPLAYED_STATES=displayed-states; MODE_SILENT=silent
MODE_LINGER_ON_EXIT=linger; MODE_EXIT_ON_PAUSE=exit; MODE_TRANSCRIPT_ON_FIRST_MESSAGE=first; MODE_SLOW_EXIT=slow
SENTINEL=fixture-sentinel; REPORTED=1; DISPLAY_CONTROL="$1/controls"; DISPLAY_NEXT=0; DISPLAY_PERSIST_CURSOR=0
PROMPT_HOOKS=(inert); STOP_HOOKS=(inert)
stub_self_exit() { printf '%s\\n' "$1" >&2; exit "$2"; }
fire_hooks() { :; }
display_payload() { :; }
display_record() { printf '%s %s %s\\n' "$1" "$2" "\${4:-\${DISPLAY_TEXT_HASH:-}}" >> "$STUB_DIR/events"; }
append_user_receipt() { printf '%s\\n' "$1" >> "$STUB_DIR/receipts"; }
${setup}
${declaration('take_in')}
${declaration('covered_take_body')}
${declaration('display_controls')}
covered_take_body $'[agent-director: message 1 of 2]\\nfirst\\n\\n[agent-director: message 2 of 2]\\n${kind === 'distinct' ? 'second' : 'first'}'
printf 'receipt\\nreceipt\\n' > "$DISPLAY_CONTROL"
display_controls
`)
    const result = spawnSync('bash', [shell, root], { encoding: 'utf8', timeout: 5000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'sha256sum', 'jq'] }) })
    if (kind === 'duplicate') {
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('duplicate-held-input')
    } else {
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      expect(readFileSync(join(root, 'receipts'), 'utf8')).toBe('first\nsecond\n')
      const events = readFileSync(join(root, 'events'), 'utf8').trim().split('\n')
      expect(events.filter(e => e.startsWith('submitted UserPromptSubmit '))).toEqual([
        `submitted UserPromptSubmit ${textHash('first')}`, `submitted UserPromptSubmit ${textHash('second')}`])
      expect(events.filter(e => e.startsWith('receipt Stop '))).toHaveLength(1)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
