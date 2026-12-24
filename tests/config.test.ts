import { buildAgentDeliveryMissingReason, buildPersonaRefusalReason, isSupportedPersona, personaRefusalReason, AGENT_DELIVERY_VALUES, buildAgentDeliveryInvalidReason, agentDirectorCallTimeoutMsOf, missingPersonaAgentReason, unsupportedPersonaAgentReason, isRefusedPersona, CHANNEL_MODES, channelModeOf, DM_DESTINATION, EFFORT_LEVELS, MODEL_INVALID_REASON, PERSONA_ENTRY_KEYS, type ChannelMode, type PersonaDmInput, DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, DEFAULT_ACK_REACTION, DEFAULT_QUEUED_ACK_REACTION, MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS, MAX_TEST_TIMER_OVERRIDE_MS, MAX_TEST_TIMER_OVERRIDE_S, MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS, PERSONA_DM_KEYS, PERSONA_TOP_LEVEL_KEYS, CHANNEL_ENTRY_KEYS, PRE_PERSONA_KEYS, SERVER_PATH_SETTINGS, TEST_MCP_DROP_ENDPOINT_KEY, TEST_MEASUREMENTS_KEY, TEST_MEASUREMENT_TIMINGS_KEY, TEST_TIMER_OVERRIDE_KEYS, TEST_TIMER_OVERRIDES_KEY, expandTilde, loadPersonaConfig, prePersonaConversionMessage, resolvePersonaConfig, replySettingsOf, resolveRealPath, resolveRealPathStrict, credentialsFilesToProtect, configFileReadFailureMessage, CONFIG_NOT_REGULAR_FILE_CODE, DEFAULT_PERSONA_CONFIG_FS, describeUnknownKeys, isMissingConfigCode, MAX_RELOAD_FILE_BYTES, parsePersonaConfigBytes, PersonaConfigReadError, personaKeysPrefixRelated, prefixRelatedKeysReason, readPersonaConfigBytes, referencedCredentialsPaths, resolveServerConfigPath, resolveServerStateDir, suggestNonPrefixingName, type PersonaConfigFs, type PersonaConfigInput, type PersonaInput } from '../src/config.ts'
import { describe, test, expect, afterEach, beforeEach } from 'bun:test'
import {
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  fstatSync,
  statSync,
} from 'fs'
import { spawnSync } from 'child_process'
import { tmpdir, homedir } from 'os'
import { join, relative, resolve } from 'path'
import { personaKey, personaTmuxSessionName, renderPersonaRef } from '../src/persona-identity.ts'
import { buildChangePlan, DESTRUCTIVE_SETTINGS, IN_PLACE_SETTINGS, MODE_SWITCH_SETTING, NEXT_LAUNCH_SETTINGS } from '../src/reload-plan.ts'
import { configInEffect } from '../src/reload.ts'
import { TAG_MAX_BYTES_MACOS, tagMaxBytesFor } from '../src/tag-wrapper.ts'
import { buildTestTimerOverridesLine, effectiveTestTimer } from '../src/test-timer-overrides.ts'
import { QUEUE_COMPACT_INTERVAL_MS } from '../src/delivery-queue.ts'
import { assertSendable } from '../src/lib.ts'
import {
  personaInputOf,
  refusedPersona,
  makeMultiPersonaConfig,
  makePersona,
  makePersonaConfig,
  makePersonaConfigInput,
  writeConfigFile,
} from './test-helpers/persona-config.ts'
import {
  APP_TOKEN_PREFIX,
  BOT_TOKEN_PREFIX,
  LEAK_SENTINEL,
  assertNoLeak, writtenFile,
  fakeToken,
  sentinelInMessage,
  withoutName,
  writeCredentialsFile,
} from './test-helpers/credentials.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { SHARED_CHANNEL_IDS, channelPopulation } from './test-helpers/shared-channels.ts'
import { SR8_SHARED_LIST_CHANNELS, SR8_DELIVERY_CYCLE } from './test-helpers/thread-memory.ts'
import { AGENT_PROFILES, CLAUDE_PROFILE, CODEX_PROFILE, SUPPORTED_AGENTS, agentOnlySettingReason, effortInvalidReason } from '../src/agent-profiles.ts'

const REACTION_KEYS = ['queued_ack_reaction', 'ack_reaction'] as const
const MALFORMED_CHANNEL_ID = 'D0TEST001'
const promptRules = {
  append_system_prompt_file: 'append_system_prompt_file must be a string when set.',
  system_prompt_mode: 'system_prompt_mode is invalid. Allowed values are: append, none.',
}

// ---------------------------------------------------------------------------
// expandTilde()
//
// expandTilde takes no home argument and Bun fixes os.homedir() at start-up,
// so these cases compare against the process home. They only build strings:
// nothing under that home is read or written.
// ---------------------------------------------------------------------------

describe('expandTilde', () => {
  test('replaces ~ alone with home directory', () => {
    expect(expandTilde('~')).toBe(homedir())
  })

  test('replaces ~/ prefix with home directory', () => {
    const result = expandTilde('~/projects/foo')
    expect(result).toBe(homedir() + '/projects/foo')
  })

  test('leaves absolute paths unchanged', () => {
    expect(expandTilde('/absolute/path/to/file')).toBe('/absolute/path/to/file')
  })

  test('leaves relative paths unchanged', () => {
    expect(expandTilde('relative/path')).toBe('relative/path')
  })

  test('does not expand ~ in the middle of a string', () => {
    expect(expandTilde('/path/~/middle')).toBe('/path/~/middle')
  })

  test('expanded path starts with home dir', () => {
    const result = expandTilde('~/foo')
    expect(result.startsWith(homedir())).toBe(true)
  })
})

// ===========================================================================
// Persona configuration loader (1.5, 1.6, 1.7) and its
// real-path helper
//
// Every case writes its file into its own mkdtempSync directory and loads it
// with an injected mkdtempSync home; both are removed after
// each case. Directories, placeholder credentials files and symlinks live in
// that temp directory too. The loader lives in src/config.ts, so no
// child-process import purity test is added here.
// ===========================================================================

/**
 * Non-token-shaped stand-in for a secret, a rejected value or the content of a
 * credentials file; must never reach an error.
 */
const PLACEHOLDER = 'placeholder_not_a_secret'

describe('resolveRealPath', () => {
  let tmp: string
  /** The temp root's own real path: the temp root may itself sit behind a symlink. */
  let real: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'real-path-'))
    real = realpathSync(tmp)
    mkdirSync(join(tmp, 'dir'))
    mkdirSync(join(tmp, 'other'))
    writeFileSync(join(tmp, 'dir', 'file.json'), PLACEHOLDER)
    symlinkSync(join(tmp, 'dir'), join(tmp, 'dir-link'))
    symlinkSync(join(tmp, 'dir', 'file.json'), join(tmp, 'file-link.json'))
    symlinkSync(join(tmp, 'absent'), join(tmp, 'dangling'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  /** `rel` appended to the temp root as text, so `.`, `..` and trailing `/` survive. */
  const at = (rel: string) => `${tmp}/${rel}`
  const listing = () => readdirSync(tmp, { recursive: true }).sort()

  test.each([
    ['an existing directory', 'dir', 'real', 'dir'],
    ['an existing file', 'dir/file.json', 'real', 'dir/file.json'],
    ['a symlink to the directory', 'dir-link', 'real', 'dir'],
    ['a symlink to the file', 'file-link.json', 'real', 'dir/file.json'],
    ['a path through a symlinked parent directory', 'dir-link/file.json', 'real', 'dir/file.json'],
    ['a non-existent path', 'missing/x', 'lexical', 'missing/x'],
    ['a non-existent path with a trailing slash', 'missing/x/', 'lexical', 'missing/x'],
    ['a non-existent path with a . segment', 'missing/./x', 'lexical', 'missing/x'],
    ['a non-existent path with a .. segment', 'missing/y/../x', 'lexical', 'missing/x'],
    ['a dangling symlink, without throwing', 'dangling', 'lexical', 'dangling'],
  ] as const)('%s (%s) resolves to its %s form and writes nothing', (_label, input, form, expected) => {
    const before = listing()
    expect(resolveRealPath(at(input))).toBe(resolve(form === 'real' ? real : tmp, expected))
    expect(listing()).toEqual(before)
  })

  test.each([
    ['two different non-existent paths', 'missing/x', 'missing/y'],
    ['a symlink to one directory and an unrelated existing directory', 'dir-link', 'other'],
  ])('%s resolve to different values', (_label, a, b) => {
    expect(resolveRealPath(at(a))).not.toBe(resolveRealPath(at(b)))
  })

  test('an injected realpath that throws gives the lexical form, not the symlink target', () => {
    const fails = () => {
      throw new Error('simulated realpath failure')
    }
    expect(resolveRealPath(at('dir/../dir-link/'), fails)).toBe(join(tmp, 'dir-link'))
  })

  test('an injected realpath that returns a value is used as is', () => {
    const calls: string[] = []
    const injected = (path: string) => {
      calls.push(path)
      return join(tmp, 'injected')
    }
    expect(resolveRealPath(at('dir-link'), injected)).toBe(join(tmp, 'injected'))
    expect(calls).toEqual([at('dir-link')])
  })
})

