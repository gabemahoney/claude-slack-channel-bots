import { DEFAULT_QUEUED_ACK_REACTION } from '../src/config.ts'
/** notice decisions only; engine/intake/ack suites own their transitions. */
import { SERVER_POST_METADATA, noticePost, expectNoMetadata } from './test-helpers/server-post.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { CONFLICT_NOTICE_HUMAN_ONLY_LINE } from '../src/conflict-latch.ts'
import { DELIVERY_STUCK_AFTER_MS, DELIVERY_ROW_POLL_MS, ENTER_DELAY_MS, THREAD_REPLY_HOLD_MS, RETYPE_BACKOFF_MS, NOT_NOW_RETRY_MS } from '../src/delivery-constants.ts'
import { NOTICE_CORRECTION_TIMEOUT_MS, createOriginalConversationPoster, correctPostedNotice, type NoticeCorrectionOutcome } from '../src/notice-correction.ts'
import { type AcceptedInput, type QueueItem, type ReactionAcceptedInput, type ReplyReminderQueue, type SlackKey, type HoldField } from '../src/delivery-queue.ts'
import { createDeliveryPreparation, type DeliveryPreparation } from '../src/delivery-intake.ts'
import type { DeliveryReason, DeliveryStatus } from '../src/delivery-engine.ts'
import { buildDeliveryDiagnostic, buildDeliveryStuckNotice, buildMessageNotSavedNotice, buildMessageSavedAfterRetryNotice, buildStorageNoticeRecoveryLine, buildMessageNotTakenInNotice, buildMessagesWaitingNotice, buildQueueRecordUnreadableNotice, deliveryIdentity, deliveryStuckRemedy, MESSAGE_DELIVERED, MESSAGE_NOT_SAVED, MESSAGE_NOT_TAKEN_IN, MESSAGE_RECEIVED, MESSAGE_RETYPED, QUEUE_KEPT, QUEUE_UNWRITABLE, type DeliveryReportState, type DeliveryStuckReason } from '../src/delivery-notices.ts'
import { formatPersonaNotice, type PostedPersonaNotice } from '../src/persona-notifier.ts'
import { MESSAGE_PARTIAL_RECEIPT, PERSONA_DESTINATION_FAILED } from '../src/persona-diagnostics.ts'
import { OWN_POST_CANCELLED } from '../src/persona-destination.ts'
import { holdOwnPostReady, makeRecordingOwnPostObserver, type OwnPostStep } from './test-helpers/own-post.ts'
import { assertNoLeak, sentinelInMessage, writtenFile, LEAK_SENTINEL } from './test-helpers/credentials.ts'
import { existsSync } from 'node:fs'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { makeDeliveryNoticeHarness, makeStorageNoticeHarness, STORAGE_NOTICE_IDS, type DeliveryNoticeHarness, type StorageNoticeHarness } from './test-helpers/delivery-notices.ts'
import { injectedInput, queuePath, readQueue, heldSlackInput, HOLD_FIELDS, memoryHold, postHold, slackInput } from './test-helpers/delivery-queue.ts'
import { durableIo } from './test-helpers/durable-io.ts'
import { partialReceiptText, partialReceiptSuffix } from './test-helpers/partial-receipt.ts'
import { asWebClient, makeStubSlack, makeDeferredWebApiCall, openedDm } from './test-helpers/slack-stub.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { MAX_TIMER_DELAY_MS } from '../src/persona-retry-schedule.ts'
import { appendTranscript, pastedText, promptEntry, replyEntry } from './test-helpers/working-row-panes.ts'
import { THREAD_ROOTS } from './test-helpers/thread-memory.ts'
import * as abandonmentNotices from '../src/delivery-notices.ts'
import * as abandonmentDiagnostics from '../src/persona-diagnostics.ts'
import { buildTagParts } from '../src/tag-wrapper.ts'
import { makeQueuedAckHarness } from './test-helpers/queued-ack.ts'
import { handleInterject } from '../src/interject.ts'
import { createPersonaUpPredicate } from '../src/persona-start.ts'
import { buildAdInputOutcomeLine } from '../src/ad-input-notices.ts'
import * as deliveryInputNotices from '../src/ad-input-notices.ts'
import { classifyAdError, describeAdFailureForLog, submissionUnconfirmedFactsOf } from '../src/ad-error-class.ts'
import { handleDeliveryKeyError, reconnectTransientLine } from '../src/session-manager.ts'
import { errSubmissionUnconfirmed, errSpawnNotInteractive, errSpawnNotFound, errInvalidFlags, errSendKeysWhileRelayed, errRelayFallenBack, errPaneChanged, errDialogMaybeOpen, cannedBusyResult } from './test-helpers/agent-director-stub.ts'
import { makeRecoveryHarness } from './test-helpers/recovery-harness.ts'
import { CODEX_BOTS_VERSION, DEV_PLACEHOLDER_VERSION } from './test-helpers/agent-director-versions.ts'
const runs: DeliveryNoticeHarness[] = []
async function run(options: Parameters<typeof makeDeliveryNoticeHarness>[0] = {}) { const h = await makeDeliveryNoticeHarness({ messagesWaitingGracePeriod: 0, ...options }); runs.push(h); return h }
afterEach(async () => { for (const r of runs.splice(0)) { try {
  const path = join(r.root, 'queue')
  assertNoLeak({ logs: r.logs, posts: r.h.allPosts(), lines: r.rig.lines, queue: existsSync(path) ? writtenFile(path) : undefined })
} finally { await r.cleanup() } } })

test('service suspension resets Stall age even when eligibility returns before the old deadline', async () => {
  const r = await run()
  const item = await r.accept()
  await r.flush()
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS / 2)
  const persona = r.config.personas.find(p => p.key === r.alpha)!
  r.config.personas = r.config.personas.filter(p => p.key !== r.alpha)
  r.reporting.suspend(r.alpha)
  await r.h.clock.advance(1)
  r.config.personas.push(persona)
  r.reporting.check(r.alpha)
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
  await r.flush()
  expect(r.h.posts(r.alpha)).toEqual([])
  expect(r.queue.item(r.alpha, item.accepted.seq)?.accepted).toEqual(item.accepted)
  await r.h.clock.advance(1)
  await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(1)
  expect(r.h.posts(r.alpha)[0]!.text).toContain('*Delivery stuck*')
})

describe('b.sh3 bounded source and correction post outcomes', () => {
  test.each(['outcome_unknown', 'timeout'] as const)('unknown recovery line preserves the safe reason %s', reason => {
    const line = buildStorageNoticeRecoveryLine('Alpha', { chat_id: 'C0SOURCE1', ts: '1700000000.000001' }, 'correction', { outcome: 'unknown', reason })
    expect(line).toContain(`recovery=correction outcome=unknown reason=${reason}`)
    expect(line).toContain('chat_id="C0SOURCE1" ts="1700000000.000001"')
  })

  test.each(['network', 'HTTP', 'timeout after send', 'timeout then late rejection', 'timeout before send'] as const)('source post %s preserves uncertainty only after Slack was called', async kind => {
    const clock = createFakeClock(), stub = makeStubSlack({ leakMarker: LEAK_SENTINEL })
    const gate = holdOwnPostReady(), late = makeDeferredWebApiCall()
    const own = makeRecordingOwnPostObserver(kind === 'timeout before send' ? [{ ready: gate.ready }] : [])
    const poster = createOriginalConversationPoster({ clientFor: () => asWebClient(stub.web), ownPosts: own.observer })
    stub.script.post.push(kind === 'network' ? { kind: 'network' } : kind === 'HTTP' ? { kind: 'http', status: 503 } : late.outcome)
    const pending = poster('alpha', { channel: 'C0SOURCE1', parent: '1700000000.000001' }, 'original notice', {
      clock, signal: new AbortController().signal, isActive: () => true,
    })
    try {
      await clock.flush()
      if (kind.startsWith('timeout')) await clock.advance(NOTICE_CORRECTION_TIMEOUT_MS)
      const result = await pending
      expect(result).toEqual(kind === 'timeout before send' ? { outcome: 'failed', reason: 'timeout' }
        : { outcome: 'unknown', reason: kind.startsWith('timeout') ? 'timeout' : 'outcome_unknown' })
      if (kind.startsWith('timeout')) {
        expect(own.calls.filter(c => c.kind === 'end')).toEqual([])
        gate.resolve()
        if (kind === 'timeout after send') late.settle({ kind: 'ok', result: { ts: '1700000000.000002' } })
        if (kind === 'timeout then late rejection') late.settle({ kind: 'network' })
        await clock.flush()
      }
      expect(stub.calls.postMessage).toHaveLength(kind === 'timeout before send' ? 0 : 1)
      expect(own.calls.filter(c => c.kind === 'end').map(c => c.answer.kind)).toEqual([
        kind === 'timeout before send' ? 'failed' : kind === 'timeout after send' ? 'confirmed' : 'no-answer',
      ])
      await clock.advance(NOTICE_CORRECTION_TIMEOUT_MS * 2)
      expect(stub.calls.postMessage).toHaveLength(kind === 'timeout before send' ? 0 : 1)
      expect(clock.pending()).toEqual([])
      expect(stub.calls.update).toEqual([])
      assertNoLeak({ result, posts: stub.calls.postMessage })
    } finally {
      gate.resolve()
      if (!late.settled) late.settle()
      await clock.flush(); await pending
    }
  })

  test.each(['transport edit', 'HTTP edit', 'no original ts'] as const)('%s permits one same-place fallback whose unknown result is terminal', async kind => {
    const stub = makeStubSlack({ leakMarker: LEAK_SENTINEL }), clock = createFakeClock(), own = makeRecordingOwnPostObserver()
    stub.script.update.push(kind === 'transport edit' ? { kind: 'network' } : { kind: 'http', status: 500 })
    stub.script.post.push({ kind: 'timeout' })
    const outcomes: unknown[] = [], formatted: string[] = []
    const post: PostedPersonaNotice = { client: asWebClient(stub.web), channelId: 'D0ORIGINAL',
      ts: kind === 'no original ts' ? undefined : '1700000000.000001',
      format: text => { formatted.push(text); return `formatted: ${text}` },
      ownPost: { key: 'alpha', surface: 'notice', observer: own.observer },
    }
    await correctPostedNotice(post, 'distinct recovery text', { clock, signal: new AbortController().signal,
      isActive: () => true, logOutcome: (operation, outcome) => { outcomes.push({ operation, ...outcome }) },
    })
    expect(stub.calls.update).toHaveLength(kind === 'no original ts' ? 0 : 1)
    expect(stub.calls.postMessage).toEqual([noticePost('D0ORIGINAL', 'formatted: distinct recovery text')])
    expect(formatted).toEqual(['distinct recovery text'])
    expect(own.calls.filter(c => c.kind === 'end').map(c => c.answer)).toEqual([{ kind: 'no-answer' }])
    expect(outcomes).toEqual([
      expect.objectContaining({ operation: 'edit', outcome: 'failed' }),
      { operation: 'correction', outcome: 'unknown', reason: 'outcome_unknown' },
    ])
    await clock.advance(NOTICE_CORRECTION_TIMEOUT_MS * 2)
    expect(stub.calls.postMessage).toHaveLength(1)
    expect(clock.pending()).toEqual([])
    assertNoLeak({ outcomes, posts: stub.calls.postMessage })
  })
})

describe('delivery text refusal diagnostics retain work (b.2hb)', () => {
  const noInput = { outcome: 'not_started', keys_sent: false, submission_confirmed: false, enter_may_have_been_sent: false }
  const refusals = [
    ['not_started', () => errSubmissionUnconfirmed(noInput)],
    ['ErrSpawnNotInteractive', () => errSpawnNotInteractive('send-keys')],
    ['ErrSpawnNotFound', errSpawnNotFound],
    ['ErrInvalidFlags', () => errInvalidFlags('send-keys')],
  ] as const

  async function fixture(options: { version?: string; constants?: NonNullable<Parameters<typeof makeEngineHarness>[0]>['constants'] } = {}) {
    const recovery = makeRecoveryHarness({ personas: [{ name: 'alpha' }, { name: 'beta' }] })
    const recheck = recovery.recheckAnswers(options.version ?? CODEX_BOTS_VERSION)
    let report: DeliveryNoticeHarness | undefined
    const custody: unknown[] = []
    const beforeKeyError: string[][] = []
    const e = await makeEngineHarness({ keys: ['alpha', 'beta'], constants: options.constants,
      onEvent: event => report?.reporting.engineEvent(event),
      onKeyError: async (...args) => {
        beforeKeyError.push(report?.logs.filter(line => line.startsWith('[slack] delivery:')) ?? [])
        await handleDeliveryKeyError(...args)
      },
      onSubmissionUnconfirmed: (...args) => { custody.push(args) },
    })
    report = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock })
    const r = report
    return { e, r, recovery, recheck, custody, beforeKeyError,
      lines: () => r.logs.filter(line => line.startsWith('[slack] delivery:')),
      async cleanup() {
        try { assertNoLeak({ logs: r.logs, posts: r.h.allPosts(), custody, recovery: recovery.captured() }) }
        finally { try { await e.cleanup() } finally { try { await r.cleanup() } finally { recovery.cleanup() } } }
      },
    }
  }

  test.each(refusals)('%s text logs once and still saves refused and delivers on retry', async (label, error) => {
    const f = await fixture()
    try {
      const body = 'private delivery body excluded from refusal diagnostics'
      await f.e.accept(body)
      let failed = false
      f.e.p().keyHook = params => { if (params.no_enter && !failed) { failed = true; return error() }; return undefined }
      await f.e.tick()
      expect(f.e.records().filter(r => r.kind === 'refused')).toHaveLength(1)
      expect(f.e.queue.openCount('alpha')).toBe(1)
      expect(f.e.lifecycle.inputHeld('alpha')).toBe(false)
      expect(f.custody).toEqual([])
      expect(f.r.h.allPosts()).toEqual({ alpha: [], beta: [] })
      if (label === 'ErrInvalidFlags') {
        expect(f.recheck.resolves).toHaveLength(1)
        expect(f.beforeKeyError[0]).toHaveLength(1)
      }
      // Assert behavior before the missing-line assertion, so the baseline's
      // only failure is the absent diagnostic rather than an incomplete retry.
      await f.e.until(() => f.e.queue.openCount('alpha') === 0)
      expect(f.e.textCalls()).toHaveLength(2)
      expect(f.e.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
      expect(f.lines()).toHaveLength(1)
      if (label === 'not_started') expect(f.lines()).toEqual([buildAdInputOutcomeLine({ personaRef: 'alpha', site: 'delivery', facts: submissionUnconfirmedFactsOf(error(), 'text')! })])
      else {
        expect(f.lines()[0]).toContain(`outcome=refused step=text next=${label === 'ErrInvalidFlags' ? 'version-recheck' : 'read-before-retry'}`)
        expect(f.lines()[0]).toContain(`class=${label === 'ErrInvalidFlags' ? 'UNCLASSIFIED' : 'STATE'} name=${label}`)
      }
      expect(f.lines().join('\n')).not.toMatch(/private delivery|item=|part=|dead session/)
    } finally { await f.cleanup() }
  })

  test.each(refusals)('%s repeats at not-now deadlines without flooding lines or suppressing retries', async (label, error) => {
    const f = await fixture()
    try {
      await f.e.accept()
      f.e.p().keyHook = params => params.no_enter ? error() : undefined
      await f.e.tick()
      const schedule = label === 'not_started' ? [DELIVERY_ROW_POLL_MS, ...NOT_NOW_RETRY_MS] : NOT_NOW_RETRY_MS
      for (let n = 0; n < 3; n++) {
        const before = f.e.textCalls().length
        const due = f.e.textCalls().at(-1)!.at + schedule[n]!
        await f.e.advance(due - f.e.clock.now() - 1)
        expect(f.e.textCalls()).toHaveLength(before)
        await f.e.until(() => f.e.textCalls().length === before + 1)
      }
      expect(f.e.records().filter(r => r.kind === 'refused')).toHaveLength(4)
      f.e.p().keyHook = undefined
      await f.e.until(() => f.e.queue.openCount('alpha') === 0)
      expect(f.e.textCalls()).toHaveLength(5)
      expect(f.lines()).toHaveLength(1)
      expect(f.custody).toEqual([])
      expect(f.r.h.allPosts()).toEqual({ alpha: [], beta: [] })
    } finally { await f.cleanup() }
  })

  test.each([
    ['ErrPaneChanged', errPaneChanged],
    ['ErrDialogMaybeOpen', errDialogMaybeOpen],
  ] as const)('%s keeps its existing delivery text class line byte-identical', async (_label, makeError) => {
    const f = await fixture(), error = makeError()
    try {
      await f.e.accept()
      f.e.p().keyHook = params => params.no_enter ? error : undefined
      await f.e.tick()
      const expected = reconnectTransientLine('persona=alpha', describeAdFailureForLog(error), classifyAdError(error).errorClass)
      expect(f.recovery.errors.filter(line => line === expected)).toEqual([expected])
      expect(f.lines()).toEqual([])
      expect(f.e.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    } finally { await f.cleanup() }
  })

  test('b.x8y WhileRelayed uses the delivery builder instead of the old transient class line', async () => {
    const f = await fixture(), error = errSendKeysWhileRelayed()
    try {
      await f.e.accept()
      f.e.p().keyHook = params => params.no_enter ? error : undefined
      await f.e.tick()
      const old = reconnectTransientLine('persona=alpha', describeAdFailureForLog(error), classifyAdError(error).errorClass)
      expect(f.recovery.errors).not.toContain(old)
      const builder = Reflect.get(deliveryInputNotices, 'buildDeliveryPermissionHoldLine')
      expect(typeof builder).toBe('function')
      expect(f.recovery.errors).toEqual([builder('persona=alpha', 'relay-held')])
      expect(f.lines()).toEqual([])
      expect(f.e.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    } finally { await f.cleanup() }
  })

  test.each([
    ['relay-fallen-back', errRelayFallenBack],
    ['relay-held', errSendKeysWhileRelayed],
  ] as const)('b.x8y %s reports once for 30 virtual minutes, retains work and drains FIFO after release', async (hold, makeError) => {
    const f = await fixture()
    try {
      const first = await f.e.accept('private first queued body')
      const second = await f.e.accept('private second queued body')
      const error = Object.assign(makeError(), { errDescription: sentinelInMessage('private relay description /private/request'),
        errDetails: { request_token: 'private-request-token', tool_input: 'private tool input' } })
      f.e.p().keyHook = params => params.no_enter ? error : undefined
      await f.e.tick()
      await f.e.advance(DELIVERY_STUCK_AFTER_MS - 1)
      expect(f.r.h.allPosts()).toEqual({ alpha: [], beta: [] })
      await f.e.advance(1)
      const atThreshold = f.r.h.allPosts()
      await f.e.advance(30 * 60_000 - f.e.clock.now())

      expect(f.e.textCalls()).toHaveLength(33)
      expect(f.e.records().filter(r => r.kind === 'refused')).toHaveLength(33)
      expect(f.e.queue.openCount('alpha')).toBe(2)
      expect(f.e.queue.openCount('beta')).toBe(0)
      expect(f.e.records().filter(r => r.kind === 'delivered')).toEqual([])
      expect(f.e.keyCalls().filter(call => call.params.key === 'Enter')).toEqual([])
      expect(f.e.keyCalls('beta')).toEqual([])
      expect(f.e.restarts).toEqual([])
      expect(f.e.calls.every(call => ['get', 'send-keys'].includes(call.verb))).toBe(true)
      expect(f.recovery.stub.callCount()).toBe(0)
      expect(f.recovery.triggers).toEqual([])
      expect(f.recovery.latchEvents).toEqual([])
      expect(f.recovery.unclassifiedErrorOpen('alpha')).toBe(false)
      expect(f.custody).toEqual([])
      expect(f.e.lifecycle.inputHeld('alpha')).toBe(false)
      expect(atThreshold.alpha).toHaveLength(1)
      expect(f.r.h.allPosts()).toEqual(atThreshold)
      expect(f.r.h.posts('beta')).toEqual([])

      // Verify recovery/FIFO even on the unfixed baseline before asserting diagnosis.
      f.e.p().keyHook = undefined
      await f.e.until(() => f.e.queue.openCount('alpha') === 0)
      expect(f.e.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([first.accepted.seq, second.accepted.seq])
      expect(f.e.textCalls()).toHaveLength(35)
      expect(f.e.keyCalls().filter(call => call.params.key === 'Enter')).toHaveLength(2)
      expect(f.e.keyCalls('beta')).toEqual([])
      const callsAfterDrain = f.e.calls.length
      await f.e.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(f.e.calls).toHaveLength(callsAfterDrain)

      const observed = f.e.events.filter(event => event.type === 'waiting' || event.type === 'poll')
      expect(observed.some(event => String(event.reason) === hold)).toBe(true)
      const builder = Reflect.get(deliveryInputNotices, 'buildDeliveryPermissionHoldLine')
      expect(typeof builder).toBe('function')
      expect(f.recovery.errors).toEqual([builder('persona=alpha', hold)])
      expect(f.recovery.errors.join('\n')).not.toMatch(/reconnectMcp|UNCLASSIFIED|private-request-token|private tool input|private queued body|private\/request/)
      const notice = Reflect.apply(buildDeliveryStuckNotice, undefined, [f.r.ref(), 'alpha', 2,
        DELIVERY_STUCK_AFTER_MS, hold, 0, false, undefined,
        { ts: first.accepted.ts, stallMs: DELIVERY_STUCK_AFTER_MS, reason: { kind: 'wait', engine: hold } }])
      expect(atThreshold).toEqual({ alpha: [noticePost('C0ALPHA01', formatPersonaNotice(f.r.config.personas[0]!, notice))], beta: [] })
      const stuck = f.r.logs.filter(line => line.includes('delivery-stuck'))
      expect(stuck).toHaveLength(1)
      expect(stuck[0]).toContain(`reason=${hold}`)
      expect(stuck[0]).toContain(`age_ms=${DELIVERY_STUCK_AFTER_MS}`)
      assertNoLeak({ errors: f.recovery.errors, posts: atThreshold, logs: stuck })
    } finally { await f.cleanup() }
  })

  test('alternating refusals at repeated five-second deadlines claim each kind only once', async () => {
    const f = await fixture({ constants: { NOT_NOW_RETRY_MS: [NOT_NOW_RETRY_MS[0]] } })
    try {
      await f.e.accept()
      let attempt = 0
      f.e.p().keyHook = params => params.no_enter ? refusals[attempt++ % 2]![1]() : undefined
      await f.e.tick()
      for (let n = 1; n < 6; n++) await f.e.advance(NOT_NOW_RETRY_MS[0])
      expect(f.e.textCalls()).toHaveLength(6)
      expect(f.e.records().filter(r => r.kind === 'refused')).toHaveLength(6)
      expect(f.lines()).toHaveLength(2)
      await f.e.accept('sibling', 'beta')
      f.e.p('beta').keyHook = params => params.no_enter ? refusals[0][1]() : undefined
      await f.e.tick('beta')
      expect(f.lines()).toHaveLength(3)
      expect(f.lines().filter(line => line.includes('delivery: beta '))).toHaveLength(1)
      expect(f.r.h.allPosts()).toEqual({ alpha: [], beta: [] })
    } finally { await f.cleanup() }
  })

  test('successful text clears the refusal mark without claiming delivery, so a later refused retype logs again', async () => {
    const f = await fixture()
    try {
      await f.e.accept()
      f.e.p().autoReceipt = false
      let textCalls = 0
      f.e.p().keyHook = params => params.no_enter && ++textCalls !== 2 ? errSpawnNotFound() : undefined
      await f.e.tick()
      await f.e.until(() => f.e.textCalls().length === 2)
      expect(f.e.queue.openCount('alpha')).toBe(1)
      expect(f.e.records().filter(r => r.kind === 'delivered')).toEqual([])
      await f.e.until(() => f.e.textCalls().length === 3)
      expect(f.lines()).toHaveLength(2)
      f.e.p().keyHook = undefined; f.e.p().autoReceipt = true
      await f.e.until(() => f.e.queue.openCount('alpha') === 0)
      await f.e.accept('next item')
      f.e.p().keyHook = params => params.no_enter ? errSpawnNotFound() : undefined
      await f.e.tick()
      expect(f.lines()).toHaveLength(3)
    } finally { await f.cleanup() }
  })

  test.each(['legacy', 'covered'] as const)('an intervening released Memory Hold delivered through %s resets a later item refusal episode without changing delivery', async transport => {
    const f = await fixture()
    try {
      const held = await noticeHold(f.r)
      const later = await f.e.accept('later item')
      let refusals = 0
      f.e.p().keyHook = params => params.no_enter && params.text === 'later item' && refusals++ < 2 ? errSpawnNotFound() : undefined
      await f.e.tick()
      expect(f.e.records().filter(r => r.kind === 'refused' && r.seq === later.accepted.seq)).toHaveLength(1)
      expect(f.e.queue.item('alpha', held.accepted.seq)?.delivered).toBe(false)
      let coveredCalls = 0
      if (transport === 'covered') {
        f.e.p().row.busy_send = 'covered'
        const client = f.e.client(), rawSend = client.sendKeys.bind(client)
        client.sendKeys = async params => {
          if (!params.send_mode) return rawSend(params)
          coveredCalls++
          f.e.p().row.busy_send = 'not_covered'
          return cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'confirmed', wait: null })
        }
      }
      await f.e.queue.resolveHolds('alpha', [{ seq: held.accepted.seq, outcome: 'released', at: f.e.clock.now() }])
      await f.e.preparation.recover()
      await f.e.until(() => f.e.records().filter(r => r.kind === 'refused' && r.seq === later.accepted.seq).length === 2)
      const records = f.e.records()
      const refusedAt = records.flatMap((r, n) => r.kind === 'refused' && r.seq === later.accepted.seq ? [n] : [])
      const heldDeliveredAt = records.findIndex(r => r.kind === 'delivered' && r.seq === held.accepted.seq)
      expect(refusedAt).toHaveLength(2)
      expect(heldDeliveredAt).toBeGreaterThan(refusedAt[0]!)
      expect(heldDeliveredAt).toBeLessThan(refusedAt[1]!)
      expect(f.e.queue.item('alpha', held.accepted.seq)?.delivered).toBe(true)
      expect(f.e.queue.item('alpha', later.accepted.seq)?.delivered).toBe(false)
      f.e.p().keyHook = undefined
      await f.e.until(() => f.e.queue.openCount('alpha') === 0)
      expect(f.e.textCalls().filter(c => c.params.text === 'later item')).toHaveLength(3)
      expect(f.e.events.flatMap(e => e.type === 'item-delivered' ? [e.seq] : [])).toEqual([held.accepted.seq, later.accepted.seq])
      expect(f.e.records().filter(r => r.kind === 'refused' && r.seq === later.accepted.seq)).toHaveLength(2)
      expect(coveredCalls).toBe(transport === 'covered' ? 1 : 0)
      // The baseline reaches this assertion after both durable refusals and
      // both receipt-backed deliveries, but retains the old log-only mark.
      expect(f.lines().filter(line => line.includes('name=ErrSpawnNotFound'))).toHaveLength(2)
    } finally { await f.cleanup() }
  })

  test('InvalidFlags logs before the version re-check that decides to stop', async () => {
    const f = await fixture({ version: DEV_PLACEHOLDER_VERSION })
    try {
      await f.e.accept()
      f.e.p().keyHook = params => params.no_enter ? errInvalidFlags('send-keys') : undefined
      await f.e.tick()
      expect(f.beforeKeyError[0]).toEqual(f.lines())
      expect(f.lines()).toHaveLength(1)
      expect(f.recheck.resolves).toHaveLength(1)
      expect(f.recheck.stops).toHaveLength(1)
    } finally { await f.cleanup() }
  })

  test.each(refusals)('%s Enter stays outside this text-only diagnostic change', async (_label, error) => {
    const f = await fixture()
    try {
      await f.e.accept()
      f.e.p().keyHook = params => params.key === 'Enter' ? error() : undefined
      await f.e.tick(); await f.e.advance(ENTER_DELAY_MS)
      expect(f.e.keyCalls().filter(c => c.params.key === 'Enter')).toHaveLength(1)
      expect(f.e.records().filter(r => r.kind === 'refused')).toEqual([])
      expect(f.lines()).toEqual([])
      expect(f.recovery.errors.filter(line => line.startsWith('[slack] reconnectMcp:'))).toEqual([])
    } finally { await f.cleanup() }
  })
})

