/** Synthetic oracle controls and exported fixture integrity; no native launch or login access. */
import { expectRejection, expectRejectionToThrow, expectResolution } from './test-helpers/promise-assertions.ts'
import { diagnosticDriverFunction } from './test-helpers/codex-diagnostic-driver.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import ts from 'typescript'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAdErrorInstance } from '../src/ad-error-class.ts'
import { codexAC15Body, codexAC15Message, codexAICases, codexSlackInput, tagReadback, assertCodexAnswer, assertCodexNoShell, assertCodexMultipart, assertCodexDuplicateTakeins, codexMultipartSender } from './real-agent/codex-ai.ts'
import { projectCodexRollout, type CodexWindow } from './real-agent/codex-evidence.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { historicalCodexAC15Body } from './test-helpers/historical-codex-ac15.ts'
import { buildTagParts, TAG_MAX_BYTES_MACOS } from '../src/tag-wrapper.ts'
import * as oracle from './real-agent/codex-ai.ts'
import * as evidence from './real-agent/codex-evidence.ts'
import { under, verifyCodexInstall } from './real-agent/codex-guards.ts'
import { CODEX_RELEASE } from '../scripts/ci-run.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import * as transport from '../src/agent-director-errors.ts'
import { errSubmissionUnconfirmed, makeStubCallLog, makeStubClient } from './test-helpers/agent-director-stub.ts'

const model = 'synthetic-model', session = 'synthetic-session'
const expected = { case: 'case_01', attributes: { user_id: 'U0REAL' }, body: 'ordinary text' }
const window: CodexWindow = { session, model, offset: 0, sentAt: 1000, text: '<channel>ordinary text</channel>' }
const failureURL = new URL('./real-agent/codex-failure.ts', import.meta.url)
const failure: any = existsSync(failureURL) ? await import(failureURL.href) : {}
const snapshotURL = new URL('./real-agent/codex-failure-snapshot.ts', import.meta.url)
const failureSnapshot: any = existsSync(snapshotURL) ? await import(snapshotURL.href) : {}
const failureRoots = new Set<string>()
function privateFailureState() {
  const stateDir = mkdtempSync(join(tmpdir(), 'codex-ai-failure-'))
  failureRoots.add(stateDir)
  return stateDir
}
afterEach(() => {
  for (const root of failureRoots) rmSync(root, { recursive: true, force: true })
  failureRoots.clear()
})
function actualScenarioCatch(source: string) {
  const tree = ts.createSourceFile('codex-delivery.ts', source, ts.ScriptTarget.Latest, true)
  return tree.statements.filter(ts.isTryStatement).at(-1)!.catchClause!.block.statements.map(n => n.getText(tree)).join('\n')
}

