/** Synthetic Test 41 diagnostics. No image entrypoint or native process runs. */
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as failure from './real-agent/codex-failure.ts'
import * as failureSnapshot from './real-agent/codex-failure-snapshot.ts'
import { createCodexFailureContext } from './real-agent/codex-failure.ts'
import { cannedGetResult, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX } from './test-helpers/credentials.ts'
import { projectCodexReceiptCapture } from './real-agent/codex-evidence.ts'
import { createCodexScan } from './real-agent/codex-guards.ts'
import { syntheticGrants } from './test-helpers/codex-driver-grants.ts'
import { emitCodexFailureSnapshot } from './real-agent/ai-failure-diagnostics.ts'
import { diagnosticDriverFunction, createDiagnosticGate } from './test-helpers/codex-diagnostic-driver.ts'
import * as queueModule from '../src/delivery-queue.ts'

const driverSource = readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8')
const moduleURL = new URL('./real-agent/codex-delivery-diagnostics.ts', import.meta.url)
const diagnostics: any = existsSync(moduleURL) ? await import(moduleURL.href) : {}
const extract = (name: string) => driverSource.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))?.[0] ?? ''

describe('Test 41 failure observations', () => {
  test('engine read replaces the initial unbound row in the saved failure snapshot', async () => {
    const work = '/synthetic/work', instance = 'cscb_codex_gate'
    const initial = cannedGetResult({ instance_id: instance, agent: 'codex', cwd: work, labels: { tag_prompt: '1' },
      relay_mode: 'on', state: 'waiting', session_id: '', jsonl_path: '' })
    const latest = { ...initial, state: 'working', session_id: 'private-session', jsonl_path: '/private/rollout' }
    const client = makeStubClient({ getFn: () => latest as any })
    const get = driverSource.match(/^    get: ([\s\S]*?),\n    sendKeys:/m)![1]
    const program = `
      let lastRow = failureSnapshot.projectCodexRowSummary(initial, instance, work), lastRollout = null;
      let lastObservation = { sampledAt: 1, source: 'helper', rolloutSampledAt: null, rolloutSource: null };
      let deliveryContext = { substage: 'crash-recovery', seq: 15, part: 1 };
      ${extract('currentFailureSnapshot')}
      ${extract('engineRow')}
      const actual = { get: ${get} };
      return actual.get({ instance_id: instance }).then(() => currentFailureSnapshot(diagnostic));
    `
    const result = await new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      failureSnapshot, initial, instance, work, client, diagnostic: { errorClass: 'other', reason: 'observation-bound-exceeded', detail: {} },
      failureContext: createCodexFailureContext({}, () => false),
      Date: { now: () => 4200 }, process: { argv: ['bun', 'driver', 'gate'] },
    })
    assertNoLeak(result)
    expect(result.row).toMatchObject({ state: 'working', sessionIdPresent: true, jsonlPathPresent: true })
    expect(result.observation).toEqual({ sampledAt: 4200, source: 'engine', rolloutSampledAt: null, rolloutSource: null })
    expect(JSON.stringify(result)).not.toContain(latest.session_id)
    expect(JSON.stringify(result)).not.toContain(latest.jsonl_path)
  })
})

