import { requireClaudePersona, makePersona, refusedPersona, requireSupportedPersona } from './test-helpers/persona-config.ts'
/**
 * reload-plan-coverage.test.ts — Every key the loader accepts has a place in
 * the change plan.
 *
 * `src/reload-plan.ts` hand-lists the persona settings it compares in three
 * classes (`DESTRUCTIVE_SETTINGS`, `IN_PLACE_SETTINGS`,
 * `NEXT_LAUNCH_SETTINGS`), and compares server-wide settings by reading each
 * top-level key off the resolved config by name. A persona field the lists
 * leave out, or a top-level key the resolved config carries under another
 * name, would never be compared: an edit of it would read `no effective
 * change` and the apply would treat it as a no-op. These tests hold the
 * loader's key lists (`PERSONA_ENTRY_KEYS`, `PERSONA_DM_KEYS`,
 * `PERSONA_INVITED_KEYS`, `CHANNEL_ENTRY_KEYS`, `PERSONA_TOP_LEVEL_KEYS` in
 * src/config.ts) against the plan, so adding a key to the loader fails here
 * until the plan classifies it. The persona defaults (keys both levels
 * accept) are the next-launch settings that have a top-level value plus
 * `stop_hook_bootstrap`; `model` and `effort` are next-launch settings with
 * no top-level value, set per persona only.
 *
 * The plan classifies a persona change by the candidate's section in force
 * the rows below give each class a change lands in when
 * both configurations are in one mode, show that a change of the switch
 * alone, in each direction, modifies no persona, and that `false` written for
 * an absent switch is no change.
 *
 * The wording of each class's preview line is pinned in
 * tests/reload-preview.test.ts; this file asserts only which class and which
 * setting name a change lands in. Configs are resolved from file-form JSON
 * with `parsePersonaConfigBytes`, which reads no file; every path sits under
 * a `mkdtempSync` root and nothing is written to it.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildPersonaRefusalReason,
  CHANNEL_ENTRY_KEYS,
  channelModeOf,
  DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  parsePersonaConfigBytes,
  PERSONA_DM_KEYS,
  PERSONA_ENTRY_KEYS,
  PERSONA_TOP_LEVEL_KEYS,
  type PersonaConfig,
  type PersonaConfigInput,
  type PersonaInput,
  type AgentDelivery,
  type PersonaRefusalReason,
} from '../src/config.ts'
import {
  buildChangePlan,
  changePlanCounts,
  DESTRUCTIVE_SETTINGS,
  INHERITED_DEFAULTS,
  IN_PLACE_SETTINGS,
  MODE_SWITCH_SETTING,
  NEXT_LAUNCH_SETTINGS,
  type ServerSettingChange,
  type ValidChangePlan,
  type AgentServiceChange,
  type RefusedPersonaChange,
} from '../src/reload-plan.ts'
import { applyStepInputs } from '../src/reload-apply.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX } from './test-helpers/credentials.ts'
import { CLAUDE_PROFILE, CODEX_PROFILE, isSupportedAgent } from '../src/agent-profiles.ts'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'reload-plan-coverage-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/**
 * The one persona both configurations hold, with `overrides` on its entry; it
 * sets no default of its own. It is valid in both channel modes, so a
 * candidate that changes only `allow_invited_channels` is valid: its channel
 * fungible destination needs no DMs, and declarative mode does not read it.
 */
function input(top: Record<string, unknown> = {}, overrides: Partial<PersonaInput> = {}): PersonaConfigInput {
  const alpha = makePersona(
    {
      name: 'alpha',
      channels: [{ id: 'C0A0001', delivery: 'all' }],
      permission_prompts: 'C0A0001',
      ...overrides,
    },
    root,
  )
  return { personas: [alpha], ...top }
}

function parse(file: PersonaConfigInput): PersonaConfig {
  return parsePersonaConfigBytes(JSON.stringify(file), join(root, 'config.json'), root, { home: join(root, 'home') })
}

/** The one persona, as the plan names it. */
const ALPHA_REF = { key: 'alpha', name: 'alpha', index: 0 }

/** The loader's top-level keys other than `personas`: the server-wide settings. */
const SERVER_WIDE_KEYS = PERSONA_TOP_LEVEL_KEYS.filter((key) => key !== 'personas')

/** The plan's persona setting classes, by name. */
const CLASSES: Record<string, readonly string[]> = {
  DESTRUCTIVE_SETTINGS,
  IN_PLACE_SETTINGS,
  NEXT_LAUNCH_SETTINGS,
}

/**
 * The plan setting each channel-entry key is compared as: a channel's `id`
 * is membership in the persona's channel set (`channels`), its `delivery` a
 * kept channel's mode (`delivery`).
 */
