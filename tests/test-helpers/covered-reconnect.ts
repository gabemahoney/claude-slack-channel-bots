import { launchWithBusySendTiming } from '../../src/busy-send-timing.ts'
/** Execute session-manager's exact covered branch with the default conditional factory.
 * Production and this seam use the same default factory. This evaluates its actual
 * callbacks, rather than duplicating pause/lease/resume wiring in a fake.
 * Row reads and AD wrappers are injected; no process or runtime client starts.
 */
import { readFileSync } from 'node:fs'
import { PersonaEligibilityChanged } from '../../src/outage-state.ts'
import { DeliveryBudgetWait } from '../../src/delivery-call-budget.ts'
import { OwnRowSettleCancelled } from '../../src/own-row-settle.ts'
import { isSupportedPersona, type Persona } from '../../src/config.ts'
import { deliveryLaunchFailureNameOf, describeAdFailureForLog, isLaunchTimeoutError } from '../../src/ad-error-class.ts'
import type { GetResult } from 'agent-director'
import type { DeliveryLifecycle } from '../../src/delivery-lifecycle.ts'
import { AGENT_DIRECTOR_DEAD_STATES } from '../../src/liveness-reading.ts'
import { isNoTranscriptResumeError, OWN_ROW_READ_ROW, type ReconnectResult } from '../../src/session-manager.ts'
import { personaInstanceId } from '../../src/persona-identity.ts'
import { getSessionByPersona } from '../../src/registry.ts'
import { makeStubClient } from './agent-director-stub.ts'
import { ownRowRetryReadGoes } from '../../src/unavailable-retry.ts'
import { balancedAfter, stripComments } from './source-audit.ts'

export async function runEnabledReconnectBranch(options: {
  key: string; row: GetResult; life: DeliveryLifecycle
  client: ReturnType<typeof makeStubClient>
  readRow(): Promise<GetResult | undefined>
  log: string[]; notices: unknown[]
  appliedPersona(key: string): Persona | undefined
}) {
  const { createCoveredReconnect } = await import('../../src/covered-delivery.ts')
  const source = stripComments(readFileSync(new URL('../../src/session-manager.ts', import.meta.url), 'utf8'))
  const start = source.indexOf('if (isCoveredRow(row))', source.indexOf('export async function reconnectMcpWithCause'))
  if (start < 0) throw new Error('session-manager covered reconnect branch absent')
  const [open, close] = balancedAfter(source, start, '{', '}')
  const { key, row, life, client } = options
  const deps = {
    handoff: { requestId: undefined }, options: {}, DeliveryBudgetWait, OwnRowSettleCancelled,
    PersonaEligibilityChanged, isSupportedPersona, deliveryLaunchFailureNameOf, launchWithBusySendTiming, isLaunchTimeoutError,
    ownRowRetryReadGoes, current: () => ownRowRetryReadGoes(key) && options.appliedPersona(key) !== undefined,
    configuredPersonaForDelivery: options.appliedPersona,
    key, row, life, routeRequest: undefined, coveredReconnectRefusals: undefined, outageClientFor: () => client, reconnectCovered: createCoveredReconnect(), getSessionByPersona, _now: Date.now, isNoTranscriptResumeError,
    clearInput: () => life.clearReconnectInput(key),
    defer: () => { life.defer(key); return { outcome: 'transient' } },
    personaEligibleNow: (key: string) => options.appliedPersona(key) !== undefined, personaLatchedNow: () => false, hasOpenKillFailureAlert: () => false, isOwnRowOldLifeHeld: () => false,
    heldGateReadingOf: () => undefined, waitsOnKillFailedHold: () => false,
    AGENT_DIRECTOR_DEAD_STATES, OWN_ROW_READ_ROW, personaInstanceId,
    readPersonaOwnRow: async () => {
      const fresh = await options.readRow()
      if (!fresh) return { kind: 'unreadable' }
      life.observeRow(key, fresh)
      return { kind: OWN_ROW_READ_ROW, row: fresh }
    },
    withOutageDetection: async (_key: string, _unused: unknown, _verb: string, call: (client: typeof options.client) => Promise<unknown>) => call(client),
    launchCallWithWindow: async (_persona: Persona, _cwd: string, _verb: string, call: (client: typeof options.client) => Promise<unknown>) => call(client),
    notifyPersonaNotConnected: (...args: unknown[]) => options.notices.push(args),
    console: { error: (line: string) => options.log.push(line) },
    describeAdFailureForLog,
  }
  // Evaluate the real call-time selector/builder too; the supplied lookup is the
  // fixture's applied authority, never the row's coverage or a fixed delivery.
  // The resume's one Persona comes from the real `appliedPersonaForResume`.
  const builders = ['currentLaunchDelivery', 'callWithBusySendTiming', 'buildCurrentResumeParams', 'appliedPersonaForResume', 'resumeWithHandoff'].map(name => {
    const start = source.search(new RegExp(`\\bfunction ${name}(?:<[^>]+>)?\\(`))
    if (start < 0) throw new Error(`session-manager ${name} absent`)
    const [, end] = balancedAfter(source, start, '{', '}')
    return source.slice(start, end + 1)
  }).join('\n')
  const body = new Bun.Transpiler({ loader: 'ts' }).transformSync(builders + '\nasync function executeBranch() {' + source.slice(open + 1, close) + '}')
  const execute = new Function(...Object.keys(deps), body + '\nreturn executeBranch()')
  return await execute(...Object.values(deps)) as ReconnectResult
}
