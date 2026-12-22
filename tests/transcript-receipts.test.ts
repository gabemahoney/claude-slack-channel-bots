/** Synthetic controls for real-scenario accounting; no native agent or credentials. */
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'
import { afterEach, expect, test, describe } from 'bun:test'
import { expectRejection, expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import * as fs from 'node:fs'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createDeliveryQueue, QUEUE_KEY_KEEP_MS, type AcceptedInput, type QueueItem } from '../src/delivery-queue.ts'
import { createDeliveryPreparation } from '../src/delivery-intake.ts'
import { receiptTextMatches } from '../src/delivery-receipt.ts'
import { buildTagParts } from '../src/tag-wrapper.ts'
import { createReplyReminders, REPLY_REMINDER_TEXT } from '../src/reply-reminder.ts'
import { NOT_NOW_RETRY_MS } from '../src/delivery-constants.ts'
import { COVERED_DELIVERY_RETRY_MS, COVERED_UNKNOWN_REPEAT_LIMIT, buildCoveredDeliveryBlockedNotice } from '../src/covered-delivery.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION, CLAUDE_COVERED_FORM_B_VERSION, CLAUDE_COVERED_UNEXAMINED_VERSION } from './fixtures/claude-covered-versions.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { acceptedRecord, deliveredRecord, fixedRecord, heldSlackInput, injectedInput, memoryHold, postHold, sentRecord, slackInput } from './test-helpers/delivery-queue.ts'
import { eligibleChannels, populationChannels, SR8_POPULATION_CHANNEL_COUNT } from './test-helpers/thread-memory.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { cannedDeliveryFacts } from './test-helpers/ad-results.ts'
import { makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { promptEntry } from './test-helpers/working-row-panes.ts'
import { packageReceiptAdapters, profileReceiptAdapters, auditReceipts, captureReceiptJournal, deliveryFailureEvidence, jsonLines, readTranscripts, receiptJournal, receiptProgress, reportUsage, threadLatency, threadSampleIntervals, THREAD_N2_MIN_SAMPLES, THREAD_N2_TYPING_MS, THREAD_N2_DELIVERY_MS, workloadItem, workloadItems, type ShimSend, type ThreadLatencyOptions, receiptAuditMode, durableCoveredReceipt, lastDeliveredUserTurn, personaTranscripts, readShimLog, receiptTakes, shimWords, shimCommand } from './integration/fixtures/transcript-receipts.ts'
import { ADMISSION_ROW_MAX_REQUESTS, checkAc76Admission, connectionVersion, projectAdmissionRow, type AdmissionAdapters, type AdmissionOptions } from './integration/fixtures/ac76-admission.ts'
import { callArgument, assertCoveredFaultBoundary, shimCalls } from './integration/fixtures/real-case-assertions.ts'
import { coveredCallResults, type CoveredCallResult } from './integration/fixtures/transcript-receipts.ts'
import { runFixture, runRealSlice, runTest33Slice, SITE_SLICES, type RealSlice, type Site, type Test33Leg, type Test33Result } from './test-helpers/test33-receipt-boundary.ts'

test('package receipt adapter loads the current profile parser and exact matcher', async () => {
  const modules: string[] = []
  const adapters = await packageReceiptAdapters(async path => {
    modules.push(path)
    return import(new URL('../src/' + path, import.meta.url).pathname)
  })
  expect(modules).toEqual(['delivery-receipt.ts', 'agent-profiles.ts'])
  expect(adapters.receiptTextMatches).toBe(receiptTextMatches)
  const record = promptEntry('exact input')
  expect(adapters.parseDeliveryTranscriptRecord('claude', record)).toEqual(CLAUDE_PROFILE.deliveryTranscript.parseRecord(record))
  expect(adapters.parseDeliveryTranscriptRecord('claude', { ...record, origin: { kind: 'agent' } })).toEqual({ kind: 'other' })
  expect(adapters.receiptTextMatches('exact input', 'exact input ')).toBe(false)
})

test.each(['missing profile', 'missing parser', 'nonfunction parser', 'missing matcher', 'nonfunction matcher', 'failed module'])(
  'package receipt adapter fails closed on %s', async mode => {
    const load = async (path: string) => {
      if (path === 'delivery-receipt.ts') return { receiptTextMatches: mode === 'missing matcher' ? undefined : mode === 'nonfunction matcher' ? true : receiptTextMatches }
      if (mode === 'failed module') throw new Error('package module failed')
      return { CLAUDE_PROFILE: mode === 'missing profile' ? undefined : {
        deliveryTranscript: { parseRecord: mode === 'nonfunction parser' ? true : undefined },
      } }
    }
    await expectRejectionToThrow(packageReceiptAdapters(load), mode === 'failed module' ? 'package module failed'
      : mode.includes('matcher') ? 'Package receipt matcher is unavailable' : 'Package receipt profile parser is unavailable')
  },
)

const coveredProofContracts = { refusalRetryMs: NOT_NOW_RETRY_MS,
  postedBlockedNotice: (persona: {key:string;name:string}) => formatPersonaNotice(persona,buildCoveredDeliveryBlockedNotice(persona)) }

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

test('b.88t native attribute case proof requires both exact metadata values and rewrite-stable whole parts', async () => {
  const h = await fixture(false)
  const records = Array.from({ length: 21 }, (_, i) => acceptedRecord(i + 1, injectedInput({ text: `case ${i + 1}` }), (i + 1) * 1000))
  const fixed = [fixedRecord(20, buildTagParts({ user: 'Dom \u200eMoorman', text: 'plain' })),
    fixedRecord(21, buildTagParts({ attachments: 'Re\u0301sume\u0301.pdf (application/pdf, 123 bytes)', text: 'plain' }))]
  const run = async (parts = fixed) => {
    writeFileSync(h.journal, [...records, ...parts].map(r => JSON.stringify(r)).join('\n') + '\n')
    return runFixture('fixtures/real-case-assertions.ts', ['fidelity-attributes', h.options.stateDir, 'alpha', h.shimLog, h.options.stateDir])
  }
  expect(await run()).toMatchObject({ code: 0, err: [], out: ['recorded: native attribute values confirmed: display name and NFD attachment'] })
  expect(await run(fixed.slice(1))).toMatchObject({ code: 1, err: ['real-case-assertions: attribute fidelity input has no fixed parts'] })
  for (const [from, to] of [['&#8206;', ''], ['Re&#769;sume&#769;.pdf', 'Résumé.pdf'],
    ['</channel>', '\u200e</channel>'], ['</channel>', 'a\u0300</channel>']]) {
    const changed = fixed.map(r => ({ ...r, parts: r.parts.map(part => part.replace(from!, to!)) }))
    const result = await run(changed)
    expect(result.code).toBe(1)
    expect(result.err.join('\n')).toMatch(/native attribute fidelity (?:value differs|part is rewrite-unstable)/)
  }
})

test('b.88t test39 generator and stub profile preserve the new attribute inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'fidelity-profile-')), path = join(root, 'control.json')
  try {
    const script = readFileSync(join(import.meta.dir, 'integration/test-39-fmk-real-fidelity.sh'), 'utf8')
    const generator = script.split("<<'INPUT'\n")[1]!.split('\nINPUT\n')[0]!
    const child = Bun.spawnSync(['python3', '-c', generator, 'fidelity', 'U0FIDELITY'], { env: hostSafeChildEnv(root, { tools: ['python3'] }), stdout: 'pipe', stderr: 'pipe' })
    expect(child.exitCode).toBe(0)
    const rows = Buffer.from(child.stdout).toString().trim().split('\n').map(line => JSON.parse(line))
    expect(rows).toHaveLength(21)
    expect(rows.slice(-2)).toEqual([
      ['b88t-attribute-display-name', 'attribute display name', { user: 'U0FIDELITYMETA' }],
      ['b88t-attribute-nfd-attachment', 'attribute attachment name', { subtype: 'file_share', files: [
        { id: 'F0FIDELITYNFD', name: 'Re\u0301sume\u0301.pdf', mimetype: 'application/pdf', size: 123 },
      ] }],
    ])
    writeFileSync(path, JSON.stringify({ tokens: [] }))
    const profile = script.split("<<'ATTR_USER'\n")[1]!.split('\nATTR_USER\n')[0]!
    const control = Bun.spawnSync(['python3', '-c', profile, path, 'U0FIDELITYMETA'], { env: hostSafeChildEnv(root, { tools: ['python3'] }), stdout: 'pipe', stderr: 'pipe' })
    expect(control.exitCode).toBe(0)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ tokens: [], users: { U0FIDELITYMETA: { profile: { display_name: 'Dom \u200eMoorman' } } } })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('b.88t fidelity requires the original Enter path without Enter-only recovery', async () => {
  const h = await fixture(false)
  await h.send(slackInput())
  h.options.expectedCount = 1
  const audit = () => auditReceipts({ ...h.options, noRetype: true }, h.entries(), h.adapters)
  expect(audit()).toMatchObject({ items: 1 })
  const sent = jsonLines(h.journal).find(r => r.kind === 'sent')
  appendFileSync(h.journal, JSON.stringify({ ...sent, attempt: 2, send_kind: 'enter' }) + '\n')
  expect(audit).toThrow('Text fidelity case needed Enter-only recovery')
  // Ordinary recovery remains permitted outside a fidelity run.
  expect(h.audit()).toMatchObject({ items: 1 })
})

test('b.88t fidelity counts a send AD refused as untyped only inside its own attempt window, still requiring one typed send', async () => {
  const h = await fixture(false)
  await h.send(slackInput(), 'refused')
  h.options.expectedCount = 1
  const audit = () => auditReceipts({ ...h.options, noRetype: true }, h.entries(), h.adapters)
  const evidence = () => deliveryFailureEvidence({ ...h.options, noRetype: true }, h.entries(), h.adapters)
  const rows = jsonLines(h.journal), calls = readFileSync(h.shimLog, 'utf8').trimEnd().split('\n')
  const sent = rows.filter(r => r.kind === 'sent'), refused = rows.find(r => r.kind === 'refused')
  // Production order: durable text intent, the shim's call, AD's refusal; then the retry types once.
  expect(sent.map(r => [r.attempt, r.send_kind])).toEqual([[1, 'text'], [2, 'text']])
  expect(refused).toMatchObject({ seq: 1, attempt: 1, at: sent[0].at + 40 })
  expect(calls.filter(line => line.includes('--text'))).toHaveLength(2)
  // Typing time is the retry's send, not the refused one (received at sent[0].at - 10).
  const receivedAt = sent[0].at - 10
  expect(audit()).toMatchObject({ items: 1, duplicates: 0, timings: [{ seq: 1, typing_ms: sent[1].at - receivedAt, delivery_ms: sent[1].at + 10 - receivedAt }] })
  expect(h.audit()).toMatchObject({ timings: [{ seq: 1, typing_ms: sent[1].at - receivedAt }] })
  // A delivery log between the refused and the typed send is inconsistent, in and outside a fidelity run.
  const serverLog = join(h.options.stateDir, 'server.log'), logLines = readFileSync(serverLog, 'utf8')
  writeFileSync(serverLog, logLines.replace(/^\[[^\]]+\](?= \[slack\] message-delivered:)/m, `[${new Date(sent[0].at + 1000).toISOString()}]`))
  expect(audit).toThrow('Negative or inconsistent delivery measurement')
  expect(h.audit).toThrow('Negative or inconsistent delivery measurement')
  writeFileSync(serverLog, logLines)
  const write = (journal: any[], shim = calls) => {
    writeFileSync(h.journal, journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(h.shimLog, shim.join('\n') + '\n')
  }
  const callAt = (line: string, at: number) => line.replace(/^call\t[^\t]+/, `call\t${at / 1000}`)
  const rejects = (journal: any[], shim = calls) => {
    write(journal, shim)
    expect(audit).toThrow('Text fidelity case retyped')
    expect(evidence()).toMatchObject({ reason: 'retyped' })
  }
  // No refusal: both sends typed.
  rejects(rows.filter(r => r.kind !== 'refused'))
  // The refusal names the other attempt's seq or a missing attempt.
  rejects(rows.map(r => r.kind === 'refused' ? { ...r, seq: 2 } : r))
  rejects(rows.map(r => r.kind === 'refused' ? { ...r, attempt: 3 } : r))
  // The refused send falls outside its window: before the intent, or after the refusal.
  rejects(rows, calls.map((line, i) => i === 0 ? callAt(line, sent[0].at - 1) : line))
  rejects(rows.map(r => r.kind === 'refused' ? { ...r, at: sent[0].at - 1 } : r))
  // An Enter-kind intent cannot excuse a text send.
  rejects(rows.map(r => r.kind === 'sent' && r.attempt === 1 ? { ...r, send_kind: 'enter' } : r))
  // One refusal excuses one send only: a second send inside the same window stays typed.
  rejects(rows, [calls[0]!, callAt(calls[0]!, sent[0].at + 20), ...calls.slice(1)])
  // An extra unpaired send after the typed one stays typed.
  rejects(rows, [...calls, callAt(calls[1]!, sent[1].at + 5)])
  // A repeated intent or refusal for the refused attempt is ambiguous and excuses nothing, so it cannot excuse two sends.
  const twoInWindow = [calls[0]!, callAt(calls[0]!, sent[0].at + 20), ...calls.slice(1)]
  rejects(rows.flatMap(r => r.kind === 'sent' && r.attempt === 1 ? [r, r] : [r]), twoInWindow)
  rejects(rows.flatMap(r => r.kind === 'sent' && r.attempt === 1 ? [r, r] : [r]))
  rejects(rows.flatMap(r => r.kind === 'refused' ? [r, r] : [r]))
  // Endpoints at recorded precision: the journal's whole milliseconds, the shim's microseconds.
  const at = (send: number) => calls.map((line, i) => i === 0 ? callAt(line, send) : line)
  write(rows, at(refused.at + 0.8))
  expect(audit()).toMatchObject({ items: 1, timings: [{ typing_ms: sent[1].at - receivedAt }] })
  write(rows, at(sent[0].at))
  expect(audit()).toMatchObject({ items: 1 })
  rejects(rows, at(refused.at + 1))
  rejects(rows, at(sent[0].at - 0.001))
  // Every send AD refused and none typed: no typing measurement, in and outside a fidelity run.
  write(rows, [calls[0]!])
  expect(audit).toThrow('Item 1 part 1 has no unrefused shim send')
  expect(h.audit).toThrow('Item 1 part 1 has no unrefused shim send')
  // Back to production evidence: passes again; outside a fidelity run both sends were always accepted.
  write(rows)
  expect(audit()).toMatchObject({ items: 1 })
  expect(h.audit()).toMatchObject({ items: 1 })
})

test('b.88t fidelity requires exactly one exact take-in per part', async () => {
  const h = await fixture(false)
  const item = await h.send(slackInput())
  h.options.expectedCount = 1
  const audit = () => auditReceipts({ ...h.options, noRetype: true }, h.entries(), h.adapters)
  expect(audit()).toMatchObject({ items: 1, duplicates: 0 })
  h.duplicate(item)
  expect(audit).toThrow('Text fidelity case taken in more than once')
  expect(deliveryFailureEvidence({ ...h.options, noRetype: true }, h.entries(), h.adapters)).toMatchObject({ reason: 'duplicate-take-in' })
  // Outside a fidelity run a duplicate take-in is only counted.
  expect(h.audit()).toMatchObject({ items: 1, duplicates: 1 })
})

/** Pure controls of the actual thread CLI verdict, after the independent
 * complete receipt audit. Wrappers and queue records use production builders.
 * These are synthetic evidence, never a native/performance acceptance. */
function threadEvidence(count = THREAD_N2_MIN_SAMPLES) {
  const channel = eligibleChannels(populationChannels(SR8_POPULATION_CHANNEL_COUNT))[0]!
  const samples = Array.from({ length: count }, (_, i) => `1800000000.${String(i + 1).padStart(6, '0')}`)
  const options: ThreadLatencyOptions = { key: 'alpha', channel, samples, delayed: samples[6]!, hung: samples[13]!, scenario: 'test-thread-control', mode: 'open' }
  const journal: any[] = [], sends: ShimSend[] = []
  const timings = samples.map((ts, i) => {
    const seq = i + 1, user = `U0SAMPLE${seq}`, name = ts === options.hung ? user : `Resolved ${seq}`
    journal.push(acceptedRecord(seq, slackInput({ channel, ts, user, key: { chat_id: channel, ts }, via: 'thread', thread_ts: '1799999999.000000' }), seq * 20000))
    const parts = buildTagParts({ chat_id: channel, message_id: ts, user_id: user, user: name, ts, thread_ts: '1799999999.000000', via: 'thread', text: `Sample ${seq}` })
    journal.push(fixedRecord(seq, parts))
    sends.push({ at: seq * 20000 + THREAD_N2_TYPING_MS, text: parts[0]!, words: [], instanceId: 'cscb_alpha' })
    return { seq, typing_ms: THREAD_N2_TYPING_MS, delivery_ms: THREAD_N2_DELIVERY_MS }
  })
  const lines: string[] = []
  return { options, journal, sends, timings, lines, run: () => threadLatency(options, timings, journal, sends, line => lines.push(line)) }
}
test('thread-latency: SR-8 N2 bounds and minimum count', () => {
  expect([THREAD_N2_MIN_SAMPLES, THREAD_N2_TYPING_MS, THREAD_N2_DELIVERY_MS]).toEqual([20, 2000, 10000])
})
test('thread-latency: 20 exact-boundary samples print every sample before the passing verdict', () => {
  const h = threadEvidence()
  // Extra later DM timings cannot displace any explicitly named sample.
  h.timings.push({ seq: 99, typing_ms: 999999, delivery_ms: 999999 })
  expect(h.run()).toBe(0)
  expect(h.lines).toHaveLength(THREAD_N2_MIN_SAMPLES + 1)
  expect(h.lines.slice(0, -1).every(l => l.startsWith('recorded: sr8 n2-sample '))).toBe(true)
  expect(h.lines[6]).toContain('lookup=delayed name=resolved verdict=pass')
  expect(h.lines[13]).toContain('lookup=hung name=fallback verdict=pass')
  expect(h.lines.at(-1)).toContain(`samples=${THREAD_N2_MIN_SAMPLES} typing_p95_ms=${THREAD_N2_TYPING_MS} delivery_p95_ms=${THREAD_N2_DELIVERY_MS}`)
  expect(h.lines.at(-1)).toEndWith('verdict=pass')
})
test('thread-latency: 19 samples are missing evidence', () => {
  const h = threadEvidence(THREAD_N2_MIN_SAMPLES - 1)
  expect(h.run()).toBe(1)
  expect(h.lines.at(-1)).toEndWith('verdict=missing')
})
test.each(['via', 'channel', 'missing timing', 'missing send', 'foreign send', 'missing fixed', 'missing name', 'duplicate sample', 'hung absent', 'delayed absent', 'hung resolved', 'delayed fallback'] as const)('thread-latency: rejects %s', change => {
  const h = threadEvidence(), item = h.journal[0]
  if (change === 'via') item.via = 'mention'
  if (change === 'channel') item.channel = 'C0OTHER'
  if (change === 'missing timing') h.timings.shift()
  if (change === 'missing send') h.sends.shift()
  if (change === 'foreign send') h.sends[0]!.instanceId = 'cscb_beta'
  if (change === 'missing fixed') h.journal.splice(1, 1)
  if (change === 'duplicate sample') h.options.samples[0] = h.options.samples[1]!
  if (change === 'hung absent') h.options.hung = '1800000001.000001'
  if (change === 'delayed absent') h.options.delayed = '1800000001.000002'
  if (['missing name', 'hung resolved', 'delayed fallback'].includes(change)) {
    const index = change === 'hung resolved' ? 13 : change === 'delayed fallback' ? 6 : 0
    const accepted = h.journal[index * 2], fixed = h.journal[index * 2 + 1]
    fixed.parts[0] = fixed.parts[0].replace(/ user="[^"]*"/, change === 'missing name' ? '' : ` user="${change === 'hung resolved' ? 'Resolved later' : accepted.user}"`)
    h.sends[index]!.text = fixed.parts[0]
  }
  expect(h.run()).toBe(1)
  expect(h.lines.at(-1)).not.toEndWith('verdict=pass')
})
test.each(['typing_ms', 'delivery_ms'] as const)('thread-latency: nearest-rank %s keeps both faulted samples', field => {
  const h = threadEvidence(), limit = field === 'typing_ms' ? THREAD_N2_TYPING_MS : THREAD_N2_DELIVERY_MS
  h.timings[13]![field] = limit + 1
  expect(h.run()).toBe(0) // the single hung outlier is the twentieth value
  expect(h.lines[13]).toContain(`${field}=${limit + 1}`)
  h.lines.length = 0
  h.timings[6]![field] = limit + 1
  expect(h.run()).toBe(1) // the delayed sample now occupies rank nineteen
  expect(h.lines.at(-1)).toEndWith('verdict=fail')
})
test.each(['typing_ms', 'delivery_ms'] as const)('thread-latency: a sample one ms above %s at the p95 rank fails', field => {
  const h = threadEvidence(), limit = field === 'typing_ms' ? THREAD_N2_TYPING_MS : THREAD_N2_DELIVERY_MS
  h.timings[19]![field] = limit + 100
  h.timings[18]![field] = limit + 1
  expect(h.run()).toBe(1)
  expect(h.lines.at(-1)).toContain(`${field === 'typing_ms' ? 'typing' : 'delivery'}_p95_ms=${limit + 1}`)
})
test.each((['strict', 'open'] as const).flatMap(mode =>
  ['pass', 'short', 'wrong via', 'absent hung', 'resolved hung', 'missing receipt'].map(change => ({ mode, change }))))('thread-latency: actual CLI $mode $change', ({ mode, change }) => {
  const h = threadEvidence(change === 'short' ? THREAD_N2_MIN_SAMPLES - 1 : THREAD_N2_MIN_SAMPLES)
  h.options.mode = mode
  const home = mkdtempSync(join(tmpdir(), 'thread-cli-'))
  cleanups.push(async () => rmSync(home, { recursive: true, force: true }))
  const transcript = join(home, 'session.jsonl'), shim = join(home, 'shim.log'), marker = join(home, 'image-marker'), cli = join(home, 'tests/integration/fixtures/transcript-receipts.ts')
  mkdirSync(join(home, 'queue'))
  mkdirSync(dirname(cli), { recursive: true })
  mkdirSync(join(home, 'tests/fixtures'), { recursive: true })
  writeFileSync(join(home, 'tests/fixtures/claude-covered-versions.ts'), readFileSync(join(import.meta.dir, 'fixtures/claude-covered-versions.ts')))
  writeFileSync(marker, '')
  // Preserve the /tests relative layout with its pure leaf dependency.
  // Only the marker location changes; the complete CLI executes as shipped.
  writeFileSync(cli, readFileSync(join(import.meta.dir, 'integration/fixtures/transcript-receipts.ts'), 'utf8')
    .replaceAll("'/etc/cscb-ci-image'", JSON.stringify(marker)))
  if (change === 'wrong via') h.journal[0].via = 'dm'
  if (change === 'absent hung') h.options.hung = '1800000001.000001'
  if (change === 'resolved hung') {
    h.journal[27].parts[0] = h.journal[27].parts[0].replace(/ user="[^"]*"/, ' user="Resolved"')
    h.sends[13]!.text = h.journal[27].parts[0]
  }
  const logs: string[] = [], takes: object[] = []
  for (const item of workloadItems(h.journal)) {
    const send = h.sends[item.seq - 1]!, at = item.received_at + THREAD_N2_DELIVERY_MS
    h.journal.push({ ...sentRecord(item.seq), at: send.at, transcript_path: transcript },
      { ...deliveredRecord(item.seq, at), receipt: { path: transcript, uuid: `take-${item.seq}` } })
    if (change !== 'missing receipt' || item.seq !== 1) takes.push({ ...promptEntry(send.text), uuid: `take-${item.seq}`, sessionId: 'session', timestamp: new Date(at).toISOString() })
    for (const [kind, time] of [['message-received', item.received_at], ['message-delivered', at]] as const)
      logs.push(`[${new Date(time).toISOString()}] [slack] ${kind}: persona="alpha" (key=alpha) source=slack chat_id=${JSON.stringify(item.channel)} ts=${JSON.stringify(item.ts)} sender_id=${JSON.stringify(item.user)}`)
  }
  writeFileSync(join(home, 'queue/alpha.jsonl'), h.journal.map(r => JSON.stringify(r)).join('\n') + '\n')
  writeFileSync(transcript, takes.map(r => JSON.stringify(r)).join('\n') + '\n')
  writeFileSync(join(home, 'server.log'), logs.join('\n') + '\n')
  writeFileSync(shim, h.sends.map(s => `call\t${s.at / 1000}\t1\t1\tbun\tsend-keys --instance-id cscb_alpha --text ${s.text.replace(/[^a-zA-Z0-9]/g, c => '\\' + c)} --no-enter`).join('\n') + '\n')
  const r = Bun.spawnSync([process.execPath, cli, 'thread-latency', home, h.options.key, shim, home,
    h.options.scenario, h.options.mode, h.options.channel, h.options.delayed, h.options.hung, ...h.options.samples], {
    env: hostSafeChildEnv(home, { extras: { CSCB_PKG_DIR: dirname(import.meta.dir), SLACK_STATE_DIR: home } }),
    stdout: 'pipe', stderr: 'pipe', timeout: 3000,
  })
  const output = r.stdout.toString()
  expect(r.exitCode).toBe(change === 'pass' ? 0 : 1)
  if (change === 'missing receipt') {
    expect(r.stderr.toString()).toContain('has no exact transcript receipt')
    expect(output).not.toContain('recorded: sr8 n2 ')
  } else {
    expect(r.stderr.toString()).toBe('')
    expect(output.split('\n').filter(l => l.startsWith('recorded: sr8 n2-sample '))).toHaveLength(h.options.samples.length)
    expect(output.trim().split('\n').at(-1)).toEndWith(`verdict=${change === 'pass' ? 'pass' : change === 'short' ? 'missing' : 'fail'}`)
    expect(output).toContain(`mode=${mode} population=100000`)
  }
  if (change === 'pass') {
    const intervals = Bun.spawnSync([process.execPath, cli, 'thread-intervals', h.options.key, h.options.channel,
      join(home, 'queue/alpha.jsonl'), ...h.options.samples], {
      env: hostSafeChildEnv(home, { extras: { SLACK_STATE_DIR: home } }), stdout: 'pipe', stderr: 'pipe', timeout: 3000,
    })
    expect(intervals.exitCode).toBe(0)
    expect(intervals.stderr.toString()).toBe('')
    expect(intervals.stdout.toString()).toBe(h.timings.map(t => [h.options.key, t.seq, t.seq * 20000, t.seq * 20000 + THREAD_N2_DELIVERY_MS].join('\t')).join('\n') + '\n')
  }
})
test.each(['pass', 'missing part', 'wrong key', 'missing acceptance', 'non-thread', 'reversed', 'nonfinite', 'duplicate sample'] as const)('thread intervals: %s', change => {
  const h = threadEvidence(2)
  // An earlier first-part receipt cannot shorten a multipart sample. Later
  // unrelated deliveries must not lengthen the selected sample either.
  h.journal[1].parts.push(h.journal[3].parts[0])
  h.journal.push(deliveredRecord(1, 21000), { ...deliveredRecord(1, 23000), part: 2 }, deliveredRecord(2, 45000), deliveredRecord(99, 999999))
  if (change === 'missing part') h.journal.splice(5, 1)
  if (change === 'wrong key') h.journal[0].key.ts = h.options.samples[1]
  if (change === 'missing acceptance') h.journal.shift()
  if (change === 'non-thread') h.journal[0].via = 'mention'
  if (change === 'reversed') h.journal[4].at = 19999
  if (change === 'nonfinite') h.journal[5].at = NaN
  if (change === 'duplicate sample') h.options.samples[1] = h.options.samples[0]!
  const intervals = () => threadSampleIntervals(h.options.key, h.options.channel, h.options.samples, h.journal)
  if (change === 'pass') expect(intervals()).toBe('alpha\t1\t20000\t23000\nalpha\t2\t40000\t45000\n')
  else expect(intervals).toThrow()
})
test('thread script: both modes carry isolated population, sequential samples and every evidence gate', () => {
  const script = readFileSync(join(import.meta.dir, 'integration/test-32-fmk-real-order.sh'), 'utf8')
  const phase = script.slice(script.indexOf('for thread_mode in strict open; do'), script.lastIndexOf('\ndone\n'))
  expect(phase).toContain('real_thread_personas "${thread_mode}"')
  expect(phase).toContain('real_seed_threads')
  expect(phase.indexOf('real_seed_threads')).toBeLessThan(phase.indexOf('start_server --live'))
  expect(phase).toContain('for ((sample=1; sample<=20; sample++)); do')
  expect(phase).toContain('real_wait_latency_admission "${REAL_KEY}" "${sample}"')
  for (const gate of ['seal first', 'seal measured', 'startup-load', 'n4', 'windows', 'concurrent-overlap'])
    expect(phase).toContain(`"${'${REAL_SR8}'}" ${gate} "${'${REAL_THREAD_CONTEXT[@]}'}"`)
  expect(phase).toContain('real_assert_thread_latency')
  expect(phase).toContain('"${REAL_THREAD_EVIDENCE}/active.tsv" "${REAL_THREAD_EVIDENCE}/turn-end.tsv" || THREAD_N3_STATUS=')
  expect(phase).toContain('THREAD_OVERLAP_STATUS == 0')
  const lib = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  expect(lib).toContain('thread-${REAL_THREAD_MODE}-state')
  expect(lib).toContain('thread-${REAL_THREAD_MODE}-evidence')
  expect(lib).toContain('"${TEST_NAME}" "${REAL_THREAD_MODE}" 100000 2')
  expect(lib).toContain('config "${REAL_THREAD_MODE}" 100000 2')
  expect(lib).toContain('"${TEST_NAME}" "${REAL_THREAD_MODE}" "${REAL_CHANNEL}"')
})
test('thread overlap collection times each operation through its own result before validation', () => {
  const lib = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  const worker = lib.slice(lib.indexOf('real_thread_concurrent_work() {'), lib.indexOf('real_thread_membership_write() {'))
  expect(worker.match(/real_thread_epoch_ms/g)).toHaveLength(4)
  expect(worker).toMatch(/start="\$\(real_thread_epoch_ms\)"\n\s+envelope="\$\(slack_stub_push[^\n]+\n\s+slack_wait_one_ack[^\n]+\n\s+end="\$\(real_thread_epoch_ms\)"/)
  expect(worker).toMatch(/start="\$\(real_thread_epoch_ms\)"\n\s+line="\$\(stub_session_call[^\n]+\n\s+end="\$\(real_thread_epoch_ms\)"/)
  expect(worker.lastIndexOf('end="$(real_thread_epoch_ms)"')).toBeLessThan(worker.indexOf('expected="$(bun'))
  expect(worker).toContain('event_id="$(jq -r .event_ts')
  expect(worker).toContain('attempt_id="$(jq -r .attempt_id')
  expect(worker).toContain("printf 'membership\\t%s\\t%s\\t%s\\n'")
  expect(worker).toContain("printf 'write\\t%s\\t%s\\t%s\\n'")
  // Strict's write is the retained helper, reached only from the worker after alpha's ACK.
  expect(worker).toMatch(/if \[\[ "\$\{REAL_THREAD_MODE\}" == strict \]\]; then\n\s+real_thread_membership_write "\$\{n\}"\n\s+return/)
  expect(worker.indexOf('real_thread_membership_write "${n}"')).toBeGreaterThan(worker.indexOf("printf 'membership\\t"))
  const strict = lib.slice(lib.indexOf('real_thread_membership_write() {'), lib.indexOf('real_assert_thread_latency() {'))
  expect(strict.match(/real_thread_epoch_ms/g)).toHaveLength(2)
  // Only beta's own push through its own ACK is timed; staging precedes it
  // and the scan wait, facts and validation all follow the end.
  expect(strict).toMatch(/start="\$\(real_thread_epoch_ms\)"\n\s+ids="\$\(slack_push_event_ids "\$\{REAL_WRITER_LABEL\}" "\$\{event\}"\)"\n\s+slack_wait_one_ack[^\n]+\n\s+end="\$\(real_thread_epoch_ms\)"/)
  expect(strict.indexOf('slack_stub_inventory_stage')).toBeLessThan(strict.indexOf('start="$(real_thread_epoch_ms)"'))
  const end = strict.indexOf('end="$(real_thread_epoch_ms)"')
  for (const after of ['wait_membership_rescan', '_real_thread_write_facts "${facts}.after"', 'shared_membership_event', 'jq -en'])
    expect(strict.indexOf(after)).toBeGreaterThan(end)
  // Production ignores a live event older than the last rescan, so each
  // membership event is built fresh before its own start: beta's after staging.
  const beta = strict.indexOf('slack_membership_event "${membership}" "${REAL_WRITER_LABEL}" "${REAL_WRITE_CHANNEL}" "$(scenario_ts)" > "${REAL_THREAD_EVIDENCE}/beta-membership-${n}.json"')
  expect(beta).toBeGreaterThan(strict.indexOf('slack_stub_inventory_stage'))
  expect(strict.indexOf('event="$(cat "${REAL_THREAD_EVIDENCE}/beta-membership-${n}.json")"')).toBeGreaterThan(beta)
  expect(strict.indexOf('start="$(real_thread_epoch_ms)"')).toBeGreaterThan(strict.indexOf('event="$(cat'))
  const alpha = worker.indexOf('slack_membership_event "${membership}" "${REAL_LABEL}" "${REAL_MEMBER_CHANNEL}" "$(scenario_ts)" > "${REAL_THREAD_EVIDENCE}/membership-${n}.json"')
  expect(alpha).toBeGreaterThan(-1)
  expect(worker.indexOf('event="$(cat "${REAL_THREAD_EVIDENCE}/membership-${n}.json")"')).toBeGreaterThan(alpha)
  expect(worker.indexOf('start="$(real_thread_epoch_ms)"')).toBeGreaterThan(worker.indexOf('event="$(cat'))
  expect(strict).toContain("printf 'write\\t%s\\t%s\\t%s\\n' \"${event_id}\" \"${start}\" \"${end}\"")
  expect(lib).not.toContain('real_thread_operator_write')
  expect(lib).not.toContain('configuration_request')
  const workload = lib.slice(lib.indexOf('real_thread_workload() {'), lib.indexOf('real_thread_root() {'))
  expect(workload).not.toContain('slack_membership_event')
  expect(lib).toContain('time.time_ns() / 1000000')
})
type SendKind = 'text' | 'enter' | 'retype'
/** Durable attempt offsets for test33's key-fault legs. `fault` names the
 * injected shim outcome consumed by the attempt at that offset; reset adds its
 * guarded delayed Enter and the relaunch's first AD waiting observation. */
const plans = {
  plain: { stages: [[10, 'text']] },
  retype: { stages: [[10, 'text'], [10010, 'retype']], fault: [10, 'swallow'] },
  'unknown-typed': { stages: [[10, 'text'], [10010, 'enter']], fault: [10, 'unknown-typed'] },
  'unknown-untyped': { stages: [[10, 'text'], [10010, 'retype']], fault: [10, 'unknown-untyped'] },
  reset: { stages: [[10, 'text'], [20500, 'retype'], [81000, 'retype'], [101000, 'enter'],
    [111000, 'retype'], [141500, 'enter'], [171500, 'retype']], fault: [111000, 'swallow'], waiting: 100000 },
  'reset missing retype': { stages: [[10, 'text'], [20500, 'retype'], [81000, 'retype'], [101000, 'enter'],
    [111000, 'retype'], [141500, 'enter']], fault: [111000, 'swallow'], waiting: 100000 },
  // b.88t: AD refuses the first text send (nothing typed); the not-now retry types it.
  refused: { stages: [[10, 'text'], [5010, 'text']], refused: [10, 40] },
} satisfies Record<string, { stages: [number, SendKind][]; fault?: [number, string]; waiting?: number; refused?: [number, number] }>
type Plan = keyof typeof plans
async function fixture(seed = true, projects = false, sessionId = 'session') {
  const stateDir = mkdtempSync(join(tmpdir(), 'reminder-receipts-'))
  let now = 1000
  const queue = createDeliveryQueue({ stateDir, now: () => now })
  cleanups.push(async () => { await queue.stop(); rmSync(stateDir, { recursive: true, force: true }) })
  await queue.start()
  // test33 slices find transcripts under the scenario's HOME/.claude/projects.
  const transcriptDir = projects ? join(stateDir, '.claude/projects/work') : stateDir
  mkdirSync(transcriptDir, { recursive: true })
  const transcript = join(transcriptDir, `${sessionId}.jsonl`), shimLog = join(stateDir, 'shim.log'), journal = join(stateDir, 'queue/alpha.jsonl')
  const takes: object[] = [], calls: string[] = [], lines: string[] = []
  const adapters = profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches)
  const persona = makeMultiPersonaConfig([{ name: 'alpha' }], stateDir).personas[0]!
  async function complete(item: QueueItem, plan: Plan = 'plain') {
    const a = item.accepted, seq = a.seq, text = `<channel seq="${seq}">${a.text}</channel>`
    const diagnostic = (kind: string) => `[${new Date(now).toISOString()}] [slack] ${kind}: persona="alpha" (key=alpha) source=${a.source} ${a.source === 'slack' ? 'chat_id' : 'sender'}=${JSON.stringify(a.channel ?? a.sender)} ts=${JSON.stringify(a.ts)} sender_id=${JSON.stringify(a.user ?? a.sender)}`
    if (a.reminder_for === undefined) lines.push(diagnostic('message-received'))
    await queue.append('alpha', { v: 1, kind: 'fixed', seq, parts: [text] })
    const base = now, { stages, fault, waiting, refused } = plans[plan] as { stages: [number, SendKind][]; fault?: [number, string]; waiting?: number; refused?: [number, number] }
    for (const [attempt, [offset, send_kind]] of stages.entries()) {
      now = base + offset
      await queue.append('alpha', { v: 1, kind: 'sent', seq, part: 1, attempt: attempt + 1, send_kind, at: now, session_id: sessionId, transcript_path: transcript, transcript_size: 0 })
      const words = send_kind === 'enter' ? '--key Enter'
        : `--text ${text.replace(/[^a-zA-Z0-9]/g, c => '\\' + c)} --no-enter`
      calls.push(`call\t${now / 1000}\t${seq}-${attempt}\t1\tbun\tsend-keys --instance-id cscb_alpha ${words}`)
      if (refused?.[0] === offset) await queue.append('alpha', { v: 1, kind: 'refused', seq, attempt: attempt + 1, at: now + refused[1] })
      if (fault?.[0] === offset) {
        calls.push(`fault\t${now / 1000}\t${seq}-${attempt}\t1\tbun\tsend-keys no_enter ${fault[1]}`)
        // A swallowed text still receives its guarded delayed Enter.
        if (fault[1] === 'swallow') calls.push(`call\t${(now + 500) / 1000}\t${seq}-delayed\t1\tbun\tsend-keys --instance-id cscb_alpha --key Enter`)
      }
    }
    if (waiting !== undefined) lines.push('[slack] delivery-launch-first-waiting: ' + JSON.stringify({ key: 'alpha', session_id: 'session', at: base + waiting }))
    now += 10
    takes.push({ ...promptEntry(text), uuid: `take-${seq}`, sessionId, timestamp: new Date(now).toISOString() })
    await queue.append('alpha', { v: 1, kind: 'delivered', seq, part: 1, at: now, receipt: { path: transcript, uuid: `take-${seq}` } })
    lines.push(diagnostic('message-delivered'))
    now += 10
    writeFileSync(transcript, takes.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(shimLog, calls.join('\n') + '\n')
    writeFileSync(join(stateDir, 'server.log'), lines.join('\n') + '\n')
  }
  /** A second exact take-in of a delivered item, as AC106 types it through AD
   * rather than CSCB: no durable or shim record. */
  function duplicate(item: QueueItem) {
    now += 10
    takes.push({ ...promptEntry(`<channel seq="${item.accepted.seq}">${item.accepted.text}</channel>`), uuid: `copy-${item.accepted.seq}`, sessionId: 'session', timestamp: new Date(now).toISOString() })
    now += 10
    writeFileSync(transcript, takes.map(r => JSON.stringify(r)).join('\n') + '\n')
  }
  async function send(input: AcceptedInput, plan: Plan = 'plain') {
    const result = await queue.accept('alpha', input)
    if (result.status !== 'accepted' || !result.item) throw new Error('fixture acceptance failed')
    await complete(result.item, plan)
    return result.item
  }
  if (seed) {
    await send(slackInput())
    await queue.observeReplyReminders('alpha', cannedGetResult({ state: 'working', session_id: 'session' }, persona, stateDir), REPLY_REMINDER_TEXT, true, () => true)
    const [reminder] = await queue.observeReplyReminders('alpha', cannedGetResult({ state: 'waiting', session_id: 'session' }, persona, stateDir), REPLY_REMINDER_TEXT, true, () => true)
    if (!reminder) throw new Error('fixture reminder missing')
    await complete(reminder)
    await send(slackInput({ ts: '1700000000.000002', key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } }))
    await send(injectedInput())
    await send(injectedInput({ source: 'cron' }))
  }
  const options = { stateDir, key: 'alpha', shimLog, transcripts: [transcript], expectedCount: 4 }
  const entries = () => readTranscripts([transcript], adapters)
  return { queue, journal, transcript, shimLog, options, adapters, entries, send, complete, duplicate, persona, now: () => now,
    audit: () => auditReceipts(options, entries(), adapters) }
}

test.each(['matched', 'consumed-before-refusal', 'caller-mismatch', 'request-mismatch', 'unrefused', 'other-seq', 'other-part', 'no-ids', 'only-refused'])(
  'b.xb2 refused covered send followed by Typed preserves exact binding: %s', async mode => {
    const h = await fixture(false)
    await h.send(slackInput())
    await h.send(slackInput({ ts: '1700000000.000002', key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } }))
    h.options.expectedCount = 2
    const rows = jsonLines(h.journal), first = rows.find(r => r.kind === 'accepted' && r.seq === 1)
    const second = rows.find(r => r.kind === 'accepted' && r.seq === 2)
    // Both inputs were accepted before the first completed, as in multi-held.
    second.received_at = first.received_at
    const sent = rows.find(r => r.kind === 'sent' && r.seq === 2)
    const early = rows.find(r => r.kind === 'sent' && r.seq === 1).at + 1
    sent.attempt = 2
    const submitted = { v: 1, kind: 'submitted', seq: mode === 'other-seq' ? 1 : 2,
      part: mode === 'other-part' ? 2 : 1, attempt: mode === 'other-seq' ? 7 : 1, at: early,
      caller_uuid: 'refused-caller', delivery_request_id: 'refused-request', instance_id: 'cscb_alpha',
      session_id: mode === 'consumed-before-refusal' ? 'covered-before-session' : 'session' }
    rows.push(submitted)
    if (mode !== 'unrefused') rows.push({ v: 1, kind: 'refused', seq: submitted.seq, attempt: submitted.attempt, at: early + 1 })
    const text = rows.find(r => r.kind === 'fixed' && r.seq === 2).parts[0]
    const ids = mode === 'no-ids' ? '' : ` --caller-uuid ${mode === 'caller-mismatch' ? 'other-caller' : submitted.caller_uuid}`
      + ` --delivery-request-id ${mode === 'request-mismatch' ? 'other-request' : submitted.delivery_request_id}`
    const shim = `call\t${early / 1000}\tcovered-refusal\t1\tbun\tsend-keys --instance-id cscb_alpha --text ${text.replace(/[^a-zA-Z0-9]/g, (c: string) => '\\' + c)}${ids}\n`
    const calls = readFileSync(h.shimLog, 'utf8').split('\n').filter(line => mode !== 'only-refused' || !line.includes('\t2-0\t'))
    writeFileSync(h.shimLog, calls.join('\n') + shim)
    writeFileSync(h.journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    const log = join(h.options.stateDir, 'server.log')
    writeFileSync(log, readFileSync(log, 'utf8').split('\n').map(line => line.includes('message-received:') && line.includes(`ts=${JSON.stringify(second.ts)}`)
      ? line.replace(/^\[[^\]]+\]/, `[${new Date(first.received_at).toISOString()}]`) : line).join('\n'))
    if (mode === 'consumed-before-refusal') {
      const path = join(h.options.stateDir, submitted.session_id + '.jsonl')
      writeFileSync(path, JSON.stringify({ ...promptEntry(wakePrefix + '[agent-director: message 1 of 1]\n' + text + wakeSuffix),
        version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION, origin: { kind: 'task-notification', producer: 'session-task' },
        sessionId: submitted.session_id, uuid: 'contradictory-covered-take', timestamp: new Date(early).toISOString() }) + '\n')
      h.options.transcripts.push(path)
      const own = personaTranscripts('alpha', rows, readFileSync(log, 'utf8').split('\n'), readTranscripts(h.options.transcripts, h.adapters))
      expect(receiptTakes(own).filter(t => t.kind === 'covered-take-in')).toMatchObject([{ text, at: early }])
      expect(early).toBeLessThan(rows.find(r => r.kind === 'delivered' && r.seq === 1).at)
    }
    const audit = () => auditReceipts({ ...h.options, exactOneTakeIn: true }, readTranscripts(h.options.transcripts, h.adapters), h.adapters)
    if (mode === 'matched') expect(audit()).toMatchObject({ items: 2, duplicates: 0 })
    else expect(audit).toThrow(mode === 'only-refused' ? 'Item 2 part 1 has no shim send'
      : mode === 'unrefused' ? 'Item 2 part 1 has no exact transcript receipt' : 'Successor send preceded prior receipt/delivery log')
  })

test.each([-1, -0.001])('round43 ignores an identical prior-state send %s ms before this state starts', async offset => {
  const h = await fixture(false)
  await h.send(slackInput())
  h.options.expectedCount = 1
  const log = join(h.options.stateDir, 'server.log'), original = readFileSync(log, 'utf8')
  const received = jsonLines(h.journal).find(r => r.kind === 'accepted').received_at, start = received - 5
  // Non-timestamped and invalid-prefixed lines precede the first valid stamp;
  // a later server restart must not move this state's lower bound forward.
  writeFileSync(log, `[slack] startup\n[not-a-time] ignored\n[${new Date(start).toISOString()}] [slack] server-started\n${original}[${new Date(h.now() + 100).toISOString()}] [slack] server-started\n`)
  const calls = readFileSync(h.shimLog, 'utf8')
  const earlier = calls.trimEnd().replace(/^call\t[^\t]+/, `call\t${(start + offset) / 1000}`)
  writeFileSync(h.shimLog, earlier + '\n' + calls)
  expect(auditReceipts({ ...h.options, noRetype: true }, h.entries(), h.adapters))
    .toMatchObject({ items: 1, duplicates: 0, timings: [{ seq: 1, typing_ms: 10, delivery_ms: 20 }] })
})

test.each([0, 0.001])('round43 retains a same-text send %s ms after state start but before receipt', async offset => {
  const h = await fixture(false)
  await h.send(slackInput())
  h.options.expectedCount = 1
  const log = join(h.options.stateDir, 'server.log'), start = 995
  writeFileSync(log, `[${new Date(start).toISOString()}] [slack] server-started\n` + readFileSync(log, 'utf8'))
  const calls = readFileSync(h.shimLog, 'utf8')
  writeFileSync(h.shimLog, calls.trimEnd().replace(/^call\t[^\t]+/, `call\t${(start + offset) / 1000}`) + '\n' + calls)
  expect(h.audit).toThrow('Missing, invalid or negative typing measurement')
  expect(deliveryFailureEvidence(h.options, h.entries(), h.adapters).reason).toBe('negative-typing')
})

test('round43 includes a valid send exactly at the state start', async () => {
  const h = await fixture(false)
  await h.send(slackInput())
  h.options.expectedCount = 1
  const log = join(h.options.stateDir, 'server.log'), sent = jsonLines(h.journal).find(r => r.kind === 'sent')
  writeFileSync(log, `[${new Date(sent.at).toISOString()}] [slack] server-started\n` + readFileSync(log, 'utf8'))
  expect(h.audit()).toMatchObject({ items: 1, timings: [{ typing_ms: 10 }] })
})

test.each(['', '[slack] no stamp\n', '[not-a-time] [slack] startup\n', '[2026-02-30T00:00:00.000Z] [slack] startup\n'])
('round43 fails closed without a valid state-start timestamp: %j', async log => {
  const h = await fixture(false)
  await h.send(slackInput())
  h.options.expectedCount = 1
  expect(h.audit()).toMatchObject({ items: 1 })
  const path = join(h.options.stateDir, 'server.log')
  // Keep diagnosticTime's valid receive/delivery measurements, but leave no
  // canonical stamp that could establish the state's send-selection boundary.
  const diagnostics = readFileSync(path, 'utf8').replace(/Z\]/g, '+00:00]')
  writeFileSync(path, log + diagnostics)
  expect(h.audit).toThrow('Missing valid state-start timestamp')
  expect(deliveryFailureEvidence(h.options, h.entries(), h.adapters).reason).toBe('missing-state-start')
})

