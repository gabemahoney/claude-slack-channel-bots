/** every actual launch prepares current bytes and fails closed, and every plain and reuse spawn passes its persona's own start arguments and Start Labels. */
import { afterEach, describe, expect, test, beforeEach } from 'bun:test'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { type SpawnParams, type GetResult, type ResumeParams } from 'agent-director'
import { buildTemplateParams, buildPersonaAgentArgs, deriveMemoryReadAllowRule, EFFORT_ARG_PREFIX, MODEL_ARG_PREFIX } from '../src/agent-director-template.ts'
import { botSystemPromptPath, createLaunchPromptPreparer, personaPromptFileUnreadableLine, serverWidePromptFileUnreadableLine, type PromptFileOverrides } from '../src/bot-system-prompt.ts'
import { type EffortLevel, type PersonaConfig, MCP_SERVER_NAME, resolveServerStateDir } from '../src/config.ts'
import { LATCH_CASE_LEFTOVER, LATCH_CASE_NO_VALID_ID, LATCH_ROW_STATE_NO_ROW, latchRowStateRead, REFUSED_OPERATION_PLAIN_SPAWN, REFUSED_OPERATION_RESUME, REFUSED_OPERATION_REUSE_SPAWN, type ConflictLatchSetInput } from '../src/conflict-latch.ts'
import { LIVENESS_DEAD_ROW_ENDED } from '../src/liveness-reading.ts'
import { CONFIG_DIR_LABEL_PREFIX, EFFORT_LABEL_KEY, EFFORT_LABEL_PREFIX, effortLabelValue, MODEL_LABEL_KEY, MODEL_LABEL_PREFIX, modelLabelValue, PERSONA_LABEL_PREFIX, personaInstanceId, personaSpawnEnv, personaTmuxSessionName, SERVICE_LABEL, personaPromptFilePath } from '../src/persona-identity.ts'
import { REPLY_TOOL_PREALLOWED_LABEL } from '../src/reply-reminder.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import { _forceResumeForPersona, _forceReuseSpawnForPersona, compareRowToPersona, launchSession, setSystemPromptPreparer, launchForLiveRowSequence } from '../src/session-manager.ts'
import { collided, makeRecoveryHarness, personaOf, personaRow, type RecoveryHarness, type RecoveryHarnessOptions, type RecoveryStubScript, launchThroughSequence, retryNow, scriptLiveRowElsewhere } from './test-helpers/recovery-harness.ts'
import { cannedErr, cannedStatusResult, errInstanceIdCollision, errNoSessionId, errSpawnNotFound, type PersonaGetResultOverrides, cannedOk, errTmuxSessionConflict, errTmuxUnresponsive, STUB_TMUX_SESSION_NAME } from './test-helpers/agent-director-stub.ts'
import type { PersonaSpec } from './test-helpers/persona-config.ts'
/**
 * The production launch gate: the preparer `server.ts` and both integration
 * drivers install (`createLaunchPromptPreparer`) runs before every Launch
 * Call with that call's `Persona`, writes its Persona Prompt File and the
 * Shared Prompt File, and fails closed; every plain and reuse spawn names the
 * persona's own file through per-call `agent_args` and carries the persona's
 * one Memory-Read Rule, and no other persona's, as its per-call `allow`; and
 * every `resume` sends the instance id only.
 */
import { LIVE_ROW_LAUNCH_RESUME, LIVE_ROW_LAUNCH_REUSE } from '../src/live-row-sequence.ts'
import { useImmediateTypingLifecycle } from './test-helpers/legacy-typing.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
useImmediateTypingLifecycle()
const runs: RecoveryHarness[] = []
afterEach(() => { setSystemPromptPreparer(undefined); for (const h of runs.splice(0)) { try { assertNoLeak(h.captured()) } finally { h.cleanup() } } })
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

/** One Launch Call as agent-director received it (a plain `spawn`, a `reuse` spawn or a `resume`), with both prompt files as they were at that moment. */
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