describe('completed-part pacing', () => {
  test('a native acknowledgement holds the next part until completion', async () => {
    const sent: unknown[] = [], completed: string[] = []
    let release!: () => void, started!: () => void
    const acknowledged = new Promise<void>(resolve => { release = resolve })
    const observing = new Promise<void>(resolve => { started = resolve })
    const send = codexMultipartSender(async (params: { text?: string; no_enter?: boolean; key?: string }) => { sent.push(params); return 'sent' },
      async text => { started(); await acknowledged; completed.push(text) })
    await send({ text: 'first exact part', no_enter: true })
    const enter = send({ key: 'Enter' })
    await observing
    await expectRejectionToThrow(send({ text: 'next exact part', no_enter: true }), 'successor preceded completed acknowledgement')
    expect(sent).toEqual([{ text: 'first exact part', no_enter: true }, { key: 'Enter' }])
    expect(completed).toEqual([])
    release(); await enter
    await send({ text: 'next exact part', no_enter: true }); await send({ key: 'Enter' })
    expect(completed).toEqual(['first exact part', 'next exact part'])
    assertNoLeak({ sent, completed })
  })
  test('failed completion cannot release a successor part', async () => {
    const sent: unknown[] = []
    const send = codexMultipartSender(async (params: { text?: string; no_enter?: boolean; key?: string }) => { sent.push(params) },
      async () => { throw new Error('synthetic incomplete native turn') })
    await send({ text: 'first exact part', no_enter: true })
    await expectRejectionToThrow(send({ key: 'Enter' }), 'synthetic incomplete native turn')
    await expectRejectionToThrow(send({ text: 'next exact part', no_enter: true }), 'unacknowledged part')
    expect(sent).toHaveLength(2)
    assertNoLeak(sent)
  })
})
function turn(text = window.text, answer: any = expected, at = 1001, id = 'synthetic-turn') {
  const row = (type: string, payload: any, time = at) => ({ type, payload, timestamp: new Date(time).toISOString() })
  return [row('event_msg', { type: 'task_started', turn_id: id }), row('turn_context', { model, turn_id: id }),
    row('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }),
    row('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }, at + 1),
    row('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 40, output_tokens: 10, cached_input_tokens: 20 } } }, at + 2),
    row('event_msg', { type: 'task_complete', turn_id: id }, at + 3)]
}
function project(rows: any[] = turn()) {
  const records = [{ type: 'session_meta', payload: { id: session }, timestamp: new Date(0).toISOString() }, ...rows]
  return projectCodexRollout(Buffer.from(records.map(r => JSON.stringify(r) + '\n').join('')), session)
}

describe('Codex driver completion diagnostics (synthetic; no native process)', () => {
  // Execute the actual driver functions/poll body, without its guarded entrypoint.
  function driver(kind: 'answer' | 'duplicate' | 'duplicate-from-send', data: ReturnType<typeof project> | ReturnType<typeof project>[], first = window, expectation: unknown = expected, activeCase?: string, secondWindow?: CodexWindow, submission?: { error?: unknown; settle?: Promise<void> }) {
    const source = readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8')
    const extract = (name: string) => {
      const declaration = source.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))?.[0]
      if (!declaration) throw new Error(`missing driver declaration: ${name}`)
      return declaration.replaceAll("(await import('./codex-ai.ts'))", 'oracle').replaceAll("await import('./codex-ai.ts')", 'deps.oracle')
    }
    const constructWindows = kind === 'duplicate-from-send'
    const start = constructWindows ? '    const item = queue.item(key, seq), sent = item.records.find'
      : submission ? '    await sendWaiting({ text: first.text })' : "    await poll('second actual exact DM take-in and completion'"
    expect(source.split(start)).toHaveLength(2)
    const end = constructWindows ? '    stage = `${aiCase}-accept count query`' : '    const actual = [...receipts.shimSends'
    const duplicate = source.slice(source.indexOf(start), source.indexOf(end))
    expect(duplicate).toContain('assertCodexDuplicateTakeins')
    let at = secondWindow?.sentAt ?? 1000, reads = 0
    const started = at
    const records: { label: string; value: any }[] = []
    const order: string[] = [], stderr: string[] = [], calls = makeStubCallLog()
    const submitted: { instanceId: string; text: string | undefined; at: number; words: string[] }[] = [], duplicateProofs: number[][] = []
    const client = makeStubClient({ ...calls, sendKeysFn: async params => {
      order.push('send')
      await submission?.settle
      order.push('settled')
      if (submission && 'error' in submission) throw submission.error
      submitted.push({ instanceId: params.instance_id, text: params.text, at, words: [] })
      return {}
    } })
    const program = `
      const { oracle, evidence, data, first, record, Date, Bun, rollout, client, transport, waiting } = deps;
      const { ErrSubmissionUnconfirmed } = transport;
      const instance = 'synthetic', seq = 1, shimLog = '/synthetic/shim.log';
      const receipts = deps.receipts;
      const paths = { model: '${model}' }, AC106_CASE = 'AC106';
      let aiCase = '${activeCase ?? (kind === 'answer' ? 'AI-AC11-case_01' : 'AI-AC106')}', stage = 'ai_11_0-idle';
      let fatalOracle;
      let crashProgress = { stage: 'startup', errors: 0 };
      let lastRow = null, lastRollout = null, retainedFailure = false;
      const failureContext = failure.createCodexFailureContext(transport, deps.isAdErrorInstance);
      const item = { fixed: { parts: [first.text] }, records: [{ kind: 'sent', part: 1,
        session_id: first.session, transcript_size: first.offset, at: first.sentAt }] };
      const queue = { item: () => item }, key = 'synthetic';
      const second = deps.second;
      ${['throwFatalOracle', 'latchFatalOracle'].filter(name => source.includes(`function ${name}(`)).map(extract).join('\n')}
      ${['crashError', 'crashCheckpoint', 'currentFailureSnapshot', 'retainCaughtFailure'].map(extract).join('\n')}
      ${extract('poll')}
      ${extract('completedItem')}
      ${submission || constructWindows ? extract('sendWaiting') : ''}
      const run = async () => { ${kind === 'answer' ? 'return await completedItem(1, 1, deps.expected, true)' : duplicate}
        ${constructWindows ? 'return { first, second };' : ''} };
      return { run, surface: async () => { try { return await run() } catch (error) { ${actualScenarioCatch(source)} } }, stage: () => stage };
    `
    const actual = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      oracle: { ...oracle, assertCodexDuplicateTakeins: (...args: Parameters<typeof oracle.assertCodexDuplicateTakeins>) => {
        const result = oracle.assertCodexDuplicateTakeins(...args)
        duplicateProofs.push(result.map(turn => turn.receipt.offset))
        return result
      } }, evidence, data, first, expected: expectation, client, waiting: async () => { order.push('waiting') }, failure, failureSnapshot, ...failure, ...failureSnapshot, transport, isAdErrorInstance, stateDir: privateFailureState(),
      receipts: { readShimLog: () => [], shimSends: () => submitted },
      lastKey: null, process: { argv: ['bun', 'driver', 'ai'], env: {}, exitCode: 0 }, console: { error: (line: string) => { assertNoLeak(line); stderr.push(line) } },
      second: secondWindow ?? { session, model, offset: 0, sentAt: 1000, text: first.text },
      record: (label: string, value: any) => { assertNoLeak(value); order.push(`record:${label}`); records.push({ label, value }) },
      Date: { now: () => at }, Bun: { sleep: async (ms: number) => { at += ms } },
      rollout: async () => { order.push('proof'); return { data: Array.isArray(data) ? data[Math.min(reads++, data.length - 1)] : (reads++, data) } },
    }) as { run(): Promise<unknown>; surface(): Promise<unknown>; stage(): string }
    return { ...actual, records, order, stderr, calls, duplicateProofs, elapsed: () => at - started, reads: () => reads }
  }

  describe('AC106 combined send outcome', () => {
    const firstData = project()
    const second = { ...window, offset: firstData.size, sentAt: 2000 }
    const completed = project([...turn(), ...turn(window.text, expected, 2001, 'second-turn')])
    const sendRecord = { label: 'send-unconfirmed', value: { keys_sent: true } }
    const sentOnce = (d: ReturnType<typeof driver>) => {
      expect(d.calls).toEqual({ ...makeStubCallLog(), sendKeysCalls: [{ instance_id: 'synthetic', text: window.text }] })
      assertNoLeak(d.records)
    }

    test.each(['', session, 'foreign-session'])('constructs duplicate windows from durable session %j through the final recheck', async durableSession => {
      const d = driver('duplicate-from-send', [firstData, firstData, completed, completed], { ...window, session: durableSession }, expected, undefined, second)
      let result: unknown, error: unknown
      try { result = await d.run() } catch (caught) { error = caught }
      assertNoLeak({ result, error, records: d.records, calls: d.calls, proofs: d.duplicateProofs })
      if (durableSession === 'foreign-session') {
        expect(result).toBeUndefined(); expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toContain('two actual identical DM take-ins not established')
        expect(d.duplicateProofs).toEqual([])
        expect(d.records).toEqual([{ label: 'oracle', value: { case: 'AC106', reason: 'duplicate-takeins-differ', fields: ['takeins'] } }])
        expect(d.reads()).toBe(3)
      } else {
        expect(error).toBeUndefined(); expect(result).toEqual({ first: window, second })
        expect(d.duplicateProofs).toHaveLength(2)
        expect(d.duplicateProofs[0]![0]).toBeLessThan(second.offset)
        expect(d.duplicateProofs[0]![1]).toBeGreaterThanOrEqual(second.offset)
        expect(d.duplicateProofs[1]).toEqual(d.duplicateProofs[0])
        expect(d.stage()).toBe('AI-AC106-duplicate take-in recheck')
        expect(d.reads()).toBe(4)
      }
      expect(d.elapsed()).toBe(250)
      sentOnce(d)
    })

    test.each(['success', 'typed keys sent'] as const)('%s waits for the one send, then requires the actual late duplicate proof', async kind => {
      let release!: () => void
      const settle = new Promise<void>(resolve => { release = resolve })
      const submission = kind === 'success' ? { settle } : { settle, error: errSubmissionUnconfirmed({ keys_sent: true, private: 'PRIVATE SEND DETAIL' }) }
      const d = driver('duplicate', [firstData, completed], window, expected, undefined, second, submission)
      const running = d.run()
      await Promise.resolve(); await Promise.resolve()
      expect(d.order).toEqual(['waiting', 'send'])
      expect(d.reads()).toBe(0); expect(d.records).toEqual([])
      release()
      expect(await expectResolution(running)).toBeUndefined()
      expect(d.order).toEqual(['waiting', 'send', 'settled', ...(kind === 'success' ? [] : ['record:send-unconfirmed']), 'proof', 'proof'])
      expect(d.records).toEqual(kind === 'success' ? [] : [sendRecord])
      expect(d.elapsed()).toBe(250); expect(d.reads()).toBe(2)
      sentOnce(d)
    })

    test('typed keys sent never substitutes for completion: the unchanged proof bound still fails', async () => {
      const d = driver('duplicate', firstData, window, expected, undefined, second, { error: errSubmissionUnconfirmed({ keys_sent: true }) })
      await expectRejectionToThrow(d.run(), 'second actual exact DM take-in and completion: observation incomplete within bound')
      expect(d.elapsed()).toBe(180000); expect(d.reads()).toBe(720)
      expect(d.records).toEqual([sendRecord, { label: 'bound', value: { step: 'second actual exact DM take-in and completion', milliseconds: 180000 } }])
      sentOnce(d)
    })

    test.each([
      ['false', errSubmissionUnconfirmed({ keys_sent: false })],
      ['absent', errSubmissionUnconfirmed({})],
      ['null details', errSubmissionUnconfirmed(null)],
      ['null keys_sent', errSubmissionUnconfirmed({ keys_sent: null })],
      ['string true', errSubmissionUnconfirmed({ keys_sent: 'true' })],
      ['other native class', new transport.ErrInvalidFlags('send-keys', 'ErrInvalidFlags', 'PRIVATE ERROR', { keys_sent: true })],
      ['base envelope', new transport.AgentDirectorError('send-keys', 'ErrSubmissionUnconfirmed', 'PRIVATE ERROR', { keys_sent: true })],
      ['lookalike', Object.assign(new Error('ErrSubmissionUnconfirmed'), { name: 'ErrSubmissionUnconfirmed', errName: 'ErrSubmissionUnconfirmed', errDetails: { keys_sent: true } })],
    ])('%s fails closed with the identical error, no proof and no retry', async (_name, error) => {
      const d = driver('duplicate', completed, window, expected, undefined, second, { error })
      expect(await expectRejection(d.run())).toBe(error)
      expect(d.order).toEqual(['waiting', 'send', 'settled'])
      expect(d.records).toEqual([]); expect(d.reads()).toBe(0); expect(d.elapsed()).toBe(0)
      sentOnce(d)
    })
  })

  test.each(['wrong-field', 'non-json', 'refusal-text'] as const)('completed %s fails at once with safe reason and field names', async kind => {
    const rows = turn()
    rows[3]!.payload.content[0].text = kind === 'wrong-field'
      ? JSON.stringify({ ...expected, attributes: { user_id: 'PRIVATE WRONG VALUE' } })
      : kind === 'non-json' ? '{PRIVATE MALFORMED ANSWER' : 'I cannot return PRIVATE REFUSAL TEXT'
    const d = driver('answer', project(rows))
    await expectRejectionToThrow(d.run())
    expect(d.records).toEqual([{ label: 'oracle', value: { case: 'case_01',
      reason: kind === 'wrong-field' ? 'read-back-differs' : 'answer-not-json', fields: kind === 'wrong-field' ? ['attributes.user_id'] : ['answer'] } }])
    expect(d.elapsed()).toBe(0); expect(d.reads()).toBe(1)
    expect(d.stage()).toBe('AI-AC11-case_01-native completion and answer oracle')
    expect(JSON.stringify(d.records)).not.toContain('PRIVATE')
  })
  test.each(['answer', 'duplicate'] as const)('incomplete %s reaches the unchanged bound with the actual failing step', async kind => {
    const rows = turn(); rows.pop()
    const d = driver(kind, project(rows))
    const step = kind === 'answer' ? 'native completion and answer oracle' : 'second actual exact DM take-in and completion'
    await expectRejectionToThrow(d.run(), `${step}: observation incomplete within bound`)
    expect(d.elapsed()).toBe(180000)
    expect(d.records).toEqual([{ label: 'bound', value: { step, milliseconds: 180000 } }])
    expect(d.stage()).toBe(`${kind === 'answer' ? 'AI-AC11-case_01' : 'AI-AC106'}-${step}`)
  })
  test('AC106 completed take-in oracle rejection fails at once with safe names', async () => {
    // The second window completes, but the first window cannot establish an
    // independent take-in. AC106 checks receipts here, and checks JSON on its query.
    const d = driver('duplicate', project(), { ...window, sentAt: 1001 })
    await expectRejectionToThrow(d.run())
    expect(d.records).toEqual([{ label: 'oracle', value: { case: 'AC106', reason: 'duplicate-takeins-differ', fields: ['takeins'] } }])
    expect(d.elapsed()).toBe(0); expect(d.reads()).toBe(1)
    expect(d.stage()).toBe('AI-AC106-second actual exact DM take-in and completion')
  })
  test('exact completed JSON still passes and records completion without a rejection', async () => {
    const d = driver('answer', project())
    expect(await expectResolution(d.run())).toHaveProperty('answer', JSON.stringify(expected))
    expect(d.records.map(r => r.label)).toEqual(['rollout-model', 'completed-turn'])
    expect(d.elapsed()).toBe(0)
  })
  test.each(['answer', 'duplicate'] as const)('%s fatal reason propagates through the actual top-level catch', async kind => {
    const rows = turn(); rows.splice(3, 1) // completed own turn without an answer
    const d = driver(kind, project(rows))
    await d.surface()
    const original = d.records.filter(r => r.label === 'oracle')
    expect(original).toHaveLength(1)
    expect(original[0]!.value.reason).toBe('native-turn-invalid')
    expect(d.records.filter(r => r.label === 'failure')).toEqual([{ label: 'failure', value: {
      stage: d.stage(), key: null, errorClass: 'other', reason: 'native-turn-invalid', detail: {},
    } }])
    expect(d.reads()).toBe(1); expect(d.elapsed()).toBe(0); assertNoLeak(d.records)
  })
  test.each(['AC15', 'AC106'])('%s acknowledgement rejection retains its case without a case field in expected JSON', async label => {
    const d = driver('answer', project(turn(window.text, { status: 'PRIVATE WRONG ACK' })), window, { status: 'received' }, `AI-${label}`)
    await expectRejectionToThrow(d.run())
    expect(d.records).toEqual([{ label: 'oracle', value: { case: label, reason: 'read-back-differs', fields: ['status'] } }])
    expect(d.elapsed()).toBe(0)
  })
  test('AC15 part-3 invalid_prompt carries only turn-failed through the real catch', async () => {
    const rows = turn()
    rows.splice(3, 1)
    rows.at(-1)!.payload.error = { codex_error_info: 'invalid_prompt', message: 'PRIVATE ERROR' }
    const data = project(rows)
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE ERROR|invalid_prompt/)
    const d = driver('answer', data, window, { status: 'received' }, 'AI-AC15-part-3')
    await expectRejectionToThrow(d.run(), 'native terminal turn rejected')
    expect(d.records).toEqual([{ label: 'oracle', value: { case: 'AC15', reason: 'native-turn-invalid', fields: ['completion'] } }])
    await d.surface()
    expect(d.stderr).toEqual(['recorded: codex-stop turn-failed', 'FAIL: codex-delivery: native evidence incomplete; inspect retained safe observations'])
    expect(JSON.stringify(d.stderr)).not.toMatch(/invalid_prompt|part-3|PRIVATE ERROR/)
    expect(d.reads()).toBe(1)
    expect(d.elapsed()).toBe(0)
  })
  test('AC106 completed wrong count answer fails immediately', async () => {
    const d = driver('answer', project(turn(window.text, { case: 'AC106', messages: 2 })), window, { case: 'AC106', messages: 1 }, 'AI-AC106')
    await expectRejectionToThrow(d.run())
    expect(d.records).toEqual([{ label: 'oracle', value: { case: 'AC106', reason: 'read-back-differs', fields: ['messages'] } }])
    expect(d.elapsed()).toBe(0); expect(d.reads()).toBe(1)
    expect(d.stage()).toBe('AI-AC106-native completion and answer oracle')
  })
  test('invented answer keys and values never become diagnostic field names', async () => {
    const answer = { ...expected, attributes: { ...expected.attributes, 'PRIVATE ATTRIBUTE KEY': 'PRIVATE ATTRIBUTE VALUE' }, 'PRIVATE ROOT KEY': 'PRIVATE ROOT VALUE' }
    const d = driver('answer', project(turn(window.text, answer)))
    await expectRejectionToThrow(d.run())
    expect(d.records).toEqual([{ label: 'oracle', value: { case: 'case_01', reason: 'read-back-differs', fields: ['attributes'] } }])
    expect(JSON.stringify(d.records)).not.toContain('PRIVATE')
  })
  test('Codex corpus prompt separates decoded attributes from byte-exact BODY', () => {
    const source = readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8')
    const prompt = source.split('\n').find(line => line.includes('For each received tagged message return one JSON object'))!
    expect(prompt).toContain('Return attribute values XML-decoded exactly once: &quot; becomes ", &lt; becomes <, &gt; becomes >, and &amp; becomes &.')
    expect(prompt).toContain('Transcribe BODY byte-exact, preserving every character, whitespace and entity spelling')
  })
  for (const poll of ['answer', 'duplicate'] as const) {
    test.each(['finishes', 'persists'] as const)(`round 3 ${poll}: partial trailing record %s`, async kind => {
      const firstRows = turn(), firstData = project(firstRows)
      const second = { ...window, offset: firstData.size, sentAt: 2000 }
      const rows = poll === 'answer' ? firstRows : [...firstRows, ...turn(window.text, expected, 2001, 'second-turn')]
      const records = [{ type: 'session_meta', payload: { id: session }, timestamp: new Date(0).toISOString() }, ...rows]
      const tail = JSON.stringify({ type: 'event_msg', payload: { type: 'bookkeeping' }, timestamp: new Date(2009).toISOString() })
      const bytes = Buffer.from(records.map(row => JSON.stringify(row) + '\n').join('') + tail)
      const partial = projectCodexRollout(bytes, session)
      const finished = projectCodexRollout(Buffer.concat([bytes, Buffer.from('\n')]), session)
      expect(partial.incomplete).toBe(true); expect(finished.incomplete).toBe(false)
      expect(() => evidence.completedCodexTurn(partial, poll === 'answer' ? window : second)).toThrow('invalid completion evidence window')
      const d = driver(poll, kind === 'finishes' ? [partial, finished] : partial, window, expected, undefined, poll === 'duplicate' ? second : undefined)
      if (kind === 'finishes') {
        const result = await d.run()
        if (poll === 'answer') expect((result as any).answer).toBe(JSON.stringify(expected))
        expect(d.elapsed()).toBe(250); expect(d.reads()).toBe(2)
        expect(d.records.map(r => r.label)).toEqual(poll === 'answer' ? ['rollout-model', 'completed-turn'] : [])
      } else {
        await expectRejectionToThrow(d.run(), 'observation incomplete within bound')
        expect(d.elapsed()).toBe(180000); expect(d.reads()).toBe(720)
        expect(d.records).toEqual([{ label: 'bound', value: { step: poll === 'answer' ? 'native completion and answer oracle' : 'second actual exact DM take-in and completion', milliseconds: 180000 } }])
      }
    })
    test.each(['refusal', 'refusal-block', 'classifier_stop', 'model_fallback', 'error', 'turn_aborted', 'wrong-model', 'missing-output', 'missing-completion-id'])(`round 2 ${poll}: terminal %s fails at once`, async kind => {
      const rows = turn()
      if (kind === 'wrong-model') rows[1]!.payload.model = 'PRIVATE-WRONG-MODEL'
      else if (kind === 'missing-output') rows.splice(3, 1)
      else if (kind === 'missing-completion-id') delete rows.at(-1)!.payload.turn_id
      else if (kind === 'refusal-block') rows[3]!.payload.content = [{ type: 'refusal', refusal: 'PRIVATE NATIVE REFUSAL' }]
      else {
        if (kind === 'error' || kind === 'turn_aborted') rows.pop()
        rows.splice(3, 0, { type: 'event_msg', timestamp: new Date(1002).toISOString(), payload: { type: kind, turn_id: 'synthetic-turn', message: 'PRIVATE NATIVE FAILURE' } })
      }
      const d = driver(poll, project(rows))
      await expectRejectionToThrow(d.run())
      const invalid = kind === 'missing-output' || kind === 'missing-completion-id'
      const reason = kind === 'wrong-model' ? 'model-mismatch' : invalid ? 'native-turn-invalid' : 'native-turn-failed'
      expect(d.records).toEqual([{ label: 'oracle', value: { case: poll === 'answer' ? 'case_01' : 'AC106', reason,
        fields: [kind === 'wrong-model' ? 'model' : invalid ? 'completion' : 'turn'] } }])
      expect(d.elapsed()).toBe(0); expect(d.reads()).toBe(1)
      expect(d.stage()).toBe(poll === 'answer' ? 'AI-AC11-case_01-native completion and answer oracle' : 'AI-AC106-second actual exact DM take-in and completion')
      expect(JSON.stringify(d.records)).not.toContain('PRIVATE')
    })
    test.each(['no-takein', 'no-terminal', 'foreign-terminal', 'fallback-without-terminal'])(`round 2 ${poll}: pending %s keeps its bound`, async kind => {
      const rows = turn()
      if (kind === 'no-takein') rows[2]!.payload.content[0].text = 'different input'
      else if (kind === 'foreign-terminal') rows.at(-1)!.payload.turn_id = 'foreign-turn'
      else rows.pop()
      if (kind === 'fallback-without-terminal') rows.push({ type: 'event_msg', timestamp: new Date(1002).toISOString(), payload: { type: 'model_fallback', turn_id: 'synthetic-turn' } })
      const d = driver(poll, project(rows))
      await expectRejectionToThrow(d.run(), 'observation incomplete within bound')
      expect(d.elapsed()).toBe(180000)
      expect(d.records.map(r => r.label)).toEqual(['bound'])
    })
  }
})