test('round43b empty server.log retains the missing-receive-log diagnostic', async () => {
  const h = await fixture(false)
  await h.send(slackInput())
  h.options.expectedCount = 1
  writeFileSync(join(h.options.stateDir, 'server.log'), '')
  expect(h.audit).toThrow('Item 1 has no valid message-received timestamp')
  expect(deliveryFailureEvidence(h.options, h.entries(), h.adapters).reason).toBe('missing-receive-log')
})

test.each([
  ['negative-typing', 'Missing, invalid or negative typing measurement'],
  ['successor-send-order', 'Successor send preceded prior receipt/delivery log'],
  ['no-unrefused-send', 'Item 1 part 1 has no unrefused shim send'],
  ['invalid-delivery-timestamp', 'Invalid durable delivery timestamp'],
  ['inconsistent-delivery-measurement', 'Negative or inconsistent delivery measurement'],
  ['invalid-reminder-timestamp', 'Invalid reminder acceptance timestamp'],
] as const)('round43 names the audit-owned %s failure', async (reason, message) => {
  const h = await fixture(reason !== 'no-unrefused-send')
  if (reason === 'no-unrefused-send') {
    await h.send(slackInput(), 'refused')
    h.options.expectedCount = 1
  }
  expect(h.audit().items).toBe(h.options.expectedCount)
  const rows = jsonLines(h.journal), log = join(h.options.stateDir, 'server.log')
  const first = rows.find(r => r.kind === 'accepted' && r.seq === 1)
  if (reason === 'negative-typing') {
    writeFileSync(log, `[${new Date(0).toISOString()}] [slack] server-started\n` + readFileSync(log, 'utf8'))
    writeFileSync(h.shimLog, readFileSync(h.shimLog, 'utf8').replace(/^call\t[^\t]+/, `call\t${(first.received_at - 0.001) / 1000}`))
  }
  if (reason === 'successor-send-order' || reason === 'inconsistent-delivery-measurement') {
    const at = reason === 'successor-send-order' ? rows.find(r => r.kind === 'sent' && r.seq === 2).at + 1 : first.received_at + 1
    writeFileSync(log, readFileSync(log, 'utf8').split('\n').map(line =>
      line.includes('message-delivered:') && line.includes(`ts=${JSON.stringify(first.ts)}`)
        ? line.replace(/^\[[^\]]+\]/, `[${new Date(at).toISOString()}]`) : line).join('\n'))
  }
  if (reason === 'no-unrefused-send') writeFileSync(h.shimLog, readFileSync(h.shimLog, 'utf8').split('\n')[0]! + '\n')
  if (reason === 'invalid-delivery-timestamp') rows.find(r => r.kind === 'delivered' && r.seq === 1).at = null
  // Coercible for the provenance comparison, but not a finite numeric time.
  if (reason === 'invalid-reminder-timestamp') rows.find(r => r.kind === 'accepted' && r.reminder_for === 1).received_at = '999999'
  writeFileSync(h.journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  expect(h.audit).toThrow(message)
  const evidence = deliveryFailureEvidence(h.options, h.entries(), h.adapters)
  expect(evidence.reason).toBe(reason)
  expect(JSON.stringify(evidence)).not.toContain('<channel')
})

// AD 8e95f63a internal/store/busy_send_capabilities.go:119-126. These
// literals are independent fixtures for its measured Claude Wait Turn shape.
const wakePrefix = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "FileChanged": '
const wakeSuffix = '\n</system-reminder>'
async function coveredReceiptFixture(count = 2, batched = false, input = (i: number) => injectedInput({ text: `covered ${i}` }),
  rowOverrides: Record<string, any> = {}) {
  const h = await fixture(false, false, rowOverrides.sessionId)
  for (let i = 0; i < count; i++) await h.send(input(i))
  h.options.expectedCount = count
  const original = jsonLines(h.transcript)
  const body = (texts: string[]) => texts.map((text, i) => `[agent-director: message ${i + 1} of ${texts.length}]\n${text}`).join('\n\n')
  const wrapped = (entry: any, texts: string[]) => ({ ...entry,
    // The producer-stamped fixture models 2.1.296, independent of promptEntry's minimum version.
    version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION,
    origin: { kind: 'task-notification', producer: 'session-task' },
    message: { role: 'user', content: wakePrefix + body(texts) + wakeSuffix }, ...rowOverrides,
  })
  const takes = batched ? [wrapped(original.at(-1), original.map(e => e.message.content))]
    : original.map(e => wrapped(e, [e.message.content]))
  const rows = jsonLines(h.journal).map(r => r.kind === 'sent'
    ? { v: 1, kind: 'submitted', seq: r.seq, part: r.part, attempt: r.attempt, at: r.at,
      instance_id: 'cscb_alpha', session_id: original[0].sessionId, caller_uuid: 'caller', delivery_request_id: `delivery-${r.seq}` }
    : r.kind === 'delivered' ? { ...r, receipt: { path: 'agent-director:get-delivery', uuid: `delivery-${r.seq}` },
      ad: { session_id: original[0].sessionId, launch_token: 'launch', evidence_kind: null } } : r)
  writeFileSync(h.shimLog, readFileSync(h.shimLog, 'utf8').split('\n').map(line => {
    if (!line) return line
    const seq = line.split('\t')[2]!.split('-')[0]
    return line.replace('--no-enter', `--send-mode steer_turn --confirmed-delivery --caller-uuid caller --delivery-request-id delivery-${seq}`)
  }).join('\n'))
  const save = () => {
    writeFileSync(h.journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(h.transcript, takes.map(r => JSON.stringify(r)).join('\n') + '\n')
  }
  save()
  return { ...h, rows, takes, original, save }
}

/** Concurrent submissions with tied clocks: physical Pair order is independent
 * of seq and timestamp. All take-ins belong to one native batch. */
async function burstReceiptFixture(order = [1, 2, 3], multipart = false) {
  const h = await coveredReceiptFixture(3)
  const intents = h.rows.filter(r => r.kind === 'submitted')
  const completions = h.rows.filter(r => r.kind === 'delivered')
  for (const r of h.rows) {
    if (r.kind === 'accepted') r.received_at = 1000
    if (r.kind === 'submitted') r.at = 1010
    if (r.kind === 'delivered') r.at = 1100
  }
  if (multipart) {
    h.rows.find(r => r.kind === 'fixed' && r.seq === 1).parts.push(h.rows.find(r => r.kind === 'fixed' && r.seq === 2).parts[0])
    for (const r of [...intents, ...completions]) if (r.seq === 2) { r.seq = 1; r.part = 2 }
    h.rows.splice(0, h.rows.length, ...h.rows.filter(r => !(r.seq === 2 && ['accepted', 'fixed'].includes(r.kind))))
    // Keep the allocated seq represented without inventing another input.
    for (const r of h.rows) if (r.seq === 3) r.seq = 2
    h.options.expectedCount = 2
  }
  const metadata = h.rows.filter(r => !['submitted', 'delivered'].includes(r.kind))
  h.rows.splice(0, h.rows.length, ...metadata, ...order.map(i => intents[i - 1]), ...order.map(i => completions[i - 1]))
  const texts = order.map(i => h.original[i - 1].message.content)
  h.takes.splice(0, h.takes.length, { ...h.takes[0], timestamp: new Date(1050).toISOString(), message: { role: 'user',
    content: wakePrefix + texts.map((text, i) => `[agent-director: message ${i + 1} of ${texts.length}]\n${text}`).join('\n\n') + wakeSuffix } })
  const calls = readFileSync(h.shimLog, 'utf8').trimEnd().split('\n')
  writeFileSync(h.shimLog, order.map(i => calls[i - 1]!.replace(/^call\t[^\t]+/, 'call\t1.01')).join('\n') + '\n')
  const log = join(h.options.stateDir, 'server.log')
  writeFileSync(log, readFileSync(log, 'utf8').split('\n')
    .map(line => line.replace(/^\[[^\]]+\]/, `[${new Date(line.includes('message-received') ? 1000 : 1100).toISOString()}]`)).join('\n'))
  h.save()
  return h
}