describe('loadPersonaConfig', () => {
  let dir: string
  let home: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'persona-config-'))
    home = mkdtempSync(join(tmpdir(), 'persona-home-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  const load = (input: unknown) => loadPersonaConfig(writeConfigFile(dir, input), home)

  /**
   * Load `input`, expecting rejection; returns the message after checking it
   * leaks no placeholder and that the whole error passes `assertNoLeak` (the
   * config leg of), so every rejection case built on it is leak-checked.
   * `name` is a token-shaped persona name the error is meant to carry: it and
   * its key are masked first (`withoutName`), and the rest of the error is
   * leak-checked as usual.
   */
  function loadError(input: unknown, name?: string): string {
    let error: Error | undefined
    try {
      load(input)
    } catch (err) {
      error = err as Error
    }
    if (error === undefined) throw new Error('expected loadPersonaConfig to reject the configuration')
    if (name === undefined) assertNoLeak(error, 'rejection')
    else assertNoLeak(withoutName(error, name, personaKey(name)), 'rejection without the name')
    expect(error.message).not.toContain(PLACEHOLDER)
    return error.message
  }

  /** The persona reference: JSON-quoted name with its key. */
  function expectNamesPersona(message: string, name: string): void {
    expect(message).toContain(`${JSON.stringify(name)} (key=${personaKey(name)})`)
  }

  const withPersonas = (...personas: PersonaInput[]) => makePersonaConfigInput({ personas })

  describe('valid load', () => {
    test('two personas sharing a channel, one also in a second channel, resolve with keys and defaults — the two-channel persona loads as a single persona holding both channels, and both personas hold the shared channel as delivery: all', () => {
      const config = load(withPersonas(
        makePersona({
          name: 'Ops Bot',
          channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: 'all' }, { id: SHARED_CHANNEL_IDS.private, delivery: 'all' }],
          dm: undefined,
        }),
        makePersona({ name: 'review_bot' }),
      ))
      expect(config.personas.map((p) => [p.index, p.name, p.key])).toEqual([
        [0, 'Ops Bot', personaKey('Ops Bot')],
        [1, 'review_bot', personaKey('review_bot')],
      ])
      expect(config.personas[0].channels).toEqual([
        { id: SHARED_CHANNEL_IDS.primary, delivery: 'all' },
        { id: SHARED_CHANNEL_IDS.private, delivery: 'all' },
      ])
      expect(config.personas[1].channels).toEqual([{ id: SHARED_CHANNEL_IDS.primary, delivery: 'all' }])
      // the persona in two channels is one persona, not one per channel.
      expect(config.personas.filter((p) => p.name === 'Ops Bot')).toHaveLength(1)
      for (const persona of config.personas) {
        expect(persona.dm).toEqual({ enabled: false })
        expect('contact' in persona.dm).toBe(false)
        expect('claude_config_dir' in persona).toBe(false)
        expect(persona.stop_hook_bootstrap).toBe(true)
      }
    })

    test('the default input resolves to the makePersonaConfig shape', () => {
      const config = load(makePersonaConfigInput({}, dir))
      expect(config).toEqual(makePersonaConfig({ mcp_config_path: join(home, '.claude', 'slack-mcp.json') }, dir))
      // Fixed values: makePersonaConfig takes each default from the same constant.
      expect(config.agent_director_poll_interval_ms).toBe(1000)
      expect(config.agent_director_call_timeout_ms).toBe(60000)
      expect(config.system_prompt_mode).toBe('append')
      expect(config.append_system_prompt_file).toBeUndefined()
    })

    test('a mentions channel loads', () => {
      const config = load(withPersonas(makePersona({ channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: 'mentions' }] })))
      expect(config.personas[0].channels).toEqual([{ id: SHARED_CHANNEL_IDS.primary, delivery: 'mentions' }])
    })

    test('a ~ config path is expanded under the injected home', () => {
      writeConfigFile(home, makePersonaConfigInput())
      expect(loadPersonaConfig('~/config.json', home).cron_table_path).toBe(join(home, 'crontab'))
    })
  })

  describe('empty and zero-channel shapes', () => {
    test('an empty personas array loads (config leg)', () => {
      expect(load({ personas: [] }).personas).toEqual([])
    })

    test('a zero-channel DM-only persona loads, channels defaulting to empty (config leg)', () => {
      const persona = makePersona({
        channels: undefined,
        dm: { enabled: true, contact: 'U0TEST001' },
        permission_prompts: 'dm',
      })
      const [resolved] = load(withPersonas(persona)).personas
      expect(resolved.channels).toEqual([])
      expect(resolved.dm).toEqual({ enabled: true, contact: 'U0TEST001' })
      expect(resolved.permission_prompts).toBe('dm')
    })

    test.each([
      ['missing', 'personas', {}],
      ['an object', 'personas', { personas: {} }],
      ['a string', 'personas', { personas: 'none' }],
      ['holding a null entry', 'personas[0]', { personas: [null] }],
    ])('personas %s is rejected, naming %s', (_label, named, input) => {
      expect(loadError(input)).toContain(named)
    })
  })

  describe('claude_config_dir and stop_hook_bootstrap inheritance (config leg)', () => {
    test.each([
      ['neither set: absent and true', {}, {}, undefined, true],
      ['top-level only: inherited', { claude_config_dir: '~/cfg-top', stop_hook_bootstrap: false }, {}, 'cfg-top', false],
      [
        'per-persona wins over top-level',
        { claude_config_dir: '~/cfg-top', stop_hook_bootstrap: false },
        { claude_config_dir: '~/cfg-own', stop_hook_bootstrap: true },
        'cfg-own',
        true,
      ],
    ])('%s', (_label, top, own, expectedDir, expectedStopHook) => {
      const [persona] = load({ ...makePersonaConfigInput(top), personas: [makePersona(own)] }).personas
      expect(persona.claude_config_dir).toBe(expectedDir === undefined ? undefined : join(home, expectedDir))
      expect(persona.stop_hook_bootstrap).toBe(expectedStopHook)
    })
  })

  describe('persona path rules', () => {
    test.each([
      ['credentials_file', '~/creds/ops.json'],
      ['working_directory', '~'],
      ['claude_config_dir', '~/cfg'],
    ] as const)('%s accepts %s, expanded under the injected home', (setting, value) => {
      const [persona] = load(withPersonas(makePersona({ [setting]: value }))).personas
      expect(persona[setting]).toBe(value === '~' ? home : join(home, value.slice(2)))
    })

    test('absolute paths that do not exist load: existence is not a load-time check', () => {
      const paths = {
        credentials_file: join(dir, 'missing', 'credentials.json'),
        working_directory: join(dir, 'missing', 'work'),
        claude_config_dir: join(dir, 'missing', 'claude'),
      }
      const [persona] = load(withPersonas(makePersona(paths))).personas
      expect(persona).toMatchObject(paths)
      for (const path of Object.values(paths)) expect(existsSync(path)).toBe(false)
    })

    test.each([
      ['credentials_file', 'relative/credentials.json'],
      ['working_directory', '~other/work'],
      ['claude_config_dir', './claude'],
    ])('%s rejects %s, naming the persona and the key', (setting, value) => {
      const message = loadError(withPersonas(makePersona({ name: 'Ops Bot', [setting]: value }, dir)))
      expectNamesPersona(message, 'Ops Bot')
      expect(message).toContain(setting)
      expect(message).not.toContain(value)
    })
  })

  describe('unknown keys (config leg)', () => {
    // Table inputs are built at registration, before `dir` exists, so these
    // personas keep the helper's default base dir; each case is rejected per
    // entry, before any path is resolved.
    const persona = (overrides: Record<string, unknown>) =>
      withPersonas(makePersona({ name: 'Ops Bot', ...overrides } as Partial<PersonaInput>))

    /** The start of each level's unknown-key sentence, which names where the key is. */
    const WHERE = {
      top: 'unknown top-level field(s) in config.json: ',
      entry: 'unknown field(s) in the persona entry: ',
      dm: 'unknown field(s) in dm: ',
      channel: 'unknown field(s) in channels[0]: ',
    }
    const inDm = (extra: Record<string, unknown>) => persona({ dm: { enabled: false, ...extra } })
    const inChannel = (extra: Record<string, unknown>) =>
      persona({ channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: 'all', ...extra }] })

    // The credentials keys hold sentinel-bearing fake tokens at every level:
    // loadError's assertNoLeak proves the error names the level and the key
    // but never echoes the value.
    test.each([
      ['top-level', { ...makePersonaConfigInput(), extra_setting: 1 }, 'extra_setting', WHERE.top, false],
      ['top-level bot_token', { ...makePersonaConfigInput(), bot_token: fakeToken(BOT_TOKEN_PREFIX, 'top') }, 'bot_token', WHERE.top, false],
      ['top-level app_token', { ...makePersonaConfigInput(), app_token: fakeToken(APP_TOKEN_PREFIX, 'top') }, 'app_token', WHERE.top, false],
      // Per persona only: no top-level value.
      ['top-level model', { ...makePersonaConfigInput(), model: `${LEAK_SENTINEL}-model` }, 'model', WHERE.top, false],
      ['top-level effort', { ...makePersonaConfigInput(), effort: LEAK_SENTINEL }, 'effort', WHERE.top, false],
      ['top-level reaction_notices', { ...makePersonaConfigInput(), reaction_notices: false }, 'reaction_notices', WHERE.top, false],
      ['persona entry', persona({ nickname: 'ops' }), 'nickname', WHERE.entry, true],
      ['persona entry bot_token', persona({ bot_token: fakeToken(BOT_TOKEN_PREFIX, 'entry') }), 'bot_token', WHERE.entry, true],
      ['persona entry app_token', persona({ app_token: fakeToken(APP_TOKEN_PREFIX, 'entry') }), 'app_token', WHERE.entry, true],
      ['persona entry route-era cwd', persona({ cwd: '/tmp/somewhere' }), 'cwd', WHERE.entry, true],
      // Server-wide only: a persona entry cannot set it.
      [
        'persona entry server-wide agent_director_call_timeout_ms',
        persona({ agent_director_call_timeout_ms: DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS }),
        'agent_director_call_timeout_ms',
        WHERE.entry,
        true,
      ],
      // Server-wide only: a persona entry cannot set it, even to a valid boolean.
      ['persona entry server-wide fresh_system_prompt', persona({ fresh_system_prompt: true }), 'fresh_system_prompt', WHERE.entry, true],
      ['dm object', inDm({ relay: true }), 'relay', WHERE.dm, true],
      ['dm object bot_token', inDm({ bot_token: fakeToken(BOT_TOKEN_PREFIX, 'dm') }), 'bot_token', WHERE.dm, true],
      ['dm object app_token', inDm({ app_token: fakeToken(APP_TOKEN_PREFIX, 'dm') }), 'app_token', WHERE.dm, true],
      ['channel entry', inChannel({ label: 'ops' }), 'label', WHERE.channel, true],
      ['channel entry bot_token', inChannel({ bot_token: fakeToken(BOT_TOKEN_PREFIX, 'channel') }), 'bot_token', WHERE.channel, true],
      ['channel entry app_token', inChannel({ app_token: fakeToken(APP_TOKEN_PREFIX, 'channel') }), 'app_token', WHERE.channel, true],
    ])('an unknown key in the %s is rejected, naming where it is and the key', (_label, input, key, where, inPersona) => {
      const message = loadError(input)
      expect(message).toContain(`${where}${JSON.stringify(key)}.`)
      if (inPersona) expectNamesPersona(message, 'Ops Bot')
    })

    // a key whose name could be a pasted token is counted, never echoed.
    // loadError's assertNoLeak fails if the name (each embeds the sentinel) reaches the error.
    const ONE_HIDDEN = '1 field whose name is not shown (it is not a plain setting name, so it could be a pasted secret).'
    const tokenNames: [string, string][] = [
      ['an xoxb- token', fakeToken(BOT_TOKEN_PREFIX, 'key')],
      ['an xapp- token', fakeToken(APP_TOKEN_PREFIX, 'key')],
      ['a ghp_ token', fakeToken('ghp_')],
    ]
    const levels: [string, (name: string) => unknown, string][] = [
      ['top-level', name => ({ ...makePersonaConfigInput(), [name]: 1 }), WHERE.top],
      ['persona entry', name => persona({ [name]: 1 }), WHERE.entry],
      ['dm object', name => inDm({ [name]: true }), WHERE.dm],
      ['channel entry', name => inChannel({ [name]: 'x' }), WHERE.channel],
    ]
    test.each(levels.flatMap(([level, build, where]) =>
      tokenNames.map(([what, name]): [string, string, unknown, string] => [level, what, build(name), where])))(
      'an unknown key in the %s named with %s is rejected with a count, never its name', (level, _what, input, where) => {
        const message = loadError(input)
        expect(message).toContain(`${where}${ONE_HIDDEN}`)
        if (level !== 'top-level') expectNamesPersona(message, 'Ops Bot')
      })

    test('a plain typo beside a token-named key is still echoed, and only the token-named one is counted', () => {
      const message = loadError({ ...makePersonaConfigInput(), chanels: [], [fakeToken(BOT_TOKEN_PREFIX, 'key')]: 1 })
      expect(message).toContain(`unknown top-level field(s) in config.json: "chanels", plus ${ONE_HIDDEN}`)
    })
  })

  describe('dm and channel shapes, channel and contact formats', () => {
    test.each([
      ['a non-object dm', { dm: true }, 'dm'],
      ['a non-array channels', { channels: PLACEHOLDER }, 'channels'],
      ['a non-object channel entry', { channels: [null] }, 'channels[0]'],
      ['a channel ID not matching ^[CG][A-Z0-9]+$', { channels: [{ id: MALFORMED_CHANNEL_ID, delivery: 'all' }] }, 'channels[0].id'],
      ['a missing channel id', { channels: [{ delivery: 'all' }] }, 'channels[0].id'],
      ['a missing delivery', { channels: [{ id: SHARED_CHANNEL_IDS.primary }] }, 'channels[0].delivery'],
      ['an unsupported delivery', { channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: PLACEHOLDER }] }, 'channels[0].delivery'],
      ['a dm.contact not matching ^[UW][A-Z0-9]+$', { dm: { enabled: true, contact: 'B0TEST001' } }, 'dm.contact'],
      [
        'the same channel listed twice',
        { channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: 'all' }, { id: SHARED_CHANNEL_IDS.primary, delivery: 'mentions' }] },
        SHARED_CHANNEL_IDS.primary,
      ],
    ])('%s is rejected, naming the persona and the key or channel', (_label, overrides, named) => {
      const message = loadError(withPersonas(makePersona({ name: 'Ops Bot', ...overrides } as Partial<PersonaInput>, dir)))
      expectNamesPersona(message, 'Ops Bot')
      expect(message).toContain(named)
    })
  })

  describe('type and range errors', () => {
    test.each([
      ['an empty name', { name: '' }, 'name'],
      ['a whitespace-only name', { name: '   ' }, 'name'],
      ['a non-string name', { name: 42 }, 'name'],
    ])('%s is rejected, naming personas[i] and the setting', (_label, overrides, setting) => {
      const message = loadError(withPersonas(makePersona(overrides as Partial<PersonaInput>, dir)))
      expect(message).toContain(`personas[0]: ${setting}`)
    })

    test.each([
      ['a missing credentials_file', { credentials_file: undefined }, 'credentials_file'],
      ['a missing working_directory', { working_directory: undefined }, 'working_directory'],
      ['a non-boolean dm.enabled', { dm: { enabled: 'yes' } }, 'dm.enabled'],
      ['a non-boolean stop_hook_bootstrap', { stop_hook_bootstrap: 'false' }, 'stop_hook_bootstrap'],
      ['an empty claude_config_dir', { claude_config_dir: '' }, 'claude_config_dir'],
      ['a permission_prompts that is neither dm nor a channel ID', { permission_prompts: PLACEHOLDER }, 'permission_prompts'],
    ])('%s is rejected, naming the persona and the setting', (_label, overrides, setting) => {
      const message = loadError(withPersonas(makePersona({ name: 'Ops Bot', ...overrides } as Partial<PersonaInput>, dir)))
      expectNamesPersona(message, 'Ops Bot')
      expect(message).toContain(setting)
    })
  })

  describe('rejection table and cross-persona rules (30, 32, 33, 42, 43, 53)', () => {
    /** A name needing normalisation whose key is longer than 40 characters, so a persona named by that key has another key. */
    const LONG_NAME = 'Operations Review And Deployment Assistant Bot'
    const LONG_KEY = personaKey(LONG_NAME)
    /** An in-form name that is its own key and equals the derived key of 'Ops Bot'. */
    const OPS_KEY = personaKey('Ops Bot')
    /** Slack token prefixes; no error may contain one (loadError's `assertNoLeak` checks the whole error too). */
    const TOKEN_LIKE = /\bx(?:ox[a-z]|app)-/

    const inDir = (rel: string) => join(dir, rel)
    const makeDir = (rel: string) => {
      mkdirSync(inDir(rel), { recursive: true })
      return inDir(rel)
    }
    /** A real 0600 credentials file holding sentinel-bearing fake tokens, which no error may echo. */
    const makeCredentials = (rel: string) => writeCredentialsFile(dir, rel)
    const makeLink = (target: string, rel: string) => {
      symlinkSync(target, inDir(rel))
      return inDir(rel)
    }

    /**
     * Personas in array order, each with its own non-existent paths under the
     * temp dir (`p<i>/work`, `p<i>/credentials.json`) unless overridden, so a
     * case collides only where it says so.
     */
    const personasOf = (...entries: [string, Partial<PersonaInput>?][]) =>
      entries.map(([name, overrides], i) =>
        makePersona(
          { name, working_directory: inDir(`p${i}/work`), credentials_file: inDir(`p${i}/credentials.json`), ...overrides },
          dir,
        ))

    /** `personas[i]` plus the reference (JSON-quoted name with its key). */
    const indexedRef = (index: number, name: string) =>
      `personas[${index}] ${JSON.stringify(name)} (key=${personaKey(name)})`

    interface RejectionRow {
      ac: string
      label: string
      /** The offending personas by array position; the error names each and no other persona. */
      offenders: [number, string][]
      /** The offending settings or channel, shown in the title and named by the error. */
      settings: string[]
      /** Builds the personas (creating any files) and the further values the error must name. */
      build: () => { personas: PersonaInput[]; named?: string[] }
    }

    const rejectionRows: RejectionRow[] = [
      // Per-entry rows (section 2)
      {
        ac: '33',
        label: 'missing permission_prompts',
        offenders: [[0, 'Ops Bot']],
        settings: ['permission_prompts'],
        build: () => ({ personas: [makePersona({ name: 'Ops Bot', permission_prompts: undefined }, dir)] }),
      },
      {
        ac: '30',
        label: 'permission_prompts dm without dm.contact',
        offenders: [[0, 'Say "hi" Bot']],
        settings: ['permission_prompts', 'dm.contact'],
        build: () => ({
          personas: [makePersona({ name: 'Say "hi" Bot', dm: { enabled: true }, permission_prompts: 'dm' }, dir)],
        }),
      },
      {
        ac: '32',
        label: 'destination channel not in the persona channels',
        offenders: [[0, 'Ops Bot']],
        settings: ['permission_prompts', SHARED_CHANNEL_IDS.foreign],
        build: () => ({ personas: [makePersona({ name: 'Ops Bot', permission_prompts: SHARED_CHANNEL_IDS.foreign }, dir)] }),
      },
      {
        ac: '42',
        label: 'zero channels with dm.enabled false',
        offenders: [[0, 'ops_bot']],
        settings: ['dm.enabled'],
        build: () => ({ personas: [makePersona({ name: 'ops_bot', channels: [], dm: { enabled: false } }, dir)] }),
      },
      {
        ac: '42',
        label: 'zero channels with dm absent',
        offenders: [[0, 'Ops Bot']],
        settings: ['dm.enabled'],
        build: () => ({ personas: [makePersona({ name: 'Ops Bot', channels: undefined, dm: undefined }, dir)] }),
      },
      {
        ac: '43',
        label: 'dm destination with dm.enabled false',
        offenders: [[0, 'Ops Bot']],
        settings: ['permission_prompts', 'dm.enabled'],
        build: () => ({
          personas: [makePersona({ name: 'Ops Bot', dm: { enabled: false, contact: 'U0TEST001' }, permission_prompts: 'dm' }, dir)],
        }),
      },
      {
        ac: '30 + 43',
        label: 'dm destination with neither dm.enabled nor dm.contact',
        offenders: [[0, 'Ops Bot']],
        settings: ['permission_prompts', 'dm.contact', 'dm.enabled'],
        build: () => ({ personas: [makePersona({ name: 'Ops Bot', permission_prompts: 'dm' }, dir)] }),
      },
      // Cross-persona rows: name and key
      {
        ac: '53',
        label: 'the same name twice',
        offenders: [[0, 'Ops Bot'], [1, 'Ops Bot']],
        settings: ['name'],
        build: () => ({ personas: personasOf(['Ops Bot'], ['Ops Bot']), named: [`name ${JSON.stringify('Ops Bot')}`] }),
      },
      {
        ac: '53',
        label: "an in-form name equal to another persona's derived key",
        offenders: [[0, 'Ops Bot'], [1, OPS_KEY]],
        settings: ['key'],
        build: () => ({ personas: personasOf(['Ops Bot'], [OPS_KEY]), named: [`key ${OPS_KEY}`] }),
      },
      {
        ac: '53',
        label: "a later name equal to an earlier persona's long key (names and keys differ)",
        offenders: [[0, LONG_NAME], [1, LONG_KEY]],
        settings: ['name'],
        build: () => ({ personas: personasOf([LONG_NAME], [LONG_KEY]), named: [`name ${JSON.stringify(LONG_KEY)}`] }),
      },
      {
        ac: '53',
        label: "a later persona's long key equal to an earlier name (names and keys differ)",
        offenders: [[0, LONG_KEY], [1, LONG_NAME]],
        settings: ['key'],
        build: () => ({ personas: personasOf([LONG_KEY], [LONG_NAME]), named: [`key ${LONG_KEY}`] }),
      },
      {
        ac: '53',
        label: 'the same name on the second and third of three personas (the first distinct)',
        offenders: [[1, 'review_bot'], [2, 'review_bot']],
        settings: ['name'],
        build: () => ({
          personas: personasOf(['Ops Bot'], ['review_bot'], ['review_bot']),
          named: [`name ${JSON.stringify('review_bot')}`],
        }),
      },
      {
        ac: '53',
        label: 'the same key on the second and third of three personas (the first distinct)',
        offenders: [[1, 'Ops Bot'], [2, OPS_KEY]],
        settings: ['key'],
        build: () => ({ personas: personasOf(['deploy_bot'], ['Ops Bot'], [OPS_KEY]), named: [`key ${OPS_KEY}`] }),
      },
      // Cross-persona rows: credentials_file
      {
        ac: '53',
        label: 'the same literal path',
        offenders: [[0, 'Ops Bot'], [1, 'review_bot']],
        settings: ['credentials_file'],
        build: () => {
          const shared = inDir('shared/credentials.json')
          return {
            personas: personasOf(['Ops Bot', { credentials_file: shared }], ['review_bot', { credentials_file: shared }]),
            named: [JSON.stringify(shared)],
          }
        },
      },
      {
        ac: '53',
        label: 'a ~/ form against its expansion under the injected home',
        offenders: [[0, 'Ops Bot'], [1, 'review_bot']],
        settings: ['credentials_file'],
        build: () => {
          const expanded = join(home, 'creds', 'ops.json')
          return {
            personas: personasOf(
              ['Ops Bot', { credentials_file: '~/creds/ops.json' }],
              ['review_bot', { credentials_file: expanded }],
            ),
            named: [JSON.stringify(expanded)],
          }
        },
      },
      {
        ac: '53',
        label: "a symlink to the other persona's existing file",
        offenders: [[0, 'Ops Bot'], [1, 'review_bot']],
        settings: ['credentials_file'],
        build: () => {
          const target = makeCredentials('ops-credentials.json')
          const link = makeLink(target, 'review-credentials.json')
          return {
            personas: personasOf(['Ops Bot', { credentials_file: target }], ['review_bot', { credentials_file: link }]),
            named: [target, link, realpathSync(target)].map((path) => JSON.stringify(path)),
          }
        },
      },
      {
        ac: '53',
        label: 'the second and the third of three personas (the first distinct)',
        offenders: [[1, 'review_bot'], [2, 'deploy_bot']],
        settings: ['credentials_file'],
        build: () => {
          const shared = inDir('shared/credentials.json')
          return {
            personas: personasOf(
              ['Ops Bot'],
              ['review_bot', { credentials_file: shared }],
              ['deploy_bot', { credentials_file: shared }],
            ),
            named: [JSON.stringify(shared)],
          }
        },
      },
      // Cross-persona rows: working_directory
      {
        ac: '21',
        label: 'the same literal path',
        offenders: [[0, 'Ops Bot'], [1, 'review_bot']],
        settings: ['working_directory'],
        build: () => {
          const shared = inDir('shared-work')
          return {
            personas: personasOf(['Ops Bot', { working_directory: shared }], ['review_bot', { working_directory: shared }]),
            named: [JSON.stringify(shared)],
          }
        },
      },
      {
        ac: '21',
        label: 'a trailing-slash spelling of the same non-existent path',
        offenders: [[0, 'Ops Bot'], [1, 'review_bot']],
        settings: ['working_directory'],
        build: () => {
          const work = inDir('work')
          return {
            personas: personasOf(['Ops Bot', { working_directory: work }], ['review_bot', { working_directory: `${work}/` }]),
            named: [JSON.stringify(work)],
          }
        },
      },
      {
        ac: '21',
        label: "a symlink to the other persona's existing directory, reached through a symlinked parent",
        offenders: [[0, 'Ops Bot'], [1, 'review_bot']],
        settings: ['working_directory'],
        build: () => {
          // Three distinct spellings: the configured path of each persona and the shared real path.
          const target = makeDir('real/ops-work')
          const viaParent = join(makeLink(inDir('real'), 'real-link'), 'ops-work')
          const link = makeLink(target, 'review-work')
          return {
            personas: personasOf(['Ops Bot', { working_directory: viaParent }], ['review_bot', { working_directory: link }]),
            named: [viaParent, link, realpathSync(target)].map((path) => JSON.stringify(path)),
          }
        },
      },
      {
        ac: '21',
        label: 'the first and the third of three personas',
        offenders: [[0, 'Ops Bot'], [2, 'deploy_bot']],
        settings: ['working_directory'],
        build: () => {
          const shared = inDir('shared-work')
          return {
            personas: personasOf(
              ['Ops Bot', { working_directory: shared }],
              ['review_bot'],
              ['deploy_bot', { working_directory: shared }],
            ),
            named: [JSON.stringify(shared)],
          }
        },
      },
      {
        ac: '21',
        label: 'the second and the third of three personas (the first distinct)',
        offenders: [[1, 'review_bot'], [2, 'deploy_bot']],
        settings: ['working_directory'],
        build: () => {
          const shared = inDir('shared-work')
          return {
            personas: personasOf(
              ['Ops Bot'],
              ['review_bot', { working_directory: shared }],
              ['deploy_bot', { working_directory: shared }],
            ),
            named: [JSON.stringify(shared)],
          }
        },
      },
    ]

    test.each(
      rejectionRows.map((row) => ({
        ...row,
        who: row.offenders.map(([, name]) => JSON.stringify(name)).join(' and '),
        setting: row.settings.join(', '),
      })),
    )('AC $ac: $who, $setting: $label', ({ offenders, settings, build }) => {
      const { personas, named = [] } = build()
      const message = loadError(withPersonas(...personas))
      for (const [index, name] of offenders) expect(message).toContain(indexedRef(index, name))
      personas.forEach((_, i) => {
        if (!offenders.some(([index]) => index === i)) expect(message).not.toContain(`personas[${i}]`)
      })
      for (const value of [...settings, ...named]) expect(message).toContain(value)
      expect(message).not.toMatch(TOKEN_LIKE)
    })

    test.each([
      [
        'different existing working directories and credentials files',
        () =>
          personasOf(
            ['Ops Bot', { working_directory: makeDir('ops-work'), credentials_file: makeCredentials('ops.json') }],
            ['review_bot', { working_directory: makeDir('review-work'), credentials_file: makeCredentials('review.json') }],
          ),
      ],
      [
        "a symlink to a directory other than the other persona's",
        () =>
          personasOf(
            ['Ops Bot', { working_directory: makeDir('ops-work') }],
            ['review_bot', { working_directory: makeLink(makeDir('elsewhere'), 'review-work') }],
          ),
      ],
      ['two distinct non-existent paths per setting', () => personasOf(['Ops Bot'], ['review_bot'])],
      ['names normalising to the same stem with different keys', () => personasOf(['Ops Bot'], ['OPS BOT'])],
      [
        "one persona's working_directory equal to another's credentials_file",
        () =>
          personasOf(
            ['Ops Bot', { working_directory: inDir('shared') }],
            ['review_bot', { credentials_file: inDir('shared') }],
          ),
      ],
    ])('non-collision control loads: %s', (_label, build) => {
      const personas = build()
      const config = load(withPersonas(...personas))
      assertNoLeak(config, 'config')
      expect(config.personas.map((p) => p.name)).toEqual(personas.map((p) => p.name))
    })

    test.each([
      {
        label: 'of two per-entry violations, the first persona',
        build: () => [
          makePersona({ name: 'first_bot', permission_prompts: undefined }, dir),
          makePersona({ name: 'second_bot', channels: [] }, dir),
        ],
        reported: [[0, 'first_bot']] as [number, string][],
        named: 'permission_prompts',
        absent: ['second_bot'],
      },
      {
        label: 'a later per-entry violation before an earlier duplicate name',
        build: () => personasOf(['Ops Bot'], ['Ops Bot'], ['third_bot', { permission_prompts: undefined }]),
        reported: [[2, 'third_bot']] as [number, string][],
        named: 'permission_prompts',
        absent: ['"Ops Bot"', 'duplicated'],
      },
      {
        label: 'a later duplicate name before an earlier duplicate working_directory',
        build: () =>
          personasOf(
            ['Ops Bot', { working_directory: inDir('shared-work') }],
            ['review_bot', { working_directory: inDir('shared-work') }],
            ['Ops Bot'],
          ),
        reported: [[0, 'Ops Bot'], [2, 'Ops Bot']] as [number, string][],
        named: `name ${JSON.stringify('Ops Bot')}`,
        absent: ['working_directory', 'personas[1]'],
      },
      {
        label: 'a later duplicate working_directory before an earlier duplicate credentials_file',
        build: () =>
          personasOf(
            ['Ops Bot', { credentials_file: inDir('shared.json') }],
            ['review_bot', { credentials_file: inDir('shared.json') }],
            ['deploy_bot', { working_directory: inDir('p0/work') }],
          ),
        reported: [[0, 'Ops Bot'], [2, 'deploy_bot']] as [number, string][],
        named: 'working_directory',
        absent: ['credentials_file', 'personas[1]'],
      },
    ])('only the first violation is reported: $label', ({ build, reported, named, absent }) => {
      const message = loadError(withPersonas(...build()))
      for (const [index, name] of reported) expect(message).toContain(indexedRef(index, name))
      expect(message).toContain(named)
      for (const fragment of absent) expect(message).not.toContain(fragment)
    })

    test('resolvePersonaConfig rejects a symlinked working_directory duplicate as the loader does', () => {
      const target = makeDir('ops-work')
      const input = withPersonas(...personasOf(
        ['Ops Bot', { working_directory: target }],
        ['review_bot', { working_directory: makeLink(target, 'review-work') }],
      ))
      let pure = ''
      try {
        resolvePersonaConfig(input, dir, home)
      } catch (err) {
        assertNoLeak(err, 'rejection')
        pure = (err as Error).message
      }
      expect(pure).toContain(`${indexedRef(1, 'review_bot')}: working_directory`)
      expect(pure).toContain(indexedRef(0, 'Ops Bot'))
      expect(loadError(input)).toContain(pure)
    })
  })

  // follow-up: no persona's key may start with another persona's key.
  // The reason: tmux matches a session target by prefix
  // unless it is written with `=`, so a human's tmux command without `=` for
  // one persona could reach another persona's session. The rule runs after
  // the name/key uniqueness rule and before the shared-path rule, in record
  // mode too.
  describe('prefix-related keys (follow-up)', () => {
    const HINT =
      "No persona's key may start with another persona's key: rename one of the two so that neither key starts with the other."

    /** reason sentence for a shorter and a longer key, from the loader's own reason builder. */
    const reasonFor = (shorterKey: string, longerKey: string) =>
      prefixRelatedKeysReason(personaTmuxSessionName(shorterKey), personaTmuxSessionName(longerKey))

    /** `personas[i]` plus the reference (JSON-quoted name with its key). */
    const indexedRef = (index: number, name: string) =>
      `personas[${index}] ${JSON.stringify(name)} (key=${personaKey(name)})`

    /** Personas in array order, each with its own paths under the temp dir, so only the keys can collide. */
    const personasOf = (...names: string[]) =>
      names.map((name, i) =>
        makePersona({ name, working_directory: join(dir, `p${i}`, 'work'), credentials_file: join(dir, `p${i}`, 'credentials.json') }, dir))

    test('dev then dev_2 is rejected with the full message: both personas, both tmux sessions, the rule and a rename of the shorter', () => {
      expect(loadError(withPersonas(...personasOf('dev', 'dev_2')))).toBe(
        `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ` +
          'personas[1] "dev_2" (key=dev_2): key dev_2 starts with the key of personas[0] "dev" (key=dev). ' +
          'tmux matches a session target by prefix unless it is written with =, so a human\'s tmux command ' +
          'without = for one persona (for example tmux attach -t slack_bot_dev) could reach slack_bot_dev_2. ' +
          `${HINT} For example, rename personas[0] "dev" (key=dev) to "dev_main" (key=dev_main).`,
      )
    })

    interface PrefixRow {
      label: string
      names: string[]
      /** The reported persona (the later of the pair) and the earlier one it is reported against. */
      later: number
      earlier: number
      /** The relation as the error words it, after the later persona's prefix. */
      relation: string
      /** The persona with the shorter key and the one with the longer key. */
      shorter: number
      longer: number
      /** The suggested new name for the shorter one, or undefined when the error gives none. */
      rename: string | undefined
    }

    const rows: PrefixRow[] = [
      {
        label: 'dev_2 then dev (the later key is the shorter)',
        names: ['dev_2', 'dev'],
        later: 1,
        earlier: 0,
        relation: 'key dev is the start of the key of personas[0] "dev_2" (key=dev_2).',
        shorter: 1,
        longer: 0,
        rename: 'dev_main',
      },
      {
        label: 'team then team_admin',
        names: ['team', 'team_admin'],
        later: 1,
        earlier: 0,
        relation: 'key team_admin starts with the key of personas[0] "team" (key=team).',
        shorter: 0,
        longer: 1,
        rename: 'team_main',
      },
      {
        label: 'an in-form name and a name whose derived key starts with it ("Dev Bot")',
        names: ['dev', 'Dev Bot'],
        later: 1,
        earlier: 0,
        relation: `key ${personaKey('Dev Bot')} starts with the key of personas[0] "dev" (key=dev).`,
        shorter: 0,
        longer: 1,
        rename: 'dev_main',
      },
      {
        label: 'the second and third of three (the first unrelated)',
        names: ['alpha', 'team', 'team_admin'],
        later: 2,
        earlier: 1,
        relation: 'key team_admin starts with the key of personas[1] "team" (key=team).',
        shorter: 1,
        longer: 2,
        rename: 'team_main',
      },
      {
        label: 'the first and third of three',
        names: ['team', 'alpha', 'team_admin'],
        later: 2,
        earlier: 0,
        relation: 'key team_admin starts with the key of personas[0] "team" (key=team).',
        shorter: 0,
        longer: 2,
        rename: 'team_main',
      },
      {
        label: 'the first pair in array order, when a later key also starts with the shorter one',
        names: ['dev', 'dev_2', 'dev_3'],
        later: 1,
        earlier: 0,
        relation: 'key dev_2 starts with the key of personas[0] "dev" (key=dev).',
        shorter: 0,
        longer: 1,
        rename: 'dev_main',
      },
      {
        label: 'a suggestion numbered past a key that starts with <key>_main',
        names: ['dev', 'dev_2', 'dev_main_x'],
        later: 1,
        earlier: 0,
        relation: 'key dev_2 starts with the key of personas[0] "dev" (key=dev).',
        shorter: 0,
        longer: 1,
        rename: 'dev_main_2',
      },
      {
        label: 'no suggestion when another key is a proper prefix of the shorter one',
        names: ['dev', 'dev_2', 'd'],
        later: 1,
        earlier: 0,
        relation: 'key dev_2 starts with the key of personas[0] "dev" (key=dev).',
        shorter: 0,
        longer: 1,
        rename: undefined,
      },
    ]

    test.each(rows)('rejected: $label, naming both personas and no other', ({ names, later, earlier, relation, shorter, longer, rename }) => {
      const message = loadError(withPersonas(...personasOf(...names)))
      expect(message).toContain(`Persona config validation error: ${indexedRef(later, names[later]!)}: ${relation} `)
      expect(message).toContain(indexedRef(earlier, names[earlier]!))
      names.forEach((_, i) => {
        if (i !== later && i !== earlier) expect(message).not.toContain(`personas[${i}]`)
      })
      const shorterKey = personaKey(names[shorter]!)
      const longerKey = personaKey(names[longer]!)
      expect(message).toContain(`${relation} ${reasonFor(shorterKey, longerKey)} ${HINT}`)
      if (rename === undefined) {
        expect(message).toEndWith(HINT)
        expect(message).not.toContain('For example')
      } else {
        expect(message).toEndWith(
          `${HINT} For example, rename ${indexedRef(shorter, names[shorter]!)} to ${JSON.stringify(rename)} (key=${rename}).`,
        )
      }
    })

    // the reason is about a human's tmux command only. No rejection
    // keeps the old "once <shorter> is gone" clause, names agent-director,
    // CSCB or a version, or says anything but tmux matches by prefix.
    test.each(rows)('rejected: $label, with no old clause and no claim that CSCB or agent-director matches by prefix', ({ names }) => {
      const personas = personasOf(...names)
      Reflect.deleteProperty(personas[0]!, 'agent')
      const message = loadError(withPersonas(...personas))
      const text = message.slice(message.indexOf('Persona config validation error: '))
      for (const old of ['is gone', 'a command meant for it', 'can act on', 'by its start']) {
        expect(text).not.toContain(old)
      }
      expect(text).not.toMatch(/agent-director|CSCB|\bserver\b|\bbare\b/i)
      expect(text).not.toMatch(/\bAD\b/)
      expect(text).not.toMatch(/\d+\.\d+/)
      expect(text.split('by prefix')).toHaveLength(2)
      expect(text).toContain('tmux matches a session target by prefix unless it is written with =, ')
    })

    test.each([
      ['dev_a and dev_b', ['dev_a', 'dev_b']],
      ['alpha and beta', ['alpha', 'beta']],
      ['names normalising to the same stem with different hashed keys', ['Ops Bot', 'OPS BOT']],
      ['team_main and team_admin (the suggested rename of team)', ['team_main', 'team_admin', 'team_support']],
      ['dev_main and dev_2 (the suggested rename of dev)', ['dev_main', 'dev_2']],
      ['keys sharing a start that neither is (dev_2 and dev_3)', ['dev_2', 'dev_3']],
    ])('accepted: %s', (_label, names) => {
      const config = load(withPersonas(...personasOf(...names)))
      expect(config.personas.map((p) => p.name)).toEqual(names)
    })

    test.each([
      ['the same name twice', ['dev', 'dev'], `${indexedRef(1, 'dev')}: name "dev" is duplicated: ${indexedRef(0, 'dev')} has the same name.`],
      [
        "an in-form name equal to another persona's derived key",
        ['Ops Bot', personaKey('Ops Bot')],
        `${indexedRef(1, personaKey('Ops Bot'))}: key ${personaKey('Ops Bot')} is duplicated: ${indexedRef(0, 'Ops Bot')} has the same key.`,
      ],
    ])('equal keys keep the uniqueness message, not the prefix one: %s', (_label, names, reported) => {
      const message = loadError(withPersonas(...personasOf(...names)))
      expect(message).toContain(reported)
      expect(message).not.toContain('starts with')
      expect(message).not.toContain('is the start of')
    })

    test.each([
      {
        label: 'a later per-entry violation before an earlier prefix pair',
        build: () => [...personasOf('dev', 'dev_2'), makePersona({ name: 'third_bot', permission_prompts: undefined }, dir)],
        reported: `${indexedRef(2, 'third_bot')}: permission_prompts`,
      },
      {
        label: 'a later duplicate name before an earlier prefix pair (the uniqueness rule runs over every pair first)',
        build: () => personasOf('dev', 'dev_2', 'dev_2'),
        reported: `${indexedRef(2, 'dev_2')}: name "dev_2" is duplicated`,
      },
      {
        label: 'a later prefix pair before an earlier shared working_directory',
        build: () => [
          makePersona({ name: 'alpha', working_directory: join(dir, 'shared') }, dir),
          makePersona({ name: 'beta', working_directory: join(dir, 'shared') }, dir),
          ...personasOf('dev', 'dev_2'),
        ],
        reported: `${indexedRef(3, 'dev_2')}: key dev_2 starts with the key of ${indexedRef(2, 'dev')}.`,
      },
    ])('check order: $label', ({ build, reported }) => {
      const message = loadError(withPersonas(...build()))
      expect(message).toContain(reported)
      expect(message.split('Persona config validation error: ')).toHaveLength(2)
    })

    test('record mode rejects the pair too, with the default-mode error, through parsePersonaConfigBytes and resolvePersonaConfig', () => {
      const input = withPersonas(...personasOf('team', 'team_admin'))
      const recordPath = join(dir, 'config.json.last-applied')
      const bytes = Buffer.from(JSON.stringify(input))
      const messageOf = (run: () => unknown) => {
        try {
          run()
        } catch (err) {
          assertNoLeak(err, 'rejection')
          return (err as Error).message
        }
        throw new Error('expected the configuration to be rejected')
      }
      const record = messageOf(() => parsePersonaConfigBytes(bytes, recordPath, dir, { home, record: true }))
      const standard = messageOf(() => parsePersonaConfigBytes(bytes, recordPath, dir, { home }))
      expect(record).toBe(standard)
      expect(record).toContain(`invalid persona config in "${recordPath}": `)
      expect(record).toContain(`${indexedRef(1, 'team_admin')}: key team_admin starts with the key of ${indexedRef(0, 'team')}.`)
      const pure = messageOf(() => resolvePersonaConfig(input, dir, home, { record: true }))
      expect(record).toEndWith(pure)
    })

    test('a token-shaped name in a pair is named as written, and nothing else token-like reaches the error', () => {
      const name = fakeToken(BOT_TOKEN_PREFIX, 'name')
      const key = personaKey(name)
      // The in-form name that is the start of the token-shaped name's key.
      const shorter = key.slice(0, key.indexOf('_'))
      const message = loadError(withPersonas(...personasOf(shorter, name)), name)
      expect(message).toContain(`${indexedRef(1, name)}: key ${key} starts with the key of ${indexedRef(0, shorter)}.`)
      expect(message).toContain(` ${reasonFor(shorter, key)} ${HINT}`)
      expect(message).toEndWith(`For example, rename ${indexedRef(0, shorter)} to "${shorter}_main" (key=${shorter}_main).`)
    })
  })

  // ("No format rule"), section 0 operator decision A: any
  // non-empty persona name loads, including one shaped like a Slack token, and
  // is printed exactly as written in the persona reference of every error.
  // Only CSCB's own credential values (`bot_token` / `app_token` in an entry)
  // stay unechoed.
  //
  // A token-shaped name is built with `fakeToken`, so it carries the leak
  // sentinel on purpose. The artifacts here are meant to contain the name, so
  // they are not passed to `assertNoLeak` whole: that would rightly flag the
  // sentinel. `withoutName` first masks the name and its key (the key keeps
  // the name's characters, lower-cased), and `assertNoLeak` checks the rest,
  // which proves nothing else token-like, such as a credential value, got in.
  describe('token-shaped persona name (no format rule config leg)', () => {
    const tokenName = (prefix: string) => fakeToken(prefix, 'name')

    /** `captured` with `name` (as written) and its key masked, so `assertNoLeak` checks what is left. */
    const masked = (captured: unknown, name: string) => withoutName(captured, name, personaKey(name))

    /** The reference of entry `i`: `personas[i]`, the JSON-quoted name and its key. */
    const indexedRef = (index: number, name: string) => `personas[${index}] ${JSON.stringify(name)} (key=${personaKey(name)})`

    // Token-shaped rows first, then names near the token shape (a word such
    // as xoxo, a prefix glued to a word or followed by a letter, an upper-case
    // prefix), which loaded before decision A too and must keep loading: an
    // upgrade must never refuse to start over a name it accepted before.
    const XOX = BOT_TOKEN_PREFIX.slice(0, 3)
    const NAMES: [string, string][] = [
      ['an xoxb- token', tokenName(BOT_TOKEN_PREFIX)],
      ['an xapp- token', tokenName(APP_TOKEN_PREFIX)],
      ['an xoxp- token', tokenName('xoxp-')],
      ['an xoxp- token inside a longer name', `Ops ${tokenName('xoxp-')} bot`],
      ['a word such as "Xoxo bot"', 'Xoxo bot'],
      ['the word xoxo, a dash and a word', `${XOX}o-bot`],
      ['inboxapp-bot', 'inboxapp-bot'],
      ['sandboxapp-1 (a digit after the dash, glued to a word)', 'sandboxapp-1'],
      ['a token shape glued after a letter', `bot${BOT_TOKEN_PREFIX}1`],
      ['a prefix with no dash', BOT_TOKEN_PREFIX.slice(0, -1)],
      ['the bare prefix text', `must start with ${BOT_TOKEN_PREFIX}`],
      ['a prefix followed by a space', `${APP_TOKEN_PREFIX} x`],
      ['a prefix followed by a letter', `${BOT_TOKEN_PREFIX}abc`],
      ['an upper-case prefix and a digit', `${BOT_TOKEN_PREFIX.toUpperCase()}1abc`],
    ]

    const keyedNames = (config: { personas: readonly { name: string; key: string }[] }) =>
      config.personas.map((p) => [p.name, p.key])

    test.each(NAMES)('a name that is %s loads from config.json, as written and keyed as usual', (_label, name) => {
      const config = load(withPersonas(makePersona({ name: 'Ops Bot' }, dir), makePersona({ name }, dir)))
      expect(keyedNames(config)).toEqual([['Ops Bot', personaKey('Ops Bot')], [name, personaKey(name)]])
      assertNoLeak(masked(config, name), 'config without the name')
    })

    test.each(NAMES)('a name that is %s loads from the record (record mode) and through resolvePersonaConfig', (_label, name) => {
      const input = withPersonas(makePersona({ name }, dir))
      const expected = [[name, personaKey(name)]]
      const recordPath = join(dir, 'config.json.last-applied')
      const fromRecord = parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), recordPath, dir, { home, record: true })
      expect(keyedNames(fromRecord)).toEqual(expected)
      const resolved = resolvePersonaConfig(input, dir, home, { record: true })
      expect(keyedNames(resolved)).toEqual(expected)
      assertNoLeak(masked([fromRecord, resolved], name), 'record load without the name')
    })

    // Errors of the entry, from every stage, name personas[i] with the
    // persona reference rendered from the token-shaped name and its key. The
    // entry's own bot_token / app_token values are credentials: their key is
    // named, their value never is (loadError's masked assertNoLeak).
    test.each([
      ['an unknown key in the entry', { nickname: 'ops' }, 'unknown field(s) in the persona entry: "nickname".'],
      ['a bot_token value in the entry', { bot_token: fakeToken(BOT_TOKEN_PREFIX, 'entry') }, 'unknown field(s) in the persona entry: "bot_token".'],
      ['an app_token value in the entry', { app_token: fakeToken(APP_TOKEN_PREFIX, 'entry') }, 'unknown field(s) in the persona entry: "app_token".'],
      ['a token-named unknown key in the entry', { [fakeToken(BOT_TOKEN_PREFIX, 'key')]: 1 }, 'unknown field(s) in the persona entry: 1 field whose name is not shown'],
      ['a non-object dm', { dm: true }, 'dm must be a JSON object'],
      ['a bot_token value in dm', { dm: { enabled: false, bot_token: fakeToken(BOT_TOKEN_PREFIX, 'dm') } }, 'unknown field(s) in dm: "bot_token".'],
      ['a non-object channel entry', { channels: [null] }, 'channels[0] must be a JSON object'],
      ['a bad channel ID', { channels: [{ id: MALFORMED_CHANNEL_ID, delivery: 'all' }] }, 'channels[0].id must be a Slack channel ID'],
      ['a missing permission_prompts', { permission_prompts: undefined }, 'permission_prompts'],
    ])('with %s, the error names personas[i] with the token-shaped name and key as written', (_label, overrides, reported) => {
      const name = tokenName(BOT_TOKEN_PREFIX)
      const message = loadError(
        withPersonas(makePersona({ name: 'Ops Bot' }, dir), makePersona({ name, ...overrides } as Partial<PersonaInput>, dir)),
        name,
      )
      expect(message).toContain(`Persona config validation error: ${indexedRef(1, name)}: ${reported}`)
      expect(message).not.toContain('personas[0]')
    })

    test('the same token-shaped name twice gives the duplicate-name error, naming it as written', () => {
      const name = tokenName(APP_TOKEN_PREFIX)
      const message = loadError(withPersonas(
        makePersona({ name, working_directory: join(dir, 'p0') }, dir),
        makePersona({ name, working_directory: join(dir, 'p1') }, dir),
      ), name)
      expect(message).toContain(
        `${indexedRef(1, name)}: name ${JSON.stringify(name)} is duplicated: ${indexedRef(0, name)} has the same name.`,
      )
    })

    test('a start from the record accepts a token-shaped name and reports its entry errors as default mode does', () => {
      const name = tokenName('xoxp-')
      const input = withPersonas(makePersona({ name: 'Ops Bot' }, dir), makePersona({ name, permission_prompts: undefined }, dir))
      const recordPath = join(dir, 'config.json.last-applied')
      const messages = [true, false].map((record) => {
        try {
          parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), recordPath, dir, { home, record })
        } catch (err) {
          assertNoLeak(masked(err, name), 'rejection without the name')
          return (err as Error).message
        }
        throw new Error('expected parsePersonaConfigBytes to reject the configuration')
      })
      expect(messages[0]).toContain(`invalid persona config in "${recordPath}": Persona config validation error: ${indexedRef(1, name)}: permission_prompts`)
      expect(messages[1]).toBe(messages[0])
    })
  })

  describe('server-wide settings', () => {
    test.each(['strict', 'open'] as const)('Messages waiting grace defaults, validates and records in %s mode', channel_mode => {
      const input = makePersonaConfigInput({ channel_mode }, dir)
      const start = load(input)
      expect(start.messages_waiting_grace_period).toBe(120)
      for (const value of [0, 0.5, 120, 10000000]) {
        const next = load({ ...input, messages_waiting_grace_period: value })
        expect(next.messages_waiting_grace_period).toBe(value)
        expect(configInEffect(start, next).messages_waiting_grace_period).toBe(120)
        const parsed = parsePersonaConfigBytes(Buffer.from(JSON.stringify({ ...input, messages_waiting_grace_period: value })), 'record', dir, { home, record: true })
        expect(parsed.messages_waiting_grace_period).toBe(value)
      }
      for (const value of [null, -1, '120', true, {}, []]) {
        expect(loadError({ ...input, messages_waiting_grace_period: value })).toBe(
          `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: messages_waiting_grace_period must be a finite non-negative number.`)
      }
      const nonfinite = JSON.stringify({ ...input, messages_waiting_grace_period: 120 }).replace('"messages_waiting_grace_period":120', '"messages_waiting_grace_period":1e999')
      let refusal = ''
      try { parsePersonaConfigBytes(nonfinite, 'record', dir, { home, record: true }) } catch (error) { refusal = (error as Error).message }
      expect(refusal).toContain('messages_waiting_grace_period must be a finite non-negative number.')
      const own = { ...input, personas: input.personas.map(p => ({ ...p, messages_waiting_grace_period: 0 })) }
      expect(loadError(own)).toContain('messages_waiting_grace_period')
      expect(loadError(own)).toContain('unknown')
    })
    test.each([undefined, 'C0ADMIN01', 'G0ADMIN01'])('optional box-admin channel accepts %s and reload records it for the next server start', channel => {
      const start = load(makePersonaConfigInput({}, dir))
      const next = load({ ...makePersonaConfigInput({}, dir), box_admin_channel: channel })
      expect(next.box_admin_channel).toBe(channel)
      expect(configInEffect(start, next).box_admin_channel).toBeUndefined()
      const plan = buildChangePlan(start, { kind: 'valid', config: next }, { realPath: path => path, dryRun: true })
      if (!plan.valid) throw new Error('expected a valid plan')
      expect(plan.settings).toEqual(channel === undefined ? [] : [{ name: 'box_admin_channel' }])
      assertNoLeak(next)
    })

    test.each(['', 'dm', 'U0ADMIN01', 'c0admin01', null, 0, false, [], {}, sentinelInMessage('invalid-channel')].map(value => ({ value })))('box-admin channel rejects $value without echoing it', ({ value }) => {
      const error = loadError({ ...makePersonaConfigInput({}, dir), box_admin_channel: value })
      expect(error).toContain('box_admin_channel must be a Slack channel ID')
      expect(error).not.toContain('unknown top-level')
      assertNoLeak(error)
    })

    test('loaded defaults are queued beehive and delivered spinthinking', () => {
      const config = load(makePersonaConfigInput({}, dir))
      expect(config).toMatchObject({ queued_ack_reaction: 'beehive', ack_reaction: 'spinthinking' })
      // The reply settings are the chunking only; the reactions are each persona's.
      expect(Object.keys(replySettingsOf(config)).sort()).toEqual(['reply_chunk_limit', 'reply_chunk_mode'])
    })

    test.each([
      [{ queued_ack_reaction: 'hourglass' }, { queued_ack_reaction: 'hourglass', ack_reaction: 'spinthinking' }],
      [{ ack_reaction: 'bee' }, { queued_ack_reaction: 'beehive', ack_reaction: 'bee' }],
      [{ queued_ack_reaction: 'eyes', ack_reaction: 'custom_working' }, { queued_ack_reaction: 'eyes', ack_reaction: 'custom_working' }],
      [{ queued_ack_reaction: 'same', ack_reaction: 'same' }, { queued_ack_reaction: 'same', ack_reaction: 'same' }],
    ])('acknowledgement stages can be configured independently: %j', (settings, expected) => {
      const config = load({ ...makePersonaConfigInput({}, dir), ...settings })
      expect(config).toMatchObject(expected)
      expect(Object.keys(replySettingsOf(config)).sort()).toEqual(['reply_chunk_limit', 'reply_chunk_mode'])
    })

    // The top-level rule, unlike a persona entry's, rejects false (Off).
    test.each((['queued_ack_reaction', 'ack_reaction'] as const).flatMap(key => ['', '   ', null, 0, false, [], {}].map(value => ({ key, value }))))(
      '$key rejects a bad value $value with the top-level string-setting message', ({ key, value }) => {
        expect(loadError({ ...makePersonaConfigInput({}, dir), [key]: value })).toBe(
          `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ` +
            `${key} must be a non-empty string when set.`,
        )
      },
    )

    test('both reaction keys are registered server settings; reload records them and keeps startup values in effect', () => {
      expect(PERSONA_TOP_LEVEL_KEYS).toContain('queued_ack_reaction')
      expect(PERSONA_TOP_LEVEL_KEYS).toContain('ack_reaction')
      const start = load({ ...makePersonaConfigInput({}, dir), queued_ack_reaction: 'start_queue', ack_reaction: 'start_delivery' })
      const next = load({ ...makePersonaConfigInput({}, dir), queued_ack_reaction: 'next_queue', ack_reaction: 'next_delivery' })
      const plan = buildChangePlan(start, { kind: 'valid', config: next }, { realPath: path => path, dryRun: true })
      expect(plan.valid).toBe(true)
      if (!plan.valid) throw new Error('expected a valid plan')
      expect(plan.settings.map(setting => setting.name).sort()).toEqual(['ack_reaction', 'queued_ack_reaction'])
      expect(plan.noEffectiveChange).toBe(false)
      expect(configInEffect(start, next)).toMatchObject({ queued_ack_reaction: 'start_queue', ack_reaction: 'start_delivery' })
      // The reactions are not reply settings.
      for (const config of [configInEffect(start, next), next]) {
        expect(Object.keys(replySettingsOf(config)).sort()).toEqual(['reply_chunk_limit', 'reply_chunk_mode'])
      }
    })

    // Defaults when absent are pinned by 'the default input resolves to the
    // makePersonaConfig shape' above.
    test('every server-wide key accepts a valid non-default value, ~ paths expanded under the injected home', () => {
      const values = {
        bind: '0.0.0.0',
        port: 8080,
        session_restart_delay: 5,
        health_check_interval: 30,
        box_admin_channel: 'C0ADMIN01',
        messages_waiting_grace_period: 30,
        exit_timeout: 10,
        stop_timeout: 5,
        mcp_config_path: '~/mcp.json',
        append_system_prompt_file: '~/prompt.md',
        cozempic_prescription: 'aggressive',
        system_prompt_mode: 'none',
        fresh_system_prompt: false,
        message_archive_db: '~/archive.db',
        claude_config_dir: '~/cfg',
        resume_enabled: false,
        agent_director_poll_interval_ms: 250,
        agent_director_call_timeout_ms: MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS + 1,
        stop_hook_bootstrap: false,
        cron_table_path: '~/cron/crontab',
        cron_log_path: '~/cron/cron.log',
        cron_log_max_bytes: 1024,
        queued_ack_reaction: 'hourglass',
        ack_reaction: 'eyes',
        reply_chunk_limit: 12000,
        reply_chunk_mode: 'length',
        // makePersonaConfigInput gives a switch set to true its fungible-mode persona.
        channel_mode: 'open',
      } satisfies Omit<Required<PersonaConfigInput>, 'personas'>
      const underHome = (path: string) => join(home, path.slice(2))
      expect(load(makePersonaConfigInput(values))).toMatchObject({
        ...values,
        mcp_config_path: underHome(values.mcp_config_path),
        append_system_prompt_file: underHome(values.append_system_prompt_file),
        message_archive_db: underHome(values.message_archive_db),
        claude_config_dir: underHome(values.claude_config_dir),
        cron_table_path: underHome(values.cron_table_path),
        cron_log_path: underHome(values.cron_log_path),
      })
    })

    // Boundary and remaining allowed values, loaded as written.
    test.each([
      ['session_restart_delay', 0],
      ['health_check_interval', 0],
      ['exit_timeout', 0],
      ['stop_timeout', 0],
      ['agent_director_poll_interval_ms', 200],
      ['agent_director_poll_interval_ms', 3_600_000],
      ['agent_director_call_timeout_ms', MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS],
      ['agent_director_call_timeout_ms', MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS],
      ['cozempic_prescription', 'gentle'],
      ['cozempic_prescription', 'standard'],
      ['system_prompt_mode', 'append'],
      ['append_system_prompt_file', '/nonexistent/prompts/extra.md'],
      ['claude_config_dir', '/nonexistent/claude-config'],
    ])('%s = %p loads unchanged', (key, value) => {
      expect(load({ ...makePersonaConfigInput({}, dir), [key]: value })[key as keyof PersonaConfigInput]).toBe(value)
    })

    test.each([
      ['append_system_prompt_file', { value: LEAK_SENTINEL }],
      ['system_prompt_mode', PLACEHOLDER],
    ] as const)('top-level %s retains its validation rule', (key, value) => {
      expect(loadError({ ...makePersonaConfigInput({}, dir), [key]: value })).toBe(
        `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ${promptRules[key]}`,
      )
    })

    test.each([
      ['cozempic_prescription', PLACEHOLDER, 'cozempic_prescription'],
      ['stop_hook_bootstrap', PLACEHOLDER, 'stop_hook_bootstrap'],
      ['mcp_config_path', 42, 'mcp_config_path'],
      ['claude_config_dir', '   ', 'claude_config_dir'],
      ['session_restart_delay', -1, 'session_restart_delay'],
      ['agent_director_poll_interval_ms', 50, 'agent_director_poll_interval_ms'],
      ['cron_log_max_bytes', 0, 'cron_log_max_bytes'],
      ['claude_director_poll_interval_ms', 1000, 'agent_director_poll_interval_ms'],
      ['reply_chunk_limit', 0, 'reply_chunk_limit'],
      ['reply_chunk_limit', -5, 'reply_chunk_limit'],
      ['reply_chunk_limit', 2.5, 'reply_chunk_limit'],
      ['reply_chunk_mode', PLACEHOLDER, 'reply_chunk_mode'],
      ['cozempic_prescription', '', 'cozempic_prescription'],
      ['cozempic_prescription', 'STANDARD', 'cozempic_prescription'],
      ['system_prompt_mode', '', 'system_prompt_mode'],
      ['system_prompt_mode', 'APPEND', 'system_prompt_mode'],
      ['claude_config_dir', '', 'claude_config_dir'],
      ['health_check_interval', -1, 'health_check_interval'],
      ['exit_timeout', -1, 'exit_timeout'],
      ['stop_timeout', -1, 'stop_timeout'],
      ['agent_director_poll_interval_ms', 199, 'agent_director_poll_interval_ms'],
      ['agent_director_poll_interval_ms', 3_600_001, 'agent_director_poll_interval_ms'],
      ['agent_director_poll_interval_ms', 1.5, 'agent_director_poll_interval_ms'],
      ['agent_director_poll_interval_ms', '1000', 'agent_director_poll_interval_ms'],
    ])('%s = %p is rejected, naming %s', (key, value, named) => {
      expect(loadError({ ...makePersonaConfigInput({}, dir), [key]: value })).toContain(named)
    })

    // fresh_system_prompt is a server-wide boolean; only an absent key takes the default.
    describe('fresh_system_prompt', () => {
      const withFresh = (value: unknown) => ({ ...makePersonaConfigInput({}, dir), fresh_system_prompt: value })

      test.each([
        ['absent', undefined, true],
        ['true', true, true],
        ['false', false, false],
      ] as const)('%s loads and resolves to %p', (_label, value, resolved) => {
        const input = value === undefined ? makePersonaConfigInput({}, dir) : withFresh(value)
        expect(load(input).fresh_system_prompt).toBe(resolved)
      })

      test('absent and true resolve to the same configuration', () => {
        expect(load(makePersonaConfigInput({}, dir))).toStrictEqual(load(withFresh(true)))
      })

      // LEAK_SENTINEL and fake-token rows: loadError's assertNoLeak proves the value is never echoed.
      const REJECTED: [string, unknown][] = [
        ['a string', 'true'],
        ['a number', 1],
        ['null', null],
        ['an object', { enabled: true }],
        ['an array', [true]],
        ['the leak sentinel as a string', LEAK_SENTINEL],
        ['a fake token as a string', fakeToken(BOT_TOKEN_PREFIX, 'fresh')],
        ['an object holding the leak sentinel', { value: LEAK_SENTINEL }],
        ['an array holding the leak sentinel', [LEAK_SENTINEL]],
      ]

      // The same full message for every value: it names the setting, no persona, and never echoes the value.
      test.each(REJECTED)('%s is rejected with the full message, naming the setting and no persona', (_label, value) => {
        expect(loadError(withFresh(value))).toBe(
          `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ` +
            'fresh_system_prompt must be a boolean.',
        )
      })
    })

    // the error names the setting and both bounds of its range,
    // and never the rejected value (loadError fails if PLACEHOLDER reaches it).
    test.each([
      ['below the minimum', MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS - 1],
      ['above the maximum', MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS + 1],
      ['zero', 0],
      ['negative', -MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS],
      ['a non-integer number', MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS + 0.5],
      ['a numeric string', String(MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS)],
      ['a non-numeric string', PLACEHOLDER],
    ])('agent_director_call_timeout_ms %s (%p) is rejected with the full message, naming the setting and its range', (_label, value) => {
      expect(loadError({ ...makePersonaConfigInput({}, dir), agent_director_call_timeout_ms: value })).toBe(
        `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ` +
          'agent_director_call_timeout_ms must be a positive integer in ' +
          `[${MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS}, ${MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS}].`,
      )
    })

    test('agentDirectorCallTimeoutMsOf returns a configuration\'s value, and the default with no configuration', () => {
      const config = makePersonaConfig({ agent_director_call_timeout_ms: MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS })
      expect(agentDirectorCallTimeoutMsOf(config)).toBe(MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS)
      expect(agentDirectorCallTimeoutMsOf(null)).toBe(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS)
      expect(agentDirectorCallTimeoutMsOf(undefined)).toBe(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS)
    })
  })

  // the test-only timer override block. Undocumented, off by default, so it is not one of PERSONA_TOP_LEVEL_KEYS
  // (the documented-key tests see no change), but the loader accepts it and validates it with the rules below.
  describe('the test-only timer override block test_timer_overrides', () => {
    const withBlock = (block: unknown) => ({ ...makePersonaConfigInput({}, dir), [TEST_TIMER_OVERRIDES_KEY]: block })
    const MS_KEYS = TEST_TIMER_OVERRIDE_KEYS.filter((key) => key.endsWith('_ms'))
    const S_KEYS = TEST_TIMER_OVERRIDE_KEYS.filter((key) => key.endsWith('_s'))

    test('the key is named, the seven keys include the delivery-stuck timer and end with the compaction interval, and it is not a documented top-level key', () => {
      expect(TEST_TIMER_OVERRIDES_KEY).toBe('test_timer_overrides')
      expect([...TEST_TIMER_OVERRIDE_KEYS]).toEqual([
        'latch_recheck_interval_ms',
        'ad_version_recheck_interval_ms',
        'dialog_ready_timeout_ms',
        'delivery_stuck_after_ms',
        'unavailable_retry_base_s',
        'unavailable_retry_ceiling_s',
        'queue_compact_interval_ms',
      ])
      expect(PERSONA_TOP_LEVEL_KEYS as readonly string[]).not.toContain(TEST_TIMER_OVERRIDES_KEY)
    })

    test('absent: the loaded configuration has no such property', () => {
      expect(Object.hasOwn(load(makePersonaConfigInput({}, dir)), TEST_TIMER_OVERRIDES_KEY)).toBe(false)
    })

    test('an empty object loads and is kept as an empty block', () => {
      expect(load(withBlock({})).test_timer_overrides).toEqual({})
    })

    test('every key except the two retry values loads alone and is kept as given', () => {
      for (const key of TEST_TIMER_OVERRIDE_KEYS.filter((k) => !k.startsWith('unavailable_retry_'))) {
        expect(load(withBlock({ [key]: 7 })).test_timer_overrides).toEqual({ [key]: 7 })
      }
    })

    test('all seven keys together load as given', () => {
      const block = {
        latch_recheck_interval_ms: 45_000,
        ad_version_recheck_interval_ms: 20_000,
        dialog_ready_timeout_ms: 120_000,
        delivery_stuck_after_ms: 7_000,
        unavailable_retry_base_s: 5,
        unavailable_retry_ceiling_s: 60,
        queue_compact_interval_ms: 500,
      }
      expect(load(withBlock(block)).test_timer_overrides).toEqual(block)
    })

    test('the bounds are inclusive: 1 and the hour load; one below and one above are refused', () => {
      // The retry keys are only valid as a pair, so each is exercised with its partner at a valid value inside the range.
      const partnerOf = (key: string) => (key === 'unavailable_retry_base_s' ? { unavailable_retry_ceiling_s: MAX_TEST_TIMER_OVERRIDE_S } : key === 'unavailable_retry_ceiling_s' ? { unavailable_retry_base_s: 1 } : {})
      for (const key of MS_KEYS) {
        expect(load(withBlock({ [key]: 1 })).test_timer_overrides).toEqual({ [key]: 1 })
        expect(load(withBlock({ [key]: MAX_TEST_TIMER_OVERRIDE_MS })).test_timer_overrides).toEqual({ [key]: MAX_TEST_TIMER_OVERRIDE_MS })
        expect(loadError(withBlock({ [key]: 0 }))).toContain(`${TEST_TIMER_OVERRIDES_KEY}.${key} must be a positive integer in [1, ${MAX_TEST_TIMER_OVERRIDE_MS}]`)
        expect(loadError(withBlock({ [key]: MAX_TEST_TIMER_OVERRIDE_MS + 1 }))).toContain(`${TEST_TIMER_OVERRIDES_KEY}.${key} must be a positive integer in [1, ${MAX_TEST_TIMER_OVERRIDE_MS}]`)
      }
      for (const key of S_KEYS) {
        const partner = partnerOf(key)
        expect(load(withBlock({ ...partner, [key]: 1 })).test_timer_overrides).toEqual({ ...partner, [key]: 1 })
        expect(load(withBlock({ ...partner, [key]: MAX_TEST_TIMER_OVERRIDE_S })).test_timer_overrides).toEqual({ ...partner, [key]: MAX_TEST_TIMER_OVERRIDE_S })
        expect(loadError(withBlock({ ...partner, [key]: 0 }))).toContain(`${TEST_TIMER_OVERRIDES_KEY}.${key} must be a positive integer in [1, ${MAX_TEST_TIMER_OVERRIDE_S}]`)
        expect(loadError(withBlock({ ...partner, [key]: MAX_TEST_TIMER_OVERRIDE_S + 1 }))).toContain(`${TEST_TIMER_OVERRIDES_KEY}.${key} must be a positive integer in [1, ${MAX_TEST_TIMER_OVERRIDE_S}]`)
      }
    })

    test.each([
      ['a string', 'x'],
      ['null', null],
      ['an array', [1]],
      ['a number', 5],
      ['a boolean', true],
    ])('a block that is %s is refused as not an object, naming the key', (_label, block) => {
      expect(loadError(withBlock(block))).toContain(`${TEST_TIMER_OVERRIDES_KEY} must be an object when set`)
    })

    test.each([
      ['a numeric string', '5'],
      ['null', null],
      ['a non-integer number', 5.5],
      ['negative', -5],
      ['a boolean', true],
      ['an object', { a: 1 }],
      ['the placeholder string', PLACEHOLDER],
    ])('a key whose value is %s is refused, naming the key and never the value', (_label, value) => {
      for (const key of TEST_TIMER_OVERRIDE_KEYS) {
        expect(loadError(withBlock({ [key]: value }))).toContain(`${TEST_TIMER_OVERRIDES_KEY}.${key} must be a positive integer`)
      }
    })

    test('an unknown key is refused, naming it and the known keys', () => {
      const message = loadError(withBlock({ latch_recheck_interval_ms: 45_000, dialog_ready_timeout: 1 }))
      expect(message).toContain(`unknown field(s) in ${TEST_TIMER_OVERRIDES_KEY}`)
      expect(message).toContain('dialog_ready_timeout')
      expect(message).toContain('latch_recheck_interval_ms')
    })

    test('a ceiling below the base is refused; equal and above load', () => {
      expect(loadError(withBlock({ unavailable_retry_base_s: 60, unavailable_retry_ceiling_s: 5 }))).toContain(
        `${TEST_TIMER_OVERRIDES_KEY}.unavailable_retry_ceiling_s must not be below ${TEST_TIMER_OVERRIDES_KEY}.unavailable_retry_base_s`,
      )
      expect(load(withBlock({ unavailable_retry_base_s: 30, unavailable_retry_ceiling_s: 30 })).test_timer_overrides).toEqual({ unavailable_retry_base_s: 30, unavailable_retry_ceiling_s: 30 })
      expect(load(withBlock({ unavailable_retry_base_s: 5, unavailable_retry_ceiling_s: 60 })).test_timer_overrides).toEqual({ unavailable_retry_base_s: 5, unavailable_retry_ceiling_s: 60 })
    })

    test.each([
      ['a base alone', { unavailable_retry_base_s: 5 }],
      ['a ceiling alone', { unavailable_retry_ceiling_s: 60 }],
    ])('%s is refused: the two retry values are given together', (_label, block) => {
      expect(loadError(withBlock(block))).toContain(
        `${TEST_TIMER_OVERRIDES_KEY}.unavailable_retry_base_s and ${TEST_TIMER_OVERRIDES_KEY}.unavailable_retry_ceiling_s must be set together`,
      )
    })

    test('the retry pair alongside the other keys loads; an invalid block refuses the whole load', () => {
      expect(load(withBlock({ latch_recheck_interval_ms: 45_000, unavailable_retry_base_s: 5, unavailable_retry_ceiling_s: 60 })).test_timer_overrides).toEqual({
        latch_recheck_interval_ms: 45_000,
        unavailable_retry_base_s: 5,
        unavailable_retry_ceiling_s: 60,
      })
      expect(loadError(withBlock({ latch_recheck_interval_ms: 45_000, unavailable_retry_base_s: 0, unavailable_retry_ceiling_s: 60 }))).toContain('unavailable_retry_base_s')
    })

    // queue_compact_interval_ms by name, so these cases fail if the key leaves the block.
    test('queue_compact_interval_ms loads alone at 1 and at the maximum, kept as given', () => {
      expect(load(withBlock({ queue_compact_interval_ms: 1 })).test_timer_overrides).toEqual({ queue_compact_interval_ms: 1 })
      expect(load(withBlock({ queue_compact_interval_ms: MAX_TEST_TIMER_OVERRIDE_MS })).test_timer_overrides).toEqual({
        queue_compact_interval_ms: MAX_TEST_TIMER_OVERRIDE_MS,
      })
    })

    // The third column is a sentinel the value carries: the message names the key and its rule, never the value
    // (loadError also checks PLACEHOLDER and the leak sentinel).
    test.each<[string, unknown, string | undefined]>([
      ['zero', 0, undefined],
      ['negative', -24_681, '24681'],
      ['a non-integer number', 1_357.9, '1357'],
      ['one above the maximum', MAX_TEST_TIMER_OVERRIDE_MS + 1, String(MAX_TEST_TIMER_OVERRIDE_MS + 1)],
      ['far above the maximum', MAX_TEST_TIMER_OVERRIDE_MS + 24_681, String(MAX_TEST_TIMER_OVERRIDE_MS + 24_681)],
      ['a numeric string', '24681', '24681'],
      ['the placeholder string', PLACEHOLDER, undefined],
      ['the leak sentinel', LEAK_SENTINEL, undefined],
      ['null', null, undefined],
      ['a boolean', true, undefined],
    ])('queue_compact_interval_ms %s is refused with the full message, naming the key and its rule and never the value', (_label, value, sentinel) => {
      const message = loadError(withBlock({ queue_compact_interval_ms: value }))
      expect(message).toBe(
        `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ` +
          `${TEST_TIMER_OVERRIDES_KEY}.queue_compact_interval_ms must be a positive integer in [1, ${MAX_TEST_TIMER_OVERRIDE_MS}].`,
      )
      if (sentinel !== undefined) expect(message).not.toContain(sentinel)
    })
  })

  describe('test_tag_max_bytes private startup control', () => {
    // Independent contract spelling; the new production export is not needed
    // to load these regressions against the unchanged loader.
    const key = 'test_tag_max_bytes'
    const contexts = CHANNEL_MODES.flatMap(channel_mode => [false, true].map(record => ({ channel_mode, record })))
    const input = (channel_mode: string, extra: object = {}) => ({ ...makePersonaConfigInput({}, dir), channel_mode, ...extra })
    const parse = (raw: unknown, record: boolean) => parsePersonaConfigBytes(JSON.stringify(raw), join(dir, 'config.json'), dir, { home, record })
    const valueOf = (config: object) => (config as Record<string, unknown>)[key]

    test('is absent from all public key lists and reload classes', () => {
      for (const list of [PERSONA_TOP_LEVEL_KEYS, PERSONA_ENTRY_KEYS, PERSONA_DM_KEYS, CHANNEL_ENTRY_KEYS,
        PRE_PERSONA_KEYS, SERVER_PATH_SETTINGS, DESTRUCTIVE_SETTINGS, IN_PLACE_SETTINGS, NEXT_LAUNCH_SETTINGS]) {
        expect(list as readonly string[]).not.toContain(key)
      }
    })
    test.each(contexts)('$channel_mode record=$record: absence stays absent and only the shipped cap adds a value', ({ channel_mode, record }) => {
      const unset = parse(input(channel_mode), record)
      expect(Object.hasOwn(unset, key)).toBe(false)
      const configured = parse(input(channel_mode, { [key]: TAG_MAX_BYTES_MACOS }), record)
      expect(valueOf(configured)).toBe(TAG_MAX_BYTES_MACOS)
      const { [key]: _override, ...ordinary } = configured as unknown as Record<string, unknown>
      expect(ordinary as object).toEqual(unset)
    })
    test.each(contexts)('$channel_mode record=$record: rejects unsupported values before parsing personas without echoing them', ({ channel_mode, record }) => {
      const invalid: unknown[] = [null, false, true, String(TAG_MAX_BYTES_MACOS), {}, [], TAG_MAX_BYTES_MACOS + 0.5,
        0, -1, TAG_MAX_BYTES_MACOS - 1, TAG_MAX_BYTES_MACOS + 1, tagMaxBytesFor('linux'),
        LEAK_SENTINEL, fakeToken(BOT_TOKEN_PREFIX, 'tag-cap'), { secret: LEAK_SENTINEL }]
      for (const value of invalid) {
        let error: unknown
        try { parse({ ...input(channel_mode, { [key]: value }), personas: [null] }, record) } catch (caught) { error = caught }
        expect(error).toBeInstanceOf(Error)
        const message = (error as Error).message
        expect(message).toContain(`${key} must`)
        expect(message).toContain(String(TAG_MAX_BYTES_MACOS))
        expect(message).not.toContain('unknown field')
        assertNoLeak(error)
      }
    })
    test('the private override is refused on a persona entry', () => {
      const raw = makePersonaConfigInput({}, dir)
      expect(loadError({ ...raw, personas: raw.personas.map(p => ({ ...p, [key]: TAG_MAX_BYTES_MACOS })) })).toContain(key)
    })
    test.each([
      ['added', undefined, TAG_MAX_BYTES_MACOS],
      ['removed', TAG_MAX_BYTES_MACOS, undefined],
    ] as const)('%s on reload: no effective setting, start cap retained; a new start reads the record', (_label, before, after) => {
      const raw = (value: number | undefined) => input('strict', value === undefined ? {} : { [key]: value })
      const start = parse(raw(before), false), candidate = parse(raw(after), false)
      const plan = buildChangePlan(start, { kind: 'valid', config: candidate }, { realPath: path => path, dryRun: true })
      if (!plan.valid) throw new Error('expected valid change plan')
      expect(plan.settings).toEqual([])
      expect(plan.noEffectiveChange).toBe(true)
      expect(valueOf(configInEffect(start, candidate))).toBe(before)
      expect(valueOf(parse(raw(after), true))).toBe(after)
    })
  })

  // The two test-only switches the performance scenarios use (Task
  // t2.yiv.sf.tu): test_measurements and test_timer_overrides'
  // queue_compact_interval_ms. Like test_mcp_drop_endpoint they are off unless
  // set, validated, outside every public key list and reload class, and
  // captured at start.
  describe('the test-only switches test_measurements and queue_compact_interval_ms', () => {
    const withSwitch = (value: unknown) => ({ ...makePersonaConfigInput({}, dir), [TEST_MEASUREMENTS_KEY]: value })
    const withBoth = (measurements: boolean, interval: number) => ({
      ...makePersonaConfigInput({}, dir),
      [TEST_MEASUREMENTS_KEY]: measurements,
      [TEST_TIMER_OVERRIDES_KEY]: { queue_compact_interval_ms: interval },
    })
    const without = (config: object, ...keys: string[]) => Object.fromEntries(Object.entries(config).filter(([key]) => !keys.includes(key)))

    /** Every exported key list and every exported reload class. */
    const PUBLIC_LISTS: [string, readonly string[]][] = [
      ['PERSONA_TOP_LEVEL_KEYS', PERSONA_TOP_LEVEL_KEYS],
      ['PERSONA_ENTRY_KEYS', PERSONA_ENTRY_KEYS],
      ['PERSONA_DM_KEYS', PERSONA_DM_KEYS],
      ['CHANNEL_ENTRY_KEYS', CHANNEL_ENTRY_KEYS],
      ['PRE_PERSONA_KEYS', PRE_PERSONA_KEYS],
      ['SERVER_PATH_SETTINGS', SERVER_PATH_SETTINGS],
      ['DESTRUCTIVE_SETTINGS', DESTRUCTIVE_SETTINGS],
      ['IN_PLACE_SETTINGS', IN_PLACE_SETTINGS],
      ['NEXT_LAUNCH_SETTINGS', NEXT_LAUNCH_SETTINGS],
    ]

    test('the switch is named, and neither key is in any public key list or reload class', () => {
      expect(TEST_MEASUREMENTS_KEY).toBe('test_measurements')
      expect(TEST_TIMER_OVERRIDE_KEYS).toContain('queue_compact_interval_ms')
      for (const key of [TEST_MEASUREMENTS_KEY, 'queue_compact_interval_ms']) {
        expect(PUBLIC_LISTS.filter(([, list]) => list.includes(key)).map(([name]) => name)).toEqual([])
      }
    })

    test('the unset path: neither key resolves to a value, the compaction keeps its production interval, and no override line is due', () => {
      const unset = load(makePersonaConfigInput({}, dir))
      expect(Object.hasOwn(unset, TEST_MEASUREMENTS_KEY)).toBe(false)
      expect(Object.hasOwn(unset, TEST_TIMER_OVERRIDES_KEY)).toBe(false)
      // Setting the keys adds only them: the rest of the resolved configuration is the unset one.
      for (const measurements of [true, false]) {
        expect(without(load(withBoth(measurements, 500)), TEST_MEASUREMENTS_KEY, TEST_TIMER_OVERRIDES_KEY)).toStrictEqual(without(unset))
      }
      expect(effectiveTestTimer('queue_compact_interval_ms', unset.test_timer_overrides)).toBe(QUEUE_COMPACT_INTERVAL_MS)
      expect(buildTestTimerOverridesLine(unset.test_timer_overrides)).toBeUndefined()
    })

    test.each([true, false])('test_measurements %p loads and is kept as given', (value) => {
      expect(load(withSwitch(value)).test_measurements).toBe(value)
    })

    // Refused as test_mcp_drop_endpoint is: the same rule, the same full message with only the key's name changed.
    test.each<[string, unknown]>([
      ['null', null],
      ['zero', 0],
      ['one', 1],
      ['a string', 'true'],
      ['an object', {}],
      ['an array', []],
      ['the leak sentinel as a string', LEAK_SENTINEL],
      ['a fake token as a string', fakeToken(BOT_TOKEN_PREFIX, 'measurements')],
      ['an object holding the leak sentinel', { value: LEAK_SENTINEL }],
    ])('test_measurements %s is refused as test_mcp_drop_endpoint is, naming the key and never the value', (_label, value) => {
      const message = loadError(withSwitch(value))
      expect(message).toBe(
        `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ` +
          `${TEST_MEASUREMENTS_KEY} must be a boolean.`,
      )
      const drop = loadError({ ...makePersonaConfigInput({}, dir), [TEST_MCP_DROP_ENDPOINT_KEY]: value })
      expect(message).toBe(drop.replace(TEST_MCP_DROP_ENDPOINT_KEY, TEST_MEASUREMENTS_KEY))
    })

    /** A switch state: test_measurements and queue_compact_interval_ms, each absent when undefined. */
    type Switches = [measurements: boolean | undefined, interval: number | undefined]
    test.each<[string, Switches, Switches]>([
      ['both added', [undefined, undefined], [true, 500]],
      ['both removed', [true, 500], [undefined, undefined]],
      ['both changed', [false, 250], [true, 500]],
    ])('%s: a reload changes no setting and keeps both start-time values in effect', (_label, [startMeasurements, startInterval], [nextMeasurements, nextInterval]) => {
      const input = (measurements: boolean | undefined, interval: number | undefined) => ({
        ...makePersonaConfigInput({}, dir),
        ...(measurements === undefined ? {} : { [TEST_MEASUREMENTS_KEY]: measurements }),
        ...(interval === undefined ? {} : { [TEST_TIMER_OVERRIDES_KEY]: { queue_compact_interval_ms: interval } }),
      })
      const start = load(input(startMeasurements, startInterval))
      const next = load(input(nextMeasurements, nextInterval))
      const plan = buildChangePlan(start, { kind: 'valid', config: next }, { realPath: path => path, dryRun: true })
      if (!plan.valid) throw new Error('expected a valid plan')
      expect(plan.settings).toEqual([])
      expect(plan.noEffectiveChange).toBe(true)
      const inEffect = configInEffect(start, next)
      expect(inEffect.test_measurements).toBe(start.test_measurements)
      expect(inEffect.test_timer_overrides).toEqual(start.test_timer_overrides)
      expect(effectiveTestTimer('queue_compact_interval_ms', inEffect.test_timer_overrides)).toBe(startInterval ?? QUEUE_COMPACT_INTERVAL_MS)
    })

    describe('test_measurement_timings', () => {
      const withTimings = (value: unknown) => ({ ...makePersonaConfigInput({}, dir), [TEST_MEASUREMENT_TIMINGS_KEY]: value })

      test('is named, outside every public key list and reload class, and absent unless set', () => {
        expect(TEST_MEASUREMENT_TIMINGS_KEY).toBe('test_measurement_timings')
        expect(PUBLIC_LISTS.filter(([, list]) => list.includes(TEST_MEASUREMENT_TIMINGS_KEY)).map(([name]) => name)).toEqual([])
        const unset = load(makePersonaConfigInput({}, dir))
        expect(Object.hasOwn(unset, TEST_MEASUREMENT_TIMINGS_KEY)).toBe(false)
        for (const value of [true, false]) {
          const loaded = load(withTimings(value))
          expect(loaded.test_measurement_timings).toBe(value)
          expect(without(loaded, TEST_MEASUREMENT_TIMINGS_KEY)).toStrictEqual(without(unset))
        }
      })

      test.each<[string, unknown]>([
        ['null', null],
        ['one', 1],
        ['a string', 'true'],
        ['the leak sentinel as a string', LEAK_SENTINEL],
        ['an object holding the leak sentinel', { value: LEAK_SENTINEL }],
      ])('%s is refused as test_measurements is, naming the key and never the value', (_label, value) => {
        const message = loadError(withTimings(value))
        expect(message).toBe(loadError(withSwitch(value)).replace(TEST_MEASUREMENTS_KEY, TEST_MEASUREMENT_TIMINGS_KEY))
        expect(message).toContain(`${TEST_MEASUREMENT_TIMINGS_KEY} must be a boolean.`)
      })

      test.each([[undefined, true], [true, undefined], [false, true]] as const)('%p to %p: a reload changes no setting and keeps the start-time value', (from, to) => {
        const input = (value: boolean | undefined) => value === undefined ? makePersonaConfigInput({}, dir) : withTimings(value)
        const start = load(input(from)), next = load(input(to))
        const plan = buildChangePlan(start, { kind: 'valid', config: next }, { realPath: path => path, dryRun: true })
        if (!plan.valid) throw new Error('expected a valid plan')
        expect(plan.settings).toEqual([])
        expect(plan.noEffectiveChange).toBe(true)
        expect(configInEffect(start, next).test_measurement_timings).toBe(start.test_measurement_timings)
      })
    })
  })

  // access.json's ackReaction,
  // textChunkLimit and chunkMode became ack_reaction, reply_chunk_limit and
  // reply_chunk_mode. Their defaults and validation are pinned above; these
  // cases pin the move: the old names are not accepted in config.json, and a
  // leftover access.json beside it neither supplies the settings nor is
  // touched. The access.json sits in the config directory, where the server
  // used to keep it.
  describe('settings moved from access.json', () => {
    test.each([
      ['ackReaction', 'eyes'],
      ['textChunkLimit', 1234],
      ['chunkMode', 'length'],
    ])('the old name %s at the top level is rejected as an unknown key, naming it', (key, value) => {
      const message = loadError({ ...makePersonaConfigInput({}, dir), [key]: value })
      expect(message).toContain(`unknown top-level field(s) in config.json: ${JSON.stringify(key)}.`)
    })

    // The access.json values differ from both the defaults and the set
    // values, so a load that took any of them fails its row. Deliberately
    // odd formatting makes the byte-identical check meaningful.
    const ACCESS_JSON = '{ "ackReaction": "thumbsup",\n  "textChunkLimit": 1234, "chunkMode": "length" }\n\n'
    test.each([
      ['a config without the four keys loads the defaults', {}, { queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION, ack_reaction: DEFAULT_ACK_REACTION, reply_chunk_limit: 4000, reply_chunk_mode: 'newline' }],
      ['a config setting all four loads exactly them', { queued_ack_reaction: 'hourglass', ack_reaction: 'eyes', reply_chunk_limit: 2500, reply_chunk_mode: 'length' }, { queued_ack_reaction: 'hourglass', ack_reaction: 'eyes', reply_chunk_limit: 2500, reply_chunk_mode: 'length' }],
    ] as const)('beside a leftover access.json, %s; the access.json is byte-identical afterwards', (_label, set, expected) => {
      const accessPath = join(dir, 'access.json')
      writeFileSync(accessPath, ACCESS_JSON, 'utf-8')
      const path = writeConfigFile(dir, makePersonaConfigInput(set, dir))
      const listing = readdirSync(dir).sort()
      const config = loadPersonaConfig(path, home)
      assertNoLeak(config, 'config')
      expect({
        queued_ack_reaction: config.queued_ack_reaction,
        ack_reaction: config.ack_reaction,
        reply_chunk_limit: config.reply_chunk_limit,
        reply_chunk_mode: config.reply_chunk_mode,
      }).toEqual(expected)
      expect(readFileSync(accessPath, 'utf-8')).toBe(ACCESS_JSON)
      expect(readdirSync(dir).sort()).toEqual(listing)
    })
  })

  describe('pre-persona rejection (loader part)', () => {
    /**
     * Load `input`, returning the error message plus proof that the file and
     * directory are untouched and that the error passes `assertNoLeak`.
     */
    function rejectUntouched(input: unknown): string {
      const path = writeConfigFile(dir, input)
      const bytes = readFileSync(path)
      const listing = readdirSync(dir)
      let error: Error | undefined
      try {
        loadPersonaConfig(path, home)
      } catch (err) {
        error = err as Error
      }
      expect(readFileSync(path).equals(bytes)).toBe(true)
      expect(readdirSync(dir)).toEqual(listing)
      if (error === undefined) throw new Error('expected loadPersonaConfig to reject the configuration')
      assertNoLeak(error, 'rejection')
      return error.message
    }

    test.each([
      ['routes as a populated object', 'routes', { [SHARED_CHANNEL_IDS.primary]: { cwd: '/tmp/ops' } }],
      ['routes as an empty object', 'routes', {}],
      ['routes as an array', 'routes', []],
      ['routes as a non-object', 'routes', 'none'],
      ['routes as null', 'routes', null],
      ['default_route', 'default_route', '/tmp/ops'],
      ['default_dm_session', 'default_dm_session', '/tmp/ops'],
    ])('%s is rejected with the conversion message; the file is unchanged', (_label, key, value) => {
      const message = rejectUntouched({ ...makePersonaConfigInput({}, dir), [key]: value })
      expect(message).toContain(prePersonaConversionMessage(key))
      expect(message).toContain(JSON.stringify(key))
      expect(message).toContain('must be converted to personas')
    })

    test.each([
      ['a missing personas', { routes: {} }],
      ['an unknown top-level key', { ...makePersonaConfigInput(), default_route: '/tmp/ops', extra_setting: 1 }],
      ['an invalid persona', { personas: [makePersona({ permission_prompts: undefined })], default_dm_session: '/tmp/ops' }],
    ])('the conversion message wins over %s', (_label, input) => {
      const message = rejectUntouched(input)
      expect(message).toContain('must be converted to personas')
      expect(message).not.toContain('extra_setting')
      expect(message).not.toContain('permission_prompts')
    })
  })

  // Malformed JSON through the loader is covered, with its position, under
  // parsePersonaConfigBytes below.
  describe('loader I/O errors', () => {
    test.each([
      ['a missing file', (d: string) => join(d, 'absent.json'), 'cannot read'],
      ['a JSON array', (d: string) => writeConfigFile(d, []), 'must be a JSON object'],
    ])('%s is rejected, naming the file path', (_label, setup, fragment) => {
      const path = setup(dir)
      let message = ''
      try {
        loadPersonaConfig(path, home)
      } catch (err) {
        assertNoLeak(err, 'rejection')
        message = (err as Error).message
      }
      expect(message).toContain(fragment)
      expect(message).toContain(path)
    })
  })

  describe('shared strict/open channel configuration', () => {
    test.each([undefined, 'strict', 'open'] as const)('mode %p reads the same four explicit preferences and destination', mode => {
      const channels = [SHARED_CHANNEL_IDS.primary, SHARED_CHANNEL_IDS.secondary, SHARED_CHANNEL_IDS.private, SHARED_CHANNEL_IDS.third]
        .map((id, i) => ({ id, delivery: SR8_DELIVERY_CYCLE[i]! }))
      const config = load({ channel_mode: mode, personas: [makePersona({ channels, permission_prompts: channels[0]!.id } as Partial<PersonaInput>, dir)] })
      expect(config.channel_mode).toBe(mode ?? 'strict')
      expect(channelModeOf(config)).toBe(mode ?? 'strict')
      expect(config.personas[0]!.channels).toEqual(channels)
      expect(config.personas[0]!.channels.map(channel => channel.delivery)).toEqual(['off', 'mentions', 'all', 'thread_hybrid'])
      expect(config.personas[0]!.permission_prompts).toBe(channels[0]!.id)
      assertNoLeak(config)
    })

    test.each([null, true, false, 1, '', 'declarative', 'fungible', LEAK_SENTINEL, {}])('invalid mode %p gives a setting error without echoing input', mode => {
      const error = loadError({ channel_mode: mode, personas: [makePersona({}, dir)] })
      expect(error).toContain('channel_mode')
      expect(error).toContain('strict')
      expect(error).toContain('open')
    })

    test.each([undefined, 'strict', 'open'] as const)('mode %p rejects every removed-key location', mode => {
      for (const value of [null, false, true, {}, { permission_prompts: SHARED_CHANNEL_IDS.primary }, LEAK_SENTINEL]) {
        expect(loadError({ channel_mode: mode, allow_invited_channels: value, personas: [makePersona({}, dir)] })).toContain('allow_invited_channels has been removed; use channel_mode')
        expect(loadError({ channel_mode: mode, personas: [{ ...makePersona({}, dir), invited: value }] })).toContain('invited has been removed; use permission_prompts')
        expect(loadError({ channel_mode: mode, personas: [{ ...makePersona({}, dir), fungible_destination: value }] })).toContain('fungible_destination')
      }
    })

    test.each(['strict', 'open'] as const)('%s validates all shared fields; no dormant section bypasses validation', channel_mode => {
      const invalid = [
        { permission_prompts: undefined }, { permission_prompts: SHARED_CHANNEL_IDS.foreign },
        { permission_prompts: DM_DESTINATION }, { channels: [{ id: SHARED_CHANNEL_IDS.primary }] },
        { channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: 'automatic' }] },
        { channels: [{ id: MALFORMED_CHANNEL_ID, delivery: 'all' }] },
        { channels: null }, { dm: { enabled: 'yes' } },
      ]
      for (const change of invalid) expect(loadError({ channel_mode, personas: [{ ...makePersona({}, dir), ...change }] })).toContain('personas[0]')
    })

    test.each(['strict', 'open'] as const)('%s builders match the production loader and emit only current fields', channel_mode => {
      const specs = [
        { name: 'alpha', channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: 'off' as const }], permission_prompts: SHARED_CHANNEL_IDS.primary },
        { name: 'beta', channels: [], permission_prompts: DM_DESTINATION, dm: { enabled: true, contact: 'U0TEST001' } },
        { name: 'codex_default', agent: CODEX_PROFILE.agent },
        { name: 'codex_explicit', agent: CODEX_PROFILE.agent, codex_home: join(home, 'codex-own'), effort: CODEX_PROFILE.effortLevels[0] },
      ]
      const defaults = { channel_mode, claude_config_dir: join(home, 'claude-shared') }
      const input = makePersonaConfigInput({ ...defaults, personas: specs.map((spec, i) => makePersona({
        channels: [{ id: `C0TEST${String(i + 1).padStart(3, '0')}`, delivery: 'all' }],
        permission_prompts: `C0TEST${String(i + 1).padStart(3, '0')}`, ...spec,
      }, dir)) }, dir)
      const actual = load(input)
      const expected = makeMultiPersonaConfig(specs, dir, defaults)
      expect(actual.personas).toEqual(expected.personas)
      expect(actual.channel_mode).toBe(expected.channel_mode)
      expect(JSON.stringify(input)).not.toMatch(/allow_invited_channels|fungible_destination|"invited"/)
      assertNoLeak({ input, actual, expected })
    })

    test('an undefined top-level prompt mode defaults to append for the loader and inheriting fixture persona', () => {
      const overrides = { system_prompt_mode: undefined }
      const spec = { name: 'inherited' }
      const input = makePersonaConfigInput({ ...overrides, personas: [makePersona(spec, dir)] }, dir)
      const loaded = resolvePersonaConfig(input, dir, home)
      const fixture = makeMultiPersonaConfig([spec], dir, overrides)
      assertNoLeak({ loaded, fixture })
      expect(loaded.system_prompt_mode).toBe('append')
      expect(loaded.personas[0]!.system_prompt_mode).toBe('append')
      expect(loaded.personas[0]!.own_settings.system_prompt_mode).toBe(false)
      expect(fixture.system_prompt_mode).toBe(loaded.system_prompt_mode)
      expect(loaded.personas).toEqual(fixture.personas)
    })

    test.each(['strict', 'open'] as const)('%s resolved fixtures round-trip own prompts and reactions without pinning inherited defaults', channel_mode => {
      const serverFile = join(dir, 'server.md')
      const ownFile = join(dir, 'own.md')
      const newFile = join(dir, 'new.md')
      const config = makeMultiPersonaConfig([
        { name: 'inherited', append_system_prompt_file: undefined, system_prompt_mode: undefined },
        { name: 'off', system_prompt_mode: 'append', queued_ack_reaction: false, ack_reaction: false },
        { name: 'equal', append_system_prompt_file: serverFile, system_prompt_mode: 'none', queued_ack_reaction: 'server_queue', ack_reaction: 'server_delivery' },
        { name: 'mixed', append_system_prompt_file: ownFile, queued_ack_reaction: false },
      ], dir, {
        channel_mode, append_system_prompt_file: serverFile, system_prompt_mode: 'none',
        queued_ack_reaction: 'server_queue', ack_reaction: 'server_delivery',
      })
      const input = { ...config, personas: config.personas.map(personaInputOf) }
      for (const persona of input.personas) {
        expect(Object.keys(persona).every(key => PERSONA_ENTRY_KEYS.includes(key as keyof PersonaInput))).toBe(true)
      }
      expect(input.personas[0]).not.toHaveProperty('queued_ack_reaction')
      expect(input.personas[0]).not.toHaveProperty('ack_reaction')
      expect(input.personas[0]).not.toHaveProperty('append_system_prompt_file')
      expect(input.personas[0]).not.toHaveProperty('system_prompt_mode')
      const loaded = load(input)
      expect(loaded.personas).toEqual(config.personas)

      const changed = load({
        ...input, append_system_prompt_file: newFile, system_prompt_mode: 'append',
        queued_ack_reaction: 'new_queue', ack_reaction: 'new_delivery',
      })
      expect(changed.personas.map(p => [p.append_system_prompt_file, p.system_prompt_mode, p.queued_ack_reaction, p.ack_reaction, p.own_settings])).toEqual([
        [newFile, 'append', 'new_queue', 'new_delivery', { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: false, ack_reaction: false }],
        [newFile, 'append', false, false, { append_system_prompt_file: false, system_prompt_mode: true, queued_ack_reaction: true, ack_reaction: true }],
        [serverFile, 'none', 'server_queue', 'server_delivery', { append_system_prompt_file: true, system_prompt_mode: true, queued_ack_reaction: true, ack_reaction: true }],
        [ownFile, 'append', false, 'new_delivery', { append_system_prompt_file: true, system_prompt_mode: false, queued_ack_reaction: true, ack_reaction: false }],
      ])
      const refused = config.personas.map(p => refusedPersona(p))
      const missing = load({ ...input, personas: input.personas.map(p => ({ ...p, agent_delivery: undefined })) })
      for (const [index, p] of refused.entries()) {
        const { append_system_prompt_file, system_prompt_mode, own_settings } = missing.personas[index]!
        expect(p).toMatchObject({ append_system_prompt_file, system_prompt_mode, own_settings })
      }
      assertNoLeak({ input, loaded, changed, refused, missing })
    })

    test('a valid configuration above 64 KiB retains all 1000 channel preferences', () => {
      const channels = channelPopulation(SR8_SHARED_LIST_CHANNELS)
      const input = makePersonaConfigInput({ personas: [makePersona({ channels, permission_prompts: channels.at(-1)!.id }, dir)] }, dir)
      const path = writeConfigFile(dir, input)
      expect(statSync(path).size).toBeGreaterThan(MAX_RELOAD_FILE_BYTES)
      const actual = loadPersonaConfig(path, home)
      expect(actual.personas[0]!.channels).toEqual(channels)
      expect(actual.personas[0]!.permission_prompts).toBe(channels.at(-1)!.id)
      assertNoLeak({ actual, file: writtenFile(path) })
    })
  })

  describe('required persona agent', () => {
    const MODES = CHANNEL_MODES.flatMap(mode => [false, true].map(record => ({ mode, record })))
    const recordPath = () => join(dir, 'config.json.last-applied')
    const inputIn = (mode: ChannelMode, ...personas: Record<string, unknown>[]) => ({ channel_mode: mode, personas })
    const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
      ({ ...makePersona({ name: 'Ops Bot', ...(overrides.agent === CODEX_PROFILE.agent ? { agent: CODEX_PROFILE.agent } : {}) }, dir), ...overrides })
    const neighbour = (): Record<string, unknown> => ({ ...makePersona({ name: 'review_bot' }, dir) })
    const missing = (): Record<string, unknown> => {
      const raw = entry()
      delete raw.agent
      return raw
    }
    const parseRecord = (input: unknown) =>
      parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), recordPath(), dir, { home, record: true })
    const parseIn = (input: unknown, record: boolean) => record ? parseRecord(input) : load(input)
    const rejectIn = (input: unknown, record: boolean): string => {
      if (!record) return loadError(input)
      try { parseRecord(input) } catch (error) {
        assertNoLeak(error, 'record rejection')
        return (error as Error).message
      }
      throw new Error('expected the record to be rejected')
    }
    const expectedRejection = (record: boolean, index: number, name: string, reason: string) =>
      `loadPersonaConfig: invalid persona config in "${record ? recordPath() : join(dir, 'config.json')}": Persona config validation error: personas[${index}] ${renderPersonaRef(name)}: ${reason}`

    test('missing and unsupported reasons name the supported choice without interpolating input', () => {
      expect(missingPersonaAgentReason()).toBe('agent is required: add "agent": "claude" or "agent": "codex". A persona started by an earlier release runs on Claude, so "agent": "claude" keeps its conversation.')
      expect(unsupportedPersonaAgentReason()).toBe('agent must name a supported agent: "claude", "codex".')
    })

    test.each(MODES)('$mode, record=$record: supported declaration is explicit, with no sibling inheritance', ({ mode, record }) => {
      const config = parseIn(inputIn(mode, neighbour(), missing()), record)
      expect(config.personas.map(p => [p.name, p.agentStatus])).toEqual([['review_bot', 'supported'], ['Ops Bot', 'refused']])
      expect(config.personas[0]!.agent).toBe('claude')
      expect(Object.hasOwn(config.personas[1]!, 'agent')).toBe(false)
      expect(config.personas.filter(isSupportedPersona)).toHaveLength(1)
      assertNoLeak(config)
    })

    const REFUSED = [
      { label: 'absent', raw: missing, reason: 'missing' },
      { label: 'another string carrying the sentinel', raw: () => entry({ agent: `${LEAK_SENTINEL}-agent` }), reason: 'unsupported' },
      { label: 'another letter case', raw: () => entry({ agent: 'Claude' }), reason: 'unsupported' },
      { label: 'a non-string number', raw: () => entry({ agent: 1 }), reason: 'unsupported' },
      { label: 'null', raw: () => entry({ agent: null }), reason: 'unsupported' },
    ] as const
    test.each(MODES.flatMap(mode => REFUSED.map(row => ({ ...mode, ...row }))))(
      '$mode, record=$record: refuses $label locally with the complete safe message',
      ({ mode, record, raw, reason }) => {
        const config = parseIn(inputIn(mode, neighbour(), raw()), record)
        const refused = config.personas[1]!
        expect(isRefusedPersona(refused)).toBe(true)
        expect(refused.refusal).toEqual({
          reason,
          message: `Persona config validation error: personas[1] ${renderPersonaRef('Ops Bot')}: ${reason === 'missing' ? missingPersonaAgentReason() : unsupportedPersonaAgentReason()}`,
        })
        expect(Object.hasOwn(refused, 'agent')).toBe(false)
        expect(config.personas.map(p => p.key)).toEqual(['review_bot', personaKey('Ops Bot')])
        expect(config.personas[0]!.agentStatus).toBe('supported')
        assertNoLeak(config)
      },
    )

    test.each(MODES)('$mode, record=$record: an all-refused or empty configuration remains valid', ({ mode, record }) => {
      const refused = parseIn(inputIn(mode, missing(), { ...neighbour(), agent: null }), record)
      expect(refused.personas.map(p => p.agentStatus)).toEqual(['refused', 'refused'])
      expect(parseIn(inputIn(mode), record).personas).toEqual([])
      assertNoLeak(refused)
    })

    const FIRST_VIOLATIONS = [
      { label: 'a missing required field in the same refused entry', first: {}, second: { credentials_file: undefined, agent: 'unknown' }, index: 1, name: 'Ops Bot', reason: 'credentials_file is required.' },
      { label: 'an earlier entry error before a later refusal', first: { model: `${LEAK_SENTINEL}\u0000` }, second: { agent: 'unknown' }, index: 0, name: 'review_bot', reason: MODEL_INVALID_REASON },
      { label: 'a later required-field error after an earlier refusal', first: { agent: 'unknown' }, second: { credentials_file: undefined }, index: 1, name: 'Ops Bot', reason: 'credentials_file is required.' },
    ]
    test.each(MODES.flatMap(mode => FIRST_VIOLATIONS.map(row => ({ ...mode, ...row }))))(
      '$mode, record=$record: reports only $label',
      ({ mode, record, first, second, index, name, reason }) => {
        const input = inputIn(mode, { ...neighbour(), ...first }, entry(second))
        expect(rejectIn(input, record)).toBe(expectedRejection(record, index, name, reason))
      },
    )

    test.each(MODES)('$mode, record=$record: top-level agent remains unknown', ({ mode, record }) => {
      const message = rejectIn({ ...inputIn(mode, missing()), agent: LEAK_SENTINEL }, record)
      expect(message).toBe(
        `loadPersonaConfig: invalid persona config in "${record ? recordPath() : join(dir, 'config.json')}": Persona config validation error: unknown top-level field(s) in config.json: "agent".`,
      )
    })

    test('Agent-dependent reasons independently pin the approved safe sentences', () => {
      expect(agentOnlySettingReason('codex_home', [CODEX_PROFILE.agent])).toBe('codex_home applies only to agent "codex".')
      expect(agentOnlySettingReason('claude_config_dir', [CLAUDE_PROFILE.agent])).toBe('claude_config_dir applies only to agent "claude".')
      expect(effortInvalidReason(CODEX_PROFILE.agent)).toBe('effort is invalid. Allowed values are: none, minimal, low, medium, high, xhigh, max, ultra, persistent.')
      expect(effortInvalidReason(CLAUDE_PROFILE.agent)).toBe('effort is invalid. Allowed values are: low, medium, high, xhigh, max.')
      expect(MODEL_INVALID_REASON).toBe('model must be a non-empty string with no control characters when set.')
    })

    test.each(MODES.flatMap(mode => ['absent', 'absolute', '~', '~/account/../codex'].map(path => ({ ...mode, path }))))(
      '$mode, record=$record: codex_home $path expands under the injected home without creating an account',
      ({ mode, record, path }) => {
        const value = path === 'absent' ? undefined : path === 'absolute' ? join(home, 'not-created', 'codex') : path
        const before = readdirSync(home, { recursive: true })
        const config = parseIn(inputIn(mode, entry({ agent: CODEX_PROFILE.agent, codex_home: value })), record)
        const bot = config.personas[0]!
        expect(bot.agentStatus).toBe('supported')
        expect(bot.codex_home).toBe(value === undefined ? undefined : path === '~' ? home : path === 'absolute' ? value : join(home, 'codex'))
        expect(Object.hasOwn(bot, 'codex_home')).toBe(value !== undefined)
        expect(Object.hasOwn(bot, 'claude_config_dir')).toBe(false)
        expect(readdirSync(home, { recursive: true })).toEqual(before)
        assertNoLeak(config)
      },
    )

    const BAD_FOLDERS: [string, unknown][] = [
      ['empty', ''], ['relative', `${LEAK_SENTINEL}/account`], ['tilde-user', `~${LEAK_SENTINEL}/account`],
      ['null', null], ['number', 1], ['boolean', false], ['array', [LEAK_SENTINEL]], ['object', { path: LEAK_SENTINEL }],
    ]
    const pathReason = (key: string) => `${key} must be an absolute path, "~" or a path starting with "~/".`
    test.each(MODES.flatMap(mode => BAD_FOLDERS.map(([label, value]) => ({ ...mode, label, value }))))(
      '$mode, record=$record: invalid codex_home ($label) is rejected without echo', ({ mode, record, value }) => {
        expect(rejectIn(inputIn(mode, neighbour(), entry({ agent: CODEX_PROFILE.agent, codex_home: value })), record))
          .toBe(expectedRejection(record, 1, 'Ops Bot', pathReason('codex_home')))
      },
    )

    const FOREIGN = [
      { agent: CLAUDE_PROFILE.agent, key: 'codex_home', own: 'claude_config_dir', allowed: CODEX_PROFILE.agent },
      { agent: CODEX_PROFILE.agent, key: 'claude_config_dir', own: 'codex_home', allowed: CLAUDE_PROFILE.agent },
    ] as const
    test.each(MODES.flatMap(mode => FOREIGN.flatMap(row => [false, true].map(malformed => ({ ...mode, ...row, malformed }))))) (
      '$mode, record=$record: $agent rejects foreign $key before any folder syntax (malformed=$malformed)',
      ({ mode, record, agent, key, own, allowed, malformed }) => {
        const raw = entry({ agent, [key]: malformed ? { secret: LEAK_SENTINEL } : join(home, 'foreign'), [own]: LEAK_SENTINEL })
        expect(rejectIn(inputIn(mode, neighbour(), raw), record)).toBe(expectedRejection(record, 1, 'Ops Bot', agentOnlySettingReason(key, [allowed])))
      },
    )

    const FOREIGN_DELIVERY = (['agent_delivery', 'busy_send_timing'] as const).flatMap(key =>
      [null, false, 7, LEAK_SENTINEL, [LEAK_SENTINEL], { secret: LEAK_SENTINEL },
        key === 'agent_delivery' ? 'typed' : 'after_turn'].map(value => ({ key, value })))
    test.each(MODES.flatMap(mode => FOREIGN_DELIVERY.map(row => ({ ...mode, ...row }))))(
      '$mode, record=$record: Codex rejects foreign $key before interpreting its value',
      ({ mode, record, key, value }) => {
        const raw = entry({ agent: CODEX_PROFILE.agent, [key]: value, model: '', codex_home: LEAK_SENTINEL })
        expect(rejectIn(inputIn(mode, neighbour(), raw), record)).toBe(expectedRejection(record, 1, 'Ops Bot', agentOnlySettingReason(key, [CLAUDE_PROFILE.agent])))
      },
    )

    test.each(MODES)('$mode, record=$record: top-level codex_home/model/effort are never inherited', ({ mode, record }) => {
      for (const key of ['codex_home', 'model', 'effort']) {
        const error = rejectIn({ ...inputIn(mode, entry({ agent: CODEX_PROFILE.agent })), [key]: LEAK_SENTINEL }, record)
        expect(error).toBe(`loadPersonaConfig: invalid persona config in "${record ? recordPath() : join(dir, 'config.json')}": Persona config validation error: unknown top-level field(s) in config.json: "${key}".`)
      }
    })

    test.each(MODES)('$mode, record=$record: folder validation retains its position between identity and later value rules', ({ mode, record }) => {
      const foreign = { agent: CODEX_PROFILE.agent, claude_config_dir: LEAK_SENTINEL, codex_home: LEAK_SENTINEL }
      const earlier = [
        [{ dm: [] }, 'dm must be a JSON object, got array.'],
        [{ name: undefined }, 'name is required.'],
        [{ credentials_file: undefined }, 'credentials_file is required.'],
        [{ working_directory: LEAK_SENTINEL }, pathReason('working_directory')],
      ] as const
      for (const [overrides, reason] of earlier) {
        const error = rejectIn(inputIn(mode, entry({ ...foreign, ...overrides })), record)
        expect(error.endsWith(`: ${reason}`)).toBe(true)
        expect(error).not.toContain('applies only')
      }
      const later = [
        { stop_hook_bootstrap: LEAK_SENTINEL }, { model: `${LEAK_SENTINEL}\u0000` }, { effort: LEAK_SENTINEL },
        { channels: [{ id: MALFORMED_CHANNEL_ID, delivery: 'all' }] }, { permission_prompts: DM_DESTINATION },
      ]
      for (const overrides of later) {
        const raw = entry({ ...foreign, ...overrides })
        expect(rejectIn(inputIn(mode, raw), record)).toBe(expectedRejection(record, 0, 'Ops Bot', agentOnlySettingReason('claude_config_dir', [CLAUDE_PROFILE.agent])))
        delete raw.claude_config_dir
        expect(rejectIn(inputIn(mode, raw), record)).toBe(expectedRejection(record, 0, 'Ops Bot', pathReason('codex_home')))
      }
      const duplicate = entry({ agent: CODEX_PROFILE.agent, codex_home: LEAK_SENTINEL })
      expect(rejectIn(inputIn(mode, entry(), duplicate), record)).toBe(expectedRejection(record, 1, 'Ops Bot', pathReason('codex_home')))
    })

    test.each(MODES)('$mode, record=$record: refused entries discard rejected values and preserve explicit folders through record round trips', ({ mode, record }) => {
      const raw = entry({ agent: LEAK_SENTINEL, model: { future: [LEAK_SENTINEL] }, effort: [LEAK_SENTINEL], agent_delivery: LEAK_SENTINEL, claude_config_dir: '~/claude-own', codex_home: '~/codex-own' })
      const config = parseIn({ ...inputIn(mode, raw, { ...neighbour(), agent: undefined }), claude_config_dir: '~/inherited' }, record)
      const [refused, omitted] = config.personas
      expect(isRefusedPersona(refused!)).toBe(true)
      expect(refused).toMatchObject({ claude_config_dir: join(home, 'claude-own'), codex_home: join(home, 'codex-own') })
      for (const key of ['agent', 'model', 'effort', 'agent_delivery']) expect(Object.hasOwn(refused!, key)).toBe(false)
      expect(omitted!.claude_config_dir).toBeUndefined()
      expect(omitted!.codex_home).toBeUndefined()
      const again = parseRecord(inputIn(mode, { ...raw, model: refused!.model, effort: refused!.effort, claude_config_dir: refused!.claude_config_dir, codex_home: refused!.codex_home }))
      expect(again.personas[0]).toEqual(refused)
      assertNoLeak({ config, again })
    })

    test.each(MODES)('$mode, record=$record: a refusal skips only Agent-dependent checks', ({ mode, record }) => {
      const invalid = [
        ...['claude_config_dir', 'codex_home'].map(key => ({ [key]: LEAK_SENTINEL })),
        { credentials_file: undefined }, { working_directory: LEAK_SENTINEL }, { dm: [] },
        { channels: [{ id: MALFORMED_CHANNEL_ID, delivery: 'all' }] },
        { channels: [{ id: SHARED_CHANNEL_IDS.primary, delivery: LEAK_SENTINEL }] },
        { permission_prompts: DM_DESTINATION }, { stop_hook_bootstrap: LEAK_SENTINEL },
      ]
      for (const overrides of invalid) {
        const supported = entry({ agent: 'codex_home' in overrides ? CODEX_PROFILE.agent : CLAUDE_PROFILE.agent, ...overrides })
        const refused = { ...supported, agent: 'unknown', model: { future: true }, effort: ['future'] }
        expect(rejectIn(inputIn(mode, refused), record)).toBe(rejectIn(inputIn(mode, supported), record))
      }
      for (const name of ['review_bot', 'review_bot_child']) {
        const candidate = entry({ name, agent: 'unknown' })
        const error = rejectIn(inputIn(mode, neighbour(), candidate), record)
        expect(error).toBe(rejectIn(inputIn(mode, neighbour(), { ...candidate, agent: CLAUDE_PROFILE.agent }), record))
      }
    })

    test.each(MODES)('$mode, record=$record: valid unusable Claude defaults affect only Claude; malformed globals still fail first', ({ mode, record }) => {
      const dangling = join(home, 'unusable-claude')
      symlinkSync(join(home, 'absent'), dangling)
      const defaults = { claude_config_dir: dangling, mcp_config_path: join(dangling, 'mcp.json'), fresh_system_prompt: false, stop_hook_bootstrap: false }
      for (const mixed of [false, true]) {
        const config = parseIn({ ...inputIn(mode, entry({ agent: CODEX_PROFILE.agent }), ...(mixed ? [neighbour()] : [])), ...defaults }, record)
        expect(config.personas[0]).toMatchObject({ agentStatus: 'supported', stop_hook_bootstrap: false })
        for (const key of ['claude_config_dir', 'mcp_config_path', 'fresh_system_prompt']) expect(Object.hasOwn(config.personas[0]!, key)).toBe(false)
        if (mixed) expect(config.personas[1]!.claude_config_dir).toBe(dangling)
        assertNoLeak(config)
      }
      for (const key of ['claude_config_dir', 'mcp_config_path', 'fresh_system_prompt']) {
        const malformed = { [key]: { secret: LEAK_SENTINEL } }
        const error = rejectIn({ ...inputIn(mode, entry({ agent: CODEX_PROFILE.agent, credentials_file: undefined })), ...malformed }, record)
        expect(error).toBe(rejectIn({ ...inputIn(mode), ...malformed }, record))
        expect(error).toContain(key)
        expect(error).not.toContain('personas[0]')
      }
    })
  })

  // Per-persona model and effort, in both channel modes and in record mode (a
  // start from config.json.last-applied): resolved exactly as written, never
  // inherited, and rejected without echoing the value. Expected reasons come
  // from src/config.ts; every rejection is leak-checked (loadError, or
  // recordError below).
  describe('model and effort', () => {
    const EFFORT_REASON = effortInvalidReason(CLAUDE_PROFILE.agent)
    const MODES = ['strict', 'open', 'strict record', 'open record'] as const
    type LoadMode = (typeof MODES)[number]
    const MODE_NAME = 'Ops Bot'
    const MODE_REF = `personas[0] ${renderPersonaRef(MODE_NAME)}`
    const CHANNEL = SHARED_CHANNEL_IDS.primary
    const DM_ENABLED = 'dm.enabled'
    const DM_CONTACT = 'dm.contact'

    const recordPath = () => join(dir, 'config.json.last-applied')
    const parseBytes = (input: unknown, record: boolean) =>
      parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), recordPath(), dir, { home, record })

    /** Parse `input` as the record, expecting rejection; returns the message after `assertNoLeak`. */
    const recordError = (input: unknown): string => {
      try {
        parseBytes(input, true)
      } catch (err) {
        assertNoLeak(err, 'record rejection')
        return (err as Error).message
      }
      throw new Error('expected the record to be rejected')
    }

    /** What follows the source path in a rejection: the validation error itself. */
    const causeOf = (message: string) => message.slice(message.indexOf('Persona config validation error: '))

    /** The persona entry named `MODE_NAME`; `overrides` may hold values of any shape. */
    const modeEntry = (overrides: Record<string, unknown>) => makePersona({ name: MODE_NAME, ...overrides } as Partial<PersonaInput>, dir)
    /** `personas` in file form; record mode reads a strict-mode file, and open mode writes `channel_mode`. */
    const underMode = (mode: LoadMode, ...personas: unknown[]) => ({ channel_mode: mode.startsWith('open') ? 'open' : 'strict', personas })
    const configIn = (mode: LoadMode, overrides: Record<string, unknown>) =>
      underMode(mode, modeEntry(overrides), makePersona({ name: 'review_bot' }, dir))

    const loadIn = (mode: LoadMode, input: unknown) => (mode.endsWith('record') ? parseBytes(input, true) : load(input))

    /** The whole rejection of `input` in `mode`, and the source path it names. */
    const rejectIn = (mode: LoadMode, input: unknown) =>
      mode.endsWith('record')
        ? { message: recordError(input), source: recordPath() }
        : { message: loadError(input), source: join(dir, 'config.json') }

    const expectedRejection = (source: string, reason: string) =>
      `loadPersonaConfig: invalid persona config in "${source}": Persona config validation error: ${MODE_REF}: ${reason}`

    // The second persona sets neither key, so each row also shows nothing is inherited.
    const VALID: [string, Record<string, unknown>][] = [
      ['neither key', {}],
      ['both keys', { model: 'opus', effort: 'high' }],
      ['model only, opus[1m]', { model: 'opus[1m]' }],
      ['a model holding spaces', { model: 'claude opus 5' }],
      ['a model holding =', { model: 'opus=1m' }],
      ['a model starting with -', { model: '-opus' }],
      ['a model with leading and trailing spaces, untrimmed', { model: '  opus  ' }],
    ]

    const validByAgent = SUPPORTED_AGENTS.flatMap(agent => [
      ...VALID,
      ...AGENT_PROFILES[agent].effortLevels.map((effort): [string, Record<string, unknown>] => [`effort only, ${effort}`, { effort }]),
    ].map(([label, written]) => ({ agent, label, written: { ...written, agent } as Record<string, unknown> })))
    test.each(MODES.flatMap(mode => validByAgent.map(row => ({ mode, ...row }))))(
      '$mode mode, $agent, $label: loads as written, and a sibling setting neither key has no model or effort property',
      ({ mode, written }) => {
        const config = loadIn(mode, configIn(mode, written))
        assertNoLeak(config, 'config')
        const [persona, sibling] = config.personas
        for (const key of ['model', 'effort'] as const) {
          if (key in written) expect(persona![key]).toBe(written[key] as string)
          else expect(key in persona!).toBe(false)
          expect(key in sibling!).toBe(false)
        }
      },
    )

    // Values that can hold LEAK_SENTINEL do, so an echo fails the leak check.
    const INVALID_MODELS: [string, unknown][] = [
      ['an empty string', ''],
      ['a whitespace-only string', '   '],
      ['a C0 control character (NUL)', `${LEAK_SENTINEL}\u0000`],
      ['a C0 control character (newline)', `opus\n${LEAK_SENTINEL}`],
      ['DEL', `${LEAK_SENTINEL}\u007f`],
      ['a C1 control character (NEL)', `${LEAK_SENTINEL}\u0085`],
      ['null', null],
      ['a number', 42],
      ['a boolean', true],
      ['an array', [LEAK_SENTINEL]],
      ['an object', { value: LEAK_SENTINEL }],
    ]
    const INVALID_EFFORTS: [string, unknown][] = [
      ['ultracode', 'ultracode'],
      ['High (a level in another case)', 'High'],
      ['a string holding the leak sentinel', `high${LEAK_SENTINEL}`],
      ['null', null],
      ['a number', 3],
      ['a boolean', true],
      ['an array', ['high']],
      ['an object', { value: LEAK_SENTINEL }],
      ['a padded level', ' high '],
      ['an empty string', ''],
    ]
    const INVALID = [
      ...INVALID_MODELS.map(([label, value]) => ({ key: 'model', label, value, reason: MODEL_INVALID_REASON })),
      ...INVALID_EFFORTS.map(([label, value]) => ({ key: 'effort', label, value, reason: EFFORT_REASON })),
    ]

    const invalidByAgent = SUPPORTED_AGENTS.flatMap(agent => [
      ...INVALID,
      ...(agent === CLAUDE_PROFILE.agent ? [{ key: 'effort', label: 'a Codex-only level', value: CODEX_PROFILE.effortLevels[0], reason: EFFORT_REASON }] : []),
    ].map(row => ({ ...row, agent, reason: row.key === 'effort' ? effortInvalidReason(agent) : row.reason })))
    test.each(MODES.flatMap(mode => invalidByAgent.map(row => ({ mode, ...row }))))(
      '$mode mode, $agent: $key as $label is rejected with the persona reference and the reason, never the value',
      ({ mode, agent, key, value, reason }) => {
        const input = configIn(mode, { agent, [key]: value })
        const { message, source } = rejectIn(mode, input)
        expect(message).toBe(expectedRejection(source, reason))
        if (typeof value === 'string' && value.trim() !== '') expect(message).not.toContain(value)
        if (mode.endsWith('record')) expect(causeOf(message)).toBe(causeOf(loadError(input)))
      },
    )

    // Stage 1 (shapes and unknown keys) runs before stage 2 (types and
    // formats, in key order: stop_hook_bootstrap, model, effort, then the
    // section's keys), and stage 3 (destination rules) after; the first
    // violation is reported alone, in both channel modes and in record mode.
    const BAD_MODEL = `${LEAK_SENTINEL}\u0000`
    const BAD_EFFORT = 'ultracode'
    interface OrderRow {
      mode: ChannelMode
      label: string
      overrides: Record<string, unknown>
      /** What the one error says after the persona reference. */
      reported: string
      absent: string[]
    }
    const ORDER_ROWS: OrderRow[] = [
      ...CHANNEL_MODES.flatMap((mode): OrderRow[] => [
        {
          mode,
          label: 'an invalid model before an invalid effort',
          overrides: { model: BAD_MODEL, effort: BAD_EFFORT },
          reported: MODEL_INVALID_REASON,
          absent: ['effort'],
        },
        {
          mode,
          label: 'an invalid stop_hook_bootstrap before an invalid effort',
          overrides: { stop_hook_bootstrap: 'false', effort: BAD_EFFORT },
          reported: 'stop_hook_bootstrap ',
          absent: ['effort'],
        },
        {
          mode,
          label: 'an invalid stop_hook_bootstrap before an invalid model',
          overrides: { stop_hook_bootstrap: 'false', model: BAD_MODEL },
          reported: 'stop_hook_bootstrap ',
          absent: ['model'],
        },
        {
          mode,
          label: 'a non-object dm (stage 1) before an invalid effort',
          overrides: { dm: PLACEHOLDER, effort: BAD_EFFORT },
          reported: 'dm ',
          absent: ['effort'],
        },
        {
          mode,
          label: 'an invalid effort before a non-boolean dm.enabled',
          overrides: { effort: BAD_EFFORT, dm: { enabled: PLACEHOLDER } },
          reported: EFFORT_REASON,
          absent: [DM_ENABLED],
        },
        {
          mode,
          label: 'a removed invited key (stage 1) before an invalid effort',
          overrides: { invited: PLACEHOLDER, effort: BAD_EFFORT },
          reported: 'invited has been removed',
          absent: ['effort'],
        },
        {
          mode,
          label: 'non-array channels (stage 1) before an invalid effort',
          overrides: { channels: PLACEHOLDER, effort: BAD_EFFORT },
          reported: 'channels ',
          absent: ['effort'],
        },
        {
          mode,
          label: 'an invalid effort before a bad channel id',
          overrides: { effort: BAD_EFFORT, channels: [{ id: MALFORMED_CHANNEL_ID, delivery: 'all' }] },
          reported: EFFORT_REASON,
          absent: ['channels'],
        },
        {
          mode,
          label: 'an invalid effort before an unsupported delivery',
          overrides: { effort: BAD_EFFORT, channels: [{ id: CHANNEL, delivery: PLACEHOLDER }] },
          reported: EFFORT_REASON,
          absent: ['channels'],
        },
        {
          mode,
          label: 'an invalid effort before a permission_prompts that is neither dm nor a channel ID',
          overrides: { effort: BAD_EFFORT, permission_prompts: PLACEHOLDER },
          reported: EFFORT_REASON,
          absent: ['permission_prompts'],
        },
        {
          mode,
          label: 'an invalid effort before the destination rule of a "dm" destination with DMs off',
          overrides: { effort: BAD_EFFORT, permission_prompts: DM_DESTINATION, dm: { enabled: false } },
          reported: EFFORT_REASON,
          absent: [DM_ENABLED, DM_CONTACT],
        },
      ]),
    ]

    test.each(ORDER_ROWS)('$mode mode, check order: $label, and record mode reports the same', ({ mode, overrides, reported, absent }) => {
      const input = underMode(mode, modeEntry(overrides))
      const message = loadError(input)
      expect(message).toContain(`Persona config validation error: ${MODE_REF}: ${reported}`)
      for (const fragment of absent) expect(message).not.toContain(fragment)
      expect(message.split('Persona config validation error: ')).toHaveLength(2)
      expect(recordError(input)).toBe(`loadPersonaConfig: invalid persona config in "${recordPath()}": ${causeOf(message)}`)
    })
  })

  describe('required agent_delivery and per-Bot refusal', () => {
    const contexts = CHANNEL_MODES.flatMap(channel_mode => [false, true].map(record => ({ channel_mode, record })))
    const declaration = (value: unknown) => value === undefined ? {} : { agent_delivery: value }
    const inputFor = (channel_mode: ChannelMode, value: unknown) => {
      const { agent_delivery, ...raw } = makePersona({ name: 'Ops Bot' }, dir)
      return { channel_mode, personas: [makePersona({ name: 'neighbour' }, dir), { ...raw, ...declaration(value) }] }
    }
    const sourceFor = (record: boolean) => join(dir, record ? 'config.json.last-applied' : 'config.json')
    const parse = (input: unknown, record: boolean) => record
      ? parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), sourceFor(true), dir, { home, record: true })
      : load(input)
    const rejection = (input: unknown, record: boolean): string => {
      if (!record) return loadError(input)
      try { parse(input, true) } catch (error) {
        assertNoLeak(error, 'agent_delivery record rejection')
        return (error as Error).message
      }
      throw new Error('expected the whole record to be rejected')
    }

    test('the exported accepted values and safe reason are pinned', () => {
      expect(AGENT_DELIVERY_VALUES).toEqual(['typed', 'busy_send'])
      expect(buildAgentDeliveryInvalidReason()).toBe('agent_delivery is invalid. Allowed values are: typed, busy_send.')
      expect(buildAgentDeliveryMissingReason()).toBe('agent_delivery is required: add "agent_delivery": "typed" or "agent_delivery": "busy_send". Typed types messages in as a person would and is needed where Busy Send is refused, such as the InferenceHub/Bedrock endpoint. Busy Send holds messages and hands them over when the Bot is ready.')
    })

    test.each(contexts.flatMap(context => AGENT_DELIVERY_VALUES.map(value => ({ ...context, value }))))(
      '$channel_mode, record=$record, declaration=$value: exact preservation and no sibling inheritance',
      ({ channel_mode, record, value }) => {
        const [neighbour, bot] = parse(inputFor(channel_mode, value), record).personas
        expect(neighbour).toMatchObject({ agentStatus: 'supported', agent_delivery: 'busy_send' })
        expect(isSupportedPersona(bot!)).toBe(true)
        expect(Object.hasOwn(bot!, 'agent_delivery')).toBe(true)
        expect(bot!.agent_delivery).toBe(value)
        expect(bot!.refusal).toBeUndefined()
      },
    )

    const refused = [
      { label: 'absent', value: undefined },
      { label: 'another string with secret-shaped data', value: sentinelInMessage('agent-delivery') },
      { label: 'another letter case', value: 'Typed' },
      { label: 'empty string', value: '' },
      { label: 'a non-string', value: 1 },
      { label: 'boolean', value: false },
      { label: 'array', value: ['typed'] },
      { label: 'object', value: { value: 'typed' } },
      { label: 'null', value: null },
    ]
    test.each(contexts.flatMap(context => refused.map(row => ({ ...context, ...row }))))(
      '$channel_mode, record=$record: $label refuses only its Bot, with an indexed safe message and healthy peer',
      ({ channel_mode, record, value }) => {
        const parsed = parse(inputFor(channel_mode, value), record)
        const [neighbour, bot] = parsed.personas
        const reason = value === undefined ? 'agent_delivery_missing' : 'agent_delivery_invalid'
        expect(neighbour).toMatchObject({ agentStatus: 'supported', agent_delivery: 'busy_send' })
        expect(bot).toMatchObject({ agentStatus: 'refused', index: 1, name: 'Ops Bot', key: personaKey('Ops Bot'),
          refusal: { reason, message: `Persona config validation error: personas[1] ${renderPersonaRef('Ops Bot')}: ${buildPersonaRefusalReason(reason)}` } })
        expect(Object.hasOwn(bot!, 'agent_delivery')).toBe(false)
        expect(isSupportedPersona(bot!)).toBe(false)
        assertNoLeak(parsed)
      },
    )

    test.each(contexts)('$channel_mode, record=$record: all refused remains a complete valid configuration', ({ channel_mode, record }) => {
      const input = inputFor(channel_mode, null)
      const { agent_delivery, ...first } = input.personas[0]!
      input.personas[0] = first
      const parsed = parse(input, record)
      expect(parsed.personas.map(p => [p.key, p.agentStatus, p.refusal?.reason])).toEqual([
        ['neighbour', 'refused', 'agent_delivery_missing'], [personaKey('Ops Bot'), 'refused', 'agent_delivery_invalid'],
      ])
    })

    const wholeFileRules: Array<[string, (rows: Array<Record<string, unknown>>, at: number) => void]> = [
      ['required name', (rows, at) => { delete rows[at]!.name }],
      ['empty name', (rows, at) => { rows[at]!.name = '' }],
      ['required credentials', (rows, at) => { delete rows[at]!.credentials_file }],
      ['working path', (rows, at) => { rows[at]!.working_directory = 3 }],
      ['unknown key', (rows, at) => { rows[at]!.unknown_field = true }],
      ['channel id', (rows, at) => { rows[at]!.channels = [{ id: 'invalid', delivery: 'all' }] }],
      ['channel delivery', (rows, at) => { rows[at]!.channels = [{ id: 'C0TEST001', delivery: 'invalid' }] }],
      ['duplicate channel', (rows, at) => { rows[at]!.channels = [{ id: 'C0TEST001', delivery: 'all' }, { id: 'C0TEST001', delivery: 'mentions' }] }],
      ['destination', (rows, at) => { rows[at]!.permission_prompts = 'C0UNLISTED' }],
      ['DM contact', (rows, at) => { rows[at]!.permission_prompts = 'dm'; rows[at]!.dm = { enabled: true } }],
      ['duplicate name/key', rows => { rows[1]!.name = rows[0]!.name }],
      ['prefix keys', rows => { rows[0]!.name = 'bot'; rows[1]!.name = 'bot_2' }],
      ['duplicate work path', rows => { rows[1]!.working_directory = rows[0]!.working_directory }],
      ['duplicate credentials path', rows => { rows[1]!.credentials_file = rows[0]!.credentials_file }],
    ]
    test.each(contexts)('$channel_mode, record=$record: other entry and cross-entry violations still reject on or beside a refused Bot', ({ channel_mode, record }) => {
      for (const [label, violate] of wholeFileRules) for (const at of [0, 1]) {
        const input = inputFor(channel_mode, 'typed')
        violate(input.personas, at)
        // Record starts deliberately defer real-path collisions to bring-up.
        if (record && ['duplicate work path', 'duplicate credentials path'].includes(label)) {
          expect(parse(input, record).personas).toHaveLength(2)
          delete (input.personas[1] as Record<string, unknown>).agent_delivery
          expect(parse(input, record).personas[1]!.agentStatus).toBe('refused')
          continue
        }
        const expected = rejection(input, record)
        expect({ label, at, rejected: expected.includes('validation error') }).toEqual({ label, at, rejected: true })
        for (const value of [undefined, null]) {
          const next = structuredClone(input)
          if (value === undefined) delete (next.personas[1] as Record<string, unknown>).agent_delivery
          else Object.assign(next.personas[1]!, { agent_delivery: value })
          expect(rejection(next, record)).toBe(expected)
        }
      }
    })

    test('presence, including inherited and explicit undefined properties, is decided in one classifier', () => {
      expect(personaRefusalReason(Object.assign(Object.create({ agent_delivery: 'typed' }), { agent: 'claude' }))).toBe('agent_delivery_missing')
      expect(personaRefusalReason({ agent: 'claude', agent_delivery: undefined })).toBe('agent_delivery_invalid')
    })

    test.each(contexts)('$channel_mode, record=$record: a top-level declaration follows the unknown-key rejection', ({ channel_mode, record }) => {
      const message = rejection({ ...inputFor(channel_mode, undefined), agent_delivery: sentinelInMessage('top-level') }, record)
      expect(message).toBe(`loadPersonaConfig: invalid persona config in "${sourceFor(record)}": Persona config validation error: unknown top-level field(s) in config.json: "agent_delivery".`)
    })

    test.each(contexts)('$channel_mode, record=$record: earlier entry rules and the first invalid entry retain precedence', ({ channel_mode, record }) => {
      for (const earlier of [{ model: '' }, { permission_prompts: DM_DESTINATION, dm: { enabled: false } }]) {
        const input = inputFor(channel_mode, undefined)
        Object.assign(input.personas[1]!, earlier)
        const before = rejection(input, record)
        Object.assign(input.personas[1]!, { agent_delivery: sentinelInMessage('later-rule') })
        expect(rejection(input, record)).toBe(before)
      }
      const input = inputFor(channel_mode, sentinelInMessage('second-entry'))
      Object.assign(input.personas[0]!, { model: '' })
      expect(rejection(input, record)).toBe(`loadPersonaConfig: invalid persona config in "${sourceFor(record)}": Persona config validation error: personas[0] ${renderPersonaRef('neighbour')}: ${MODEL_INVALID_REASON}`)
    })
  })

  // Per-persona reaction_notices, in both channel modes: true when absent,
  // never inherited from a sibling, and a supplied non-boolean (null included)
  // rejected rather than defaulted, without echoing the value. Top-level
  // placement is in the unknown-keys table above.
  describe('reaction_notices', () => {
    const REACTION_NOTICES = 'reaction_notices' satisfies keyof PersonaInput
    const MODE_NAME = 'Ops Bot'
    const MODE_REF = `personas[0] ${renderPersonaRef(MODE_NAME)}`
    /** `overrides` on the persona `MODE_NAME`, beside a sibling that never sets the key; open mode writes `channel_mode`. */
    const configIn = (mode: ChannelMode, overrides: Record<string, unknown>) => {
      const personas = [makePersona({ name: MODE_NAME, ...overrides } as Partial<PersonaInput>, dir), makePersona({ name: 'review_bot' }, dir)]
      return mode === 'open' ? { channel_mode: mode, personas } : { personas }
    }

    test.each(
      CHANNEL_MODES.flatMap((mode) =>
        ([['omitted', {}, true], ['true', { [REACTION_NOTICES]: true }, true], ['false', { [REACTION_NOTICES]: false }, false]] as const)
          .map(([label, written, expected]) => ({ mode, label, written, expected }))),
    )('$mode mode, $label: resolves to $expected, and the sibling resolves to true', ({ mode, written, expected }) => {
      const [persona, sibling] = load(configIn(mode, written)).personas
      expect(persona!.reaction_notices).toBe(expected)
      expect(sibling!.reaction_notices).toBe(true)
    })

    const REJECTED: [string, unknown][] = [
      ['null', null],
      ['the string "false"', 'false'],
      ['the number 0', 0],
      ['the number 1', 1],
      ['an empty array', []],
      ['an object', { enabled: true }],
      ['a fake token as a string', fakeToken(BOT_TOKEN_PREFIX, 'reaction')],
      ['an object holding a fake token', { value: fakeToken(APP_TOKEN_PREFIX, 'reaction') }],
    ]

    test.each(CHANNEL_MODES.flatMap((mode) => REJECTED.map(([label, value]) => ({ mode, label, value }))))(
      '$mode mode: $label is rejected naming the persona and the setting, never the value',
      ({ mode, value }) => {
        expect(loadError(configIn(mode, { [REACTION_NOTICES]: value }))).toBe(
          `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ` +
            `${MODE_REF}: ${REACTION_NOTICES} must be a boolean.`,
        )
      },
    )
  })

  // A persona entry's own append_system_prompt_file (any string, resolved as
  // the top-level key is) and system_prompt_mode (a top-level allowed value),
  // and its own queued_ack_reaction / ack_reaction (an emoji name or false,
  // Off); absent, each inherits the top-level value. The top-level keys keep
  // their own rules and messages.
    test.each(['strict', 'open'] as const)('%s resolved fixtures round-trip own reactions without pinning inherited defaults', channel_mode => {
      const config = makeMultiPersonaConfig([
        { name: 'inherited' },
        { name: 'off', queued_ack_reaction: false, ack_reaction: false },
        { name: 'equal', queued_ack_reaction: 'server_queue', ack_reaction: 'server_delivery' },
        { name: 'mixed', queued_ack_reaction: false },
      ], dir, { channel_mode, queued_ack_reaction: 'server_queue', ack_reaction: 'server_delivery' })
      const input = { ...config, personas: config.personas.map(personaInputOf) }
      for (const persona of input.personas) {
        expect(Object.keys(persona).every(key => PERSONA_ENTRY_KEYS.includes(key as keyof PersonaInput))).toBe(true)
      }
      expect(input.personas[0]).not.toHaveProperty('queued_ack_reaction')
      expect(input.personas[0]).not.toHaveProperty('ack_reaction')
      expect(load(input).personas).toEqual(config.personas)

      const changed = load({ ...input, queued_ack_reaction: 'new_queue', ack_reaction: 'new_delivery' })
      expect(changed.personas.map(p => [p.queued_ack_reaction, p.ack_reaction, p.own_settings])).toEqual([
        ['new_queue', 'new_delivery', { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: false, ack_reaction: false }],
        [false, false, { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: true, ack_reaction: true }],
        ['server_queue', 'server_delivery', { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: true, ack_reaction: true }],
        [false, 'new_delivery', { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: true, ack_reaction: false }],
      ])
      assertNoLeak({ input, changed })
    })

  describe('persona acknowledgement reactions', () => {
    const contexts = CHANNEL_MODES.flatMap(channel_mode => [false, true].map(record => ({ channel_mode, record })))
    const sourceFor = (record: boolean) => join(dir, record ? 'config.json.last-applied' : 'config.json')
    const parse = (input: unknown, record: boolean) => record
      ? parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), sourceFor(true), dir, { home, record: true })
      : load(input)
    const rejection = (input: unknown, record: boolean): string => {
      if (!record) return loadError(input)
      try { parse(input, true) } catch (error) {
        assertNoLeak(error, 'persona setting record rejection')
        expect((error as Error).message).not.toContain(PLACEHOLDER)
        return (error as Error).message
      }
      throw new Error('expected invalid persona settings to reject the record')
    }
    const inputFor = (channel_mode: ChannelMode, overrides: Record<string, unknown>) => makePersonaConfigInput({
      channel_mode,
      personas: [makePersona({ name: 'neighbour' }, dir), makePersona({ name: 'Ops Bot', ...overrides } as Partial<PersonaInput>, dir)],
    }, dir)
    const entryError = (record: boolean, reason: string) =>
      `loadPersonaConfig: invalid persona config in "${sourceFor(record)}": Persona config validation error: personas[1] ${renderPersonaRef('Ops Bot')}: ${reason}`

    const declarations = [
      { label: 'supported', value: 'busy_send', status: 'supported' },
      { label: 'missing agent_delivery', value: undefined, status: 'refused' },
      { label: 'invalid agent_delivery', value: null, status: 'refused' },
    ] as const
    test.each(contexts.flatMap(context => declarations.map(declaration => ({ ...context, ...declaration }))))(
      '$channel_mode, record=$record, $label: prompt file and mode inherit independently, even when an own value equals the default',
      ({ channel_mode, record, value, status }) => {
        const serverFile = join(home, 'server.md')
        const specs = [
          { name: 'inherited' },
          { name: 'file', append_system_prompt_file: '~/sub/../own.md' },
          { name: 'mode', system_prompt_mode: 'append' },
          { name: 'equal', append_system_prompt_file: serverFile, system_prompt_mode: 'none' },
        ]
        const parsed = parse(makePersonaConfigInput({
          channel_mode, append_system_prompt_file: '~/server.md', system_prompt_mode: 'none',
          personas: specs.map(spec => makePersona({ ...spec, agent_delivery: value } as Partial<PersonaInput>, dir)),
        }, dir), record)
        assertNoLeak(parsed)
        expect(parsed.personas.map(p => [p.name, p.agentStatus, p.append_system_prompt_file, p.system_prompt_mode, p.own_settings])).toEqual([
          ['inherited', status, serverFile, 'none', { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: false, ack_reaction: false }],
          ['file', status, join(home, 'own.md'), 'none', { append_system_prompt_file: true, system_prompt_mode: false, queued_ack_reaction: false, ack_reaction: false }],
          ['mode', status, serverFile, 'append', { append_system_prompt_file: false, system_prompt_mode: true, queued_ack_reaction: false, ack_reaction: false }],
          ['equal', status, serverFile, 'none', { append_system_prompt_file: true, system_prompt_mode: true, queued_ack_reaction: false, ack_reaction: false }],
        ])
      },
    )

    test('empty, whitespace and relative prompt files resolve from the working directory like top-level paths', () => {
      const cwd = realpathSync(mkdtempSync(join(dir, 'cwd-')))
      const paths = ['', '   ', 'prompts/../extra file.md', '~', '~other/file']
      const config = makePersonaConfigInput({
        append_system_prompt_file: paths[2],
        personas: paths.map((append_system_prompt_file, i) => makePersona({ name: `bot${i}`, append_system_prompt_file }, dir)),
      }, dir)
      const result = runInFakeHome({
        home, cwd, tools: [], stateDir: dir, modulePath: join(import.meta.dir, '..', 'src', 'config.ts'),
        input: { path: writeConfigFile(dir, config), home },
        call: 'console.log(JSON.stringify(mod.loadPersonaConfig(input.path, input.home)))',
      })
      expect(result.observedHomedir).toBe(home)
      assertNoLeak(result)
      expect(result.status).toBe(0)
      const parsed: ReturnType<typeof load> = JSON.parse(result.payloadStdout)
      expect(parsed.append_system_prompt_file).toBe(join(cwd, 'extra file.md'))
      expect(parsed.personas.map(p => p.append_system_prompt_file)).toEqual([
        cwd, join(cwd, '   '), parsed.append_system_prompt_file, home, join(cwd, '~other/file'),
      ])
      expect(parsed.personas.every(p => p.own_settings.append_system_prompt_file)).toBe(true)
    })

    test.each(
      contexts.flatMap(context => declarations.flatMap(declaration => [false, true].map(custom => ({ ...context, ...declaration, custom })))),
    )(
      '$channel_mode, record=$record, $label, custom=$custom: independent effective reactions and exact ownership on every persona',
      ({ channel_mode, record, value, status, custom }) => {
        const inherited = custom
          ? { queued_ack_reaction: 'server_queue', ack_reaction: 'server_delivery' }
          : { queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION, ack_reaction: DEFAULT_ACK_REACTION }
        const specs = [
          { name: 'legacy', own: {}, effective: inherited, flags: [false, false] },
          { name: 'queued', own: { queued_ack_reaction: 'own_queue' }, effective: { ...inherited, queued_ack_reaction: 'own_queue' }, flags: [true, false] },
          { name: 'delivered', own: { ack_reaction: 'own_delivery' }, effective: { ...inherited, ack_reaction: 'own_delivery' }, flags: [false, true] },
          { name: 'disabled', own: { queued_ack_reaction: false, ack_reaction: false }, effective: { queued_ack_reaction: false, ack_reaction: false }, flags: [true, true] },
          { name: 'queue-off', own: { queued_ack_reaction: false }, effective: { ...inherited, queued_ack_reaction: false }, flags: [true, false] },
          { name: 'delivery-off', own: { ack_reaction: false }, effective: { ...inherited, ack_reaction: false }, flags: [false, true] },
          { name: 'equal', own: inherited, effective: inherited, flags: [true, true] },
          // Only non-whitespace content is required, with no emoji-format restriction or trimming.
          { name: 'spaced', own: { queued_ack_reaction: '  own queue / :name:  ', ack_reaction: '\tcustom delivered\n' }, effective: { queued_ack_reaction: '  own queue / :name:  ', ack_reaction: '\tcustom delivered\n' }, flags: [true, true] },
        ] as const
        const input = makePersonaConfigInput({
          channel_mode,
          ...(custom ? inherited : {}),
          personas: specs.map(({ name, own }) => makePersona({ name, ...own, agent_delivery: value } as Partial<PersonaInput>, dir)),
        }, dir)
        const parsed = parse(input, record)
        expect(parsed.personas[0]).not.toHaveProperty('append_system_prompt_file')
        expect(parsed.personas[0]!.system_prompt_mode).toBe('append')
        expect(parsed.personas.map(p => ({
          name: p.name, agentStatus: p.agentStatus,
          queued_ack_reaction: p.queued_ack_reaction, ack_reaction: p.ack_reaction, own_settings: p.own_settings,
        }))).toEqual(specs.map(({ name, effective, flags }) => ({
          name, agentStatus: status, ...effective,
          own_settings: { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: flags[0], ack_reaction: flags[1] },
        })))
        if (status === 'refused') expect(parsed.personas.map(p => p.refusal?.reason)).toEqual(
          specs.map(() => value === undefined ? 'agent_delivery_missing' : 'agent_delivery_invalid'),
        )
        assertNoLeak(parsed)
      },
    )

    test.each(contexts)('$channel_mode, record=$record: token-shaped paths and reaction names remain valid even with prompts disabled', ({ channel_mode, record }) => {
      const names = {
        append_system_prompt_file: join(dir, fakeToken(BOT_TOKEN_PREFIX, 'valid-file')),
        system_prompt_mode: 'none',
        queued_ack_reaction: fakeToken(BOT_TOKEN_PREFIX, 'valid-queued-name'),
        ack_reaction: fakeToken(APP_TOKEN_PREFIX, 'valid-delivered-name'),
      }
      let parsed
      try { parsed = parse(inputFor(channel_mode, names), record) } catch (error) {
        assertNoLeak(error, 'valid prompt or reaction rejection')
        throw error
      }
      const persona = parsed.personas[1]!
      // Compare booleans so even a failed preservation assertion prints no fake token.
      expect(persona.append_system_prompt_file === names.append_system_prompt_file).toBe(true)
      expect(persona.system_prompt_mode).toBe('none')
      expect(persona.queued_ack_reaction === names.queued_ack_reaction).toBe(true)
      expect(persona.ack_reaction === names.ack_reaction).toBe(true)
      expect(persona.own_settings).toEqual({ append_system_prompt_file: true, system_prompt_mode: true, queued_ack_reaction: true, ack_reaction: true })
      // Mask only this persona's intentionally accepted path and names; everything
      // else, including top-level values and the sibling, remains leak-checked.
      assertNoLeak({ ...parsed, personas: parsed.personas.map((p, index) => index === 1
        ? { ...p, append_system_prompt_file: '<accepted path>', queued_ack_reaction: '<accepted name>', ack_reaction: '<accepted name>' }
        : p) })
    })

    // JSON omits undefined; exercise its defined-own-input boundary directly.
    test.each(contexts)('$channel_mode, record=$record: explicit undefined inherits independently through the resolver', ({ channel_mode, record }) => {
      const input = makePersonaConfigInput({
        channel_mode, append_system_prompt_file: '~/shared.md', system_prompt_mode: 'none',
        queued_ack_reaction: 'server_queue', ack_reaction: 'server_delivery', personas: [
          makePersona({ name: 'legacy', append_system_prompt_file: undefined, system_prompt_mode: undefined, queued_ack_reaction: undefined, ack_reaction: undefined }, dir),
          makePersona({ name: 'queued', append_system_prompt_file: undefined, system_prompt_mode: 'append', queued_ack_reaction: false, ack_reaction: undefined }, dir),
          makePersona({ name: 'delivered', append_system_prompt_file: '~/own.md', system_prompt_mode: undefined, queued_ack_reaction: undefined, ack_reaction: false }, dir),
        ],
      }, dir)
      const parsed = resolvePersonaConfig(input, dir, home, { record })
      expect(parsed.personas.map(p => [p.append_system_prompt_file, p.system_prompt_mode, p.queued_ack_reaction, p.ack_reaction, p.own_settings])).toEqual([
        [join(home, 'shared.md'), 'none', 'server_queue', 'server_delivery', { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: false, ack_reaction: false }],
        [join(home, 'shared.md'), 'append', false, 'server_delivery', { append_system_prompt_file: false, system_prompt_mode: true, queued_ack_reaction: true, ack_reaction: false }],
        [join(home, 'own.md'), 'none', 'server_queue', false, { append_system_prompt_file: true, system_prompt_mode: false, queued_ack_reaction: false, ack_reaction: true }],
      ])
      assertNoLeak(parsed)
    })

    const nonStrings: Array<[string, unknown]> = [
      ['null', null], ['true', true], ['number', 42],
      ['array', [{ nested: fakeToken(BOT_TOKEN_PREFIX, 'setting-array') }]],
      ['object', { nested: { value: fakeToken(APP_TOKEN_PREFIX, 'setting-object') } }],
    ]
    const invalid: Array<[string, unknown]> = [['empty string', ''], ['whitespace only', ' \t\n'], ...nonStrings]
    const invalidMode: Array<[string, unknown]> = [
      ...invalid, ['false', false], ['uppercase', 'NONE'], ['padded', ' append '],
      ['unknown', PLACEHOLDER], ['token-shaped', fakeToken(APP_TOKEN_PREFIX, 'invalid-mode')],
    ]
    const invalidFile: Array<[string, unknown]> = [...nonStrings, ['false', false]]
    test.each(
      contexts.flatMap(context => [
        ...invalidFile.map(([label, value]) => ({ key: 'append_system_prompt_file', label, value, rule: promptRules.append_system_prompt_file })),
        ...invalidMode.map(([label, value]) => ({ key: 'system_prompt_mode', label, value, rule: promptRules.system_prompt_mode })),
        ...REACTION_KEYS.flatMap(key => invalid.map(([label, value]) => ({ key, label, value, rule: `${key} must be a non-empty string or false when set.` }))),
      ].map(row => ({ ...context, ...row }))),
    )(
      '$channel_mode, record=$record: $key as $label rejects the whole configuration with only the safe indexed rule',
      ({ channel_mode, record, key, value, rule }) => {
        const message = rejection(inputFor(channel_mode, { [key]: value }), record)
        expectNamesPersona(message, 'Ops Bot')
        expect(message).toBe(entryError(record, rule))
      },
    )

    const earlierChecks = [
      { label: 'channels shape', overrides: { channels: PLACEHOLDER }, named: 'channels' },
      { label: 'dm shape', overrides: { dm: PLACEHOLDER }, named: 'dm' },
      { label: 'model', overrides: { model: `${LEAK_SENTINEL}\u0000` }, named: 'model' },
      { label: 'reaction_notices', overrides: { reaction_notices: PLACEHOLDER }, named: 'reaction_notices' },
    ]
    test.each(contexts.flatMap(context => earlierChecks.map(row => ({ ...context, ...row }))))(
      '$channel_mode, record=$record: $label keeps precedence over invalid prompts and reactions',
      ({ channel_mode, record, overrides, named }) => {
        const before = rejection(inputFor(channel_mode, overrides), record)
        expect(before).toContain(`${named} `)
        expect(rejection(inputFor(channel_mode, {
          ...overrides, append_system_prompt_file: null, system_prompt_mode: null, queued_ack_reaction: null, ack_reaction: null,
        }), record)).toBe(before)
      },
    )

    test.each(contexts)('$channel_mode, record=$record: file, mode, queued, delivered, channel content, then agent refusal', ({ channel_mode, record }) => {
      for (const agent_delivery of [undefined, null]) {
        const overrides = { agent_delivery, channels: [{ id: MALFORMED_CHANNEL_ID, delivery: 'all' }] }
        const invalidMode = { ...overrides, system_prompt_mode: PLACEHOLDER, queued_ack_reaction: null }
        expect(rejection(inputFor(channel_mode, { ...invalidMode, append_system_prompt_file: [LEAK_SENTINEL] }), record))
          .toBe(entryError(record, promptRules.append_system_prompt_file))
        expect(rejection(inputFor(channel_mode, invalidMode), record)).toBe(entryError(record, promptRules.system_prompt_mode))
        for (const key of REACTION_KEYS) {
          const input = inputFor(channel_mode, { ...overrides, queued_ack_reaction: false, [key]: { value: LEAK_SENTINEL } })
          expect(rejection(input, record)).toBe(entryError(record, `${key} must be a non-empty string or false when set.`))
        }
        expect(rejection(inputFor(channel_mode, { ...overrides, queued_ack_reaction: null, ack_reaction: null }), record))
          .toBe(entryError(record, 'queued_ack_reaction must be a non-empty string or false when set.'))
        const channelError = rejection(inputFor(channel_mode, { ...overrides, queued_ack_reaction: false, ack_reaction: false }), record)
        expect(channelError).toContain('channels[0].id ')
        expect(channelError).not.toContain('agent_delivery')
      }
    })

    test.each(contexts)('$channel_mode, record=$record: resolved-only own_settings cannot be supplied in JSON', ({ channel_mode, record }) => {
      expect(rejection(inputFor(channel_mode, { own_settings: {
        append_system_prompt_file: true, system_prompt_mode: true, queued_ack_reaction: true, ack_reaction: true, value: LEAK_SENTINEL,
      } }), record))
        .toBe(entryError(record, 'unknown field(s) in the persona entry: "own_settings".'))
    })
  })

  describe('persona own-setting keys: the prompt keys and the reaction keys', () => {
    const MODE_NAME = 'Ops Bot'
    const MODE_REF = `personas[0] ${renderPersonaRef(MODE_NAME)}`
    const CHANNEL = SHARED_CHANNEL_IDS.primary
    const DM_ENABLED = 'dm.enabled', DM_CONTACT = 'dm.contact'
    const PROMPT_KEYS = ['append_system_prompt_file', 'system_prompt_mode'] as const
    const REACTION_KEYS = ['queued_ack_reaction', 'ack_reaction'] as const
    const OWN_SETTING_KEYS = [...PROMPT_KEYS, ...REACTION_KEYS] as const
    const BAD_OWN_SETTING = [LEAK_SENTINEL]
    const TOP_PROMPT_FILE = '/nonexistent/prompts/top.md'
    /** A persona entry valid in `mode`, named `MODE_NAME` unless `overrides` names it. */
    const entryIn = (mode: ChannelMode, overrides: Record<string, unknown> = {}) =>
      makePersona({ name: MODE_NAME, ...overrides } as Partial<PersonaInput>, dir)
    const inMode = (mode: ChannelMode, ...entries: unknown[]) => ({ channel_mode: mode, personas: entries })
    /** Every row once per channel mode. */
    const inBothModes = <T extends object>(rows: readonly T[]) => CHANNEL_MODES.flatMap((mode) => rows.map((row) => ({ mode, ...row })))
    const errorIn = (message: string) =>
      `loadPersonaConfig: invalid persona config in "${join(dir, 'config.json')}": Persona config validation error: ${message}`
    /** What `fieldOf` gives for a key the persona does not hold (not one present as undefined). */
    const ABSENT = Symbol('absent')
    const fieldOf = (persona: object, key: string) => (key in persona ? (persona as Record<string, unknown>)[key] : ABSENT)
    const DEFAULTS = { system_prompt_mode: 'append', queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION, ack_reaction: DEFAULT_ACK_REACTION }
    const TOP: { append_system_prompt_file?: string; system_prompt_mode?: string; queued_ack_reaction?: string; ack_reaction?: string } = {
      append_system_prompt_file: TOP_PROMPT_FILE,
      system_prompt_mode: 'none',
      queued_ack_reaction: 'hourglass',
      ack_reaction: 'eyes',
    }
    /** `own_settings` with exactly `keys` own. */
    const ownOnly = (...keys: (typeof OWN_SETTING_KEYS)[number][]) =>
      Object.fromEntries(OWN_SETTING_KEYS.map((key) => [key, keys.includes(key)])) as Record<(typeof OWN_SETTING_KEYS)[number], boolean>
    const otherThan = (key: (typeof REACTION_KEYS)[number]) => REACTION_KEYS.find((k) => k !== key)!

    test.each(inBothModes([
      { key: REACTION_KEYS[0], label: 'absent', value: undefined },
      ...REACTION_KEYS.flatMap((key) => ([
        ['false (Off)', false],
        ['an emoji name', 'eyes'],
        ['a name with surrounding spaces, kept as written', '  eyes  '],
      ] as const).map(([label, value]) => ({ key, label, value }))),
    ]))(
      '$mode mode: $key $label loads; own exactly when set, the other key inherited', ({ mode, key, value }) => {
        const [persona] = load(inMode(mode, entryIn(mode, { [key]: value }))).personas
        const other = otherThan(key)
        expect(persona[key]).toBe(value ?? DEFAULTS[key])
        expect(persona[other]).toBe(DEFAULTS[other])
        expect(persona.own_settings).toStrictEqual(value === undefined ? ownOnly() : ownOnly(key))
      },
    )

    /** Each prompt key's Effective value when neither the persona nor the top level sets it. */
    const PROMPT_DEFAULTS = { append_system_prompt_file: ABSENT, system_prompt_mode: DEFAULTS.system_prompt_mode }
    const otherPromptKey = (key: (typeof PROMPT_KEYS)[number]) => PROMPT_KEYS.find((k) => k !== key)!

    test.each(inBothModes([
      ...([
        ['an absolute path', '/own/p.md'],
        ['a ~ path', '~/own/p.md'],
        ['a relative path', 'own/p.md'],
        ['a path with a .. segment', '/x/../own/p.md'],
        ['an empty string', ''],
      ] as const).map(([label, value]) => ({ key: PROMPT_KEYS[0], label, value })),
      ...(['append', 'none'] as const).map((value) => ({ key: PROMPT_KEYS[1], label: value, value })),
    ]))(
      '$mode mode: $key as $label loads, resolved as the same top-level value; own, the other prompt key inherited', ({ mode, key, value }) => {
        const [persona] = load(inMode(mode, entryIn(mode, { [key]: value }))).personas
        const topLevel = load({ ...inMode(mode, entryIn(mode)), [key]: value })
        expect(persona[key]).toBe(topLevel[key] as string)
        expect(topLevel.personas[0][key]).toBe(topLevel[key] as string)
        expect(fieldOf(persona, otherPromptKey(key))).toBe(PROMPT_DEFAULTS[otherPromptKey(key)])
        expect(persona.own_settings).toStrictEqual(ownOnly(key))
      },
    )

    // A later persona with a quoted name, so the index and the rendering are pinned.
    const REJECTED_NAME = 'Say "hi" Bot'

    /** A top-level value of each prompt key the top-level rule rejects. */
    const TOP_LEVEL_REJECTED = { append_system_prompt_file: 42, system_prompt_mode: PLACEHOLDER }
    /** The top-level rule text for `key`, as a top-level rejection in `mode` reports it. */
    const topLevelRule = (mode: ChannelMode, key: (typeof PROMPT_KEYS)[number]) => {
      const message = loadError({ ...inMode(mode, entryIn(mode)), [key]: TOP_LEVEL_REJECTED[key] })
      expect(message.startsWith(errorIn(''))).toBe(true)
      return message.slice(errorIn('').length)
    }

    test.each(inBothModes([
      ...([
        ['null', null],
        ['a number', 1],
        ['true', true],
        ['false', false],
        ['an array holding the leak sentinel', BAD_OWN_SETTING],
        ['an object holding the leak sentinel', { value: LEAK_SENTINEL }],
      ] as const).map(([label, value]) => ({ key: PROMPT_KEYS[0], label, value })),
      ...([
        ['an unknown word', 'replace'],
        ['the leak sentinel as a word', LEAK_SENTINEL],
        ['an empty string', ''],
        ['a different case', 'APPEND'],
        ['null', null],
        ['a number', 1],
        ['an array holding the leak sentinel', BAD_OWN_SETTING],
        ['an object holding the leak sentinel', { value: LEAK_SENTINEL }],
      ] as const).map(([label, value]) => ({ key: PROMPT_KEYS[1], label, value })),
    ]))(
      '$mode mode: $key as $label is rejected with the top-level rule text, naming the persona and never the value', ({ mode, key, value }) => {
        const input = inMode(mode, entryIn(mode, { name: 'first_bot' }), entryIn(mode, { name: REJECTED_NAME, [key]: value }))
        expect(loadError(input)).toBe(errorIn(`personas[1] ${renderPersonaRef(REJECTED_NAME)}: ${topLevelRule(mode, key)}`))
      },
    )

    test.each(inBothModes(REACTION_KEYS.flatMap((key) => ([
      ['true', true],
      ['null', null],
      ['an empty string', ''],
      ['a whitespace-only string', '   '],
      ['a number', 1],
      ['an array holding the leak sentinel', BAD_OWN_SETTING],
      ['an object holding the leak sentinel', { value: LEAK_SENTINEL }],
    ] as const).map(([label, value]) => ({ key, label, value })))))(
      '$mode mode: $key as $label is rejected with the full message, naming the persona and never the value', ({ mode, key, value }) => {
        const input = inMode(mode, entryIn(mode, { name: 'first_bot' }), entryIn(mode, { name: REJECTED_NAME, [key]: value }))
        expect(loadError(input)).toBe(
          errorIn(`personas[1] ${renderPersonaRef(REJECTED_NAME)}: ${key} must be a non-empty string or false when set.`),
        )
      },
    )

    // Step 2 runs stop_hook_bootstrap, append_system_prompt_file,
    // system_prompt_mode, queued_ack_reaction, ack_reaction, then the section
    // in force; stage 1 comes before all of them. Fungible-only orders are in
    // the fungible check order table.
    const expectReported = (mode: ChannelMode, overrides: Record<string, unknown>, reported: string, absent: string) => {
      const message = loadError(inMode(mode, entryIn(mode, overrides)))
      expect(message).toContain(`${MODE_REF}: ${reported} `)
      expect(message).not.toContain(absent)
      expect(message.split('Persona config validation error: ')).toHaveLength(2)
    }

    test.each(inBothModes([
      ...OWN_SETTING_KEYS.flatMap((key) => [
        { label: `a non-boolean stop_hook_bootstrap before a bad ${key}`, overrides: { stop_hook_bootstrap: PLACEHOLDER }, reported: 'stop_hook_bootstrap', key },
        { label: `an unknown entry key (stage 1) before a bad ${key}`, overrides: { nickname: 'ops' }, reported: 'unknown field(s) in the persona entry:', key },
        { label: `a non-object dm (stage 1) before a bad ${key}`, overrides: { dm: PLACEHOLDER }, reported: 'dm', key },
      ]),
      // Every earlier own-setting key against every later one.
      ...OWN_SETTING_KEYS.flatMap((earlier, i) => OWN_SETTING_KEYS.slice(i + 1).map((key) => ({
        label: `a bad ${earlier} before a bad ${key}`,
        overrides: { [earlier]: BAD_OWN_SETTING },
        reported: earlier,
        key,
      }))),
    ]))('$mode mode, check order: $label', ({ mode, overrides, reported, key }) => {
      expectReported(mode, { ...overrides, [key]: BAD_OWN_SETTING }, reported, `: ${key} `)
    })

    test.each(OWN_SETTING_KEYS.flatMap((key) => ([
      ['a non-array channels (stage 1)', { channels: PLACEHOLDER }, 'channels', `: ${key} `],
      ['a malformed channel ID', { channels: [{ id: 'D0TEST001', delivery: 'all' }] }, key, 'channels[0].id'],
      ['an unsupported delivery', { channels: [{ id: CHANNEL, delivery: PLACEHOLDER }] }, key, 'channels[0].delivery'],
      ['a non-boolean dm.enabled', { dm: { enabled: PLACEHOLDER } }, key, DM_ENABLED],
      ['a malformed dm.contact', { dm: { enabled: true, contact: 'B0TEST001' } }, key, DM_CONTACT],
      ['a malformed permission_prompts', { permission_prompts: PLACEHOLDER }, key, 'permission_prompts'],
      ['the cross-setting rule (no channels, DMs off)', { channels: [], dm: { enabled: false } }, key, DM_ENABLED],
    ] as const).map(([what, overrides, reported, absent]) => ({ key, what, overrides, reported, absent }))))(
      'declarative mode, check order: $what and a bad $key report $reported', ({ key, overrides, reported, absent }) => {
        expectReported('strict', { ...overrides, [key]: BAD_OWN_SETTING }, reported, absent)
      },
    )

    test.each(inBothModes([
      { label: 'top level absent', top: {} as typeof TOP },
      { label: 'top level set', top: TOP },
    ]))('$mode mode, $label: each persona resolves its own values and own_settings independently', ({ mode, top }) => {
      const { system_prompt_mode: promptMode, queued_ack_reaction: queued, ack_reaction: ack } = { ...DEFAULTS, ...top }
      const promptFile = top.append_system_prompt_file ?? ABSENT
      const config = load({
        ...inMode(
          mode,
          entryIn(mode, { name: 'alpha', queued_ack_reaction: false, system_prompt_mode: 'none' }),
          entryIn(mode, { name: 'bravo', ack_reaction: 'bee', append_system_prompt_file: '~/own/bravo.md' }),
          entryIn(mode, { name: 'charlie' }),
          // Own prompt values equal to the top-level ones, when it sets them, are still own.
          entryIn(mode, {
            name: 'delta',
            queued_ack_reaction: 'tada',
            ack_reaction: false,
            append_system_prompt_file: TOP_PROMPT_FILE,
            system_prompt_mode: promptMode,
          }),
        ),
        ...top,
      })
      expect(config.personas.map((p) => [
        p.name,
        fieldOf(p, 'append_system_prompt_file'),
        p.system_prompt_mode,
        p.queued_ack_reaction,
        p.ack_reaction,
        p.own_settings,
      ])).toStrictEqual([
        ['alpha', promptFile, 'none', false, ack, ownOnly('system_prompt_mode', 'queued_ack_reaction')],
        ['bravo', join(home, 'own', 'bravo.md'), promptMode, queued, 'bee', ownOnly('append_system_prompt_file', 'ack_reaction')],
        ['charlie', promptFile, promptMode, queued, ack, ownOnly()],
        ['delta', TOP_PROMPT_FILE, promptMode, 'tada', false, ownOnly(...OWN_SETTING_KEYS)],
      ])
      // The top-level values are not a persona's own, and replySettingsOf reports no reaction.
      expect(config).toMatchObject({ queued_ack_reaction: queued, ack_reaction: ack })
      expect(Object.keys(replySettingsOf(config)).sort()).toEqual(['reply_chunk_limit', 'reply_chunk_mode'])
    })

    test.each(inBothModes([
      { label: 'top level absent', top: {} as typeof TOP },
      { label: 'top level set', top: TOP },
    ]))('$mode mode, $label, no persona own-setting keys: loads to makePersonaConfig, inheriting with own_settings all false', ({ mode, top }) => {
      const overrides = { ...top, channel_mode: mode }
      const config = load(makePersonaConfigInput(overrides, dir))
      const fixture = makePersonaConfig({ ...overrides, mcp_config_path: join(home, '.claude', 'slack-mcp.json') }, dir)
      expect(config).toEqual(fixture)
      expect(config.personas[0]).toMatchObject({ ...DEFAULTS, ...top, own_settings: ownOnly() })
      // toEqual takes a key present as undefined for a missing one.
      for (const persona of [config.personas[0], fixture.personas[0]]) {
        expect(fieldOf(persona, 'append_system_prompt_file')).toBe(top.append_system_prompt_file ?? ABSENT)
      }
    })

    test.each(inBothModes(OWN_SETTING_KEYS.map((key) => ({ key }))))('$mode mode: parsePersonaConfigBytes, record mode and not, accepts the persona own-setting keys and rejects a bad $key as the config path does', ({ mode, key }) => {
      const parse = (input: unknown, record: boolean) =>
        parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), join(dir, 'config.json'), dir, { home, record })
      const good = inMode(mode, entryIn(mode, {
        append_system_prompt_file: '~/own.md',
        system_prompt_mode: 'none',
        queued_ack_reaction: false,
        ack_reaction: 'eyes',
      }))
      const bad = inMode(mode, entryIn(mode, { [key]: BAD_OWN_SETTING }))
      const expected = { config: load(good), message: loadError(bad) }
      for (const record of [true, false]) {
        expect(parse(good, record)).toEqual(expected.config)
        let message: string | undefined
        try {
          parse(bad, record)
        } catch (err) {
          assertNoLeak(err, 'rejection')
          message = (err as Error).message
        }
        expect(message).toBe(expected.message)
      }
    })
  })
})

