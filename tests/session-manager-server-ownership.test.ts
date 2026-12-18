/** b.agu: two CSCB servers share AD's store, but list processing owns only local rows. */
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { CSCB_SERVER_LABEL_KEY } from '../src/persona-identity.ts'
import { mayScheduleMcpReconnect } from '../src/delivery-engine.ts'
import { recordRunningAgentLaunch, runningAgentOf, watchRunningAgentRows, type RunningAgent } from '../src/running-agent.ts'
import { AGENT_DIRECTOR_LIVE_STATES, startSweepSkippedRowLine, type StartSweepSkippedRowInput } from '../src/session-manager.ts'
import { RETIRED_KEY_CAUSE_ABSENT_AT_START, RETIRED_KEY_CAUSE_REMOVED, OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1 } from '../src/retired-keys.ts'
import type { GetResult } from 'agent-director'
import { cannedFindMissing } from './test-helpers/agent-director-stub.ts'
import { absentRow, listed, PRE_PERSONA_ID, PRE_PERSONA_LABELS, sweepOver } from './test-helpers/old-life.ts'
import { makeRecoveryHarness, personaOf, type RecoveryHarness, type RecoveryHarnessOptions } from './test-helpers/recovery-harness.ts'
import { refusedPersona } from './test-helpers/persona-config.ts'
import { readRetiredKeysRecord } from './test-helpers/retired-keys.ts'
import { assertNoLeak, REDACTED_SENTINEL_TAIL, sentinelInMessage } from './test-helpers/credentials.ts'

const runs: RecoveryHarness[] = []
afterEach(() => {
  for (const h of runs.splice(0).reverse()) {
    try { assertNoLeak(h.captured()) } finally { h.cleanup() }
  }
})
function build(options: RecoveryHarnessOptions = {}): RecoveryHarness {
  const h = makeRecoveryHarness({ harnessNow: true, personas: [{ name: 'local' }, { name: 'foreign' }], ...options })
  runs.push(h)
  return h
}
function foreignValue(h: RecoveryHarness): string {
  const directory = join(h.stateDir, 'other-server-state')
  mkdirSync(directory, { recursive: true })
  const value = createHash('sha256').update(realpathSync(directory), 'utf8').digest('hex').slice(0, 12)
  expect(value).not.toBe(h.serverLabelValue)
  return value
}
function foreign(h: RecoveryHarness, row: GetResult, value = foreignValue(h)): GetResult {
  return { ...row, labels: { ...row.labels, [CSCB_SERVER_LABEL_KEY]: value } }
}
function legacy(row: GetResult): GetResult {
  return { ...row, labels: Object.fromEntries(Object.entries(row.labels).filter(([key]) => key !== CSCB_SERVER_LABEL_KEY)) }
}
function skipLines(h: RecoveryHarness): string[] { return h.errors.filter(line => line.startsWith('[slack] reconcileOrphans: skipping row ')) }
function foreignLine(id: string): string {
  return `[slack] reconcileOrphans: skipping row instanceId=${JSON.stringify(id)}: another server's row — left unread, unkilled and unrecorded`
}
function legacyLine(id: string, key: string): string {
  return `[slack] reconcileOrphans: skipping row instanceId=${JSON.stringify(id)} persona=${JSON.stringify(key)}: no server label and persona not configured here — left unread, unkilled and unrecorded`
}
function expectQuiet(h: RecoveryHarness): void {
  expect(h.startupErrors()).toEqual([])
  expect([h.notices, h.episodeNotices, h.outageNotices, h.triggers, h.capReached]).toEqual([[], [], [], [], []])
  expect(h.keys.filter(key => h.latch.isLatched(key))).toEqual([])
  expect(h.clock.pendingCount()).toBe(0)
}

