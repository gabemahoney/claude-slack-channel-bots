import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { errDeliveryMissing, errDeliveryUnsupported } from './test-helpers/agent-director-stub.ts'
/**
 * agent-director-template.test.ts — template install.
 *
 * Covers:
 * - buildTemplateParams produces the shape (relay_mode='on',
 *     label=['service=cscb'], deny=['AskUserQuestion'], overwrite: true,
 *     agent_args with MCP/prompt flags and the exact durable reply preallow).
 *   - The reply rule is in agent_args independently of the ephemeral allow
 * overlay, which agent-director does not retain on resume.
 *   - deriveMemoryReadAllowRules() emits one memory-subdir Read rule per
 * distinct effective config dir across the personas (F5,
 *), never a config-dir root.
 *   - --append-system-prompt-file is appended when the file is readable,
 *     and omitted (with a stderr warning) when accessSync throws.
 * - `--system-prompt-snapshot off` is the last two arguments
 *     unless fresh_system_prompt is false, whatever the append-file decision;
 *     the refresh keeps the boot install's arguments in both directions.
 * - buildStartAgentArgs, shared with every spawn: the model and effort
 *     prefixes pinned as literals; with no start values it equals the
 *     template's agent_args for every fresh_system_prompt setting; a persona's
 *     model then effort elements sit after the --allowedTools pair and before
 *     the snapshot pair (last without it), each only when set; the template
 *     carries neither, whatever its personas set.
 *   - installSlackChannelBotTemplate() calls client.makeTemplate(...) with
 *     exactly the buildTemplateParams shape, and propagates the result.
 *   - Rejections from client.makeTemplate(...) — typed AgentDirectorError
 *     and generic Error — both record a fatal startup error and exit.
 * - refreshSlackChannelBotTemplate (step 5): one
 *     makeTemplate call with the boot install's params except `allow`, which
 *     follows the applied personas' effective config dirs as written; the
 *     applied config's server-wide values are ignored and the append file is
 *     not probed again; a rejection logs one line and resolves `failed` with
 * no exit and no startup error, and nothing retries it.
 *     The line names a typed error by name and description, and describes an
 *     untyped throw by its type (and stack frames) only, so a token in its
 *     message never reaches the log; the boot install keeps the message.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test'

import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { AgentDirectorError, ErrTemplateMalformed, type MakeTemplateParams } from 'agent-director'

import {
  buildStartAgentArgs,
  buildTemplateParams,
  buildTemplatePairParams,
  type TemplateParamsByDelivery,
  EFFORT_ARG_PREFIX,
  MODEL_ARG_PREFIX,
  REPLY_TOOL_ALLOW_RULE,
  deriveMemoryReadAllowRules,
  installSlackChannelBotTemplate,
  refreshSlackChannelBotTemplate,
} from '../src/agent-director-template.ts'
import { AGENT_DELIVERY_VALUES, parsePersonaConfigBytes, resolveServerStateDir, type PersonaConfig } from '../src/config.ts'
import { botSystemPromptPath } from '../src/bot-system-prompt.ts'
import {
  cannedMakeTemplate,
  errTemplateMalformed,
  errTemplateNameUnsafe,
  makeStubClient,
} from './test-helpers/agent-director-stub.ts'
import { BOT_TOKEN_PREFIX, REDACTED_SENTINEL_TAIL, assertNoLeak, fakeToken, sentinelInMessage } from './test-helpers/credentials.ts'
import { makeMultiPersonaConfig, makePersonaConfig, makePersonaConfigInput, type PersonaSpec } from './test-helpers/persona-config.ts'

/**
 * Fixture base dir for persona paths, fresh per test. The code under test only
 * builds strings; the refresh cases write a few fixtures here themselves (an
 * append file, a symlinked config dir, the state dir). Paths stay unique to
 * the test and never point at the real home.
 */
let baseDir: string
beforeEach(() => { baseDir = mkdtempSync(join(os.tmpdir(), 'ad-template-test-')) })
afterEach(() => { rmSync(baseDir, { recursive: true, force: true }) })

/** The memory-subdir Read rule for an absolute config dir (`//` anchor). */
function memoryRule(dir: string): string {
  return `Read(/${dir}/projects/*/memory/**)`
}

// ---------------------------------------------------------------------------
// buildTemplateParams — shape
// ---------------------------------------------------------------------------