// ---------------------------------------------------------------------------
// Stat-first read seam helpers (readPersonaConfigBytes' PersonaConfigFs)
// ---------------------------------------------------------------------------

/** A `PersonaConfigFs` op the reader made, with the descriptor it used (none for `open`). */
type ConfigFdCall = {
  op: 'open' | 'fstat' | 'read' | 'close'
  fd?: number
  /** For `read`: the most bytes the reader asked for, and how many the read returned. */
  maxBytes?: number
  returned?: number
}

/**
 * The real configuration-read seam with every call recorded; `overrides`
 * replace an op (a replaced `closeFile` still closes the real descriptor
 * first, so nothing leaks). Returns the seam, the calls and the descriptor
 * the real open returned.
 */
function recordingConfigFs(overrides: Partial<PersonaConfigFs> = {}) {
  const calls: ConfigFdCall[] = []
  let opened: number | undefined
  const fs: Partial<PersonaConfigFs> = {
    openFile: (path) => {
      calls.push({ op: 'open' })
      opened = (overrides.openFile ?? DEFAULT_PERSONA_CONFIG_FS.openFile)(path)
      return opened
    },
    fstatFile: (fd) => {
      calls.push({ op: 'fstat', fd })
      return (overrides.fstatFile ?? DEFAULT_PERSONA_CONFIG_FS.fstatFile)(fd)
    },
    readFileFd: (fd, maxBytes) => {
      const call: ConfigFdCall = { op: 'read', fd, maxBytes }
      calls.push(call)
      const bytes = (overrides.readFileFd ?? DEFAULT_PERSONA_CONFIG_FS.readFileFd)(fd, maxBytes)
      call.returned = bytes.length
      return bytes
    },
    closeFile: (fd) => {
      calls.push({ op: 'close', fd })
      DEFAULT_PERSONA_CONFIG_FS.closeFile(fd)
      overrides.closeFile?.(fd)
    },
  }
  return { fs, calls, opened: () => opened }
}

