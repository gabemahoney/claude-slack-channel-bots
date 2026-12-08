/** Cheap real queue/engine consumer of the shim's actual Results. In CI this
 * imports the installed tarball via CSCB_PKG_DIR. No native process or Slack. */
import assert from 'node:assert/strict'
import { appendFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
export async function checkBusyPackedConsumer(root: string, held: any, final: any, sendMode: 'steer_turn' | 'wait_turn' = 'steer_turn') {
  const pkg = process.env.CSCB_PKG_DIR ?? resolve(import.meta.dir, '../../..')
  const { createDeliveryQueue } = await import(join(pkg, 'src/delivery-queue.ts'))
  const { createDeliveryEngines, createDeliveryLifecycle } = await import(join(pkg, 'src/delivery-engine.ts'))
  let now = 1000, sends = 0, completions = 0
  const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => {} }
  const queue = createDeliveryQueue({ stateDir: join(root, 'packed-consumer'), now: clock.now })
  await queue.start()
  const row = { instance_id: held.instance_id, state: 'waiting', agent: 'claude', busy_send: 'covered',
    session_id: 'fixture-session', relay_mode: 'on', labels: { tag_prompt: '1' } }
  const client = { get: async () => row, sendKeys: async (params: any) => { assert.equal(params.send_mode, sendMode); sends++; return held }, getDelivery: async () => ({ lookup: 'found', result: final }) }
  const engine = createDeliveryEngines({ queue, clock, busySendTiming: () => sendMode === 'wait_turn' ? 'after_turn' : 'next_step', lifecycle: createDeliveryLifecycle({ clock }),
    clientFor: async () => client, instanceId: () => row.instance_id, persona: () => ({ cwd: root, agent: 'claude' }),
    isUp: () => true, isLatched: () => false, isHeld: () => false, isConnected: () => true,
    prepare: async () => { throw new Error('missing fixed fixture') }, reconnect: async () => { throw new Error('unexpected reconnect') },
    isRestartPendingOrActive: () => false, scheduleRestart: () => { throw new Error('unexpected restart') },
    onEvent: (event: any) => { if (event.type === 'item-delivered') completions++ },
  })
  try {
    const accepted = await queue.accept('fixture', { source: 'interject', sender: 'fixture', text: 'exact bytes' })
    assert.equal(accepted.status, 'accepted')
    await queue.append('fixture', { v: 1, kind: 'fixed', seq: accepted.seq, parts: ['exact bytes'] })
    await engine.tick('fixture')
    assert.equal(sends, 1); assert.equal(completions, 0)
    now += 1000; await engine.tick('fixture')
    assert.equal(completions, 1, 'shim Final must pass the production journal validator')
    assert.equal(queue.item('fixture', accepted.seq).delivered, true)
    assert.equal(queue.item('fixture', accepted.seq).records.find((r: any) => r.kind === 'delivered').ad.launch_token, final.launch_token)
  } finally { await engine.stop(); await queue.stop() }
}

/** Consume the actual shim's get as well as its custody responses. A covered
 * waiting row has neither public launch_token nor pending-only launch start.
 * Only the raw transport's transcript write is simulated here; CI uses AD. */
