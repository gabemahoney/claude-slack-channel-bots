import * as sessionInUseRetry from '../src/unavailable-retry.ts'
import { errSessionInUse, markedSessionInUse, SESSION_IN_USE_DIAGNOSTIC_MARKERS } from './test-helpers/agent-director-stub.ts'
import { errResumeFromMismatch } from './test-helpers/agent-director-stub.ts'
import { bindHandoff, expectHandoffLines } from './test-helpers/recovery-harness.ts'
import { handoffAcceptedLine, handoffFailedLine } from '../src/handoff-outcome.ts'
import { describeReportedAdFailure } from '../src/ad-error-class.ts'
import { LATCH_RECHECK_INTERVAL_MS } from '../src/conflict-latch.ts'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { createBusySendTimingStore, openBusySendTimingStore, setBusySendTimingStore, launchedBusySendTiming } from '../src/busy-send-timing.ts'
/** every actual launch prepares current bytes and fails closed, and every plain and reuse spawn passes its persona's own start arguments and Start Labels. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { join } from 'node:path'
import type { SpawnParams } from 'agent-director'
import { LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT, LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE, type LaunchTimeoutForm } from '../src/ad-error-class.ts'
import { buildTemplateParams, EFFORT_ARG_PREFIX, MODEL_ARG_PREFIX } from '../src/agent-director-template.ts'
import { preparePersonaSystemPrompts, botSystemPromptPath, buildOwnPromptFileWarning, buildServerPromptFileWarning, SystemPromptWriteError } from '../src/bot-system-prompt.ts'
import { AGENT_DELIVERY_VALUES, type AgentDelivery, type EffortLevel, type Persona, type PersonaReaction } from '../src/config.ts'
import { _resetReactionsInForce, reactionsInForceOf, recordReactionsInForce, type ReactionsInForce } from '../src/persona-reactions.ts'
import { LATCH_CASE_LEFTOVER, LATCH_CASE_NO_VALID_ID, LATCH_ROW_STATE_NO_ROW, latchRowStateRead, REFUSED_OPERATION_PLAIN_SPAWN, REFUSED_OPERATION_RESUME, REFUSED_OPERATION_REUSE_SPAWN, type ConflictLatchSetInput } from '../src/conflict-latch.ts'
import { LIVENESS_DEAD_ROW_ENDED } from '../src/liveness-reading.ts'
import { CONFIG_DIR_LABEL_PREFIX, EFFORT_LABEL_KEY, EFFORT_LABEL_PREFIX, effortLabelValue, MODEL_LABEL_KEY, MODEL_LABEL_PREFIX, modelLabelValue, PERSONA_LABEL_PREFIX, personaInstanceId, personaSpawnEnv, personaTmuxSessionName, SERVICE_LABEL } from '../src/persona-identity.ts'
import { REPLY_TOOL_PREALLOWED_LABEL } from '../src/reply-reminder.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import { _forceResumeForPersona, _forceReuseSpawnForPersona, _resetInFlightLaunches, compareRowToPersona, forgetLaunchCalls, killPersonaInstanceForTeardown, LAUNCH_CALL_END_LAUNCH_TIMEOUT, LAUNCH_CALL_END_RETURNED, launchCallWindowOf, launchSession, readPersonaOwnRow, reconnectMcpWithCause, reuseSpawnForPersona, setSystemPromptPreparer } from '../src/session-manager.ts'
import { collided, makeRecoveryHarness, personaOf, personaRow, scriptTimedLaunch, type RecoveryHarness, type RecoveryHarnessOptions, type RecoveryStubScript } from './test-helpers/recovery-harness.ts'
import { cannedErr, cannedStatusResult, errInstanceIdCollision, errNoSessionId, errSpawnNotFound, errTmuxSessionConflict, errTmuxSessionCreate, type PersonaGetResultOverrides } from './test-helpers/agent-director-stub.ts'
import { refusedPersona, type PersonaSpec } from './test-helpers/persona-config.ts'
import { useImmediateTypingLifecycle } from './test-helpers/legacy-typing.ts'
import { getFailureCount } from '../src/backoff.ts'
import { assertNoLeak, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import { LAUNCH_RESUMED_UNREPORTED } from '../src/restart.ts'
import { createDeliveryLifecycle } from '../src/delivery-lifecycle.ts'
import { _setDeliveryLifecycle } from '../src/server.ts'
import { makeReloadHarness, type ReloadHarness } from './test-helpers/reload-harness.ts'
import { previewReload } from './test-helpers/reload-confirmation.ts'
useImmediateTypingLifecycle()
// SR-3.2's independent oracle: deliberately not derived from the production mapping.
const DELIVERY_TEMPLATES: Record<AgentDelivery, string> = { busy_send: 'slack-channel-bot', typed: 'slack-channel-bot-typed' }
function expectNoAgentDefaults(params: object): void {
  for (const field of ['send_mode', 'confirmed_delivery', 'confirm_from_transcripts']) expect(Object.hasOwn(params, field)).toBe(false)
}
const runs: RecoveryHarness[] = []
const reloads: ReloadHarness[] = []
afterEach(() => {
  setBusySendTimingStore(undefined)
  setSystemPromptPreparer(undefined)
  for (const h of runs.splice(0)) {
    try {
      for (const params of [...h.stub.calls.spawnCalls, ...h.stub.calls.resumeCalls]) expectNoAgentDefaults(params)
      const captured = { ...h.captured(), ad: h.stub.calls }
      assertNoLeak(captured)
      // writtenFile checks credentials in generated files. Only those files may contain operator instructions.
      expect(JSON.stringify(captured)).not.toContain(PRIVATE_PROMPT)
    } finally { h.cleanup() }
  }
})
afterEach(async () => { for (const h of reloads.splice(0)) { try { for (const run of h.runs) { expect(run.slackPosts()).toEqual([]); assertNoLeak(run.captured()) } } finally { await h.cleanup() } } })
function build() { const h = makeRecoveryHarness({ harnessNow: true }); runs.push(h); return h }
function buildWith(personas: PersonaSpec[], options: RecoveryHarnessOptions = {}) { const h = makeRecoveryHarness({ ...options, personas }); runs.push(h); return h }

const PRIVATE_PROMPT = 'private-operator-instruction'

function promptFiles(stateDir: string, key: string): string[] {
  return [personalPath(stateDir, key), botSystemPromptPath(stateDir)].map(path => readFileSync(path, 'utf8'))
}

function promptBytes(own: string, shared: string): string[] {
  return [own, shared].map(text => TAG_DESCRIPTION + '\n\n' + text)
}

function ownPrompt(h: RecoveryHarness, key: string): string {
  const path = join(h.home, `${key}-operator.md`)
  const persona = personaOf(h, key)
  Object.assign(persona, { append_system_prompt_file: path, own_settings: { ...persona.own_settings, append_system_prompt_file: true } })
  return path
}

describe('production launch prompt gate', () => {
  test.each(['spawn', 'reuse', 'resume', 'retry'] as const)('%s writes both current inputs before each AD call and keeps launch controls', async route => {
    const h = build(), p = h.keys[0]!
    const own = ownPrompt(h, p), shared = join(h.home, 'server.md')
    h.config.append_system_prompt_file = shared
    const changeInputs = (n: number) => {
      writeFileSync(own, `${PRIVATE_PROMPT} ${n}`)
      writeFileSync(shared, `server instructions ${n}`)
    }
    changeInputs(1)
    if (route === 'reuse') h.config.resume_enabled = false
    if (route !== 'spawn') h.script({
      spawnQueue: [cannedErr(errInstanceIdCollision())],
      ...(route === 'retry' ? { getQueue: [cannedErr(errSpawnNotFound())] }
        : { getResult: personaRow(h, p, { state: 'ended', session_id: 'marked-session' }) }),
    })
    const calls: string[] = []
    setSystemPromptPreparer(launched => {
      calls.push(launched.key)
      return preparePersonaSystemPrompts(launched, h.config, h.stateDir)
    })
    const observed: [string, string[]][] = []
    function atEntry(verb: string) {
      observed.push([verb, promptFiles(h.stateDir, p)])
      changeInputs(observed.length + 1)
    }
    const stub = h.stub.client
    const spawn = stub.spawn.bind(stub), resume = stub.resume.bind(stub)
    stub.spawn = async params => { atEntry(params.reuse_finished ? 'reuse' : 'spawn'); return spawn(params) }
    stub.resume = async params => { atEntry('resume'); return resume(params) }
    const result = await h.launch(p)
    expect(result.action).toBe(route === 'resume' ? 'resumed' : 'spawned')
    await h.settle()
    const verbs = route === 'spawn' ? ['spawn'] : ['spawn', route === 'retry' ? 'spawn' : route]
    expect(calls).toEqual(verbs.map(() => p))
    expect(observed).toEqual(verbs.map((verb, i) => [verb, promptBytes(`${PRIVATE_PROMPT} ${i + 1}`, `server instructions ${i + 1}`)]))
    expect(h.stub.calls.getCalls).toEqual(route === 'spawn' ? [] : [{ instance_id: personaInstanceId(p) }])
    for (const params of h.stub.calls.spawnCalls) {
      expect(params.label).toContain('tag_prompt=1')
      expect(params.extra_env).toMatchObject({ DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false' })
    }
    expect(h.stub.calls.deleteCalls).toEqual([])
    assertNoLeak(result)
  })

  test.each(['reuse', 'resume', 'retry'] as const)('%s cannot use an earlier successful preparation after its own refresh fails', async route => {
    const h = build(), p = h.keys[0]!
    const binding = route === 'resume' ? bindHandoff(h, p) : undefined
    if (route === 'reuse') h.config.resume_enabled = false
    h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], ...(route === 'retry' ? { getQueue: [cannedErr(errSpawnNotFound())] }
      : { getResult: personaRow(h, p, { state: 'ended', session_id: 'marked-conversation' }) }) })
    let writes = 0
    setSystemPromptPreparer(launched => {
      writes++
      return preparePersonaSystemPrompts(launched, h.config, h.stateDir, writes === 2 ? { writeFile: () => { throw new Error('second refresh failed') } } : {})
    })
    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(writes).toBe(2)
    expect(promptFiles(h.stateDir, p)).toEqual([TAG_DESCRIPTION, TAG_DESCRIPTION])
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.triggers).toEqual([{ key: p, kind: 'system-prompt-unwritable' }])
    expect(h.controller.isArmed(p)).toBe(true)
    expect(h.retiredKeys.handoffBinding(p)).toEqual(binding)
    expectHandoffLines(h)
  })

  test.each(['persona', 'shared'] as const)('a stale readable %s file cannot bypass a failed write; the peer launches and recovery reads again', async target => {
    const h = build(), [p, q] = h.keys as [string, string]
    const own = ownPrompt(h, p), shared = join(h.home, 'server.md')
    h.config.append_system_prompt_file = shared
    writeFileSync(own, PRIVATE_PROMPT)
    writeFileSync(shared, 'original default')
    const path = target === 'persona' ? personalPath(h.stateDir, p) : botSystemPromptPath(h.stateDir)
    writeFileSync(path, 'older generated prompt')
    let failure: unknown
    setSystemPromptPreparer(launched => {
      try {
        return preparePersonaSystemPrompts(launched, h.config, h.stateDir, failure === undefined ? {
          writeFile(file, content) {
            if (file === path) throw Object.assign(new Error(sentinelInMessage('write')), { code: 'EIO', path: 'untrusted' })
            writeFileSync(file, content, { mode: 0o600 })
          },
        } : {})
      } catch (error) {
        failure = error
        throw error
      }
    })
    const failed = await h.launch(p)
    expect(failed).toEqual({ key: p, action: 'retrying' })
    assertNoLeak({ failure, failed })
    expect(failure).toBeInstanceOf(SystemPromptWriteError)
    expect(failure).toMatchObject({ path, code: 'EIO' })
    expect(readFileSync(path, 'utf8')).toBe('older generated prompt')
    expect(h.stub.callCount()).toBe(0)
    expect(h.triggers).toEqual([{ key: p, kind: 'system-prompt-unwritable' }])
    expect(h.controller.isArmed(p)).toBe(true)
    expect((await h.launch(q)).action).toBe('spawned')
    expect(promptFiles(h.stateDir, q)).toEqual([TAG_DESCRIPTION, TAG_DESCRIPTION + '\n\noriginal default'])
    writeFileSync(own, PRIVATE_PROMPT + ' recovered')
    writeFileSync(shared, 'new default')
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes(PRIVATE_PROMPT + ' recovered', 'new default'))
    expect(h.stub.calls.spawnCalls.map(call => call.instance_id)).toEqual([`cscb_${q}`, `cscb_${p}`])
    expect(h.stub.calls.deleteCalls).toEqual([])
  })

  test.each([undefined, '0', 'true', '1'])('row marker %p is accepted only as the exact current provenance', marker => {
    const h = build(), p = h.keys[0]!, persona = personaOf(h, p)
    const row = personaRow(h, p)
    const { tag_prompt: _current, ...labels } = row.labels
    const reading = compareRowToPersona({ ...row, labels: marker === undefined ? labels : { ...labels, tag_prompt: marker } }, persona, h.home)
    expect(reading.tagPrompt).toBe(marker === '1')
    expect(reading.cwdMatches).toBe(true)
    expect(reading.configDirMatches).toBe(true)
  })
})

/** A persona's `model` and `effort`, as a case sets them. */
interface StartValues { readonly model?: string; readonly effort?: EffortLevel }

