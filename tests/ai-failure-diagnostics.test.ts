import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chownSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { inspect } from 'node:util'
import ts from 'typescript'
import { assertNativeSpoofResponse } from './real-agent/ai-classifier-stop.ts'
import { AI_FAILURE_PREFIX, captureFailureEvidence, claudeFailureRecords, decodeDiagnosticEscapes, diagnosticValue, emitFailureEvidence, projectClaudeFailure, projectCodexFailure, projectFailureState, reportFailureOnce, scenarioFailureRecords, retainFailureLine, scrubDiagnosticText } from './real-agent/ai-failure-diagnostics.ts'
import type { TranscriptEntry } from './integration/fixtures/transcript-receipts.ts'
import { assertNoLeak, fakeToken, formEncodedJsonToken, BOT_TOKEN_PREFIX, APP_TOKEN_PREFIX, LEAK_SENTINEL, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { CLAUDE_COVERED_FORM_B_VERSION } from './fixtures/claude-covered-versions.ts'

const model = 'test/model'
const valid = (): any => ({ uuid: 'response', message: { role: 'assistant', model, content: [{ type: 'text', text: 'PRIVATE MESSAGE' }], stop_reason: 'end_turn' } })
// Frozen pre-change predicates: diagnostics must preserve their truth values,
// including truthiness versus strict true and the optional requestedModel.
function legacy(v: any) {
  const m = v.message
  return Array.isArray(m?.content) && typeof v.uuid === 'string' && v.isMeta !== true && !v.isApiErrorMessage && !v.error && !v.isSynthetic
    && m?.role === 'assistant' && m.model === model && (v.requestedModel === undefined || v.requestedModel === model)
    && m.content.every((b: any) => b && typeof b === 'object' && typeof b.type === 'string')
    && (m.stop_reason === null || m.stop_reason === 'tool_use' || m.stop_reason === 'end_turn')
}
const fields = ['uuid', 'isMeta', 'isApiErrorMessage', 'error', 'isSynthetic', 'requestedModel', 'message.role', 'message.model', 'message.stop_reason', 'message.content']
const values = [undefined, null, false, true, 0, 1, '', 'assistant', model, '<synthetic>', 'tool_use', 'end_turn', 'refusal', [], {}, [null], ['text'], [{ type: 1 }], [{ type: 'text', text: 'PRIVATE MESSAGE' }]]
for (const field of fields) test(`metadata split preserves every old outcome for ${field}`, () => {
  for (const value of values) {
    const v = valid(), [parent, child] = field.split('.')
    if (child) v[parent!][child] = value; else v[parent!] = value
    let accepted = true, error: unknown
    try { assertNativeSpoofResponse(v, model) } catch (e) { accepted = false; error = e }
    expect(accepted).toBe(Boolean(legacy(v)))
    if (!accepted) { expect(String(error)).toContain(field === 'message.content' ? 'message.content.' : field + '='); expect(String(error)).not.toContain('PRIVATE MESSAGE') }
  }
})

test('streaming/null and tool-use stop reasons keep their original metadata acceptance', () => {
  for (const stop_reason of [null, 'tool_use', 'end_turn']) {
    const v = valid(); v.message.stop_reason = stop_reason
    expect(() => assertNativeSpoofResponse(v, model)).not.toThrow()
  }
})

test('each safe field failure is emitted once across separate poll processes', () => {
  const root = mkdtempSync(join(tmpdir(), 'ai-dedupe-'))
  try {
    const helper = resolve('tests/real-agent/ai-failure-diagnostics.ts'), file = join(root, 'seen.json')
    const script = `import { reportFailureOnce } from ${JSON.stringify(helper)}; reportFailureOnce(process.argv[1], process.argv[2], console.log)`
    const results = ['isApiErrorMessage=true', 'isApiErrorMessage=true', 'message.stop_reason="refusal"', 'message.stop_reason="refusal"'].map(message =>
      spawnSync(process.execPath, ['-e', script, file, message], { env: hostSafeChildEnv(root), encoding: 'utf8' }))
    expect(results.map(r => r.status)).toEqual([0, 0, 0, 0])
    expect(results.map(r => r.stdout.trim())).toEqual(['isApiErrorMessage=true', '', 'message.stop_reason="refusal"', ''])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

describe('diagnostic boundary', () => {
  // A decimal canary exercises non-string metadata that a token mask cannot match.
  const known = '982736451'
  const detectorExports = 'export const TOKEN_SHAPE = /unused/g, decodeDiagnosticEscapes = s => s, containsCredential = '
  const broken = {
    missing: undefined,
    malformed: 'export const invalid = ;',
    incomplete: 'export const containsCredential = () => false',
    'import throws': 'throw Error(process.env.CSCB_DIAGNOSTIC_TEST_SECRET)',
    'scan throws': detectorExports + '() => { throw Error(process.env.CSCB_DIAGNOSTIC_TEST_SECRET) }',
    'invalid result': detectorExports + '() => undefined',
  }
  const unavailable = Object.keys(broken) as (keyof typeof broken)[]
  let root: string, output: string, prior: string | undefined
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'diagnostic-boundary-'))
    output = join(root, 'output')
    mkdirSync(output)
    prior = process.env.CSCB_DIAGNOSTIC_TEST_SECRET
    process.env.CSCB_DIAGNOSTIC_TEST_SECRET = known
  })
  afterEach(() => {
    if (prior === undefined) delete process.env.CSCB_DIAGNOSTIC_TEST_SECRET
    else process.env.CSCB_DIAGNOSTIC_TEST_SECRET = prior
    rmSync(root, { recursive: true, force: true })
  })

  // Keep the real relative imports and CLI guards. A fresh tree per case
  // also keeps Bun's cached detector from satisfying a missing dependency.
  function stage(layout: keyof typeof broken | 'working' | { detector: string }) {
    const stageFile = (file: string, source = readFileSync(resolve(file), 'utf8')) => {
      const path = join(root, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, source.replace("'/etc/cscb-ci-image'", JSON.stringify(join(root, 'image'))))
      return path
    }
    writeFileSync(join(root, 'image'), '')
    const detector = 'ci-live/lib/credential-text.ts'
    if (typeof layout === 'object') {
      stageFile('ci-live/lib/real.ts', readFileSync(resolve(detector), 'utf8'))
      stageFile(detector, layout.detector)
    } else if (layout === 'working') stageFile(detector)
    else if (broken[layout] !== undefined) stageFile(detector, broken[layout])
    for (const name of ['ai-mismatch-diagnostics', 'ai-fixture-audit', 'native-task-notification', 'codex-failure-snapshot', 'codex-delivery-diagnostics', 'codex-failure', 'codex-bot-catalogue'])
      stageFile('tests/real-agent/' + name + '.ts')
    stageFile('tests/fixtures/claude-covered-versions.ts')
    stageFile('tests/integration/fixtures/transcript-receipts.ts')
    return {
      state: stageFile('tests/real-agent/ai-failure-diagnostics.ts'),
      observation: stageFile('tests/integration/fixtures/real-observations.ts'),
      classifier: stageFile('tests/real-agent/ai-classifier-stop.ts'),
      readback: stageFile('tests/real-agent/ai-readback.ts'),
    }
  }
  const refusals = {
    state: { status: 1, stdout: '{"unavailable":true}\n', stderr: '' },
    observation: { status: 1, stdout: '', stderr: 'recorded: AD state diagnostic unavailable\n' },
  }
  const detectorSecret = fakeToken('', 'detector-reason')
  function checkedChild(child: ReturnType<typeof runInFakeHome>, secret: string) {
    assertNoLeak({ child, files: writtenFile(output) })
    expect(child.observedHomedir).toBe(root)
    expect((child.payloadStdout + child.stderr).includes(secret)).toBe(false)
    return { status: child.status, stdout: child.payloadStdout, stderr: child.stderr }
  }
  function runCli(scriptPath: string, args: string[], secret = detectorSecret) {
    return checkedChild(runInFakeHome({ home: root, tools: [], scriptPath, args,
      env: { CSCB_DIAGNOSTIC_TEST_SECRET: secret, REAL_AGENT_EVIDENCE_DIR: output } }), secret)
  }
  function runState(files: ReturnType<typeof stage>, cli: keyof typeof refusals, row: object, secret = known) {
    const path = join(root, 'status.json')
    writeFileSync(path, JSON.stringify(row))
    return runCli(files[cli], cli === 'state' ? ['state', 'claude', path, 'alpha'] : [path], secret)
  }

  for (const cli of ['state', 'observation'] as const) {
    test.each(unavailable)(cli + ' refuses a state-only row when detector %s', layout => {
      expect(runState(stage(layout), cli, { state: 'waiting' })).toEqual(refusals[cli])
    })
    test(cli + ' checks the assembled prefix or key with the state', () => {
      const secret = cli === 'state' ? '"key":"alpha","state"' : 'recorded: AD state {'
      expect(runState(stage('working'), cli, { state: 'waiting' }, secret)).toEqual(refusals[cli])
    })
    test(cli + ' withholds numeric known values in both optional fields', () => {
      const row = { state: 'waiting', family_state: Number(known), transcript_status: Number(known) }
      const fields = { state: 'waiting', family_state: '<number>', transcript_status: '<number>' }
      const text = cli === 'state' ? JSON.stringify({ key: 'alpha', ...fields }) : 'recorded: AD state ' + JSON.stringify(fields)
      expect(runState(stage('working'), cli, row)).toEqual({ status: 0, stdout: text + '\n', stderr: '' })
    })
  }
  test('an array cannot impersonate an allowed state', () => {
    expect(projectFailureState({ state: ['waiting'] })).toEqual({ state: 'unreadable' })
  })
  test('an allowed state is still checked against known values', () => {
    expect(runState(stage('working'), 'observation', { state: 'waiting' }, 'waiting')).toEqual(refusals.observation)
  })
  test('checks the evidence prefix together with the serialized record', () => {
    process.env.CSCB_DIAGNOSTIC_TEST_SECRET = AI_FAILURE_PREFIX + '{'
    const lines: string[] = []
    let caught: unknown
    try { emitFailureEvidence({}, [], line => lines.push(line)) } catch (error) { caught = error }
    assertNoLeak({ caught, lines })
    expect(lines).toHaveLength(0)
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('Unsafe diagnostic output')
  })
  test('checks environment values introduced by the final mask even without extra known values', () => {
    const added = retainFailureLine(output, AI_FAILURE_PREFIX + '{}', () => JSON.stringify({ note: known }))
    const file = join(output, 'real-agent-failures.jsonl')
    assertNoLeak({ added, file: writtenFile(file) })
    expect(added).toBe(true)
    const record = readFileSync(file, 'utf8')
    expect(record.includes(known)).toBe(false)
    expect(record).toBe('{"redacted":"[REDACTED]"}\n')
  })

  describe('detector fault isolation', () => {
    // Rejection handlers must be in place before Bun drains its event loop.
    // Only the selected scan is faulty. Fallback messages still use the real detector.
    const reason = "Error('private scan failure: ' + process.env.CSCB_DIAGNOSTIC_TEST_SECRET)"
    const reject = `() => Promise.reject(${reason})`
    // The other context owns the Promise. Only the synthetic error and timer cross into it.
    const inVm = (expression: string) => `() => runInNewContext(${JSON.stringify(expression)}, { failure: ${reason}, setTimeout })`
    const vmScans = {
      'immediate VM rejection': inVm('Promise.reject(failure)'),
      'delayed VM rejection': inVm('new Promise((_, fail) => setTimeout(() => fail(failure), 5))'),
    }
    const asyncScans = {
      'async throw': `async () => { throw ${reason} }`,
      'rejected Promise': reject,
      'delayed rejection': `() => new Promise((_, fail) => setTimeout(() => fail(${reason}), 5))`,
      'fulfilled false': '() => Promise.resolve(false)',
      ...vmScans,
    }
    function scanFault(action: string, when = 'true') {
      return stage({ detector: `
        import { runInNewContext } from 'node:vm'
        import { containsCredential as scan } from './real.ts'
        export { TOKEN_SHAPE, decodeDiagnosticEscapes } from './real.ts'
        export function containsCredential(text, options) {
          if (${when}) return (${action})()
          return scan(text, options)
        }` })
    }
    function capture(files: ReturnType<typeof stage>, state: string | undefined, transcript?: string) {
      const sessions = join(root, 'sessions'), states = join(root, 'states.jsonl')
      mkdirSync(sessions)
      if (state !== undefined) writeFileSync(states, state)
      if (transcript !== undefined) writeFileSync(join(sessions, 'session.jsonl'), transcript + '\n')
      return runCli(files.state, ['capture', 'claude', sessions, 'alpha', '1', states])
    }
    const waiting = '{"state":"waiting"}'
    const sample = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'sample-text' }] } })
    const silent = { stdout: '', stderr: '' }
    const previous = { 'native-record-shapes.json': '["old schema"]', 'real-agent-failures.jsonl': '{"event":"old"}\n',
      'spoof-diagnostics.json': '["old message"]' }
    const evidenceFiles = Object.keys(previous)
    function seedOutput() {
      for (const [name, bytes] of Object.entries(previous)) writeFileSync(join(output, name), bytes)
      return () => {
        expect(readdirSync(output).sort()).toEqual(evidenceFiles)
        for (const [name, bytes] of Object.entries(previous)) expect(readFileSync(join(output, name), 'utf8')).toBe(bytes)
      }
    }

    // Substitute only the native inputs in the staged CLI. Keep the image check,
    // both catches, schema and dedup writers, callbacks and process exit intact.
    function classifier(files: ReturnType<typeof stage>, mode: 'pending' | 'guard', secret?: string) {
      const source = readFileSync(files.classifier, 'utf8')
      const start = source.indexOf('    const [mode, state, key')
      const end = source.indexOf('  } catch (error) {\n    if (error instanceof ReceiptsPending)')
      if (start < 0 || end < start) throw new Error('Missing classifier CLI input boundary')
      const response = valid()
      response.message.stop_reason = 17
      writeFileSync(files.classifier, source.slice(0, start) + `
        if (process.argv[2] === 'pending') throw new ReceiptsPending('awaiting audit')
        assertNativeSpoofResponse(${JSON.stringify(response)}, ${JSON.stringify(model)})
      ` + source.slice(end))
      return runCli(files.classifier, [mode, output, 'alpha', 'shim', 'sessions', join(output, 'expected.json'), 'corpus'], secret)
    }
    for (const [kind, action] of Object.entries(asyncScans)) {
      test.each(['pending', 'guard'] as const)(kind + ' preserves the classifier exit without reporting: %s', mode => {
        const run = () => expect(classifier(scanFault(action), mode)).toEqual({ status: mode === 'pending' ? 75 : 1, ...silent })
        run()
        expect(readdirSync(output)).toHaveLength(0)
        if (kind in vmScans) {
          const unchanged = seedOutput()
          run()
          unchanged()
        }
      })
      test(kind + ' refuses observation and state through process exit', () => {
        const files = scanFault(action)
        expect(runState(files, 'observation', { state: 'waiting' }, detectorSecret)).toEqual(refusals.observation)
        expect(runState(files, 'state', { state: 'waiting' }, detectorSecret)).toEqual(refusals.state)
        expect(readdirSync(output)).toHaveLength(0)
      })
      test(kind + ' refuses capture through process exit', () => {
        expect(capture(scanFault(action), waiting)).toEqual({ status: 1, ...silent })
        expect(readdirSync(output)).toHaveLength(0)
      })
    }
    test('rejection only on the serialized lists suppresses both callbacks and preserves prior reports', () => {
      const unchanged = seedOutput()
      expect(classifier(scanFault(reject, "text.startsWith('[')"), 'guard')).toEqual({ status: 1, ...silent })
      unchanged()
    })
    test('withholds a known value spanning the pending prefix and reason', () => {
      expect(classifier(stage('working'), 'pending', 'pending: awaiting')).toEqual({ status: 75, ...silent })
      expect(readdirSync(output)).toHaveLength(0)
    })
    test('clean staged classifier emits both reports and keeps pending separate', () => {
      expect(classifier(stage('working'), 'pending')).toEqual({ status: 75, stdout: '', stderr: 'receipts pending: awaiting audit\n' })
      expect(readdirSync(output)).toHaveLength(0)
      const rejected = classifier(stage('working'), 'guard')
      expect(rejected.status).toBe(1)
      expect(rejected.stderr).toBe('invalid native spoof response: message.stop_reason="<number>"\n')
      expect(rejected.stdout).toStartWith(AI_FAILURE_PREFIX)
      expect(readdirSync(output).sort()).toEqual(evidenceFiles)
      expect(readFileSync(join(output, 'native-record-shapes.json'), 'utf8')).toBe(JSON.stringify([rejected.stdout.trimEnd()]))
      expect(readFileSync(join(output, 'spoof-diagnostics.json'), 'utf8')).toBe(JSON.stringify([rejected.stderr.trimEnd()]))
      expect(readFileSync(join(output, 'real-agent-failures.jsonl'), 'utf8')).toBe(rejected.stdout.slice(AI_FAILURE_PREFIX.length))
    })

    // The decoder, token replacement and coordinator mask have no separate CLI.
    // Load the staged module in a child and inspect the original error there.
    const invalid = '() => ({})'
    test.each([
      ['decode', 'object', invalid], ['decode', 'rejection', reject],
      ['replace', 'object', invalid], ['replace', 'rejection', reject],
      ['final mask', 'rejection', reject],
    ] as const)('refuses %s returning an invalid %s before retention', (kind, _, action) => {
      const files = kind === 'final mask' ? scanFault(action, "text.includes('after-mask')") : stage({ detector: `
        import { TOKEN_SHAPE, containsCredential, decodeDiagnosticEscapes as decode } from './real.ts'
        export { TOKEN_SHAPE, containsCredential }
        export const decodeDiagnosticEscapes = ${kind === 'decode' ? action : 'decode'}
        ${kind === 'replace' ? 'TOKEN_SHAPE[Symbol.replace] = ' + action : ''}
      ` })
      const unchanged = seedOutput()
      const child = runInFakeHome({ home: root, tools: [], modulePath: files.state, env: { CSCB_DIAGNOSTIC_TEST_SECRET: detectorSecret },
        input: { kind, output, credentials: join(import.meta.dir, 'test-helpers/credentials.ts') }, call: `
          const { assertNoLeak } = await import(input.credentials)
          let caught
          try {
            if (input.kind === 'decode') mod.decodeDiagnosticEscapes('clean')
            else if (input.kind === 'replace') mod.scrubDiagnosticText('clean')
            else mod.retainFailureLine(input.output, mod.AI_FAILURE_PREFIX + '{}', () => '{"note":"after-mask"}')
          } catch (error) { caught = error }
          assertNoLeak(caught)
          console.log(caught instanceof Error ? caught.message : 'no refusal')
        ` })
      expect(checkedChild(child, detectorSecret)).toEqual({ status: 0, stdout: 'Invalid credential detector result\n', stderr: '' })
      unchanged()
    })

    const prefix = `text.startsWith(${JSON.stringify(AI_FAILURE_PREFIX)})`
    const points = {
      'AD projection': `text === '${waiting}'`,
      'prefixed AD': `${prefix} && text.includes('"ad-state"')`,
      'transcript text': "text === 'sample-text'",
      'prefixed transcript': `${prefix} && text.includes('"transcript"')`,
    }
    const fallback = AI_FAILURE_PREFIX + JSON.stringify({ agent: 'claude', scenario: 'alpha', unavailable: true, event: 'failure', records: 0 }) + '\n'
    for (const [point, when] of Object.entries(points)) {
      const faults = [
        ['throw', `() => { throw ${reason} }`],
        ['invalid result', '() => undefined'],
        ['revoked proxy', '() => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); return proxy }'],
      ]
      if (point === 'AD projection') faults.push(['rejected Promise', reject], ['fulfilled false', asyncScans['fulfilled false']])
      if (point === 'prefixed AD') faults.push(['delayed VM rejection', vmScans['delayed VM rejection']])
      test.each(faults)('capture fails on ' + point + ' despite a checked fallback: %s', (_, action) => {
        const result = capture(scanFault(action, when), waiting, sample)
        expect(result.status).toBe(1)
        expect(result.stderr).toBe('')
        expect(result.stdout).toEndWith(fallback)
        expect(result.stdout).not.toContain('private scan failure')
        expect(result.stdout).not.toContain('"malformed"')
        expect(result.stdout).not.toContain(point.includes('AD') ? '"ad-state"' : '"transcript"')
        expect(result.stdout).not.toContain(point.includes('AD') ? 'waiting' : 'sample-text')
      })
    }

    test.each(['missing AD', 'empty AD', 'malformed AD', 'malformed transcript', 'valid'])('ordinary capture keeps its markers: %s', kind => {
      const states = kind === 'missing AD' ? undefined : kind === 'empty AD' ? '' : kind === 'malformed AD' ? '{broken' : waiting
      const result = capture(stage('working'), states, kind === 'malformed transcript' ? '{broken' : sample)
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      const rows = result.stdout.trimEnd().split('\n').map(line => {
        expect(line).toStartWith(AI_FAILURE_PREFIX)
        return JSON.parse(line.slice(AI_FAILURE_PREFIX.length))
      })
      expect(rows.map(row => row.event)).toEqual(['failure', 'transcript', 'ad-state'])
      expect(rows[0].records).toBe(1)
      expect(rows[2].state).toEqual(states === waiting ? { state: 'waiting' } : { unavailable: true })
      if (kind === 'malformed transcript') expect(rows[1].record).toEqual({ stream: 'session.jsonl', offset: 0, malformed: true })
      else expect(rows[1].record.message.content).toEqual([{ type: 'text', text: 'sample-text' }])
    })
  })

  // Exercise each detector fault once, then both model fields and the stop
  // reason through the working detector, using the same two polling attempts.
  const cases = [
    ...unavailable.map(layout => [layout, 'message.stop_reason'] as const),
    ...['message.stop_reason', 'requestedModel', 'message.model'].map(field => ['working', field] as const),
  ]
  test.each(cases)('classifier with detector %s keeps the rejection and checks both reports for %s', async (layout, field) => {
    const files = stage(layout)
    const classifier: typeof import('./real-agent/ai-classifier-stop.ts') = await import(files.classifier)
    const diagnostics: typeof import('./real-agent/ai-failure-diagnostics.ts') = await import(files.state)
    const readback: typeof import('./real-agent/ai-readback.ts') = await import(files.readback)
    const messages: string[] = [], shapes: string[] = [], expected: string[] = []
    const seen = join(output, 'spoof-diagnostics.json'), schemas = join(output, 'native-record-shapes.json')
    const evidence = join(output, 'real-agent-failures.jsonl')
    const response = valid()
    for (const value of [Number(known), known]) {
      if (field === 'requestedModel') response.requestedModel = value
      else response.message[field.slice('message.'.length)] = value
      let caught: unknown
      try { classifier.assertNativeSpoofResponse(response, model) } catch (error) { caught = error }
      assertNoLeak(caught)
      expect(inspect(caught, { showHidden: true }).includes(known)).toBe(false)
      expect(caught).toBeInstanceOf(classifier.SpoofMetadataError)
      const marker = typeof value === 'number' ? '<number>' : layout === 'working' ? '[REDACTED]' : '<unavailable>'
      const message = (caught as Error).message
      expect(message).toBe(`invalid native spoof response: ${field}="${marker}"`)
      expected.push(message)
      for (let poll = 0; poll < 2; poll++) {
        readback.reportNativeShapeFailure(caught, output, output, line => shapes.push(line))
        diagnostics.reportFailureOnce(seen, message, line => messages.push(line))
      }
    }
    assertNoLeak({ messages, shapes, files: writtenFile(output) })
    if (layout !== 'working') {
      expect(messages).toHaveLength(0)
      expect(shapes).toHaveLength(0)
      for (const file of [seen, schemas, evidence]) expect(existsSync(file)).toBe(false)
      return
    }
    expect(messages).toEqual(expected)
    expect(shapes).toHaveLength(2)
    expect(readFileSync(seen, 'utf8')).toBe(JSON.stringify(messages))
    expect(readFileSync(schemas, 'utf8')).toBe(JSON.stringify(shapes))
    const disk = readFileSync(evidence, 'utf8')
    expect((messages.join('') + shapes.join('') + disk).includes(known)).toBe(false)
    expect(shapes).toEqual(disk.trimEnd().split('\n').map(line => AI_FAILURE_PREFIX + line))
    for (const line of disk.trimEnd().split('\n')) expect(JSON.parse(line).event).toBe('native-record-shape')
  })

  test.each(['symlink', 'hard link'])('refuses a %s to a prior deduplication list', kind => {
    const target = join(root, 'prior.json'), file = join(output, 'seen.json')
    const prior = Buffer.from(JSON.stringify(['earlier']))
    writeFileSync(target, prior, { mode: 0o600 })
    if (kind === 'symlink') symlinkSync(target, file)
    else linkSync(target, file)
    const lines: string[] = []
    reportFailureOnce(file, 'clean', line => lines.push(line))
    assertNoLeak({ lines, target: writtenFile(target) })
    expect({ callbacks: lines.length, unchanged: readFileSync(target).equals(prior) }).toEqual({ callbacks: 0, unchanged: true })
  })

  test.each(['first write', 'prior list'])('checks the full deduplication list before mutation: %s', kind => {
    const file = join(output, 'seen.json'), lines: string[] = []
    const previous = JSON.stringify(['past-' + known])
    if (kind === 'prior list') writeFileSync(file, previous)
    else process.env.CSCB_DIAGNOSTIC_TEST_SECRET = JSON.stringify(['clean'])
    const poll = () => reportFailureOnce(file, 'clean', line => lines.push(line))
    poll()
    assertNoLeak({ lines, files: writtenFile(output) })
    expect(lines).toHaveLength(0)
    if (kind === 'prior list') expect(readFileSync(file, 'utf8') === previous).toBe(true)
    else expect(existsSync(file)).toBe(false)
    if (kind === 'prior list') writeFileSync(file, '[]')
    process.env.CSCB_DIAGNOSTIC_TEST_SECRET = known
    poll()
    poll()
    assertNoLeak({ lines, files: writtenFile(output) })
    expect(lines).toEqual(['clean'])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(['clean'])
  })
})

