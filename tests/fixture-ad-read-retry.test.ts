/** Actual fixture declarations with inert boundaries; no image entrypoint or native AD discovery. */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import * as retry from './integration/fixtures/ad-read-retry.ts'
import { AgentDirectorError } from '../src/agent-director-errors.ts'
import { errStoreBusy, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { expectRejection } from './test-helpers/promise-assertions.ts'
import { assertNoLeak, sentinelInMessage, LEAK_SENTINEL, REDACTED_SENTINEL_TAIL } from './test-helpers/credentials.ts'
import { redactSlackLogText } from '../src/slack-log-redaction.ts'

const fixture = (name: string) => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures', name + '.ts'), 'utf8')
  return ts.createSourceFile(name + '.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}
function declaration(ast: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const found = ast.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name)
  if (!found) throw Error('missing fixture declaration: ' + name)
  return found
}
function variable(ast: ts.SourceFile, name: string, scope: ts.Node = ast): ts.Expression {
  let found: ts.Expression | undefined
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found ??= node.initializer
    ts.forEachChild(node, visit)
  }
  visit(scope)
  if (!found) throw Error('missing fixture variable: ' + name)
  return found
}
function evaluate(code: string, context: Record<string, unknown>): any {
  return new Function('context', new Bun.Transpiler({ loader: 'ts' }).transformSync(
    `let { ${Object.keys(context).join(', ')} } = context; ${code}`,
  ))(context)
}
function boundary() {
  const clock = createFakeClock(), waits: number[] = [], calls: string[] = []
  let busy = 1
  const row = { instance_id: 'cscb_alpha', session_id: 'same-session', agent: 'claude', state: 'waiting',
    labels: { persona: 'alpha', service: 'cscb' }, permission_requests: [], unproven_requests: [] }
  const client = makeStubClient({ getFn: () => {
    calls.push('get')
    if (busy-- > 0) throw errStoreBusy()
    return row as any
  } })
  const time = { now: clock.now, sleep: async (ms: number) => { waits.push(ms); await clock.advance(ms) } }
  return { client, row, calls, waits, clock, time, setBusy: (n: number) => { busy = n },
    context: { ...retry, AgentDirectorError, raw: client, ad: client, client,
      instance: row.instance_id, id: row.instance_id, callTimeoutMs: 30000,
      bind: (value: unknown) => value, bound() {}, capture: (value: unknown) => value, failureFacts: {},
      Date: { now: clock.now }, Bun: { sleep: time.sleep } } }
}

test('displayed-states actual row reader recovers after one native busy answer', async () => {
  const ast = fixture('displayed-states'), b = boundary()
  const extra = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'fixtureRead').map(node => node.getText(ast)).join('\n')
  const read = evaluate(`${extra}\n${declaration(ast, 'read').getText(ast)}; return read`, b.context)
  expect(await read(20000)).toBe(b.row)
  expect(b.calls).toEqual(['get', 'get']); expect(b.waits).toEqual([250])
})

function noticeRead(b: ReturnType<typeof boundary>) {
  const ast = fixture('shared-stub-permission')
  return evaluate('return ' + variable(ast, 'read', declaration(ast, 'noticeControl')).getText(ast), b.context)
}
test('shared-stub-permission actual notice reader recovers after one native busy answer', async () => {
  const b = boundary()
  expect(await noticeRead(b)(20000)).toBe(b.row)
  expect(b.calls).toEqual(['get', 'get']); expect(b.waits).toEqual([250])
})
test.each([0, -1])('shared notice terminal observation remains one plain attempt at/after deadline %i', async deadline => {
  const b = boundary()
  const rejected = await expectRejection(noticeRead(b)(deadline))
  assertNoLeak(rejected)
  expect(rejected).toBeInstanceOf(AgentDirectorError)
  expect(b.calls).toEqual(['get']); expect(b.waits).toEqual([])
})

test.each([20000, 0, -1])('reconnect actual row observation retries only before deadline %i', async deadline => {
  const ast = fixture('shared-stub-permission'), b = boundary()
  const observe = variable(ast, 'observe', declaration(ast, 'reconnectControl'))
  const get = variable(ast, 'get', observe), row = variable(ast, 'row', observe)
  const read = evaluate(`const get = ${get.getText(ast)}; return async () => ${row.getText(ast)}`, {
    ...b.context, first: b.row, initial: undefined, deadline,
  })
  if (deadline > 0) {
    expect(await read()).toBe(b.row)
    expect(b.calls).toEqual(['get', 'get']); expect(b.waits).toEqual([250])
  } else {
    assertNoLeak(await expectRejection(read()))
    expect(b.calls).toEqual(['get']); expect(b.waits).toEqual([])
  }
})

test.each(['busy-send-driver', 'displayed-states'])('%s production forwarded get remains single-attempt', async name => {
  const ast = fixture(name), b = boundary()
  let forward: ts.Expression | undefined
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'get' && ts.isArrowFunction(node.initializer)) forward ??= node.initializer
    ts.forEachChild(node, visit)
  }
  visit(ast)
  expect(forward).toBeDefined()
  const get = evaluate('return ' + forward!.getText(ast), b.context)
  const error = await expectRejection(get({ instance_id: b.row.instance_id }))
  assertNoLeak(error)
  expect(retry.isStoreBusyEnvelope(error, AgentDirectorError)).toBe(true)
  expect(b.calls).toEqual(['get']); expect(b.waits).toEqual([])
})