/** Both keys, each key alone and neither. */
const START_VALUES: ReadonlyArray<readonly [string, StartValues]> = [
  ['both keys', { model: 'opus-test-model', effort: 'high' }],
  ['model only', { model: 'sonnet-test-model' }],
  ['effort only', { effort: 'low' }],
  ['neither key', {}],
]

function personalPath(stateDir: string, key: string): string {
  return join(stateDir, `bot-system-prompt.${key}.md`)
}

/** Keep the boot controls, replacing its Shared path and adding the persona's start values. */
function expectedArgs(h: RecoveryHarness, key: string, values: StartValues): string[] {
  const base = [...buildTemplateParams(h.config).agent_args!]
  const flag = '--append-system-prompt-file'
  expect(base.filter(arg => arg === flag)).toHaveLength(1)
  base[base.indexOf(flag) + 1] = personalPath(h.stateDir, key)
  const pair = h.config.fresh_system_prompt === false ? base.length : base.length - 2
  expect(base.indexOf('--system-prompt-snapshot')).toBe(h.config.fresh_system_prompt === false ? -1 : pair)
  expect(base.slice(pair)).toEqual(h.config.fresh_system_prompt === false ? [] : ['--system-prompt-snapshot', 'off'])
  const set = [...(values.model === undefined ? [] : [`${MODEL_ARG_PREFIX}${values.model}`]), ...(values.effort === undefined ? [] : [`${EFFORT_ARG_PREFIX}${values.effort}`])]
  return [...base.slice(0, pair), ...set, ...base.slice(pair)]
}

/** Persona `key`'s plain spawn: today's five labels in today's order, then the set Start Labels, model then effort. */
function expectedPlainSpawn(h: RecoveryHarness, key: string, values: StartValues): SpawnParams {
  const persona = personaOf(h, key)
  return {
    agent: 'claude',
    template: DELIVERY_TEMPLATES[persona.agent_delivery],
    delivery: persona.agent_delivery,
    cwd: persona.working_directory,
    instance_id: personaInstanceId(key),
    relay_mode: 'on',
    tmux_session_name: personaTmuxSessionName(key),
    agent_args: expectedArgs(h, key, values),
    label: [
      SERVICE_LABEL,
      `cscb_server=${createHash('sha256').update(realpathSync(h.stateDir), 'utf8').digest('hex').slice(0, 12)}`,
      'tag_prompt=1',
      REPLY_TOOL_PREALLOWED_LABEL,
      `${PERSONA_LABEL_PREFIX}${key}`,
      `${CONFIG_DIR_LABEL_PREFIX}${personaRow(h, key).labels.config_dir}`,
      ...(values.model === undefined ? [] : [`${MODEL_LABEL_PREFIX}${modelLabelValue(values.model)}`]),
      ...(values.effort === undefined ? [] : [`${EFFORT_LABEL_PREFIX}${effortLabelValue(values.effort)}`]),
    ],
    extra_env: personaSpawnEnv({ key, crontablePath: h.config.cron_table_path, claudeConfigDir: persona.claude_config_dir }),
  }
}

/** Persona `key`'s row read `ended`, carrying its Start Labels, so a resume route stays a resume under a Start Values comparison. */
function finishedRow(h: RecoveryHarness, key: string, overrides: PersonaGetResultOverrides = {}): PersonaGetResultOverrides {
  const { model, effort } = personaOf(h, key)
  const labels = { ...personaRow(h, key).labels }
  if (model !== undefined) labels[MODEL_LABEL_KEY] = modelLabelValue(model)
  if (effort !== undefined) labels[EFFORT_LABEL_KEY] = effortLabelValue(effort)
  return { state: LIVENESS_DEAD_ROW_ENDED, labels, ...overrides }
}

const WITH_SESSION = { session_id: 'a-session-id' }
const ENDED_STATUS: RecoveryStubScript = { statusResult: cannedStatusResult({ state: LIVENESS_DEAD_ROW_ENDED }) }
const RESUME_LATCH: ConflictLatchSetInput = { latchCase: LATCH_CASE_NO_VALID_ID, refusedOperation: REFUSED_OPERATION_RESUME, rowState: latchRowStateRead(LIVENESS_DEAD_ROW_ENDED) }

/** Latch P with `latch`, script `knobs` and run P's first latch re-check round. */
async function recheck(h: RecoveryHarness, p: string, latch: ConflictLatchSetInput, knobs: RecoveryStubScript): Promise<number> {
  h.latchSet.set(p, latch)
  h.script(knobs)
  return h.advanceToRecheck()
}

/** A path that spawns: its harness options, the spawns and resumes it makes, in order, and how it is driven for P. */
interface SpawnRoute {
  /** One representative per SR-3.1 boundary, without multiplying aliases. */
  readonly boundary?: string
  readonly deliveryOnly?: boolean
  readonly resumeSite?: boolean
  readonly options?: RecoveryHarnessOptions
  readonly spawns: ReadonlyArray<'plain' | 'reuse'>
  readonly resumes: number
  drive(h: RecoveryHarness, p: string): Promise<unknown>
}

const RECHECK: RecoveryHarnessOptions = { latchRecheck: true }

async function coveredResume(h: RecoveryHarness, key: string): Promise<void> {
  let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
  const life = createDeliveryLifecycle({ clock: h.clock })
  h.script({ getFn: () => row, pauseFn: () => { row = { ...row, state: 'ended' }; return {} } })
  _setDeliveryLifecycle(life)
  try {
    expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'ok' })
    expect(h.stub.calls.pauseCalls.at(-1)).toEqual({ instance_id: row.instance_id, only_if_waiting: true })
  } finally { await life.stop(); _setDeliveryLifecycle(undefined) }
}

const SPAWN_ROUTES: ReadonlyArray<readonly [string, SpawnRoute]> = [
  ['the ladder\'s first plain spawn at the start bring-up (spawnForPersona)', { boundary: 'plain spawn', spawns: ['plain'], resumes: 0, drive: (h, p) => h.launch(p) }],
  ['the ladder\'s first plain spawn on the restart path (launchSession)', { boundary: 'clean_restart relaunch', spawns: ['plain'], resumes: 0, drive: (h, p) => launchSession(p, h.config) }],
  ['the ladder\'s resume', { resumeSite: true, boundary: 'resume ladder', spawns: ['plain'], resumes: 1, drive: (h, p) => { h.script(collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION))); return h.launch(p) } }],
  ['the ladder\'s plain spawn after the resume\'s ErrSpawnNotFound', { spawns: ['plain', 'plain'], resumes: 1, drive: (h, p) => { h.script({ ...collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION)), resumeError: errSpawnNotFound() }); return h.launch(p) } }],
  ['the ladder\'s finished-row reuse (row in another directory)', { boundary: 'reuse spawn', spawns: ['plain', 'reuse'], resumes: 0, drive: (h, p) => { h.script(collided(h, personaOf(h, p), finishedRow(h, p, { cwd: h.home }))); return h.launch(p) } }],
  ['the ladder\'s no-transcript reuse', { spawns: ['plain', 'reuse'], resumes: 1, drive: (h, p) => { h.script({ ...collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION)), resumeError: errNoSessionId() }); return h.launch(p) } }],
  ['the live-row sequence\'s reuse', { spawns: ['reuse'], resumes: 0, drive: (h, p) => { h.script({ getResult: personaRow(h, p, finishedRow(h, p)) }); return h.runSequence(p, { lastReadState: cannedStatusResult().state }) } }],
  ['the live-row sequence\'s resume', {
    resumeSite: true, spawns: [], resumes: 1,
    drive(h, p) {
      h.script({ getResult: personaRow(h, p, finishedRow(h, p, WITH_SESSION)) })
      return h.runSequence(p, { lastReadState: cannedStatusResult().state, keepsConversation: true })
    },
  }],
  ['the live-row sequence\'s plain spawn after the resume\'s ErrSpawnNotFound', { spawns: ['plain'], resumes: 1, drive: (h, p) => { h.script({ getResult: personaRow(h, p, finishedRow(h, p, WITH_SESSION)), resumeError: errSpawnNotFound() }); return h.runSequence(p, { lastReadState: cannedStatusResult().state, keepsConversation: true }) } }],
  ['the latch re-check\'s plain spawn', { options: RECHECK, spawns: ['plain'], resumes: 0, drive: (h, p) => recheck(h, p, { latchCase: LATCH_CASE_LEFTOVER, refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: LATCH_ROW_STATE_NO_ROW }, { statusError: errSpawnNotFound() }) }],
  ['the latch re-check\'s reuse', { options: RECHECK, spawns: ['reuse'], resumes: 0, drive: (h, p) => recheck(h, p, { ...RESUME_LATCH, refusedOperation: REFUSED_OPERATION_REUSE_SPAWN }, ENDED_STATUS) }],
  ['the latch re-check\'s resume', { resumeSite: true, options: RECHECK, spawns: [], resumes: 1, drive: (h, p) => recheck(h, p, RESUME_LATCH, { ...ENDED_STATUS, getResult: personaRow(h, p, finishedRow(h, p, WITH_SESSION)) }) }],
  ['the latch re-check\'s spawn after the resume\'s ErrSpawnNotFound', { options: RECHECK, spawns: ['plain'], resumes: 1, drive: (h, p) => recheck(h, p, RESUME_LATCH, { ...ENDED_STATUS, getResult: personaRow(h, p, finishedRow(h, p, WITH_SESSION)), resumeError: errSpawnNotFound() }) }],
  ['the forced resume', { resumeSite: true, spawns: [], resumes: 1, drive: (h, p) => _forceResumeForPersona(personaOf(h, p), h.config) }],
  ['the forced reuse spawn', { spawns: ['reuse'], resumes: 0, drive: (h, p) => _forceReuseSpawnForPersona(personaOf(h, p), h.config) }],
  ['the forced resume\'s spawn after ErrSpawnNotFound', { spawns: ['plain'], resumes: 1, drive: (h, p) => { h.script({ resumeError: errSpawnNotFound() }); return _forceResumeForPersona(personaOf(h, p), h.config) } }],
  ['the covered reconnect\'s resume', { resumeSite: true, boundary: 'covered reconnect resume', deliveryOnly: true, spawns: [], resumes: 1, drive: coveredResume }],
  ['the covered reconnect\'s no-transcript reuse fallback', { deliveryOnly: true, spawns: ['reuse'], resumes: 1, drive: (h, p) => { h.script({ resumeError: errNoSessionId() }); return coveredResume(h, p) } }],
]