describe('b.6cg abandonment reporting', () => {
  async function abandon(r: DeliveryNoticeHarness, item: QueueItem) {
    expect(await r.queue.abandon(r.alpha, item.accepted.seq, r.h.clock.now())).toBe('abandoned')
    r.reporting.engineEvent({ type: 'item-abandoned', key: r.alpha, seq: item.accepted.seq, at: r.h.clock.now() })
    await r.flush()
  }

  test('a source-channel notice joins its new root; a racing reply is held then released and later replies deliver via thread', async () => {
    const r = await makeStorageNoticeHarness({ threads: true }), ids = STORAGE_NOTICE_IDS
    try {
      await r.receive()
      const post = r.hold('post')
      await abandon(r, r.queue.items(r.alpha)[0]!)
      for (let turn = 0; turn < 50 && r.h.totalPosts() === 0; turn++) { await r.flush(); await r.threads!.clock.flush() }
      expect(r.h.posts(r.alpha)).toEqual([{ channel: ids.source,
        text: abandonmentNotices.buildMessageAbandonedNotice(r.ref(), ids.sender), metadata: SERVER_POST_METADATA }])
      expect(r.h.posts(r.beta)).toEqual([])
      const reply = (ts: string) => ({ channel: ids.source, thread_ts: ids.correctionTs, ts, text: r.body })
      await r.receive(reply(ids.replyTs))
      expect(r.queue.items(r.alpha).map(item => [item.accepted.ts, item.hold?.kind, item.hold?.state])).toEqual([
        [ids.ts, undefined, undefined], [ids.replyTs, 'post', 'unresolved'],
      ])
      expect(r.threads!.memory.view(r.alpha, ids.source, ids.correctionTs)).toBe('not-joined')
      post.settle({ kind: 'ok', result: { ts: ids.correctionTs } })
      for (let turn = 0; turn < 50 && r.queue.items(r.alpha)[1]!.hold?.state !== 'released'; turn++) { await r.flush(); await r.threads!.clock.flush() }
      expect(r.queue.items(r.alpha)[1]!.hold?.state).toBe('released')
      expect(r.queue.items(r.alpha)[1]!.accepted.via).toBe('thread')
      expect(r.threads!.memory.view(r.alpha, ids.source, ids.correctionTs)).toBe('joined')
      await r.receive(reply(ids.laterReplyTs))
      expect(r.queue.items(r.alpha)).toHaveLength(3)
      expect(r.queue.items(r.alpha)[2]!.accepted.via).toBe('thread')
      expect(r.queue.items(r.alpha)[2]!.hold).toBeUndefined()
      expect(r.h.totalPosts()).toBe(1)
    } finally { await r.cleanup() }
  })

  test.each(['timeout', 'forget', 'close'] as const)('a pending source post ends its reporting wait on %s, but records a late Slack answer once', async ending => {
    const recording = makeRecordingOwnPostObserver()
    const r = await makeStorageNoticeHarness({ ownPosts: recording.observer }), ids = STORAGE_NOTICE_IDS
    try {
      const item = await r.accept({ channel: ids.source, thread_ts: ids.root }), post = r.hold('post')
      await abandon(r, item)
      expect(recording.calls).toEqual([expect.objectContaining({ kind: 'start', key: r.alpha, surface: 'notice',
        target: { channel: ids.source, parent: ids.root } })])
      expect(r.h.clock.pending().map(t => t.delayMs)).toEqual([NOTICE_CORRECTION_TIMEOUT_MS])
      if (ending === 'timeout') await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS)
      else if (ending === 'forget') r.reporting.forget(r.alpha)
      else r.rig.episodes.close()
      await r.flush()
      expect(r.h.clock.pending()).toEqual([])
      expect(recording.calls).toHaveLength(1)
      post.settle({ kind: 'ok', result: { ts: ids.correctionTs, message: { thread_ts: ids.root } } })
      await r.flush()
      expect(recording.calls).toHaveLength(2)
      expect(recording.calls[1]).toMatchObject({ kind: 'end', answer: { kind: 'confirmed', channel: ids.source, ts: ids.correctionTs, threadTs: ids.root } })
      expect(r.h.posts(r.alpha)).toHaveLength(1)
      expect(r.h.stub(r.alpha).calls.postMessage[0]!.thread_ts).toBe(ids.root)
      expect(r.h.posts(r.alpha)[0]!.metadata).toEqual(SERVER_POST_METADATA)
      expect(r.h.posts(r.beta)).toEqual([])
      expect(r.logs.filter(line => line.startsWith('[slack] message-abandoned:'))).toHaveLength(1)
      expect(r.h.clock.pending()).toEqual([])
    } finally { await r.cleanup() }
  })

  test.each(['timeout', 'forget', 'close'] as const)('a source post waiting for its intent is cancelled by %s before any Slack call', async ending => {
    const intent = holdOwnPostReady(), recording = makeRecordingOwnPostObserver([{ ready: intent.ready }])
    const r = await run({ ownPosts: recording.observer })
    try {
      await abandon(r, await r.accept())
      expect(recording.calls).toHaveLength(1)
      expect(r.h.totalPosts()).toBe(0)
      if (ending === 'timeout') await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS)
      else if (ending === 'forget') r.reporting.forget(r.alpha)
      else r.rig.episodes.close()
      await r.flush()
      expect(r.h.clock.pending()).toEqual([])
      intent.resolve(); await r.flush()
      expect(r.h.totalPosts()).toBe(0)
      expect(recording.calls).toHaveLength(2)
      expect(recording.calls[1]).toMatchObject({ kind: 'end', answer: { kind: 'failed', code: OWN_POST_CANCELLED } })
    } finally { intent.resolve() }
  })

  test('message-abandoned has one metadata-only literal line and a kept/not-delivered notice', async () => {
    const r = await run(), item = await r.accept({ text: 'PRIVATE abandoned text', thread_ts: '1699999999.000001' })
    const line = abandonmentDiagnostics.buildMessageAbandonedLine(r.ref(), item.accepted, 2000)
    expect(line).toBe('[slack] message-abandoned: persona="alpha" (key=alpha) source=slack chat_id="C0TEST001" ts="1700000000.000001" sender_id="U0TEST001" at=2000')
    expect(abandonmentDiagnostics.DELIVERY_DIAGNOSTIC_CLASSES).toContain('message-abandoned')
    const notice = abandonmentNotices.buildMessageAbandonedNotice(r.ref(), 'U0TEST001')
    expect(notice).toBe(':warning: *Message not delivered* — the message from U0TEST001 for "alpha" (key=alpha) was not delivered. An operator stopped its delivery; its text is kept.')
    expect(JSON.stringify({ line, notice })).not.toContain(item.accepted.text)
    expect(notice).not.toMatch(/abandon[-_ ]?message/i)
    assertNoLeak({ line, notice })
  })

  test.each([
    ['slack', undefined], ['slack', '1699999999.000001'], ['interject', undefined], ['cron', undefined],
  ] as const)('%s with thread %s posts once to the right destination using only its persona client', async (source, thread_ts) => {
    const r = await run({ recordQueued: true })
    const item = await r.accept({ source, sender: source === 'slack' ? undefined : 'job-scheduler', text: 'PRIVATE abandoned text',
      channel: source === 'slack' ? 'C0BETA001' : undefined, thread_ts,
      key: source === 'slack' ? { chat_id: 'C0BETA001', ts: '1700000000.000001' } : undefined })
    expect(await r.queue.abandon(r.alpha, item.accepted.seq, r.h.clock.now())).toBe('abandoned')
    const event = { type: 'item-abandoned' as const, key: r.alpha, seq: item.accepted.seq, at: r.h.clock.now() }
    r.reporting.engineEvent(event); r.reporting.engineEvent(event)
    await r.flush()
    const posts = r.h.stub(r.alpha).calls.postMessage
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ channel: source === 'slack' ? 'C0BETA001' : 'C0ALPHA01' })
    expect(posts[0]!.thread_ts).toBe(thread_ts)
    expect(r.h.posts(r.alpha)[0]!.text).toContain('was not delivered')
    expect(r.h.posts(r.alpha)[0]!.text).toContain('text is kept')
    expect(r.h.posts(r.beta)).toEqual([])
    expect(r.logs.filter(l => l.startsWith('[slack] message-abandoned:'))).toHaveLength(1)
    expect(JSON.stringify({ logs: r.logs, posts })).not.toContain('PRIVATE abandoned text')
    expect(r.delivered).toEqual([])
    r.reporting.received(r.alpha, r.queue.item(r.alpha, item.accepted.seq)!, 'recovered')
    r.reporting.reconcileQueued(r.alpha)
    expect(r.queued).toEqual([])
  })

  test('ends stuck/waiting episodes and starts a fresh episode for the next head', async () => {
    const r = await run({ holds: true }), a = await r.accept(), b = await r.accept({ ts: '1700000000.000002', key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } })
    await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS + 1)
    r.waiting(a, 'backoff', { retypeCount: 2 }); r.waiting(a, 'state', { row: 'ended' })
    expect(r.rig.episodes.isOpen(r.alpha, 'delivery-stuck')).toBe(true)
    expect(r.rig.episodes.isOpen(r.alpha, 'messages-waiting')).toBe(true)
    expect(await r.queue.abandon(r.alpha, a.accepted.seq, r.h.clock.now())).toBe('abandoned')
    r.reporting.engineEvent({ type: 'item-abandoned', key: r.alpha, seq: a.accepted.seq, at: r.h.clock.now() })
    expect(r.rig.episodes.isOpen(r.alpha, 'delivery-stuck')).toBe(false)
    expect(r.rig.episodes.isOpen(r.alpha, 'messages-waiting')).toBe(false)
    r.waiting(b, 'backoff', { retypeCount: 1 })
    await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(r.logs.filter(l => l.startsWith('[slack] delivery-stuck:'))).toHaveLength(1)
    await r.h.clock.advance(1); await r.flush()
    expect(r.logs.filter(l => l.startsWith('[slack] delivery-stuck:')).map(l => l.match(/ts="([^"]+)"/)?.[1])).toEqual([a.accepted.ts, b.accepted.ts])
  })

  test('live interject shape: receipted part 1, permanently unmatchable fixed part 2/3, then abandonment by logged ts unblocks B', async () => {
    let r: DeliveryNoticeHarness | undefined
    const e = await makeEngineHarness({ onEvent: event => r?.reporting.engineEvent(event) })
    r = await run({ queue: e.queue, clock: e.clock })
    try {
      const receivedAt = 1795214457546
      await e.clock.advanceTo(receivedAt)
      const text = 'a'.repeat(500) + '\u200e' + 'b'.repeat(500)
      const response = await handleInterject(new Request('http://127.0.0.1/interject', { method: 'POST',
        body: JSON.stringify({ persona: 'alpha', sender: 'job-scheduler', message: text }) }), '127.0.0.1', {
        getPersonaConfig: () => r!.config, accept: e.queue.accept, now: e.clock.now, log: line => r!.logs.push(line),
      })
      expect(response.status).toBe(200)
      const a = e.queue.items(r.alpha)[0]!
      expect(a.accepted.ts).toBe('1795214457.546000')
      const parts = buildTagParts({ user: 'job-scheduler', ts: a.accepted.ts, text }, 600)
      expect(parts).toHaveLength(3)
      expect(parts[1]).toContain('&#8206;')
      // A journal made before b.88t: the old formatter left this character
      // raw. The synthetic native transcript drops it, so exact receipt fails.
      parts[1] = parts[1]!.replace('&#8206;', '\u200e')
      await e.queue.append(r.alpha, { v: 1, kind: 'fixed', seq: a.accepted.seq, parts })
      const b = await e.accept('later queued item')
      e.p().autoReceipt = false
      e.p().keyHook = params => {
        if (params.key === 'Enter' && e.p().box) appendTranscript(e.p().path, [promptEntry(e.p().box.replace(/\u200e/g, '')), replyEntry()])
        return undefined
      }
      await e.tick()
      await e.until(() => e.textCalls().filter(c => c.params.text === parts[1]).length >= 2)
      await e.advance(DELIVERY_STUCK_AFTER_MS + 1)
      await e.until(() => e.engine.snapshot(r!.alpha)?.e.phase === 'receipt')
      const receipts = e.queue.item(r.alpha, a.accepted.seq)!.records.filter(x => x.kind === 'delivered')
      expect(receipts.map(x => x.part)).toEqual([1])
      expect(e.textCalls().some(c => c.params.text === parts[2] || c.params.text === 'later queued item')).toBe(false)
      expect(r.logs.filter(l => l.startsWith('[slack] delivery-stuck:'))).toEqual([])
      for (const kind of ['message-not-taken-in', 'message-retyped']) {
        const lines = r.logs.filter(l => l.startsWith(`[slack] ${kind}:`))
        expect(lines.length).toBeGreaterThan(0)
        expect(lines.every(l => l.includes(`ts="${a.accepted.ts}"`))).toBe(true)
      }
      const loggedTs = r.logs.find(l => l.startsWith('[slack] message-not-taken-in:'))!.match(/ts="([^"]+)"/)![1]!
      const selected = e.queue.items(r.alpha).find(i => i.accepted.ts === loggedTs)!
      const before = e.textCalls().length
      const { handleAbandonMessage, ABANDON_MESSAGE_ROUTE } = await import('../src/abandon-message.ts')
      const isUp = createPersonaUpPredicate({ status: () => ({ state: 'up', identity: { botUserId: 'U0BOT001', botId: 'B0BOT001' } }) }, {
        isApplied: key => e.p(key).applied, isUp: key => e.p(key).up,
      })
      const abandoned = await handleAbandonMessage(new Request(`http://127.0.0.1${ABANDON_MESSAGE_ROUTE}`, { method: 'POST',
        body: JSON.stringify({ persona: 'alpha', ts: loggedTs }) }), '127.0.0.1', {
        getPersonaConfig: () => r!.config, isUp, queue: e.queue,
        abandonHead: (key: string, seq: number) => e.engine.abandonHead(key, seq), log: (line: string) => r!.logs.push(line),
      })
      expect(abandoned.status).toBe(200)
      expect(await abandoned.json()).toEqual({ ok: true, persona: 'alpha', seq: selected.accepted.seq })
      await e.until(() => e.queue.item(r!.alpha, b.accepted.seq)!.delivered)
      await e.advance(RETYPE_BACKOFF_MS.at(-1)!); await r.flush()
      expect(e.textCalls().slice(before).map(c => c.params.text)).toEqual(['later queued item'])
      expect(e.queue.item(r.alpha, a.accepted.seq)!.fixed!.parts).toEqual(parts)
      expect(e.queue.item(r.alpha, a.accepted.seq)!.records.filter(x => x.kind === 'delivered').map(x => x.part)).toEqual([1])
      expect(r.logs.filter(l => l.startsWith('[slack] message-abandoned:'))).toHaveLength(1)
      const notices = r.h.posts(r.alpha).filter(p => p.text?.includes('*Message not delivered*'))
      expect(notices).toHaveLength(1)
      expect(notices[0]!.channel).toBe('C0ALPHA01')
      expect(r.h.posts(r.beta)).toEqual([])
      assertNoLeak({ logs: r.logs, posts: r.h.allPosts(), errors: e.errors })
    } finally { await e.cleanup() }
  })

  test('queued reaction stays, with no delivered reaction, reminder or re-add through intake/recovery/reconcile', async () => {
    const h = await makeQueuedAckHarness()
    try {
      await h.receive()
      const item = h.item()
      expect(h.visible()).toEqual([DEFAULT_QUEUED_ACK_REACTION])
      const before = [...h.stub().callLog]
      expect(await h.e.engine.abandonHead('alpha', item.accepted.seq)).toBe('abandoned')
      await h.e.clock.flush()
      expect(h.visible()).toEqual([DEFAULT_QUEUED_ACK_REACTION])
      expect((h.e.realQueue as ReplyReminderQueue).replyReminderItems('alpha')).toEqual([])
      await h.receive(); await h.recover()
      h.reporting.reconcileQueued('alpha')
      await h.restartServer(); await h.e.clock.flush()
      const extra = h.stub().callLog.slice(before.length).filter(c => c.method.startsWith('reactions.'))
      expect(extra).toEqual([])
      expect(h.visible()).toEqual([DEFAULT_QUEUED_ACK_REACTION])
      expect(h.e.queue.items('alpha')).toHaveLength(1)
      expect(h.e.queue.openCount('alpha')).toBe(0)
      expect(h.e.keyCalls()).toEqual([])
      expect((h.e.realQueue as ReplyReminderQueue).replyReminderItems('alpha')).toEqual([])
      expect(h.stub('beta').callLog).toEqual([])
    } finally { await h.cleanup() }
  })
})

