import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { sentinelInMessage, assertNoLeak } from './test-helpers/credentials.ts'
import { SUPPORTED_AGENTS, agentProfileFor } from '../src/agent-profiles.ts'
import { errDeliveryMissing, errDeliveryUnsupported, cannedMakeTemplate, errTemplateMalformed, errTemplateNameUnsafe, makeStubClient } from './test-helpers/agent-director-stub.ts'
/**
 * agent-director-template.test.ts — template install.
 *
 * Covers:
 * - buildTemplateParams (SR-2.3, SR-5.3): exactly the reply-only template
 *     (name, relay_mode='on', label=['service=cscb'], deny=['AskUserQuestion'],
 *     allow=[the reply rule], agent='claude', overwrite: true), with no
 *     agent_args, extra_env or Memory-Read Rule: every spawn passes its own
 *     agent_args and its persona's rule as its own allow.
 * - deriveMemoryReadAllowRule (SR-2.2, SR-2.4, SR-2.5, SR-2.7): one persona's
 *     one memory-subdir Read rule, from its own directory, the default
 *     `<home>/.claude` under the given home, `~/…`, or a top-level directory
 *     it inherits through the loaded config; the same lexical directory gives
 *     the same rule; a symlinked directory gives its lexical path's rule;
 *     another persona never changes it; never a config-dir root and always
 *     scoped to `projects/[STAR]/memory/[STARSTAR]`.
 * - buildPersonaAgentArgs (SR-5.1, SR-5.2): the exact per-call list, MCP
 *     config, the key's own Persona Prompt File, the durable reply preallow
 *     (which survives a resume, unlike the template's allow overlay), then
 *     `--system-prompt-snapshot off` unless fresh_system_prompt is false;
 *     two keys name two files; the prompt mode and operator file never change
 *     it; only the persona's own Memory-Read Rule, plus the durable denial.
 * - installSlackChannelBotTemplate: each supported template once, in registry
 *     order, resolving with the first template's agent-director result;
 *     every rejection (typed AgentDirectorError or generic Error) records a
 *     fatal startup error and exits. Neither what it sends and resolves with
 *     nor the startup error it records holds a token-like value.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test'

import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MakeTemplateParams } from 'agent-director'

import {
  buildPersonaAgentArgs,
  buildTemplateParams,
  EFFORT_ARG_PREFIX,
  MODEL_ARG_PREFIX,
  REPLY_TOOL_ALLOW_RULE,
  deriveMemoryReadAllowRule,
  installSlackChannelBotTemplate,
} from '../src/agent-director-template.ts'
import { parsePersonaConfigBytes, type PersonaConfig, AGENT_DELIVERY_VALUES, resolveServerStateDir } from '../src/config.ts'
import { personaPromptFilePath } from '../src/persona-identity.ts'
import { botSystemPromptPath } from '../src/bot-system-prompt.ts'
import { makeMultiPersonaConfig, makePersona, makePersonaConfig, makePersonaConfigInput, type PersonaSpec } from './test-helpers/persona-config.ts'

/**
 * Fixture base dir for persona paths, fresh per test. The code under test only
 * builds strings; the derivation cases write a symlinked config dir and a
 * config file's directory here. Paths stay unique to the test and never point
 * at the real home.
 */
let baseDir: string
beforeEach(() => { baseDir = mkdtempSync(join(tmpdir(), 'ad-template-test-')) })
afterEach(() => { rmSync(baseDir, { recursive: true, force: true }) })

/** The memory-subdir Read rule for an absolute config dir (`//` anchor). */
function memoryRule(dir: string): string {
  return `Read(/${dir}/projects/*/memory/**)`
}

/**
 * The reply-only template, written out from SR-5.3: the reply rule alone in
 * `allow`, and no `agent_args`, `extra_env` or Memory-Read Rule.
 */
const REPLY_ONLY_TEMPLATE: MakeTemplateParams = {
  name: 'slack-channel-bot',
  delivery: 'busy_send',
  relay_mode: 'on',
  label: ['service=cscb'],
  deny: ['AskUserQuestion'],
  allow: ['mcp__slack-channel-router__reply'],
  agent: 'claude',
  overwrite: true,
}