export async function checkBusyShimConsumer(root: string, mode: string, invoke: (verb: string, params: any) => any, sendMode: 'steer_turn' | 'wait_turn' = 'steer_turn') {
  const pkg = process.env.CSCB_PKG_DIR ?? resolve(import.meta.dir, '../../..')
  const { createDeliveryQueue } = await import(join(pkg, 'src/delivery-queue.ts'))
  const { createDeliveryEngines, createDeliveryLifecycle } = await import(join(pkg, 'src/delivery-engine.ts'))
  const { NOT_NOW_RETRY_MS } = await import(join(pkg, 'src/delivery-constants.ts'))
  const { COVERED_DELIVERY_RETRY_MS } = await import(join(pkg, 'src/covered-delivery.ts'))
  const { ErrCantSend, ErrUnknownErrorName, ErrInternal } = await import(join(pkg, 'src/agent-director-errors.ts'))
  let now = 1000, coveredSends = 0, lookups = 0, completions = 0, composer = ''
  const rawCalls: any[] = [], coveredCalls: any[] = [], notices: string[] = [], errors: unknown[] = []
  const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => {} }
  const queue = createDeliveryQueue({ stateDir: join(root, `shim-consumer-${mode}`), now: clock.now })
  await queue.start()
  const client = {
    get: async (params: any) => invoke('get', params),
    sendKeys: async (params: any) => {
      const reply = invoke('send-keys', params)
      if (params.send_mode) { assert.equal(params.send_mode, sendMode); coveredSends++; coveredCalls.push(params) }
      else rawCalls.push(params)
      if (reply.err_name) {
        if (reply.err_name === 'ErrInternal') throw new ErrInternal('send-keys', reply.err_name, reply.err_description)
        assert.equal(reply.err_name, 'ErrCantSend')
        throw ErrCantSend ? new ErrCantSend('send-keys', reply.err_name, reply.err_description, reply.err_details)
          : new ErrUnknownErrorName(reply.err_name, { status: 'error', ...reply })
      }
      if (params.no_enter) composer = params.text
      else if (params.key === 'Enter') {
        appendFileSync(join(root, 'legacy-transcript.jsonl'), JSON.stringify({ type: 'user', uuid: `receipt-${mode}`,
          message: { role: 'user', content: composer } }) + '\n')
        composer = ''
      }
      return reply
    },
    getDelivery: async (params: any) => { lookups++; return invoke('get-delivery', params) },
  }
  const engine = createDeliveryEngines({ queue, clock, busySendTiming: () => sendMode === 'wait_turn' ? 'after_turn' : 'next_step', lifecycle: createDeliveryLifecycle({ clock }),
    clientFor: async () => client, instanceId: () => 'own', persona: () => ({ cwd: root, agent: 'claude' }),
    isUp: () => true, isLatched: () => false, isHeld: () => false, isConnected: () => true,
    prepare: async () => { throw new Error('missing fixed fixture') }, reconnect: async () => { throw new Error('unexpected reconnect') },
    isRestartPendingOrActive: () => false, scheduleRestart: () => { throw new Error('unexpected restart') },
    onEvent: (event: any) => { if (event.type === 'item-delivered') completions++ },
    onCoveredBlocked: (_key: string, reason: string) => notices.push(reason),
    onError: (_key: string, error: unknown) => errors.push(error),
  })
  try {
    const text = `shim ${mode}\nexact 🙂 bytes`
    const accepted = await queue.accept('fixture', { source: 'interject', sender: 'fixture', text })
    assert.equal(accepted.status, 'accepted')
    await queue.append('fixture', { v: 1, kind: 'fixed', seq: accepted.seq, parts: [text] })
    await engine.tick('fixture')
    assert.equal(coveredSends, 1, `${mode}: shim-covered legacy waiting row never reached custody send`)
    if (mode === 'unknown_bound') {
      now += 1000; await engine.tick('fixture')
      assert.equal(notices.length, 0)
      for (const delay of NOT_NOW_RETRY_MS) { now += delay; await engine.tick('fixture') }
      assert.equal(coveredSends, 6)
      assert.equal(notices.length, 1)
      const before = lookups
      for (let i = 0; i < 2; i++) { now += COVERED_DELIVERY_RETRY_MS; await engine.tick('fixture') }
      assert.equal(lookups, before + 2)
      assert.equal(notices.length, 1)
      assert.equal(errors.filter(e => e instanceof Error && e.message.includes('repeat limit')).length, 1)
    } else for (let i = 0; i < 6; i++) { now += 1000; await engine.tick('fixture') }
    const item = queue.item('fixture', accepted.seq)
    assert.equal(item.delivered, mode !== 'unknown_bound', `${mode}: shim response did not reach expected completion`)
    assert.equal(completions, mode === 'unknown_bound' ? 0 : 1)
    assert.equal(coveredSends, mode === 'unknown_bound' ? 6 : mode === 'unknown' ? 2 : 1, `${mode}: wrong repeat count`)
    for (const call of coveredCalls) assert.deepEqual(call, coveredCalls[0], 'repeat changed pair, target or text')
    if (mode !== 'unknown_bound') assert.deepEqual(notices, [])
    if (mode !== 'fallback') {
      const custody = JSON.parse(readFileSync(join(root, 'agent-director-busy-send.json'), 'utf8'))
      assert.equal(custody.message_count ?? 0, mode === 'unknown_bound' ? 0 : 1)
      assert.equal(Object.keys(custody.pairs ?? {}).length, mode === 'unknown_bound' ? 0 : 1)
      assert.equal(item.records.filter((r: any) => r.kind === 'submitted').length, 1)
      assert(!item.records.some((r: any) => ['refused', 'submission-blocked', 'sent'].includes(r.kind)))
    }
    if (mode === 'fallback') {
      assert.deepEqual(rawCalls.map(call => call.no_enter ? 'text' : call.key), ['text', 'Enter'])
      assert.equal(rawCalls[0].text, text)
      assert(item.records.some((record: any) => record.kind === 'refused'))
      assert.equal(lookups, 0)
    } else { assert.deepEqual(rawCalls, []); assert(lookups > 0) }
  } finally { await engine.stop(); await queue.stop() }
}