const SPAWN_PATHS: readonly SpawnPath[] = [
  { name: 'the ladder\'s first spawn', drive: (h, p) => h.launch(p), calls: ['spawn'] },
  {
    name: 'the ladder\'s retry spawn after the collision get answers ErrSpawnNotFound',
    drive: (h, p) => { h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], getQueue: [cannedErr(errSpawnNotFound())] }); return h.launch(p) },
    calls: ['spawn', 'spawn'],
  },
  {
    name: 'the ladder\'s plain spawn after its resume answers ErrSpawnNotFound',
    drive: (h, p) => { h.script({ ...collided(h, personaOf(h, p), ENDED_WITH_SESSION), resumeError: errSpawnNotFound() }); return h.launch(p) },
    calls: ['spawn', 'resume', 'spawn'],
  },
  {
    name: 'the ladder\'s reuse spawn replacing an ended row in another directory',
    drive: (h, p) => { h.script(collided(h, personaOf(h, p), { state: LIVENESS_DEAD_ROW_ENDED, cwd: h.home })); return h.launch(p) },
    calls: ['spawn', 'reuse'],
  },
  {
    name: 'the ladder\'s reuse spawn after its resume\'s no-transcript answer (ErrNoSessionId)',
    drive: (h, p) => { h.script({ ...collided(h, personaOf(h, p), ENDED_WITH_SESSION), resumeError: errNoSessionId() }); return h.launch(p) },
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
    drive: (h, p, config) => { h.script({ resumeError: errSpawnNotFound() }); return launchForLiveRowSequence(personaOf(h, p), config, { kind: LIVE_ROW_LAUNCH_RESUME, lastRead: ENDED_READ }) },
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

describe('per-call agent_args and allow on every plain and reuse spawn; every resume sends the instance id only (SR-2.1, SR-5.1, SR-6.4, SR-9.1)', () => {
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
    expect(h.stub.calls.resumeCalls).toEqual(path.calls.filter(verb => verb === 'resume').map(() => ({ instance_id: personaInstanceId(p) })))
    expect(snapshots).toEqual(path.calls.map(verb => ({ verb, key: p, personaFile: TAG_DESCRIPTION, sharedFile: TAG_DESCRIPTION })))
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

    expect((await h.launch(a)).action).toBe(launched)
    expect((await h.launch(b)).action).toBe(launched)
    writeFileSync(ownFile, 'A instruction 2')
    writeFileSync(serverFile, 'server instruction 2')
    expect((await h.launch(b)).action).toBe(launched)
    expect((await h.launch(a)).action).toBe(launched)
    await h.settle()

    const callsPerLaunch: Array<CallSnapshot['verb']> = route === 'spawn' ? ['spawn'] : ['spawn', route]
    const withText = (text: string): string => `${TAG_DESCRIPTION}\n\n${text}`
    const launchOf = (key: string, own: string, server: string) => callsPerLaunch.map(verb => ({ verb, key, personaFile: withText(own), sharedFile: withText(server) }))
    expect(snapshots).toEqual([
      ...launchOf(a, 'A instruction 1', 'server instruction 1'),
      ...launchOf(b, 'server instruction 1', 'server instruction 1'),
      ...launchOf(b, 'server instruction 2', 'server instruction 2'),
      ...launchOf(a, 'A instruction 2', 'server instruction 2'),
    ])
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
      const key = h.keys.find(k => personaPromptFilePath(h.stateDir, k) === path)
      if (key !== undefined) writingFor = key
      if (fails(path, writingFor)) throw Object.assign(new Error('injected write failure'), { code: 'EIO' })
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
    if (route === 'reuse') h.config.resume_enabled = false
    h.script({ spawnQueue: [cannedErr(errInstanceIdCollision())], getResult: personaRow(h, p, { state: 'ended', session_id: 'marked-conversation' }) })
    const failed = fileOf(h, file, p)
    let writes = 0
    installPreparer(h, failingWriter(h, path => path === failed && ++writes === 2))

    expect(await h.launch(p)).toEqual({ key: p, action: 'retrying' })
    expect(writes).toBe(2)
    expect(readFileSync(failed, 'utf8')).toBe(TAG_DESCRIPTION)
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.triggers).toEqual([{ key: p, kind: 'system-prompt-unwritable' }])
    expect(h.controller.isArmed(p)).toBe(true)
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

/** Persona `key`'s plain spawn: today's five labels in today's order, then the set Start Labels, model then effort. */
function expectedPlainSpawn(h: RecoveryHarness, key: string, values: StartValues): SpawnParams {
  const persona = personaOf(h, key)
  return {
    agent: 'claude',
    template: 'slack-channel-bot',
    cwd: persona.working_directory,
    instance_id: personaInstanceId(key),
    relay_mode: 'on',
    tmux_session_name: personaTmuxSessionName(key),
    agent_args: expectedArgs(h, key, values),
    allow: [expectedMemoryRule(persona.claude_config_dir ?? join(h.home, '.claude'))],
    label: [
      SERVICE_LABEL,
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
  readonly options?: RecoveryHarnessOptions
  readonly spawns: ReadonlyArray<'plain' | 'reuse'>
  readonly resumes: number
  drive(h: RecoveryHarness, p: string): Promise<unknown>
}

const RECHECK: RecoveryHarnessOptions = { latchRecheck: true }

const SPAWN_ROUTES: ReadonlyArray<readonly [string, SpawnRoute]> = [
  ['the ladder\'s first plain spawn at the start bring-up (spawnForPersona)', { spawns: ['plain'], resumes: 0, drive: (h, p) => h.launch(p) }],
  ['the ladder\'s first plain spawn on the restart path (launchSession)', { spawns: ['plain'], resumes: 0, drive: (h, p) => launchSession(p, h.config) }],
  ['the ladder\'s resume', { spawns: ['plain'], resumes: 1, drive: (h, p) => { h.script(collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION))); return h.launch(p) } }],
  ['the ladder\'s plain spawn after the resume\'s ErrSpawnNotFound', { spawns: ['plain', 'plain'], resumes: 1, drive: (h, p) => { h.script({ ...collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION)), resumeError: errSpawnNotFound() }); return h.launch(p) } }],
  ['the ladder\'s finished-row reuse (row in another directory)', { spawns: ['plain', 'reuse'], resumes: 0, drive: (h, p) => { h.script(collided(h, personaOf(h, p), finishedRow(h, p, { cwd: h.home }))); return h.launch(p) } }],
  ['the ladder\'s no-transcript reuse', { spawns: ['plain', 'reuse'], resumes: 1, drive: (h, p) => { h.script({ ...collided(h, personaOf(h, p), finishedRow(h, p, WITH_SESSION)), resumeError: errNoSessionId() }); return h.launch(p) } }],
  ['the live-row sequence\'s reuse', { spawns: ['reuse'], resumes: 0, drive: (h, p) => { h.script({ getResult: personaRow(h, p, finishedRow(h, p)) }); return h.runSequence(p, { lastReadState: cannedStatusResult().state }) } }],
  ['the live-row sequence\'s plain spawn after the resume\'s ErrSpawnNotFound', { spawns: ['plain'], resumes: 1, drive: (h, p) => { h.script({ getResult: personaRow(h, p, finishedRow(h, p, WITH_SESSION)), resumeError: errSpawnNotFound() }); return h.runSequence(p, { lastReadState: cannedStatusResult().state, keepsConversation: true }) } }],
  ['the latch re-check\'s plain spawn', { options: RECHECK, spawns: ['plain'], resumes: 0, drive: (h, p) => recheck(h, p, { latchCase: LATCH_CASE_LEFTOVER, refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: LATCH_ROW_STATE_NO_ROW }, { statusError: errSpawnNotFound() }) }],
  ['the latch re-check\'s reuse', { options: RECHECK, spawns: ['reuse'], resumes: 0, drive: (h, p) => recheck(h, p, { ...RESUME_LATCH, refusedOperation: REFUSED_OPERATION_REUSE_SPAWN }, ENDED_STATUS) }],
  ['the latch re-check\'s resume', { options: RECHECK, spawns: [], resumes: 1, drive: (h, p) => recheck(h, p, RESUME_LATCH, { ...ENDED_STATUS, getResult: personaRow(h, p, finishedRow(h, p, WITH_SESSION)) }) }],
  ['the latch re-check\'s spawn after the resume\'s ErrSpawnNotFound', { options: RECHECK, spawns: ['plain'], resumes: 1, drive: (h, p) => recheck(h, p, RESUME_LATCH, { ...ENDED_STATUS, getResult: personaRow(h, p, finishedRow(h, p, WITH_SESSION)), resumeError: errSpawnNotFound() }) }],
  ['the forced reuse spawn', { spawns: ['reuse'], resumes: 0, drive: (h, p) => _forceReuseSpawnForPersona(personaOf(h, p), h.config) }],
  ['the forced resume\'s spawn after ErrSpawnNotFound', { spawns: ['plain'], resumes: 1, drive: (h, p) => { h.script({ resumeError: errSpawnNotFound() }); return _forceResumeForPersona(personaOf(h, p), h.config) } }],
]

describe('spawn start arguments and Start Labels', () => {
  test.each(SPAWN_ROUTES.flatMap(([route, spec]) => START_VALUES.map(([set, values]) => [route, set, spec, values] as const)))('%s, %s: each spawn is the plain spawn (a reuse adds only reuse_finished); resume passes only the instance id', async (_route, _set, route, values) => {
    const h = buildWith([{ model: 'neighbour-test-model', effort: 'medium' }, values], route.options), p = h.keys[1]!
    await route.drive(h, p)
    await h.settle()
    const plain = expectedPlainSpawn(h, p, values)
    expect(h.stub.calls.spawnCalls).toEqual(route.spawns.map(kind => (kind === 'reuse' ? { ...plain, reuse_finished: true } : plain)))
    expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill({ instance_id: personaInstanceId(p) }))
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
      expect(h.stub.calls.resumeCalls).toEqual(Array(route.resumes).fill({ instance_id: personaInstanceId(p) }))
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
