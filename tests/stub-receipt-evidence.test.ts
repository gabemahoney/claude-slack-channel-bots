import { expect, spyOn, test } from 'bun:test'
import { pairReceipt, type ReceiptPairingEvidence } from './integration/fixtures/stub-submission-audit.ts'
import { redactSlackLogText } from '../src/slack-log-redaction.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX } from './test-helpers/credentials.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const hello = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
const world = '486ea46224d1bb4fb680f34f7c9ad96a8f24ec88be73ea8e5a6c65260e9cb8a7'
const session = '11111111-1111-4111-8111-111111111111'
const oldSession = '22222222-2222-4222-8222-222222222222'
function fixture() {
  const row = { instance_id: 'cscb_p', session_id: session, busy_send: 'covered' }
  const held = { command: 'submitted', event: 'UserPromptSubmit', text_hash: hello, at: '1.050', ...row }
  const old = { ...held, text_hash: world, session_id: oldSession, at: '0.900' }
  const hooks = [old, { ...old, command: 'receipt', event: 'Stop', at: '0.950' }, held,
    { ...held, instance_id: 'cscb_other', at: '1.060' }]
  const queue = [
    { kind: 'accepted', seq: 1, compact: 'key', received_at: 800, delivered_at: 950 },
    { kind: 'fixed', seq: 1, parts: ['hello'] },
    { kind: 'accepted', seq: 2, received_at: 1001, channel: 'CROOM', ts: '1.001', text: 'private accepted text' },
    { kind: 'fixed', seq: 2, parts: ['world'] },
    { kind: 'sent', seq: 2, part: 1, attempt: 1, send_kind: 'text', at: 1002 },
  ]
  const evidence: ReceiptPairingEvidence = {
    local_hooks: [held], redact: redactSlackLogText,
    read_order: [
      { stage: 'local-hooks', started_at: 1100, finished_at: 1101 },
      { stage: 'queue', started_at: 1102, finished_at: 1103 },
      { stage: 'all-session-hooks', started_at: 1104, finished_at: 1105 },
    ],
    queue_reads: [{ file: 'live', read_started_at: 1102, read_finished_at: 1103,
      before: { dev: 1, ino: 10, size: 301, mtime_ms: 1002 },
      after: { dev: 1, ino: 10, size: 307, mtime_ms: 1103 },
      path_after: { dev: 1, ino: 11, size: 200, mtime_ms: 1103 },
      bytes: 301, complete_bytes: 299, last_line_complete: false }],
  }
  return { row, held, hooks, queue, evidence }
}

