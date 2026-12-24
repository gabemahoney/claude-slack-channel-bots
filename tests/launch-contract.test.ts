import * as sessionInUseRetry from '../src/unavailable-retry.ts'
import { errSessionInUse, markedSessionInUse, SESSION_IN_USE_DIAGNOSTIC_MARKERS } from './test-helpers/agent-director-stub.ts'
import { LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT, LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE, type LaunchTimeoutForm } from '../src/ad-error-class.ts'
import { _resetReactionsInForce, reactionsInForceOf, recordReactionsInForce, type ReactionsInForce } from '../src/persona-reactions.ts'
import { errResumeFromMismatch } from './test-helpers/agent-director-stub.ts'
import { bindHandoff, expectHandoffLines } from './test-helpers/recovery-harness.ts'
import { handoffAcceptedLine, handoffFailedLine } from '../src/handoff-outcome.ts'
import { describeReportedAdFailure } from '../src/ad-error-class.ts'
import { LATCH_RECHECK_INTERVAL_MS } from '../src/conflict-latch.ts'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { createBusySendTimingStore, openBusySendTimingStore, setBusySendTimingStore, launchedBusySendTiming } from '../src/busy-send-timing.ts'
/** every actual launch prepares current bytes and fails closed, and every plain and reuse spawn passes its persona's own start arguments and Start Labels. */
import { afterEach, describe, expect, test, beforeEach, spyOn } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { parse } from 'smol-toml'
import * as adSettings from '../src/ad-settings.ts'
import { CLAUDE_PROFILE, CODEX_PROFILE, type SupportedAgent } from '../src/agent-profiles.ts'
import { _resetRunningAgents, runningAgentOf } from '../src/running-agent.ts'
import { reuseSpawnForPersona, _resetInFlightLaunches, killPersonaInstanceForTeardown, LAUNCH_CALL_END_RETURNED, LAUNCH_CALL_END_LAUNCH_TIMEOUT, REUSE_SWITCH_HISTORY_CLAUSE, switchDroppedArgsLine, buildSpawnParams, _setConfigDirFs, _resetConfigDirFs, _forceResumeForPersona, _forceReuseSpawnForPersona, compareRowToPersona, launchSession, setSystemPromptPreparer, launchForLiveRowSequence, setDeliveryPersonaLookup, spawnForPersona, plainSpawnOutcomeAt, reconnectMcpWithCause, readPersonaOwnRow, launchCallWindowOf, forgetLaunchCalls, ownLaunchRecordOf } from '../src/session-manager.ts'
import { agentSwitchFreshStartLine, LIVE_ROW_LAUNCH_RESUME, LIVE_ROW_LAUNCH_REUSE, LIVE_ROW_SEQUENCE_ENTRY_GET } from '../src/live-row-sequence.ts'
import { renderPersonaRef, CONFIG_DIR_LABEL_PREFIX, EFFORT_LABEL_KEY, EFFORT_LABEL_PREFIX, effortLabelValue, MODEL_LABEL_KEY, MODEL_LABEL_PREFIX, modelLabelValue, PERSONA_LABEL_PREFIX, personaInstanceId, personaSpawnEnv, personaTmuxSessionName, SERVICE_LABEL, personaPromptFilePath } from '../src/persona-identity.ts'
import { MAX_LOGGED_MESSAGE_LENGTH } from '../src/persona-connection-errors.ts'
import { REDACTED_TOKEN_PLACEHOLDER, REDACTED_URL_PLACEHOLDER } from '../src/slack-log-redaction.ts'
import { BOT_TOKEN_PREFIX, fakeToken, sentinelInMessage, sentinelTicketUrl, assertNoLeak } from './test-helpers/credentials.ts'
import { cannedSpawnResult, errSpawnDeniedFlag, errTmuxSessionCreate, errTmuxUnresponsiveLaunchTimeout, errCallTimeout, errCwdNotFound, cannedErr, cannedStatusResult, errInstanceIdCollision, errNoSessionId, errSpawnNotFound, type PersonaGetResultOverrides, cannedOk, errTmuxSessionConflict, errTmuxUnresponsive, STUB_TMUX_SESSION_NAME } from './test-helpers/agent-director-stub.ts'
import { type SpawnResult, type SpawnParams, type GetResult, type ResumeParams } from 'agent-director'
import { MAX_LAUNCH_ARGUMENT_BYTES } from '../src/codex-launch-args.ts'
import { writeAgentDirectorConfig } from './test-helpers/ad-settings.ts'
import { personaPromptFileOversizedLine, botSystemPromptPath, createLaunchPromptPreparer, personaPromptFileUnreadableLine, serverWidePromptFileUnreadableLine, type PromptFileOverrides } from '../src/bot-system-prompt.ts'
import { getFailureCount } from '../src/backoff.ts'
import {
  AgentDirectorError, ErrReservedEnvKey, ErrCwdMissing, ErrCwdNotAPath, ErrRelayModeInvalid,
  ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported,
  ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported, ErrModelMissing, ErrHostCredentialMissing,
  ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong,
  ErrTemplateNotFound, ErrTemplateMalformed, ErrTemplateNameUnsafe, ErrTemplateAgentMissing,
  ErrClientClosed, ErrBunVersionTooOld, ErrCallerCwdUnreachable,
  ErrSystemInstallNotFound, ErrSystemInstallTooOld, ErrSystemInstallUnreachable, ErrSystemInstallDisappeared,
  ErrStoreOpen, ErrSchemaMismatch, ErrSchemaMigrationRequired, ErrOldLayout, ErrUnknownVerb, ErrInternal,
} from '../src/agent-director-errors.ts'
import { createDeliveryLifecycle } from '../src/delivery-lifecycle.ts'
import { runEnabledReconnectBranch } from './test-helpers/covered-reconnect.ts'
import { COVERED_AD_VERSION, BELOW_CLIENT_MIN_VERSION, CLIENT_MIN_VERSION } from './test-helpers/agent-director-versions.ts'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { join } from 'node:path'
import { buildTemplateParams, buildPersonaAgentArgs, deriveMemoryReadAllowRule, EFFORT_ARG_PREFIX, MODEL_ARG_PREFIX } from '../src/agent-director-template.ts'
import { type Persona, type PersonaReaction, type EffortLevel, type PersonaConfig, MCP_SERVER_NAME, resolveServerStateDir, AGENT_DELIVERY_VALUES, type AgentDelivery } from '../src/config.ts'
import { LATCH_CASE_LEFTOVER, LATCH_CASE_NO_VALID_ID, LATCH_ROW_STATE_NO_ROW, latchRowStateRead, REFUSED_OPERATION_PLAIN_SPAWN, REFUSED_OPERATION_RESUME, REFUSED_OPERATION_REUSE_SPAWN, type ConflictLatchSetInput } from '../src/conflict-latch.ts'
import { LIVENESS_DEAD_ROW_ENDED } from '../src/liveness-reading.ts'
import { REPLY_TOOL_PREALLOWED_LABEL } from '../src/reply-reminder.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import { _setDeliveryLifecycle } from '../src/server.ts'
import { scriptTimedLaunch, collided, makeRecoveryHarness, personaOf, personaRow, type RecoveryHarness, type RecoveryHarnessOptions, type RecoveryStubScript, launchThroughSequence, retryNow, scriptLiveRowElsewhere } from './test-helpers/recovery-harness.ts'
import { requireClaudePersona, type PersonaSpec, refusedPersona } from './test-helpers/persona-config.ts'
/**
 * The production launch gate: the preparer `server.ts` and both integration
 * drivers install (`createLaunchPromptPreparer`) runs before every Launch
 * Call with that call's `Persona`, writes its Persona Prompt File and the
 * Shared Prompt File, and fails closed; every plain and reuse spawn names the
 * persona's own file through per-call `agent_args` and carries the persona's
 * one Memory-Read Rule, and no other persona's, as its per-call `allow`; and
 * Codex resumes send only the instance id; Claude resumes also select current
 * delivery and, for Busy Send, its timing-derived send_mode.
 */
import { useImmediateTypingLifecycle } from './test-helpers/legacy-typing.ts'
import { makeReloadHarness, type ReloadHarness } from './test-helpers/reload-harness.ts'
import { confirmReload, previewReload } from './test-helpers/reload-confirmation.ts'
useImmediateTypingLifecycle()
// SR-3.2's independent oracle: deliberately not derived from the production mapping.
const DELIVERY_TEMPLATES: Record<AgentDelivery, string> = { busy_send: 'slack-channel-bot', typed: 'slack-channel-bot-typed' }
function expectNoAgentDefaults(params: object): void {
  for (const field of ['confirmed_delivery', 'confirm_from_transcripts', 'busy_send_timing', 'if_row_version', 'allow_pending', 'prompt']) expect(Object.hasOwn(params, field)).toBe(false)
  if ('delivery' in params && params.delivery === 'busy_send') {
    expect('send_mode' in params && ['steer_turn', 'wait_turn'].includes(String(params.send_mode))).toBe(true)
  } else expect(Object.hasOwn(params, 'send_mode')).toBe(false)
}
function expectedResume(h: RecoveryHarness, key: string): ResumeParams {
  const persona = requireClaudePersona(personaOf(h, key))
  return { instance_id: personaInstanceId(key), delivery: persona.agent_delivery,
    ...(persona.agent_delivery === 'busy_send' ? { send_mode: persona.busy_send_timing === 'after_turn' ? 'wait_turn' as const : 'steer_turn' as const } : {}) }
}
const runs: RecoveryHarness[] = []
beforeEach(_resetRunningAgents)
afterEach(_resetRunningAgents)
const reloads: ReloadHarness[] = []
afterEach(() => { setBusySendTimingStore(undefined); setSystemPromptPreparer(undefined); for (const h of runs.splice(0)) { try { for (const params of [...h.stub.calls.spawnCalls, ...h.stub.calls.resumeCalls]) expectNoAgentDefaults(params); assertNoLeak(h.captured()) } finally { h.cleanup() } } })
afterEach(async () => { for (const h of reloads.splice(0)) { try { for (const run of h.runs) { expect(run.slackPosts()).toEqual([]); assertNoLeak(run.captured()) } } finally { await h.cleanup() } } })
function build(options: RecoveryHarnessOptions = {}) { const h = makeRecoveryHarness({ harnessNow: true, ...options }); runs.push(h); return h }
function buildWith(personas: PersonaSpec[], options: RecoveryHarnessOptions = {}) { const h = makeRecoveryHarness({ ...options, personas }); runs.push(h); return h }

/** The lines the installed preparer's own sink received. */
let preparerLog: string[] = []

/** Install the production launch preparer over the suite's configuration, as `server.ts` and the drivers build it. */
function installPreparer(h: RecoveryHarness, promptOverrides?: PromptFileOverrides): void {
  preparerLog = []
  setSystemPromptPreparer(createLaunchPromptPreparer({
    appliedConfig: () => h.config,
    stateDir: h.stateDir,
    removeLegacyReplyHooks: () => {},
    log: line => preparerLog.push(line),
    ...(promptOverrides === undefined ? {} : { promptOverrides }),
  }))
}

/** SR-5.1's `agent_args` for persona `key`, from `config`: built here, never through the builder under test. */
function expectedAgentArgs(h: RecoveryHarness, key: string, config: Pick<PersonaConfig, 'mcp_config_path' | 'fresh_system_prompt'> = h.config): string[] {
  return [
    '--mcp-config', config.mcp_config_path,
    '--append-system-prompt-file', personaPromptFilePath(h.stateDir, key),
    '--allowedTools', `mcp__${MCP_SERVER_NAME}__reply`,
    expectedMemoryRule(personaOf(h, key).claude_config_dir ?? join(h.home, '.claude')),
    '--disallowedTools', 'AskUserQuestion',
    ...(config.fresh_system_prompt === false ? [] : ['--system-prompt-snapshot', 'off']),
  ]
}

/** SR-2.2's Memory-Read Rule for the absolute config dir `dir`: built here, never through the derivation under test. */
function expectedMemoryRule(dir: string): string {
  return `Read(/${dir}/projects/*/memory/**)`
}

/** Give persona `key` its own claude_config_dir under the harness's home, where the launch's config-dir check resolves it. */
function useOwnConfigDir(h: RecoveryHarness, key: string): string {
  const dir = join(h.home, `claude-config-${key}`)
  mkdirSync(dir)
  Object.assign(personaOf(h, key), { claude_config_dir: dir })
  return dir
}

/** The file a spawn's `agent_args` names after `--append-system-prompt-file`, if any. */
function promptFileOf(params: SpawnParams): string | undefined {
  const args = params.agent_args ?? []
  const at = args.indexOf('--append-system-prompt-file')
  return at === -1 ? undefined : args[at + 1]
}

function keyOfInstance(h: RecoveryHarness, id: unknown): string {
  const key = h.keys.find(k => personaInstanceId(k) === id)
  if (key === undefined) throw new Error(`no persona has the instance id ${String(id)}`)
  return key
}