/** An operation that throws an errno-style error with `code`. */
function configFsFailsWith(code: string): () => never {
  return () => {
    throw Object.assign(new Error(sentinelInMessage('config-io')), { code })
  }
}

/** An injected `fstatFile` for a FIFO, socket or device: neither a file nor a directory. */
const NOT_REGULAR_STATS = () => ({ isFile: () => false, isDirectory: () => false })

/**
 * Run `body` in a child `bun` with `config` bound to src/config.ts, bounded at
 * 10 s: a blocking open or read of a FIFO with no writer never returns, so
 * in-process it would hang the whole suite instead of failing the test.
 * `body` prints one JSON line; returns the child and that line parsed.
 * The child is Bun by absolute path (`process.execPath`) with its `env` a
 * direct `hostSafeChildEnv` call: the test's
 * temp `home` as HOME, no tool (so `PATH` names no directory) and a state dir
 * under `home` as `SLACK_STATE_DIR`; nothing else comes from `process.env`.
 */
function runConfigChild(body: string, home: string) {
  const modulePath = join(import.meta.dir, '..', 'src', 'config.ts')
  const script = `const config = await import(${JSON.stringify(modulePath)})\n${body}`
  const child = spawnSync(process.execPath, ['-e', script], {
    timeout: 10_000,
    encoding: 'utf-8',
    env: hostSafeChildEnv(home, { tools: [], extras: { SLACK_STATE_DIR: join(home, 'state') } }),
  })
  return { child, out: child.signal === null && child.stdout.trim() !== '' ? JSON.parse(child.stdout.trim()) : undefined }
}