// ---------------------------------------------------------------------------
// buildTemplateParams — shape
// ---------------------------------------------------------------------------

describe('buildTemplateParams', () => {
  test('is exactly the reply-only template: the reply rule alone in allow, no agent_args, extra_env or Memory-Read Rule', () => {
    expect(REPLY_TOOL_ALLOW_RULE).toBe('mcp__slack-channel-router__reply')
    expect(buildTemplateParams()).toStrictEqual(REPLY_ONLY_TEMPLATE)
  })
})

// ---------------------------------------------------------------------------
// deriveMemoryReadAllowRule — one persona's rule (SR-2.2, SR-2.4, SR-2.5, SR-2.7)
// ---------------------------------------------------------------------------

describe('deriveMemoryReadAllowRule', () => {
  // Pure over the persona and the given home: HOME is not the test machine's
  // home, so a default built from the OS home fails its row.
  const HOME = '/home/u'
  type Row = [label: string, persona: { claude_config_dir?: string }, dir: string]
  const rows: Row[] = [
    ['its own absolute directory', { claude_config_dir: '/srv/a/claude' }, '/srv/a/claude'],
    ['no directory: the default <home>/.claude under the given home', {}, '/home/u/.claude'],
    ['a ~/ directory: expanded under the given home', { claude_config_dir: '~/x' }, '/home/u/x'],
    ['a trailing slash and a .. segment: resolved lexically', { claude_config_dir: '/srv/b/../a/claude/' }, '/srv/a/claude'],
  ]

  test.each(rows)('%s → that directory\'s rule, scoped to projects/*/memory/**, never its root', (_label, persona, dir) => {
    expect(deriveMemoryReadAllowRule(persona, HOME)).toBe(memoryRule(dir))
  })

  test.each<[string, { claude_config_dir?: string }[], string]>([
    ['/srv/shared', [{ claude_config_dir: '/srv/shared/' }, { claude_config_dir: '/srv/shared' }], '/srv/shared'],
    ['the default', [{ claude_config_dir: '~/.claude' }, { claude_config_dir: '/home/u/.claude' }, {}], '/home/u/.claude'],
  ])('the same lexical directory (%s), however spelled, gives the same rule', (_label, spellings, dir) => {
    expect(spellings.map((persona) => deriveMemoryReadAllowRule(persona, HOME))).toEqual(spellings.map(() => memoryRule(dir)))
  })

  test('a directory through a symlink gives its lexical path\'s rule alone, never its real path\'s (SR-2.7)', () => {
    const real = join(baseDir, 'real-cfg'), link = join(baseDir, 'link-cfg')
    mkdirSync(real)
    symlinkSync(real, link)
    expect(deriveMemoryReadAllowRule({ claude_config_dir: link }, HOME)).toBe(memoryRule(link))
  })

  test('through the loaded config: an inherited top-level directory, a shared one, an own one; another persona never changes a rule', () => {
    const shared = join(baseDir, 'shared-config'), own = join(baseDir, 'own-config'), other = join(baseDir, 'other-config')
    const entry = (name: string, channel: string, dir?: string) =>
      makePersona({ name, channels: [{ id: channel, delivery: 'all' }], permission_prompts: channel, ...(dir === undefined ? {} : { claude_config_dir: dir }) }, baseDir)
    const load = (third: string): PersonaConfig => parsePersonaConfigBytes(
      JSON.stringify(makePersonaConfigInput({
        claude_config_dir: shared,
        personas: [entry('A Bot', 'C0TEST001'), entry('B Bot', 'C0TEST002'), entry('C Bot', 'C0TEST003', third)],
      }, baseDir)),
      join(baseDir, 'config.json'), baseDir, { home: baseDir },
    )
    const rulesOf = (cfg: PersonaConfig): string[] => cfg.personas.map((persona) => deriveMemoryReadAllowRule(persona, HOME))
    expect(rulesOf(load(own))).toEqual([memoryRule(shared), memoryRule(shared), memoryRule(own)])
    expect(rulesOf(load(other))).toEqual([memoryRule(shared), memoryRule(shared), memoryRule(other)])
  })
})

// ---------------------------------------------------------------------------
// buildPersonaAgentArgs — the per-call list and its snapshot pair
// ---------------------------------------------------------------------------

