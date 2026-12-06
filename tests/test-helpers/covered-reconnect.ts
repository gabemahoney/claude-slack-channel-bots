/** Execute session-manager's exact covered branch with the default conditional factory.
 * Production and this seam use the same default factory. This evaluates its actual
 * callbacks, rather than duplicating pause/lease/resume wiring in a fake.
 * Row reads and AD wrappers are injected; no process or runtime client starts.
 */
import { readFileSync } from 'node:fs'
import type { GetResult } from 'agent-director'
import type { DeliveryLifecycle } from '../../src/delivery-lifecycle.ts'
import type { Persona, PersonaConfig } from '../../src/config.ts'
import { AGENT_DIRECTOR_DEAD_STATES } from '../../src/liveness-reading.ts'
import { coveredPauseStepOf, coveredResumeStepOf, isNoTranscriptResumeError, OWN_ROW_READ_ROW, type ReconnectResult } from '../../src/session-manager.ts'
import { personaInstanceId } from '../../src/persona-identity.ts'
import { supportedRowAgentOf, type SupportedAgent } from '../../src/agent-profiles.ts'
import { getSessionByPersona } from '../../src/registry.ts'
import { makeStubClient } from './agent-director-stub.ts'
import { balancedAfter, stripComments } from './source-audit.ts'

export async function runEnabledReconnectBranch(options: {
  key: string; row: GetResult; life: DeliveryLifecycle
  client: ReturnType<typeof makeStubClient>
  readRow(): Promise<GetResult | undefined>
  log: string[]; notices: unknown[]
  persona?: Persona
  /** The running server settings the branch's resume decision compares the Bot MCP URL against. */
  config?: PersonaConfig
  launches?: Array<{ persona: Persona; verb: string; runningAgent?: SupportedAgent }>
}) {
  const { createCoveredReconnect, COVERED_RESUME_REPLACEMENT, COVERED_RESUME_RESUMED } = await import('../../src/covered-delivery.ts')
  const source = stripComments(readFileSync(new URL('../../src/session-manager.ts', import.meta.url), 'utf8'))
  const start = source.indexOf('if (isCoveredRow(row))', source.indexOf('export async function reconnectMcpWithCause'))
  if (start < 0) throw new Error('session-manager covered reconnect branch absent')
  const [open, close] = balancedAfter(source, start, '{', '}')
  const { key, row, life, client } = options
  const deps = {
    key, row, life, routeRequest: undefined, coveredReconnectRefusals: undefined, outageClientFor: () => client, reconnectCovered: createCoveredReconnect(), getSessionByPersona, _now: Date.now, isNoTranscriptResumeError,
    clearInput: () => life.clearReconnectInput(key),
    defer: () => { life.defer(key); return { outcome: 'transient' } },
    personaEligibleNow: () => true,
    personaLatchedNow: () => false, hasOpenKillFailureAlert: () => false, isOwnRowOldLifeHeld: () => false,
    heldGateReadingOf: () => undefined, waitsOnKillFailedHold: () => false,
    AGENT_DIRECTOR_DEAD_STATES, OWN_ROW_READ_ROW, personaInstanceId, supportedRowAgentOf,
    readPersonaOwnRow: async () => {
      const fresh = await options.readRow()
      if (!fresh) return { kind: 'unreadable' }
      life.observeRow(key, fresh)
      return { kind: OWN_ROW_READ_ROW, row: fresh }
    },
    withOutageDetection: async (_key: string, _unused: unknown, _verb: string, call: (client: typeof options.client) => Promise<unknown>) => call(client),
    configuredPersonaForDelivery: (key: string) => options.persona?.key === key ? options.persona : undefined,
    // The production decisions on the rows the branch reads before and after its pause.
    configuredDeliveryConfig: () => options.config, coveredPauseStepOf, coveredResumeStepOf, COVERED_RESUME_REPLACEMENT, COVERED_RESUME_RESUMED,
    // The common window's preparation and reaction capture are exercised by
    // session-manager's launch tests. This source-callback harness observes the
    // exact applied persona handed to that boundary by covered reconnect.
    launchCallWithWindow: async (persona: Persona, verb: string, call: (client: typeof options.client) => Promise<unknown>, runningAgent?: SupportedAgent) => {
      options.launches?.push({ persona, verb, runningAgent })
      return call(client)
    },
    notifyPersonaNotConnected: (...args: unknown[]) => options.notices.push(args),
    console: { error: (line: string) => options.log.push(line) },
    describeAdFailureForLog: (error: unknown) => String(error),
  }
  const body = new Bun.Transpiler({ loader: 'ts' }).transformSync('async function executeBranch() {' + source.slice(open + 1, close) + '}')
  const execute = new Function(...Object.keys(deps), body + '\nreturn executeBranch()')
  return await execute(...Object.values(deps)) as ReconnectResult
}
