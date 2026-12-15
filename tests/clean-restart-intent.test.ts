import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { handleNamedRestart, dialNamedRestart, NAMED_RESTART_ROUTE, NAMED_RESTART_WAIT_MS, namedRestartAcknowledged, namedRestartIntentFailedLine, namedRestartNotAcknowledgedLine } from '../src/clean-restart-intent.ts'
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
    expect(onlyCallArguments(dial!, 'dialNamedRestart')).toBe('port, key')
  })
})