describe('start sweep server ownership', () => {
  test.each(['claude', 'codex'] as const)('%s: mixed two-server pass keeps foreign and legacy-unconfigured rows unread; only a local absent persona is retired before kill', async agent => {
    const h = build({ personas: [{ name: 'local', agent }, { name: 'foreign', agent }] })
    const [ownKey, foreignKey] = h.keys as [string, string]
    const own = listed(h, ownKey, { agent })
    const other = foreign(h, listed(h, foreignKey, { agent }))
    const old = legacy(absentRow(h, 'legacy_unconfigured', { agent }))
    const absent = absentRow(h, 'departed', { agent })
    h.remove(foreignKey)
    const config = { ...h.config, personas: h.config.personas.filter(p => p.key === ownKey) }
    h.beginOldLifeHold({ instanceId: 'unrelated-held-id', oldKey: 'unrelated', directory: h.home, cause: OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1 })
    const holds = h.oldLifeHolds.snapshot()
    h.script({ findMissingResult: cannedFindMissing({ ids: [absent.instance_id] }) })

    const run = await sweepOver(h, [own, other, old, absent], config)

    expect(h.stub.calls.listCalls).toEqual([{ label: ['service=cscb'] }])
    expect(run.order).toEqual(['list', 'get', 'get', 'kill', 'findMissing'])
    expect(h.stub.calls.getCalls).toEqual([{ instance_id: own.instance_id }, { instance_id: absent.instance_id }])
    expect(h.stub.calls.killCalls).toEqual([{ instance_id: absent.instance_id }])
    expect(h.stub.calls.findMissingCalls).toEqual([{}])
    expect([h.stub.calls.statusCalls, h.stub.calls.readPaneCalls, h.stub.calls.spawnCalls, h.stub.calls.resumeCalls]).toEqual([[], [], [], []])
    expect(run.result).toEqual({ listed: 4, killed: 1, kept: 3, killFailed: 0, recordedAsRetired: 1, leftForLatch: 0 })
    expect(run.atFirstKill).toEqual({ writes: 1, latched: [] })
    const record = readRetiredKeysRecord(h.stateDir)!
    expect([...record.keys()]).toEqual(['departed'])
    expect(record.get('departed')).toMatchObject({ cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, newLifeBegunAt: null })
    expect(h.retiredKeyWrites).toEqual([{ path: h.retiredKeys.path, ok: true }])
    expect(h.oldLifeHolds.snapshot()).toEqual(holds)
    expect(skipLines(h)).toEqual([foreignLine(other.instance_id), legacyLine(old.instance_id, 'legacy_unconfigured')])
    expect(h.errors.filter(line => line.includes(other.instance_id))).toEqual([foreignLine(other.instance_id)])
    expect(h.errors.filter(line => line.includes(old.instance_id))).toEqual([legacyLine(old.instance_id, 'legacy_unconfigured')])
    expect(h.errors.at(-1)).toBe('[slack] reconcileOrphans: summary — listed=4 killed=1 kept=3 (kill-failed=0) recorded-as-retired=1 left-unkilled-for-latch=0')
    expect(h.errors.join('\n')).not.toContain(other.labels[CSCB_SERVER_LABEL_KEY]!)
    expectQuiet(h)
  })

  test('excluded-only pass makes one list and preserves retired-record bytes, marks and existing holds', async () => {
    const h = build({ retiredKeys: () => ({ local: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: true }, legacy_unconfigured: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: true } }) })
    const matchingKey = foreign(h, listed(h, 'local', { state: 'ended', liveness_note: 'provenance_conflict' }))
    const unknown = legacy(absentRow(h, 'legacy_unconfigured'))
    const noPersona = foreign(h, listed(h, 'foreign', { instance_id: 'foreign-no-persona', labels: { ...PRE_PERSONA_LABELS } }))
    h.beginOldLifeHold({ instanceId: matchingKey.instance_id, oldKey: 'local', directory: h.home, cause: OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1 })
    const bytes = readFileSync(h.retiredKeys.path), holds = h.oldLifeHolds.snapshot()
    const logStart = h.errors.length

    const run = await sweepOver(h, [matchingKey, unknown, noPersona])

    expect(run.order).toEqual(['list'])
    expect(h.stub.callCount()).toBe(1)
    expect(h.stub.calls.listCalls).toEqual([{ label: ['service=cscb'] }])
    expect(run.result).toEqual({ listed: 3, killed: 0, kept: 3, killFailed: 0, recordedAsRetired: 0, leftForLatch: 0 })
    expect(readFileSync(h.retiredKeys.path)).toEqual(bytes)
    expect(h.retiredKeyWrites).toEqual([])
    expect(h.retiredEntry('local')).toMatchObject({ recorded: true, marked: true })
    expect(h.retiredEntry('legacy_unconfigured')).toMatchObject({ recorded: true, marked: true })
    expect(h.oldLifeHolds.snapshot()).toEqual(holds)
    expect(h.errors.slice(logStart)).toEqual([
      foreignLine(matchingKey.instance_id), legacyLine(unknown.instance_id, 'legacy_unconfigured'), foreignLine(noPersona.instance_id),
      '[slack] reconcileOrphans: summary — listed=3 killed=0 kept=3 (kill-failed=0) recorded-as-retired=0 left-unkilled-for-latch=0',
    ])
    expectQuiet(h)
  })

  for (const configured of ['claude', 'codex'] as const) {
    const agent = configured === 'claude' ? 'codex' : 'claude'
    test.each([
      { owner: 'foreign', recorded: true },
      { owner: 'foreign', recorded: false },
      { owner: 'local', recorded: true },
      { owner: 'local', recorded: false },
    ] as const)(`${configured} configured (recorded=$recorded), $owner ${agent} row at the local instance ID`, async ({ owner, recorded }) => {
      const initial = recorded ? configured : undefined
      const h = build({ personas: [{ name: 'local', agent: configured }] })
      const key = h.keys[0]!
      if (initial) recordRunningAgentLaunch(key, initial)
      const local = listed(h, key, { agent })
      const row = owner === 'local' ? local : foreign(h, local)
      const identity = () => ({
        agent: runningAgentOf(key),
        reconnect: mayScheduleMcpReconnect(undefined, key, undefined, undefined),
      })
      expect(identity()).toEqual({ agent: initial, reconnect: initial === 'claude' })
      // Distinguish publication from list (before any get) from Full Row enrichment.
      const observations: { agent: RunningAgent; gets: number }[] = []
      const stop = watchRunningAgentRows(key, row => {
        observations.push({ agent: row.agent, gets: h.stub.calls.getCalls.length })
      })
      try {
        const run = await sweepOver(h, [row])
        const admitted = owner === 'local'
        expect(run.order).toEqual(admitted ? ['list', 'get'] : ['list'])
        expect(h.stub.calls.listCalls).toEqual([{ label: ['service=cscb'] }])
        expect(h.stub.calls.getCalls).toEqual(admitted ? [{ instance_id: row.instance_id }] : [])
        expect(run.result).toEqual({ listed: 1, kept: 1, killed: 0, killFailed: 0, recordedAsRetired: 0, leftForLatch: 0 })
        expect(skipLines(h)).toEqual(admitted ? [] : [foreignLine(row.instance_id)])
        const expected = admitted ? agent : initial
        expect({ ...identity(), observations }).toEqual({
          agent: expected, reconnect: expected === 'claude',
          observations: admitted ? [{ agent, gets: 0 }, { agent, gets: 1 }] : [],
        })
        expectQuiet(h)
      } finally { stop() }
    })
  }

  test('an unconfigured legacy persona cannot publish a Running Agent', async () => {
    const h = build()
    const key = 'legacy_unconfigured'
    const row = legacy(absentRow(h, key, { agent: 'claude' }))
    const observations: RunningAgent[] = []
    const stop = watchRunningAgentRows(key, row => { observations.push(row.agent) })
    try {
      const run = await sweepOver(h, [row])
      expect(run.order).toEqual(['list'])
      expect(skipLines(h)).toEqual([legacyLine(row.instance_id, key)])
      expect(runningAgentOf(key)).toBeUndefined()
      expect(observations).toEqual([])
      expect(mayScheduleMcpReconnect(undefined, key, undefined, undefined)).toBe(false)
    } finally { stop() }
  })

  test.each(['waiting', 'ended', 'check_permission'] as const)('an explicit foreign label wins over a locally configured key (%s), including an empty server value', async state => {
    const h = build({ retiredKeys: () => ({ local: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: true } }) })
    const row = foreign(h, listed(h, 'local', { state, liveness_note: 'provenance_conflict' }), state === 'waiting' ? '' : foreignValue(h))
    const bytes = readFileSync(h.retiredKeys.path)
    const run = await sweepOver(h, [row])
    expect(run.order).toEqual(['list'])
    expect(run.result).toMatchObject({ listed: 1, kept: 1, killed: 0, leftForLatch: 0, recordedAsRetired: 0 })
    expect(readFileSync(h.retiredKeys.path)).toEqual(bytes)
    expect(h.retiredKeyWrites).toEqual([])
    expect(skipLines(h)).toEqual([foreignLine(row.instance_id)])
    expectQuiet(h)
  })

  test('post-kill unverified IDs cannot cause a get of either skipped row, even a foreign row with a local persona key', async () => {
    const h = build()
    const other = foreign(h, listed(h, 'local', { liveness_note: 'provenance_conflict' }))
    const old = legacy(absentRow(h, 'legacy_unconfigured'))
    const ownAbsent = absentRow(h, 'departed')
    h.script({ findMissingResult: cannedFindMissing({ ids: [ownAbsent.instance_id], unverified_ids: [other.instance_id, old.instance_id] }) })
    const run = await sweepOver(h, [other, old, ownAbsent])
    expect(run.order).toEqual(['list', 'get', 'kill', 'findMissing'])
    expect(h.stub.calls.getCalls).toEqual([{ instance_id: ownAbsent.instance_id }])
    expect(h.stub.calls.statusCalls).toEqual([])
    expect(h.stub.calls.readPaneCalls).toEqual([])
    expect(h.stub.calls.killCalls).toEqual([{ instance_id: ownAbsent.instance_id }])
    expect([...readRetiredKeysRecord(h.stateDir)!.keys()]).toEqual(['departed'])
    expect(h.latch.isLatched('local')).toBe(false)
    expect(skipLines(h)).toEqual([foreignLine(other.instance_id), legacyLine(old.instance_id, 'legacy_unconfigured')])
    expectQuiet(h)
  })

  test.each([false, true].map(refused => ({ refused })))('legacy configured persona remains owned and preserves refusal protection (refused=$refused)', async ({ refused }) => {
    const h = build({ retiredKeys: () => ({ local: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: true } }) })
    const row = legacy(listed(h, 'local', { agent: 'claude' }))
    if (refused) h.config.personas[0] = refusedPersona(personaOf(h, 'local'))
    const bytes = readFileSync(h.retiredKeys.path)
    const run = await sweepOver(h, [row])
    expect(run.order).toEqual(refused ? ['list'] : ['list', 'get'])
    expect(runningAgentOf('local')).toBe('claude')
    expect(run.result).toMatchObject({ listed: 1, kept: 1, killed: 0, recordedAsRetired: 0 })
    expect(skipLines(h)).toEqual([])
    expect(h.retiredKeyWrites).toHaveLength(refused ? 0 : 1)
    if (refused) expect(readFileSync(h.retiredKeys.path)).toEqual(bytes)
    else expect(readRetiredKeysRecord(h.stateDir)?.has('local') ?? false).toBe(false)
    expectQuiet(h)
  })

  test.each(['waiting', 'ended', 'missing'].flatMap(state => [false, true].map(emptyPersona => ({ state, emptyPersona }))))('pre-persona $state rows (empty persona=$emptyPersona) keep existing cleanup with no invented retirement', async ({ state, emptyPersona }) => {
    const h = build()
    const row = listed(h, 'local', { instance_id: PRE_PERSONA_ID, state, labels: { ...PRE_PERSONA_LABELS, ...(emptyPersona ? { persona: '' } : {}) } })
    const live = AGENT_DIRECTOR_LIVE_STATES.has(state)
    h.script({ findMissingResult: cannedFindMissing({ ids: live ? [row.instance_id] : [] }) })
    const run = await sweepOver(h, [row])
    expect(run.order).toEqual(live ? ['list', 'get', 'kill', 'findMissing'] : ['list'])
    expect(h.stub.calls.killCalls).toEqual(live ? [{ instance_id: row.instance_id }] : [])
    expect(run.result).toMatchObject({ listed: 1, killed: live ? 1 : 0, kept: live ? 0 : 1, recordedAsRetired: 0 })
    expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
    expect(h.retiredKeyWrites).toEqual([])
    expect(skipLines(h)).toEqual([])
    expectQuiet(h)
  })

  test('shutdown before the listed rows can be acted on emits no skip diagnostics or effects', async () => {
    const h = build()
    const row = foreign(h, absentRow(h, 'foreign_absent'))
    const run = await sweepOver(h, [row], h.config, () => true)
    expect(run.order).toEqual(['list'])
    expect(run.result).toMatchObject({ listed: 1, kept: 1, killed: 0, recordedAsRetired: 0 })
    expect(skipLines(h)).toEqual([])
    expectQuiet(h)
  })
})