async function noticeHold(r: DeliveryNoticeHarness, ts: string = THREAD_ROOTS.secondary, field: (at: number) => HoldField = memoryHold) {
  const input = heldSlackInput(field(r.h.clock.now()), { ts, key: { chat_id: 'C0TEST001', ts }, text: 'private held reply' })
  const result = await r.queue.acceptDecided(r.alpha, input.key, () => ({ store: input }), { channel: input.channel!, root: input.hold!.thread_ts })
  if (result.status !== 'accepted') throw new Error('hold fixture acceptance failed')
  r.reporting.holdStored(r.alpha)
  return result.item!
}

test.each(['memory', 'post'] as const)('%s holds keep reaction suppression; only Post Holds can form an SR-16 Head', async kind => {
  const field = HOLD_FIELDS[kind]
  const r = await run({ holds: true }), held = await noticeHold(r, THREAD_ROOTS.secondary, field), withdrawn = await noticeHold(r, THREAD_ROOTS.third, field)
  await r.queue.resolveHolds(r.alpha, [{ seq: withdrawn.accepted.seq, outcome: 'withdrawn', at: r.h.clock.now() }])
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS * 2)
  for (const item of r.queue.items(r.alpha)) {
    r.reporting.received(r.alpha, item)
    r.waiting(item, 'not-now')
    r.waiting(item, 'state', { row: 'ended' })
  }
  r.reporting.reconcileQueued(r.alpha)
  await r.flush()
  expect(r.queued).toEqual([])
  const beforeRelease = r.h.posts(r.alpha).length
  expect(beforeRelease).toBe(kind === 'post' ? 1 : 0)
  if (kind === 'post') expect(r.h.posts(r.alpha)[0]!.text).toContain(held.accepted.ts)
  else expect(r.logs).toEqual([])
  expect(r.delivered).toEqual([])

  await r.queue.resolveHolds(r.alpha, [{ seq: held.accepted.seq, outcome: 'released', at: r.h.clock.now() }])
  const released = r.queue.item(r.alpha, held.accepted.seq)!
  r.reporting.received(r.alpha, released)
  r.reporting.reconcileQueued(r.alpha)
  expect(r.queued.map(q => [q.key, q.item.accepted.seq])).toEqual([[r.alpha, held.accepted.seq], [r.alpha, held.accepted.seq]])
  r.waiting(released, 'state', { row: 'ended' }); await r.flush()
  expect(r.h.posts(r.alpha).slice(beforeRelease).map(p => p.text)).toEqual([formatPersonaNotice(r.config.personas[0]!, buildMessagesWaitingNotice(r.ref(), 1, 0, 'down'))])
  expect(r.h.posts(r.beta)).toEqual([])
  expect(JSON.stringify({ logs: r.logs, posts: r.h.allPosts() })).not.toContain('private held reply')
  assertNoLeak(r.queued)
})

test.each(['memory', 'post'] as const)('%s hold release preserves custody and uses the SR-16 Head Stall clock', async kind => {
  let r: DeliveryNoticeHarness | undefined
  const e = await makeEngineHarness({ onEvent: event => r?.reporting.engineEvent(event) })
  r = await run({ queue: e.queue, clock: e.clock, holds: true })
  try {
    const held = await noticeHold(r, THREAD_ROOTS.secondary, HOLD_FIELDS[kind]), withdrawn = await noticeHold(r, THREAD_ROOTS.third, HOLD_FIELDS[kind])
    await e.queue.resolveHolds(r.alpha, [{ seq: withdrawn.accepted.seq, outcome: 'withdrawn', at: e.clock.now() }])
    e.p().row.relay_mode = 'off'
    await e.tick()
    await e.advance(DELIVERY_STUCK_AFTER_MS * 2); await r.flush()
    expect(r.h.totalPosts()).toBe(kind === 'post' ? 1 : 0)
    const releasedAt = e.clock.now()
    await e.queue.resolveHolds(r.alpha, [{ seq: held.accepted.seq, outcome: 'released', at: releasedAt }])
    await e.preparation.recover()
    await e.tick()
    await e.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
    expect(r.h.totalPosts()).toBe(kind === 'post' ? 1 : 0)
    await e.advance(1); await e.tick(); await r.flush()
    expect(e.engine.status(r.alpha)).toMatchObject({ count: 1, ageMs: DELIVERY_STUCK_AFTER_MS })
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.alpha)[0]!.text).toContain(held.accepted.ts)
    if (kind === 'memory') expect(r.h.posts(r.alpha)[0]!.text).toBe(expectedStuck(r, held, 'relay-off', 'relay-off'))
    expect(e.keyCalls()).toEqual([])
    expect(e.errors).toEqual([])
    expect(r.h.posts(r.beta)).toEqual([])
    expect(JSON.stringify({ logs: r.logs, posts: r.h.allPosts() })).not.toContain('private held reply')
    assertNoLeak([e.events, e.calls, e.errors])
  } finally { await e.cleanup() }
})

test('an unresolved Post Hold is the stalled Head while later items keep their queued reactions', async () => {
  const r = await run({ holds: true }), held = await noticeHold(r, THREAD_ROOTS.secondary, postHold)
  const behind = [await r.accept({ key: { chat_id: 'C0TEST001', ts: 'behind-one' } }), await r.accept({ key: { chat_id: 'C0TEST001', ts: 'behind-two' } })]
  const seqs = behind.map(i => i.accepted.seq)
  for (const item of [held, ...behind]) r.reporting.received(r.alpha, item)
  r.reporting.reconcileQueued(r.alpha)
  expect(r.queued.map(q => q.item.accepted.seq)).toEqual([...seqs, ...seqs])
  r.waiting(held, 'not-now')
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
  expect(r.h.totalPosts()).toBe(0)
  await r.h.clock.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(1)
  expect(r.h.posts(r.alpha)[0]!.text).toContain(held.accepted.ts)
  r.waiting(behind[0]!, 'not-now')
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS); await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(1)
  expect(r.h.posts(r.beta)).toEqual([])
  expect(JSON.stringify({ logs: r.logs, posts: r.h.allPosts() })).not.toContain('private held reply')
})

test.each((['memory', 'post'] as const).flatMap(kind => (['released head', 'later in-flight item'] as const).map(reported => [kind, reported] as const)))(
  'with %s holds, completing another item keeps the reported %s\'s episode and never moves to an unresolved or withdrawn hold', async (kind, reported) => {
  const r = await run({ holds: true }), field = HOLD_FIELDS[kind]
  const unresolved = await noticeHold(r, THREAD_ROOTS.secondary, field), withdrawn = await noticeHold(r, THREAD_ROOTS.third, field)
  const released = await noticeHold(r, THREAD_ROOTS.primary, field)
  const later = await r.accept({ key: { chat_id: 'C0TEST001', ts: 'later' } })
  // The engine may report an in-flight item behind the earlier released one, which heads the open items.
  const inFlight = reported === 'later in-flight item' ? await r.accept({ key: { chat_id: 'C0TEST001', ts: 'in-flight' } }) : undefined
  await r.queue.resolveHolds(r.alpha, [
    { seq: withdrawn.accepted.seq, outcome: 'withdrawn', at: r.h.clock.now() },
    { seq: released.accepted.seq, outcome: 'released', at: r.h.clock.now() },
  ])
  const head = inFlight ?? r.queue.item(r.alpha, released.accepted.seq)!
  r.waiting(head, 'state', { row: 'ended' }); await r.flush()
  expect(r.rig.episodes.isOpen(r.alpha, 'messages-waiting')).toBe(true)
  // Another item completes: one in flight when the older head was released, or one not reported.
  await r.complete(later)
  expect(r.rig.episodes.isOpen(r.alpha, 'messages-waiting')).toBe(true)
  r.waiting(head, 'state', { row: 'ended' }); await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(1)
  // The reported item's own completion ends its episode.
  await r.complete(r.queue.item(r.alpha, head.accepted.seq)!)
  expect(r.rig.episodes.isOpen(r.alpha, 'messages-waiting')).toBe(false)
  expect(r.delivered.map(d => d.item.accepted.seq)).toEqual([later.accepted.seq, head.accepted.seq])
  expect(r.queue.item(r.alpha, unresolved.accepted.seq)?.fixed).toBeUndefined()
  expect(r.queue.item(r.alpha, withdrawn.accepted.seq)?.fixed).toBeUndefined()
  expect(r.queued.map(q => [q.item.accepted.seq, q.finalReceipt])).toEqual([[later.accepted.seq, true], [head.accepted.seq, true]])
})

// SR-16 tracks the queue Head separately from the engine's in-flight receipt target.
test('a released earlier Memory Hold becomes the notice Head while status and receipts stay on the in-flight item', async () => {
  let r: DeliveryNoticeHarness | undefined, laterSeq = 0
  const e = await makeEngineHarness({ onEvent: event => {
    r?.reporting.engineEvent(event)
    // The released item then waits, relay off, so its own facts can be read.
    if (event.type === 'item-delivered' && event.seq === laterSeq) e.p().row.relay_mode = 'off'
  } })
  r = await run({ queue: e.queue, clock: e.clock, holds: true })
  try {
    const p = e.p(), text = partialReceiptText, second = 'the in-flight item\'s second part'
    const held = await noticeHold(r)
    const later = await e.accept(text, r.alpha, [text, second]); laterSeq = later.accepted.seq
    // Every Enter lands only the text's tail: a partial receipt, then retypes.
    p.autoReceipt = false
    p.keyHook = params => { if (params.key === 'Enter') appendTranscript(p.path, [promptEntry(partialReceiptSuffix)]); return undefined }
    await e.tick(); await e.until(() => e.events.some(event => event.type === 'retyped'))
    await e.advance(DELIVERY_STUCK_AFTER_MS - 60_000 - e.clock.now())
    const releasedAt = e.clock.now(), released = e.events.length
    await e.queue.resolveHolds(r.alpha, [{ seq: held.accepted.seq, outcome: 'released', at: releasedAt }])
    await e.preparation.recover(); e.engine.wake(r.alpha); await e.tick()
    // Status reads make no AD call, record, timer, post or line.
    const effects = () => ({ calls: e.calls.length, records: e.records().length, timers: e.clock.pendingCount(), posts: r!.h.totalPosts(), logs: r!.logs.length })
    const quiet = effects(), status = e.engine.status(r.alpha)!
    expect(e.engine.status(r.alpha)).toEqual(status)
    expect(effects()).toEqual(quiet)
    const inFlight = e.queue.item(r.alpha, laterSeq)!
    expect(status).toMatchObject({ seq: laterSeq, count: 2, ageMs: e.clock.now() - inFlight.accepted.received_at, retypeCount: inFlight.retypeCount,
      partialReceipt: { part: 1, expectedBytes: Buffer.byteLength(text), receivedBytes: Buffer.byteLength(partialReceiptSuffix) } })
    expect(status.retypeCount).toBeGreaterThan(0)
    // Past the threshold of the in-flight item's age, not the released item's.
    await e.advance(60_000 + DELIVERY_ROW_POLL_MS); await r.flush()
    const waits = e.events.slice(released).filter(event => event.type === 'waiting')
    expect(waits.length).toBeGreaterThan(0)
    // Reporting follows the queue Head; the public dispatch status above
    // retains the in-flight target and its partial receipt independently.
    expect(waits.map(event => [event.seq, event.status?.seq, event.status?.count, event.status?.partialReceipt?.part])).toEqual(waits.map(() => [held.accepted.seq, held.accepted.seq, 2, undefined]))
    expect(r.h.posts(r.alpha).map(post => post.text)).toEqual([
      formatPersonaNotice(r.config.personas[0]!, buildMessageNotTakenInNotice(r.ref(), 'interject', true))])
    // A notice about the later in-flight target cannot hide this new Head.
    await e.advance(releasedAt + DELIVERY_STUCK_AFTER_MS - 1 - e.clock.now()); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    await e.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    expect(r.h.posts(r.alpha)[1]!.text).toContain(held.accepted.ts)
    expect(r.h.posts(r.alpha)[1]!.text).not.toContain('cut off')
    const stuckLines = () => r!.logs.filter(line => line.includes('delivery-stuck'))
    expect(stuckLines()).toHaveLength(1)
    expect(stuckLines()[0]).toContain(deliveryIdentity(held.accepted))
    expect(r.rig.episodes.isOpen(r.alpha, 'delivery-stuck')).toBe(true)

    // A full receipt completes part 1; part 2 keeps the same item reported until its own receipt.
    p.keyHook = undefined
    appendTranscript(p.path, [promptEntry(pastedText(text))])
    await e.until(() => e.textCalls().some(call => call.params.text === second))
    expect(e.engine.status(r.alpha)).toMatchObject({ seq: laterSeq, count: 2 })
    expect(e.engine.status(r.alpha)?.partialReceipt).toBeUndefined()
    p.autoReceipt = true
    appendTranscript(p.path, [promptEntry(second)])
    await e.until(() => e.queue.item(r!.alpha, laterSeq)!.delivered)
    await e.advance(DELIVERY_ROW_POLL_MS); await r.flush()
    expect(r.delivered.map(({ item }) => item.accepted.seq)).toEqual([laterSeq])
    expect(r.rig.episodes.isOpen(r.alpha, 'delivery-stuck')).toBe(false)
    // Now the released item: its release age, no retypes and no other item's receipt evidence.
    const next = e.engine.status(r.alpha)!
    expect(next).toMatchObject({ seq: held.accepted.seq, count: 1, ageMs: e.clock.now() - releasedAt, retypeCount: 0 })
    expect(next.partialReceipt).toBeUndefined()
    const after = e.events.slice(e.events.findIndex(event => event.type === 'item-delivered')).flatMap(event => event.type === 'waiting' ? [event] : [])
    expect(after.length).toBeGreaterThan(0)
    expect(after.map(event => [event.seq, event.reason, event.status?.seq, event.status?.count, event.status?.partialReceipt, event.ageMs === event.status?.ageMs]))
      .toEqual(after.map(() => [held.accepted.seq, 'relay-off', held.accepted.seq, 1, undefined, true]))
    expect(after.every(event => event.ageMs >= DELIVERY_STUCK_AFTER_MS)).toBe(true)
    // Durable receipt Progress anywhere restarts this still-open Head's Stall.
    const progressAt = Math.max(...e.queue.item(r.alpha, laterSeq)!.records.flatMap(record => record.kind === 'delivered' ? [record.at] : []))
    await e.advance(progressAt + DELIVERY_STUCK_AFTER_MS - 1 - e.clock.now()); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    await e.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(3)
    expect(r.h.posts(r.alpha)[2]!.text).toContain(held.accepted.ts)
    expect(r.h.posts(r.alpha)[2]!.text).toContain(deliveryStuckRemedy('relay-off', r.alpha, 1))
    expect(stuckLines()).toHaveLength(2)
    expect(stuckLines()[1]).toContain(deliveryIdentity(e.queue.item(r.alpha, held.accepted.seq)!.accepted))
    expect(r.h.posts(r.beta)).toEqual([])
    expect(e.errors).toEqual([])
    assertNoLeak([e.events, e.calls, e.errors])
    expect(JSON.stringify({ logs: r.logs, posts: r.h.allPosts() })).not.toContain('private held reply')
  } finally { await e.cleanup() }
})

test('launch timing diagnostics preserve structured engine evidence without posting a notice or requiring queued work', async () => {
  // the real-agent timing assertion consumes these JSON facts.
  const r = await run()
  const events = [
    { type: 'launch-observed' as const, key: r.alpha, sessionId: 'session\\one', at: 137 },
    { type: 'launch-first-waiting' as const, key: r.alpha, sessionId: 'session\\one', at: 971 },
    { type: 'launch-observed' as const, key: r.beta, sessionId: 'session-two', at: 2001 },
  ]
  for (const event of events) r.reporting.engineEvent(event)
  await r.flush()
  expect(r.logs).toHaveLength(events.length)
  for (const [i, event] of events.entries()) {
    const prefix = `[slack] delivery-${event.type}: `
    expect(r.logs[i]!.startsWith(prefix)).toBe(true)
    expect(JSON.parse(r.logs[i]!.slice(prefix.length))).toEqual({ key: event.key, session_id: event.sessionId, at: event.at })
  }
  expect(r.h.totalPosts()).toBe(0)
  expect(r.queue.items(r.alpha)).toEqual([])
  expect(r.queue.items(r.beta)).toEqual([])
})

