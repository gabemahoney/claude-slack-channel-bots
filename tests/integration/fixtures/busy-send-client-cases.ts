/** Worker for busy-send-client-controls.ts; all subprocesses are inert. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUSY_SEND_AD_CANDIDATE_VERSION } from '../../test-helpers/agent-director-versions.ts'
import { Client, AgentDirectorError, ErrUnknownErrorName, ErrSpawnNotPausable } from 'agent-director'
import { COVERED_RESUME_RESUMED, createCoveredDelivery, createCoveredReconnect, type CoveredClient } from '../../../src/covered-delivery.ts'
import { cantSendDetailsOf, classifyAdError, notPausableCauseOf } from '../../../src/ad-error-class.ts'
import { createDeliveryQueue } from '../../../src/delivery-queue.ts'
import { NOT_NOW_RETRY_MS } from '../../../src/delivery-constants.ts'

const root = process.argv[2]
assert(root, 'run through busy-send-client-controls.ts')
const binary = join(root, 'inert-ad'), envelope = join(root, 'error.json')
const versionProbe = `#!/bin/bash
if [[ "$1" == --version || "$1" == version ]]; then printf '%s\\n' '${JSON.stringify({version:BUSY_SEND_AD_CANDIDATE_VERSION})}'; exit 0; fi
`
writeFileSync(binary, versionProbe + 'cat -- "${0%/*}/error.json" >&2\nexit 1\n', { mode: 0o700 })
const cliOptions = { _cliPath: binary }
const decoder = await Client.create(cliOptions as Parameters<typeof Client.create>[0])
async function decoded(name: string, details: unknown, verb: 'send-keys' | 'pause' = 'send-keys') {
  writeFileSync(envelope, JSON.stringify({ status: 'error', err_name: name, err_description: 'inert refusal', err_details: details }))
  try {
    if (verb === 'pause') await decoder.pause({ instance_id: 'own' })
    else await decoder.sendKeys({ instance_id: 'own', text: 'exact' })
    assert.fail('inert executable must refuse')
  } catch (error) {
    assert(error instanceof AgentDirectorError)
    return error
  }
}
try {
  const failures: string[] = []
  for (const reason of ['agent_not_covered', 'held_count', 'held_bytes']) {
    try {
      const facts = { class: 'cant_send', reason, resend_safe: true, retry_with: 'new_send', limit: { actual: 2, allowed: 1 } }
      const error = await decoded('ErrCantSend', facts)
      const form = error instanceof ErrUnknownErrorName ? 'legacy-envelope' : 'native'
      assert.equal(form, process.argv[3], 'the requested real client must decode this refusal')
      if (form === 'native') assert.equal(error.errName, 'ErrCantSend')
      let now = 1000, sends = 0
      const queue = createDeliveryQueue({ stateDir: join(root, reason), now: () => now })
      await queue.start()
      try {
        const accepted = await queue.accept('fixture', { source: 'interject', sender: 'fixture', text: 'exact' })
        assert.equal(accepted.status, 'accepted')
        await queue.append('fixture', { v: 1, kind: 'fixed', seq: accepted.seq, parts: ['exact'] })
        const row = { instance_id: 'own', session_id: 'session', state: 'waiting', busy_send: 'covered' } as const
        let reads = 0
        const client = { sendKeys: async () => { sends++; throw error }, getDelivery: async () => { assert.fail('refused input must not become lookup-only') } } as unknown as CoveredClient
        const adapter = createCoveredDelivery({ queue, now: () => now, log: () => {} })
        const step = () => adapter.step({ key: 'fixture', row: row as any,
          part: 1, item: queue.item('fixture', accepted.seq)!,
          readRow: async () => ({ ...row, busy_send: ++reads >= 3 && reason === 'agent_not_covered' ? 'not_covered' : 'covered' }) as any,
          ready: () => true, client: async () => client, call: async (_verb, run) => run(client), delivered: () => assert.fail('refusal is not delivery') })
        assert.equal(await step(), reason === 'agent_not_covered' ? 'legacy' : 'waiting')
        assert(queue.item('fixture', accepted.seq)!.records.some(r => r.kind === 'refused'))
        assert.deepEqual(cantSendDetailsOf(error), facts)
        assert.equal(classifyAdError(error).errorClass, 'STATE')
        if (reason !== 'agent_not_covered') {
          now += NOT_NOW_RETRY_MS[0]-1; await step(); assert.equal(sends, 1)
          now++; await step(); assert.equal(sends, 2, 'capacity refusal must retry at the base step')
          const intents = queue.item('fixture', accepted.seq)!.records.filter(r => r.kind === 'submitted')
          assert.equal(intents.length, 2)
          assert.notEqual(intents[0]!.delivery_request_id, intents[1]!.delivery_request_id)
        }
        console.log(`PASS ${form}: ${reason} uses safe ${reason === 'agent_not_covered' ? 'fallback' : 'capacity retry'}`)
      } finally { await queue.stop() }
    } catch (error) {
      failures.push(reason)
      console.error(`FAIL real decoder: ${reason}`)
      assert(error instanceof Error)
    }
  }
  assert.deepEqual(failures, [], 'safe refusal cases must all reach policy')
  // Decode the shim's actual action, rather than a second envelope fixture.
  // Only this dispatch slice runs; no shim startup, native AD or store exists.
  const shim = readFileSync(process.argv[4]!, 'utf8')
  const action = shim.match(/^    cant-send=\*\)[\s\S]*?;;/m)?.[0]
  assert(action, 'shim lacks its cant-send dispatch')
  for (const reason of ['held_count', 'held_bytes']) {
    writeFileSync(binary, versionProbe
      + `action=cant-send=${reason}\ncase "$action" in\n${action}\nesac\n`, { mode: 0o700 })
    let error: unknown
    try { await decoder.sendKeys({ instance_id: 'own', text: 'exact' }) } catch (e) { error = e }
    assert(error instanceof AgentDirectorError)
    assert.equal(error instanceof ErrUnknownErrorName ? 'legacy-envelope' : 'native', process.argv[3])
    assert.deepEqual(cantSendDetailsOf(error), { class: 'cant_send', reason, resend_safe: true, retry_with: 'new_send', limit: { actual: 2, allowed: 1 } })
    assert.equal(classifyAdError(error).errorClass, 'STATE')
    console.log(`PASS shim decoder: ${reason} ${process.argv[3]} STATE with resend-safe new_send`)
  }
  writeFileSync(binary, '#!/bin/bash\ncat -- "${0%/*}/error.json" >&2\nexit 1\n', { mode: 0o700 })
  for (const details of [null, [], { class: 'wrong', reason: 'held_count', resend_safe: true, retry_with: 'new_send' },
    { class: 'cant_send', reason: '', resend_safe: true, retry_with: 'new_send' },
    { class: 'cant_send', reason: 'held_count', resend_safe: 'true', retry_with: 'new_send' },
    { class: 'cant_send', reason: 'held_count', resend_safe: true, retry_with: null }]) {
    assert.equal(cantSendDetailsOf(await decoded('ErrCantSend', details)), undefined)
  }
  const facts = { class: 'cant_send', reason: 'held_count', resend_safe: true, retry_with: 'new_send' }
  assert.equal(cantSendDetailsOf(new AgentDirectorError('send-keys', 'ErrCantSend', 'named base', facts)), undefined)
  assert.equal(cantSendDetailsOf({ name: 'ErrCantSend', errDetails: facts }), undefined)
  const pauseError = await decoded('ErrSpawnNotPausable', { cause: 'pause_in_progress' }, 'pause')
  assert(pauseError instanceof ErrSpawnNotPausable)
  assert.equal(notPausableCauseOf(pauseError), 'pause_in_progress')
  let ended = false, resumed = false
  const row = { instance_id: 'own', session_id: 'session', busy_send: 'covered', state: 'waiting', agent: 'claude' } as const
  assert.equal(await createCoveredReconnect({ onlyIfWaiting: true })({ key: 'fixture', row: row as any,
    // Policy-only capability fixture; this control does not prove native forwarding.
    client: { binaryVersion: decoder.binaryVersion, getDelivery: async () => { throw new Error('unexpected lookup') } },
    readRow: async () => ({ ...row, state: ended ? 'ended' : 'waiting' }) as any,
    pause: async () => { ended = true; throw pauseError }, resume: async () => { resumed = true; return COVERED_RESUME_RESUMED },
    ready: () => true, log: () => {}, notify: () => assert.fail('unexpected notice') }), 'ok')
  assert(resumed)
  const { agent: _agent, ...rowWithoutAgent } = row
  assert.equal(await createCoveredReconnect({ onlyIfWaiting: true })({ key: 'fixture', row: rowWithoutAgent as any,
    client: { binaryVersion: decoder.binaryVersion, getDelivery: async () => { throw new Error('unexpected lookup') } },
    readRow: async () => rowWithoutAgent as any,
    pause: async () => assert.fail('unknown agent must not pause'),
    resume: async () => assert.fail('unknown agent must not resume'),
    ready: () => true, log: () => {}, notify: () => assert.fail('unknown agent must not notify') }), 'profile-skipped')
  console.log('PASS real decoder: covered row without agent skips recovery with no pause, resume or notice')
  assert.equal(notPausableCauseOf(await decoded('ErrSpawnNotPausable', { cause: 'future_cause' }, 'pause')), undefined)
  console.log('PASS real decoder: malformed refusals rejected; native conditional-pause details retain checked resume')
} finally { decoder.close() }