function readIfThere(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

/** One AD call with the persona file and the shared bytes published before its answer (retained bytes on a speculative plain spawn). */
interface CallSnapshot { verb: 'spawn' | 'reuse' | 'resume'; key: string; personaFile: string | undefined; sharedFile: string | undefined }

/** Record, at each `spawn` and `resume`, the key and both of its prompt files' contents, before the stub answers. */
function snapshotEachCall(h: RecoveryHarness): CallSnapshot[] {
  const snapshots: CallSnapshot[] = []
  const client = h.stub.client
  const spawn = client.spawn.bind(client), resume = client.resume.bind(client)
  const take = (verb: CallSnapshot['verb'], id: unknown): void => {
    const key = keyOfInstance(h, id)
    snapshots.push({ verb, key, personaFile: readIfThere(personaPromptFilePath(h.stateDir, key)), sharedFile: readIfThere(botSystemPromptPath(h.stateDir)) })
  }
  client.spawn = async (params: SpawnParams) => { take('reuse_finished' in params ? 'reuse' : 'spawn', params.instance_id); return spawn(params) }
  client.resume = async (params: ResumeParams) => { take('resume', params.instance_id); return resume(params) }
  return snapshots
}

/** The launch path a case drives for persona `p`. */
interface SpawnPath {
  readonly name: string
  readonly options?: RecoveryHarnessOptions
  /** Drive the path; `config` is the configuration the launch is given. */
  drive(h: RecoveryHarness, p: string, config: PersonaConfig): Promise<unknown>
  /** The launch calls the path makes, in order. */
  readonly calls: ReadonlyArray<CallSnapshot['verb']>
}

const ENDED_WITH_SESSION = { state: LIVENESS_DEAD_ROW_ENDED, session_id: 'a-session-id' } as const
const ENDED_READ = latchRowStateRead(LIVENESS_DEAD_ROW_ENDED)

/** Persona `p`'s ended row with a session, labelled as its spawn wrote it under `config`, the Bot MCP URL label included (a Claude row ignores it). */
function endedWithSessionAsSpawned(h: RecoveryHarness, p: string, config: PersonaConfig) {
  return { ...ENDED_WITH_SESSION, labels: { ...personaRow(h, p).labels, mcp_url: hashLaunchText(`http://${config.bind}:${config.port}/mcp`) } }
}

const SPAWN_PATHS: readonly SpawnPath[] = [
  { name: 'the ladder\'s first spawn', drive: (h, p) => h.launch(p), calls: ['spawn'] },
  {
    name: 'the ladder\'s retry spawn after the collision get answers ErrSpawnNotFound',
    drive: (h, p) => { h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], getQueue: [cannedErr(errSpawnNotFound())] }); return h.launch(p) },
    calls: ['spawn', 'spawn'],
  },
  {
    name: 'the ladder\'s plain spawn after its resume answers ErrSpawnNotFound',
    drive: (h, p, config) => { h.script({ ...collided(h, personaOf(h, p), endedWithSessionAsSpawned(h, p, config)), resumeError: errSpawnNotFound() }); return h.launch(p) },
    calls: ['spawn', 'resume', 'spawn'],
  },
  {
    name: 'the ladder\'s reuse spawn replacing an ended row in another directory',
    drive: (h, p) => { h.script(collided(h, personaOf(h, p), { state: LIVENESS_DEAD_ROW_ENDED, cwd: h.home })); return h.launch(p) },
    calls: ['spawn', 'reuse'],
  },
  {
    name: 'the ladder\'s reuse spawn after its resume\'s no-transcript answer (ErrNoSessionId)',
    drive: (h, p, config) => { h.script({ ...collided(h, personaOf(h, p), endedWithSessionAsSpawned(h, p, config)), resumeError: errNoSessionId() }); return h.launch(p) },
    calls: ['spawn', 'resume', 'reuse'],
  },
  { name: 'a retired key\'s first launch (a reuse spawn)', drive: (h, p) => { h.retireKey(p); return h.launch(p) }, calls: ['reuse'] },
  {
    name: 'the live-row sequence the ladder starts, to its reuse spawn',
    drive: (h, p) => { scriptLiveRowElsewhere(h, p); return launchThroughSequence(h, p) },
    calls: ['spawn', 'reuse'],
  },
  {
    name: 'the live-row sequence\'s launch entry, reuse kind',
    drive: (h, p, config) => launchForLiveRowSequence(personaOf(h, p), config, { kind: LIVE_ROW_LAUNCH_REUSE, lastRead: ENDED_READ }),
    calls: ['reuse'],
  },
  {
    name: 'the live-row sequence\'s launch entry\'s plain spawn after its resume answers ErrSpawnNotFound',
    drive: (h, p, config) => { h.script({ resumeError: errSpawnNotFound() }); return launchForLiveRowSequence(personaOf(h, p), config, { kind: LIVE_ROW_LAUNCH_RESUME, lastRead: ENDED_READ, runningAgent: personaOf(h, p).agent }) },
    calls: ['resume', 'spawn'],
  },
  { name: 'the forced reuse seam', drive: (h, p, config) => _forceReuseSpawnForPersona(personaOf(h, p), config), calls: ['reuse'] },
  {
    name: 'the forced resume\'s plain spawn after ErrSpawnNotFound',
    drive: (h, p, config) => { h.script({ resumeError: errSpawnNotFound() }); return _forceResumeForPersona(personaOf(h, p), config) },
    calls: ['resume', 'spawn'],
  },
  {
    name: 'the restart entry: the retry timer\'s run after a refused first spawn',
    drive: async (h, p) => {
      h.script({ spawnQueue: [cannedErr(errTmuxUnresponsive('spawn'))] })
      expect((await h.launch(p)).action).toBe('retrying')
      h.script({ statusError: errSpawnNotFound(), getError: errSpawnNotFound() })
      await retryNow(h, p)
    },
    calls: ['spawn', 'spawn'],
  },
  {
    name: 'the latch re-check\'s plain spawn (no row)',
    options: { latchRecheck: true },
    drive: async (h, p) => {
      h.latchSet.setFromConflict(p, errTmuxSessionConflict('spawn', 'scan-leftover', STUB_TMUX_SESSION_NAME), { refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: LATCH_ROW_STATE_NO_ROW })
      h.script({ statusError: errSpawnNotFound() })
      await h.advanceToRecheck()
    },
    calls: ['spawn'],
  },
  {
    name: 'the latch re-check\'s reuse spawn (row ended)',
    options: { latchRecheck: true },
    drive: async (h, p) => {
      h.latchSet.setFromConflict(p, errTmuxSessionConflict('spawn', 'no-valid-id', STUB_TMUX_SESSION_NAME), { refusedOperation: REFUSED_OPERATION_REUSE_SPAWN, rowState: ENDED_READ })
      h.script({ statusResult: cannedStatusResult({ state: LIVENESS_DEAD_ROW_ENDED }) })
      await h.advanceToRecheck()
    },
    calls: ['reuse'],
  },
  {
    name: 'the latch re-check\'s reuse spawn after its resume\'s own-row read finds an ended row with no tag_prompt marker',
    options: { latchRecheck: true },
    drive: async (h, p) => {
      h.latchSet.setFromConflict(p, errTmuxSessionConflict('resume', 'no-valid-id', STUB_TMUX_SESSION_NAME), { refusedOperation: REFUSED_OPERATION_RESUME, rowState: ENDED_READ })
      const { tag_prompt: _marker, ...labels } = personaRow(h, p).labels
      h.script({ statusResult: cannedStatusResult({ state: LIVENESS_DEAD_ROW_ENDED }), getResult: personaRow(h, p, { state: LIVENESS_DEAD_ROW_ENDED, labels }) })
      await h.advanceToRecheck()
    },
    calls: ['reuse'],
  },
]

