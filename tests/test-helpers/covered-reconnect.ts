/** Execute session-manager's exact covered branch with the default conditional factory.
 * Production and this seam use the same default factory. This evaluates its actual
 * callbacks, rather than duplicating pause/lease/resume wiring in a fake.
 * Row reads and AD wrappers are injected; no process or runtime client starts.
 */
import { readFileSync } from 'node:fs'
import { PersonaEligibilityChanged } from '../../src/outage-state.ts'
import { isSupportedPersona, type Persona, type PersonaConfig } from '../../src/config.ts'
import { deliveryLaunchFailureNameOf, describeAdFailureForLog } from '../../src/ad-error-class.ts'
import type { GetResult } from 'agent-director'
import type { DeliveryLifecycle } from '../../src/delivery-lifecycle.ts'
import { AGENT_DIRECTOR_DEAD_STATES } from '../../src/liveness-reading.ts'
import { coveredPauseStepOf, coveredResumeStepOf, isLiveRowSequenceRunning, isNoTranscriptResumeError, OWN_ROW_READ_ROW, type ReconnectResult } from '../../src/session-manager.ts'
import { personaInstanceId } from '../../src/persona-identity.ts'
import { agentProfileFor, agentProfileForRow, compareRowAgent, ROW_AGENT_MATCH, supportedRowAgentOf, type SupportedAgent } from '../../src/agent-profiles.ts'
import { OwnRowSettleCancelled } from '../../src/own-row-settle.ts'
import { DeliveryBudgetWait, mayScheduleMcpReconnect, ownsMcpReconnect, retireProfileSkippedReconnect } from '../../src/delivery-engine.ts'
import { observeRunningAgentRow } from '../../src/running-agent.ts'
import { getSessionByPersona } from '../../src/registry.ts'
import { makeStubClient } from './agent-director-stub.ts'
import { ownRowRetryReadGoes } from '../../src/unavailable-retry.ts'
import { balancedAfter, stripComments } from './source-audit.ts'