test('receipt failure emits one complete input record and preserves the pairing error', () => {
  const f = fixture(), lines: string[] = []
  const log = spyOn(console, 'error').mockImplementation(line => { lines.push(String(line)) })
  try {
    expect(() => pairReceipt(f.queue, f.hooks, undefined, f.row, f.evidence))
      .toThrow('text-matching-no-unique-accepted-item')
  } finally { log.mockRestore() }
  expect(lines).toHaveLength(1)
  expect(lines[0]!.startsWith('stub-receipt-evidence: ')).toBe(true)
  const record = JSON.parse(lines[0]!.slice('stub-receipt-evidence: '.length))
  expect(record).toEqual({
    event: 'receipt-pairing-failure', reason: 'text-matching-no-unique-accepted-item',
    row: { instance_id: 'cscb_p', session_id: '11111111-1111-4111-8111-111111111111', busy_send: 'covered' }, route: 'covered', target: null,
    read_order: [
      { stage: 'local-hooks', started_at: 1100, finished_at: 1101 },
      { stage: 'queue', started_at: 1102, finished_at: 1103 },
      { stage: 'all-session-hooks', started_at: 1104, finished_at: 1105 },
    ],
    queue_reads: [{ file: 'live', read_started_at: 1102, read_finished_at: 1103,
      before: { dev: 1, ino: 10, size: 301, mtime_ms: 1002 },
      after: { dev: 1, ino: 10, size: 307, mtime_ms: 1103 },
      path_after: { dev: 1, ino: 11, size: 200, mtime_ms: 1103 },
      bytes: 301, complete_bytes: 299, last_line_complete: false }],
    local_hooks: [{ command: 'submitted', event: 'UserPromptSubmit', text_hash: hello, at: '1.050', instance_id: 'cscb_p', session_id: session }],
    all_session_hooks: [
      { command: 'submitted', event: 'UserPromptSubmit', text_hash: world, at: '0.900', instance_id: 'cscb_p', session_id: oldSession },
      { command: 'receipt', event: 'Stop', text_hash: world, at: '0.950', instance_id: 'cscb_p', session_id: oldSession },
      { command: 'submitted', event: 'UserPromptSubmit', text_hash: hello, at: '1.050', instance_id: 'cscb_p', session_id: session },
      { command: 'submitted', event: 'UserPromptSubmit', text_hash: hello, at: '1.060', instance_id: 'cscb_other', session_id: session },
    ],
    held: [{ command: 'submitted', event: 'UserPromptSubmit', text_hash: hello, at: '1.050', instance_id: 'cscb_p', session_id: session,
      match_count: 0, matches: [] }],
    identity_counts: { full_accepted: 1, fixed_parts: 1, submitted: 2, receipt: 1, held: 1 },
    identities: [{ seq: 2, part: 1, text_hash: world }],
    queue: [
      { seq: 1, storage: ['key'], state: [
        { kind: 'accepted', compact: 'key', received_at: 800, delivered_at: 950 }, { kind: 'fixed' },
      ], fixed_parts: [{ part: 1, bytes: 5, text_hash: hello }] },
      { seq: 2, storage: ['full'], state: [
        { kind: 'accepted', received_at: 1001, channel: 'CROOM', ts: '1.001' }, { kind: 'fixed' },
        { kind: 'sent', part: 1, attempt: 1, send_kind: 'text', at: 1002 },
      ], fixed_parts: [{ part: 1, bytes: 5, text_hash: world }] },
    ],
  })
  expect(lines[0]).not.toContain('private accepted text')
  expect(lines[0]).not.toContain('hello')
  expect(lines[0]).not.toContain('world')
  assertNoLeak(lines[0])
  console.log('receipt evidence sample: ' + lines[0])
})

test('successful and pending receipt pairing emit nothing and never build failure evidence', () => {
  const f = fixture()
  const log = spyOn(console, 'error').mockImplementation(() => {})
  const evidence = { ...f.evidence, get read_order(): never { throw Error('must remain lazy') } }
  try {
    const queue = [{ kind: 'accepted', seq: 1 }, { kind: 'fixed', seq: 1, parts: ['hello'] }]
    expect(pairReceipt(queue, [f.held], undefined, f.row, evidence)).toBe(f.held)
    expect(pairReceipt(queue, [], undefined, f.row, evidence)).toBeUndefined()
    expect(log).not.toHaveBeenCalled()
  } finally { log.mockRestore() }
})

test('failure evidence redacts untrusted metadata and ignores unselected text fields', () => {
  const f = fixture(), lines: string[] = []
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'receipt-evidence')
  Object.assign(f.held, { session_id: secret, at: secret, event: secret, text: 'private hook text' })
  f.row.session_id = secret
  const log = spyOn(console, 'error').mockImplementation(line => { lines.push(String(line)) })
  try {
    expect(() => pairReceipt(f.queue, f.hooks, undefined, f.row, f.evidence))
      .toThrow('text-matching-no-unique-accepted-item')
  } finally { log.mockRestore() }
  expect(lines).toHaveLength(1)
  assertNoLeak(lines[0])
  expect(lines[0]).not.toContain('private hook text')
  expect(lines[0]).not.toContain('private accepted text')
})