describe('per-call agent_args and allow on every plain and reuse spawn; resumes carry the current Agent contract (SR-2.1, SR-5.1, SR-6.4, SR-9.1)', () => {
  const variants = SPAWN_PATHS.flatMap(path => [true, false].flatMap(fresh => (['default', 'own'] as const).map(dir => [path.name, fresh, dir, path] as const)))

  test.each(variants)('%s, fresh_system_prompt %p, %s config dir: the persona\'s own Persona Prompt File, prepared before the call, and its one Memory-Read Rule', async (_name, fresh, dir, path) => {
    const h = build(path.options), p = h.keys[0]!
    h.config.fresh_system_prompt = fresh
    const configDir = dir === 'own' ? useOwnConfigDir(h, p) : join(h.home, '.claude')
    installPreparer(h)
    const snapshots = snapshotEachCall(h)

    await path.drive(h, p, h.config)
    await h.settle()

    expect(snapshots.map(s => s.verb)).toEqual([...path.calls])
    const spawns = h.stub.calls.spawnCalls
    expect(spawns.length).toBeGreaterThan(0)
    for (const params of spawns) {
      expect(params.instance_id).toBe(personaInstanceId(p))
      expect(params.agent_args).toEqual(expectedAgentArgs(h, p))
      expect(params.allow).toEqual([expectedMemoryRule(configDir)])
      expect(params.label).toContain('tag_prompt=1')
      expect(params.extra_env).toMatchObject({ DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false' })
    }
    const plain = spawns.find(params => !('reuse_finished' in params))
    for (const reuse of spawns.filter(params => 'reuse_finished' in params)) {
      expect(reuse.reuse_finished).toBe(true)
      if (plain !== undefined) expect(reuse).toEqual({ ...plain, reuse_finished: true })
    }
    expect(h.stub.calls.resumeCalls).toEqual(path.calls.filter(verb => verb === 'resume').map(() => expectedResume(h, p)))
    expect(snapshots.map(call => ({ verb: call.verb, key: call.key, personaMatches: call.personaFile === TAG_DESCRIPTION })))
      .toEqual(path.calls.map(verb => ({ verb, key: p, personaMatches: true })))
    // Plain spawns retain shared output until AD answers; genuine resume/reuse
    // calls still publish it before AD can read the earlier conversation's args.
    for (const call of snapshots.filter(call => call.verb !== 'spawn')) expect(call.sharedFile === TAG_DESCRIPTION).toBe(true)
    expect(readIfThere(botSystemPromptPath(h.stateDir)) === TAG_DESCRIPTION).toBe(true)
    expect(h.stub.calls.deleteCalls).toEqual([])
  })

  test('the arguments come from the configuration the launch was given, not the applied one', async () => {
    const h = build(), p = h.keys[0]!
    installPreparer(h)
    const given: PersonaConfig = { ...h.config, mcp_config_path: join(h.home, 'given-mcp.json'), fresh_system_prompt: false }

    await _forceReuseSpawnForPersona(personaOf(h, p), given)
    h.script({ resumeError: errSpawnNotFound() })
    await _forceResumeForPersona(personaOf(h, p), given)

    expect(h.stub.calls.spawnCalls.map(params => params.agent_args)).toEqual([expectedAgentArgs(h, p, given), expectedAgentArgs(h, p, given)])
    expect(expectedAgentArgs(h, p, given)).not.toEqual(expectedAgentArgs(h, p))
  })

  test('two personas\' spawns name different Persona Prompt Files, neither the Shared Prompt File', async () => {
    const h = build(), [p, q] = h.keys as [string, string]
    installPreparer(h)
    await h.launch(p)
    await h.launch(q)
    const named = h.stub.calls.spawnCalls.map(promptFileOf)
    expect(named).toEqual([personaPromptFilePath(h.stateDir, p), personaPromptFilePath(h.stateDir, q)])
    expect(named).not.toContain(botSystemPromptPath(h.stateDir))
  })

  test('personas A and B on different own config dirs: A\'s plain and reuse spawns name only A\'s dir, B\'s only B\'s (SR-2.1, SR-2.5)', async () => {
    const h = build(), [a, b] = h.keys as [string, string]
    const dirs: Record<string, string> = { [a]: useOwnConfigDir(h, a), [b]: useOwnConfigDir(h, b) }
    installPreparer(h)

    expect((await h.launch(a)).action).toBe('spawned')
    expect((await h.launch(b)).action).toBe('spawned')
    await _forceReuseSpawnForPersona(personaOf(h, a), h.config)
    await _forceReuseSpawnForPersona(personaOf(h, b), h.config)

    const spawns = h.stub.calls.spawnCalls.map(params => [keyOfInstance(h, params.instance_id), 'reuse_finished' in params, params.allow] as const)
    expect(spawns).toEqual([
      [a, false, [expectedMemoryRule(dirs[a]!)]],
      [b, false, [expectedMemoryRule(dirs[b]!)]],
      [a, true, [expectedMemoryRule(dirs[a]!)]],
      [b, true, [expectedMemoryRule(dirs[b]!)]],
    ])
  })
})

// Independent golden payload for the representative values used below. Split
// physical lines before JSON quoting so TOML's required Unicode newline escape
// is explicit, without using any production encoder or launch builder.
const quoteLaunchText = (text: string) => '"' + text.split('\n').map(line => JSON.stringify(line).slice(1, -1)).join('\\u000a') + '"'
const hashLaunchText = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
function expectedCodexSpawn(h: RecoveryHarness, key: string, text: string, disableAskUser = false,
  config = h.config, persona = personaOf(h, key)): SpawnParams {
  const url = `http://${config.bind}:${config.port}/mcp`
  const folder = realpathSync(persona.codex_home ?? join(h.home, '.codex'))
  return {
    agent: 'codex', template: 'slack-channel-bot-codex', cwd: persona.working_directory,
    instance_id: `cscb_${key}`, relay_mode: 'on', tmux_session_name: `slack_bot_${key}`,
    label: ['service=cscb', `cscb_server=${hashLaunchText(realpathSync(h.stateDir)).slice(0, 12)}`, 'tag_prompt=1', REPLY_TOOL_PREALLOWED_LABEL, `persona=${key}`,
      `config_dir=${hashLaunchText(folder).slice(0, 12)}`,
      ...(persona.model === undefined ? [] : [`model=${hashLaunchText(persona.model)}`]),
      ...(persona.effort === undefined ? [] : [`effort=${persona.effort}`]),
      `mcp_url=${hashLaunchText(url)}`],
    extra_env: { CSCB_PERSONA: key, CSCB_CRONTABLE_PATH: config.cron_table_path, CODEX_HOME: folder },
    agent_args: [
      `--config=mcp_servers.${MCP_SERVER_NAME}.url=${quoteLaunchText(url)}`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.http_headers={"X-CSCB-Persona" = ${quoteLaunchText(key)}}`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.reply.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.react.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.edit_message.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.fetch_messages.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.download_attachment.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.set_channel_delivery.approval_mode="approve"`,
      '--disable=default_mode_request_user_input',
      ...(disableAskUser ? [] : ['--config=tools.experimental_request_user_input.enabled=false']),
      '--disable=send_message_to_user_async', '--config=check_for_update_on_startup=false',
      '--config=notice.hide_rate_limit_model_nudge=true', `--config=developer_instructions=${quoteLaunchText(text)}`,
      '--disable=goals', '--disable=mentions_v2', ...(persona.model === undefined ? [] : [`--model=${persona.model}`]),
      ...(persona.effort === undefined ? [] : [`--config=model_reasoning_effort=${quoteLaunchText(persona.effort)}`]),
    ],
  }
}

describe('Codex actual launch contracts', () => {
  const realQuestionReader = adSettings.readAdDisableAskUser
  let questionSpy: ReturnType<typeof spyOn<typeof adSettings, 'readAdDisableAskUser'>> | undefined
  let questionReads = 0
  const ambientCodexHome = process.env.CODEX_HOME
  beforeEach(() => { questionReads = 0 })
  afterEach(() => {
    questionSpy?.mockRestore(); questionSpy = undefined
    _resetConfigDirFs()
    if (ambientCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = ambientCodexHome
  })
  function settingHome(h: RecoveryHarness) {
    questionSpy = spyOn(adSettings, 'readAdDisableAskUser').mockImplementation(() => {
      questionReads++
      return realQuestionReader({ home: () => h.home })
    })
    h.config.bind = '127.0.0.2'
    h.config.port = 4567
    installPreparer(h)
  }

  test.each(['warning-array-only preparer', 'no installed preparer'] as const)('%s refuses Codex launch despite an older Persona Prompt File', async mode => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent }]), p = h.keys[0]!
    settingHome(h)
    const prompt = personaPromptFilePath(h.stateDir, p)
    writeFileSync(prompt, 'older generated prompt')
    setSystemPromptPreparer(mode === 'warning-array-only preparer'
      ? Object.assign(() => [], { stateDir: h.stateDir })
      : undefined)

    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(readFileSync(prompt, 'utf8')).toBe('older generated prompt')
    expect(h.stub.calls.spawnCalls).toHaveLength(0)
    expect(h.stub.calls.resumeCalls).toHaveLength(0)
    expect(questionReads).toBe(0)
    expect(h.triggers).toEqual([{ key: p, kind: 'system-prompt-unwritable' }])
    expect(h.controller.isArmed(p)).toBe(true)
  })

  test.each([...SPAWN_PATHS])('SR-17.1 $name: each actual Codex plain/reuse spawn disables MentionsV2 and prepares fresh text and settings', async path => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent }, {}], path.options)
    const p = h.keys[0]!, q = h.keys[1]!
    const codexReactions = { queued_ack_reaction: false, ack_reaction: 'eyes' } as const
    recordReactionsInForce({ key: p, queued_ack_reaction: 'hourglass', ack_reaction: false })
    Object.assign(personaOf(h, p), codexReactions)
    settingHome(h)
    const own = join(h.home, 'operator "雪".md')
    Object.assign(personaOf(h, p), { system_prompt_mode: 'append', append_system_prompt_file: own,
      own_settings: { ...personaOf(h, p).own_settings, append_system_prompt_file: true } })
    writeFileSync(own, 'revision 0 "雪"\n/relative/path')
    writeAgentDirectorConfig(h.home, { extra: { defaults: { disable_ask_user: false } } })
    const snapshots = snapshotEachCall(h)
    const spawn = h.stub.client.spawn.bind(h.stub.client)
    const expected: SpawnParams[] = []
    h.stub.client.spawn = async params => {
      const index = expected.length
      const plain = expectedCodexSpawn(h, p, `${TAG_DESCRIPTION}\n\nrevision ${index} "雪"\n/relative/path`, index % 2 === 1)
      expected.push('reuse_finished' in params ? { ...plain, reuse_finished: true } : plain)
      try { return await spawn(params) } finally {
        writeFileSync(own, `revision ${index + 1} "雪"\n/relative/path`)
        writeAgentDirectorConfig(h.home, { extra: { defaults: { disable_ask_user: index % 2 === 0 } } })
      }
    }
    await path.drive(h, p, h.config)
    await h.settle()
    expect(reactionsInForceOf(p, undefined)).toStrictEqual(codexReactions)
    expect(snapshots.map(call => call.verb)).toEqual([...path.calls])
    for (const call of h.stub.calls.spawnCalls) {
      const args = call.agent_args!
      expect(args.filter(arg => arg === '--disable=mentions_v2')).toEqual(['--disable=mentions_v2'])
      expect(args.slice(args.indexOf('--disable=goals'), args.indexOf('--disable=goals') + 2))
        .toEqual(['--disable=goals', '--disable=mentions_v2'])
    }
    expect(h.stub.calls.spawnCalls).toEqual(expected)
    expect(questionReads).toBe(expected.length)
    expect(h.stub.calls.resumeCalls).toEqual(path.calls.filter(call => call === 'resume').map(() => ({ instance_id: personaInstanceId(p) })))
    const spawnSnapshots = snapshots.filter(call => call.verb !== 'resume')
    for (let i = 0; i < expected.length; i++) {
      const settings = parse(expected[i]!.agent_args!.filter(arg => arg.startsWith('--config=')).map(arg => arg.slice('--config='.length)).join('\n'))
      expect(spawnSnapshots[i]!.personaFile === settings.developer_instructions).toBe(true)
      if (spawnSnapshots[i]!.verb !== 'spawn') expect(spawnSnapshots[i]!.sharedFile === TAG_DESCRIPTION).toBe(true)
    }
    expect(readIfThere(botSystemPromptPath(h.stateDir)) === TAG_DESCRIPTION).toBe(true)
    // Both agents coexist; no Codex overrides leak into the sibling Claude call.
    h.stub.client.spawn = spawn
    h.script({})
    await h.launch(q)
    expect(h.stub.calls.spawnCalls.at(-1)).toEqual(expectedPlainSpawn(h, q, {}))
    expect(questionReads).toBe(expected.length)
  })

  test.each(['default', 'explicit', 'symlink'] as const)('%s folder wins over ambient CODEX_HOME and matches config_dir', async mode => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent, model: '--accepted model=value', effort: 'high' }]), p = h.keys[0]!
    settingHome(h)
    const target = join(h.home, 'selected "雪"')
    mkdirSync(target)
    const alias = join(h.home, 'selected-alias')
    symlinkSync(target, alias)
    if (mode !== 'default') personaOf(h, p).codex_home = mode === 'explicit' ? target : alias
    process.env.CODEX_HOME = join(h.home, 'ambient-unused')
    expect((await h.launch(p)).action).toBe('spawned')
    expect(h.stub.calls.spawnCalls).toEqual([expectedCodexSpawn(h, p, TAG_DESCRIPTION)])
    expect(questionReads).toBe(1)
  })

  test('the passed Persona/config snapshot supplies a reuse while the applied registry supplies only the shared prompt', async () => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent }]), p = h.keys[0]!
    settingHome(h)
    const own = join(h.home, 'snapshot.md'), shared = join(h.home, 'applied.md')
    writeFileSync(own, 'SNAPSHOT'); writeFileSync(shared, 'APPLIED')
    const persona = { ...personaOf(h, p), model: 'snapshot-model', system_prompt_mode: 'append' as const,
      append_system_prompt_file: own, own_settings: { ...personaOf(h, p).own_settings, append_system_prompt_file: true } }
    const config = { ...h.config, port: 7654, cron_table_path: join(h.home, 'snapshot.crontab') }
    Object.assign(h.config, { system_prompt_mode: 'append', append_system_prompt_file: shared })
    Object.assign(personaOf(h, p), { model: 'applied-model', append_system_prompt_file: shared })
    await _forceReuseSpawnForPersona(persona, config)
    expect(h.stub.calls.spawnCalls).toEqual([{ ...expectedCodexSpawn(h, p, `${TAG_DESCRIPTION}\n\nSNAPSHOT`, false, config, persona), reuse_finished: true }])
    expect(readFileSync(botSystemPromptPath(h.stateDir), 'utf8')).toBe(`${TAG_DESCRIPTION}\n\nAPPLIED`)
  })

  test.each(['dangling', 'resolution-denied', 'removed-after-preparation'] as const)('%s Agent Folder fails with no launch or destructive AD call', async failure => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent }]), p = h.keys[0]!, persona = personaOf(h, p)
    settingHome(h)
    const folder = join(h.home, 'selected'), target = join(h.home, 'target')
    mkdirSync(target); symlinkSync(target, folder); persona.codex_home = folder
    if (failure === 'dangling') rmSync(target, { recursive: true })
    if (failure === 'resolution-denied') _setConfigDirFs({ realpath: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) } })
    if (failure === 'removed-after-preparation') {
      const prepare = createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir,
        removeLegacyReplyHooks: () => {}, log: line => preparerLog.push(line) })
      setSystemPromptPreparer(Object.assign((...args: Parameters<typeof prepare>) => {
        const result = prepare(...args)
        rmSync(target, { recursive: true })
        return result
      }, { stateDir: h.stateDir }))
    }
    const result = await h.launch(p)
    expect(result.action).toBe('deferred')
    expect(buildSpawnParams(persona, h.config, [])).toMatchObject({ ok: false })
    expect(h.stub.calls.spawnCalls).toHaveLength(0)
    expect(h.stub.calls.resumeCalls).toHaveLength(0)
    expect(h.stub.calls.killCalls).toHaveLength(0)
    expect(preparerLog).toEqual([])
    expect(questionReads).toBe(0)
  })

  test('Claude symlink keeps its lexical memory rule while its folder label identifies the target', async () => {
    const h = buildWith([{}]), p = h.keys[0]!
    const target = join(h.home, 'claude-target'), alias = join(h.home, 'claude-alias')
    mkdirSync(target); symlinkSync(target, alias)
    personaOf(h, p).claude_config_dir = alias
    await h.launch(p)
    expect(h.stub.calls.spawnCalls[0]!.allow).toEqual([expectedMemoryRule(alias)])
    expect(h.stub.calls.spawnCalls[0]!.label).toContain(`config_dir=${hashLaunchText(realpathSync(target)).slice(0, 12)}`)
  })

  test('ErrSpawnDeniedFlag retains refused UNCLASSIFIED handling and the retry reads the changed setting', async () => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent }]), p = h.keys[0]!
    settingHome(h)
    writeAgentDirectorConfig(h.home, { extra: { defaults: { disable_ask_user: false } } })
    h.script({ spawnFn: () => {
      writeAgentDirectorConfig(h.home, { extra: { defaults: { disable_ask_user: true } } })
      return errSpawnDeniedFlag()
    } })
    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(questionReads).toBe(1)
    expect(h.stub.calls.spawnCalls).toEqual([expectedCodexSpawn(h, p, TAG_DESCRIPTION, false)])
    expect(h.stub.callCount()).toBe(1)
    expect(getFailureCount(p)).toBe(0)
    h.script({ statusError: errSpawnNotFound(), getError: errSpawnNotFound() })
    await retryNow(h, p)
    expect(h.stub.calls.spawnCalls).toEqual([
      expectedCodexSpawn(h, p, TAG_DESCRIPTION, false), expectedCodexSpawn(h, p, TAG_DESCRIPTION, true),
    ])
    expect(questionReads).toBe(2)
    expect(h.stub.calls.killCalls).toHaveLength(0)
    expect(h.stub.calls.resumeCalls).toHaveLength(0)
    expect(getFailureCount(p)).toBe(0)
  })

  test.each(['ordinary', 'sequence', 'latch', 'forced', 'covered reconnect'] as const)('%s route keeps the conversation after question settings and instructions change; Codex skips covered MCP recovery', async route => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent }], { latchRecheck: true }), p = h.keys[0]!, persona = personaOf(h, p)
    settingHome(h)
    writeAgentDirectorConfig(h.home, { extra: { defaults: { disable_ask_user: true } } })
    await h.launch(p)
    const saved = structuredClone(h.stub.calls.spawnCalls[0]!)
    expect(saved).toEqual(expectedCodexSpawn(h, p, TAG_DESCRIPTION, true))
    writeAgentDirectorConfig(h.home, { extra: { defaults: { disable_ask_user: false } } })
    const own = join(h.home, 'changed-instructions.md')
    const changed = '\n'.repeat(Math.ceil(MAX_LAUNCH_ARGUMENT_BYTES / 6))
    writeFileSync(own, changed)
    Object.assign(persona, { system_prompt_mode: 'append', append_system_prompt_file: own,
      own_settings: { ...persona.own_settings, append_system_prompt_file: true } })
    // The row that spawn wrote carries its Bot MCP URL label, as agent-director keeps it.
    const mcpUrl = saved.label!.find(label => label.startsWith('mcp_url='))!.slice('mcp_url='.length)
    const row = personaRow(h, p, { state: LIVENESS_DEAD_ROW_ENDED, session_id: 'kept-conversation',
      labels: { ...personaRow(h, p).labels, mcp_url: mcpUrl } })
    if (route === 'ordinary') {
      h.script(collided(h, persona, row))
      expect((await h.launch(p)).action).toBe('resumed')
    } else if (route === 'sequence') {
      h.script({ getResult: row })
      await h.runSequence(p, { entryStep: LIVE_ROW_SEQUENCE_ENTRY_GET, lastReadState: LIVENESS_DEAD_ROW_ENDED, keepsConversation: true })
    } else if (route === 'latch') {
      await recheck(h, p, RESUME_LATCH, { ...ENDED_STATUS, getResult: row })
    } else if (route === 'forced') {
      h.script({ getResult: row })
      await _forceResumeForPersona(persona, h.config)
    } else {
      const life = createDeliveryLifecycle({ clock: h.clock })
      const waiting = { ...row, state: 'waiting', busy_send: 'covered' as const }
      life.observeRow(p, waiting)
      let paused = false
      h.script({ binaryVersion: COVERED_AD_VERSION, pauseFn: () => { paused = true; return {} } })
      const log: string[] = [], notices: unknown[] = []
      const launches: Array<{ persona: import('../src/config.ts').Persona; verb: string; runningAgent?: SupportedAgent }> = []
      try {
        expect(await runEnabledReconnectBranch({ key: p, row: waiting, life, client: h.stub.client,
          readRow: async () => paused ? { ...waiting, state: LIVENESS_DEAD_ROW_ENDED } : waiting,
          log, notices, persona, config: h.config, launches })).toEqual({ outcome: 'profile-skipped' })
        // The actual row is Codex: MCP recovery must not pause or resume its conversation.
        expect([paused, launches, log, notices]).toEqual([false, [], [], []])
        expect(h.stub.calls.sendKeysCalls).toEqual([])
        assertNoLeak({ log, notices })
      } finally { await life.stop() }
    }
    await h.settle()
    expect(h.stub.calls.resumeCalls).toEqual(route === 'covered reconnect' ? [] : [{ instance_id: personaInstanceId(p) }])
    expect(runningAgentOf(p)).toBe(route === 'forced' ? undefined : CODEX_PROFILE.agent)
    expect(h.stub.calls.spawnCalls[0]).toEqual(saved)
    expect(saved.agent_args).toContain('--disable=default_mode_request_user_input')
    expect(saved.agent_args).not.toContain('--config=tools.experimental_request_user_input.enabled=false')
    expect(questionReads).toBe(route === 'ordinary' ? 2 : 1)
    expect(h.stub.calls.killCalls).toHaveLength(0)
    expect(h.errors.filter(line => line === personaPromptFileOversizedLine(persona.name, p, own))).toEqual([])
    if (route !== 'covered reconnect') expect(readFileSync(personaPromptFilePath(h.stateDir, p), 'utf8')).toBe(`${TAG_DESCRIPTION}\n\n${changed}`)
    expect(row.session_id).toBe('kept-conversation')
  })

  test.each([
    ['own', 'success', 1], ['inherited', 'success', 1], ['inherited', 'timeout', 1],
    ['own', 'collision-success', 1], ['own', 'collision-failure', 0], ['own', 'failure', 0],
  ] as const)('%s overflow with %s emits %d warnings and sends the file bytes', async (source, outcome, count) => {
    const h = buildWith([{ agent: CODEX_PROFILE.agent }]), p = h.keys[0]!, persona = personaOf(h, p)
    settingHome(h)
    const file = join(h.home, 'oversized.md')
    writeFileSync(file, '\n'.repeat(Math.ceil(MAX_LAUNCH_ARGUMENT_BYTES / 6)))
    Object.assign(persona, { system_prompt_mode: 'append', append_system_prompt_file: file,
      own_settings: { ...persona.own_settings, append_system_prompt_file: source === 'own' } })
    if (source === 'inherited') Object.assign(h.config, { system_prompt_mode: 'append', append_system_prompt_file: file })
    if (outcome === 'timeout') h.script({ spawnError: errTmuxUnresponsiveLaunchTimeout('spawn', personaInstanceId(p)) })
    if (outcome === 'failure') h.script({ spawnError: errTmuxSessionCreate('spawn') })
    if (outcome.startsWith('collision')) h.script(collided(h, persona, { state: LIVENESS_DEAD_ROW_ENDED, cwd: h.home },
      ...(outcome === 'collision-failure' ? [errTmuxSessionCreate('spawn')] : [])))
    const snapshots = snapshotEachCall(h)
    await h.launch(p)
    await h.settle()
    const warning = personaPromptFileOversizedLine(persona.name, p, file)
    expect(h.errors.filter(line => line === warning)).toHaveLength(count)
    expect(snapshots.map(s => s.personaFile)).toEqual(snapshots.map(() => TAG_DESCRIPTION))
    expect(h.stub.calls.spawnCalls).toEqual(snapshots.map(s => ({ ...expectedCodexSpawn(h, p, TAG_DESCRIPTION), ...(s.verb === 'reuse' ? { reuse_finished: true } : {}) })))
    expect(preparerLog).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// SR-4.6 / SR-17.1: an Agent Switch at each production Resume Decision, both
// directions, through the production preparer: the replacement is one reuse
// spawn whose complete payload is the Bot's configured Agent's (Task 2's
// independent oracles plus reuse_finished), never a resume; one switch line.
// agent-director's `dropped_args` is logged once, redacted, bounded and on one
// line, only beside a successful reuse; it is never read for any decision.
// ---------------------------------------------------------------------------

const SWITCH_OTHER = { [CLAUDE_PROFILE.agent]: CODEX_PROFILE.agent, [CODEX_PROFILE.agent]: CLAUDE_PROFILE.agent } as Record<SupportedAgent, SupportedAgent>

describe('an Agent Switch at each production Resume Decision: the configured Agent\'s complete reuse payload, one switch line, no resume', () => {
  const realQuestionReader = adSettings.readAdDisableAskUser
  let questionSpy: ReturnType<typeof spyOn<typeof adSettings, 'readAdDisableAskUser'>> | undefined
  afterEach(() => { questionSpy?.mockRestore(); questionSpy = undefined })

  /** P on `agent` (a Claude neighbour beside it), the production preparer installed and the question setting read from the harness home. */
  function buildOn(agent: SupportedAgent, options: RecoveryHarnessOptions = {}): { h: RecoveryHarness; p: string; ref: string } {
    const h = buildWith([{ agent }, {}], options), p = h.keys[0]!
    questionSpy = spyOn(adSettings, 'readAdDisableAskUser').mockImplementation(() => realQuestionReader({ home: () => h.home }))
    installPreparer(h)
    return { h, p, ref: renderPersonaRef(personaOf(h, p).name, p) }
  }

  /** P's plain spawn for its configured Agent: Task 2's independent oracles. */
  function plainOf(h: RecoveryHarness, p: string): SpawnParams {
    return personaOf(h, p).agent === CODEX_PROFILE.agent ? expectedCodexSpawn(h, p, TAG_DESCRIPTION) : expectedPlainSpawn(h, p, {})
  }

  /** P's ended row holding a conversation, written by the other Agent. */
  const switchedRow = (h: RecoveryHarness, p: string): PersonaGetResultOverrides => ({ ...ENDED_WITH_SESSION, agent: SWITCH_OTHER[personaOf(h, p).agent] })

  const SWITCH_ROUTES: ReadonlyArray<readonly [string, RecoveryHarnessOptions, ReadonlyArray<'plain' | 'reuse'>, (h: RecoveryHarness, p: string) => Promise<unknown>]> = [
    ['the collision ladder\'s resume site', {}, ['plain', 'reuse'], (h, p) => { h.script(collided(h, personaOf(h, p), switchedRow(h, p))); return h.launch(p) }],
    ['the live-row sequence\'s step 6 (the conversation kept)', {}, ['reuse'], (h, p) => { h.script({ getResult: personaRow(h, p, switchedRow(h, p)) }); return h.runSequence(p, { lastReadState: cannedStatusResult().state, keepsConversation: true }) }],
    ['the latch re-check\'s resume, on its provenance read', RECHECK, ['reuse'], (h, p) => recheck(h, p, RESUME_LATCH, { ...ENDED_STATUS, getResult: personaRow(h, p, switchedRow(h, p)) })],
  ]

  test.each(SWITCH_ROUTES.flatMap(([route, options, spawns, drive]) => [CLAUDE_PROFILE.agent, CODEX_PROFILE.agent].map(agent => [route, agent, options, spawns, drive] as const)))('%s, a %s Bot over the other Agent\'s ended row: the complete payload, reuse_finished, no resume; one switch line', async (_route, agent, options, spawns, drive) => {
    const { h, p, ref } = buildOn(agent, options)
    await drive(h, p)
    await h.settle()
    const plain = plainOf(h, p)
    expect(h.stub.calls.spawnCalls).toEqual(spawns.map(kind => kind === 'reuse' ? { ...plain, reuse_finished: true } : plain))
    expect(h.stub.calls.resumeCalls).toEqual([])
    // one switch line, from the builder, under the deciding site's reference (the sequence logs P's own).
    const switches = [...h.errors, ...h.lines].filter(line => line.includes(' agent changed from '))
    expect(switches).toHaveLength(1)
    expect([ref, `persona=${p}`].map(at => agentSwitchFreshStartLine(at, SWITCH_OTHER[agent], agent))).toContain(switches[0]!)
    // no kill of the switch's own: only a sequence started on a live read makes its step-1 kill.
    expect(h.stub.calls.killCalls).toHaveLength(spawns.length === 1 && options !== RECHECK ? 1 : 0)
  })

  test('the history clauses, pinned: a switch or an unread row, and a Codex Bot\'s same-Agent reuse (its matching row\'s resume answering ErrNoSessionId)', async () => {
    expect(REUSE_SWITCH_HISTORY_CLAUSE).toBe('earlier history and records stay inspectable; an Agent switch starts a new life and never resumes the earlier conversation, even after switching back')
    const { h, p, ref } = buildOn(CODEX_PROFILE.agent)
    const url = expectedCodexSpawn(h, p, TAG_DESCRIPTION).label!.find(label => label.startsWith('mcp_url='))!.slice('mcp_url='.length)
    h.script({ ...collided(h, personaOf(h, p), { ...ENDED_WITH_SESSION, labels: { ...personaRow(h, p).labels, mcp_url: url } }), resumeError: errNoSessionId() })
    await h.launch(p)
    expect(h.errors.filter(line => line.startsWith(`[slack] reuseSpawnForPersona: reuse-spawned ${ref} `))).toEqual([
      `[slack] reuseSpawnForPersona: reuse-spawned ${ref} instanceId=${personaInstanceId(p)} — a fresh conversation on its own id; its Codex row retains its AD life and prior sessions`,
    ])
  })

  const DROPPED = ['--model=gpt-old', '--disable=goals']
  test('switchDroppedArgsLine, pinned: the tokens in order as a JSON array', () => {
    expect(switchDroppedArgsLine('"Ops Desk" (key=ops)', DROPPED)).toBe('[slack] reuseSpawnForPersona: "Ops Desk" (key=ops) switching reuse dropped_args=["--model=gpt-old","--disable=goals"] — the switch starts fresh and resumes nothing')
  })

  test('switchDroppedArgsLine with sentinel-bearing tokens, a URL, control characters and an over-cap list: redacted, one line, capped, order kept', () => {
    // line and paragraph separators, a newline and a bell, built from their code points.
    const [lineSeparator, paragraphSeparator, bell] = [0x2028, 0x2029, 0x07].map(code => String.fromCharCode(code))
    const hostile = ['--model=first', `--config=token="${fakeToken(BOT_TOKEN_PREFIX, 'dropped')}"`, `--config=url="${sentinelTicketUrl()}"`, `split${lineSeparator}line${paragraphSeparator}and\nthe${bell}bell`, 'x'.repeat(MAX_LOGGED_MESSAGE_LENGTH)]
    const line = switchDroppedArgsLine('"Ops Desk" (key=ops)', hostile)
    assertNoLeak(line)
    expect([lineSeparator, paragraphSeparator, '\n', '\r', bell].filter(control => line.includes(control))).toEqual([])
    const [head, tail] = ['[slack] reuseSpawnForPersona: "Ops Desk" (key=ops) switching reuse dropped_args=', ' — the switch starts fresh and resumes nothing']
    expect(line.startsWith(head) && line.endsWith(tail)).toBe(true)
    const rendered = line.slice(head.length, line.length - tail.length)
    expect(rendered.length).toBeLessThanOrEqual(MAX_LOGGED_MESSAGE_LENGTH)
    expect(rendered.endsWith('…')).toBe(true)
    expect(rendered.indexOf('--model=first')).toBeLessThan(rendered.indexOf(REDACTED_TOKEN_PLACEHOLDER))
    expect(rendered.indexOf(REDACTED_TOKEN_PLACEHOLDER)).toBeLessThan(rendered.indexOf(REDACTED_URL_PLACEHOLDER))
  })

  /** A Codex Bot's ladder over the Claude row, its reuse answering `answers(id)` in order (a collision's re-run takes the next). */
  async function droppedRun(answers: (id: string) => ReadonlyArray<SpawnResult | Error>): Promise<{ h: RecoveryHarness; p: string; ref: string; calls: string[] }> {
    const { h, p, ref } = buildOn(CODEX_PROFILE.agent)
    h.script({ spawnQueue: [cannedErr(errInstanceIdCollision()), ...answers(personaInstanceId(p)).map(answer => answer instanceof Error ? cannedErr<SpawnResult>(answer) : cannedOk<SpawnResult>(answer))], getResult: personaRow(h, p, switchedRow(h, p)) })
    const calls: string[] = []
    const client = h.stub.client
    const spawn = client.spawn.bind(client), get = client.get.bind(client)
    client.spawn = async params => { calls.push('spawn'); return spawn(params) }
    client.get = async params => { calls.push('get'); return get(params) }
    await h.launch(p)
    await h.settle()
    return { h, p, ref, calls }
  }
  const droppedLines = (h: RecoveryHarness, ref: string): string[] => h.errors.filter(line => line.startsWith(`[slack] reuseSpawnForPersona: ${ref} switching reuse dropped_args=`))

  test('a successful switching reuse whose result names dropped_args: one line, from the builder, after its success line; no confirming read', async () => {
    const { h, p, ref, calls } = await droppedRun(id => [{ ...cannedSpawnResult(id), dropped_args: DROPPED } as SpawnResult])
    expect(droppedLines(h, ref)).toEqual([switchDroppedArgsLine(ref, DROPPED)])
    const success = h.errors.findIndex(line => line.startsWith(`[slack] reuseSpawnForPersona: reuse-spawned ${ref} `))
    expect(success).toBeGreaterThanOrEqual(0)
    expect(h.errors.indexOf(droppedLines(h, ref)[0]!)).toBeGreaterThan(success)
    expect(calls).toEqual(['spawn', 'get', 'spawn'])
    expect(h.stub.calls.spawnCalls[1]!.instance_id).toBe(personaInstanceId(p))
  })

  test.each<[string, (id: string) => ReadonlyArray<SpawnResult | Error>]>([
    ['no dropped_args', id => [cannedSpawnResult(id) as SpawnResult]],
    ['an empty dropped_args', id => [{ ...cannedSpawnResult(id), dropped_args: [] } as SpawnResult]],
    ['a failed reuse', () => [errTmuxSessionCreate('spawn')]],
    ['a reuse timing out with no result', id => [errTmuxUnresponsiveLaunchTimeout('spawn', id)]],
    ['a colliding reuse (its re-run succeeding with none)', id => [errInstanceIdCollision(), cannedSpawnResult(id) as SpawnResult]],
  ])('%s: no dropped_args line', async (_label, answers) => {
    const { h, ref } = await droppedRun(answers)
    expect(droppedLines(h, ref)).toEqual([])
  })
})

describe('a spawn names the Persona Prompt File under the installed preparer\'s stateDir, else resolveServerStateDir()', () => {
  let savedStateDir: string | undefined
  beforeEach(() => { savedStateDir = process.env['SLACK_STATE_DIR'] })
  afterEach(() => {
    if (savedStateDir === undefined) delete process.env['SLACK_STATE_DIR']
    else process.env['SLACK_STATE_DIR'] = savedStateDir
  })

  test('a preparer whose stateDir is not resolveServerStateDir(): the spawn names the file that preparer wrote', async () => {
    const h = build(), p = h.keys[0]!
    const preparerDir = join(h.home, 'preparer-state')
    mkdirSync(preparerDir)
    setSystemPromptPreparer(createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: preparerDir, removeLegacyReplyHooks: () => {}, log: () => {} }))
    expect(resolveServerStateDir()).not.toBe(preparerDir)

    expect((await h.launch(p)).action).toBe('spawned')
    const named = h.stub.calls.spawnCalls.map(promptFileOf)
    expect(named).toEqual([personaPromptFilePath(preparerDir, p)])
    expect(readFileSync(personaPromptFilePath(preparerDir, p), 'utf8')).toBe(TAG_DESCRIPTION)
    expect(existsSync(personaPromptFilePath(resolveServerStateDir(), p))).toBe(false)
  })

  test.each([
    ['no preparer installed', undefined],
    ['a preparer carrying no stateDir', () => []],
  ] as const)('%s: the spawn names the file under resolveServerStateDir() as read at the spawn', async (_label, preparer) => {
    const h = build(), p = h.keys[0]!
    setSystemPromptPreparer(preparer)
    const movedDir = join(h.home, 'moved-state')
    process.env['SLACK_STATE_DIR'] = movedDir
    expect((await h.launch(p)).action).toBe('spawned')
    expect(h.stub.calls.spawnCalls.map(promptFileOf)).toEqual([personaPromptFilePath(movedDir, p)])
    expect(movedDir).not.toBe(h.stateDir)
  })
})