test('late AD transcript references retain their identity in redacted diagnostics without a Slack notice', async () => {
  const r = await run(), prefix = '[slack] delivery-transcript-reference: '
  r.reporting.engineEvent({ type: 'transcript-reference', key: r.alpha, instanceId: `cscb_${r.alpha}`, sessionId: 'native-session', path: '/native/native-session.jsonl', at: 1500 })
  const secret = sentinelInMessage('late-reference')
  r.reporting.engineEvent({ type: 'transcript-reference', key: r.alpha, instanceId: secret, sessionId: secret, path: secret, at: 2500 })
  await r.flush()
  expect(r.logs).toHaveLength(2)
  expect(JSON.parse(r.logs[0]!.slice(prefix.length))).toEqual({
    key: r.alpha, instance_id: `cscb_${r.alpha}`, session_id: 'native-session', jsonl_path: '/native/native-session.jsonl', at: 1500,
  })
  expect(r.logs[1]).not.toContain(secret)
  assertNoLeak(r.logs)
  expect(r.h.totalPosts()).toBe(0)
})

// The sole literal wording pin for this notice module; behavior uses its builders.
test('delivery notices and all ten fixed remedies keep their required wording', () => {
  expect(reasons.map(([reason]) => deliveryStuckRemedy(reason, 'alpha', 3))).toEqual([
    "Its permission relay is off. Restart the persona's bot.",
    "It is not connected to this server over MCP. Type `/mcp reconnect slack-channel-router` in its terminal, or restart the persona's bot.",
    'agent-director keeps refusing to type into it. Check its state with `agent-director get --instance-id cscb_alpha`.',
    "Its transcript can't be read, so CSCB can't confirm delivery and keeps offering the message. Check that the transcript exists and that the server's user can read it.",
    "CSCB can't write its queue file, so it types nothing more for this persona until it can. Check the server's disk.",
    "It doesn't take the message in: CSCB has typed it 3 times and keeps offering it. Attach with `tmux attach -t =slack_bot_alpha` to see why, or restart the persona's bot.",
    "agent-director won't type into it until it can prove an answered permission prompt is gone. A Codex subagent's denied prompt stays held until the bot ends; from agent-director 0.18 a Claude subagent's clears when that subagent stops. Restart the persona's bot.",
  ])
  // Runtime invocation keeps this a behavioral red until the public reason and
  // optional fourth AD-wait argument are added, without weakening existing pins.
  expect(Reflect.apply(deliveryStuckRemedy, undefined, ['covered-held', 'alpha', 3, 'readiness_unknown'])).toBe(
    "agent-director holds the message (wait=readiness_unknown) and the agent is idle; check `agent-director get --instance-id cscb_alpha` and agent-director's errors.log; restarting the persona's bot re-arms its wake.")
  expect(buildDeliveryStuckNotice('Alpha', 'alpha', 2, DELIVERY_STUCK_AFTER_MS, 'refused', 3)).toBe(
    ':warning: *Delivery stuck* — 2 message(s) for Alpha are waiting; the oldest has waited 5m. ' + deliveryStuckRemedy('refused', 'alpha', 3) + ' ' + CONFLICT_NOTICE_HUMAN_ONLY_LINE)
  expect(buildDeliveryStuckNotice('Alpha', 'alpha', 2, DELIVERY_STUCK_AFTER_MS, 'refused', 3, true)).toBe(
    ':warning: *Delivery stuck* — 2 message(s) for Alpha are waiting; the oldest has waited 5m. The text arrived cut off; the full message is still queued. ' + deliveryStuckRemedy('refused', 'alpha', 3) + ' ' + CONFLICT_NOTICE_HUMAN_ONLY_LINE)
  expect(buildMessageNotSavedNotice('Alpha', 'U0SENDER1')).toBe(":warning: *Message not saved* — a message from U0SENDER1 for Alpha could not be saved. Slack will send it again a few times; it is delivered if one copy is saved, otherwise it is lost and should be sent again. Further messages to this persona may fail the same way until storing works; server.log counts them. Check the server's disk.")
  expect(buildMessageSavedAfterRetryNotice('Alpha', 'U0SENDER1')).toBe(':white_check_mark: *Message saved after retry* — the message from U0SENDER1 for Alpha was saved after a retry. No resend is needed.')
  expect(buildMessageNotTakenInNotice('Alpha', 'U0SENDER1')).toBe(":warning: *Message not taken in* — the message from U0SENDER1 for Alpha is still queued. CSCB keeps offering it (again at least every 15 minutes while it can type it) until the bot's transcript shows it. Later messages for this persona wait behind it. The bot may see it more than once.")
  expect(buildMessageNotTakenInNotice('Alpha', 'U0SENDER1', true)).toBe(":warning: *Message not taken in* — the message from U0SENDER1 for Alpha is still queued. The text arrived cut off; the full message is kept. CSCB keeps offering it (again at least every 15 minutes while it can type it) until the bot's transcript shows it. Later messages for this persona wait behind it. The bot may see it more than once.")
  expect(buildMessagesWaitingNotice('Alpha', 2, DELIVERY_STUCK_AFTER_MS, 'down')).toBe(':warning: *Messages waiting* — 2 message(s) for Alpha are waiting; the oldest has waited 5m. The persona is down. The messages are kept and delivered once the persona is up.')
  expect(buildQueueRecordUnreadableNotice('Alpha', 2, '/scratch/quarantine')).toBe(':warning: *Queue record unreadable* — 2 queued message(s) for Alpha could not be read at start and will not be delivered. Their bytes are kept in `/scratch/quarantine`. Ask the senders to send them again.')
})

function expectedStuck(r: DeliveryNoticeHarness, item: QueueItem, reason: DeliveryStuckReason, engine: DeliveryReason,
  options: { count?: number; typed?: number; partial?: boolean; stallMs?: number; ageMs?: number; adWait?: string; key?: string } = {}) {
  const age = options.stallMs ?? DELIVERY_STUCK_AFTER_MS, key = options.key ?? r.alpha
  return formatPersonaNotice(r.config.personas.find(persona => persona.key === key)!, Reflect.apply(buildDeliveryStuckNotice, undefined,
    [r.ref(key), key, options.count ?? 1, options.ageMs ?? age, reason, options.typed ?? 1, options.partial ?? false, options.adWait,
      { ts: item.accepted.ts, stallMs: age, reason: { kind: 'wait', engine, ...(options.adWait ? { adWait: options.adWait } : {}) } }]))
}

describe('round 3 reporting Stall lifetimes', () => {
  async function stalledPersonas() {
    const clock = createFakeClock()
    const r = await run({ clock, personas: [
      { name: 'alpha', channels: [{ id: 'C0ALPHA01', delivery: 'all' }], dm: { enabled: true, contact: 'U0ALPHA01' }, permission_prompts: 'dm' },
      { name: 'beta', channels: [{ id: 'C0BETA001', delivery: 'all' }], permission_prompts: 'C0BETA001' },
    ] })
    const alpha = await r.accept({ text: 'private alpha Stall lifetime body' }, r.alpha)
    const beta = await r.accept({ text: 'private beta Stall lifetime body' }, r.beta)
    for (const [key, item] of [[r.alpha, alpha], [r.beta, beta]] as const) r.waiting(item, 'marker', {}, key)
    await r.flush()
    const assertPrivate = () => {
      const captured = { posts: r.h.allPosts(), logs: [...r.logs, ...r.h.logs, ...r.rig.lines] }
      assertNoLeak(captured)
      expect(JSON.stringify(captured)).not.toContain(alpha.accepted.text)
      expect(JSON.stringify(captured)).not.toContain(beta.accepted.text)
      expect(Object.values(r.h.allPosts()).flat().filter(post => post.channel === 'C0TEST001')).toEqual([])
    }
    const expected = (key: string, item: QueueItem, ageMs = DELIVERY_STUCK_AFTER_MS) =>
      noticePost(key === r.alpha ? 'D0ALPHA01' : 'C0BETA001', expectedStuck(r, item, 'stalled', 'marker', { key, ageMs }))
    return { r, clock, alpha, beta, expected, assertPrivate }
  }

  test('forget before the deadline cancels alpha alone; recovered intake starts its fresh full Stall', async () => {
    const { r, clock, alpha, beta, expected, assertPrivate } = await stalledPersonas()
    await clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(r.h.allPosts()).toEqual({ alpha: [], beta: [] })
    expect(clock.pendingCount()).toBe(2)
    r.reporting.forget(r.alpha)
    expect(clock.pendingCount()).toBe(1)
    // Late engine and committed queue observations must not resurrect the forgotten key.
    r.waiting(alpha, 'mcp')
    await r.queue.append(r.alpha, { v: 1, kind: 'fixed', seq: alpha.accepted.seq, parts: ['fixed'] })
    await clock.advance(1); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([])
    expect(r.h.posts(r.beta)).toEqual([expected(r.beta, beta)])
    await clock.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(r.h.posts(r.alpha)).toEqual([])
    expect(r.h.posts(r.beta)).toHaveLength(1)
    expect(clock.pendingCount()).toBe(0)

    const reenrolledAt = clock.now()
    r.h.stub(r.alpha).script.open.push(openedDm('D0ALPHA01'))
    r.reporting.received(r.alpha, r.queue.item(r.alpha, alpha.accepted.seq)!, 'recovered')
    r.reporting.reconcileQueued(r.alpha)
    r.waiting(alpha, 'marker')
    expect(clock.pendingCount()).toBe(1)
    await clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([])
    expect(r.h.posts(r.beta)).toHaveLength(1)
    await clock.advance(1); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([expected(r.alpha, alpha, reenrolledAt + DELIVERY_STUCK_AFTER_MS)])
    await clock.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.beta)).toHaveLength(1)
    expect(clock.pendingCount()).toBe(0)
    expect(r.queue.openCount(r.alpha)).toBe(1); expect(r.queue.openCount(r.beta)).toBe(1)
    assertPrivate()
  })

  test.each(['success', 'failure'] as const)('forget cancels a destination-held generic; late old open %s cannot affect the replacement', async late => {
    const { r, clock, alpha, beta, expected, assertPrivate } = await stalledPersonas()
    r.h.stub(r.alpha).script.open.push({ kind: 'platform', error: 'missing_scope' })
    await clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(r.h.allPosts()).toEqual({ alpha: [], beta: [] })
    await clock.advance(1); await r.flush()
    expect(r.h.posts(r.beta)).toEqual([expected(r.beta, beta)])
    expect(r.h.posts(r.alpha)).toEqual([])
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(1)
    const oldOpen = makeDeferredWebApiCall()
    r.h.stub(r.alpha).script.open.push(oldOpen.outcome)
    await clock.runNext(); await r.flush()
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(2)
    expect(oldOpen.settled).toBe(false)
    r.reporting.forget(r.alpha)
    await r.flush()
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)
    expect(r.h.posts(r.alpha)).toEqual([])

    const reenrolledAt = clock.now()
    r.h.stub(r.alpha).script.open.push(openedDm('D0ALPHA01'))
    r.reporting.received(r.alpha, alpha, 'recovered')
    r.reporting.reconcileQueued(r.alpha)
    r.waiting(alpha, 'marker')
    await clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([])
    expect(r.h.posts(r.beta)).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(2)
    // The already-due destination drain runs on its next fake-clock turn.
    await clock.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
    const replacement = expected(r.alpha, alpha, reenrolledAt + DELIVERY_STUCK_AFTER_MS)
    expect(r.h.posts(r.alpha)).toEqual([replacement])
    expect(oldOpen.settled).toBe(false)
    oldOpen.settle(late === 'success' ? openedDm('D0OLD0001') : { kind: 'platform', error: 'missing_scope' })
    await r.flush(); await clock.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(r.h.posts(r.alpha)).toEqual([replacement])
    expect(r.h.posts(r.beta)).toEqual([expected(r.beta, beta)])
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(3)
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)
    expect(clock.pendingCount()).toBe(0)
    assertPrivate()
  })

  test('stop independently cancels both deadlines and refuses late queue/intake/engine enrollment', async () => {
    const { r, clock, alpha, beta, assertPrivate } = await stalledPersonas()
    await clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(clock.pendingCount()).toBe(2)
    r.reporting.stop()
    expect(r.rig.episodes.isClosed()).toBe(false)
    expect(clock.pendingCount()).toBe(0)
    await clock.advance(DELIVERY_STUCK_AFTER_MS * 2)
    for (const [key, item] of [[r.alpha, alpha], [r.beta, beta]] as const) {
      const later = await r.accept({ ts: '1797000043.000002', key: { chat_id: 'C0TEST001', ts: '1797000043.000002' } }, key)
      r.reporting.received(key, later)
      r.reporting.reconcileQueued(key); r.reporting.holdStored(key); r.reporting.check(key)
      r.waiting(later, 'mcp', {}, key)
      r.reporting.engineEvent({ type: 'poll', key, seq: later.accepted.seq, reason: 'state', detail: 'prepare' })
      r.reporting.engineEvent({ type: 'error', key, seq: later.accepted.seq, errorClass: 'Error' })
      await r.complete(item, key)
    }
    await r.flush(); await clock.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(r.h.allPosts()).toEqual({ alpha: [], beta: [] })
    expect(clock.pendingCount()).toBe(0)
    expect(r.rig.episodes.isClosed()).toBe(false)
    assertPrivate()
  })
})

const reasons: [DeliveryStuckReason, DeliveryReason, Partial<DeliveryStatus>][] = [
  ['relay-off', 'relay-off', {}], ['mcp', 'mcp', {}],
  ['refused', 'not-now', {}], ['transcript', 'transcript-unreadable', {}], ['queue-unwritable', 'queue-unwritable', {}],
  ['not-taken-in', 'receipt', { retypeCount: 3 }], ['dialog-hold', 'dialog-hold', {}],
]
test.each(reasons)('%s: over five minutes, once until queue progress; only the owning destination sees it', async (reason, engineReason, patch) => {
  const r = await run(), body = 'ordinary body must stay private', item = await r.accept({ text: body, channel: 'C0SOURCE1' })
  r.waiting(item, engineReason, patch)
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
  expect(r.h.totalPosts()).toBe(0)
  await r.h.clock.advance(1); await r.flush()
  const posts = r.h.posts(r.alpha)
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject({ channel: 'C0ALPHA01', text: expectedStuck(r, item, reason, engineReason, { typed: (patch.retypeCount ?? 0) + 1 }) })
  expect(posts[0]!.text.endsWith(CONFLICT_NOTICE_HUMAN_ONLY_LINE)).toBe(true)
  expect(JSON.stringify({ logs: r.logs, posts })).not.toContain(body)
  await r.accept({ key: { chat_id: 'C0SOURCE1', ts: 'later' } })
  r.waiting(item, 'not-now'); await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS); await r.flush()
  expect(posts).toHaveLength(1)
  expect(r.h.posts(r.beta)).toEqual([])
  expect(posts.filter(p => p.channel === 'C0SOURCE1')).toEqual([])
  const next = r.queue.items(r.alpha)[1]!
  await r.complete(item)
  r.waiting(next, engineReason, patch)
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
  expect(posts).toHaveLength(1)
  await r.h.clock.advance(1); await r.flush()
  expect(posts).toHaveLength(2)
})

test.each(reasons)('b.x4j partial evidence retains the %s remedy and episode deduplication', async (reason, engineReason, patch) => {
  const r = await run(), item = await r.accept()
  const status = { ...patch, partialReceipt: { part: 1, expectedBytes: Buffer.byteLength(partialReceiptText), receivedBytes: Buffer.byteLength(partialReceiptSuffix) } }
  r.waiting(item, engineReason, status)
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
  expect(r.h.posts(r.alpha)).toEqual([])
  await r.h.clock.advance(1); await r.flush()
  r.waiting(item, engineReason, status); await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS); await r.flush()
  expect(r.h.posts(r.alpha).map(post => post.text)).toEqual([
    expectedStuck(r, item, reason, engineReason, { typed: (patch.retypeCount ?? 0) + 1, partial: true }),
  ])
  expect(r.h.posts(r.beta)).toEqual([])
})