describe('spawn start arguments and Start Labels', () => {
  // Use the same five drivers as the ordinary complete-parameter cases below.
  const resumeSites = SPAWN_ROUTES.filter(([, route]) => route.resumeSite)
  test.each(resumeSites.flatMap(([label, route]) => AGENT_DELIVERY_VALUES.map(agent_delivery => ({ label, route, agent_delivery }))))(
    '$label with a binding adds only resume_from to $agent_delivery', async ({ route, agent_delivery }) => {
      const h = buildWith([{ agent_delivery, busy_send_timing: 'after_turn' }], { ...route.options, harnessNow: true })
      const key = h.keys[0]!
      const binding = bindHandoff(h, key, 'source', LATCH_RECHECK_INTERVAL_MS + 1)
      const timings: unknown[] = []
      setBusySendTimingStore(openBusySendTimingStore(h.stateDir))
      const resume = h.stub.client.resume.bind(h.stub.client)
      h.stub.client.resume = params => {
        timings.push(launchedBusySendTiming(key))
        return resume(params)
      }
      await route.drive(h, key)
      await h.settle()
      expect(h.stub.calls.resumeCalls).toEqual([{
        instance_id: personaInstanceId(key), delivery: agent_delivery, resume_from: binding.fromAgent,
      }])
      expect(h.stub.calls.spawnCalls).toHaveLength(route.spawns.length)
      expect(timings).toEqual([agent_delivery === 'busy_send' ? 'after_turn' : 'next_step'])
      expectHandoffLines(h, handoffAcceptedLine(key, binding))
    },
  )
  // Every distinct route covers both delivery values; the unrelated model/effort
  // matrix below remains separate from the required delivery declaration.
  const deliveryRoutes = SPAWN_ROUTES
  test.each(deliveryRoutes.flatMap(([label, route]) => AGENT_DELIVERY_VALUES.map(agent_delivery => ({ label, route, agent_delivery }))))(
    '$label, agent_delivery=$agent_delivery: the complete launch contract and neighbour stay unchanged',
    async ({ route, agent_delivery }) => {
      const own: StartValues = { model: 'own-test-model', effort: 'high' }
      const neighbour: StartValues = { model: 'neighbour-test-model', effort: 'medium' }
      const other = AGENT_DELIVERY_VALUES.find(value => value !== agent_delivery)!
      const h = buildWith([{ ...neighbour, agent_delivery: other }, { ...own, agent_delivery }], route.options)
      // Both declarations are supported; changing delivery alone must leave
      // today's argv, labels and environment unchanged; only delivery and Template differ.
      const baselineConfig = {
        ...h.config,
        personas: h.config.personas.map(persona => ({ ...personaOf(h, persona.key), agent_delivery: other })),
      }
      expect(buildTemplateParams(h.config)).toEqual(buildTemplateParams(baselineConfig))
      const [q, p] = h.keys as [string, string]
      await route.drive(h, p)
      await h.settle()
      const plain = expectedPlainSpawn(h, p, own)
      expect(h.stub.calls.spawnCalls).toEqual(route.spawns.map(kind => kind === 'reuse' ? { ...plain, reuse_finished: true } : plain))
      expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill({ instance_id: personaInstanceId(p), delivery: personaOf(h, p).agent_delivery }))
      h.script({})
      expect((await h.launch(q)).action).toBe('spawned')
      await h.settle()
      expect(h.stub.calls.spawnCalls.at(-1)).toEqual(expectedPlainSpawn(h, q, neighbour))
      expect(personaOf(h, q).agent_delivery).toBe(other)
    },
  )

  test.each(SPAWN_ROUTES.filter(([, spec]) => !spec.deliveryOnly).flatMap(([route, spec]) => START_VALUES.map(([set, values]) => [route, set, spec, values] as const)))('%s, %s: each spawn is the plain spawn (a reuse adds only reuse_finished); resume passes the instance id and current delivery', async (_route, _set, route, values) => {
    const h = buildWith([{ model: 'neighbour-test-model', effort: 'medium' }, values], route.options), p = h.keys[1]!
    await route.drive(h, p)
    await h.settle()
    const plain = expectedPlainSpawn(h, p, values)
    expect(h.stub.calls.spawnCalls).toEqual(route.spawns.map(kind => (kind === 'reuse' ? { ...plain, reuse_finished: true } : plain)))
    expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill({ instance_id: personaInstanceId(p), delivery: personaOf(h, p).agent_delivery }))
    const { model } = values
    if (model !== undefined) expect(h.stub.calls.spawnCalls.flatMap(params => [...params.label!, ...Object.values(params.extra_env!)]).filter(value => value.includes(model))).toEqual([])
  })

  test.each(['-starts-with-a-dash', 'holds some spaces', 'holds=an-equals-sign'])('model %p is the one element --model=<value>, never --model and a value element', async model => {
    const h = buildWith([{ model }, {}]), p = h.keys[0]!
    expect((await h.launch(p)).action).toBe('spawned')
    const args = h.stub.calls.spawnCalls[0]!.agent_args!
    expect(args).toEqual(expectedArgs(h, p, { model }))
    expect(args.filter(arg => arg.includes(model))).toEqual([`${MODEL_ARG_PREFIX}${model}`])
    expect(args).not.toContain('--model')
  })

  test.each([['the persona with values first', 0, 1], ['the persona with none first', 1, 0]] as const)('two personas side by side, %s: each spawn carries only its own persona\'s values', async (_order, first, second) => {
    const both: StartValues = { model: 'opus-test-model', effort: 'max' }
    const h = buildWith([both, {}]), [p, q] = h.keys as [string, string]
    h.config.fresh_system_prompt = first === 0
    for (const key of [h.keys[first]!, h.keys[second]!]) expect((await h.launch(key)).action).toBe('spawned')
    await h.settle()
    const expected = { [p]: expectedPlainSpawn(h, p, both), [q]: expectedPlainSpawn(h, q, {}) }
    expect(h.stub.calls.spawnCalls).toEqual([expected[h.keys[first]!], expected[h.keys[second]!]])
  })
})


async function confirmedRecovery(options: RecoveryHarnessOptions = {}, initialPrompt = false) {
  const reload = makeReloadHarness()
  reloads.push(reload)
  const personas = [reload.persona('alpha', { agent_delivery: 'typed', model: 'alpha-model', effort: 'high' }),
    reload.persona('bravo', { agent_delivery: 'busy_send', model: 'bravo-model', effort: 'medium' })]
  const original = join(reload.root, 'original.md')
  if (initialPrompt) writeFileSync(original, 'old default')
  const top = { session_restart_delay: 0, health_check_interval: 0, ...(initialPrompt ? { append_system_prompt_file: original } : {}) }
  reload.materialize(...personas)
  reload.writeRecord({ ...top, personas }); reload.writeConfig({ ...top, personas })
  const run = await reload.startDetecting({ realLifecycle: true })
  await run.ticks.tick()
  expect(reload.pendingExists()).toBe(false)
  const h = makeRecoveryHarness({ ...options, appliedConfig: () => run.controller.applied()!.config })
  runs.push(h)
  return { reload, run, h, personas, top }
}

describe('confirmed Agent Delivery at every distinct Launch boundary', () => {
  test.each(SPAWN_ROUTES.filter(([, route]) => route.boundary).map(([, route]) => route))(
    '$boundary: changed, changed back, and both confirmations before a Launch keep opposite Bots isolated',
    async route => {
      const { reload, run, h, personas, top } = await confirmedRecovery(route.options)
      const [p, q] = h.keys as [string, string]
      const initial = ['typed', 'busy_send'] as const
      const changed = ['busy_send', 'typed'] as const
      const configFor = (values: readonly AgentDelivery[]) => ({ ...top, personas: personas.map((persona, i) => ({ ...persona, agent_delivery: values[i]! })) })
      const launches = () => ({ spawns: [...h.stub.calls.spawnCalls], resumes: [...h.stub.calls.resumeCalls] })

      async function confirm(values: readonly AgentDelivery[]): Promise<void> {
        const before = launches(), cp = run.checkpoint()
        // Detection's pending file is leak checked while it exists, before the confirmation renames it and the next check applies it.
        await previewReload(reload, run, configFor(values))
        reload.confirm()
        await run.ticks.tick()
        expect(run.controller.applied()!.config.personas.map(persona => persona.agent_delivery)).toEqual([...values])
        expect(run.since(cp).lifecycle).toEqual([])
        expect(run.since(cp).slackBuilds).toBe(0)
        expect(run.since(cp).slackCalls).toEqual([])
        expect(launches()).toEqual(before)
        expect(run.composition!.agentDirector.spawnCalls).toEqual([])
        expect(run.composition!.agentDirector.resumeCalls).toEqual([])
        assertNoLeak(run.captured())
      }

      async function launchBoth(values: readonly AgentDelivery[]): Promise<void> {
        // Leave an opposite edit pending: only the confirmed authority may win.
        const before = launches()
        await previewReload(reload, run, configFor([...values].reverse()))
        expect(launches()).toEqual(before)
        // Interleave the same boundary for both Bots, then return to the first.
        for (const key of [p, q, p]) {
          const index = h.keys.indexOf(key), own = personas[index]!
          expect(personaOf(h, key).agent_delivery).toBe(values[index]!)
          const from = launches()
          await route.drive(h, key); await h.settle()
          const plain = expectedPlainSpawn(h, key, own)
          expect(h.stub.calls.spawnCalls.slice(from.spawns.length)).toEqual(route.spawns.map(kind => kind === 'reuse' ? { ...plain, reuse_finished: true } : plain))
          expect(h.stub.calls.resumeCalls.slice(from.resumes.length)).toEqual(Array(route.resumes).fill({ instance_id: personaInstanceId(key), delivery: values[index]! }))
          for (const params of [...h.stub.calls.spawnCalls.slice(from.spawns.length), ...h.stub.calls.resumeCalls.slice(from.resumes.length)]) expectNoAgentDefaults(params)
          // Let AD report this launch before ending it for the next scenario;
          // otherwise repeated unreported resumes correctly choose fresh spawn.
          h.script({ getFn: undefined, getResult: personaRow(h, key, finishedRow(h, key, { ...WITH_SESSION, state: 'waiting' })) })
          expect((await readPersonaOwnRow(key, { site: 'reconnect', what: 'launch reported in' })).kind).toBe('row')
        }
        expect(h.stub.calls.killCalls).toEqual([])
        expect(h.stub.calls.deleteCalls).toEqual([])
      }

      await confirm(changed); await launchBoth(changed)
      await confirm(initial); await launchBoth(initial)
      // A change and change-back with no intervening Launch must restore the value.
      await confirm(changed); await confirm(initial); await launchBoth(initial)
    },
  )
})


