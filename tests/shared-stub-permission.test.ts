import { expect, test } from 'bun:test'
import * as readRetry from './integration/fixtures/ad-read-retry.ts'
import { AgentDirectorError } from '../src/agent-director-errors.ts'
import { readFileSync } from 'node:fs'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ts from 'typescript'
import { errGeneric, errSubmissionUnconfirmed } from './test-helpers/agent-director-stub.ts'
import { submissionUnconfirmedFactsOf } from '../src/ad-error-class.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import * as lifecycle from './integration/fixtures/shared-stub-lifecycle.ts'

const source = readFileSync(join(import.meta.dir, 'integration/fixtures/shared-stub-permission.ts'), 'utf8')
const ast = ts.createSourceFile('permission.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
const canary = 'PRIVATE_CANARY_MESSAGE_DESCRIPTION_REASON'
const notStarted = { outcome: 'not_started', keys_sent: false, submission_confirmed: false, enter_may_have_been_sent: false }

// Run the actual reconnect adapter with inert file/process/client boundaries.
// Registration and its legal submission land immediately after the first
// server.log snapshot is collected, before any subsequent boundary read.
async function reconnectFiles(shape: 'interleaved-connect' | 'no-connect' | 'later-connect') {
  const session = '00000000-0000-4000-8000-000000000000'
  const row = { instance_id: 'cscb_p', session_id: session, state: 'working', cwd: '/scratch/work',
    labels: { persona: 'p', service: 'cscb' }, agent: 'claude', busy_send: 'covered' }
  const before = { row, life: { pid: 10, launch: 'old' }, connections: [], controls: 0, cursor: 0, observedAt: 1000 }
  const receipt = { ...row, pid: 10, text_hash: 'a'.repeat(64), at: '2.1', covered: true, wake_ended: true, restart_at: 2000 }
  const connection = '[1970-01-01T00:00:02.900Z] [slack] Session connected: persona "P" (key=p) cwd="/scratch/work"\n'
  const lines = (records: object[]) => records.map(r => JSON.stringify(r) + '\n').join('')
  const logs: string[] = [], reads: string[] = []
  const clock = createFakeClock({ start: 4000 })
  let connected = shape === 'later-connect', sleeps = 0
  const context = {
    ...readRetry, AgentDirectorError, ...lifecycle, join, constants: { O_WRONLY: 0, O_CREAT: 0, O_TRUNC: 0, O_NONBLOCK: 0, O_NOFOLLOW: 0 },
    scratchPath: (_root: string, name: string) => name, textHash: () => 'hash', appendControl() {},
    realpathSync: (name: string) => name, captureLiveLife: () => ({ pid: connected ? 20 : 10, tmux_session_id: 'launch' }),
    pidAlive: () => true, readFileSync: () => '123 (inert) S 20',
    requireFact(value: unknown, check: string) { if (!value) throw Error(check) },
    process: { env: { SLACK_STATE_DIR: '/scratch/state' } },
    Date: { now: clock.now, parse: Date.parse }, Bun: { async sleep(ms: number) { sleeps++; await clock.advance(ms) } },
    console: { error: (line: string) => logs.push(line), log: (line: string) => logs.push(line) },
    openSync: () => 1, fstatSync: () => ({ isFile: () => true }),
    writeSync: (_fd: number, text: string) => Buffer.byteLength(text), closeSync() {}, renameSync() {},
    lifecycle,
    boundedText(name: string) {
      if (name === '/scratch/mark') return lines([before])
      if (name.includes('stub-mcp-sessions.')) return connected ? lines([{ event: 'connected', session_id: session, pid: 123 }]) : ''
      if (name.includes('stub-claude-hooks.') && name.endsWith('.jsonl')) return lines([{ ...receipt, command: 'receipt', event: 'Stop' }])
      if (name.endsWith('/server.log')) {
        reads.push('log')
        const snapshot = connected ? connection : ''
        if (shape === 'interleaved-connect') connected = true
        return snapshot
      }
      if (name.includes('/queue/')) {
        reads.push('queue')
        return lines([{ kind: 'submitted', at: 1000 }, ...(connected || shape === 'no-connect'
          ? [{ kind: 'submitted', at: shape === 'interleaved-connect' ? 3000 : 2200 }] : [])])
      }
      return ''
    },
  }
  const declaration = ast.statements.find((n): n is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(n) && n.name?.text === 'reconnectControl')!.getText(ast)
    .replace("await import('./shared-stub-lifecycle.ts')", 'context.lifecycle')
  const code = `const { ${Object.keys(context).filter(k => k !== 'lifecycle').join(', ')} } = context;
    let failureState; ${declaration}; return reconnectControl;`
  const run = new Function('context', new Bun.Transpiler({ loader: 'ts' }).transformSync(code))(context)
  let error: unknown
  try { await run({ get: async () => row }, 'reconnect-tail', row, '/scratch', '/scratch/bin', '/scratch/work', 'p', '/scratch/mark', JSON.stringify(receipt)) }
  catch (caught) { error = caught }
  assertNoLeak(logs)
  return { error, logs, reads, sleeps }
}

test('CR1: registration and a legal submission between file reads never produce a false pre-connect refusal', async () => {
  const result = await reconnectFiles('interleaved-connect')
  expect(result.error).toBeUndefined()
  expect(result.logs).toContain('reconnected')
  expect(result.sleeps).toBe(1)
})

test.each(['no-connect', 'later-connect'] as const)('CR1: a real pre-connect submission fails on its first file observation (%s)', async shape => {
  const result = await reconnectFiles(shape)
  expect((result.error as Error).message).toBe('submission-before-mcp-reconnect')
  expect(result.sleeps).toBe(0)
  expect(result.logs).not.toContain('old-wake')
  expect(result.logs).not.toContain('reconnected')
})

// Run the fixture's actual control, metadata validator and outer catch in an
// isolated lexical context. No image entry point, client, process probe or file
// transport runs: only the boundary dependencies below are replaced.
function fixture(options: { errors?: unknown[]; reread?: Record<string, unknown>; readError?: unknown; lifeError?: boolean; constructorMissing?: boolean } = {}) {
  const logs: unknown[][] = [], sends: unknown[] = [], journal: any[] = [], reads: string[] = []
  let row: any = { instance_id: 'cscb_p', session_id: 'same-session', state: 'waiting',
    permission_requests: [], unproven_requests: [] }
  let captures = 0
  const clock = createFakeClock()
  const context = {
    ...readRetry, Date: { now: clock.now }, Bun: { sleep: (ms: number) => clock.advance(ms) },
    logs, sends, journal, reads, exitCode: 0,
    AgentDirectorError: options.constructorMissing ? undefined : errGeneric('get', 'ErrStoreBusy').constructor,
    submissionUnconfirmedFactsOf,
    existsSync: () => false,
    captureLiveLife: () => { captures++; if (options.lifeError && sends.length) throw Error(canary); return { pid: 123 } },
    writeNoticeEvidence: (_path: string, event: object) => journal.push(event),
    barrierFacts: () => ({ barrier: 'unlabelled' }),
    client: {
      async get() {
        reads.push(row.state)
        if (sends.length === 1) {
          if (options.readError) throw options.readError
          row = { ...row, ...options.reread }
        }
        return structuredClone(row)
      },
      async sendKeys(args: unknown) {
        sends.push(args)
        if (sends.length <= (options.errors?.length ?? 0)) throw options.errors![sends.length - 1]
        row.state = 'ended'
      },
    },
    log: (...args: unknown[]) => logs.push(args),
    captures: () => captures,
  }
  const names = ['requireFact', 'noticeFact', 'failureMetadata', 'adFailureFacts', 'reconnectFailureFacts', 'noticeControl']
  const declarations = ast.statements.filter((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n))
    .filter(n => names.includes(n.name!.text)).map(n => n.getText(ast)).join('\n')
  const outer = ast.statements.find((n): n is ts.TryStatement => ts.isTryStatement(n))!
  const code = `const { readReceiptRow, isStoreBusyEnvelope, Date, Bun, AgentDirectorError, submissionUnconfirmedFactsOf, existsSync, captureLiveLife,
      writeNoticeEvidence, barrierFacts } = context;
    let failureFacts = {}, failureStep = 'notice control', failureState = 'waiting';
    ${declarations}
    async function caught(error) ${outer.catchClause!.block.getText(ast)}
    return { caught, metadata: failureMetadata, facts: value => { failureFacts = value },
      end: () => noticeControl(context.client, 'notice-end', 'cscb_p', 'p', '/scratch/work',
        '/scratch/evidence', '/scratch/modes', 'SENTINEL="same sentinel"', row => {
          failureState = row.state;
          requireFact(row.session_id === 'same-session', 'session-binding');
        }) };`
    .replaceAll('console.error', 'context.log').replaceAll('console.log', 'context.log')
    .replaceAll('process.exitCode', 'context.exitCode')
  const compiled = new Bun.Transpiler({ loader: 'ts' }).transformSync(code)
  const control = new Function('context', compiled)(context) as {
    caught(error: unknown): Promise<void>
    metadata(): string | undefined
    facts(value: Record<string, string | number>): void
    end(): Promise<void>
  }
  return { ...control, ...context }
}

async function failure(f: ReturnType<typeof fixture>) {
  let thrown: unknown
  try { await f.end() } catch (error) { thrown = error; await f.caught(error) }
  expect(thrown).toBeDefined()
  const output = JSON.stringify(f.logs)
  expect(output).not.toContain(canary)
  assertNoLeak(output)
  return { thrown, output, metadata: f.metadata() as string }
}

test.each(['get', 'send-keys', 'resume', 'get-permission'])('outer catch records a safe AD class from %s', async verb => {
  const f = fixture()
  await f.caught(Object.assign(errGeneric(verb, 'ErrStoreBusy', canary), { reason: canary }))
  expect(f.metadata()).toContain('err_name=ErrStoreBusy')
  expect(JSON.stringify(f.logs)).not.toContain(canary)
  assertNoLeak(f.logs)
})

test('requireFact names the failed binding in the outer failure metadata', async () => {
  const f = fixture({ errors: [errSubmissionUnconfirmed(notStarted)], reread: { session_id: 'foreign' } })
  const result = await failure(f)
  expect(result.metadata).toContain('check=session-binding')
})

test('reconnect timeout cause survives the outer catch without arbitrary error facts', async () => {
  const f = fixture()
  await f.caught(Object.assign(Error('reconnect-timeout'), { facts: { cause: 'deferred-by-old-worker-wake',
    pid: 123, connections: 1, private: canary } }))
  expect(f.metadata()).toContain('check=reconnect-timeout cause=deferred-by-old-worker-wake pid=123 connections=1')
  expect(JSON.stringify(f.logs)).not.toContain(canary)
  assertNoLeak(f.logs)
})

test.each(['errStoreBusy', 'ErrBad-name', 'Err' + 'A'.repeat(61), canary])('outer catch redacts malformed AD class %s', async name => {
  const f = fixture()
  await f.caught(errGeneric('get', name, canary))
  expect(f.metadata()).toContain('err_name=invalid')
  expect(JSON.stringify(f.logs)).not.toContain(canary)
})

test.each([Error(canary), { errName: 'ErrStoreBusy', message: canary }, canary, null])('outer catch labels a non-AD error without free text: %#', async error => {
  const f = fixture()
  await f.caught(error)
  expect(f.metadata()).toContain('err_name=none')
  expect(JSON.stringify(f.logs)).not.toContain(canary)
})

test.each([
  ['not_started', false], ['partial_input_unconfirmed', true], ['submission_unconfirmed', true], ['gateway_refused', true],
  [canary, canary], [undefined, undefined],
])('outer catch projects only outcome and keys_sent: %#', async (outcome, keys) => {
  const f = fixture()
  await f.caught(Object.assign(errSubmissionUnconfirmed({ outcome, keys_sent: keys, reason: canary }), { message: canary, errDescription: canary }))
  expect(f.metadata()).toContain('err_name=ErrSubmissionUnconfirmed')
  expect(f.metadata()).toContain(`outcome=${outcome === canary || outcome === undefined ? 'invalid' : outcome}`)
  expect(f.metadata()).toContain(`keys_sent=${typeof keys === 'boolean' ? keys : 'invalid'}`)
  expect(JSON.stringify(f.logs)).not.toContain(canary)
})

test('metadata allows uppercase only for the validated AD error-name field', () => {
  const f = fixture()
  f.facts({ err_name: 'ErrStoreBusy', check: 'ErrStoreBusy', key: 'p' })
  expect(f.metadata()).toBe('shared-stub-permission: failure metadata err_name=ErrStoreBusy check=invalid key=p ad_state=waiting')
})

test.each([false, undefined])('notice-end re-issues one proven not_started sentinel with Enter=%s', async enter => {
  const f = fixture({ errors: [errSubmissionUnconfirmed({ ...notStarted, enter_may_have_been_sent: enter })] })
  await f.end()
  expect(f.sends).toEqual([{ instance_id: 'cscb_p', text: 'same sentinel' }, { instance_id: 'cscb_p', text: 'same sentinel' }])
  expect(f.journal.map(e => e.phase)).toEqual(['end-requested', 'ended'])
  expect(f.reads).toEqual(['waiting', 'waiting', 'waiting', 'ended'])
  expect(f.captures()).toBe(2)
})

test('a second not_started fails with its AD class and one requested journal entry', async () => {
  const second = errSubmissionUnconfirmed({ ...notStarted, reason: canary })
  const f = fixture({ errors: [errSubmissionUnconfirmed(notStarted), second] })
  const result = await failure(f)
  expect(result.thrown).toBe(second)
  expect(result.metadata).toContain('err_name=ErrSubmissionUnconfirmed')
  expect(result.metadata).toContain('outcome=not_started keys_sent=false')
  expect(f.sends).toHaveLength(2)
  expect(f.journal.map(e => e.phase)).toEqual(['end-requested'])
})

const refusedDetails = [
  { ...notStarted, keys_sent: true }, { ...notStarted, enter_may_have_been_sent: true },
  ...['partial_input_unconfirmed', 'submission_unconfirmed', 'gateway_refused'].map(outcome => ({
    outcome, keys_sent: true, submission_confirmed: false, enter_may_have_been_sent: outcome !== 'partial_input_unconfirmed', reason: canary,
  })),
  { ...notStarted, outcome: canary }, { ...notStarted, keys_sent: 'false' },
  { ...notStarted, enter_may_have_been_sent: 'false' }, { ...notStarted, submission_confirmed: true },
  { ...notStarted, submission_confirmed: undefined }, { ...notStarted, row_state: 1 },
  { ...notStarted, outcome: 1 }, null, [], canary,
]
test.each(refusedDetails)('notice-end refuses unsafe or malformed attempted-input facts without re-issue: %#', async details => {
  const error = errSubmissionUnconfirmed(details)
  const f = fixture({ errors: [error] })
  const result = await failure(f)
  expect(result.thrown).toBe(error)
  expect(result.metadata).toContain('err_name=ErrSubmissionUnconfirmed')
  expect(f.sends).toHaveLength(1)
  expect(f.journal.map(e => e.phase)).toEqual(['end-requested'])
})

test.each(['ErrStoreBusy', 'ErrTmuxSendKeys', 'ErrTmuxUnresponsive', 'ErrTmuxSessionConflict', 'ErrTmuxNotAvailable',
  'ErrCallTimeout', 'ErrDialogMaybeOpen', 'ErrSpawnNotInteractive', 'ErrSendKeysWhileRelayed', 'ErrRelayFallenBack', 'ErrSubmissionUnconfirmed'])(
  'notice-end never re-issues another AD class (or a merely named base error): %s', async name => {
    const error = Object.assign(errGeneric('send-keys', name, canary), { errDetails: notStarted })
    const f = fixture({ errors: [error] })
    const result = await failure(f)
    expect(result.thrown).toBe(error)
    expect(result.metadata).toContain(`err_name=${name}`)
    expect(f.sends).toHaveLength(1)
  })

test.each([
  ['working', { state: 'working' }], ['permission', { permission_requests: [{}] }],
  ['unproven', { unproven_requests: [{}] }], ['session', { session_id: 'foreign' }],
] as const)('notice-end re-read refuses %s without re-issue', async (_label, reread) => {
  const f = fixture({ errors: [errSubmissionUnconfirmed(notStarted)], reread })
  await failure(f)
  expect(f.sends).toHaveLength(1)
  expect(f.reads).toHaveLength(3)
  expect(f.journal.map(e => e.phase)).toEqual(['end-requested'])
})

test('notice-end re-read AD failure records the new class without re-issue', async () => {
  const error = errGeneric('get', 'ErrStoreBusy', canary)
  const f = fixture({ errors: [errSubmissionUnconfirmed(notStarted)], readError: error })
  expect((await failure(f)).thrown).toBe(error)
  expect(f.metadata()).toContain('err_name=ErrStoreBusy')
  expect(f.sends).toHaveLength(1)
})

test('notice-end repeats its liveness check before re-issue', async () => {
  const f = fixture({ errors: [errSubmissionUnconfirmed(notStarted)], lifeError: true })
  await failure(f)
  expect(f.sends).toHaveLength(1)
  expect(f.captures()).toBe(2)
})

type StartupFault = 'resolve' | 'ad-import' | 'classifier-import' | 'persona-import' | 'any-package'
async function startup(fault: StartupFault, command = 'notice-end', image = true) {
  const root = fs.mkdtempSync(join(tmpdir(), 'shared-stub-startup-'))
  try {
    const bin = join(root, 'bin'), work = join(root, 'work'), tmp = join(root, 'tmp'), state = join(root, 'state')
    for (const dir of [bin, work, tmp, state]) fs.mkdirSync(dir)
    const stub = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
    fs.writeFileSync(join(bin, 'claude'), stub)
    fs.writeFileSync(join(bin, 'stub-claude-modes'), 'displayed-states\t' + work + '\n')
    fs.writeFileSync(join(state, 'config.json.last-applied'), '{}')
    const logs: string[] = [], loads: string[] = [], timers = new Set<number>()
    const fakeProcess = { env: { SCENARIO_ROOT: root, TMPDIR: tmp, SLACK_STATE_DIR: state },
      argv: ['bun', 'fixture', bin, command, work, ...(['setup', 'notice-setup'].includes(command) ? [] : ['p', join(root, 'evidence')])],
      exitCode: 0,
      exit(code: number) { this.exitCode = code; throw stopped },
    }
    const stopped = Symbol('inert process exit')
    const context = {
      fs: { ...fs, existsSync: (name: fs.PathLike) => name === '/etc/cscb-ci-image' ? image : fs.existsSync(name),
        readFileSync: (name: fs.PathOrFileDescriptor, ...args: any[]) => String(name).endsWith('/stub-claude.sh') ? stub : (fs.readFileSync as any)(name, ...args) },
      path,
      resolve() { loads.push('resolve'); if (fault === 'resolve' || fault === 'any-package') throw Error(canary); return 'inert:ad' },
      async load(name: string) {
        loads.push(name)
        if (name === './ad-read-retry.ts') return readRetry
        if (name.startsWith('./')) return {} // Local fixture functions are never called in these startup cases.
        if (fault === 'any-package') throw Error(canary)
        if (name === 'inert:ad') {
          if (fault === 'ad-import') throw Error(canary)
          return { AgentDirectorError: errGeneric('get', 'ErrStoreBusy').constructor,
            Client: { create() { throw Error('unexpected client creation') } } }
        }
        if (name.endsWith('/slack-log-redaction.ts')) return import('../src/slack-log-redaction.ts')
        if (name.endsWith('/ad-error-class.ts')) {
          if (fault === 'classifier-import') throw Error(canary)
          return { submissionUnconfirmedFactsOf }
        }
        if (name.endsWith('/persona-identity.ts')) {
          if (fault === 'persona-import') throw Error(canary)
          return { personaInstanceId: () => 'cscb_p' }
        }
        if (name.endsWith('/shared-channels.ts')) return { parseSharedChannelState: () => ({}),
          sharedAppliedConfig: () => ({ session_restart_delay: 0, personas: [{ key: 'p', working_directory: work }] }) }
        throw Error('unexpected import')
      },
    }
    // Execute the complete startup and real outer try/catch. Replace every
    // runtime import/resolver before evaluation, including pre-run loads, so
    // a regression cannot load a native client or evade the test boundary.
    const edits: { start: number; end: number; text: string }[] = []
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node)) {
        const name = (node.moduleSpecifier as ts.StringLiteral).text
        expect(['node:fs', 'node:path']).toContain(name)
        edits.push({ start: node.getStart(ast), end: node.end,
          text: `const ${node.importClause!.namedBindings!.getText(ast)} = context.${name === 'node:fs' ? 'fs' : 'path'}` })
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        edits.push({ start: node.expression.getStart(ast), end: node.expression.end, text: 'context.load' })
      if (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression)) {
        edits.push({ start: node.getStart(ast), end: node.end,
          text: node.name.text === 'resolve' ? 'context.resolve' : JSON.stringify(root) })
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
    let entry = source
    for (const edit of edits.sort((a, b) => b.start - a.start)) entry = entry.slice(0, edit.start) + edit.text + entry.slice(edit.end)
    const compiled = new Bun.Transpiler({ loader: 'ts' }).transformSync(entry)
    const execute = new Function('context', 'process', 'console', 'setTimeout', 'clearTimeout', `return (async () => { ${compiled} })()`)
    try {
      await execute(context, fakeProcess, { log: (line: string) => logs.push(line), error: (line: string) => logs.push(line) },
        () => { timers.add(1); return 1 }, (id: number) => timers.delete(id))
    } catch (error) { if (error !== stopped) throw error }
    expect(timers.size).toBe(0)
    return { status: fakeProcess.exitCode, logs, loads, work }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

test.each([
  ['resolve', 'agent-director client'], ['ad-import', 'agent-director client'],
  ['classifier-import', 'agent-director error classifier'], ['persona-import', 'prerequisites'],
] as const)('startup boundary redacts a private %s failure and exits nonzero', async (fault, step) => {
  const result = await startup(fault)
  expect(result.status).toBe(1)
  expect(result.logs).toEqual([
    `FAIL: shared-stub-permission: prerequisites, session binding or registered hook evidence failed (step=${step} state=unknown)`,
    `shared-stub-permission: failure metadata err_name=none check=${step.replace(/[^a-z0-9]+/g, '-')} ad_state=unknown`,
  ])
  expect(JSON.stringify(result.logs)).not.toContain(canary)
  assertNoLeak(result.logs)
})

test.each(['setup', 'notice-setup'])('startup boundary preserves the %s early return without package loading', async command => {
  const result = await startup('any-package', command)
  expect(result.status).toBe(0)
  expect(result.loads.filter(name => !name.startsWith('./'))).toEqual([])
  expect(result.logs).toEqual([JSON.stringify({ mode: command === 'setup' ? 'displayed-states' : 'at-once', work: result.work })])
})

test('startup boundary refuses outside the image before any dynamic load', async () => {
  const result = await startup('any-package', 'notice-end', false)
  expect(result.status).toBe(2)
  expect(result.loads).toEqual([])
  expect(result.logs).toEqual(['FAIL: shared-stub-permission: refused outside the CI image'])
})

test('outer catch safely reports none when the AD constructor never loaded', async () => {
  const f = fixture({ constructorMissing: true })
  await f.caught(Error(canary))
  expect(f.metadata()).toContain('err_name=none')
  expect(JSON.stringify(f.logs)).not.toContain(canary)
})