const waiting: [string, Partial<DeliveryReportState>, Partial<DeliveryStatus>][] = [
  ['down', {}, { row: 'ended' }], ['down at its restart limit', { atRestartLimit: true }, { row: 'missing' }],
  ['down with automatic restarts off', { restartsOff: true }, { row: 'absent' }], ['latched', { latched: true }, {}],
  ['held on invalid flags', { invalidFlags: true }, {}], ['held after a failed kill', { killFailed: true }, {}],
  ['waiting on an old life', { oldLife: true }, {}], ['waiting for its upgrade replacement', { upgrade: true }, {}],
]
describe('b.a4n Messages waiting grace', () => {
  const grace = 120_000
  const notices = (r: DeliveryNoticeHarness) => r.h.posts(r.alpha).filter(p => p.text.includes('*Messages waiting*'))
  async function down(options: Parameters<typeof makeDeliveryNoticeHarness>[0] = {}) {
    const r = await run({ messagesWaitingGracePeriod: undefined, ...options })
    const item = await r.accept({ text: 'PRIVATE grace body' })
    r.waiting(item, 'state', { row: 'ended' })
    return { r, item }
  }
  test('Done 1: restart and durable delivery within the default grace stays silent', async () => {
    const { r, item } = await down()
    await r.h.clock.advance(grace - 1)
    expect(notices(r)).toEqual([])
    r.waiting(item, 'state', { row: 'waiting' })
    await r.complete(item)
    await r.h.clock.advance(grace * 2)
    expect(notices(r)).toEqual([])
  })
  test('Done 2: once at the default deadline, with current count, state and oldest age', async () => {
    const r = await run({ messagesWaitingGracePeriod: undefined })
    const item = await r.accept({ received_at: r.h.clock.now() - 4 * 3600_000, text: 'PRIVATE grace body' })
    r.waiting(item, 'state', { row: 'ended' })
    for (let i = 0; i < 3; i++) { await r.h.clock.advance(30_000); r.waiting(item, 'state', { row: 'missing' }) }
    await r.accept({ key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } })
    r.states.get(r.alpha)!.restartsOff = true
    await r.h.clock.advance(29_999)
    expect(notices(r)).toEqual([])
    await r.h.clock.advance(1); await r.flush()
    expect(notices(r).map(p => p.text)).toEqual([formatPersonaNotice(r.config.personas[0]!, buildMessagesWaitingNotice(r.ref(), 2, 4 * 3600_000 + grace, 'down with automatic restarts off'))])
    r.waiting(item, 'state', { row: 'missing' }); await r.h.clock.advance(grace * 3)
    expect(notices(r)).toHaveLength(1)
    expect(r.h.posts(r.beta)).toEqual([])
    expect(JSON.stringify(r.h.allPosts())).not.toContain('PRIVATE grace body')
  })
  test('Done 3: zero posts synchronously without advancing the episode clock', async () => {
    const r = await run({ messagesWaitingGracePeriod: 0 }), item = await r.accept()
    const at = r.h.clock.now()
    r.waiting(item, 'state', { row: 'ended' })
    expect(r.rig.episodes.hasPosted(r.alpha, 'messages-waiting')).toBe(true)
    expect(r.h.clock.now()).toBe(at)
    await r.flush(); expect(notices(r)).toHaveLength(1)
  })
  test.each(waiting)('Q2: %s uses its required timing', async (label, state, status) => {
    const r = await run({ messagesWaitingGracePeriod: undefined }), item = await r.accept()
    Object.assign(r.states.get(r.alpha)!, state)
    r.waiting(item, 'state', status); await r.flush()
    const immediate = ['latched', 'held on invalid flags', 'held after a failed kill'].includes(label)
    expect(notices(r)).toHaveLength(immediate ? 1 : 0)
    await r.h.clock.advance(grace - 1); expect(notices(r)).toHaveLength(immediate ? 1 : 0)
    await r.h.clock.advance(1); await r.flush(); expect(notices(r)).toHaveLength(1)
  })
  test.each(['latched', 'invalidFlags', 'killFailed'] as const)('Q2: transition to %s overrides a running grace immediately', async hold => {
    const { r, item } = await down()
    await r.h.clock.advance(1)
    r.states.get(r.alpha)![hold] = true
    r.waiting(item, 'held', { row: 'ended' })
    expect(r.rig.episodes.hasPosted(r.alpha, 'messages-waiting')).toBe(true)
    await r.flush(); expect(notices(r)).toHaveLength(1)
  })
  test('Q1: observed running bot restarts the grace without resetting a posted episode', async () => {
    const { r, item } = await down()
    await r.h.clock.advance(100_000)
    r.waiting(item, 'state', { row: 'working' })
    r.waiting(item, 'state', { row: 'ended' })
    await r.h.clock.advance(grace - 1); expect(notices(r)).toEqual([])
    await r.h.clock.advance(1); await r.flush(); expect(notices(r)).toHaveLength(1)
    r.waiting(item, 'state', { row: 'working' }); r.waiting(item, 'state', { row: 'ended' })
    await r.h.clock.advance(grace); expect(notices(r)).toHaveLength(1)
  })
  test('Q1: delayed-state changes, missing status, pending and service-down do not invent recovery', async () => {
    const { r, item } = await down()
    await r.h.clock.advance(30_000)
    r.states.get(r.alpha)!.oldLife = true; r.waiting(item, 'held', { row: 'pending' })
    await r.h.clock.advance(30_000)
    r.states.get(r.alpha)!.oldLife = false
    r.waiting(item, 'state', { row: 'pending' })
    r.reporting.engineEvent({ type: 'poll', key: r.alpha, seq: item.accepted.seq, reason: 'state' })
    r.states.get(r.alpha)!.up = false; r.waiting(item, 'state', { row: 'waiting' })
    await r.h.clock.advance(59_999); expect(notices(r)).toEqual([])
    r.states.get(r.alpha)!.up = true; r.waiting(item, 'state', { row: 'ended' })
    await r.h.clock.advance(1); await r.flush(); expect(notices(r)).toHaveLength(1)
  })
  test.each(['forget', 'stop', 'close', 'abandon', 'target'] as const)('%s cancels a pending episode and fences its callback', async ending => {
    const { r, item } = await down()
    if (ending === 'forget') { r.reporting.forget(r.alpha); r.rig.episodes.forget(r.alpha) }
    if (ending === 'stop') r.reporting.stop()
    if (ending === 'close') r.rig.episodes.close()
    if (ending === 'abandon') await r.queue.abandon(r.alpha, item.accepted.seq, r.h.clock.now())
    if (ending === 'target') {
      const next = await r.accept({ key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } })
      r.waiting(next, 'state', { row: 'working' })
    }
    await r.h.clock.advance(grace * 2); expect(notices(r)).toEqual([])
  })
  test('an over-limit grace chains one bounded timer and posts once exactly at its deadline', async () => {
    const graceSeconds = 3_000_000, graceMs = graceSeconds * 1000
    const r = await run({ messagesWaitingGracePeriod: graceSeconds }), item = await r.accept()
    // Settle the independent Delivery stuck timer before starting the grace.
    await r.h.clock.runNext(); await r.flush()
    expect(r.h.clock.now()).toBe(DELIVERY_STUCK_AFTER_MS)
    expect(r.h.posts(r.alpha).filter(p => p.text.includes('*Delivery stuck*'))).toHaveLength(1)
    expect(r.h.clock.pending()).toEqual([])
    r.waiting(item, 'state', { row: 'ended' })
    const deadline = r.h.clock.now() + graceMs
    const pendingGrace = () => {
      const pending = r.h.clock.pending()
      expect(pending).toHaveLength(1)
      expect(pending[0]!.delayMs).toBeGreaterThan(0)
      expect(pending[0]!.delayMs).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS)
      return pending[0]!
    }
    for (let step = 0; step < Math.floor(graceMs / MAX_TIMER_DELAY_MS); step++) {
      expect(pendingGrace().dueAt).toBeLessThan(deadline)
      await r.h.clock.runNext(); await r.flush()
      expect(notices(r)).toEqual([])
    }
    expect(pendingGrace().dueAt).toBe(deadline)
    await r.h.clock.advanceTo(deadline - 1)
    expect(notices(r)).toEqual([])
    expect(pendingGrace().dueAt).toBe(deadline)
    await r.h.clock.runNext(); await r.flush()
    expect(r.h.clock.now()).toBe(deadline)
    expect(notices(r).map(p => p.text)).toEqual([formatPersonaNotice(r.config.personas[0]!, buildMessagesWaitingNotice(r.ref(), 1, deadline - item.accepted.received_at, 'down'))])
    expect(r.h.clock.pending()).toEqual([])
    r.waiting(item, 'state', { row: 'ended' })
    await r.h.clock.advance(graceMs); await r.flush()
    expect(notices(r)).toHaveLength(1)
    expect(r.h.clock.pending()).toEqual([])
  })
  test('an early timer rearms, and a cancelled callback cannot post into a re-added persona', async () => {
    const base = createFakeClock()
    let early = true, stale: (() => void) | undefined
    const clock = { ...base, setTimeout(callback: () => void, delay: number) {
      if (delay === grace && early) { early = false; stale = callback; return base.setTimeout(callback, 1) }
      return base.setTimeout(callback, delay)
    } }
    const { r, item } = await down({ clock })
    await base.advance(1); expect(notices(r)).toEqual([])
    await base.advance(grace - 2); expect(notices(r)).toEqual([])
    r.reporting.forget(r.alpha); r.rig.episodes.forget(r.alpha)
    r.reporting.received(r.alpha, item, 'recovered')
    r.waiting(item, 'state', { row: 'ended' })
    stale!(); await r.flush(); expect(notices(r)).toEqual([])
    await base.advance(grace - 1); expect(notices(r)).toEqual([])
    await base.advance(1); await r.flush(); expect(notices(r)).toHaveLength(1)
  })
})
test.each(waiting)('%s: waiting immediately, extra work/state alone does not start another episode', async (state, report, status) => {
  const r = await run(), item = await r.accept()
  Object.assign(r.states.get(r.alpha)!, report)
  r.waiting(item, 'state', status); await r.flush()
  expect(r.h.posts(r.alpha)).toMatchObject([{ channel: 'C0ALPHA01', text: formatPersonaNotice(r.config.personas[0]!, buildMessagesWaitingNotice(r.ref(), 1, 0, state as Parameters<typeof buildMessagesWaitingNotice>[3])) }])
  await r.accept({ key: { chat_id: 'C0SOURCE1', ts: 'later' } })
  Object.assign(r.states.get(r.alpha)!, { latched: true })
  r.waiting(item, 'held', { row: 'missing' }); await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS * 2); await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(1)
  expect(r.h.posts(r.beta)).toEqual([])
})

const suppressions: [string, Partial<DeliveryReportState>, Partial<DeliveryStatus>, DeliveryReason][] = [
  ['bring-up not up', { up: false }, {}, 'not-now'], ['not-up down persona', { up: false }, { row: 'ended' }, 'not-now'], ['outage', { outage: true }, {}, 'not-now'],
  ['native prompt or waiting/not-connected episode', { prompt: true }, {}, 'not-now'], ['launch episode', { launch: true }, {}, 'not-now'],
  ['pending row', {}, { row: 'pending' }, 'not-now'], ['permission row', {}, { row: 'check_permission' }, 'not-now'],
  ['working with dialog uncertainty', {}, { row: 'working', dialogMaybeOpen: true }, 'dialog-hold'],
  ['working with typed text', {}, { row: 'working', receiptWorking: true }, 'receipt'],
  ['working receipt wait', {}, { row: 'working' }, 'receipt'],
  ['waiting takes precedence', { latched: true }, {}, 'not-now'],
]
test.each(suppressions)('%s: lifecycle state cannot hide a Head Stall; a live Head notice wins arbitration', async (label, state, status, reason) => {
  const r = await run(), item = await r.accept()
  Object.assign(r.states.get(r.alpha)!, state)
  r.waiting(item, reason, status); await r.flush()
  const stuck = () => r.h.posts(r.alpha).filter(p => p.text.includes('*Delivery stuck*'))
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
  expect(stuck()).toEqual([])
  await r.h.clock.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
  expect(stuck()).toHaveLength(label === 'waiting takes precedence' ? 0 : 1)
  if (stuck()[0]) expect(stuck()[0]!.text).toContain(item.accepted.ts)
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS * 2); await r.flush()
  expect(stuck()).toHaveLength(label === 'waiting takes precedence' ? 0 : 1)
  if (label === 'waiting takes precedence') expect(r.h.posts(r.alpha).filter(p => p.text.includes('*Messages waiting*'))).toHaveLength(1)
  expect(r.h.posts(r.beta)).toEqual([])
})
test('a generic reconnect deferral still reports MCP delivery stuck after the threshold', async () => {
  const r = await run(), item = await r.accept()
  r.waiting(item, 'mcp', { reconnectDeferred: true })
  await r.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
  expect(r.h.posts(r.alpha)).toEqual([])
  await r.h.clock.advance(1); await r.flush()
  expect(r.h.posts(r.alpha).map(post => post.text)).toEqual([expectedStuck(r, item, 'mcp', 'mcp')])
  expect(r.h.posts(r.beta)).toEqual([])
})
test.each([{ atRestartLimit: true }, { restartsOff: true }])('a live persona with %j has no waiting notice', async state => {
  const r = await run(), item = await r.accept()
  Object.assign(r.states.get(r.alpha)!, state)
  r.waiting(item, 'state'); await r.flush()
  expect(r.h.totalPosts()).toBe(0)
})

test('injected failures count safely without consuming the first Slack notice; successful store resets', async () => {
  const r = await run(), error = Object.assign(new Error(sentinelInMessage('disk')), { code: 'ENOSPC' })
  for (const source of ['interject', 'cron'] as const) r.reporting.queueEvent({ type: 'store-failed', key: r.alpha, source, user: 'injected-sender', ts: '1', path: '/scratch/queue', error })
  await r.flush()
  expect(r.h.totalPosts()).toBe(0)
  for (const user of ['U0SENDER1', 'U0LATER01']) r.reporting.queueEvent({ type: 'store-failed', key: r.alpha, source: 'slack', user, ts: '2', path: '/scratch/queue', error })
  await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(1)
  expect(r.h.posts(r.alpha)).toMatchObject([{ channel: 'C0ALPHA01', text: formatPersonaNotice(r.config.personas[0]!, buildMessageNotSavedNotice(r.ref(), 'U0SENDER1')) }])
  expect(r.logs).toHaveLength(4)
  expect(r.logs.map(line => line.match(/count=(\d+)/)?.[1])).toEqual(['1', '2', '3', '4'])
  expect(r.rig.episodes.isOpen(r.alpha, 'message-not-saved')).toBe(true)
  await r.accept()
  expect(r.rig.episodes.isOpen(r.alpha, 'message-not-saved')).toBe(false)
  r.reporting.queueEvent({ type: 'store-failed', key: r.alpha, source: 'slack', user: 'U0SENDER2', error })
  await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(2)
  expect(r.h.posts(r.alpha)[1]!.text).toBe(formatPersonaNotice(r.config.personas[0]!, buildMessageNotSavedNotice(r.ref(), 'U0SENDER2')))
  expect(r.logs.at(-1)).toContain('count=1')
  expect(r.h.posts(r.beta)).toEqual([])
})

test('startup corruption aggregates each persona once and excludes torn tails/readable accepts', async () => {
  const r = await run()
  const findings = [true, true, false].map((alert, i) => ({ type: 'record-unreadable' as const, key: r.alpha, line: i + 1, quarantinePath: '/scratch/quarantine', alert }))
  r.reporting.startupFindings(findings); r.reporting.startupFindings(findings); await r.flush()
  expect(r.h.posts(r.alpha)).toMatchObject([{ channel: 'C0ALPHA01', text: formatPersonaNotice(r.config.personas[0]!, buildQueueRecordUnreadableNotice(r.ref(), 2, '/scratch/quarantine')) }])
  expect(r.h.posts(r.beta)).toEqual([])
})

test('unwritable and retained diagnostics contain only safe facts; one line until writability recovers', async () => {
  const r = await run(), error = Object.assign(new Error(sentinelInMessage('append')), { code: 'ENOSPC' })
  const failed = { type: 'append-failed' as const, key: r.alpha, path: '/scratch/queue', error }
  r.reporting.queueEvent(failed); r.reporting.queueEvent(failed)
  expect(r.logs).toEqual([buildDeliveryDiagnostic(QUEUE_UNWRITABLE, r.ref(), 'path="/scratch/queue" code=ENOSPC')])
  r.reporting.queueEvent({ type: 'writable', key: r.alpha }); r.reporting.queueEvent(failed)
  expect(r.logs).toHaveLength(2)
  r.reporting.queueEvent({ type: 'retained', key: r.alpha, count: 4 })
  expect(r.logs.at(-1)).toBe(buildDeliveryDiagnostic(QUEUE_KEPT, r.ref(), 'count=4'))
  expect(r.h.totalPosts()).toBe(0)
})
test('received is once per accepted identity, including replay preparation and final completion fallback', async () => {
  const r = await run(), item = await r.accept({ text: 'private accepted body' })
  r.reporting.received(r.alpha, item); r.reporting.received(r.alpha, item)
  expect(r.logs).toEqual([buildDeliveryDiagnostic(MESSAGE_RECEIVED, r.ref(), deliveryIdentity(item.accepted))])
  expect(JSON.stringify(r.logs)).not.toContain('private accepted body')
})
test.each([false, true])('received and delivered logs retain via=thread through real delivery (restart before delivery=%p)', async restart => {
  let reporting: DeliveryNoticeHarness | undefined
  const engine = await makeEngineHarness({ onEvent: event => reporting?.reporting.engineEvent(event) })
  let r = await makeDeliveryNoticeHarness({ queue: engine.queue, clock: engine.clock }); runs.push(r)
  reporting = r
  try {
    const result = await engine.queue.accept('alpha', slackInput({ via: 'thread', thread_ts: THREAD_ROOTS.primary, text: 'private thread reply' }))
    if (result.status !== 'accepted') throw new Error('thread fixture acceptance failed')
    if (restart) {
      r.reporting.stop(); r.rig.episodes.close()
      await engine.restartServer()
      r = await makeDeliveryNoticeHarness({ queue: engine.queue, clock: engine.clock }); runs.push(r)
      reporting = r
    }
    const item = engine.queue.items('alpha')[0]!
    expect(item.accepted.via).toBe('thread')
    expect(item.fixed).toBeUndefined()
    // Recovered accepted-only work enters the same preparation/reporting path.
    r.reporting.received('alpha', item)
    await engine.preparation.prepare('alpha', item)
    await engine.tick()
    await engine.until(() => engine.queue.openCount('alpha') === 0)
    await r.flush()
    const received = r.logs.filter(line => line.includes(MESSAGE_RECEIVED))
    const delivered = r.logs.filter(line => line.includes(MESSAGE_DELIVERED))
    expect(received).toHaveLength(1)
    expect(delivered).toHaveLength(1)
    for (const line of [...received, ...delivered]) {
      expect(line).toContain(' via=thread')
      expect(line).toContain(`chat_id="${item.accepted.channel}"`)
      expect(line).not.toContain('private thread reply')
    }
    expect(engine.textCalls().map(call => call.params.text)).toEqual(engine.queue.items('alpha')[0]!.fixed!.parts)
    expect(engine.textCalls()[0]!.params.text).toContain('via="thread"')
    expect(engine.errors).toEqual([])
    assertNoLeak(r.logs)
  } finally { await engine.cleanup() }
})

// Storage/correction cases retain every correction and destination-hold timer assertion.
// An accepted Head's independent SR-16 deadline is covered by the Stall suites.
function nonStallTimers(r: DeliveryNoticeHarness) {
  return r.h.clock.pending().filter(timer => timer.delayMs !== DELIVERY_STUCK_AFTER_MS)
}