test.each(['render', 'stderr'])('failure %s errors cannot replace the original pairing error', boundary => {
  const f = fixture()
  let renders = 0
  if (boundary === 'render') f.evidence.redact = () => { renders++; throw Error('render failed') }
  const log = spyOn(console, 'error').mockImplementation(() => { throw Error('stderr failed') })
  try {
    expect(() => pairReceipt(f.queue, f.hooks, undefined, f.row, f.evidence))
      .toThrow('text-matching-no-unique-accepted-item')
    expect(log).toHaveBeenCalledTimes(boundary === 'stderr' ? 1 : 0)
    expect(renders).toBe(boundary === 'render' ? 1 : 0)
  } finally { log.mockRestore() }
})

test.each([
  { label: 'absent', capability: {}, expectedRow: { instance_id: 'cscb_p', session_id: session } },
  { label: 'legacy', capability: { busy_send: 'legacy' }, expectedRow: { instance_id: 'cscb_p', session_id: session, busy_send: 'legacy' } },
  { label: 'unexpected', capability: { busy_send: 'unexpected-mode' }, expectedRow: { instance_id: 'cscb_p', session_id: session, busy_send: 'unexpected-mode' } },
])('legacy receipt failure retains $label capability and local-hook reuse', ({ capability, expectedRow }) => {
  const f = fixture(), lines: string[] = []
  const row = { instance_id: f.row.instance_id, session_id: f.row.session_id, ...capability }
  f.evidence.read_order[2]!.stage = 'reuse-local-hooks'
  const log = spyOn(console, 'error').mockImplementation(line => { lines.push(String(line)) })
  try {
    expect(() => pairReceipt(f.queue, [f.held], undefined, row, f.evidence))
      .toThrow('text-matching-no-unique-accepted-item')
  } finally { log.mockRestore() }
  expect(lines).toHaveLength(1)
  const record = JSON.parse(lines[0]!.slice('stub-receipt-evidence: '.length))
  expect(record.row).toEqual(expectedRow)
  expect(record).toMatchObject({
    route: 'legacy', all_session_hooks: null,
    read_order: [{ stage: 'local-hooks', started_at: 1100, finished_at: 1101 },
      { stage: 'queue', started_at: 1102, finished_at: 1103 },
      { stage: 'reuse-local-hooks', started_at: 1104, finished_at: 1105 }],
    identity_counts: { full_accepted: 1, fixed_parts: 1, submitted: 1, receipt: 0, held: 1 },
  })
  assertNoLeak(lines)
})

test('failure evidence hashes an unsafe raw capability instead of leaking it', () => {
  const f = fixture(), lines: string[] = []
  f.row.busy_send = fakeToken(BOT_TOKEN_PREFIX, 'busy-send')
  const log = spyOn(console, 'error').mockImplementation(line => { lines.push(String(line)) })
  try {
    expect(() => pairReceipt(f.queue, [f.held], undefined, f.row, f.evidence))
      .toThrow('text-matching-no-unique-accepted-item')
  } finally { log.mockRestore() }
  expect(lines).toHaveLength(1)
  const record = JSON.parse(lines[0]!.slice('stub-receipt-evidence: '.length))
  expect(record.row.busy_send).toMatch(/^invalid:sha256:[a-f0-9]{64}:bytes:\d+$/)
  assertNoLeak(lines)
})

function readerHarness(options: { afterStatError?: Error; pathStatError?: Error; readError?: Error; absent?: boolean } = {}) {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/shared-stub-permission.ts'), 'utf8')
  const declaration = source.match(/^function boundedText\([\s\S]*?^\}/m)![0]
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(declaration)
  const calls: string[] = [], closed: number[] = []
  let stats = 0
  const read = new Function('openSync', 'fstatSync', 'readSync', 'lstatSync', 'closeSync', 'constants', 'requireFact', 'Date', 'existsSync',
    js + '; return boundedText')(
    () => { calls.push('open'); return 9 },
    () => {
      calls.push('fstat')
      if (stats++ && options.afterStatError) throw options.afterStatError
      return { isFile: () => true, dev: 1, ino: 10, size: stats > 1 ? 5 : 4, mtimeMs: 7 }
    },
    (_fd: number, bytes: Buffer) => {
      calls.push('read')
      if (options.readError) throw options.readError
      bytes.write('{}\n{'); return 4
    },
    () => {
      calls.push('lstat')
      if (options.pathStatError) throw options.pathStatError
      return { dev: 1, ino: 11, size: 2, mtimeMs: 8 }
    },
    (fd: number) => { calls.push('close'); closed.push(fd) }, { O_RDONLY: 0, O_NONBLOCK: 1, O_NOFOLLOW: 2 },
    (v: unknown) => { if (!v) throw Error('reader assertion') }, { now: () => 1000 },
    () => { calls.push('exists'); return !options.absent })
  return { read, calls, closed }
}

