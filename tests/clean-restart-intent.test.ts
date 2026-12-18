import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  dialNamedRestart, handleNamedRestart, NAMED_RESTART_ROUTE, NAMED_RESTART_WAIT_MS,
  namedRestartAcknowledged, namedRestartIntentFailedLine, namedRestartNotAcknowledgedLine, parseHandoffAnswer,
} from '../src/clean-restart-intent.ts'
import type { ClearLatchDialAnswer } from '../src/clear-latch.ts'
import { INTERJECT_BODY_CAP_BYTES } from '../src/interject.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import { assertNoLeak, sentinelInMessage } from './test-helpers/credentials.ts'
import { stripComments, balancedAfter, mainBody, onlyCallArguments, splitTopLevel, objectProperties } from './test-helpers/source-audit.ts'

const persona = { name: 'Alpha', key: 'alpha-key' }

describe('named restart operator notification', () => {
  test('the request deadline and texts are pinned', () => {
    expect(NAMED_RESTART_WAIT_MS).toBe(30_000)
    expect(NAMED_RESTART_ROUTE).toBe('/named-restart')
    expect(namedRestartNotAcknowledgedLine()).toBe('[slack] clean_restart: the running server did not acknowledge the named restart; no bots were stopped')
  })

  test.each([
    ['GET', '127.0.0.1', '', 405],
    ['POST', '192.0.2.1', '{}', 403],
    ['POST', undefined, '{}', 403],
    ['POST', '127.0.0.1', 'x'.repeat(INTERJECT_BODY_CAP_BYTES + 1), 400],
    ['POST', '127.0.0.1', '{', 400],
    ['POST', '127.0.0.1', 'null', 400],
    ['POST', '127.0.0.1', JSON.stringify({ persona: persona.name }), 404],
    ['POST', '127.0.0.1', JSON.stringify({ persona: sentinelInMessage('unknown') }), 404],
  ] as const)('%s from %s with invalid target/body refuses (%i)', async (method, address, body, status) => {
    const marks: string[] = []
    const answer = await handleNamedRestart(new Request(`http://localhost${NAMED_RESTART_ROUTE}`, { method, ...(method === 'POST' ? { body } : {}) }), address, {
      getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false,
      markIntentionallyStopped: key => { marks.push(key) },
    })
    expect(answer.status).toBe(status)
    expect(marks).toEqual([])
    assertNoLeak(await answer.text())
  })

  test.each([false, true])('shutdown=%s: acknowledgment follows the synchronous mark, and failures are redacted', async shuttingDown => {
    const failure = new Error(sentinelInMessage('mark'))
    const logs: string[] = []
    const answer = await handleNamedRestart(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ persona: persona.key }) }), '::1', {
      getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => shuttingDown,
      markIntentionallyStopped: () => { throw failure }, log: line => logs.push(line),
    })
    expect(answer.status).toBe(shuttingDown ? 503 : 500)
    expect(logs).toEqual(shuttingDown ? [] : [namedRestartIntentFailedLine(persona, describeThrownValue(failure))])
    assertNoLeak([logs, await answer.text()])
  })

  test('the real dial sends the exact key over loopback to the real handler', async () => {
    const marks: string[] = []
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req, server) => {
      expect(new URL(req.url).pathname).toBe(NAMED_RESTART_ROUTE)
      return handleNamedRestart(req, server.requestIP(req)?.address, {
        getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false,
        markIntentionallyStopped: key => { marks.push(key) },
      })
    } })
    try {
      const answer = await dialNamedRestart(server.port!, persona.key)
      assertNoLeak(answer)
      expect(namedRestartAcknowledged(answer, persona.key)).toBe(true)
      expect(namedRestartAcknowledged(answer, 'other-key')).toBe(false)
      expect(marks).toEqual([persona.key])
    } finally { await server.stop(true) }
  })

  test('production listener and CLI bind the dedicated route and dial', () => {
    const server = stripComments(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'))
    const cli = stripComments(readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8'))
    const main = server.slice(...mainBody(server))
    const routeAt = main.indexOf('if (url.pathname === NAMED_RESTART_ROUTE)')
    expect(routeAt).toBeGreaterThanOrEqual(0)
    const route = main.slice(...balancedAfter(main, routeAt, '{', '}'))
    const handler = onlyCallArguments(route, 'handleNamedRestart')
    expect(onlyCallArguments(main, 'handleNamedRestart')).toBe(handler)
    const args = splitTopLevel(handler)
    expect(args.slice(0, 2)).toEqual(['req', 'server.requestIP(req)?.address'])
    const deps = objectProperties(args[2]!)
    expect([...deps]).toEqual([
      ['getPersonaConfig', '() => personaConfig'],
      ['isShuttingDown', '() => shuttingDown'],
      ['markIntentionallyStopped', 'markResumeIntentionallyStopped'],
    ])
    const bindings = objectProperties(cli.slice(cli.indexOf('const realDeps: CliDeps =')))
    const dial = bindings.get('dialNamedRestart')
    expect(dial).toBeDefined()
    expect(splitTopLevel(dial!.slice(...balancedAfter(dial!, 0, '(', ')')))).toEqual(['port', 'key', 'fromAgent'])
    expect(splitTopLevel(onlyCallArguments(dial!, 'dialNamedRestart'))).toEqual(['port', 'key', 'undefined', 'fromAgent'])
  })
})