describe('Reaction Items: the queue store-failure path and delivered diagnostics only (SR-4.4, SR-8.1, SR-10.1)', () => {
  const preparations: DeliveryPreparation[] = []
  afterEach(async () => { for (const p of preparations.splice(0)) await p.stop() })
  async function runWith(options: Parameters<typeof makeDeliveryNoticeHarness>[0]) {
    const h = await makeDeliveryNoticeHarness(options); runs.push(h); return h
  }
  /** The b.vki fsync seam: while failing, every journal fsync fails as a full disk. */
  function diskFault() {
    let failing = false
    const faulty = durableIo({ before(step) {
      if (step.op === 'fsync' && failing && fs.fstatSync(step.fd!).isFile()) throw Object.assign(new Error(sentinelInMessage('store')), { code: 'ENOSPC' })
    } }).fs
    return { fs: faulty, fail(value = true) { failing = value } }
  }
  type Reactor = { user: string } | { bot_id: string }
  const REACTORS: Array<[string, Reactor]> = [['user', { user: 'U0REACTOR' }], ['bot_id', { bot_id: 'B0REACTOR' }]]
  const reactorId = (reactor: Reactor) => ('user' in reactor ? reactor.user : reactor.bot_id)
  /** One reaction on alpha's channel as intake stores it. */
  function reaction(reactor: Reactor, overrides: { ts?: string; mode?: ReactionAcceptedInput['mode'] } = {}): ReactionAcceptedInput {
    const channel = 'C0ALPHA01', message_ts = '1700000100.000100', ts = overrides.ts ?? '1700000200.000200'
    return { source: 'reaction', text: '', channel, message_ts, ts, change: 'added', emoji: 'eyes', ...reactor, origin: 'slack-event',
      mode: overrides.mode ?? 'strict', reaction_key: { chat_id: channel, message_ts, reactor: reactorId(reactor), emoji: 'eyes', change: 'added', event_ts: ts } }
  }
  async function store(r: DeliveryNoticeHarness, input: AcceptedInput): Promise<QueueItem> {
    const result = await r.queue.accept(r.alpha, input)
    if (result.status !== 'accepted') throw new Error('reaction fixture store failed')
    return result.item!
  }
  function notSaved(r: DeliveryNoticeHarness, input: AcceptedInput, count: number) {
    const identity = deliveryIdentity({ source: input.source, channel: input.channel, ts: input.ts ?? '', user: input.user, bot_id: input.bot_id })
    return buildDeliveryDiagnostic(MESSAGE_NOT_SAVED, r.ref(), identity, `count=${count} path=${JSON.stringify(queuePath(r.root, r.alpha))} code=ENOSPC`)
  }
  const slackCalls = (r: DeliveryNoticeHarness) => [...r.h.stubs.values()].flatMap(stub => stub.callLog)
  const receivedLine = (r: DeliveryNoticeHarness, item: QueueItem) => buildDeliveryDiagnostic(MESSAGE_RECEIVED, r.ref(), deliveryIdentity(item.accepted))
  /** Real preparation with no Slack client: a strict-mode reaction is fixed, an open-mode one withdrawn. */
  function preparation(r: DeliveryNoticeHarness) {
    const p = createDeliveryPreparation({ queue: r.queue, clock: r.h.clock, resolveUserName: async (_key, user) => user, clientFor: () => undefined, onReceived: r.reporting.received })
    preparations.push(p); return p
  }

  test.each(REACTORS)('reactor %s: a failed reaction store is logged and counted with the reaction identity, reset by a successful store, and reaches no Slack API', async (_label, reactor) => {
    const disk = diskFault(), r = await runWith({ fs: disk.fs })
    const first = reaction(reactor), other = reaction(reactor, { ts: '1700000200.000201' })
    disk.fail()
    for (const input of [first, first, other]) expect((await r.queue.accept(r.alpha, input)).status).toBe('failed')
    await r.flush()
    expect(r.logs).toEqual([notSaved(r, first, 1), notSaved(r, first, 2), notSaved(r, other, 3)])
    expect(r.logs[0]).toContain(` source=reaction chat_id="C0ALPHA01" ts="${first.ts}" sender_id="${reactorId(reactor)}" count=1 `)
    // Slack's redelivery is stored; preparation then reports it received.
    disk.fail(false)
    r.reporting.received(r.alpha, await store(r, first))
    disk.fail()
    expect((await r.queue.accept(r.alpha, other)).status).toBe('failed')
    await r.flush(); await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS * 2)
    expect(r.logs.slice(3)).toEqual([notSaved(r, other, 1)])
    expect(slackCalls(r)).toEqual([])
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)
    expect(nonStallTimers(r)).toEqual([])
    expect(readQueue(r.root, r.alpha).filter(record => record.kind === 'accepted')).toEqual([expect.objectContaining({ source: 'reaction', ts: first.ts })])
  })

  test('reaction storage neither takes, recovers nor forgets a Slack message warning, which still posts and recovers on its exact retry', async () => {
    const disk = diskFault(), r = await runWith({ fs: disk.fs }), warningTs = '1800000000.000001'
    const react = reaction({ user: 'U0REACTOR' })
    const slack = slackInput({ channel: 'C0SOURCE1', user: 'U0SENDER1', key: { chat_id: 'C0SOURCE1', ts: '1700000000.000001' }, ts: '1700000000.000001' })
    r.h.stub(r.alpha).script.post.push({ kind: 'ok', result: { ts: warningTs } })
    disk.fail()
    expect((await r.queue.accept(r.alpha, react)).status).toBe('failed')
    await r.flush()
    expect(r.h.totalPosts()).toBe(0)
    expect((await r.queue.accept(r.alpha, slack)).status).toBe('failed')
    await r.flush()
    expect(r.h.posts(r.alpha)).toMatchObject([{ channel: 'C0ALPHA01', text: formatPersonaNotice(r.config.personas[0]!, buildMessageNotSavedNotice(r.ref(), 'U0SENDER1')) }])
    disk.fail(false)
    r.reporting.received(r.alpha, await store(r, react))
    await r.flush()
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    const saved = await store(r, slack)
    r.reporting.received(r.alpha, saved)
    await r.flush()
    expect(r.h.stub(r.alpha).calls.update).toMatchObject([{ channel: 'C0ALPHA01', ts: warningTs,
      text: formatPersonaNotice(r.config.personas[0]!, buildMessageSavedAfterRetryNotice(r.ref(), 'U0SENDER1')) }])
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.beta)).toEqual([])
    expect(r.logs).toEqual([
      notSaved(r, react, 1), notSaved(r, slack, 2), receivedLine(r, saved),
      buildStorageNoticeRecoveryLine(r.ref(), slack.key!, 'edit', { outcome: 'success' }),
    ])
  })

  test('preparation, startup recovery and queued reconciliation report no Reaction Item as received or queued; the Slack control is', async () => {
    const r = await runWith({ recordQueued: true })
    const slack = await r.accept()
    const kept = await store(r, reaction({ user: 'U0REACTOR' }))
    const withdrawn = await store(r, reaction({ bot_id: 'B0REACTOR' }, { ts: '1700000200.000201', mode: 'open' }))
    const prep = preparation(r)
    r.reporting.received(r.alpha, kept)
    for (const item of [slack, kept, withdrawn]) await prep.prepare(r.alpha, item)
    r.reporting.reconcileQueued(r.alpha)
    await r.flush()
    expect(r.queue.item(r.alpha, kept.accepted.seq)).toMatchObject({ fixed: { seq: kept.accepted.seq }, delivered: false })
    expect(r.queue.item(r.alpha, withdrawn.accepted.seq)).toMatchObject({ withdrawn: { reason: 'conversation-unknown' }, delivered: false })
    expect(r.logs).toEqual([receivedLine(r, slack)])
    expect(r.queued.map(({ key, item }) => [key, item.accepted.seq])).toEqual([[r.alpha, slack.accepted.seq], [r.alpha, slack.accepted.seq]])

    // A restarted server's reporting has seen nothing; recovery prepares every retained open item again.
    const restarted = await runWith({ queue: r.queue, recordQueued: true })
    const recovering = createDeliveryPreparation({ queue: r.queue, clock: restarted.h.clock, resolveUserName: async (_key, user) => user,
      clientFor: () => undefined, onReceived: restarted.reporting.received })
    preparations.push(recovering)
    await recovering.recover([r.alpha])
    await restarted.flush()
    expect(restarted.logs).toEqual([receivedLine(restarted, slack)])
    expect(restarted.queued.map(({ item }) => item.accepted.seq)).toEqual([slack.accepted.seq])
  })

  test('the final delivery fallback logs a Reaction Item delivered without a received line or queued callback; a withdrawn one is never delivered', async () => {
    const r = await runWith({ recordQueued: true })
    const slack = await r.accept()
    const kept = await store(r, reaction({ user: 'U0REACTOR' }))
    const withdrawn = await store(r, reaction({ bot_id: 'B0REACTOR' }, { ts: '1700000200.000201', mode: 'open' }))
    await preparation(r).prepare(r.alpha, withdrawn)
    // Nothing above reported slack or kept received, so final delivery is their first report.
    r.logs.length = 0; r.queued.length = 0
    await r.complete(slack); await r.complete(kept)
    r.reporting.engineEvent({ type: 'item-delivered', key: r.alpha, seq: withdrawn.accepted.seq, at: r.h.clock.now(), waitMs: 0 })
    await r.flush()
    const deliveredLine = (item: QueueItem) => buildDeliveryDiagnostic(MESSAGE_DELIVERED, r.ref(), deliveryIdentity(item.accepted), `at=${r.h.clock.now()} wait_ms=0`)
    expect(r.logs).toEqual([receivedLine(r, slack), deliveredLine(slack), deliveredLine(kept)])
    expect(r.logs[2]).toContain(` source=reaction chat_id="C0ALPHA01" ts="${kept.accepted.ts}" sender_id="U0REACTOR" `)
    expect(r.delivered.map(({ item }) => item.accepted.seq)).toEqual([slack.accepted.seq, kept.accepted.seq])
    // SR-3.8: the Slack control's final receipt forwards its queued stage; the Reaction Item's never does.
    expect(r.queued.map(({ item, finalReceipt }) => [item.accepted.seq, finalReceipt])).toEqual([[slack.accepted.seq, true]])
    expect(r.queue.item(r.alpha, withdrawn.accepted.seq)).toMatchObject({ withdrawn: { reason: 'conversation-unknown' }, delivered: false })
  })
})
test('the durable per-item not-taken-in notice survives server restart while retyping continues', async () => {
  let r: DeliveryNoticeHarness | undefined
  const e = await makeEngineHarness({ onEvent: event => r?.reporting.engineEvent(event) })
  r = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock }); runs.push(r)
  try {
    const item = await e.accept('not yet taken in')
    e.p().autoReceipt = false
    e.p().keyHook = params => { if (params.key === 'Enter') appendTranscript(e.p().path, [replyEntry()]); return undefined }
    await e.tick()
    await e.until(() => e.records().some(record => record.kind === 'noticed'))
    await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.alpha)[0]!.text).toBe(formatPersonaNotice(r.config.personas[0]!, buildMessageNotTakenInNotice(r.ref(), 'interject')))
    expect(e.records().filter(record => record.kind === 'noticed')).toHaveLength(1)
    expect(r.logs.filter(line => line.includes(MESSAGE_NOT_TAKEN_IN))).toEqual([buildDeliveryDiagnostic(MESSAGE_NOT_TAKEN_IN, r.ref(), deliveryIdentity(item.accepted))])
    expect(r.logs.filter(line => line.includes(MESSAGE_RETYPED))).toEqual(e.events.flatMap(event => event.type === 'retyped' ? [buildDeliveryDiagnostic(MESSAGE_RETYPED, r!.ref(), deliveryIdentity(item.accepted), `retype_count=${event.count}`)] : []))
    expect(JSON.stringify(r.logs)).not.toContain('not yet taken in')
    const typedBefore = e.textCalls().length
    r.reporting.stop?.(); r.rig.episodes.close()
    await e.restartServer()
    r = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock }); runs.push(r)
    const restartAt = e.clock.now()
    await r.flush()
    expect(e.records().filter(record => record.kind === 'noticed')).toHaveLength(1)
    expect(r.h.posts(r.alpha)).toEqual([])
    await e.advance(restartAt + DELIVERY_STUCK_AFTER_MS - 1 - e.clock.now()); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([])
    await e.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.alpha)[0]!.text).toContain('*Delivery stuck*')
    expect(r.h.posts(r.alpha)[0]!.text).toContain(item.accepted.ts)
    await e.advance(DELIVERY_STUCK_AFTER_MS * 2); await r.flush()
    expect(e.textCalls().length).toBeGreaterThan(typedBefore)
    expect(e.records().filter(record => record.kind === 'noticed')).toHaveLength(1)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.beta)).toEqual([])
  } finally { await e.cleanup() }
})

describe('b.x4j transcript-to-notice partial receipt guard', () => {
  async function compose() {
    let r: DeliveryNoticeHarness | undefined
    const e = await makeEngineHarness({ onEvent: event => r?.reporting.engineEvent(event) })
    r = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock }); runs.push(r)
    e.p().autoReceipt = false
    return { e, r, async resetReporting() {
      r!.reporting.stop?.(); r!.rig.episodes.close()
      r = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock }); runs.push(r)
      return r
    } }
  }
  const partialLines = (r: DeliveryNoticeHarness) => r.logs.filter(line => line.includes(MESSAGE_PARTIAL_RECEIPT))

  test.each(['raw', 'paste'] as const)('%s suffix: retain full FIFO head, report cut-off text, then accept late full receipt', async framing => {
    const { e, r } = await compose()
    try {
      // Put a fake secret inside the surviving suffix, not only the lost prefix.
      const text = partialReceiptText.replace('END-round2-trial.', `END-round2-trial. ${sentinelInMessage('partial-receipt')}`)
      const suffix = text.slice(-349), fragment = promptEntry(framing === 'paste' ? `\n\n${pastedText(suffix)}\n\n` : suffix)
      const head = await e.accept(text), next = await e.accept('FIFO successor')
      e.p().keyHook = params => { if (params.key === 'Enter') appendTranscript(e.p().path, [fragment]); return undefined }
      await e.tick(); await e.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
      expect(e.keyCalls().map(call => call.params.key ?? call.params.text)).toEqual([text, 'Enter'])
      expect(e.queue.openCount('alpha')).toBe(2)
      expect(head.accepted.text).toBe(text)
      expect(e.queue.items('alpha')[0]!.fixed?.parts).toEqual([text])
      expect(e.records().filter(record => record.kind === 'delivered')).toEqual([])
      expect(r.delivered).toEqual([])
      expect(e.engine.status('alpha')?.row).toBe('waiting')
      await e.until(() => e.events.some(event => event.type === 'retyped'))
      // The existing recovery Enter and full retype remain the only key path.
      expect(e.keyCalls().map(call => call.params.key ?? call.params.text)).toEqual([text, 'Enter', 'Enter', text, 'Enter'])
      await e.advance(DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS - e.clock.now())
      await r.flush()
      const notices = [...r.h.posts(r.alpha)], diagnostics = [...partialLines(r)]
      expect(notices).toHaveLength(1)
      expect(e.records().filter(record => record.kind === 'noticed')).toHaveLength(1)
      expect(e.records().filter(record => record.kind === 'delivered')).toEqual([])
      expect(e.textCalls().every(call => call.params.text === text)).toBe(true)
      expect(r.h.posts(r.beta)).toEqual([])
      assertNoLeak({ logs: r.logs, notices })
      expect(JSON.stringify({ logs: r.logs, notices })).not.toContain('END-round2-trial')
      expect(JSON.stringify({ logs: r.logs, notices })).not.toContain('Inert numbered transport data')

      e.p().keyHook = undefined; e.p().autoReceipt = true
      const full = promptEntry(pastedText(text))
      appendTranscript(e.p().path, [full])
      const textsBeforeFull = e.textCalls().length
      await e.until(() => e.queue.openCount('alpha') === 0)
      expect(e.textCalls().slice(textsBeforeFull).map(call => call.params.text)).toEqual(['FIFO successor'])
      expect(r.delivered.map(({ item }) => item.accepted.seq)).toEqual([head.accepted.seq, next.accepted.seq])
      expect(e.records().filter(record => record.kind === 'delivered')).toMatchObject([
        { seq: head.accepted.seq, part: 1, receipt: { uuid: full.uuid } }, { seq: next.accepted.seq, part: 1 },
      ])
      expect(e.calls.filter(call => call.verb === 'read-pane')).toEqual([])
      expect(e.errors).toEqual([])
      // Keep all safety/progression assertions above the expected pre-fix failure.
      expect({ diagnosticCount: diagnostics.length, afterFullCount: partialLines(r).length,
        notTakenIn: /cut off/i.test(notices[0]!.text), stuck: notices.filter(post => post.text.includes('*Delivery stuck*')).length })
        .toEqual({ diagnosticCount: 1, afterFullCount: 1, notTakenIn: true, stuck: 0 })
      expect(diagnostics[0]).toContain(deliveryIdentity(head.accepted))
      expect(diagnostics[0]).toContain('part=1')
      expect(diagnostics[0]).toContain(`expected_bytes=${Buffer.byteLength(text)}`)
      expect(diagnostics[0]).toContain(`received_bytes=${Buffer.byteLength(suffix)}`)
      expect(notices[0]!.text).toBe(formatPersonaNotice(r.config.personas[0]!, buildMessageNotTakenInNotice(r.ref(), 'interject', true)))
      expect(diagnostics[0]).not.toContain(e.p().path)
      expect(diagnostics[0]).not.toContain(fragment.uuid as string)
    } finally { await e.cleanup() }
  })

  test.each(['part', 'item', 'launch', 'session', 'launch-timestamp', 'replay', 'timestamped-replay'] as const)('%s scopes cut-off reporting to applicable evidence', async scope => {
    const composition = await compose(), e = composition.e
    let r = composition.r
    try {
      await e.accept(partialReceiptText, 'alpha', scope === 'part' ? [partialReceiptText, 'later part'] : undefined)
      if (scope === 'item') await e.accept('later item')
      await e.tick(); await e.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
      appendTranscript(e.p().path, [promptEntry(partialReceiptSuffix)])
      await e.advance(DELIVERY_ROW_POLL_MS)
      const firstDiagnostics = partialLines(r).length
      if (scope === 'part' || scope === 'item') {
        appendTranscript(e.p().path, [promptEntry(partialReceiptText)])
      } else if (scope === 'launch') {
        // Same conversation, new AD launch; the old fragment precedes this send.
        e.p().row.state = 'pending'; await e.advance(DELIVERY_ROW_POLL_MS)
        e.p().row.state = 'waiting'; await e.advance(DELIVERY_ROW_POLL_MS)
      } else if (scope === 'session') {
        e.p().row.session_id = 'new-session'; await e.advance(DELIVERY_ROW_POLL_MS)
      } else if (scope === 'launch-timestamp') {
        Object.assign(e.p().row, { state: 'pending', launch_started_at: new Date(e.clock.now()).toISOString() })
        await e.advance(DELIVERY_ROW_POLL_MS)
        e.p().row.state = 'waiting'; delete e.p().row.launch_started_at
        await e.advance(DELIVERY_ROW_POLL_MS)
      } else {
        if (scope === 'timestamped-replay') Object.assign(e.p().row, { state: 'pending', launch_started_at: new Date(e.clock.now()).toISOString() })
        await e.restartServer() // Evidence is rebuilt from journal + transcript.
        r = await composition.resetReporting()
        if (scope === 'timestamped-replay') {
          await e.tick()
          e.p().row.state = 'waiting'; delete e.p().row.launch_started_at
          await e.advance(DELIVERY_ROW_POLL_MS)
        }
      }
      await e.until(() => e.records().some(record => record.kind === 'noticed'))
      await e.advance(DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS - e.clock.now())
      await r.flush()
      const notices = r.h.posts(r.alpha)
      expect(notices).toHaveLength(1)
      expect(notices.map(post => /cut off/i.test(post.text))).toEqual(scope === 'replay' ? [true] : [false])
      expect(notices.filter(post => post.text.includes('*Delivery stuck*'))).toEqual([])
      expect(e.queue.openCount('alpha')).toBe(1)
      expect(e.calls.filter(call => call.verb === 'read-pane')).toEqual([])
      expect(e.errors).toEqual([])
      expect(firstDiagnostics).toBe(1)
    } finally { await e.cleanup() }
  })

  test('b.x4j replay reconstructs a partial diagnostic once while retaining the durable not-taken-in notice', async () => {
    const composition = await compose(), e = composition.e
    let r = composition.r
    try {
      await e.accept(partialReceiptText)
      await e.tick(); await e.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
      appendTranscript(e.p().path, [promptEntry(partialReceiptSuffix)])
      await e.until(() => e.records().some(record => record.kind === 'noticed'))
      await r.flush()
      expect(r.h.posts(r.alpha).map(post => post.text)).toEqual([
        formatPersonaNotice(r.config.personas[0]!, buildMessageNotTakenInNotice(r.ref(), 'interject', true)),
      ])
      expect(partialLines(r)).toHaveLength(1)
      await e.restartServer(); r = await composition.resetReporting()
      const restartAt = e.clock.now()
      await e.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
      expect(r.h.posts(r.alpha)).toEqual([])
      await e.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
      expect(e.records().filter(record => record.kind === 'noticed')).toHaveLength(1)
      expect(r.logs.filter(line => line.includes(MESSAGE_NOT_TAKEN_IN))).toEqual([])
      expect(partialLines(r)).toHaveLength(1)
      const posts = r.h.posts(r.alpha)
      expect(posts).toHaveLength(1)
      expect(posts[0]!.text).toBe(expectedStuck(r, e.queue.items('alpha')[0]!, 'not-taken-in', 'backoff', { typed: e.queue.items('alpha')[0]!.retypeCount + 1, partial: true, stallMs: DELIVERY_STUCK_AFTER_MS, ageMs: restartAt + DELIVERY_STUCK_AFTER_MS - e.queue.items('alpha')[0]!.accepted.received_at }))
      await e.advance(DELIVERY_STUCK_AFTER_MS * 2); await r.flush()
      expect(r.h.posts(r.alpha)).toHaveLength(1)
    } finally { await e.cleanup() }
  })
})

test.each([false, true])('b.eh9 an aged head reports one Stall across working and receipt waits (gone prior session: %p)', async gonePrior => {
  let r: DeliveryNoticeHarness | undefined
  const e = await makeEngineHarness({ onEvent: event => r?.reporting.engineEvent(event) })
  try {
    r = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock }); runs.push(r)
    const p = e.p()
    if (gonePrior) p.row.prior_sessions = [{ recorded_at: '2026-05-24T12:00:00Z', jsonl_path: join(e.root, 'gone-prior.jsonl'), session_id: 'gone-prior' }]
    p.autoReceipt = false; p.row.state = 'working'
    const item = await e.accept('hello from slack')
    e.engine.wake('alpha')
    await e.advance(DELIVERY_STUCK_AFTER_MS - 1); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([])
    await e.advance(1 + DELIVERY_ROW_POLL_MS); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.alpha)[0]!.text).toContain(item.accepted.ts)
    const before = e.events.length
    p.row.state = 'waiting'
    await e.until(() => e.keyCalls().some(call => call.params.key === 'Enter'))
    await e.advance(4_000); await r.flush()
    const waits = e.events.slice(before).filter(event => event.type === 'waiting')
    expect(waits.at(-1)?.status?.ageMs).toBeGreaterThan(DELIVERY_STUCK_AFTER_MS)
    expect([...new Set(waits.map(event => event.reason))]).toEqual(['receipt'])
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.logs.filter(line => line.includes('delivery-stuck'))).toHaveLength(1)
    appendTranscript(p.path, [promptEntry('hello from slack')])
    await e.until(() => e.queue.items('alpha').find(i => i.accepted.seq === item.accepted.seq)?.delivered === true, 60_000)
    expect({ textSends: e.textCalls().length, retyped: e.events.filter(event => event.type === 'retyped').length }).toEqual({ textSends: 1, retyped: 0 })
    expect(e.errors).toEqual([])
  } finally { await e.cleanup() }
})

test('emptying the queue ends the waiting episode before new accepted work arrives', async () => {
  const r = await run(), item = await r.accept()
  Object.assign(r.states.get(r.alpha)!, { latched: true })
  r.waiting(item, 'held'); await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(1)
  await r.complete(item)
  expect(r.queue.openCount(r.alpha)).toBe(0)
  const next = await r.accept({ key: { chat_id: 'C0SOURCE1', ts: 'later' } })
  r.waiting(next, 'held'); await r.flush()
  expect(r.h.posts(r.alpha)).toHaveLength(2)
  expect(r.h.posts(r.beta)).toEqual([])
})

