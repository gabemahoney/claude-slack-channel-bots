/**
 * reaction-journal-compat.test.ts — SR-9.2: journals the current server writes, with per-persona Queued Reaction names, the
 * Off marker, holds and compact forms, replay with no lost work through CSCB v0.19.5's own queue. That release's adoption then
 * writes a name beside an Off marker, and the current server treats that record as named: it adds and cleans up that name.
 *
 * tests/fixtures/cscb-0.19.5-journal/ holds the release's queue runtime as data. Its SHA-256 values are pinned here, apart from
 * its SHA256SUMS sidecar, and it runs only from a temp copy in a scratch-home Bun child: no PATH tools, --no-install, bounded.
 * Every journal lives under the test's temp root; no install, package script, network, git, Docker or agent-director is used.
 *
 * SPDX-License-Identifier: MIT
 */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _resetAckTracker } from '../src/ack-tracker.ts'
import type { QueueItem, SlackKey } from '../src/delivery-queue.ts'
import { _resetReactionsInForce } from '../src/persona-reactions.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { heldSlackInput, memoryHold, queuePath, readQueue } from './test-helpers/delivery-queue.ts'
import { runInFakeHome, type FakeHomeRunResult } from './test-helpers/fake-home-subprocess.ts'
import { makeQueuedAckHarness, type QueuedAckHarness } from './test-helpers/queued-ack.ts'

const FIXTURE = join(import.meta.dir, 'fixtures', 'cscb-0.19.5-journal')
/** Calculated independently from release commit dd0db0001d3d5f242af086d054ce10b5371621d0 (tag v0.19.5); kept apart from SHA256SUMS. */
const PINNED: Readonly<Record<string, string>> = {
  'package.json': '126c9a0e71ced8dcef5ef96829d614be008690ece1a529cd63d747c9aeefaef6',
  'src/delivery-queue.ts': '43775fd50d1d8f70fae872dd85414e76cf96a997131be455f3f3cf3cd12bd484',
  'src/atomic-write.ts': '04484a345dd95d587d4c184916e3664339fd302590f7918aafee584974310aac',
  'src/durable-journal.ts': '063d9df648f960259d774f30d071ab1274a7931fd420391b150d9e431626afdd',
  'src/delivery-constants.ts': 'bf87d08d3fd050ab684c586f9dc1e69f946cf954e1d37c598863fda6822771f6',
  'src/persona-identity.ts': 'ad1cf29043cbf221ff9d2e246614f6140179cb66f0a61c231c4b45ae599865c8',
  'src/test-stall-attribution.ts': '5271b0b38ae395685db380b7078a398ef66a9ecf0085e68eb91ebcf5d645a30e',
}
const SOURCES = Object.keys(PINNED).filter(file => file.startsWith('src/'))
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
/** Fail unless every pinned file under `root` has its pinned SHA-256: checked before the closure is copied or run. */
function verifyClosure(root: string): void {
  expect(Object.fromEntries(Object.keys(PINNED).map(file => [file, sha256(join(root, file))]))).toEqual(PINNED)
}

const roots: string[] = [], harnesses: QueuedAckHarness[] = []
const scratch = (prefix: string) => { const root = mkdtempSync(join(tmpdir(), prefix)); roots.push(root); return root }
beforeEach(() => { _resetAckTracker(); _resetReactionsInForce() })
afterEach(async () => {
  try { for (const h of harnesses.splice(0)) await h.cleanup() } finally {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
    _resetAckTracker(); _resetReactionsInForce()
  }
})

