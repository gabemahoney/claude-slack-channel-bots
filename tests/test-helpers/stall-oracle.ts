/** Real server-style notice composition for SR-16. No delivery or stall policy
 * lives here: the engine, reporter, episodes and notifier are production owners. */
import { buildAdDeliveryUnconfirmedNotice } from '../../src/ad-input-notices.ts'
import { buildCoveredDeliveryBlockedNotice, type CoveredLegacyHoldKind } from '../../src/covered-delivery.ts'
import type { SubmissionUnconfirmedFacts } from '../../src/ad-error-class.ts'
import type { GetResult } from 'agent-director'
import { makeEngineHarness, type EngineHarness } from './delivery-engine.ts'
import { makeDeliveryNoticeHarness, type DeliveryNoticeHarness } from './delivery-notices.ts'
import { createFakeClock } from './fake-clock.ts'

export async function makeStallOracleHarness(options: Parameters<typeof makeEngineHarness>[0] = {}, reporting: { messagesWaitingGracePeriod?: number } = {}) {
  let notices: DeliveryNoticeHarness | undefined
  const clock = options.clock ?? createFakeClock()
  const engine = await makeEngineHarness({ ...options, clock,
    queueOnEvent: event => { options.queueOnEvent?.(event); notices?.reporting.queueEvent(event) },
    onEvent: event => { options.onEvent?.(event); notices?.reporting.engineEvent(event) },
    onCoveredBlocked(key: string, _reason: string, legacyTs?: string, seq?: number, kind?: CoveredLegacyHoldKind) {
      const n = notices!
      void n.h.notifier.notify(key, buildCoveredDeliveryBlockedNotice(n.config.personas.find(p => p.key === key) ?? { key }, legacyTs, kind))
      // Like server.ts, mark the actual per-path posting boundary, never a
      // persona-wide hasPosted query. Optional only for failing-before runs.
      if (seq !== undefined) n.reporting.noticePosted?.(key, seq, legacyTs ? 'held-legacy' : 'covered-blocked')
    },
    onSubmissionUnconfirmed(key: string, _facts: SubmissionUnconfirmedFacts, _row: GetResult, seq?: number) {
      const n = notices!
      n.rig.episodes.begin(key, 'ad-delivery-unconfirmed')
      if (n.rig.episodes.post(key, 'ad-delivery-unconfirmed', buildAdDeliveryUnconfirmedNotice(n.config.personas.find(p => p.key === key) ?? { key })) && seq !== undefined)
        n.reporting.noticePosted?.(key, seq, 'ad-delivery-unconfirmed')
    },
  })
  async function buildNotices() {
    notices = await makeDeliveryNoticeHarness({ queue: engine.queue, clock, ...reporting, reportingStatus: key => engine.engine.reportingStatus(key) })
  }
  await buildNotices()
  return {
    e: engine, clock,
    get n() { return notices! },
    posts: (key = 'alpha') => notices!.h.posts(key),
    async advance(ms: number) { await engine.advance(ms); await notices!.flush() },
    /** All in-memory report/destination/episode/adapter state is new; the
     * queue is reopened in place on the same monotonic clock. */
    async restart(beforeCheck?: (engine: EngineHarness) => void) {
      await notices!.cleanup(); notices = undefined
      await engine.restartServer()
      await buildNotices()
      beforeCheck?.(engine)
      await engine.tick(); await notices!.flush()
    },
    async cleanup() {
      await notices!.cleanup(); notices = undefined
      await engine.cleanup()
    },
  }
}
export type StallOracleHarness = Awaited<ReturnType<typeof makeStallOracleHarness>>