const CHANNEL_FIELD_SETTING: Record<string, string> = { id: 'channels', delivery: 'delivery' }

/**
 * Persona fields that no plan class compares on purpose: a change to one is
 * rightly `no effective change` (`name` is destructive, so it is not here).
 * There are none: every persona field's change has an effect.
 */
const UNCOMPARED_PERSONA_FIELDS: readonly string[] = []

/**
 * Every leaf field of a persona entry, named as the plan names its setting:
 * a top-level entry key as itself, a `dm` key as `dm.<key>`, an `invited`
 * key as `invited.<key>` and a channel key through `CHANNEL_FIELD_SETTING`
 * (`channels[].<key>` when unmapped, so it matches no class).
 */
function personaLeafSettings(): string[] {
  return PERSONA_ENTRY_KEYS.flatMap((key): string[] => {
    if (key === 'dm') return PERSONA_DM_KEYS.map((k) => `dm.${k}`)
    if (key === 'channels') return CHANNEL_ENTRY_KEYS.map((k) => CHANNEL_FIELD_SETTING[k] ?? `channels[].${k}`)
    return [key]
  })
}

describe('every persona field the loader accepts is classified', () => {
  // When this fails after a key was added to PERSONA_ENTRY_KEYS,
  // PERSONA_DM_KEYS, PERSONA_INVITED_KEYS or CHANNEL_ENTRY_KEYS: decide what
  // an edit of the new field does to a running persona and add it to exactly one of
  // DESTRUCTIVE_SETTINGS (instance torn down and brought up),
  // IN_PLACE_SETTINGS (applied in place, with its comparison in
  // personaSectionChanges) or NEXT_LAUNCH_SETTINGS (takes effect at the next
  // launch), then give it a preview line in tests/reload-preview.test.ts. A
  // new channel-entry key also needs its entry in CHANNEL_FIELD_SETTING. Only
  // a field whose change genuinely has no effect goes in
  // UNCOMPARED_PERSONA_FIELDS. When it fails after a class list gained or
  // lost a name, the list and the loader disagree: fix whichever is wrong.
  test('the entry, dm and channel keys map exactly onto the three setting classes', () => {
    const classified = Object.values(CLASSES).flat()
    expect([...personaLeafSettings()].sort()).toEqual([...classified, ...UNCOMPARED_PERSONA_FIELDS].sort())
  })

  test('no setting is in two classes', () => {
    const all = [...Object.values(CLASSES).flat(), ...UNCOMPARED_PERSONA_FIELDS]
    expect(all.filter((setting, i) => all.indexOf(setting) !== i)).toEqual([])
  })

  // The preview reports a persona's own next-launch settings in
  // NEXT_LAUNCH_SETTINGS order, so the order is part of what it shows.
  test('next-launch settings preserve order with the new Agent Folder beside the directory and Agent last', () => {
    expect([...NEXT_LAUNCH_SETTINGS]).toEqual([
      'claude_config_dir',
      'codex_home',
      'model',
      'effort',
      'append_system_prompt_file',
      'system_prompt_mode',
      'queued_ack_reaction',
      'ack_reaction',
      'agent',
      'agent_delivery',
      'busy_send_timing',
    ])
  })
})

/**
 * The next-launch settings with no top-level value: set on a persona entry
 * only, so no persona inherits them and none is a persona default.
 */
const NEXT_LAUNCH_WITHOUT_TOP_LEVEL: readonly string[] = ['codex_home', 'model', 'effort', 'agent', 'agent_delivery', 'busy_send_timing']

