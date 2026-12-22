/**
 * Handoff outcome grammar and the two best-effort log destinations.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { HandoffBinding, HandoffDiscard } from '../src/handoff-binding.ts'
import {
  createHandoffOutcomeSink,
  HANDOFF_ACCEPTED_PREFIX,
  HANDOFF_FAILED_PREFIX,
  HANDOFF_NOT_APPLIED_PREFIX,
  HANDOFF_OUTCOME_LOG_FILE_NAME,
  HANDOFF_UNKNOWN_PREFIX,
  handoffAcceptedLine,
  handoffFailedLine,
  handoffNotAppliedLine,
  handoffUnknownLine,
  reportHandoffDiscards,
} from '../src/handoff-outcome.ts'
import { appendLogLine } from '../src/logging.ts'
import { MAX_LOGGED_MESSAGE_LENGTH } from '../src/persona-connection-errors.ts'
import {
  assertNoLeak, LEAK_SENTINEL, REDACTED_SENTINEL_TAIL, sentinelInMessage, writtenFile,
} from './test-helpers/credentials.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { forbiddenServerLoads, maskLiterals, stripComments } from './test-helpers/source-audit.ts'

const ACK_MS = Date.UTC(2026, 2, 4, 5, 6, 7, 891)

function binding(overrides: Partial<HandoffBinding> = {}): HandoffBinding {
  return {
    fromAgent: 'source-42', requestId: 'req-17', acknowledgedAt: new Date(ACK_MS).toISOString(),
    windowMs: 71_009, ...overrides,
  }
}

function logFailure(label: string): Error {
  return Object.assign(new Error(sentinelInMessage(label)), { data: LEAK_SENTINEL, headers: { auth: LEAK_SENTINEL } })
}

// Leak-check even an unexpected escape before an assertion can print the error.
function observed(call: () => void) {
  try { return call() } catch (error) { return { error } }
}

describe('handoff outcomes', () => {
  test('call results and discards keep their own identities and detail even after a sink throws (text pin)', async () => {
    const clock = createFakeClock({ start: ACK_MS })
    const first = binding()
    await clock.advance(first.windowMs - 1)
    const beforeEnd = clock.now()
    await clock.advance(1)
    const batch: HandoffDiscard[] = [
      { key: 'alpha', binding: first, reason: 'key-not-configured-at-start', at: beforeEnd },
      { key: 'beta', binding: binding({ requestId: 'req-18' }), reason: 'persona-state-torn-down', at: beforeEnd },
      { key: 'alpha', binding: first, reason: 'replaced', at: beforeEnd },
      { key: 'alpha', binding: first, reason: 'cleared', at: beforeEnd },
      { key: 'alpha', binding: first, reason: { action: 'fresh-after-amnesia' }, at: beforeEnd },
      {
        key: 'gamma', binding: binding({ requestId: 'req-19', fromAgent: 'source-63' }),
        reason: 'persona-state-torn-down', at: clock.now(),
      },
    ]
    await clock.advance(5_000)
    const lines: string[] = []
    const result = observed(() => reportHandoffDiscards(line => {
      lines.push(line)
      if (lines.length === 1) throw logFailure('first')
    }, batch))

    const error = 'ErrInternal message="unavailable"'
    const calls = [
      handoffAcceptedLine('alpha', first),
      handoffFailedLine('alpha', first, 'ErrResumeFromMismatch', 'adoption-refusal'),
      handoffFailedLine('alpha', first, 'ErrInvalidFlags', 'failed'),
      handoffUnknownLine('alpha', first, error),
      handoffUnknownLine('alpha', first),
    ]
    assertNoLeak({ result, lines, calls })
    expect(result).toBeUndefined()
    expect(HANDOFF_ACCEPTED_PREFIX).toBe('[slack] handoff accepted:')
    expect(HANDOFF_FAILED_PREFIX).toBe('[slack] handoff failed:')
    expect(HANDOFF_UNKNOWN_PREFIX).toBe('[slack] handoff unknown:')
    expect(HANDOFF_NOT_APPLIED_PREFIX).toBe('[slack] handoff not applied:')
    const identity = 'request_id="req-17" persona=alpha from_agent="source-42" — '
    const ordinary = 'continuing with the existing resume-error handling'
    expect(calls).toEqual([
      `${HANDOFF_ACCEPTED_PREFIX} ${identity}AD now records the Adopted Session for the Original AD; its get shows whether the Persona reported in`,
      `${HANDOFF_FAILED_PREFIX} ${identity}ErrResumeFromMismatch; continuing with one ordinary resume`,
      `${HANDOFF_FAILED_PREFIX} ${identity}ErrInvalidFlags; ${ordinary}`,
      `${HANDOFF_UNKNOWN_PREFIX} ${identity}${error}; ${ordinary}`,
      `${HANDOFF_UNKNOWN_PREFIX} ${identity}no answer came; ${ordinary}`,
    ])
    expect(lines).toEqual([
      `${HANDOFF_NOT_APPLIED_PREFIX} request_id="req-17" persona=alpha from_agent="source-42" — key not configured at start`,
      `${HANDOFF_NOT_APPLIED_PREFIX} request_id="req-18" persona=beta from_agent="source-42" — persona state torn down`,
      `${HANDOFF_NOT_APPLIED_PREFIX} ${identity}replaced by a later Handoff Restart`,
      `${HANDOFF_NOT_APPLIED_PREFIX} ${identity}cleared by an ordinary Named Restart`,
      `${HANDOFF_NOT_APPLIED_PREFIX} ${identity}Launch Attempt ended with fresh-after-amnesia`,
      `${HANDOFF_NOT_APPLIED_PREFIX} request_id="req-19" persona=gamma from_agent="source-63" — past its Binding Window of 71009 ms`,
    ])
  })

  test.each([
    'key-not-configured-at-start', 'persona-state-torn-down', 'replaced', 'cleared', 'unsupported-agent', { action: 'held' },
  ] as const)(
    '%s yields to the stored window at its strict end, later and before acknowledgement',
    async reason => {
      const clock = createFakeClock({ start: ACK_MS - 1 })
      const stored = binding({ windowMs: 43_217 })
      const render = () => handoffNotAppliedLine('delta', stored, reason, clock.now())
      const futureAck = render()
      await clock.advanceTo(ACK_MS + stored.windowMs)
      const atEnd = render()
      await clock.advance(99)
      const later = render()
      const expired = handoffNotAppliedLine('delta', stored, 'past-window', clock.now())

      assertNoLeak({ futureAck, atEnd, later, expired })
      expect(expired).toContain(`${stored.windowMs} ms`)
      expect([futureAck, atEnd, later]).toEqual([expired, expired, expired])
    },
  )

  test('hostile IDs stay in their own quoted, redacted and capped fields on one line', () => {
    const clock = createFakeClock({ start: ACK_MS })
    const hostile = (tag: string) =>
      `${tag}"\\\t\u0001\r\nrequest_id="decoy"\u2028${sentinelInMessage(tag)}\u2029${'界'.repeat(MAX_LOGGED_MESSAGE_LENGTH)}`
    const stored = binding({ requestId: hostile('request'), fromAgent: hostile('source') })
    const render = (key: string, b: HandoffBinding, detail: string) => [
      handoffNotAppliedLine(key, b, 'persona-state-torn-down', clock.now()),
      handoffAcceptedLine(key, b),
      handoffFailedLine(key, b, detail, 'adoption-refusal'),
      handoffUnknownLine(key, b, detail),
    ]
    const detail = `ErrInternal\r\n${sentinelInMessage('detail')}\u2028next\u2029${'界'.repeat(MAX_LOGGED_MESSAGE_LENGTH)}`
    const lines = render(hostile('key'), stored, detail)
    const ordinary = render('alpha', binding(), 'description')
    assertNoLeak({ lines, ordinary })
    const capped = (start: string) => start.padEnd(MAX_LOGGED_MESSAGE_LENGTH - 1, '界') + '…'
    const quoted = (tag: string) => JSON.stringify(capped(
      `${tag}"\\\t\u0001 request_id="decoy" ${REDACTED_SENTINEL_TAIL} `,
    ))
    expect(lines.join('')).not.toMatch(/[\r\n\u2028\u2029\u0001\t]/)
    expect(lines).toEqual(ordinary.map(line => line
      .replace('request_id="req-17"', `request_id=${quoted('request')}`)
      .replace('persona=alpha', `persona=${quoted('key')}`)
      .replace('from_agent="source-42"', `from_agent=${quoted('source')}`)
      .replace('description', capped(`ErrInternal ${REDACTED_SENTINEL_TAIL} next `))))
  })
})

describe('handoff outcome logging', () => {
  let dir: string
  let saved: Record<string, string | undefined>
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'handoff-outcome-'))
    saved = {
      SLACK_STATE_DIR: process.env.SLACK_STATE_DIR,
      CSCB_LOG_MAX_BYTES: process.env.CSCB_LOG_MAX_BYTES,
      CSCB_LOG_KEEP: process.env.CSCB_LOG_KEEP,
    }
    process.env.SLACK_STATE_DIR = join(dir, 'ambient')
  })
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })

  test.each<['written' | 'refused' | 'throws', 'logged' | 'throws']>([
    ['written', 'logged'],
    ['refused', 'logged'],
    ['throws', 'logged'],
    ['written', 'throws'],
    ['throws', 'throws'],
  ])('append %s, server %s — one attempt each, then the next call proceeds normally', async (append, server) => {
    const clock = createFakeClock({ start: ACK_MS })
    const calls: unknown[][] = []
    const first = handoffFailedLine('alpha', binding(), sentinelInMessage('failure'), 'failed')
    const second = handoffAcceptedLine('beta', binding({ requestId: 'req-18' }))
    const sink = createHandoffOutcomeSink({
      stateDir: dir, now: clock.now,
      append(path, line, at) {
        calls.push(['append', path, line, at])
        if (line === first && append === 'throws') throw logFailure('append')
        if (line === first && append === 'refused') return { written: false, error: logFailure('refused') }
        return { written: true }
      },
      log(...args) {
        calls.push(['server', ...args])
        if (args[0] === first && server === 'throws') throw logFailure('server')
      },
    })

    const firstResult = observed(() => sink(first))
    await clock.advance(17)
    // Equal text is still a separate event. The sink must not deduplicate it.
    const results = [firstResult, observed(() => sink(second)), observed(() => sink(second))]
    assertNoLeak({ calls, results, files: writtenFile(dir) })
    expect(results).toEqual([undefined, undefined, undefined])
    const path = join(dir, HANDOFF_OUTCOME_LOG_FILE_NAME)
    expect(calls).toEqual([
      ['append', path, first, ACK_MS], ['server', first],
      ['append', path, second, clock.now()], ['server', second],
      ['append', path, second, clock.now()], ['server', second],
    ])
    expect(readdirSync(dir)).toEqual([])
  })

  test('the server and another writer can each rotate clean_restart.log without losing earlier lines', async () => {
    const clock = createFakeClock({ start: ACK_MS })
    const server: string[] = []
    const sink = createHandoffOutcomeSink({ stateDir: dir, log: line => server.push(line), now: clock.now })
    const name = HANDOFF_OUTCOME_LOG_FILE_NAME
    expect(name).toBe('clean_restart.log')
    const path = join(dir, name)
    const entry = (line: string) => `[${new Date(clock.now()).toISOString()}] ${line}\n`
    const prior = entry('prior')
    const seeded = appendLogLine(path, 'prior', clock.now())
    // The first outcome fits beside the seed. The other writer then rotates
    // that pair and leaves enough bytes for the next outcome to rotate again.
    process.env.CSCB_LOG_MAX_BYTES = String(statSync(path).size + 1)
    process.env.CSCB_LOG_KEEP = '2'
    await clock.advance(1)
    const first = handoffNotAppliedLine('alpha', binding(), 'key-not-configured-at-start', clock.now())
    sink(first)
    const firstEntry = entry(first)
    await clock.advance(1)
    const other = appendLogLine(path, 'another writer', clock.now())
    const interleaved = entry('another writer')
    await clock.advance(1)
    const next = binding({ requestId: 'req-18', fromAgent: `source-42\r\n${sentinelInMessage('agent')}` })
    const second = handoffUnknownLine('beta', next, sentinelInMessage('lost'))
    assertNoLeak(second)
    sink(second)

    assertNoLeak({ seeded, other, first, second, server, files: writtenFile(dir) })
    expect([seeded, other]).toEqual([{ written: true }, { written: true }])
    expect(server).toEqual([first, second])
    expect(readdirSync(dir).sort()).toEqual([name, name + '.1', name + '.2'])
    expect(readFileSync(path + '.2', 'utf8')).toBe(prior + firstEntry)
    expect(readFileSync(path + '.1', 'utf8')).toBe(interleaved)
    expect(readFileSync(path, 'utf8')).toBe(entry(second))
  })

  test('fresh imports load no server or Slack/AD clients, schedule no timers and leave the scratch home empty', () => {
    const { loads, forbidden } = forbiddenServerLoads('handoff-outcome.ts')
    expect(loads.modules.has('handoff-binding.ts')).toBe(true)
    expect(loads.modules.has('ad-error-class.ts')).toBe(false)
    expect(forbidden).toEqual([])
    expect(loads.packages.filter(({ specifier }) => /^(?:agent-director|(?:node:)?timers)(?:\/|$)/.test(specifier))).toEqual([])
    for (const name of ['handoff-binding.ts', 'handoff-outcome.ts']) {
      const code = stripComments(readFileSync(join(import.meta.dir, '../src', name), 'utf8'))
      expect(maskLiterals(code)).not.toMatch(/\bset(?:Timeout|Interval|Immediate)\s*\(/)
    }
    const child = runInFakeHome({
      home: dir, cwd: dir, stateDir: dir, tools: [], timeoutMs: 2_500,
      env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
      modulePath: join(import.meta.dir, '../src/handoff-outcome.ts'),
      input: null, call: 'process.stdout.write(typeof mod.createHandoffOutcomeSink)',
    })
    expect(child.observedHomedir).toBe(dir)
    assertNoLeak({ child, files: writtenFile(dir) })
    expect(child.status).toBe(0)
    expect(child.payloadStdout).toBe('function')
    expect(child.stderr).toBe('')
    expect(readdirSync(dir)).toEqual([])
  })
})