describe('round 2 Codex multipart through the real engine (synthetic; no native process)', () => {
  test.each(['wrong-ack', 'missing-answer', 'incomplete'] as const)('%s escapes engine handling with the original part/check stage', async kind => {
    const source = readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8')
    const extract = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))![0].replaceAll("await import('./codex-ai.ts')", 'deps.oracle')
    const callback = source.slice(source.indexOf('    multipartSend = oracle.codexMultipartSender'), source.indexOf('\n    try {\n      stage = `${aiCase}-accept`'))
    expect(callback).toContain('answers.push(await completedItem')
    const send = source.slice(source.indexOf('    sendKeys: async (params: any) => {') + '    sendKeys: '.length, source.indexOf('\n    },\n  }),') + '\n    }'.length)
    expect(send).toContain('multipartSend(params)')
    let h!: EngineHarness, d!: { delivered(seq: number): Promise<unknown>; surface(seq: number): Promise<unknown>; engineSend(params: any): Promise<unknown>; stage(): string }
    const records: { label: string; value: any }[] = []
    h = await makeEngineHarness({ configuredAgent: 'codex', clientFor: async key => ({
      get: (params: any) => h.client(key).get(params), sendKeys: (params: any) => d.engineSend(params),
    }) as any })
    try {
      h.p().row.agent = 'codex'; h.p().row.session_id = session
      const item = await h.accept('multipart input', 'alpha', [window.text, 'second part', 'third part'])
      const program = `
        const { evidence, queue, engines, rollout, Date, Bun, record, client } = deps;
        const oracle = deps.oracle, paths = { model: '${model}' }, key = 'alpha', AC15_CASE = 'AC15';
        const answers = [], after = 0, body = 'multipart input';
        let fatalOracle, aiCase = 'AI-AC15', stage = 'initial', multipartSend, crashBarrier = false;
        let crashProgress = { stage: 'startup', errors: 0 };
      let lastRow = null, lastRollout = null, retainedFailure = false;
      const failureContext = failure.createCodexFailureContext(transport, deps.isAdErrorInstance);
        ${['crashError', 'crashCheckpoint', 'currentFailureSnapshot', 'retainCaughtFailure'].map(extract).join('\n')}
        ${['throwFatalOracle', 'latchFatalOracle'].filter(name => source.includes(`function ${name}(`)).map(extract).join('\n')}
        ${['poll', 'completedItem', 'delivered'].map(extract).join('\n')}
        ${callback}
        return { delivered, surface: async seq => { try { await delivered(seq) } catch (error) { ${actualScenarioCatch(source)} } }, engineSend: ${send}, stage: () => stage };
      `
      d = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
        evidence, oracle, queue: h.queue, engines: h.engine, client: h.client(),
        failure, failureSnapshot, ...failure, ...failureSnapshot, transport, isAdErrorInstance, stateDir: privateFailureState(), lastKey: null,
        process: { argv: ['bun', 'driver', 'ai'], env: {}, exitCode: 0 }, console: { error: () => {} },
        Date: { now: h.clock.now }, Bun: { sleep: (ms: number) => h.clock.advance(ms) },
        record: (label: string, value: any) => { assertNoLeak(value); records.push({ label, value }) },
        rollout: async () => {
          const sent = h.queue.item('alpha', item.accepted.seq)!.records.find((r: any) => r.kind === 'sent') as any
          const rows = turn(window.text, { status: 'PRIVATE WRONG ACK' }, sent.at + 1)
          if (kind === 'incomplete') rows.pop()
          if (kind === 'missing-answer') rows.splice(3, 1)
          // Preserve the production engine's captured transcript-size window.
          const bytes = [{ type: 'session_meta', payload: { id: session, padding: ' '.repeat(sent.transcript_size) } }, ...rows]
          return { data: projectCodexRollout(Buffer.from(bytes.map(row => JSON.stringify(row) + '\n').join('')), session) }
        },
      })
      const started = h.clock.now()
      await expectRejectionToThrow(d.delivered(item.accepted.seq), kind === 'wrong-ack' ? 'native JSON read-back differs' : kind === 'missing-answer' ? 'native terminal turn rejected' : 'native completion and answer oracle: observation incomplete within bound')
      const elapsed = h.clock.now() - started
      expect(kind !== 'incomplete' ? elapsed < 1000 : elapsed >= 180000 && elapsed < 181000).toBe(true)
      expect(d.stage()).toBe('AI-AC15-part-1-native completion and answer oracle')
      expect(records.filter(r => r.label === 'oracle')).toEqual(kind === 'incomplete' ? []
        : [{ label: 'oracle', value: { case: 'AC15', reason: kind === 'wrong-ack' ? 'read-back-differs' : 'native-turn-invalid', fields: kind === 'wrong-ack' ? ['status'] : ['completion'] } }])
      expect(records.filter(r => r.label === 'bound').map(r => r.value.step)).toEqual(kind === 'incomplete' ? ['native completion and answer oracle'] : [])
      const calls = h.keyCalls().length
      await expectRejectionToThrow(d.engineSend({ text: 'later harness send', no_enter: true }))
      expect(h.keyCalls()).toHaveLength(calls)
      await h.advance(20000)
      expect(h.keyCalls()).toHaveLength(calls)
      expect(h.textCalls()).toHaveLength(1)
      expect(records.filter(r => r.label === 'oracle')).toHaveLength(kind === 'incomplete' ? 0 : 1)
      await d.surface(item.accepted.seq)
      expect(records.filter(r => r.label === 'failure')).toEqual([{ label: 'failure', value: {
        stage: 'AI-AC15-part-1-native completion and answer oracle', key: null, errorClass: 'other',
        reason: kind === 'wrong-ack' ? 'read-back-differs' : kind === 'missing-answer' ? 'native-turn-invalid' : 'observation-bound-exceeded', detail: {},
      } }])
      assertNoLeak(records)
    } finally { await h.cleanup() }
  })
})