describe('every top-level key the loader accepts is compared', () => {
  // A top-level key is a persona default when a persona entry accepts it too:
  // the persona inherits it when its entry omits it. When this fails, a key
  // both levels accept needs an inherited-default rule, with either an
  // immediate reminder update or a next-launch change. When it fails after a
  // setting was added to NEXT_LAUNCH_SETTINGS: give the setting a top-level
  // key in PERSONA_TOP_LEVEL_KEYS (and INHERITED_DEFAULTS in
  // src/reload-plan.ts) if a persona inherits it, or else add it to
  // NEXT_LAUNCH_WITHOUT_TOP_LEVEL.
  test('the persona defaults are the next-launch settings with a top-level value and the immediate reminder setting', () => {
    const entryKeys = new Set<string>(PERSONA_ENTRY_KEYS)
    const defaults = PERSONA_TOP_LEVEL_KEYS.filter((key) => entryKeys.has(key))
    const inherited = NEXT_LAUNCH_SETTINGS.filter((setting) => !NEXT_LAUNCH_WITHOUT_TOP_LEVEL.includes(setting))
    expect(NEXT_LAUNCH_SETTINGS).toEqual([
      'claude_config_dir', 'codex_home', 'model', 'effort',
      'append_system_prompt_file', 'system_prompt_mode', 'queued_ack_reaction', 'ack_reaction',
      'agent', 'agent_delivery', 'busy_send_timing',
    ])
    expect(inherited).toEqual([...INHERITED_DEFAULTS])
    expect([...defaults].sort()).toEqual([...inherited, 'stop_hook_bootstrap'].sort())
    expect(IN_PLACE_SETTINGS).toContain('stop_hook_bootstrap')
  })

  // When this fails for an own-only setting: it gained a top-level key or left
  // NEXT_LAUNCH_SETTINGS. Either is a change of its reload effect; if
  // intended, move it out of NEXT_LAUNCH_WITHOUT_TOP_LEVEL and update the
  // persona-defaults rule above and its row in docs/testing-guide.md.
  test.each([...NEXT_LAUNCH_WITHOUT_TOP_LEVEL])('%s is a next-launch setting with no top-level value', (setting) => {
    expect(NEXT_LAUNCH_WITHOUT_TOP_LEVEL).toContain(setting)
    expect(NEXT_LAUNCH_SETTINGS as readonly string[]).toContain(setting)
    expect(PERSONA_ENTRY_KEYS as readonly string[]).toContain(setting)
    expect(PERSONA_TOP_LEVEL_KEYS as readonly string[]).not.toContain(setting)
  })

  function plan(top: Record<string, unknown>): ValidChangePlan {
    const result = buildChangePlan(parse(input()), { kind: 'valid', config: parse(input(top)) }, {
      realPath: (p) => p,
    })
    if (!result.valid) throw new Error(result.error)
    return result
  }

  /**
   * A valid value differing from the default for every server-wide key. When
   * the key-set test below fails after a key was added to the loader's
   * top-level list, add a row here; the per-key test then shows whether the
   * plan compares it under its own name.
   */
  const CHANGED_VALUES = (): Record<string, unknown> => ({
    bind: '0.0.0.0',
    port: 3200,
    session_restart_delay: 61,
    messages_waiting_grace_period: 121,
    health_check_interval: 121,
    box_admin_channel: 'C0ADMIN01',
    exit_timeout: 121,
    stop_timeout: 31,
    mcp_config_path: join(root, 'other-mcp.json'),
    append_system_prompt_file: join(root, 'prompt.md'),
    cozempic_prescription: 'gentle',
    system_prompt_mode: 'none',
    fresh_system_prompt: false,
    message_archive_db: join(root, 'archive.db'),
    claude_config_dir: join(root, 'claude-default'),
    resume_enabled: false,
    agent_director_poll_interval_ms: 2000,
    // In range: the default plus the lower bound stays well under the upper.
    agent_director_call_timeout_ms: DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS + MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
    stop_hook_bootstrap: false,
    cron_table_path: join(root, 'other-crontab'),
    cron_log_path: join(root, 'other-cron.log'),
    cron_log_max_bytes: 1024,
    queued_ack_reaction: 'hourglass',
    ack_reaction: 'eyes',
    reply_chunk_limit: 2000,
    reply_chunk_mode: 'length',
    channel_mode: 'open',
  })

  test('every server-wide key has a changed value to try', () => {
    expect(Object.keys(CHANGED_VALUES()).sort()).toEqual([...SERVER_WIDE_KEYS].sort())
  })

  /**
   * The setting entry a change of only `key` gives: an inherited default
   * names the persona that inherits it; the switch names the mode it turns
   * on and every persona present in both configurations.
   */
  function expectedSetting(key: string): ServerSettingChange {
    if ((INHERITED_DEFAULTS as readonly string[]).includes(key) || key === 'stop_hook_bootstrap') return { name: key, inheritedBy: [ALPHA_REF] }
    if (key === MODE_SWITCH_SETTING) {
      // The mode the candidate's switch picks.
      const mode = channelModeOf(parse(input({ [key]: CHANGED_VALUES()[key] })))
      return { name: key, mode, personas: [ALPHA_REF] }
    }
    return { name: key }
  }

  // When this fails for a key: the plan reads each server-wide setting off
  // the resolved config by its top-level name, so the resolver
  // (resolvePersonaConfig in src/config.ts) must carry the key under that
  // name, and the plan's comparison must see the change.
  test.each(SERVER_WIDE_KEYS)('changing only %s is one changed setting', (key) => {
    const result = plan({ [key]: CHANGED_VALUES()[key] })

    expect(result.settings).toEqual([expectedSetting(key)])
    const inherited = INHERITED_DEFAULTS.find(setting => setting === key)
    if (inherited !== undefined) {
      expect(result.nextLaunch).toEqual([{ ...ALPHA_REF, own: [], inherited: [inherited] }])
      expect(result.unchanged).toEqual([])
    }
    expect(result.noEffectiveChange).toBe(false)
  })
})