describe('b.wnx speculative spawn collision before covered recovery', () => {
  /** Two materialized personas and a real speculative writer, with distinct source revisions. */
  function sharedOverlapCase() {
    const h = build(), [a, b] = h.keys as [string, string]
    const operator = join(h.home, 'overlap-shared.md'), shared = botSystemPromptPath(h.stateDir)
    const versions = ['shared instructions v1', 'shared instructions v2', 'shared instructions v3']
    writeFileSync(operator, versions[0]!)
    Object.assign(h.config, { system_prompt_mode: 'append', append_system_prompt_file: operator })
    const prepare = createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir,
      removeLegacyReplyHooks: () => {}, log: line => h.errors.push(line) })
    prepare(personaOf(h, a)); prepare(personaOf(h, b))
    const before = readFileSync(shared)
    setSystemPromptPreparer(prepare)
    const collisions: string[] = []
    // Stop at the collision continuation so no later Launch masks the shared result.
    const drive = (key: string, isStartup = true) => plainSpawnOutcomeAt({ persona: personaOf(h, key), config: h.config,
      isStartup, ref: key, what: 'spawn', lastRead: undefined,
      spawnedLine: () => `[slack] overlap launch persona=${key}`,
      collided: async () => { collisions.push(key); return 'collision' as const },
    })
    const update = (revision: 1 | 2) => {
      writeFileSync(operator, versions[revision]!)
      // Expected composition, independent of whether the candidate is published yet.
      return Buffer.from(`${TAG_DESCRIPTION}\n\n${versions[revision]}`)
    }
    return { h, a, b, shared, before, collisions, drive, update }
  }

  test.each(['capture', 'restore'] as const)('%s failure stops before the collision ladder reads a row and arms the prompt retry', async failure => {
    const h = build(), p = h.keys[0]!, persona = personaOf(h, p)
    installPreparer(h)
    const prepare = createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir,
      removeLegacyReplyHooks: () => {}, log: () => {} })
    prepare(persona)
    const path = personaPromptFilePath(h.stateDir, p)
    const shared = botSystemPromptPath(h.stateDir)
    const beforeShared = readFileSync(shared)
    const blockRestore = () => { rmSync(path); mkdirSync(path) }
    if (failure === 'capture') blockRestore()
    h.script({ spawnFn: () => { blockRestore(); throw errInstanceIdCollision() } })

    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(h.stub.calls.spawnCalls).toHaveLength(failure === 'capture' ? 0 : 1)
    expect([h.stub.calls.getCalls, h.stub.calls.resumeCalls, h.stub.calls.killCalls]).toEqual([[], [], []])
    expect(h.triggers).toEqual([{ key: p, kind: 'system-prompt-unwritable' }])
    expect(h.controller.isArmed(p)).toBe(true)
    expect(h.errors.filter(line => line.includes('system-prompt-unwritable'))).toHaveLength(1)
    expect(readFileSync(shared).equals(beforeShared)).toBe(true)
    expect(h.notices).toEqual([])
  })

  test.each([['startup', true], ['delayed bring-up', false]] as const)('%s collision restores both prior prompt files and retains them at covered resume', async (_route, isStartup) => {
    const h = build(), p = h.keys[0]!, persona = personaOf(h, p)
    const own = join(h.home, 'collision-own.md'), shared = join(h.home, 'collision-shared.md')
    writeFileSync(own, 'own instructions v1'); writeFileSync(shared, 'shared instructions v1')
    Object.assign(persona, { system_prompt_mode: 'append', append_system_prompt_file: own,
      own_settings: { ...persona.own_settings, append_system_prompt_file: true, system_prompt_mode: true } })
    Object.assign(h.config, { system_prompt_mode: 'append', append_system_prompt_file: shared })
    const prepare = createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir,
      removeLegacyReplyHooks: () => {}, log: line => preparerLog.push(line) })
    prepare(persona)
    setSystemPromptPreparer(prepare)
    const paths = [personaPromptFilePath(h.stateDir, p), botSystemPromptPath(h.stateDir)]
    const before = paths.map(path => readFileSync(path))
    const retained = () => paths.map((path, index) => readFileSync(path).equals(before[index]!))
    writeFileSync(own, 'own instructions v2'); writeFileSync(shared, 'shared instructions v2')

    const life = createDeliveryLifecycle({ clock: h.clock })
    _setDeliveryLifecycle(life)
    setDeliveryPersonaLookup(key => personaOf(h, key), () => h.config)
    const row = personaRow(h, p, { state: 'waiting', busy_send: 'covered', session_id: 'retained-conversation' })
    let paused = false
    const afterCollision: boolean[][] = []
    let atResume: boolean[] | undefined
    h.script({ binaryVersion: COVERED_AD_VERSION,
      spawnQueue: [cannedErr(errInstanceIdCollision())],
      getFn: () => { afterCollision.push(retained()); return { ...row, state: paused ? 'ended' : 'waiting' } },
      statusResult: cannedStatusResult({ state: 'waiting' }),
      pauseFn: () => { paused = true; return {} },
      resumeFn: () => { atResume = retained(); return { instance_id: row.instance_id } },
    })
    try {
      await spawnForPersona(persona, h.config, isStartup)
      await h.settle()
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.spawnCalls[0]!.reuse_finished).toBeUndefined()
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
      expect(h.stub.calls.sendKeysCalls).toEqual([]); expect(h.stub.calls.killCalls).toEqual([])
      expect(h.notices).toEqual([])
      // The first collision read is before covered recovery can prepare anything.
      // Boolean byte comparisons keep prompt text out of assertion/error output.
      expect({ afterCollision: afterCollision[0], atResume, afterRecovery: retained() }).toEqual({
        afterCollision: [true, true], atResume: [true, true], afterRecovery: [true, true],
      })
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
    }
  })

  test.each(['neither', 'first', 'second'] as const)('overlapping speculative spawns, %s succeeds: collisions retain the original shared bytes or the genuine Launch update', async succeeds => {
    const { h, a, b, shared, before, collisions, drive, update } = sharedOverlapCase()
    const gates = [a, b].map(() => ({ entered: Promise.withResolvers<void>(), answer: Promise.withResolvers<ReturnType<typeof cannedSpawnResult> | Error>() }))
    h.script({ spawnFn: async params => {
      const gate = gates[[a, b].findIndex(key => personaInstanceId(key) === params.instance_id)]
      if (!gate) throw new Error('unexpected overlap spawn instance')
      gate.entered.resolve()
      return gate.answer.promise
    } })
    const pending: Promise<unknown>[] = []
    try {
      const firstCandidate = update(1)
      const first = drive(a); pending.push(first)
      await gates[0]!.entered.promise
      const secondCandidate = update(2)
      const second = drive(b); pending.push(second)
      await gates[1]!.entered.promise

      if (succeeds === 'second') {
        // The later successful sibling must survive the earlier probe's rollback.
        gates[1]!.answer.resolve(cannedSpawnResult(personaInstanceId(b)))
        expect(await second).toEqual({ key: b, action: 'spawned' })
        gates[0]!.answer.resolve(errInstanceIdCollision())
        expect(await first).toBe('collision')
      } else {
        // Required all-refused order: A prepares, B prepares, A collides, B collides.
        gates[0]!.answer.resolve(succeeds === 'first' ? cannedSpawnResult(personaInstanceId(a)) : errInstanceIdCollision())
        expect(await first).toEqual(succeeds === 'first' ? { key: a, action: 'spawned' } : 'collision')
        gates[1]!.answer.resolve(errInstanceIdCollision())
        expect(await second).toBe('collision')
      }
      expect(h.stub.calls.spawnCalls.map(params => params.instance_id)).toEqual([personaInstanceId(a), personaInstanceId(b)])
      expect(h.stub.calls.spawnCalls.map(params => params.reuse_finished)).toEqual([undefined, undefined])
      expect(collisions).toEqual(succeeds === 'neither' ? [a, b] : [succeeds === 'first' ? b : a])
      expect([h.stub.calls.getCalls, h.stub.calls.resumeCalls, h.stub.calls.killCalls, h.stub.calls.sendKeysCalls]).toEqual([[], [], [], []])
      const expected = succeeds === 'neither' ? before : succeeds === 'first' ? firstCandidate : secondCandidate
      expect(readFileSync(shared).equals(expected)).toBe(true)
    } finally {
      for (const gate of gates) gate.answer.resolve(errInstanceIdCollision())
      await Promise.allSettled(pending)
    }
  })

  type OutcomeCase = [string, () => unknown, boolean, boolean]
  const preflightCases: OutcomeCase[] = [
    ErrReservedEnvKey, ErrCwdMissing, ErrCwdNotAPath, ErrRelayModeInvalid,
    ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported,
    ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported, ErrModelMissing, ErrHostCredentialMissing,
    ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong,
    ErrTemplateNotFound, ErrTemplateMalformed, ErrTemplateNameUnsafe, ErrTemplateAgentMissing,
    ErrStoreOpen, ErrSchemaMismatch, ErrSchemaMigrationRequired, ErrOldLayout, ErrUnknownVerb,
  ].map(ErrorType => [ErrorType.name, () => new ErrorType('spawn', ErrorType.name, 'fixture preflight refusal'), false, false])
  test.each<OutcomeCase>([
    ['DIRECTORY refusal', () => errCwdNotFound(), false, false],
    ['forbidden-argument preflight refusal', () => errSpawnDeniedFlag(), false, false],
    ...preflightCases,
    ['ErrClientClosed', () => new ErrClientClosed(), false, false],
    ['ErrBunVersionTooOld', () => new ErrBunVersionTooOld('0.0.0', '99.0.0'), false, false],
    ['ErrCallerCwdUnreachable', () => new ErrCallerCwdUnreachable('/fixture-missing'), false, false],
    ['ErrSystemInstallNotFound', () => new ErrSystemInstallNotFound([]), false, false],
    ['ErrSystemInstallTooOld', () => new ErrSystemInstallTooOld(BELOW_CLIENT_MIN_VERSION, CLIENT_MIN_VERSION, '/fixture-ad'), false, false],
    ['ErrSystemInstallUnreachable', () => new ErrSystemInstallUnreachable('/fixture-ad', 'not-executable'), false, false],
    ['ErrSystemInstallDisappeared', () => new ErrSystemInstallDisappeared('spawn', '/fixture-ad'), false, false],
    ['unknown timeout', () => errCallTimeout('spawn'), true, false],
    ['unknown native internal error', () => new ErrInternal('spawn', 'ErrInternal', 'fixture unknown outcome'), true, false],
    ['unknown error named like a refusal', () => new AgentDirectorError('spawn', 'ErrSpawnDeniedFlag', 'fixture unknown outcome'), true, false],
    ['untyped failure after invocation', () => new Error('fixture native call failure'), true, false],
    ['local payload exception before invocation', () => new Error('fixture local payload failure'), false, true],
    ['local timeout exception before invocation', () => errCallTimeout('spawn'), false, true],
  ])('a %s plain-spawn outcome retains or publishes its private shared candidate', async (_outcome, error, publishes, local) => {
    const { h, a, shared, before, collisions, drive, update } = sharedOverlapCase()
    const candidate = update(1)
    const failure = error()
    if (local) Object.defineProperty(personaOf(h, a), 'model', { get: () => { throw failure }, configurable: true })
    let retainedAtCall: boolean | undefined
    h.script({ spawnFn: () => {
      retainedAtCall = readFileSync(shared).equals(before)
      throw failure
    } })
    await drive(a, false)
    if (local) {
      expect(retainedAtCall).toBeUndefined()
      expect(h.stub.calls.spawnCalls).toHaveLength(0)
    } else {
      expect(retainedAtCall).toBe(true)
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.spawnCalls[0]!.instance_id).toBe(personaInstanceId(a))
      expect(h.stub.calls.spawnCalls[0]!.reuse_finished).toBeUndefined()
    }
    expect(collisions).toEqual([])
    expect([h.stub.calls.resumeCalls, h.stub.calls.killCalls, h.stub.calls.sendKeysCalls]).toEqual([[], [], []])
    expect(readFileSync(shared).equals(publishes ? candidate : before)).toBe(true)
  })

  test.each(['collision', 'success'] as const)('a pending speculative writer ends in %s while a covered sibling recovers: preserve retained shared bytes or publish a genuine Launch', async outcome => {
    const { h, a, b, shared, before, collisions, drive, update } = sharedOverlapCase()
    const life = createDeliveryLifecycle({ clock: h.clock })
    const entered = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<ReturnType<typeof cannedSpawnResult> | Error>()
    let pending: ReturnType<typeof drive> | undefined
    let answered = false, paused = false, pendingAtResume: boolean | undefined, retainedAtResume: boolean | undefined
    // Model an earlier-release conversation whose retained native argument names shared.
    const row: GetResult = { ...personaRow(h, b, { state: 'waiting', busy_send: 'covered', session_id: 'legacy-retained-conversation' }),
      agent_args: ['--append-system-prompt-file', shared] }
    _setDeliveryLifecycle(life)
    setDeliveryPersonaLookup(key => personaOf(h, key), () => h.config)
    h.script({ binaryVersion: COVERED_AD_VERSION,
      spawnFn: async () => { entered.resolve(); const result = await answer.promise; answered = true; return result },
      getFn: () => ({ ...row, state: paused ? 'ended' : 'waiting' }),
      statusResult: cannedStatusResult({ state: 'waiting' }),
      pauseFn: () => { paused = true; return {} },
      resumeFn: () => {
        pendingAtResume = !answered
        retainedAtResume = readFileSync(shared).equals(before)
        return { instance_id: row.instance_id }
      },
    })
    try {
      const candidate = update(1)
      pending = drive(a, false)
      await entered.promise
      expect(await reconnectMcpWithCause(b, latchRowStateRead('waiting'))).toEqual({ outcome: 'ok' })
      expect(pendingAtResume).toBe(true)
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
      answer.resolve(outcome === 'collision' ? errInstanceIdCollision() : cannedSpawnResult(personaInstanceId(a)))
      expect(await pending).toEqual(outcome === 'collision' ? 'collision' : { key: a, action: 'spawned' })
      expect(h.stub.calls.spawnCalls.map(params => ({ instance_id: params.instance_id, reuse_finished: params.reuse_finished })))
        .toEqual([{ instance_id: personaInstanceId(a), reuse_finished: undefined }])
      expect(collisions).toEqual(outcome === 'collision' ? [a] : [])
      expect([h.stub.calls.killCalls, h.stub.calls.sendKeysCalls, h.notices]).toEqual([[], [], []])
      if (outcome === 'collision') {
        const retainedAfterCollision = readFileSync(shared).equals(before)
        expect({ retainedAtResume, retainedAfterCollision }).toEqual({ retainedAtResume: true, retainedAfterCollision: true })
      } else {
        // Decision D permits a genuine sibling Launch to advance shared. Assert
        // publication after success, without pinning which bytes B saw earlier.
        expect(readFileSync(shared).equals(candidate)).toBe(true)
      }
    } finally {
      answer.resolve(errInstanceIdCollision())
      if (pending) await Promise.allSettled([pending])
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
    }
  })
})

