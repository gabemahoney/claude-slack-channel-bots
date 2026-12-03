/** Typed adapters exercising the production refusal tracker and reconnect paths. */
import type { Client } from 'agent-director'
import type { NotPausableCause } from '../../src/ad-busy-send-types.ts'
import * as sessionManager from '../../src/session-manager.ts'
import { _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../../src/server.ts'
import { createDeliveryLifecycle } from '../../src/delivery-lifecycle.ts'
import * as refusalModule from '../../src/covered-reconnect-refusals.ts'
import { createDeliveryAdScope } from '../../src/delivery-ad-scope.ts'
import { latchRowStateRead } from '../../src/conflict-latch.ts'
import { createPersonaEpisodes, createKillFailureAlerts, KILL_FAILURE_END_ROW_FINISHED, PERSONA_EPISODE_KIND_COVERED_RECONNECT_REFUSED } from '../../src/persona-episodes.ts'
import { KILL_RETRY_ALERT_ORDINARY } from '../../src/kill-retry.ts'
import { KILL_FAILURE_CONTEXT_RECOVERY } from '../../src/kill-failure-alert.ts'
import { ErrSpawnNotPausable } from '../../src/agent-director-errors.ts'
import { cannedStatusResult, errSpawnNotPausable, errSpawnNotPausableExitUncertain } from './agent-director-stub.ts'
import { COVERED_AD_VERSION } from './agent-director-versions.ts'
import { makeEngineHarness } from './delivery-engine.ts'
import { makeNotifierHarness } from './persona-notifier.ts'
import { makeRecoveryHarness, personaOf, personaRow } from './recovery-harness.ts'
import { assertNoLeak } from './credentials.ts'

export const REFUSAL_KIND = PERSONA_EPISODE_KIND_COVERED_RECONNECT_REFUSED
export const REFUSAL_CAUSES = ['pause_uncertain', 'exit_uncertain', 'pause_in_progress', 'not_waiting', 'turn_pending', 'future-cause'] as const
export type { CoveredReconnectRefusals } from '../../src/covered-reconnect-refusals.ts'
export type RefusalModule = typeof refusalModule
export async function loadRefusalModule(): Promise<RefusalModule> {
  return refusalModule
}
export function nativePauseRefusal(cause: string): ErrSpawnNotPausable {
  if (cause === 'exit_uncertain') return errSpawnNotPausableExitUncertain()
  if (['pause_uncertain', 'pause_in_progress', 'not_waiting', 'turn_pending', 'agent_not_covered'].includes(cause)) {
    return errSpawnNotPausable('pause', cause as NotPausableCause)
  }
  return new ErrSpawnNotPausable('pause', 'ErrSpawnNotPausable', 'conditional pause refused', { cause })
}

export async function makeRefusalHarness(options: { engine?: boolean; cause?: string; connected?: boolean } = {}) {
  const scope = createDeliveryAdScope()
  const h = makeRecoveryHarness({ personas: [{ key: 'alpha', name: 'Alpha' }, { key: 'beta', name: 'Beta' }], harnessNow: true, deliveryScope: scope })
  const notifier = makeNotifierHarness(h.config, { clock: h.clock, recordStartupError: null })
  const posts: Array<{ key: string; text: string; kindOpen: boolean }> = []
  const episodes = createPersonaEpisodes({ clock: h.clock, log: line => console.error(line), sink: (key, text, opts) => {
    posts.push({ key, text, kindOpen: episodes.isOpen(key, REFUSAL_KIND) })
    return notifier.notifier.notify(key, text, opts)
  }, teardownWindow: key => notifier.notifier.teardownWindowState(key) })
  const api = await loadRefusalModule()
  const tracker = api.createCoveredReconnectRefusals({ episodes, log: line => console.error(line), persona: key => personaOf(h, key) })
  const install = sessionManager.setCoveredReconnectRefusals
  install(tracker)
  sessionManager.setStuckLaunchEpisodes(episodes)
  sessionManager.setSessionNotifier(notifier.notifier.notify)
  const alerts = createKillFailureAlerts({ episodes, log: line => console.error(line) })
  sessionManager.setKillFailureAlerts(alerts)
  const rows = new Map(h.keys.map(key => [key, personaRow(h, key, { state: 'waiting', busy_send: 'covered' })]))
  const pauses: Array<{ key: string; at: number; cause?: string }> = []
  let cause: string | undefined = options.cause ?? 'pause_uncertain'
  let beforeRead: ((key: string) => void) | undefined
  let beforePause: ((key: string) => void | Promise<void>) | undefined
  let resumeError: Error | undefined
  h.script({ binaryVersion: COVERED_AD_VERSION,
    getFn: params => { const key = params.instance_id.replace(/^cscb_/, ''); beforeRead?.(key); return rows.get(key)! },
    statusFn: params => cannedStatusResult({ state: rows.get(params.instance_id.replace(/^cscb_/, ''))!.state }),
    pauseFn: async params => {
      const key = params.instance_id.replace(/^cscb_/, '')
      const dispatchedCause = cause, dispatchedRow = rows.get(key)!
      pauses.push({ key, at: h.clock.now(), cause: dispatchedCause })
      await beforePause?.(key)
      if (dispatchedCause) throw nativePauseRefusal(dispatchedCause)
      if (rows.get(key) === dispatchedRow) rows.set(key, { ...dispatchedRow, state: 'ended' })
      return {}
    },
    resumeFn: params => { if (resumeError) throw resumeError; const key = params.instance_id.replace(/^cscb_/, ''); rows.set(key, { ...rows.get(key)!, state: 'waiting' }); return { instance_id: params.instance_id } },
  })
  const adapter = _buildReconnectSessionAdapter(key => personaOf(h, key))
  const engine = options.engine ? await makeEngineHarness({ keys: [...h.keys], clock: h.clock, clientFor: async () => h.stub.client,
    onRow: sessionManager.applyDeliveryOwnRowRead, isHeld: key => alerts.isOpen(key),
    reconnect: (key, client, beforeCall) => scope.run(key, client as unknown as Client, beforeCall, async () => { await adapter(key) }),
  }) : undefined
  const life = engine?.lifecycle ?? createDeliveryLifecycle({ clock: h.clock })
  _setDeliveryLifecycle(life)
  sessionManager.setDeliveryPersonaLookup(key => personaOf(h, key), () => h.config)
  if (!engine) life.setReconnect(async key => { await adapter(key) })
  if (engine) for (const key of h.keys) { engine.p(key).connected = options.connected ?? false; engine.p(key).row.busy_send = 'covered' }
  const run = (key = 'alpha') => sessionManager.reconnectMcpWithCause(key, latchRowStateRead('waiting'))
  const refusalLines = () => h.errors.filter(line => line.includes('conditional pause refused') && /count[=: ]/.test(line))
  return { h, api, tracker, notifier, episodes, posts, alerts, rows, pauses, life, engine, scope,
    run, refusalLines,
    setCause(value: string | undefined) { cause = value }, setResumeError(error: Error | undefined) { resumeError = error },
    setBeforeRead(fn: typeof beforeRead) { beforeRead = fn }, setBeforePause(fn: typeof beforePause) { beforePause = fn },
    count: (key = 'alpha') => episodes.count(key, REFUSAL_KIND),
    open: (key = 'alpha') => episodes.isOpen(key, REFUSAL_KIND),
    hold(key = 'alpha') { alerts.raise({ key, decision: { kind: KILL_RETRY_ALERT_ORDINARY, lastKillFailedDescription: 'agent process still running' }, context: KILL_FAILURE_CONTEXT_RECOVERY, latched: false }) },
    release(key = 'alpha') { alerts.end(key, KILL_FAILURE_END_ROW_FINISHED) },
    async advance(ms: number) { if (engine) await engine.advance(ms); else await h.clock.advance(ms) },
    async cleanup() {
      await engine?.cleanup(); await life.stop(); episodes.close(); notifier.hold.cancelAll()
      install(undefined); _setDeliveryLifecycle(undefined); sessionManager.setDeliveryPersonaLookup(() => undefined)
      sessionManager.clearNotConnectedEpisodes(); notifier.cleanup(); h.cleanup()
      assertNoLeak([h.errors, posts, notifier.allPosts(), notifier.logs])
    },
  }
}
export type RefusalHarness = Awaited<ReturnType<typeof makeRefusalHarness>>
