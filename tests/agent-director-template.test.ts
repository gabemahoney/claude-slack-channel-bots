/**
 * agent-director-template.test.ts — template install.
 *
 * Covers:
 * - buildTemplateParams produces the shape (relay_mode='on',
 *     label=['service=cscb'], deny=['AskUserQuestion'], overwrite: true) and
 *     carries no agent_args in any prompt mode or fresh_system_prompt setting:
 *     every spawn passes its own (SR-5.3).
 *   - deriveMemoryReadAllowRules() emits one memory-subdir Read rule per
 * distinct effective config dir across the personas (F5,
 *), never a config-dir root.
 * - buildPersonaAgentArgs (SR-5.1, SR-5.2): the exact per-call list, MCP
 *     config, the key's own Persona Prompt File, the durable reply preallow
 *     (which survives a resume, unlike the template's allow overlay), then
 *     `--system-prompt-snapshot off` unless fresh_system_prompt is false;
 *     two keys name two files; the prompt mode and operator file never change
 *     it; no Memory-Read Rule or other `Read(` rule.
 *   - installSlackChannelBotTemplate() calls client.makeTemplate(...) with
 *     exactly the buildTemplateParams shape (no agent_args), and propagates
 *     the result.
 *   - Rejections from client.makeTemplate(...) — typed AgentDirectorError
 *     and generic Error — both record a fatal startup error and exit.
 * - refreshSlackChannelBotTemplate (step 5): one
 *     makeTemplate call with the boot install's params except `allow`, which
 *     follows the applied personas' effective config dirs as written; the
 *     applied config's server-wide values are ignored and no agent_args is
 *     written; a rejection logs one line and resolves `failed` with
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
  buildPersonaAgentArgs,
  buildTemplateParams,
  REPLY_TOOL_ALLOW_RULE,
  deriveMemoryReadAllowRules,
  installSlackChannelBotTemplate,
  refreshSlackChannelBotTemplate,
} from '../src/agent-director-template.ts'
import { parsePersonaConfigBytes, type PersonaConfig } from '../src/config.ts'
import { personaPromptFilePath } from '../src/persona-identity.ts'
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

/** Every field a template's params carry; `agent_args` is not one of them. */
const TEMPLATE_FIELDS = ['agent', 'allow', 'deny', 'label', 'name', 'overwrite', 'relay_mode']

// ---------------------------------------------------------------------------
// buildTemplateParams — shape
// ---------------------------------------------------------------------------