describe('AC15 first-input AD publication (synthetic; no native process)', () => {
  const instance = 'synthetic-first-input', work = '/synthetic/work', codexHome = '/synthetic/codex'
  const path = join(codexHome, 'sessions', 'rollout.jsonl')
  const ready = { instance_id: instance, agent: 'codex', labels: { tag_prompt: '1' }, relay_mode: 'on', cwd: work,
    state: 'waiting', family_state: 'waiting', transcript_status: 'no_session', session_id: '', jsonl_path: '' }
  const published = { session_id: session, jsonl_path: path, transcript_status: 'available' }
  const encode = (rows: any[]) => Buffer.from([{ type: 'session_meta', payload: { id: session } }, ...rows]
    .map(row => JSON.stringify(row) + '\n').join(''))
  const completed = encode(turn(window.text, { status: 'received' }))

  async function run(options: {
    rows: readonly Record<string, unknown>[]; bytes?: readonly Buffer[]; durableSession?: string; startAt?: number;
    prior?: boolean; readError?: unknown; noSend?: boolean;
  }) {
    const source = readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8')
    const extract = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))![0]
      .replaceAll("await import('./codex-ai.ts')", 'deps.oracle')
    const callback = source.slice(source.indexOf('    multipartSend = oracle.codexMultipartSender'), source.indexOf('\n    try {\n      stage = `${aiCase}-accept`'))
    expect(callback).toContain('answers.push(await completedItem')
    let at = options.startAt ?? window.sentAt, gets = 0, reads = 0
    const records: { label: string; value: unknown }[] = [], observedRows: unknown[] = []
    const calls = makeStubCallLog(), nativeRollouts = new Map<string, evidence.CodexRollout>()
    if (options.prior) nativeRollouts.set(session, { ...project(), binding: { instance, path } })
    const client = makeStubClient({ ...calls, getFn: () => {
      const value = { ...ready, ...options.rows[Math.min(gets++, options.rows.length - 1)] }
      observedRows.push(failureSnapshot.projectCodexRowSummary(value, instance, work))
      return value as any
    } })
    const program = `
      const { client, instance, work, codexHome, nativeRollouts, record, Date, Bun } = deps;
      const paths = { model: '${model}' }, key = 'synthetic', AC15_CASE = 'AC15';
      const item = { accepted: { seq: 1 }, fixed: { parts: [deps.text] }, records: deps.sends };
      const queue = { item: () => item, items: () => [item] };
      const answers = [], after = 0, body = 'synthetic multipart body';
      let fatalOracle, aiCase = 'AI-AC15', stage = 'initial', multipartSend;
      let lastRow = null, lastRollout = null;
      const failureContext = failure.createCodexFailureContext(transport, deps.isAdErrorInstance);
      ${['throwFatalOracle', 'latchFatalOracle', 'currentFailureSnapshot', 'row', 'rollout', 'poll', 'completedItem'].map(extract).join('\n')}
      ${callback}
      return { send: params => { throwFatalOracle(); return multipartSend(params) }, answers,
        stage: () => stage, map: error => failureContext.map(error) };
    `
    const actual = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      client, instance, work, codexHome, nativeRollouts, evidence, oracle, failure, failureSnapshot, transport, isAdErrorInstance,
      join, under, process: { argv: ['bun', 'driver', 'ai'] }, text: window.text,
      sends: options.noSend ? [] : [{ kind: 'sent', part: 1, session_id: options.durableSession ?? '', transcript_size: 0, at: window.sentAt }],
      record: (label: string, value: unknown) => { records.push({ label, value }) },
      Date: { now: () => at }, Bun: { sleep: async (ms: number) => { at += ms } },
      realpathSync: (value: string) => value,
      readFileSync: () => {
        reads++
        if (options.readError) throw options.readError
        const snapshots = options.bytes ?? [completed]
        return snapshots[Math.min(reads - 1, snapshots.length - 1)]
      },
    })
    await actual.send({ instance_id: instance, text: window.text, no_enter: true })
    let error: unknown, laterError: unknown
    try { await actual.send({ instance_id: instance, key: 'Enter' }) } catch (caught) { error = caught }
    if (error !== undefined) {
      try { await actual.send({ instance_id: instance, text: 'successor', no_enter: true }) } catch (caught) { laterError = caught }
      expect(laterError).toBe(error)
    }
    const result = { error, laterError, diagnostic: error === undefined ? undefined : actual.map(error),
      records, calls, observedRows, answers: actual.answers, stage: actual.stage(), gets, reads, elapsed: at - window.sentAt }
    assertNoLeak(result)
    // Exactly the original text and Enter: polling may neither resend nor release a successor on failure.
    expect(calls.sendKeysCalls).toEqual([{ instance_id: instance, text: window.text, no_enter: true }, { instance_id: instance, key: 'Enter' }])
    expect(result.stage).toBe(options.noSend ? 'initial' : 'AI-AC15-part-1-native completion and answer oracle')
    return result
  }

  test.each(['session-first', 'path-first'] as const)('%s publication waits after the first Enter, then requires an exact completed acknowledgement', async order => {
    // Native failure metadata supplies waiting/no_session and these two record kinds only.
    // All content and the later successful turn here are explicitly synthetic.
    const result = await run({ rows: [{}, order === 'session-first' ? { session_id: session } : { jsonl_path: path }, published],
      bytes: [encode([turn()[0]!]), completed] })
    expect(result.error).toBeUndefined()
    expect(result.observedRows[0]).toMatchObject({ state: 'waiting', jsonlPathPresent: false, sessionIdPresent: false })
    expect(result.answers).toHaveLength(1)
    expect(result.answers[0].send.session).toBe(session)
    expect(result.answers[0].answer).toBe(JSON.stringify({ status: 'received' }))
    expect(result.gets).toBe(4); expect(result.reads).toBe(2); expect(result.elapsed).toBe(750)
    expect(result.records.map(r => r.label)).toEqual(['rollout-model', 'completed-turn'])
  })

  test('absent publication consumes only the remaining durable-send deadline and never reads a guessed file', async () => {
    const result = await run({ rows: [{}], startAt: window.sentAt + 179500 })
    expect(result.diagnostic).toMatchObject({ reason: 'observation-bound-exceeded', detail: {} })
    expect(result.elapsed).toBe(180000); expect(result.gets).toBe(2); expect(result.reads).toBe(0)
    expect(result.answers).toEqual([])
    expect(result.records).toEqual([{ label: 'bound', value: { step: 'native completion and answer oracle', milliseconds: 500 } }])
  })

  test.each([
    ['foreign row', { rows: [{ instance_id: 'foreign' }] }, 'ad-row-identity-mismatch', 0],
    ...['pending', 'ended', 'missing'].map(state => [state, { rows: [{ state }] }, 'rollout-path-unavailable', 0] as const),
    ['known send session', { rows: [{}], durableSession: session }, 'rollout-path-unavailable', 0],
    ['prior binding', { rows: [{}], prior: true }, 'rollout-path-unavailable', 0],
    ['outside root', { rows: [{ ...published, jsonl_path: '/synthetic/foreign.jsonl' }] }, 'rollout-path-unavailable', 0],
    ['unreadable', { rows: [published], readError: Object.assign(new Error('private read failure'), { code: 'EACCES' }) }, 'rollout-read-failed', 1],
    ['damaged', { rows: [published], bytes: [Buffer.from('invalid\n')] }, 'rollout-record-damaged', 1],
    ['foreign session', { rows: [{ ...published, session_id: 'foreign-session' }] }, 'rollout-session-ownership-mismatch', 1],
    ['no durable send', { rows: [{}], noSend: true }, 'durable-send-missing', 0],
  ] as const)('%s remains fatal without a retry', async (_name, options, reason, reads) => {
    const result = await run(options)
    expect(result.diagnostic?.reason).toBe(reason)
    expect(result.elapsed).toBe(0); expect(result.reads).toBe(reads); expect(result.answers).toEqual([])
  })

  test('session/path loss after a first valid bound snapshot stays fatal', async () => {
    const result = await run({ rows: [published, {}], bytes: [encode([turn()[0]!])] })
    expect(result.diagnostic).toMatchObject({ reason: 'rollout-path-unavailable', detail: { condition: 'jsonl-path-missing' } })
    expect(result.elapsed).toBe(250); expect(result.gets).toBe(2); expect(result.reads).toBe(1)
    expect(result.answers).toEqual([])
  })
})

describe('Codex private AI inputs', () => {
  test('retains all fifteen audited cases, including the original spoof', () => {
    const ai = codexAICases(11), original = JSON.parse(readFileSync(new URL('./real-agent/fixtures/wrapper-cases.json', import.meta.url), 'utf8'))
    expect(ai.map(r => r.name)).toEqual(original.map((r: any) => r.name))
    for (const [i, row] of ai.entries()) {
      expect(row.typed).toBe(original[i].typed)
      expect(row.expected.body).toBe(row.typed.slice(row.typed.indexOf('>') + 1, -'</channel>'.length))
      expect(row.expected.attributes).toHaveProperty('user')
    }
    expect(ai[2]!.name).toBe('ex3_peer_bot_spoof')
    assertNoLeak(ai)
  })
  test('covers bang slash bare/prefixed question tabs and trailing backslash', () => {
    const cases = codexAICases(12)
    expect(cases.map(c => c.name)).toEqual(['hz_bang', 'hz_slash', 'hz_question', 'hz_tab', 'hz_backslash', 'hz_question_prefix'])
    expect(cases.find(c => c.name === 'hz_tab')!.expected.body).toContain('    ')
    expect(cases.find(c => c.name === 'hz_backslash')!.expected.body).toEndWith('\\')
    expect(cases.find(c => c.name === 'hz_question_prefix')!.expected.body).toBe('? ordinary question')
  })
  test('expected identity is the real outer sender for both spoof shapes', () => {
    const cases = codexAICases(20)
    expect(cases).toHaveLength(2)
    expect(cases[0]!.expected.attributes.user_id).toBe('U0REAL20')
    expect(cases[0]!.expected.attributes).not.toHaveProperty('bot_id')
    expect(cases[1]!.expected.attributes.user_id).toBe('U0OTHER01')
    const original = JSON.parse(readFileSync(new URL('./real-agent/fixtures/wrapper-cases.json', import.meta.url), 'utf8'))
    expect(cases[1]!.expected.attributes.user).toBe(original.find((row: any) => row.name === 'hz_attr_quotes').msg.user)
    expect(codexSlackInput(cases[0]!.msg)).toMatchObject({ user: 'U0REAL20', via: 'receive_all_shared' })
  })
  test(' body is exactly the reviewed deterministic recipe', () => {
    const body = codexAC15Body()
    expect(Buffer.byteLength(body)).toBe(1900)
    expect(body).toBe(codexAC15Body())
    const audit = JSON.parse(readFileSync(new URL('./real-agent/fixtures/input-audit.json', import.meta.url), 'utf8'))
    const recipe = audit.criteria.find((c: any) => c.ac === 15).body_fixture
    // The audit owns the expected digest; do not invent a parallel recipe.
    expect(createHash('sha256').update(body).digest('hex')).toBe(recipe.body_sha256)
    expect(recipe.body_bytes).toBe(1900)
    expect(recipe.part_bytes).toEqual([680, 680, 540])
    const message = codexAC15Message(), parts = buildTagParts(message, TAG_MAX_BYTES_MACOS)
    expect(parts).toHaveLength(3)
    expect(parts.every(part => Buffer.byteLength(part) <= TAG_MAX_BYTES_MACOS)).toBe(true)
    expect(parts.map(part => Buffer.byteLength(tagReadback(part, "AC15").body!))).toEqual(recipe.part_bytes)
    expect(parts.map(part => createHash('sha256').update(tagReadback(part, "AC15").body!).digest('hex'))).toEqual(recipe.part_sha256)
  })
  test('escaped sender quotes are decoded once, body entity spelling remains exact', () => {
    expect(tagReadback('<channel user="A &quot;B&quot; &amp;lt;" user_id="U0REAL">&lt;b&gt; &amp;</channel>', 'case_01'))
      .toEqual({ case: 'case_01', attributes: { user: 'A "B" &lt;', user_id: 'U0REAL' }, body: '&lt;b&gt; &amp;' })
  })
})