/** Child-script source for a seam over `config.DEFAULT_PERSONA_CONFIG_FS` that records op names into `ops`. */
const CHILD_RECORDING_FS = `
  const d = config.DEFAULT_PERSONA_CONFIG_FS
  const ops = []
  const fs = {
    openFile: (p) => (ops.push('open'), d.openFile(p)),
    fstatFile: (fd) => (ops.push('fstat'), d.fstatFile(fd)),
    readFileFd: (fd, maxBytes) => (ops.push('read'), d.readFileFd(fd, maxBytes)),
    closeFile: (fd) => (ops.push('close'), d.closeFile(fd)),
  }
`

// ---------------------------------------------------------------------------
// describeUnknownKeys: only plain setting
// names are echoed. Pure; the loader's use of it is in `unknown keys` above.
// ---------------------------------------------------------------------------

describe('describeUnknownKeys', () => {
  const ONE = '1 field whose name is not shown (it is not a plain setting name, so it could be a pasted secret)'
  const many = (n: number) => `${n} fields whose names are not shown (they are not plain setting names, so they could be pasted secrets)`

  // Rows: label, the one unknown key, whether it is echoed.
  test.each<[string, string, boolean]>([
    ['a typo of a setting is echoed', 'chanels', true],
    ['letters and underscores are echoed', 'extra_Setting', true],
    ['one underscore (the shortest name) is echoed', '_', true],
    ['48 letters (the longest name) are echoed', 'a'.repeat(48), true],
    ['49 letters are counted, not shown', 'a'.repeat(49), false],
    ['the empty name is counted, not shown', '', false],
    ['a name with a digit is counted, not shown', 'chanels2', false],
    ['a name with a dash is counted, not shown', 'bot-token', false],
    ['a name with a dot is counted, not shown', 'dm.enabled', false],
    ['a ghp_-style token with digits is counted, not shown', fakeToken('ghp_'), false],
    ['an xoxb- token is counted, not shown', fakeToken(BOT_TOKEN_PREFIX), false],
  ])('%s', (_label, key, echoed) => {
    const described = describeUnknownKeys([key])
    expect(described).toBe(echoed ? JSON.stringify(key) : ONE)
    assertNoLeak(described)
  })

  test.each<[string, string[], string]>([
    ['all echoable, JSON-quoted in order', ['chanels', 'extra'], '"chanels", "extra"'],
    ['all hidden, counted', [fakeToken(BOT_TOKEN_PREFIX), fakeToken(APP_TOKEN_PREFIX)], many(2)],
    [
      'mixed: the echoable names in order, then the hidden count',
      [fakeToken(BOT_TOKEN_PREFIX), 'chanels', 'x'.repeat(49), 'extra', fakeToken('ghp_')],
      `"chanels", "extra", plus ${many(3)}`,
    ],
    ['one echoable and one hidden', ['chanels', fakeToken(APP_TOKEN_PREFIX)], `"chanels", plus ${ONE}`],
  ])('%s', (_label, keys, expected) => {
    const described = describeUnknownKeys(keys)
    expect(described).toBe(expected)
    assertNoLeak(described)
  })
})