test('the fixture holds exactly the pinned v0.19.5 release files; its manifest agrees with the pins, and its value imports stay inside it', () => {
  verifyClosure(FIXTURE)
  expect(readdirSync(FIXTURE).sort()).toEqual(['PROVENANCE.md', 'SHA256SUMS', 'package.json', 'src'])
  expect(readdirSync(join(FIXTURE, 'src')).sort()).toEqual(SOURCES.map(file => file.slice('src/'.length)).sort())
  const manifest = readFileSync(join(FIXTURE, 'SHA256SUMS'), 'utf8').trim().split('\n').map(line => line.split(/\s+/))
  expect(Object.fromEntries(manifest.map(([hash, file]) => [file, hash]))).toEqual(PINNED)
  expect(JSON.parse(readFileSync(join(FIXTURE, 'package.json'), 'utf8'))).toMatchObject({ name: 'claude-slack-channel-bots', version: '0.19.5' })
  // Only node built-ins and the closure's own files are imported for their values; every other import is type-only, erased at load.
  const closure = new Set(SOURCES.map(file => `./${file.slice('src/'.length)}`))
  for (const file of SOURCES) {
    for (const [, typeOnly, spec] of readFileSync(join(FIXTURE, file), 'utf8').matchAll(/^import\s+(type\s+)?[\s\S]*?\sfrom\s+'([^']+)'/gm)) {
      expect({ file, spec, allowed: typeOnly !== undefined || spec!.startsWith('node:') || closure.has(spec!) }).toEqual({ file, spec, allowed: true })
    }
  }
})

/** One unclosed item as either reader shows it: identity, content, fixed bytes, hold and its stored Queued Reaction choice. */
const view = (item: QueueItem) => ({
  seq: item.accepted.seq, ts: item.accepted.ts, text: item.accepted.text, fixed: item.fixed?.parts ?? null, hold: item.hold?.state ?? null,
  released_at: item.accepted.released_at ?? null, queued_ack_reaction: item.accepted.queued_ack_reaction ?? null,
  queued_ack_reaction_off: item.accepted.queued_ack_reaction_off ?? null,
})
const unclosed = (item: QueueItem) => !item.delivered && !item.abandoned && !item.withdrawn
/**
 * The v0.19.5 reader's pass in the child, with `mod` (its delivery-queue module) and `input` in scope: its validator over every
 * journal line as written, then its real queue's start (which compacts), replay, adoption of a name onto the name-less Off
 * record, and stop. `view` and the unclosed filter are the ones above.
 */
const HISTORICAL_PASS = `
  const { readFileSync } = require('node:fs')
  const { join } = require('node:path')
  const lines = key => readFileSync(join(input.stateDir, 'queue', key + '.jsonl'), 'utf8').split('\\n').filter(Boolean)
  const valid = Object.fromEntries(input.keys.map(key => [key, lines(key).map(line => mod.isQueueRecord(JSON.parse(line)))]))
  const view = item => ({ seq: item.accepted.seq, ts: item.accepted.ts, text: item.accepted.text, fixed: item.fixed ? item.fixed.parts : null,
    hold: item.hold ? item.hold.state : null, released_at: item.accepted.released_at ?? null,
    queued_ack_reaction: item.accepted.queued_ack_reaction ?? null, queued_ack_reaction_off: item.accepted.queued_ack_reaction_off ?? null })
  const events = []
  const queue = mod.createDeliveryQueue({ stateDir: input.stateDir, now: () => input.now, onEvent: event => { events.push(event.type) } })
  await queue.start()
  const replayed = Object.fromEntries(input.keys.map(key => [key, {
    items: queue.items(key).filter(item => !item.delivered && !item.abandoned && !item.withdrawn).map(view),
    open: queue.openCount(key),
    closed: input.closed[key].map(slackKey => queue.lookupSlackKey(key, slackKey)?.seq ?? null),
  }]))
  const adopted = await queue.rememberQueuedReaction(input.adopt.key, input.adopt.seq, input.adopt.name)
  const after = view(queue.item(input.adopt.key, input.adopt.seq))
  const findings = queue.startupFindings().map(finding => finding.type)
  await queue.stop()
  process.stdout.write(JSON.stringify({ valid, events, replayed, adopted, after, findings }) + '\\n')
`