const native = (type: string, payload: unknown, timestamp = 1100) => ({ type, timestamp, payload })
const rawCapture = (text: string, extra: unknown[] = []) => Buffer.from([
  native('session_meta', { id: 'private-session' }, 0),
  native('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }), ...extra,
].map(row => JSON.stringify(row) + '\n').join(''))

function diagnosticItem(seq: number, pendingPart = 1, delivered = false) {
  const parts = Array.from({ length: 4 }, (_, index) => `synthetic item ${seq} part ${index + 1} @`)
  const accepted: queueModule.AcceptedRecord = { v: 1, kind: 'accepted', seq, source: 'interject', sender: 'synthetic', text: parts.join(''), ts: '1.000001', received_at: 900 }
  const fixed: queueModule.FixedRecord = { v: 1, kind: 'fixed', seq, parts }
  const records: queueModule.ItemRecord[] = [accepted, fixed,
    ...Array.from({ length: pendingPart - 1 }, (_, index): queueModule.DeliveredRecord => ({ v: 1, kind: 'delivered', seq, part: index + 1, at: 1200,
      receipt: { path: '/synthetic/receipt', offset: 0 } }))]
  return { accepted, fixed, delivered, records }
}

describe('Test 41 connected repair controls', () => {
  test('R1 independent helper rollout and row sample times survive later helper and cleanup reads', async () => {
    const d = createDiagnosticGate({ capture: rawCapture('synthetic receipt'), fileReadAt: 2000 })
    d.at(1000)
    const r = await d.row()
    await d.rollout(r)
    expect(d.snapshot().observation).toEqual({ sampledAt: 1000, source: 'helper', rolloutSampledAt: 2000, rolloutSource: 'helper' })
    d.at(3000); await d.row()
    expect(d.snapshot().rollout).not.toBeNull()
    expect(d.snapshot().observation).toEqual({ sampledAt: 3000, source: 'helper', rolloutSampledAt: 2000, rolloutSource: 'helper' })
    d.at(4000); await d.row('cleanup')
    expect(d.snapshot().observation).toEqual({ sampledAt: 4000, source: 'cleanup', rolloutSampledAt: 2000, rolloutSource: 'helper' })
    d.at(5000); await d.engineRow({ instance_id: d.adRow.instance_id })
    expect(d.snapshot().rollout).toBeNull()
    expect(d.snapshot().observation).toEqual({ sampledAt: 5000, source: 'engine', rolloutSampledAt: null, rolloutSource: null })
    d.at(6000); await d.cleanup()
    expect(d.snapshot().observation).toEqual({ sampledAt: 6000, source: 'cleanup', rolloutSampledAt: null, rolloutSource: null })
    assertNoLeak(d.lines())
  })
  test('R1 changed instance followed by failed AD read clears row, rollout and observation together', async () => {
    let fail = false
    const d = createDiagnosticGate({ capture: rawCapture('synthetic receipt'), fileReadAt: 2000,
      get: () => { if (fail) throw new Error('synthetic AD unavailable'); return { ...d.adRow } } })
    d.at(1000); await d.rollout(await d.row())
    d.changeInstance('cscb_codex_other'); fail = true
    let caught: unknown
    try { await d.row() } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(Error)
    const result = d.snapshot()
    expect({ row: result.row, rollout: result.rollout, observation: result.observation }).toEqual({ row: null, rollout: null, observation: null })
    assertNoLeak(result)
  })
  test('R1 v7 refuses a rollout and provenance that disagree in either direction', async () => {
    const d = createDiagnosticGate({ capture: rawCapture('synthetic receipt'), fileReadAt: 2000 })
    d.at(1000); await d.rollout(await d.row())
    const good = d.snapshot()
    for (const invalid of [
      { ...good, observation: { ...good.observation, rolloutSampledAt: null, rolloutSource: null } },
      { ...good, rollout: null },
      { ...good, row: null, observation: null },
    ]) expect(() => failureSnapshot.projectCodexFailureSnapshot(invalid)).toThrow()
    assertNoLeak(good)
  })

  test.each([
    ['basic', 'basic', 21, 2], ['burst', 'burst', 41, 3], ['probe', 'probe', 61, 4],
    ['recovery', 'crash-recovery', 81, 2], ['recovery', 'successor', 82, 3],
    ['trailing', 'trailing-at', 101, 2], ['trailing', 'trailing-dollar', 102, 4],
  ] as const)('R1 actual %s selector emits %s for polled seq %i part %i', async (step, substage, seq, part) => {
    const items = [diagnosticItem(seq, part)]
    if (substage === 'successor') items.unshift(diagnosticItem(81, 4, true))
    if (substage === 'trailing-dollar') items.unshift(diagnosticItem(101, 4, true))
    const accepts = step === 'basic' ? [21, 22, 23] : step === 'burst' ? Array.from({ length: 10 }, (_, i) => 41 + i)
      : step === 'trailing' ? [101, 102] : [61]
    const d = createDiagnosticGate({ items, accept: () => accepts.shift()!, pair: { successorSeq: 82 } })
    await d.fail(() => d.run(step))
    if (d.saved[0]?.failure.reason === 'unclassified-harness-error') throw d.errors[0]
    const output = d.pendingOutput.find((line: string) => line.startsWith('recorded: codex-failure '))
    expect(output).toBeDefined()
    expect(JSON.parse(output!.slice(output!.indexOf('{')))).toEqual({ stage: 'production delivery', key: null, substage, seq, part,
      errorClass: 'other', reason: 'observation-bound-exceeded', detail: {} })
    expect(d.saved[0].deliveryContext).toEqual({ substage, seq, part })
    assertNoLeak(d.lines())
  })

  test('R1 parent crash handoff preserves both attempts and refusal across real queue startup compaction', async () => {
    const root = mkdtempSync(join(tmpdir(), 'a5-crash-history-'))
    let d: any
    try {
      mkdirSync(join(root, 'queue'), { recursive: true })
      const first = diagnosticItem(81), next = diagnosticItem(82)
      first.fixed.parts = ['synthetic crash input @']; next.fixed.parts = ['synthetic successor $']
      const sent = (attempt: number, at: number) => ({ v: 1, kind: 'sent', seq: 81, part: 1, attempt, at,
        send_kind: 'text', session_id: 'private-session', transcript_path: '/synthetic/private-rollout', transcript_size: 0 })
      const beforeKill = [...first.records, { v: 1, kind: 'accepted', seq: 81, compact: 'allocation' },
        sent(1, 1000), { v: 1, kind: 'refused', seq: 81, attempt: 1, at: 1050 }, sent(2, 1100), ...next.records]
      for (const row of beforeKill) expect(queueModule.parseQueueRecord(JSON.stringify(row))).toBeDefined()
      const path = join(root, 'queue/codex_delivery.jsonl')
      writeFileSync(path, beforeKill.map(row => JSON.stringify(row) + '\n').join(''))
      const child = { pid: 77, exited: Promise.resolve(), signalCode: '', kill(signal: string) { this.signalCode = signal } }
      let retired = false
      d = createDiagnosticGate({ stateDir: root, queueModule, journal: () => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
        capture: rawCapture(first.fixed.parts[0]!), get: () => ({ ...d.adRow, state: retired ? 'ended' : 'waiting' }),
        child, pair: { firstSeq: 81, successorSeq: 82 }, calls: [{ parent: 77, instance: 'cscb_codex_gate', text: first.fixed.parts[0], noEnter: true, at: 1000 }] })
      await d.fail(() => d.run('handoff'))
      const compacted = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      expect(child.signalCode).toBe('SIGKILL')
      expect(compacted.filter(row => row.kind === 'sent')).toHaveLength(1)
      expect(compacted.some(row => row.kind === 'refused')).toBe(false)
      retired = true
      await d.capture(); d.certify()
      const exported = JSON.parse(d.pendingOutput.find((line: string) => line.startsWith('recorded: codex-delivery-metadata '))!.split('codex-delivery-metadata ')[1])
      const item = exported.items.find((item: any) => item.seq === 81)
      expect(item.kinds).toMatchObject({ accepted: 1, fixed: 1, sent: 2, refused: 1 })
      expect(item.attempts).toEqual([1000, 1100].map((at, index) => ({ at, sendKind: 'text', attempt: index + 1, sessionIdPresent: true, pathPresent: true })))
      expect(d.scans.some((raw: string) => raw.includes('"kind":"refused"'))).toBe(true)
      for (const value of [first.fixed.parts[0]!, '/synthetic/private-rollout', 'private-session']) expect(JSON.stringify(d.metadata())).not.toContain(value)
      assertNoLeak(d.metadata())
    } finally { await d?.queue().stop(); rmSync(root, { recursive: true, force: true }) }
  })

  test.each(['malformed', 'truncated', 'zero', 'nonzero'])('R1 connected %s receipt scan publishes exact known or unknown totals', async kind => {
    const text = 'private diagnostic body @', item = diagnosticItem(121)
    item.fixed.parts = [text]
    item.records = [item.accepted, item.fixed, { v: 1, kind: 'sent', seq: 121, part: 1, at: 1000, attempt: 1, send_kind: 'text',
      session_id: 'private-session', transcript_path: '/synthetic/private-rollout', transcript_size: 0 }]
    let bytes = rawCapture(kind === 'zero' ? 'different input' : text)
    if (kind === 'malformed') bytes = Buffer.concat([bytes, Buffer.from('not JSON\n')])
    if (kind === 'truncated') bytes = Buffer.concat([bytes, Buffer.from('{"type":')])
    let retired = false
    const d = createDiagnosticGate({ items: [item], capture: bytes, get: () => ({ ...d.adRow, state: retired ? 'ended' : 'waiting' }) })
    await d.fail(() => d.run('basic')); retired = true
    await d.capture(); d.certify()
    const metadata = JSON.parse(d.pendingOutput.find((line: string) => line.startsWith('recorded: codex-delivery-metadata '))!.split('codex-delivery-metadata ')[1])
    const partial = ['malformed', 'truncated'].includes(kind)
    expect(metadata.items[0].exactReceiptMatches).toBe(partial ? null : kind === 'zero' ? 0 : 1)
    const refusal = d.pendingOutput.find((line: string) => line.startsWith('recorded: codex-receipt-export-refusal '))
    if (kind === 'nonzero') expect(refusal).toBeUndefined()
    else expect(JSON.parse(refusal!.split('codex-receipt-export-refusal ')[1])).toEqual({ reason: partial ? 'invalid-shape' : 'unmatched-input',
      sentInputs: 1, matchedInputs: partial ? null : 0, unmatchedInputs: partial ? null : 1 })
    expect(d.saved).toHaveLength(1)
    expect(d.saved[0].failure.reason).toBe('observation-bound-exceeded')
    assertNoLeak(d.lines())
  })

  test('R1 connected gate exports exact metadata and excludes all private values from every output line', async () => {
    const grants = syntheticGrants('diagnostics'), text = 'private whole-stream message @', item = diagnosticItem(131)
    item.fixed.parts = [text]
    item.records = [item.accepted, item.fixed, { v: 1, kind: 'sent', seq: 131, part: 1, at: 1000, attempt: 1, send_kind: 'text',
      session_id: 'private-session', transcript_path: '/synthetic/private-rollout', transcript_size: 0 }]
    let retired = false
    const d = createDiagnosticGate({ items: [item], capture: rawCapture('different receipt'), grants: grants.diagnostics,
      accept: () => 131, get: () => ({ ...d.adRow, state: retired ? 'ended' : 'waiting', privateLogin: grants.diagnostics!.tokens.access_token }) })
    await d.fail(() => d.run('basic')); retired = true
    await d.capture(); d.early(); d.certify()
    const lines = d.lines(), stream = lines.join('\n')
    for (const value of [text, '/synthetic/private-rollout', 'private-session', grants.diagnostics!.tokens.access_token, d.adRow.jsonl_path]) expect(stream).not.toContain(value)
    const line = lines.find((line: string) => line.startsWith('recorded: codex-delivery-metadata '))!
    expect(JSON.parse(line.split('codex-delivery-metadata ')[1])).toEqual({ version: 1, items: [{ seq: 131, part: 1,
      kinds: { accepted: 1, fixed: 1, sent: 1, delivered: 0, refused: 0, noticed: 0, 'submission-blocked': 0 },
      attempts: [{ at: 1000, sendKind: 'text', attempt: 1, sessionIdPresent: true, pathPresent: true }],
      fixedBytes: Buffer.byteLength(text), trailingSigil: '@', waitReasons: ['receipt'], exactReceiptMatches: 0 }] })
    expect(lines.some((line: string) => line.startsWith('recorded: codex-bound '))).toBe(true)
    expect(lines.some((line: string) => line.startsWith('real-agent-failure-evidence: '))).toBe(true)
    expect(d.scans.some((raw: string) => raw.includes(text))).toBe(true)
    assertNoLeak(lines)
  })
  test('R1 a later incomplete capture invalidates an earlier complete exact-receipt total', async () => {
    const text = 'synthetic changing capture @', item = diagnosticItem(141)
    item.fixed.parts = [text]
    const options = { items: [item], capture: rawCapture(text), get: () => ({ ...d.adRow, state: 'ended' }) }
    const d = createDiagnosticGate(options)
    await d.capture()
    options.capture = Buffer.concat([options.capture, Buffer.from('not JSON\n')])
    await d.capture()
    const outputs = d.pendingOutput.filter((line: string) => line.startsWith('recorded: codex-delivery-metadata '))
      .map((line: string) => JSON.parse(line.split('codex-delivery-metadata ')[1]))
    expect(outputs.map((value: any) => value.items[0].exactReceiptMatches)).toEqual([1, null])
    assertNoLeak(d.lines())
  })
})

describe('Test 41 gate substage and item', () => {
  test.each(['basic', 'burst', 'crash-recovery', 'successor', 'trailing-at', 'trailing-dollar'])('%s survives the actual delivery timeout and failure writer', async substage => {
    let output: any
    const failureLine = driverSource.match(/^  record\('failure', \{ stage, key: lastKey,[^\n]*$/m)![0]
    const program = `
      let stage = 'outer-step', lastKey = null, deliveryContext = { substage, seq: null, part: null };
      ${extract('delivered')}
      return delivered(15).catch(() => {
        const mapped = { errorClass: 'other', reason: 'observation-bound-exceeded', detail: {} };
        ${failureLine}
      });
    `
    await diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      substage, process: { argv: ['bun', 'driver', 'gate'] }, key: 'test',
      queue: { item: () => ({ fixed: { parts: ['first', 'second'] }, records: [{ kind: 'delivered', part: 1 }] }) },
      engines: { tick: async () => {} },
      poll: async (step: string, check: () => Promise<unknown>, bound: number) => {
        expect(step).toBe('production delivery'); expect(bound).toBe(180000)
        await check(); throw new Error('synthetic timeout')
      },
      record: (label: string, value: unknown) => { expect(label).toBe('failure'); output = value },
    })
    expect(output).toEqual({ stage: 'outer-step', key: null, substage, seq: 15, part: 2,
      errorClass: 'other', reason: 'observation-bound-exceeded', detail: {} })
    assertNoLeak(output)
  })
  test('actual gate recovery and trailing loops choose their own closed substage', async () => {
    const seen: any[] = []
    const recovery = driverSource.match(/    for \(const item of queue\.items\(key\)\) if \(!item\.delivered\) \{[\s\S]*?^    \}/m)![0]
    const trailing = driverSource.slice(driverSource.indexOf("  stage = 'gate-trailing-popup-fidelity'"), driverSource.indexOf("  if (queue.openCount(key)"))
    const program = `let stage, deliveryContext = { substage: 'other', seq: null, part: null };
      const delivered = async seq => seen.push({ ...deliveryContext, seq });
      return (async () => { ${recovery}\n${trailing} })();`
    await diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      seen, key: 'test', pair: { successorSeq: 16 }, instance: 'synthetic',
      queue: { items: () => [15, 16].map(seq => ({ accepted: { seq } })) },
      accept: async (_input: unknown) => 17 + seen.length - 2, dm: () => ({}),
      assertCodexRecovery() {}, journal: () => [], receipts: { readShimLog: () => '' }, shimLog: '',
    })
    expect(seen.map(row => row.substage)).toEqual(['crash-recovery', 'successor', 'trailing-at', 'trailing-dollar'])
    assertNoLeak(seen)
  })
})