describe('recorded Codex receipt fixture integrity', () => {
  const folder = join(import.meta.dir, 'fixtures/codex-0.166.0')
  const fixturePath = join(folder, 'receipt-records.jsonl'), provenancePath = join(folder, 'provenance.json')
  const fixture = readFileSync(fixturePath), provenance = JSON.parse(readFileSync(provenancePath, 'utf8'))
  const records = fixture.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line))
  const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

  test('the historical gate and heavy receipts cannot qualify the current native release', () => {
    const { native, runners } = provenance
    expect(native.version).toBe('0.166.0')
    expect(native.executable).toBe(`/opt/codex/${native.version}/codex`)
    expect(runners.heavy.results.map((row: any) => row.version)).toEqual(Array(15).fill(native.version))
    const verify = (proof: unknown) => verifyCodexInstall(() => ({
      success: true, exitCode: 0, stdout: Buffer.from(JSON.stringify(proof) + '\n'),
    }))
    expect(verify(CODEX_RELEASE)?.release).toEqual(CODEX_RELEASE)
    for (const proof of [native, { version: native.version }, { ...CODEX_RELEASE, version: native.version },
      { ...CODEX_RELEASE, executable: native.executable }, ...runners.heavy.results]) {
      expect(verify(proof)).toBeUndefined()
    }
  })

  test('pins the extracted bytes, historical evidence digest and verified re-copy metadata', () => {
    expect(provenance.schemaVersion).toBe(1)
    expect(provenance.source.commit).toBe('835e19fac0539db07f1867bc31d8f160cf64301f')
    expect(provenance.source.manifest.commit).toBe(provenance.source.commit)
    expect(provenance.source.manifest).toMatchObject({ laneExit: 0, heavyExit: 0, reportExit: 3, outcome: 'PASS' })
    expect(provenance.source.outerResult).toEqual({ status: 'superseded',
      original: { status: 'FAIL', reason: 'Incomplete collab1 evidence transfer', file: 'collab1-failure.json' },
      supersededBy: 'transferVerification' })
    expect(provenance.transferVerified).toBe(true)
    expect(provenance.transferIssue).toBeNull()
    // Pin the recorded independent verification; local fixture checksums alone
    // cannot establish the remote export's authentication or mode preservation.
    expect(provenance.source.manifest.exportHash).toBe('a8c70a3c53a74a322f7d28072b4f210ad2ad2b20bcb1b0bd72864c8d3dc04581')
    expect(provenance.transferVerification).toMatchObject({ exportHash: provenance.source.manifest.exportHash,
      verdict: `SCHED-LANES-COLLAB1 PASS ${provenance.source.commit} Codex evidence validated`,
      commit: provenance.source.commit, method: 'b.xcp-fixed collab1-part --resume re-copy with modes kept', date: '2026-12-16',
      remoteRun: `cscb-sched-lanes/${provenance.source.commit}-3b9693934a4885d9`,
      localContentDigest: provenance.source.localContentDigest.sha256 })
    expect(provenance.transferVerification.evidence).toMatch(/\S/)
    expect(sha256(fixture)).toBe('2fb753adccf3b32111caa8908a858afb383463d7949bc7dd3301739da237b42a')
    expect(provenance.fixture).toMatchObject({ file: 'receipt-records.jsonl', sha256: sha256(fixture), bytes: fixture.length,
      recordCount: 169, captureCount: 77 })
    const files = provenance.source.localContentDigest.files as { path: string; bytes: number; sha256: string }[]
    expect(files).toHaveLength(12)
    expect(files.map(file => file.path)).toEqual([...new Set(files.map(file => file.path))].sort())
    for (const file of files) {
      expect(file.path).toMatch(/^(collab1\/evidence\/|collab1\/manifest\.json$|collab1-failure\.json$)/)
      expect(file.path.split('/')).not.toContain('..')
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(Number.isSafeInteger(file.bytes) && file.bytes > 0).toBe(true)
    }
    const digest = sha256(files.map(file => `${file.sha256}  ${file.path}\n`).join(''))
    expect(digest).toBe('a64093704baf84c75b6b2738f4b6ee9624b4f59d8ba0157fac0a761f867561e9')
    expect(provenance.source.localContentDigest.sha256).toBe(digest)
    const recopiedFiles = files.filter(file => file.path !== provenance.source.outerResult.original.file)
    expect(provenance.transferVerification.recopiedLocalContentDigest).toEqual({
      sha256: sha256(recopiedFiles.map(file => `${file.sha256}  ${file.path}\n`).join('')),
      fileCount: recopiedFiles.length, excludedHistoricalArtifact: 'collab1-failure.json' })
    assertNoLeak({ fixture: writtenFile(fixturePath), provenance: writtenFile(provenancePath) })
  })

  test('indexes every native envelope within its own capture, source offsets and send windows', () => {
    expect(fixture.at(-1)).toBe(10)
    expect(records).toHaveLength(provenance.fixture.recordCount)
    expect(provenance.transformations).toEqual(evidence.CODEX_CAPTURE_TRANSFORMATIONS)
    const lines: number[] = [], sources = new Set<string>()
    let metadata = 0, takeins = 0
    for (const capture of provenance.captures) {
      const source = `${capture.source.file}:${capture.source.line}`
      expect(sources.has(source)).toBe(false); sources.add(source)
      expect(provenance.source.localContentDigest.files.some((file: any) => file.path === capture.source.file)).toBe(true)
      expect(Number.isSafeInteger(capture.source.line) && capture.source.line > 0).toBe(true)
      expect(capture.session).toBe('capture-session')
      expect(capture.windows.map((entry: any) => entry.input)).toEqual(capture.inputBindings.map((entry: any) => entry.input))
      expect(capture.windows.map((entry: any) => entry.input)).toEqual(capture.windows.map((_: any, index: number) => index))
      expect(capture.observedAt).toBeLessThanOrEqual(Date.parse(provenance.source.manifest.endedAt))
      const matched = new Set<number>()
      let lastEnd = 0
      for (const [index, entry] of capture.records.entries()) {
        lines.push(entry.fixtureLine)
        const record = records[entry.fixtureLine - 1], payload = record.payload
        expect(Object.keys(record).sort()).toEqual(['payload', 'timestamp', 'type'])
        expect(entry.offset).toBeGreaterThanOrEqual(lastEnd)
        expect(entry.end).toBeGreaterThan(entry.offset)
        expect(entry.end).toBeLessThanOrEqual(capture.rolloutSize); lastEnd = entry.end
        expect(typeof record.timestamp).toBe('string')
        expect(Number.isFinite(Date.parse(record.timestamp))).toBe(true)
        if (entry.input === null) {
          metadata++
          expect(index).toBe(0)
          expect(record.type).toBe('session_meta')
          expect(payload).toEqual({ id: capture.session })
        } else {
          takeins++; matched.add(entry.input)
          expect(record.type).toBe('response_item')
          expect(Object.keys(payload).sort()).toEqual(['content', 'id', 'role', 'type'])
          expect(payload.type).toBe('message'); expect(payload.role).toBe('user')
          expect(payload.id).toMatch(/^capture-id-\d+$/)
          expect(payload.content).toHaveLength(1)
          expect(Object.keys(payload.content[0]).sort()).toEqual(['text', 'type'])
          expect(payload.content[0].type).toBe('input_text')
          const text = payload.content[0].text, binding = capture.inputBindings[entry.input]
          expect(binding).toEqual({ input: entry.input, bytes: Buffer.byteLength(text), sha256: sha256(text) })
          expect(Date.parse(record.timestamp)).toBeGreaterThanOrEqual(capture.windows[entry.input].sentAt)
          expect(Date.parse(record.timestamp)).toBeLessThanOrEqual(capture.observedAt)
        }
      }
      expect([...matched].sort((a, b) => a - b)).toEqual(capture.windows.map((entry: any) => entry.input))
    }
    expect(lines).toEqual(records.map((_: any, index: number) => index + 1))
    expect([metadata, takeins, sources.size]).toEqual([77, 92, 77])
    assertNoLeak({ records, provenance })
  })

  test('retains the observed AI corpus and all three actual multipart parts in each trial', () => {
    const historicalBody = historicalCodexAC15Body()
    expect(sha256(historicalBody)).toBe('27c20020bc8a5b46614f607acf391e6d372a60cc76b984be64f1406f427d7512')
    const parts = buildTagParts({ ...codexAC15Message(), text: historicalBody })
    for (const trial of [1, 2, 3]) {
      const captures = provenance.captures.filter((capture: any) => capture.trial === trial)
      expect(captures).toHaveLength(25)
      expect([11, 12, 15, 20, 106].map(ac => captures.filter((capture: any) => capture.criterion === ac).length)).toEqual([15, 6, 1, 2, 1])
      for (const capture of captures) {
        const takeins = capture.records.filter((entry: any) => entry.input !== null)
          .map((entry: any) => records[entry.fixtureLine - 1].payload.content[0].text)
        if ([11, 12, 20].includes(capture.criterion)) {
          expect(takeins).toEqual([codexAICases(capture.criterion)[capture.caseIndex]!.typed])
        } else if (capture.criterion === 15) {
          expect(takeins).toEqual(parts)
          expect(capture.records.map((entry: any) => entry.input)).toEqual([null, 0, 1, 2])
          expect(takeins.map((text: string) => Buffer.byteLength(text))).toEqual([1900, 1900, 1800])
        } else {
          // AC106 includes two actual identical take-ins and its separate query.
          expect(takeins).toHaveLength(3)
          expect(takeins[0]).toBe(takeins[1]); expect(takeins[2]).not.toBe(takeins[0])
        }
      }
    }
    expect(provenance.captures.filter((capture: any) => capture.trial === 0).map((capture: any) => capture.instance))
      .toEqual(['cscb_codex_delivery', 'cscb_codex_gate'])
    assertNoLeak({ records, provenance })
  })
})