// ---------------------------------------------------------------------------
// personaKeysPrefixRelated / suggestNonPrefixingName (follow-up)
// ---------------------------------------------------------------------------

describe('personaKeysPrefixRelated (follow-up)', () => {
  test.each([
    ['dev', 'dev_2', true],
    ['dev_2', 'dev', true],
    ['team', 'team_admin', true],
    ['dev_2', 'dev_20', true],
    ['dev', 'dev', true],
    ['dev_a', 'dev_b', false],
    ['alpha', 'beta', false],
    ['ops_bot_1a2b3c4d', 'ops_bot_5e6f7a8b', false],
  ])('%s and %s: %p, in either order', (a, b, related) => {
    expect(personaKeysPrefixRelated(a, b)).toBe(related)
    expect(personaKeysPrefixRelated(b, a)).toBe(related)
  })
})

describe('suggestNonPrefixingName (follow-up)', () => {
  /** Persona name-and-key pairs for in-form names, each its own key. */
  const inForm = (...names: string[]) => names.map((name) => ({ name, key: personaKey(name) }))

  test.each([
    ['dev beside dev_2', 'dev', inForm('dev_2'), 'dev_main'],
    ['team beside the other team_ keys', 'team', inForm('general', 'team_admin', 'team_support'), 'team_main'],
    ['a key that starts with <key>_main moves to _main_2', 'dev', inForm('dev_2', 'dev_main_x'), 'dev_main_2'],
    ['keys starting with <key>_main and <key>_main_2 move to _main_3', 'dev', inForm('dev_2', 'dev_main_x', 'dev_main_2x'), 'dev_main_3'],
    ['a hashed key beside it', 'dev', [{ name: 'Dev Bot', key: personaKey('Dev Bot') }], 'dev_main'],
  ])('%s: %s becomes %p', (_label, key, others, expected) => {
    const suggestion = suggestNonPrefixingName(key, others)
    expect(suggestion).toBe(expected)
    for (const other of others) expect(personaKeysPrefixRelated(personaKey(suggestion!), other.key)).toBe(false)
  })

  test.each([
    ['another key is a proper prefix of it', 'dev', inForm('d')],
    ['another key is <key>_main', 'dev', inForm('dev_main')],
    ['another key is <key>_', 'dev', inForm('dev_')],
  ])('undefined when %s: every candidate starts with that key', (_label, key, others) => {
    expect(suggestNonPrefixingName(key, others)).toBeUndefined()
  })

  test('a candidate over 40 characters is checked by its derived key, and one whose key is another persona\'s name is skipped', () => {
    const key = 'a'.repeat(38)
    const first = `${key}_main`
    // Over 40 characters, so not its own key: it gets a derived key.
    expect(personaKey(first)).not.toBe(first)
    expect(suggestNonPrefixingName(key, [])).toBe(first)
    // A persona named by that derived key: its own key is not prefix-related
    // to it, so only the name check skips the first candidate.
    const named = { name: personaKey(first), key: personaKey(personaKey(first)) }
    expect(personaKeysPrefixRelated(personaKey(first), named.key)).toBe(false)
    expect(suggestNonPrefixingName(key, [named])).toBe(`${key}_main_2`)
  })

  test("never proposes a name equal to another persona's key", () => {
    const key = 'a'.repeat(38)
    const first = `${key}_main`
    // A key that is the first candidate as written (not its derived key), so no prefix relation catches it.
    const other = { name: 'other', key: first }
    expect(personaKeysPrefixRelated(personaKey(first), other.key)).toBe(false)
    expect(suggestNonPrefixingName(key, [other])).toBe(`${key}_main_2`)
  })
})