/** The plan of the `after` file-form config against the applied `before` one. */
function planBetween(before: PersonaConfigInput, after: PersonaConfigInput): ValidChangePlan {
  const result = buildChangePlan(parse(before), { kind: 'valid', config: parse(after) }, {
    realPath: (p) => p,
  })
  if (!result.valid) throw new Error(result.error)
  return result
}

/** A plan's classes, by persona key: what each row below compares as a whole. */
interface Classes {
  added: string[]
  removed: string[]
  destructive: [string, readonly string[]][]
  inPlace: [string, readonly string[]][]
  credentials: string[]
  /** Own next-launch settings. */
  nextLaunch: [string, readonly string[]][]
  unchanged: string[]
  settings: ServerSettingChange[]
  noEffectiveChange: boolean
}

function classesOf(plan: ValidChangePlan): Classes {
  return {
    added: plan.added.map((p) => p.key),
    removed: plan.removed.map((p) => p.key),
    destructive: plan.destructive.map((p) => [p.key, p.settings]),
    inPlace: plan.inPlace.map((p) => [p.key, p.settings]),
    credentials: plan.credentials.map((p) => p.key),
    nextLaunch: plan.nextLaunch.map((p) => [p.key, p.own]),
    unchanged: plan.unchanged.map((p) => p.key),
    settings: plan.settings,
    noEffectiveChange: plan.noEffectiveChange,
  }
}

/** Classes with every class empty and an effective change, then `c`. */
function classes(c: Partial<Classes>): Classes {
  return {
    added: [],
    removed: [],
    destructive: [],
    inPlace: [],
    credentials: [],
    nextLaunch: [],
    unchanged: [],
    settings: [],
    noEffectiveChange: false,
    ...c,
  }
}