describe('b.vki storage-warning recovery through real intake and Slack destination', () => {
  const storageRuns: StorageNoticeHarness[] = []
  async function storage(options: Parameters<typeof makeStorageNoticeHarness>[0] = {}) {
    const r = await makeStorageNoticeHarness(options); storageRuns.push(r); return r
  }
  afterEach(async () => {
    for (const r of storageRuns.splice(0)) {
      try {
        for (const stub of r.h.stubs.values()) {
          expect(stub.calls.delete).toEqual([])
          expect(stub.calls.apiCall.filter(call => call.method === 'chat.delete')).toEqual([])
        }
      } finally { await r.cleanup() }
    }
  })
  const warningTs = '1800000000.000001', noticeDm = 'D0NOTICE1'
  const edited = { edited: { ts: '1700000001.000001' } }
  function warning(r: StorageNoticeHarness) {
    return formatPersonaNotice(r.config.personas[0]!, buildMessageNotSavedNotice(r.ref(), 'U0SENDER1'))
  }
  function noticeText(args: object): string | undefined {
    return 'text' in args && typeof args.text === 'string' ? args.text : undefined
  }
  function recovered(r: StorageNoticeHarness, args: object) {
    expect(noticeText(args)).toBe(formatPersonaNotice(r.config.personas[0]!, buildMessageSavedAfterRetryNotice(r.ref(), 'U0SENDER1')))
  }
  function recoveryLines(r: StorageNoticeHarness) {
    return r.logs.filter(line => line.includes(' recovery='))
  }
  function destinationLines(r: StorageNoticeHarness) {
    const lines = r.h.logs.filter(line => line.includes(`${PERSONA_DESTINATION_FAILED}:`))
    return { failed: lines.filter(line => !line.includes(': cleared:')), cleared: lines.filter(line => line.includes(': cleared:')) }
  }
  function recoveryLine(r: StorageNoticeHarness, operation: 'edit' | 'correction', result: NoticeCorrectionOutcome, editedTs?: string) {
    const { channel, ts } = r.event
    if (typeof channel !== 'string' || typeof ts !== 'string') throw new Error('storage notice fixture requires a channel and timestamp')
    const identity: SlackKey = { chat_id: channel, ts, ...(editedTs === undefined ? {} : { edited_ts: editedTs }) }
    return buildStorageNoticeRecoveryLine(r.ref(), identity, operation, result)
  }
  async function fail(r: StorageNoticeHarness, overrides: Record<string, unknown> = {}) {
    r.failStores(); await r.receive(overrides)
    expect(r.acks).toEqual([])
    expect(r.queue.items(r.alpha)).toEqual([])
    expect(readQueue(r.root, r.alpha)).toEqual([])
    expect(r.logs.some(line => line.includes('code=ENOSPC'))).toBe(true)
  }
  async function posted(r: StorageNoticeHarness, overrides: Record<string, unknown> = {}) {
    r.h.stub(r.alpha).script.open.push(openedDm(noticeDm))
    r.h.stub(r.alpha).script.post.push({ kind: 'ok', result: { ts: warningTs } })
    await fail(r, overrides)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.posts(r.alpha)[0]!.text).toBe(warning(r))
  }
  async function closeAcceptedWork(r: StorageNoticeHarness) {
    for (const key of [r.alpha, r.beta]) for (const item of r.queue.items(key)) {
      if (!item.delivered && !item.withdrawn && !item.abandoned) {
        expect(await r.queue.abandon(key, item.accepted.seq, r.h.clock.now())).toBe('abandoned')
      }
    }
    await r.flush()
  }
  async function retry(r: StorageNoticeHarness, overrides: Record<string, unknown> = {}) {
    r.failStores(false); await r.receive(overrides)
    expect(r.acks).toHaveLength(1)
    expect(r.acks[0]!.records.filter(record => record.kind === 'accepted')).toHaveLength(1)
    expect(r.queue.items(r.alpha)).toHaveLength(1)
    expect(r.queue.items(r.alpha)[0]!.fixed).toBeDefined()
    // Slack redelivery must neither append another acceptance nor repeat recovery.
    await r.receive(overrides)
    expect(r.acks).toHaveLength(2)
    expect(readQueue(r.root, r.alpha).filter(record => record.kind === 'accepted')).toHaveLength(1)
  }

  test.each([
    ['strict original', 'strict', {}], ['strict edit', 'strict', edited],
    ['open original', 'open', {}], ['open edit', 'open', edited],
  ] as const)('pending DM, %s: exact durable retry cancels at the post boundary', async (_label, channel_mode, edit) => {
    const r = await storage({ channel_mode }), opening = r.hold('open')
    await fail(r, edit)
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(1)
    expect(r.h.totalPosts()).toBe(0)
    await retry(r, edit) // Must finish even though Slack has not answered open.
    opening.settle(openedDm(noticeDm)); await r.flush()
    expect(r.h.totalPosts()).toBe(0)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.h.stub(r.beta).callLog).toEqual([])
    expect(nonStallTimers(r)).toEqual([])
  })

  test.each(['dm', 'channel'] as const)('posted to %s: arbitrarily late exact retry edits that warning once', async destination => {
    const r = await storage({ destination })
    await posted(r, edited)
    // A scenario horizon, not a retry deadline: no source timeout is assumed.
    await r.h.clock.advance(90 * 24 * 60 * 60 * 1000)
    await retry(r, edited)
    const updates = r.h.stub(r.alpha).calls.update
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ channel: destination === 'dm' ? noticeDm : 'C0NOTICE1', ts: warningTs })
    recovered(r, updates[0]!)
    expectNoMetadata(updates[0]!)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.stub(r.beta).callLog).toEqual([])
    expect(recoveryLines(r)).toEqual([recoveryLine(r, 'edit', { outcome: 'success' }, edited.edited.ts)])
    expect(nonStallTimers(r)).toEqual([])
  })

  test('retry while chat.postMessage is in flight waits for its identity, then edits once', async () => {
    const r = await storage({ destination: 'channel' }), posting = r.hold('post')
    await fail(r)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    await retry(r)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    posting.settle({ kind: 'ok', result: { ts: warningTs } }); await r.flush()
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update[0]).toMatchObject({ channel: 'C0NOTICE1', ts: warningTs })
    recovered(r, r.h.stub(r.alpha).calls.update[0]!)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
  })

  test.each([
    ['dm', false], ['channel', false], ['dm', true], ['channel', true],
  ] as const)('edit failure at %s: one correction in the original place, log both outcomes (correction fails=%p)', async (destination, correctionFails) => {
    const r = await storage({ destination })
    await posted(r)
    r.h.stub(r.alpha).script.update.push({ kind: 'platform', error: 'cant_update_message' })
    if (correctionFails) r.h.stub(r.alpha).script.post.push({ kind: 'platform', error: 'not_in_channel' })
    // The correction belongs to the old post even if the current destination changed.
    r.h.personas[0] = { ...r.h.personas[0]!, permission_prompts: 'C0MOVED01', dm: { enabled: true, contact: 'U0MOVED01' } }
    await retry(r)
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update[0]).toMatchObject({ channel: destination === 'dm' ? noticeDm : 'C0NOTICE1', ts: warningTs })
    expectNoMetadata(r.h.stub(r.alpha).calls.update[0]!)
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    const correction = r.h.stub(r.alpha).calls.postMessage[1]!
    expect(correction.channel).toBe(r.h.posts(r.alpha)[0]!.channel)
    expect(correction.thread_ts).toBe(r.h.stub(r.alpha).calls.postMessage[0]!.thread_ts)
    recovered(r, correction)
    // The fallback is a Server Post: the marker rides in its one request.
    expect(correction).toEqual(noticePost(r.h.posts(r.alpha)[0]!.channel, noticeText(correction)!))
    expect(noticeText(correction)!.length).toBeLessThan(warning(r).length)
    expect(recoveryLines(r)).toEqual([
      expect.stringContaining(recoveryLine(r, 'edit', { outcome: 'failed', reason: '' })),
      correctionFails ? expect.stringContaining(recoveryLine(r, 'correction', { outcome: 'failed', reason: '' })) : recoveryLine(r, 'correction', { outcome: 'success' }),
    ])
    expect(recoveryLines(r)[0]).toContain('reason=cant_update_message')
    if (correctionFails) expect(recoveryLines(r)[1]).toContain('reason=not_in_channel')
    await closeAcceptedWork(r)
    await r.h.clock.advance(90 * 24 * 60 * 60 * 1000)
    await r.receive()
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(r.h.stub(r.beta).callLog).toEqual([])
    expect(r.h.clock.pendingCount()).toBe(0)
  })

  const unrelated = [
    ['another edit', { edited: { ts: '1700000002.000001' } }],
    ['unedited original', { edited: undefined }],
    ['another timestamp', { ts: '1700000000.000002' }],
    ['another chat', { channel: 'C0OTHER01' }],
  ] as const
  test.each(unrelated)('pending edited warning survives a successful store of %s', async (_label, other) => {
    const r = await storage(), opening = r.hold('open')
    await fail(r, edited)
    r.failStores(false); await r.receive({ ...edited, ...other })
    expect(r.acks).toHaveLength(1)
    expect(r.queue.items(r.alpha)).toHaveLength(1)
    opening.settle(openedDm(noticeDm)); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([noticePost(noticeDm, warning(r))])
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
  })
  test.each(unrelated)('posted edited warning survives %s, then the exact edit still corrects it', async (_label, other) => {
    const r = await storage()
    await posted(r, edited)
    r.failStores(false); await r.receive({ ...edited, ...other })
    expect(r.acks).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    await r.receive(edited)
    expect(r.queue.items(r.alpha)).toHaveLength(2)
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update[0]).toMatchObject({ channel: noticeDm, ts: warningTs })
    recovered(r, r.h.stub(r.alpha).calls.update[0]!)
  })

  test.each(['other persona', 'interject', 'cron'] as const)('%s storage cannot recover or forget the posted Slack failure', async source => {
    const r = await storage()
    await posted(r)
    r.failStores(false)
    if (source === 'other persona') {
      await r.receive({}, r.beta)
      const accepted = readQueue(r.root, r.beta).filter(record => record.kind === 'accepted')
      expect(accepted).toEqual([expect.objectContaining({ source: 'slack', key: { chat_id: r.event.channel, ts: r.event.ts } })])
      expect(r.acks).toEqual([{ key: r.beta, records: expect.arrayContaining(accepted) }])
      expect(accepted).toEqual(r.queue.items(r.beta).map(item => item.accepted))
      expect(r.queue.items(r.alpha)).toEqual([])
      expect(readQueue(r.root, r.alpha)).toEqual([])
    } else expect((await r.queue.accept(r.alpha, injectedInput({ source, sender: source }))).status).toBe('accepted')
    await r.flush()
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    await r.receive()
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update[0]).toMatchObject({ channel: noticeDm, ts: warningTs })
  })

  test('persistent disk failures retain one unchanged warning, no ack or durable acceptance, and count every failure', async () => {
    const r = await storage()
    await posted(r)
    await r.receive(); await r.receive()
    await r.h.clock.advance(90 * 24 * 60 * 60 * 1000)
    await r.receive()
    expect(r.h.posts(r.alpha)).toEqual([noticePost(noticeDm, warning(r))])
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.acks).toEqual([])
    expect(r.queue.items(r.alpha)).toEqual([])
    expect(readQueue(r.root, r.alpha)).toEqual([])
    expect(r.logs.filter(line => line.includes('code=ENOSPC')).map(line => line.match(/count=(\d+)/)?.[1])).toEqual(['1', '2', '3', '4'])
    expect(r.h.clock.pendingCount()).toBe(0)
  })

  test('edit and fallback each time out once without blocking intake; late answers cannot restart correction', async () => {
    const r = await storage({ destination: 'channel' })
    await posted(r)
    const editing = r.hold('update'), correcting = r.hold('post')
    await retry(r)
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(nonStallTimers(r).map(timer => timer.delayMs)).toEqual([NOTICE_CORRECTION_TIMEOUT_MS])
    await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS - 1)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(recoveryLines(r)).toEqual([])
    await r.h.clock.advance(1)
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    recovered(r, r.h.stub(r.alpha).calls.postMessage[1]!)
    expect(r.h.stub(r.alpha).calls.postMessage[1]!.channel).toBe('C0NOTICE1')
    const editTimeout = recoveryLine(r, 'edit', { outcome: 'failed', reason: 'timeout' })
    expect(recoveryLines(r)).toEqual([editTimeout])
    expect(nonStallTimers(r).map(timer => timer.delayMs)).toEqual([NOTICE_CORRECTION_TIMEOUT_MS])
    await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS - 1)
    expect(recoveryLines(r)).toEqual([editTimeout])
    await r.h.clock.advance(1)
    const outcomes = [editTimeout, recoveryLine(r, 'correction', { outcome: 'unknown', reason: 'timeout' })]
    expect(recoveryLines(r)).toEqual(outcomes)
    expect(nonStallTimers(r)).toEqual([])
    // A late rejection and a late success are both observed but do not alter the bounded result.
    editing.settle({ kind: 'platform', error: 'cant_update_message' })
    correcting.settle(); await r.flush()
    await r.receive(); await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS * 2)
    expect(recoveryLines(r)).toEqual(outcomes)
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)
    expect(nonStallTimers(r)).toEqual([])
  })

  test('a posted warning without a Slack timestamp falls back once to the original destination', async () => {
    const r = await storage({ destination: 'channel' })
    r.h.stub(r.alpha).script.post.push({ kind: 'ok', result: { ts: undefined } })
    await fail(r)
    await retry(r)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    expect(r.h.posts(r.alpha)[1]!.channel).toBe('C0NOTICE1')
    recovered(r, r.h.stub(r.alpha).calls.postMessage[1]!)
    expect(r.h.stub(r.alpha).calls.postMessage[1]!.metadata).toEqual(SERVER_POST_METADATA)
    expect(recoveryLines(r)).toEqual([
      recoveryLine(r, 'edit', { outcome: 'failed', reason: 'missing_message_ts' }),
      recoveryLine(r, 'correction', { outcome: 'success' }),
    ])
    expect(nonStallTimers(r)).toEqual([])
  })

  test('b.sh3 an unknown storage warning retains its original DM for one distinct recovery, never replaying the warning', async () => {
    const own = makeRecordingOwnPostObserver(), r = await storage({ ownPosts: own.observer })
    r.h.stub(r.alpha).script.open.push(openedDm(noticeDm))
    r.h.stub(r.alpha).script.post.push({ kind: 'timeout' })
    await fail(r)
    const original = warning(r)
    r.h.personas[0] = { ...r.h.personas[0]!, permission_prompts: 'C0MOVED01', dm: { enabled: true, contact: 'U0MOVED01' } }
    await retry(r)
    await closeAcceptedWork(r)
    await r.h.clock.advance(600_000)
    await r.receive(); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    expect(r.h.posts(r.alpha)[0]).toEqual(noticePost(noticeDm, original))
    expect(r.h.posts(r.alpha)[1]!.channel).toBe(noticeDm)
    recovered(r, r.h.stub(r.alpha).calls.postMessage[1]!)
    expect(r.h.posts(r.alpha).filter(post => post.text === original)).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(1)
    expect(r.h.stub(r.beta).callLog).toEqual([])
    expect(own.calls.filter(c => c.kind === 'end').map(c => c.answer.kind)).toEqual(['no-answer', 'confirmed'])
    expect(recoveryLines(r)).toEqual([
      recoveryLine(r, 'edit', { outcome: 'failed', reason: 'missing_message_ts' }),
      recoveryLine(r, 'correction', { outcome: 'success' }),
    ])
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)
    expect(r.h.clock.pendingCount()).toBe(0)
  })

  test.each([false, true])('exact retry removes a destination-held warning, preserving another queued notice=%p', async keepOther => {
    const r = await storage({ destination: 'channel' })
    r.h.stub(r.alpha).script.post.push({ kind: 'platform', error: 'not_in_channel' })
    await fail(r)
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(1)
    expect(destinationLines(r).failed).toHaveLength(1)
    expect(destinationLines(r).cleared).toEqual([])
    const other = buildMessagesWaitingNotice(r.ref(), 1, 0, 'down')
    if (keepOther) await r.h.notifier.notify(r.alpha, other)
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(keepOther ? 2 : 1)
    await retry(r)
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(keepOther ? 1 : 0)
    expect(nonStallTimers(r)).toHaveLength(keepOther ? 1 : 0)
    if (keepOther) {
      await r.h.clock.runNext()
      expect(r.h.posts(r.alpha)[1]).toEqual(noticePost('C0NOTICE1', formatPersonaNotice(r.config.personas[0]!, other)))
    }
    await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS * 2)
    expect(r.h.posts(r.alpha)).toHaveLength(keepOther ? 2 : 1)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(recoveryLines(r)).toEqual([])
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)
    expect(nonStallTimers(r)).toEqual([])
    expect(destinationLines(r).failed).toHaveLength(1)
    expect(destinationLines(r).cleared).toHaveLength(keepOther ? 1 : 0)
  })

  test.each(['success', 'failure'] as const)('b.vki F1: cancelling during a held DM retry releases a later notice before the old open returns %s', async late => {
    const r = await storage()
    r.h.stub(r.alpha).script.open.push({ kind: 'platform', error: 'missing_scope' })
    await fail(r, edited)
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(1)
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(1)
    expect(destinationLines(r).failed).toHaveLength(1)
    expect(destinationLines(r).cleared).toEqual([])

    const opening = r.hold('open')
    await r.h.clock.runNext()
    // Cancellation must happen DURING the retry, after its second open began.
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(2)
    expect(opening.settled).toBe(false)
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(1)
    expect(r.h.totalPosts()).toBe(0)
    await retry(r, edited)
    const { channel, ts } = r.event
    if (typeof channel !== 'string' || typeof ts !== 'string') throw new Error('storage notice fixture requires a channel and timestamp')
    expect(r.queue.items(r.alpha)[0]!.accepted.key).toEqual({
      chat_id: channel, ts, edited_ts: edited.edited.ts,
    })
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)

    r.h.personas[0] = { ...r.h.personas[0]!, permission_prompts: 'C0FIXED01' }
    const other = buildMessagesWaitingNotice(r.ref(), 1, 0, 'down')
    r.waiting(r.queue.items(r.alpha)[0]!, 'state', { row: 'ended' })
    await r.flush()
    // The fake clock runs an already-due retry after 1 ms. Do not advance to
    // an open timeout: abort itself must release this persona's drain.
    await r.h.clock.advance(1)
    expect(opening.settled).toBe(false)
    const expectedPosts = [noticePost('C0FIXED01', formatPersonaNotice(r.h.personas[0]!, other))]
    expect(r.h.posts(r.alpha)).toEqual(expectedPosts)
    expect(r.h.hold.view(r.alpha)).toEqual({ held: false, heldNotices: 0, nextDueAt: undefined })
    const destinationOutcomes = destinationLines(r)
    expect(destinationOutcomes.failed).toHaveLength(1)
    expect(destinationOutcomes.cleared).toHaveLength(1)

    opening.settle(late === 'success' ? openedDm(noticeDm) : { kind: 'platform', error: 'missing_scope' })
    await r.flush()
    // Reviewer probe's horizon: a late answer cannot revive the warning,
    // start a correction, reopen the hold or schedule another retry.
    await r.h.clock.advance(3_600_000)
    expect(r.h.posts(r.alpha)).toEqual(expectedPosts)
    expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(2)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.h.stub(r.beta).callLog).toEqual([])
    expect(recoveryLines(r)).toEqual([])
    expect(destinationLines(r)).toEqual(destinationOutcomes)
    expect(r.h.hold.view(r.alpha)).toEqual({ held: false, heldNotices: 0, nextDueAt: undefined })
    expect(r.h.clock.pendingCount()).toBe(0)
  })

  test('a warning post failing after the durable retry is not enqueued for destination retry', async () => {
    const r = await storage({ destination: 'channel' }), posting = r.hold('post')
    await fail(r)
    await retry(r)
    posting.settle({ kind: 'platform', error: 'not_in_channel' }); await r.flush()
    expect(r.h.hold.view(r.alpha).heldNotices).toBe(0)
    expect(nonStallTimers(r)).toEqual([])
    await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS * 2)
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(recoveryLines(r)).toEqual([])
  })

  test.each(['open', 'post', 'update', 'correction'] as const)('shutdown during %s invalidates late Slack responses and clears correction timers', async stage => {
    const r = await storage({ destination: stage === 'open' ? 'dm' : 'channel' })
    if (stage === 'update' || stage === 'correction') await posted(r)
    const pending = r.hold(stage === 'correction' ? 'post' : stage)
    if (stage === 'correction') r.h.stub(r.alpha).script.update.push({ kind: 'platform', error: 'cant_update_message' })
    if (stage === 'open' || stage === 'post') await fail(r)
    else await retry(r) // Recovery ended the episode; shutdown must still forget its retained identity.
    r.rig.episodes.close()
    const calls = [...r.captured().calls], outcomes = [...recoveryLines(r)]
    expect(r.h.clock.pendingCount()).toBe(0)
    pending.settle(stage === 'open' ? openedDm(noticeDm) : stage === 'post'
      ? { kind: 'ok', result: { ts: warningTs } }
      : { kind: 'platform', error: 'not_in_channel' })
    await r.flush()
    r.failStores(false); await r.receive()
    await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS * 2)
    expect(r.captured().calls).toEqual(calls)
    expect(recoveryLines(r)).toEqual(outcomes)
    expect(r.h.clock.pendingCount()).toBe(0)
  })

  test('teardown cancels an open-DM warning and preserves another persona\'s already-retained warning for exact recovery', async () => {
    const r = await storage(), opening = r.hold('open')
    await fail(r)
    const betaDm = 'D0BETA001', betaTs = '1800000000.000002'
    r.h.stub(r.beta).script.open.push(openedDm(betaDm))
    r.h.stub(r.beta).script.post.push({ kind: 'ok', result: { ts: betaTs } })
    await r.receive(edited, r.beta)
    expect(r.acks).toEqual([])
    expect(readQueue(r.root, r.beta)).toEqual([])
    expect(r.h.posts(r.beta)).toEqual([noticePost(betaDm,
      formatPersonaNotice(r.config.personas[1]!, buildMessageNotSavedNotice(r.ref(r.beta), 'U0SENDER1')))])
    expect(opening.settled).toBe(false)
    // Both warning registrations exist before only alpha is forgotten.
    r.forget()
    r.failStores(false)
    await r.receive(edited, r.beta)
    await r.receive(edited, r.beta)
    expect(readQueue(r.root, r.beta).filter(record => record.kind === 'accepted')).toEqual([
      expect.objectContaining({ source: 'slack', key: { chat_id: r.event.channel, ts: r.event.ts, edited_ts: edited.edited.ts } }),
    ])
    expect(r.queue.items(r.alpha)).toEqual([])
    const betaUpdates = [{ channel: betaDm, ts: betaTs,
      text: formatPersonaNotice(r.config.personas[1]!, buildMessageSavedAfterRetryNotice(r.ref(r.beta), 'U0SENDER1')) }]
    expect(r.h.stub(r.beta).calls.update).toEqual(betaUpdates)
    opening.settle(openedDm(noticeDm)); await r.flush()
    expect(r.h.posts(r.alpha)).toEqual([])
    expect(r.h.stub(r.alpha).calls.update).toEqual([])
    expect(r.h.posts(r.beta)).toHaveLength(1)
    expect(r.h.stub(r.beta).calls.update).toEqual(betaUpdates)
    expect(nonStallTimers(r)).toEqual([])
  })

  test('teardown forgets the old posted warning; re-added persona corrects only its new warning', async () => {
    const r = await storage({ destination: 'channel' }), newTs = '1800000000.000002'
    await posted(r)
    r.forget()
    r.h.stub(r.alpha).script.post.push({ kind: 'ok', result: { ts: newTs } })
    await r.receive()
    expect(r.h.posts(r.alpha)).toHaveLength(2)
    await retry(r)
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    expect(r.h.stub(r.alpha).calls.update[0]).toMatchObject({ channel: 'C0NOTICE1', ts: newTs })
    expect(nonStallTimers(r)).toEqual([])
  })

  test('teardown while an edit is in flight prevents its late failure posting a correction', async () => {
    const r = await storage({ destination: 'channel' })
    await posted(r)
    const editing = r.hold('update')
    await retry(r)
    expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
    r.forget()
    editing.settle({ kind: 'platform', error: 'cant_update_message' }); await r.flush()
    expect(r.h.posts(r.alpha)).toHaveLength(1)
    expect(r.h.clock.pendingCount()).toBe(0)
  })

  // Ruling 3 of fix Task t2.yiv.5c.zc: the same exact-message tracking through the branch's own posts and Post Holds.
  describe('composed with own posts and Post Holds', () => {
    const IDS = STORAGE_NOTICE_IDS
    /** The fixture message as an unmentioned reply in the earlier root, held while P's own post there is pending. */
    const reply = (r: StorageNoticeHarness, ts?: string) => ({ thread_ts: IDS.root, text: r.body, ...(ts === undefined ? {} : { ts }) })
    /** P's own post into the earlier root through the real owner, its Slack answer never given. */
    async function pendingPost(r: StorageNoticeHarness) {
      const started = r.observer.start(r.alpha, 'text', { channel: IDS.source, parent: IDS.root }, { kind: 'text', text: 'posted before Slack answers' })
      if (!started?.ready) throw new Error('fixture own post was not started')
      await started.ready
      expect(r.threads!.memory.view(r.alpha, IDS.source, IDS.root)).toBe('not-joined')
    }
    const holds = (r: StorageNoticeHarness): unknown[][] => r.queue.items(r.alpha).map(item => [item.accepted.ts, item.hold?.kind, item.hold?.state])
    /** Flush both fake clocks until `done` holds: real Thread Memory appends settle over several turns. */
    async function until(r: StorageNoticeHarness, done: () => boolean) {
      for (let turn = 0; turn < 50 && !done(); turn++) { await r.flush(); await r.threads?.clock.flush() }
      expect(done()).toBe(true)
    }
    const correctionText = (r: StorageNoticeHarness) => formatPersonaNotice(r.config.personas[0]!, buildMessageSavedAfterRetryNotice(r.ref(), IDS.sender))
    const editFailed = (r: StorageNoticeHarness) => expect.stringContaining(recoveryLine(r, 'edit', { outcome: 'failed', reason: '' }))
    /** A warning posted to the channel destination, then an edit Slack will refuse: the exact save's
     * correction falls back to a same-place post, whose Slack answer the caller scripts next. */
    async function failedEdit(options: Parameters<typeof storage>[0] = {}) {
      const r = await storage({ destination: 'channel', ...options })
      r.h.stub(r.alpha).script.post.push({ kind: 'ok', result: { ts: IDS.warningTs } })
      await fail(r)
      r.h.stub(r.alpha).script.update.push({ kind: 'platform', error: 'cant_update_message' })
      return r
    }

    test('a pending warning is dropped, never posted, when its exact message is saved as a Post Hold', async () => {
      const r = await storage({ threads: true }), opening = r.hold('open')
      await pendingPost(r)
      await fail(r, reply(r))
      expect(r.h.stub(r.alpha).calls.conversationsOpen).toHaveLength(1)
      r.failStores(false); await r.receive(reply(r))
      expect(r.acks).toHaveLength(1)
      expect(holds(r)).toEqual([[IDS.ts, 'post', 'unresolved']])
      opening.settle(openedDm(noticeDm)); await r.flush()
      expect(r.h.totalPosts()).toBe(0)
      expect(r.h.stub(r.alpha).calls.update).toEqual([])
      expect(recoveryLines(r)).toEqual([])
    })

    test('a warning waiting for its own-post intent is dropped when its exact message is saved meanwhile; its operation ends unposted', async () => {
      const intent = holdOwnPostReady(), recording = makeRecordingOwnPostObserver([{ ready: intent.ready }])
      const r = await storage({ destination: 'channel', ownPosts: recording.observer })
      await fail(r)
      expect(recording.calls).toEqual([expect.objectContaining({ kind: 'start', key: r.alpha, surface: 'notice', target: { channel: IDS.notice } })])
      await retry(r)
      intent.resolve(); await r.flush()
      expect(r.h.totalPosts()).toBe(0)
      expect(r.h.stub(r.alpha).calls.update).toEqual([])
      const operation = recording.calls[0]!.kind === 'start' ? recording.calls[0]!.operation : undefined
      expect(recording.calls.slice(1)).toEqual([{ kind: 'end', operation, answer: { kind: 'failed', code: OWN_POST_CANCELLED } }])
      expect(recoveryLines(r)).toEqual([])
    })

    test.each(['answered', 'answered after its bound', 'torn down during its intent'] as const)('an edit failure\'s same-place correction is an own-post operation of the warning\'s kind, ended by Slack\'s answer: %s', async scenario => {
      const intent = holdOwnPostReady()
      const recording = makeRecordingOwnPostObserver([{}, scenario === 'torn down during its intent' ? { ready: intent.ready } : {}])
      const r = await failedEdit({ ownPosts: recording.observer }), correcting = r.hold('post')
      const web = r.h.stub(r.alpha).web, original = web.chat.postMessage, atCall: string[][] = []
      web.chat.postMessage = ((...args: Parameters<typeof original>) => {
        atCall.push(recording.calls.map(call => call.kind)); return original(...args)
      }) as typeof original
      await retry(r)
      // The warning's own operation, then the correction's, started before its Slack call.
      expect(recording.calls.slice(0, 3)).toEqual([
        expect.objectContaining({ kind: 'start', surface: 'notice', target: { channel: IDS.notice }, content: { kind: 'text', text: warning(r) } }),
        expect.objectContaining({ kind: 'end', answer: expect.objectContaining({ kind: 'confirmed', ts: IDS.warningTs }) }),
        expect.objectContaining({ kind: 'start', key: r.alpha, surface: 'notice', target: { channel: IDS.notice }, content: { kind: 'text', text: correctionText(r) } }),
      ])
      const correction = recording.calls[2]!.kind === 'start' ? recording.calls[2]!.operation : undefined
      if (scenario === 'torn down during its intent') {
        r.forget(); intent.resolve(); await r.flush()
        expect(atCall).toEqual([])
        expect(r.h.posts(r.alpha)).toHaveLength(1)
        expect(recording.calls.slice(3)).toEqual([{ kind: 'end', operation: correction, answer: { kind: 'failed', code: OWN_POST_CANCELLED } }])
        expect(recoveryLines(r)).toEqual([editFailed(r)])
        return
      }
      expect(atCall).toEqual([['start', 'end', 'start']])
      if (scenario === 'answered after its bound') {
        await r.h.clock.advance(NOTICE_CORRECTION_TIMEOUT_MS)
        expect(recoveryLines(r)).toEqual([editFailed(r), recoveryLine(r, 'correction', { outcome: 'unknown', reason: 'timeout' })])
        expect(recording.calls).toHaveLength(3)
      }
      correcting.settle({ kind: 'ok', result: { ts: IDS.correctionTs } }); await r.flush()
      expect(recording.calls.slice(3)).toEqual([{ kind: 'end', operation: correction, answer: expect.objectContaining({ kind: 'confirmed', channel: IDS.notice, ts: IDS.correctionTs }) }])
      expect(recoveryLines(r)).toEqual([editFailed(r), scenario === 'answered'
        ? recoveryLine(r, 'correction', { outcome: 'success' }) : recoveryLine(r, 'correction', { outcome: 'unknown', reason: 'timeout' })])
      expect(r.h.posts(r.alpha)).toHaveLength(2)
      expect(nonStallTimers(r)).toEqual([])
    })

    // Slack's refusal ends the correction's operation as a failed post, and no fault in its own
    // bookkeeping (on the second operation) changes the correction or its log (SR-3.2.5).
    test.each(['control', 'refused by Slack', 'start throws', 'ready rejects', 'end throws'] as const)('the correction\'s own operation, %s: one start, then one end with Slack\'s own answer, and the control\'s post and log unless Slack refused it', async scenario => {
      const fault = new Error('injected own-post bookkeeping fault'), ready = holdOwnPostReady()
      const correctionStep: OwnPostStep = scenario === 'start throws' ? { throwStart: fault } : scenario === 'end throws' ? { throwEnd: fault }
        : scenario === 'ready rejects' ? { ready: ready.ready } : {}
      const recording = makeRecordingOwnPostObserver([{}, correctionStep])
      const r = await failedEdit({ ownPosts: recording.observer })
      r.h.stub(r.alpha).script.post.push(scenario === 'refused by Slack' ? { kind: 'platform', error: 'is_archived' } : { kind: 'ok', result: { ts: IDS.correctionTs } })
      await retry(r)
      if (scenario === 'ready rejects') {
        // The correction waits for its intent; a failed intent save must not stop it.
        expect(r.h.posts(r.alpha)).toHaveLength(1)
        ready.reject(fault); await r.flush()
      }
      expect(r.h.posts(r.alpha)).toEqual([{ channel: IDS.notice, text: warning(r), metadata: SERVER_POST_METADATA }, { channel: IDS.notice, text: correctionText(r), metadata: SERVER_POST_METADATA }])
      expect(recoveryLines(r)).toEqual([editFailed(r), scenario === 'refused by Slack'
        ? expect.stringContaining(recoveryLine(r, 'correction', { outcome: 'failed', reason: '' })) : recoveryLine(r, 'correction', { outcome: 'success' })])
      if (scenario === 'refused by Slack') expect(recoveryLines(r)[1]).toContain('reason=is_archived')
      const [, , start, ...ends] = recording.calls
      expect(start).toMatchObject({ kind: 'start', key: r.alpha, surface: 'notice', target: { channel: IDS.notice }, content: { kind: 'text', text: correctionText(r) } })
      // A throwing start leaves no operation to end; the observer still hears Slack's answer once.
      const operation = start?.kind === 'start' ? start.operation : undefined
      expect(operation === undefined).toBe(scenario === 'start throws')
      expect(ends).toEqual([{ kind: 'end', operation, answer: scenario === 'refused by Slack'
        ? { kind: 'failed', code: 'is_archived' } : expect.objectContaining({ kind: 'confirmed', channel: IDS.notice, ts: IDS.correctionTs }) }])
      expect(nonStallTimers(r)).toEqual([])
    })

    test('in a thread_hybrid notice channel the correction is P\'s own post there: a reply racing it is held, released via thread once Slack confirms it, and a later reply needs no hold', async () => {
      const r = await failedEdit({ threads: true, noticeDelivery: 'thread_hybrid' })
      // The real owner keeps the warning's intent before posting it, and its confirmation joins the warning's thread.
      await until(r, () => r.h.posts(r.alpha).length === 1 && r.threads!.memory.view(r.alpha, IDS.notice, IDS.warningTs) === 'joined')
      const correcting = r.hold('post')
      await retry(r)
      await until(r, () => r.h.posts(r.alpha).length === 2)
      expect(r.h.posts(r.alpha)[1]).toEqual({ channel: IDS.notice, text: correctionText(r), metadata: SERVER_POST_METADATA })
      // A reply in the correction's thread, before Slack has answered the correction.
      const inThread = (ts: string) => ({ channel: IDS.notice, thread_ts: IDS.correctionTs, ts, text: r.body })
      await r.receive(inThread(IDS.replyTs))
      expect(r.acks).toHaveLength(3)
      expect(holds(r)).toEqual([[IDS.ts, undefined, undefined], [IDS.replyTs, 'post', 'unresolved']])
      expect(r.threads!.memory.view(r.alpha, IDS.notice, IDS.correctionTs)).toBe('not-joined')
      correcting.settle({ kind: 'ok', result: { ts: IDS.correctionTs } })
      await until(r, () => holds(r)[1]![2] === 'released')
      expect(r.threads!.memory.view(r.alpha, IDS.notice, IDS.correctionTs)).toBe('joined')
      expect(r.queue.items(r.alpha)[1]!.accepted.via).toBe('thread')
      await r.receive(inThread(IDS.laterReplyTs))
      expect(r.acks).toHaveLength(4)
      expect(holds(r).at(-1)).toEqual([IDS.laterReplyTs, undefined, undefined])
      expect(r.queue.items(r.alpha).at(-1)!.accepted.via).toBe('thread')
      expect(recoveryLines(r)).toEqual([editFailed(r), recoveryLine(r, 'correction', { outcome: 'success' })])
      expect(r.h.posts(r.alpha)).toHaveLength(2)
    })

    test('a posted warning is corrected once after the ack of its exact save as a Post Hold, before release; the release adds nothing', async () => {
      const r = await storage({ threads: true, destination: 'channel' })
      await pendingPost(r)
      r.h.stub(r.alpha).script.post.push({ kind: 'ok', result: { ts: IDS.warningTs } })
      await fail(r, reply(r))
      expect(r.h.posts(r.alpha)).toEqual([{ channel: IDS.notice, text: warning(r), metadata: SERVER_POST_METADATA }])
      r.failStores(false); await r.receive(reply(r))
      // Nothing before the ack waits on Slack; the held save corrects after it.
      expect(r.editsAtAck).toEqual([0])
      const updates = r.h.stub(r.alpha).calls.update
      expect(updates).toEqual([expect.objectContaining({ channel: IDS.notice, ts: IDS.warningTs })])
      recovered(r, updates[0]!)
      expect(recoveryLines(r)).toEqual([recoveryLine(r, 'edit', { outcome: 'success' })])
      expect(holds(r)).toEqual([[IDS.ts, 'post', 'unresolved']])
      // A redelivery stores and corrects nothing more.
      await r.receive(reply(r))
      expect(r.acks).toHaveLength(2)
      expect(readQueue(r.root, r.alpha).filter(record => record.kind === 'accepted')).toHaveLength(1)
      // The post's answer never comes: the hold releases at its deadline, joining nothing.
      await r.threads!.clock.advance(THREAD_REPLY_HOLD_MS)
      for (let turn = 0; turn < 20 && holds(r)[0]![2] !== 'released'; turn++) await r.flush()
      expect(holds(r)).toEqual([[IDS.ts, 'post', 'released']])
      await r.flush()
      expect(r.h.stub(r.alpha).calls.update).toHaveLength(1)
      expect(r.h.posts(r.alpha)).toHaveLength(1)
      expect(recoveryLines(r)).toHaveLength(1)
    })

    test('a held save of another message corrects nothing; the exact held save corrects the posted warning once', async () => {
      const r = await storage({ threads: true })
      await pendingPost(r)
      await posted(r, reply(r))
      r.failStores(false); await r.receive(reply(r, IDS.otherTs))
      expect(holds(r)).toEqual([[IDS.otherTs, 'post', 'unresolved']])
      expect(r.h.stub(r.alpha).calls.update).toEqual([])
      await r.receive(reply(r))
      expect(r.acks).toHaveLength(2)
      expect(holds(r)).toEqual([[IDS.otherTs, 'post', 'unresolved'], [IDS.ts, 'post', 'unresolved']])
      const updates = r.h.stub(r.alpha).calls.update
      expect(updates).toEqual([expect.objectContaining({ channel: noticeDm, ts: warningTs })])
      recovered(r, updates[0]!)
      expect(r.h.posts(r.alpha)).toHaveLength(1)
    })

    test('a failed store of a mention that joins its thread posts only the ordinary warning, and its exact save corrects it', async () => {
      const r = await storage({ threads: true, destination: 'channel' })
      r.h.stub(r.alpha).script.post.push({ kind: 'ok', result: { ts: IDS.warningTs } })
      await fail(r)
      // The failed store kept no join; the warning is the plain storage warning.
      expect(r.threads!.memory.view(r.alpha, IDS.source, IDS.ts)).toBe('not-joined')
      expect(r.h.posts(r.alpha)).toEqual([{ channel: IDS.notice, text: warning(r), metadata: SERVER_POST_METADATA }])
      await retry(r)
      expect(r.queue.items(r.alpha)[0]!.accepted.thread_join).toMatchObject({ thread_ts: IDS.ts })
      expect(r.threads!.memory.view(r.alpha, IDS.source, IDS.ts)).toBe('joined')
      const updates = r.h.stub(r.alpha).calls.update
      expect(updates).toEqual([expect.objectContaining({ channel: IDS.notice, ts: IDS.warningTs })])
      recovered(r, updates[0]!)
      expect(r.h.posts(r.alpha)).toHaveLength(1)
      expect(r.logs.filter(line => line.includes(MESSAGE_NOT_SAVED))).toEqual([
        expect.stringContaining('count=1'), recoveryLine(r, 'edit', { outcome: 'success' }),
      ])
      expect(JSON.stringify(r.captured())).not.toMatch(/participation/i)
    })
  })
})