describe('each Launch Call\'s own files are prepared before it (SR-4.1, SR-4.2)', () => {
  test.each(['spawn', 'reuse', 'resume'] as const)('%s: A\'s own file and B\'s inherited server-wide file, each in its own Persona Prompt File, and the top-level content in the Shared Prompt File, read again at the next call', async route => {
    const h = build(), [a, b] = h.keys as [string, string]
    const ownFile = join(h.home, 'a-operator.md'), serverFile = join(h.home, 'server-operator.md')
    writeFileSync(ownFile, 'A instruction 1')
    writeFileSync(serverFile, 'server instruction 1')
    h.config.system_prompt_mode = 'append'
    h.config.append_system_prompt_file = serverFile
    const personaA = personaOf(h, a)
    Object.assign(personaA, { append_system_prompt_file: ownFile, own_settings: { ...personaA.own_settings, append_system_prompt_file: true } })
    Object.assign(personaOf(h, b), { append_system_prompt_file: serverFile })
    if (route === 'reuse') h.config.resume_enabled = false
    if (route !== 'spawn') {
      h.script({
        spawnFn: params => ('reuse_finished' in params ? undefined : errInstanceIdCollision()),
        getFn: params => personaRow(h, keyOfInstance(h, params.instance_id), { state: LIVENESS_DEAD_ROW_ENDED, session_id: route === 'resume' ? 'marked-session' : '' }),
      })
    }
    installPreparer(h)
    const snapshots = snapshotEachCall(h)
    const launched = route === 'resume' ? 'resumed' : 'spawned'
    const published: Array<string | undefined> = []

    expect((await h.launch(a)).action).toBe(launched)
    published.push(readIfThere(botSystemPromptPath(h.stateDir)))
    expect((await h.launch(b)).action).toBe(launched)
    published.push(readIfThere(botSystemPromptPath(h.stateDir)))
    writeFileSync(ownFile, 'A instruction 2')
    writeFileSync(serverFile, 'server instruction 2')
    expect((await h.launch(b)).action).toBe(launched)
    published.push(readIfThere(botSystemPromptPath(h.stateDir)))
    expect((await h.launch(a)).action).toBe(launched)
    published.push(readIfThere(botSystemPromptPath(h.stateDir)))
    await h.settle()

    const callsPerLaunch: Array<CallSnapshot['verb']> = route === 'spawn' ? ['spawn'] : ['spawn', route]
    const withText = (text: string): string => `${TAG_DESCRIPTION}\n\n${text}`
    const launchOf = (key: string, own: string, server: string) => callsPerLaunch.map(verb => ({ verb, key, personaFile: withText(own), sharedFile: withText(server) }))
    const expected = [
      ...launchOf(a, 'A instruction 1', 'server instruction 1'),
      ...launchOf(b, 'server instruction 1', 'server instruction 1'),
      ...launchOf(b, 'server instruction 2', 'server instruction 2'),
      ...launchOf(a, 'A instruction 2', 'server instruction 2'),
    ]
    expect(snapshots.map(call => ({ verb: call.verb, key: call.key }))).toEqual(expected.map(call => ({ verb: call.verb, key: call.key })))
    expect(snapshots.map((call, i) => call.personaFile === expected[i]!.personaFile)).toEqual(expected.map(() => true))
    const genuine = snapshots.filter(call => call.verb !== 'spawn'), expectedGenuine = expected.filter(call => call.verb !== 'spawn')
    expect(genuine.map((call, i) => call.sharedFile === expectedGenuine[i]!.sharedFile)).toEqual(expectedGenuine.map(() => true))
    expect({
      aFirst: published[0] === withText('server instruction 1'), bFirst: published[1] === withText('server instruction 1'),
      bSecond: published[2] === withText('server instruction 2'), aSecond: published[3] === withText('server instruction 2'),
    }).toEqual({ aFirst: true, bFirst: true, bSecond: true, aSecond: true })
    for (const params of h.stub.calls.spawnCalls) expect(params.agent_args).toEqual(expectedAgentArgs(h, keyOfInstance(h, params.instance_id)))
  })
})