// ---------------------------------------------------------------------------
// credentialsFilesToProtect
// ---------------------------------------------------------------------------

describe('credentialsFilesToProtect', () => {
  let dir: string
  let home: string
  let lines: string[]
  const originalConsole = { error: console.error, warn: console.warn, log: console.log }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'protect-config-'))
    home = mkdtempSync(join(tmpdir(), 'protect-home-'))
    lines = []
    const capture = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    console.error = capture
    console.warn = capture
    console.log = capture
  })

  afterEach(() => {
    Object.assign(console, originalConsole)
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  /** The applied personas: one default persona whose credentials file exists under `dir`. */
  function appliedPersonas() {
    const personas = makePersonaConfig({}, dir).personas
    writeCredentialsFile(dir, relative(dir, personas[0].credentials_file))
    return personas
  }

  /** Build the list; every result and captured line must pass `assertNoLeak`. */
  function build(applied: ReturnType<typeof appliedPersonas>, configPath: string): string[] {
    const list = credentialsFilesToProtect(applied, configPath, home)
    assertNoLeak({ list, lines })
    return list
  }

  /** A current config file (file form) naming `credentials_file` for its one persona. */
  const writeCurrent = (credentialsFile: string, persona: Partial<PersonaInput> = {}) =>
    writeConfigFile(dir, makePersonaConfigInput({
      personas: [makePersona({ name: 'current_bot', credentials_file: credentialsFile, ...persona }, dir)],
    }, dir))

  test('holds the applied personas\' paths and the paths the current config file names', () => {
    const applied = appliedPersonas()
    const current = writeCredentialsFile(dir, 'current/credentials.json')
    expect(build(applied, writeCurrent(current))).toEqual([applied[0].credentials_file, current])
  })

  test('a path named only by the current config file is listed with no applied personas', () => {
    const current = writeCredentialsFile(dir, 'current/credentials.json')
    expect(build([], writeCurrent(current))).toEqual([current])
  })

  test('~ in the config path and in credentials_file expands under the injected home, never the OS home', () => {
    writeConfigFile(home, makePersonaConfigInput({
      personas: [makePersona({ credentials_file: '~/creds/credentials.json' }, dir)],
    }, dir))
    const list = build([], '~/config.json')
    expect(list).toEqual([join(home, 'creds', 'credentials.json')])
    expect(list).not.toContain(join(homedir(), 'creds', 'credentials.json'))
  })

  test('a current file that fails persona validation still contributes its credentials_file', () => {
    const current = join(dir, 'current', 'credentials.json')
    const path = writeCurrent(current, { working_directory: undefined })
    let rejection: unknown
    try {
      loadPersonaConfig(path, home)
    } catch (err) {
      rejection = err
    }
    expect(rejection).toBeInstanceOf(Error)
    assertNoLeak(rejection, 'rejection')
    expect(build([], path)).toEqual([current])
  })

  test.each([
    ['a missing file', () => join(dir, 'absent.json')],
    // A directory: reading it fails on every platform and as root.
    ['an unreadable file', () => { mkdirSync(join(dir, 'unreadable.json')); return join(dir, 'unreadable.json') }],
    ['invalid JSON', () => {
      const path = join(dir, 'config.json')
      writeFileSync(path, `{ "personas": [ { "credentials_file": "${fakeToken(BOT_TOKEN_PREFIX)}" `, 'utf-8')
      return path
    }],
    ['a route-shaped file', () => writeConfigFile(dir, { routes: { [SHARED_CHANNEL_IDS.primary]: { cwd: join(dir, 'work') } } })],
    ['a non-array personas', () => writeConfigFile(dir, { personas: { credentials_file: join(dir, 'x.json') } })],
    ['a non-string credentials_file', () => writeConfigFile(dir, { personas: [{ name: 'x', credentials_file: 42 }] })],
    ['a JSON null', () => writeConfigFile(dir, null)],
  ])('%s yields only the applied personas\' paths, without throwing', (_label, setup) => {
    const applied = appliedPersonas()
    expect(build(applied, setup())).toEqual([applied[0].credentials_file])
  })

  // The current file is read through readPersonaConfigBytes' stat-first rule:
  // a config.json that is not a regular file is never read and contributes
  // nothing, and the descriptor is closed.
  // Rows: label, arrange, whether the current file's path is listed, ops made after the open.
  test.each<[string, () => { path: string; overrides: Partial<PersonaConfigFs> }, boolean, ConfigFdCall['op'][]]>([
    ['a regular file, read through the injected seam', () => ({ path: writeCurrent(join(dir, 'current', 'credentials.json')), overrides: {} }),
      true, ['fstat', 'read', 'fstat', 'close']],
    ['a non-regular file, as the injected fstatFile reports it', () => ({
      path: writeCurrent(join(dir, 'current', 'credentials.json')),
      overrides: { fstatFile: NOT_REGULAR_STATS },
    }), false, ['fstat', 'close']],
    ['a symlink to /dev/zero (real character device)', () => {
      symlinkSync('/dev/zero', join(dir, 'config.json'))
      return { path: join(dir, 'config.json'), overrides: {} }
    }, false, ['fstat', 'close']],
    ['a read that fails with EIO (injected)', () => ({
      path: writeCurrent(join(dir, 'current', 'credentials.json')),
      overrides: { readFileFd: configFsFailsWith('EIO') },
    }), false, ['fstat', 'read', 'close']],
  ])('%s: opened once, closed, and only a regular file read contributes its paths', (_label, arrange, contributes, afterOpen) => {
    const applied = appliedPersonas()
    const { path, overrides } = arrange()
    const { fs, calls, opened } = recordingConfigFs(overrides)

    const list = credentialsFilesToProtect(applied, path, home, fs)

    assertNoLeak({ list, lines }, 'protect')
    expect(list).toEqual(contributes
      ? [applied[0].credentials_file, join(dir, 'current', 'credentials.json')]
      : [applied[0].credentials_file])
    expect(calls.map((c) => c.op)).toEqual(['open', ...afterOpen])
    expect(calls.slice(1).every((c) => c.fd === opened())).toBe(true)
    expect(() => fstatSync(opened()!)).toThrow()
    expect(lines).toEqual([])
  })

  // Complete config reads still protect credentials paths after the old cap.
  // Invalid pending input carries sentinel-bearing padding; valid input uses
  // leading whitespace so the padding itself introduces no schema error.
  /** A config.json over 3 × 64 KiB whose one persona names `credentialsFile` after the padding. */
  function writeOversizedCurrent(credentialsFile: string, invalid = true): string {
    const unit = `${fakeToken(BOT_TOKEN_PREFIX, 'padding')} `
    const padding = unit.repeat(Math.ceil((3 * MAX_RELOAD_FILE_BYTES) / unit.length) + 1)
    const path = writeConfigFile(dir, {
      ...(invalid ? { notes: padding } : {}),
      ...makePersonaConfigInput({ personas: [makePersona({ name: 'current_bot', credentials_file: credentialsFile }, dir)] }, dir),
    })
    if (!invalid) writeFileSync(path, ' '.repeat(padding.length) + readFileSync(path, 'utf8'))
    expect(statSync(path).size).toBeGreaterThan(3 * MAX_RELOAD_FILE_BYTES)
    expect(readFileSync(path, 'utf-8').indexOf(credentialsFile)).toBeGreaterThan(MAX_RELOAD_FILE_BYTES + 1)
    return path
  }

  test.each([false, true])('large pending config (invalid=%s) protects every named credential path while a bounded control read still refuses EFBIG', invalid => {
    const applied = appliedPersonas()
    // Outside the state directory, so only the list can refuse it.
    const named = writeCredentialsFile(dir, 'outside/credentials.json')
    const path = writeOversizedCurrent(named, invalid)
    if (invalid) expect(() => loadPersonaConfig(path, home)).toThrow()
    else expect(loadPersonaConfig(path, home).personas[0]!.credentials_file).toBe(named)
    const { fs, calls, opened } = recordingConfigFs()

    const list = credentialsFilesToProtect(applied, path, home, fs)

    assertNoLeak({ list, lines }, 'protect')
    expect(list).toEqual([applied[0].credentials_file, named])
    expect(calls.map((c) => c.op)).toEqual(['open', 'fstat', 'read', 'fstat', 'close'])
    expect(calls.find((c) => c.op === 'read')).toMatchObject({ maxBytes: Infinity, returned: statSync(path).size })
    expect(() => fstatSync(opened()!)).toThrow()
    expect(lines).toEqual([])

    const stateDir = join(dir, 'state')
    const inboxDir = join(stateDir, 'inbox')
    expect(() => assertSendable(named, stateDir, inboxDir, list)).toThrow(`Blocked: cannot send ${named} — it is a persona credentials file.`)
    expect(() => assertSendable(named, stateDir, inboxDir, [applied[0].credentials_file])).not.toThrow()

    // Callers with an independent bound still enforce it.
    let refused: unknown
    try {
      readPersonaConfigBytes(path, undefined, { uncapped: false })
    } catch (err) {
      refused = err
    }
    assertNoLeak(refused, 'capped read')
    expect(refused).toBeInstanceOf(PersonaConfigReadError)
    expect((refused as PersonaConfigReadError).code).toBe('EFBIG')
  })

  // Uncapped is not unchecked: stat-first still refuses a config.json that is
  // not a regular file before any read, so it contributes nothing and nothing throws.
  test.each<[string, () => { path: string; overrides: Partial<PersonaConfigFs> }]>([
    ['an oversized file reported as a FIFO by the injected fstatFile', () => ({
      path: writeOversizedCurrent(join(dir, 'current', 'credentials.json')),
      overrides: { fstatFile: NOT_REGULAR_STATS },
    })],
    ['a real directory', () => {
      mkdirSync(join(dir, 'config.json'))
      return { path: join(dir, 'config.json'), overrides: {} }
    }],
  ])('%s at the config path: never read, only the applied paths, no throw', (_label, arrange) => {
    const applied = appliedPersonas()
    const { path, overrides } = arrange()
    const { fs, calls, opened } = recordingConfigFs(overrides)

    const list = credentialsFilesToProtect(applied, path, home, fs)

    assertNoLeak({ list, lines }, 'protect')
    expect(list).toEqual([applied[0].credentials_file])
    expect(calls.map((c) => c.op)).toEqual(['open', 'fstat', 'close'])
    expect(() => fstatSync(opened()!)).toThrow()
    expect(lines).toEqual([])
  })

  test.skipIf(!mkfifoAvailable())('a real FIFO config.json with no writer: returns the applied paths at once, never read, descriptor closed (child process, 10 s bound; skipped where mkfifo is unavailable)', () => {
    const path = join(dir, 'config.json')
    makeFifo(path)
    const applied = [{ credentials_file: join(dir, 'applied', 'credentials.json') }]

    const { child, out } = runConfigChild(`${CHILD_RECORDING_FS}
      const list = config.credentialsFilesToProtect(${JSON.stringify(applied)}, ${JSON.stringify(path)}, ${JSON.stringify(home)}, fs)
      console.log(JSON.stringify({ list, ops }))
    `, home)

    assertNoLeak({ stdout: child.stdout, stderr: child.stderr }, 'child')
    expect(child.signal).toBeNull()
    expect(out).toEqual({ list: [applied[0].credentials_file], ops: ['open', 'fstat', 'close'] })
  }, 15_000)
})

// ---------------------------------------------------------------------------
// referencedCredentialsPaths: the extraction both
// credentialsFilesToProtect and the reload fingerprint use. Its ~ expansion,
// validation tolerance and the failure shapes shared with the file guard are
// covered through credentialsFilesToProtect above; these cases are its own.
// Pure: no file is read or written.
// ---------------------------------------------------------------------------

describe('referencedCredentialsPaths', () => {
  // An injected home that exists nowhere: expansion is string work only.
  const home = '/nonexistent-home-for-test'

  const configText = (personas: unknown): string => JSON.stringify({ personas })

  test('returns each credentials_file in declaration order, duplicates kept, from bytes or text alike', () => {
    const text = configText([
      { name: 'beta', credentials_file: '/creds/beta.json' },
      { name: 'alpha', credentials_file: '/creds/alpha.json' },
      { name: 'gamma', credentials_file: '/creds/beta.json' },
    ])

    const fromText = referencedCredentialsPaths(text, home)
    const fromBytes = referencedCredentialsPaths(new TextEncoder().encode(text), home)

    expect(fromText).toEqual(['/creds/beta.json', '/creds/alpha.json', '/creds/beta.json'])
    expect(fromBytes).toEqual(fromText)
  })

  test('relative and ~user paths are made absolute as written; entries without a usable credentials_file are skipped', () => {
    const list = referencedCredentialsPaths(configText([
      { credentials_file: '~other/b.json' },
      { credentials_file: 'rel/c.json' },
      { credentials_file: '/abs/../abs/d.json' },
      { credentials_file: '' },
      { credentials_file: ['/creds/array.json'] },
      null,
      '/creds/string-entry.json',
    ]), home)

    expect(list).toEqual([resolve('~other/b.json'), resolve('rel/c.json'), '/abs/d.json'])
  })

  test.each<[string, string | Uint8Array]>([
    ['a top-level array', JSON.stringify([{ credentials_file: '/creds/a.json' }])],
    ['a top-level string', JSON.stringify('/creds/a.json')],
    ['bytes that are not UTF-8', new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])],
  ])('%s yields no paths, without throwing', (_label, input) => {
    let list: string[] | undefined
    let error: unknown
    try {
      list = referencedCredentialsPaths(input, home)
    } catch (err) {
      error = err
    }

    expect(error).toBeUndefined()
    expect(list).toEqual([])
    assertNoLeak({ list, error })
  })
})

// ---------------------------------------------------------------------------
// Server config path
// ---------------------------------------------------------------------------

/** Environment variables this block changes; restored after every test. */
const START_ENV_KEYS = ['SLACK_STATE_DIR', 'XDG_CONFIG_HOME'] as const