test.each([false, true])('b.zww covered burst accepts all submissions before completion (multipart=%s)', async multipart => {
  const h = await burstReceiptFixture([1, 2, 3], multipart)
  expect(h.audit()).toMatchObject({ items: multipart ? 2 : 3, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(3)
})

test('b.zww released Memory Hold audits B,C,A Pair order with tied clocks, including compaction', async () => {
  const h = await burstReceiptFixture([2, 3, 1])
  expect(h.audit()).toMatchObject({ items: 3, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(3)
  writeFileSync(h.journal, JSON.stringify({ v: 1, kind: 'accepted', compact: 'allocation', seq: 3 }) + '\n')
  expect(receiptJournal(h.options.stateDir, 'alpha').filter(r => r.kind === 'submitted').map(r => r.seq)).toEqual([2, 3, 1])
  expect(h.audit()).toMatchObject({ items: 3, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(3)
})

test('b.zww same-Pair repeat allows one take-in while noRetype remains strict', async () => {
  const h = await burstReceiptFixture()
  appendFileSync(h.shimLog, readFileSync(h.shimLog, 'utf8').split('\n')[0] + '\n')
  expect(auditReceipts({ ...h.options, exactOneTakeIn: true }, h.entries(), h.adapters)).toMatchObject({ items: 3, duplicates: 0 })
  expect(() => auditReceipts({ ...h.options, noRetype: true }, h.entries(), h.adapters)).toThrow('Text fidelity case retyped')
})

test('b.zww completion orders by the successful attempt after earlier refused history', async () => {
  const h = await burstReceiptFixture([2, 3, 1])
  const success = h.rows.find(r => r.kind === 'submitted' && r.seq === 1)!
  const old = { ...success, delivery_request_id: 'retired', attempt: 1 }
  success.attempt = 2
  const first = h.rows.findIndex(r => r.kind === 'submitted')
  h.rows.splice(first, 0, old, { v: 1, kind: 'refused', seq: 1, attempt: 1, at: 1010 })
  const call = readFileSync(h.shimLog, 'utf8').trimEnd().split('\n').find(line => line.includes('--delivery-request-id delivery-1'))!
  appendFileSync(h.shimLog, call.replace('--delivery-request-id delivery-1', '--delivery-request-id retired') + '\n')
  h.save()
  expect(auditReceipts({ ...h.options, exactOneTakeIn: true }, h.entries(), h.adapters)).toMatchObject({ items: 3, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(3)
  expect(() => auditReceipts({ ...h.options, noRetype: true }, h.entries(), h.adapters)).toThrow('Text fidelity case retyped')
  h.rows.find(r => r.kind === 'delivered' && r.seq === 1).receipt.uuid = 'retired'
  h.save()
  expect(h.audit).toThrow('Durable receipt does not identify matching take-in')
})

test('b.zww identical covered parts consume distinct exact batch slots', async () => {
  const h = await burstReceiptFixture()
  const texts = h.original.map(r => r.message.content), common = texts[0]!
  for (const fixed of h.rows.filter(r => r.kind === 'fixed')) fixed.parts = [common]
  h.takes[0].message.content = h.takes[0].message.content.replace(texts[1]!, common).replace(texts[2]!, common)
  let calls = readFileSync(h.shimLog, 'utf8')
  const quote = (text: string) => text.replace(/[^a-zA-Z0-9]/g, c => '\\' + c)
  for (const text of texts.slice(1)) calls = calls.replace(quote(text), quote(common))
  writeFileSync(h.shimLog, calls); h.save()
  expect(auditReceipts({ ...h.options, exactOneTakeIn: true }, h.entries(), h.adapters)).toMatchObject({ items: 3, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(3)
  // A single exact slot cannot stand in for all three identical parts.
  h.takes[0].message.content = wakePrefix + '[agent-director: message 1 of 1]\n' + common + wakeSuffix
  h.save()
  expect(h.audit).toThrow()
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(1)
})

test.each(['audit', 'ready', 'diagnostic'])('b.zww exact-one-take-in CLI reaches %s without rejecting same-Pair repeats', async command => {
  const h = await burstReceiptFixture()
  appendFileSync(h.shimLog, readFileSync(h.shimLog, 'utf8').split('\n')[0] + '\n')
  const run = () => runFixture('fixtures/transcript-receipts.ts', [command, h.options.stateDir, 'alpha', h.shimLog, h.options.stateDir, '3', 'exact-one-take-in'])
  expect(await run()).toMatchObject({ code: 0, err: [] })
  h.takes.push({ ...h.takes[0], uuid: 'extra' }); h.save()
  const extra = await run()
  if (command === 'diagnostic') {
    expect(extra.code).toBe(0)
    expect(extra.out.join(' ')).toContain('"reason":"duplicate-take-in"')
  } else expect(extra.code).toBe(1)
})

test('b.zww receipt mode keeps defaults and explicit strictness distinct', () => {
  expect(receiptAuditMode('')).toEqual({})
  expect(receiptAuditMode('exact-one-take-in')).toEqual({ exactOneTakeIn: true })
  expect(receiptAuditMode('no-retype')).toEqual({ noRetype: true })
  expect(() => receiptAuditMode('unknown')).toThrow('Invalid receipt audit mode')
})

test.each(['swapped', 'foreign receipt', 'missing receipt', 'extra take-in', 'missing completion'])('b.zww covered burst rejects %s', async fault => {
  const h = await burstReceiptFixture()
  if (fault === 'swapped') h.takes[0].message.content = h.takes[0].message.content.replace(h.original[0].message.content, 'PLACEHOLDER')
    .replace(h.original[1].message.content, h.original[0].message.content).replace('PLACEHOLDER', h.original[1].message.content)
  if (fault === 'foreign receipt') h.rows.find(r => r.kind === 'delivered').receipt.uuid = 'foreign'
  if (fault === 'missing receipt') h.takes.length = 0
  if (fault === 'extra take-in') h.takes.push({ ...h.takes[0], uuid: 'extra', timestamp: new Date(1060).toISOString() })
  if (fault === 'missing completion') h.rows.splice(h.rows.findIndex(r => r.kind === 'delivered'), 1)
  h.save()
  expect(() => auditReceipts({ ...h.options, exactOneTakeIn: true }, h.entries(), h.adapters)).toThrow()
  if (fault === 'extra take-in') expect(h.audit()).toMatchObject({ duplicates: 3 })
})

// Binary-derived 2.1.332 layout, NOT YET NATIVELY MEASURED on the target versions.
function postToolBatchTake(take: any) {
  const { message, origin, ...identity } = take
  return { ...identity, type: 'attachment', isSidechain: false, attachment: {
    type: 'hook_additional_context', content: [message.content.slice(wakePrefix.length, -wakeSuffix.length)],
    hookName: 'PostToolBatch', hookEvent: 'PostToolBatch', toolUseID: 'fixture-tool', accountMemoryBatch: [],
  } }
}

test.each([1, 13])('PostToolBatch receipt audits %s exact batch parts and attributes the completed delivery', async count => {
  const h = await coveredReceiptFixture(count, true)
  h.takes[0] = postToolBatchTake(h.takes[0])
  if (count === 1) delete h.takes[0].isSidechain
  h.save()
  expect(h.audit()).toMatchObject({ items: count, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(count)
  const own = personaTranscripts('alpha', h.rows, [], h.entries())
  expect(lastDeliveredUserTurn('alpha', h.rows, own, h.adapters)?.value.uuid).toBe(h.takes[0].uuid)
})

test.each([
  ...['hookEvent', 'hookName'].flatMap(field => ['PostToolUse', 'Stop', 'SessionStart', 'UserPromptSubmit', 'tool.call', undefined]
    .map(value => ({ fault: `${field}=${value}`, field, value }))),
  ...['attachment type', 'record type', 'sidechain', 'subagent path', 'multiple strings', 'empty array', 'nonstring', 'not array',
    'leading whitespace', 'trailing whitespace', 'bad numbering', 'ambiguous batch', 'wrong session', 'wrong basename',
    'one byte different', 'missing intent', 'wrong request'].map(fault => ({ fault, field: '', value: undefined })),
])('PostToolBatch receipt rejects $fault', async ({ fault, field, value }) => {
  const h = await coveredReceiptFixture(1), take = postToolBatchTake(h.takes[0])
  h.takes[0] = take
  const attachment = take.attachment, content = attachment.content[0]
  if (field) (attachment as any)[field] = value
  if (fault === 'attachment type') attachment.type = 'queued_command'
  if (fault === 'record type') take.type = 'user'
  if (fault === 'sidechain') take.isSidechain = true
  if (fault === 'multiple strings') attachment.content.push(content)
  if (fault === 'empty array') attachment.content = []
  if (fault === 'nonstring') (attachment as any).content = [42]
  if (fault === 'not array') (attachment as any).content = content
  if (fault === 'leading whitespace') attachment.content[0] = ' ' + content
  if (fault === 'trailing whitespace') attachment.content[0] = content + ' '
  if (fault === 'bad numbering') attachment.content[0] = content.replace('message 1 of 1', 'message 2 of 1')
  if (fault === 'ambiguous batch') attachment.content[0] = content.replace('message 1 of 1', 'message 1 of 2')
    + '\n\n[agent-director: message 2 of 2]\nsecond\n\n[agent-director: message 2 of 2]\nthird'
  if (fault === 'wrong session') take.sessionId = 'foreign'
  if (fault === 'one byte different') attachment.content[0] = content.replace('covered 0', 'covered 1')
  if (fault === 'missing intent') h.rows.splice(h.rows.findIndex(r => r.kind === 'submitted'), 1)
  if (fault === 'wrong request') h.rows.find(r => r.kind === 'delivered')!.receipt.uuid = 'foreign'
  h.save()
  const entries = h.entries()
  if (fault === 'wrong basename') entries[0]!.path = join(h.options.stateDir, 'foreign.jsonl')
  if (fault === 'subagent path') {
    entries[0]!.path = join(h.options.stateDir, 'subagents/session.jsonl')
    expect(receiptTakes(entries)).toEqual([])
  }
  expect(() => auditReceipts(h.options, entries, h.adapters)).toThrow()
  expect(receiptProgress(h.options, entries, h.adapters)).toBe(0)
  const own = personaTranscripts('alpha', h.rows, [], entries)
  expect(lastDeliveredUserTurn('alpha', h.rows, own, h.adapters)).toBeUndefined()
})

// Decision 40: AD can hold a covered send while a permission is open.
// These are complete CLI controls over inert, independently saved records.
async function permissionCustodyFixture(sendMode: 'steer_turn' | 'wait_turn' = 'steer_turn') {
  const h=await coveredReceiptFixture(4),intent=h.rows.find(r=>r.kind==='submitted'&&r.seq===4)!
  const delivery=h.rows.find(r=>r.kind==='delivered'&&r.seq===4)!,take=h.takes.find(r=>r.uuid==='take-4')!
  const mark=intent.at-1,decided=intent.at+100.25,token='b7158631-4e16-447a-9bf1-981066ab3e31'
  const rowPath=join(h.options.stateDir,'hold-row.json'),slack=join(h.options.stateDir,'hold-slack.jsonl')
  const adRow={instance_id:'cscb_alpha',busy_send:'covered',session_id:'session',jsonl_path:h.transcript}
  writeFileSync(rowPath,JSON.stringify(adRow))
  writeFileSync(slack,JSON.stringify({event:'push',event_type:'block_actions',label:'alpha',ts:new Date(decided-2).toISOString(),
    actions:[{type:'button',action_id:`perm_allow_cscb_alpha_${token}`} ]})+'\n')
  if(sendMode==='wait_turn') writeFileSync(h.shimLog,readFileSync(h.shimLog,'utf8').replaceAll('--send-mode steer_turn','--send-mode wait_turn'))
  const originalCalls=readFileSync(h.shimLog,'utf8'),heldCall=originalCalls.split('\n').find(l=>l.includes('--delivery-request-id delivery-4'))!
  const decisionCall=`call\t${decided/1000}\tallow\t1\tbun\tdecide --request-token ${token} --decision allow\n`
  h.rows.splice(h.rows.indexOf(delivery),1);h.takes.splice(h.takes.indexOf(take),1)
  // The target is ordinal four, not the latest accepted original.
  h.rows.push({...h.rows.find(r=>r.kind==='accepted'&&r.seq===4),seq:5,text:'later original',ts:'later-original',received_at:intent.at+50})
  h.save()
  const run=(command:string,...args:string[])=>runFixture('fixtures/real-case-assertions.ts',[command,h.options.stateDir,'alpha',h.shimLog,h.options.stateDir,...args])
  const complete=()=>{
    delivery.at=Math.ceil(decided)+11;take.timestamp=new Date(Math.ceil(decided)+10).toISOString()
    h.rows.push(delivery);h.takes.push(take);h.save();writeFileSync(h.shimLog,originalCalls+decisionCall)
  }
  const mutateSend=(mutate:(line:string)=>string)=>writeFileSync(h.shimLog,readFileSync(h.shimLog,'utf8').replace(heldCall,mutate(heldCall)))
  return {...h,intent,delivery,take,mark,decided,token,rowPath,adRow,slack,heldCall,originalCalls,decisionCall,complete,mutateSend,
    hold:()=>run('no-send',String(mark),rowPath,'4',sendMode),after:()=>run('held-after-decision','4',slack,rowPath,String(mark),sendMode)}
}

test('PostToolBatch held-after-decision consumes the shared exact receipt recognizer', async () => {
  const h = await permissionCustodyFixture('steer_turn'); h.complete()
  const take = postToolBatchTake(h.take)
  delete h.take.message; delete h.take.origin; Object.assign(h.take, take); h.save()
  expect(await h.after()).toMatchObject({ code: 0, err: [] })
  h.take.attachment.content[0] += ' '; h.save()
  expect(await h.after()).toMatchObject({ code: 1, err: ['real-case-assertions: held item lacks an exact covered take-in after decision'] })
  h.take.attachment.content[0] = take.attachment.content[0].slice(0, -1)
  h.take.timestamp = h.decided; h.save()
  expect(await h.after()).toMatchObject({ code: 1, err: ['real-case-assertions: held item reached the agent during the permission hold'] })
  h.rows.splice(h.rows.indexOf(h.delivery), 1); h.save()
  expect(await h.hold()).toMatchObject({ code: 1, err: ['real-case-assertions: held item reached the agent during the permission hold'] })
})

describe.each(['steer_turn','wait_turn'] as const)('decision40 launched mode %s', sendMode => {
test('decision40 covered no-send permits only AD custody of the named held item',async()=>{
  const h=await permissionCustodyFixture(sendMode)
  expect(await h.hold()).toMatchObject({code:0,err:[]})
})
test('decision40 covered no-send permits the contract-bounded same-pair repeats',async()=>{
  const h=await permissionCustodyFixture(sendMode)
  writeFileSync(h.shimLog,h.originalCalls+Array(COVERED_UNKNOWN_REPEAT_LIMIT).fill(h.heldCall+'\n').join(''))
  expect(await h.hold()).toMatchObject({code:0,err:[]})
})
test.each(['no-enter','key','equals key','no send mode','unconfirmed','false confirmation','other item','other instance','missing intent',
  'wrong caller','wrong request','wrong text','wrong send mode','too many repeats'])('decision40 covered no-send rejects %s',async mode=>{
  const h=await permissionCustodyFixture(sendMode)
  if(mode==='no-enter') h.mutateSend(l=>l+' --no-enter')
  if(mode==='key') h.mutateSend(l=>l+' --key Enter')
  if(mode==='equals key') h.mutateSend(l=>l+' --key=Enter')
  if(mode==='no send mode') h.mutateSend(l=>l.replace(`--send-mode ${sendMode}`,''))
  if(mode==='unconfirmed') h.mutateSend(l=>l.replace('--confirmed-delivery',''))
  if(mode==='false confirmation') h.mutateSend(l=>l.replace('--confirmed-delivery','--confirmed-delivery=false'))
  if(mode==='other item') h.mutateSend(l=>l.replace('delivery-4','delivery-3'))
  if(mode==='other instance') h.mutateSend(l=>l.replace('--instance-id cscb_alpha','--instance-id cscb_foreign'))
  if(mode==='missing intent') h.rows.splice(h.rows.indexOf(h.intent),1)
  if(mode==='wrong send mode') h.mutateSend(l=>l.replace(`--send-mode ${sendMode}`, `--send-mode ${sendMode==='steer_turn'?'wait_turn':'steer_turn'}`))
  if(mode==='wrong caller') h.mutateSend(l=>l.replace('--caller-uuid caller','--caller-uuid foreign'))
  if(mode==='wrong request') h.mutateSend(l=>l.replace('delivery-4','foreign-request'))
  if(mode==='wrong text') h.mutateSend(l=>l.replace('--text ', '--text foreign'))
  if(mode==='too many repeats') writeFileSync(h.shimLog,h.originalCalls+Array(COVERED_UNKNOWN_REPEAT_LIMIT+1).fill(h.heldCall+'\n').join(''))
  h.save()
  expect(await h.hold()).toMatchObject({code:1,err:['real-case-assertions: keys typed during a hold']})
})
test.each(['delivered','take-in'])('decision40 covered no-send rejects %s while the prompt is open',async mode=>{
  const h=await permissionCustodyFixture(sendMode)
  if(mode==='delivered') h.rows.push(h.delivery)
  else h.takes.push(h.take)
  h.save()
  expect(await h.hold()).toMatchObject({code:1,err:['real-case-assertions: held item reached the agent during the permission hold']})
})
test.each(['not_covered','missing row'])('decision40 legacy no-send remains strict with %s',async mode=>{
  const h=await permissionCustodyFixture(sendMode)
  if(mode==='missing row') rmSync(h.rowPath)
  else writeFileSync(h.rowPath,JSON.stringify({...h.adRow,busy_send:'not_covered'}))
  expect(await h.hold()).toMatchObject({code:1,err:['real-case-assertions: keys typed during a hold']})
  writeFileSync(h.shimLog,'')
  expect(await h.hold()).toMatchObject({code:0,err:[]})
})
test('decision40 covered held-after-decision proves native take-in and durable AD completion after Allow',async()=>{
  const h=await permissionCustodyFixture(sendMode);h.complete()
  expect(await h.after()).toMatchObject({code:0,err:[]})
})
test.each(['delivered before','delivered at decision','take-in before','take-in at decision','text mismatch','missing take-in','missing delivery',
  'foreign receipt','wrong receipt request','missing intent','wrong decision token','foreign Allow','not Allow','legacy row'])(
  'decision40 held-after-decision rejects %s',async mode=>{
    const h=await permissionCustodyFixture(sendMode);h.complete()
    if(mode==='delivered before') h.delivery.at=h.decided-1
    if(mode==='delivered at decision') h.delivery.at=h.decided
    if(mode==='take-in before') h.take.timestamp=h.decided-1
    if(mode==='take-in at decision') h.take.timestamp=h.decided
    if(mode==='text mismatch') h.take.message.content=h.take.message.content.replace(wakeSuffix,'different'+wakeSuffix)
    if(mode==='missing take-in') h.takes.splice(h.takes.indexOf(h.take),1)
    if(mode==='missing delivery') h.rows.splice(h.rows.indexOf(h.delivery),1)
    if(mode==='foreign receipt') h.delivery.receipt.path=h.transcript
    if(mode==='wrong receipt request') h.delivery.receipt.uuid='foreign'
    if(mode==='missing intent') h.rows.splice(h.rows.indexOf(h.intent),1)
    if(mode==='wrong decision token') writeFileSync(h.shimLog,h.originalCalls+h.decisionCall.replace(h.token,'foreign'))
    if(mode==='foreign Allow') writeFileSync(h.slack,readFileSync(h.slack,'utf8').replace('perm_allow_cscb_alpha_','perm_allow_cscb_foreign_'))
    if(mode==='not Allow') writeFileSync(h.shimLog,h.originalCalls+h.decisionCall.replace('--decision allow','--decision deny'))
    if(mode==='legacy row') writeFileSync(h.rowPath,JSON.stringify({...h.adRow,busy_send:'not_covered'}))
    h.save()
    const r=await h.after()
    expect(r.code).toBe(1)
    expect(r.err.join('\n')).not.toContain('unknown lane-1 assertion')
    expect(r.err.join('\n')).toContain(mode==='legacy row'?'held-after-decision requires a covered row':
      ['wrong decision token','foreign Allow','not Allow'].includes(mode)?'held item lacks its Allow decision':
      ['delivered before','delivered at decision','missing delivery'].includes(mode)?'held item has no unique durable completion after decision':
      ['take-in before','take-in at decision','missing intent'].includes(mode)?'held item reached the agent during the permission hold':
      'held item lacks an exact covered take-in after decision')
  })
  test('held-after-decision rejects the other send mode despite valid completion and receipt', async () => {
    const h=await permissionCustodyFixture(sendMode);h.complete()
    h.mutateSend(l=>l.replace(`--send-mode ${sendMode}`,`--send-mode ${sendMode==='steer_turn'?'wait_turn':'steer_turn'}`))
    expect(await h.after()).toMatchObject({code:1,err:['real-case-assertions: held item reached the agent during the permission hold']})
  })

})


const holdCustodyVerdict='real-case-assertions: held item reached the agent during the permission hold'
const holdSendVerdict='real-case-assertions: keys typed during a hold'
function custodyCallAt(call:string,at:number) {const fields=call.split('\t');fields[1]=String(at/1000);return fields.join('\t')}

test.each(['hold','closeout'].flatMap(stage=>['legacy','batch slot 2'].map(shape=>[stage,shape])))(
  'TR29-1 %s rejects early own %s take-in even with a later valid covered take',async(stage,shape)=>{
    const h=await permissionCustodyFixture();if(stage==='closeout') h.complete()
    const text=h.rows.find(r=>r.kind==='fixed'&&r.seq===4)!.parts[0]
    const early={...h.take,uuid:'early-native',timestamp:h.decided-1,message:{role:'user',content:text}}
    if(shape==='legacy') delete early.origin
    else early.message.content=wakePrefix+'[agent-director: message 1 of 2]\nother input\n\n[agent-director: message 2 of 2]\n'+text+wakeSuffix
    h.takes.push(early);h.save()
    const expanded=receiptTakes(h.entries()).filter(e=>e.value.uuid==='early-native')
    if(shape==='legacy') expect(expanded[0]!.kind).toBe('take-in')
    else {expect(expanded).toHaveLength(2);expect(expanded[1]!.text).toBe(text)}
    expect(await (stage==='hold'?h.hold():h.after())).toMatchObject({code:1,err:[holdCustodyVerdict]})
  })
test.each(['legacy','batch slot 2'])('TR29-1 closeout rejects an own %s take-in exactly at decision',async shape=>{
  const h=await permissionCustodyFixture();h.complete()
  const text=h.rows.find(r=>r.kind==='fixed'&&r.seq===4)!.parts[0]
  const early={...h.take,uuid:'equal-native',timestamp:h.decided,message:{role:'user',content:text}}
  if(shape==='legacy') delete early.origin
  else early.message.content=wakePrefix+'[agent-director: message 1 of 2]\nother input\n\n[agent-director: message 2 of 2]\n'+text+wakeSuffix
  h.takes.push(early);h.save()
  expect(await h.after()).toMatchObject({code:1,err:[holdCustodyVerdict]})
})
test.each(['typed','key','foreign','unbound'])('TR29-1 closeout rechecks a %s send introduced between snapshot and Allow',async kind=>{
  const h=await permissionCustodyFixture()
  expect(await h.hold()).toMatchObject({code:0,err:[]})
  h.complete()
  let call=custodyCallAt(h.heldCall,h.intent.at+50)
  if(kind==='typed') call+=' --no-enter'
  if(kind==='key') call+=' --key Enter'
  if(kind==='foreign') call=call.replace('--instance-id cscb_alpha','--instance-id cscb_foreign')
  if(kind==='unbound') call=call.replace('--caller-uuid caller','--caller-uuid unbound')
  writeFileSync(h.shimLog,readFileSync(h.shimLog,'utf8').replace(h.decisionCall,call+'\n'+h.decisionCall))
  expect(await h.after()).toMatchObject({code:1,err:[holdCustodyVerdict]})
})
test.each(['foreign','sidechain'])('TR29-1 closeout excludes %s legacy input from own main-session custody',async kind=>{
  const h=await permissionCustodyFixture();h.complete()
  const early={...h.take,uuid:'unowned-native',timestamp:h.decided-1,message:{role:'user',content:h.rows.find(r=>r.kind==='fixed'&&r.seq===4)!.parts[0]}}
  delete early.origin
  if(kind==='foreign') early.sessionId='foreign-session'
  else early.isSidechain=true
  h.takes.push(early);h.save()
  expect(await h.after()).toMatchObject({code:0,err:[]})
})
test.each(['hold','closeout'].flatMap(stage=>['second pair','split excess','unsent competing pair'].map(kind=>[stage,kind])))(
  'TR29-2 %s rejects %s independently of the calls individual pair matches',async(stage,kind)=>{
    const h=await permissionCustodyFixture();if(stage==='closeout') h.complete()
    const other={...h.intent,attempt:2,at:h.intent.at+1,delivery_request_id:h.intent.delivery_request_id+'/retry-2'}
    h.rows.push(other);h.save()
    const call=custodyCallAt(h.heldCall.replace(h.intent.delivery_request_id,other.delivery_request_id),h.intent.at+2)
    const extras=kind==='unsent competing pair'?'':Array(kind==='split excess'?COVERED_UNKNOWN_REPEAT_LIMIT+1:1).fill(call+'\n').join('')
    writeFileSync(h.shimLog,stage==='closeout'?readFileSync(h.shimLog,'utf8').replace(h.decisionCall,extras+h.decisionCall):h.originalCalls+extras)
    expect(await (stage==='hold'?h.hold():h.after())).toMatchObject({code:1,err:[stage==='hold'?holdSendVerdict:holdCustodyVerdict]})
  })
test.each(['after','equal'])('TR29-2 no-send rejects a retired pair call %s to its refusal timestamp',async when=>{
  const h=await permissionCustodyFixture(),refusedAt=h.intent.at+5
  h.rows.push({v:1,kind:'refused',seq:4,attempt:h.intent.attempt,at:refusedAt});h.save()
  h.mutateSend(l=>custodyCallAt(l,refusedAt+(when==='after'?1:0)))
  expect(await h.hold()).toMatchObject({code:1,err:[holdSendVerdict]})
})
test.each(['hold','closeout'])('TR29-2 %s permits proven refused history followed by one live retry-N pair',async stage=>{
  const h=await permissionCustodyFixture();if(stage==='closeout') h.complete()
  const retry={...h.intent,attempt:2,at:h.intent.at+10,delivery_request_id:h.intent.delivery_request_id+'/retry-2'}
  h.rows.push({v:1,kind:'refused',seq:4,attempt:h.intent.attempt,at:h.intent.at+5},retry)
  h.delivery.receipt.uuid=retry.delivery_request_id;h.save()
  const retryCall=custodyCallAt(h.heldCall.replace(h.intent.delivery_request_id,retry.delivery_request_id),retry.at)+'\n'
  writeFileSync(h.shimLog,h.originalCalls+retryCall+(stage==='closeout'?h.decisionCall:''))
  expect(await (stage==='hold'?h.hold():h.after())).toMatchObject({code:0,err:[]})
})

// Test 101's covered answer uses the actual oracle branch, not a copied
// predicate. Malformed controls isolate its verdict after the separate receipt
// audit; the passing fixture also traverses that audit through the complete CLI.
const coveredAnswerSource = readFileSync(join(import.meta.dir, 'integration/fixtures/real-case-assertions.ts'), 'utf8')
const coveredAnswerStart = coveredAnswerSource.indexOf("  } else if(command==='covered-answer') {")
const coveredAnswerEnd = coveredAnswerSource.indexOf("  } else if(command==='same-conversation-resume')", coveredAnswerStart)
if (coveredAnswerStart < 0 || coveredAnswerEnd <= coveredAnswerStart) throw new Error('covered-answer branch missing')
const coveredAnswerBody = coveredAnswerSource.slice(coveredAnswerStart, coveredAnswerEnd).replace(/^  } else /, '') + '}'
const runCoveredAnswerBranch = new Function('h', 'helpers', new Bun.Transpiler({ loader: 'ts' }).transformSync(`
  const { existsSync, readFileSync, durableCoveredReceipt, receiptTakes, workloadItem, shimCommand, callArgument } = helpers
  const command='covered-answer', key='alpha', arg='1', arg2=h.rowPath
  const check=(value,reason)=>{if(!value)throw new Error(reason)}
  const cumulativeJournal=()=>h.rows, entries=async()=>h.entries(), calls=()=>h.calls()
  const blocks=e=>e.value?.type==='assistant'&&Array.isArray(e.value.message?.content)?e.value.message.content:[]
  const confirmReceipts=async()=>{}, console={log(){}}
  return (async()=>{${coveredAnswerBody}})()
`))
async function coveredAnswerFixture(batched = false) {
  const h = await coveredReceiptFixture(batched ? 2 : 1, batched)
  // Put a genuine record before the wake, so preserving the wake's own byte
  // offset is observable rather than a vacuous comparison of zero offsets.
  h.takes.unshift({ type:'system', uuid:'prefix', sessionId:'session', timestamp:new Date(900).toISOString(), subtype:'init' })
  h.takes.push({ type:'assistant', uuid:'answer', sessionId:'session', timestamp:new Date(1100).toISOString(),
    message:{ role:'assistant', content:[{type:'text',text:'OK'}], stop_reason:'end_turn' } })
  h.save()
  const rowPath=join(h.options.stateDir,'covered-row.json')
  const row={instance_id:'cscb_alpha',busy_send:'covered',session_id:'session',jsonl_path:h.transcript}
  writeFileSync(rowPath,JSON.stringify(row))
  return { ...h, rowPath, row, calls:()=>readShimLog(h.shimLog).split('\n').filter(l=>l.startsWith('call\t')).map(l=>{
    const f=l.split('\t');return {at:Number(f[1])*1000,words:shimWords(f[5]!)}
  }) }
}
const coveredAnswerHelpers = { existsSync, readFileSync, durableCoveredReceipt, receiptTakes, workloadItem, shimCommand, callArgument }

test('covered-answer accepts an AD wake and later native answer through the complete CLI', async()=>{
  const h=await coveredAnswerFixture()
  expect(h.audit()).toMatchObject({items:1,duplicates:0})
  const raw=h.entries(),wake=raw.find(e=>e.value.uuid==='take-1')!,take=receiptTakes(raw).find(e=>e.kind==='covered-take-in')!
  expect(wake.kind).toBe('other')
  expect(take.offset).toBe(wake.offset);expect(take.offset).toBeGreaterThan(0)
  expect(take.value).toBe(wake.value)
  const r=await runFixture('fixtures/real-case-assertions.ts',['covered-answer',h.options.stateDir,'alpha',h.shimLog,h.options.stateDir,'1',h.rowPath])
  expect(r).toEqual({code:0,err:[],out:['recorded: covered native completed answer '+JSON.stringify({ordinal:1,session_id:'session'})]})
  await runCoveredAnswerBranch(h,coveredAnswerHelpers)
})

test('AU1-1 covered-answer accepts the target in batch wake slot 2 through the complete CLI',async()=>{
  const h=await coveredAnswerFixture(true)
  expect(h.audit()).toMatchObject({items:2,duplicates:0})
  const takes=receiptTakes(h.entries()),fixed=h.rows.filter(r=>r.kind==='fixed')
  expect(takes).toHaveLength(2)
  expect(takes.map(e=>e.text)).toEqual(fixed.map(r=>r.parts[0]))
  expect(takes[0]!.offset).toBe(takes[1]!.offset)
  const r=await runFixture('fixtures/real-case-assertions.ts',['covered-answer',h.options.stateDir,'alpha',h.shimLog,h.options.stateDir,'2',h.rowPath])
  expect(r).toEqual({code:0,err:[],out:['recorded: covered native completed answer '+JSON.stringify({ordinal:2,session_id:'session'})]})
})

const coveredTakeFailure='covered answer lacks bound native take-in and AD delivery receipt'
const coveredCallFailure='covered answer has no identity-bound Busy Send call'
const coveredAnswerFailure='covered native answer not complete'
test.each([
  ['wrong text',coveredTakeFailure],['inexact text',coveredTakeFailure],['foreign path',coveredTakeFailure],['foreign session',coveredTakeFailure],
  ['no AD receipt',coveredTakeFailure],['duplicate wake',coveredTakeFailure],['wrong caller',coveredCallFailure],['wrong request',coveredCallFailure],
  ['no later end_turn text',coveredAnswerFailure],['nonterminal tool_use answer',coveredAnswerFailure],['null stop reason answer',coveredAnswerFailure],
  ['sidechain answer',coveredAnswerFailure],['API error answer',coveredAnswerFailure],
  ['no delivered row','covered answer has no unique durable completion'],['duplicate delivered row','covered answer has no unique durable completion'],
  ['legacy typed take-in',coveredTakeFailure],['malformed wake',coveredTakeFailure],['foreign wake origin',coveredTakeFailure],['foreign wake session',coveredTakeFailure],
])('covered-answer rejects %s with its own unchanged message',async(mode,reason)=>{
  const h=await coveredAnswerFixture()
  expect(h.audit()).toMatchObject({items:1,duplicates:0})
  const wake=h.takes.find(e=>e.uuid==='take-1')!,answer=h.takes.find(e=>e.uuid==='answer')!,delivered=h.rows.find(r=>r.kind==='delivered')!
  if(mode==='wrong text') wake.message.content=wake.message.content.replace(h.rows.find(r=>r.kind==='fixed')!.parts[0],'wrong text')
  if(mode==='inexact text') wake.message.content=wake.message.content.replace(wakeSuffix,' '+wakeSuffix)
  if(mode==='foreign path') {h.row.jsonl_path=join(h.options.stateDir,'foreign.jsonl');writeFileSync(h.row.jsonl_path,'')}
  if(mode==='foreign session') h.row.session_id='foreign'
  if(mode==='no AD receipt') delivered.receipt.path=h.transcript
  if(mode==='duplicate wake') h.takes.splice(2,0,{...wake,uuid:'duplicate-wake'})
  if(mode==='wrong caller'||mode==='wrong request') writeFileSync(h.shimLog,readFileSync(h.shimLog,'utf8').replace(
    mode==='wrong caller'?'--caller-uuid caller':'--delivery-request-id delivery-1',mode==='wrong caller'?'--caller-uuid foreign':'--delivery-request-id foreign'))
  if(mode==='no later end_turn text') answer.message.content=[]
  const nonterminal=mode==='nonterminal tool_use answer'||mode==='null stop reason answer'
  if(nonterminal) {
    answer.message.stop_reason=mode==='nonterminal tool_use answer'?'tool_use':null
    expect(answer.message.content).toEqual([{type:'text',text:'OK'}])
  }
  if(mode==='sidechain answer') answer.isSidechain=true
  if(mode==='API error answer') answer.isApiErrorMessage=true
  if(mode==='no delivered row') h.rows.splice(h.rows.indexOf(delivered),1)
  if(mode==='duplicate delivered row') h.rows.push({...delivered})
  if(mode==='legacy typed take-in') {delete wake.origin;wake.message.content=h.rows.find(r=>r.kind==='fixed')!.parts[0]}
  if(mode==='malformed wake') wake.message.content=wake.message.content.replace('message 1 of 1','message 1 of 2')
  if(mode==='foreign wake origin') wake.origin={kind:'foreign-notification',producer:'session-task'}
  if(mode==='foreign wake session') wake.sessionId='foreign-session'
  h.save();writeFileSync(h.rowPath,JSON.stringify(h.row))
  if(mode==='legacy typed take-in') expect(h.entries().filter(e=>e.kind==='take-in')).toHaveLength(1)
  const verdict=runCoveredAnswerBranch(h,coveredAnswerHelpers)
  if(nonterminal) expect(await expectRejection(verdict)).toMatchObject({message:coveredAnswerFailure})
  else await expectRejectionToThrow(verdict, reason)
})

// The AD gate stages tests/ without ci-live/. Keep busy-proof and its imports
// local so an eager detector load fails here even with a full checkout nearby.
function stageRecoveryCli(stateDir: string) {
  const tests = join(stateDir, 'tests'), marker = join(stateDir, 'ci-image')
  writeFileSync(marker, '')
  for (const file of [
    'fixtures/claude-covered-versions.ts', 'integration/fixtures/busy-proof.ts',
    'real-agent/ai-failure-diagnostics.ts', 'real-agent/native-task-notification.ts',
    'real-agent/codex-failure-snapshot.ts', 'real-agent/codex-delivery-diagnostics.ts', 'real-agent/codex-failure.ts',
    'real-agent/codex-bot-catalogue.ts',
  ]) {
    mkdirSync(dirname(join(tests, file)), { recursive: true })
    fs.copyFileSync(join(import.meta.dir, file), join(tests, file))
  }
  for (const file of ['transcript-receipts.ts', 'real-case-assertions.ts']) {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures', file), 'utf8')
    writeFileSync(join(tests, 'integration/fixtures', file), source.replaceAll("'/etc/cscb-ci-image'", JSON.stringify(marker)))
  }
  expect(existsSync(join(stateDir, 'ci-live/lib/credential-text.ts'))).toBe(false)
  return join(tests, 'integration/fixtures/real-case-assertions.ts')
}

test('real-case-assertions selfcheck retains exit-1 rejections and background-sleep terminal controls without ci-live', async()=>{
  const h=await fixture(false),cli=stageRecoveryCli(h.options.stateDir)
  const child=runInFakeHome({scriptPath:cli,args:['selfcheck',h.options.stateDir],home:h.options.stateDir,
    stateDir:h.options.stateDir,env:{CSCB_PKG_DIR:dirname(import.meta.dir)},tools:['bun']})
  expect(child.observedHomedir).toBe(h.options.stateDir)
  expect({status:child.status,stderr:child.stderr}).toEqual({status:0,stderr:''})
  for(const line of ['rejected background named sleep is terminal','passed active named sleep',
    'passed background different command leaves foreground sleep active','rejected completed sleep precondition',
    'rejected completed background named sleep is terminal','rejected completed background stays terminal after final text',
    'passed sidechain background leaves foreground sleep active','passed foreign persona background leaves foreground sleep active']) expect(child.payloadStdout).toContain('recorded: '+line)
})

// b.cny artifacts/real-wake-rows.md: test-32 heavy2 identity and decoded
// FileChanged stderr. Version comes from its job/billing header; the old
// failure projection withheld the real row's content and version.
const real280Part = '<channel source="slack-channel-router" chat_id="D0ORDER" channel_name="dm" message_id="1796234776.897087" user="stub-u0order" user_id="U0ORDER" ts="1796234776.897087" via="dm">order before-pause turn</channel>'
async function real280ReceiptFixture() {
  const h = await coveredReceiptFixture(1, false, undefined, {
    type: 'user', uuid: '1be28ad5-da09-4f04-81be-112116581be9', parentUuid: 'a5c7543e-9c5f-4c4f-83f0-b35def86db3a',
    sessionId: '12a2165d-8644-46df-a08d-aea6206bf63f', isSidechain: false, permissionMode: 'default',
    version: CLAUDE_COVERED_FORM_B_VERSION, origin: { kind: 'task-notification' },
    message: { role: 'user', content: wakePrefix + '[agent-director: message 1 of 1]\n' + real280Part + wakeSuffix },
  })
  // Bind synthetic queue/shim evidence to the real part without changing bytes.
  h.rows.find(r => r.kind === 'fixed')!.parts = [real280Part]
  const shellWord = (text: string) => text.replace(/[^a-zA-Z0-9]/g, c => '\\' + c)
  writeFileSync(h.shimLog, readFileSync(h.shimLog, 'utf8').replace(shellWord(h.original[0].message.content), shellWord(real280Part)))
  h.save()
  return h
}

test('b.cny covered progress follows held intent order rather than seq order', async () => {
  const h = await coveredReceiptFixture(2, false, undefined, {
    version: CLAUDE_COVERED_FORM_B_VERSION, origin: { kind: 'task-notification' },
  })
  const later = Math.max(...h.rows.filter(r => r.kind === 'delivered').map(r => r.at)) + 100
  h.rows.find(r => r.kind === 'submitted' && r.seq === 1).at = later
  h.rows.find(r => r.kind === 'delivered' && r.seq === 1).at = later + 20
  h.takes[0].timestamp = later + 10
  h.takes.reverse()
  // A released hold appends its Pair after the already-submitted successor.
  const intent = h.rows.splice(h.rows.findIndex(r => r.kind === 'submitted' && r.seq === 1), 1)[0]
  h.rows.push(intent)
  h.save()
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(2)
})

test('b.cny covered receipt audit accepts the real Form B test-32 row recipe', async () => {
  const h = await real280ReceiptFixture()
  expect(h.audit()).toMatchObject({ items: 1, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(1)
  expect(deliveryFailureEvidence(h.options, h.entries(), h.adapters).sessionTakeins).toBe(1)
})

test.each(['missing-version', 'form-a-kind-only', 'unexamined-version-kind-only', 'form-b-producer',
  'form-b-extra-origin-key', 'form-b-wrong-prefix', 'form-b-sidechain'])(
  'b.cny covered receipt audit rejects %s', async fault => {
    const h = await real280ReceiptFixture(), take = h.takes[0]!
    if (fault === 'missing-version') delete take.version
    if (fault === 'form-a-kind-only') take.version = CLAUDE_COVERED_FORM_A_FIXTURE_VERSION
    if (fault === 'unexamined-version-kind-only') take.version = CLAUDE_COVERED_UNEXAMINED_VERSION
    if (fault === 'form-b-producer') take.origin.producer = 'session-task'
    if (fault === 'form-b-extra-origin-key') take.origin.subkind = 'other'
    if (fault === 'form-b-wrong-prefix') take.message.content = 'extra' + take.message.content
    if (fault === 'form-b-sidechain') take.isSidechain = true
    h.save()
    expect(h.audit).toThrow()
    expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(0)
  },
)

// t2.dtm.wm.bi: AD v0.21.1 ClaudeRewakeMode (internal/store/busy_send_capabilities.go:259-291)
// wraps a SessionStart:resume or SessionStart:startup re-wake as the FileChanged
// wake, naming that hook. Real runs recorded the resume form: test-32 on 2.1.280
// and 2.1.296, test-101 on 2.1.350. Their debug logs render the hook's exit-2
// output two ways (2.1.280 "error:\n<stderr>"; 2.1.296 and 2.1.350
// "error: status code 2\nstderr:\n<stderr>"), but each row holds only the raw
// stderr batch (t3.dtm.wm.bi.xf ## Progress). No real startup row exists, so
// the startup cases reuse a resume row with only the hook name changed.
// Independent literal, as for wakePrefix above.
const rewakeHooks = ['SessionStart:resume', 'SessionStart:startup'] as const
type RewakeHook = typeof rewakeHooks[number]
const rewakePrefix = (hook: RewakeHook) =>
  `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "${hook}": `
const resumeBatch = (texts: readonly string[]) => texts.map((text, i) => `[agent-director: message ${i + 1} of ${texts.length}]\n${text}`).join('\n\n')
const orderPart = (n: number, ts: string) => `<channel source="slack-channel-router" chat_id="D0ORDER" channel_name="dm" message_id="${ts}" user="stub-u0order" user_id="U0ORDER" ts="${ts}" via="dm">fault order ${n}</channel>`
const debugLogRenderings = { 'debug-log "error:" rendering': 'error:\n', 'debug-log "status code 2" rendering': 'error: status code 2\nstderr:\n' }
// test-101's Claude Code version. Kept local: ad-version-gate.test.ts pins
// tests/fixtures/claude-covered-versions.ts to its three declarations.
const test101ClaudeVersion = '2.1.350'
const resumeRows = [
  // j20261216231251-12a96b claude-debug-8383.log:211, row offset 89779 (evidence seq 16 and 17).
  { evidence: 'test-32 two-message', version: CLAUDE_COVERED_FORM_B_VERSION, origin: { kind: 'task-notification' },
    sessionId: 'c19eb12e-5c9d-4e74-b3f1-b26dd5c1e910', permissionMode: 'dontAsk',
    parts: [orderPart(2, '1797467598.036159'), orderPart(3, '1797467598.098119')] },
  // j20261216231252-18dcae claude-debug-8348.log:239, row offset 101966.
  { evidence: 'test-32 one-message', version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION, origin: { kind: 'task-notification', producer: 'session-task' },
    sessionId: 'e3a14931-4b59-4cf5-b860-e91adbb67078', permissionMode: 'dontAsk', parts: [orderPart(2, '1797468097.317988')] },
  // j20261216231254-ade870 test-101 next_step claude-debug-232180.log:245, row offset 392396 (seq 8).
  { evidence: 'test-101 one-message', version: test101ClaudeVersion, origin: { kind: 'task-notification', producer: 'session-task' },
    sessionId: 'a02f7782-32b7-4aef-8cd5-a1fbed6aa231', permissionMode: 'default',
    parts: ['<channel source="slack-channel-router" chat_id="D0BUSY" channel_name="dm" message_id="1797469626.023360" user="stub-u0busy" user_id="U0BUSY" ts="1797469626.023360" via="dm">message held across busy recovery</channel>'] },
]
type ResumeRow = typeof resumeRows[number]
async function rewakeReceiptFixture(row: ResumeRow, hook: RewakeHook) {
  const h = await coveredReceiptFixture(row.parts.length, true, undefined, {
    type: 'user', sessionId: row.sessionId, isSidechain: false, permissionMode: row.permissionMode, version: row.version,
    origin: { ...row.origin }, message: { role: 'user', content: rewakePrefix(hook) + resumeBatch(row.parts) + wakeSuffix },
  })
  // Bind synthetic queue/shim evidence to the real parts without changing bytes.
  const shellWord = (text: string) => text.replace(/[^a-zA-Z0-9]/g, c => '\\' + c)
  let calls = readFileSync(h.shimLog, 'utf8')
  h.rows.filter(r => r.kind === 'fixed').forEach((fixed, i) => {
    calls = calls.replace(shellWord(fixed.parts[0]), shellWord(row.parts[i]!))
    fixed.parts = [row.parts[i]]
  })
  writeFileSync(h.shimLog, calls)
  h.save()
  return h
}

// The origin, version and batch rules are shared, so one startup case covers its envelope.
test.each([...resumeRows.map(row => ({ hook: rewakeHooks[0], row })), { hook: rewakeHooks[1], row: resumeRows[1]! }]
  .map(({ hook, row }) => ({ hook, version: row.version, evidence: row.evidence, row })))(
  '$hook receipt on Claude $version audits each exact part of the $evidence batch', async ({ hook, row }) => {
    const h = await rewakeReceiptFixture(row, hook), count = row.parts.length
    expect(receiptTakes(h.entries()).map(e => [e.kind, e.text])).toEqual(row.parts.map(text => ['covered-take-in', text]))
    expect(h.audit()).toMatchObject({ items: count, duplicates: 0 })
    expect(auditReceipts({ ...h.options, exactOneTakeIn: true }, h.entries(), h.adapters)).toMatchObject({ items: count })
    expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(count)
    expect(deliveryFailureEvidence(h.options, h.entries(), h.adapters).sessionTakeins).toBe(1)
    const own = personaTranscripts('alpha', h.rows, [], h.entries())
    expect(lastDeliveredUserTurn('alpha', h.rows, own, h.adapters)?.value.uuid).toBe(h.takes[0].uuid)
  },
)

test.each(resumeRows)('SessionStart:resume batch after a FileChanged wake keeps the order and duplicate rules on Claude $version', async row => {
  // As in test-32: seq 15 through the FileChanged wake, then 16 and 17 in one resume batch.
  const h = await coveredReceiptFixture(3, false, undefined, { sessionId: row.sessionId, version: row.version, origin: { ...row.origin } })
  const [, second, third] = h.original.map(e => e.message.content)
  const resume = (texts: string[]) => ({ ...h.takes[2], message: { role: 'user', content: rewakePrefix('SessionStart:resume') + resumeBatch(texts) + wakeSuffix } })
  h.takes.splice(1, 2, resume([second, third]))
  h.save()
  expect(h.audit()).toMatchObject({ items: 3, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(3)
  // A second take-in of the batch makes each of its parts a duplicate.
  h.takes.push({ ...h.takes[1], uuid: 'duplicate', timestamp: new Date(h.now() + 10).toISOString() })
  h.save()
  expect(h.audit()).toMatchObject({ items: 3, duplicates: 2 })
  expect(() => auditReceipts({ ...h.options, exactOneTakeIn: true }, h.entries(), h.adapters)).toThrow('taken in more than once')
  // Parts out of accept order inside the batch fail.
  h.takes.splice(1, 2, resume([third, second]))
  h.save()
  expect(h.audit).toThrow('Item 3 first appearance is out of accept order')
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(2)
})

// Binding faults keep a recognized row that must not bind to an own delivery.
const rewakeBindingFaults = ['foreign row session', 'foreign file basename', 'foreign completion session', 'one byte different']
const rewakeRowFaults = [
  'missing batch header', ...Object.keys(debugLogRenderings), 'extra separator', 'missing batch part',
  ...['SessionStart', 'SessionStart:clear', 'SessionStart:compact', 'Stop', 'UserPromptSubmit'].map(hook => `hook ${hook}`),
  'other summary', 'leading bytes', 'trailing bytes', 'sidechain', 'subagent path', 'meta', ...rewakeBindingFaults,
]
// Each sets the origin, and the version where it names one, whatever the row.
const rewakeOriginFaults: Record<string, (take: any) => void> = {
  'human origin': take => { take.origin = { kind: 'human' } },
  [`producer origin on Claude ${CLAUDE_COVERED_FORM_B_VERSION}`]: take => Object.assign(take, { version: CLAUDE_COVERED_FORM_B_VERSION, origin: { kind: 'task-notification', producer: 'session-task' } }),
  [`kind-only origin on Claude ${CLAUDE_COVERED_FORM_A_FIXTURE_VERSION}`]: take => Object.assign(take, { version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION, origin: { kind: 'task-notification' } }),
  [`kind-only origin on Claude ${test101ClaudeVersion}`]: take => Object.assign(take, { version: test101ClaudeVersion, origin: { kind: 'task-notification' } }),
  [`kind-only origin on unexamined Claude ${CLAUDE_COVERED_UNEXAMINED_VERSION}`]: take => Object.assign(take, { version: CLAUDE_COVERED_UNEXAMINED_VERSION, origin: { kind: 'task-notification' } }),
  'kind-only origin without a version': take => { delete take.version; take.origin = { kind: 'task-notification' } },
}
async function expectRewakeFaultRejected(row: ResumeRow, hook: RewakeHook, fault: string) {
  const h = await rewakeReceiptFixture(row, hook), take = h.takes[0]!, count = row.parts.length
  const prefix = rewakePrefix(hook), body: string = take.message.content.slice(prefix.length, -wakeSuffix.length)
  const wrap = (text: string) => prefix + text + wakeSuffix
  if (fault === 'missing batch header') take.message.content = wrap(body.slice(`[agent-director: message 1 of ${count}]\n`.length))
  if (fault in debugLogRenderings) take.message.content = wrap(debugLogRenderings[fault as keyof typeof debugLogRenderings] + body)
  if (fault === 'extra separator') take.message.content = wrap(`${body}\n\n[agent-director: message ${count} of ${count}]\nextra`)
  if (fault === 'missing batch part') take.message.content = wrap(body.replace(`message 1 of ${count}]`, `message 1 of ${count + 1}]`))
  if (fault.startsWith('hook ')) take.message.content = take.message.content.replace(JSON.stringify(hook), JSON.stringify(fault.slice('hook '.length)))
  if (fault === 'other summary') take.message.content = take.message.content.replace('<summary>Stop hook feedback</summary>', '<summary>SessionStart hook feedback</summary>')
  if (fault === 'leading bytes') take.message.content = ' ' + take.message.content
  if (fault === 'trailing bytes') take.message.content += ' '
  if (fault === 'sidechain') take.isSidechain = true
  if (fault === 'meta') take.isMeta = true
  if (Object.hasOwn(rewakeOriginFaults, fault)) rewakeOriginFaults[fault]!(take)
  if (fault === 'foreign row session') take.sessionId = 'foreign'
  if (fault === 'foreign completion session') for (const r of h.rows) if (r.kind === 'delivered') r.ad.session_id = 'foreign'
  if (fault === 'one byte different') take.message.content = take.message.content.replaceAll(' via="dm">', ' via="dM">')
  h.save()
  const entries = h.entries()
  if (fault === 'subagent path') entries[0]!.path = join(dirname(h.transcript), 'subagents', `${row.sessionId}.jsonl`)
  if (fault === 'foreign file basename') entries[0]!.path = join(dirname(h.transcript), 'foreign.jsonl')
  expect(receiptTakes(entries).filter(e => e.kind === 'covered-take-in')).toHaveLength(rewakeBindingFaults.includes(fault) ? count : 0)
  expect(() => auditReceipts(h.options, entries, h.adapters)).toThrow()
  expect(receiptProgress(h.options, entries, h.adapters)).toBe(0)
  expect(lastDeliveredUserTurn('alpha', h.rows, personaTranscripts('alpha', h.rows, [], entries), h.adapters)).toBeUndefined()
}

test.each(resumeRows.flatMap(row => rewakeRowFaults.map(fault => ({ version: row.version, row, fault }))))(
  'SessionStart:resume receipt on Claude $version rejects $fault', ({ row, fault }) => expectRewakeFaultRejected(row, 'SessionStart:resume', fault))

test.each(Object.keys(rewakeOriginFaults))('SessionStart:resume receipt rejects %s', fault => expectRewakeFaultRejected(resumeRows[0]!, 'SessionStart:resume', fault))

// Startup takes resume's rules; the subagent rule is the one tied to the hook's prefix.
test('SessionStart:startup receipt rejects a subagent path', () => expectRewakeFaultRejected(resumeRows[1]!, 'SessionStart:startup', 'subagent path'))

test.each([false, true])('covered receipt audit proves 13 exact parts through documented wrapping (batch=%s)', async batched => {
  const h = await coveredReceiptFixture(13, batched)
  expect(h.audit()).toMatchObject({ items: 13, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(13)
  expect(deliveryFailureEvidence(h.options, h.entries(), h.adapters).sessionTakeins).toBe(batched ? 1 : 13)
})

// AD 0.20.0, 81f209ca docs/caller-contract.md:703-713: startup/resume
// use these exact labels with the same envelope. Synthetic contract controls;
// the redacted failed native log does not establish its exact label or body.
test.each(['SessionStart:startup', 'SessionStart:resume'])(
  'AD 0.20.0 %s: a two-part wake after an earlier receipt passes audit, progress and diagnostics', async event => {
    const h = await coveredReceiptFixture(3)
    const texts = h.original.map(t => t.message.content)
    const content = wakePrefix.replace('"FileChanged"', `"${event}"`)
      + '[agent-director: message 1 of 2]\n' + texts[1]
      + '\n\n[agent-director: message 2 of 2]\n' + texts[2] + wakeSuffix
    h.takes.splice(1, 2, { ...h.takes[2], message: { role: 'user', content } })
    h.save()
    const entries = h.entries(), takes = receiptTakes(entries).filter(t => t.kind === 'covered-take-in')
    expect(takes.map(t => t.text)).toEqual(texts)
    expect(takes[1]!.offset).toBe(takes[2]!.offset)
    expect(takes[0]!.offset).toBeLessThan(takes[1]!.offset)
    expect(auditReceipts({ ...h.options, exactOneTakeIn: true }, entries, h.adapters)).toMatchObject({ items: 3, duplicates: 0 })
    expect(receiptProgress(h.options, entries, h.adapters)).toBe(3)
    const ready = deliveryFailureEvidence(h.options, entries, h.adapters)
    expect(ready).toMatchObject({ reason: 'audit-now-ready-after-deadline', sessionTakeins: 2, open: 0 })
    const own = personaTranscripts('alpha', h.rows, readFileSync(join(h.options.stateDir, 'server.log'), 'utf8').split('\n'), entries)
    expect(lastDeliveredUserTurn('alpha', h.rows, own, h.adapters)?.text).toBe(texts[2])
    // Test 32's shipped proof must accept the same resumed batch, while still
    // requiring the consumed fault and lookup of the exact existing Pair.
    const shim = readFileSync(h.shimLog, 'utf8'), second = shim.trim().split('\n')[1]!.split('\t')
    const at = Number(second[1])
    appendFileSync(h.shimLog, `fault\t${at + 0.001}\t${second[2]}\t1\tbun\tsend-keys send_mode=steer_turn unknown-typed 1\n`
      + `call\t${at + 0.002}\tlookup\t1\tbun\tget-delivery --caller-uuid caller --delivery-request-id delivery-2\n`)
    const proof = await runFixture('fixtures/real-case-assertions.ts', ['covered-lost-reply-proof', h.options.stateDir, 'alpha', h.shimLog,
      h.options.stateDir, '3', '0'])
    expect(proof).toMatchObject({ code: 0, err: [] })
    expect(proof.out.join('\n')).toContain('recorded: covered lost reply recovered by lookup')

    // An exact native batch slot cannot stand in for an absent durable AD completion.
    h.rows.splice(h.rows.findIndex(r => r.kind === 'delivered' && r.seq === 3), 1)
    h.save()
    expect(h.audit).toThrow()
    expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(2)
    const open = deliveryFailureEvidence(h.options, h.entries(), h.adapters)
    expect(open).toMatchObject({ reason: 'open-part', sessionTakeins: 2, head: { seq: 3, exactReceipts: 1 } })
    for (const text of texts) expect(JSON.stringify({ ready, open })).not.toContain(text)
    assertNoLeak({ ready, open })
  },
)

test.each(['SessionStart:startup', 'SessionStart:resume'].flatMap(event => [
  'changed-label', 'near-label', 'leading-text', 'trailing-text', 'wrong-summary', 'wrong-suffix',
  'foreign-origin', 'foreign-kind', 'missing-producer', 'system-role', 'sidechain', 'foreign-session', 'wrong-request', 'wrong-instance', 'wrong-caller',
  'altered-byte', 'reordered-batch', 'duplicate-separator', 'ambiguous-count', 'duplicate-wake',
].map(fault => [event, fault] as const)))(
  'AD 0.20.0 %s retains strict receipt rejection for %s', async (event, fault) => {
    const h = await coveredReceiptFixture(2, true), take = h.takes[0]!
    take.message.content = take.message.content.replace('"FileChanged"', `"${event}"`)
    if (fault === 'changed-label') take.message.content = take.message.content.replace(event, 'SessionStart:clear')
    if (fault === 'near-label') take.message.content = take.message.content.replace(event, event + ':extra')
    if (fault === 'leading-text') take.message.content = 'extra' + take.message.content
    if (fault === 'trailing-text') take.message.content += 'extra'
    if (fault === 'wrong-summary') take.message.content = take.message.content.replace('Stop hook feedback', 'other feedback')
    if (fault === 'wrong-suffix') take.message.content = take.message.content.replace(wakeSuffix, '\n</other-reminder>')
    if (fault === 'foreign-origin') take.origin.producer = 'foreign'
    if (fault === 'foreign-kind') take.origin.kind = 'foreign-notification'
    if (fault === 'missing-producer') delete take.origin.producer
    if (fault === 'system-role') { take.type = 'system'; take.message.role = 'system' }
    if (fault === 'sidechain') take.isSidechain = true
    if (fault === 'foreign-session') take.sessionId = 'foreign'
    if (fault === 'wrong-request') h.rows.find(r => r.kind === 'delivered')!.receipt.uuid = 'foreign'
    if (fault === 'wrong-instance') h.rows.find(r => r.kind === 'submitted')!.instance_id = 'cscb_foreign'
    if (fault === 'wrong-caller') h.rows.find(r => r.kind === 'submitted')!.caller_uuid = 'foreign'
    if (fault === 'altered-byte') take.message.content = take.message.content.replace('covered 0', 'covered 0 ')
    if (fault === 'reordered-batch') {
      const [a, b] = h.original.map(t => t.message.content)
      take.message.content = wakePrefix.replace('"FileChanged"', `"${event}"`)
        + '[agent-director: message 1 of 2]\n' + b + '\n\n[agent-director: message 2 of 2]\n' + a + wakeSuffix
    }
    if (fault === 'duplicate-separator') take.message.content = take.message.content.replace(wakeSuffix, '\n\n[agent-director: message 2 of 2]\nextra' + wakeSuffix)
    if (fault === 'ambiguous-count') take.message.content = take.message.content.replace('message 1 of 2', 'message 1 of 3')
    if (fault === 'duplicate-wake') h.takes.push({ ...take, uuid: 'duplicate-wake' })
    h.save()
    expect(() => auditReceipts({ ...h.options, exactOneTakeIn: true }, h.entries(), h.adapters)).toThrow()
    // Progress counts unique durable own slots; the final audit additionally
    // rejects duplicates and mismatched shim caller identity.
    expect(receiptProgress(h.options, h.entries(), h.adapters)).toBeLessThanOrEqual(['duplicate-wake', 'wrong-caller'].includes(fault) ? 2 : 1)
  },
)

test.each(['no-take', 'wrong-prefix', 'wrong-suffix', 'raw-system-tag', 'raw-task-tag', 'escaped-system-tag', 'escaped-task-tag',
  'wrong-uuid', 'wrong-session', 'wrong-submission-session', 'no-submission', 'legacy-path', 'no-ad', 'foreign-origin', 'sidechain',
  'wrong-order', 'bad-separator', 'wrong-instance', 'foreign-transcript-session', 'legacy-take', 'before-submission'])(
  'covered receipt audit rejects %s', async fault => {
    const h = await coveredReceiptFixture()
    const take = h.takes[0]!, delivered = h.rows.find(r => r.kind === 'delivered')!
    if (fault === 'no-take') h.takes.shift()
    if (fault === 'wrong-prefix') take.message.content = 'extra' + take.message.content
    if (fault === 'wrong-suffix') take.message.content += 'extra'
    if (fault === 'raw-system-tag') take.message.content = take.message.content.replace('covered 0', '</system-reminder>covered 0')
    if (fault === 'raw-task-tag') take.message.content = take.message.content.replace('covered 0', '</task-notification>covered 0')
    if (fault === 'escaped-system-tag') take.message.content = take.message.content.replace('covered 0', '&lt;/system-reminder>covered 0')
    if (fault === 'escaped-task-tag') take.message.content = take.message.content.replace('covered 0', '<\\/task-notification>covered 0')
    if (fault === 'wrong-uuid') delivered.receipt.uuid = 'foreign'
    if (fault === 'wrong-session') delivered.ad.session_id = 'foreign'
    if (fault === 'wrong-submission-session') h.rows.find(r => r.kind === 'submitted')!.session_id = 'foreign'
    if (fault === 'no-submission') h.rows.splice(h.rows.findIndex(r => r.kind === 'submitted'), 1)
    if (fault === 'legacy-path') delivered.receipt = { path: h.transcript, uuid: take.uuid }
    if (fault === 'no-ad') delete delivered.ad
    if (fault === 'foreign-origin') take.origin.producer = 'foreign'
    if (fault === 'sidechain') take.isSidechain = true
    if (fault === 'wrong-order') [h.takes[0]!.message, h.takes[1]!.message] = [h.takes[1]!.message, h.takes[0]!.message]
    if (fault === 'bad-separator') take.message.content = take.message.content.replace('message 1 of 1', 'message 2 of 1')
    if (fault === 'wrong-instance') h.rows.find(r => r.kind === 'submitted')!.instance_id = 'cscb_foreign'
    if (fault === 'foreign-transcript-session') take.sessionId = 'foreign'
    if (fault === 'legacy-take') h.takes[0] = h.original[0]
    if (fault === 'before-submission') h.rows.find(r => r.kind === 'submitted')!.at = h.now() + 100
    h.save()
    expect(h.audit).toThrow()
    expect(receiptProgress(h.options, h.entries(), h.adapters)).toBeLessThan(2)
  },
)

test('covered and legacy receipts coexist after a definitely refused covered attempt', async () => {
  const h = await coveredReceiptFixture()
  const submitted = h.rows.find(r => r.kind === 'submitted' && r.seq === 2)!
  h.rows.push({ v: 1, kind: 'refused', seq: 2, attempt: submitted.attempt, at: submitted.at },
    { v: 1, kind: 'sent', seq: 2, part: 1, attempt: 2, send_kind: 'text', at: submitted.at,
      session_id: 'session', transcript_path: h.transcript, transcript_size: 0 })
  const delivered = h.rows.find(r => r.kind === 'delivered' && r.seq === 2)!
  delete delivered.ad
  delivered.receipt = { path: h.transcript, uuid: h.original[1].uuid }
  h.takes[1] = h.original[1]
  // The refused covered call is not the later Typed dispatch. Retain both.
  const coveredSend = readFileSync(h.shimLog, 'utf8').split('\n').find(line => line.includes('--delivery-request-id delivery-2'))!
  appendFileSync(h.shimLog, coveredSend.replace('--send-mode steer_turn --confirmed-delivery --caller-uuid caller --delivery-request-id delivery-2', '--no-enter') + '\n')
  h.save()
  expect(h.audit()).toMatchObject({ items: 2, duplicates: 0 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(2)
})

test('covered receipt audit counts duplicate take-ins and never reuses a batch slot', async () => {
  const h = await coveredReceiptFixture(2, true)
  h.takes.push({ ...h.takes[0], uuid: 'duplicate', timestamp: new Date(h.now() + 10).toISOString() })
  h.save()
  expect(h.audit()).toMatchObject({ items: 2, duplicates: 2 })
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(2)
  h.takes.pop()
  const fixed = h.rows.filter(r => r.kind === 'fixed')
  fixed[1]!.parts = [...fixed[0]!.parts]
  h.save()
  expect(h.audit).toThrow()
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(1)
})

test('covered failure evidence counts submitted attempts and wrapped take-ins without leaking bodies', async () => {
  const h = await coveredReceiptFixture(1)
  h.rows.splice(h.rows.findIndex(r => r.kind === 'delivered'), 1)
  h.save()
  const evidence = deliveryFailureEvidence(h.options, h.entries(), h.adapters)
  expect(evidence).toMatchObject({ reason: 'open-part', sessionTakeins: 1,
    exactMatches: [{ seq: 1, part: 1, count: 1 }],
    head: { attempts: 1, exactReceipts: 1, recentAttempts: [{ kind: 'covered' }] } })
  expect(JSON.stringify(evidence)).not.toContain('covered 0')
})

test('lost-response completion projection executes the shim producer and retains only safe metadata', async () => {
  const h = await fixture(false), output = join(h.options.stateDir, 'native-output.json')
  const shim = readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh'), 'utf8')
  const start = shim.indexOf('record_lost_reply() {'), end = shim.indexOf('\n}\n', start) + 3
  expect(start).toBeGreaterThan(0)
  const producer = shim.slice(start, end)
  for (const value of [
    { class: 'sent_unconfirmed', reason: 'wait_turn_raced', final: true, content: 'PRIVATE BODY' },
    { class: { private: 'PRIVATE BODY' }, reason: 'PRIVATE BODY', final: 'PRIVATE BODY' },
  ]) {
    writeFileSync(output, JSON.stringify(value))
    const r = Bun.spawnSync(['bash', '-c', producer + '\nlog="$1"; call_offset=123; call_start="$EPOCHREALTIME"; record_lost_reply "$2" 0',
      'projection-control', h.shimLog, output], { env: hostSafeChildEnv(h.options.stateDir, { tools: ['bash'] }), timeout: 2000 })
    expect({ code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }).toEqual({ code: 0, out: '', err: '' })
  }
  const raw = readFileSync(h.shimLog + '.results', 'utf8'), results = coveredCallResults(raw)
  expect(results).toHaveLength(2)
  expect(results[0]).toMatchObject({ exit_code: 0, final: true, result_class: 'sent_unconfirmed', reason: 'wait_turn_raced', call_offset: 123 })
  expect(results[1]).toMatchObject({ final: null, result_class: 'unavailable', reason: 'unavailable' })
  expect(raw).not.toContain('PRIVATE BODY')
  expect(coveredCallResults(raw + '{"partial":')).toEqual(results)
})

async function lostReplyCaptureFixture(mode: string) {
  const h = await fixture(false), real = join(h.options.stateDir, 'inert-real')
  writeFileSync(real, `#!/usr/bin/python3
import json, os, signal, socket, sys
root, mode, prefix = sys.argv[1:]
if mode == "hold":
    with socket.socket(socket.AF_UNIX) as hold:
        hold.connect(root + "/ready.sock")
        hold.sendall((json.dumps([os.getpid(), os.getppid()]) + "\\n").encode())
        hold.recv(1)
        raise AssertionError("held producer released without cancellation")
os.write(1, b'{"class":"held","reason":"turn_running","final":false,"body":"PRIVATE BODY"}\\n')
if mode == "oversize":
    # Eight MiB exceeds pipe capacity. A failed write must fail this producer.
    for _ in range(128):
        pending = memoryview(b"x" * 65536)
        while pending:
            pending = pending[os.write(1, pending):]
with open(root + "/state.bin", "wb") as f:
    f.write(b"x" * 131072)
with open(root + "/after-output", "w") as f:
    f.write("complete")
with open(root + "/capture-stat.json", "w") as f:
    info = os.stat(prefix)
    json.dump([info.st_size, info.st_mode & 0o777], f)
if mode == "signal":
    os.kill(os.getpid(), signal.SIGUSR1)
sys.exit(17)
`, { mode: 0o700 })
  const shim = readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh'), 'utf8')
  const start = shim.indexOf('record_lost_reply() {'), end = shim.indexOf('\n}\n', start) + 3
  const action = shim.indexOf('\n    unknown-typed)')
  expect(action).toBeGreaterThan(end)
  const branch = shim.slice(action, shim.indexOf('if call_needs_end', action))
  const envelope = '{"err_name":"ErrTmuxUnresponsive","err_description":"inert lost response"}\n'
  writeFileSync(join(dirname(h.shimLog), 'agent-director-unresponsive.json'), envelope)
  const args = ['-c', shim.slice(start, end)
    + '\nlog="$1"; faults="$1.faults"; real="$2"; call_offset=123; call_start="$EPOCHREALTIME"; set -- "$3" "$4" "$1.faults.reply.$$.out"; action=unknown-typed\nexec 7>&1 8>&2\ncase "$action" in'
    + branch, 'capture-control', h.shimLog, real, h.options.stateDir, mode]
  return { ...h, args, envelope }
}

test.each(['normal', 'oversize', 'signal'])('lost-response capture drains stdout and keeps real status (%s)', async mode => {
  const h = await lostReplyCaptureFixture(mode)
  const r = Bun.spawnSync(['bash', ...h.args], {
    env: hostSafeChildEnv(h.options.stateDir, { tools: ['bash'] }), timeout: 2000,
  })
  expect({ code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }).toEqual({ code: 1, out: '', err: h.envelope })
  expect(statSync(join(h.options.stateDir, 'state.bin')).size).toBe(131072)
  expect(readFileSync(join(h.options.stateDir, 'after-output'), 'utf8')).toBe('complete')
  const [bytes, permissions] = JSON.parse(readFileSync(join(h.options.stateDir, 'capture-stat.json'), 'utf8'))
  expect(bytes).toBeLessThanOrEqual(65537); expect(permissions).toBe(0o600)
  if (mode === 'oversize') expect(bytes).toBeGreaterThanOrEqual(65536)
  const raw = readFileSync(h.shimLog + '.results', 'utf8')
  expect(coveredCallResults(raw)).toMatchObject([{ exit_code: mode === 'signal' ? 138 : 17, final: mode === 'oversize' ? null : false,
    result_class: mode === 'oversize' ? 'unavailable' : 'held', reason: mode === 'oversize' ? 'unavailable' : 'turn_running' }])
  expect(raw).not.toContain('PRIVATE BODY')
  expect(readdirSync(dirname(h.shimLog)).some(n => n.includes('.reply.'))).toBe(false)
})

test.each(['SIGTERM', 'SIGKILL'] as const)('lost-response cancellation closes caller streams and retires children (%s)', async signal => {
  const h = await lostReplyCaptureFixture('hold')
  // An isolated subreaper lets the control reap the orphaned monitor too.
  // PID handles/syscalls remain correct when /proc exposes another namespace.
  // The socket holds the ready producer until cancellation; all waits below
  // observe EOF or process exits. The subprocess timeout is only a hang guard.
  const harness = `
import ctypes, glob, json, os, selectors, signal, socket, subprocess, sys
root, selected, *args = sys.argv[1:]
assert ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) == 0
ready = socket.socket(socket.AF_UNIX)
ready.bind(root + "/ready.sock")
ready.listen(1)
child = subprocess.Popen(["/bin/bash", *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
handles = []
hold = None
try:
    hold, _ = ready.accept()
    with hold.makefile("rb") as message:
        pids = json.loads(message.readline())
    assert len(pids) == 2
    for pid in pids:
        os.kill(pid, 0)
        handles.append(os.pidfd_open(pid))
    pending = glob.glob(root + "/*.reply.*")
    with selectors.DefaultSelector() as streams:
        streams.register(child.stdout, selectors.EVENT_READ)
        streams.register(child.stderr, selectors.EVENT_READ)
        child.send_signal(getattr(signal, selected))
        sizes = []
        while streams.get_map():
            for key, _ in streams.select():
                data = os.read(key.fileobj.fileno(), 65536)
                sizes.append(len(data))
                if not data:
                    streams.unregister(key.fileobj)
        eof = not streams.get_map()
    rc = child.wait()
    with selectors.DefaultSelector() as exits:
        for handle in handles:
            exits.register(handle, selectors.EVENT_READ)
        while exits.get_map():
            for key, _ in exits.select():
                exits.unregister(key.fileobj)
    reaped = False
    while True:
        try:
            os.waitpid(-1, 0)
        except ChildProcessError:
            reaped = True
            break
    print(json.dumps(dict(eof=eof, output_bytes=sum(sizes), rc=rc,
                          reaped=reaped, pending_before=len(pending), pending_after=len(glob.glob(root + "/*.reply.*")))))
finally:
    if child.poll() is None:
        child.kill()
    child.wait()
    for handle in handles:
        try:
            signal.pidfd_send_signal(handle, signal.SIGKILL)
        except ProcessLookupError:
            pass
        os.close(handle)
    if hold is not None:
        hold.close()
    ready.close()
    while True:
        try:
            os.waitpid(-1, 0)
        except ChildProcessError:
            break
`
  const r = Bun.spawnSync(['python3', '-I', '-S', '-c', harness, h.options.stateDir, signal, ...h.args], {
    env: hostSafeChildEnv(h.options.stateDir, { tools: ['python3'] }), timeout: 4500,
  })
  expect({ code: r.exitCode, err: r.stderr.toString() }).toEqual({ code: 0, err: '' })
  expect(JSON.parse(r.stdout.toString())).toMatchObject({ eof: true, output_bytes: 0, rc: signal === 'SIGTERM' ? 143 : -9,
    reaped: true, pending_before: 1, pending_after: 0 })
  expect(existsSync(h.shimLog + '.results')).toBe(false)
})

test('legacy record cannot borrow a documented covered take-in', async () => {
  const h = await fixture(false)
  await h.send(injectedInput())
  h.options.expectedCount = 1
  const takes = jsonLines(h.transcript)
  takes[0].message.content = wakePrefix + '[agent-director: message 1 of 1]\n' + takes[0].message.content + wakeSuffix
  takes[0].origin = { kind: 'task-notification', producer: 'session-task' }
  takes[0].version = CLAUDE_COVERED_FORM_A_FIXTURE_VERSION
  writeFileSync(h.transcript, takes.map(r => JSON.stringify(r)).join('\n') + '\n')
  expect(deliveryFailureEvidence(h.options, h.entries(), h.adapters).sessionTakeins).toBe(1)
  expect(h.audit).toThrow('no exact transcript receipt')
  expect(receiptProgress(h.options, h.entries(), h.adapters)).toBe(0)
})

function admissionFor(h: Awaited<ReturnType<typeof fixture>>, row = cannedGetResult(
  { state: 'waiting', session_id: 'session' }, h.persona, h.options.stateDir,
)) {
  const log = join(h.options.stateDir, 'server.log')
  const connection = '[slack] Session connected: persona "alpha" (key=alpha)\n'
  const connect = () => appendFileSync(log, connection)
  connect()
  const options: AdmissionOptions = { ...h.options, scratchDir: h.options.stateDir,
    expectedRow: row, connectionLineBase: 0, now: h.now }
  const adapters: AdmissionAdapters = { createDeliveryQueue, receipts: h.adapters, getRow: async () => row }
  return { options, adapters, row, log, connection, connect,
    check: (overrides: Partial<AdmissionAdapters> = {}) => checkAc76Admission(options, { ...adapters, ...overrides }) }
}

test.each(['hung', 'open work', 'refused input', 'missing receipt', 'missing delivery', 'assistant answered', 'foreign assistant', 'wrong life', 'old working', 'not timed out'] as const)(
  'b.61y timeout classifies only an evidenced hung delivered turn: %s', async mode => {
    const h = await fixture(false)
    await h.send(slackInput())
    h.options.expectedCount = 1
    const turnAt = h.entries()[0]!.at
    const a = admissionFor(h)
    const row = { ...a.row, state: 'working', state_changed_at: new Date(turnAt + 5).toISOString() }
    const options = { ...a.options, timedOut: mode !== 'not timed out', now: () => turnAt + 180000 }
    if (mode === 'open work') await h.queue.accept('alpha', injectedInput())
    if (mode === 'refused input') {
      const sent = jsonLines(h.journal).find(r => r.kind === 'sent')
      appendFileSync(h.journal, JSON.stringify({ v: 1, kind: 'refused', seq: 1, attempt: sent.attempt, at: sent.at + 1 }) + '\n')
    }
    if (mode === 'missing receipt') writeFileSync(h.transcript, '')
    if (mode === 'missing delivery') writeFileSync(h.journal, jsonLines(h.journal).filter(r => r.kind !== 'delivered').map(r => JSON.stringify(r)).join('\n') + '\n')
    if (mode === 'assistant answered' || mode === 'foreign assistant') appendFileSync(h.transcript,
      JSON.stringify({ type: 'assistant', sessionId: mode === 'foreign assistant' ? 'foreign' : 'session', timestamp: new Date(turnAt + 1000).toISOString(), message: { role: 'assistant', content: [] } }) + '\n')
    if (mode === 'wrong life') row.session_id = 'foreign'
    if (mode === 'old working') row.state_changed_at = new Date(turnAt - 1).toISOString()
    const result = await checkAc76Admission(options, { ...a.adapters, getRow: async () => row })
    expect(result.ready).toBe(false)
    if (mode === 'hung' || mode === 'foreign assistant') expect(result).toEqual({ ready: false, reason: 'agent-turn-hung', candidates: 1, open: 0, turn_age_ms: 180000 })
    else expect(result.reason).toBe(mode === 'wrong life' ? 'life-changed' : 'candidates')
  },
)

test('b.61y hung-turn attribution also binds confirmed AD delivery to its documented user wrapper', async () => {
  const h = await coveredReceiptFixture(1, false, () => slackInput())
  const a = admissionFor(h), turnAt = h.entries()[0]!.at
  const row = { ...a.row, state: 'working', state_changed_at: new Date(turnAt + 5).toISOString() }
  expect(await checkAc76Admission({ ...a.options, timedOut: true, now: () => turnAt + 180000 },
    { ...a.adapters, getRow: async () => row })).toEqual({ ready: false, reason: 'agent-turn-hung', candidates: 1, open: 0, turn_age_ms: 180000 })
})

test('b.61y timeout saves an opaque pane through AD and still fails', async () => {
  const h = await fixture(false), calls: string[][] = []
  const pane = '{"pane":"opaque human evidence"}'
  const result = await runRealShell(h.options.stateDir, [
    'REAL_KEY=alpha', 'REAL_RECEIPTS=receipts', 'REAL_CONNECTION_LINE_BASE=0',
    'require_scenario_home() { :; }',
    '_real_latency_admission() { return 1; }',
    '_scenario_poll_until() { return 1; }',
    'timeout() { shift; bridge "$@"; }',
    'bun() { bridge bun "$@" >/dev/null; }',
  ], 'real_wait_latency_admission alpha 1', async request => {
    calls.push(request)
    return request.includes('read-pane') ? pane : '{}'
  })
  expect(result).toMatchObject({ code: 1, signal: null, stderr: 'AC76 pre-sample admission timed out (see reason codes and counts)\n' })
  expect(calls.filter(c => c.includes('read-pane')).map(c => c.slice(1))).toEqual([['read-pane', '--instance-id', 'cscb_alpha', '--n-lines', '80']])
  expect(readFileSync(join(h.options.stateDir, 'ac76-timeout-pane.json'), 'utf8')).toBe(pane + '\n')
  expect(calls.some(c => c.includes('timeout') && c[0] === 'bun')).toBe(true)
})

test('b.61y teardown reports unavailable debug evidence without failing the script', async () => {
  const h = await fixture(false), calls: string[][] = []
  const result = await runRealShell(h.options.stateDir, [
    'REAL_AGENT_EVIDENCE_DIR="$SCENARIO_ROOT/evidence"', 'SCENARIO_FIXTURES=fixtures',
    'bun() { bridge "$@" >/dev/null; return 1; }',
  ], '_real_debug_evidence_on_exit', async request => { calls.push(request); return 'unavailable' })
  expect(result).toMatchObject({ code: 0, signal: null, stderr: '' })
  expect(calls).toEqual([['fixtures/../../real-agent/real-debug-log.ts', 'check', join(h.options.stateDir, 'evidence')]])
})

test('b.61y normal slow reply resolves before timeout and admits exactly one next DM', async () => {
  const h = await fixture(false)
  await h.send(slackInput())
  h.options.expectedCount = 1
  const a = admissionFor(h), working = { ...a.row, state: 'working' }
  let polls = 0, dms = 0
  const reasons: string[] = []
  await firstLatencyAdmission(h.options.stateDir, async request => {
    if (request === 'now') return String(polls * 1000)
    if (request === 'poll') {
      polls++
      appendFileSync(h.transcript, JSON.stringify({ type: 'assistant', sessionId: 'session',
        timestamp: new Date(h.now()).toISOString(), message: { role: 'assistant', content: [] } }) + '\n')
      await h.queue.observeReplyReminders('alpha', working, REPLY_REMINDER_TEXT, true, () => true)
      const [reminder] = await h.queue.observeReplyReminders('alpha', a.row, REPLY_REMINDER_TEXT, true, () => true)
      if (!reminder) throw new Error('Missing production reminder')
      await h.complete(reminder)
      // complete() writes its synthetic records; retain the assistant reply too.
      appendFileSync(h.transcript, JSON.stringify({ type: 'assistant', sessionId: 'session',
        timestamp: new Date(h.now()).toISOString(), message: { role: 'assistant', content: [] } }) + '\n')
      a.connect()
      return 'ok'
    }
    if (request === 'admission') {
      const result = await a.check()
      reasons.push(result.reason)
      return result.ready ? 'ok' : 'wait'
    }
    if (request === 'dm') { dms++; return 'ok' }
    throw new Error(`Unexpected boundary: ${request}`)
  })
  expect({ polls, dms, reasons }).toEqual({ polls: 1, dms: 1, reasons: ['candidates', 'ready'] })
})

test.each(['no-progress', 'overall'])('b.xb2 %s watchdog retains the safe ready-audit classifier in leg output', async mode => {
  const h = await fixture(false, true)
  await h.send(slackInput())
  h.options.expectedCount = 1
  // Keep a real audit-owned failure and real classifier, with private native text in the input files.
  writeFileSync(h.shimLog, '')
  const evidence = deliveryFailureEvidence(h.options, h.entries(), h.adapters)
  expect(evidence.reason).toBe('missing-shim-send')
  let polls = 0
  const result = await runRealShell(h.options.stateDir, [
    'REAL_RECEIPTS=receipts', 'SCENARIO_FIXTURES=fixtures',
    `REAL_DELIVERY_WAIT_S=${mode === 'no-progress' ? 1 : 3}`, `REAL_DELIVERY_MAX_WAIT_S=${mode === 'overall' ? 1 : 3}`,
    'bun() { case "$2" in ready) return 1;; progress) echo 0;; diagnostic) bridge diagnostic;; *) :;; esac; }',
  ], 'real_wait_delivery alpha 1 > "$HOME/leg.log"', async request => {
    if (request[0] === 'now') return String(polls * 1000)
    if (request[0] === 'poll') { polls++; return 'ok' }
    if (request[0] === 'ad') return '{}'
    if (request[0] === 'diagnostic') return 'recorded: delivery diagnostic ' + JSON.stringify(evidence)
    throw new Error('Unexpected watchdog boundary')
  })
  expect(result.code).toBe(1); expect(result.signal).toBe(null)
  expect(result.stderr).toContain(`(${mode} watchdog;`)
  const output = readFileSync(join(h.options.stateDir, 'leg.log'), 'utf8')
  const lines = output.trim().split('\n')
  expect(lines).toHaveLength(1)
  expect(JSON.parse(lines[0]!.slice('recorded: delivery diagnostic '.length)).reason).toBe('missing-shim-send')
  expect(output).not.toContain(h.options.stateDir)
  expect(output).not.toContain('<channel')
  expect(output).not.toContain('Error:')
  assertNoLeak([result, output])
})

// A whole run costs at most about 0.5 s here (test103's ~100 bridged samples),
// so its tests keep Bun's 5 s default. The child's limit sits below that with
// room for the kill and its output to close, so a stuck script fails on the
// test's own assertions.
const REAL_SHELL_CHILD_LIMIT_MS = 3500
/** Execute real scenario shell after the real helper definitions plus injected
 * boundaries: every effect `stubs` and the shared clock/AD stubs route is one
 * tab-separated bridge request answered by the test. Nothing native, no CSCB
 * server and no operator state is reachable. */
async function runRealShell(home: string, stubs: string[], body: string, reply: (request: string[]) => Promise<string>) {
  const read = (path: string) => readFileSync(join(import.meta.dir, path), 'utf8')
  const scenario = read('integration/lib/scenario.sh')
  const functions = (text: string) => [...text.matchAll(/^\w+\(\) \{[\s\S]*?^\}/gm)].map(m => m[0]).join('\n')
  const program = [
    'set -euo pipefail', 'exec 3>&1', 'exec 1>/dev/null',
    // Definitions only: neither scenario source-time setup nor native setup runs.
    functions(read('integration/lib/real-scenario.sh')), functions(read('integration/lib/real-recovery.sh')),
    ...['_scenario_poll_until', '_scenario_check_timeout'].map(name => {
      const match = scenario.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))
      if (!match) throw new Error(`Missing polling helper ${name}`)
      return match[0]
    }),
    'SCENARIO_ROOT="$HOME"', 'SCENARIO_AD_ROOT="$HOME/ad"', 'SCENARIO_AD_SHIM_LOG="$HOME/shim.log"', 'SCENARIO_POLL_S=1',
    'REAL_DELIVERY_WAIT_S=3', 'REAL_DELIVERY_MAX_WAIT_S=3',
    String.raw`bridge() { local answer; (IFS=$'\t'; printf '%s\n' "$*") >&3; IFS= read -r answer; printf '%s\n' "$answer"; }`,
    'fail() { printf "%s\\n" "$*" >&2; exit 1; }',
    '_scenario_now_ms() { bridge now; }', 'sleep() { bridge poll >/dev/null; }',
    'real_instance() { echo "cscb_$1"; }', 'real_ad() { bridge ad "$@"; }',
    ...stubs, body,
  ].join('\n')
  const child = spawn('bash', ['-c', program], {
    env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'wc', 'cat', 'cp', 'head', 'tail', 'grep'], extras: { SLACK_STATE_DIR: home } }),
    stdio: ['pipe', 'pipe', 'pipe'], timeout: REAL_SHELL_CHILD_LIMIT_MS,
  })
  const closed = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  let stderr = ''
  child.stderr.on('data', data => { stderr += data })
  try {
    for await (const request of createInterface({ input: child.stdout })) child.stdin.write(`${await reply(request.split('\t'))}\n`)
    const result = await closed
    assertNoLeak(stderr)
    return { ...result, stderr }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
}

// b.it1: execute the actual fault legs with only their effects injected.
async function routedFaultScript(script: number, coverage: string | undefined, omitConsumption: boolean | number = false, coveredSend = coverage === 'covered') {
  const h = await fixture(false), requests: string[][] = []
  const path = script === 104 ? 'real-agent/test-104-fmk-real-idle-compact.sh'
    : `integration/test-${script}-fmk-real-${({ 33: 'keys', 35: 'restarts', 36: 'crash', 37: 'mcp' } as Record<number, string>)[script]}.sh`
  const text = readFileSync(join(import.meta.dir, path), 'utf8')
  let start = text.indexOf('real_wait_launch "${REAL_KEY}"\n') + 'real_wait_launch "${REAL_KEY}"\n'.length
  let end = text.indexOf(script === 104 ? 'real_finish' : 'case_assert launches', start)
  if (script === 37) { start = text.indexOf('# Session loss while'); end = text.indexOf('# Empty queue with health', start) }
  if (script === 35) end = text.indexOf('    OLD_SESSION=', start)
  const body = text.slice(start, end) + (script === 35 ? '\nbreak\ndone\n' : '')
  const result = await runRealShell(h.options.stateDir, [
    'REAL_KEY=alpha', 'REAL_LABEL=alpha', 'KEY_FAULT_TS=1796234766.391180', 'SCENARIO_SLACK_RECORD="$HOME/slack.jsonl"', 'SCENARIO_FIXTURES=fixtures',
    'rules=()', 'consumed=()', 'fault_step=0', 'swallowed=0', 'no_enter_count=0', 'enter_count=0',
    `real_ad() { printf '%s\\n' '${JSON.stringify({ busy_send: coverage })}'; }`,
    'ad_shim_mark() { printf "%s\\n" "${#consumed[@]}"; }',
    'real_wait_idle() { :; }', 'real_record_state() { :; }',
    'real_fault() { fault_step=$((fault_step+1)); rules+=("$2 $3 $4"); bridge rule "$2" "$3" "$4" >/dev/null; }',
    'key_fault() { real_fault send-keys "$@"; }',
    'real_dm() {',
    omitConsumption === true ? ':' : [
      ...(typeof omitConsumption === 'number' ? [`[[ \"$fault_step\" != ${omitConsumption} ]] || return 0`] : []),
      'local i match action count matches previous arg',
      'for i in "${!rules[@]}"; do', 'read -r match action count <<< "${rules[i]}"',
      `set -- send-keys --instance-id cscb_alpha --text body ${coveredSend ? '--send-mode steer_turn --caller-uuid caller --delivery-request-id request' : '--no-enter --key Enter'}`,
      'matches=0', shimMatcherCase(),
      'if (( matches )); then',
      'consumed+=("$action"); bridge consumed "$action" >/dev/null',
      '[[ "$action" != swallow ]] || swallowed=$((swallowed+1))',
      '[[ "$match" != no_enter ]] || no_enter_count=$((no_enter_count+1))',
      '[[ "$match" != key=Enter ]] || enter_count=$((enter_count+1))',
      'count=$((count-1)); if (( count )); then rules[i]="$match $action $count"; else unset \'rules[i]\'; fi',
      'fi', 'done',
    ].join('\n'), '}',
    // One call models enough retry observations; every predicate still has to
    // consume its installed rule through the shim's actual matcher.
    'wait_until() { local message="$2" n; shift 2; for n in {1..5}; do if "$@"; then return; fi; real_dm retry retry; done; fail "$message"; }',
    'case_assert() { bridge assertion "$@" >/dev/null; local action count=0 f; case "$1" in',
    'enter-fault) (( enter_count >= $2 )) ;; no-enter-fault) (( no_enter_count >= $2 )) ;;',
    'fault) for f in "${consumed[@]}"; do [[ "$f" != "$2" ]] || count=$((count+1)); done; (( count >= ${3:-1} )) ;;',
    'covered-send-fault) [[ "${consumed[$2]:-}" == "${3:-unknown-typed}" ]] ;;',
    'covered-refusal-fault) for f in "${consumed[@]:$2}"; do [[ "$f" != cant-send=held_count ]] || count=$((count+1)); done; (( count >= $3 )) ;;',
    'fault-at) printf "1000\\n" ;; reconnect-proof) printf "recorded: typed\\n" ;; *) return 0 ;; esac; }',
    'real_kill_and_reconcile() { bridge kill >/dev/null; rules=(); }',
    'server_pid() { echo 999999999; }', 'kill() { bridge kill >/dev/null; }', '_scenario_pid_gone() { :; }',
    'start_server() { bridge restart >/dev/null; }', 'real_wait_launch() { :; }', 'real_wait_relaunch() { bridge relaunch >/dev/null; }',
    'real_drop_mcp() { bridge drop >/dev/null; }',
    'real_wait_delivery() { bridge delivery "$@" >/dev/null; while (( $# )) && [[ "$1" != -- ]]; do shift; done; if (( $# )); then shift; "$@"; fi; }',
    'bun() { local command="$2"; shift 6; case_assert "$command" "$@"; }',
  ], body, async request => { requests.push(request); return 'ok' })
  return { ...result, requests }
}

for (const script of [33, 35, 36, 37, 104]) {
  test.each([undefined, 'not_covered', 'covered'])(`b.it1 test${script} routes each fault using the current row: %s`, async coverage => {
    const r = await routedFaultScript(script, coverage)
    expect({ code: r.code, signal: r.signal, stderr: r.stderr }).toEqual({ code: 0, signal: null, stderr: '' })
    const rules = r.requests.filter(r => r[0] === 'rule').map(r => r.slice(1))
    const covered = coverage === 'covered'
    const want: Record<number, string[][]> = covered ? {
      33: [['send_mode=steer_turn','unknown-typed','1'], ['send_mode=steer_turn','cant-send=held_count','1'],
        ['send_mode=steer_turn','cant-send=held_count','3'], ['send_mode=steer_turn','cant-send=held_count','3'],
        ['send_mode=steer_turn','cant-send=held_count','1'], ['send_mode=steer_turn','unknown-typed','1'],
        ['send_mode=steer_turn','unknown-typed','1'], ['send_mode=steer_turn','unknown-untyped','1']],
      35: [['send_mode=steer_turn','cant-send=held_count','2']], 36: [['send_mode=steer_turn','delay=10000','1']],
      37: [['send_mode=steer_turn','delay=5000','1']], 104: [['send_mode=steer_turn','unknown-typed','1']],
    } : {
      33: [['key=Enter','swallow','1'], ['no_enter','swallow','1'], ['no_enter','swallow','3'], ['no_enter','swallow','3'],
        ['no_enter','swallow','1'], ['no_enter','unknown-typed','1'], ['no_enter','unknown-untyped','1'], ['key=Enter','swallow','1']],
      35: [['no_enter','swallow','1']], 36: [['key=Enter','delay=10000','1']], 37: [['key=Enter','delay=5000','1']],
      104: [['no_enter','unknown-untyped','1']],
    }
    expect(rules).toEqual(want[script]!)
    if (covered) {
      const modes: Record<number, string[]> = { 33: ['covered-lost-reply-proof','covered-refusal-proof','covered-reset-proof','covered-unknown-recovery-proof'],
        35: ['fault'], 36: ['covered-crash-proof'], 37: ['covered-hold-window'], 104: ['covered-lost-reply-proof'] }
      for (const mode of modes[script]!) expect(r.requests.some(r => r[0] === 'assertion' && r[1] === mode)).toBe(true)
    }
  })
  test(`b.it1 test${script} rejects unknown coverage before arming`, async () => {
    const r = await routedFaultScript(script, 'future')
    expect(r.code).toBe(1); expect(r.requests.filter(r => r[0] === 'rule')).toEqual([])
  })
  test.each(['missing-fault', 'legacy-on-covered'])(`b.it1 test${script} stops before recovery/delivery: %s`, async mode => {
    const r = await routedFaultScript(script, mode === 'missing-fault' ? 'covered' : 'not_covered', mode === 'missing-fault', true)
    expect(r.code).toBe(1)
    expect(r.requests.some(r => ['kill','restart','drop','delivery'].includes(r[0]!))).toBe(false)
  })
}

test.each([2,3,4,5,6,7,8])('b.it1 test33 stops at unconsumed covered fault leg %s', async step => {
  const r = await routedFaultScript(33,'covered',step)
  expect(r.code).toBe(1)
  expect(r.requests.filter(r=>r[0]==='rule')).toHaveLength(step)
  const completions = r.requests.filter(r=>r[0]==='delivery').map(r=>Number(r[2]))
  const lastCompleted = [0,1,2,3,3,4,5,6][step-1]!
  expect(completions.at(-1)).toBe(lastCompleted)
  if (step <= 4) expect(r.requests.some(r=>r[0]==='kill')).toBe(false)
  if (step === 5) expect(completions).not.toContain(4)
})

test('b.it1 covered reset re-arms the remaining refusal as exactly one count', async () => {
  const h = await fixture(false)
  const script = readFileSync(join(import.meta.dir,'integration/test-33-fmk-real-keys.sh'),'utf8')
  const keyFault = script.match(/^key_fault\(\) \{[\s\S]*?^\}/m)?.[0]
  expect(keyFault).toBeDefined()
  const faults = join(h.options.stateDir,'shim.faults')
  // Two of the initial three refusals have been consumed before the kill.
  writeFileSync(faults,'send-keys send_mode=steer_turn cant-send=held_count 1 cscb_alpha:1796234766.391180\n')
  const r = Bun.spawnSync(['bash','-c',[
    'set -euo pipefail', 'REAL_KEY=alpha', 'SCENARIO_AD_SHIM_LOG="$HOME/shim.log"',
    'real_instance() { echo cscb_alpha; }', keyFault!,
    'key_fault send_mode=steer_turn cant-send=held_count 1 1796234766.391180',
  ].join('\n')], {env:hostSafeChildEnv(h.options.stateDir,{tools:['bash','flock','python3']})})
  expect(r.exitCode).toBe(0)
  expect(readFileSync(faults,'utf8')).toBe('send-keys send_mode=steer_turn cant-send=held_count 1 cscb_alpha:1796234766.391180\n')
})

test('b.it1 exact covered argv never matches legacy Enter/text rules, with optional identity target', async () => {
  const h = await fixture(false)
  const args = ['send-keys', '--instance-id', 'cscb_keys', '--text', '<channel message_id="1796234766.391180">one swallowed Enter</channel>',
    '--delivery-request-id', 'cscb/keys/item/1', '--send-mode', 'steer_turn', '--confirmed-delivery=true', '--caller-uuid', 'caller']
  for (const target of ['', 'cscb_keys:1796234766.391180']) for (const [match, expected] of [['key=Enter',0],['no_enter',0],['send_mode=steer_turn',1],['instance=cscb_keys',1],['instance=foreign',0]] as const) {
    // Include the target predicate, the same header the shim retains for Enter.
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh'), 'utf8')
    const from = source.indexOf('        if [[ -n "${target}" ]]; then', source.indexOf('        (( matches )) || continue'))
    const to = source.indexOf('        action="${candidate}"', from)
    const result = Bun.spawnSync(['bash', '-c', ['set -euo pipefail', `match=${match}`, 'matches=0', `target=${target}`,
      'instance=cscb_keys', 'header_file="$HOME/header"', `printf '%s' '${args[5]}' > "$header_file"`,
      'for once in 1; do', shimMatcherCase(), '(( matches )) || continue', source.slice(from, to), 'done', 'printf "%s" "$matches"',
    ].join('\n'), 'matcher-control', ...args], { env: hostSafeChildEnv(h.options.stateDir, { tools: ['bash'] }) })
    expect(result.exitCode).toBe(0); expect(result.stdout.toString()).toBe(String(expected))
  }
})

test.each(['held_count','held_bytes','invalid'])('b.it1 cant-send action validation and native envelope: %s', async reason => {
  const h = await fixture(false), shim = readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh'), 'utf8')
  const validation = shim.slice(shim.indexOf('        case "${candidate}" in'), shim.indexOf('        if [[ "${candidate}" == launch-reply-timeout'))
  const start = shim.indexOf('case "${action}" in\n    launch-reply-timeout)')
  const action = shim.slice(start, shim.indexOf('if [[ "${action}" == unknown-typed', start))
  const r = Bun.spawnSync(['bash', '-c', ['set -euo pipefail', `candidate=cant-send=${reason}`, validation,
    'action="$candidate"', 'real() { echo REAL_RAN; }', action, 'echo FALLTHROUGH'].join('\n')], {
    env: hostSafeChildEnv(h.options.stateDir, { tools: ['bash'] }),
  })
  expect(r.exitCode).toBe(reason === 'invalid' ? 70 : 1)
  expect(r.stdout.toString()).toBe('')
  if (reason !== 'invalid') expect(JSON.parse(r.stderr.toString())).toMatchObject({ err_name: 'ErrCantSend', err_details: {
    class: 'cant_send', reason, resend_safe: true, retry_with: 'new_send', limit: { actual: expect.any(Number), allowed: expect.any(Number) },
  } })
})

// Native clients prefix argv with --store-path. Its value is opaque, even
// when it spells an AD verb; only the command after global options counts.
function prefixedShimCalls(log: string): string {
  return log.split('\n').map(line=>{
    const fields=line.split('\t')
    if(fields[0]==='call') fields[5]='--store-path /scratch/state.db '+fields[5]
    return fields.join('\t')
  }).join('\n')
}

function coveredVerbFixture() {
  const intent = {kind:'submitted',seq:1,part:1,attempt:1,at:1000,instance_id:'cscb_alpha',session_id:'session',caller_uuid:'caller',delivery_request_id:'pair'}
  const text='fixed text', pair=['--caller-uuid','caller','--delivery-request-id','pair']
  const send={at:1001,pid:'send',ppid:'old',words:['--store-path','/scratch/state.db','send-keys','--instance-id','cscb_alpha','--send-mode','steer_turn','--text',text,...pair]}
  const lookup={at:12000,pid:'lookup',ppid:'new',words:['--store-path','/scratch/state.db','get-delivery',...pair]}
  const fault=(action:string)=>({at:1002,pid:'send',words:['send-keys','send_mode=steer_turn',action,'1']})
  const delivered={kind:'delivered',seq:1,part:1,at:13000,receipt:{path:'agent-director:get-delivery',uuid:'pair'},ad:{session_id:'session'}}
  return {intent,text,pair,send,lookup,fault,delivered,journal:[intent,{kind:'fixed',seq:1,parts:[text]},delivered]}
}

test('b.it1 verb reader send-fault ignores a global value spelling send-keys',async()=>{
  const {assertCoveredSendFault}=await import('./integration/fixtures/real-case-assertions.ts')
  const h=coveredVerbFixture()
  expect(()=>assertCoveredSendFault(h.journal,[h.send],[h.fault('unknown-typed')],'cscb_alpha')).not.toThrow()
  const decoy={...h.send,words:['--store-path','send-keys','get',...h.send.words.slice(3)]}
  expect(()=>assertCoveredSendFault(h.journal,[decoy],[h.fault('unknown-typed')],'cscb_alpha')).toThrow('no matching send call')
})

test.each(['consumed-only', 'queued-only', 'exact', 'changed-text', 'duplicate', 'foreign-session', 'foreign-path',
  'sidechain', 'before-submit', 'wrong-call', 'wrong-offset', 'partial-result', 'failed-call', 'not-final'])(
  'test32 pre-kill fault barrier: %s', async mode => {
    const h = await coveredReceiptFixture(1)
    const calls = shimCalls(readShimLog(h.shimLog)), send = calls.find(c => callArgument(c, '--text'))!
    // Fixture call IDs are normally descriptive. The completion producer uses
    // kernel PIDs; make this owned synthetic call obey that boundary too.
    send.pid = '123'; send.ppid = '122'
    const faults = [{ at: send.at, pid: send.pid, words: ['send-keys', 'send_mode=steer_turn', 'unknown-typed', '1'] }]
    const finish: CoveredCallResult = { version: 1, at: send.at + 1, started_ms: send.at, call_offset: send.offset!,
      pid: send.pid, ppid: send.ppid, exit_code: 0, final: true, result_class: 'sent_unconfirmed', reason: 'wait_turn_raced' }
    if (mode === 'wrong-call') finish.started_ms--
    if (mode === 'wrong-offset') finish.call_offset++
    if (mode === 'failed-call') finish.exit_code = 1
    if (mode === 'not-final') { finish.final = false; finish.result_class = 'queued' }
    const raw = JSON.stringify(finish) + (mode === 'partial-result' ? '' : '\n')
    const results = mode === 'consumed-only' ? [] : coveredCallResults(raw)
    let entries = h.entries()
    if (mode === 'queued-only') entries = [{ ...entries[0]!, kind: 'other', value: { type: 'queue-operation', operation: 'enqueue',
      sessionId: 'session', content: h.takes[0].message.content } }]
    if (mode === 'changed-text') entries[0]!.value.message.content = entries[0]!.value.message.content.replace('covered 0', 'covered X')
    if (mode === 'duplicate') entries.push({ ...entries[0]!, offset: entries[0]!.offset + 100 })
    if (mode === 'foreign-session') entries[0]!.value.sessionId = 'foreign'
    if (mode === 'foreign-path') entries[0]!.path = join(dirname(h.transcript), 'foreign.jsonl')
    if (mode === 'sidechain') entries[0]!.value.isSidechain = true
    if (mode === 'before-submit') entries[0]!.at = send.at - 1000
    const run = () => assertCoveredFaultBoundary(h.rows, calls, faults, 'cscb_alpha', results, entries)
    if (['exact', 'failed-call', 'not-final'].includes(mode)) expect(run()).toMatchObject({ seq: 1, part: 1, session_id: 'session', offset: 0, batch_slots: 1,
      result: { result_class: mode === 'not-final' ? 'queued' : 'sent_unconfirmed', reason: 'wait_turn_raced' } })
    else expect(run).toThrow(/finish|exact native intake/)
    // The earlier barrier can observe call completion even while intake is
    // absent. It never supplies a receipt or changes the final receipt audit.
    if (mode === 'queued-only') expect(assertCoveredFaultBoundary(h.rows, calls, faults, 'cscb_alpha', results)).toMatchObject({ seq: 1 })
  })

function coveredRecoveryVerbFixture() {
  const h = coveredVerbFixture()
  const repeat = {...h.send, at: h.lookup.at + NOT_NOW_RETRY_MS[0], pid: 'repeat', ppid: 'new'}
  const done = {...h.delivered, at: repeat.at + 10}
  const follow = {kind: 'submitted', seq: 2, part: 1, attempt: 2, at: done.at + 1,
    instance_id: 'cscb_alpha', session_id: 'session', caller_uuid: 'caller', delivery_request_id: 'follow'}
  const journal: any[] = [...h.journal.slice(0, 2), done, follow, {kind: 'fixed', seq: 2, parts: ['follow-up']},
    {...done, seq: 2, at: done.at + 20, receipt: {...done.receipt, uuid: 'follow'}}]
  return {...h, repeat, done, follow, journal, calls: [h.send, h.lookup, repeat]}
}

test.each(['complete', 'no-repeat', 'different-pair', 'new-id', 'other-instance', 'different-bytes',
  'lookup-after-repeat', 'no-lookup', 'duplicate-delivery', 'wrong-receipt', 'blocked-notice', 'follow-out-of-order', 'fault-not-consumed', 'observed-hold'])(
  'b.b7m unknown recovery evidence: %s', async mode => {
    const m = await import('./integration/fixtures/real-case-assertions.ts') as any, h = coveredRecoveryVerbFixture()
    const calls = structuredClone(h.calls), journal = structuredClone(h.journal)
    const faults = mode === 'fault-not-consumed' ? [] : [h.fault('unknown-untyped')]
    const notice = {event:'api',method:'chat.postMessage',label:'alpha',ts:new Date(12000).toISOString(),
      response_ts:'12.000001',text:coveredProofContracts.postedBlockedNotice({key:'alpha',name:'alpha'})}
    if (mode === 'no-repeat') calls.pop()
    if (mode === 'different-pair') calls[2]!.words = calls[2]!.words.map(w => w === 'caller' ? 'foreign' : w)
    if (mode === 'new-id') calls[2]!.words = calls[2]!.words.map(w => w === 'pair' ? 'different' : w)
    if (mode === 'other-instance') calls[2]!.words = calls[2]!.words.map(w => w === 'cscb_alpha' ? 'foreign' : w)
    if (mode === 'different-bytes') calls[2]!.words = calls[2]!.words.map(w => w === h.text ? 'changed' : w)
    if (mode === 'lookup-after-repeat') calls.reverse()
    if (mode === 'no-lookup') calls.splice(1, 1)
    if (mode === 'duplicate-delivery') journal.push({...h.done})
    if (mode === 'wrong-receipt') journal.find(r=>r.kind==='delivered')!.receipt!.uuid = 'other'
    if (mode === 'follow-out-of-order') journal.find(r=>r.kind==='delivered' && r.seq===2)!.at = h.done.at - 1
    if (mode === 'observed-hold') {
      calls.pop(); journal.splice(0, journal.length, ...h.journal.filter(r=>r.kind!=='delivered' && r.seq===1))
      calls.push(...[1,2].map(n=>({...h.lookup,at:h.lookup.at+n*COVERED_DELIVERY_RETRY_MS})))
    }
    const run=()=> m.assertCoveredUnknownRecovery(journal,calls,faults,'cscb_alpha',1,
      ['blocked-notice','observed-hold'].includes(mode)?[notice]:[],'alpha',coveredProofContracts,2)
    const errors:Record<string,string> = {'no-repeat':'no same-pair repeat after lookup','different-pair':'changed pair, target or fixed text',
      'new-id':'changed pair, target or fixed text','other-instance':'changed pair, target or fixed text','different-bytes':'changed pair, target or fixed text',
      'lookup-after-repeat':'no same-pair repeat after lookup','no-lookup':'no same-pair repeat after lookup',
      'duplicate-delivery':'exactly one durable AD receipt','wrong-receipt':'durable AD receipt','blocked-notice':'posted a blocked notice',
      'follow-out-of-order':'follow-up was not delivered after','fault-not-consumed':'fault not consumed','observed-hold':'no same-pair repeat after lookup'}
    if (mode==='complete') expect(run).not.toThrow()
    else expect(run).toThrow(errors[mode])
  },
)

test.each(['same-pair','second-request'])('b.b7m crash pair ownership: %s',async mode=>{
  const m=await import('./integration/fixtures/real-case-assertions.ts'),h=coveredRecoveryVerbFixture()
  if(mode==='second-request') h.calls[2]!.words=h.calls[2]!.words.map(w=>w==='pair'?'second-request':w)
  const run=()=>m.assertOneCoveredSend(h.journal,h.calls,[h.fault('delay=10000')],'cscb_alpha',11000)
  if(mode==='same-pair') expect(run).not.toThrow()
  else expect(run).toThrow('changed pair, target or fixed text')
})

test.each(['crash','lost-reply','recovery'] as const)('b.it1 verb reader %s excludes non-send calls from resend counts',async proof=>{
  const m=await import('./integration/fixtures/real-case-assertions.ts'), h=coveredVerbFixture()
  const decoy={...h.send,at:14000,pid:'query',words:['--store-path','send-keys','get',...h.send.words.slice(3)]}
  const calls=[h.send,h.lookup,decoy]
  if(proof==='crash') expect(()=>m.assertOneCoveredSend(h.journal,calls,[h.fault('delay=10000')],'cscb_alpha',11000)).not.toThrow()
  if(proof==='lost-reply') expect(()=>m.assertCoveredLostReply(h.journal,calls,[h.fault('unknown-typed')],'cscb_alpha')).not.toThrow()
  if(proof==='recovery') {
    const recovery=coveredRecoveryVerbFixture()
    expect(()=>m.assertCoveredUnknownRecovery(recovery.journal,[...recovery.calls,decoy],[h.fault('unknown-untyped')],
      'cscb_alpha',1,[],'alpha',coveredProofContracts,2)).not.toThrow()
  }
})

test.each(['crash','lost-reply','recovery'] as const)('b.it1 verb reader %s requires actual pair lookups after global flags',async proof=>{
  const m=await import('./integration/fixtures/real-case-assertions.ts'), h=coveredVerbFixture()
  const decoy={...h.lookup,words:['--store-path','get-delivery','get',...h.pair]}
  if(proof==='crash') {
    expect(()=>m.assertOneCoveredSend(h.journal,[h.send,h.lookup],[h.fault('delay=10000')],'cscb_alpha',11000)).not.toThrow()
    expect(()=>m.assertOneCoveredSend(h.journal,[h.send,decoy],[h.fault('delay=10000')],'cscb_alpha',11000)).toThrow('no post-restart pair lookup')
  }
  if(proof==='lost-reply') {
    expect(()=>m.assertCoveredLostReply(h.journal,[h.send,h.lookup],[h.fault('unknown-typed')],'cscb_alpha')).not.toThrow()
    expect(()=>m.assertCoveredLostReply(h.journal,[h.send,decoy],[h.fault('unknown-typed')],'cscb_alpha')).toThrow('not recovered by pair lookup')
  }
  if(proof==='recovery') {
    const recovery=coveredRecoveryVerbFixture()
    const run=(lookup:typeof h.lookup)=>m.assertCoveredUnknownRecovery(recovery.journal,[h.send,lookup,recovery.repeat],
      [h.fault('unknown-untyped')],'cscb_alpha',1,[],'alpha',coveredProofContracts,2)
    expect(()=>run(h.lookup)).not.toThrow()
    expect(()=>run(decoy)).toThrow('no same-pair repeat after lookup')
  }
})

test('b.it1 verb reader refusal and reset require an actual final send after global flags',async()=>{
  const {assertCoveredRefusals}=await import('./integration/fixtures/real-case-assertions.ts'),h=coveredVerbFixture()
  const retry={...h.intent,at:1000+NOT_NOW_RETRY_MS[0],attempt:2,delivery_request_id:'pair/retry-2'}
  const rows=[h.intent,h.journal[1],{kind:'refused',seq:1,attempt:1,at:1003},retry,
    {...h.delivered,receipt:{...h.delivered.receipt,uuid:retry.delivery_request_id}}]
  const accepted={...h.send,at:retry.at+1,pid:'accepted',words:h.send.words.map(w=>w==='pair'?retry.delivery_request_id:w)}
  const run=(call:typeof h.send)=>assertCoveredRefusals(rows,[h.send,call],[h.fault('cant-send=held_count')],'cscb_alpha',1,1,coveredProofContracts)
  expect(()=>run(accepted)).not.toThrow()
  expect(()=>run({...accepted,words:['--store-path','send-keys','get',...accepted.words.slice(3)]})).toThrow('exactly one accepted send')
})

test.each(['pause','resume'])('b.it1 verb reader hold-window ignores global %s value and rejects the actual verb',async verb=>{
  const {assertCoveredHoldWindow}=await import('./integration/fixtures/real-case-assertions.ts')
  const calls=[{at:1000,words:['--store-path',verb,'get','--instance-id','cscb_alpha']}]
  expect(()=>assertCoveredHoldWindow(calls,'cscb_alpha',1000,5000)).not.toThrow()
  calls[0]!.words=['--store-path','/scratch/state.db',verb,'--instance-id','cscb_alpha']
  expect(()=>assertCoveredHoldWindow(calls,'cscb_alpha',1000,5000)).toThrow('inside delivery hold')
})

test.each(['complete','store-prefix','no-lookup','pre-restart-lookup','old-server-lookup','same-pair-repeat','duplicate-pair','duplicate-text','duplicate-take','legacy-key','no-delivered','wrong-fault-pid'])(
  'b.it1 covered-crash-proof: %s', async mode => {
    const h = await coveredReceiptFixture(2), lines = readFileSync(h.shimLog,'utf8').trim().split('\n')
    const pid = lines[0]!.split('\t')[2]
    lines.push(`fault\t1.011\t${mode === 'wrong-fault-pid' ? 'foreign' : pid}\t1\tbun\tsend-keys send_mode=steer_turn delay=10000 1`)
    if (mode !== 'no-lookup') lines.push(`call\t${mode === 'pre-restart-lookup' ? 2 : 12}\tpost-crash\t${mode === 'old-server-lookup' ? 1 : 2}\tbun\tget-delivery --caller-uuid caller --delivery-request-id delivery-1`)
    if (mode === 'same-pair-repeat') lines.push(lines[0]!.replace(/^call\t[^\t]+\t[^\t]+/, 'call\t12.001\trepeat'))
    if (mode.startsWith('duplicate')) lines.push(lines[0]!.replace('delivery-1',mode === 'duplicate-text' ? 'different' : 'delivery-1').replace(/\t[^\t]+\t1\tbun/, '\tpost-crash\t1\tbun'))
    if (mode === 'legacy-key') lines.push('call\t12\tpost-crash\t1\tbun\tsend-keys --instance-id cscb_alpha --key Enter')
    if (mode === 'duplicate-take') { h.takes.push({...h.takes[0],uuid:'extra'}) }
    if (mode === 'no-delivered') h.rows.splice(h.rows.findIndex(r => r.kind === 'delivered'),1)
    appendFileSync(join(h.options.stateDir,'server.log'), `[${new Date(11000).toISOString()}] [slack] server-started\n`)
    // The script supplies a wall-clock boundary immediately before restart.
    writeFileSync(h.shimLog,mode==='store-prefix'?prefixedShimCalls(lines.join('\n')+'\n'):lines.join('\n')+'\n'); h.save()
    const r = await runFixture('fixtures/real-case-assertions.ts', ['covered-crash-proof',h.options.stateDir,'alpha',h.shimLog,h.options.stateDir,'0','11000'])
    expect(r.code).toBe(['complete','store-prefix','duplicate-pair','same-pair-repeat'].includes(mode) ? 0 : mode === 'no-delivered' ? 75 : 1)
  },
)

test.each(['complete','store-prefix','short-base','short-second','short-third','reused-id','missing-refused','two-accepted','extra-take'])(
  'b.it1 covered-refusal-proof: %s', async mode => {
    const h = await coveredReceiptFixture(1), original = h.rows.find(r => r.kind === 'submitted')!, done = h.rows.find(r => r.kind === 'delivered')!
    const send = readFileSync(h.shimLog,'utf8').trim().split('\n')[0]!
    const times = [1010]
    for(const gap of NOT_NOW_RETRY_MS.slice(0,3)) times.push(times.at(-1)!+gap)
    if (mode.startsWith('short-')) times[['short-base','short-second','short-third'].indexOf(mode)+1]!--
    h.rows.splice(h.rows.indexOf(original),1); h.rows.splice(h.rows.indexOf(done),1)
    const lines: string[] = []
    for (let i=0;i<4;i++) {
      const id = i && mode !== 'reused-id' ? `delivery-1/retry-${i+1}` : 'delivery-1', at = times[i]!
      h.rows.push({...original,at,attempt:i+1,delivery_request_id:id})
      lines.push(send.replace(/^call\t[^\t]+\t[^\t]+/,`call\t${at/1000}\tp${i}`).replace('delivery-1',id))
      if (i<3) {
        lines.push(`fault\t${(at+1)/1000}\tp${i}\t1\tbun\tsend-keys send_mode=steer_turn cant-send=held_count ${3-i}`)
        if (!(mode === 'missing-refused' && i === 1)) h.rows.push({v:1,kind:'refused',seq:1,attempt:i+1,at:at+2})
      }
    }
    const lastId = mode === 'reused-id' ? 'delivery-1' : 'delivery-1/retry-4'
    const completed=times.at(-1)!+10
    h.rows.push({...done,at:completed,receipt:{...done.receipt,uuid:lastId}})
    h.takes[0]!.timestamp = new Date(completed-5).toISOString()
    if (mode === 'two-accepted') h.rows.push({...original,attempt:5,at:completed-5,delivery_request_id:'extra'})
    if (mode === 'extra-take') h.takes.push({...h.takes[0],uuid:'extra'})
    writeFileSync(h.shimLog,mode==='store-prefix'?prefixedShimCalls(lines.join('\n')+'\n'):lines.join('\n')+'\n')
    const log = join(h.options.stateDir,'server.log')
    writeFileSync(log,readFileSync(log,'utf8').replace(/\[[^\]]+\](?= \[slack\] message-delivered:)/g,`[${new Date(completed+5).toISOString()}]`))
    h.save()
    const r = await runFixture('fixtures/real-case-assertions.ts',['covered-refusal-proof',h.options.stateDir,'alpha',h.shimLog,h.options.stateDir,'1','0','3'])
    expect(r.code).toBe(['complete','store-prefix'].includes(mode) ? 0 : 1)
  },
)

test.each(['complete','old-session','old-gap','short-gap'])( 'b.it1 covered-reset-proof: %s', async mode => {
  const module = await import('./integration/fixtures/real-case-assertions.ts') as any
  expect(typeof module.assertCoveredReset).toBe('function')
  const rows = [{kind:'submitted',seq:1,part:1,attempt:1,at:1000,session_id:'old'},
    {kind:'refused',seq:1,attempt:1,at:1001},
    {kind:'submitted',seq:1,part:1,attempt:2,at:40000,session_id:mode === 'old-session' ? 'old' : 'new'},
    {kind:'refused',seq:1,attempt:2,at:40001},
    {kind:'submitted',seq:1,part:1,attempt:3,at:40000+(mode === 'old-gap' ? NOT_NOW_RETRY_MS[2] : mode === 'short-gap' ? NOT_NOW_RETRY_MS[0]-1 : NOT_NOW_RETRY_MS[0]),session_id:'new'}]
  const run = () => module.assertCoveredReset(rows,[{key:'alpha',session_id:'old',at:500},{key:'alpha',session_id:'new',at:39000}],1,'alpha',39000,coveredProofContracts)
  if (mode === 'complete') expect(run).not.toThrow(); else expect(run).toThrow()
})

test.each(['complete','store-prefix','posted-text-cli','send-ahead','before-proven','early-no-result','no-repeat','different-pair','new-id','other-instance','different-bytes',
  'duplicate-take','duplicate-delivery','blocked-notice','raw-body','foreign-label','pre-fault-notice','no-receipt','fault-not-consumed','observed-hold'])(
  'b.b7m covered-unknown-recovery-proof: %s', async mode => {
    const h=await coveredReceiptFixture(2), log=readFileSync(h.shimLog,'utf8').trim().split('\n')
    const send=log[0]!, pid=send.split('\t')[2]
    const repeat=send.replace(/^call\t[^\t]+\t[^\t]+/,'call\t1.014\trepeat')
    const scoped=[send, ...(mode==='fault-not-consumed'?[]:['fault\t1.011\t'+pid+'\t1\tbun\tsend-keys send_mode=steer_turn unknown-untyped 1']),
      'call\t1.012\tlookup\t1\tbun\tget-delivery --caller-uuid caller --delivery-request-id delivery-1']
    if (!['no-repeat','observed-hold'].includes(mode)) scoped.push(
      mode==='different-pair'?repeat.replace('caller','foreign'):
      mode==='new-id'?repeat.replace('delivery-1','different'):
      mode==='other-instance'?repeat.replace('cscb_alpha','cscb_other'):
      mode==='different-bytes'?repeat.replace('--text ','--text changed'):repeat)
    scoped.push(...log.slice(1))
    if(mode==='duplicate-take') h.takes.push({...h.takes[0],uuid:'extra'})
    if(mode==='duplicate-delivery') h.rows.push({...h.rows.find(r=>r.kind==='delivered')!})
    if(mode==='no-receipt') h.rows.find(r=>r.kind==='delivered')!.receipt.uuid='wrong'
    if(['send-ahead','before-proven','early-no-result'].includes(mode)) {
      const follow=h.rows.find(r=>r.kind==='submitted'&&r.seq===2)!
      const done=h.rows.find(r=>r.kind==='delivered'&&r.seq===1)!
      done.at=follow.at+5 // The follow-up is submitted while the head is still Held.
      const path=join(h.options.stateDir,'server.log')
      const resultAt=mode==='before-proven'?follow.at+1:1015
      writeFileSync(path,readFileSync(path,'utf8').replace(/^\[[^\]]+\](?= \[slack\] message-delivered:)/m,`[${new Date(done.at).toISOString()}]`)
        +(mode==='early-no-result'?'':`[${new Date(resultAt).toISOString()}] [slack] delivery persona=alpha: covered-delivery-held: request=delivery-1 class=held reason=readiness_unknown wait_reason=readiness_unknown\n`))
    }

    if(mode==='observed-hold') {
      h.rows.splice(0,h.rows.length,...h.rows.filter(r=>r.seq===1 && r.kind!=='delivered')); h.takes.splice(0)
      scoped.splice(3)
      for(const n of [1,2]) scoped.push('call\t'+(1.012+n*COVERED_DELIVERY_RETRY_MS/1000)+'\tlookup\t1\tbun\tget-delivery --caller-uuid caller --delivery-request-id delivery-1')
    }
    const notices=join(h.options.stateDir,'slack.jsonl'), persona={key:'alpha',name:'alpha'}, body=buildCoveredDeliveryBlockedNotice(persona)
    const notice={event:'api',method:'chat.postMessage',label:mode==='foreign-label'?'other':'alpha',
      ts:new Date(mode==='pre-fault-notice'?1000:1015).toISOString(),response_ts:'1.015',
      text:mode==='raw-body'?body:formatPersonaNotice(persona,body)}
    writeFileSync(notices, ['blocked-notice','raw-body','foreign-label','pre-fault-notice','observed-hold'].includes(mode)?JSON.stringify(notice)+'\n':'')
    writeFileSync(h.shimLog,mode==='store-prefix'?prefixedShimCalls(scoped.join('\n')+'\n'):scoped.join('\n')+'\n');h.save()
    const args=['covered-unknown-recovery-proof',h.options.stateDir,'alpha',h.shimLog,h.options.stateDir,'1','0',notices]
    const passes=['complete','store-prefix','posted-text-cli','send-ahead','raw-body','foreign-label','pre-fault-notice'].includes(mode)
    if(mode==='posted-text-cli') {
      // Run the actual package policy loader, native wrapper parser and FIFO receipt audit.
      const cli=stageRecoveryCli(h.options.stateDir)
      const r=Bun.spawnSync([process.execPath,cli,...args],{
        env:hostSafeChildEnv(h.options.stateDir,{extras:{CSCB_PKG_DIR:dirname(import.meta.dir),SLACK_STATE_DIR:h.options.stateDir}}),
        stdout:'pipe',stderr:'pipe',timeout:3000})
      expect({code:r.exitCode,err:r.stderr.toString()}).toEqual({code:0,err:''})
      expect(r.stdout.toString()).toContain('covered unknown recovered by same-pair repeat after lookup')
    } else {
      const r=await runFixture('fixtures/real-case-assertions.ts',args)
      expect({code:r.code,err:r.err}).toMatchObject({code:passes?0:['no-receipt','observed-hold'].includes(mode)?75:1})
      if(mode==='no-repeat') expect(r.err).toEqual(['real-case-assertions: covered unknown recovery has no same-pair repeat after lookup'])
      if(['before-proven','early-no-result'].includes(mode)) expect(r.err).toEqual(['real-case-assertions: covered follow-up was submitted before recovered head was Proven'])
      if(mode==='blocked-notice') expect(r.err).toEqual(['real-case-assertions: covered unknown recovery posted a blocked notice'])
      if(mode==='duplicate-take') expect(r.err).toEqual(['real-case-assertions: covered unknown recovery produced duplicate take-ins'])
    }
  },
)

test.each(['working-before-waiting','early-old-session'])('b.it1 F2 reset selection: %s', async mode => {
  const module = await import('./integration/fixtures/real-case-assertions.ts') as any
  const restart=39000, waiting=41000, first=mode==='early-old-session'?42000:40000
  const rows=[...(mode==='early-old-session'?[{kind:'submitted',seq:1,at:39500,session_id:'old'}]:[]),
    {kind:'submitted',seq:1,at:first,session_id:'new'},
    {kind:'submitted',seq:1,at:first+NOT_NOW_RETRY_MS[0],session_id:'new'}]
  const run=()=>module.assertCoveredReset(rows,[{key:'alpha',session_id:'new',at:waiting}],1,'alpha',restart,coveredProofContracts)
  if(mode==='working-before-waiting') expect(run).not.toThrow(); else expect(run).toThrow('old session')
})

test.each(['working-before-waiting','early-old-session','store-prefix'])('b.it1 F2 complete covered-reset-proof: %s', async mode => {
  const h=await coveredReceiptFixture(1), original=h.rows.find(r=>r.kind==='submitted')!, delivered=h.rows.find(r=>r.kind==='delivered')!
  const send=readFileSync(h.shimLog,'utf8').trim().split('\n')[0]!, early=mode==='early-old-session'
  const first=early?42000:40000, retry=first+NOT_NOW_RETRY_MS[0], done=retry+10
  h.rows.splice(h.rows.indexOf(original),1);h.rows.splice(h.rows.indexOf(delivered),1)
  h.rows.push({...original,at:1010}, {v:1,kind:'refused',seq:1,attempt:1,at:1012})
  if(early) h.rows.push({...original,at:39500,attempt:2,delivery_request_id:'early-old',session_id:'old'},
    {v:1,kind:'refused',seq:1,attempt:2,at:39502})
  const attempt=early?3:2, id=`delivery-1/retry-${attempt}`, finalId=`delivery-1/retry-${attempt+1}`
  h.rows.push({...original,at:first,attempt,session_id:'new',delivery_request_id:id},
    {v:1,kind:'refused',seq:1,attempt,at:first+2},
    {...original,at:retry,attempt:attempt+1,session_id:'new',delivery_request_id:finalId},
    {...delivered,at:done,receipt:{...delivered.receipt,uuid:finalId},ad:{...delivered.ad,session_id:'new'}})
  h.takes[0]!.sessionId='new';h.takes[0]!.timestamp=new Date(retry+5).toISOString()
  const call=(at:number,pid:string,request:string)=>send.replace(/^call\t[^\t]+\t[^\t]+/,`call\t${at/1000}\t${pid}`).replace('delivery-1',request)
  // Mark starts at this post-restart refusal. The early old-session intent is
  // outside that fault mark but inside the restart window and must be checked.
  const lines=[call(first,'refused',id),`fault\t${(first+1)/1000}\trefused\t1\tbun\tsend-keys send_mode=steer_turn cant-send=held_count 1`,call(retry,'accepted',finalId)]
  writeFileSync(h.shimLog,mode==='store-prefix'?prefixedShimCalls(lines.join('\n')+'\n'):lines.join('\n')+'\n');h.save()
  writeFileSync(join(h.options.stateDir,'new.jsonl'),readFileSync(h.transcript))
  const server=join(h.options.stateDir,'server.log')
  writeFileSync(server,readFileSync(server,'utf8').replace(/\[[^\]]+\](?= \[slack\] message-delivered:)/g,`[${new Date(done+5).toISOString()}]`)
    +'[slack] delivery-launch-first-waiting: '+JSON.stringify({key:'alpha',session_id:'new',at:41000})+'\n')
  const r=await runFixture('fixtures/real-case-assertions.ts',['covered-reset-proof',h.options.stateDir,'alpha',h.shimLog,h.options.stateDir,'1','0','39000'])
  expect({code:r.code,err:r.err}).toMatchObject({code:early?1:0})
})

test('b.it1 F3 reset honors supplied production retry bounds', async()=>{
  const module=await import('./integration/fixtures/real-case-assertions.ts') as any
  const contract={refusalRetryMs:NOT_NOW_RETRY_MS.map(ms=>ms*2)}
  const first=40000, rows=[{kind:'submitted',seq:1,at:first,session_id:'new'},
    {kind:'submitted',seq:1,at:first+contract.refusalRetryMs[0]!-1,session_id:'new'}]
  expect(()=>module.assertCoveredReset(rows,[{key:'alpha',session_id:'new',at:39000}],1,'alpha',39000,contract)).toThrow()
})

test('b.b7m recovery honors the supplied posted blocked-notice builder',async()=>{
  const module=await import('./integration/fixtures/real-case-assertions.ts'),h=coveredRecoveryVerbFixture()
  const builder=(persona:{key:string;name:string})=>formatPersonaNotice(persona,'fixture-owned blocked notice')
  const notice={event:'api',method:'chat.postMessage',label:'alpha',ts:new Date(12000).toISOString(),
    response_ts:'12.000001',text:builder({key:'alpha',name:'alpha'})}
  const run=(notices:any[])=>module.assertCoveredUnknownRecovery(h.journal,h.calls,[h.fault('unknown-untyped')],
    'cscb_alpha',1,notices,'alpha',{postedBlockedNotice:builder},2)
  expect(()=>run([])).not.toThrow()
  expect(()=>run([notice])).toThrow('posted a blocked notice')
})

test.each(['complete','pause','resume','foreign','at-release'])( 'b.it1 covered reconnect hold window: %s', async mode => {
  const module = await import('./integration/fixtures/real-case-assertions.ts') as any
  expect(typeof module.assertCoveredHoldWindow).toBe('function')
  const calls = mode === 'complete' ? [] : [{at:mode === 'at-release' ? 6000 : 1000,words:[mode === 'resume' ? 'resume' : 'pause','--instance-id',mode === 'foreign' ? 'other' : 'cscb_alpha']}]
  const run = () => module.assertCoveredHoldWindow(calls,'cscb_alpha',1000,5000)
  if (mode === 'pause' || mode === 'resume') expect(run).toThrow(); else expect(run).not.toThrow()
})

// Execute only the shim's argument matcher, never the integration shim itself.
function shimMatcherCase(): string {
  const text = readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh'), 'utf8')
  const start = text.indexOf('        case "${match}" in')
  const end = text.indexOf('        (( matches )) || continue', start)
  if (start < 0 || end < start) throw new Error('Missing shim matcher boundary')
  return text.slice(start, end)
}

async function orderFaultLeg(coverage: string | undefined, options: { coveredSend?: boolean; omitConsumption?: boolean; missingBoundary?: string } = {}) {
  const h = await fixture(false), requests: string[][] = []
  const text = readFileSync(join(import.meta.dir, 'integration/test-32-fmk-real-order.sh'), 'utf8')
  const start = text.indexOf('# Twenty queued items:'), end = text.indexOf('# Admit each sample', start)
  if (start < 0 || end < start) throw new Error('Missing test32 fault leg boundary')
  const covered = options.coveredSend ?? coverage === 'covered'
  const args = covered ? '--text body --send-mode steer_turn --caller-uuid caller --delivery-request-id request'
    : '--text body --no-enter'
  const result = await runRealShell(h.options.stateDir, [
    'REAL_KEY=alpha', 'REAL_LABEL=alpha', 'REAL_KILLED_ROW="$HOME/killed.json"', 'rules=()', 'consumed=""',
    `real_ad() { printf '%s\\n' '${JSON.stringify({ busy_send: coverage })}'; }`,
    'ad_shim_mark() { printf "0\\n"; }', 'real_wait_idle() { :; }',
    'real_fault() { rules+=("$2 $3"); bridge rule "$2" "$3" "$4" >/dev/null; }',
    'real_dm() {',
    options.omitConsumption ? 'return 0' : [
      'local i match action matches previous arg',
      'for i in "${!rules[@]}"; do',
      'read -r match action <<< "${rules[i]}"',
      `set -- send-keys --instance-id cscb_alpha ${args}`, 'matches=0', shimMatcherCase(),
      'if (( matches )); then consumed="$action"; unset \'rules[i]\'; bridge consumed "$action" >/dev/null; fi',
      'done',
    ].join('\n'),
    '}',
    'wait_until() { local message="$2"; shift 2; "$@" || fail "$message"; }',
    `case_assert() { bridge assertion "$@" >/dev/null; [[ "$1" != '${options.missingBoundary ?? 'none'}' ]] || return 1; case "$1" in fault) [[ "$consumed" == "$2" ]] ;; covered-send-fault) [[ "$consumed" == unknown-typed ]] ;; esac; }`,
    'real_kill_and_reconcile() { bridge kill "$@" >/dev/null; }',
    'start_server() { bridge restart >/dev/null; }', 'real_wait_relaunch() { bridge relaunch >/dev/null; }',
    'real_wait_delivery() { bridge delivery "$@" >/dev/null; while (( $# )) && [[ "$1" != -- ]]; do shift; done; if (( $# )); then shift; "$@"; fi; }',
  ], text.slice(start, end), async request => { requests.push(request); return 'ok' })
  return { ...result, requests }
}

test.each([undefined, 'not_covered', 'covered'])('test32 fault leg consumes a transport-correct fault with AD coverage %s', async coverage => {
  const r = await orderFaultLeg(coverage)
  expect({ code: r.code, signal: r.signal, stderr: r.stderr }).toEqual({ code: 0, signal: null, stderr: '' })
  expect(r.requests).toContainEqual(['rule', coverage === 'covered' ? 'send_mode=steer_turn' : 'no_enter', coverage === 'covered' ? 'unknown-typed' : 'swallow', '1'])
  expect(r.requests).toContainEqual(['consumed', coverage === 'covered' ? 'unknown-typed' : 'swallow'])
  expect(r.requests).toContainEqual(['kill', 'alpha'])
  expect(r.requests.some(r => r[0] === 'delivery' && r[1] === 'alpha' && r[2] === '34')).toBe(true)
  if (coverage === 'covered') {
    expect(r.requests).toContainEqual(['assertion', 'covered-lost-reply-proof', '34', '0'])
    const order = r.requests.filter(r => r[0] === 'kill' || r[0] === 'assertion').map(r => r[0] === 'kill' ? 'kill' : r[1])
    expect(order.slice(0, 4)).toEqual(['covered-send-fault', 'covered-call-finished', 'covered-pre-kill-intake', 'kill'])
  }
})

test.each(['covered-call-finished', 'covered-pre-kill-intake'])('test32 refuses kill without %s', async missingBoundary => {
  const r = await orderFaultLeg('covered', { missingBoundary })
  expect(r.code).toBe(1)
  expect(r.requests.some(r => r[0] === 'kill' || r[0] === 'restart')).toBe(false)
})

test('ordinary covered send cannot satisfy test32 legacy fault leg', async () => {
  const r = await orderFaultLeg('not_covered', { coveredSend: true })
  expect(r.code).toBe(1)
  expect(r.requests.some(r => r[0] === 'consumed')).toBe(false)
  expect(r.requests.some(r => r[0] === 'kill')).toBe(false)
})

test('test32 covered leg refuses to continue unless its fault was consumed', async () => {
  const r = await orderFaultLeg('covered', { omitConsumption: true })
  expect(r.code).toBe(1)
  expect(r.requests.some(r => r[0] === 'kill')).toBe(false)
})

test.each([
  [['--send-mode', 'steer_turn'], 1], [['--send-mode=steer_turn'], 1],
  [['--send-mode', 'wait_turn'], 0], [['--text', 'steer_turn', '--no-enter'], 0],
] as const)('covered shim matcher uses actual send-mode arguments %j', async (args, expected) => {
  const h = await fixture(false)
  const result = Bun.spawnSync(['bash', '-c', [
    'set -euo pipefail', 'match=send_mode=steer_turn', 'matches=0', shimMatcherCase(), 'printf "%s" "$matches"',
  ].join('\n'), 'inert-argument-matcher', ...args], { env: hostSafeChildEnv(h.options.stateDir, { tools: ['bash'] }) })
  expect(result.exitCode).toBe(0)
  expect(result.stdout.toString()).toBe(String(expected))
})

test.each(['complete', 'store-prefix', 'no-fault', 'no-lookup', 'wrong-lookup-pair', 'duplicate-send', 'duplicate-take', 'legacy-recovery', 'wrong-fault-pid'])(
  'test32 covered lost-reply proof: %s', async mode => {
    const h = await coveredReceiptFixture(1)
    let log = readFileSync(h.shimLog, 'utf8')
    const pid = log.split('\t')[2]
    const fault = `fault\t1.011\t${mode === 'wrong-fault-pid' ? 'foreign' : pid}\t1\tbun\tsend-keys send_mode=steer_turn unknown-typed 1\n`
    if (mode !== 'no-fault') log += fault
    if (mode !== 'no-lookup') log += `call\t1.012\tlookup\t1\tbun\tget-delivery --caller-uuid caller --delivery-request-id ${mode === 'wrong-lookup-pair' ? 'foreign' : 'delivery-1'}\n`
    if (mode === 'duplicate-send') log += log.split('\n')[0] + '\n'
    if (mode === 'legacy-recovery') log += 'call\t1.013\traw\t1\tbun\tsend-keys --instance-id cscb_alpha --key Enter\n'
    if (mode === 'duplicate-take') { h.takes.push({ ...h.takes[0], uuid: 'extra' }); h.save() }
    writeFileSync(h.shimLog, mode==='store-prefix'?prefixedShimCalls(log):log)
    const r = await runFixture('fixtures/real-case-assertions.ts', ['covered-lost-reply-proof', h.options.stateDir, 'alpha', h.shimLog,
      h.options.stateDir, '1', '0'])
    expect(r.code).toBe(['complete','store-prefix'].includes(mode) ? 0 : 1)
    if (mode === 'complete') expect(r.out.join('\n')).toContain('recorded: covered lost reply recovered by lookup')
  },
)

/** Execute test32's real latency loop and shell helpers, stopping at its first
 * DM boundary. Only AD, the receipt CLI transport, and the clock are injected. */
async function firstLatencyAdmission(home: string, reply: (request: string) => Promise<string>, timeout = false) {
  const script = readFileSync(join(import.meta.dir, 'integration/test-32-fmk-real-order.sh'), 'utf8')
  const preceding = script.indexOf('real_wait_delivery "${REAL_KEY}" 34')
  const start = script.indexOf('for n in {1..20}; do', preceding)
  const end = script.indexOf('real_assert_latency', start)
  if (preceding < 0 || start < 0 || end < start) throw new Error('Missing test32 latency loop')
  const result = await runRealShell(home, [
    'REAL_KEY=alpha', 'REAL_LABEL=alpha', 'REAL_CONNECTION_LINE_BASE=0', 'REAL_RECEIPTS=receipts',
    'bun() { local answer; answer="$(bridge "$2")"; if [[ "$2" == progress ]]; then echo "$answer"; else [[ "$answer" == ok ]]; fi; }',
    'real_dm() { bridge dm >/dev/null; exit 0; }',
    'require_scenario_home() { :; }',
    // The timeout's diagnostic read must be the real AD binary under a 10 s bound.
    // STREAM writes without end: only a capture bounded while reading lets it stop.
    'timeout() { local answer; [[ "$1" == 10 && "$2" == "$SCENARIO_AD_ROOT/bin/agent-director.real" ]] || { echo "unbounded diagnostic read" >&2; exit 9; }; shift 2; answer="$(bridge "$( [[ "$1" == read-pane ]] && echo pane || echo ad )" "$@")"; [[ "$answer" != FAIL ]] || return 124; if [[ "$answer" == STREAM ]]; then printf "{\\"pad\\":\\""; while :; do printf "%04096d" 0; done; fi; printf "%s\\n" "$answer"; }',
  ], script.slice(start, end), ([request]) => reply(request!))
  expect({ code: result.code, signal: result.signal }).toEqual({ code: timeout ? 1 : 0, signal: null })
  expect(result.stderr).toBe(timeout ? 'AC76 pre-sample admission timed out (see reason codes and counts)\n' : '')
}

test.each(['held observation', 'accepted reminder', 'drained control'] as const)(
  'pre-sample admission waits for prior reminders: %s', async mode => {
    const h = await fixture(false), clock = createFakeClock()
    // Match the real loop's preceding 34 originals; only two need reminders.
    await h.send(slackInput())
    await h.send(slackInput({ ts: '1700000000.000002', key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } }))
    for (let i = 2; i < 34; i++) await h.send(injectedInput())
    h.options.expectedCount = 34
    expect(h.audit()).toMatchObject({ items: 34, reminders: 0 })
    const row = (state: 'working' | 'waiting') => {
      const r = cannedGetResult({ state, session_id: 'session' }, h.persona, h.options.stateDir)
      return { ...r, labels: { ...r.labels, reply_tool_preallowed: '1' } }
    }
    const waiting = row('waiting'), held = Promise.withResolvers<typeof waiting>()
    const admission = admissionFor(h, waiting)
    const entered = Promise.withResolvers<void>(), prepared: QueueItem[] = [], errors: unknown[] = []
    const monitor = createReplyReminders({ queue: h.queue, clock,
      ready: () => true, enabled: () => true,
      getRow: async () => { entered.resolve(); return held.promise },
      prepare: async (_key, item) => { prepared.push(item) },
      onError: (_key, error) => { errors.push(error) },
    })
    let released = false, drained = false, polls = 0
    const release = async () => {
      if (released) return
      released = true
      held.resolve(waiting)
      // Joins the real observer's serialized queue, including its held AD read.
      await monitor.observe('alpha', waiting)
      expect(prepared.map(item => item.accepted.reminder_for)).toEqual([1, 2])
      expect(h.queue.replyReminderItems('alpha')).toHaveLength(0)
      expect(h.queue.openCount('alpha')).toBe(2)
      expect(h.audit).toThrow()
    }
    const drain = async () => {
      if (drained) return
      await release()
      for (const item of prepared) await h.complete(item)
      admission.connect()
      drained = true
      expect(h.audit()).toMatchObject({ items: 34, reminders: 2 })
    }
    try {
      await monitor.observe('alpha', row('working'))
      monitor.wake('alpha')
      await clock.runNext()
      await entered.promise
      expect(h.queue.replyReminderItems('alpha')).toHaveLength(2)
      if (mode !== 'held observation') await release()
      if (mode === 'drained control') await drain()
      const admissions: { candidates: number; open: number; receipts: boolean; freshWaiting: boolean }[] = []
      let freshWaiting = false
      await firstLatencyAdmission(h.options.stateDir, async request => {
        if (request === 'ad') { freshWaiting = drained; return JSON.stringify(waiting) }
        if (request === 'admission') {
          const result = await checkAc76Admission(admission.options, { ...admission.adapters,
            getRow: async () => { freshWaiting = drained; return waiting },
          })
          return result.ready ? 'ok' : 'wait'
        }
        if (request === 'now') return String(polls * 1000)
        if (request === 'poll') {
          polls++
          if (polls === 1) await release()
          else await drain()
          return 'ok'
        }
        const receipts = () => { try { h.audit(); return true } catch { return false } }
        if (request === 'ready') return receipts() ? 'ok' : 'wait'
        if (request === 'progress') return String(receiptProgress(h.options, h.entries(), h.adapters))
        if (request === 'dm') {
          admissions.push({ candidates: h.queue.replyReminderItems('alpha').length,
            open: h.queue.openCount('alpha'), receipts: receipts(), freshWaiting })
          return 'ok'
        }
        throw new Error(`Unexpected test boundary: ${request}`)
      })
      // Even on today's premature admission, prove the held production observer
      // really can enqueue work, and that exact delivery drains it afterwards.
      await drain()
      expect(errors).toEqual([])
      expect(admissions).toEqual([{ candidates: 0, open: 0, receipts: true, freshWaiting: true }])
    } finally {
      held.resolve(waiting)
      await monitor.stop()
    }
  },
)

/** Execute test103's actual script with its scenario sources replaced: every
 * server, Slack, AD, Bun and clock effect is one bridge request. */
function runLatency100(home: string, key: string, reply: (request: string[]) => Promise<string>) {
  const script = readFileSync(join(import.meta.dir, 'real-agent/test-103-fmk-real-latency100.sh'), 'utf8')
    .split('\n').filter(line => !/^\s*source\s/.test(line)).join('\n')
  const answered = (name: string) => `${name}() { local answer; answer="$(bridge ${name} "$@")"; [[ "$answer" == ok ]]; }`
  return runRealShell(home, [
    'SCENARIO_FIXTURES="$HOME/fixtures"', 'REAL_RECEIPTS="$SCENARIO_FIXTURES/transcript-receipts.ts"', 'REAL_LAUNCH_WAIT_S=3',
    `real_persona() { bridge real_persona "$@" >/dev/null; REAL_NAME="$1"; REAL_KEY=${key}; REAL_LABEL="\${REAL_KEY//_/}"; REAL_WORK="$HOME/work"; }`,
    'wait_until() { bridge wait_until "$2" >/dev/null; }',
    ...['bun', 'real_prepare', 'real_write_config', 'real_start_stub', 'start_server', 'stop_server', 'real_wait_idle',
      'real_wait_delivery', 'real_assert_latency', 'real_finish'].map(answered),
    'real_dm() { local answer; answer="$(bridge real_dm "$@")"; [[ "$answer" != stop ]] || exit 0; [[ "$answer" == ok ]]; }',
  ], script, reply)
}
// ac76-admission.ts CLI order: admission stateDir key shimLog root count scratch adBinary rowFile lineBase.
const admissionArgs = (args: string[]) => args[0]?.endsWith('/ac76-admission.ts') && args[1] === 'admission'
  ? { key: args[3]!, count: args[6]!, rowFile: args[9]!, lineBase: args[10]! } : undefined
const latencySample = (args: string[]) => /^heavy ready-state latency (\d+)$/.exec(args[1] ?? '')?.[1]

test('test103 gives latency100 the reply instruction and admits each of its 100 samples only through AC76 admission', async () => {
  const home = mkdtempSync(join(tmpdir(), 'latency100-shell-'))
  cleanups.push(async () => rmSync(home, { recursive: true, force: true }))
  const log = join(home, 'server.log'), connected = '[slack] Session connected: persona "latency100" (key=latency100)\n'
  // A previous life's connection is historical; this launch connects again.
  writeFileSync(log, `${connected}[slack] Session disconnected: persona "latency100" (key=latency100)\n`)
  const config = makeMultiPersonaConfig([{ name: 'latency100' }], home).personas[0]!
  const row = cannedGetResult({ state: 'waiting', session_id: 'session' }, config, home)
  // AD still reports the previous life until real_wait_launch's launch wait,
  // so a row file captured too early is not this launch's row.
  const previous = cannedGetResult({ state: 'waiting', session_id: 'previous-session' }, config, home)
  const events: { kind: string; args: string[]; admission?: { key: string; count: string; launchRow: boolean; connection: boolean; lineBase: string } }[] = []
  let polls = 0, launched = false
  const result = await runLatency100(home, 'latency100', async ([kind, ...args]) => {
    if (kind === 'now') return String(polls * 1000)
    if (kind === 'poll') { polls++; return 'ok' }
    const event: (typeof events)[number] = { kind: kind!, args }
    events.push(event)
    if (kind === 'start_server') appendFileSync(log, connected)
    if (kind === 'wait_until' && args[0] === 'real persona latency100 never launched/connected') launched = true
    if (kind === 'ad') return JSON.stringify(launched ? row : previous)
    const admission = kind === 'bun' ? admissionArgs(args) : undefined
    if (admission) {
      let launchRow = false
      try { launchRow = JSON.parse(readFileSync(admission.rowFile, 'utf8')).session_id === row.session_id } catch { /* absent or invalid */ }
      event.admission = { key: admission.key, count: admission.count, launchRow, lineBase: admission.lineBase,
        connection: /^\d+$/.test(admission.lineBase) && connectionVersion(home, 'latency100', Number(admission.lineBase)) !== undefined }
    }
    return 'ok'
  })
  const persona = events.find(e => e.kind === 'real_persona' && e.args[0] === 'latency100')
  const samples = events.flatMap((e, i) => e.kind === 'real_dm' && latencySample(e.args) ? [i] : [])
  const gates = samples.map(i => {
    const gate = events[i - 1], delivered = events.slice(0, i).filter(e => e.kind === 'real_wait_delivery').at(-1)
    const a = gate?.admission
    // The seeded log's two historical lines precede start_server's connection.
    return { gate: a ? 'admission' : gate?.kind, count: a !== undefined && Number(a.count) >= 1 && a.count === delivered?.args[1],
      key: a?.key === 'latency100', launchRow: a?.launchRow === true, connection: a?.connection === true, lineBase: a?.lineBase === '2' }
  })
  const valid = { gate: 'admission', count: true, key: true, launchRow: true, connection: true, lineBase: true }
  expect({
    exit: result.code, stderr: result.stderr,
    replyInstruction: persona?.args[1]?.includes('call the Slack reply tool with text exactly OK') === true,
    samples: samples.map(i => latencySample(events[i]!.args)).join(','),
    gated: gates.filter(g => JSON.stringify(g) === JSON.stringify(valid)).length,
    firstGate: gates[0],
    latency: events.filter(e => e.kind === 'real_assert_latency').map(e => e.args),
    // The AD stub answers any request, so pin the one row capture the script makes.
    ad: events.filter(e => e.kind === 'ad').map(e => e.args),
  }).toEqual({
    exit: 0, stderr: '', replyInstruction: true,
    samples: Array.from({ length: 100 }, (_, i) => String(i + 1)).join(','),
    gated: 100, firstGate: valid, latency: [['latency100', '100']],
    ad: [['get', '--instance-id', 'cscb_latency100']],
  })
})

test('test103 holds its first sample while a prior reply reminder candidate is pending', async () => {
  const h = await fixture(false)
  const waiting = cannedGetResult({ state: 'waiting', session_id: 'session' }, h.persona, h.options.stateDir)
  const admission = admissionFor(h, waiting)
  // The persona's first connection belongs to this script's own start_server.
  writeFileSync(admission.log, '')
  const reasons: string[] = []
  let polls = 0, ts = 0, sampled: { candidates: number; open: number; admitted: boolean } | undefined, admitted = false
  const result = await runLatency100(h.options.stateDir, 'alpha', async ([kind, ...args]) => {
    if (kind === 'now') return String(polls * 1000)
    if (kind === 'poll') {
      polls++
      // The persona's reply-tool call resolves every pending prior candidate.
      const targets = h.queue.replyReminderItems('alpha').map(record => ({ seq: record.seq }))
      if (targets.length) await h.queue.recordReplyCall('alpha', targets)
      return 'ok'
    }
    if (kind === 'start_server') admission.connect()
    if (kind === 'ad') return JSON.stringify(waiting)
    if (kind === 'real_dm') {
      if (latencySample(args) === '1') {
        sampled = { candidates: h.queue.replyReminderItems('alpha').length, open: h.queue.openCount('alpha'), admitted }
        return 'stop'
      }
      // Any earlier DM is delivered exactly; AD then observes the turn working
      // without a reply yet, leaving a production reminder candidate.
      ts++
      await h.send(slackInput({ ts: `1700000100.00000${ts}`, key: { chat_id: 'C0TEST001', ts: `1700000100.00000${ts}` } }))
      await h.queue.observeReplyReminders('alpha', cannedGetResult({ state: 'working', session_id: 'session' }, h.persona, h.options.stateDir), REPLY_REMINDER_TEXT, true, () => true)
      admission.connect()
      admitted = false
    }
    const cli = kind === 'bun' ? admissionArgs(args) : undefined
    if (cli) {
      const check = await checkAc76Admission({ ...admission.options, expectedCount: Number(cli.count),
        expectedRow: JSON.parse(readFileSync(cli.rowFile, 'utf8')), connectionLineBase: Number(cli.lineBase) }, admission.adapters)
      reasons.push(check.reason)
      admitted = check.ready
      return check.ready ? 'ok' : 'wait'
    }
    return 'ok'
  })
  expect({ exit: result.code, stderr: result.stderr, blockedByCandidate: reasons.includes('candidates'), sampled })
    .toEqual({ exit: 0, stderr: '', blockedByCandidate: true, sampled: { candidates: 0, open: 0, admitted: true } })
})

test('admission replays and compacts only a private copy, then obtains fresh AD waiting', async () => {
  const h = await fixture(false)
  await h.send(injectedInput())
  h.options.expectedCount = 1
  const a = admissionFor(h), bytes = readFileSync(h.journal), files = readdirSync(dirname(h.journal))
  const snapshots: string[] = [], calls: string[] = []
  const result = await a.check({
    getRow: async () => {
      calls.push('ad')
      return { ...a.row, state: calls.length === 1 ? 'working' : 'waiting' }
    },
    createDeliveryQueue: options => {
      snapshots.push(options.stateDir)
      expect(dirname(options.stateDir)).toBe(h.options.stateDir)
      expect(options.stateDir).not.toBe(h.options.stateDir)
      expect(statSync(options.stateDir).mode & 0o777).toBe(0o700)
      expect(statSync(join(options.stateDir, 'queue')).mode & 0o777).toBe(0o700)
      const copy = join(options.stateDir, 'queue/alpha.jsonl')
      expect(statSync(copy).mode & 0o777).toBe(0o600)
      expect(readFileSync(copy)).toEqual(bytes)
      expect(options.now!()).toBe(h.now())
      const queue = createDeliveryQueue(options)
      const forbidden = () => { throw new Error('Admission must only replay and count') }
      return { ...queue,
        start: async () => { calls.push('start'); await queue.start() },
        compact: async key => {
          calls.push('compact'); await queue.compact(key)
          expect(readFileSync(copy).equals(bytes)).toBe(false)
        },
        stop: async () => { calls.push('stop'); await queue.stop() },
        startMaintenance: forbidden, accept: forbidden, append: forbidden,
        observeReplyReminders: forbidden, cancelReplyReminders: forbidden, recordReplyCall: forbidden,
      }
    },
  })
  expect(result).toEqual({ ready: true, reason: 'ready', candidates: 0, open: 0 })
  expect(calls).toEqual(['ad', 'start', 'compact', 'stop', 'ad'])
  expect(snapshots).toHaveLength(1)
  expect(snapshots.every(path => !existsSync(path))).toBe(true)
  expect(readFileSync(h.journal)).toEqual(bytes)
  expect(readdirSync(dirname(h.journal))).toEqual(files)
})

test.each(['torn journal', 'swallowed replay read failure', 'compact failure', 'stop failure'] as const)(
  'admission fails closed and removes its snapshot on %s', async mode => {
    const h = await fixture(false)
    await h.send(injectedInput())
    h.options.expectedCount = 1
    const a = admissionFor(h)
    if (mode === 'torn journal') appendFileSync(h.journal, '{"v":1,"kind":"sent",')
    const bytes = readFileSync(h.journal), files = readdirSync(dirname(h.journal))
    const snapshots: string[] = [], events: string[] = []
    let stopped = 0, started = 0, compacted = 0, failedRead = false
    const result = await a.check({ createDeliveryQueue: options => {
      snapshots.push(options.stateDir)
      const queue = createDeliveryQueue({ ...options,
        onEvent: event => { events.push(event.type); options.onEvent?.(event) },
        ...(mode === 'swallowed replay read failure' ? { fs: { ...fs, readFileSync: ((...args: Parameters<typeof fs.readFileSync>) => {
          if (!failedRead) { failedRead = true; throw new Error('synthetic snapshot read failure') }
          return fs.readFileSync(...args)
        }) as typeof fs.readFileSync } } : {}),
      })
      return { ...queue,
        start: async () => { await queue.start(); started++ },
        compact: async key => {
          if (mode === 'compact failure') throw new Error('synthetic compact failure')
          await queue.compact(key); compacted++
        },
        stop: async () => {
          stopped++; await queue.stop()
          if (mode === 'stop failure') throw new Error('synthetic stop failure')
        },
      }
    } })
    expect(result).toEqual({ ready: false, reason: 'replay-failed', candidates: null, open: null })
    expect(started).toBe(1) // start can resolve even when replay could not read.
    expect(stopped).toBe(1)
    if (mode === 'torn journal') expect(events).toContain('record-unreadable')
    if (mode === 'swallowed replay read failure') {
      expect(events).toContain('recovery-failed')
      expect(compacted).toBe(1) // Later replay succeeds; the recorded failure still closes admission.
    }
    expect(snapshots).toHaveLength(1)
    expect(snapshots.every(path => !existsSync(path))).toBe(true)
    expect(readFileSync(h.journal)).toEqual(bytes)
    expect(readdirSync(dirname(h.journal))).toEqual(files)
    assertNoLeak(JSON.stringify(result))
  },
)

test.each(['replay', 'stop', 'final AD'] as const)('admission rejects journal mutation during awaited %s', async phase => {
  const h = await fixture(false)
  await h.send(injectedInput())
  h.options.expectedCount = 1
  const a = admissionFor(h), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const pause = async () => { entered.resolve(); await release.promise }
  let reads = 0
  const pending = a.check({
    getRow: async () => { if (++reads === 2 && phase === 'final AD') await pause(); return a.row },
    createDeliveryQueue: options => {
      const queue = createDeliveryQueue(options)
      return { ...queue,
        start: async () => { await queue.start(); if (phase === 'replay') await pause() },
        stop: async () => { await queue.stop(); if (phase === 'stop') await pause() },
      }
    },
  })
  try {
    await entered.promise
    expect(await h.queue.accept('alpha', injectedInput())).toMatchObject({ status: 'accepted' })
  } finally { release.resolve() }
  expect(await pending).toMatchObject({ ready: false, reason: 'journal-changed' })
  expect(h.queue.openCount('alpha')).toBe(1)
  expect(readdirSync(h.options.stateDir).filter(name => name.startsWith('ac76-queue-'))).toEqual([])
})

test.each(['historical only', 'other persona', 'latest disconnected', 'disconnect during AD', 'reconnect during AD'] as const)(
  'admission requires unchanged own post-cursor connection: %s', async mode => {
    const h = await fixture(false)
    await h.send(injectedInput())
    h.options.expectedCount = 1
    const a = admissionFor(h)
    const disconnect = '[slack] Session disconnected: persona "alpha" (key=alpha)\n'
    if (mode === 'historical only' || mode === 'other persona') {
      a.options.connectionLineBase = readFileSync(a.log, 'utf8').trimEnd().split('\n').length
      if (mode === 'other persona') appendFileSync(a.log, a.connection.replaceAll('alpha', 'beta'))
    }
    if (mode === 'latest disconnected') appendFileSync(a.log, disconnect)
    let reads = 0
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const pending = a.check({ getRow: async () => {
      if (++reads === 2) { entered.resolve(); await release.promise }
      return a.row
    } })
    const acrossAwait = mode.endsWith('during AD')
    if (acrossAwait) {
      try {
        await entered.promise
        appendFileSync(a.log, disconnect)
        if (mode === 'reconnect during AD') a.connect()
      } finally { release.resolve() }
    }
    expect(await pending).toMatchObject({ ready: false, reason: acrossAwait ? 'connection-changed' : 'connection-unavailable' })
    expect(reads).toBe(acrossAwait ? 2 : 0)
  },
)

test.each([
  ['instance', { instance_id: 'cscb_beta' }], ['session', { session_id: 'other' }],
  ['row start', { started_at: 'other' }], ['launch', { launch_started_at: 'other' }],
  ['tag prompt', { labels: {} }],
  // A changed life outranks its state: a new session at a prompt is still a changed life.
  ['session at a prompt', { session_id: 'other', state: 'check_permission' }],
] as const)('admission rejects changed %s before replay and after audit', async (_name, changed) => {
  const h = await fixture(false)
  await h.send(injectedInput())
  h.options.expectedCount = 1
  const a = admissionFor(h)
  for (const at of [1, 2]) {
    let reads = 0
    expect(await a.check({ getRow: async () => ++reads === at ? { ...a.row, ...changed } : a.row }))
      .toMatchObject({ ready: false, reason: 'life-changed' })
    expect(reads).toBe(at)
  }
})

test.each([
  ['check_permission', 'ad-state:check_permission'], ['ask_user', 'ad-state:ask_user'], ['ended', 'ad-state:ended'],
  ['paused', 'ad-state:paused'], ['Check Permission', 'ad-state:unreadable'], [7, 'ad-state:unreadable'],
] as const)('admission reports the same life in AD state %p as %s before replay and after audit', async (state, reason) => {
  const h = await fixture(false)
  await h.send(injectedInput())
  h.options.expectedCount = 1
  const a = admissionFor(h)
  for (const at of [1, 2]) {
    let reads = 0
    expect(await a.check({ getRow: async () => ++reads === at ? { ...a.row, state: state as string } : a.row }))
      .toEqual({ ready: false, reason, candidates: at === 1 ? null : 0, open: at === 1 ? null : 0 })
    expect(reads).toBe(at)
  }
})

test('admission timeout row projection keeps state and request tools, never payloads', () => {
  const row = {
    instance_id: 'cscb_alpha', state: 'check_permission', state_changed_at: '2026-11-21T04:59:31.700Z',
    family_state: 'live', labels: { tag_prompt: '1' }, agent_args: ['--secret-looking', 'value'],
    permission_requests: [{ request_token: 'tok', tool_name: 'mcp__slack-channel-router__react',
      tool_input: '{"emoji":"white_check_mark"}', requested_at: '2026-11-21T04:59:31.690Z', decision: null }],
    unproven_requests: [],
  }
  const projected = projectAdmissionRow(row)
  expect(projected).toEqual({
    state: 'check_permission', state_changed_at: '2026-11-21T04:59:31.700Z', family_state: 'live', tag_prompt: '1',
    permission_requests: { total: 1, shown: [{ tool_name: 'mcp__slack-channel-router__react', requested_at: '2026-11-21T04:59:31.690Z', decision: null }] },
    unproven_requests: { total: 0, shown: [] },
  })
  expect(JSON.stringify(projected)).not.toContain('white_check_mark')
  expect(JSON.stringify(projected)).not.toContain('tok')
  expect(projectAdmissionRow({ state: 'x y', permission_requests: [{ tool_name: 'a b' }, 3], unproven_requests: 'no' }))
    .toEqual({ state: 'unreadable', state_changed_at: null, family_state: null, tag_prompt: null,
      permission_requests: { total: 2, shown: [{ tool_name: 'unreadable', requested_at: null, decision: null }, 'unreadable'] }, unproven_requests: 'unreadable' })
  for (const bad of [null, [], 'row']) expect(projectAdmissionRow(bad)).toEqual({ unavailable: true })
})

test('admission timeout row projection caps each request list and keeps its total', () => {
  const request = (i: number) => ({ tool_name: `tool_${i}`, tool_input: 'x'.repeat(1000), requested_at: '2026-11-21T04:59:31Z', decision: 'allow' })
  const many = Array.from({ length: 10000 }, (_, i) => request(i))
  const projected = projectAdmissionRow({ state: 'waiting', permission_requests: many, unproven_requests: many }) as any
  for (const list of [projected.permission_requests, projected.unproven_requests]) {
    expect(list.total).toBe(10000)
    expect(list.shown).toHaveLength(ADMISSION_ROW_MAX_REQUESTS)
    expect(list.shown.at(-1).tool_name).toBe(`tool_${ADMISSION_ROW_MAX_REQUESTS - 1}`)
  }
  expect(JSON.stringify(projected).length).toBeLessThan(8192)
})

test.each(['working', 'AD rejection', 'missing journal', 'wrong original count', 'missing receipt'] as const)(
  'admission refuses %s despite otherwise drained work', async mode => {
    const h = await fixture(false)
    await h.send(injectedInput())
    h.options.expectedCount = 1
    const a = admissionFor(h)
    if (mode === 'missing journal') rmSync(h.journal)
    if (mode === 'wrong original count') a.options.expectedCount++
    if (mode === 'missing receipt') writeFileSync(h.transcript, '')
    let reads = 0
    const result = await a.check({ getRow: async () => {
      if (++reads === 2 && mode === 'AD rejection') throw new Error('synthetic AD failure')
      return { ...a.row, state: mode === 'working' ? 'working' : 'waiting' }
    } })
    expect(result).toMatchObject({ ready: false, reason: mode === 'working' ? 'ad-not-waiting'
      : mode === 'AD rejection' ? 'ad-unavailable' : mode === 'missing journal' ? 'journal-unreadable' : 'receipts' })
  },
)

test.each(['readable row', 'row over 1 MB', 'endless row', 'failed read'] as const)(
  'unresolved candidate without observed working reaches the watchdog without a DM or cancellation: %s', async mode => {
  const h = await fixture(false)
  await h.send(slackInput())
  for (let i = 1; i < 34; i++) await h.send(injectedInput())
  h.options.expectedCount = 34
  const a = admissionFor(h), bytes = readFileSync(h.journal)
  expect(h.audit().items).toBe(34)
  expect(h.queue.replyReminderItems('alpha')).toHaveLength(1)
  let polls = 0, attempts = 0, dms = 0, reads = 0, dumps = 0
  const row = JSON.stringify({ instance_id: 'cscb_alpha', state: 'check_permission',
    ...(mode === 'row over 1 MB' ? { padding: 'x'.repeat(1048576) } : {}) })
  await firstLatencyAdmission(h.options.stateDir, async request => {
    if (request === 'now') return String(polls * 1000)
    if (request === 'poll') { polls++; return 'ok' }
    if (request === 'admission') {
      attempts++
      expect(await a.check()).toEqual({ ready: false, reason: 'candidates', candidates: 1, open: 0 })
      return 'wait'
    }
    if (request === 'dm') { dms++; return 'ok' }
    // The timeout reads the AD row once, after the last attempt, and projects it.
    if (request === 'ad') { expect(attempts).toBe(5); reads++; return mode === 'failed read' ? 'FAIL' : mode === 'endless row' ? 'STREAM' : row }
    if (request === 'row') { expect(reads).toBe(1); dumps++; return 'ok' }
    if (request === 'timeout') return 'wait' // Attribution cannot admit after the watchdog.
    if (request === 'pane') return '{}' // Opaque evidence, a separate bounded AD read.
    throw new Error(`Unexpected test boundary: ${request}`)
  }, true)
  expect(polls).toBe(3)
  expect(attempts).toBe(5) // Initial, polling, and the actual shell's final deadline check.
  expect(dms).toBe(0)
  expect({ reads, dumps }).toEqual({ reads: 1, dumps: 1 })
  // An oversized, endless or failed read is recorded as unavailable; the timeout fails either way.
  expect(readFileSync(join(h.options.stateDir, 'ac76-timeout-row.json'), 'utf8'))
    .toBe(mode === 'readable row' ? `${row}\n` : '{}\n')
  expect(readFileSync(h.journal)).toEqual(bytes)
  expect(h.queue.replyReminderItems('alpha')).toHaveLength(1)
})

/** Test 40's real queue/preparation boundary: an earlier restart, then delivered
 * and withdrawn holds, pre-tidy capture, startup compaction and refused upkeep.
 * Only transcript take-ins are synthetic; no native lifecycle is claimed. */
async function downgradeReceiptFixture(kind: 'memory' | 'post' | 'released', tidy = true, expired = false) {
  const stateDir = mkdtempSync(join(tmpdir(), 'downgrade-receipts-')), key = 'downgrade'
  const path = join(stateDir, 'queue', key + '.jsonl'), historyPath = join(stateDir, 'receipt-history', key + '.jsonl')
  const transcript = join(stateDir, 'session.jsonl'), adapters = profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches)
  let at = 1_795_700_000_000, eligible = true, nextTs = 1
  const now = () => ++at
  const queues: ReturnType<typeof createDeliveryQueue>[] = [], preparations: ReturnType<typeof createDeliveryPreparation>[] = []
  cleanups.push(async () => {
    for (const preparation of preparations) await preparation.stop()
    for (const queue of queues) await queue.stop()
    rmSync(stateDir, { recursive: true, force: true })
  })
  const open = async () => {
    const queue = createDeliveryQueue({ stateDir, now, canMaintain: () => eligible })
    queues.push(queue)
    await queue.start()
    const preparation = createDeliveryPreparation({ queue, now, clientFor: () => undefined, resolveUserName: async () => 'Human' })
    preparations.push(preparation)
    return { queue, preparation }
  }
  let { queue, preparation } = await open()
  const accept = async (input: AcceptedInput) => {
    const ts = '1795700000.' + String(nextTs++).padStart(6, '0')
    // Keep an edit identity on the withdrawn item to exercise the entire key.
    const edited_ts = input.hold ? ts : undefined
    const result = await queue.accept(key, { ...input, ts, edited_ts, key: { chat_id: input.channel!, ts, edited_ts } })
    expect(result.status).toBe('accepted')
    if (result.status !== 'accepted') throw new Error('fixture acceptance failed')
    return result.seq
  }
  const deliver = async (seq: number) => {
    await preparation.prepare(key, queue.item(key, seq)!)
    const fixed = queue.item(key, seq)!.fixed!
    expect(fixed.parts.length).toBeGreaterThan(0)
    await preparation.prepare(key, queue.item(key, seq)!)
    for (const [i, text] of fixed.parts.entries()) {
      const part = i + 1, uuid = `take-${seq}-${part}`
      await queue.append(key, sentRecord(seq, part, 'text', { part, at: now(), transcript_path: transcript }))
      appendFileSync(transcript, JSON.stringify({ ...promptEntry(text), uuid, sessionId: 'session', timestamp: new Date(now()).toISOString() }) + '\n')
      await queue.append(key, deliveredRecord(seq, now(), { part, receipt: { path: transcript, uuid } }))
    }
  }
  const restart = async () => {
    await preparation.stop(); await queue.stop()
    captureReceiptJournal(stateDir, key) // The scenario's on_before_start hook.
    ;({ queue, preparation } = await open())
    await preparation.recover([key])
  }
  expect(await accept(slackInput({ text: 'joined root', via: 'mention' }))).toBe(1)
  await deliver(1)
  await queue.observeReplyReminders(key, { state: 'working', busy_send: 'not_covered', session_id: 'session', launch_started_at: 'launch' }, REPLY_REMINDER_TEXT, true, () => true)
  const reminder = await queue.observeReplyReminders(key, { state: 'waiting', busy_send: 'not_covered', session_id: 'session', launch_started_at: 'launch' }, REPLY_REMINDER_TEXT, true, () => true)
  expect(reminder.map(item => item.accepted.seq)).toEqual([2])
  await deliver(2)
  await restart()
  expect(await accept(heldSlackInput(postHold(now()), { text: 'released post' }))).toBe(3)
  await queue.resolveHolds(key, [{ seq: 3, outcome: 'released', at: now() }])
  await deliver(3)
  expect(await accept(heldSlackInput(kind === 'post' ? postHold(now()) : memoryHold(now()), { text: 'hold four' }))).toBe(4)
  await preparation.prepare(key, queue.item(key, 4)!)
  expect(queue.item(key, 4)!.fixed).toBeUndefined()
  expect(await accept(heldSlackInput(memoryHold(now()), { text: 'released memory' }))).toBe(5)
  expect(await accept(heldSlackInput(postHold(now()), { text: 'hold six' }))).toBe(6)
  await queue.resolveHolds(key, [4, 5, 6].map(seq => ({ seq, outcome: seq === 5 || kind === 'released' ? 'released' : 'withdrawn', at: now() })))
  for (const seq of kind === 'released' ? [4, 5, 6] : [5]) await deliver(seq)
  if (kind !== 'released') for (const seq of [4, 6]) {
    await preparation.prepare(key, queue.item(key, seq)!)
    expect(queue.item(key, seq)!).toMatchObject({ delivered: false, hold: { state: 'withdrawn' } })
    expect(queue.item(key, seq)!.fixed).toBeUndefined()
  }
  expect(queue.openCount(key)).toBe(0)
  const full = jsonLines(path)
  if (tidy) {
    if (expired) at += QUEUE_KEY_KEEP_MS
    await restart()
    const compacted = jsonLines(path)
    expect(compacted.filter(r => r.compact === 'key').map(r => r.seq)).toEqual(expired ? [] : [1, 3, 4, 5, 6])
    expect(compacted.some(r => r.hold || r.kind === 'hold-withdrawn' || r.kind === 'released')).toBe(false)
  }
  eligible = false
  const bytes = readFileSync(path)
  await preparation.reclaim([key]); await queue.compact(key)
  await preparation.stop(); await queue.stop()
  expect(readFileSync(path)).toEqual(bytes)
  const entries = () => readTranscripts([transcript], adapters)
  return { stateDir, key, path, historyPath, full, transcript, entries, adapters,
    journal: () => receiptJournal(stateDir, key), usage: () => reportUsage(stateDir, entries(), adapters) }
}
const emptyUsage = { duplicates: 0, tokens: { input: 0, output: 0, cache_read: 0, cache_creation: 0 } }

test.each((['memory', 'post'] as const).flatMap(kind => [false, true].flatMap(expired =>
  (['journal', 'usage'] as const).map(reader => ({ kind, expired, reader })))))('Test 40 compacted $kind withdrawal: $reader, expired key=$expired', async ({ kind, expired, reader }) => {
  const h = await downgradeReceiptFixture(kind, true, expired), before = readFileSync(h.path)
  if (reader === 'usage') {
    expect(h.usage()).toEqual(emptyUsage)
    // A real duplicate of delivered text still counts; withdrawn text gets no fabricated receipt.
    const take = jsonLines(h.transcript)[0]
    appendFileSync(h.transcript, JSON.stringify({ ...take, uuid: 'duplicate-root', timestamp: new Date(Date.parse(take.timestamp) + 1).toISOString() }) + '\n')
    expect(h.usage()).toEqual({ ...emptyUsage, duplicates: 1 })
  } else {
    const records = h.journal()
    expect(records.filter(r => r.kind === 'accepted' && !r.compact).map(r => r.seq)).toEqual([1, 2, 3, 4, 5, 6])
    expect(workloadItems(records).map(r => r.seq)).toEqual([1, 3, 4, 5, 6])
    for (const seq of [4, 6]) expect(records.filter(r => r.seq === seq && !r.compact)).toEqual(h.full.filter(r => r.seq === seq))
    for (const seq of [1, 2, 3, 5]) expect(records.filter(r => r.seq === seq && r.kind === 'fixed')).toHaveLength(1)
    captureReceiptJournal(h.stateDir, h.key)
    expect(h.journal()).toEqual(records)
  }
  expect(readFileSync(h.path)).toEqual(before)
})

test.each(['memory', 'post'] as const)('Test 40 full-journal %s withdrawal already has the same accounting', async kind => {
  const h = await downgradeReceiptFixture(kind, false)
  for (const seq of [4, 6]) expect(h.journal().filter(r => r.seq === seq)).toEqual(h.full.filter(r => r.seq === seq))
  expect(h.usage()).toEqual(emptyUsage)
})

test('Test 40 released holds retain fixed text and delivery across both actual restarts', async () => {
  const h = await downgradeReceiptFixture('released'), records = h.journal()
  for (const seq of [1, 2, 3, 4, 5, 6]) {
    expect(records.filter(r => r.seq === seq && r.kind === 'fixed')).toHaveLength(1)
    expect(records.filter(r => r.seq === seq && r.kind === 'delivered')).toHaveLength(1)
  }
  expect(h.usage()).toEqual(emptyUsage)
})

test('Test 40 current open hold takes precedence over archived terminal withdrawal', async () => {
  const h = await downgradeReceiptFixture('memory')
  const accepted = h.full.find(r => r.seq === 4 && r.kind === 'accepted')
  const current = jsonLines(h.path).filter(r => r.seq !== 4)
  writeFileSync(h.path, [...current, accepted].map(r => JSON.stringify(r)).join('\n') + '\n')
  expect(h.journal().filter(r => r.seq === 4)).toEqual([accepted])
  expect(h.usage()).toEqual(emptyUsage)
})

test.each(['missing withdrawal', 'missing history', 'ambiguous acceptance', 'missing hold', 'invalid hold kind', 'invalid stamp',
  'invalid hold time', 'invalid post operations', 'non-slack acceptance', 'non-thread acceptance', 'invalid withdrawal time',
  'conflicting withdrawals', 'released', 'released acceptance', 'attempt watermark', 'fixed', 'ambiguous fixed', 'sent', 'submitted',
  'submission-blocked', 'refused', 'delivered', 'reaction withdrawal', 'marker channel', 'marker timestamp', 'marker edit',
  'marker received time', 'marker withdrawal time', 'missing compaction evidence'])(
  'Test 40 compacted withdrawal rejects %s', async fault => {
    const h = await downgradeReceiptFixture('post')
    let history = jsonLines(h.historyPath), current = jsonLines(h.path)
    const accepted = history.find(r => r.seq === 4 && r.kind === 'accepted'), withdrawal = history.find(r => r.seq === 4 && r.kind === 'hold-withdrawn')
    const marker = current.find(r => r.seq === 4)
    let error = 'Compacted item 4 has conflicting withdrawal evidence'
    if (fault === 'missing withdrawal') { history = history.filter(r => r !== withdrawal); error = 'Compacted item 4 has no unambiguous observed fixed parts' }
    if (fault === 'missing history') { history = history.filter(r => r.seq !== 4); error = 'Compacted item 4 has no unambiguous observed acceptance' }
    if (fault === 'ambiguous acceptance') { history.push({ ...accepted, text: 'different' }); error = 'Compacted item 4 has no unambiguous observed acceptance' }
    if (fault === 'missing hold') delete accepted.hold
    if (fault === 'invalid hold kind') accepted.hold.on = 'other'
    if (fault === 'invalid stamp') accepted.hold.stamp.incarnation = ''
    if (fault === 'invalid hold time') accepted.hold.arrived_at = null
    if (fault === 'invalid post operations') accepted.hold.operations = []
    if (fault === 'non-slack acceptance') accepted.source = 'interject'
    if (fault === 'non-thread acceptance') accepted.via = 'all'
    if (fault === 'invalid withdrawal time') withdrawal.at = null
    if (fault === 'conflicting withdrawals') history.push({ ...withdrawal, at: withdrawal.at + 1 })
    if (fault === 'released') history.push({ ...withdrawal, kind: 'released' })
    if (fault === 'released acceptance') accepted.released_at = withdrawal.at
    if (fault === 'attempt watermark') accepted.attempt_high_watermark = 1
    if (fault === 'fixed' || fault === 'ambiguous fixed') history.push(fixedRecord(4))
    if (fault === 'ambiguous fixed') history.push(fixedRecord(4, ['different']))
    if (fault === 'sent') history.push(sentRecord(4, 1, 'text', { transcript_path: h.transcript }))
    if (fault === 'submitted' || fault === 'submission-blocked' || fault === 'refused') history.push({ v: 1, seq: 4, kind: fault, attempt: 1, at: withdrawal.at })
    if (fault === 'delivered') history.push(deliveredRecord(4, withdrawal.at, { receipt: { path: h.transcript, uuid: 'unobserved' } }))
    if (fault === 'reaction withdrawal') history.push({ ...withdrawal, kind: 'withdrawn', reason: 'server-post' })
    if (fault === 'marker channel') marker.key.chat_id += 'other'
    if (fault === 'marker timestamp') marker.key.ts += 'other'
    if (fault === 'marker edit') delete marker.key.edited_ts
    if (fault === 'marker received time') marker.received_at++
    if (fault === 'marker withdrawal time') marker.delivered_at++
    if (fault.startsWith('marker ')) error = 'Compacted key 4 disagrees with observed hold withdrawal'
    if (fault === 'missing compaction evidence') {
      current = current.filter(r => r.seq !== 4 && r.compact !== 'allocation')
      // Keep the removed reminder's allocation evidence, but not the hold's.
      current.push({ v: 1, kind: 'accepted', seq: 2, compact: 'allocation' })
      error = 'Item 4 has no compaction evidence'
    }
    writeFileSync(h.historyPath, history.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(h.path, current.map(r => JSON.stringify(r)).join('\n') + '\n')
    expect(h.journal).toThrow(error)
    expect(h.usage).toThrow(error)
  },
)

test.each(['missing fixed', 'ambiguous fixed', 'missing delivery', 'incomplete multipart'] as const)('Test 40 ordinary compacted delivery still rejects %s', async fault => {
  const h = await downgradeReceiptFixture('released')
  let history = jsonLines(h.historyPath)
  const fixed = history.find(r => r.seq === 4 && r.kind === 'fixed')
  if (fault === 'missing fixed') history = history.filter(r => r !== fixed)
  if (fault === 'ambiguous fixed') history.push({ ...fixed, parts: ['different'] })
  if (fault === 'missing delivery') history = history.filter(r => r.seq !== 4 || r.kind !== 'delivered')
  if (fault === 'incomplete multipart') fixed.parts.push('no receipt for this part')
  writeFileSync(h.historyPath, history.map(r => JSON.stringify(r)).join('\n') + '\n')
  const error = fault.includes('fixed') ? 'Compacted item 4 has no unambiguous observed fixed parts' : 'Compacted item 4 has no observed durable completion'
  expect(h.journal).toThrow(error)
  expect(h.usage).toThrow(error)
})

test('original Slack and injected inputs retain exact counts and latency samples across reminder delivery and compaction', async () => {
  const h = await fixture()
  expect(h.audit()).toMatchObject({ items: 4, reminders: 1, duplicates: 0 })
  expect(h.audit().timings.map(t => t.seq)).toEqual([1, 3, 4, 5])
  const evidence = deliveryFailureEvidence(h.options, h.entries(), h.adapters)
  expect(evidence).toMatchObject({ accepted: 4, reminders: 1, expected: 4, open: 0 })
  await h.queue.compact()
  expect(h.audit()).toMatchObject({ items: 4, reminders: 1, duplicates: 0 })
})

test('functional watchdog counts original exact receipt parts across compaction, never reminders or duplicate records', async () => {
  const h = await fixture()
  const progress = () => receiptProgress(h.options, h.entries(), h.adapters)
  expect(progress()).toBe(4)
  const rows = jsonLines(h.journal)
  rows.push(...rows.filter(r => r.kind === 'delivered' || r.kind === 'sent'))
  writeFileSync(h.journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  expect(progress()).toBe(4)
  await h.queue.compact()
  expect(progress()).toBe(4)
})

test.each(['no-durable', 'no-take-in', 'wrong-text', 'wrong-reference', 'foreign-session', 'before-acceptance'])('functional watchdog refuses unconfirmed progress: %s', async mode => {
  const h = await fixture()
  let rows = jsonLines(h.journal), entries = h.entries()
  const delivered = rows.find(r => r.kind === 'delivered' && r.seq === 1)
  const index = entries.findIndex(e => e.uuid === delivered.receipt.uuid)
  if (mode === 'no-durable') rows = rows.filter(r => !(r.kind === 'delivered' && r.seq === 1))
  if (mode === 'no-take-in') entries[index] = { ...entries[index]!, kind: 'other' }
  if (mode === 'wrong-text') entries[index] = { ...entries[index]!, text: 'unrelated message' }
  if (mode === 'wrong-reference') delivered.receipt.uuid = 'absent'
  if (mode === 'foreign-session') {
    delivered.receipt.path = join(h.options.stateDir, 'other-session.jsonl')
    entries[index] = { ...entries[index]!, path: delivered.receipt.path }
  }
  if (mode === 'before-acceptance') entries[index] = { ...entries[index]!, at: 0 }
  writeFileSync(h.journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  expect(receiptProgress(h.options, entries, h.adapters)).toBe(3)
})

test('multipart workload advances progress only when each exact part has its own durable receipt', async () => {
  const h = await fixture(), rows = jsonLines(h.journal), entries = h.entries()
  const fixed = rows.find(r => r.kind === 'fixed' && r.seq === 1)
  fixed.parts.push('<channel seq="1" part="2">second part</channel>')
  const first = entries.find(e => e.uuid === 'take-1')!
  entries.push({ ...first, text: fixed.parts[1], uuid: 'take-part-2', offset: first.offset + 1 })
  const save = () => writeFileSync(h.journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  save()
  expect(receiptProgress(h.options, entries, h.adapters)).toBe(4)
  rows.push({ ...rows.find(r => r.kind === 'delivered' && r.seq === 1), part: 2, receipt: { path: h.transcript, uuid: 'take-part-2' } })
  save()
  expect(receiptProgress(h.options, entries, h.adapters)).toBe(5)
})

test('workload ordinals retain original input identities across interleaved reminders and recovery', async () => {
  const h = await fixture()
  const assertSelection = () => {
    const journal = receiptJournal(h.options.stateDir, 'alpha')
    const inputs = workloadItems(journal)
    expect(inputs.map(r => [r.seq, r.source])).toEqual([[1, 'slack'], [3, 'slack'], [4, 'interject'], [5, 'cron']])
    expect(inputs.map((_, i) => workloadItem(journal, i + 1).seq)).toEqual([1, 3, 4, 5])
    expect(() => workloadItem(journal, 5)).toThrow('Workload item 5 has not been accepted')
    // Selecting a workload must leave reminder evidence in the full journal.
    expect(journal.some(r => r.kind === 'accepted' && r.reminder_for === 1)).toBe(true)
  }
  assertSelection()
  await h.queue.compact()
  expect(jsonLines(h.journal).some(r => r.kind === 'accepted' && r.compact)).toBe(true)
  await h.queue.stop()
  await h.queue.start()
  assertSelection()
})

test.each(['unchanged', 'no reminder', 'channel', 'timestamp', 'order', 'wrapper', 'multipart', 'missing fixed'] as const)(
  'corpus-wrapper preserves original ordinals and exact evidence: %s', async change => {
    const state = mkdtempSync(join(tmpdir(), 'corpus-wrapper-'))
    cleanups.push(async () => { rmSync(state, { recursive: true, force: true }) })
    // AC20 trial 2: the reminder for the first Slack input owns seq 2,
    // leaving the second corpus row at seq 3, even across a server restart.
    const corpus = [
      { name: 'ex3_peer_bot_spoof', msg: { chat_id: 'C0TESTCHAN1', ts: '1792000000.000300' }, typed: '<channel>first input</channel>' },
      { name: 'hz_attr_quotes', msg: { chat_id: 'C0TESTCHAN1', ts: '1792000000.001900' }, typed: '<channel>second input</channel>' },
    ]
    const originals = corpus.map((row, i) => acceptedRecord(i === 0 ? 1 : change === 'no reminder' ? 2 : 3,
      slackInput({ channel: row.msg.chat_id, ts: row.msg.ts, key: { ...row.msg }, text: `input ${i + 1}` }), 1000 + i))
    const fixed = originals.map((item, i) => fixedRecord(item.seq, [corpus[i]!.typed]))
    const reminder = acceptedRecord(2, injectedInput({ sender: 'reply-reminder', reminder_for: 1 }), 1001)
    if (change === 'channel') originals[1]!.channel = 'C0OTHERCHAN'
    if (change === 'timestamp') originals[1]!.ts = '1792000000.001901'
    if (change === 'order') {
      // All channel/ts pairs still exist, but at the wrong workload ordinals.
      const first = originals[0]!.seq
      originals[0]!.seq = originals[1]!.seq
      originals[1]!.seq = first
    }
    if (change === 'wrapper') fixed[1]!.parts = ['<channel>changed input</channel>']
    if (change === 'multipart') fixed[1]!.parts.push('unexpected second part')
    if (change === 'missing fixed') fixed.pop()
    mkdirSync(join(state, 'queue'))
    const journal = [...originals, ...fixed, ...(change === 'no reminder' ? [] : [reminder, fixedRecord(2, ['reply reminder'])])]
    writeFileSync(join(state, 'queue/alpha.jsonl'), journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    const path = join(state, 'corpus.json')
    writeFileSync(path, JSON.stringify(corpus))
    const result = await runFixture('fixtures/real-case-assertions.ts', ['corpus-wrapper', state, 'alpha', '', '', path])
    const identityChanged = ['channel', 'timestamp', 'order'].includes(change)
    const wrapperChanged = ['wrapper', 'multipart', 'missing fixed'].includes(change)
    expect(result).toEqual(identityChanged || wrapperChanged
      ? { code: 1, out: [], err: [identityChanged ? 'real-case-assertions: corpus input identity changed'
        : 'real-case-assertions: production wrapper differs for hz_attr_quotes'] }
      : { code: 0, out: ['recorded: actual intake fixed every corpus wrapper byte for byte'], err: [] })
  })

test.each([2, 3])('AC23 stage ordinal %i ready audit waits beyond complete prior originals and reminder', async ordinal => {
  const h = await fixture(), rows = jsonLines(h.journal)
  const target = workloadItem(rows, ordinal)
  const audit = (expectedCount?: number) => auditReceipts({ ...h.options, expectedCount }, h.entries(), h.adapters)
  const save = (records: any[]) => writeFileSync(h.journal, records.map(row => JSON.stringify(row)).join('\n') + '\n')
  // Both the prior originals and the reminder have complete receipts. The
  // stage's input has not been accepted yet, so only a count-free audit passes.
  save(rows.filter(row => row.seq < target.seq))
  expect(audit()).toMatchObject({ items: ordinal - 1, reminders: 1 })
  expect(() => audit(ordinal)).toThrow('Accepted item count differs')
  save(rows.filter(row => row.seq <= target.seq))
  expect(audit(ordinal)).toMatchObject({ items: ordinal, reminders: 1 })
  expect(workloadItem(receiptJournal(h.options.stateDir, 'alpha'), ordinal).seq).toBe(target.seq)
})

test('AC23 stages pass their original ordinal to delivery before readback', () => {
  const source = readFileSync(join(import.meta.dir, 'real-agent/ai-scenario.sh'), 'utf8')
  const begin = source.indexOf('        for stage in compact resume; do')
  const end = source.indexOf('\n    elif [[ "${AI_CRITERION}" == 91 ]]; then', begin)
  expect(begin).toBeGreaterThan(0); expect(end).toBeGreaterThan(begin)
  const home = mkdtempSync(join(tmpdir(), 'ac23-stage-wait-'))
  cleanups.push(async () => rmSync(home, { recursive: true, force: true }))
  const script = `set -eu
REAL_KEY=alpha
REAL_LABEL=alpha
REAL_USER=U0USER
EXPECTED=${JSON.stringify(home)}
SCENARIO_SLACK_RECORD=unused
real_dm() { :; }
real_wait_delivery() { printf 'delivery:%s\\n' "\${2:-none}"; }
real_wait_idle() { :; }
real_ad() { :; }
real_instance() { printf instance; }
stop_server() { :; }
start_server() { :; }
real_wait_launch() { :; }
jq() { :; }
case_assert() { :; }
wait_until() { shift 2; "$@"; }
ai_readback() { printf 'readback:%s\\n' "$2"; }
${source.slice(begin, end)}
`
  const result = Bun.spawnSync(['bash', '-c', script], {
    env: hostSafeChildEnv(home, { tools: ['bash'] }), stdout: 'pipe', stderr: 'pipe', timeout: 3000,
  })
  const stdout = result.stdout.toString(), stderr = result.stderr.toString()
  assertNoLeak([stdout, stderr])
  expect(result.exitCode).toBe(0); expect(stderr).toBe('')
  expect(stdout).toBe('delivery:none\ndelivery:2\nreadback:2\ndelivery:none\ndelivery:3\nreadback:3\n')
})

test.each([0, -1, 1.5, NaN, Infinity])('workload selection rejects invalid ordinal %s', ordinal => {
  expect(() => workloadItem([], ordinal)).toThrow('Invalid workload ordinal')
})

test.each([
  ['missing original input', 'Accepted item count differs'],
  ['missing reminder receipt', 'still open'],
  ['missing reminder take-in', 'no exact transcript receipt'],
  ['missing reminder send', 'has no shim send'],
  ['recursive reminder', 'Invalid reply reminder provenance'],
  ['cron reminder', 'Invalid reply reminder provenance'],
  ['duplicate reminder', 'Invalid reply reminder provenance'],
  ['premature reminder', 'Invalid reply reminder provenance'],
  ['reminder sent before workload delivery log', 'Successor send preceded prior receipt/delivery log'],
  ['workload sent before reminder delivery log', 'Successor send preceded prior receipt/delivery log'],
  ['reminder retyped', 'Text fidelity case retyped'],
] as const)('receipt accounting rejects %s despite excluding reminders from the expected input count', async (mode, reason) => {
  const h = await fixture()
  expect(h.audit().items).toBe(4)
  let rows = jsonLines(h.journal)
  if (mode === 'missing original input') rows = rows.filter(r => r.seq !== 5)
  if (mode === 'missing reminder receipt') rows = rows.filter(r => !(r.seq === 2 && r.kind === 'delivered'))
  if (mode === 'recursive reminder' || mode === 'cron reminder' || mode === 'premature reminder') {
    rows = rows.map(r => r.seq === 2 && r.kind === 'accepted'
      ? { ...r, ...(mode === 'premature reminder' ? { received_at: 1000 } : { reminder_for: mode === 'recursive reminder' ? 2 : 5 }) } : r)
  }
  if (mode === 'duplicate reminder') rows.push({ ...rows.find(r => r.seq === 2 && r.kind === 'accepted'), seq: 6 })
  writeFileSync(h.journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  if (mode === 'missing reminder take-in') writeFileSync(h.transcript, jsonLines(h.transcript).filter(r => r.uuid !== 'take-2').map(r => JSON.stringify(r)).join('\n') + '\n')
  if (mode === 'missing reminder send') writeFileSync(h.shimLog, readFileSync(h.shimLog, 'utf8').split('\n').filter((_, i) => i !== 1).join('\n'))
  if (mode === 'reminder sent before workload delivery log' || mode === 'workload sent before reminder delivery log') {
    const previousSeq = mode === 'reminder sent before workload delivery log' ? 1 : 2
    const previous = rows.find(r => r.kind === 'accepted' && r.seq === previousSeq)
    const sent = rows.find(r => r.kind === 'sent' && r.seq === previousSeq + 1)
    const logPath = join(h.options.stateDir, 'server.log')
    const lines = readFileSync(logPath, 'utf8').split('\n').map(line =>
      line.includes('message-delivered:') && line.includes(`ts=${JSON.stringify(previous.ts)}`)
        ? line.replace(/^\[[^\]]+\]/, `[${new Date(sent.at + 1).toISOString()}]`) : line)
    writeFileSync(logPath, lines.join('\n'))
  }
  if (mode === 'reminder retyped') {
    const calls = readFileSync(h.shimLog, 'utf8').trimEnd().split('\n')
    calls.splice(2, 0, calls[1]!)
    writeFileSync(h.shimLog, calls.join('\n') + '\n')
  }
  expect(() => auditReceipts({ ...h.options, noRetype: mode === 'reminder retyped' }, h.entries(), h.adapters)).toThrow(reason)
})

/** test33 legs whose full receipt wait is followed by a case audit that
 * re-reads newer evidence (b.p9r). A production reminder can be accepted
 * between the two reads. */
const test33Legs = {
  'reset-spacing': { count: 4, reminders: 2, reminderFor: 5 },
  'key-proof': { count: 2, reminders: 0, reminderFor: 1 },
  'unknown-proof': { count: 2, reminders: 0, reminderFor: 1 },
} as const satisfies Record<Test33Leg, object>
const legNames = Object.keys(test33Legs) as Test33Leg[]

const legPlans = { 'reset-spacing': 'reset', 'key-proof': 'retype', 'unknown-proof': 'unknown-typed' } as const satisfies Record<Test33Leg, Plan>
/** `plan` is the key-fault plan of the leg's own (last) original input. */
async function test33Evidence(leg: Test33Leg, plan: Plan = legPlans[leg]) {
  const h = await fixture(false, true)
  const observe = (state: 'working' | 'waiting') => h.queue.observeReplyReminders('alpha',
    cannedGetResult({ state, session_id: 'session' }, h.persona, h.options.stateDir), REPLY_REMINDER_TEXT, true, () => true)
  const slack = (n: number) => { const ts = `1700000000.00000${n}`; return slackInput({ ts, key: { chat_id: 'C0TEST001', ts } }) }
  await h.send(slack(1))
  if (leg === 'reset-spacing') {
    // As in the archived run: ordinals 1-4 are sequences 1, 2, 5 and 6, and
    // sequence 5's candidate saw AD working before the reset item completed.
    await h.send(slack(2))
    await observe('working')
    for (const reminder of await observe('waiting')) await h.complete(reminder)
    await h.send(slack(3))
    await observe('working')
    await h.send(slack(4), plan)
  } else {
    await observe('working')
    await h.send(slack(2), plan)
  }
  h.options.expectedCount = test33Legs[leg].count
  return { h, observe, slack, pending: [] as QueueItem[] }
}
type Test33Evidence = Awaited<ReturnType<typeof test33Evidence>>

/** `inject` runs once the slice's first full receipt audit has succeeded;
 * `settle` runs at the slice's first poll, else after it. The following leg's
 * full audit then reads the same settled evidence. */
async function raceTest33(leg: Test33Leg, e: Test33Evidence, race: {
  inject?(): Promise<void>; settle?(): Promise<void>
} = {}) {
  let injected = 0, settled = false
  const settle = async () => {
    if (settled || !injected) return
    settled = true
    await race.settle?.()
  }
  const result = await runTest33Slice(leg, e.h.options.stateDir, {
    afterReady: async () => { injected++; await race.inject?.() },
    poll: settle,
  })
  await settle()
  let final: { ok: true; audit: ReturnType<typeof auditReceipts> } | { ok: false; error: string }
  try { final = { ok: true, audit: e.h.audit() } } catch (error) { final = { ok: false, error: (error as Error).message } }
  return { result, injected, final }
}
const reminderRace = (e: Test33Evidence) => ({
  inject: async () => { e.pending.push(...await e.observe('waiting')) },
  settle: async () => { for (const item of e.pending) await e.h.complete(item) },
})

test.each(legNames)('test33 %s passes its receipt wait and case audit at once when no later work arrives', async leg => {
  const e = await test33Evidence(leg)
  const { result, injected, final } = await raceTest33(leg, e)
  expect(injected).toBe(1)
  expect(result).toMatchObject({ code: 0, signal: null, stderr: '', errors: [] })
  expect(final).toMatchObject({ ok: true, audit: { items: test33Legs[leg].count, reminders: test33Legs[leg].reminders } })
})

/** How each leg's corrected wait treats its case assertion's exit status. The
 * case runs its complete receipt audit first: while that fails it exits pending
 * (75) and the wait re-polls; only once it passes does the case's own proof
 * run, and that proof failing is its verdict (1), with no further poll. */
test.each(legNames)('test33 %s completes when a legitimate reply reminder is accepted after its successful receipt wait', async leg => {
  const e = await test33Evidence(leg)
  const { result, injected, final } = await raceTest33(leg, e, reminderRace(e))
  // The production observer accepted one open reminder for an earlier,
  // fully delivered Slack input after the wait's complete audit succeeded.
  expect(injected).toBe(1)
  expect(e.pending.map(item => [item.accepted.source, item.accepted.sender, item.accepted.reminder_for]))
    .toEqual([['interject', 'reply-reminder', test33Legs[leg].reminderFor]])
  // Only the case receipt audit is pending, so the whole wait re-polls once.
  expect(result).toMatchObject({ code: 0, signal: null, stderr: '', polls: 1, ready: 2,
    calls: ['ready:0', `${leg}:75`, 'progress:0', 'ready:0', `${leg}:0`],
    errors: [pendingError(e)] })
  // Every reminder still needs full receipt/FIFO proof; none is filtered out.
  expect(final).toMatchObject({ ok: true, audit: { items: test33Legs[leg].count, reminders: test33Legs[leg].reminders + 1 } })
})

const pendingError = (e: Test33Evidence, log: 'received' | 'delivered' = 'delivered') =>
  `real-case-assertions: receipts pending: Item ${e.pending[0]!.accepted.seq} has no valid message-${log} timestamp`
/** After the pending case audit, the ready audit sees the open (or defective)
 * item too. Synthetic bounds: 3 s without original-receipt progress, 5 s overall. */
function expectNoProgressWatchdog(leg: Test33Leg, e: Test33Evidence, result: Test33Result,
  { receipts = test33Legs[leg].count as number, polls = 3 } = {}) {
  const open = Array.from({ length: polls }, () => ['ready:1', 'progress:0']).flat()
  expect(result.calls.slice(0, -2)).toEqual(['ready:0', `${leg}:75`, 'progress:0', ...open])
  expect(result.calls.slice(-2)).toEqual(['diagnostic:0', `${join(e.h.options.stateDir, 'real-delivery-status.json')}:0`])
  expect(result).toMatchObject({ code: 1, signal: null, polls })
  expect(result.stderr).toBe(`real persona alpha has open/unconfirmed deliveries (no-progress watchdog; receipts=${receipts}; idle bound=3s; overall bound=5s)\n`)
}

/** Corrected waits must still reject defective evidence, and an item that never
 * completes must end under the existing synthetic watchdog rather than hang.
 * Each control is the regression race plus one defect: the defect keeps the
 * slice's ready audit failing to its watchdog, and the full audit names it. */
test.each([
  ['invalid reminder provenance', 'Invalid reply reminder provenance', (e: Test33Evidence) => ({ ...reminderRace(e),
    settle: async () => {
      await reminderRace(e).settle()
      // The completed reminder claims an input that already had its reminder.
      rewriteRows(e.h.journal, r => r.kind === 'accepted' && r.seq === e.pending[0]!.accepted.seq ? { ...r, reminder_for: 1 } : r)
    } })],
  ['missing reminder receipt', 'Item 7 part 1 has no exact transcript receipt', (e: Test33Evidence) => ({ ...reminderRace(e),
    settle: async () => {
      await reminderRace(e).settle()
      rewriteRows(e.h.transcript, r => r.uuid === 'take-7' ? undefined : r)
    } })],
  ['mismatched reminder receipt', 'Durable receipt does not identify matching take-in', (e: Test33Evidence) => ({ ...reminderRace(e),
    settle: async () => {
      await reminderRace(e).settle()
      rewriteRows(e.h.journal, r => r.kind === 'delivered' && r.seq === 7 ? { ...r, receipt: { ...r.receipt, uuid: 'take-5' } } : r)
    } })],
  ['reminder send overlapping the reset item', 'Successor send preceded prior receipt/delivery log', (e: Test33Evidence) => ({ ...reminderRace(e),
    settle: async () => {
      await reminderRace(e).settle()
      // Log the reset item's completion only after the reminder was typed.
      const log = join(e.h.options.stateDir, 'server.log'), reminderSent = jsonLines(e.h.journal).find(r => r.kind === 'sent' && r.seq === 7).at
      writeFileSync(log, readFileSync(log, 'utf8').split('\n').map(line => line.includes('message-delivered:') && line.includes('ts="1700000000.000004"')
        ? line.replace(/^\[[^\]]+\]/, `[${new Date(reminderSent + 1).toISOString()}]`) : line).join('\n'))
    } })],
  ['reminder that never completes', 'Item 7 has no valid message-delivered timestamp', (e: Test33Evidence) => ({ inject: reminderRace(e).inject })],
  ['extra original input', 'Accepted item count differs', (e: Test33Evidence) => ({
    inject: async () => {
      const r = await e.h.queue.accept('alpha', e.slack(5))
      if (r.status !== 'accepted' || !r.item) throw new Error('extra input was not accepted')
      e.pending.push(r.item)
    },
    settle: reminderRace(e).settle })],
] as const)('test33 reset-spacing race still rejects %s', async (name, reason, race) => {
  const e = await test33Evidence('reset-spacing')
  const { result, injected, final } = await raceTest33('reset-spacing', e, race(e))
  expect(injected).toBe(1)
  expect(result.signal).toBeNull()
  // The slice's own verdict: pending once, then its ready audit keeps
  // failing until the watchdog. The extra Slack input is pending on its
  // received log, and its own receipt is progress, so the idle bound
  // restarts once.
  const extra = name === 'extra original input'
  expectNoProgressWatchdog('reset-spacing', e, result, extra ? { receipts: 5, polls: 4 } : {})
  expect(result.errors).toEqual([pendingError(e, extra ? 'received' : 'delivered')])
  // Which defect it was.
  expect(final).toMatchObject({ ok: false, error: expect.stringContaining(reason) })
})

const caseProofFailures = {
  'reset-spacing': ['reset missing retype', 'reset requires the durable Enter/text/Enter/text recovery sequence'],
  'key-proof': ['plain', 'missed text was not retyped'],
  'unknown-proof': ['plain', 'unknown fault was not applied'],
} as const satisfies Record<Test33Leg, readonly [Plan, string]>
test.each(legNames)('test33 %s fails at its first audit-passing case assertion on its own case-proof failure once pending receipts complete', async leg => {
  const [plan, reason] = caseProofFailures[leg]
  const e = await test33Evidence(leg, plan)
  const { result, injected, final } = await raceTest33(leg, e, reminderRace(e))
  expect(injected).toBe(1)
  // Pending first, then the own proof on the settled evidence; no watchdog.
  expect(result).toMatchObject({ code: 1, signal: null, polls: 1, ready: 2, stderr: '',
    calls: ['ready:0', `${leg}:75`, 'progress:0', 'ready:0', `${leg}:1`],
    errors: [pendingError(e), `real-case-assertions: ${reason}`] })
  // The receipts are complete, so the failure is the case's own proof alone.
  expect(final).toMatchObject({ ok: true, audit: { items: test33Legs[leg].count, reminders: test33Legs[leg].reminders + 1 } })
})

test.each(legNames)('test33 %s with a bad case proof and a never-completing reminder fails at the existing no-progress watchdog, never passing', async leg => {
  const e = await test33Evidence(leg, caseProofFailures[leg][0])
  const { result, injected } = await raceTest33(leg, e, { inject: reminderRace(e).inject })
  expect(injected).toBe(1)
  expectNoProgressWatchdog(leg, e, result)
  // The own proof never ran on incomplete evidence, so neither verdict masks the other.
  expect(result.errors).toEqual([pendingError(e)])
})

// The slices above drive one leg each; this keeps every receipt proof, the
// unsliced key-proof 1, 3 and 7 legs included, inside its delivery wait.
test('test33 runs every receipt case proof only as its delivery wait\'s -- assertion, never as a bare follow-up', () => {
  const lines = readFileSync(join(import.meta.dir, 'integration/test-33-fmk-real-keys.sh'), 'utf8').split('\n')
  const proofs = lines.filter(line => /\bcase_assert (?:key-proof|reset-spacing|unknown-proof)\b/.test(line))
  expect(proofs.filter(line => !/^\s*(?:\w+=\S+ )*real_wait_delivery [^#]* -- case_assert (?:key-proof|reset-spacing|unknown-proof)\b/.test(line))).toEqual([])
  expect(proofs.map(line => line.match(/case_assert (\S+ \S+)/)![1])).toEqual([
    'key-proof 1', 'key-proof 2', 'key-proof 3', 'reset-spacing 4', 'unknown-proof "${outcome}"', 'key-proof 7'])
})

/** Other real tails whose last delivery wait is followed by a receipt audit
 * reading newer evidence (b.p9r). `audit` is the site's last receipt-consistent
 * audit before that tail: test39's and test104's delivery wait, and AC106's
 * ai_readback, which audits every receipt again after the wait. `pending` is
 * the slice's calls once a reminder is accepted after that audit, up to the
 * tail's first poll; `done` its calls after a later passing ready audit. */
const sites = {
  // The loop's two waits, then the tail's.
  test39: { count: 2, plans: ['plain', 'plain'], audit: 'ready', dms: [['alpha', 'fidelity one'], ['alpha', 'fidelity two']],
    pending: ['ready:0', 'ready:0', 'ready:1', 'progress:0'], done: [] },
  // The case receipt audit is the reminder's first reader, then the fault check.
  test104: { count: 3, plans: ['unknown-untyped', 'plain', 'plain'], audit: 'ready',
    dms: [1, 2, 3].map(n => ['alpha', `queued AD contract delivery ${n}`]),
    pending: ['fault:0', 'ready:0', 'receipts:75', 'progress:0'], done: ['receipts:0', 'fault:0'] },
  // The first DM and its duplicate copy precede the slice.
  ai106: { count: 2, plans: ['plain', 'plain'], audit: 'readback', dms: [['alpha', expect.stringContaining('How many DMs')]],
    pending: ['ready:0', 'readback:0', 'posts:0', 'ready:1', 'progress:0'], done: ['at-least-one-duplicate:0'] },
} as const satisfies Record<Site, { count: number; plans: readonly Plan[]; audit: string; dms: readonly unknown[]
  pending: readonly string[]; done: readonly string[] }>
const readyPasses = (calls: readonly string[]) => calls.filter(call => call === 'ready:0').length
const siteNames = Object.keys(sites) as Site[]
// Exercise all three AD projections through the actual watchdog CLI.
const watchdogStatus = { test39: {}, test104: { family_state: 'waiting' }, ai106: { transcript_status: 'present' } }

/** Each `real_dm` in the slice accepts and delivers the site's next original
 * input. AD saw working after the first, so a later waiting observation accepts
 * a reply reminder for sequence 1. */
async function siteEvidence(site: Site, { duplicate = true } = {}) {
  const h = await fixture(false, true)
  const observe = (state: 'working' | 'waiting') => h.queue.observeReplyReminders('alpha',
    cannedGetResult({ state, session_id: 'session' }, h.persona, h.options.stateDir), REPLY_REMINDER_TEXT, true, () => true)
  const slack = (n: number) => { const ts = `1700000000.00000${n}`; return slackInput({ ts, key: { chat_id: 'C0TEST001', ts } }) }
  const e = { h, observe, slack, sent: 0, dms: [] as string[][], items: [] as QueueItem[], pending: [] as QueueItem[],
    async deliver() {
      const item = await h.send(slack(e.sent + 1), sites[site].plans[e.sent])
      e.items.push(item)
      if (++e.sent === 1) await observe('working')
      return item
    } }
  if (site === 'ai106') {
    const first = await e.deliver()
    if (duplicate) h.duplicate(first)
    // The receipt race runs the real posts gate with matching synthetic API
    // evidence; absent/wrong posts are covered by real-ai-reply-posts.test.ts.
    writeFileSync(join(h.options.stateDir, 'ai-posts.jsonl'), JSON.stringify({ event: 'api', method: 'chat.postMessage',
      channel: 'D0ALPHA', text: JSON.stringify({ case: 'AC106', messages: 1 }) }) + '\n')
  }
  h.options.expectedCount = sites[site].count
  return e
}
type SiteEvidence = Awaited<ReturnType<typeof siteEvidence>>

/** `inject` runs once, at the site's first passing `audit` after every input
 * was delivered, or with `later` at the next passing call after it other than
 * `progress` (a gate the tail itself adds). With `later`, use the next ready
 * audit so an intervening non-receipt posts gate cannot move the race.
 * `settle` at the slice's next poll,
 * else after it. */
async function raceSite(site: Site, e: SiteEvidence, race: { inject?(): Promise<void>; settle?(): Promise<void> } = {}, later = false) {
  let injected = 0, settled = false, reached = false
  const settle = async () => {
    if (settled || !injected) return
    settled = true
    await race.settle?.()
  }
  const result = await runRealSlice(SITE_SLICES[site], e.h.options.stateDir, {
    adStatus: watchdogStatus[site],
    dm: async words => { e.dms.push(words); await e.deliver() },
    afterAudit: async (command, code) => {
      if (injected || code !== 0 || e.sent < sites[site].count) return
      if (!reached) {
        reached = command === sites[site].audit
        if (!reached || later) return
      } else if (command === 'progress' || (later && command !== 'ready')) return
      injected++
      await race.inject?.()
    },
    poll: settle,
  })
  await settle()
  expect(e.dms as unknown[]).toEqual([...sites[site].dms])
  const audit = (noRetype = false) => {
    try { return { ok: true, audit: auditReceipts({ ...e.h.options, noRetype }, e.h.entries(), e.h.adapters) } as const }
    catch (error) { return { ok: false, error: (error as Error).message } as const }
  }
  return { result, injected, final: audit(), noRetype: audit(true) }
}
const siteReminder = (e: SiteEvidence, plan: Plan = 'plain') => ({
  inject: async () => { e.pending.push(...await e.observe('waiting')) },
  settle: async () => { for (const item of e.pending) await e.h.complete(item, plan) },
})
const reminderSeq = (e: SiteEvidence) => e.pending[0]!.accepted.seq
const casePending = (e: SiteEvidence) => ({ code: 75, out: [],
  err: [`real-case-assertions: receipts pending: Item ${reminderSeq(e)} has no valid message-delivered timestamp`] })

test.each(siteNames)('%s tail completes when a legitimate reply reminder is accepted after its last passing receipt audit', async site => {
  const e = await siteEvidence(site)
  const { result, injected, final, noRetype } = await raceSite(site, e, siteReminder(e))
  // The production observer accepted one open reminder for the first, fully
  // delivered Slack input after the site's last passing receipt audit.
  expect(injected).toBe(1)
  expect(e.pending.map(item => [item.accepted.seq, item.accepted.source, item.accepted.sender, item.accepted.reminder_for]))
    .toEqual([[sites[site].count + 1, 'interject', 'reply-reminder', 1]])
  // The tail's wait re-polls once, and passes once the reminder completes.
  const calls = [...sites[site].pending, 'ready:0', ...sites[site].done]
  expect(result).toMatchObject({ code: 0, signal: null, stderr: '', polls: 1, ready: readyPasses(calls), calls,
    errors: site === 'test104' ? casePending(e).err : [] })
  // Every item, the reminder included, still has full receipt/FIFO proof.
  const proof = { items: sites[site].count, reminders: 1 }
  expect(final).toMatchObject({ ok: true, audit: site === 'ai106' ? { ...proof, duplicates: 1 } : proof })
  // test39's tail is a fidelity proof: the reminder too was typed once.
  if (site === 'test39') expect(noRetype).toMatchObject({ ok: true, audit: proof })
})

// Only AC106's tail has a passing check after its last receipt audit that a
// later reminder can precede: its own delivery wait, before the duplicate
// proof. test39's wait ends its tail, and test104's fault check after its wait
// reads no receipts.
test('ai106 tail also awaits a reply reminder accepted after its own passing delivery wait, before its duplicate proof', async () => {
  const e = await siteEvidence('ai106')
  const { result, injected, final } = await raceSite('ai106', e, siteReminder(e), true)
  expect(injected).toBe(1)
  // The duplicate case's receipt audit is pending, so the wait re-polls once.
  const calls = ['ready:0', 'readback:0', 'posts:0', 'ready:0', 'at-least-one-duplicate:75', 'progress:0', 'ready:0', 'at-least-one-duplicate:0']
  expect(result).toMatchObject({ code: 0, signal: null, stderr: '', polls: 1, ready: readyPasses(calls), calls, errors: casePending(e).err })
  expect(final).toMatchObject({ ok: true, audit: { items: 2, reminders: 1, duplicates: 1 } })
})

/** Corrected tails must still reject: each is the regression race plus one
 * defect, and the full audit names which. The slice's own verdict: the tail's
 * ready audit keeps failing on the defect until the existing no-progress
 * watchdog ends it with the original receipts it saw. Synthetic bounds: 3 s
 * without original-receipt progress, 5 s overall. */
function expectSiteWatchdog(site: Site, e: SiteEvidence, outcome: Awaited<ReturnType<typeof raceSite>>,
  { receipts = sites[site].count as number, polls = 3, errors = site === 'test104' ? casePending(e).err : [] as string[] } = {}) {
  const { result } = outcome
  expect(outcome.injected).toBe(1)
  const calls = [...sites[site].pending, ...Array.from({ length: polls }, () => ['ready:1', 'progress:0']).flat(),
    'diagnostic:0', `${join(e.h.options.stateDir, 'real-delivery-status.json')}:0`]
  expect(result).toMatchObject({ code: 1, signal: null, polls, ready: readyPasses(calls), calls, errors })
  expect(result.outputs.at(-1)).toBe(`recorded: AD state ${JSON.stringify({ state: 'waiting', ...watchdogStatus[site] })}`)
  expect(result.stderr).toBe(`real persona alpha has open/unconfirmed deliveries (no-progress watchdog; receipts=${receipts}; idle bound=3s; overall bound=5s)\n`)
}

test.each(siteNames)('%s tail ends a reminder that never completes at its existing watchdog, never passing', async site => {
  const e = await siteEvidence(site)
  const outcome = await raceSite(site, e, { inject: siteReminder(e).inject })
  expectSiteWatchdog(site, e, outcome)
  expect(outcome.final).toEqual({ ok: false, error: `Item ${reminderSeq(e)} has no valid message-delivered timestamp` })
})

test.each(siteNames.flatMap(site => [
  [site, 'invalid reminder provenance', 'Invalid reply reminder provenance', (e: SiteEvidence) => ({ ...siteReminder(e),
    settle: async () => {
      await siteReminder(e).settle()
      // The completed reminder links to itself, not to an earlier Slack input.
      rewriteRows(e.h.journal, r => r.kind === 'accepted' && r.seq === reminderSeq(e) ? { ...r, reminder_for: reminderSeq(e) } : r)
    } })],
  [site, 'missing reminder receipt', 'part 1 has no exact transcript receipt', (e: SiteEvidence) => ({ ...siteReminder(e),
    settle: async () => {
      await siteReminder(e).settle()
      rewriteRows(e.h.transcript, r => r.uuid === `take-${reminderSeq(e)}` ? undefined : r)
    } })],
] as const))('%s tail still rejects %s', async (site, _name, reason, race) => {
  const e = await siteEvidence(site)
  const outcome = await raceSite(site, e, race(e))
  expectSiteWatchdog(site, e, outcome)
  expect(outcome.final).toMatchObject({ ok: false, error: expect.stringContaining(reason) })
})

test('test39 tail still rejects a reply reminder typed twice, as text fidelity requires', async () => {
  const e = await siteEvidence('test39')
  const outcome = await raceSite('test39', e, siteReminder(e, 'retype'))
  expectSiteWatchdog('test39', e, outcome)
  // Every receipt is otherwise exact; only the no-retype proof fails.
  expect(outcome.final).toMatchObject({ ok: true, audit: { items: 2, reminders: 1 } })
  expect(outcome.noRetype).toEqual({ ok: false, error: 'Text fidelity case retyped' })
})

test('test104 tail still rejects a wrong original count: an extra input accepted after its wait', async () => {
  const e = await siteEvidence('test104')
  const outcome = await raceSite('test104', e, {
    inject: async () => {
      const r = await e.h.queue.accept('alpha', e.slack(4))
      if (r.status !== 'accepted' || !r.item) throw new Error('extra input was not accepted')
      e.pending.push(r.item)
    },
    settle: siteReminder(e).settle,
  })
  // The extra input's own receipt is progress, so the idle bound restarts once.
  expectSiteWatchdog('test104', e, outcome, { receipts: 4, polls: 4,
    errors: ['real-case-assertions: receipts pending: Accepted item count differs'] })
  expect(outcome.final).toEqual({ ok: false, error: 'Accepted item count differs' })
  e.h.options.expectedCount = 4
  expect(e.h.audit()).toMatchObject({ items: 4, reminders: 0 })
})

test('ai106 tail still rejects a missing duplicate copy with at-least-one-duplicate\'s own verdict once receipts complete', async () => {
  const e = await siteEvidence('ai106', { duplicate: false })
  const outcome = await raceSite('ai106', e, siteReminder(e))
  expect(outcome.injected).toBe(1)
  // Pending once, then the own verdict (1) on the settled evidence ends the
  // wait at once: no further poll, no watchdog.
  const calls = [...sites.ai106.pending, 'ready:0', 'at-least-one-duplicate:1']
  expect(outcome.result).toMatchObject({ code: 1, signal: null, stderr: '', polls: 1, ready: readyPasses(calls), calls,
    errors: ['real-case-assertions: intended duplicate was not observed'] })
  // The receipts are complete, so only the duplicate proof can fail.
  expect(outcome.final).toMatchObject({ ok: true, audit: { items: 2, reminders: 1, duplicates: 0 } })
})

/** One `bun real-case-assertions.ts <command> <scenario args> [args]` call on
 * a site's evidence, outside any slice. */
const caseCli = (e: SiteEvidence, command: string, ...args: string[]) => runFixture('fixtures/real-case-assertions.ts',
  [command, e.h.options.stateDir, 'alpha', e.h.shimLog, join(e.h.options.stateDir, '.claude/projects'), ...args])

test('receipts <count> prints transcript-receipts audit\'s recorded line, and exits pending (75) while that audit fails', async () => {
  const e = await siteEvidence('test39')
  await e.deliver()
  await e.deliver()
  const audit = (count: string) => runFixture('fixtures/transcript-receipts.ts',
    ['audit', e.h.options.stateDir, 'alpha', e.h.shimLog, join(e.h.options.stateDir, '.claude/projects'), count])
  const complete = await caseCli(e, 'receipts', '2')
  expect(complete).toEqual({ code: 0, out: (await audit('2')).out, err: [] })
  expect(JSON.parse(complete.out[0]!.replace(/^recorded: receipts /, ''))).toMatchObject({ items: 2, reminders: 0, transcripts: 1 })
  // Any audit failure is pending, so the delivery wait re-polls it: here a
  // count no accepted inputs match yet,
  expect(await caseCli(e, 'receipts', '3')).toEqual({ code: 75, out: [],
    err: ['real-case-assertions: receipts pending: Accepted item count differs'] })
  // and a reminder accepted since, until it completes.
  await siteReminder(e).inject()
  expect(await caseCli(e, 'receipts', '2')).toEqual(casePending(e))
  await siteReminder(e).settle()
  const settled = await caseCli(e, 'receipts', '2')
  expect(settled).toEqual({ code: 0, out: (await audit('2')).out, err: [] })
  expect(settled.out[0]).toContain('"items":2,"reminders":1,')
})

// A bad count is the caller's error, so its verdict (1) precedes the audit and
// is never re-polled, even while receipts are pending.
test.each([[[]], [['0']]])('receipts with count %j fails (1) before its audit, never pending', async args => {
  const e = await siteEvidence('test39')
  await e.deliver()
  await e.deliver()
  await siteReminder(e).inject()
  expect(await caseCli(e, 'receipts', ...args)).toEqual({ code: 1, out: [],
    err: ['real-case-assertions: receipts needs a positive original count'] })
})

// Only the complete audit's failure is pending; the duplicate verdict (1) runs
// only once that audit passes, so neither masks the other. A missing copy on
// complete receipts is the ai106 tail's own-verdict slice above.
test.each([
  [true, false, { code: 0, out: [], err: [] }],
  [true, true, 'pending'],
  [false, true, 'pending'],
] as const)('at-least-one-duplicate with a copy=%p and a pending reminder=%p', async (duplicate, pending, expected) => {
  const e = await siteEvidence('ai106', { duplicate })
  if (pending) await siteReminder(e).inject()
  expect(await caseCli(e, 'at-least-one-duplicate') as unknown).toEqual(expected === 'pending' ? casePending(e) : expected)
})

/** AC106's first duplicate check, a wait_until before the counting query:
 * the copy reaching the transcript is what it waits for. */
const ac106CopyWait: RealSlice = { script: 'real-agent/ai-scenario.sh',
  after: ['elif [[ "${AI_CRITERION}" == 106 ]]', '--text "${TYPED}" >/dev/null\n'], before: 'real_wait_idle "${REAL_KEY}"',
  requires: ["wait_until 180 'second exact DM copy never reached transcript' case_assert at-least-one-duplicate"], preset: [], tools: [] }

test.each([
  ['pending receipts (75)', true, 'at-least-one-duplicate:75'],
  ['an unobserved copy (1)', false, 'at-least-one-duplicate:1'],
] as const)('AC106\'s copy wait_until still retries %s to success', async (_name, pending, first) => {
  const e = await siteEvidence('ai106', { duplicate: pending })
  if (pending) await siteReminder(e).inject()
  const result = await runRealSlice(ac106CopyWait, e.h.options.stateDir, {
    // At the first poll the reminder completes, or the typed copy arrives.
    poll: async () => { if (pending) await siteReminder(e).settle(); else e.h.duplicate(e.items[0]!) },
  })
  expect(result).toMatchObject({ code: 0, signal: null, stderr: '', polls: 1, calls: [first, 'at-least-one-duplicate:0'] })
})

// The site slices drive each tail once; this keeps the three b.p9r tails in
// their bound forms, so none regresses to a bare one-shot receipt audit.
test('test39, test104 and AC106 audit receipts after their last delivery only inside a re-polled wait', () => {
  const script = (name: string) => readFileSync(join(import.meta.dir, name), 'utf8').split('\n')
  const test39 = script('integration/test-39-fmk-real-fidelity.sh'), test104 = script('real-agent/test-104-fmk-real-idle-compact.sh')
  const ai = script('real-agent/ai-scenario.sh')
  for (const lines of [test39, test104, ai]) expect(lines.filter(line => /\breal_assert_(?:delivery|no_retype)\b/.test(line))).toEqual([])
  // test39: after its input loop, only the re-polled no-retype wait precedes the shape proof.
  expect(test39.slice(test39.indexOf('done') + 1, test39.indexOf('case_assert fidelity-shapes')).filter(line => !line.startsWith('#')))
    .toEqual(['real_wait_delivery "${REAL_KEY}" "${COUNT}" no-retype'])
  expect(test104.filter(line => line.includes('real-case-assertions.ts" receipts'))).toEqual([
    'real_wait_delivery "${REAL_KEY}" 3 -- bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" receipts "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" 3'])
  expect(ai.filter(line => /\bcase_assert at-least-one-duplicate\b/.test(line)).map(line => line.trim())).toEqual([
    "wait_until 180 'second exact DM copy never reached transcript' case_assert at-least-one-duplicate",
    'real_wait_delivery "${REAL_KEY}" 2 -- case_assert at-least-one-duplicate'])
})

function rewriteRows(path: string, map: (row: any) => any) {
  writeFileSync(path, jsonLines(path).map(map).filter(row => row !== undefined).map(row => JSON.stringify(row)).join('\n') + '\n')
}

// b.it1 round 7: produce both intent and completion through the real covered
// adapter. Only AD's structured replies and native transcript rows are fake.
async function replacementReceiptFixture(replacement = true, followers = false, observe = true) {
  const { createCoveredDelivery } = await import('../src/covered-delivery.ts')
  const receipts = await import('./integration/fixtures/transcript-receipts.ts')
  const root = mkdtempSync(join(tmpdir(), 'replacement-receipts-'))
  let now = 1000, session = 'session-old', adapter: ReturnType<typeof createCoveredDelivery>
  const queue = createDeliveryQueue({ stateDir: root, now: () => now })
  await queue.start()
  cleanups.push(async () => { await queue.stop(); rmSync(root, { recursive: true, force: true }) })
  const journal = join(root, 'queue/alpha.jsonl'), shimLog = join(root, 'shim.log'), serverLog = join(root, 'server.log')
  let transcript = join(root, `${replacement ? 'session-new' : session}.jsonl`)
  const takes: any[] = [], lines: string[] = [], calls: { at: number; words: string[]; pid: string; ppid: string }[] = []
  const faults: typeof calls = []
  const adapters = profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches)
  const row = () => cannedGetResult({ instance_id: 'cscb_alpha', session_id: session, busy_send: 'covered', state: 'waiting' })
  const makeAdapter = () => createCoveredDelivery({ queue, now: () => now, log() {} })
  adapter = makeAdapter()
  const observation = (id: string, at: number, key = 'alpha') => '[slack] delivery-launch-observed: ' + JSON.stringify({ key, session_id: id, at })
  if (observe) lines.push(observation(session, now))
  const save = () => {
    writeFileSync(transcript, takes.map(r => JSON.stringify(r)).join('\n') + '\n')
    const shellWord = (s: string) => s.replace(/[^a-zA-Z0-9_./=-]/g, c => '\\' + c)
    writeFileSync(shimLog, calls.map(c => `call\t${c.at / 1000}\t${c.pid}\t${c.ppid}\tbun\t${c.words.map(shellWord).join(' ')}`).join('\n') + '\n')
    writeFileSync(serverLog, lines.join('\n') + '\n')
  }
  async function complete(item: QueueItem, replace: boolean) {
    if (item.accepted.seq > 1) now += COVERED_DELIVERY_RETRY_MS
    const a = item.accepted, text = `<channel seq="${a.seq}">${a.text}</channel>`
    const diagnostic = (kind: string) => `[${new Date(now).toISOString()}] [slack] ${kind}: persona="alpha" (key=alpha) source=${a.source} ${a.source === 'slack' ? 'chat_id' : 'sender'}=${JSON.stringify(a.channel ?? a.sender)} ts=${JSON.stringify(a.ts)} sender_id=${JSON.stringify(a.user ?? a.sender)}`
    if (a.reminder_for === undefined) lines.push(diagnostic('message-received'))
    await queue.append('alpha', { v: 1, kind: 'fixed', seq: a.seq, parts: [text] })
    let pending: any
    const client = {
      async sendKeys(params: any) {
        pending = params
        calls.push({ at: now, words: ['send-keys', '--instance-id', params.instance_id, '--text', params.text,
          '--send-mode', params.send_mode, '--confirmed-delivery=true', '--caller-uuid', params.caller_uuid,
          '--delivery-request-id', params.delivery_request_id], pid: `send-${a.seq}`, ppid: a.seq === 1 ? 'before-crash' : 'after-crash' })
        return { class: 'held', final: false, reason: 'agent_starting', resend_safe: false }
      },
      async getDelivery(params: any) {
        expect(params).toEqual({ caller_uuid: pending.caller_uuid, delivery_request_id: pending.delivery_request_id })
        calls.push({ at: now, words: ['get-delivery', '--caller-uuid', params.caller_uuid,
          '--delivery-request-id', params.delivery_request_id], pid: `lookup-${a.seq}`, ppid: 'after-crash' })
        return { lookup: 'found', result: { class: 'sent_unconfirmed', final: true, reason: 'wait_turn_raced',
          resend_safe: false, session_id: session, launch_token: `launch-${session}`, evidence_kind: null } }
      },
    }
    const step = () => adapter.step({ key: 'alpha', row: row(), item: queue.item('alpha', a.seq)!, part: 1,
      readRow: async () => row(), ready: () => true, client: async () => client as any,
      call: async (_verb, run) => run(client as any), delivered() {} })
    now += 10
    expect(await step()).toBe('waiting')
    if (a.seq === 1) faults.push({ at: now + 1, pid: 'send-1', ppid: 'before-crash',
      words: ['send-keys', 'send_mode=steer_turn', 'delay=10000', '1'] })
    // Lose the adapter's in-memory state, then resolve the same pair by lookup.
    adapter = makeAdapter()
    now += 10_000
    if (replace) {
      session = 'session-new'
      if (observe) lines.push(observation(session, now))
    }
    now += 10
    takes.push({ ...promptEntry(text), version: '2.1.296', uuid: `take-${a.seq}`, sessionId: session,
      timestamp: new Date(now).toISOString(), origin: { kind: 'task-notification', producer: 'session-task' },
      message: { role: 'user', content: wakePrefix + '[agent-director: message 1 of 1]\n' + text + wakeSuffix } })
    now += 10
    expect(await step()).toBe('delivered')
    lines.push(diagnostic('message-delivered'))
    now += 10
    save()
  }
  async function send(ts: string, replace = false) {
    const accepted = await queue.accept('alpha', slackInput({ ts, key: { chat_id: 'C0TEST001', ts }, text: `private-body-${ts}` }))
    if (accepted.status !== 'accepted' || !accepted.item) throw new Error('replacement fixture acceptance failed')
    await complete(accepted.item, replace)
  }
  await send('1700000000.000001', replacement)
  if (followers) {
    await send('1700000000.000002')
    const observed = { ...row(), delivery: cannedDeliveryFacts({ awaiting_turn_start: 0 }) }
    const reminders = await queue.observeReplyReminders('alpha', { ...observed, state: 'working' }, REPLY_REMINDER_TEXT, true, () => true)
    // A waiting observation after working injects the real reminder acceptances.
    const waitingReminders = await queue.observeReplyReminders('alpha', observed, REPLY_REMINDER_TEXT, true, () => true)
    expect([...reminders, ...waitingReminders]).toHaveLength(2)
    for (const reminder of [...reminders, ...waitingReminders]) await complete(reminder, false)
  }
  const options = { stateDir: root, key: 'alpha', shimLog, transcripts: [transcript], expectedCount: followers ? 2 : 1 }
  const entries = () => readTranscripts([transcript], adapters)
  const rows = () => jsonLines(journal)
  return { root, journal, shimLog, serverLog, takes, lines, calls, faults, options, entries, rows, save, adapters,
    setTranscript(sessionId: string) {
      const next = join(root, `${sessionId}.jsonl`)
      if (next !== transcript) fs.renameSync(transcript, next)
      transcript = next; options.transcripts = [transcript]
    },
    audit: (noRetype = false) => auditReceipts({ ...options, noRetype }, entries(), adapters),
    progress: () => receiptProgress(options, entries(), adapters),
    last: () => receipts.lastDeliveredUserTurn('alpha', rows(), receipts.personaTranscripts('alpha', rows(), lines, entries()), adapters),
    evidence: () => deliveryFailureEvidence(options, entries(), adapters) }
}

test('b.it1 replacement P1: producer receipt audits two originals and two real reminders', async () => {
  const h = await replacementReceiptFixture(true, true)
  // Exercise ownership from later independent intents; P2 separately needs
  // the new launch observation because it has no successor submission.
  h.lines.splice(h.lines.findIndex(l => l.includes('"session_id":"session-new"')), 1)
  h.save()
  expect(h.rows().filter(r => r.kind === 'submitted').map(r => r.session_id)).toEqual(['session-old', 'session-new', 'session-new', 'session-new'])
  expect(h.rows().filter(r => r.kind === 'delivered').map(r => r.ad.session_id)).toEqual(Array(4).fill('session-new'))
  expect(h.audit(true)).toMatchObject({ items: 2, reminders: 2, duplicates: 0 })
  expect(h.progress()).toBe(2)
  expect(h.last()?.value.uuid).toBe('take-4')
})

test('b.it1 replacement P2: single producer receipt owns its observed new session without a later intent', async () => {
  const h = await replacementReceiptFixture()
  expect(h.rows().filter(r => r.kind === 'submitted').map(r => r.session_id)).toEqual(['session-old'])
  expect(h.audit(true)).toMatchObject({ items: 1, reminders: 0, duplicates: 0 })
  expect(h.progress()).toBe(1)
  expect(h.last()?.value.uuid).toBe('take-1')
})

test('b.it1 replacement same-session producer baseline accepts', async () => {
  const h = await replacementReceiptFixture(false)
  expect(h.audit(true)).toMatchObject({ items: 1, duplicates: 0 })
  expect(h.progress()).toBe(1)
  expect(h.last()?.value.uuid).toBe('take-1')
})

test.each(['wrong-item', 'wrong-part', 'wrong-instance', 'wrong-request', 'foreign-session', 'unobserved-session',
  'foreign-observation', 'late-observation', 'wrong-text', 'refused', 'before-intent', 'duplicates'])(
  'b.it1 replacement negative rejects %s', async fault => {
    // Corrupt real producer output; an honest producer cannot create a
    // completed receipt for a refused intent or the wrong item/pair.
    const replacement = ['unobserved-session', 'foreign-observation', 'late-observation'].includes(fault)
    const h = await replacementReceiptFixture(replacement, false, fault !== 'unobserved-session')
    const field = ({ 'wrong-item': 'seq', 'wrong-part': 'part', 'wrong-instance': 'instance_id', 'wrong-request': 'delivery_request_id' } as Record<string, string>)[fault]
    if (field) rewriteRows(h.journal, r => r.kind === 'submitted' ? { ...r, [field]: field === 'seq' || field === 'part' ? 99 : 'foreign' } : r)
    if (fault === 'foreign-session') {
      rewriteRows(h.journal, r => r.kind === 'delivered' ? { ...r, ad: { ...r.ad, session_id: 'foreign' } } : r)
      h.takes[0].sessionId = 'foreign'; h.setTranscript('foreign')
    }
    if (fault === 'foreign-observation' || fault === 'late-observation') h.lines.splice(h.lines.findIndex(l => l.includes('"session_id":"session-new"')), 1,
      '[slack] delivery-launch-observed: ' + JSON.stringify({ key: fault === 'foreign-observation' ? 'bravo' : 'alpha',
        session_id: 'session-new', at: fault === 'late-observation' ? 999999 : 11010 }))
    if (fault === 'wrong-text') h.takes[0].message.content = h.takes[0].message.content.replace('private-body-', 'different-body-')
    if (fault === 'refused') {
      const intent = h.rows().find(r => r.kind === 'submitted')!
      appendFileSync(h.journal, JSON.stringify({ v: 1, kind: 'refused', seq: intent.seq, attempt: intent.attempt, at: intent.at }) + '\n')
    }
    if (fault === 'before-intent') h.takes[0].timestamp = new Date(1001).toISOString()
    if (fault === 'duplicates') h.takes.push({ ...h.takes[0], uuid: 'duplicate', timestamp: new Date(12000).toISOString() })
    h.save()
    expect(() => h.audit(true)).toThrow()
    if (fault !== 'duplicates') expect(h.progress()).toBe(0)
    if (fault !== 'duplicates') expect(h.last()).toBeUndefined()
  },
)

test('b.it1 replacement crash proof accepts the producer pair after reuse', async () => {
  const h = await replacementReceiptFixture()
  const { assertOneCoveredSend } = await import('./integration/fixtures/real-case-assertions.ts')
  expect(() => assertOneCoveredSend(h.rows(), h.calls, h.faults, 'cscb_alpha', 1020)).not.toThrow()
})

test('b.it1 replacement diagnostic retains safe failing-part bindings in the CLI log', async () => {
  const h = await replacementReceiptFixture(false)
  rewriteRows(h.journal, r => r.kind === 'delivered' ? { ...r, receipt: { ...r.receipt, uuid: 'wrong-request' } } : r)
  const intent = h.rows().find(r => r.kind === 'submitted')!
  const rejectedSession = { rejected: true, length: 'session-old'.length, equals_completion_session: true, equals_take_session: true }
  const expected = { seq: 1, part: 1, clause: 'intent-pair',
    intents: [{ session_id: rejectedSession, instance_id: 'cscb_alpha', delivery_request_id: intent.delivery_request_id }],
    completion: { session_id: rejectedSession, path: 'agent-director:get-delivery', uuid: { rejected: true, length: 'wrong-request'.length, equals_completion_request: true } },
    candidates: [{ basename: { ...rejectedSession, length: 'session-old.jsonl'.length }, sessionId: rejectedSession, at: 11020 }] }
  const initial = h.evidence()
  const result = await runFixture('fixtures/transcript-receipts.ts', ['diagnostic', h.root, 'alpha', h.shimLog, h.root, '1'])
  assertNoLeak({ initial, result })
  expect(initial).toMatchObject({ reason: 'durable-receipt-mismatch', binding: expected })
  expect(result.code).toBe(0)
  const printed = result.out.find(line => line.startsWith('recorded: delivery diagnostic '))!
  expect(JSON.parse(printed.slice('recorded: delivery diagnostic '.length))).toMatchObject({ binding: expected })
  expect(printed).not.toContain('private-body-')
  expect(printed).not.toContain(h.root)
  // Damaged metadata must not turn this identity-only diagnostic into a
  // credential/path leak. The helper makes synthetic credentials only.
  const { fakeToken, BOT_TOKEN_PREFIX } = await import('./test-helpers/credentials.ts')
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'receiptbinding')
  rewriteRows(h.journal, r => r.kind === 'submitted' ? { ...r, session_id: secret, instance_id: secret, delivery_request_id: secret }
    : r.kind === 'delivered' ? { ...r, ad: { ...r.ad, session_id: secret }, receipt: { path: join(h.root, 'private-path'), uuid: secret } } : r)
  h.takes[0].sessionId = secret; h.setTranscript(secret); h.save()
  const safe = h.evidence()
  const safeResult = await runFixture('fixtures/transcript-receipts.ts', ['diagnostic', h.root, 'alpha', h.shimLog, h.root, '1'])
  assertNoLeak({ initial, result, printed, safe, safeResult })
  expect(safeResult.code).toBe(0)
  expect(safe.binding).toMatchObject({ seq: 1, part: 1,
    intents: [{ session_id: { rejected: true }, instance_id: { rejected: true }, delivery_request_id: { rejected: true } }],
    completion: { session_id: { rejected: true }, path: 'other', uuid: { rejected: true } },
    candidates: [{ basename: { rejected: true }, sessionId: { rejected: true } }] })
  expect(JSON.stringify(safe)).not.toContain(secret)
  expect(JSON.stringify(safe)).not.toContain('private-body-')
  expect(JSON.stringify(safe)).not.toContain(h.root)
  assertNoLeak({ initial, safe, result, printed, safeResult })
})

// R7-F1: cover the complete shared token contract, not just the prefixes the
// former projection denylist happened to name. Captured fakes never reach
// an assertion that could print their bytes before assertNoLeak runs.
test.each([...Array.from({ length: 26 }, (_, i) => `slack-${String.fromCharCode(97 + i)}`), 'app',
  'file-uri', 'absolute-path', 'drive-slash', 'drive-backslash', 'session-slash', 'instance-slash'])(
  'b.it1 R7-F1 projection and CLI reject %s identities', async kind => {
    const { fakeToken, BOT_TOKEN_PREFIX, APP_TOKEN_PREFIX } = await import('./test-helpers/credentials.ts')
    const paths: Record<string, string> = { 'file-uri': 'file:/synthetic-private/root/report.txt',
      'absolute-path': '/synthetic-private/root/report.txt', 'drive-slash': 'C:/synthetic-private/report.txt',
      'drive-backslash': 'C:\\synthetic-private\\report.txt', 'session-slash': 'session/foreign', 'instance-slash': 'cscb_alpha/foreign' }
    const value = paths[kind] ?? fakeToken(kind === 'app' ? APP_TOKEN_PREFIX : BOT_TOKEN_PREFIX.replace('b-', kind.slice(-1) + '-'), 'binding')
    const h = await replacementReceiptFixture(false)
    rewriteRows(h.journal, r => r.kind === 'submitted' ? { ...r, session_id: value, instance_id: value, delivery_request_id: value }
      : r.kind === 'delivered' ? { ...r, ad: { ...r.ad, session_id: value }, receipt: { ...r.receipt, uuid: value } } : r)
    h.takes[0].sessionId = value
    // Token-shaped and colon-containing basenames are real Unix names. Path
    // inputs stay in metadata; never write a path supplied by the test case.
    h.setTranscript(kind.startsWith('slack-') || kind === 'app' ? value : 'file:invalid')
    h.save()
    const evidence = h.evidence()
    const result = await runFixture('fixtures/transcript-receipts.ts', ['diagnostic', h.root, 'alpha', h.shimLog, h.root, '1'])
    assertNoLeak({ evidence, result })
    expect(result.code).toBe(0)
    const line = result.out.find(l => l.startsWith('recorded: delivery diagnostic '))!
    const printed = JSON.parse(line.slice('recorded: delivery diagnostic '.length))
    for (const output of [evidence, printed]) {
      const binding = output.binding as any
      expect(binding).toMatchObject({ seq: 1, part: 1 })
      const rejected = { rejected: true, length: value.length, equals_completion_session: true, equals_take_session: true,
        equals_completion_request: true }
      expect(binding.intents[0]).toMatchObject({ session_id: rejected, instance_id: rejected, delivery_request_id: rejected })
      expect(binding.completion).toMatchObject({ session_id: rejected, uuid: rejected })
      expect(binding.candidates[0]).toMatchObject({ sessionId: rejected, basename: { rejected: true } })
      expect(JSON.stringify(output).includes(value)).toBe(false)
      expect(JSON.stringify(output).includes('private-body-')).toBe(false)
      expect(JSON.stringify(output).includes(h.root)).toBe(false)
    }
    assertNoLeak({ evidence, result, printed })
  },
)

test.each(['uuid', 'legacy-digest-retry'])( 'b.it1 R7-F1 valid %s identities remain diagnosable', async kind => {
  const h = await replacementReceiptFixture(false)
  const session = '46a835fd-f5c7-43d4-a7a3-4ae0fb5767ca'
  const request = kind === 'uuid' ? h.rows().find(r => r.kind === 'submitted')!.delivery_request_id
    : `cscb/alpha/${'a'.repeat(64)}/1/retry-2`
  const completionRequest = 'cscb/alpha/5548ff45-f8d2-4317-a495-033628b3358f/1'
  rewriteRows(h.journal, r => r.kind === 'submitted' ? { ...r, session_id: session, delivery_request_id: request }
    : r.kind === 'delivered' ? { ...r, ad: { ...r.ad, session_id: session }, receipt: { ...r.receipt, uuid: completionRequest } } : r)
  h.takes[0].sessionId = session; h.setTranscript(session); h.save()
  const evidence = h.evidence()
  const result = await runFixture('fixtures/transcript-receipts.ts', ['diagnostic', h.root, 'alpha', h.shimLog, h.root, '1'])
  assertNoLeak({ evidence, result })
  expect(result.code).toBe(0)
  const printed = JSON.parse(result.out.find(l => l.startsWith('recorded: delivery diagnostic '))!.slice('recorded: delivery diagnostic '.length))
  for (const output of [evidence, printed]) expect(output.binding).toMatchObject({ clause: 'intent-pair',
    intents: [{ session_id: session, instance_id: 'cscb_alpha', delivery_request_id: request }],
    completion: { session_id: session, path: 'agent-director:get-delivery', uuid: completionRequest },
    candidates: [{ basename: session + '.jsonl', sessionId: session, at: 11020 }] })
  assertNoLeak({ evidence, result, printed })
})