describe('buildTemplateParams', () => {
  test('b.6hj each persona stores only its own memory rule for resume', () => {
    const a = join(baseDir, 'config-a'), b = join(baseDir, 'config-b')
    const cfg = makeMultiPersonaConfig([{ name: 'Alpha', claude_config_dir: a }, { name: 'Beta', claude_config_dir: b }], baseDir)
    for (const [index, own, other] of [[0, a, b], [1, b, a]] as const) {
      const args = buildStartAgentArgs(cfg, cfg.personas[index]!)
      expect(args).toContain(memoryRule(own))
      expect(args).not.toContain(memoryRule(other))
      expect(args).toContain('--disallowedTools'); expect(args).toContain('AskUserQuestion')
    }
  })
  test('b.6hj template permission overlay survives through stored Claude arguments', () => {
    const cfg = makePersonaConfig({ fresh_system_prompt: false }, baseDir)
    const params = buildTemplateParams(cfg), args = params.agent_args!
    expect(args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'))).toEqual(params.allow!)
    expect(args.slice(args.indexOf('--disallowedTools') + 1)).toEqual(params.deny!)
  })
  test('produces the canonical shape with overwrite=true', () => {
    // fresh_system_prompt: false keeps the array without the pair, which its own block pins.
    const cfg = makePersonaConfig({
      mcp_config_path: '/abs/mcp.json',
      system_prompt_mode: 'none',
      fresh_system_prompt: false,
    }, baseDir)
    const params = buildTemplateParams(cfg)
    expect(params.name).toBe('slack-channel-bot')
    expect(params.agent).toBe('claude')
    expect(params.relay_mode).toBe('on')
    expect(params.label).toEqual(['service=cscb'])
    expect(params.deny).toEqual(['AskUserQuestion'])
    expect(params.overwrite).toBe(true)
    expect(params.agent_args).toEqual([
      '--mcp-config',
      '/abs/mcp.json',
      '--append-system-prompt-file', botSystemPromptPath(resolveServerStateDir()),
      '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion',
    ])
    // CSCB_CRONTABLE_PATH is spawn-time-only env (buildSpawnParams' extra_env),
    // never template env — the template omits env entirely by design.
    expect(params.extra_env).toBeUndefined()
  })

  // F5 (code-review follow-up) — the allow array is DERIVED from the
  // distinct effective Claude config dirs across all personas (per-persona,
  // else top-level, else Claude's default `~/.claude`), one memory-scoped Read
  // rule per dir, sorted by dir + deduped. NEVER the config-dir root (holds
  // live creds). os.homedir() is read only to compute an expected string.
  test('reply preallow is in durable agent_args independently of the allow overlay', () => {
    const cfg = parsePersonaConfigBytes(
      JSON.stringify(makePersonaConfigInput({ mcp_config_path: join(baseDir, 'mcp.json'), system_prompt_mode: 'none' }, baseDir)),
      join(baseDir, 'config.json'), baseDir, { home: baseDir },
    )
    const params = buildTemplateParams(cfg)
    // Built from os.homedir(), NOT a hardcoded /home/alice.
    expect(REPLY_TOOL_ALLOW_RULE).toBe('mcp__slack-channel-router__reply')
    expect(params.allow).toEqual([REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude'))])
    // deny surface is unchanged by F5.
    expect(params.deny).toEqual(['AskUserQuestion'])
    // AD saves agent_args, but drops the template's allow overlay on resume.
    // Inspect the production builder's durable input; no simulated AD resume.
    const args = params.agent_args!
    expect(args).toContain('--allowedTools')
    expect(args.slice(args.indexOf('--allowedTools'), args.indexOf('--allowedTools') + 2))
      .toEqual(['--allowedTools', REPLY_TOOL_ALLOW_RULE])
  })

  test('no allow rule covers a config-dir root (credentials guardF5)', () => {
    const infhub = join(baseDir, '.claude-infhub')
    const cfg = makeMultiPersonaConfig(
      [{ name: 'Infhub Bot', claude_config_dir: infhub }, { name: 'Default Bot' }],
      baseDir,
      { mcp_config_path: '/abs/mcp.json', system_prompt_mode: 'none' },
    )
    const allow = buildTemplateParams(cfg).allow ?? []
    // The rejected-in-triage broad glob and any bare-root variant must be absent.
    expect(allow).not.toContain(`Read(/${infhub}/**)`)
    expect(allow).not.toContain(`Read(/${join(os.homedir(), '.claude')}/**)`)
    // Exact allowlist: reply plus memory only; no other tool or credential read.
    expect(allow).toEqual([
      REPLY_TOOL_ALLOW_RULE,
      ...[join(os.homedir(), '.claude'), infhub].sort().map(memoryRule),
    ])
  })
})

// ---------------------------------------------------------------------------
// deriveMemoryReadAllowRules — rule derivation over personas (F5)
// ---------------------------------------------------------------------------

describe('deriveMemoryReadAllowRules over personas', () => {
  // Every case passes an explicit home under the test's temp dir, so the
  // default dir (and the sort order against it) never depends on the real
  // HOME. Expected rules are listed in dir order, not re-sorted: as dirs,
  // `<home>/.claude` sorts before `<home>/.claude-infhub` (shorter prefix),
  // while as rule strings the order would flip ('-' < '/'), so these rows
  // also pin that the sort is over dirs.
  interface Dirs { home: string; defaultDir: string; infhub: string; shared: string; link: string }
  type Row = [label: string, config: (d: Dirs) => [PersonaSpec[], topLevel?: string], expectedDirs: (d: Dirs) => string[]]
  const rows: Row[] = [
    ['no config dir on any persona → exactly the default rule',
      () => [[{ name: 'A Bot' }, { name: 'B Bot' }]],
      (d) => [d.defaultDir]],
    ['a persona with its own dir + one with none (+ one sharing that dir) → both rules, sorted + deduped (F5)',
      (d) => [[{ name: 'Infhub Bot', claude_config_dir: d.infhub }, { name: 'Default Bot' }, { name: 'Infhub Two', claude_config_dir: d.infhub }]],
      (d) => [d.defaultDir, d.infhub]],
    ['several personas sharing one top-level dir → one rule',
      (d) => [[{ name: 'A Bot' }, { name: 'B Bot' }, { name: 'C Bot' }], d.shared],
      (d) => [d.shared]],
    ['a top-level dir applies to personas without their own override',
      (d) => [[{ name: 'Inherits Bot' }, { name: 'Override Bot', claude_config_dir: d.infhub }], d.shared],
      (d) => [d.infhub, d.shared]],
    ['zero personas → still the default rule',
      () => [[]],
      (d) => [d.defaultDir]],
    ['a directory spelled through a symlink → the rule for the written path, never its real path (lexical, E12 decision (c))',
      (d) => [[{ name: 'A Bot', claude_config_dir: d.link }]],
      (d) => [d.link]],
  ]

  test.each(rows)('%s', (_label, config, expectedDirs) => {
    const home = join(baseDir, 'home')
    const d: Dirs = {
      home,
      defaultDir: join(home, '.claude'),
      infhub: join(home, '.claude-infhub'),
      shared: join(baseDir, 'shared-config'),
      link: join(baseDir, 'link-cfg'),
    }
    mkdirSync(join(baseDir, 'real-cfg'))
    symlinkSync(join(baseDir, 'real-cfg'), d.link)
    const [specs, topLevel] = config(d)
    const cfg = makeMultiPersonaConfig(specs, baseDir, topLevel === undefined ? {} : { claude_config_dir: topLevel })
    expect(deriveMemoryReadAllowRules(cfg, home)).toEqual(expectedDirs(d).map(memoryRule))
  })
})

// ---------------------------------------------------------------------------
// buildTemplateParams — the snapshot pair
// ---------------------------------------------------------------------------

const PAIR = ['--system-prompt-snapshot', 'off']

// 'absent' is a configuration without the field, as an older caller builds one.
const freshSystemPromptSettings = [
  ['absent', undefined, true],
  ['true', true, true],
  ['false', false, false],
] as const

describe('buildTemplateParams: --system-prompt-snapshot off', () => {
  // operator readability affects composition, never argv.
  const FILE = '/etc/cscb/extra.md'
  const rows: [string, Partial<PersonaConfig>][] = [
    ['none', { system_prompt_mode: 'none', append_system_prompt_file: FILE }],
    ['append configured', { system_prompt_mode: 'append', append_system_prompt_file: FILE }],
    ['append unset', { system_prompt_mode: 'append' }],
  ]

  test.each(rows.flatMap(([label, overrides]) => freshSystemPromptSettings.map(([setting, value, pair]) => [label, setting, value, pair, overrides] as const)))(
    '%s, fresh_system_prompt %s: exact reply preallow, one generated append flag and optional snapshot pair last',
    (_label, _setting, value, pair, overrides) => {
      const cfg = makePersonaConfig({ mcp_config_path: '/abs/mcp.json', ...overrides }, baseDir)
      if (value === undefined) delete (cfg as Partial<PersonaConfig>).fresh_system_prompt
      else cfg.fresh_system_prompt = value
      const params = buildTemplateParams(cfg, {
        accessSync: () => { throw new Error('operator reads belong to composition') },
        stderrWrite: () => { throw new Error('composition owns warnings') },
      })
      const args = ['--mcp-config', '/abs/mcp.json', '--append-system-prompt-file', botSystemPromptPath(resolveServerStateDir()), '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion']
      expect(params.agent_args).toEqual(pair ? [...args, ...PAIR] : args)
      expect(params.agent_args!.filter(a => a === '--append-system-prompt-file')).toHaveLength(1)
      expect(params.agent_args).not.toContain('--dangerously-load-development-channels')
      expect(params.agent_args).not.toContain('server:slack-channel-router')
    },
  )
})

// ---------------------------------------------------------------------------
// buildStartAgentArgs — the template's and every spawn's start arguments
// ---------------------------------------------------------------------------

describe('buildStartAgentArgs', () => {
  // The one literal pin: the expected elements below and the spawn tests are
  // built from these prefixes. A prefix ending in a space instead of `=` would
  // split the option and its value into two elements.
  test('the model and effort prefixes end in =', () => {
    expect(MODEL_ARG_PREFIX).toBe('--model=')
    expect(EFFORT_ARG_PREFIX).toBe('--effort=')
  })

  // The configuration's one persona sets each row's keys, so the template is
  // built from personas that carry them, and the builder is handed that
  // persona as buildSpawnParams hands it.
  type StartRow = [label: string, keys: Pick<PersonaSpec, 'model' | 'effort'>, elements: string[]]
  const startRows: StartRow[] = [
    ['neither key', {}, []],
    ['model only', { model: 'opus[1m]' }, [`${MODEL_ARG_PREFIX}opus[1m]`]],
    ['effort only', { effort: 'xhigh' }, [`${EFFORT_ARG_PREFIX}xhigh`]],
    ['model and effort', { model: 'opus[1m]', effort: 'xhigh' }, [`${MODEL_ARG_PREFIX}opus[1m]`, `${EFFORT_ARG_PREFIX}xhigh`]],
  ]

  test.each(startRows.flatMap(([label, keys, elements]) => freshSystemPromptSettings.map(([setting, value, pair]) => [label, setting, value, pair, keys, elements] as const)))(
    'persona sets %s, fresh_system_prompt %s: the template and the builder without start values give the base arguments; the set keys sit between --allowedTools and the pair',
    (_label, _setting, value, pair, keys, elements) => {
      const cfg = makeMultiPersonaConfig([{ name: 'A Bot', ...keys }], baseDir, { mcp_config_path: '/abs/mcp.json' })
      if (value === undefined) delete (cfg as Partial<PersonaConfig>).fresh_system_prompt
      else cfg.fresh_system_prompt = value
      const base = ['--mcp-config', '/abs/mcp.json', '--append-system-prompt-file', botSystemPromptPath(resolveServerStateDir()), '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion']
      const tail = pair ? PAIR : []
      const templateArgs = buildTemplateParams(cfg).agent_args
      expect(templateArgs).toEqual([...base, ...tail])
      expect(buildStartAgentArgs(cfg)).toEqual(templateArgs!)
      const persona = cfg.personas[0]!
      const spawn = [...base]
      spawn[spawn.indexOf('--append-system-prompt-file') + 1] = join(resolveServerStateDir(), `bot-system-prompt.${persona.key}.md`)
      expect(buildStartAgentArgs(cfg, persona)).toEqual([...spawn, ...elements, ...tail])
    },
  )
})

// ---------------------------------------------------------------------------
// installSlackChannelBotTemplate —
// ---------------------------------------------------------------------------

describe('installSlackChannelBotTemplate', () => {
  test('calls client.makeTemplate with the params and returns the result', async () => {
    const makeTemplateCalls: import('agent-director').MakeTemplateParams[] = []
    const stub = makeStubClient({
      makeTemplateResult: cannedMakeTemplate('/home/u/.config/agent-director/templates/slack-channel-bot.toml'),
      makeTemplateCalls,
    })
    const cfg = makePersonaConfig({
      mcp_config_path: '/abs/mcp.json',
      system_prompt_mode: 'none',
      fresh_system_prompt: false,
    }, baseDir)
    const result = await installSlackChannelBotTemplate(cfg, {
      getClient: () => stub,
      recordStartupError: () => { throw new Error('should not record on success') },
      exit: () => { throw new Error('should not exit on success') },
    })
    for (const delivery of AGENT_DELIVERY_VALUES) expect(result.templates[delivery].path).toBe('/home/u/.config/agent-director/templates/slack-channel-bot.toml')
    expect(makeTemplateCalls.length).toBe(2)
    const params = makeTemplateCalls[0]
    expect(params.name).toBe('slack-channel-bot')
    expect(params.agent).toBe('claude')
    expect(params.relay_mode).toBe('on')
    expect(params.label).toEqual(['service=cscb'])
    expect(params.deny).toEqual(['AskUserQuestion'])
    expect(params.overwrite).toBe(true)
    expect(params.agent_args).toEqual([
      '--mcp-config',
      '/abs/mcp.json',
      '--append-system-prompt-file', botSystemPromptPath(resolveServerStateDir()),
      '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion',
    ])
  })

  // the default configuration installs the pair, last, after the append flag.
  test('resolves with the exact params it passed to makeTemplate, the append flag as the boot probe decided and the pair last', async () => {
    const makeTemplateCalls: MakeTemplateParams[] = []
    const cfg = makePersonaConfig({
      mcp_config_path: '/abs/mcp.json',
      system_prompt_mode: 'append',
      append_system_prompt_file: '/etc/cscb/extra.md',
    }, baseDir)
    const result = await installSlackChannelBotTemplate(cfg, {
      getClient: () => makeStubClient({ makeTemplateCalls }),
      accessSync: () => { /* readable */ },
      recordStartupError: () => { throw new Error('should not record on success') },
      exit: () => { throw new Error('should not exit on success') },
    })
    expect(makeTemplateCalls.length).toBe(2)
    expect(makeTemplateCalls[0]!.delivery).toBe('busy_send')
    expect(makeTemplateCalls[1]).toEqual({ ...makeTemplateCalls[0]!, name: 'slack-channel-bot-typed', delivery: 'typed' })
    for (const delivery of AGENT_DELIVERY_VALUES) {
      expect(result.templates[delivery].params).toEqual(makeTemplateCalls.find(call => call.delivery === delivery)!)
      for (const field of ['send_mode', 'confirmed_delivery', 'confirm_from_transcripts', 'extra_env']) expect(Object.hasOwn(result.templates[delivery].params, field)).toBe(false)
    }
    expect(makeTemplateCalls[0]!.agent_args).toEqual([
      '--mcp-config',
      '/abs/mcp.json',
      '--append-system-prompt-file',
      botSystemPromptPath(resolveServerStateDir()),
      '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion',
      '--system-prompt-snapshot',
      'off',
    ])
  })

  test('typed AgentDirectorError → records ad-template-install + exits', async () => {
    const stub = makeStubClient({ makeTemplateError: errTemplateMalformed() })
    const recorded: { classLabel: string; message: string }[] = []
    let exited = false
    const cfg = makePersonaConfig({ system_prompt_mode: 'none' }, baseDir)
    await expectRejectionToThrow(installSlackChannelBotTemplate(cfg, {
        getClient: () => stub,
        recordStartupError: (classLabel, message) => recorded.push({ classLabel, message: String(message) }),
        exit: (() => { exited = true; throw new Error('__exit__') }) as never,
      }), '__exit__')
    expect(exited).toBe(true)
    expect(recorded.length).toBe(1)
    expect(recorded[0].classLabel).toBe('ad-template-install')
    expect(recorded[0].message).toContain('ErrTemplateMalformed')
  })

  test('ErrTemplateNameUnsafe → records + exits', async () => {
    const stub = makeStubClient({ makeTemplateError: errTemplateNameUnsafe() })
    const recorded: { classLabel: string; message: string }[] = []
    const cfg = makePersonaConfig({ system_prompt_mode: 'none' }, baseDir)
    await expectRejectionToThrow(installSlackChannelBotTemplate(cfg, {
        getClient: () => stub,
        recordStartupError: (classLabel, message) => recorded.push({ classLabel, message: String(message) }),
        exit: (() => { throw new Error('__exit__') }) as never,
      }), '__exit__')
    expect(recorded[0].classLabel).toBe('ad-template-install')
    expect(recorded[0].message).toContain('ErrTemplateNameUnsafe')
  })

  test('non-typed Error → records + exits', async () => {
    const stub = makeStubClient({ makeTemplateError: new Error('FFI handle invalid') })
    const recorded: { classLabel: string; message: string }[] = []
    const cfg = makePersonaConfig({ system_prompt_mode: 'none' }, baseDir)
    await expectRejectionToThrow(installSlackChannelBotTemplate(cfg, {
        getClient: () => stub,
        recordStartupError: (classLabel, message) => recorded.push({ classLabel, message: String(message) }),
        exit: (() => { throw new Error('__exit__') }) as never,
      }), '__exit__')
    expect(recorded[0].classLabel).toBe('ad-template-install')
    expect(recorded[0].message).toContain('FFI handle invalid')
  })
})

// ---------------------------------------------------------------------------
// refreshSlackChannelBotTemplate — step 5 (apply-time refresh)
// ---------------------------------------------------------------------------

describe('refreshSlackChannelBotTemplate (step 5)', () => {
  const REFRESHED_PATH = '/stub/templates/slack-channel-bot.toml'
  const refreshedLine = (rules: number): string =>
    `[slack] template refresh: rewrote the agent-director template 'slack-channel-bot' with the memory-read rules ` +
    `of the applied config directories (${rules} rule(s)); its other arguments are the start's`
  const failedLine = (detail: string): string =>
    `[slack] template refresh: refreshing the agent-director template 'slack-channel-bot' failed (${detail}); ` +
    `its memory-read rules stay as last installed until the config directories change again or the server restarts`

  /** Home for the default config dir's rule, under the test's temp dir. */
  let home: string
  // Every refresh case runs with process.exit recorded, not real, and the
  // startup-error log redirected under the temp dir, so a refresh that exited
  // or recorded a startup error fails the case instead of the run.
  let stateDir: string
  let savedStateDir: string | undefined
  let savedExit: typeof process.exit
  let exits: unknown[]
  beforeEach(() => {
    home = join(baseDir, 'home')
    stateDir = join(baseDir, 'state')
    savedStateDir = process.env['SLACK_STATE_DIR']
    process.env['SLACK_STATE_DIR'] = stateDir
    exits = []
    savedExit = process.exit
    process.exit = ((code?: number) => { exits.push(code) }) as typeof process.exit
  })
  afterEach(() => {
    process.exit = savedExit
    if (savedStateDir === undefined) delete process.env['SLACK_STATE_DIR']
    else process.env['SLACK_STATE_DIR'] = savedStateDir
  })

  /** The boot install of `cfg` through a stub client; the params it resolved with. */
  async function bootInstall(cfg: PersonaConfig, appendReadable = true): Promise<TemplateParamsByDelivery> {
    const installed = await installSlackChannelBotTemplate(cfg, {
      getClient: () => makeStubClient({}),
      accessSync: () => { if (!appendReadable) throw new Error('EACCES') },
      stderrWrite: () => { /* the unreadable-append warning is covered above */ },
      recordStartupError: () => { throw new Error('boot install recorded a startup error') },
      exit: () => { throw new Error('boot install exited') },
    })
    return { busy_send: installed.templates.busy_send.params, typed: installed.templates.typed.params }
  }

  /** Refresh through a recording stub client; every makeTemplate call and log line captured. */
  async function refresh(
    applied: PersonaConfig,
    installed: TemplateParamsByDelivery,
    opts: { makeTemplateError?: Error; getClient?: () => unknown } = {},
  ) {
    const calls: MakeTemplateParams[] = []
    const logs: string[] = []
    const stub = makeStubClient({
      makeTemplateCalls: calls,
      makeTemplateResult: cannedMakeTemplate(REFRESHED_PATH),
      makeTemplateError: opts.makeTemplateError,
    })
    const result = await refreshSlackChannelBotTemplate(applied, installed, {
      getClient: opts.getClient ?? (() => stub),
      log: (line) => logs.push(line),
      home,
    })
    return { result, calls, logs }
  }

  // The applied config's server-wide values differ from the start's in every
  // row; the refresh keeps the start's agent_args all the same. Row 2's
  // applied append file really exists, so a refresh that probed it again
  // would gain the flag. Rows 1 and 2 start with fresh_system_prompt off and
  // apply it on: no pair is added.
  type ServerWideRow = [
    label: string,
    boot: (b: string) => [overrides: Partial<PersonaConfig>, appendReadable: boolean],
    applied: (b: string) => Partial<PersonaConfig>,
    expectedArgs: (b: string) => string[],
  ]
  const serverWideRows: ServerWideRow[] = [
    ['start installed the append flag; the applied config turns system prompts off and moves the MCP config',
      (b) => [{ mcp_config_path: join(b, 'boot-mcp.json'), system_prompt_mode: 'append', append_system_prompt_file: join(b, 'boot-append.md'), fresh_system_prompt: false }, true],
      (b) => ({ mcp_config_path: join(b, 'applied-mcp.json'), system_prompt_mode: 'none', append_system_prompt_file: join(b, 'applied-append.md') }),
      (b) => ['--mcp-config', join(b, 'boot-mcp.json'),
        '--append-system-prompt-file', botSystemPromptPath(resolveServerStateDir()),
        '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion']],
    ['start omitted an unreadable append file; the applied config names a readable one (not probed again)',
      (b) => [{ mcp_config_path: join(b, 'boot-mcp.json'), system_prompt_mode: 'append', append_system_prompt_file: join(b, 'boot-append.md'), fresh_system_prompt: false }, false],
      (b) => ({ mcp_config_path: join(b, 'applied-mcp.json'), system_prompt_mode: 'append', append_system_prompt_file: join(b, 'applied-append.md') }),
      (b) => ['--mcp-config', join(b, 'boot-mcp.json'), '--append-system-prompt-file', botSystemPromptPath(resolveServerStateDir()),
        '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion']],
    // fresh_system_prompt is start-time-only; the pair the start installed survives the applied config turning it off.
    ['start installed the snapshot pair; the applied config turns fresh_system_prompt off (the pair is kept)',
      (b) => [{ mcp_config_path: join(b, 'boot-mcp.json'), system_prompt_mode: 'none', fresh_system_prompt: true }, true],
      (b) => ({ mcp_config_path: join(b, 'applied-mcp.json'), system_prompt_mode: 'none', fresh_system_prompt: false }),
      (b) => ['--mcp-config', join(b, 'boot-mcp.json'),
        '--append-system-prompt-file', botSystemPromptPath(resolveServerStateDir()),
        '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion',
        '--system-prompt-snapshot', 'off']],
  ]

  test.each(serverWideRows)('success: %s → both calls, rules from the applied personas, every other field the start\'s', async (_label, boot, applied, expectedArgs) => {
    writeFileSync(join(baseDir, 'applied-append.md'), 'extra system prompt\n')
    const [bootOverrides, appendReadable] = boot(baseDir)
    const installed = await bootInstall(makePersonaConfig(bootOverrides, baseDir), appendReadable)
    const infhub = join(home, '.claude-infhub')
    const appliedCfg = makeMultiPersonaConfig(
      [{ name: 'Default Bot' }, { name: 'Infhub Bot', claude_config_dir: infhub }],
      baseDir,
      applied(baseDir),
    )

    const { result, calls, logs } = await refresh(appliedCfg, installed)

    const allow = [REPLY_TOOL_ALLOW_RULE, memoryRule(join(home, '.claude')), memoryRule(infhub)]
    expect(calls).toEqual(AGENT_DELIVERY_VALUES.map(delivery => ({ ...installed[delivery], allow, overwrite: true })))
    expect(calls[0]!.agent_args).toEqual(expectedArgs(baseDir))
    // Scope: every refreshed rule reaches into projects/*/memory, never a config-dir root.
    for (const rule of calls[0]!.allow?.slice(1) ?? []) expect(rule).toMatch(/\/projects\/\*\/memory\/\*\*\)$/)
    expect(calls[0]!.allow).not.toContain(`Read(/${infhub}/**)`)
    expect({ kind: result.kind, templates: result.templates }).toEqual({ kind: 'refreshed', templates: AGENT_DELIVERY_VALUES.map(delivery => ({ name: installed[delivery].name, kind: 'refreshed', path: REFRESHED_PATH })) })
    expect(logs).toEqual(AGENT_DELIVERY_VALUES.map(delivery => refreshedLine(2).replace('slack-channel-bot', installed[delivery].name)))
    assertNoLeak({ logs, calls, result })
  })

  // The comparison that decides whether to refresh is the change plan's
  // lexical `configDirsChanged` (src/reload-plan.ts, tested in its own file),
  // and the rules themselves are deriveMemoryReadAllowRules's (its table
  // above). This case pins only that the installed `allow` is replaced by the
  // applied set's rules, not merged with them: the start's two dirs are gone.
  test('the start\'s allow rules are replaced by the applied set\'s, not merged', async () => {
    const [a, b] = [join(baseDir, 'cfg-a'), join(baseDir, 'cfg-b')]
    const serverWide = { mcp_config_path: '/abs/mcp.json', system_prompt_mode: 'none' as const }
    const installed = await bootInstall(makeMultiPersonaConfig([{ name: 'A Bot' }, { name: 'B Bot', claude_config_dir: a }], baseDir, serverWide))
    for (const params of Object.values(installed)) expect(params.allow).toHaveLength(3)

    const { result, calls, logs } = await refresh(makeMultiPersonaConfig([{ name: 'B Bot', claude_config_dir: b }], baseDir, serverWide), installed)

    expect(calls).toEqual(AGENT_DELIVERY_VALUES.map(delivery => ({ ...installed[delivery], allow: [REPLY_TOOL_ALLOW_RULE, memoryRule(b)], overwrite: true })))
    expect({ kind: result.kind, templates: result.templates }).toEqual({ kind: 'refreshed', templates: AGENT_DELIVERY_VALUES.map(delivery => ({ name: installed[delivery].name, kind: 'refreshed', path: REFRESHED_PATH })) })
    expect(logs).toEqual(AGENT_DELIVERY_VALUES.map(delivery => refreshedLine(1).replace('slack-channel-bot', installed[delivery].name)))
  })

  test('without a home, the default dir\'s rule is built from the OS home at call time', async () => {
    const cfg = makeMultiPersonaConfig([{ name: 'A Bot' }], baseDir, { mcp_config_path: '/abs/mcp.json', system_prompt_mode: 'none' })
    const installed = await bootInstall(cfg)
    const calls: MakeTemplateParams[] = []
    await refreshSlackChannelBotTemplate(cfg, installed, {
      getClient: () => makeStubClient({ makeTemplateCalls: calls }),
      log: () => { /* not asserted here */ },
    })
    // os.homedir() is read only to compute the expected string.
    expect(calls.map((p) => p.allow)).toEqual(AGENT_DELIVERY_VALUES.map(() => [REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude'))]))
  })

  describe('a rejected refresh is logged, not fatal, and not retried', () => {
    /**
     * The leak marker as a message carries it (`sentinelInMessage`): only
     * inside a fake token and a Socket Mode `ticket=` URL. The refresh's line
     * keeps a message after `redactSlackLogText`, which replaces both, so the
     * marker shows only if redaction is skipped.
     */
    const secret = `(${sentinelInMessage('refresh')})`
    /** `secret` as the line shows it. */
    const REDACTED_SECRET = `(${REDACTED_SENTINEL_TAIL})`
    /** A plain Error whose message carries `secret`. */
    const tokenBearing = (what: string): Error => new Error(`${what} ${secret}`)
    /**
     * An untyped throw is described only through `describeThrownValue`: its
     * type, its message redacted, then its stack frames if any (not pinned).
     */
    const untypedError = (what: string): RegExp => new RegExp(`Error ${RegExp.escape(`message="${what} ${REDACTED_SECRET}"`)}(?: at .*)?`)
    // Rows: a typed error's detail is its exact name and redacted description; an untyped one's matches untypedError.
    type RejectRow = [label: string, opts: () => { makeTemplateError?: Error; getClient?: () => unknown }, detail: string | RegExp, makeTemplateCalls: number]
    const rejectRows: RejectRow[] = [
      ['typed ErrTemplateMalformed', () => ({ makeTemplateError: errTemplateMalformed() }), 'ErrTemplateMalformed message="template malformed"', 1],
      ['typed ErrTemplateNameUnsafe', () => ({ makeTemplateError: errTemplateNameUnsafe() }), 'ErrTemplateNameUnsafe message="unsafe template name"', 1],
      [
        'typed ErrTemplateMalformed whose description holds a token and a URL',
        () => ({ makeTemplateError: new ErrTemplateMalformed('make-template', 'ErrTemplateMalformed', `bad template ${secret}`) }),
        `ErrTemplateMalformed message="bad template ${REDACTED_SECRET}"`,
        1,
      ],
      [
        'typed ErrTemplateMalformed with an empty description',
        () => ({ makeTemplateError: new ErrTemplateMalformed('make-template', 'ErrTemplateMalformed', '') }),
        'ErrTemplateMalformed',
        1,
      ],
      [
        'a base AgentDirectorError whose errName is token-shaped',
        () => ({ makeTemplateError: new AgentDirectorError('make-template', fakeToken(BOT_TOKEN_PREFIX, 'errname'), `bad ${secret}`) }),
        new RegExp(`AgentDirectorError ${RegExp.escape(`message="<redacted-token> bad ${REDACTED_SECRET}"`)}(?: at .*)?`),
        1,
      ],
      ['a generic Error whose message holds a token', () => ({ makeTemplateError: tokenBearing('FFI handle invalid') }), untypedError('FFI handle invalid'), 1],
      [
        'getClient() throwing a token-bearing Error (no client installed)',
        () => ({ getClient: () => { throw tokenBearing('no client installed') } }),
        untypedError('no client installed'),
        0,
      ],
    ]

    test.each(rejectRows)('%s → resolves failed, one token-safe line per Template, no exit, no startup error', async (_label, opts, detail, makeTemplateCalls) => {
      const cfg = makeMultiPersonaConfig([{ name: 'A Bot' }], baseDir, { mcp_config_path: '/abs/mcp.json', system_prompt_mode: 'none' })
      const installed = await bootInstall(cfg)

      const { result, calls, logs } = await refresh(cfg, installed, opts())

      expect({ kind: result.kind, templates: result.templates }).toEqual({ kind: 'failed', templates: AGENT_DELIVERY_VALUES.map(delivery => ({ name: installed[delivery].name, kind: 'failed' })) })
      expect(calls.length).toBe(makeTemplateCalls * 2)
      const [head, tail] = failedLine('\0').split('\0') as [string, string]
      const detailSource = typeof detail === 'string' ? RegExp.escape(detail) : detail.source
      expect(logs).toEqual(AGENT_DELIVERY_VALUES.map(delivery => expect.stringMatching(new RegExp(`^${RegExp.escape(head.replace('slack-channel-bot', installed[delivery].name))}${detailSource}${RegExp.escape(tail)}$`))))
      expect(exits).toEqual([])
      expect(existsSync(join(stateDir, 'startup-errors.log'))).toBe(false)
      assertNoLeak({ logs, result })
    })
  })

  test.each([
    ['success', undefined, 'refreshed'],
    ['rejection', errTemplateMalformed(), 'failed'],
  ] as const)('a throwing logger does not fail the refresh (%s)', async (_label, makeTemplateError, kind) => {
    const cfg = makeMultiPersonaConfig([{ name: 'A Bot' }], baseDir, { mcp_config_path: '/abs/mcp.json', system_prompt_mode: 'none' })
    const installed = await bootInstall(cfg)
    const calls: MakeTemplateParams[] = []
    const result = await refreshSlackChannelBotTemplate(cfg, installed, {
      getClient: () => makeStubClient({ makeTemplateCalls: calls, makeTemplateError }),
      log: () => { throw new Error('log sink down') },
      home,
    })
    expect(result.kind).toBe(kind)
    expect(calls.length).toBe(2)
    expect(exits).toEqual([])
  })
})


describe('paired Template readiness and independent failures', () => {
  const names = { busy_send: 'slack-channel-bot', typed: 'slack-channel-bot-typed' } as const

  test('pair construction has independent literal name/value associations and no Agent Defaults', () => {
    const pair = buildTemplatePairParams(makePersonaConfig({}, baseDir))
    expect(pair.typed).toEqual({ ...pair.busy_send, name: 'slack-channel-bot-typed', delivery: 'typed' })
    expect(pair.busy_send.name).toBe('slack-channel-bot'); expect(pair.busy_send.delivery).toBe('busy_send')
    for (const params of Object.values(pair)) {
      expect(params.agent_args!.filter(arg => arg === '--append-system-prompt-file')).toHaveLength(1)
      expect(params.agent_args![params.agent_args!.indexOf('--append-system-prompt-file') + 1]).toBe(join(resolveServerStateDir(), 'bot-system-prompt.md'))
      for (const field of ['send_mode', 'confirmed_delivery', 'confirm_from_transcripts', 'extra_env']) expect(Object.hasOwn(params, field)).toBe(false)
    }
  })

  test('boot cannot resolve while the second installation is held', async () => {
    const calls: MakeTemplateParams[] = [], entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const client = makeStubClient({ makeTemplateCalls: calls, makeTemplateFn: async params => {
      if (params.name === names.typed) { entered.resolve(); await release.promise }
      return cannedMakeTemplate(join(baseDir, params.name + '.toml'))
    } })
    let ready = false
    const work = installSlackChannelBotTemplate(makePersonaConfig({}, baseDir), { getClient: () => client,
      recordStartupError: () => { throw new Error('unexpected startup error') }, exit: () => { throw new Error('unexpected exit') },
    }).then(result => { ready = true; return result })
    try {
      await entered.promise
      expect(calls.map(({ name, delivery }) => ({ name, delivery }))).toEqual([{ name: names.busy_send, delivery: 'busy_send' }, { name: names.typed, delivery: 'typed' }])
      expect(ready).toBe(false)
    } finally { release.resolve(); await work }
    const installed = await work
    for (const delivery of AGENT_DELIVERY_VALUES) expect(installed.templates[delivery]).toEqual({ path: join(baseDir, names[delivery] + '.toml'), params: calls.find(p => p.delivery === delivery)! })
  })

  test.each(['busy_send', 'typed'] as const)('failure installing %s is fatal and identifies the failed Template', async failed => {
    const calls: MakeTemplateParams[] = [], entries: unknown[] = [], exits: number[] = []
    const client = makeStubClient({ makeTemplateCalls: calls, makeTemplateFn: async params => {
      if (params.name === names[failed]) throw errTemplateMalformed()
      return cannedMakeTemplate(join(baseDir, params.name + '.toml'))
    } })
    await expectRejectionToThrow(installSlackChannelBotTemplate(makePersonaConfig({}, baseDir), { getClient: () => client,
      recordStartupError: (label, message) => { entries.push({ label, message }) },
      exit: code => { exits.push(code); throw new Error('fatal template install') },
    }), 'fatal template install')
    expect(exits).toEqual([1])
    expect(entries).toEqual([{ label: 'ad-template-install', message: expect.stringContaining(names[failed]) }])
    expect(calls.map(p => p.name)).toEqual(failed === 'busy_send' ? [names.busy_send] : [names.busy_send, names.typed])
  })

  test.each(['busy_send', 'typed'] as const)('refresh failure on %s attempts both retained snapshots and returns both outcomes', async failed => {
    const config = makePersonaConfig({}, baseDir), boot = buildTemplatePairParams(config)
    const installed = { busy_send: { ...boot.busy_send, agent_args: ['busy-boot-args'], label: ['busy-boot'] }, typed: { ...boot.typed, agent_args: ['typed-boot-args'], label: ['typed-boot'] } }
    const calls: MakeTemplateParams[] = [], logs: string[] = []
    const client = makeStubClient({ makeTemplateCalls: calls, makeTemplateFn: async params => {
      if (params.name === names[failed]) throw errTemplateMalformed()
      return cannedMakeTemplate(join(baseDir, params.name + '.toml'))
    } })
    const result = await refreshSlackChannelBotTemplate({ ...config, mcp_config_path: 'changed-current-mcp', fresh_system_prompt: false }, installed, { getClient: () => client, home: baseDir, log: line => logs.push(line) })
    expect(calls).toEqual(AGENT_DELIVERY_VALUES.map(delivery => ({ ...installed[delivery], allow: [REPLY_TOOL_ALLOW_RULE, memoryRule(join(baseDir, '.claude'))], overwrite: true })))
    expect({ kind: result.kind, templates: result.templates }).toEqual({ kind: 'failed', templates: AGENT_DELIVERY_VALUES.map(delivery => delivery === failed
      ? { name: names[delivery], kind: 'failed' as const }
      : { name: names[delivery], kind: 'refreshed' as const, path: join(baseDir, names[delivery] + '.toml') }) })
    expect(logs).toHaveLength(2); expect(logs.filter(line => line.includes('failed'))).toHaveLength(1)
    assertNoLeak([logs, calls, result])
  })

  test.each([errDeliveryMissing, errDeliveryUnsupported])('%p never leaks rejected delivery through boot or refresh diagnostics', async build => {
    const cfg = makePersonaConfig({}, baseDir), entries: unknown[] = [], logs: string[] = []
    const rejected = 'recognizable-rejected-delivery', name = build().errName
    const error = build('make-template', `${rejected} ${sentinelInMessage('template-delivery')}`)
    for (const field of ['message', 'errDescription', 'details']) Object.defineProperty(error, field, { get() { throw new Error('must not inspect rejected payload') } })
    const client = makeStubClient({ makeTemplateError: error })
    await expectRejectionToThrow(installSlackChannelBotTemplate(cfg, { getClient: () => client, recordStartupError: (label, message) => { entries.push({ label, message }) }, exit: () => { throw new Error('fatal') } }), 'fatal')
    const result = await refreshSlackChannelBotTemplate(cfg, buildTemplatePairParams(cfg), { getClient: () => client, log: line => logs.push(line), home: baseDir })
    expect(result.kind).toBe('failed')
    expect(entries).toEqual([{ label: 'ad-template-install', message: expect.stringContaining(name) }])
    expect(logs).toHaveLength(2); for (const line of logs) expect(line).toContain(name)
    expect(JSON.stringify([entries, logs, result])).not.toContain(rejected)
    assertNoLeak([entries, logs, result])
  })
})