test('metadata diagnostics withhold message-shaped values and scrub tokens', () => {
  const known = fakeToken('', 'known-g1z')
  const result = { object: diagnosticValue({ text: 'PRIVATE MESSAGE' }), text: diagnosticValue('PRIVATE MESSAGE'),
    token: diagnosticValue(fakeToken('sk-')),
    scrubbed: scrubDiagnosticText(`answer ${known} Bearer ${fakeToken('', 'bearer-g1z')} access_token="${fakeToken('', 'access-g1z')}"`, { API_KEY: known }) }
  assertNoLeak(result)
  expect(result).toEqual({ object: '<object>', text: '<string withheld>', token: '[REDACTED]',
    scrubbed: '{"redacted":"[REDACTED]"}' })
})

test('diagnostic reads reassemble split quotes, backslashes and five-character Unicode prefixes', () => {
  const key = '"access\\u005ftoken"'
  for (const encoded of [key, JSON.stringify(key).slice(1, -1)]) {
    for (let split = 1; split < encoded.length; split++) {
      const pending: string[] = []
      const first = decodeDiagnosticEscapes(encoded.slice(0, split), pending)
      const last = decodeDiagnosticEscapes(encoded.slice(split), pending)
      expect(`${first}${last}`).toBe('"access_token"')
    }
  }
})