const PAIR = ['--system-prompt-snapshot', 'off']

// 'absent' is a configuration without the field, as an older caller builds one.
const freshSystemPromptSettings = [
  ['absent', undefined, true],
  ['true', true, true],
  ['false', false, false],
] as const

describe('buildPersonaAgentArgs', () => {
  test('b.6hj permission overlay survives through stored persona arguments, using the launch home', () => {
    const cfg = makePersonaConfig({ fresh_system_prompt: false }, baseDir)
    const persona = cfg.personas[0]!
    const params = buildTemplateParams()
    const args = buildPersonaAgentArgs(persona.key, cfg, baseDir, persona, baseDir)
    expect(args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'))).toEqual([...params.allow!, memoryRule(join(baseDir, '.claude'))])
    expect(args.slice(args.indexOf('--disallowedTools') + 1)).toEqual(params.deny!)
    expect(params.agent_args).toBeUndefined()
    assertNoLeak({ params, args })
  })

  // operator readability affects composition (the preparer), never argv.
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
      const args = ['--mcp-config', '/abs/mcp.json', '--append-system-prompt-file', personaPromptFilePath(stateDir, key), '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion']
      expect(got).toEqual(pair ? [...args, ...PAIR] : args)
      expect(got.filter(a => a === '--append-system-prompt-file')).toHaveLength(1)
      expect(got).not.toContain('--dangerously-load-development-channels')
      expect(got).not.toContain('server:slack-channel-router')
      expect(got.filter(a => a.includes('Read('))).toEqual([memoryRule(join(homedir(), '.claude'))])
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

  test('b.6hj each persona stores only its own memory rule for resume, for an own and an inherited config dir', () => {
    const infhub = join(baseDir, '.claude-infhub')
    const cfg = makeMultiPersonaConfig(
      [{ name: 'Infhub Bot', claude_config_dir: infhub }, { name: 'Default Bot' }],
      baseDir,
      { mcp_config_path: '/abs/mcp.json', claude_config_dir: join(baseDir, 'shared-config') },
    )
    for (const persona of cfg.personas) {
      const args = buildPersonaAgentArgs(persona.key, cfg, join(baseDir, 'state'), persona, baseDir)
      expect(args.filter((arg) => arg.includes('Read(') || arg.includes('/memory/'))).toEqual([memoryRule(persona.claude_config_dir!)])
      expect(args).toContain('--disallowedTools')
      expect(args).toContain('AskUserQuestion')
      assertNoLeak(args)
    }
  })
})

// ---------------------------------------------------------------------------
// buildPersonaAgentArgs — model and effort in every spawn’s arguments
// ---------------------------------------------------------------------------

describe('buildPersonaAgentArgs', () => {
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
  type StartRow = [label: string, keys: Pick<Extract<PersonaSpec, { agent?: 'claude' }>, 'model' | 'effort'>, elements: string[]]
  const startRows: StartRow[] = [
    ['neither key', {}, []],
    ['model only', { model: 'opus[1m]' }, [`${MODEL_ARG_PREFIX}opus[1m]`]],
    ['effort only', { effort: 'xhigh' }, [`${EFFORT_ARG_PREFIX}xhigh`]],
    ['model and effort', { model: 'opus[1m]', effort: 'xhigh' }, [`${MODEL_ARG_PREFIX}opus[1m]`, `${EFFORT_ARG_PREFIX}xhigh`]],
  ]

  test.each(startRows.flatMap(([label, keys, elements]) => freshSystemPromptSettings.map(([setting, value, pair]) => [label, setting, value, pair, keys, elements] as const)))(
    'persona sets %s, fresh_system_prompt %s: set keys sit between --allowedTools and the snapshot pair',
    (_label, _setting, value, pair, keys, elements) => {
      const cfg = makeMultiPersonaConfig([{ name: 'A Bot', ...keys }], baseDir, { mcp_config_path: '/abs/mcp.json' })
      if (value === undefined) delete (cfg as Partial<PersonaConfig>).fresh_system_prompt
      else cfg.fresh_system_prompt = value
      const base = ['--mcp-config', '/abs/mcp.json', '--append-system-prompt-file', personaPromptFilePath(baseDir, cfg.personas[0]!.key), '--allowedTools', REPLY_TOOL_ALLOW_RULE, memoryRule(join(homedir(), '.claude')), '--disallowedTools', 'AskUserQuestion']
      const tail = pair ? PAIR : []
      const persona = cfg.personas[0]!
      expect(buildTemplateParams().agent_args).toBeUndefined()
      expect(buildPersonaAgentArgs(persona.key, cfg, baseDir)).toEqual([...base, ...tail])
      expect(buildPersonaAgentArgs(persona.key, cfg, baseDir, persona)).toEqual([...base, ...elements, ...tail])
    },
  )
})

// ---------------------------------------------------------------------------
// installSlackChannelBotTemplate —
// ---------------------------------------------------------------------------

describe('installSlackChannelBotTemplate', () => {
  test('sends exactly both templates once in registry order and resolves with the first result', async () => {
    const makeTemplateCalls: MakeTemplateParams[] = []
    const stub = makeStubClient({
      makeTemplateResult: cannedMakeTemplate('/home/u/.config/agent-director/templates/slack-channel-bot.toml'),
      makeTemplateCalls,
    })
    const makeTemplate = stub.makeTemplate.bind(stub)
    stub.makeTemplate = async params => {
      await makeTemplate(params)
      return cannedMakeTemplate(`/home/u/.config/agent-director/templates/${params.name}.toml`)
    }
    const result = await installSlackChannelBotTemplate({
      getClient: () => stub,
      recordStartupError: () => { throw new Error('should not record on success') },
      exit: () => { throw new Error('should not exit on success') },
    })
    expect(result).toStrictEqual({ path: '/home/u/.config/agent-director/templates/slack-channel-bot.toml' })
    expect(makeTemplateCalls).toHaveLength(3)
    expect(makeTemplateCalls[0]).toStrictEqual(REPLY_ONLY_TEMPLATE)
    expect(makeTemplateCalls[1]).toStrictEqual({ ...REPLY_ONLY_TEMPLATE, name: 'slack-channel-bot-typed', delivery: 'typed' })
    expect(makeTemplateCalls[2]).toStrictEqual({
      name: 'slack-channel-bot-codex', relay_mode: 'on', label: ['service=cscb'],
      agent: 'codex', overwrite: true,
    })
    assertNoLeak({ makeTemplateCalls, result })
  })

  const rejections: [string, () => Error, string][] = [
    ['typed AgentDirectorError', errTemplateMalformed, 'ErrTemplateMalformed'],
    ['ErrTemplateNameUnsafe', errTemplateNameUnsafe, 'ErrTemplateNameUnsafe'],
    ['non-typed Error', () => new Error('FFI handle invalid'), 'FFI handle invalid'],
  ]
  test.each([0, 1, 2].flatMap(at => rejections.map(row => [at, ...row] as const)))('template %s, %s → records one ad-template-install startup error naming it, and exits', async (at, _label, error, text) => {
    const makeTemplateCalls: MakeTemplateParams[] = []
    const stub = makeStubClient({ makeTemplateCalls })
    const makeTemplate = stub.makeTemplate.bind(stub)
    stub.makeTemplate = async params => {
      const result = await makeTemplate(params)
      if (makeTemplateCalls.length === at + 1) throw error()
      return result
    }
    const recorded: { classLabel: string; message: string }[] = []
    let exited = false
    await expectRejectionToThrow(installSlackChannelBotTemplate({
        getClient: () => stub,
        recordStartupError: (classLabel, message) => recorded.push({ classLabel, message: String(message) }),
        exit: (() => { exited = true; throw new Error('__exit__') }) as never,
      }), '__exit__')
    expect(exited).toBe(true)
    expect(recorded).toEqual([{ classLabel: 'ad-template-install', message: expect.stringContaining(text) }])
    expect(makeTemplateCalls.map(call => call.name)).toEqual(['slack-channel-bot', 'slack-channel-bot-typed', 'slack-channel-bot-codex'].slice(0, at + 1))
    expect(recorded[0]!.message).toContain(`template '${makeTemplateCalls[at]!.name}'`)
    assertNoLeak(recorded, 'recorded startup error')
  })
})


describe('three boot Templates: readiness and independent failures', () => {
  const templates = [
    { ...REPLY_ONLY_TEMPLATE },
    { ...REPLY_ONLY_TEMPLATE, name: 'slack-channel-bot-typed', delivery: 'typed' },
    { name: 'slack-channel-bot-codex', agent: 'codex', relay_mode: 'on', label: ['service=cscb'], overwrite: true },
  ] satisfies MakeTemplateParams[]

  test('profile variants keep exact names and permissions, with no persona arguments or Agent Defaults', () => {
    const actual = SUPPORTED_AGENTS.flatMap(agent => {
      const profile = agentProfileFor(agent)
      return profile.templates.map(variant => buildTemplateParams(profile, variant))
    })
    expect(actual).toEqual(templates)
    for (const params of actual) for (const field of ['agent_args', 'send_mode', 'confirmed_delivery', 'confirm_from_transcripts', 'extra_env']) {
      expect(Object.hasOwn(params, field)).toBe(false)
    }
    for (const field of ['delivery', 'allow', 'deny', 'ask']) expect(Object.hasOwn(actual[2]!, field)).toBe(false)
  })

  test.each([1, 2])('boot remains unready while installation %s is held', async held => {
    const calls: MakeTemplateParams[] = [], entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const client = makeStubClient({ makeTemplateCalls: calls, makeTemplateFn: async params => {
      if (params.name === templates[held]!.name) { entered.resolve(); await release.promise }
      return cannedMakeTemplate(join(baseDir, params.name + '.toml'))
    } })
    let ready = false
    const work = installSlackChannelBotTemplate({ getClient: () => client,
      recordStartupError: () => { throw new Error('unexpected startup error') }, exit: () => { throw new Error('unexpected exit') },
    }).then(result => { ready = true; return result })
    try {
      await entered.promise
      expect(calls).toEqual(templates.slice(0, held + 1))
      expect(ready).toBe(false)
    } finally { release.resolve(); await work }
    expect(calls).toEqual(templates)
    expect(await work).toEqual({ path: join(baseDir, 'slack-channel-bot.toml') })
  })

  test.each([0, 1, 2])('failure installing template %s is fatal and identifies it', async failed => {
    const calls: MakeTemplateParams[] = [], entries: unknown[] = [], exits: number[] = []
    const client = makeStubClient({ makeTemplateCalls: calls, makeTemplateFn: async params => {
      if (params.name === templates[failed]!.name) throw errTemplateMalformed()
      return cannedMakeTemplate(join(baseDir, params.name + '.toml'))
    } })
    await expectRejectionToThrow(installSlackChannelBotTemplate({ getClient: () => client,
      recordStartupError: (label, message) => { entries.push({ label, message }) },
      exit: code => { exits.push(code); throw new Error('fatal template install') },
    }), 'fatal template install')
    expect(exits).toEqual([1])
    expect(entries).toEqual([{ label: 'ad-template-install', message: expect.stringContaining(templates[failed]!.name) }])
    expect(calls).toEqual(templates.slice(0, failed + 1))
  })

  // Decision 5 removes refresh and its failure outcomes. Boot retains the
  // native error-class/no-payload boundary for every installed template.
  test.each([errDeliveryMissing, errDeliveryUnsupported])('%p never leaks rejected delivery through boot diagnostics', async build => {
    const entries: unknown[] = [], rejected = 'recognizable-rejected-delivery', name = build().errName
    const error = build('make-template', `${rejected} ${sentinelInMessage('template-delivery')}`)
    for (const field of ['message', 'errDescription', 'details']) Object.defineProperty(error, field, { get() { throw new Error('must not inspect rejected payload') } })
    const client = makeStubClient({ makeTemplateError: error })
    await expectRejectionToThrow(installSlackChannelBotTemplate({ getClient: () => client, recordStartupError: (label, message) => { entries.push({ label, message }) }, exit: () => { throw new Error('fatal') } }), 'fatal')
    expect(entries).toEqual([{ label: 'ad-template-install', message: expect.stringContaining(name) }])
    expect(JSON.stringify(entries)).not.toContain(rejected)
    assertNoLeak(entries)
  })
})