describe('buildTemplateParams', () => {
  test('produces the canonical shape with overwrite=true and no agent_args', () => {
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
    // Every spawn passes its own agent_args (buildPersonaAgentArgs, below).
    expect(params).not.toHaveProperty('agent_args')
    // CSCB_CRONTABLE_PATH is spawn-time-only env (buildSpawnParams' extra_env),
    // never template env — the template omits env entirely by design.
    expect(params.extra_env).toBeUndefined()
    expect(Object.keys(params).sort()).toEqual(TEMPLATE_FIELDS)
  })

  // No prompt mode, operator file or fresh_system_prompt setting brings agent_args back.
  test.each([
    ['none, fresh_system_prompt absent', { system_prompt_mode: 'none', append_system_prompt_file: '/etc/cscb/extra.md' }, undefined],
    ['append configured, fresh_system_prompt true', { system_prompt_mode: 'append', append_system_prompt_file: '/etc/cscb/extra.md' }, true],
    ['append unset, fresh_system_prompt false', { system_prompt_mode: 'append' }, false],
  ] as const)('%s: carries exactly the template fields, no agent_args', (_label, overrides, fresh) => {
    const cfg = makePersonaConfig({ mcp_config_path: '/abs/mcp.json', ...overrides }, baseDir)
    if (fresh === undefined) delete (cfg as Partial<PersonaConfig>).fresh_system_prompt
    else cfg.fresh_system_prompt = fresh
    const params = buildTemplateParams(cfg)
    expect(params).not.toHaveProperty('agent_args')
    expect(Object.keys(params).sort()).toEqual(TEMPLATE_FIELDS)
  })

  // F5 (code-review follow-up) — the allow array is DERIVED from the
  // distinct effective Claude config dirs across all personas (per-persona,
  // else top-level, else Claude's default `~/.claude`), one memory-scoped Read
  // rule per dir, sorted by dir + deduped. NEVER the config-dir root (holds
  // live creds). os.homedir() is read only to compute an expected string.
  test('reply preallow is in the durable per-call agent_args independently of the template allow overlay', () => {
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
    // AD saves a spawn's agent_args with its row, but drops the template's
    // allow overlay on resume; the template has no agent_args of its own.
    // Inspect the production builder's durable input; no simulated AD resume.
    expect(params).not.toHaveProperty('agent_args')
    const args = buildPersonaAgentArgs(cfg.personas[0]!.key, cfg, join(baseDir, 'state'))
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
// buildPersonaAgentArgs — the per-call list and its snapshot pair
// ---------------------------------------------------------------------------

describe('buildPersonaAgentArgs', () => {
  // operator readability affects composition (the preparer), never argv.
  const PAIR = ['--system-prompt-snapshot', 'off']
  const FILE = '/etc/cscb/extra.md'
  const rows: [string, Partial<PersonaConfig>][] = [
    ['none', { system_prompt_mode: 'none', append_system_prompt_file: FILE }],
    ['append configured', { system_prompt_mode: 'append', append_system_prompt_file: FILE }],
    ['append unset', { system_prompt_mode: 'append' }],
  ]

  // 'absent' is a configuration without the field, as an older caller builds one.
  const settings = [
    ['absent', undefined, true],
    ['true', true, true],
    ['false', false, false],
  ] as const

  test.each(rows.flatMap(([label, overrides]) => settings.map(([setting, value, pair]) => [label, setting, value, pair, overrides] as const)))(
    '%s, fresh_system_prompt %s: exact reply preallow, the key\'s own prompt file once and optional snapshot pair last',
    (_label, _setting, value, pair, overrides) => {
      const stateDir = join(baseDir, 'state')
      const cfg = makePersonaConfig({ mcp_config_path: '/abs/mcp.json', ...overrides }, baseDir)
      if (value === undefined) delete (cfg as Partial<PersonaConfig>).fresh_system_prompt
      else cfg.fresh_system_prompt = value
      const key = cfg.personas[0]!.key
      const got = buildPersonaAgentArgs(key, cfg, stateDir)
      const args = ['--mcp-config', '/abs/mcp.json', '--append-system-prompt-file', personaPromptFilePath(stateDir, key), '--allowedTools', REPLY_TOOL_ALLOW_RULE]
      expect(got).toEqual(pair ? [...args, ...PAIR] : args)
      expect(got.filter(a => a === '--append-system-prompt-file')).toHaveLength(1)
      expect(got).not.toContain('--dangerously-load-development-channels')
      expect(got).not.toContain('server:slack-channel-router')
      expect(got.filter(a => a.includes('Read('))).toEqual([])
    },
  )

  test('two keys name two different Persona Prompt Files under the state dir; nothing else differs', () => {
    const stateDir = join(baseDir, 'state')
    const cfg = makeMultiPersonaConfig([{ name: 'alpha' }, { name: 'beta' }], baseDir, { mcp_config_path: '/abs/mcp.json' })
    expect(cfg.personas.map((p) => p.key)).toEqual(['alpha', 'beta'])
    const [a, b] = cfg.personas.map((p) => buildPersonaAgentArgs(p.key, cfg, stateDir)) as [string[], string[]]
    const fileOf = (args: string[]): string | undefined => args[args.indexOf('--append-system-prompt-file') + 1]
    expect(fileOf(a)).toBe(join(stateDir, 'bot-system-prompt.alpha.md'))
    expect(fileOf(b)).toBe(join(stateDir, 'bot-system-prompt.beta.md'))
    const others = (args: string[]): string[] => args.filter((arg) => arg !== fileOf(args))
    expect(others(a)).toEqual(others(b))
  })

  test('holds no Memory-Read Rule or other Read( rule, even where the template allows memory reads', () => {
    const infhub = join(baseDir, '.claude-infhub')
    const cfg = makeMultiPersonaConfig(
      [{ name: 'Infhub Bot', claude_config_dir: infhub }, { name: 'Default Bot' }],
      baseDir,
      { mcp_config_path: '/abs/mcp.json', claude_config_dir: join(baseDir, 'shared-config') },
    )
    expect(buildTemplateParams(cfg).allow).toContain(memoryRule(infhub))
    for (const persona of cfg.personas) {
      const args = buildPersonaAgentArgs(persona.key, cfg, join(baseDir, 'state'))
      expect(args.filter((arg) => arg.includes('Read(') || arg.includes('/memory/'))).toEqual([])
    }
  })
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
    expect(result.path).toBe('/home/u/.config/agent-director/templates/slack-channel-bot.toml')
    expect(makeTemplateCalls.length).toBe(1)
    const params = makeTemplateCalls[0]
    expect(params.name).toBe('slack-channel-bot')
    expect(params.agent).toBe('claude')
    expect(params.relay_mode).toBe('on')
    expect(params.label).toEqual(['service=cscb'])
    expect(params.deny).toEqual(['AskUserQuestion'])
    expect(params.overwrite).toBe(true)
    expect(params).not.toHaveProperty('agent_args')
    expect(Object.keys(params).sort()).toEqual(TEMPLATE_FIELDS)
  })

  // the default configuration (fresh_system_prompt on, an operator file) still installs no agent_args.
  test('resolves with the exact params it passed to makeTemplate, buildTemplateParams\' shape with no agent_args', async () => {
    const makeTemplateCalls: MakeTemplateParams[] = []
    const cfg = makePersonaConfig({
      mcp_config_path: '/abs/mcp.json',
      system_prompt_mode: 'append',
      append_system_prompt_file: '/etc/cscb/extra.md',
    }, baseDir)
    const result = await installSlackChannelBotTemplate(cfg, {
      getClient: () => makeStubClient({ makeTemplateCalls }),
      recordStartupError: () => { throw new Error('should not record on success') },
      exit: () => { throw new Error('should not exit on success') },
    })
    expect(makeTemplateCalls.length).toBe(1)
    expect(result.params).toEqual(makeTemplateCalls[0])
    expect(makeTemplateCalls[0]).toEqual(buildTemplateParams(cfg))
    expect(makeTemplateCalls[0]).not.toHaveProperty('agent_args')
    expect(result.params).not.toHaveProperty('agent_args')
  })

  test('typed AgentDirectorError → records ad-template-install + exits', async () => {
    const stub = makeStubClient({ makeTemplateError: errTemplateMalformed() })
    const recorded: { classLabel: string; message: string }[] = []
    let exited = false
    const cfg = makePersonaConfig({ system_prompt_mode: 'none' }, baseDir)
    await expect(
      installSlackChannelBotTemplate(cfg, {
        getClient: () => stub,
        recordStartupError: (classLabel, message) => recorded.push({ classLabel, message: String(message) }),
        exit: (() => { exited = true; throw new Error('__exit__') }) as never,
      }),
    ).rejects.toThrow('__exit__')
    expect(exited).toBe(true)
    expect(recorded.length).toBe(1)
    expect(recorded[0].classLabel).toBe('ad-template-install')
    expect(recorded[0].message).toContain('ErrTemplateMalformed')
  })

  test('ErrTemplateNameUnsafe → records + exits', async () => {
    const stub = makeStubClient({ makeTemplateError: errTemplateNameUnsafe() })
    const recorded: { classLabel: string; message: string }[] = []
    const cfg = makePersonaConfig({ system_prompt_mode: 'none' }, baseDir)
    await expect(
      installSlackChannelBotTemplate(cfg, {
        getClient: () => stub,
        recordStartupError: (classLabel, message) => recorded.push({ classLabel, message: String(message) }),
        exit: (() => { throw new Error('__exit__') }) as never,
      }),
    ).rejects.toThrow('__exit__')
    expect(recorded[0].classLabel).toBe('ad-template-install')
    expect(recorded[0].message).toContain('ErrTemplateNameUnsafe')
  })

  test('non-typed Error → records + exits', async () => {
    const stub = makeStubClient({ makeTemplateError: new Error('FFI handle invalid') })
    const recorded: { classLabel: string; message: string }[] = []
    const cfg = makePersonaConfig({ system_prompt_mode: 'none' }, baseDir)
    await expect(
      installSlackChannelBotTemplate(cfg, {
        getClient: () => stub,
        recordStartupError: (classLabel, message) => recorded.push({ classLabel, message: String(message) }),
        exit: (() => { throw new Error('__exit__') }) as never,
      }),
    ).rejects.toThrow('__exit__')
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
  async function bootInstall(cfg: PersonaConfig): Promise<MakeTemplateParams> {
    const installed = await installSlackChannelBotTemplate(cfg, {
      getClient: () => makeStubClient({}),
      recordStartupError: () => { throw new Error('boot install recorded a startup error') },
      exit: () => { throw new Error('boot install exited') },
    })
    return installed.params
  }

  /** Refresh through a recording stub client; every makeTemplate call and log line captured. */
  async function refresh(
    applied: PersonaConfig,
    installed: MakeTemplateParams,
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
  // row; the refresh still writes only the start's fields with a new `allow`,
  // and no agent_args (every spawn passes its own). Row 2's applied append
  // file really exists.
  type ServerWideRow = [
    label: string,
    boot: (b: string) => Partial<PersonaConfig>,
    applied: (b: string) => Partial<PersonaConfig>,
  ]
  const serverWideRows: ServerWideRow[] = [
    ['the applied config turns system prompts off and moves the MCP config',
      (b) => ({ mcp_config_path: join(b, 'boot-mcp.json'), system_prompt_mode: 'append', append_system_prompt_file: join(b, 'boot-append.md'), fresh_system_prompt: false }),
      (b) => ({ mcp_config_path: join(b, 'applied-mcp.json'), system_prompt_mode: 'none', append_system_prompt_file: join(b, 'applied-append.md') })],
    ['the applied config names a readable append file and turns fresh_system_prompt on',
      (b) => ({ mcp_config_path: join(b, 'boot-mcp.json'), system_prompt_mode: 'append', append_system_prompt_file: join(b, 'boot-append.md'), fresh_system_prompt: false }),
      (b) => ({ mcp_config_path: join(b, 'applied-mcp.json'), system_prompt_mode: 'append', append_system_prompt_file: join(b, 'applied-append.md'), fresh_system_prompt: true })],
    ['the applied config turns fresh_system_prompt off',
      (b) => ({ mcp_config_path: join(b, 'boot-mcp.json'), system_prompt_mode: 'none', fresh_system_prompt: true }),
      (b) => ({ mcp_config_path: join(b, 'applied-mcp.json'), system_prompt_mode: 'none', fresh_system_prompt: false })],
  ]

  test.each(serverWideRows)('success: %s → one call, rules from the applied personas, every other field the start\'s, no agent_args', async (_label, boot, applied) => {
    writeFileSync(join(baseDir, 'applied-append.md'), 'extra system prompt\n')
    const installed = await bootInstall(makePersonaConfig(boot(baseDir), baseDir))
    const infhub = join(home, '.claude-infhub')
    const appliedCfg = makeMultiPersonaConfig(
      [{ name: 'Default Bot' }, { name: 'Infhub Bot', claude_config_dir: infhub }],
      baseDir,
      applied(baseDir),
    )

    const { result, calls, logs } = await refresh(appliedCfg, installed)

    const allow = [REPLY_TOOL_ALLOW_RULE, memoryRule(join(home, '.claude')), memoryRule(infhub)]
    expect(calls).toEqual([{ ...installed, allow, overwrite: true }])
    expect(calls[0]).not.toHaveProperty('agent_args')
    expect(Object.keys(calls[0]!).sort()).toEqual(TEMPLATE_FIELDS)
    // Scope: every refreshed rule reaches into projects/*/memory, never a config-dir root.
    for (const rule of calls[0]!.allow?.slice(1) ?? []) expect(rule).toMatch(/\/projects\/\*\/memory\/\*\*\)$/)
    expect(calls[0]!.allow).not.toContain(`Read(/${infhub}/**)`)
    expect(result).toEqual({ kind: 'refreshed', path: REFRESHED_PATH })
    expect(logs).toEqual([refreshedLine(2)])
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
    expect(installed.allow).toHaveLength(3)

    const { result, calls, logs } = await refresh(makeMultiPersonaConfig([{ name: 'B Bot', claude_config_dir: b }], baseDir, serverWide), installed)

    expect(calls).toEqual([{ ...installed, allow: [REPLY_TOOL_ALLOW_RULE, memoryRule(b)], overwrite: true }])
    expect(result).toEqual({ kind: 'refreshed', path: REFRESHED_PATH })
    expect(logs).toEqual([refreshedLine(1)])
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
    expect(calls.map((p) => p.allow)).toEqual([[REPLY_TOOL_ALLOW_RULE, memoryRule(join(os.homedir(), '.claude'))]])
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

    test.each(rejectRows)('%s → resolves failed, one token-safe line, no exit, no startup error', async (_label, opts, detail, makeTemplateCalls) => {
      const cfg = makeMultiPersonaConfig([{ name: 'A Bot' }], baseDir, { mcp_config_path: '/abs/mcp.json', system_prompt_mode: 'none' })
      const installed = await bootInstall(cfg)

      const { result, calls, logs } = await refresh(cfg, installed, opts())

      expect(result).toEqual({ kind: 'failed' })
      expect(calls.length).toBe(makeTemplateCalls)
      const [head, tail] = failedLine('\0').split('\0') as [string, string]
      const detailSource = typeof detail === 'string' ? RegExp.escape(detail) : detail.source
      expect(logs).toEqual([expect.stringMatching(new RegExp(`^${RegExp.escape(head)}${detailSource}${RegExp.escape(tail)}$`))])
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
    expect(calls.length).toBe(1)
    expect(exits).toEqual([])
  })
})