function entry(offset: number, value: any, path = '/private/session.jsonl'): TranscriptEntry {
  return { offset, path, value, at: offset, kind: 'other' }
}

test('Claude wake diagnostics retain version, exact wrapper booleans and a bounded event without bodies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wake-evidence-'))
  try {
    const prefix = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "FileChanged": '
    const suffix = '\n</system-reminder>', secret = fakeToken('sk-'), body = 'PRIVATE WAKE ' + secret
    const cases: [unknown, boolean, boolean, string][] = [
      [prefix + body + suffix, true, true, 'FileChanged'],
      ...(['SessionStart:startup', 'SessionStart:resume'] as const).map(event =>
        [prefix.replace('"FileChanged"', `"${event}"`) + body + suffix, false, true, event] as [unknown, boolean, boolean, string]),
      [prefix.replace('"FileChanged"', '"SessionStart:clear"') + body + suffix, false, true, 'unrecognized'],
      [prefix.replace('"FileChanged"', `"${secret}"`) + body + suffix, false, true, 'unrecognized'],
      ['extra' + prefix + body + suffix, false, true, 'unrecognized'],
      [prefix + body + suffix + 'extra', true, false, 'unrecognized'],
      [body, false, false, 'unrecognized'], [null, false, false, 'unrecognized'], [undefined, false, false, 'unrecognized'],
      [[{ type: 'text', text: prefix + body + suffix }], false, false, 'unrecognized'],
    ]
    const transcripts = join(root, 'transcripts'); mkdirSync(transcripts)
    writeFileSync(join(transcripts, 'session.jsonl'), cases.map(([content]) => JSON.stringify({
      type: 'user', version: CLAUDE_COVERED_FORM_B_VERSION, origin: { kind: 'task-notification' }, message: { role: 'user', content },
    })).join('\n') + '\n')
    const records = await scenarioFailureRecords(transcripts, 'claude')
    for (const record of records) retainFailureLine(root, 'real-agent-failure-evidence: ' + JSON.stringify({ record }), v => v)
    const output = readFileSync(join(root, 'real-agent-failures.jsonl'), 'utf8')
    const retained = output.trim().split('\n').map(line => JSON.parse(line).record)
    expect(retained).toHaveLength(cases.length)
    for (const [i, [, starts, ends, event]] of cases.entries()) {
      expect(retained[i]).toMatchObject({ version: CLAUDE_COVERED_FORM_B_VERSION, message: {
        contentStartsWithClaudeWakePrefix: starts, contentEndsWithClaudeWakeSuffix: ends, claudeWakeEvent: event,
      } })
      expect(Object.keys(retained[i].message).sort()).toEqual([
        'claudeWakeEvent', 'content', 'contentEndsWithClaudeWakeSuffix', 'contentStartsWithClaudeWakePrefix', 'role',
      ])
    }
    expect(retained[0].message.content).toBe('<text withheld>')
    for (const absent of ['PRIVATE WAKE', secret, prefix, suffix]) expect(output).not.toContain(absent)
    assertNoLeak({ records, retained, output, file: writtenFile(join(root, 'real-agent-failures.jsonl')) })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('PostToolBatch evidence retains structure through disk capture without context, tool ids or secrets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hook-context-evidence-'))
  try {
    const transcripts = join(root, 'transcripts'); mkdirSync(transcripts)
    const secret = fakeToken('sk-'), appSecret = fakeToken(APP_TOKEN_PREFIX), botSecret = fakeToken(BOT_TOKEN_PREFIX), privateId = 'PRIVATE-CONTENT-ID'
    // Binary-derived layout; the target-version layout is NOT YET NATIVELY MEASURED.
    const attachment = { type: 'hook_additional_context', hookEvent: 'PostToolBatch', hookName: 'PostToolBatch',
      content: ['[agent-director: message 1 of 1]\nPRIVATE CONTEXT ' + privateId + secret,
        ' PRIVATE CONTEXT ' + secret, null, 42, { secret }, [secret]],
      toolUseID: privateId, accountMemoryBatch: { secret }, [secret]: secret, [appSecret]: appSecret, [botSecret]: botSecret }
    writeFileSync(join(transcripts, 'session.jsonl'), JSON.stringify({ type: 'attachment', attachment }) + '\n')
    const records = await scenarioFailureRecords(transcripts, 'claude'), emitted: string[] = []
    emitFailureEvidence({ scenario: 'fixture' }, records, line => emitted.push(line))
    for (const line of emitted) retainFailureLine(root, line, v => v)
    const file = join(root, 'real-agent-failures.jsonl'), output = readFileSync(file, 'utf8')
    const projected = JSON.parse(output.trim().split('\n')[1]!).record.attachment
    expect(projected).toEqual({ type: 'hook_additional_context', hookEvent: 'PostToolBatch', hookName: 'PostToolBatch',
      contentElementCount: 6, contentElementTypes: ['string', 'string', 'null', 'number', 'object', 'array'],
      contentStartsWithADMessage: [true, false, false, false, false, false],
      ownKeys: ['type', 'hookEvent', 'hookName', 'content', 'toolUseID', 'accountMemoryBatch', '[REDACTED]', '[REDACTED]', '[REDACTED]'] })
    for (const absent of ['PRIVATE CONTEXT', privateId, secret, appSecret, botSecret]) expect(output).not.toContain(absent)
    assertNoLeak({ records, emitted, output, file: writtenFile(file) })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([undefined, null, 'PRIVATE CONTEXT', 42, {}])('hook evidence with nonarray content %j does not infer an array', content => {
  const result = projectClaudeFailure(entry(1, { type: 'attachment', attachment: {
    type: 'hook_additional_context', hookEvent: { text: 'PRIVATE CONTEXT' }, hookName: 'PRIVATE CONTEXT', content,
  } }))
  expect(result.attachment).toMatchObject({ hookEvent: '<object>', hookName: '<string withheld>',
    contentElementCount: null, contentElementTypes: [], contentStartsWithADMessage: [] })
  expect(JSON.stringify(result)).not.toContain('PRIVATE CONTEXT')
  assertNoLeak(result)
})

test.each(['enqueue', 'dequeue', 'remove', 'popAll', 'PRIVATE QUEUE CONTENT'])('queue operation projection: %s', operation => {
  const result = projectClaudeFailure(entry(123, { type: 'queue-operation', operation, content: 'PRIVATE QUEUE CONTENT' }))
  expect(result).toMatchObject({ offset: 123, operation: operation === 'PRIVATE QUEUE CONTENT' ? 'unrecognized' : operation, batch_slots: 0 })
  expect(JSON.stringify(result)).not.toContain('PRIVATE QUEUE CONTENT')
  assertNoLeak(result)
})

test.each(['user string', 'user blocks', 'queued string', 'queued blocks'])('%s notification retention keeps linkage only and scrubs IDs', async shape => {
  const root = mkdtempSync(join(tmpdir(), 'notification-evidence-'))
  try {
    const transcripts = join(root, 'transcripts'); mkdirSync(transcripts)
    const secret = fakeToken('sk-'), text = `<task-notification><task-id>child</task-id><tool-use-id>agent-call</tool-use-id><status>completed</status><summary>PRIVATE SUMMARY</summary><result>PRIVATE ${secret}</result></task-notification>`
    const content = shape.endsWith('blocks') ? [{ type: 'text', text }, { type: 'image', source: secret }] : text
    const value = shape.startsWith('queued')
      ? { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', taskId: 'child', agentId: 'owner', source_uuid: 'notification', prompt: content } }
      : { type: 'user', message: { content } }
    writeFileSync(join(transcripts, 'session.jsonl'), JSON.stringify(value) + '\n' + JSON.stringify(value).replaceAll('child', secret) + '\n')
    const records = await scenarioFailureRecords(transcripts, 'claude')
    for (const record of records) retainFailureLine(root, 'real-agent-failure-evidence: ' + JSON.stringify({ event: 'transcript', record }), v => v)
    const output = readFileSync(join(root, 'real-agent-failures.jsonl'), 'utf8')
    const retained = output.trim().split('\n').map(line => JSON.parse(line).record)
    expect(retained[0].notification).toEqual({ 'task-id': 'child', 'tool-use-id': 'agent-call', status: 'completed' })
    expect(retained[1].notification['task-id']).toBe('[REDACTED]')
    if (shape.startsWith('queued')) expect(retained[0].attachment).toEqual({ type: 'queued_command', commandMode: 'task-notification', taskId: 'child', agentId: 'owner', source_uuid: 'notification' })
    expect(output).not.toContain('PRIVATE'); expect(output).not.toContain(secret)
    assertNoLeak({ records, retained, output, file: writtenFile(join(root, 'real-agent-failures.jsonl')) })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['rate_limit_exceeded', 'server_overloaded', 'internal_server_error', 'unauthorized',
  { http_connection_failed: { http_status_code: 503 } },
  { response_stream_connection_failed: { http_status_code: 429 } },
  { response_stream_disconnected: { http_status_code: null } },
  { response_too_many_failed_attempts: { http_status_code: 502 } },
  { active_turn_not_steerable: { turn_kind: 'compact' } },
])('Codex retains native error classification %j on error events and failed completion', codex_error_info => {
  const error = { message: 'PRIVATE', codex_error_info }
  const direct = projectCodexFailure(entry(10, { type: 'event_msg', payload: { type: 'error', ...error } }))
  const terminal = projectCodexFailure(entry(20, { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn', error } }))
  expect(direct.payload).toMatchObject({ type: 'error', message: '<text withheld>', codex_error_info })
  expect(terminal.payload).toMatchObject({ type: 'task_complete', turn_id: 'turn', error: { message: '<text withheld>', codex_error_info } })
  expect(JSON.stringify([direct, terminal])).not.toContain('PRIVATE')
})

test.each(['claude', 'codex'] as const)('%s preserves structured error facts through capture and retention without free text or tokens', async agent => {
  const root = mkdtempSync(join(tmpdir(), 'native-error-')), transcripts = join(root, 'transcripts')
  try {
    mkdirSync(transcripts)
    const secret = fakeToken('sk-'), error = { type: 'rate_limit_error', code: 'rate_limit_exceeded', status: 429,
      http_status: 429, status_code: 429, retryable: true, retry_after_ms: 3000, attempt: 0,
      cause: { name: 'APIError', code: secret, errno: 'ECONNRESET', retryable: false,
        response: { statusCode: 503, headers: { authorization: secret }, body: 'PRIVATE BODY' } },
      error: { type: 'overloaded_error', message: 'PRIVATE MESSAGE' },
      codex_error_info: { response_stream_disconnected: { http_status_code: null } },
      message: 'PRIVATE', details: { request: secret }, additional_details: 'PRIVATE DETAIL', stack: 'PRIVATE STACK',
      access_token: secret, request: { body: 'PRIVATE PROMPT' }, unknown: 'PRIVATE UNKNOWN' }
    const expected = { type: 'rate_limit_error', code: 'rate_limit_exceeded', status: 429, http_status: 429,
      status_code: 429, retryable: true, retry_after_ms: 3000, attempt: 0,
      cause: { name: 'APIError', code: '[REDACTED]', errno: 'ECONNRESET', retryable: false, response: { statusCode: 503 } },
      error: { type: 'overloaded_error', message: '<text withheld>' },
      codex_error_info: { response_stream_disconnected: { http_status_code: null } },
      message: '<text withheld>', details: '<text withheld>', additional_details: '<text withheld>', stack: '<text withheld>' }
    const value = agent === 'claude'
      ? { type: 'assistant', isApiErrorMessage: true, error, message: { role: 'assistant', error, content: 'PRIVATE TEXT' } }
      : { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn', error } }
    writeFileSync(join(transcripts, 'session.jsonl'), JSON.stringify(value) + '\n')
    const records = await scenarioFailureRecords(transcripts, agent)
    for (const record of records) retainFailureLine(root, 'real-agent-failure-evidence: ' + JSON.stringify({ event: 'transcript', record }), v => v)
    const text = readFileSync(join(root, 'real-agent-failures.jsonl'), 'utf8'), retained = JSON.parse(text).record
    if (agent === 'claude') { expect(retained.error).toEqual(expected); expect(retained.message.error).toEqual(expected) }
    else expect(retained.payload.error).toEqual(expected)
    expect(text).not.toContain('PRIVATE'); expect(text).not.toContain(secret)
    assertNoLeak({ records, retained, text, file: writtenFile(join(root, 'real-agent-failures.jsonl')) })
    expect(statSync(join(root, 'real-agent-failures.jsonl')).mode & 0o777).toBe(0o600)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('error projection keeps null/false and fails closed for malformed, deep or text-shaped metadata', () => {
  for (const error of [null, false, 'refusal']) expect(projectClaudeFailure(entry(0, { error }))).toMatchObject({ error })
  const cyclic: any = { code: 'bounded' }; cyclic.cause = cyclic
  const result = projectCodexFailure(entry(0, { payload: { error: cyclic, codex_error_info: ['PRIVATE'],
    code: 'PRIVATE CODE', status: { message: 'PRIVATE' }, retryable: false } }))
  const text = JSON.stringify(result)
  expect(text).toContain('<error depth limit>'); expect(text).not.toContain('PRIVATE')
  expect(result.payload).toMatchObject({ code: '<string withheld>', status: '<object>', retryable: false, codex_error_info: '<array>' })
})

test('case projection retains scrubbed assistant/tool text and excludes prompts and foreign sessions', () => {
  const v = valid(); Object.assign(v, { type: 'assistant', parentUuid: 'take', isApiErrorMessage: true, error: 'refusal', isSynthetic: true, isMeta: false })
  v.message.stop_reason = 'refusal'; v.message.model = '<synthetic>'
  v.message.content = [{ type: 'text', text: `refused ${fakeToken('sk-')}` }, { type: 'tool_use', name: 'Write', input: { content: `write ${fakeToken('sk-')}` } },
    { type: 'tool_use', name: 'mcp__slack-channel-router__reply', input: { text: `reply ${fakeToken(BOT_TOKEN_PREFIX)}` } }]
  const records = claudeFailureRecords([{ kind: 'sent', seq: 3, transcript_path: '/private/session.jsonl', transcript_size: 20 }],
    [entry(10, v), entry(20, { type: 'user', message: { content: 'PRIVATE PROMPT' } }), entry(30, v), entry(31, v, '/foreign/session.jsonl')], 3)
  expect(records).toHaveLength(2)
  expect(records[1]).toMatchObject({ type: 'assistant', isApiErrorMessage: true, isSynthetic: true, error: 'refusal', message: { stop_reason: 'refusal', model: '<synthetic>' } })
  assertNoLeak(records)
  const text = JSON.stringify(records)
  for (const absent of ['PRIVATE PROMPT', 'fakeCredential123']) expect(text).not.toContain(absent)
  expect(text).toContain('Write'); expect(text).toContain('refused [REDACTED]'); expect(text).toContain('reply [REDACTED]')
  expect(text).toContain('write [REDACTED]')
})

describe('retainFailureLine', () => {
  let root: string, output: string, file: string
  const line = 'real-agent-failure-evidence: {"event":"failure"}'
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'failure-append-')))
    output = join(root, 'evidence')
    mkdirSync(output, { mode: 0o700 })
    file = join(output, 'real-agent-failures.jsonl')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function append(dir: string, trial: number) {
    return retainFailureLine(dir, line, text => text, { trial, note: fakeToken('sk-', 'context') })
  }
  function expectWithheld(raw: string, env: Record<string, string> = {}, scrubInput = raw) {
    const scrubbed = scrubDiagnosticText(scrubInput, env)
    const appended = retainFailureLine(output, AI_FAILURE_PREFIX + raw, text => text, {}, Object.values(env))
    assertNoLeak({ scrubbed, appended, file: writtenFile(file) })
    expect(appended).toBe(true)
    const marker = '{"redacted":"[REDACTED]"}'
    expect(scrubbed).toBe(marker)
    expect(readFileSync(file, 'utf8')).toBe(marker + '\n')
  }
  test.each([
    ['OPENAI_API_KEY', 0, 0], ['personal_access_token', 1, 0], ['refresh_token', 2, 0],
    ['access_token', 15, 1], ['CI_OPENAI_API_KEY', 1, 2], ['OPENAI_API_KEY_BACKUP', 1, 0],
  ] as const)('withholds padded %s under %i JSON and %i Unicode layers', (field, wraps, escapes) => {
    let key: string = field
    for (let i = 0; i < escapes; i++) key = key.replace(/./g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
    const opaque = fakeToken('', field.replaceAll('_', '-') + '-g1z')
    let raw = JSON.stringify({ [field]: '  ' + opaque + ' two words  ' }).replace(field, key)
    for (let i = 0; i < wraps; i++) raw = JSON.stringify({ message: raw })
    expectWithheld(raw)
  })
  test('withholds a padded assignment mixed with otherwise safe metadata', () => {
    const message = `OPENAI_API_KEY="  ${fakeToken('', 'api-g1z')}  "`
    expectWithheld(JSON.stringify({ trial: 1, message, model }))
  })
  test('withholds a form-encoded login in a diagnostic URL', () => {
    const login = `{"CI.Access Token.Backup" : "  ${fakeToken('', 'access-g2z')}  "}`
    expectWithheld(JSON.stringify({ message: 'https://example.invalid/?' + new URLSearchParams({ login }) }))
  })
  test('withholds a field even when a short mask erases part of its name', () => {
    const message = `OPENAI_API_KEY_BACKUP=${fakeToken('', 'backup-g1z')}`
    expectWithheld(JSON.stringify({ message }), { API_KEY: 'KEY' })
  })
  test.each(['original', 'refreshed'] as const)('withholds the %s known value under an unrelated form label', generation => {
    const known = { original: fakeToken('', 'refresh-g1z') + ' two+words', refreshed: fakeToken('', 'refresh-g2z') + ' two+words' }
    const note = new URLSearchParams({ detail: known[generation].replace(' ', '   ') }).toString()
    expectWithheld(JSON.stringify({ note }), { ORIGINAL_TOKEN: known.original, REFRESHED_TOKEN: known.refreshed })
  })
  test('withholds a known value recovered by parsing JSON after form decoding', () => {
    const { known, form: note } = formEncodedJsonToken()
    expectWithheld(JSON.stringify({ note }), { OPENAI_API_KEY: known }, note)
  })
  test('keeps non-sensitive matrix usage and model metadata intact', () => {
    const raw = JSON.stringify({ model, trial: 2, tokens: { input: 7, output: 3, cache_read: 5, cache_creation: 1 } })
    const known = fakeToken('', 'unrelated-g1z')
    const scrubbed = scrubDiagnosticText(raw, { API_KEY: known })
    const appended = retainFailureLine(output, AI_FAILURE_PREFIX + raw, text => text, {}, [known])
    assertNoLeak({ scrubbed, appended, file: writtenFile(file) })
    expect(scrubbed).toBe(raw)
    expect(appended).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(raw + '\n')
  })
  test('withholds an unresolved escape after 16 layers but keeps a fully decoded diagnostic', () => {
    // The JSON wrapper escapes the first backslash. Each u005c then reveals another escape.
    const wrapped = (slashes: number) => JSON.stringify({ message: '\\' + 'u005c'.repeat(slashes) + 'u0061' })
    const safe = wrapped(14)
    expect(scrubDiagnosticText(safe, {})).toBe(safe)
    expectWithheld(wrapped(15))
  })
  function refused(dir: string, target: string) {
    const before = readFileSync(target)
    let caught: unknown
    try { append(dir, 1) } catch (error) { caught = error }
    assertNoLeak(caught)
    expect(readFileSync(target).equals(before)).toBe(true)
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('Unsafe or unreadable output entry')
    expect(inspect(caught, { showHidden: true }).includes(root)).toBe(false)
  }
  test('ignores unrelated lines and appends two private records with scrubbed context', () => {
    expect(retainFailureLine(output, 'ordinary output', text => text)).toBe(false)
    expect(existsSync(file)).toBe(false)
    for (const trial of [1, 2]) expect(append(output, trial)).toBe(true)
    assertNoLeak(writtenFile(file))
    const stat = statSync(file)
    expect(stat.mode & 0o777).toBe(0o600)
    expect(stat.nlink).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe([1, 2].map(trial =>
      JSON.stringify({ event: 'failure', trial, note: '[REDACTED]' }) + '\n').join(''))
  })
  test.each(['hard link', 'symlink', 'aliased parent'])('refuses %s redirection without changing the private target', kind => {
    const target = kind === 'aliased parent' ? file : join(root, 'private')
    writeFileSync(target, fakeToken('', 'private-target'), { mode: 0o600 })
    if (kind === 'aliased parent') {
      // The output directory itself is real, but reached through a linked ancestor.
      symlinkSync(root, join(root, 'alias'))
      refused(join(root, 'alias', 'evidence'), target)
    } else {
      if (kind === 'hard link') linkSync(target, file)
      else symlinkSync(target, file)
      refused(output, target)
    }
  })
  test.skipIf(process.getuid?.() !== 0)('refuses a foreign file or output directory (chown requires root)', () => {
    writeFileSync(file, fakeToken('', 'private-target'), { mode: 0o600 })
    for (const path of [file, output]) {
      const { uid, gid } = statSync(path)
      chownSync(path, 65534, 65534)
      try { refused(output, file) } finally { chownSync(path, uid, gid) }
    }
  })
  test.skipIf(!mkfifoAvailable())('refuses a FIFO without waiting for a reader (mkfifo required)', () => {
    makeFifo(file)
    const result = runInFakeHome({ home: root, modulePath: join(import.meta.dir, 'real-agent/ai-failure-diagnostics.ts'),
      input: { output, line, credentials: join(import.meta.dir, 'test-helpers/credentials.ts') }, timeoutMs: 3000,
      call: `
        const { assertNoLeak, fakeToken } = await import(input.credentials)
        let caught
        try { mod.retainFailureLine(input.output, input.line, text => text, { note: fakeToken('sk-', 'context') }) }
        catch (error) { caught = error }
        assertNoLeak(caught)
        const { inspect } = await import('node:util')
        console.log(caught instanceof Error && caught.message === 'Unsafe or unreadable output entry'
          && !inspect(caught, { showHidden: true }).includes(input.output))
      ` })
    expect(result.observedHomedir).toBe(root)
    assertNoLeak(result)
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.payloadStdout).toBe('true\n')
    expect(statSync(file).isFIFO()).toBe(true)
  }, 10000)
})

test('failure JSONL keeps scrubbed reply/edit destinations and assistant text through both redaction stages', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reply-evidence-')), transcripts = join(root, 'transcripts')
  try {
    mkdirSync(transcripts)
    const secret = fakeToken('sk-'), coordinatorSecret = 'coordinator-only-private-value'
    const text = `JSON read-back <@U0BOT> ${secret} ${coordinatorSecret}`
    const content = [
      ...['reply', 'edit_message'].map(name => ({ type: 'tool_use', name: `mcp__slack-channel-router__${name}`,
        input: { chat_id: 'C0TESTCHAN1', message_id: '1792000000.000300', text, files: ['PRIVATE FILE'] } })),
      { type: 'text', text: `Sent. ${secret}` },
      { type: 'thinking', thinking: 'PRIVATE THINKING', text: 'PRIVATE THINKING' },
      { type: 'tool_use', name: 'Write', input: { text: 'file data', content: 'file data' } },
      { type: 'tool_result', tool_use_id: 'post', content: 'PRIVATE RESULT' },
    ]
    writeFileSync(join(transcripts, 'session.jsonl'), [
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'PRIVATE PROMPT' }] } },
      { type: 'assistant', message: { role: 'assistant', content } },
    ].map(v => JSON.stringify(v)).join('\n') + '\n')
    const lines: string[] = []
    await captureFailureEvidence('claude', transcripts, { scenario: 'ac11-retention' }, join(root, 'absent-states'), line => lines.push(line))
    const emitted = lines.join('\n')
    expect(emitted).not.toContain(secret)
    assertNoLeak({ lines, emitted })
    for (const line of lines) retainFailureLine(root, line, value => value.replaceAll(coordinatorSecret, '[COORDINATOR REDACTED]'))
    const retained = readFileSync(join(root, 'real-agent-failures.jsonl'), 'utf8')
    const blocks = retained.trim().split('\n').map(line => JSON.parse(line))
      .find(value => value.record?.type === 'assistant').record.message.content
    for (const block of blocks.slice(0, 2)) expect(block.input).toEqual({ chat_id: 'C0TESTCHAN1',
      message_id: '1792000000.000300', text: 'JSON read-back <@U0BOT> [REDACTED] [COORDINATOR REDACTED]' })
    expect(blocks[2].text).toBe('Sent. [REDACTED]')
    expect(blocks[4].input).toEqual({ text: 'file data', content: 'file data' })
    expect(retained).not.toContain('PRIVATE'); expect(retained).not.toContain(secret); expect(retained).not.toContain(coordinatorSecret)
    expect(statSync(join(root, 'real-agent-failures.jsonl')).mode & 0o777).toBe(0o600)
    assertNoLeak({ lines, emitted, retained, blocks, file: writtenFile(join(root, 'real-agent-failures.jsonl')) })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['recognizable', 'environment-known'] as const)(
  'retained %s text is scrubbed before the 4096-character bound and malformed reply fields stay withheld', kind => {
    const secret = fakeToken(kind === 'recognizable' ? 'sk-' : '', 'boundary')
    const prior = process.env.CSCB_DIAGNOSTIC_TEST_SECRET
    try {
      if (kind === 'environment-known') process.env.CSCB_DIAGNOSTIC_TEST_SECRET = secret
      const suffix = '[truncated]', prefixLimit = 4096 - suffix.length
      // Keep all but five credential characters inside the actual retained
      // prefix, including its leak sentinel. Truncate-first loses the full
      // opaque spelling needed by the environment-based scrubber.
      const prefix = 'a'.repeat(prefixLimit - secret.length + 4) + ' ', tail = ' ' + 'z'.repeat(5000)
      expect(prefix.length).toBeLessThan(prefixLimit)
      expect(prefix.length + secret.length).toBeGreaterThan(prefixLimit)
      const text = prefix + secret + tail
      const projected = projectClaudeFailure(entry(0, { type: 'assistant', message: { role: 'assistant', content: [
        { type: 'text', text },
        { type: 'tool_use', name: 'mcp__slack-channel-router__reply', input: { text, chat_id: text, message_id: text } },
        { type: 'tool_use', name: 'mcp__slack-channel-router__edit_message', input: { text: { private: secret }, chat_id: [secret], message_id: 3 } },
      ] } }))
      const blocks = projected.message.content as any[]
      assertNoLeak({ projected, blocks })
      expect(typeof blocks[0].text).toBe('string')
      expect(blocks[1].input).toBeDefined()
      const expected = (prefix + '[REDACTED]' + tail).slice(0, prefixLimit) + suffix
      for (const retained of [blocks[0].text, ...Object.values(blocks[1].input)]) {
        expect(typeof retained).toBe('string')
        expect((retained as string).length).toBe(4096)
        expect(retained).toBe(expected)
      }
      expect(blocks[2].input).toEqual({ text: '<object>', chat_id: '<array>', message_id: 3 })
    } finally {
      if (prior === undefined) delete process.env.CSCB_DIAGNOSTIC_TEST_SECRET
      else process.env.CSCB_DIAGNOSTIC_TEST_SECRET = prior
    }
  })

for (const kind of ['recognizable', 'environment-known'] as const) test.each(['short', 'boundary'])(
  `non-reply tool input retains a scrubbed ${kind} %s Bash command through failure JSONL`, async shape => {
    const root = mkdtempSync(join(tmpdir(), 'tool-input-evidence-')), transcripts = join(root, 'transcripts')
    const secret = fakeToken(kind === 'recognizable' ? 'sk-' : '', 'tool-input')
    const prior = process.env.CSCB_TOOL_INPUT_TEST_SECRET
    try {
      if (kind === 'environment-known') process.env.CSCB_TOOL_INPUT_TEST_SECRET = secret
      const suffix = '[truncated]', prefixLimit = 4096 - suffix.length
      const prefix = shape === 'boundary' ? 'a'.repeat(prefixLimit - secret.length + 4) + ' ' : 'printf %s '
      const tail = shape === 'boundary' ? ' ' + 'z'.repeat(5000) : ''
      if (shape === 'boundary') {
        expect(prefix.length).toBeLessThan(prefixLimit)
        expect(prefix.length + secret.length).toBeGreaterThan(prefixLimit)
      }
      const scrubbed = prefix + '[REDACTED]' + tail
      const expected = scrubbed.length > 4096 ? scrubbed.slice(0, prefixLimit) + suffix : scrubbed
      const value = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash',
        input: { command: prefix + secret + tail, description: `inspect ${secret}` } }] } }
      const projected = projectClaudeFailure(entry(0, value))
      assertNoLeak(projected)
      expect((projected.message.content as any[])[0].input?.command).toBe(expected)
      expect((projected.message.content as any[])[0].input.description).toBe('inspect [REDACTED]')
      mkdirSync(transcripts)
      writeFileSync(join(transcripts, 'session.jsonl'), JSON.stringify(value) + '\n')
      const lines: string[] = []
      await captureFailureEvidence('claude', transcripts, { scenario: 'tool-input' }, join(root, 'absent-states'), line => lines.push(line))
      assertNoLeak({ projected, lines })
      for (const line of lines) retainFailureLine(root, line, text => text)
      const path = join(root, 'real-agent-failures.jsonl'), retained = readFileSync(path, 'utf8')
      const record = retained.trim().split('\n').map(line => JSON.parse(line)).find(row => row.event === 'transcript').record
      assertNoLeak({ projected, lines, record, retained, file: writtenFile(path) })
      expect(record.message.content[0].input.command).toBe(expected)
      expect(JSON.stringify(record.message.content[0].input).length).toBeLessThanOrEqual(16384)
    } finally {
      if (prior === undefined) delete process.env.CSCB_TOOL_INPUT_TEST_SECRET
      else process.env.CSCB_TOOL_INPUT_TEST_SECRET = prior
      rmSync(root, { recursive: true, force: true })
    }
  })

function toolBlockEvidence(blocks: unknown[]) {
  const root = mkdtempSync(join(tmpdir(), 'tool-input-repair-'))
  try {
    const projected = projectClaudeFailure(entry(0, { type: 'assistant', message: { role: 'assistant', content: blocks } }))
    const lines: string[] = []
    emitFailureEvidence({ scenario: 'tool-input-repair' }, [projected], line => lines.push(line))
    for (const line of lines) retainFailureLine(root, line, text => text)
    const path = join(root, 'real-agent-failures.jsonl'), retained = readFileSync(path, 'utf8')
    const emitted = JSON.parse(lines[1]!.slice(lines[1]!.indexOf('{'))).record
    const record = retained.trim().split('\n').map(line => JSON.parse(line)).find(row => row.event === 'transcript').record
    assertNoLeak({ projected, lines, emitted, record, retained, file: writtenFile(path) })
    return { projected, emitted, record }
  } finally { rmSync(root, { recursive: true, force: true }) }
}

const credentialStringMarker = '[REDACTED: credential-bearing string]'
test.each(['client', 'export', 'boundary', 'nested', 'description', 'key'])(
  'tool input string repair withholds %s quoted credentials through all evidence stages', shape => {
    const secret = fakeToken('', 'quoted-input')
    const command = shape === 'export' ? "export PASSWORD='prefix " + secret + "'"
      : shape === 'boundary' ? "client --password='prefix " + 'p '.repeat(2200) + secret + "'"
      : "client --password='prefix " + secret + "'"
    if (shape === 'boundary') {
      expect(command.indexOf('password')).toBeLessThan(4096)
      expect(command.indexOf(secret)).toBeGreaterThan(4096)
    }
    const input = shape === 'nested' ? { nested: [{ description: command }] }
      : shape === 'description' ? { description: command }
      : shape === 'key' ? { [command]: 'ignored' } : { command }
    const expected = shape === 'nested' ? { nested: [{ description: credentialStringMarker }] }
      : shape === 'description' ? { description: credentialStringMarker }
      : shape === 'key' ? { [credentialStringMarker]: '[REDACTED]' } : { command: credentialStringMarker }
    for (const record of Object.values(toolBlockEvidence([{ type: 'tool_use', name: 'Bash', input }]))) {
      expect(record.message.content[0].input).toEqual(expected)
    }
  })

test.each(['KeY', 'ToKeN', 'SeCrEt', 'PaSsWoRd', 'CrEdEnTiAl', 'AuThOrIzAtIoN', 'CoOkIe'])(
  'tool input string repair withholds the whole string containing %s anywhere', term => {
    const input = { nested: ['prefix-' + term + '-suffix ' + fakeToken('', 'unlisted-input')] }
    for (const record of Object.values(toolBlockEvidence([{ type: 'tool_use', name: 'Write', input }]))) {
      expect(record.message.content[0].input).toEqual({ nested: [credentialStringMarker] })
    }
  })

test.each(['echo LONG-OK > /tmp/omv-scratch/wa/long.txt', 'wc -c file'])(
  'tool input string repair preserves benign command %s exactly', command => {
    for (const record of Object.values(toolBlockEvidence([{ type: 'tool_use', name: 'Bash', input: { command } }]))) {
      expect(record.message.content[0].input).toEqual({ command })
    }
  })

test.each(['password-space', 'api-key-object', 'api-key-array', 'nested-sensitive-keys'])(
  'tool input repair structurally redacts %s through projection, emission and retained JSONL', shape => {
    const secret = fakeToken('', 'contextual-tool-input')
    const input = shape === 'password-space' ? { password: 'prefix ' + secret }
      : shape === 'api-key-object' ? { api_key: { value: secret } }
      : shape === 'api-key-array' ? { api_key: [secret] }
      : { nested: [{ PaSsWoRd: 'prefix ' + secret, API_KEY: { value: secret }, access_token: [secret],
        secret: { value: secret }, authorization: 'prefix ' + secret, cookie: [secret], credential: secret }] }
    for (const record of Object.values(toolBlockEvidence([{ type: 'tool_use', name: 'Write', input }]))) {
      const retained = record.message.content[0].input
      expect(retained).toEqual(shape === 'nested-sensitive-keys'
        ? { nested: [{ [credentialStringMarker]: '[REDACTED]' }] }
        : { [credentialStringMarker]: '[REDACTED]' })
    }
  })

test.each(['oversized', 'credential-string'])('tool input repair %s retains markers, never a preview', shape => {
  const input = { command: shape === 'oversized' ? '\u0000'.repeat(4096) : 'password="opaque"',
    password: 'prefix ' + fakeToken('', 'fallback') }
  for (const record of Object.values(toolBlockEvidence([{ type: 'tool_use', name: 'Bash', input }]))) {
    expect(record.message.content[0].input).toEqual(shape === 'oversized' ? { truncated: true }
      : { command: credentialStringMarker, [credentialStringMarker]: '[REDACTED]' })
  }
})

test.each(['mixed-large', 'many-small', 'escaped-text'])(
  'tool input repair aggregate record cap covers %s blocks through emission and retained JSONL', shape => {
    const blocks = Array.from({ length: 1000 }, (_, i) => shape === 'many-small'
      ? { type: 'tool_use', name: 'Bash', input: { command: 'true' } }
      : i % 3 === 0 ? { type: 'text', text: shape === 'escaped-text' ? '\u0000'.repeat(4096) : 'a'.repeat(4096) }
      : i % 3 === 1 ? { type: 'tool_use', name: 'Bash', input: { command: 'b'.repeat(4096) } }
      : { type: 'tool_use', name: 'mcp__slack-channel-router__reply', input: { chat_id: 'C0TESTCHAN1', message_id: '1.2', text: 'c'.repeat(4096) } })
    for (const record of Object.values(toolBlockEvidence(blocks))) {
      expect(JSON.stringify(record).length).toBeLessThanOrEqual(32768)
      expect(record.message.content.length).toBeLessThanOrEqual(32)
      expect(record.truncated).toBe(true)
      expect(record.message.content.length).toBeGreaterThan(0)
    }
  })

test.each(['claude', 'codex'] as const)('tool input repair aggregate cap also covers %s metadata', agent => {
  const value = { type: 'assistant', permission_denials: Array.from({ length: 1000 }, () => ({ tool_name: 'a'.repeat(256) })),
    error: { cause: { code: 'b'.repeat(256) } }, payload: { content: Array.from({ length: 1000 }, () => ({ type: 'text' })) },
    message: { role: 'assistant', content: [] } }
  const record = (agent === 'claude' ? projectClaudeFailure : projectCodexFailure)(entry(0, value))
  assertNoLeak(record)
  expect(JSON.stringify(record).length).toBeLessThanOrEqual(32768)
  expect(record.truncated).toBe(true)
})

test.each(['Write', 'Edit', 'mcp__other__tool'])('non-reply tool input preserves %s paths and nested string fields', name => {
  const input = { file_path: '/tmp/fixture.txt', nested: { text: 'input data' }, enabled: true }
  const projected = projectClaudeFailure(entry(0, { type: 'assistant', message: { role: 'assistant',
    content: [{ type: 'tool_use', name, input }] } }))
  assertNoLeak(projected)
  expect((projected.message.content as any[])[0].input).toEqual(input)
})

test('non-reply tool input bounds depth, field count, nodes and total serialized size while scrubbing keys', () => {
  let deep: unknown = { hidden: 'WITHHELD_AT_DEPTH' }
  for (let i = 0; i < 8; i++) deep = { next: deep }
  const inputs = [deep, Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`field${i}`, `value${i}`])),
    Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`branch${i}`,
      Object.fromEntries(Array.from({ length: 16 }, (_, j) => [`leaf${j}`, 'node-value']))])),
    { command: '\u0000'.repeat(4096) }, { [fakeToken('sk-')]: fakeToken(BOT_TOKEN_PREFIX) },
    { api_key: fakeToken('', 'unlisted') }, Array.from({ length: 32 }, (_, i) => i)]
  const projected = projectClaudeFailure(entry(0, { type: 'assistant', message: { role: 'assistant',
    content: inputs.map(input => ({ type: 'tool_use', name: 'Bash', input })) } }))
  assertNoLeak(projected)
  const retained = (projected.message.content as any[]).map(block => block.input)
  expect(retained.every(input => input !== undefined)).toBe(true)
  for (const input of retained) expect(JSON.stringify(input).length).toBeLessThanOrEqual(16384)
  expect(JSON.stringify(retained[0])).not.toContain('WITHHELD_AT_DEPTH')
  expect(JSON.stringify(retained[0])).toContain('[truncated]')
  expect(retained[1].field15).toBe('value15'); expect(retained[1].field16).toBeUndefined()
  expect((JSON.stringify(retained[2]).match(/node-value/g) ?? []).length).toBeLessThanOrEqual(64)
  expect(JSON.stringify(retained[2])).toContain('[truncated]')
  expect(retained[3]).toEqual({ truncated: true })
  expect(retained[4]).toEqual({ '[REDACTED]': '[REDACTED]' })
  expect(retained[5]).toEqual({ [credentialStringMarker]: '[REDACTED]' })
  expect(retained[6]).toHaveLength(17)
  expect(retained[6][15]).toBe(15); expect(retained[6][16]).toBe('[truncated]')
})