describe('normalized agent_delivery transitions', () => {
  type Declaration = AgentDelivery | 'missing' | 'invalid' | 'other-invalid'
  const rows: Array<{
    before: Declaration; after: Declaration; changed: boolean; agentChange?: AgentServiceChange
    reason?: PersonaRefusalReason
  }> = [
    { before: 'missing', after: 'typed', changed: true, agentChange: { kind: 'bring-up', agent: 'claude', agentDelivery: 'typed' } },
    { before: 'invalid', after: 'busy_send', changed: true, agentChange: { kind: 'bring-up', agent: 'claude', agentDelivery: 'busy_send' } },
    { before: 'typed', after: 'missing', changed: true, agentChange: { kind: 'refuse' }, reason: 'agent_delivery_missing' },
    { before: 'busy_send', after: 'invalid', changed: true, agentChange: { kind: 'refuse' }, reason: 'agent_delivery_invalid' },
    { before: 'missing', after: 'invalid', changed: true, agentChange: { kind: 'refusal-changed' }, reason: 'agent_delivery_invalid' },
    { before: 'invalid', after: 'missing', changed: true, agentChange: { kind: 'refusal-changed' }, reason: 'agent_delivery_missing' },
    { before: 'missing', after: 'missing', changed: false, reason: 'agent_delivery_missing' },
    { before: 'invalid', after: 'other-invalid', changed: false, reason: 'agent_delivery_invalid' },
    { before: 'typed', after: 'typed', changed: false },
    { before: 'busy_send', after: 'busy_send', changed: false },
    { before: 'typed', after: 'busy_send', changed: true },
    { before: 'busy_send', after: 'typed', changed: true },
  ]

  function declaration(value: Declaration): PersonaConfig {
    const config = parse(input())
    const persona = requireSupportedPersona(config.personas[0])
    if (value === 'missing' || value === 'invalid') config.personas = [refusedPersona(persona, value)]
    else if (value === 'other-invalid') {
      // A different rejected value normalizes to the same refusal kind.
      config.personas = parsePersonaConfigBytes(JSON.stringify(input({}, { agent_delivery: 'unsupported' as AgentDelivery })), join(root, 'config.json'), root).personas
    } else config.personas = [{ ...requireClaudePersona(persona), agent_delivery: value }]
    return config
  }

  test.each(rows)('$before to $after: one normalized class and unchanged apply metadata', ({ before, after, changed, agentChange, reason }) => {
      expect(IN_PLACE_SETTINGS).not.toContain('agent_delivery')
      expect(NEXT_LAUNCH_SETTINGS).toContain('agent_delivery')
      expect(UNCOMPARED_PERSONA_FIELDS).not.toContain('agent_delivery')
      const previous = declaration(before), candidate = declaration(after)
      const nextLaunch = changed && !agentChange
      const plan = buildChangePlan(previous, { kind: 'valid', config: candidate }, { realPath: p => p })
      if (!plan.valid) throw new Error(plan.error)
      expect(classesOf(plan))
        .toEqual(classes(changed
          ? nextLaunch ? { nextLaunch: [['alpha', ['agent_delivery']]] } : { inPlace: [['alpha', ['agent_delivery']]] }
          : { unchanged: ['alpha'], noEffectiveChange: true }))
      expect(plan.inPlace).toEqual(agentChange ? [{ ...ALPHA_REF, settings: ['agent_delivery'], agentChange }] : [])
      if (nextLaunch) {
        if ((before !== 'typed' && before !== 'busy_send') || (after !== 'typed' && after !== 'busy_send')) {
          throw new Error('next-Launch row must have two supported values')
        }
        expect(plan.nextLaunch).toEqual([{ ...ALPHA_REF, own: ['agent_delivery'], inherited: [], agentDelivery: { before, after } }])
      } else expect(plan.nextLaunch).toEqual([])
      expect(plan.refused).toEqual(reason ? [{ ...ALPHA_REF, reason, reasonText: buildPersonaRefusalReason(reason) }] : [])
      expect(changePlanCounts(plan)).toEqual({ added: 0, removed: 0, destructive: 0, inPlace: changed ? 1 : 0, credentials: 0, settings: 0 })
      expect(applyStepInputs(plan, previous, candidate)).toEqual({
        previous, applied: candidate, removed: [], added: [], destructiveOld: [], destructiveNew: [],
        inPlace: agentChange ? [{ previous: previous.personas[0], persona: candidate.personas[0], settings: ['agent_delivery'], agentChange }] : [],
        credentials: [], credentialsBroken: [], refused: plan.refused,
      })
  })

  test.each(['remove', 'add', 'destructive restore', 'destructive refusal', 'rename'] as const)(
    '%s: identity classification takes precedence over the service transition', kind => {
      const previous = declaration(kind === 'destructive refusal' ? 'typed' : 'missing')
      const candidate = declaration(kind === 'destructive restore' ? 'typed' : 'invalid')
      let expected: Partial<Classes>
      if (kind === 'remove') { candidate.personas = []; expected = { removed: ['alpha'] } }
      else if (kind === 'add') { previous.personas = []; expected = { added: ['alpha'] } }
      else if (kind === 'rename') {
        candidate.personas = [{ ...candidate.personas[0]!, key: 'beta', name: 'beta' }]
        expected = { removed: ['alpha'], added: ['beta'] }
      } else {
        candidate.personas = [{ ...candidate.personas[0]!, working_directory: join(root, 'moved') }]
        expected = { destructive: [['alpha', ['working_directory']]] }
      }
      const plan = buildChangePlan(previous, { kind: 'valid', config: candidate }, { realPath: p => p })
      if (!plan.valid) throw new Error(plan.error)
      expect(classesOf(plan)).toEqual(classes(expected))
      const oldRefusal: RefusedPersonaChange = { ...ALPHA_REF, reason: 'agent_delivery_missing', reasonText: buildPersonaRefusalReason('agent_delivery_missing') }
      expect(plan.removed.map(p => p.previousRefusal)).toEqual(kind === 'remove' || kind === 'rename' ? [oldRefusal] : [])
      expect(plan.destructive.map(p => p.previousRefusal)).toEqual(kind === 'destructive restore' ? [oldRefusal] : kind === 'destructive refusal' ? [undefined] : [])
      expect(changePlanCounts(plan)).toEqual({
        added: expected.added?.length ?? 0, removed: expected.removed?.length ?? 0,
        destructive: expected.destructive?.length ?? 0, inPlace: 0, credentials: 0, settings: 0,
      })
      const inputs = applyStepInputs(plan, previous, candidate)
      expect(inputs.inPlace).toEqual([])
      expect(inputs.removed).toEqual(kind === 'remove' || kind === 'rename' ? previous.personas : [])
      expect(inputs.destructiveOld).toEqual(kind.startsWith('destructive') ? previous.personas : [])
      expect(inputs.destructiveNew).toEqual(kind.startsWith('destructive') ? candidate.personas : [])
      expect(inputs.added).toEqual(kind === 'add' || kind === 'rename' ? candidate.personas : [])
      // Lifecycle eligibility guards those projected identities before bring-up.
    },
  )
})

