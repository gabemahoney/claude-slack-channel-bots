import { adSettleMsInEffect } from '../../src/ad-settings.ts'
/** Real durable queue + production executor, manual clock, shared AD stub and
 * concrete UI/transcript adapters. No agent is launched. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SendKeysParams } from 'agent-director'
import { isSupportedPersona, type ConfiguredPersona } from '../../src/config.ts'
import { _resetRunningAgents } from '../../src/running-agent.ts'
import { createDeliveryEngines, createDeliveryLifecycle, DELIVERY_ROW_POLL_MS, type DeliveryEngineDeps, type DeliveryEngines, type DeliveryEngineEvent } from '../../src/delivery-engine.ts'
import { createDeliveryPreparation, type DeliveryPreparationDeps } from '../../src/delivery-intake.ts'
import type { AcceptedInput, DeliveryQueue, DeliveryQueueOptions, QueueRecord } from '../../src/delivery-queue.ts'
import { createFakeClock } from './fake-clock.ts'
import { makeQueue, injectedInput, readQueue } from './delivery-queue.ts'
import { durableIo } from './durable-io.ts'
import { closeDeliveryQueueReaders } from './delivery-reporting-lifetime.ts'
import { adShapedRow, cannedGetResult, makeStubClient, type CannedGetResult } from './agent-director-stub.ts'
import { appendTranscript, codexPromptEntry, endedTurn, promptEntry, replyEntry, writeTranscript } from './working-row-panes.ts'
import { makeMultiPersonaConfig } from './persona-config.ts'

export async function makeEngineHarness(options: { busySendTiming?: DeliveryEngineDeps['busySendTiming']; onInfo?(key: string, message: string): void; keys?: string[]; constants?: DeliveryEngineDeps['constants']; stateDir?: string; queue?: DeliveryQueue; queueFs?: DeliveryQueueOptions['fs']; configuredAgent?: 'claude' | 'codex'; clientFor?: DeliveryEngineDeps['clientFor']; isUp?: DeliveryEngineDeps['isUp']; isHeld?: DeliveryEngineDeps['isHeld']; onRow?: DeliveryEngineDeps['onRow']; inspectUpgrade?: DeliveryEngineDeps['inspectUpgrade']; refreshTranscript?: DeliveryEngineDeps['refreshTranscript']; onEvent?: DeliveryEngineDeps['onEvent']; onCoveredBlocked?: DeliveryEngineDeps['onCoveredBlocked']
  instanceId?: DeliveryEngineDeps['instanceId']
  onCoveredOrderBreak?: DeliveryEngineDeps['onCoveredOrderBreak']
  onSubmissionUnconfirmed?: DeliveryEngineDeps['onSubmissionUnconfirmed']
  onShutdownInfo?: DeliveryEngineDeps['onShutdownInfo']
  canMaintain?: DeliveryQueueOptions['canMaintain']
  queueOnEvent?: DeliveryQueueOptions['onEvent']
  /** Seed real journal bytes before the queue's startup recovery. */
  seedQueue?: (stateDir: string) => void
  onKeyError?: DeliveryEngineDeps['onKeyError']
  onReadError?: DeliveryEngineDeps['onReadError']
  receiptReader?: DeliveryEngineDeps['receiptReader']
  inputHolds?: DeliveryEngineDeps['inputHolds']
  ownRowSettle?: DeliveryEngineDeps['ownRowSettle']
  reconnect?: DeliveryEngineDeps['reconnect']
  call?: DeliveryEngineDeps['call']
  /** Preparation fault/hold seam; ordinary consumers retain the real owner. */
  prepare?: DeliveryEngineDeps['prepare']
  clock?: ReturnType<typeof createFakeClock>
  row?: Partial<CannedGetResult>
  isUpForShutdown?: DeliveryEngineDeps['isUpForShutdown']
  isServingForShutdown?: DeliveryEngineDeps['isServingForShutdown']
  isConnected?: DeliveryEngineDeps['isConnected']
  /** Model native text insertion without hiding a surviving draft by replacement. */
  appendComposerText?: boolean
  scheduleRestart?: DeliveryEngineDeps['scheduleRestart']
  /** Preparation's Slack client and name lookup, withdrawal time, log, persona and part limit; `clientFor` above is the engine's AD client. */
  preparation?: Partial<Pick<DeliveryPreparationDeps, 'clientFor' | 'resolveUserName' | 'now' | 'log' | 'persona' | 'tagMaxBytes'>> } = {}) {
  if (options.queue && !options.stateDir) throw new Error('an external queue needs its owned stateDir')
  _resetRunningAgents()
  const root = options.stateDir ?? mkdtempSync(join(tmpdir(), 'delivery-engine-'))
  const clock = options.clock ?? createFakeClock(), events: DeliveryEngineEvent[] = [], errors: unknown[] = []
  const calls: { key: string; verb: string; at: number; params: unknown }[] = []
  const restarts: { key: string; cwd: string }[] = [], order: string[] = [], failures = new Map<string, number>()
  const received: { key: string; seq: number }[] = []
  let queue!: DeliveryQueue, engines!: DeliveryEngines, start = 0
  // Virtual time waits for the owned queue's real fsync and rename, so a
  // timer-driven loop's turns never run out while the disk is slow.
  const queueIo = durableIo({ base: options.queueFs })
  if (!options.queue) clock.settleOn(queueIo)
  options.seedQueue?.(root)
  let realQueue = options.queue ?? await makeQueue(root, { now: clock.now, fs: queueIo.fs, canMaintain: options.canMaintain, onEvent: options.queueOnEvent })
  queue = { ...realQueue, async append(key, record, current) {
    const count = failures.get(record.kind) ?? 0
    if (count > 0) { failures.set(record.kind, count - 1); throw Object.assign(new Error('injected append failure'), { code: 'ENOSPC' }) }
    await realQueue.append(key, record, current)
    order.push(`append:${record.kind}:${record.seq}`)
  } }
  const personas = new Map((options.keys ?? ['alpha']).map(key => {
    const path = join(root, `${key}-session.jsonl`)
    writeTranscript(path, endedTurn())
    const state = {
      configured: makeMultiPersonaConfig([{ name: key, agent: options.configuredAgent ?? 'claude', working_directory: root }], root).personas[0]! as ConfiguredPersona,
      key, path, row: cannedGetResult({ instance_id: `cscb_${key}`, cwd: root, jsonl_path: path, session_id: `${key}-session`, labels: { tag_prompt: '1' }, ...options.row }) as CannedGetResult,
      box: '', up: true, latched: false, held: false, connected: true, applied: true, restartPending: false,
      running: false, pane: undefined as string | undefined, getError: undefined as Error | undefined, getHook: undefined as (() => void) | undefined, paneError: undefined as Error | undefined,
      autoReceipt: true, lostEnters: 0, retainBox: false,
      keyHook: undefined as ((params: SendKeysParams) => Error | undefined | Promise<Error | undefined>) | undefined,
      reads: 0, readHook: undefined as (() => void) | undefined,
    }
    state.row.transcript_status = 'present'
    const stub = makeStubClient({
      getFn(params) { state.getHook?.(); calls.push({ key, verb: 'get', at: clock.now(), params }); return state.getError ?? adShapedRow(state.row) },
      readPaneFn(params) { calls.push({ key, verb: 'read-pane', at: clock.now(), params }); state.reads++; state.readHook?.(); return state.paneError ?? { pane: state.pane ?? 'arbitrary terminal contents', pane_sha256: '' } },
      async sendKeysFn(params) {
        calls.push({ key, verb: 'send-keys', at: clock.now(), params: { ...params } }); order.push(`keys:${key}`)
        const error = await state.keyHook?.(params)
        if (error) return error
        if (params.no_enter) state.box = (options.appendComposerText ? state.box : '') + (params.text ?? '')
        else if (params.key === 'Enter') {
          if (state.lostEnters > 0) state.lostEnters--
          else {
            if (state.autoReceipt && state.box) appendTranscript(state.path, [state.row.agent === 'codex' ? codexPromptEntry(state.box) : promptEntry(state.box)])
            if (!state.retainBox) state.box = ''
            if (state.autoReceipt && state.row.agent !== 'codex') appendTranscript(state.path, [replyEntry()])
          }
        }
        return {}
      },
    })
    return [key, { ...state, stub, state }] as const
  }))
  let lifecycle = createDeliveryLifecycle({ clock })
  const preparation = createDeliveryPreparation({ queue, clock, clientFor: () => undefined,
    resolveUserName: async () => { order.push('lookup'); return 'sender' },
    ...options.preparation,
    onPending: key => engines?.wake(key), wake: key => engines?.wake(key),
    onReceived: (key, item) => { received.push({ key, seq: item.accepted.seq }) },
  })
  function build() {
    engines = createDeliveryEngines({
      // This stub-only rig has settling disabled unless its caller installed
      // a settings snapshot or explicitly supplies another qualification policy.
      ownRowSettle: options.ownRowSettle ?? { clock, effectiveWaitMs: () => adSettleMsInEffect() ?? 0 },
      busySendTiming: options.busySendTiming, queue, lifecycle, clock, constants: options.constants, receiptReader: options.receiptReader, inputHolds: options.inputHolds,
      clientFor: options.clientFor ?? (async key => personas.get(key)!.stub),
      call: options.call,
      instanceId: options.instanceId ?? (key => `cscb_${key}`),
      persona: key => {
        const state = personas.get(key)?.state
        return state?.applied && isSupportedPersona(state.configured) ? { cwd: state.configured.working_directory } : undefined
      },
      // Composed controller tests bind the actual persona-up predicate here.
      isUp: options.isUp ?? (key => personas.get(key)?.state.up ?? false), isLatched: key => personas.get(key)?.state.latched ?? false,
      isUpForShutdown: options.isUpForShutdown, isServingForShutdown: options.isServingForShutdown,
      isHeld: options.isHeld ?? (key => personas.get(key)?.state.held ?? false), isConnected: options.isConnected ?? (key => personas.get(key)?.state.connected ?? false),
      prepare: options.prepare ?? ((key, item) => preparation.owns(key, item.accepted.seq) ? preparation.prepare(key, item) : Promise.resolve()),
      isRestartPendingOrActive: key => personas.get(key)?.state.restartPending ?? false, scheduleRestart: options.scheduleRestart ?? ((key, cwd) => restarts.push({ key, cwd })),
      reconnect: options.reconnect ?? (async (key, _client, beforeCall) => { beforeCall(); calls.push({ key, verb: 'reconnect', at: clock.now(), params: {} }) }),
      onInfo: options.onInfo, onShutdownInfo: options.onShutdownInfo, onCoveredBlocked: options.onCoveredBlocked, onCoveredOrderBreak: options.onCoveredOrderBreak, onSubmissionUnconfirmed: options.onSubmissionUnconfirmed, onRow: options.onRow, inspectUpgrade: options.inspectUpgrade, refreshTranscript: options.refreshTranscript, onEvent: event => { events.push(event); options.onEvent?.(event) }, onError: (_key, error) => errors.push(error),
      onReadError: options.onReadError,
      onKeyError: options.onKeyError ?? (async (_key, error) => { errors.push(error) }),
    })
  }
  build()
  const h = {
    root, clock, queue, get realQueue() { return realQueue }, preparation, calls, events, errors, restarts, order, received,
    get engine() { return engines }, get lifecycle() { return lifecycle },
    p: (key = 'alpha') => personas.get(key)!.state,
    configureAgent(agent: 'claude' | 'codex', key = 'alpha') {
      personas.get(key)!.state.configured = makeMultiPersonaConfig([{ name: key, agent, working_directory: root }], root).personas[0]!
    },
    client: (key = 'alpha') => personas.get(key)!.stub,
    records: (key = 'alpha') => readQueue(root, key),
    failAppend: (kind: QueueRecord['kind'], count = 1) => failures.set(kind, count),
    async accept(text = 'message', key = 'alpha', parts: string[] | undefined = [text]) {
      const accepted = await queue.accept(key, injectedInput({ text }))
      if (accepted.status === 'failed') throw new Error('fixture acceptance failed')
      if (parts) await queue.append(key, { v: 1, kind: 'fixed', seq: accepted.seq, parts })
      return accepted.item!
    },
    async tick(key = 'alpha') { await engines.tick(key); await clock.flush() },
    async advance(ms: number) {
      const end = clock.now() + ms
      do { await clock.advanceTo(Math.min(end, clock.now() + DELIVERY_ROW_POLL_MS / 2)); for (const key of personas.keys()) if (engines.running(key)) await engines.tick(key) } while (clock.now() < end)
    },
    async until(predicate: () => boolean, limit = 300000) {
      const end = clock.now() + limit
      while (!predicate() && clock.now() < end) await h.advance(DELIVERY_ROW_POLL_MS / 2)
      if (!predicate()) throw new Error(`engine condition not reached at ${clock.now()}; phases=${JSON.stringify([...personas.keys()].map(key => [key, engines.snapshot(key)?.e.phase, engines.snapshot(key)?.r]))}`)
    },
    keyCalls(key = 'alpha') { return calls.filter(c => c.key === key && c.verb === 'send-keys') as { key: string; verb: string; at: number; params: SendKeysParams }[] },
    textCalls(key = 'alpha') { return h.keyCalls(key).filter(c => c.params.no_enter) },
    /** Seed a controlled on-disk recovery outcome only after the old owners stop. */
    async restartServer(beforeReopen?: (stateDir: string) => void) {
      if (options.queue) throw new Error('the caller owns external queue reopen')
      closeDeliveryQueueReaders(queue)
      await engines.stop(); await realQueue.stop()
      _resetRunningAgents()
      beforeReopen?.(root)
      realQueue = await makeQueue(root, { now: clock.now, fs: queueIo.fs, canMaintain: options.canMaintain, onEvent: options.queueOnEvent })
      const append = queue.append
      Object.assign(queue, realQueue, { append })
      lifecycle = createDeliveryLifecycle({ clock }); build()
      for (const key of personas.keys()) engines.wake(key)
    },
    async cleanup() { closeDeliveryQueueReaders(queue); await engines.stop(); _resetRunningAgents(); await preparation.stop(); if (!options.queue) await queue.stop(); if (!options.stateDir) rmSync(root, { recursive: true, force: true }) },
  }
  return h
}
export type EngineHarness = Awaited<ReturnType<typeof makeEngineHarness>>