export async function runEnabledReconnectBranch(options: {
  key: string; row: GetResult; life: DeliveryLifecycle
  client: ReturnType<typeof makeStubClient>
  readRow(): Promise<GetResult | undefined>
  log: string[]; notices: unknown[]
  persona?: Persona
  /** The running server settings the branch's resume decision compares the Bot MCP URL against. */
  config?: PersonaConfig
  launches?: Array<{ persona: Persona; verb: string; runningAgent?: SupportedAgent; intent?: string }>
  appliedPersona?(key: string): Persona | undefined
}) {
  const { createCoveredReconnect, COVERED_RESUME_REPLACEMENT, COVERED_RESUME_RESUMED } = await import('../../src/covered-delivery.ts')
  const source = stripComments(readFileSync(new URL('../../src/session-manager.ts', import.meta.url), 'utf8'))
  const entry = source.indexOf('export async function reconnectMcpWithCause')
  const start = source.indexOf('if (isCoveredRow(row))', entry)
  if (start < 0) throw new Error('session-manager covered reconnect branch absent')
  const [open, close] = balancedAfter(source, start, '{', '}')
  const { key, row, life, client } = options
  // Execute the real enclosing ownership closures in the same scope as the
  // branch: its synchronous beginCoveredReconnect updates ownedRun there.
  // Passing a separate always-ready callback would miss revocation on awaits.
  const ownershipAt = source.indexOf('const { life, request: routeRequest, run: pendingRun } = captured', entry)
  const ownershipEnd = source.indexOf('if (!ownsReconnect()) return stale()', ownershipAt)
  if (ownershipAt < entry || ownershipEnd < ownershipAt || ownershipEnd > start) throw new Error('reconnect ownership declarations absent')
  const closure = (name: string) => {
    const at = source.indexOf(`const ${name} =`, entry)
    if (at < entry || at > start) throw new Error(`reconnect ${name} closure absent`)
    const [, end] = balancedAfter(source, at, '{', '}')
    return source.slice(at, end + 1)
  }
  const helper = (name: string) => {
    const at = source.indexOf(`function ${name}(`)
    if (at < 0) throw new Error(`session-manager ${name} helper absent`)
    const [, end] = balancedAfter(source, at, '{', '}')
    return source.slice(at, end + 1)
  }
  const currentAt = source.indexOf('const current =', ownershipEnd)
  const currentEnd = source.indexOf('\n', currentAt)
  if (currentAt < ownershipEnd || currentEnd > start) throw new Error('reconnect current closure absent')
  observeRunningAgentRow(key, row)
  const deps = {
    handoff: { requestId: undefined }, options: {},
    PersonaEligibilityChanged, DeliveryBudgetWait, OwnRowSettleCancelled, isSupportedPersona, ownRowRetryReadGoes,
    captured: { life, request: life.coveredReconnect(key), run: life.coveredReconnectRun(key) },
    deliveryLifecycle: life, ownsMcpReconnect, mayScheduleMcpReconnect, isLiveRowSequenceRunning,
    agentProfileFor, agentProfileForRow, compareRowAgent, ROW_AGENT_MATCH, retireProfileSkippedReconnect,
    key, row, coveredReconnectRefusals: undefined, outageClientFor: () => client, reconnectCovered: createCoveredReconnect(), getSessionByPersona, _now: Date.now, isNoTranscriptResumeError,
    clearInput: () => life.clearReconnectInput(key),
    heldInputAnswer: () => undefined,
    personaEligibleNow: () => true,
    personaLatchedNow: () => false, hasOpenKillFailureAlert: () => false, isOwnRowOldLifeHeld: () => false,
    heldGateReadingOf: () => undefined, waitsOnKillFailedHold: () => false,
    AGENT_DIRECTOR_DEAD_STATES, OWN_ROW_READ_ROW, personaInstanceId, supportedRowAgentOf,
    readPersonaOwnRow: async () => {
      const fresh = await options.readRow()
      if (!fresh) return { kind: 'unreadable' }
      observeRunningAgentRow(key, fresh)
      life.observeRow(key, fresh)
      return { kind: OWN_ROW_READ_ROW, row: fresh }
    },
    withOutageDetection: async (_key: string, _unused: unknown, _verb: string, call: (client: typeof options.client) => Promise<unknown>) => call(client),
    configuredPersonaForDelivery: (key: string) => options.appliedPersona
      ? options.appliedPersona(key) : options.persona?.key === key ? options.persona : undefined,
    // The full recovery harness covers timing publication and launch windows.
    // This seam executes the real native selector while isolating the branch.
    callWithSelectedTiming: async (_persona: Persona, _delivery: unknown, call: () => Promise<unknown>) => call(),
    // The production decisions on the rows the branch reads before and after its pause.
    configuredDeliveryConfig: () => options.config, coveredPauseStepOf, coveredResumeStepOf, COVERED_RESUME_REPLACEMENT, COVERED_RESUME_RESUMED,
    // Observe the recovery intent as well as identity; the production window's
    // prompt preservation is exercised by the full session-manager harness.
    launchCallWithWindow: async (persona: Persona, verb: string, call: (client: typeof options.client) => Promise<unknown>, runningAgent?: SupportedAgent, callOptions?: { intent?: string }) => {
      options.launches?.push({ persona, verb, runningAgent, intent: callOptions?.intent })
      return call(client)
    },
    notifyPersonaNotConnected: (...args: unknown[]) => options.notices.push(args),
    console: { error: (line: string) => options.log.push(line) },
    describeAdFailureForLog, deliveryLaunchFailureNameOf,
  }
  const body = new Bun.Transpiler({ loader: 'ts' }).transformSync('async function executeBranch() {\n' +
    source.slice(ownershipAt, ownershipEnd) + source.slice(currentAt, currentEnd) + '\n' +
    helper('currentLaunchPersona') + '\n' + helper('appliedPersonaForResume') + '\n' + helper('resumeWithHandoff') + '\n' +
    closure('skipProfile') + '\n' + closure('defer') + '\n' + source.slice(open + 1, close) + '}')
  const execute = new Function(...Object.keys(deps), body + '\nreturn executeBranch()')
  return await execute(...Object.values(deps)) as ReconnectResult
}