/** Which generated file an injected write failure hits. */
type FailedFile = 'persona' | 'shared'

/** A write-through writer that fails when `fails(path, writingFor)` says so; `writingFor` is the persona whose Persona Prompt File was written last. */
function failingWriter(h: RecoveryHarness, fails: (path: string, writingFor: string | undefined) => boolean): PromptFileOverrides {
  let writingFor: string | undefined
  return {
    writeFile: (path, content) => {
      // A speculative shared write is checked on a private temporary sibling.
      // Target the same logical output so the fail-before-AD assertions remain.
      const logicalPath = path.startsWith(`${botSystemPromptPath(h.stateDir)}.`) && path.endsWith('.tmp')
        ? botSystemPromptPath(h.stateDir) : path
      const key = h.keys.find(k => personaPromptFilePath(h.stateDir, k) === logicalPath)
      if (key !== undefined) writingFor = key
      if (fails(logicalPath, writingFor)) throw Object.assign(new Error('injected write failure'), { code: 'EIO' })
      writeFileSync(path, content)
    },
  }
}

function fileOf(h: RecoveryHarness, file: FailedFile, key: string): string {
  return file === 'persona' ? personaPromptFilePath(h.stateDir, key) : botSystemPromptPath(h.stateDir)
}

describe('a failed write of either file fails the Launch Call closed (SR-4.7)', () => {
  test.each(['persona', 'shared'] as const)('the %s file: with an older readable file present, no agent-director call, retrying, the retry armed, and another persona still launches', async file => {
    const h = build(), [p, q] = h.keys as [string, string]
    const failed = fileOf(h, file, p)
    writeFileSync(failed, 'older generated prompt')
    let broken = true
    installPreparer(h, failingWriter(h, (path, writingFor) => broken && writingFor === p && path === failed))

    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(readFileSync(failed, 'utf8')).toBe('older generated prompt')
    expect(h.stub.calls.spawnCalls).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.triggers).toEqual([{ key: p, kind: 'system-prompt-unwritable' }])
    expect(h.controller.isArmed(p)).toBe(true)
    expect((await h.launch(q)).action).toBe('spawned')
    broken = false
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls.map(call => call.instance_id)).toEqual([personaInstanceId(q), personaInstanceId(p)])
    expect(readFileSync(failed, 'utf8')).toBe(TAG_DESCRIPTION)
    expect(h.stub.calls.deleteCalls).toEqual([])
  })

  const secondCalls = (['reuse', 'resume'] as const).flatMap(route => (['persona', 'shared'] as const).map(file => [route, file] as const))
  test.each(secondCalls)('the ladder\'s %s after a collision, its own %s file write failing: no use of the first call\'s preparation', async (route, file) => {
    const h = build(), p = h.keys[0]!
    const binding = route === 'resume' ? bindHandoff(h, p) : undefined
    if (route === 'reuse') h.config.resume_enabled = false
    h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], getResult: personaRow(h, p, { state: 'ended', session_id: 'marked-conversation' }) })
    const failed = fileOf(h, file, p)
    let writes = 0
    installPreparer(h, failingWriter(h, path => path === failed && ++writes === 2))

    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(writes).toBe(2)
    // The collided speculative spawn restored prior absence. The real
    // Launch's failed write must not resurrect that discarded preparation.
    expect(existsSync(failed)).toBe(false)
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.triggers).toEqual([{ key: p, kind: 'system-prompt-unwritable' }])
    expect(h.controller.isArmed(p)).toBe(true)
    expect(h.retiredKeys.handoffBinding(p)).toEqual(binding)
    expectHandoffLines(h)
  })
})

describe('one warning line per Launch with the production preparer (SR-4.8, SR-8.1, SR-11.1)', () => {
  /** The two ladders whose first spawn collides: on to a resume, or, the get finding no row, on to the retry spawn. */
  const LADDERS = {
    'collision-then-resume': (h: RecoveryHarness, key: string) => h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], getQueue: [cannedOk(personaRow(h, key, ENDED_WITH_SESSION))] }),
    'retry spawn': (h: RecoveryHarness) => h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], getQueue: [cannedErr(errSpawnNotFound())] }),
  } as const
  const cases = (Object.keys(LADDERS) as Array<keyof typeof LADDERS>).flatMap(ladder => (['own', 'inherited'] as const).map(which => [ladder, which] as const))

  test.each(cases)('through the %s ladder, a persona with an unreadable %s file', async (ladder, which) => {
    const h = build(), [a, b] = h.keys as [string, string]
    const ownFile = join(h.home, 'missing-own.md'), serverFile = join(h.home, 'missing-server.md')
    h.config.system_prompt_mode = 'append'
    h.config.append_system_prompt_file = serverFile
    const personaA = personaOf(h, a)
    Object.assign(personaA, { append_system_prompt_file: ownFile, own_settings: { ...personaA.own_settings, append_system_prompt_file: true } })
    Object.assign(personaOf(h, b), { append_system_prompt_file: serverFile })
    const key = which === 'own' ? a : b
    LADDERS[ladder](h, key)
    installPreparer(h)

    const result = await h.launch(key)
    await h.settle()

    expect(result.action).toBe(ladder === 'collision-then-resume' ? 'resumed' : 'spawned')
    expect(h.stub.calls.spawnCalls.length + h.stub.calls.resumeCalls.length).toBe(2)
    const errors = h.captured()['errors'] as string[]
    const count = (line: string): number => errors.filter(logged => logged === line).length
    const ownLine = personaPromptFileUnreadableLine(personaA.name, a, ownFile)
    expect(count(serverWidePromptFileUnreadableLine(serverFile))).toBe(1)
    expect(count(ownLine)).toBe(which === 'own' ? 1 : 0)
    expect(readFileSync(personaPromptFilePath(h.stateDir, key), 'utf8')).toBe(TAG_DESCRIPTION)
  })
})

