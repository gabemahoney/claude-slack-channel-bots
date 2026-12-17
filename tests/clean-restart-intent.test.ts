import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  handleNamedRestart, dialNamedRestart, NAMED_RESTART_ROUTE, NAMED_RESTART_WAIT_MS,
  handleNamedRelaunch, dialNamedRelaunch, NAMED_RELAUNCH_ROUTE, NAMED_RESTART_CODEX_FALLBACK_LINE,
  namedRestartAcknowledged, namedRestartIntentFailedLine, namedRestartNotAcknowledgedLine, namedRelaunchNotAcknowledgedLine,
} from '../src/clean-restart-intent.ts'
import { CODEX_PROFILE } from '../src/agent-profiles.ts'
import { INTERJECT_BODY_CAP_BYTES } from '../src/interject.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import { assertNoLeak, sentinelInMessage } from './test-helpers/credentials.ts'
import { stripComments, balancedAfter, mainBody, onlyCallArguments, splitTopLevel, objectProperties } from './test-helpers/source-audit.ts'

const persona = { name: 'Alpha', key: 'alpha-key' }

describe('named restart operator notification', () => {
  test('the request deadline and texts are pinned', () => {
    expect(NAMED_RESTART_WAIT_MS).toBe(30_000)
    expect(NAMED_RESTART_ROUTE).toBe('/named-restart')
    expect(NAMED_RELAUNCH_ROUTE).toBe('/named-restart/relaunch')
    expect(NAMED_RESTART_CODEX_FALLBACK_LINE).toBe("[slack] clean_restart: if this CLI exits during its own Codex bot's pause, recovery relies on the next health check (every 120 s by default), then the restart delay; disabled health checks provide no fallback")
    expect(namedRelaunchNotAcknowledgedLine(persona)).toBe('[slack] clean_restart: the running server did not acknowledge the relaunch request for persona "Alpha" (key=alpha-key); without a relaunch request, a Codex bot relies on health checks and the restart delay')
    expect(namedRestartNotAcknowledgedLine()).toBe('[slack] clean_restart: the running server did not acknowledge the named restart; no bots were stopped')
  })
})

describe.each([
  [NAMED_RESTART_ROUTE, dialNamedRestart, handleNamedRestart],
  [NAMED_RELAUNCH_ROUTE, dialNamedRelaunch, handleNamedRelaunch],
] as const)('%s operator boundary', (route, dial, handle) => {
  const wrongPhase = () => { throw new Error('unexpected notification') }
  const actions = (notify: (key: string) => void) => route === NAMED_RESTART_ROUTE
    ? { markIntentionallyStopped: notify, scheduleRestart: wrongPhase }
    : { markIntentionallyStopped: wrongPhase, scheduleRestart: notify }

  test.each([
    ['GET', '127.0.0.1', '', 405],
    ['POST', '192.0.2.1', JSON.stringify({ persona: persona.key }), 403],
    ['POST', undefined, '{}', 403],
    ['POST', '127.0.0.1', 'x'.repeat(INTERJECT_BODY_CAP_BYTES + 1), 400],
    ['POST', '127.0.0.1', '{', 400],
    ['POST', '127.0.0.1', 'null', 400],
    ['POST', '127.0.0.1', '{"persona":""}', 400],
    ['POST', '127.0.0.1', '{"persona":123}', 400],
    ['POST', '127.0.0.1', JSON.stringify({ persona: persona.name }), 404],
    ['POST', '127.0.0.1', JSON.stringify({ persona: sentinelInMessage('unknown') }), 404],
  ] as const)('%s from %s with invalid target/body refuses (%i)', async (method, address, body, status) => {
    const marks: string[] = []
    const answer = await handle(new Request(`http://localhost${route}`, { method, headers: { 'X-Forwarded-For': '127.0.0.1' }, ...(method === 'POST' ? { body } : {}) }), address, {
      getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false,
      ...actions(key => { marks.push(key) }),
    })
    expect(answer.status).toBe(status)
    expect(marks).toEqual([])
    assertNoLeak(await answer.text())
  })

  test('an unreadable body cannot notify the server', async () => {
    const req = new Request('http://localhost', { method: 'POST', body: JSON.stringify({ persona: persona.key }) })
    await req.text()
    const result = await handle(req, '127.0.0.1', {
      getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false, ...actions(wrongPhase),
    })
    expect(result.status).toBe(400)
  })

  test.each([false, true])('shutdown=%s: acknowledgment follows notification and failures are redacted', async shuttingDown => {
    const failure = new Error(sentinelInMessage('mark'))
    const logs: string[] = []
    const answer = await handle(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ persona: persona.key }) }), '::1', {
      getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => shuttingDown,
      ...actions(() => { throw failure }), log: line => logs.push(line),
    })
    expect(answer.status).toBe(shuttingDown ? 503 : 500)
    expect(logs).toEqual(shuttingDown ? [] : [namedRestartIntentFailedLine(persona, describeThrownValue(failure))])
    assertNoLeak([logs, await answer.text()])
  })

  test('the real dial sends the exact key over loopback to the real handler', async () => {
    const marks: string[] = []
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req, server) => {
      expect(new URL(req.url).pathname).toBe(route)
      return handle(req, server.requestIP(req)?.address, {
        getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false,
        ...actions(key => { marks.push(key) }),
      })
    } })
    try {
      const answer = await dial(server.port!, persona.key)
      expect(JSON.parse(answer.body)).toEqual({ ok: true, persona: persona.key })
      expect(namedRestartAcknowledged(answer, persona.key)).toBe(true)
      expect(namedRestartAcknowledged(answer, 'other-key')).toBe(false)
      expect(marks).toEqual([persona.key])
    } finally { await server.stop(true) }
  })
})

describe('production named restart bindings', () => {
  test('production listener and CLI bind the dedicated route and dial', async () => {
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
    const relaunchAt = main.indexOf('if (url.pathname === NAMED_RELAUNCH_ROUTE)')
    expect(relaunchAt).toBeGreaterThanOrEqual(0)
    const relaunch = main.slice(...balancedAfter(main, relaunchAt, '{', '}'))
    const params = splitTopLevel(onlyCallArguments(relaunch, 'handleNamedRelaunch'), true)
    expect(params.slice(0, 2)).toEqual(['req', 'server.requestIP(req)?.address'])
    const post = objectProperties(params[2]!)
    expect(post.get('getPersonaConfig')).toBe(deps.get('getPersonaConfig'))
    expect(post.get('isShuttingDown')).toBe(deps.get('isShuttingDown'))
    // The applied working directory must reach the existing scheduler, including
    // for profiles that handle ordinary MCP disconnects themselves.
    const applied = { ...persona, agent: CODEX_PROFILE.agent, working_directory: '/work/current' }
    const scheduled: unknown[][] = []
    const depsForRelaunch = new Function('personaConfig', 'shuttingDown', 'getAppliedPersona', 'scheduleRestart',
      'return (' + params[2] + ')')({ personas: [applied] }, false,
      (key: string) => key === applied.key ? applied : undefined, (...args: unknown[]) => scheduled.push(args))
    const response = await handleNamedRelaunch(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ persona: applied.key }),
    }), '127.0.0.1', depsForRelaunch)
    expect(response.status).toBe(200)
    expect(scheduled).toEqual([[applied.key, applied.working_directory]])
    expect(onlyCallArguments(bindings.get('dialNamedRelaunch')!, 'dialNamedRelaunch')).toBe('port, key')
  })
})