/** Store `key`'s reply to the harness root under a Memory Hold, as the current queue writes it, with `choice`. */
async function storeHeld(h: QueuedAckHarness, key: string, ts: string, choice: { queued_ack_reaction?: string; queued_ack_reaction_off?: true }): Promise<number> {
  const channel = h.event.channel as string
  const input = heldSlackInput(memoryHold(h.e.clock.now()), { channel, ts, key: { chat_id: channel, ts }, text: `${key} held reply`, ...choice })
  const stored = await h.e.queue.acceptDecided(key, input.key!, () => ({ store: input }), { channel, root: input.hold!.thread_ts })
  if (stored.status !== 'accepted' || !stored.item) throw new Error('held store failed')
  return stored.item.accepted.seq
}

test('journals the current server writes replay unchanged through v0.19.5, whose adoption writes a name beside Off; the current server then adds and cleans up that name', async () => {
  const h = await makeQueuedAckHarness(); harnesses.push(h)
  const keys = ['alpha', 'beta'], channel = h.event.channel as string, ack = h.inForce().ack_reaction
  const ts = (n: number) => `1700000000.00000${n}`, slackKey = (n: number): SlackKey => ({ chat_id: channel, ts: ts(n) })
  // alpha, compacted by the current queue: a named message delivered (a key fact), an Off message waiting, and a named reply whose
  // Memory Hold was released (folded into released_at).
  h.launch('alpha', { queued_ack_reaction: 'alpha_named' })
  await h.receive('alpha', { ts: ts(1), text: 'alpha delivered' }); await h.deliver()
  h.e.p().row.state = 'working'
  h.launch('alpha', { queued_ack_reaction: false })
  await h.receive('alpha', { ts: ts(2), text: 'alpha waiting with Queued Off' })
  const released = await storeHeld(h, 'alpha', ts(3), { queued_ack_reaction: 'alpha_named' })
  await h.e.queue.resolveHolds('alpha', [{ seq: released, outcome: 'released', at: h.e.clock.now() }])
  await h.e.queue.compact('alpha')
  // beta, uncompacted: a named message delivered, an Off reply still held, and a named message waiting.
  await h.receive('beta', { ts: ts(1), text: 'beta delivered' }); await h.deliver('beta')
  h.e.p('beta').row.state = 'working'
  await storeHeld(h, 'beta', ts(4), { queued_ack_reaction_off: true })
  await h.receive('beta', { ts: ts(5), text: 'beta waiting' })

  const offSeq = h.item('alpha', ts(2)).accepted.seq, betaName = h.inForce('beta').queued_ack_reaction
  if (!ack || !betaName) throw new Error('Expected both default reaction names')
  const expected = Object.fromEntries(keys.map(key => [key, { items: h.e.queue.items(key).filter(unclosed).map(view), open: h.e.queue.openCount(key), closed: [1] }]))
  expect(expected.alpha!.items.map(item => [item.ts, item.queued_ack_reaction, item.queued_ack_reaction_off, item.hold, item.released_at !== null])).toEqual([
    [ts(2), null, true, null, false], [ts(3), 'alpha_named', null, null, true]])
  expect(expected.beta!.items.map(item => [item.ts, item.queued_ack_reaction, item.queued_ack_reaction_off, item.hold])).toEqual([
    [ts(4), null, true, 'unresolved'], [ts(5), betaName, null, null]])
  // Compact summaries carry no reaction field; no record carries any reaction field but the stored name or the Off marker.
  expect(readQueue(h.e.root).flatMap(record => record.kind === 'accepted' && 'compact' in record ? [[record.compact, Object.keys(record).some(field => field.includes('reaction'))]] : []).sort())
    .toEqual([['allocation', false], ['key', false]])
  for (const key of keys) {
    expect([...new Set(readQueue(h.e.root, key).flatMap(record => Object.keys(record).filter(field => /reaction|ack|token|config/i.test(field))))].sort())
      .toEqual(['queued_ack_reaction', 'queued_ack_reaction_off'])
  }

  // The current queue stops; v0.19.5 reads, compacts and adopts; then the current queue reopens.
  const copy = scratch('cscb-0.19.5-closure-'), home = scratch('cscb-0.19.5-home-'), childTmp = scratch('cscb-0.19.5-tmp-')
  const written: Record<string, string> = {}
  let child: FakeHomeRunResult | undefined, rewritten = ''
  await h.restartServer(false, stateDir => {
    for (const key of keys) written[key] = readFileSync(queuePath(stateDir, key), 'utf8')
    verifyClosure(FIXTURE)
    for (const file of Object.keys(PINNED)) { mkdirSync(dirname(join(copy, file)), { recursive: true }); copyFileSync(join(FIXTURE, file), join(copy, file)) }
    verifyClosure(copy)
    child = runInFakeHome({ home, modulePath: join(copy, 'src', 'delivery-queue.ts'), call: HISTORICAL_PASS, cwd: copy, tools: [], noInstall: true,
      timeoutMs: 20_000, env: { TMPDIR: childTmp },
      input: { stateDir, keys, now: h.e.clock.now(), closed: { alpha: [slackKey(1)], beta: [slackKey(1)] }, adopt: { key: 'alpha', seq: offSeq, name: 'historical_queue' } } })
    rewritten = readFileSync(queuePath(stateDir, 'alpha'), 'utf8')
  })
  // Trust nothing from the child before its home and exit.
  expect(child!.observedHomedir).toBe(home)
  expect({ status: child!.status, stderr: child!.stderr }).toEqual({ status: 0, stderr: '' })
  const result = JSON.parse(child!.payloadStdout)
  assertNoLeak({ stdout: child!.stdout, stderr: child!.stderr, result })
  expect(result.valid).toEqual(Object.fromEntries(keys.map(key => [key, written[key]!.split('\n').filter(Boolean).map(() => true)])))
  expect({ unreadable: result.events.filter((type: string) => type === 'record-unreadable' || type.includes('quarantin')), findings: result.findings }).toEqual({ unreadable: [], findings: [] })
  expect(result.replayed).toEqual(expected)
  // v0.19.5 adopts a name onto the name-less Off record, keeping the marker: both fields, on disk.
  expect(result.adopted).toBe('historical_queue')
  expect(result.after).toMatchObject({ seq: offSeq, queued_ack_reaction: 'historical_queue', queued_ack_reaction_off: true })
  const rewrittenRecords = rewritten.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
  expect(rewrittenRecords.filter(record => record.kind === 'accepted' && record.seq === offSeq && !('compact' in record)))
    .toMatchObject([{ ts: ts(2), text: 'alpha waiting with Queued Off', queued_ack_reaction: 'historical_queue', queued_ack_reaction_off: true }])

  // The current server reads that record as named: its stored name wins over the marker and over alpha's own Queued Off.
  expect(h.e.queue.startupFindings().filter(finding => finding.type === 'record-unreadable')).toEqual([])
  expect(h.item('alpha', ts(2)).accepted).toMatchObject({ queued_ack_reaction: 'historical_queue', queued_ack_reaction_off: true })
  expect(h.item('beta', ts(4)).accepted).toMatchObject({ queued_ack_reaction_off: true })
  expect(h.item('beta', ts(4)).accepted.queued_ack_reaction).toBeUndefined()
  const calls = (key: string, method: 'reactionsAdd' | 'reactionsRemove', n: number) => h.stub(key).calls[method].filter(call => 'timestamp' in call && call.timestamp === ts(n)).map(call => call.name)
  await h.recover()
  expect(calls('alpha', 'reactionsAdd', 2)).toEqual(['historical_queue'])
  await h.deliver()
  expect([calls('alpha', 'reactionsAdd', 2), calls('alpha', 'reactionsRemove', 2)]).toEqual([['historical_queue', ack], ['historical_queue']])
  expect((await h.reply({ message_id: ts(2) })).isError).toBeUndefined()
  expect([calls('alpha', 'reactionsRemove', 2), h.visible('alpha', ts(2))]).toEqual([['historical_queue', ack], []])
  // beta's held Off reply never gets a reaction.
  expect([calls('beta', 'reactionsAdd', 4), calls('beta', 'reactionsRemove', 4)]).toEqual([[], []])
  assertNoLeak({ logs: h.n.logs, journals: writtenFile(join(h.e.root, 'queue')) })
})