describe('the row\'s stored arguments are not read (SR-4.7)', () => {
  test('a row naming the Shared Prompt File reads as one naming the persona\'s own file', () => {
    const h = build(), p = h.keys[0]!, persona = personaOf(h, p)
    const argsNaming = (file: string): string[] => ['--mcp-config', h.config.mcp_config_path, '--append-system-prompt-file', file]
    const earlierRow: GetResult = { ...personaRow(h, p), agent_args: argsNaming(botSystemPromptPath(h.stateDir)) }
    const currentRow: GetResult = { ...personaRow(h, p), agent_args: argsNaming(personaPromptFilePath(h.stateDir, p)) }
    const current = compareRowToPersona(currentRow, persona, h.home)
    expect(compareRowToPersona(earlierRow, persona, h.home)).toEqual(current)
    expect(current.tagPrompt).toBe(true)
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

/** The template's arguments with the set elements inserted, model then effort, before the trailing snapshot pair. */
function expectedArgs(h: RecoveryHarness, key: string, values: StartValues): string[] {
  const base = expectedAgentArgs(h, key)
  const pair = base.indexOf('--system-prompt-snapshot')
  expect(pair).toBe(base.length - 2)
  const set = [...(values.model === undefined ? [] : [`${MODEL_ARG_PREFIX}${values.model}`]), ...(values.effort === undefined ? [] : [`${EFFORT_ARG_PREFIX}${values.effort}`])]
  return [...base.slice(0, pair), ...set, ...base.slice(pair)]
}

/** Persona `key`'s plain spawn: the six common labels in today's order, then the set Start Labels, model then effort. */
function expectedPlainSpawn(h: RecoveryHarness, key: string, values: StartValues): SpawnParams {
  const persona = requireClaudePersona(personaOf(h, key))
  return {
    agent: 'claude',
    template: DELIVERY_TEMPLATES[persona.agent_delivery],
    delivery: persona.agent_delivery,
    ...(persona.agent_delivery === 'busy_send' ? { send_mode: persona.busy_send_timing === 'after_turn' ? 'wait_turn' as const : 'steer_turn' as const } : {}),
    cwd: persona.working_directory,
    instance_id: personaInstanceId(key),
    relay_mode: 'on',
    tmux_session_name: personaTmuxSessionName(key),
    agent_args: expectedArgs(h, key, values),
    allow: [expectedMemoryRule(persona.claude_config_dir ?? join(h.home, '.claude'))],
    label: [
      SERVICE_LABEL,
      `cscb_server=${hashLaunchText(realpathSync(h.stateDir)).slice(0, 12)}`,
      'tag_prompt=1',
      REPLY_TOOL_PREALLOWED_LABEL,
      `${PERSONA_LABEL_PREFIX}${key}`,
      `${CONFIG_DIR_LABEL_PREFIX}${personaRow(h, key).labels.config_dir}`,
      ...(values.model === undefined ? [] : [`${MODEL_LABEL_PREFIX}${modelLabelValue(values.model)}`]),
      ...(values.effort === undefined ? [] : [`${EFFORT_LABEL_PREFIX}${effortLabelValue(values.effort)}`]),
    ],
    extra_env: {
      CSCB_PERSONA: key,
      CLAUDE_MANAGED_CHANNEL: key,
      CSCB_CRONTABLE_PATH: h.config.cron_table_path,
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
      ...(persona.claude_config_dir === undefined ? {} : { CLAUDE_CONFIG_DIR: persona.claude_config_dir }),
    },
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
        timings.push([launchedBusySendTiming(key), openBusySendTimingStore(h.stateDir).timing(key)])
        return resume(params)
      }
      await route.drive(h, key)
      await h.settle()
      expect(h.stub.calls.resumeCalls).toEqual([{
        ...expectedResume(h, key), resume_from: binding.fromAgent,
      }])
      expect(h.stub.calls.spawnCalls).toHaveLength(route.spawns.length)
      const timing = agent_delivery === 'busy_send' ? 'after_turn' : 'next_step'
      expect(timings).toEqual([['next_step', timing]])
      expect(launchedBusySendTiming(key)).toBe(timing)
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
        personas: h.config.personas.map(persona => ({ ...requireClaudePersona(personaOf(h, persona.key)), agent_delivery: other })),
      }
      const baseline = { ...h, config: baselineConfig }
      // Templates are boot-only and receive no persona configuration.
      expect(buildTemplateParams(CLAUDE_PROFILE).agent_args).toBeUndefined()
      const [q, p] = h.keys as [string, string]
      await route.drive(h, p)
      await h.settle()
      const plain = expectedPlainSpawn(h, p, own)
      expect(h.stub.calls.spawnCalls).toEqual(route.spawns.map(kind => kind === 'reuse' ? { ...plain, reuse_finished: true } : plain))
      expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill(expectedResume(h, p)))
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
    expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill(expectedResume(h, p)))
    const { model } = values
    if (model !== undefined) expect(h.stub.calls.spawnCalls.flatMap(params => [...params.label!, ...Object.values(params.extra_env!)]).filter(value => value.includes(model))).toEqual([])
  })

  test.each(SPAWN_ROUTES.map(([name, route]) => ({ name, route })))(
    '$name, explicit Claude agent: keeps the complete launch contract and isolates the neighbour',
    async ({ route }) => {
      const values: StartValues = { model: 'bridge-test-model', effort: 'high' }
      const neighbour: StartValues = { model: 'neighbour-test-model', effort: 'medium' }
      const h = buildWith([neighbour, { ...values, agent: 'claude' }], route.options)
      const [q, p] = h.keys as [string, string]
      expect(personaOf(h, p).agent).toBe('claude')
      expect(personaOf(h, q).agent).toBe('claude')
      await route.drive(h, p)
      await h.settle()
      // Launch the neighbour after a re-check's fake-clock advance, so its
      // own pending-launch timers are not part of the route under test.
      expect((await h.launch(q)).action).toBe('spawned')
      await h.settle()
      const plain = expectedPlainSpawn(h, p, values)
      expect(h.stub.calls.spawnCalls).toEqual([
        ...route.spawns.map(kind => kind === 'reuse' ? { ...plain, reuse_finished: true } : plain),
        expectedPlainSpawn(h, q, neighbour),
      ])
      expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill(expectedResume(h, p)))
    },
  )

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
    for (const key of [h.keys[first]!, h.keys[second]!]) expect((await h.launch(key)).action).toBe('spawned')
    await h.settle()
    const expected = { [p]: expectedPlainSpawn(h, p, both), [q]: expectedPlainSpawn(h, q, {}) }
    expect(h.stub.calls.spawnCalls).toEqual([expected[h.keys[first]!], expected[h.keys[second]!]])
  })
})


async function confirmedRecovery(options: RecoveryHarnessOptions = {}) {
  const reload = makeReloadHarness()
  reloads.push(reload)
  const personas = [reload.persona('alpha', { agent_delivery: 'typed', model: 'alpha-model', effort: 'high' }),
    reload.persona('bravo', { agent_delivery: 'busy_send', model: 'bravo-model', effort: 'medium' })]
  const top = { session_restart_delay: 0, health_check_interval: 0 }
  reload.materialize(...personas)
  reload.writeRecord({ ...top, personas }); reload.writeConfig({ ...top, personas })
  const run = await reload.startDetecting({ realLifecycle: true })
  await run.ticks.tick()
  expect(reload.pendingExists()).toBe(false)
  const h = makeRecoveryHarness({ ...options, appliedConfig: () => run.controller.applied()!.config })
  runs.push(h)
  return { reload, run, h, personas: personas.map(persona => requireClaudePersona(persona)), top }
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
        await (await confirmReload(reload, run, configFor(values))).applying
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
          expect(h.stub.calls.resumeCalls.slice(from.resumes.length)).toEqual(Array(route.resumes).fill(expectedResume(h, key)))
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
    h.config.personas = h.config.personas.map(persona => persona.key === key ? { ...requireClaudePersona(personaOf(h, key)), agent_delivery: delivery } : persona)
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
    expect(h.stub.calls.resumeCalls).toEqual([expectedResume(h, key)])
    expect(h.retiredKeys.handoffBinding(key)).toEqual(late)
    expectHandoffLines(h)
  })

  test.each(['forced', 'covered'] as const)('%s fallback prepares again with a fresh window and current delivery', async site => {
    const h = buildWith([{ agent_delivery: 'busy_send', busy_send_timing: 'after_turn' }], { harnessNow: true })
    const key = h.keys[0]!, instance_id = personaInstanceId(key)
    const first = bindHandoff(h, key)
    const refusal = errResumeFromMismatch(first.fromAgent, sentinelInMessage('mismatch'))
    const prepared: AgentDelivery[] = [], windows: (number | undefined)[] = []
    setSystemPromptPreparer(p => { prepared.push(requireClaudePersona(p).agent_delivery); return [] })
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
    // Covered recovery keeps the running conversation’s prompt files.
    expect(prepared).toEqual(site === 'covered' ? [] : ['busy_send', 'typed'])
    expect(windows).toEqual([start, start + 17])
    expect(launchCallWindowOf(key)).toMatchObject({ startMs: start + 17, endMs: start + 22 })
    expect(h.stub.calls.resumeCalls).toEqual([
      { instance_id, delivery: 'busy_send', send_mode: 'wait_turn', resume_from: first.fromAgent }, { instance_id, delivery: 'typed' },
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
    expect(h.stub.calls.resumeCalls).toEqual([expectedResume(h, key)])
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
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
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
    const other = { ...requireClaudePersona(persona), agent_delivery: agent_delivery === 'typed' ? 'busy_send' as const : 'typed' as const }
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
  if (boundary === 'resume ladder') expect(h.stub.calls.resumeCalls.at(-1)).toEqual({ instance_id: personaInstanceId(p), delivery: 'busy_send', send_mode: 'wait_turn' })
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


describe('native Busy Send timing publication', () => {
  test.each(['after_turn', 'next_step', undefined] as const)('same-session covered resume uses the current %s timing after pause and publishes only after native success', async timing => {
    const h = build({ personas: [{ agent_delivery: 'busy_send', busy_send_timing: 'after_turn' }] })
    const key = h.keys[0]!, oldTiming = timing === 'after_turn' ? 'next_step' : 'after_turn'
    const store = openBusySendTimingStore(h.stateDir)
    store.begin(key, oldTiming); setBusySendTimingStore(store)
    const life = createDeliveryLifecycle({ clock: h.clock })
    _setDeliveryLifecycle(life)
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'retained-timing-session' })
    const paused = Promise.withResolvers<void>(), releasePause = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>(), releaseResume = Promise.withResolvers<void>()
    h.script({ getFn: () => row,
      pauseFn: async () => { paused.resolve(); await releasePause.promise; row = { ...row, state: 'ended' }; return {} },
      resumeFn: async params => {
        expect(params).toEqual({ instance_id: row.instance_id, delivery: 'busy_send', send_mode: timing === 'after_turn' ? 'wait_turn' : 'steer_turn' })
        expect(row.session_id).toBe('retained-timing-session')
        entered.resolve(); await releaseResume.promise
        return { instance_id: row.instance_id, pre_trust: 'skipped' }
      },
    })
    try {
      const work = reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      await paused.promise
      h.config.personas = h.config.personas.map(persona => ({ ...requireClaudePersona(personaOf(h, persona.key)), busy_send_timing: timing }))
      expect(launchedBusySendTiming(key)).toBe(oldTiming)
      releasePause.resolve(); await entered.promise
      expect(launchedBusySendTiming(key)).toBe(oldTiming)
      expect(openBusySendTimingStore(h.stateDir).timing(key)).toBe(timing ?? 'next_step')
      releaseResume.resolve()
      expect(await work).toEqual({ outcome: 'ok' })
      expect(launchedBusySendTiming(key)).toBe(timing ?? 'next_step')
      expect(h.stub.calls.pauseCalls).toHaveLength(1); expect(h.stub.calls.resumeCalls).toHaveLength(1)
      expect(h.stub.calls.getCalls).toHaveLength(3)
      expect(h.stub.calls.spawnCalls).toEqual([]); expect(h.stub.calls.killCalls).toEqual([])
    } finally { releasePause.resolve(); releaseResume.resolve(); await life.stop(); _setDeliveryLifecycle(undefined) }
  })

  test('a late qualified read for a timed-out window cannot publish over a newer launch', async () => {
    const h = build({ personas: [{ agent_delivery: 'busy_send', busy_send_timing: 'after_turn' }] }), key = h.keys[0]!
    const store = openBusySendTimingStore(h.stateDir)
    store.begin(key, 'next_step'); setBusySendTimingStore(store)
    h.script({ spawnError: errTmuxUnresponsiveLaunchTimeout() })
    await h.launch(key)
    const oldWindow = launchCallWindowOf(key)!
    expect(launchedBusySendTiming(key)).toBe('next_step')
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    h.script({ spawnError: undefined, getFn: () =>
      personaRow(h, key, { state: 'waiting', launch_started_at: new Date(oldWindow.startMs).toISOString() }),
    })
    const get = h.stub.client.get.bind(h.stub.client)
    h.stub.client.get = async params => {
      const answer = await get(params)
      entered.resolve(); await release.promise
      return answer
    }
    const late = readPersonaOwnRow(key, { site: 'reconnect', what: 'late timing evidence' })
    await entered.promise
    try {
      h.config.personas = h.config.personas.map(persona => ({ ...requireClaudePersona(personaOf(h, persona.key)), busy_send_timing: 'next_step' }))
      await _forceReuseSpawnForPersona(personaOf(h, key), h.config)
      const newer = launchCallWindowOf(key)!
      expect(newer).not.toBe(oldWindow)
      expect(launchedBusySendTiming(key)).toBe('next_step')
      release.resolve(); await late
      expect(launchCallWindowOf(key)).toBe(newer)
      expect(launchedBusySendTiming(key)).toBe('next_step')
      expect(h.stub.calls.spawnCalls.map(params => params.send_mode)).toEqual(['wait_turn', 'steer_turn'])
      expect(h.stub.calls.getCalls).toHaveLength(2) // Existing timeout read plus the held observation.
    } finally { release.resolve() }
  })

  test.each(SPAWN_ROUTES.filter(([name]) => !name.includes('forced')).flatMap(([label, route]) =>
    (['next_step', 'after_turn'] as const).map(timing => ({ label, route, timing }))))(
    '$label selects $timing in the exact native payload and launched snapshot', async ({ route, timing }) => {
      const h = buildWith([{ agent_delivery: 'busy_send', busy_send_timing: timing }], route.options), key = h.keys[0]!
      const store = openBusySendTimingStore(h.stateDir)
      store.begin(key, timing === 'next_step' ? 'after_turn' : 'next_step')
      setBusySendTimingStore(store)
      await route.drive(h, key); await h.settle()
      const plain = expectedPlainSpawn(h, key, {})
      expect(h.stub.calls.spawnCalls).toEqual(route.spawns.map(kind => kind === 'reuse' ? { ...plain, reuse_finished: true } : plain))
      expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill(expectedResume(h, key)))
      expect(launchedBusySendTiming(key)).toBe(timing)
      expect(openBusySendTimingStore(h.stateDir).timing(key)).toBe(timing)
    },
  )

  test.each(['success', 'definite create failure', 'timeout pending', 'timeout reported', 'forgotten window'] as const)(
    '%s keeps the old timing until an owned native outcome permits publication', async outcome => {
      const h = buildWith([{ agent_delivery: 'busy_send', busy_send_timing: 'after_turn' }]), key = h.keys[0]!
      const store = openBusySendTimingStore(h.stateDir)
      store.begin(key, 'next_step'); setBusySendTimingStore(store)
      const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<SpawnResult>()
      h.script({ spawnFn: params => {
        expect(params.send_mode).toBe('wait_turn')
        entered.resolve(); return reply.promise
      } })
      const work = h.launch(key)
      await entered.promise
      const window = launchCallWindowOf(key)!
      expect(window.verb).toBe('spawn')
      expect(launchedBusySendTiming(key)).toBe('next_step')
      // Persistence keeps uncertain intent, while the current run still serves
      // the prior timing until the native call or its own row proves success.
      expect(openBusySendTimingStore(h.stateDir).timing(key)).toBe('after_turn')
      if (outcome === 'forgotten window') forgetLaunchCalls(key)
      if (outcome === 'definite create failure') reply.reject(errTmuxSessionCreate())
      else if (outcome.startsWith('timeout')) reply.reject(errTmuxUnresponsiveLaunchTimeout())
      else reply.resolve({ instance_id: personaInstanceId(key), pre_trust: 'skipped' })
      await work; await h.settle()
      expect(launchedBusySendTiming(key)).toBe(outcome === 'success' ? 'after_turn' : 'next_step')
      expect(openBusySendTimingStore(h.stateDir).timing(key)).toBe(outcome === 'definite create failure' ? 'next_step' : 'after_turn')
      if (outcome.startsWith('timeout')) {
        expect(ownLaunchRecordOf(key)).toBeUndefined()
        expect(h.stub.calls.getCalls).toHaveLength(1) // Existing timeout diagnostic read.
        h.script({ spawnFn: undefined, getResult: personaRow(h, key, {
          state: outcome === 'timeout pending' ? 'pending' : 'waiting',
          launch_started_at: new Date(window.startMs).toISOString(),
        }) })
        expect((await readPersonaOwnRow(key, { site: 'reconnect', what: 'qualified timing launch' })).kind).toBe('row')
        expect(launchedBusySendTiming(key)).toBe('after_turn')
        expect(ownLaunchRecordOf(key)?.launchStartMs).toBe(window.startMs)
      }
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.resumeCalls).toEqual([])
      expect(h.stub.calls.getCalls).toHaveLength(outcome.startsWith('timeout') ? 2 : 0)
    },
  )
})