describe('Test 41 receipt export reasons and primary verdict', () => {
  test.each(['no-sent-inputs', 'unmatched-input', 'ambiguous-match', 'invalid-shape', 'binding-mismatch'])('native projection refuses with %s', reason => {
    const text = 'synthetic private input'
    let bytes = rawCapture(text), inputs = [{ text, sentAt: 1000 }]
    if (reason === 'no-sent-inputs') inputs = []
    if (reason === 'unmatched-input') inputs.push({ text: 'synthetic missing input', sentAt: 1000 })
    if (reason === 'ambiguous-match') bytes = rawCapture(text, [native('response_item', { type: 'message', role: 'user', content: text, message: text })])
    if (reason === 'invalid-shape') bytes = Buffer.from('not JSON\n')
    if (reason === 'binding-mismatch') bytes = Buffer.from(JSON.stringify(native('session_meta', { id: 'foreign-session' }, 0)) + '\n')
    let caught: unknown, counts: any
    try { projectCodexReceiptCapture(bytes, 'private-session', inputs, 2000, value => { counts = value }) }
    catch (error) { caught = error }
    expect(diagnostics.receiptExportDiagnostic(caught).reason).toBe(reason)
    expect(counts.sentInputs).toBe(inputs.length)
    if (reason === 'unmatched-input') expect(counts).toEqual({ sentInputs: 2, matchedInputs: 1, unmatchedInputs: 1, exactMatches: [1, 0], complete: true })
    assertNoLeak({ caught, counts })
    expect(JSON.stringify({ caught, counts })).not.toContain(text)
  })
  test.each(['missing-identity', 'redaction-refused', 'capture-unavailable'])('actual capture wrapper exposes %s without private errors', async reason => {
    const text = 'synthetic input', row = { state: 'ended', session_id: 'private-session', jsonl_path: '/private/capture' }
    const parts = [{ accepted: { seq: 15 }, fixed: { parts: [text] }, records: [{ kind: 'fixed', parts: [text] }] }]
    const metadata = diagnostics.createDeliveryMetadata(() => {})
    metadata.observe(parts)
    const captured: unknown[] = []
    const operation = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(extract('captureNativeRecords'))}; return captureNativeRecords(); }`)({
      queue: { items: () => parts }, key: 'test', instance: 'cscb_codex_gate', row: async () => reason === 'missing-identity' ? { ...row, session_id: '' } : row,
      journal: () => [{ kind: 'fixed', parts: [text] }], shimLog: '',
      receipts: { readShimLog: () => '', shimSends: () => [{ text, at: 1000, instanceId: 'cscb_codex_gate' }] },
      deliveryMetadata: metadata, codexHome: '/private/home', scan: { check() {} },
      readCodexCapture: () => { if (reason === 'capture-unavailable') throw new Error('private error and path'); return rawCapture(text) },
      scratchLifecycle: { collect: async () => {} }, nativeRollouts: new Map(),
      evidence: { projectCodexReceiptCapture, bindCodexConversation: (_map: unknown, data: unknown) => data },
      observation: { redactRealObservation: (value: string) => value + 'refused' },
      record: (...value: unknown[]) => captured.push(value), process: { argv: ['bun', 'driver', 'gate'], env: {} },
      verifiedInstall: { selected: 'synthetic', release: { version: 'synthetic' } }, paths: { model: 'synthetic' },
    })
    let caught: unknown
    try { await operation } catch (error) { caught = error }
    if (caught instanceof ReferenceError || caught instanceof TypeError) throw caught
    expect(diagnostics.receiptExportDiagnostic(caught).reason).toBe(reason)
    expect(captured).toEqual([])
    assertNoLeak(diagnostics.receiptExportDiagnostic(caught))
  })
  test('secondary export refusal cannot overwrite the saved primary failure', () => {
    const saved: unknown[] = [], lines: any[] = []
    const program = `let retainedFailure = false, fatalOracle, stage = 'production delivery', lastKey = null;
      ${extract('retainCaughtFailure')}\n${extract('reportReceiptExportFailure')}
      retainCaughtFailure(primary);
      reportReceiptExportFailure(secondary);
      return process.exitCode;`
    const primary = new Error('synthetic primary'), secondary = diagnostics.receiptExportRefusal('unmatched-input')
    const code = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      failure, primary, secondary, stateDir: 'synthetic', process: { argv: ['bun', 'driver', 'gate'], exitCode: 0 },
      failureContext: { matchingLatch: () => undefined, map: (error: unknown) => ({ reason: error === primary ? 'observation-bound-exceeded' : 'unclassified-harness-error' }) },
      currentFailureSnapshot: (diagnostic: unknown) => ({ failure: diagnostic }),
      failureSnapshot: { publishCodexFailureSnapshot: (_root: string, value: unknown) => saved.push(value) },
      record: (label: string, value: unknown) => lines.push({ label, value }), console: { error() {} },
    })
    expect(code).toBe(1)
    expect(saved).toEqual([{ failure: { reason: 'observation-bound-exceeded' } }])
    expect(lines[0]).toEqual({ label: 'receipt-export-refusal', value: { reason: 'unmatched-input', sentInputs: null, matchedInputs: null, unmatchedInputs: null } })
    assertNoLeak({ saved, lines })
  })
})

describe('Test 41 metadata through the safe collector', () => {
  test('retains exact part/attempt metadata across compaction, with duplicate receipt counts and closed waits', () => {
    const raw: string[] = [], metadata = diagnostics.createDeliveryMetadata((text: string) => raw.push(text))
    const text = 'PRIVATE MESSAGE @', path = '/private/capture', session = 'private-session'
    const item = { accepted: { seq: 15, source: 'slack', text }, fixed: { parts: [text] }, records: [
      { kind: 'accepted', seq: 15, text }, { kind: 'fixed', seq: 15, parts: [text] },
      { kind: 'sent', seq: 15, part: 1, at: 1000, attempt: 1, send_kind: 'text', session_id: session, transcript_path: path },
      { kind: 'refused', seq: 15, attempt: 1 },
      { kind: 'sent', seq: 15, part: 1, at: 1050, attempt: 2, send_kind: 'enter', session_id: '', transcript_path: '' },
      { kind: 'noticed', seq: 15 }, { kind: 'submission-blocked', seq: 15 },
    ] }
    metadata.observe([item]); expect(raw[0]).toContain(text) // The checker sees the original first.
    metadata.wait({ type: 'waiting', seq: 15, reason: 'receipt' })
    metadata.wait({ type: 'waiting', seq: 15, reason: text })
    metadata.observe([{ ...item, records: item.records.filter(r => r.kind !== 'refused') }])
    const sent = metadata.sent([{ text, at: 1000 }])
    const scan = Buffer.from([
      native('session_meta', { id: session }, 0),
      ...[1100, 1200].map(at => native('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }, at)),
    ].map(row => JSON.stringify(row) + '\n').join(''))
    projectCodexReceiptCapture(scan, session, sent, 2000, summary => metadata.receipts(summary), (value, at) => metadata.receipt(value, at))
    const value = metadata.project()
    expect(value).toEqual({ version: 1, items: [{ seq: 15, part: 1,
      kinds: { accepted: 1, fixed: 1, sent: 2, delivered: 0, refused: 1, noticed: 1, 'submission-blocked': 1 },
      attempts: [
        { at: 1000, sendKind: 'text', attempt: 1, sessionIdPresent: true, pathPresent: true },
        { at: 1050, sendKind: 'enter', attempt: 2, sessionIdPresent: false, pathPresent: false },
      ], fixedBytes: Buffer.byteLength(text), trailingSigil: '@', waitReasons: ['receipt'], exactReceiptMatches: 2,
    }] })
    const output = JSON.stringify(value)
    for (const privateValue of [text, path, session]) expect(output).not.toContain(privateValue)
    assertNoLeak(value)
  })
  test('known login strings are rejected before raw input projection, and none can enter exported metadata', () => {
    const grants = syntheticGrants('diagnostics')
    const scan = createCodexScan()
    scan.collect({ json: grants.diagnostics } as any)
    const metadata = diagnostics.createDeliveryMetadata((raw: string) => scan.check(raw))
    const token = grants.diagnostics!.tokens.access_token
    expect(() => metadata.observe([{ accepted: { seq: 1, text: token }, records: [] }])).toThrow()
    expect(() => metadata.project()).toThrow() // A scan refusal stays sticky through export.
    assertNoLeak(diagnostics.receiptExportDiagnostic(new Error('synthetic refusal')))
  })
  test('repeated observations preserve physical duplicate attempts without counting the observation twice', () => {
    const metadata = diagnostics.createDeliveryMetadata(() => {})
    const sent = { kind: 'sent', part: 1, at: 1000, attempt: 1, send_kind: 'retype' }
    const item = { accepted: { seq: 1 }, records: [sent, sent] }
    metadata.observe([item]); metadata.observe([item])
    expect(metadata.project().items[0].kinds.sent).toBe(2)
    expect(metadata.project().items[0].attempts).toHaveLength(2)
    assertNoLeak(metadata.project())
  })
  test.each(['@', '$', 'other'])('fixed-part sigil %s is a class, never an input body', sigil => {
    const metadata = diagnostics.createDeliveryMetadata(() => {})
    const body = 'PRIVATE BODY' + (sigil === 'other' ? '!' : sigil)
    metadata.observe([{ accepted: { seq: 1 }, fixed: { parts: [body] }, records: [] }])
    expect(metadata.project().items[0].trailingSigil).toBe(sigil)
    expect(JSON.stringify(metadata.project())).not.toContain(body)
  })
  test('v7 round-trips through the existing safe snapshot collector and rejects open fields', () => {
    const snapshot = { version: 7, mode: 'gate', failure: { errorClass: 'other', reason: 'observation-bound-exceeded', detail: {} },
      row: null, rollout: null, observation: null, deliveryContext: { substage: 'trailing-dollar', seq: 17, part: 1 },
      leg: null, botReason: null, boundary: 'failure', origin: null, captureCount: null, ownerOp: null,
      outputCount: null, expectedOutputCount: null, outputBreakdown: null, retentionFailureClass: null,
      ...failureSnapshot.emptyBotScanFacts(), ...failureSnapshot.emptyBotScanDiagnostics() }
    const lines: string[] = []
    emitCodexFailureSnapshot('test-41-fmk-real-codex', snapshot, line => lines.push(line))
    expect(JSON.parse(lines[0]!.slice(lines[0]!.indexOf('{'))).snapshot).toEqual(snapshot)
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'diagnostic-fields')
    for (const deliveryContext of [{ ...snapshot.deliveryContext, substage: secret }, { ...snapshot.deliveryContext, seq: secret }, { ...snapshot.deliveryContext, path: secret }]) {
      expect(() => emitCodexFailureSnapshot('test-41-fmk-real-codex', { ...snapshot, deliveryContext }, line => lines.push(line))).toThrow()
    }
    expect(lines).toHaveLength(1)
    assertNoLeak(lines)
  })
})