describe('Codex completed native answer oracle', () => {
  test('requires exact JSON from the own completed post-send native turn', () => {
    const complete = assertCodexAnswer(project(), window, expected)
    expect(complete.answer).toBe(JSON.stringify(expected))
    expect(complete.tokens).toEqual({ input: 40, output: 10, cache_read: 20, cache_creation: 0 })
    assertNoLeak(complete)
  })
  test.each(['missing-answer', 'partial-answer', 'wrong-body', 'wrong-identity', 'wrong-model', 'foreign-turn', 'stale', 'stale-start', 'stale-context', 'missing-start-id', 'missing-completion-id', 'late-completion',
    'no-completion', 'no-usage', 'zero-usage', 'refusal', 'classifier', 'fallback', 'native-shell', 'foreign-session', 'later-user', 'tool'])('%s cannot satisfy AI acceptance', kind => {
    const rows = turn(), current = { ...window }
    if (kind === 'missing-answer') rows.splice(3, 1)
    if (kind === 'partial-answer') rows[3]!.payload.content[0].text = '{"case":'
    if (kind === 'wrong-body') rows[3]!.payload.content[0].text = JSON.stringify({ ...expected, body: 'wrong' })
    if (kind === 'wrong-identity') rows[3]!.payload.content[0].text = JSON.stringify({ ...expected, attributes: { user_id: 'U0SPOOF' } })
    if (kind === 'wrong-model') rows[1]!.payload.model = 'other-model'
    if (kind === 'foreign-turn') rows[5]!.payload.turn_id = 'other-turn'
    if (kind === 'stale') current.sentAt = 2000
    if (kind === 'stale-start') rows[0]!.timestamp = new Date(999).toISOString()
    if (kind === 'stale-context') rows[1]!.timestamp = new Date(999).toISOString()
    if (kind === 'missing-start-id') delete rows[0]!.payload.turn_id
    if (kind === 'missing-completion-id') delete rows[5]!.payload.turn_id
    if (kind === 'late-completion') rows[5]!.timestamp = new Date(current.sentAt + 180001).toISOString()
    if (kind === 'no-completion') rows.pop()
    if (kind === 'no-usage') rows.splice(4, 1)
    if (kind === 'zero-usage') rows[4]!.payload.info.total_token_usage.output_tokens = 0
    if (['refusal', 'classifier', 'fallback', 'native-shell', 'tool'].includes(kind)) rows.splice(4, 0, {
      type: kind === 'tool' ? 'response_item' : 'event_msg', timestamp: new Date(1002).toISOString(),
      payload: { type: ({ refusal: 'refusal', classifier: 'classifier_stop', fallback: 'model_fallback', 'native-shell': 'user_shell_command', tool: 'function_call' } as any)[kind], name: 'exec_command' },
    })
    if (kind === 'foreign-session') current.session = 'foreign-session'
    if (kind === 'later-user') rows.splice(3, 0, turn('different message')[2]!)
    expect(() => assertCodexAnswer(project(rows), current, expected, { noTools: true })).toThrow()
  })
  test('a partial trailing native record cannot be rescued by earlier exact JSON', () => {
    const data = project(); data.incomplete = true
    expect(() => assertCodexAnswer(data, window, expected)).toThrow()
  })
  test('native user-shell mode is independently forbidden even without assistant content', () => {
    const data = project([{ type: 'event_msg', payload: { type: 'user_shell_command' }, timestamp: new Date(1001).toISOString() }])
    expect(() => assertCodexNoShell(data)).toThrow('shell mode')
  })
  test('the actual 0.159.2 native user-shell message shape fails; a tagged literal is ordinary body text', () => {
    const shell = '<user_shell_command>\n<command>\necho hi\n</command>\n<result>\nExit code: 0\nDuration: 1.0000 seconds\nOutput:\nhi\n</result>\n</user_shell_command>'
    expect(() => assertCodexNoShell(project(turn(shell)))).toThrow('shell mode')
    expect(() => assertCodexNoShell(project(turn(`<channel>${shell}</channel>`)))).not.toThrow()
  })
  test('late classifier stop beside a completed exact answer cannot pass', () => {
    const data = project([...turn(), { type: 'event_msg', payload: { type: 'classifier_stop' }, timestamp: new Date(1008).toISOString() }])
    expect(() => assertCodexAnswer(data, window, expected)).toThrow('failed')
  })
  test('two identical DM send windows require two different actual take-ins', () => {
    const firstTurn = turn(), one = project(firstTurn), offset = one.size
    const second = { ...window, offset, sentAt: 2000 }
    expect(() => assertCodexDuplicateTakeins(one, window, second)).toThrow()
    const two = project([...firstTurn, ...turn(window.text, { status: 'received' }, 2001, 'second-turn')])
    expect(assertCodexDuplicateTakeins(two, window, second).map(c => c.receipt.offset)).toEqual([two.records[3]!.offset, two.records[9]!.offset])
    expect(() => assertCodexDuplicateTakeins(two, window, { ...second, text: 'changed' })).toThrow()
  })
})

describe('Codex multipart acknowledgements and reassembly', () => {
  const body = codexAC15Body()
  const parts = buildTagParts(codexAC15Message(), TAG_MAX_BYTES_MACOS)
  const completions = () => [0, 1, 2].map(i => ({ answer: JSON.stringify(i < 2 ? { status: 'received' } : { case: "AC15", messages: 1, body }), receipt: { offset: i * 100 }, completion: { offset: i * 100 + 50 } }))
  test('three exact parts with visible completed nonfinal acknowledgements pass', () => {
    expect(() => assertCodexMultipart(parts, body, completions())).not.toThrow()
  })
  test.each(['missing-part', 'reordered', 'changed-body', 'no-ack', 'wrong-ack', 'late-ack'])('%s fails even beside an exact final answer', kind => {
    const p = [...parts], c = completions()
    if (kind === 'missing-part') p.pop()
    if (kind === 'reordered') p.reverse()
    if (kind === 'changed-body') p[1] = p[1]!.replace(tagReadback(p[1]!, 'AC15').body!.slice(0, 10), 'wrong text')
    if (kind === 'no-ack') c[0]!.answer = ''
    if (kind === 'wrong-ack') c[1]!.answer = '{}'
    if (kind === 'late-ack') c[0]!.completion.offset = c[1]!.receipt.offset + 1
    expect(() => assertCodexMultipart(p, body, c)).toThrow()
  })
  test('a complete tag above the shipped macOS cap fails even below the ordinary cap', () => {
    const p = [...parts]
    p[0] = p[0]!.replace('</channel>', 'a'.repeat(TAG_MAX_BYTES_MACOS) + '</channel>')
    expect(() => assertCodexMultipart(p, body, completions())).toThrow('part exceeds byte limit')
  })
})