/** The top-level settings of each channel mode: the switch absent, and the switch on. */
const DECLARATIVE_TOP: Record<string, unknown> = {}
const FUNGIBLE_TOP: Record<string, unknown> = { [MODE_SWITCH_SETTING]: 'open' }

describe.each(['strict', 'open'] as const)('Agent service classification in %s mode', (channel_mode) => {
  const agentInput = (agent: unknown): PersonaConfigInput => {
    const file = input({ channel_mode })
    if (agent === undefined) Reflect.deleteProperty(file.personas[0]!, 'agent')
    else Object.assign(file.personas[0]!, { agent })
    if (agent === CODEX_PROFILE.agent) { Reflect.deleteProperty(file.personas[0]!, 'agent_delivery'); Reflect.deleteProperty(file.personas[0]!, 'busy_send_timing') }
    return file
  }

  test.each([
    ['missing to supported', undefined, 'claude', 'bring-up'],
    ['unsupported to supported', 'unknown', 'claude', 'bring-up'],
    ['missing to Codex', undefined, 'codex', 'bring-up'],
    ['Codex to unsupported', 'codex', 'unknown', 'refuse'],
    ['supported to missing', 'claude', undefined, 'refuse'],
    ['supported to unsupported', 'claude', 'unknown', 'refuse'],
    ['missing to unsupported', undefined, 'unknown', 'refusal-changed'],
    ['unsupported to missing', 'unknown', undefined, 'refusal-changed'],
  ] as const)('%s counts Agent once and forwards the confirmed transition', (_label, before, after, kind) => {
    const previous = parse(agentInput(before))
    const candidate = parse(agentInput(after))
    const plan = planBetween(agentInput(before), agentInput(after))
    expect(classesOf(plan)).toEqual(classes({ inPlace: [['alpha', ['agent']]] }))
    expect(changePlanCounts(plan)).toEqual({ added: 0, removed: 0, destructive: 0, inPlace: 1, credentials: 0, settings: 0 })
    const change = plan.inPlace[0]!.agentChange
    expect(change?.kind).toBe(kind)
    expect(plan.refused.map(p => [p.key, p.reason])).toEqual(isSupportedAgent(after) ? [] : [['alpha', after === undefined ? 'missing' : 'unsupported']])
    const inputs = applyStepInputs(plan, previous, candidate)
    expect(inputs.inPlace[0]!.agentChange).toEqual(change)
    expect(inputs.refused).toEqual(plan.refused)
    expect([inputs.credentials, inputs.credentialsBroken, inputs.removed, inputs.added, inputs.destructiveOld, inputs.destructiveNew]).toEqual([[], [], [], [], [], []])
    assertNoLeak({ plan, inputs })
  })

  test.each([
    ['missing', undefined, undefined],
    ['supported', 'claude', 'claude'],
    ['supported Codex', 'codex', 'codex'],
    ['unsupported spellings', 'unknown', 'another'],
    ['unsupported types', { rejected: true }, false],
  ] as const)('%s rewrites have no effective Agent change', (_label, before, after) => {
    const plan = planBetween(agentInput(before), agentInput(after))
    expect(classesOf(plan)).toEqual(classes({ unchanged: ['alpha'], noEffectiveChange: true }))
    expect(changePlanCounts(plan)).toEqual({ added: 0, removed: 0, destructive: 0, inPlace: 0, credentials: 0, settings: 0 })
    expect(plan.refused).toHaveLength(isSupportedAgent(after) ? 0 : 1)
    assertNoLeak(plan)
  })

  test('rejected secret-bearing Agent values are never plan facts', () => {
    const plan = planBetween(agentInput('claude'), agentInput(fakeToken(BOT_TOKEN_PREFIX, 'rejected-agent')))
    expect(plan.inPlace[0]!.agentChange?.kind).toBe('refuse')
    expect(plan.refused[0]!.reason).toBe('unsupported')
    assertNoLeak(plan)
  })

  test.each(['to Codex', 'to Claude', 'Codex folder'] as const)('%s is next-launch only, counted once, with no lifecycle projection', kind => {
    const before = input({ channel_mode }, { agent: kind === 'to Codex' ? CLAUDE_PROFILE.agent : CODEX_PROFILE.agent })
    const after = input({ channel_mode }, kind === 'to Claude'
      ? { agent: CLAUDE_PROFILE.agent }
      : { agent: CODEX_PROFILE.agent, ...(kind === 'Codex folder' ? { codex_home: join(root, 'changed-account') } : {}) })
    const plan = planBetween(before, after)
    const own = kind === 'Codex folder' ? ['codex_home'] : [kind === 'to Codex' ? 'codex_home' : 'claude_config_dir', 'agent', 'agent_delivery']
    expect(classesOf(plan)).toEqual(classes({ nextLaunch: [['alpha', own]] }))
    expect(changePlanCounts(plan)).toEqual({ added: 0, removed: 0, destructive: 0, inPlace: 1, credentials: 0, settings: 0 })
    const inputs = applyStepInputs(plan, parse(before), parse(after))
    expect([inputs.inPlace, inputs.credentials, inputs.credentialsBroken, inputs.removed, inputs.added, inputs.destructiveOld, inputs.destructiveNew]).toEqual([[], [], [], [], [], [], []])
    const { previous, applied, refused, ...actions } = inputs
    expect(Object.values(actions)).toEqual(Object.values(actions).map(() => []))
    assertNoLeak({ plan, inputs })
  })
})