/** Execute the actual guarded CLI block, with only its fixed image-marker
 * check admitted. Imports remain import-safe. The capture observer forwards
 * every argument unchanged to the real helper and records its entry for the
 * parent; all argv destructuring and CLI routing come from the source AST. */
function writeDiagnosticsCliAdapter(file: string, captureMark: string) {
  const module = resolve('tests/real-agent/ai-failure-diagnostics.ts'), source = readFileSync(module, 'utf8')
  const tree = ts.createSourceFile(module, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const main = tree.statements.find((s): s is ts.IfStatement => ts.isIfStatement(s) && s.expression.getText(tree) === 'import.meta.main')
  if (!main) throw new Error('diagnostics CLI block not found')
  const body = new Bun.Transpiler({ loader: 'ts' }).transformSync(`
    const { process, console, existsSync, readFileSync, captureFailureEvidence, projectFailureState,
      diagnosticValue, emitFailureEvidence } = deps;
    return (async () => ${main.thenStatement.getText(tree)})();
  `)
  writeFileSync(file, `import { existsSync as diskExists, readFileSync, writeFileSync } from 'node:fs';
import * as diagnostics from ${JSON.stringify(module)};
const scenarioRoot = process.env.SCENARIO_ROOT;
const capture = new Proxy(diagnostics.captureFailureEvidence, { apply(target, receiver, args) {
  if (!diskExists(scenarioRoot)) throw new Error('capture ran after cleanup');
  writeFileSync(${JSON.stringify(captureMark)}, JSON.stringify({ agent: args[0], snapshotDirectory: args[5] ?? null }));
  return Reflect.apply(target, receiver, args);
} });
await new Function('deps', ${JSON.stringify(body)})({ ...diagnostics, process: { argv: process.argv }, console,
  existsSync: path => path === '/etc/cscb-ci-image' ? true : diskExists(path), readFileSync, captureFailureEvidence: capture });
`)
}

test.each(['local', 'local fallback', 'scheduler'])('contained Claude job forwards only native inputs to both trials: %s', route => {
  const root = mkdtempSync(join(tmpdir(), 'claude-job-'))
  try {
    const entry = readFileSync(resolve('docker/real-agent-job.sh'), 'utf8')
    const job = entry.match(/^export REAL_AGENT_CLAUDE_VERSION=[\s\S]*?^    wait "\$trial_pid" \|\| rc=\$\?$/m)![0]
      .replaceAll('/tmp/', '$HOME/')
    const scheduler = readFileSync(resolve('scripts/sched-lanes/template/entry-heavy.sh'), 'utf8')
      .match(/^    claude\)\n([\s\S]*?)^        version=/m)![1]
    // Start after version verification and stop before result parsing. No tools
    // on PATH. Inspect the exported inputs and trial overrides at the gosu boundary.
    const child = spawnSync('/bin/bash', ['-c', `set -euo pipefail
      version=${CLAUDE_COVERED_FORM_B_VERSION}
      expected_key="$CI_ANTHROPIC_API_KEY"
      expected_ai="${route === 'local fallback' ? 'test/base' : 'test/ai'}"
      ${route === 'scheduler' ? scheduler : ''}
      install() { :; }
      tail() { :; }
      gosu() {
        [[ "$2" == env ]] || return 0
        [[ ! -v CI_ANTHROPIC_API_KEY && ! -v CI_ANTHROPIC_BASE_URL && ! -v CI_ANTHROPIC_MODEL && ! -v CI_ANTHROPIC_AI_MODEL ]] || return 10
        [[ "$ANTHROPIC_API_KEY" == "$expected_key" && "$ANTHROPIC_BASE_URL" == https://stub.invalid ]] || return 11
        [[ "$ANTHROPIC_MODEL" == test/base && "$REAL_AGENT_AI_MODEL" == "$expected_ai" ]] || return 12
        for name in ANTHROPIC_API_KEY ANTHROPIC_BASE_URL ANTHROPIC_MODEL REAL_AGENT_AI_MODEL; do
          [[ "\${!name@a}" == *x* ]] || return 13
        done
        expected=test/base
        if [[ "$script" == *test-111-* ]]; then expected="$expected_ai"; fi
        [[ "$5" == "ANTHROPIC_MODEL=$expected" && "$6" == "REAL_AGENT_MODEL_PIN=$expected" ]] || return 14
        printf '%s\\n' "$script" >> "$HOME/visited"
      }
      set -- integration/test-32-fmk-real-order.sh:1:default real-agent/test-111-fmk-real-ai-ac11.sh:1:opus
      ${job}
        (( rc == 0 )) || exit "$rc"
      done`], {
      cwd: root, encoding: 'utf8', timeout: 3000, env: hostSafeChildEnv(root, { tools: [], extras: {
        CI_ANTHROPIC_API_KEY: fakeToken('', 'contained-claude'), CI_ANTHROPIC_BASE_URL: 'https://stub.invalid',
        CI_ANTHROPIC_MODEL: 'test/base', ...(route === 'local fallback' ? {} : { CI_ANTHROPIC_AI_MODEL: 'test/ai' }),
      } }),
    })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
    expect(child.status).toBe(0)
    expect(child.stderr).toBe('')
    expect(readFileSync(join(root, 'visited'), 'utf8').trimEnd().split('\n'))
      .toEqual(['integration/test-32-fmk-real-order.sh', 'real-agent/test-111-fmk-real-ai-ac11.sh'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([[0, false], [1, false], [0, true]] as const)('shared cleanup retains every native case, initial status=%s, late failure=%s', (status, late) => {
  const root = mkdtempSync(join(tmpdir(), 'real-cleanup-')), scenario = join(root, 'scenario'), home = join(scenario, 'home')
  try {
    const transcripts = join(home, '.claude/projects/project'), side = join(transcripts, 'session/subagents')
    mkdirSync(side, { recursive: true })
    writeFileSync(join(transcripts, 'session.jsonl'), JSON.stringify({ ...valid(), type: 'assistant' }) + '\n')
    writeFileSync(join(side, 'agent-child.jsonl'), JSON.stringify({ type: 'user', agentId: 'child', sessionId: 'session', isSidechain: true,
      toolDenialKind: 'permission-rule', toolDenialEndsTurn: true, message: { content: [{ type: 'tool_result', tool_use_id: 'probe', is_error: true, content: 'PRIVATE RESULT' }] } }) + '\n')
    const harness = readFileSync(resolve('tests/integration/lib/scenario.sh'), 'utf8')
    const cleanup = harness.slice(harness.indexOf('_scenario_cleanup() {'), harness.indexOf('\n# ---------------------------------------------------------------------------\n# Polling', harness.indexOf('_scenario_cleanup() {')))
    const helper = join(root, 'capture.ts'), captureMark = join(root, 'capture-entry.json')
    writeDiagnosticsCliAdapter(helper, captureMark)
    const personas = join(scenario, 'personas.jsonl')
    writeFileSync(personas, JSON.stringify({ name: 'native' }) + '\n')
    const script = join(root, 'cleanup.sh')
    writeFileSync(script, `set -eu
SCENARIO_FMK=0
_SCENARIO_STATE_DIRS=()
_SCENARIO_SERVER_PIDS=()
_SCENARIO_TRACKED_PIDS=()
_SCENARIO_EXIT_HOOKS=(${late ? 'late_failure' : ''})
_SCENARIO_BEFORE_CLEANUP_HOOKS=()
_SCENARIO_FAILURE_HOOKS=()
on_before_cleanup() { _SCENARIO_BEFORE_CLEANUP_HOOKS+=("$1"); }
on_failure() { _SCENARIO_FAILURE_HOOKS+=("$1"); }
late_failure() { return 1; }
persona_key() { printf '%s' "$1"; }
real_instance() { printf own-row; }
real_ad() { printf '%s' '{"state":"working","family_state":"working","pane":"PRIVATE PANE"}'; }
source ${JSON.stringify(resolve('tests/integration/lib/real-failure.sh'))}
REAL_FAILURE_HELPER=${JSON.stringify(helper)}
${cleanup}
trap _scenario_cleanup EXIT
exit ${status}
`)
    const result = spawnSync('bash', [script], { encoding: 'utf8', env: hostSafeChildEnv(home, { tools: ['bash', 'bun', 'jq', 'rm'], extras: {
      SCENARIO_ROOT: scenario, SLACK_STATE_DIR: scenario, TEST_NAME: 'test-101-native', REAL_PERSONAS: personas, REAL_AGENT_TRIAL: '1',
      SCENARIO_FIXTURES: resolve('tests/integration/fixtures'),
    } }) })
    const failed = status !== 0 || late
    expect(existsSync(captureMark)).toBe(failed)
    if (failed) expect(JSON.parse(readFileSync(captureMark, 'utf8'))).toEqual({ agent: 'claude', snapshotDirectory: null })
    expect(result.status).toBe(failed ? 1 : 0)
    expect(result.stderr).toBe(late ? 'FAIL: test-101-native: exit hook late_failure failed (exit 1)\n' : '')
    expect(existsSync(scenario)).toBe(false)
    for (const line of result.stdout.split('\n')) retainFailureLine(root, line, v => v)
    const file = join(root, 'real-agent-failures.jsonl')
    expect(existsSync(file)).toBe(failed)
    if (failed) {
      const text = readFileSync(file, 'utf8'), records = text.trim().split('\n').map(line => JSON.parse(line))
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(records.filter(r => r.event === 'transcript')).toHaveLength(2)
      expect(text).toContain('permission-rule'); expect(text).toContain('child'); expect(text).toContain('end_turn')
      expect(records.find(r => r.event === 'ad-state').state).toEqual({ state: 'working', family_state: 'working', key: 'native' })
      expect(records.some(r => r.event === 'codex-failure-snapshot')).toBe(false)
      expect(text).toContain('PRIVATE MESSAGE') // assistant text is retained
      expect(text).not.toContain('PRIVATE RESULT')
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// b.tkq: exercise the shared shell owner, not copies of the tiny entrypoints.
// The optional snapshot directory is the sixth capture helper argument, after
// the existing injectable emitter; the CLI receives it after final states.
const snapshotModes = ['ai', 'gate', 'observe', 'crash-worker', 'start', 'deliver', 'recover', 'unknown'] as const
function retentionSnapshot(mode = 'ai') {
  return { version: 1, mode, failure: { errorClass: 'other', reason: 'rollout-record-damaged', detail: { offset: 120 } },
    rollout: { size: 140, incomplete: false, recordCount: 2, lastRecordKind: 'message', lastRecordOffset: 65 },
    row: { state: 'working', matched: { instance_id: true, agent: true, 'labels.tag_prompt': true, relay_mode: true, cwd: true },
      jsonlPathPresent: true, sessionIdPresent: true } }
}
const retentionCases = [
  ['failure', 7, false, 'valid'], ['success', 0, false, 'valid'], ['late-cleanup', 0, true, 'valid'],
  ['invalid', 7, false, 'invalid'], ['missing', 7, false, 'missing'], ['bounded', 7, false, 'bounded'],
] as const
test.each(retentionCases)('Codex shared cleanup %s captures fixed snapshots before deletion and preserves status', async (_name, status, late, shape) => {
  const root = mkdtempSync(join(tmpdir(), 'codex-cleanup-')), scenario = join(root, `scenario-${LEAK_SENTINEL}`), home = join(scenario, 'home')
  const privatePath = join(home, '.codex/sessions/private-rollout'), privateSession = `session-${LEAK_SENTINEL}`, privateBody = `body-${LEAK_SENTINEL}`
  try {
    const snapshots = join(scenario, 'codex-delivery-state/failure-evidence')
    mkdirSync(join(home, '.codex/sessions'), { recursive: true }); mkdirSync(snapshots, { recursive: true, mode: 0o700 })
    const disk = [retentionSnapshot('gate'), retentionSnapshot('crash-worker')]
    if (shape === 'valid' || shape === 'bounded') for (const value of disk) {
      writeFileSync(join(snapshots, `codex-failure-${value.mode}.json`), JSON.stringify(value), { mode: 0o600 })
    }
    if (shape === 'invalid') writeFileSync(join(snapshots, 'codex-failure-ai.json'), JSON.stringify({ ...retentionSnapshot(),
      path: privatePath, session: privateSession, content: privateBody }), { mode: 0o600 })
    if (shape === 'bounded') {
      for (let i = 0; i < 40; i++) writeFileSync(join(snapshots, `codex-failure-foreign-${i}.json`), JSON.stringify({ content: privateBody }), { mode: 0o600 })
      for (const mode of snapshotModes.filter(m => m !== 'gate' && m !== 'crash-worker')) {
        writeFileSync(join(snapshots, `codex-failure-${mode}.json`), JSON.stringify(retentionSnapshot(mode)), { mode: 0o600 })
      }
    }
    // No transcript fixture is needed: these assertions concern only the new
    // value-free snapshot record, independently of legacy transcript retention.
    writeFileSync(join(scenario, 'real-final-states.jsonl'), '{"state":"ended"}\n', { mode: 0o600 })
    const harness = readFileSync(resolve('tests/integration/lib/scenario.sh'), 'utf8')
    const begin = harness.indexOf('_scenario_cleanup() {')
    const cleanup = harness.slice(begin, harness.indexOf('\n# ---------------------------------------------------------------------------\n# Polling', begin))
    const helper = join(root, 'capture.ts'), captureMark = join(root, 'capture-before-delete')
    writeDiagnosticsCliAdapter(helper, captureMark)
    const script = join(root, 'cleanup.sh')
    writeFileSync(script, `set -eu
SCENARIO_FMK=0
_SCENARIO_STATE_DIRS=()
_SCENARIO_SERVER_PIDS=()
_SCENARIO_TRACKED_PIDS=()
_SCENARIO_EXIT_HOOKS=(${late ? 'late_failure' : ''})
_SCENARIO_BEFORE_CLEANUP_HOOKS=()
_SCENARIO_FAILURE_HOOKS=()
on_before_cleanup() { _SCENARIO_BEFORE_CLEANUP_HOOKS+=("$1"); }
on_failure() { _SCENARIO_FAILURE_HOOKS+=("$1"); }
late_failure() { return 1; }
source ${JSON.stringify(resolve('tests/integration/lib/real-failure.sh'))}
REAL_FAILURE_HELPER=${JSON.stringify(helper)}
${cleanup}
trap _scenario_cleanup EXIT
exit ${status}
`)
    const result = spawnSync('bash', [script], { encoding: 'utf8', timeout: 10000,
      env: hostSafeChildEnv(home, { tools: ['bash', 'bun', 'rm'], extras: {
        SCENARIO_ROOT: scenario, SLACK_STATE_DIR: scenario, TEST_NAME: 'test-111-codex', REAL_AGENT_TRIAL: '2', REAL_FAILURE_AGENT: 'codex',
        SCENARIO_FIXTURES: resolve('tests/integration/fixtures'),
      } }) })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(status || (late ? 1 : 0))
    expect(existsSync(scenario)).toBe(false)
    const failed = status !== 0 || late
    if (!failed) { expect(result.stdout).toBe(''); expect(existsSync(captureMark)).toBe(false); return }
    expect(JSON.parse(readFileSync(captureMark, 'utf8'))).toEqual({ agent: 'codex', snapshotDirectory: snapshots })
    const redacted: string[] = []
    for (const line of result.stdout.split('\n')) retainFailureLine(root, line, text => { redacted.push(text); return text.replaceAll('test-111-codex', 'masked-scenario') })
    const file = join(root, 'real-agent-failures.jsonl')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const records = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const retained = records.filter(r => r.event === 'codex-failure-snapshot')
    expect(retained.length).toBeGreaterThan(0); expect(retained.length).toBeLessThanOrEqual(8)
    expect(retained.every(r => r.scenario === 'masked-scenario')).toBe(true)
    expect(redacted.filter(line => JSON.parse(line).event === 'codex-failure-snapshot')).toHaveLength(retained.length)
    if (shape === 'valid' || shape === 'bounded') {
      const sm = await import(resolve('tests/real-agent/codex-failure-snapshot.ts'))
      for (const original of disk) {
        const record = retained.find(r => r.snapshot?.mode === original.mode)
        expect(record?.snapshot).toEqual(sm.projectCodexFailureSnapshot(original))
      }
      if (shape === 'bounded') expect(retained.filter(r => r.snapshot)).toHaveLength(8)
    } else expect(retained.some(r => r.status === shape && !r.snapshot)).toBe(true)
    const text = readFileSync(file, 'utf8')
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr, retained: writtenFile(file), redacted })
    for (const marker of [scenario, privatePath, privateSession, privateBody]) {
      expect(text).not.toContain(marker); expect(result.stdout + result.stderr).not.toContain(marker)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['extra-root', 'extra-detail', 'unknown-kind', 'unknown-ad-class', 'symlink', 'oversize'] as const)(
  'Codex capture reprojects hostile %s on disk independently of its writer', async shape => {
    const root = mkdtempSync(join(tmpdir(), 'codex-capture-'))
    try {
      const transcripts = join(root, 'transcripts'), folder = join(root, 'failure-evidence')
      mkdirSync(transcripts); mkdirSync(folder, { mode: 0o700 })
      const snapshot: any = retentionSnapshot(), privateValue = `private-${LEAK_SENTINEL}`
      if (shape === 'extra-root') snapshot.content = privateValue
      if (shape === 'extra-detail') snapshot.failure.detail.path = privateValue
      if (shape === 'unknown-kind') snapshot.rollout.lastRecordKind = 'UnknownSafeLookingKind'
      if (shape === 'unknown-ad-class') snapshot.failure = { errorClass: 'other', reason: 'ad-get-failed', detail: { adErrorClass: 'UnknownSafeLookingClass' } }
      const file = join(folder, 'codex-failure-ai.json'), bytes = shape === 'oversize' ? JSON.stringify(snapshot) + ' '.repeat(4097) : JSON.stringify(snapshot)
      if (shape === 'symlink') {
        const target = join(root, 'outside'); writeFileSync(target, bytes, { mode: 0o600 }); symlinkSync(target, file)
      } else writeFileSync(file, bytes, { mode: 0o600 })
      const lines: string[] = []
      await Reflect.apply(captureFailureEvidence, undefined, ['codex', transcripts, { scenario: 'control' }, join(root, 'absent-states'), (line: string) => lines.push(line), folder])
      const records = lines.map(line => JSON.parse(line.slice('real-agent-failure-evidence: '.length)))
      const snapshots = records.filter(r => r.event === 'codex-failure-snapshot')
      expect(snapshots.some(r => r.status === 'invalid' && !r.snapshot)).toBe(true)
      for (const line of lines) retainFailureLine(root, line, text => text)
      assertNoLeak({ lines, retained: writtenFile(join(root, 'real-agent-failures.jsonl')) })
      const text = readFileSync(join(root, 'real-agent-failures.jsonl'), 'utf8')
      for (const marker of [file, privateValue, 'UnknownSafeLookingKind', 'UnknownSafeLookingClass']) expect(text).not.toContain(marker)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test.each(['claude', 'codex'] as const)('capture does not infer a snapshot directory for %s without the optional argument', async agent => {
  const root = mkdtempSync(join(tmpdir(), 'capture-explicit-'))
  try {
    const folder = join(root, 'codex-delivery-state/failure-evidence'), transcripts = join(root, 'home/.codex/sessions')
    mkdirSync(folder, { recursive: true, mode: 0o700 }); mkdirSync(transcripts, { recursive: true })
    writeFileSync(join(folder, 'codex-failure-ai.json'), JSON.stringify(retentionSnapshot()), { mode: 0o600 })
    const lines: string[] = []
    await captureFailureEvidence(agent, transcripts, { scenario: 'control' }, join(root, 'absent'), line => lines.push(line))
    expect(lines.some(line => JSON.parse(line.slice('real-agent-failure-evidence: '.length)).event === 'codex-failure-snapshot')).toBe(false)
    assertNoLeak(lines)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['claude', 'codex'] as const)('recursive %s retention includes subagents, partial records, and no messages or symlink targets', async agent => {
  const root = mkdtempSync(join(tmpdir(), 'real-records-'))
  try {
    const transcripts = join(root, 'transcripts'), side = join(transcripts, 'session/subagents')
    mkdirSync(side, { recursive: true })
    const record = { type: 'user', subtype: 'denial', agentId: 'child', toolDenialKind: 'permission-rule',
      toolUseResult: { agentId: 'child', status: 'async_launched', isAsync: true },
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'PRIVATE COMMAND' } },
      message: { model, stop_reason: 'end_turn', content: '<task-notification><task-id>child</task-id><tool-use-id>agent-call</tool-use-id><status>completed</status><result>PRIVATE RESULT</result></task-notification>' },
      payload: { type: 'function_call', name: 'exec_command', call_id: 'call', arguments: 'PRIVATE ARGS', content: [{ type: 'output_text', text: 'PRIVATE TEXT' }] } }
    writeFileSync(join(transcripts, 'session.jsonl'), JSON.stringify(record) + '\n')
    writeFileSync(join(side, 'agent-child.jsonl'), JSON.stringify(record) + '\n{unfinished')
    const foreign = join(root, 'foreign.jsonl')
    writeFileSync(foreign, JSON.stringify({ type: 'FOREIGN' }))
    symlinkSync(foreign, join(transcripts, 'linked.jsonl'))
    const records = await scenarioFailureRecords(transcripts, agent), text = JSON.stringify(records)
    expect(records).toHaveLength(3)
    expect(records.some(r => r !== null && typeof r === 'object' && 'malformed' in r && r.malformed)).toBe(true)
    expect(text).toContain('subagents/agent-child.jsonl')
    expect(text).toContain(agent === 'claude' ? 'permission-rule' : 'exec_command')
    if (agent === 'claude') { expect(text).toContain('agent-call'); expect(text).toContain('can_use_tool'); expect(text).toContain('async_launched') }
    expect(text).not.toContain('PRIVATE'); expect(text).not.toContain('FOREIGN')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('AD failure evidence retains only structured state and withholds arbitrary fields', () => {
  for (const state of ['waiting', 'ask_user', 'check_permission', 'missing']) {
    expect(projectFailureState({ state, family_state: 'working', transcript_status: 'present', pane: 'PRIVATE', message: 'PRIVATE' }) as Record<string, unknown>)
      .toEqual({ state, family_state: 'working', transcript_status: 'present' })
  }
  expect(projectFailureState({ state: 'PRIVATE STATE', family_state: { text: 'PRIVATE' } }) as Record<string, unknown>).toEqual({ state: 'unreadable', family_state: '<object>' })
  expect(projectFailureState(null)).toEqual({ unavailable: true })
})

test('retention reprojects AD snapshots so stale raw panes and unknown fields never escape', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ad-state-retention-'))
  try {
    const transcripts = join(root, 'transcripts'); mkdirSync(transcripts)
    const states = join(root, 'states.jsonl')
    writeFileSync(states, JSON.stringify({ state: 'waiting', instance: 'own-row', pane: 'PRIVATE', request: 'PRIVATE' }) + '\n')
    const lines: string[] = []
    await captureFailureEvidence('claude', transcripts, { scenario: 'state-control' }, states, line => lines.push(line))
    const evidence = lines.map(line => JSON.parse(line.slice('real-agent-failure-evidence: '.length)))
    expect(evidence.find(value => value.event === 'ad-state').state).toEqual({ state: 'waiting', instance: 'own-row' })
    expect(lines.join('\n')).not.toContain('PRIVATE')
    assertNoLeak(lines)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