describe('b.rdy shared resume session-in-use refusal', () => {
  const routes = ['ladder', 'forced', 'recheck', 'sequence'] as const
  const cases = [CLAUDE_PROFILE.agent, CODEX_PROFILE.agent].flatMap(agent => routes.map(route => ({ agent, route })))
  test.each(cases)('$agent $route preserves the conversation and queue without a target reread or fallback', async ({ agent, route }) => {
    const h = buildWith([{ agent }, {}], { harnessNow: true, latchRecheck: route === 'recheck' })
    installPreparer(h)
    const [key, peer] = h.keys as [string, string]
    h.setUp(key, false)
    await h.loseMessage(key)
    const queued = structuredClone(h.queued(key))
    expect(queued).toHaveLength(1)
    h.setUp(key, true)
    const row = personaRow(h, key, { ...endedWithSessionAsSpawned(h, key, h.config), session_id: SESSION_IN_USE_DIAGNOSTIC_MARKERS.session_id })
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
    } else if (route === 'sequence') {
      const result = await h.runSequence(key, { entryStep: LIVE_ROW_SEQUENCE_ENTRY_GET, lastReadState: LIVENESS_DEAD_ROW_ENDED, keepsConversation: true })
      expect(result).toMatchObject({ launchKind: LIVE_ROW_LAUNCH_RESUME, notLaunched: 'session-in-use' })
    } else {
      await recheck(h, key, RESUME_LATCH, { ...ENDED_STATUS })
      expect(h.latch.isLatched(key)).toBe(false)
    }
    const expected = agent === CODEX_PROFILE.agent ? { instance_id: row.instance_id } : expectedResume(h, key)
    expect(h.stub.calls.resumeCalls).toEqual([expected])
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
    expect(h.stub.calls.resumeCalls).toEqual([expected, expected])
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
  expect(h.stub.calls.resumeCalls).toEqual([expectedResume(h, key)])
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

  describe('native jq predicate', () => {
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
      expect(result.status).toBe(0); expect(result.stdout.trim(), 'Test 19 requires jq 1.6 or 1.7.x').toMatch(/^jq-1\.(?:6|7(?:\.\d+)?)$/)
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
type PointReadings = Array<readonly [LaunchPoint, ReactionsInForce | undefined]>

/**
 * Read the shared lookup for persona `key` at each point its Launch Calls
 * pass: at each of its prompt preparations (the preparer, which then runs
 * `prepare` and may throw), and at each AD launch call of its instance as the
 * call is made, inside the call's window. Install it after `holdCall`, so a
 * held call is read as it is made rather than once released.
 */
function watchPoints(h: RecoveryHarness, key: string, prepare: (persona: Persona) => void = () => {}): PointReadings {
  const readings: PointReadings = []
  const id = personaInstanceId(key)
  setSystemPromptPreparer(persona => {
    if (persona.key === key) readings.push(['prepare', inForce(h, key)])
    prepare(persona)
    return []
  })
  const client = h.stub.client
  const spawn = client.spawn.bind(client), resume = client.resume.bind(client)
  client.spawn = async params => {
    if (params.instance_id === id) readings.push([params.reuse_finished === true ? 'reuse' : 'spawn', inForce(h, key)])
    return spawn(params)
  }
  client.resume = async params => {
    if (params.instance_id === id) readings.push(['resume', inForce(h, key)])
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
  ['the covered reconnect\'s resume', { points: ['resume'], verb: 'resume', arrange: () => {}, drive: coveredResume }],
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
    expect(readings).toEqual(route.points.map(point => [point, PRIOR]))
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
      expect(readings).toEqual(route.points.map(point => [point, PRIOR]))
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
    expect(readings).toEqual([['prepare', PRIOR], ['spawn', PRIOR]])
    expect(launchCallWindowOf(p)).toMatchObject({ verb: 'spawn' })
    expect(launchCallWindowOf(p)?.end).toBeUndefined()
    expect(recordOf(p)).toEqual(PRIOR)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('a failed prompt preparation makes no AD call and records nothing', async () => {
    const { h, p, q } = lifetimeBuild()
    const readings = watchPoints(h, p, persona => {
      if (persona.key === p) throw Object.assign(new Error('injected write failure'), { code: 'EIO' })
    })
    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(readings).toEqual([['prepare', PRIOR]])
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
    expect(readings).toEqual([['prepare', PRIOR], ['spawn', PRIOR]])
    expect(launchCallWindowOf(p)?.end).toBeUndefined()
    expect(recordOf(p)).toEqual(PRIOR)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('only the replacement window commits its prompt warnings and reactions', async () => {
    const { h, p } = lifetimeBuild()
    const held = holdCall(h, 'spawn', p)
    let preparations = 0
    const warnings = () => h.errors.filter(line => line.startsWith('[test] launch warning'))
    setSystemPromptPreparer(() => ['[test] launch warning ' + ++preparations])
    const earlier = h.launch(p)
    await held.entered
    try {
      expect(warnings()).toEqual([])
      const replacement = replaceApplied(h, p, AFTER_REACTIONS)
      const later = await reuseSpawnForPersona(replacement, h.config, { isStartup: false, lastRead: ENDED_READ })
      assertNoLeak(later)
      expect(launchCallWindowOf(p)?.end).toBe(LAUNCH_CALL_END_RETURNED)
      expect(warnings()).toEqual(['[test] launch warning 2'])
    } finally { held.release() }
    expect((await earlier).action).toBe('spawned')
    await h.settle()
    expect(recordOf(p)).toEqual(AFTER_REACTIONS)
    expect(warnings()).toEqual(['[test] launch warning 2'])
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
    expect(readings).toEqual([['prepare', PRIOR], ['spawn', PRIOR]])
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
type Replaced = Partial<Pick<Extract<Persona, { agent: 'claude' }>, 'model' | 'effort' | 'queued_ack_reaction' | 'ack_reaction' | 'agent_delivery'>>

/** Replace persona `key`'s applied entry with a copy carrying `values`, as an applied configuration change does; answers the new entry. */
function replaceApplied(h: RecoveryHarness, key: string, values: Replaced): Persona {
  const current = requireClaudePersona(personaOf(h, key))
  h.config.personas = h.config.personas.map(persona => (persona.key === key ? { ...current, ...values } : persona))
  return personaOf(h, key)
}

/** Every Persona persona `key`'s prompt preparations receive, in order. */
function preparedFor(key: string): Persona[] {
  const prepared: Persona[] = []
  setSystemPromptPreparer(persona => {
    if (persona.key === key) prepared.push(persona)
    return []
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
    const prepared = preparedFor(p)
    const held = holdCall(h, 'spawn', p, params => (params.reuse_finished === true) === route.reuse)
    const plain = expectedPlainSpawn(h, p, BEFORE)
    const work = h.launch(p)
    await held.entered
    const after = replaceApplied(h, p, AFTER)
    expect(recordOf(p)).toEqual(PRIOR)
    held.release()
    expect((await work).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls).toEqual(route.reuse ? [plain, { ...plain, reuse_finished: true }] : [plain])
    expect(prepared).toHaveLength(route.reuse ? 2 : 1)
    for (const persona of prepared) expect(persona).toBe(before)
    expect(recordOf(p)).toEqual(reactionsOf(BEFORE))
    // The next Launch takes the replacement whole.
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls.at(-1)).toEqual(expectedPlainSpawn(h, p, AFTER))
    expect(prepared.at(-1)).toBe(after)
    expect(recordOf(p)).toEqual(AFTER_REACTIONS)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('plainSpawnOutcomeAt: a replacement applied during its prompt preparation reaches only the delivery read at the client call; its start values and record stay the captured Persona\'s', async () => {
    const h = buildWith([{ ...SIBLING }, { ...BEFORE, agent_delivery: 'busy_send' }]), [q, p] = h.keys as [string, string]
    recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
    const before = personaOf(h, p)
    const plain = expectedPlainSpawn(h, p, BEFORE)
    const prepared: Persona[] = []
    setSystemPromptPreparer(persona => {
      if (persona.key !== p) return []
      prepared.push(persona)
      replaceApplied(h, p, { ...AFTER, agent_delivery: 'typed' })
      return []
    })
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    const { send_mode: _previousMode, ...base } = plain
    expect(h.stub.calls.spawnCalls).toEqual([{ ...base, delivery: 'typed', template: DELIVERY_TEMPLATES.typed }])
    expect(prepared).toHaveLength(1)
    expect(prepared[0]).toBe(before)
    expect(recordOf(p)).toEqual(reactionsOf(BEFORE))
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  // Review R1's regression and its control.
  test.each([
    ['while the collision ladder\'s get is held: the following resume\'s preparation and its record take the replacement (review R1)', 'get'],
    ['once its resume call has started: the resume keeps the Persona it read for that call', 'resume'],
  ] as const)('launchPrepared, a reaction-only replacement applied %s', async (_when, verb) => {
    const h = buildWith([{ ...SIBLING }, { ...OWN }]), [q, p] = h.keys as [string, string]
    recordReactionsInForce({ key: p, ...PRIOR })
    recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
    const before = personaOf(h, p)
    h.script(collided(h, before, finishedRow(h, p, WITH_SESSION)))
    const held = holdCall(h, verb, p)
    const prepared = preparedFor(p)
    const work = h.launch(p)
    await held.entered
    const after = replaceApplied(h, p, AFTER_REACTIONS)
    held.release()
    expect((await work).action).toBe('resumed')
    await h.settle()
    expect(h.stub.calls.resumeCalls).toEqual([expectedResume(h, p)])
    // The refused plain spawn's preparation came before the change; the resume's own preparation follows the Persona the resume read.
    expect(prepared).toHaveLength(2)
    expect(prepared[0]).toBe(before)
    expect(prepared[1]).toBe(verb === 'get' ? after : before)
    expect(recordOf(p)).toEqual(verb === 'get' ? AFTER_REACTIONS : OWN)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test.each([
    ['while its pause is held, before the resume reads the applied Persona: its reaction record takes the replacement without refreshing prompts', 'pause'],
    ['once its resume call has started: the resume keeps the Persona it read for that call', 'resume'],
  ] as const)('the covered reconnect\'s resume, a reaction-only replacement applied %s', async (_when, verb) => {
    const h = buildWith([{ ...SIBLING }, { ...OWN }]), [q, p] = h.keys as [string, string]
    recordReactionsInForce({ key: p, ...PRIOR })
    recordReactionsInForce({ key: q, ...SIBLING_PRIOR })
    const before = personaOf(h, p)
    const held = holdCall(h, verb, p)
    const prepared = preparedFor(p)
    const work = coveredResume(h, p)
    await held.entered
    const after = replaceApplied(h, p, AFTER_REACTIONS)
    held.release()
    await work
    expect(h.stub.calls.resumeCalls).toHaveLength(1)
    expect(prepared).toEqual([])
    expect(recordOf(p)).toEqual(verb === 'pause' ? AFTER_REACTIONS : OWN)
    expect(recordOf(q)).toEqual(SIBLING_PRIOR)
  })

  test('a change confirmed while the plain spawn is held: the call keeps its captured Persona; the next Launch takes the confirmed one whole; the neighbour keeps its start record', async () => {
    const { reload, run, h, personas, top } = await confirmedRecovery()
    const [q, p] = h.keys as [string, string]
    const before = personaOf(h, p), started = recordOf(p), neighbour = recordOf(q)
    // The start recorded each persona's Effective values, as main() does after resolveStart.
    expect(started).toEqual(reactionsOf(before))
    expect(neighbour).toEqual(reactionsOf(personaOf(h, q)))
    const prepared = preparedFor(p)
    const held = holdCall(h, 'spawn', p)
    const plain = expectedPlainSpawn(h, p, requireClaudePersona(before))
    const work = h.launch(p)
    await held.entered
    const confirmed = { model: 'bravo-confirmed-model', effort: 'low', queued_ack_reaction: 'confirmed_queue', ack_reaction: false } as const
    // Detection's pending file is leak checked while it exists, before the confirmation renames it and the next check applies it.
    await previewReload(reload, run, { ...top, personas: [personas[0]!, { ...personas[1]!, ...confirmed }] })
    reload.confirm()
    await run.ticks.tick()
    const after = personaOf(h, p)
    expect(after).toMatchObject(confirmed)
    expect(recordOf(p)).toEqual(started)
    held.release()
    expect((await work).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls).toEqual([plain])
    expect(prepared).toHaveLength(1)
    expect(prepared[0]).toBe(before)
    expect(recordOf(p)).toEqual(started)
    expect((await h.launch(p)).action).toBe('spawned')
    await h.settle()
    expect(h.stub.calls.spawnCalls.at(-1)).toEqual(expectedPlainSpawn(h, p, confirmed))
    expect(prepared.at(-1)).toBe(after)
    expect(recordOf(p)).toEqual(reactionsOf(confirmed))
    expect(recordOf(q)).toEqual(neighbour)
    assertNoLeak(run.captured())
  })
})