/** The plan class a row lands in, with the `src/` list that class's settings come from. */
const PLAN_CLASSES = {
  destructive: DESTRUCTIVE_SETTINGS,
  inPlace: IN_PLACE_SETTINGS,
  nextLaunch: NEXT_LAUNCH_SETTINGS,
} as const satisfies Record<string, readonly string[]>
type PlanClass = keyof typeof PLAN_CLASSES

describe('a persona change is classified by the section in force when both configurations are in one mode', () => {
  // Rows: the mode both configurations are in, alpha's entry before and
  // after, and the class and setting the change lands in. The declarative
  // rows of the 0.11.1 classes are in tests/reload-preview.test.ts; here only
  // the rows each mode adds or changes, and the next-launch settings with no
  // top-level value in both modes.
  test.each<[string, Record<string, unknown>, Partial<PersonaInput>, Partial<PersonaInput>, PlanClass, string]>([
    ['open: a channel change', FUNGIBLE_TOP, {}, { channels: [{ id: 'C0A0001', delivery: 'all' }, { id: 'C0A0002', delivery: 'all' }] }, 'inPlace', 'channels'],
    ['open: a delivery change', FUNGIBLE_TOP, {}, { channels: [{ id: 'C0A0001', delivery: 'off' }] }, 'inPlace', 'delivery'],
    ['open: a destination change', FUNGIBLE_TOP, { channels: [{ id: 'C0A0001', delivery: 'all' }, { id: 'C0A0002', delivery: 'all' }] }, { channels: [{ id: 'C0A0001', delivery: 'all' }, { id: 'C0A0002', delivery: 'all' }], permission_prompts: 'C0A0002' }, 'inPlace', 'permission_prompts'],
    ['strict: a model change', DECLARATIVE_TOP, { model: 'opus' }, { model: 'sonnet' }, 'nextLaunch', 'model'],
    ['open: a model change', FUNGIBLE_TOP, { model: 'opus' }, { model: 'sonnet' }, 'nextLaunch', 'model'],
    ['strict: an effort change', DECLARATIVE_TOP, { effort: 'high' }, { effort: 'max' }, 'nextLaunch', 'effort'],
    ['open: an effort change', FUNGIBLE_TOP, { effort: 'high' }, { effort: 'max' }, 'nextLaunch', 'effort'],
    [
      'fungible: a dm.enabled change',
      FUNGIBLE_TOP,
      { dm: { enabled: false, contact: 'U0A0001' } },
      { dm: { enabled: true, contact: 'U0A0001' } },
      'inPlace',
      'dm.enabled',
    ],
    [
      'fungible: a dm.contact change',
      FUNGIBLE_TOP,
      { dm: { enabled: false, contact: 'U0A0001' } },
      { dm: { enabled: false, contact: 'U0A0002' } },
      'inPlace',
      'dm.contact',
    ],
    ['fungible: a working_directory change', FUNGIBLE_TOP, {}, { working_directory: '~/moved-work' }, 'destructive', 'working_directory'],
    ['fungible: a stop_hook_bootstrap change', FUNGIBLE_TOP, {}, { stop_hook_bootstrap: false }, 'inPlace', 'stop_hook_bootstrap'],
    ['declarative: reaction_notices turned off', DECLARATIVE_TOP, {}, { reaction_notices: false }, 'inPlace', 'reaction_notices'],
    ['fungible: reaction_notices turned off', FUNGIBLE_TOP, {}, { reaction_notices: false }, 'inPlace', 'reaction_notices'],
    ['declarative: reaction_notices restored by removing false', DECLARATIVE_TOP, { reaction_notices: false }, {}, 'inPlace', 'reaction_notices'],
    ['fungible: reaction_notices restored by writing true', FUNGIBLE_TOP, { reaction_notices: false }, { reaction_notices: true }, 'inPlace', 'reaction_notices'],
    ['declarative: an own ack_reaction change', DECLARATIVE_TOP, {}, { ack_reaction: 'eyes' }, 'nextLaunch', 'ack_reaction'],
    ['fungible: an own ack_reaction change', FUNGIBLE_TOP, {}, { ack_reaction: 'eyes' }, 'nextLaunch', 'ack_reaction'],
    [
      'declarative: an own queued_ack_reaction change to Off',
      DECLARATIVE_TOP,
      {},
      { queued_ack_reaction: false },
      'nextLaunch',
      'queued_ack_reaction',
    ],
    [
      'fungible: an own queued_ack_reaction change to Off',
      FUNGIBLE_TOP,
      {},
      { queued_ack_reaction: false },
      'nextLaunch',
      'queued_ack_reaction',
    ],
    [
      'declarative: an own append_system_prompt_file change',
      DECLARATIVE_TOP,
      {},
      { append_system_prompt_file: '~/own-prompt.md' },
      'nextLaunch',
      'append_system_prompt_file',
    ],
    [
      'fungible: an own append_system_prompt_file change',
      FUNGIBLE_TOP,
      {},
      { append_system_prompt_file: '~/own-prompt.md' },
      'nextLaunch',
      'append_system_prompt_file',
    ],
    ['declarative: an own system_prompt_mode change', DECLARATIVE_TOP, {}, { system_prompt_mode: 'none' }, 'nextLaunch', 'system_prompt_mode'],
    ['fungible: an own system_prompt_mode change', FUNGIBLE_TOP, {}, { system_prompt_mode: 'none' }, 'nextLaunch', 'system_prompt_mode'],
  ])('%s lands in its class', (_label, top, before, after, cls, setting) => {
    expect(PLAN_CLASSES[cls] as readonly string[]).toContain(setting)
    expect(channelModeOf(parse(input(top, after)))).toBe(channelModeOf(parse(input(top, before))))

    const result = planBetween(input(top, before), input(top, after))

    expect(classesOf(result)).toEqual(
      classes({
        [cls]: [['alpha', [setting]]],
        unchanged: [],
        noEffectiveChange: false,
      }),
    )
  })
})