describe('startSweepSkippedRowLine', () => {
  test('pins both literal log-only lines independently', () => {
    const foreign: StartSweepSkippedRowInput = { instanceId: 'cscb_other', reason: 'foreign-server' }
    expect(startSweepSkippedRowLine(foreign)).toBe('[slack] reconcileOrphans: skipping row instanceId="cscb_other": another server\'s row — left unread, unkilled and unrecorded')
    expect(startSweepSkippedRowLine({ instanceId: 'cscb_old', reason: 'legacy-unconfigured-persona', personaKey: 'old' })).toBe('[slack] reconcileOrphans: skipping row instanceId="cscb_old" persona="old": no server label and persona not configured here — left unread, unkilled and unrecorded')
  })

  test('quotes, collapses line breaks and redacts token/URL-shaped data in both inputs', () => {
    const unsafe = `  id"\n${sentinelInMessage('row')}\r\nnext  `
    const safe = `id" ${REDACTED_SENTINEL_TAIL} next`
    const quoted = JSON.stringify(safe)
    const lines = [
      startSweepSkippedRowLine({ instanceId: unsafe, reason: 'foreign-server' }),
      startSweepSkippedRowLine({ instanceId: unsafe, reason: 'legacy-unconfigured-persona', personaKey: unsafe }),
    ]
    expect(lines).toEqual([
      `[slack] reconcileOrphans: skipping row instanceId=${quoted}: another server's row — left unread, unkilled and unrecorded`,
      `[slack] reconcileOrphans: skipping row instanceId=${quoted} persona=${quoted}: no server label and persona not configured here — left unread, unkilled and unrecorded`,
    ])
    expect(lines.every(line => !/[\r\n]/.test(line))).toBe(true)
    assertNoLeak(lines)
  })
})