test('busy-send-driver actual assertion read recovers after one native busy answer', async () => {
  const ast = fixture('busy-send-driver'), b = boundary()
  const read = evaluate(`return async () => ${variable(ast, 'row').getText(ast)}`, b.context)
  expect(await read()).toBe(b.row)
  expect(b.calls).toEqual(['get', 'get']); expect(b.waits).toEqual([250])
})

test('worker-route actual worker evidence observer recovers after one native busy answer', async () => {
  const ast = fixture('stub-submission-audit'), b = boundary()
  const code = declaration(ast, 'readWorkerEvidence').getText(ast).replace(/^export /, '')
    .replaceAll("await import('node:fs')", 'context.fs').replaceAll("await import('node:path')", 'context.path')
    .replaceAll(/await import\(import\.meta\.resolve\([^\n]+\)\)/g, 'context.native')
    .replaceAll("await import('./ad-read-retry.ts')", 'context.retry')
  const read = evaluate(`${code}; return readWorkerEvidence`, { ...b.context,
    fs: { existsSync: () => true, realpathSync: (path: string) => path }, path: { join },
    native: { AgentDirectorError, Client: { create: async () => b.client } }, retry,
    process: { env: { SCENARIO_ROOT: '/scratch', CSCB_PKG_DIR: '/scratch/package' } },
    readStubHooks: async () => [],
  })
  expect((await read('alpha')).row).toBe(b.row)
  expect(b.calls).toEqual(['get', 'get']); expect(b.waits).toEqual([250])
})

test('test-50 actual main FAIL wiring retains separate redacted native error fields', async () => {
  const ast = fixture('stub-submission-audit'), lines: string[] = [], stdout: string[] = []
  const main = ast.statements.find((node): node is ts.IfStatement => ts.isIfStatement(node) && node.expression.getText(ast) === 'import.meta.main')!
  const block = main.thenStatement as ts.Block
  // Keep the complete main block, including the fallback and real formatter
  // assignment. Only its external import is routed through the inert loader.
  const start = block.getStart(ast), imports: ts.Node[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) imports.push(node.expression)
    ts.forEachChild(node, visit)
  }
  visit(block)
  let body = block.getText(ast)
  for (const node of imports.sort((a, b) => b.getStart(ast) - a.getStart(ast))) {
    body = body.slice(0, node.getStart(ast) - start) + 'load' + body.slice(node.end - start)
  }
  const error = errStoreBusy()
  error.message = `worker evidence failed (${sentinelInMessage('fixture-busy')})\nsecond-line`
  Object.assign(error, {
    errDetails: { secret: LEAK_SENTINEL }, errDescription: LEAK_SENTINEL,
    data: { secret: LEAK_SENTINEL }, original: { message: LEAK_SENTINEL, headers: LEAK_SENTINEL, body: LEAK_SENTINEL },
    headers: { authorization: LEAK_SENTINEL }, body: LEAK_SENTINEL,
    request: { headers: LEAK_SENTINEL, body: LEAK_SENTINEL }, response: { data: LEAK_SENTINEL },
    extra: LEAK_SENTINEL, stack: LEAK_SENTINEL,
  })
  const process = { argv: ['', '', 'worker-route', 'alpha'], env: { CSCB_PKG_DIR: '/inert/package' }, exitCode: 0 }
  const loaded: string[] = [], reads: string[] = []
  const run = evaluate(`return async () => {
    ${declaration(ast, 'formatFixtureError').getText(ast).replace(/^export /, '')}
    ${body}
  }`, {
    process, console: { error: (line: string) => lines.push(line), log: (line: string) => stdout.push(line) },
    load: async (path: string) => {
      loaded.push(path)
      if (path !== '/inert/package/src/slack-log-redaction.ts') throw Error('unexpected fixture import')
      return { redactSlackLogText }
    },
    readWorkerEvidence: async (key: string) => { reads.push(key); throw error },
  })
  await run()
  assertNoLeak({ lines, stdout, loaded, reads, exitCode: process.exitCode })
  expect(loaded).toEqual(['/inert/package/src/slack-log-redaction.ts'])
  expect(reads).toEqual(['alpha'])
  expect(stdout).toEqual([])
  expect(process.exitCode).toBe(1)
  expect(lines).toHaveLength(1)
  const prefix = 'FAIL: stub-submission-audit: unreadable or invalid fixture evidence: '
  expect(lines[0]!.startsWith(prefix)).toBe(true)
  expect(lines[0]).not.toContain('\n')
  const diagnostic = JSON.parse(lines[0]!.slice(prefix.length))
  expect(diagnostic.class).toBe('ErrStoreBusy')
  expect(diagnostic.errName).toBe('ErrStoreBusy')
  expect(diagnostic.message).toBe(`worker evidence failed (${REDACTED_SENTINEL_TAIL})\nsecond-line`)
  expect(Object.keys(diagnostic).sort()).toEqual(['class', 'errName', 'message'])
})
