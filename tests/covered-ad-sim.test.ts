/** Fidelity pin for AD caller-contract.md, Covered sends / Repeats:
 * Pair ownership compares target and exact text bytes; owner's options stand. */
import { expectRejection } from './test-helpers/promise-assertions.ts'
import { expect, test } from 'bun:test'
import type { SendKeysParams } from 'agent-director'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { makeCoveredAdSim } from './test-helpers/covered-ad-sim.ts'

function fixture(send_mode: 'steer_turn' | 'wait_turn') {
  const row = cannedGetResult({ instance_id: 'cscb_alpha', busy_send: 'covered' })
  const ad = makeCoveredAdSim({ row: () => row })
  const original: SendKeysParams = { instance_id: row.instance_id, text: '\texact é\n', send_mode,
    confirmed_delivery: true, caller_uuid: 'sim-caller', delivery_request_id: 'sim-request' }
  return { ad, original }
}

test.each(['steer_turn', 'wait_turn'] as const)('same Pair with unchanged target/text retains original %s options on repeat', async mode => {
  const { ad, original } = fixture(mode)
  const held = await ad.client.sendKeys(original)
  const repeat = { ...original, send_mode: mode === 'steer_turn' ? 'wait_turn' as const : 'steer_turn' as const }
  expect(await ad.client.sendKeys(repeat)).toEqual(held)
  expect(ad.admissions).toHaveLength(1)
  expect(ad.admissions[0]!.options).toEqual(original)
  expect(ad.boundary().map(message => message.body)).toEqual(mode === 'steer_turn' ? [original.text!] : [])
  if (mode === 'wait_turn') expect(ad.turnEnd().map(message => message.body)).toEqual([original.text!])
  const final = ad.admissions[0]!.result
  expect(final).toMatchObject({ final: true, class: 'delivered_confirmed' })
  expect(await ad.client.sendKeys(repeat)).toEqual(final)
  expect(ad.admissions).toHaveLength(1)
  expect(ad.batches).toHaveLength(1)
  expect(ad.admissions[0]!.options).toEqual(original)
})

test.each((['steer_turn', 'wait_turn'] as const).flatMap(mode =>
  (['target', 'whitespace', 'normalization'] as const).map(change => ({ mode, change }))))(
  'same Pair rejects changed $change under $mode without altering the owner', async ({ mode, change }) => {
    const { ad, original } = fixture(mode)
    await ad.client.sendKeys(original)
    const held = structuredClone(ad.admissions[0]!.result)
    const conflicting = { ...original, ...(change === 'target' ? { instance_id: 'cscb_beta' }
      : { text: change === 'whitespace' ? original.text! + ' ' : original.text!.normalize('NFD') }) }
    const refused = async () => expect(await expectRejection(ad.client.sendKeys(conflicting))).toMatchObject({
      errName: 'ErrCantSend', errDetails: { class: 'cant_send', reason: 'id_conflict' },
    })
    await refused()
    expect(ad.admissions).toHaveLength(1)
    expect(ad.admissions[0]!.options).toEqual(original)
    expect(ad.admissions[0]!.result).toEqual(held)
    expect(ad.turnEnd().map(message => message.body)).toEqual([original.text!])
    const final = structuredClone(ad.admissions[0]!.result)
    await refused()
    expect(ad.admissions).toHaveLength(1)
    expect(ad.admissions[0]!.result).toEqual(final)
    expect(ad.batches).toHaveLength(1)
  },
)