/** Save the variables in `START_ENV_KEYS` and return a restore function. */
function saveStartEnv(): () => void {
  const saved = START_ENV_KEYS.map((key) => [key, process.env[key]] as const)
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('resolveServerConfigPath / resolveServerStateDir', () => {
  let dir: string
  let home: string
  let restoreEnv: () => void

  beforeEach(() => {
    restoreEnv = saveStartEnv()
    dir = mkdtempSync(join(tmpdir(), 'server-path-'))
    home = mkdtempSync(join(tmpdir(), 'server-path-home-'))
  })

  afterEach(() => {
    restoreEnv()
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  test('SLACK_STATE_DIR set to a directory gives <that dir>/config.json, whatever the home', () => {
    const env = { SLACK_STATE_DIR: dir }
    expect(resolveServerStateDir(home, env)).toBe(dir)
    expect(resolveServerConfigPath(home, env)).toBe(join(dir, 'config.json'))
  })

  test('a relative SLACK_STATE_DIR is made absolute against the working directory', () => {
    const path = resolveServerConfigPath(home, { SLACK_STATE_DIR: join('rel', 'state') })
    expect(path).toBe(join(process.cwd(), 'rel', 'state', 'config.json'))
  })

  // the default sits outside ~/.claude, where Claude Code asks before every write.
  test.each([
    ['SLACK_STATE_DIR unset', {}],
    ['SLACK_STATE_DIR empty', { SLACK_STATE_DIR: '' }],
  ])('%s gives <home>/.config/claude-slack-channel-bots/config.json under the injected home, outside ~/.claude', (_label, env) => {
    expect(resolveServerStateDir(home, env)).toBe(join(home, '.config', 'claude-slack-channel-bots'))
    expect(resolveServerConfigPath(home, env)).toBe(join(home, '.config', 'claude-slack-channel-bots', 'config.json'))
    expect(resolveServerStateDir(home, env).startsWith(join(home, '.claude'))).toBe(false)
  })

  test.each<[string, NodeJS.ProcessEnv, string]>([
    ['SLACK_STATE_DIR unset: an absolute XDG_CONFIG_HOME is honoured', { XDG_CONFIG_HOME: '/xdg/conf' }, '/xdg/conf/claude-slack-channel-bots'],
    ['SLACK_STATE_DIR unset: an empty XDG_CONFIG_HOME is ignored', { XDG_CONFIG_HOME: '' }, '$HOME/.config/claude-slack-channel-bots'],
    ['SLACK_STATE_DIR unset: a relative XDG_CONFIG_HOME is ignored', { XDG_CONFIG_HOME: 'rel/conf' }, '$HOME/.config/claude-slack-channel-bots'],
    ['SLACK_STATE_DIR wins over XDG_CONFIG_HOME', { SLACK_STATE_DIR: '/srv/state', XDG_CONFIG_HOME: '/xdg/conf' }, '/srv/state'],
  ])('%s', (_label, env, expected) => {
    expect(resolveServerStateDir(home, env)).toBe(expected.replace('$HOME', home))
    expect(resolveServerConfigPath(home, env)).toBe(join(expected.replace('$HOME', home), 'config.json'))
  })

  test('process.env is read at call time: changing SLACK_STATE_DIR between calls changes the result', () => {
    const first = join(dir, 'first')
    const second = join(dir, 'second')
    process.env['SLACK_STATE_DIR'] = first
    expect(resolveServerConfigPath(home)).toBe(join(first, 'config.json'))
    process.env['SLACK_STATE_DIR'] = second
    expect(resolveServerConfigPath(home)).toBe(join(second, 'config.json'))
    delete process.env['SLACK_STATE_DIR']
    delete process.env['XDG_CONFIG_HOME']
    expect(resolveServerConfigPath(home)).toBe(join(home, '.config', 'claude-slack-channel-bots', 'config.json'))
    process.env['XDG_CONFIG_HOME'] = join(dir, 'xdg')
    expect(resolveServerConfigPath(home)).toBe(join(dir, 'xdg', 'claude-slack-channel-bots', 'config.json'))
  })
})


// ---------------------------------------------------------------------------
// Start-path primitives (record-start part):
// readPersonaConfigBytes, configFileReadFailureMessage and
// parsePersonaConfigBytes. Which file a start runs, and what it logs, is
// covered in tests/reload.test.ts.
// ---------------------------------------------------------------------------

describe('start-path primitives', () => {
  let dir: string
  let home: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'config-bytes-'))
    home = mkdtempSync(join(tmpdir(), 'config-bytes-home-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  /** Call `fn`, expecting a throw; returns the error after `assertNoLeak`. */
  function thrown(fn: () => unknown): Error {
    try {
      fn()
    } catch (err) {
      assertNoLeak(err, 'rejection')
      return err as Error
    }
    throw new Error('expected a throw')
  }

  describe('readPersonaConfigBytes and configFileReadFailureMessage', () => {
    const requiredMessage = (path: string, what: string) =>
      `The configuration file "${path}" ${what}. The server requires the configuration file to start.`

    test('returns the file\'s exact bytes, a byte order mark and invalid UTF-8 included', () => {
      const path = join(dir, 'config.json')
      const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}'), Buffer.from([0xff, 0x0a])])
      writeFileSync(path, bytes)
      const read = readPersonaConfigBytes(path)
      assertNoLeak(read, 'bytes')
      expect(read.equals(bytes)).toBe(true)
    })

    test.each([
      { label: 'a missing file', code: 'ENOENT', what: 'does not exist', setup: () => join(dir, 'config.json') },
      {
        label: 'a path under a regular file',
        code: 'ENOTDIR',
        what: 'does not exist',
        setup: () => {
          writeFileSync(join(dir, 'not-a-dir'), '', 'utf-8')
          return join(dir, 'not-a-dir', 'config.json')
        },
      },
      // A directory fails to read on every platform and as root.
      {
        label: 'a directory',
        code: 'EISDIR',
        what: 'cannot be read (EISDIR)',
        setup: () => {
          mkdirSync(join(dir, 'config.json'))
          return join(dir, 'config.json')
        },
      },
    ])('$label throws a PersonaConfigReadError with $code; the start message names the path and says "$what"', ({ setup, code, what }) => {
      const path = setup()
      const err = thrown(() => readPersonaConfigBytes(path))
      const startMessage = configFileReadFailureMessage(path, code)
      assertNoLeak({ err, startMessage }, 'read failure')
      expect(err).toBeInstanceOf(PersonaConfigReadError)
      expect((err as PersonaConfigReadError).code).toBe(code)
      expect(err.message).toContain(path)
      expect(isMissingConfigCode(code)).toBe(what === 'does not exist')
      expect(startMessage).toBe(requiredMessage(path, what))
    })

    test('a read error with no errno code is "cannot be read" with no code, and not a missing file', () => {
      const path = join(dir, 'config.json')
      const startMessage = configFileReadFailureMessage(path, undefined)
      assertNoLeak(startMessage, 'start message')
      expect(isMissingConfigCode(undefined)).toBe(false)
      expect(startMessage).toBe(requiredMessage(path, 'cannot be read'))
    })
  })

  // Stat-first (with the FIFO carry): the file is opened once,
  // read-only and non-blocking, its descriptor is stat'ed, only a regular file
  // is read through that same descriptor, and the descriptor is always closed.
  describe('readPersonaConfigBytes: opened once, checked, read and closed through its descriptor', () => {
    const exactMessage = (path: string, cause: string) => `loadPersonaConfig: cannot read persona config at "${path}": ${cause}`
    const CONTENT = '{ "personas": [] }\n'

    type Row = {
      label: string
      arrange: (path: string) => Partial<PersonaConfigFs>
      /** The error code, or `'ok'` when the file's bytes are returned. */
      code: string
      /** The exact message's cause, for an error row. */
      cause?: string
      afterOpen: ConfigFdCall['op'][]
    }
    test.each<Row>([
      { label: 'a regular file', arrange: (p) => (writeFileSync(p, CONTENT), {}), code: 'ok', afterOpen: ['fstat', 'read', 'fstat', 'close'] },
      {
        label: 'a symlink to a regular file (followed, read)',
        arrange: (p) => (writeFileSync(join(dir, 'target.json'), CONTENT), symlinkSync(join(dir, 'target.json'), p), {}),
        code: 'ok',
        afterOpen: ['fstat', 'read', 'fstat', 'close'],
      },
      {
        label: 'a directory (real)',
        arrange: (p) => (mkdirSync(p), {}),
        code: 'EISDIR',
        cause: 'it is a directory',
        afterOpen: ['fstat', 'close'],
      },
      {
        label: 'a symlink to /dev/zero (real character device)',
        arrange: (p) => (symlinkSync('/dev/zero', p), {}),
        code: CONFIG_NOT_REGULAR_FILE_CODE,
        cause: 'it is not a regular file',
        afterOpen: ['fstat', 'close'],
      },
      {
        label: 'a FIFO, as the injected fstatFile reports it',
        arrange: (p) => (writeFileSync(p, CONTENT), { fstatFile: NOT_REGULAR_STATS }),
        code: CONFIG_NOT_REGULAR_FILE_CODE,
        cause: 'it is not a regular file',
        afterOpen: ['fstat', 'close'],
      },
      {
        label: 'fstat fails with EIO (injected)',
        arrange: (p) => (writeFileSync(p, CONTENT), { fstatFile: configFsFailsWith('EIO') }),
        code: 'EIO',
        cause: 'file operation failed (EIO)',
        afterOpen: ['fstat', 'close'],
      },
      {
        label: 'the read fails with EIO (injected)',
        arrange: (p) => (writeFileSync(p, CONTENT), { readFileFd: configFsFailsWith('EIO') }),
        code: 'EIO',
        cause: 'file operation failed (EIO)',
        afterOpen: ['fstat', 'read', 'close'],
      },
      {
        label: 'post-read fstat fails with EIO: classified without file or error content',
        arrange: (p) => {
          writeFileSync(p, CONTENT)
          let stats = 0
          return { fstatFile: fd => ++stats === 1 ? fstatSync(fd) : configFsFailsWith('EIO')() }
        },
        code: 'EIO',
        cause: 'file operation failed (EIO)',
        afterOpen: ['fstat', 'read', 'fstat', 'close'],
      },
      {
        label: 'closing throws (injected): ignored, the bytes stand',
        arrange: (p) => (writeFileSync(p, CONTENT), { closeFile: configFsFailsWith('EIO') }),
        code: 'ok',
        afterOpen: ['fstat', 'read', 'fstat', 'close'],
      },
      {
        label: 'closing throws after a refused non-regular file (injected): ignored, the refusal stands',
        arrange: (p) => (writeFileSync(p, CONTENT), { fstatFile: NOT_REGULAR_STATS, closeFile: configFsFailsWith('EBADF') }),
        code: CONFIG_NOT_REGULAR_FILE_CODE,
        cause: 'it is not a regular file',
        afterOpen: ['fstat', 'close'],
      },
    ])('$label', ({ arrange, code, cause, afterOpen }) => {
      const path = join(dir, 'config.json')
      const { fs, calls, opened } = recordingConfigFs(arrange(path))

      if (code === 'ok') {
        const bytes = readPersonaConfigBytes(path, fs)
        assertNoLeak(bytes, 'bytes')
        expect(bytes.toString('utf-8')).toBe(CONTENT)
      } else {
        const err = thrown(() => readPersonaConfigBytes(path, fs))
        const startMessage = configFileReadFailureMessage(path, (err as PersonaConfigReadError).code)
        assertNoLeak({ err, startMessage }, 'read failure')
        expect(err).toBeInstanceOf(PersonaConfigReadError)
        expect((err as PersonaConfigReadError).code).toBe(code)
        expect(err.message).toBe(exactMessage(path, cause!))
        expect(isMissingConfigCode(code)).toBe(false)
        expect(startMessage).toBe(`The configuration file "${path}" cannot be read (${code}). The server requires the configuration file to start.`)
      }
      // Opened once; every later op used that descriptor; closed exactly once, last, for real.
      expect(calls.map((c) => c.op)).toEqual(['open', ...afterOpen])
      expect(calls.slice(1).every((c) => c.fd === opened())).toBe(true)
      expect(() => fstatSync(opened()!)).toThrow()
    })

    test('the start message for a non-regular file is exact', () => {
      const path = join(dir, 'config.json')
      const startMessage = configFileReadFailureMessage(path, CONFIG_NOT_REGULAR_FILE_CODE)
      assertNoLeak(startMessage, 'start message')
      expect(CONFIG_NOT_REGULAR_FILE_CODE).toBe('not a regular file')
      expect(isMissingConfigCode(CONFIG_NOT_REGULAR_FILE_CODE)).toBe(false)
      expect(startMessage).toBe(`The configuration file "${path}" cannot be read (not a regular file). The server requires the configuration file to start.`)
    })

    test.each([
      ['missing (real)', 'ENOENT'],
      ['open denied with EACCES (injected)', 'EACCES'],
      ['open fails with EIO (injected)', 'EIO'],
    ])('a failed open (%s): nothing to stat, read or close', (_label, code) => {
      const path = join(dir, 'config.json')
      if (code !== 'ENOENT') writeFileSync(path, CONTENT)
      const { fs, calls } = recordingConfigFs(code === 'ENOENT' ? {} : { openFile: configFsFailsWith(code) })

      const err = thrown(() => readPersonaConfigBytes(path, fs))

      assertNoLeak(err, 'read failure')
      expect(err).toBeInstanceOf(PersonaConfigReadError)
      expect((err as PersonaConfigReadError).code).toBe(code)
      expect(err.message).toContain(path)
      expect(calls.map((c) => c.op)).toEqual(['open'])
    })

    test.skipIf(!mkfifoAvailable())('a real FIFO with no writer: the open does not wait, it is refused unread and closed, and the path loader fails the same way (child process, 10 s bound; skipped where mkfifo is unavailable)', () => {
      const path = join(dir, 'config.json')
      makeFifo(path)

      const { child, out } = runConfigChild(`${CHILD_RECORDING_FS}
        const outcome = (fn) => { try { fn(); return 'returned' } catch (e) { return { name: e.name, code: e.code, message: e.message } } }
        const reader = outcome(() => config.readPersonaConfigBytes(${JSON.stringify(path)}, fs))
        const loader = outcome(() => config.loadPersonaConfig(${JSON.stringify(path)}, ${JSON.stringify(home)}))
        console.log(JSON.stringify({ reader, loader, ops }))
      `, home)

      assertNoLeak({ stdout: child.stdout, stderr: child.stderr }, 'child')
      expect(child.signal).toBeNull()
      const refused = { name: 'PersonaConfigReadError', code: CONFIG_NOT_REGULAR_FILE_CODE, message: exactMessage(path, 'it is not a regular file') }
      expect(out).toEqual({ reader: refused, loader: refused, ops: ['open', 'fstat', 'close'] })
    }, 15_000)

    test.each([65_536, 65_537, 3 * 65_536])('regular configuration of %i bytes is read in full and closed', size => {
      const path = join(dir, 'config.json')
      const bytes = Buffer.from(' '.repeat(size - 2) + '{}')
      writeFileSync(path, bytes)
      const { fs, calls, opened } = recordingConfigFs()
      const actual = readPersonaConfigBytes(path, fs)
      expect(actual.equals(bytes)).toBe(true)
      expect(calls.map(c => c.op)).toEqual(['open', 'fstat', 'read', 'fstat', 'close'])
      expect(() => fstatSync(opened()!)).toThrow()
      assertNoLeak(actual)
    })

    test.each([0, 10, undefined])('stat size %p either returns complete bytes or refuses a byte-count mismatch', size => {
      const path = join(dir, 'config.json')
      const bytes = Buffer.from(' '.repeat(3 * MAX_RELOAD_FILE_BYTES) + '{}')
      writeFileSync(path, bytes)
      const { fs, opened } = recordingConfigFs({ fstatFile: () => ({ isFile: () => true, isDirectory: () => false, size }) })
      if (size === undefined) expect(readPersonaConfigBytes(path, fs).equals(bytes)).toBe(true)
      else expect((thrown(() => readPersonaConfigBytes(path, fs)) as PersonaConfigReadError).code).toBe('EAGAIN')
      expect(() => fstatSync(opened()!)).toThrow()
      assertNoLeak(bytes)
    })

    test.each(['stable', 'size', 'mtimeMs', 'ctimeMs', 'ino', 'dev'] as const)(
      'sequenced metadata: %s after a complete read, with closure and safe diagnostics', field => {
        const path = join(dir, 'config.json')
        const bytes = Buffer.from(JSON.stringify({ notes: LEAK_SENTINEL }))
        writeFileSync(path, bytes)
        let statCalls = 0
        const { fs, calls, opened } = recordingConfigFs({
          fstatFile(fd) {
            const stats = fstatSync(fd)
            // Initial size matches the real bytes; only the post-read stat changes.
            if (++statCalls === 2 && field !== 'stable') stats[field] += 1
            return stats
          },
        })
        if (field === 'stable') {
          expect(readPersonaConfigBytes(path, fs)).toEqual(bytes)
        } else {
          const err = thrown(() => readPersonaConfigBytes(path, fs)) as PersonaConfigReadError
          const startMessage = configFileReadFailureMessage(path, err.code)
          expect(err).toBeInstanceOf(PersonaConfigReadError)
          expect(err.code).toBe('EAGAIN')
          expect(err.message).toBe(exactMessage(path, 'it changed while being read; retry with a stable regular file'))
          expect(isMissingConfigCode(err.code)).toBe(false)
          expect(startMessage).toBe(`The configuration file "${path}" cannot be read (EAGAIN). The server requires the configuration file to start.`)
          assertNoLeak({ err, startMessage }, 'changed-file diagnostics')
        }
        expect(statCalls).toBe(2)
        expect(calls.map(c => c.op)).toEqual(['open', 'fstat', 'read', 'fstat', 'close'])
        expect(calls.find(c => c.op === 'read')?.returned).toBe(bytes.length)
        expect(calls.slice(1).every(c => c.fd === opened())).toBe(true)
        expect(() => fstatSync(opened()!)).toThrow()
      },
    )
  })

  describe('parsePersonaConfigBytes', () => {
    /** The record's path beside the config file: the label a start from the record passes. */
    const recordPath = () => join(dir, 'config.json.last-applied')

    /** Parse `input`'s JSON bytes labelled with the record path. */
    const parse = (input: unknown, record = false) =>
      parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), recordPath(), dir, { home, record })

    /** Two personas, each with its own paths under `dir` unless overridden. */
    const twoPersonas = (ops: Partial<PersonaInput> = {}, review: Partial<PersonaInput> = {}) =>
      makePersonaConfigInput({
        personas: [
          makePersona({ name: 'Ops Bot', working_directory: join(dir, 'ops-work'), credentials_file: join(dir, 'ops.json'), ...ops }, dir),
          makePersona({ name: 'review_bot', working_directory: join(dir, 'review-work'), credentials_file: join(dir, 'review.json'), ...review }, dir),
        ],
      }, dir)

    const link = (target: string, rel: string) => {
      symlinkSync(target, join(dir, rel))
      return join(dir, rel)
    }

    test.each(['bytes', 'text'] as const)('a valid file\'s %s resolve, in both modes, to what loading it by path gives', (form) => {
      const path = writeConfigFile(dir, twoPersonas({ credentials_file: '~/creds/ops.json' }))
      const bytes = readPersonaConfigBytes(path)
      const expected = loadPersonaConfig(path, home)
      const given = form === 'bytes' ? new Uint8Array(bytes) : bytes.toString('utf-8')
      const results = {
        default: parsePersonaConfigBytes(given, path, dir, { home }),
        record: parsePersonaConfigBytes(given, path, dir, { home, record: true }),
      }
      assertNoLeak({ bytes, expected, results }, 'resolved')

      expect(results.default).toEqual(expected)
      expect(results.record).toEqual(expected)
      // `~` expands under the injected home on every route.
      expect(expected.personas[0].credentials_file).toBe(join(home, 'creds', 'ops.json'))
    })

    // Record mode (a start from config.json.last-applied) leaves a real-path
    // collision to the bring-up; the file loader and default mode still reject it.
    test.each([
      {
        label: 'the same literal working_directory',
        setting: 'working_directory',
        build: () => [join(dir, 'shared-work'), join(dir, 'shared-work')],
      },
      {
        label: "a symlink to the other persona's existing working_directory",
        setting: 'working_directory',
        build: () => {
          mkdirSync(join(dir, 'ops-work'))
          return [join(dir, 'ops-work'), link(join(dir, 'ops-work'), 'review-work')]
        },
      },
      {
        label: 'the same literal credentials_file',
        setting: 'credentials_file',
        build: () => [join(dir, 'shared.json'), join(dir, 'shared.json')],
      },
      {
        label: "a symlink to the other persona's existing credentials_file",
        setting: 'credentials_file',
        build: () => {
          const target = writeCredentialsFile(dir, 'ops.json')
          return [target, link(target, 'review.json')]
        },
      },
    ] as const)('record mode: $label validates with both personas present', ({ setting, build }) => {
      const [opsPath, reviewPath] = build()
      const input = twoPersonas({ [setting]: opsPath }, { [setting]: reviewPath })
      Reflect.deleteProperty(input.personas[0]!, 'agent')
      const path = writeConfigFile(dir, input)

      const config = parse(input, true)
      const resolved = resolvePersonaConfig(input, dir, home, { record: true })
      const errors = { default: thrown(() => parse(input)), loader: thrown(() => loadPersonaConfig(path, home)) }
      assertNoLeak({ config, resolved, errors }, 'collision')
      expect(config.personas.map((p) => [p.name, p[setting]])).toEqual([['Ops Bot', opsPath], ['review_bot', reviewPath]])
      expect(resolved).toEqual(config)

      for (const err of [errors.default, errors.loader]) {
        expect(err.message).toContain(`personas[1] ${JSON.stringify('review_bot')} (key=review_bot): ${setting}`)
        expect(err.message).toContain(`personas[0] ${JSON.stringify('Ops Bot')} (key=${personaKey('Ops Bot')})`)
      }
    })

    // Every rule other than the real-path collision still runs in record mode,
    // with the same error as default mode, naming the record's path.
    test.each([
      ['a duplicate name', () => twoPersonas({}, { name: 'Ops Bot' }), `name ${JSON.stringify('Ops Bot')}`],
      [
        'a duplicate name beside a shared working_directory',
        () => twoPersonas({ working_directory: join(dir, 'shared') }, { name: 'Ops Bot', working_directory: join(dir, 'shared') }),
        `name ${JSON.stringify('Ops Bot')}`,
      ],
      ['a duplicate key', () => twoPersonas({}, { name: personaKey('Ops Bot') }), `key ${personaKey('Ops Bot')}`],
      ['routes', () => ({ ...twoPersonas(), routes: {} }), prePersonaConversionMessage('routes')],
      ['default_route', () => ({ ...twoPersonas(), default_route: '/tmp/ops' }), prePersonaConversionMessage('default_route')],
      ['default_dm_session', () => ({ ...twoPersonas(), default_dm_session: '/tmp/ops' }), prePersonaConversionMessage('default_dm_session')],
      ['an unknown top-level key', () => ({ ...twoPersonas(), extra_setting: 1 }), '"extra_setting"'],
      ['a top-level model', () => ({ ...twoPersonas(), model: `${LEAK_SENTINEL}-model` }), 'unknown top-level field(s) in config.json: "model".'],
      ['a top-level effort', () => ({ ...twoPersonas(), effort: LEAK_SENTINEL }), 'unknown top-level field(s) in config.json: "effort".'],
      ['a per-entry violation', () => twoPersonas({}, { permission_prompts: undefined }), 'permission_prompts'],
    ])('record mode still rejects %s, as default mode does, naming the record path', (_label, build, fragment) => {
      const input = build()
      Reflect.deleteProperty(input.personas[0]!, 'agent')
      const errors = { record: thrown(() => parse(input, true)), default: thrown(() => parse(input)) }
      assertNoLeak(errors, 'errors')
      const message = errors.record.message
      expect(message).toBe(errors.default.message)
      expect(message).toContain(fragment)
      expect(message).toContain(`invalid persona config in "${recordPath()}"`)
    })

    // ( carry): a malformed file gives the 1-based line and
    // column of the first invalid character and none of its content. A row's
    // leak marker sits where Bun's own parse error would quote it.
    const bareToken = `${LEAK_SENTINEL}_pasted`
    const quotedToken = fakeToken(BOT_TOKEN_PREFIX)
    test.each([
      { label: 'a pasted token as a bare value on line 3', line: 3, column: 16, text: `{\n  "personas": [],\n  "bot_token": ${bareToken}\n}` },
      {
        label: 'a pasted token in a string left open at the end of line 3',
        line: 3,
        column: 17 + quotedToken.length,
        text: `{\n  "personas": [],\n  "bot_token": "${quotedToken}\n}`,
      },
      { label: 'a file that ends inside the personas array', line: 1, column: 16, text: '{ "personas": [' },
      {
        label: 'a character outside the BMP earlier on the line (counted once)',
        line: 1,
        column: 16,
        text: `{ "note": "\u{1F600}", ${bareToken} }`,
      },
      { label: 'CRLF line endings', line: 3, column: 3, text: `{\r\n  "personas": [],\r\n  ${bareToken}\r\n}` },
      { label: 'a byte order mark', line: 1, column: 1, text: '\uFEFF{ "personas": [] }' },
    ])('malformed JSON: $label is reported at line $line, column $column, echoing nothing', ({ text, line, column }) => {
      const expected = (source: string) => `loadPersonaConfig: malformed JSON in "${source}" at line ${line}, column ${column}.`
      const path = join(dir, 'config.json')
      writeFileSync(path, text, 'utf-8')

      const errors = {
        default: thrown(() => parsePersonaConfigBytes(Buffer.from(text, 'utf-8'), recordPath(), dir, { home })),
        record: thrown(() => parsePersonaConfigBytes(Buffer.from(text, 'utf-8'), recordPath(), dir, { home, record: true })),
        loader: thrown(() => loadPersonaConfig(path, home)),
      }
      expect(errors.default.message).toBe(expected(recordPath()))
      expect(errors.record.message).toBe(expected(recordPath()))
      expect(errors.loader.message).toBe(expected(path))
      assertNoLeak(errors, 'errors')
    })
  })
})

// ===========================================================================
// resolveRealPathStrict: the real path of a persona's
// claude_config_dir with no lexical fallback. A directory not created yet
// resolves through its nearest existing ancestor;
// anything else that fails is unresolvable. Real-file-system cases live in a
// mkdtempSync directory; injected cases pass both realpath and lstat, so they
// touch no file system at all.
// ===========================================================================

describe('resolveRealPathStrict', () => {
  let tmp: string
  /** The temp root's own real path: the temp root may itself sit behind a symlink. */
  let real: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'strict-real-path-'))
    real = realpathSync(tmp)
    mkdirSync(join(tmp, 'dir'))
    writeFileSync(join(tmp, 'dir', 'file.json'), PLACEHOLDER)
    symlinkSync(join(tmp, 'dir'), join(tmp, 'dir-link'))
    symlinkSync(join(tmp, 'absent'), join(tmp, 'dangling'))
    symlinkSync(join(tmp, 'loop'), join(tmp, 'loop'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  /** `rel` appended to the temp root as text, so a trailing `/` survives. */
  const at = (rel: string) => `${tmp}/${rel}`
  /** The temp root's and `dir`'s entries; not recursive, since the symlink loop would never end. */
  const listing = () => [...readdirSync(tmp), ...readdirSync(join(tmp, 'dir')).map((name) => `dir/${name}`)].sort()
  /** An errno-style error, as the fs functions throw. */
  const errno = (code: string) => Object.assign(new Error(`simulated ${code}`), { code })

  test.each([
    ['an existing directory', 'dir', 'dir'],
    ['a symlink to a directory', 'dir-link', 'dir'],
    ['a directory not created yet', 'dir/new', 'dir/new'],
    ['a directory not created yet, several levels down, with a trailing slash', 'dir/new/deeper/', 'dir/new/deeper'],
    ['a directory not created yet under a symlinked parent', 'dir-link/new/deeper', 'dir/new/deeper'],
  ])('%s resolves to its real path, or the one it will have once created, and writes nothing', (_label, input, expected) => {
    const before = listing()
    expect(resolveRealPathStrict(at(input))).toEqual({ resolved: true, path: join(real, expected) })
    expect(listing()).toEqual(before)
  })

  test.each([
    { label: 'a symlink that points to nothing (an unmounted drive)', input: 'dangling', code: 'ENOENT', danglingSymlink: true },
    { label: 'a path under a symlink that points to nothing', input: 'dangling/sub', code: 'ENOENT', danglingSymlink: true },
    { label: 'a path under a regular file', input: 'dir/file.json/sub', code: 'ENOTDIR', danglingSymlink: false },
    { label: 'a symlink loop', input: 'loop', code: 'ELOOP', danglingSymlink: false },
  ] as const)('$label is unresolvable ($code), never its lexical form', ({ input, code, danglingSymlink }) => {
    const before = listing()
    expect(resolveRealPathStrict(at(input))).toEqual({ resolved: false, code, danglingSymlink })
    expect(listing()).toEqual(before)
  })

  test.each<{ label: string; thrown: unknown; code: string }>([
    { label: 'EIO (a dropped network mount)', thrown: errno('EIO'), code: 'EIO' },
    { label: 'ESTALE', thrown: errno('ESTALE'), code: 'ESTALE' },
    { label: 'EACCES', thrown: errno('EACCES'), code: 'EACCES' },
    { label: 'an error with no code', thrown: new Error('simulated failure'), code: 'unknown' },
    { label: 'a thrown string', thrown: 'simulated failure', code: 'unknown' },
    { label: 'an error whose code is not an errno code', thrown: Object.assign(new Error('simulated'), { code: fakeToken(BOT_TOKEN_PREFIX) }), code: 'unknown' },
  ])('realpath failing with $label is unresolvable ($code), with no walk up and no lstat', ({ thrown, code }) => {
    const realpaths: string[] = []
    const lstats: string[] = []
    const result = resolveRealPathStrict('/drive/claude', {
      realpath: (path) => {
        realpaths.push(path)
        throw thrown
      },
      lstat: (path) => {
        lstats.push(path)
        return { isSymbolicLink: () => false }
      },
    })
    expect(result).toEqual({ resolved: false, code, danglingSymlink: false })
    expect(realpaths).toEqual(['/drive/claude'])
    expect(lstats).toEqual([])
    assertNoLeak(result, 'result')
  })

  test('a missing directory whose ancestor resolves: that ancestor\'s real path plus the missing components, the first of them lstat\'ed', () => {
    const realpaths: string[] = []
    const lstats: string[] = []
    const result = resolveRealPathStrict('/base/a/b/c', {
      realpath: (path) => {
        realpaths.push(path)
        if (path === '/base/a') return '/mounted/a'
        throw errno('ENOENT')
      },
      lstat: (path) => {
        lstats.push(path)
        throw errno('ENOENT')
      },
    })
    expect(result).toEqual({ resolved: true, path: '/mounted/a/b/c' })
    expect(realpaths).toEqual(['/base/a/b/c', '/base/a/b', '/base/a'])
    expect(lstats).toEqual(['/mounted/a/b'])
  })

  test.each<[string, (path: string) => { isSymbolicLink(): boolean }, { code: string; danglingSymlink: boolean }]>([
    ['it is a symlink (pointing to nothing)', () => ({ isSymbolicLink: () => true }), { code: 'ENOENT', danglingSymlink: true }],
    ['it exists and is not a symlink (created meanwhile)', () => ({ isSymbolicLink: () => false }), { code: 'ENOENT', danglingSymlink: false }],
    ['lstat fails with EACCES', () => { throw errno('EACCES') }, { code: 'EACCES', danglingSymlink: false }],
    ['lstat fails with EIO', () => { throw errno('EIO') }, { code: 'EIO', danglingSymlink: false }],
  ])('a missing directory whose ancestor resolves, when its first missing component is checked and %s: unresolvable', (_label, lstat, expected) => {
    const result = resolveRealPathStrict('/base/a/b', {
      realpath: (path) => {
        if (path === '/base') return '/base'
        throw errno('ENOENT')
      },
      lstat,
    })
    expect(result).toEqual({ resolved: false, ...expected })
  })

  test.each<{ label: string; realpath: (path: string) => string; code: string }>([
    { label: 'no ancestor resolves, up to the root', realpath: () => { throw errno('ENOENT') }, code: 'ENOENT' },
    { label: 'an ancestor fails with EIO on the way up', realpath: (path) => { throw errno(path === '/base/a/b' ? 'ENOENT' : 'EIO') }, code: 'EIO' },
  ])('$label: unresolvable ($code), with no lstat', ({ realpath, code }) => {
    const lstats: string[] = []
    const result = resolveRealPathStrict('/base/a/b', {
      realpath,
      lstat: (path) => {
        lstats.push(path)
        return { isSymbolicLink: () => false }
      },
    })
    expect(result).toEqual({ resolved: false, code, danglingSymlink: false })
    expect(lstats).toEqual([])
  })
})
