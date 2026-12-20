/** Synthetic oracle controls and exported fixture integrity; no native launch or login access. */
import { expectRejection, expectRejectionToThrow, expectResolution } from './test-helpers/promise-assertions.ts'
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
import { buildTagParts } from '../src/tag-wrapper.ts'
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
    const order: string[] = [], calls = makeStubCallLog()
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
    const actual = new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      oracle: { ...oracle, assertCodexDuplicateTakeins: (...args: Parameters<typeof oracle.assertCodexDuplicateTakeins>) => {
        const result = oracle.assertCodexDuplicateTakeins(...args)
        duplicateProofs.push(result.map(turn => turn.receipt.offset))
        return result
      } }, evidence, data, first, expected: expectation, client, waiting: async () => { order.push('waiting') }, failure, failureSnapshot, ...failure, ...failureSnapshot, transport, isAdErrorInstance, stateDir: privateFailureState(),
      receipts: { readShimLog: () => [], shimSends: () => submitted },
      lastKey: null, process: { argv: ['bun', 'driver', 'ai'], env: {}, exitCode: 0 }, console: { error: () => {} },
      second: secondWindow ?? { session, model, offset: 0, sentAt: 1000, text: first.text },
      record: (label: string, value: any) => { assertNoLeak(value); order.push(`record:${label}`); records.push({ label, value }) },
      Date: { now: () => at }, Bun: { sleep: async (ms: number) => { at += ms } },
      rollout: async () => { order.push('proof'); return { data: Array.isArray(data) ? data[Math.min(reads++, data.length - 1)] : (reads++, data) } },
    }) as { run(): Promise<unknown>; surface(): Promise<unknown>; stage(): string }
    return { ...actual, records, order, calls, duplicateProofs, elapsed: () => at - started, reads: () => reads }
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
  test('AC15 invalid_prompt without an answer remains a terminal invalid completion', async () => {
    const rows = turn()
    rows.splice(3, 1)
    rows.at(-1)!.payload.error = { codex_error_info: 'invalid_prompt', message: 'PRIVATE ERROR' }
    const data = project(rows)
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE ERROR|invalid_prompt/)
    const d = driver('answer', data, window, { status: 'received' }, 'AI-AC15')
    await expectRejectionToThrow(d.run(), 'native terminal turn rejected')
    expect(d.records).toEqual([{ label: 'oracle', value: { case: 'AC15', reason: 'native-turn-invalid', fields: ['completion'] } }])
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
      d = new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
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
    const actual = new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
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
    expect(Buffer.byteLength(body)).toBe(5000)
    expect(body).toBe(codexAC15Body())
    const audit = JSON.parse(readFileSync(new URL('./real-agent/fixtures/input-audit.json', import.meta.url), 'utf8'))
    const recipe = audit.criteria.find((c: any) => c.ac === 15).body_fixture
    // The audit owns the expected digest; do not invent a parallel recipe.
    expect(createHash('sha256').update(body).digest('hex')).toBe(recipe.body_sha256)
    const message = codexAC15Message(), parts = buildTagParts(message)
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
    const parts = buildTagParts(codexAC15Message())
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
  const parts = [body.slice(0, 1700), body.slice(1700, 3400), body.slice(3400)].map((text, i) => `<channel part="${i + 1}/3">${text}</channel>`)
  const completions = () => [0, 1, 2].map(i => ({ answer: JSON.stringify(i < 2 ? { status: 'received' } : { case: "AC15", messages: 1, body }), receipt: { offset: i * 100 }, completion: { offset: i * 100 + 50 } }))
  test('three exact parts with visible completed nonfinal acknowledgements pass', () => {
    expect(() => assertCodexMultipart(parts, body, completions())).not.toThrow()
  })
  test.each(['missing-part', 'reordered', 'changed-body', 'no-ack', 'wrong-ack', 'late-ack'])('%s fails even beside an exact final answer', kind => {
    const p = [...parts], c = completions()
    if (kind === 'missing-part') p.pop()
    if (kind === 'reordered') p.reverse()
    if (kind === 'changed-body') p[1] = p[1]!.replace(body.slice(1700, 1710), 'wrong text')
    if (kind === 'no-ack') c[0]!.answer = ''
    if (kind === 'wrong-ack') c[1]!.answer = '{}'
    if (kind === 'late-ack') c[0]!.completion.offset = c[1]!.receipt.offset + 1
    expect(() => assertCodexMultipart(p, body, c)).toThrow()
  })
})