describe('a change of the switch alone modifies no persona, in each direction', () => {
  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['absent to true', {}, { [MODE_SWITCH_SETTING]: 'open' }],
    ['false to true', { [MODE_SWITCH_SETTING]: 'strict' }, { [MODE_SWITCH_SETTING]: 'open' }],
    ['true to absent', { [MODE_SWITCH_SETTING]: 'open' }, {}],
    ['true to false', { [MODE_SWITCH_SETTING]: 'open' }, { [MODE_SWITCH_SETTING]: 'strict' }],
  ])('the switch from %s is one effective changed setting, the switch with its personas', (_label, from, to) => {
    const mode = channelModeOf(parse(input(to)))
    expect(mode).not.toBe(channelModeOf(parse(input(from))))

    const result = planBetween(input(from), input(to))

    // No persona is modified, recorded, destructive, added or removed.
    expect(classesOf(result)).toEqual(
      classes({
        unchanged: ['alpha'],
        settings: [{ name: MODE_SWITCH_SETTING, mode, personas: [ALPHA_REF] }],
      }),
    )
  })
})

describe('writing a key\'s default where it was absent (or removing it) is no effective change', () => {
  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['the switch, absent to false', {}, { [MODE_SWITCH_SETTING]: 'strict' }],
    ['the switch, false to absent', { [MODE_SWITCH_SETTING]: 'strict' }, {}],
    ['fresh_system_prompt, absent to true', {}, { fresh_system_prompt: true }],
    ['fresh_system_prompt, true to absent', { fresh_system_prompt: true }, {}],
  ])('%s changes no setting and no persona', (_label, from, to) => {
    expect(classesOf(planBetween(input(from), input(to)))).toEqual(classes({ unchanged: ['alpha'], noEffectiveChange: true }))
  })

  test.each<[string, Record<string, unknown>, Partial<PersonaInput>, Partial<PersonaInput>]>([
    ['declarative: reaction_notices, absent to true', DECLARATIVE_TOP, {}, { reaction_notices: true }],
    ['declarative: reaction_notices, true to absent', DECLARATIVE_TOP, { reaction_notices: true }, {}],
    ['fungible: reaction_notices, absent to true', FUNGIBLE_TOP, {}, { reaction_notices: true }],
    ['fungible: reaction_notices, true to absent', FUNGIBLE_TOP, { reaction_notices: true }, {}],
  ])('%s changes no setting and no persona', (_label, top, before, after) => {
    expect(classesOf(planBetween(input(top, before), input(top, after)))).toEqual(classes({ unchanged: ['alpha'], noEffectiveChange: true }))
  })
})