test('actual queue reader retains descriptor/path replacement and partial-line facts without changing bytes', () => {
  const { read, calls, closed } = readerHarness(), facts: unknown[] = []
  expect(read('/scratch/queue', false, 1024, (f: unknown) => { facts.push(f) })).toBe('{}\n{')
  expect(calls).toEqual(['open', 'fstat', 'read', 'fstat', 'lstat', 'close'])
  expect(closed).toEqual([9])
  expect(facts).toEqual([{ read_started_at: 1000, read_finished_at: 1000,
    before: { dev: 1, ino: 10, size: 4, mtime_ms: 7 }, after: { dev: 1, ino: 10, size: 5, mtime_ms: 7 },
    path_after: { dev: 1, ino: 11, size: 2, mtime_ms: 8 }, bytes: 4, complete_bytes: 3, last_line_complete: false }])
})

test.each([
  { label: 'second fstat', options: { afterStatError: Error('after stat failed') },
    after: null, path_after: { dev: 1, ino: 11, size: 2, mtime_ms: 8 } },
  { label: 'path stat', options: { pathStatError: Error('path stat failed') },
    after: { dev: 1, ino: 10, size: 5, mtime_ms: 7 }, path_after: null },
])('queue reader preserves bytes and closes when $label fails independently', ({ options, after, path_after }) => {
  const { read, calls, closed } = readerHarness(options), facts: unknown[] = []
  expect(read('/scratch/queue', false, 1024, (f: unknown) => { facts.push(f) })).toBe('{}\n{')
  expect(calls).toEqual(['open', 'fstat', 'read', 'fstat', 'lstat', 'close'])
  expect(closed).toEqual([9])
  expect(facts).toEqual([{ read_started_at: 1000, read_finished_at: 1000,
    before: { dev: 1, ino: 10, size: 4, mtime_ms: 7 }, after, path_after,
    bytes: 4, complete_bytes: 3, last_line_complete: false }])
})

test.each([{ label: 'successful read', fails: false }, { label: 'failed read', fails: true }])(
  'queue reader preserves $label outcome and closes after diagnostic failure', ({ fails }) => {
  const original = Error('original read failed')
  const { read, calls, closed } = readerHarness(fails ? { readError: original } : {})
  let caught: unknown, result: unknown, diagnostics = 0
  try {
    result = read('/scratch/queue', false, 1024, () => { diagnostics++; throw Error('diagnostic failed') })
  } catch (error) { caught = error }
  expect(caught).toBe(fails ? original : undefined)
  expect(result).toBe(fails ? undefined : '{}\n{')
  expect(diagnostics).toBe(1)
  expect(calls).toEqual(['open', 'fstat', 'read', 'fstat', 'lstat', 'close'])
  expect(closed).toEqual([9])
})

test('absent queue keeps its empty result when its diagnostic callback fails', () => {
  const { read, calls, closed } = readerHarness({ absent: true }), facts: unknown[] = []
  expect(read('/scratch/queue', true, 1024, (f: unknown) => { facts.push(f); throw Error('diagnostic failed') })).toBe('')
  expect(facts).toEqual([{ absent: true, read_started_at: 1000, read_finished_at: 1000,
    before: null, after: null, path_after: null, bytes: 0, complete_bytes: 0, last_line_complete: null }])
  expect(calls).toEqual(['exists'])
  expect(closed).toEqual([])
})