describe('handoff acknowledgement', () => {
  const source = 'Source-A'
  const requestId = '7d235651-c4ab-45de-8f07-f7a38feeea40'
  const echo = { ok: true, persona: persona.key, from_agent: source, request_id: requestId }

  // Include malformed transport envelopes at the same untrusted boundary as the raw JSON.
  function parse(answer: unknown) {
    const result = parseHandoffAnswer(answer as ClearLatchDialAnswer, persona.key, source)
    assertNoLeak(result)
    return result
  }

  test.each(['8', '9', 'a', 'b'])('exact echo retains the UUIDv4 with variant digit %s', digit => {
    const id = `798a1768-4b24-4c05-${digit}f07-33e247d13049`
    const body = JSON.stringify({ ...echo, request_id: id, ignored: sentinelInMessage('extra') })
    expect(parse({ status: 200, body })).toEqual({ kind: 'accepted', requestId: id })
  })

  test('an older server’s key-only acknowledgement authorizes only an ordinary restart', () => {
    const answer = { status: 200, body: JSON.stringify({ ok: true, persona: persona.key }) }
    expect(namedRestartAcknowledged(answer, persona.key)).toBe(true)
    expect(parse(answer)).toEqual({ kind: 'unsupported' })
  })

  // Change one field at a time. JSON.stringify drops properties whose value is undefined.
  test.each([
    ['missing ok', { ok: undefined }],
    ['false ok', { ok: false }],
    ['truthy ok', { ok: 'true' }],
    ['missing key', { persona: undefined }],
    ['non-string key', { persona: [persona.key] }],
    ['key with different case', { persona: persona.key.toUpperCase() }],
    ['padded key', { persona: persona.key + ' ' }],
    ['missing source', { from_agent: undefined }],
    ['non-string source', { from_agent: [source] }],
    ['source with different case', { from_agent: source.toLowerCase() }],
    ['padded source', { from_agent: ' ' + source }],
    ['missing request ID', { request_id: undefined }],
    ['non-string request ID', { request_id: [requestId] }],
    ['empty request ID', { request_id: '' }],
    ['short UUID', { request_id: requestId.slice(1) }],
    ['non-hex UUID', { request_id: 'g' + requestId.slice(1) }],
    ['wrong UUID version', { request_id: requestId.replace('-45de-', '-55de-') }],
    ['wrong UUID variant', { request_id: requestId.replace('-8f07-', '-cf07-') }],
    ['uppercase UUID', { request_id: requestId.toUpperCase() }],
    ['trailing text', { request_id: requestId + ' ' }],
  ] as const)('%s cannot authorize a handoff', (_label, change) => {
    expect(parse({ status: 200, body: JSON.stringify({ ...echo, ...change }) })).toEqual({ kind: 'unsupported' })
  })

  test.each([
    ['no answer', undefined],
    ['missing status', { body: JSON.stringify(echo) }],
    ['string status', { status: '200', body: JSON.stringify(echo) }],
    ['invalid refusal status', { status: '409', body: '{"error":"busy"}' }],
    ['other success status', { status: 201, body: JSON.stringify(echo) }],
    ['missing body', { status: 200 }],
    ['non-string body coercible to an echo', { status: 200, body: [JSON.stringify(echo)] }],
    ['broken JSON', { status: 200, body: '{' + sentinelInMessage('broken') }],
    ['null', { status: 200, body: 'null' }],
    ['array', { status: 200, body: JSON.stringify([echo]) }],
    ['primitive', { status: 200, body: 'true' }],
    ['error on 200', { status: 200, body: '{"error":"busy"}' }],
    ['non-JSON failure', { status: 503, body: 'unavailable' }],
    ['blank reason', { status: 409, body: '{"error":"  "}' }],
    ['non-string reason', { status: 409, body: '{"error":["busy"]}' }],
  ] as const)('%s gives the unsupported result', (_label, answer) => {
    expect(parse(answer)).toEqual({ kind: 'unsupported' })
  })

  test('a non-200 refusal keeps its reason for rendering even alongside a complete echo', () => {
    const reason = 'another restart is pending'
    const body = JSON.stringify({ ...echo, error: reason, ignored: sentinelInMessage('extra') })
    expect(parse({ status: 409, body })).toEqual({ kind: 'refused', reason })
  })
})