describe('Agent Delivery is read from the live applied entry at the actual launch', () => {
  function replace(h: RecoveryHarness, key: string, delivery: AgentDelivery): void {
    h.config.personas = h.config.personas.map(persona => persona.key === key ? { ...personaOf(h, key), agent_delivery: delivery } : persona)
  }

  test.each(['forced', 'latch'] as const)('%s ignores an ACK made during its own prompt preparation', async site => {
    const h = buildWith([{}], { ...RECHECK, harnessNow: true })
    const key = h.keys[0]!
    if (site === 'latch') bindHandoff(h, key, 'previous', LATCH_RECHECK_INTERVAL_MS + 1)
    let late: ReturnType<typeof bindHandoff> | undefined
    setSystemPromptPreparer(() => { late = bindHandoff(h, key, 'late'); return [] })
    if (site === 'forced') await _forceResumeForPersona(personaOf(h, key), h.config)
    else await recheck(h, key, RESUME_LATCH, { ...ENDED_STATUS, getResult: personaRow(h, key, finishedRow(h, key, WITH_SESSION)) })
    await h.settle()
    expect(late).toBeDefined()
    expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: personaInstanceId(key), delivery: personaOf(h, key).agent_delivery }])
    expect(h.retiredKeys.handoffBinding(key)).toEqual(late)
    expectHandoffLines(h)
  })

  test.each(['forced', 'covered'] as const)('%s fallback prepares again with a fresh window and current delivery', async site => {
    const h = buildWith([{ agent_delivery: 'busy_send', busy_send_timing: 'after_turn' }], { harnessNow: true })
    const key = h.keys[0]!, instance_id = personaInstanceId(key)
    const first = bindHandoff(h, key)
    const refusal = errResumeFromMismatch(first.fromAgent, sentinelInMessage('mismatch'))
    const prepared: AgentDelivery[] = [], windows: (number | undefined)[] = []
    setSystemPromptPreparer(p => { prepared.push(p.agent_delivery); return [] })
    let replacement: typeof first | undefined
    h.script({ resumeFn: async () => {
      windows.push(launchCallWindowOf(key)?.startMs)
      if (windows.length === 1) {
        await h.clock.advance(17)
        replace(h, key, 'typed')
        replacement = bindHandoff(h, key, 'second')
        throw refusal
      }
      await h.clock.advance(5)
      expect(h.retiredKeys.handoffBinding(key)).toEqual(replacement)
      replacement = bindHandoff(h, key, 'during-fallback')
      return { instance_id }
    } })
    const start = h.clock.now()
    if (site === 'forced') expect((await _forceResumeForPersona(personaOf(h, key), h.config)).result.action).toBe('resumed')
    else await coveredResume(h, key)
    expect(prepared).toEqual(['busy_send', 'typed'])
    expect(windows).toEqual([start, start + 17])
    expect(launchCallWindowOf(key)).toMatchObject({ startMs: start + 17, endMs: start + 22 })
    expect(h.stub.calls.resumeCalls).toEqual([
      { instance_id, delivery: 'busy_send', resume_from: first.fromAgent }, { instance_id, delivery: 'typed' },
    ])
    expect(h.retiredKeys.handoffBinding(key)).toEqual(replacement)
    expectHandoffLines(h, handoffFailedLine(key, first, describeReportedAdFailure(refusal), 'adoption-refusal'))
  })

  test('interleaved Bots, entry replacement and change-back keep their own complete spawn contracts', async () => {
    const h = buildWith([{ agent_delivery: 'typed' }, { agent_delivery: 'busy_send' }])
    const [p, q] = h.keys as [string, string]
    const expected: SpawnParams[] = []
    for (const [key, delivery] of [[p, 'typed'], [q, 'busy_send'], [p, 'busy_send'], [q, 'typed'], [p, 'typed']] as const) {
      replace(h, key, delivery)
      expected.push(expectedPlainSpawn(h, key, {}))
      expect((await h.launch(key)).action).toBe('spawned')
      await h.settle()
    }
    expect(h.stub.calls.spawnCalls).toEqual(expected)
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.stub.calls.getCalls).toEqual([])
    expect(h.stub.calls.killCalls).toEqual([])
  })

  test.each([...AGENT_DELIVERY_VALUES])('an older row with no delivery facts resumes with explicit %s from the applied Bot', async agent_delivery => {
    const h = buildWith([{ agent_delivery }]), key = h.keys[0]!
    const row = personaRow(h, key, finishedRow(h, key, { ...WITH_SESSION, busy_send: 'not_covered' }))
    delete row.delivery
    delete row.agent_defaults
    delete row.delivery_capabilities
    h.script(collided(h, personaOf(h, key), row))
    expect((await h.launch(key)).action).toBe('resumed')
    expect(h.stub.calls.spawnCalls).toEqual([expectedPlainSpawn(h, key, {})])
    expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: agent_delivery }])
    expect(h.stub.calls.getCalls).toEqual([{ instance_id: row.instance_id }])
    expect(h.stub.calls.killCalls).toEqual([])
  })

  test('the plain spawn reads the replacement applied after prompt preparation begins', async () => {
    const h = buildWith([{ agent_delivery: 'busy_send' }]), p = h.keys[0]!
    setSystemPromptPreparer(() => { replace(h, p, 'typed'); return [] })
    expect((await h.launch(p)).action).toBe('spawned')
    expect(h.stub.calls.spawnCalls).toEqual([expectedPlainSpawn(h, p, {})])
    expect(h.stub.calls.getCalls).toEqual([])
  })

  test.each(['resume', 'fallback plain', 'fallback reuse', 'latch retry'] as const)('%s uses the replacement made while its preceding AD call is held', async route => {
    const h = buildWith([{ agent_delivery: 'busy_send' }, { agent_delivery: 'typed' }], route === 'latch retry' ? RECHECK : {})
    const [p, q] = h.keys as [string, string]
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const row = personaRow(h, p, finishedRow(h, p, { ...WITH_SESSION, busy_send: 'covered' }))
    if (route === 'latch retry') {
      h.latchSet.set(p, RESUME_LATCH)
      h.script({ getResult: row, ...ENDED_STATUS })
      const status = h.stub.client.status
      h.stub.client.status = async params => { entered.resolve(); await release.promise; return status(params) }
    } else {
      h.script({ ...collided(h, personaOf(h, p), row),
        ...(route === 'resume'
          ? {}
          : { resumeFn: async () => { entered.resolve(); await release.promise; throw route === 'fallback plain' ? errSpawnNotFound() : errNoSessionId() } }),
      })
    }
    if (route === 'resume') {
      const get = h.stub.client.get
      h.stub.client.get = async params => { entered.resolve(); await release.promise; return get(params) }
    }
    const work = route === 'latch retry' ? h.advanceToRecheck() : h.launch(p)
    await entered.promise
    replace(h, p, 'typed')
    release.resolve()
    await work; await h.settle()
    if (route === 'fallback plain' || route === 'fallback reuse') {
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send' }])
      expect(h.stub.calls.spawnCalls).toHaveLength(2)
      expect(h.stub.calls.spawnCalls.at(-1)).toEqual({ ...expectedPlainSpawn(h, p, {}), ...(route === 'fallback reuse' ? { reuse_finished: true } : {}) })
    } else {
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'typed' }])
      expect(h.stub.calls.spawnCalls).toHaveLength(route === 'resume' ? 1 : 0)
    }
    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.stub.calls.deleteCalls).toEqual([])
    expect(h.stub.calls.getCalls).toHaveLength(1)
    expect(personaOf(h, q).agent_delivery).toBe('typed')
  })

  test.each(['removed', 'refused'] as const)('%s during a row-read await skips the later launch without counting failure or arming retry; peer still launches', async state => {
    const h = buildWith([{ agent_delivery: 'busy_send' }, { agent_delivery: 'typed' }])
    const [p, q] = h.keys as [string, string], original = personaOf(h, p)
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const row = personaRow(h, p, finishedRow(h, p, WITH_SESSION))
    h.script(collided(h, original, row))
    const get = h.stub.client.get
    h.stub.client.get = async params => { entered.resolve(); await release.promise; return get(params) }
    const work = h.launch(p)
    await entered.promise
    h.config.personas = state === 'removed' ? h.config.personas.filter(persona => persona.key !== p)
      : h.config.personas.map(persona => persona.key === p ? refusedPersona(original) : persona)
    release.resolve()
    expect(await work).toEqual({ key: p, action: 'deferred' })
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    expect(getFailureCount(p)).toBe(0)
    expect(h.controller.isArmed(p)).toBe(false)
    expect(h.triggers).toEqual([]); expect(h.notices).toEqual([])
    h.script({})
    expect((await h.launch(q)).action).toBe('spawned')
    expect(h.stub.calls.spawnCalls.at(-1)).toEqual(expectedPlainSpawn(h, q, {}))
  })

  test.each([...AGENT_DELIVERY_VALUES])('%s alone changes neither the row identity comparison nor an already connected Conversation', async agent_delivery => {
    const h = buildWith([{ agent_delivery }], RECHECK), p = h.keys[0]!, persona = personaOf(h, p)
    const row = personaRow(h, p, { state: 'waiting', busy_send: agent_delivery === 'typed' ? 'covered' : 'not_covered' })
    const other = { ...persona, agent_delivery: agent_delivery === 'typed' ? 'busy_send' as const : 'typed' as const }
    expect(compareRowToPersona(row, persona, h.home)).toEqual(compareRowToPersona(row, other, h.home))
    h.setConnected(p, true)
    await recheck(h, p, { ...RESUME_LATCH, refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: latchRowStateRead('waiting') }, { getResult: row, statusResult: cannedStatusResult({ state: 'waiting' }) })
    expect(h.stub.calls.spawnCalls).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([]); expect(h.reuseSpawns()).toEqual([])
    expect(h.stub.calls.killCalls).toEqual([])
  })
})