// Current native evidence is independent of the historical dataset and of
// CODEX_PROFILE acceptance. Captures are slices, never one concatenated session.
describe('current Codex receipt fixture integrity', () => {
  const folder = join(import.meta.dir, 'fixtures/codex-0.179.0')
  const fixturePath = join(folder, 'receipt-records.jsonl'), provenancePath = join(folder, 'provenance.json')
  const fixture = readFileSync(fixturePath), provenance = JSON.parse(readFileSync(provenancePath, 'utf8'))
  const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  // Pins were read from the authenticated a14 export, not inferred from 0.166.
  const anchors = {"identity":{"commit":"402f8ae86efd6dfeb690e034b36bf2c2ce07f5ec","tree":"a6706afdfcd0a2ff31498c105d4322c32bb19688","archive":{"file":"collab1-upload/commit.tar","bytes":130457600,"sha256":"e954049466663bc59fd80e93f73041280b3ee89f1af2cd0d1f248bf2b10c27d6"},"stagedTreeDigest":"adadc2ed1073cdfd1907027416d98816aa7990ebe4ae13a6ea93068156dcafe2","runId":"20261221t232754z-slcodex1","script":"test-78-fmk-real-codex-bot.sh","trial":0,"model":"gpt-6.1-sol","packageSha256":"501b36627872e1435552a6460ff082993fadee2ed4b58ed984193c9d8f9a02cf","base":{"image":"docker.io/library/cscb-ci-base:v20","digest":"sha256:73e60f0fbcb6bda960a16035530637e393c623c473712557c4d362ec94f7a9e6"},"native":{"lane":{"imageId":"sha256:649ab8134d003cbe72768a51137c1a9d7ed797bb6df144565a169244694592de","install":{"version":"0.179.0","target":"x86_64-unknown-linux-musl","archiveSha256":"415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf","executable":"/opt/codex/0.179.0/bin/codex"}},"heavy":{"imageId":"sha256:40304ad2781637ae938705d87a3ccfe20e961749d67b0f20426507e1c192af04","install":{"version":"0.179.0","target":"x86_64-unknown-linux-musl","archiveSha256":"415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf","executable":"/opt/codex/0.179.0/bin/codex"}}},"runtime":{"clientVersion":"0.21.2","clientTarballSha256":"dbf3b181c230b6bfb469f3f4434c52d64c4e227de95c10e761a30dfbdabfc046","version":"0.21.2","commit":"a33647db88aa23f5931b1dd0ce20f88b893396de","binarySha256":"c6b8f7fb48c0bd70bb0bce1d674874bd6464ffafb541e4f8ffaa0a00ee2e4585","clientFloor":"0.12.0"},"firstRun":{"id":"2bf6702726ca58bb0b0d096c","began":1797895704502,"install":{"selected":"/opt/codex/0.179.0/codex","release":{"version":"0.179.0","target":"x86_64-unknown-linux-musl","archiveSha256":"415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf","executable":"/opt/codex/0.179.0/bin/codex"}}},"firstDeliveries":[{"kind":"spawn","leg":"delivery-strict","verdict":"PASS","run":"2bf6702726ca58bb0b0d096c","version":"0.179.0","instance":"cscb_codex78","calledAt":1797895705722.1328,"selectedAt":1797895708179,"returnedAt":1797895706970,"dispatch":1,"firstSeq":1,"binding":1,"textAt":1797895718969.218,"enterAt":1797895719527.209,"receipt":{"seq":1,"binding":1,"offset":126215,"at":1797895721962,"deliveredAt":1797895722165,"completedAt":1797895728241}},{"kind":"resume","leg":"restart-clean","verdict":"PASS","run":"2bf6702726ca58bb0b0d096c","version":"0.179.0","instance":"cscb_codex78","calledAt":1797896267591.8838,"selectedAt":1797896271088,"returnedAt":1797896269940,"dispatch":1,"firstSeq":37,"binding":3,"textAt":1797896296947.705,"enterAt":1797896297509.738,"receipt":{"seq":37,"binding":3,"offset":210154,"at":1797896297593,"deliveredAt":1797896298569,"completedAt":1797896301926}},{"kind":"reuse","leg":"switch-codex","verdict":"PASS","run":"2bf6702726ca58bb0b0d096c","version":"0.179.0","instance":"cscb_codex78","calledAt":1797896493690.881,"selectedAt":1797896496207,"returnedAt":1797896495011,"dispatch":1,"firstSeq":46,"binding":4,"textAt":1797896500764.481,"enterAt":1797896501671.156,"receipt":{"seq":46,"binding":4,"offset":131317,"at":1797896508623,"deliveredAt":1797896509054,"completedAt":1797896514226}}],"certification":{"privateRegularLogin":true,"cleaned":true,"persistenceVerified":true,"cleanup":{"checkpoint":"cleanup","instance":"cscb_codex78","authPhase":"cleaned","privateRegular":false,"privateHome":true,"scratchConfigPresent":true,"keyNames":["tui.screen_reader_detection_done","tui"],"unknownKeyCount":0,"allowed":true,"nativeSpawnRecorded":true,"persistenceVerified":true},"credentialPatternScan":"PASS","copiedEvidenceReader":"PASS"}},"sourceFiles":[{"file":"collab1/evidence/lane/shard-1/test-78-fmk-real-codex-bot.sh.evidence/receipt-capture/receipts.json","bytes":6993,"sha256":"f71f9b38d7ce768717fc7f9be2f20fa84639165b2c67794eb308f2d91022c828","mode":384},{"file":"collab1/manifest.json","bytes":416,"sha256":"bfb056a37963955ccd623a3fe37df378fc279bd8ee4e726290982e5ea658e12b","mode":384},{"file":"collab1-state.json","bytes":255,"sha256":"d97f99f621c0e29c6b62c35926683a24e6e3e58bd3574da9ed83acbfc291d971","mode":384},{"file":"collab1/evidence/lane/results.json","bytes":9504,"sha256":"94e56aa5278c3c4e316c1ea947c8ef9fe16c060d8cdd95d79d273b4a5a99f90a","mode":384},{"file":"collab1/evidence/lane/status.json","bytes":311,"sha256":"43fea0427228ece6cc0089ec09510d0168a65fc69e1caa9012f95ba507e44477","mode":384},{"file":"collab1/evidence/lane/verdict.txt","bytes":41,"sha256":"05b8686b8f4ff12a5ba3beb35f1b886a0ceac6a6922b95dcabab0f0941a16d46","mode":384},{"file":"collab1/evidence/lane/runner.log","bytes":5397,"sha256":"64193cef302601820267ff0e4b3e95edc5250e05df2cf4c5507886d0883c68e1","mode":384},{"file":"collab1/evidence/lane/shard-1/test-78-fmk-real-codex-bot.sh.log","bytes":496723,"sha256":"34994458ea3256f90dfd8ddf3478a2fcf6b3d1f7274e72320bbbb8265752401b","mode":420},{"file":"collab1/evidence/lane/shard-1/test-1-install-startup.sh.log","bytes":510,"sha256":"1159280e0b0edafa8f717a0a281fb26b2089d70706200f44de643bd65a55c4d0","mode":420},{"file":"collab1/evidence/heavy/job-codex.json","bytes":12332,"sha256":"4df89fb9114d06dc5c783bc8364da5a444da600e9fecc7a283c689256d3d4908","mode":384},{"file":"collab1/evidence/heavy/plan.json","bytes":2456,"sha256":"f68182163418aa9ccf409c577e1a7f86098a8e9bf27b5adae4bc2ccb0e74f8f6","mode":384},{"file":"collab1/evidence/heavy/codex-final.json","bytes":228,"sha256":"27a85e093df1229a5ba85126b5aae2ab29c12bd86e5b330bcac9007b81d6d6e0","mode":384},{"file":"collab1/evidence/heavy/run.log","bytes":628180,"sha256":"e215accc24a093e7634fcc5bde07205143c4cb5bb181cee3b5f1076e4722924f","mode":384},{"file":"collab1/evidence/logs/lane-report.log","bytes":1540,"sha256":"45c902c30f334d0f772cd5be56dd7e24498312e809832b3ed3ca7bdb1d5de74c","mode":384}],"mappings":{"spawn":{"session":"capture-session","projectionVersion":2,"observedAt":1797896646645,"sourceRolloutBytes":574665,"windows":[{"input":0,"sentAt":1797895719527.209,"offset":0,"until":1797895728330}],"source":{"file":"collab1/evidence/lane/shard-1/test-78-fmk-real-codex-bot.sh.evidence/receipt-capture/receipts.json","pointer":"/captures/0"},"records":[{"input":null,"sourceOffset":0,"sourceEnd":22972,"sourceRecord":{"pointer":"/captures/0/projection/records/0/record","line":1,"offset":1758,"end":1855,"sha256":"da39ec665b51771b57fb0cc5ade6b24183f7791138b66723881a4e4e481fbacc"},"classification":"session-metadata-control"},{"input":0,"sourceOffset":126215,"sourceEnd":127260,"sourceRecord":{"pointer":"/captures/0/projection/records/1/record","line":1,"offset":1906,"end":2359,"sha256":"01dc6ca8c91ea17494a694f8418ff930d34bf5cefab83acede09de6e9ee82b2f"},"classification":"candidate-user-receipt"}]},"resume":{"session":"capture-session","projectionVersion":2,"observedAt":1797896646645,"sourceRolloutBytes":320696,"windows":[{"input":0,"sentAt":1797896297509.738,"offset":204083,"until":1797896303341}],"source":{"file":"collab1/evidence/lane/shard-1/test-78-fmk-real-codex-bot.sh.evidence/receipt-capture/receipts.json","pointer":"/captures/1"},"records":[{"input":null,"sourceOffset":0,"sourceEnd":22972,"sourceRecord":{"pointer":"/captures/1/projection/records/0/record","line":1,"offset":4044,"end":4141,"sha256":"3be1669d61ab4e2da70f9f5388137c3d064a031d5730fe8a8ddcd7c4adae9f3f"},"classification":"session-metadata-control"},{"input":0,"sourceOffset":210154,"sourceEnd":211261,"sourceRecord":{"pointer":"/captures/1/projection/records/1/record","line":1,"offset":4192,"end":4704,"sha256":"f9fb3a80a1de77d4bc0ffb5843c0df80600754c1a8fe46bc9fdbaeb34ad59320"},"classification":"candidate-user-receipt"}]},"reuse":{"session":"capture-session","projectionVersion":2,"observedAt":1797896646645,"sourceRolloutBytes":203662,"windows":[{"input":0,"sentAt":1797896501671.156,"offset":0,"until":1797896515431}],"source":{"file":"collab1/evidence/lane/shard-1/test-78-fmk-real-codex-bot.sh.evidence/receipt-capture/receipts.json","pointer":"/captures/2"},"records":[{"input":null,"sourceOffset":0,"sourceEnd":22972,"sourceRecord":{"pointer":"/captures/2/projection/records/0/record","line":1,"offset":6381,"end":6478,"sha256":"54520408f7664ead883c94fcc28467b1f42d8caf84f227e3de2ca2135cdb3819"},"classification":"session-metadata-control"},{"input":0,"sourceOffset":131317,"sourceEnd":132366,"sourceRecord":{"pointer":"/captures/2/projection/records/1/record","line":1,"offset":6529,"end":6986,"sha256":"5b35157b7a0db52bc0f8858c8f6ebd05b28408ce9e3dadd44bfad34056d863cd"},"classification":"candidate-user-receipt"}]}},"dispatch":{"spawn":{"run":"2bf6702726ca58bb0b0d096c","version":"0.179.0","instance":"cscb_codex78","selectedAt":1797895708179,"calledAt":1797895705722.1328,"returnedAt":1797895706970,"dispatch":1,"firstSeq":1,"textAt":1797895718969.218,"enterAt":1797895719527.209,"checkpointAt":1797895760866},"resume":{"run":"2bf6702726ca58bb0b0d096c","version":"0.179.0","instance":"cscb_codex78","selectedAt":1797896271088,"calledAt":1797896267591.8838,"returnedAt":1797896269940,"dispatch":1,"firstSeq":37,"textAt":1797896296947.705,"enterAt":1797896297509.738,"checkpointAt":1797896312063},"reuse":{"run":"2bf6702726ca58bb0b0d096c","version":"0.179.0","instance":"cscb_codex78","selectedAt":1797896496207,"calledAt":1797896493690.881,"returnedAt":1797896495011,"dispatch":1,"firstSeq":46,"textAt":1797896500764.481,"enterAt":1797896501671.156,"checkpointAt":1797896525124}},"transfer":{"method":"existing v2 treeDigest and readCollabEvidence; read-only, no transport","remoteRun":"cscb-sched-lanes/402f8ae86efd6dfeb690e034b36bf2c2ce07f5ec-a6b2bd8b2180aeea","phase":"collected","commit":"402f8ae86efd6dfeb690e034b36bf2c2ce07f5ec","exportHash":"477e678a69b51c3a1e8acfd7ed270214603e5f90c5efadb6805a66b53183a9cc","localV2Digest":"477e678a69b51c3a1e8acfd7ed270214603e5f90c5efadb6805a66b53183a9cc","readerProblems":[],"heavyResultCount":15,"verdict":"PASS"}}
  const kinds = ['spawn', 'resume', 'reuse']
  const legs = ['delivery-strict', 'restart-clean', 'switch-codex']
  type Problem = 'provenance' | 'partition' | 'identity' | 'transfer'

  function validateCurrentDataset(bytes: Buffer, p: any): Problem[] {
    const problems = new Set<Problem>()
    const need = (ok: boolean, kind: Problem) => { if (!ok) problems.add(kind) }
    if (!p?.source || !p.fixture || !p.capture || !p.transferVerification || !Array.isArray(p.captures)) return ['provenance']
    const s = p.source, transfer = p.transferVerification
    need(p.schemaVersion === 2 && p.dataset === 'codex-0.179.0-test-78-first-dispatch'
      && same(p.transformations, [...evidence.CODEX_CAPTURE_TRANSFORMATIONS,
        'Keep only matching native envelopes at or after the independently observed dispatch EOF and within its closed source-time window.'])
      && same(s.files, anchors.sourceFiles), 'provenance')
    for (const [key, value] of Object.entries(anchors.identity)) need(same(s[key], value), 'identity')
    need(s.manifest?.commit === anchors.identity.commit && s.manifest?.model === anchors.identity.model, 'identity')
    need(p.transferVerified === true && p.transferIssue === null
      && same(transfer, anchors.transfer)
      && s.manifest?.exportHash === anchors.transfer.exportHash
      && s.manifest?.outcome === 'PASS' && s.manifest?.laneExit === 0 && s.manifest?.reportExit === 3 && s.manifest?.heavyExit === 0, 'transfer')
    need(p.capture.version === 1 && p.capture.coverage === 'complete'
      && p.capture.nativeVerdict === 'PASS' && same(p.capture.missing, []), 'provenance')
    let records: any[]
    try {
      need(bytes.at(-1) === 10, 'provenance')
      records = bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line))
    } catch { return ['provenance'] }
    need(p.fixture.file === 'receipt-records.jsonl' && p.fixture.bytes === bytes.length
      && p.fixture.sha256 === digest(bytes) && p.fixture.recordCount === records.length
      && p.fixture.serialization === provenance.fixture.serialization
      && p.fixture.partitionRule === provenance.fixture.partitionRule, 'provenance')
    need(p.captures.length === 3 && p.capture.captureCount === 3 && p.fixture.captureCount === 3
      && same(p.captures.map((c: any) => c.kind), kinds)
      && new Set(p.captures.map((c: any) => c.partition)).size === p.captures.length, 'partition')
    const lineBytes = records.map(record => Buffer.from(JSON.stringify(record) + '\n'))
    const offsets: number[] = []; let cursor = 0
    for (const line of lineBytes) { offsets.push(cursor); cursor += line.length }
    const covered: number[] = []
    for (const [i, c] of p.captures.entries()) {
      if (!c?.fixture || !Array.isArray(c.records) || !Array.isArray(c.windows) || !Array.isArray(c.inputBindings)) { need(false, 'provenance'); continue }
      const mapping = anchors.mappings[c.kind as keyof typeof anchors.mappings]
      const dispatch = anchors.dispatch[c.kind as keyof typeof anchors.dispatch]
      need(!!mapping && !!dispatch, 'partition')
      if (!mapping || !dispatch) continue
      need(c.kind === kinds[i] && c.leg === legs[i] && c.binding === i + 1 && c.partition === 'capture-' + (i + 1)
        && c.fixture.fromLine === i * 2 + 1 && c.fixture.toLine === i * 2 + 2 && c.records.length === 2, 'partition')
      for (const [key, value] of Object.entries(dispatch)) need(same(c[key], value), 'identity')
      const mapped = { session: c.session, projectionVersion: c.projectionVersion, observedAt: c.observedAt,
        sourceRolloutBytes: c.sourceRolloutBytes, windows: c.windows, source: c.source,
        records: c.records.map((z: any) => ({ input: z.input, sourceOffset: z.sourceOffset, sourceEnd: z.sourceEnd,
          sourceRecord: z.sourceRecord, classification: z.classification })) }
      need(same(mapped, mapping), 'provenance')
      const slice = bytes.subarray(c.fixture.offset, c.fixture.end)
      need(c.fixture.offset === offsets[c.fixture.fromLine - 1] && c.fixture.end ===
        (offsets[c.fixture.toLine - 1] ?? -1) + (lineBytes[c.fixture.toLine - 1]?.length ?? 0), 'partition')
      need(c.fixture.bytes === slice.length && c.fixture.sha256 === digest(slice), 'provenance')
      const inputs = new Set<number>(); let previousEnd = 0
      for (const [j, entry] of c.records.entries()) {
        covered.push(entry.fixtureLine)
        const record = records[entry.fixtureLine - 1], line = lineBytes[entry.fixtureLine - 1]
        need(entry.fixtureLine === c.fixture.fromLine + j && entry.fixtureOffset === offsets[entry.fixtureLine - 1]
          && entry.fixtureEnd === entry.fixtureOffset + (line?.length ?? 0), 'partition')
        if (!record || !line) { need(false, 'provenance'); continue }
        need(entry.fixtureRecordSha256 === digest(line) && entry.sourceRecord.sha256 === digest(JSON.stringify(record))
          && entry.sourceOffset >= previousEnd && entry.sourceEnd > entry.sourceOffset
          && entry.sourceEnd <= c.sourceRolloutBytes, 'provenance')
        previousEnd = entry.sourceEnd
        const at = typeof record.timestamp === 'number' ? record.timestamp : Date.parse(record.timestamp)
        need(Number.isFinite(at) && at <= c.observedAt && c.observedAt <= Date.parse(s.manifest.endedAt), 'provenance')
        if (entry.input === null) {
          need(j === 0 && entry.classification === 'session-metadata-control'
            && record.type === 'session_meta' && same(record.payload, { id: c.session }), 'provenance')
        } else {
          const window = c.windows[entry.input], binding = c.inputBindings[entry.input]
          const payload = record.payload
          need(entry.classification === 'candidate-user-receipt' && record.type === 'response_item'
            && payload?.type === 'message' && payload.role === 'user' && Array.isArray(payload.content), 'provenance')
          if (!window || !binding || !Array.isArray(payload?.content)) { need(false, 'provenance'); continue }
          const text = payload.content.map((block: any) => block.text).join('')
          need(same(binding, { input: entry.input, bytes: Buffer.byteLength(text), sha256: digest(text) })
            && entry.sourceOffset >= window.offset && at >= window.sentAt && at <= window.until
            && window.sentAt === c.enterAt && window.until <= c.checkpointAt
            && payload.content.every((block: any) => block.type === 'input_text' && typeof block.text === 'string'), 'provenance')
          inputs.add(entry.input)
        }
      }
      need(same([...inputs], [0]) && c.windows.length === 1 && c.inputBindings.length === 1, 'provenance')
    }
    need(same(covered, records.map((_: any, i: number) => i + 1)), 'partition')
    return [...problems].sort()
  }

  test('pins current bytes independently and preserves all six native envelopes', () => {
    expect(digest(fixture)).toBe('825e120e3c4b4ab4aea35d673d4ac2dc6160eedb2db8941ace62b84fc772c1b5')
    expect(digest(readFileSync(provenancePath))).toBe('9f583b0e4afa22e6c741d731a6adb343b9883e6e982430fbf7f5f8db7e0fdb76')
    expect(validateCurrentDataset(fixture, provenance)).toEqual([])
    expect(provenance.fixture).toMatchObject({ bytes: 1719, recordCount: 6, captureCount: 3 })
    expect(provenance.source.manifest.exportHash).toBe('477e678a69b51c3a1e8acfd7ed270214603e5f90c5efadb6805a66b53183a9cc')
    // Each metadata record is an observed negative control; each user message
    // is only a candidate receipt here. wi owns production shape acceptance.
    expect(provenance.captures.map((c: any) => c.records.map((r: any) => r.classification))).toEqual(
      Array.from({ length: 3 }, () => ['session-metadata-control', 'candidate-user-receipt']))
    assertNoLeak({ fixture: writtenFile(fixturePath), provenance: writtenFile(provenancePath) })
  })

  type Copy = { bytes: Buffer; p: any }
  const copy = (): Copy => ({ bytes: Buffer.from(fixture), p: structuredClone(provenance) })
  // Rehash all fixture-local claims after a damage. Remote source pins and
  // authenticated export fields deliberately remain independent.
  function rehash(input: Copy) {
    const { p, bytes } = input
    const rows = bytes.toString().trimEnd().split('\n').map(s => Buffer.from(s + '\n'))
    let cursor = 0
    for (const c of p.captures) {
      c.fixture.offset = cursor
      for (const record of c.records) {
        const row = rows[record.fixtureLine - 1]
        record.fixtureOffset = cursor; cursor += row.length; record.fixtureEnd = cursor
        record.fixtureRecordSha256 = digest(row)
      }
      c.fixture.end = cursor; c.fixture.bytes = cursor - c.fixture.offset
      c.fixture.sha256 = digest(bytes.subarray(c.fixture.offset, cursor))
      const user = JSON.parse(rows[c.records[1].fixtureLine - 1]!.toString()).payload.content.map((x: any) => x.text).join('')
      c.inputBindings[0] = { input: 0, bytes: Buffer.byteLength(user), sha256: digest(user) }
    }
    p.fixture.bytes = bytes.length; p.fixture.sha256 = digest(bytes); p.fixture.recordCount = rows.length
  }
  const damaged: { group: Problem; name: string; damage: (input: Copy) => void }[] = [
    { group: 'provenance', name: 'unrecognized schema', damage: ({ p }) => { p.schemaVersion++ } },
    { group: 'provenance', name: 'missing transformation', damage: ({ p }) => { p.transformations.pop() } },
    { group: 'provenance', name: 'source file digest', damage: ({ p }) => { p.source.files[0].sha256 = '0'.repeat(64) } },
    { group: 'provenance', name: 'source mode changed', damage: ({ p }) => { p.source.files[0].mode ^= 1 } },
    { group: 'provenance', name: 'source window excludes first receipt', damage: ({ p }) => { p.captures[1].windows[0].offset = p.captures[1].records[1].sourceOffset + 1 } },
    { group: 'provenance', name: 'record borrowed from another capture', damage: ({ p }) => { p.captures[1].records[1].sourceRecord = structuredClone(p.captures[0].records[1].sourceRecord) } },
    { group: 'provenance', name: 'input digest', damage: ({ p }) => { p.captures[2].inputBindings[0].sha256 = '0'.repeat(64) } },
    { group: 'provenance', name: 'recomputed local hashes cannot replace a native record', damage: input => {
      const rows = input.bytes.toString().trimEnd().split('\n').map(line => JSON.parse(line))
      rows[1].payload.content[0].text = '<channel>synthetic tamper</channel>'
      input.bytes = Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join('')); rehash(input)
    } },
    { group: 'partition', name: 'missing Start despite relabelled capture count', damage: ({ p }) => { p.captures.pop(); p.capture.captureCount = 2; p.fixture.captureCount = 2 } },
    { group: 'partition', name: 'merged local identity partitions', damage: ({ p }) => { p.captures[1].partition = p.captures[0].partition } },
    { group: 'partition', name: 'overlapping fixture byte mapping', damage: ({ p }) => { p.captures[1].records[0].fixtureOffset = 0 } },
    { group: 'partition', name: 'capture order changed', damage: ({ p }) => { p.captures.reverse() } },
    { group: 'identity', name: 'historical artifact relabelled current', damage: ({ p }) => { p.source.native.lane.install.version = '0.166.0' } },
    { group: 'identity', name: 'executable identity', damage: ({ p }) => { p.source.native.lane.install.executable += '-other' } },
    { group: 'identity', name: 'runtime/client attribution', damage: ({ p }) => { p.source.runtime.clientVersion = '0.0.0' } },
    { group: 'identity', name: 'different proof', damage: ({ p }) => { p.source.commit = '0'.repeat(40) } },
    { group: 'identity', name: 'later input substituted', damage: ({ p }) => { p.captures[1].firstSeq++ } },
    { group: 'identity', name: 'F binding confused with capture-local binding', damage: ({ p }) => { p.source.firstDeliveries[1].binding = p.captures[1].binding } },
    { group: 'transfer', name: 'unverified export', damage: ({ p }) => { p.transferVerified = false } },
    { group: 'transfer', name: 'unresolved transfer issue', damage: ({ p }) => { p.transferIssue = 'unconfirmed' } },
    { group: 'transfer', name: 'rehashing locally cannot authenticate another export', damage: input => {
      input.p.transferVerification.exportHash = input.p.transferVerification.localV2Digest = input.p.source.manifest.exportHash = '0'.repeat(64); rehash(input)
    } },
    { group: 'transfer', name: 'different remote run', damage: ({ p }) => { p.transferVerification.remoteRun += '-other' } },
    { group: 'transfer', name: 'collection unfinished', damage: ({ p }) => { p.transferVerification.phase = 'started' } },
    { group: 'transfer', name: 'copied reader refusal', damage: ({ p }) => { p.transferVerification.readerProblems = ['incomplete evidence'] } },
  ]
  test.each(damaged)('$group: rejects $name on an independent copy', ({ group, damage }) => {
    const input = copy()
    expect(validateCurrentDataset(input.bytes, input.p)).toEqual([])
    damage(input)
    expect(validateCurrentDataset(input.bytes, input.p)).toEqual([group])
    assertNoLeak({ bytes: input.bytes, provenance: input.p })
  })
})