test.each(['plain spawn', 'resume ladder'] as const)('confirmed Busy Send timing changes at %s, with pending edits and its neighbour isolated', async boundary => {
  const { reload, run, h, personas, top } = await confirmedRecovery()
  const [q, p] = h.keys as [string, string]
  const store = openBusySendTimingStore(h.stateDir)
  setBusySendTimingStore(store)
  const route = SPAWN_ROUTES.find(([, r]) => r.boundary === boundary)![1]
  await route.drive(h, p); await h.settle()
  expect(launchedBusySendTiming(p)).toBe('next_step')
  // Report in before another resume, as in the delivery boundary tests above.
  h.script({ getFn: undefined, getResult: personaRow(h, p, finishedRow(h, p, { ...WITH_SESSION, state: 'waiting' })) })
  await readPersonaOwnRow(p, { site: 'reconnect', what: 'launch reported in' })
  const changed = { ...top, personas: [personas[0]!, { ...personas[1]!, busy_send_timing: 'after_turn' as const }] }
  const cp = run.checkpoint(), before = { spawn: h.stub.calls.spawnCalls.length, resume: h.stub.calls.resumeCalls.length }
  await previewReload(reload, run, changed)
  expect(run.lastPreviewText()).toEqual(reload.pendingLines())
  expect(run.previewEmissionCount()).toBe(1)
  expect(launchedBusySendTiming(p)).toBe('next_step')
  reload.confirm(); await run.ticks.tick()
  expect(run.since(cp).lifecycle).toEqual([])
  expect(run.since(cp).slackCalls).toEqual([])
  expect(run.since(cp).slackBuilds).toBe(0)
  expect([h.stub.calls.spawnCalls.length, h.stub.calls.resumeCalls.length]).toEqual([before.spawn, before.resume])
  expect(launchedBusySendTiming(p)).toBe('next_step')
  expect(openBusySendTimingStore(h.stateDir).timing(p)).toBe('next_step')
  expect(run.controller.applied()!.config.personas[1]!.busy_send_timing).toBe('after_turn')
  expect(readFileSync(reload.paths.lastApplied, 'utf8')).toContain('after_turn')
  // Opposite pending input cannot override the confirmed next-launch choice.
  await previewReload(reload, run, { ...top, personas })
  h.script({ spawnQueue: [], spawnError: undefined, getFn: undefined })
  await route.drive(h, p); await h.settle()
  expect(launchedBusySendTiming(p)).toBe('after_turn')
  expect(openBusySendTimingStore(h.stateDir).timing(p)).toBe('after_turn')
  expect(launchedBusySendTiming(q)).toBe('next_step')
  if (boundary === 'resume ladder') expect(h.stub.calls.resumeCalls.at(-1)).toEqual({ instance_id: personaInstanceId(p), delivery: 'busy_send' })
  assertNoLeak(run.captured()); assertNoLeak(h.captured())
})


test('Typed Launch ignores Busy Send timing persistence and its failures', async () => {
  const h = buildWith([{ agent_delivery: 'typed' }]), key = h.keys[0]!
  let writes = 0
  setBusySendTimingStore(createBusySendTimingStore({ read: () => undefined, write: () => { writes++; throw Error('inert failure') } }))
  expect((await h.launch(key)).action).toBe('spawned')
  expect(writes).toBe(0)
  expect(h.stub.calls.spawnCalls[0]!.delivery).toBe('typed')
})


describe('b.rdy shared resume session-in-use refusal', () => {
  test.each(['ladder', 'forced', 'recheck'] as const)('%s preserves the conversation and queue without a target reread or fallback', async route => {
    const h = buildWith([{}, {}], { harnessNow: true, latchRecheck: route === 'recheck' })
    const [key, peer] = h.keys as [string, string]
    h.setUp(key, false)
    await h.loseMessage(key)
    const queued = structuredClone(h.queued(key))
    expect(queued).toHaveLength(1)
    h.setUp(key, true)
    const row = personaRow(h, key, finishedRow(h, key, { session_id: SESSION_IN_USE_DIAGNOSTIC_MARKERS.session_id }))
    const before = structuredClone(row)
    const error = markedSessionInUse()
    h.script({ getResult: row, resumeError: error })
    // Observe only calls after the actual resume dispatch: an ordinary
    // collision lookup or the latch's preflight is still required.
    const resume = h.stub.client.resume
    let readsAtResume = 0
    h.stub.client.resume = params => { readsAtResume = h.stub.calls.getCalls.length; return resume(params) }
    const arm = h.controller.arm
    const latchedAtArm: boolean[] = []
    h.controller.arm = (armedKey, cause) => {
      if (armedKey === key) latchedAtArm.push(h.latch.isLatched(key))
      return arm(armedKey, cause)
    }
    if (route === 'ladder') {
      h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())] })
      expect(await h.launch(key)).toEqual({ key, action: 'retrying' })
    } else if (route === 'forced') {
      expect((await _forceResumeForPersona(personaOf(h, key), h.config)).result).toEqual({ key, action: 'retrying' })
    } else {
      await recheck(h, key, RESUME_LATCH, { ...ENDED_STATUS })
      expect(h.latch.isLatched(key)).toBe(false)
    }
    expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send' }])
    expect(h.stub.calls.getCalls).toHaveLength(readsAtResume)
    expect(h.stub.calls.spawnCalls).toHaveLength(route === 'ladder' ? 1 : 0)
    expect(h.reuseSpawns()).toEqual([])
    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.stub.calls.deleteCalls).toEqual([])
    expect(h.stub.calls.listCalls).toEqual([])
    expect(h.queued(key)).toEqual(queued)
    expect(row).toEqual(before)
    expect(getFailureCount(key)).toBe(0)
    expect(h.slowRecovery.count(key)).toBe(0)
    expect(h.startupErrors().filter(entry => entry.includes('spawn-failed'))).toEqual([])
    expect(h.errors.some(line => line.includes('ErrSessionInUse') || line.includes('session-in-use'))).toBe(true)
    const diagnostics = () => JSON.stringify([h.lines, h.errors, h.notices, h.outageNotices, h.episodeNotices, h.lostMessageNotices, h.startupErrors()])
    for (const marker of Object.values(SESSION_IN_USE_DIAGNOSTIC_MARKERS)) expect(diagnostics()).not.toContain(marker)
    expect(h.errors.some(line => line.includes('its row turned live') || line.includes('lost race'))).toBe(false)
    // A definite recheck answer clears the latch first, ending its no-arm
    // scope. The site reporter's still-latched case is covered in outage-state.
    expect(h.triggers).toEqual([{ key, kind: sessionInUseRetry.UNAVAILABLE_RETRY_CAUSE_SESSION_IN_USE }])
    expect(latchedAtArm).toEqual([false])
    expect(h.controller.isArmed(key)).toBe(true)
    expect(h.controller.isArmed(peer)).toBe(false)
    // Clearing the external holder permits the same target's next resume;
    // this forced seam invokes the same production handler as the ladder.
    h.script({ resumeError: undefined })
    expect((await _forceResumeForPersona(personaOf(h, key), h.config)).result.action).toBe('resumed')
    expect(h.stub.calls.resumeCalls).toHaveLength(2)
    expect(h.reuseSpawns()).toEqual([])
    expect(h.queued(key)).toEqual(queued)
    for (const marker of Object.values(SESSION_IN_USE_DIAGNOSTIC_MARKERS)) expect(diagnostics()).not.toContain(marker)
  })
})


test('b.rdy hostile session-in-use identifiers and descriptions stay out of diagnostics and never become action targets', async () => {
  const h = build(), key = h.keys[0]!
  const hostile = sentinelInMessage('session-holder')
  const error = errSessionInUse({ session_id: hostile, holder_instance_id: hostile, holder_state: 'waiting' })
  Object.assign(error, { errDescription: hostile })
  h.script({ resumeError: error })
  await _forceResumeForPersona(personaOf(h, key), h.config)
  expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: personaInstanceId(key), delivery: 'busy_send' }])
  expect(h.stub.calls.spawnCalls).toEqual([])
  expect(h.stub.calls.killCalls).toEqual([])
  expect(h.stub.calls.deleteCalls).toEqual([])
  expect(h.stub.calls.getCalls.every(call => call.instance_id === personaInstanceId(key))).toBe(true)
  assertNoLeak(h.captured())
})

describe('Test 19 session-in-use proof', () => {
  // Execute the integration script's oracle, following the source-audit jq
  // tests. Unique function/command matches prevent testing a copied program.
  function predicate(): string {
    const source = readFileSync(join(import.meta.dir, 'integration/test-19-fmk-reuse.sh'), 'utf8')
    const helpers = [...source.matchAll(/^t19_session_in_use\(\) \{[\s\S]*?^\}/gm)]
    expect(helpers).toHaveLength(1)
    const programs = [...helpers[0]![0].matchAll(/jq -e --arg sid[^']*'([^']+)'/g)]
    expect(programs).toHaveLength(1)
    return programs[0]![1]!
  }

  test('extracts the unique refusal predicate from the integration script', () => {
    expect(predicate().trim().length).toBeGreaterThan(0)
  })

  describe('jq 1.6 predicate', () => {
    const sid = 'target-conversation', holder = 'live-holder'
    const valid = {
      calls: 1, nativeDecode: true, baseEnvelope: false,
      details: { session_id: sid, holder_instance_id: holder, holder_state: 'waiting' },
      outcome: { called: true, counted: false, latched: false,
        result: { action: 'retrying' }, error: { name: 'ErrSessionInUse', errorClass: 'STATE' } },
    }
    let home: string
    beforeEach(() => {
      home = mkdtempSync(join(process.env.HOME!, 't19-jq-'))
      // Fail before executing the predicate with any unsupported host jq.
      const result = spawnSync('jq', ['--version'], { encoding: 'utf8', timeout: 2000,
        env: hostSafeChildEnv(home, { tools: ['jq'] }) })
      expect(result.error).toBeUndefined(); expect(result.signal).toBeNull(); expect(result.stderr).toBe('')
      expect(result.status).toBe(0); expect(result.stdout.trim()).toBe('jq-1.6')
    })
    afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }) })
    const run = (value: unknown, passes: boolean) => {
      const result = spawnSync('jq', ['-e', '--arg', 'sid', sid, '--arg', 'holder', holder, predicate()], {
        input: JSON.stringify(value), encoding: 'utf8', timeout: 2000,
        env: hostSafeChildEnv(home, { tools: ['jq'] }),
      })
      // A parse/runtime error is not a valid negative result.
      expect(result.error).toBeUndefined(); expect(result.signal).toBeNull(); expect(result.stderr).toBe('')
      expect(result.status).toBe(passes ? 0 : 1); expect(result.stdout.trim()).toBe(String(passes))
    }
    test('accepts a valid native pinned-client refusal proof', () => { run(valid, true) })
    test.each([
      ['wrong session', { ...valid, details: { ...valid.details, session_id: 'other-session' } }],
      ['missing session', { ...valid, details: { holder_instance_id: holder, holder_state: 'waiting' } }],
      ['wrong holder', { ...valid, details: { ...valid.details, holder_instance_id: 'other-holder' } }],
      ['missing holder', { ...valid, details: { session_id: sid, holder_state: 'waiting' } }],
      ['wrong holder state', { ...valid, details: { ...valid.details, holder_state: 'ended' } }],
      ['missing holder state', { ...valid, details: { session_id: sid, holder_instance_id: holder } }],
      ['missing details', { ...valid, details: null }],
      ['base envelope fallback', { ...valid, nativeDecode: false, baseEnvelope: true }],
      ['missing native decode', { ...valid, nativeDecode: undefined }],
      ['impostor native decode', { ...valid, nativeDecode: false }],
      ['counted refusal', { ...valid, outcome: { ...valid.outcome, counted: true } }],
      ['latched refusal', { ...valid, outcome: { ...valid.outcome, latched: true } }],
      ['uncalled resume', { ...valid, outcome: { ...valid.outcome, called: false } }],
      ['wrong action', { ...valid, outcome: { ...valid.outcome, result: { action: 'resumed' } } }],
      ['wrong class', { ...valid, outcome: { ...valid.outcome, error: { ...valid.outcome.error, errorClass: 'UNAVAILABLE' } } }],
      ['wrong name', { ...valid, outcome: { ...valid.outcome, error: { ...valid.outcome.error, name: 'ErrSpawnNotResumable' } } }],
      ['extra resume', { ...valid, calls: 2 }],
    ] as const)('rejects %s', (_label, proof) => { run(proof, false) })
  })
})

// ---------------------------------------------------------------------------
// Reactions In Force through every Launch Call caller (SR-3.1, SR-5.5,
// SR-11.1). A call whose end is recorded (it returned, or ended in a launch
// timeout) replaces the persona's record with the values of the one Persona
// it launched with. A refused call before it, a CONFLICT, a failed prompt
// preparation, an eligibility change and a stale window's completion record
// nothing. Teardown forgets one key; the reset seam forgets every key. Each
// case reads the shared lookup (as main() binds it: the record, else the
// applied values) at every prompt preparation and every AD launch call as it
// is made. P's prior record differs from its applied values, and its sibling
// Q keeps a record of its own.
// ---------------------------------------------------------------------------

/** A persona's two reactions, as a record holds them. */
function reactions(queued_ack_reaction: PersonaReaction, ack_reaction: PersonaReaction): ReactionsInForce {
  return { queued_ack_reaction, ack_reaction }
}

/** The two reactions `values` carry. */
function reactionsOf(values: { readonly queued_ack_reaction: PersonaReaction; readonly ack_reaction: PersonaReaction }): ReactionsInForce {
  return reactions(values.queued_ack_reaction, values.ack_reaction)
}

/** P's applied values; P's prior record (its delivered reaction Off); Q's applied values; Q's prior record. */
const OWN = reactions('own_queue', 'own_done')
const PRIOR = reactions('prior_queue', false)
const SIBLING = reactions('sibling_queue', 'sibling_done')
const SIBLING_PRIOR = reactions('sibling_prior_queue', 'sibling_prior_done')

/** Both launch-timeout forms, by their exported names. */
const LAUNCH_TIMEOUT_FORMS: readonly LaunchTimeoutForm[] = [LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT, LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE]

/** What the shared per-persona lookup answers for `key` now, as main() binds it (`reactionsInForceFor`): its record, else its applied entry's values. */
function inForce(h: RecoveryHarness, key: string): ReactionsInForce | undefined {
  return reactionsInForceOf(key, personaOf(h, key))
}

/** Persona `key`'s record alone, with no applied fallback. */
function recordOf(key: string): ReactionsInForce | undefined {
  return reactionsInForceOf(key, undefined)
}

/** Q then P with their applied values (`spec` on top of P's), P's record PRIOR and Q's SIBLING_PRIOR as earlier Launches left them, on the harness clock. */
function lifetimeBuild(spec: PersonaSpec = {}): { h: RecoveryHarness; p: string; q: string } {
  const h = buildWith([{ ...SIBLING }, { ...OWN, ...spec }], { harnessNow: true })
  const [q, p] = h.keys as [string, string]
  recordReactionsInForce({ key: p, ...PRIOR })
  recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
  return { h, p, q }
}

/** A point P's Launch Calls pass: a prompt preparation, or the AD launch call that follows it. */
type LaunchPoint = 'prepare' | 'spawn' | 'reuse' | 'resume'

/** The shared lookup's answer for P at each point its Launch Calls passed, in order. */
type PointReadings = Array<readonly [LaunchPoint, ReactionsInForce | undefined, string[]]>

function promptWarnings(h: RecoveryHarness): string[] {
  return h.errors.filter(line => line.includes('append_system_prompt_file'))
}

function expectedWarnings(h: RecoveryHarness, key: string): string[] {
  const persona = personaOf(h, key)
  return [buildOwnPromptFileWarning(persona, persona.append_system_prompt_file!), buildServerPromptFileWarning(h.config.append_system_prompt_file!)]
}

/**
 * Read the shared lookup for persona `key` at each point its Launch Calls
 * pass: at each of its prompt preparations (the preparer, which then runs
 * `prepare` and may throw), and at each AD launch call of its instance as the
 * call is made, inside the call's window. Install it after `holdCall`, so a
 * held call is read as it is made rather than once released.
 */
function watchPoints(h: RecoveryHarness, key: string, prepare?: (persona: Persona) => readonly string[]): PointReadings {
  let attempt = 0
  const readings: PointReadings = []
  const id = personaInstanceId(key)
  setSystemPromptPreparer(persona => {
    if (persona.key === key) {
      readings.push(['prepare', inForce(h, key), promptWarnings(h)])
      // A refused call's list differs in both entries from the next call's.
      attempt++
      Object.assign(persona, { append_system_prompt_file: join(h.home, `missing-own-${attempt}`),
        own_settings: { ...persona.own_settings, append_system_prompt_file: true } })
      h.config.append_system_prompt_file = join(h.home, `missing-server-${attempt}`)
    }
    return prepare ? prepare(persona) : preparePersonaSystemPrompts(persona, h.config, h.stateDir)
  })
  const client = h.stub.client
  const spawn = client.spawn.bind(client), resume = client.resume.bind(client)
  client.spawn = async params => {
    if (params.instance_id === id) readings.push([params.reuse_finished === true ? 'reuse' : 'spawn', inForce(h, key), promptWarnings(h)])
    return spawn(params)
  }
  client.resume = async params => {
    if (params.instance_id === id) readings.push(['resume', inForce(h, key), promptWarnings(h)])
    return resume(params)
  }
  return readings
}

/** A held AD call: `entered` settles once the call is made; the call goes on to the stub at `release()`. */
interface HeldCall {
  readonly entered: Promise<void>
  release(): void
}

/** Hold persona `key`'s first `verb` call that `which` accepts (any, by default) until `release()`. */
function holdCall(h: RecoveryHarness, verb: 'spawn' | 'resume' | 'get' | 'pause', key: string, which: (params: { readonly reuse_finished?: boolean }) => boolean = () => true): HeldCall {
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  const id = personaInstanceId(key)
  let held = false
  const hold = async (params: { readonly instance_id?: string; readonly reuse_finished?: boolean }): Promise<void> => {
    if (held || params.instance_id !== id || !which(params)) return
    held = true
    entered.resolve()
    await released.promise
  }
  const client = h.stub.client
  switch (verb) {
    case 'spawn': { const call = client.spawn.bind(client); client.spawn = async params => { await hold(params); return call(params) }; break }
    case 'resume': { const call = client.resume.bind(client); client.resume = async params => { await hold(params); return call(params) }; break }
    case 'get': { const call = client.get.bind(client); client.get = async params => { await hold(params); return call(params) }; break }
    case 'pause': { const call = client.pause.bind(client); client.pause = async params => { await hold(params); return call(params) }; break }
  }
  return { entered: entered.promise, release: () => released.resolve() }
}

/** One Launch Call caller (SR-5.5) as P reaches it, and the points P's Launch Calls pass up to the end of its last call. */
interface LifetimeRoute {
  readonly points: readonly LaunchPoint[]
  /** The last call's verb, as its window records it. */
  readonly verb: 'spawn' | 'resume'
  /** Script the answers that bring P's launch to its last call (a refused collision or a failed resume first, as the route says). */
  arrange(h: RecoveryHarness, p: string): void
  drive(h: RecoveryHarness, p: string): Promise<unknown>
  /** How `scriptTimedLaunch` picks out the last call, for a route also run to a launch-timeout end. */
  readonly timed?: { readonly verb: 'spawn' | 'resume'; readonly reuse?: boolean }
}

const LIFETIME_ROUTES: ReadonlyArray<readonly [string, LifetimeRoute]> = [
  ['plainSpawnOutcomeAt: the ladder\'s first plain spawn', { points: ['prepare', 'spawn'], verb: 'spawn', arrange: () => {}, drive: (h, p) => h.launch(p), timed: { verb: 'spawn', reuse: false } }],
  ['plainSpawnOutcomeAt: the retry spawn after a refused collision whose get answers ErrSpawnNotFound', {
    points: ['prepare', 'spawn', 'prepare', 'spawn'],
    verb: 'spawn',
    arrange: h => h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], getQueue: [cannedErr(errSpawnNotFound())] }),
    drive: (h, p) => h.launch(p),
  }],
  ['plainSpawnOutcomeAt: the spawn after a refused collision and the resume\'s ErrSpawnNotFound', {
    points: ['prepare', 'spawn', 'prepare', 'resume', 'prepare', 'spawn'],
    verb: 'spawn',
    arrange: (h, p) => h.script({ ...collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION)), resumeError: errSpawnNotFound() }),
    drive: (h, p) => h.launch(p),
  }],
  ['reuseSpawnForPersona: the reuse after a refused collision (an ended row in another directory)', {
    points: ['prepare', 'spawn', 'prepare', 'reuse'],
    verb: 'spawn',
    arrange: (h, p) => h.script(collided(h, personaOf(h, p), finishedRow(h, p, { cwd: h.home }))),
    drive: (h, p) => h.launch(p),
    timed: { verb: 'spawn', reuse: true },
  }],
  ['launchPrepared: the ladder\'s resume after a refused collision', {
    points: ['prepare', 'spawn', 'prepare', 'resume'],
    verb: 'resume',
    arrange: (h, p) => h.script(collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION))),
    drive: (h, p) => h.launch(p),
    timed: { verb: 'resume' },
  }],
  ['the covered reconnect\'s resume', { points: ['prepare', 'resume'], verb: 'resume', arrange: () => {}, drive: coveredResume }],
]

describe('Reactions In Force: only a recorded Launch Call end replaces the record, with the values of the Persona it launched with', () => {
  beforeEach(() => { _resetReactionsInForce() })
  afterEach(() => { _resetReactionsInForce() })

  test.each(LIFETIME_ROUTES)('%s, returned: every point up to its end reads P\'s prior record; its end replaces it; Q keeps its own', async (_caller, route) => {
    const { h, p, q } = lifetimeBuild()
    route.arrange(h, p)
    const readings = watchPoints(h, p)
    await route.drive(h, p)
    await h.settle()
    expect(readings).toEqual(route.points.map(point => [point, PRIOR, []]))
    expect(promptWarnings(h)).toEqual(expectedWarnings(h, p))
    expect(launchCallWindowOf(p)).toMatchObject({ verb: route.verb, end: LAUNCH_CALL_END_RETURNED })
    expect(recordOf(p)).toEqual(OWN)
    expect([recordOf(q), inForce(h, q)]).toEqual([SIBLING_PRIOR, SIBLING_PRIOR])
  })

  test.each(LIFETIME_ROUTES.flatMap(([caller, route]) => (route.timed === undefined ? [] : LAUNCH_TIMEOUT_FORMS.map(form => [caller, form, route, route.timed!] as const))))(
    '%s, ended in a launch timeout (%s): every earlier point reads P\'s prior record; the timed-out call\'s end replaces it; Q keeps its own',
    async (_caller, form, route, timed) => {
      const { h, p, q } = lifetimeBuild()
      route.arrange(h, p)
      const t = scriptTimedLaunch(h, p, { ...timed, end: form })
      h.script({ statusFn: () => (t.window()?.endMs !== undefined ? t.statusRow() : cannedStatusResult()) })
      const readings = watchPoints(h, p)
      await route.drive(h, p)
      await h.settle()
      expect(readings).toEqual(route.points.map(point => [point, PRIOR, []]))
      expect(promptWarnings(h)).toEqual(expectedWarnings(h, p))
      expect(launchCallWindowOf(p)).toMatchObject({ verb: route.verb, end: LAUNCH_CALL_END_LAUNCH_TIMEOUT })
      expect(recordOf(p)).toEqual(OWN)
      expect([recordOf(q), inForce(h, q)]).toEqual([SIBLING_PRIOR, SIBLING_PRIOR])
    },
  )

  test('a CONFLICT answer records no end: P keeps its prior record, Q its own', async () => {
    const { h, p, q } = lifetimeBuild()
    h.script({ spawnError: errTmuxSessionConflict('spawn', 'scan-leftover') })
    const readings = watchPoints(h, p)
    expect(await h.launch(p)).toEqual({ key: p, action: 'latched' })
    await h.settle()
    expect(readings).toEqual([['prepare', PRIOR, []], ['spawn', PRIOR, []]])
    expect(promptWarnings(h)).toEqual([])
    expect(launchCallWindowOf(p)).toMatchObject({ verb: 'spawn' })
    expect(launchCallWindowOf(p)?.end).toBeUndefined()
    expect(recordOf(p)).toEqual(PRIOR)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('an ordinary launch error discards its warnings and only a later successful attempt emits its own', async () => {
    const { h, p } = lifetimeBuild()
    h.script({ spawnQueue: [cannedErr(errTmuxSessionCreate('spawn'))] })
    watchPoints(h, p)
    const failed = await h.launch(p)
    assertNoLeak(failed)
    expect(failed).toMatchObject({ key: p, action: 'failed', countedClass: true })
    expect(launchCallWindowOf(p)?.end).toBeUndefined()
    expect(recordOf(p)).toEqual(PRIOR)
    expect(promptWarnings(h)).toEqual([])
    const discarded = expectedWarnings(h, p)
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(expectedWarnings(h, p)).not.toEqual(discarded)
    expect(promptWarnings(h)).toEqual(expectedWarnings(h, p))
    expect(recordOf(p)).toEqual(OWN)
  })

  test('when another window replaces a held call, only the replacement commits its warnings and reactions', async () => {
    const { h, p } = lifetimeBuild()
    const held = holdCall(h, 'spawn', p)
    watchPoints(h, p)
    const earlier = h.launch(p)
    await held.entered
    const replacement = replaceApplied(h, p, AFTER_REACTIONS)
    try {
      expect(promptWarnings(h)).toEqual([])
      const later = await reuseSpawnForPersona(replacement, h.config, { isStartup: false, lastRead: latchRowStateRead('ended') })
      assertNoLeak(later)
      expect(launchCallWindowOf(p)?.end).toBe(LAUNCH_CALL_END_RETURNED)
      expect(promptWarnings(h)).toEqual(expectedWarnings(h, p))
    } finally { held.release() }
    expect((await earlier).action).toBe('spawned')
    await h.settle()
    expect(recordOf(p)).toEqual(AFTER_REACTIONS)
    expect(promptWarnings(h)).toEqual(expectedWarnings(h, p))
  })

  test('a failed prompt preparation makes no AD call and records nothing', async () => {
    const { h, p, q } = lifetimeBuild()
    const readings = watchPoints(h, p, persona => preparePersonaSystemPrompts(persona, h.config, h.stateDir, persona.key === p ? { writeFile: () => { throw Object.assign(new Error('injected write failure'), { code: 'EIO' }) } } : {}))
    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(readings).toEqual([['prepare', PRIOR, []]])
    expect(promptWarnings(h)).toEqual([])
    expect([h.stub.calls.spawnCalls, h.stub.calls.resumeCalls]).toEqual([[], []])
    expect(launchCallWindowOf(p)).toBeUndefined()
    expect(recordOf(p)).toEqual(PRIOR)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('an eligibility change while its call is in flight (PersonaEligibilityChanged) records nothing', async () => {
    const { h, p, q } = lifetimeBuild()
    const original = personaOf(h, p)
    const held = holdCall(h, 'spawn', p)
    const readings = watchPoints(h, p)
    const work = h.launch(p)
    await held.entered
    h.config.personas = h.config.personas.map(persona => (persona.key === p ? refusedPersona(original) : persona))
    held.release()
    expect(await work).toEqual({ key: p, action: 'deferred' })
    await h.settle()
    expect(readings).toEqual([['prepare', PRIOR, []], ['spawn', PRIOR, []]])
    expect(promptWarnings(h)).toEqual([])
    expect(launchCallWindowOf(p)?.end).toBeUndefined()
    expect(recordOf(p)).toEqual(PRIOR)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('a call whose window is no longer P\'s latest when it returns (a stale window) records nothing', async () => {
    const { h, p, q } = lifetimeBuild()
    const held = holdCall(h, 'spawn', p)
    const readings = watchPoints(h, p)
    const work = h.launch(p)
    await held.entered
    // What P's teardown does once P's launch has settled, here while its call is in flight.
    forgetLaunchCalls(p)
    held.release()
    expect((await work).action).toBe('spawned')
    await h.settle()
    expect(readings).toEqual([['prepare', PRIOR, []], ['spawn', PRIOR, []]])
    expect(promptWarnings(h)).toEqual([])
    expect(launchCallWindowOf(p)).toBeUndefined()
    expect(recordOf(p)).toBeUndefined()
    expect(inForce(h, p)).toEqual(OWN)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('teardown forgets P\'s record before its kill, and only P\'s: P\'s lookup falls back to its applied values until a relaunch records them; the reset seam forgets every record', async () => {
    const { h, p, q } = lifetimeBuild()
    const atKill: unknown[] = []
    const kill = h.stub.client.kill.bind(h.stub.client)
    h.stub.client.kill = async params => {
      atKill.push(recordOf(p))
      return kill(params)
    }
    await h.drive(killPersonaInstanceForTeardown(p, { clock: h.killRetryClock }))
    expect(atKill).toEqual([undefined])
    expect(recordOf(p)).toBeUndefined()
    expect(inForce(h, p)).toEqual(OWN)
    expect([recordOf(q), inForce(h, q)]).toEqual([SIBLING_PRIOR, SIBLING_PRIOR])
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(recordOf(p)).toEqual(OWN)
    _resetInFlightLaunches()
    expect([recordOf(p), recordOf(q)]).toEqual([undefined, undefined])
    expect(inForce(h, q)).toEqual(SIBLING)
  })
})


// ---------------------------------------------------------------------------
// One Persona per Launch Call across an applied replacement (SR-5.5). A spawn
// keeps the Persona its params were built from for its start values (SR-5.1),
// its prompt preparation and its record, whatever is applied while it is in
// flight; only the delivery read at the client call is the current entry's
// (protected above). A resume takes the applied Persona read for its own call:
// a replacement applied before that call reaches its preparation and record,
// and one applied after the call has started does not.
// ---------------------------------------------------------------------------

/** P's start values and reactions before an applied replacement, and after it. */
const BEFORE = { model: 'before-test-model', effort: 'high', queued_ack_reaction: 'before_queue', ack_reaction: 'before_done' } as const
const AFTER = { model: 'after-test-model', effort: 'low', queued_ack_reaction: 'after_queue', ack_reaction: false } as const

/** A reaction-only replacement. */
const AFTER_REACTIONS = reactionsOf(AFTER)

/** The fields a case replaces in an applied entry. */
type Replaced = Partial<Pick<Persona, 'model' | 'effort' | 'queued_ack_reaction' | 'ack_reaction' | 'agent_delivery' | 'append_system_prompt_file'>>

/** Replace persona `key`'s applied entry with a copy carrying `values`, as an applied configuration change does; answers the new entry. */
function replaceApplied(h: RecoveryHarness, key: string, values: Replaced): Persona {
  const current = personaOf(h, key)
  h.config.personas = h.config.personas.map(persona => (persona.key === key ? { ...current, ...values } : persona))
  return personaOf(h, key)
}

function replacementPrompt(h: RecoveryHarness, key: string): Replaced {
  writeFileSync(ownPrompt(h, key), PRIVATE_PROMPT)
  h.config.append_system_prompt_file = join(h.home, 'shared.md')
  writeFileSync(h.config.append_system_prompt_file, 'shared')
  const after = join(h.home, 'after.md')
  writeFileSync(after, 'replacement')
  return { append_system_prompt_file: after }
}

/** Every Persona persona `key`'s prompt preparations receive, in order. */
function preparedFor(h: RecoveryHarness, key: string): Persona[] {
  const prepared: Persona[] = []
  setSystemPromptPreparer(persona => {
    if (persona.key === key) prepared.push(persona)
    return preparePersonaSystemPrompts(persona, h.config, h.stateDir)
  })
  return prepared
}

/** A spawn caller, and how P's launch reaches its spawn. */
const HELD_SPAWNS: ReadonlyArray<readonly [string, { readonly reuse: boolean; arrange(h: RecoveryHarness, p: string): void }]> = [
  ['plainSpawnOutcomeAt (the ladder\'s first plain spawn)', { reuse: false, arrange: () => {} }],
  ['reuseSpawnForPersona (the ladder\'s reuse of an ended row in another directory)', { reuse: true, arrange: (h, p) => h.script(collided(h, personaOf(h, p), finishedRow(h, p, { cwd: h.home }))) }],
]

describe('one Persona per Launch Call across an applied replacement (SR-5.5)', () => {
  beforeEach(() => { _resetReactionsInForce() })
  afterEach(() => { _resetReactionsInForce() })

  test.each(HELD_SPAWNS)('%s: a replacement applied while its AD call is held reaches none of its start values, preparation or record; the next Launch takes the replacement whole', async (_caller, route) => {
    const h = buildWith([{ ...SIBLING, model: 'sibling-test-model' }, { ...BEFORE }]), [q, p] = h.keys as [string, string]
    recordReactionsInForce({ key: p, ...PRIOR })
    recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
    const before = personaOf(h, p)
    route.arrange(h, p)
    const prompt = replacementPrompt(h, p)
    const prepared = preparedFor(h, p)
    const held = holdCall(h, 'spawn', p, params => (params.reuse_finished === true) === route.reuse)
    const plain = expectedPlainSpawn(h, p, BEFORE)
    const work = h.launch(p)
    await held.entered
    const after = replaceApplied(h, p, { ...AFTER, ...prompt })
    try { expect(recordOf(p)).toEqual(PRIOR) } finally { held.release() }
    expect((await work).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls).toEqual(route.reuse ? [plain, { ...plain, reuse_finished: true }] : [plain])
    expect(prepared).toHaveLength(route.reuse ? 2 : 1)
    for (const persona of prepared) expect(persona).toBe(before)
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes(PRIVATE_PROMPT, 'shared'))
    expect(recordOf(p)).toEqual(reactionsOf(BEFORE))
    // The next Launch takes the replacement whole.
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls.at(-1)).toEqual(expectedPlainSpawn(h, p, AFTER))
    expect(prepared.at(-1)).toBe(after)
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes('replacement', 'shared'))
    expect(recordOf(p)).toEqual(AFTER_REACTIONS)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('plainSpawnOutcomeAt: a replacement applied during its prompt preparation changes delivery and the Shared file; its start values and record stay the captured Persona\'s', async () => {
    const h = buildWith([{ ...SIBLING }, { ...BEFORE, agent_delivery: 'busy_send' }]), [q, p] = h.keys as [string, string]
    recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
    const oldDefault = join(h.home, 'old.md'), newDefault = join(h.home, 'new.md')
    writeFileSync(oldDefault, 'earlier default')
    writeFileSync(newDefault, 'new default')
    h.config.append_system_prompt_file = oldDefault
    const before = replaceApplied(h, p, { append_system_prompt_file: oldDefault })
    const plain = expectedPlainSpawn(h, p, BEFORE)
    const prepared: Persona[] = []
    setSystemPromptPreparer(persona => {
      if (persona.key !== p) return []
      prepared.push(persona)
      h.config.append_system_prompt_file = newDefault
      replaceApplied(h, p, { ...AFTER, agent_delivery: 'typed', append_system_prompt_file: newDefault })
      return preparePersonaSystemPrompts(persona, h.config, h.stateDir)
    })
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls).toEqual([{ ...plain, delivery: 'typed', template: DELIVERY_TEMPLATES.typed }])
    expect(prepared).toHaveLength(1)
    expect(prepared[0]).toBe(before)
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes('earlier default', 'new default'))
    expect(recordOf(p)).toEqual(reactionsOf(BEFORE))
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  // Review R1's regression and its control.
  test.each([
    ['while the collision ladder\'s get is held: the following resume\'s preparation and its record take the replacement (review R1)', 'get'],
    ['once its resume call has started: the resume keeps the Persona it read for that call', 'resume'],
  ] as const)('launchPrepared, a prompt and reaction replacement applied %s', async (_when, verb) => {
    const h = buildWith([{ ...SIBLING }, { ...OWN }]), [q, p] = h.keys as [string, string]
    recordReactionsInForce({ key: p, ...PRIOR })
    recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
    const before = personaOf(h, p)
    h.script(collided(h, before, finishedRow(h, p, WITH_SESSION)))
    const held = holdCall(h, verb, p)
    const prompt = replacementPrompt(h, p)
    const prepared = preparedFor(h, p)
    const work = h.launch(p)
    await held.entered
    const after = replaceApplied(h, p, { ...AFTER_REACTIONS, ...prompt })
    held.release()
    expect((await work).action).toBe('resumed')
    await h.settle()
    expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: personaInstanceId(p), delivery: after.agent_delivery }])
    // The refused plain spawn's preparation came before the change; the resume's own preparation follows the Persona the resume read.
    expect(prepared).toHaveLength(2)
    expect(prepared[0]).toBe(before)
    expect(prepared[1]).toBe(verb === 'get' ? after : before)
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes(verb === 'resume' ? PRIVATE_PROMPT : 'replacement', 'shared'))
    expect(recordOf(p)).toEqual(verb === 'get' ? AFTER_REACTIONS : OWN)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test.each([
    ['while its pause is held, before the resume reads the applied Persona: the resume\'s preparation and its record take the replacement', 'pause'],
    ['once its resume call has started: the resume keeps the Persona it read for that call', 'resume'],
  ] as const)('the covered reconnect\'s resume, a prompt and reaction replacement applied %s', async (_when, verb) => {
    const h = buildWith([{ ...SIBLING }, { ...OWN }]), [q, p] = h.keys as [string, string]
    recordReactionsInForce({ key: p, ...PRIOR })
    recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
    const before = personaOf(h, p)
    const held = holdCall(h, verb, p)
    const prompt = replacementPrompt(h, p)
    const prepared = preparedFor(h, p)
    const work = coveredResume(h, p)
    await held.entered
    const after = replaceApplied(h, p, { ...AFTER_REACTIONS, ...prompt })
    try {
      if (verb === 'resume') expect(promptFiles(h.stateDir, p)).toEqual(promptBytes(PRIVATE_PROMPT, 'shared'))
    } finally { held.release() }
    await work
    expect(h.stub.calls.resumeCalls).toHaveLength(1)
    expect(prepared).toHaveLength(1)
    expect(prepared[0]).toBe(verb === 'pause' ? after : before)
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes(verb === 'resume' ? PRIVATE_PROMPT : 'replacement', 'shared'))
    expect(recordOf(p)).toEqual(verb === 'pause' ? AFTER_REACTIONS : OWN)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test.each(['spawn', 'get'] as const)('confirmation during %s keeps the captured start values and inherited prompt, then the next Launch takes the confirmed Persona', async verb => {
    const { reload, run, h, personas, top } = await confirmedRecovery({}, true)
    const [q, p] = h.keys as [string, string]
    const before = personaOf(h, p), started = recordOf(p), neighbour = recordOf(q)
    // The start recorded each persona's Effective values, as main() does after resolveStart.
    expect(started).toEqual(reactionsOf(before))
    expect(neighbour).toEqual(reactionsOf(personaOf(h, q)))
    const prepared = preparedFor(h, p)
    const own = join(h.home, 'own.md'), shared = join(h.home, 'server.md')
    writeFileSync(own, PRIVATE_PROMPT)
    writeFileSync(shared, 'new default')
    if (verb === 'get') h.script(collided(h, before, finishedRow(h, p, { cwd: h.home })))
    const held = holdCall(h, verb, p)
    const plain = expectedPlainSpawn(h, p, before)
    const work = h.launch(p)
    await held.entered
    const confirmed = { append_system_prompt_file: own, model: 'bravo-confirmed-model', effort: 'low', queued_ack_reaction: 'confirmed_queue', ack_reaction: false } as const
    // Detection's pending file is leak checked while it exists, before the confirmation renames it and the next check applies it.
    try {
      await previewReload(reload, run, { ...top, append_system_prompt_file: shared, personas: [personas[0]!, { ...personas[1]!, ...confirmed }] })
      reload.confirm()
      await run.ticks.tick()
      expect(personaOf(h, p)).toMatchObject(confirmed)
      expect(recordOf(p)).toEqual(started)
    } finally { held.release() }
    const after = personaOf(h, p)
    expect((await work).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls).toEqual(verb === 'get' ? [plain, { ...plain, reuse_finished: true }] : [plain])
    expect(prepared).toHaveLength(verb === 'get' ? 2 : 1)
    for (const persona of prepared) expect(persona).toBe(before)
    expect(recordOf(p)).toEqual(started)
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes('old default', verb === 'get' ? 'new default' : 'old default'))
    await previewReload(reload, run, { ...top, personas })
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls.at(-1)).toEqual(expectedPlainSpawn(h, p, confirmed))
    expect(prepared.at(-1)).toBe(after)
    expect(promptFiles(h.stateDir, p)).toEqual(promptBytes(PRIVATE_PROMPT, 'new default'))
    expect(recordOf(p)).toEqual(reactionsOf(confirmed))
    expect(recordOf(q)).toEqual(neighbour)
    assertNoLeak(run.captured())
  })


  test('confirmed prompts reach kept conversations on their next resume, including the Shared file for earlier releases', async () => {
    const h = makeReloadHarness({ personaConfigDirs: true })
    reloads.push(h)
    const alpha = h.persona('alpha', { agent_delivery: 'typed' }), bravo = h.persona('bravo', { agent_delivery: 'busy_send' })
    const personas = [alpha, bravo]
    const start = { personas, session_restart_delay: 0, health_check_interval: 0, system_prompt_mode: 'none' as const }
    h.materialize(...personas)
    h.writeRecord(start)
    h.writeConfig(start)
    // Pre-existing rows have conversations but no per-persona argument supplied by this run.
    for (const persona of personas) h.seedRow(persona, { state: 'ended' })
    const previous = process.env['SLACK_STATE_DIR']
    process.env['SLACK_STATE_DIR'] = h.stateDir
    try {
      const run = h.build({ realLaunch: true, delivery: true, onReconnectEnter: (_key, register) => { register() } })
      setSystemPromptPreparer(persona => preparePersonaSystemPrompts(persona, run.controller.applied()!.config, h.stateDir))
      expect(run.resolveStart().kind).toBe('applied')
      await run.queueReady
      await run.controller.runStartBringUp()
      expect(run.startDetection()).toBe(true)
      await run.ticks.tick()
      const composition = run.composition!, ad = composition.agentDirector
      const keys = personas.map(persona => h.key(persona.name))
      for (const key of keys) {
        expect((await readPersonaOwnRow(key, { site: 'reconnect', what: 'launch reported in' })).kind).toBe('row')
        expect(promptFiles(h.stateDir, key)).toEqual([TAG_DESCRIPTION, TAG_DESCRIPTION])
      }
      const conversations = () => personas.map(persona => h.conversationOf(persona.name))
      const rows = () => personas.map(persona => h.rowOf(persona.name))
      const kept = conversations(), started = rows()
      for (const life of kept) expect(life?.sessionId).toBeDefined()
      for (const row of started) expect(row?.state).toBe('waiting')
      const own = join(h.root, 'own.md'), shared = join(h.root, 'shared.md')
      writeFileSync(own, PRIVATE_PROMPT)
      writeFileSync(shared, 'server')
      const cp = run.checkpoint(), calls = composition.agentDirectorCalls.length
      const launchCalls = ad.resumeCalls.length
      await previewReload(h, run, { ...start, system_prompt_mode: 'append', append_system_prompt_file: shared,
        personas: [{ ...alpha, append_system_prompt_file: own, system_prompt_mode: 'append' }, bravo] })
      h.confirm()
      await run.ticks.tick()
      expect(h.pendingExists()).toBe(false)
      expect(run.since(cp)).toMatchObject({ lifecycle: [], slackBuilds: 0, slackCalls: [] })
      expect(composition.agentDirectorCalls.slice(calls)).toEqual([])
      expect(rows()).toEqual(started)
      expect(conversations()).toEqual(kept)
      for (const key of keys) expect(promptFiles(h.stateDir, key)).toEqual([TAG_DESCRIPTION, TAG_DESCRIPTION])
      await previewReload(h, run, start) // opposite edit stays pending
      for (const [index, persona] of personas.entries()) {
        const key = keys[index]!, peer = personas[1 - index]!
        const peerCalls = composition.instanceCallsOf(peer.name)
        const peerPath = personalPath(h.stateDir, h.key(peer.name)), untouched = readFileSync(peerPath, 'utf8')
        const bytes = `server at launch ${index}`
        writeFileSync(shared, bytes)
        h.seedRow(persona, { state: 'ended' })
        expect(await run.relaunch(persona.name)).toBe(LAUNCH_RESUMED_UNREPORTED)
        expect(promptFiles(h.stateDir, key)).toEqual(promptBytes(index === 0 ? PRIVATE_PROMPT : bytes, bytes))
        expect(readFileSync(peerPath, 'utf8')).toBe(untouched)
        expect(composition.instanceCallsOf(peer.name)).toEqual(peerCalls)
        expect(conversations()).toEqual(kept)
      }
      expect(ad.resumeCalls.slice(launchCalls)).toEqual(keys.map((key, i) => ({ instance_id: personaInstanceId(key), delivery: personas[i]!.agent_delivery })))
      const captured = run.captured({ ad, files: [...keys.map(key => personalPath(h.stateDir, key)), botSystemPromptPath(h.stateDir)].map(path => writtenFile(path)) })
      assertNoLeak(captured)
      expect(JSON.stringify(captured)).not.toContain(PRIVATE_PROMPT)
    } finally {
      if (previous === undefined) delete process.env['SLACK_STATE_DIR']
      else process.env['SLACK_STATE_DIR'] = previous
    }
  })
})
