import { requireClaudePersona, makeMultiPersonaConfig, makePersona, refusedPersona, requireSupportedPersona } from './test-helpers/persona-config.ts'
import { resolvePersonaAgentFolder, personaKey, renderPersonaRef, resolvePersonaTarget } from '../src/persona-identity.ts'
/**
 * reload-preview.test.ts — Tests for the structured change plan and the
 * pending-change preview in src/reload-plan.ts: `buildChangePlan`, `changePlanCounts`,
 * `renderChangePlanCounts`, `renderPreviewLines`, `renderPreview`,
 * `renderPreviewLogLines`, `renderInvalidLogLine` and `isCredentialsBroken`,
 * plus facts the caller could not gather (`FACT_UNKNOWN`). A changed
 * claude_config_dir (own, inherited from a changed top-level default, or
 * alongside a destructive modify) that cannot be resolved, or could not be
 * checked, gets a warning on its line, as an
 * added persona that cannot come up does; only such a persona is
 * asked about. A persona's own Operator Prompt File that cannot be read, or
 * could not be checked, warns the same way on each line listing the persona
 * for a prompt key (own next-launch, destructive, added, and grouped by
 * cause on the inherited top-level line); only the personas whose own file
 * the plan consults are asked about, and the warning changes nothing else.
 *
 * A persona's own `model` and `effort` are next-launch settings in a clause
 * group of their own: one case pins that group's clause literally and checks
 * `nextLaunchClause` against it; every other expectation builds its clause
 * through `nextLaunchClause`. Beside a changed `claude_config_dir` the line
 * states one effect per group, in group order, and the directory warning ends
 * only the `claude_config_dir` effect. No rendered form holds a model value.
 *
 * Every function here is pure, so the tests call them directly: configs are
 * resolved from file-form JSON with `parsePersonaConfigBytes` (defaults and
 * inheritance as the loader applies them), and every I/O fact (real paths,
 * credentials digests, bring-up states, why an added persona cannot come up)
 * is injected as data. One row change kind pins its class, its
 * effect wording, the `DESTRUCTIVE:` prefix exactly when the persona is
 * retired, and its header count. Every server-wide setting has a wording
 * group; the channel_mode switch's line is built through modeSwitchLine,
 * with a pin case per direction. Both modes keep channel-list, delivery and
 * destination edits active. What the detection tick gathers and when
 * it writes and logs the preview is covered in tests/reload.test.ts.
 *
 * The retired lines: one case pins a removal's line and a
 * destructive modify's line literally, character for character, and checks
 * `removedLine` and `destructiveLine` against them; every other case builds
 * its expected removal or destructive line through those two builders, from
 * a plan entry the case states itself. No line of any kind says "destroyed"
 *
 *
 * Every rendered output (preview lines, the joined text and both log forms)
 * goes through `render`, which runs `assertNoLeak` over it; fixtures carry
 * sentinel-bearing fake tokens (credentials causes, a malformed config, a
 * token pasted as a key name) so a leak would fail.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CLAUDE_PROFILE, CODEX_PROFILE, agentProfileFor } from '../src/agent-profiles.ts'
import { resetClientForTests, setClientForTests } from '../src/agent-director-client.ts'
import { makeStubCallLog, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { restoredAgentClause as importFreeRestored, REFUSED_AGENT_KEPT_CLAUSE as importFreeRefused, agentSwitchClause as importFreeSwitch, AGENT_FOLDER_NEXT_LAUNCH_CLAUSE as importFreeFolder, mcpUrlChangeClause as importFreeMcp, REVIEW_OMISSION_CLAUSE, REVIEW_FUTURE_CLAUSE, REVIEW_RESET_CLAUSE, REVIEW_RETENTION_CLAUSE } from '../src/reload-preview-clauses.ts'
import { OPERATOR_PROMPT_FILE_NOT_REGULAR } from '../src/bot-system-prompt.ts'
import {
  AGENT_DELIVERY_VALUES,
  buildPersonaRefusalReason,
  channelModeOf,
  isSupportedPersona,
  missingPersonaAgentReason,
  unsupportedPersonaAgentReason,
  configReadFailurePredicate,
  DEFAULT_ACK_REACTION,
  DEFAULT_QUEUED_ACK_REACTION,
  DM_DESTINATION,
  MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  parsePersonaConfigBytes,
  PERSONA_TOP_LEVEL_KEYS,
  TEST_MEASUREMENTS_KEY,
  type PersonaConfig,
  type PersonaConfigInput,
  type PersonaInput,
  type AgentDelivery,
  type PersonaRefusalReason,
} from '../src/config.ts'
import type { PersonaBringUpState } from '../src/persona-bringup-controller.ts'
import type { MembershipReading } from '../src/channel-membership.ts'
import type { ReviewedChannelEffect } from '../src/shared-channels.ts'
import { credentialsReadProblem } from '../src/persona-credentials.ts'
import {
  escapeCause,
  PERSONA_CONFIG_DIR_UNRESOLVABLE,
  PERSONA_CREDENTIALS_INVALID,
  PERSONA_CREDENTIALS_REFUSED,
  PERSONA_DIRECTORY_MISSING,
  PERSONA_SLACK_UNREACHABLE,
} from '../src/persona-diagnostics.ts'
import * as previewClauses from '../src/reload-preview-clauses.ts'
import type { PersonaBringUpStep } from '../src/persona-start.ts'
import { applyStepInputs } from '../src/reload-apply.ts'
import {
  agentDeliveryChangeClause,
  buildChangePlan,
  agentSwitchClause,
  AGENT_FOLDER_NEXT_LAUNCH_CLAUSE,
  mcpUrlChangeClause,
  restoredAgentClause,
  restoredAgentLine,
  refusedAgentLine,
  REFUSED_AGENT_KEPT_CLAUSE,
  reviewedChannelLine,
  type ReviewedChannelView,
  changePlanCounts,
  DESTRUCTIVE_RETIRED_CLAUSE,
  destructiveLine,
  FACT_UNKNOWN,
  inheritedPromptFileWarnings,
  isCredentialsBroken,
  MODE_SWITCH_SETTING,
  modeSwitchLine,
  nextLaunchClause,
  ownPromptFileWarning,
  renderChangePlanCounts,
  renderInvalidLogLine,
  renderPreview,
  renderPreviewLines,
  renderPreviewLogLines,
  PENDING_PREVIEW_TITLE,
  PROMPT_NO_INHERITOR_CLAUSE,
  removedLine,
  restoredAgentDeliveryClause,
  restoredAgentDeliveryLine,
  previousRefusalLine,
  REFUSED_AGENT_CLAUSE,
  type RefusedPersonaChange,
  type AddedPersonaCause,
  type ChangePlan,
  type ChangePlanCandidate,
  type ChangePlanCounts,
  type ChangePlanFacts,
  type DestructivePersonaChange,
  type InheritingPersonaRef,
  type InPlacePersonaChange,
  type InPlaceSetting,
  type InvalidChangePlan,
  type NextLaunchSetting,
  type InheritedDefault,
  type OwnPromptFileProblem,
  type ServerSettingChange,
  type ValidChangePlan,
} from '../src/reload-plan.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, LEAK_SENTINEL, makeCredentials } from './test-helpers/credentials.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let root: string
let home: string
let configPath: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'reload-preview-')))
  home = join(root, 'home')
  configPath = join(root, 'config.json')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** A file-form persona named (and keyed) `name`, in its own `all` channel, with paths under the root. */
function persona(name: string, channel: string, overrides: Partial<PersonaInput> = {}): PersonaInput {
  return makePersona({ name, channels: [{ id: channel, delivery: 'all' }], permission_prompts: channel, ...overrides }, root)
}

/**
 * The applied file-form config: alpha and charlie inherit the top-level
 * `claude_config_dir`; bravo has two channels, a DM contact with DMs off and
 * its own `claude_config_dir`.
 */
function baseInput(): PersonaConfigInput {
  return {
    personas: [
      persona('alpha', 'C0A0001'),
      persona('bravo', 'C0B0001', {
        channels: [
          { id: 'C0B0001', delivery: 'all' },
          { id: 'C0B0002', delivery: 'mentions' },
        ],
        dm: { enabled: false, contact: 'U0B0001' },
        claude_config_dir: join(root, 'bravo-claude'),
      }),
      persona('charlie', 'C0C0001'),
    ],
    claude_config_dir: join(root, 'claude-default'),
  }
}

type EditableInput = PersonaConfigInput & Record<string, unknown>

/** Resolve a file-form config as the loader does in default mode (`~` under the temp home). */
function parse(input: unknown, text: string = JSON.stringify(input, null, 2)): PersonaConfig {
  return parsePersonaConfigBytes(text, configPath, root, { home })
}

/** The applied config: `baseInput()` resolved. */
function applied(): PersonaConfig {
  return parse(baseInput())
}

/** `baseInput()` with `mutate` applied, resolved. */
function edited(mutate: (c: EditableInput) => void): PersonaConfig {
  const input = structuredClone(baseInput()) as EditableInput
  mutate(input)
  return parse(input)
}

/** The file-form entry of `name` in an input being edited. */
function entry(c: PersonaConfigInput, name: string): PersonaInput {
  const found = c.personas.find((p) => p.name === name)
  if (found === undefined) throw new Error(`no persona ${name} in the fixture`)
  return found
}

const valid = (config: PersonaConfig): ChangePlanCandidate => ({ kind: 'valid', config })

/** The candidate's credentials file of a base persona, as the config names it. */
const credentialsOf = (name: string): string => join(root, 'personas', name, 'credentials.json')

/** Paths `realPath` resolves elsewhere (a symlink, say); any other path is its own real path. */
let aliases: Map<string, string>
beforeEach(() => {
  aliases = new Map()
})

/** Facts with the alias-map real path and whatever else the case sets. */
function facts(extra: Partial<ChangePlanFacts> = {}): ChangePlanFacts {
  return {
    operatorPromptFileProblem: () => undefined,
    realPath: (p) => aliases.get(p) ?? p,
    strictRealPath: (p) => aliases.get(p) ?? p,
    agentFolderRealPath: (p) => { const path = resolvePersonaAgentFolder(p, home); return aliases.get(path) ?? path },
    ...extra,
  }
}

/**
 * Credentials facts: digests held by key and current by path, why the content
 * at a path cannot be used, and the keys broken by their credentials now.
 */
function credentialsFacts(opts: {
  held?: Record<string, string>
  current?: Record<string, string>
  problems?: Record<string, string>
  broken?: string[]
  dryRun?: boolean
}): ChangePlanFacts {
  return facts({
    dryRun: opts.dryRun,
    heldCredentialsDigest: (key) => opts.held?.[key],
    currentCredentialsDigest: (path) => opts.current?.[path],
    credentialsProblem: (path) => opts.problems?.[path],
    bringUpState: (key) =>
      opts.broken?.includes(key)
        ? {
            outcome: 'broken',
            causes: { credentials: { step: 'credentials', class: PERSONA_CREDENTIALS_INVALID, cause: 'x' } },
          }
        : { outcome: 'up', causes: {} },
  })
}

/** Fake digests: never shown in any output. */
const DIGEST_OLD = `sha256:${'a'.repeat(64)}`
const DIGEST_NEW = `sha256:${'b'.repeat(64)}`

/**
 * bravo's credentials rotated in place: held and current digests differ at the
 * same path. With `problem`, the new content cannot be used, for that cause.
 */
function bravoRotated(extra: { broken?: string[]; problem?: string } = {}): ChangePlanFacts {
  const { problem, ...rest } = extra
  return credentialsFacts({
    held: { bravo: DIGEST_OLD },
    current: { [credentialsOf('bravo')]: DIGEST_NEW },
    problems: problem === undefined ? undefined : { [credentialsOf('bravo')]: problem },
    ...rest,
  })
}

/** A plan with every class empty (no recorded change included), then `overrides`. */
function planWith(overrides: Partial<ValidChangePlan>): ValidChangePlan {
  return {
    valid: true,
    refused: [],
    added: [],
    destructive: [],
    inPlace: [],
    credentials: [],
    nextLaunch: [],
    unchanged: [],
    settings: [],
    noEffectiveChange: false,
    ...overrides,
    removed: (overrides.removed ?? []).map(p => ({ queueOpenCount: 0, ...p })),
  }
}

/** A plan persona reference; base personas' indexes are their candidate positions. */
const ref = (key: string, index: number) => ({ key, name: key, index })

/** Header counts: zero unless given. */
function counts(c: Partial<ChangePlanCounts>): ChangePlanCounts {
  return { added: 0, removed: 0, destructive: 0, inPlace: 0, credentials: 0, settings: 0, ...c }
}

/** The preview header line for `c`. */
const header = (c: Partial<ChangePlanCounts>): string => `${PENDING_PREVIEW_TITLE} ${renderChangePlanCounts(counts(c))}.`

const NO_EFFECT_LINE =
  'A configuration change is pending; nothing has been applied. no effective change: applying it would change no persona and no server-wide setting.'

const PENDING_FILE = '/state/config.json.pending'

/** Build and render a plan, leak-checking the plan and every rendered form. */
function render(plan: ChangePlan): string[] {
  const lines = renderPreviewLines(plan)
  const text = renderPreview(plan)
  const log = plan.valid ? renderPreviewLogLines(plan, PENDING_FILE) : [renderInvalidLogLine(plan, PENDING_FILE)]
  assertNoLeak({ plan, lines, text, log }, 'preview')
  return lines
}

/** The plan of `candidate` against the applied base config, rendered. */
function preview(candidate: PersonaConfig, f: ChangePlanFacts = facts()): { plan: ValidChangePlan; lines: string[] } {
  const plan = buildChangePlan(applied(), valid(candidate), f)
  if (!plan.valid) throw new Error('expected a valid plan')
  return { plan, lines: render(plan) }
}

const destructiveLines = (lines: string[]): string[] => lines.filter((l) => l.startsWith('DESTRUCTIVE:'))

/** bravo's working directory in the base config. */
const bravoWork = (): string => join(root, 'personas', 'bravo', 'work')

/**
 * bravo's destructive-modify plan entry: `settings` changed, its paths the
 * base ones unless `overrides` moves them. The expected line of a case is
 * `destructiveLine` of this entry.
 */
function bravoDestructive(
  settings: DestructivePersonaChange['settings'],
  overrides: Partial<DestructivePersonaChange> = {},
): DestructivePersonaChange {
  return {
    ...ref('bravo', 1),
    settings,
    credentials_file: credentialsOf('bravo'),
    working_directory: bravoWork(),
    ...overrides,
  }
}

/**
 * `baseInput()` made valid in both channel modes, each persona's own channel
 * being its fungible destination, with the switch at `value`
 * (absent when undefined), then `mutate` applied; resolved.
 */
function switched(value: boolean | undefined, mutate: (c: EditableInput) => void = () => {}): PersonaConfig {
  return edited((c) => {
    if (value !== undefined) c[MODE_SWITCH_SETTING] = value ? 'open' : 'strict'
    mutate(c)
  })
}

/** The plan of `after` against the applied `before` under `f` (every fact clear by default), rendered. */
function previewBetween(
  before: PersonaConfig,
  after: PersonaConfig,
  f: ChangePlanFacts = facts(),
): { plan: ValidChangePlan; lines: string[] } {
  const plan = buildChangePlan(before, valid(after), f)
  if (!plan.valid) throw new Error('expected a valid plan')
  return { plan, lines: render(plan) }
}

/** The base personas, as the plan names them, in base order. */
const baseRefs = () => [ref('alpha', 0), ref('bravo', 1), ref('charlie', 2)]

/** The switch's two directions: its value in the applied config and in the candidate, absent when undefined. */
const SWITCH_DIRECTIONS: [label: string, from: boolean | undefined, to: boolean | undefined][] = [
  ['declarative to fungible', undefined, true],
  ['fungible to declarative', true, undefined],
]

/** A persona's in-place line, built by the renderer from the plan entry the case states. */
const inPlaceLineOf = (change: InPlacePersonaChange): string => renderPreviewLines(planWith({ inPlace: [change] }))[1]!

/** A persona `model` bearing `LEAK_SENTINEL`: `render()` fails if any rendered form or the plan holds it. */
const SENTINEL_MODEL = `claude-${LEAK_SENTINEL}`

/** One clause group's own next-launch effect: its changed keys, then the clause `nextLaunchClause` builds. */
const ownNextLaunchEffect = (settings: Exclude<NextLaunchSetting, 'agent_delivery'>[]): string =>
  `${settings.join(', ')} changed: ${nextLaunchClause(settings[0]!, 'own')}`

// ---------------------------------------------------------------------------
// Added
// ---------------------------------------------------------------------------

describe('added personas', () => {
  test('an added persona beside unchanged ones is the only change, with a line saying it will be brought up', () => {
    const { plan, lines } = preview(edited((c) => c.personas.push(persona('delta', 'C0D0001'))))

    expect(plan).toEqual(
      planWith({
        added: [{ ...ref('delta', 3), cannotComeUp: [] }],
        unchanged: [ref('alpha', 0), ref('bravo', 1), ref('charlie', 2)],
      }),
    )
    expect(changePlanCounts(plan)).toEqual(counts({ added: 1 }))
    expect(lines).toEqual([
      header({ added: 1 }),
      'persona "delta" (key=delta) is added: it will be brought up and launched.',
    ])
  })

  const credentialsCause = (content: string): AddedPersonaCause => {
    const cause = credentialsReadProblem({ ok: true, bytes: Buffer.from(content) })
    if (cause === undefined) throw new Error('fixture content is valid')
    return { step: 'credentials', cause }
  }
  const missingCredentials: AddedPersonaCause = { step: 'credentials', cause: 'credentials file does not exist' }
  const missingDirectory: AddedPersonaCause = { step: 'working-directory', cause: 'working directory does not exist' }

  test.each<[string, () => AddedPersonaCause[], string[]]>([
    [
      'a credentials file of the wrong shape',
      () => [credentialsCause(JSON.stringify([makeCredentials()]))],
      ['credentials file is invalid: not a JSON object'],
    ],
    [
      'a bad token prefix (named by key and rule, never by value)',
      () => [credentialsCause(JSON.stringify(makeCredentials({ bot_token: fakeToken('xoxp-') })))],
      [`credentials file is invalid: bot_token must start with ${BOT_TOKEN_PREFIX}`],
    ],
    [
      'both causes',
      () => [missingCredentials, missingDirectory],
      ['credentials file does not exist', 'working directory does not exist'],
    ],
    [
      // the check's `problem`, without the held persona's consequence.
      'an unresolvable claude_config_dir',
      () => [{ step: 'claude-config-dir', cause: 'claude_config_dir cannot be resolved to a real path (ENOENT: a symlink on its path points to nothing)' }],
      ['claude_config_dir cannot be resolved to a real path (ENOENT: a symlink on its path points to nothing)'],
    ],
    [
      'all three causes, in the bring-up\'s check order',
      () => [missingCredentials, missingDirectory, { step: 'claude-config-dir', cause: 'claude_config_dir cannot be resolved to a real path (EACCES)' }],
      ['credentials file does not exist', 'working directory does not exist', 'claude_config_dir cannot be resolved to a real path (EACCES)'],
    ],
  ])('an added persona with %s says it cannot come up and why', (_label, causes, expected) => {
    const cannotComeUp = causes()
    const { plan, lines } = preview(
      edited((c) => c.personas.push(persona('delta', 'C0D0001'))),
      facts({ addedCannotComeUp: new Map([['delta', cannotComeUp]]) }),
    )

    expect(plan.added).toEqual([{ ...ref('delta', 3), cannotComeUp }])
    expect(lines).toEqual([
      header({ added: 1 }),
      `persona "delta" (key=delta) is added but cannot come up: ${expected.join('; ')}.`,
    ])
  })

  test('an entry with no causes, or for another persona, leaves the added persona able to come up', () => {
    const { plan, lines } = preview(
      edited((c) => c.personas.push(persona('delta', 'C0D0001'))),
      facts({ addedCannotComeUp: new Map([['delta', []], ['echo', [missingDirectory]]]) }),
    )

    expect(plan.added).toEqual([{ ...ref('delta', 3), cannotComeUp: [] }])
    expect(lines[1]).toBe('persona "delta" (key=delta) is added: it will be brought up and launched.')
  })
})

// ---------------------------------------------------------------------------
// Removed and renamed
// ---------------------------------------------------------------------------

describe('removed and renamed personas', () => {
  test("exact lines: a removal says the persona will be retired, a destructive modify that it will be retired and brought up fresh", () => {
    // Fixed paths, compared through the identity real path: nothing is read from disk.
    const ops = { key: 'ops', credentials_file: '/srv/ops/credentials.json', working_directory: '/srv/ops/work' }
    const before = makeMultiPersonaConfig([{ name: 'Ops', ...ops }, { name: 'bravo' }], root)
    const after = makeMultiPersonaConfig([{ name: 'Ops Bot', ...ops, working_directory: '/srv/ops/work-2' }], root)
    const plan = buildChangePlan(before, valid(after), facts())
    if (!plan.valid) throw new Error('expected a valid plan')

    const removal =
      'DESTRUCTIVE: persona "bravo" (key=bravo) is removed: the persona will be retired: its session stopped and never resumed; 0 open queued items kept, delivered only if a persona with the same key is added again.'
    const modify =
      'DESTRUCTIVE: persona "Ops Bot" (key=ops) name changed and working_directory changed to "/srv/ops/work-2": ' +
      'the persona will be retired and brought up fresh: its session stopped and never resumed.'
    expect(render(plan)).toEqual([header({ removed: 1, destructive: 1 }), removal, modify])
    expect(removedLine(plan.removed[0]!)).toBe(removal)
    expect(destructiveLine(plan.destructive[0]!)).toBe(modify)
  })

  test('a removal is one DESTRUCTIVE: line saying the persona will be retired', () => {
    const { plan, lines } = preview(edited((c) => c.personas.splice(1, 1)))

    expect(plan).toEqual(planWith({ removed: [ref('bravo', 1)], unchanged: [ref('alpha', 0), ref('charlie', 1)] }))
    expect(lines).toEqual([header({ removed: 1 }), removedLine(ref('bravo', 1))])
  })

  test('a name change that changes the key is a removal of the old key and an addition of the new', () => {
    const { plan, lines } = preview(edited((c) => (entry(c, 'bravo').name = 'bravo_two')))

    expect(plan.removed).toEqual([{ ...ref('bravo', 1), queueOpenCount: 0 }])
    expect(plan.added).toEqual([{ ...ref('bravo_two', 1), cannotComeUp: [] }])
    expect(plan.destructive).toEqual([])
    expect(changePlanCounts(plan)).toEqual(counts({ added: 1, removed: 1 }))
    expect(destructiveLines(lines)).toEqual([removedLine(ref('bravo', 1))])
    expect(lines).toContain('persona "bravo_two" (key=bravo_two) is added: it will be brought up and launched.')
  })

  test('a name change that keeps the key is a destructive modify', () => {
    const paths = { key: 'ops', credentials_file: join(root, 'ops.json'), working_directory: join(root, 'ops') }
    const before = makeMultiPersonaConfig([{ name: 'Ops', ...paths }], root)
    const after = makeMultiPersonaConfig([{ name: 'Ops Bot', ...paths }], root)
    const plan = buildChangePlan(before, valid(after), facts())
    if (!plan.valid) throw new Error('expected a valid plan')

    const expected: DestructivePersonaChange = { name: 'Ops Bot', index: 0, settings: ['name'], ...paths }
    expect(plan.destructive).toEqual([expected])
    expect(render(plan)).toEqual([header({ destructive: 1 }), destructiveLine(expected)])
  })
})

// ---------------------------------------------------------------------------
// Destructive modify
// ---------------------------------------------------------------------------

describe('destructive modify', () => {
  test.each(['credentials_file', 'working_directory'] as const)(
    'a %s whose real path changed is DESTRUCTIVE: retired, then brought up fresh',
    (setting) => {
      const moved = join(root, 'moved', setting)
      const { plan, lines } = preview(edited((c) => (entry(c, 'bravo')[setting] = moved)))

      const expected = bravoDestructive([setting], { [setting]: moved })
      expect(plan.destructive).toEqual([expected])
      expect(plan.unchanged).toEqual([ref('alpha', 0), ref('charlie', 2)])
      expect(lines).toEqual([header({ destructive: 1 }), destructiveLine(expected)])
    },
  )

  test('both destructive paths changed give one line naming both', () => {
    const { plan, lines } = preview(
      edited((c) => {
        entry(c, 'bravo').credentials_file = join(root, 'new-creds.json')
        entry(c, 'bravo').working_directory = join(root, 'new-work')
      }),
    )

    const expected = bravoDestructive(['credentials_file', 'working_directory'], {
      credentials_file: join(root, 'new-creds.json'),
      working_directory: join(root, 'new-work'),
    })
    expect(plan.destructive).toEqual([expected])
    expect(lines).toEqual([header({ destructive: 1 }), destructiveLine(expected)])
  })
})

// ---------------------------------------------------------------------------
// In place
// ---------------------------------------------------------------------------

describe('agent_delivery next-Launch preview', () => {
  test.each([
    ['typed', 'busy_send', 'persona "bravo" (key=bravo): agent_delivery changed from "typed" to "busy_send": takes effect at its next Launch; the running session keeps its current Agent Delivery until then; its Conversation is kept; claude-slack-channel-bots clean_restart \'bravo\' applies the change at once.'],
    ['busy_send', 'typed', 'persona "bravo" (key=bravo): agent_delivery changed from "busy_send" to "typed": takes effect at its next Launch; the running session keeps its current Agent Delivery until then; its Conversation is kept; claude-slack-channel-bots clean_restart \'bravo\' applies the change at once.'],
  ] as const)('%s to %s pins the entire preview line and import-free builder parity', (beforeValue, afterValue, expected) => {
    const before = baseInput()
    before.personas[1]!.agent_delivery = beforeValue
    const after = structuredClone(before)
    after.personas[1]!.agent_delivery = afterValue
    const { lines } = previewBetween(parse(before), parse(after))
    expect(lines).toEqual([header({ inPlace: 1 }), expected])
    expect(agentDeliveryChangeClause).toBe(previewClauses.agentDeliveryChangeClause)
    expect(`persona "bravo" (key=bravo): ${agentDeliveryChangeClause(beforeValue, afterValue, "'bravo'")}.`).toBe(expected)
    expect(lines[1]).not.toContain('starts fresh')
  })

  test('one counted line per affected Bot in candidate order, escaped once, with no generic clause', () => {
    const unusual = 'quo\'"te\\bot\n\t\r'
    const before = baseInput()
    before.personas[1]!.name = unusual
    before.personas[1]!.agent_delivery = AGENT_DELIVERY_VALUES[0]
    const after = structuredClone(before)
    after.personas[0]!.agent_delivery = AGENT_DELIVERY_VALUES[0]
    after.personas[1]!.agent_delivery = AGENT_DELIVERY_VALUES[1]
    after.personas.reverse()
    const { plan, lines } = previewBetween(parse(before), parse(after))
    expect(plan.noEffectiveChange).toBe(false)
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 2 }))
    expect(lines).toEqual([
      header({ inPlace: 2 }),
      escapeCause(`persona ${renderPersonaRef(unusual)}: agent_delivery changed from "typed" to "busy_send": takes effect at its next Launch; the running session keeps its current Agent Delivery until then; its Conversation is kept; claude-slack-channel-bots clean_restart ${personaKey(unusual)} applies the change at once.`),
      `persona ${renderPersonaRef('alpha')}: ${agentDeliveryChangeClause('busy_send', 'typed', "'alpha'")}.`,
    ])
    expect(lines.every(line => !/[\r\n\t]/.test(line))).toBe(true)
    expect(renderPreviewLogLines(plan, PENDING_FILE).slice(1)).toEqual(lines.slice(1).map(line => `[slack] reload-preview: ${line}`))
  })

  test.each([
    { name: 'planner', target: "'planner'" },
    { name: "O'Brien Bot", target: "'O'\\''Brien Bot'" },
    { name: '--server', target: undefined },
    { name: '-planner', target: undefined },
    { name: 'control\n\t\r\u0000bot', target: undefined },
    { name: 'line\u2028separator', target: undefined },
    { name: 'tick`bot', target: undefined },
  ])('a working one-line command target for $name preserves the Bot reference', ({ name, target }) => {
    const before = baseInput()
    before.personas[1]!.name = name
    before.personas[1]!.agent_delivery = 'typed'
    const after = structuredClone(before)
    after.personas[1]!.agent_delivery = 'busy_send'
    const candidate = parse(after)
    const bot = candidate.personas[1]!
    const { plan, lines } = previewBetween(parse(before), candidate)
    const commandTarget = target ?? personaKey(name)
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      escapeCause(`persona ${renderPersonaRef(name)}: ${agentDeliveryChangeClause('typed', 'busy_send', commandTarget)}.`),
    ])
    expect(lines[1]).toEndWith(`claude-slack-channel-bots clean_restart ${commandTarget} applies the change at once.`)
    expect(lines.every(line => !/[\p{Cc}\u2028\u2029]/u.test(line))).toBe(true)
    expect(renderPreviewLogLines(plan, PENDING_FILE).slice(1)).toEqual(lines.slice(1).map(line => `[slack] reload-preview: ${line}`))
    const operand = target === undefined ? bot.key : name
    expect(resolvePersonaTarget(candidate, operand)).toBe(bot)
    // cleanRestartFormOf is private: its documented named-Bot form accepts
    // exactly nonempty operands that do not start with '-'.
    expect(operand.length).toBeGreaterThan(0)
    expect(operand).not.toStartWith('-')
  })

  test('same parsed declaration after whitespace, key-order and escaped-spelling rewrites keeps no-effective-change wording', () => {
    const before = baseInput()
    before.personas[0]!.agent_delivery = AGENT_DELIVERY_VALUES[0]
    const rewritten = { ...before, personas: before.personas.map(p => Object.fromEntries(Object.entries(p).reverse())) }
    const bytes = JSON.stringify(rewritten, null, 4).replace('"typed"', '"t\\u0079ped"')
    expect(bytes).not.toBe(JSON.stringify(before))
    expect(previewBetween(parse(before), parse(undefined, bytes)).lines).toEqual([NO_EFFECT_LINE])
  })

  test('mixed edits retain one Bot reference and each independent Conversation effect', () => {
    const { plan, lines } = preview(edited(c => {
      const b = entry(c, 'bravo')
      b.agent_delivery = AGENT_DELIVERY_VALUES[0]
      b.channels![1]!.delivery = 'all'
      b.model = SENTINEL_MODEL
    }), bravoRotated())
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1, credentials: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1, credentials: 1 }),
      'persona "bravo" (key=bravo): delivery changed: applied in place immediately, instance kept; ' +
        `${ownNextLaunchEffect(['model'])}; ${agentDeliveryChangeClause('busy_send', 'typed', "'bravo'")}; ` +
        `credentials file ${JSON.stringify(credentialsOf('bravo'))} changed: a new connection opens, then the old one closes, instance kept.`,
    ])
  })

  test('added, removed and destructive Bots keep their ordinary precedence without a delivery-change clause', () => {
    const before = baseInput()
    before.personas[0]!.agent_delivery = AGENT_DELIVERY_VALUES[0]
    before.personas[1]!.agent_delivery = AGENT_DELIVERY_VALUES[0]
    const after = structuredClone(before)
    after.personas.shift()
    entry(after, 'bravo').agent_delivery = AGENT_DELIVERY_VALUES[1]
    entry(after, 'bravo').working_directory = join(root, 'moved')
    after.personas.push(persona('delta', 'C0D0001', { agent_delivery: AGENT_DELIVERY_VALUES[0] }))
    const { plan, lines } = previewBetween(parse(before), parse(after))
    expect(changePlanCounts(plan)).toEqual(counts({ added: 1, removed: 1, destructive: 1 }))
    expect(lines).toHaveLength(4)
    expect(lines[1]).toStartWith('DESTRUCTIVE: persona "alpha" (key=alpha) is removed')
    expect(lines[2]).toStartWith('DESTRUCTIVE: persona "bravo" (key=bravo) working_directory changed')
    expect(lines[3]).toBe('persona "delta" (key=delta) is added: it will be brought up and launched.')
    expect(lines.join('\n')).not.toContain('agent_delivery changed from')
  })
})

describe('refused agent_delivery previews', () => {
  // The sole fixed-text pins for these effects. Config owns the reason sentences.
  const refusalEffect = 'It will be refused and will not run until a valid agent_delivery is added'
  const keptRefusalEffect = `${refusalEffect}; its session and Conversation are kept`
  const restoredEffect = (value: AgentDelivery) =>
    `agent_delivery set to ${JSON.stringify(value)}: applied in place`

  function refusal(key: string, index: number, reason: PersonaRefusalReason = 'agent_delivery_missing'): RefusedPersonaChange {
    return { ...ref(key, index), reason, reasonText: buildPersonaRefusalReason(reason) }
  }

  function refuse(config: PersonaConfig, key: string, reason: 'missing' | 'invalid' = 'missing'): void {
    config.personas = config.personas.map(p => p.key === key ? refusedPersona(requireSupportedPersona(p), reason) : p)
  }

  /** All public rendered forms agree, including single escaping and the log suffix. */
  function expectForms(plan: ValidChangePlan, lines: string[]): void {
    expect(render(plan)).toEqual(lines)
    expect(renderPreview(plan)).toBe(lines.join('\n'))
    expect(renderPreviewLogLines(plan, PENDING_FILE)).toEqual(lines.map((line, i) =>
      `[slack] reload-preview: ${line}${i === 0 ? ` (preview in ${JSON.stringify(PENDING_FILE)})` : ''}`))
  }

  test('import-free clauses and plan re-exports have one owner', () => {
    expect(REFUSED_AGENT_CLAUSE).toBe(refusalEffect)
    expect(previewClauses.REFUSED_AGENT_DELIVERY_KEPT_CLAUSE).toBe(keptRefusalEffect)
    expect(previewClauses.REFUSED_AGENT_CLAUSE).toBe(REFUSED_AGENT_CLAUSE)
    expect(previewClauses.REFUSED_AGENT_KEPT_CLAUSE).toBe(REFUSED_AGENT_KEPT_CLAUSE)
    expect(previewClauses.restoredAgentDeliveryClause).toBe(restoredAgentDeliveryClause)
  })

  test.each([...AGENT_DELIVERY_VALUES])('restoration to %s pins the validated value and complete line', value => {
    const before = applied(), after = applied()
    refuse(before, 'bravo', value === 'typed' ? 'missing' : 'invalid')
    after.personas[1] = { ...requireClaudePersona(requireSupportedPersona(after.personas[1])), agent_delivery: value }
    const { plan } = previewBetween(before, after)
    const line = `persona "bravo" (key=bravo): ${restoredEffect(value)}; ${restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent)}.`
    expect(restoredAgentDeliveryClause(value)).toBe(restoredEffect(value))
    expect(restoredAgentDeliveryLine(ref('bravo', 1), value)).toBe(line)
    expectForms(plan, [header({ inPlace: 1 }), line])
  })

  test.each((['claude', 'codex'] as const).flatMap(prior =>
    (['missing', 'invalid'] as const).flatMap(reason => AGENT_DELIVERY_VALUES.map(value => ({ prior, reason, value }))),
  ))('$prior through $reason delivery refusal restores $value with conditional Conversation preservation', ({ prior, reason, value }) => {
    const raw = baseInput()
    delete raw.personas[1]!.claude_config_dir
    raw.personas[1]!.agent = prior
    if (prior === 'codex') delete raw.personas[1]!.agent_delivery
    const original = parse(raw)
    raw.personas[1]!.agent = 'claude'
    if (reason === 'missing') delete raw.personas[1]!.agent_delivery
    else Object.assign(raw.personas[1]!, { agent_delivery: LEAK_SENTINEL })
    const refused = parse(raw)
    expect(previewBetween(original, refused).plan.refused.map(p => p.reason)).toEqual([
      reason === 'missing' ? 'agent_delivery_missing' : 'agent_delivery_invalid',
    ])
    raw.personas[1]!.agent_delivery = value
    const { plan } = previewBetween(refused, parse(raw))
    expect(plan.destructive).toEqual([])
    expectForms(plan, [header({ inPlace: 1 }),
      `persona "bravo" (key=bravo): ${restoredEffect(value)}; ${restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent)}.`])
    expect(renderPreview(plan)).not.toContain('its Conversation is kept')
    assertNoLeak(renderPreview(plan))
  })

  test.each(['missing', 'invalid'] as const)('%s refusal pins the safe reason and complete kept-identity line', kind => {
    const after = applied()
    refuse(after, 'bravo', kind)
    const p = refusal('bravo', 1, kind === 'missing' ? 'agent_delivery_missing' : 'agent_delivery_invalid')
    const line = `persona "bravo" (key=bravo): ${p.reasonText} ${keptRefusalEffect}.`
    expect(refusedAgentLine(p)).toBe(line)
    expectForms(previewBetween(applied(), after).plan, [header({ inPlace: 1 }), line])
  })

  test.each([false, true])('all-refused candidate (reason changed=%s) lists every refusal in candidate order without raw input', changed => {
    const before = applied()
    refuse(before, 'alpha')
    refuse(before, 'bravo', 'invalid')
    refuse(before, 'charlie', 'invalid')
    const raw = baseInput()
    delete (raw.personas[0] as Partial<PersonaInput>).agent_delivery
    if (changed) Object.assign(raw.personas[0]!, { agent_delivery: fakeToken(BOT_TOKEN_PREFIX, 'new-refusal-kind') })
    Object.assign(raw.personas[1]!, { agent_delivery: fakeToken(BOT_TOKEN_PREFIX, 'rejected') })
    Object.assign(raw.personas[2]!, { agent_delivery: { rejected: LEAK_SENTINEL } })
    raw.personas.reverse()
    const { plan } = previewBetween(before, parse(raw))
    const refusals = [refusal('charlie', 0, 'agent_delivery_invalid'), refusal('bravo', 1, 'agent_delivery_invalid'), refusal('alpha', 2, changed ? 'agent_delivery_invalid' : 'agent_delivery_missing')]
    expect(plan.noEffectiveChange).toBe(!changed)
    expect(plan.refused).toEqual(refusals)
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: changed ? 1 : 0 }))
    expectForms(plan, [changed ? header({ inPlace: 1 }) : NO_EFFECT_LINE, ...refusals.map(refusedAgentLine)])
  })

  test('an unrelated file violation still produces INVALID beside refused declarations', () => {
    const raw = baseInput()
    delete (raw.personas[0] as Partial<PersonaInput>).agent_delivery
    Object.assign(raw, { unknown_config_setting: true })
    let candidate: ChangePlanCandidate
    try { parse(raw); throw new Error('fixture unexpectedly parsed') }
    catch (err) {
      if (!(err instanceof Error) || err.message === 'fixture unexpectedly parsed') throw err
      candidate = { kind: 'invalid', error: err.message }
    }
    const plan = buildChangePlan(applied(), candidate, facts())
    expect(plan.valid).toBe(false)
    expect(render(plan)).toEqual([`INVALID: ${candidate.error} Nothing will be applied.`])
  })

  test('refused addition and destructive new identity have no kept-session promise', () => {
    const after = edited(c => {
      entry(c, 'bravo').working_directory = join(root, 'moved')
      c.personas.push(persona('delta', 'C0D0001'))
    })
    refuse(after, 'bravo', 'invalid')
    refuse(after, 'delta')
    const { plan } = previewBetween(applied(), after)
    const destructive = `DESTRUCTIVE: persona "bravo" (key=bravo) working_directory changed to ${JSON.stringify(join(root, 'moved'))}: the old identity will be retired: its session stopped and never resumed. ` +
      `The new identity is recorded: ${refusal('bravo', 1, 'agent_delivery_invalid').reasonText} ${refusalEffect}.`
    const addition = `persona "delta" (key=delta) is added: ${refusal('delta', 3).reasonText} ${refusalEffect}.`
    expect(destructiveLine(bravoDestructive(['working_directory'], { working_directory: join(root, 'moved') }), refusal('bravo', 1, 'agent_delivery_invalid'))).toBe(destructive)
    expectForms(plan, [header({ destructive: 1, added: 1 }), destructive, addition])
  })

  test('removed and destructive old refusals follow ordinary retirement lines with no additional counts', () => {
    const before = applied()
    refuse(before, 'alpha')
    refuse(before, 'bravo', 'invalid')
    const after = edited(c => {
      c.personas.shift()
      entry(c, 'bravo').working_directory = join(root, 'moved')
    })
    const oldRemoved = refusal('alpha', 0), oldDestructive = refusal('bravo', 1, 'agent_delivery_invalid')
    const removedInfo = `persona "alpha" (key=alpha): the removed identity was refused: ${oldRemoved.reasonText}`
    const oldInfo = `persona "bravo" (key=bravo): the old identity was refused: ${oldDestructive.reasonText}`
    expect(previousRefusalLine(oldRemoved, 'removed')).toBe(removedInfo)
    expect(previousRefusalLine(oldDestructive, 'old')).toBe(oldInfo)
    const { plan } = previewBetween(before, after, facts({ queueOpenCount: key => key === 'alpha' ? 3 : 0 }))
    expectForms(plan, [header({ removed: 1, destructive: 1 }),
      removedLine({ ...ref('alpha', 0), queueOpenCount: 3 }), removedInfo,
      destructiveLine(bravoDestructive(['working_directory'], { index: 0, working_directory: join(root, 'moved') })), oldInfo])
  })

  test('key-changing rename retires the refused old identity and records a refused new identity', () => {
    const before = applied()
    refuse(before, 'alpha')
    const after = edited(c => { entry(c, 'alpha').name = 'renamed' })
    refuse(after, 'renamed', 'invalid')
    const p = refusal('renamed', 0, 'agent_delivery_invalid')
    expectForms(previewBetween(before, after).plan, [header({ removed: 1, added: 1 }),
      removedLine({ ...ref('alpha', 0), queueOpenCount: 0 }), previousRefusalLine(refusal('alpha', 0), 'removed'),
      `persona "renamed" (key=renamed) is added: ${p.reasonText} ${REFUSED_AGENT_CLAUSE}.`])
  })

  test('mixed refusal and other settings share one escaped persona reference in pending and log forms', () => {
    const name = 'quo"te\\bot\nnext\r\t'
    const raw = baseInput()
    raw.personas[1]!.name = name
    const before = parse(raw)
    raw.personas[1]!.channels![1]!.delivery = 'all'
    raw.personas[1]!.model = SENTINEL_MODEL
    Object.assign(raw.personas[1]!, { agent_delivery: fakeToken(BOT_TOKEN_PREFIX, 'invalid') })
    raw.personas.reverse()
    const after = parse(raw)
    const { plan } = previewBetween(before, after)
    expectForms(plan, [header({ inPlace: 1 }),
      `persona ${renderPersonaRef(name)}: delivery changed: applied in place immediately, instance kept; ${ownNextLaunchEffect(['model'])}. ` +
      `${buildPersonaRefusalReason('agent_delivery_invalid')} ${keptRefusalEffect}.`])
    expect(renderPreview(plan)).not.toContain('personas[')
  })

  test.each([false, true])('restoration plus rotated credentials (unusable=%s) uses confirmed content once without reconnect claims', unusable => {
    const before = applied()
    refuse(before, 'bravo')
    const after = edited(c => { entry(c, 'bravo').channels![1]!.delivery = 'all' })
    const problem = unusable ? credentialsReadProblem({ ok: true, bytes: Buffer.from(JSON.stringify(makeCredentials({ bot_token: undefined }))) }) : undefined
    if (unusable) expect(problem).toBeDefined()
    const { plan } = previewBetween(before, after, bravoRotated({ problem }))
    expectForms(plan, [header({ inPlace: 1, credentials: 1 }),
      'persona "bravo" (key=bravo): delivery changed: applied in place immediately, instance kept; ' +
      `${restoredAgentDeliveryClause(requireClaudePersona(requireSupportedPersona(after.personas[1])).agent_delivery)}; ${restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent)}; ` +
      `credentials file ${JSON.stringify(credentialsOf('bravo'))} changed: ${problem === undefined ? 'the new content is used for bring-up' : `it cannot be used (${problem})`}.`])
    expect(renderPreview(plan)).not.toMatch(/old connection|reconnect|new connection opens|personas\[/)
  })
})

describe('in-place changes', () => {
  test.each<[InPlaceSetting, (b: PersonaInput) => void]>([
    ['channels', (b) => b.channels!.push({ id: 'C0B0003', delivery: 'all' })],
    ['channels', (b) => b.channels!.splice(1, 1)],
    // One channel swapped for another: the count is unchanged, the set is not.
    ['channels', (b) => (b.channels![1] = { id: 'C0B0003', delivery: 'mentions' })],
    ['delivery', (b) => (b.channels![1]!.delivery = 'all')],
    ['permission_prompts', (b) => (b.permission_prompts = 'C0B0002')],
    ['dm.enabled', (b) => (b.dm = { enabled: true, contact: 'U0B0001' })],
    ['dm.contact', (b) => (b.dm = { enabled: false, contact: 'U0B0002' })],
    ['reaction_notices', (b) => (b.reaction_notices = false)],
  ])('a %s change is applied in place immediately and keeps the instance', (setting, mutate) => {
    const { plan, lines } = preview(edited((c) => mutate(entry(c, 'bravo'))))

    expect(plan).toEqual(
      planWith({
        inPlace: [{ ...ref('bravo', 1), settings: [setting] }],
        unchanged: [ref('alpha', 0), ref('charlie', 2)],
      }),
    )
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      `persona "bravo" (key=bravo): ${setting} changed: applied in place immediately, instance kept.`,
    ])
  })

  test('several in-place settings of one persona share one line, in the fixed setting order', () => {
    const { lines } = preview(
      edited((c) => {
        const b = entry(c, 'bravo')
        b.dm = { enabled: true, contact: 'U0B0002' }
        b.channels![1]!.delivery = 'all'
      }),
    )

    expect(lines).toEqual([
      header({ inPlace: 1 }),
      'persona "bravo" (key=bravo): delivery, dm.enabled, dm.contact changed: applied in place immediately, instance kept.',
    ])
  })
})

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

describe('credentials changed', () => {
  test('a rotated file at the same path is one non-destructive line naming the persona and path', () => {
    const { plan, lines } = preview(applied(), bravoRotated())

    expect(plan).toEqual(
      planWith({
        credentials: [
          { ...ref('bravo', 1), path: credentialsOf('bravo'), credentialsBroken: false, retrying: false, problem: undefined },
        ],
        unchanged: [ref('alpha', 0), ref('charlie', 2)],
      }),
    )
    expect(lines).toEqual([
      header({ credentials: 1 }),
      `persona "bravo" (key=bravo): credentials file ${JSON.stringify(credentialsOf('bravo'))} changed: ` +
        'a new connection opens, then the old one closes, instance kept.',
    ])
    expect(JSON.stringify({ plan, lines })).not.toContain('sha256:')
  })

  test('a persona broken by its credentials now will be brought up', () => {
    const { plan, lines } = preview(applied(), bravoRotated({ broken: ['bravo'] }))

    expect(plan.credentials).toEqual([
      { ...ref('bravo', 1), path: credentialsOf('bravo'), credentialsBroken: true, retrying: false, problem: undefined },
    ])
    expect(lines).toEqual([
      header({ credentials: 1 }),
      `persona "bravo" (key=bravo): credentials file ${JSON.stringify(credentialsOf('bravo'))} changed: ` +
        'it is broken by its credentials now, so it will be brought up.',
    ])
  })

  const failure = (step: PersonaBringUpStep, cls: string) => ({ step, class: cls, cause: 'x' })
  /** Held for an unresolvable claude_config_dir: its Slack connection is closed, its launch waits. */
  const configDirHold = () => failure('claude-config-dir', PERSONA_CONFIG_DIR_UNRESOLVABLE)

  /** The bring-up states a credentials-changed persona can be in. */
  const STATES = {
    brokenLocally: { outcome: 'broken', causes: { credentials: failure('credentials', PERSONA_CREDENTIALS_INVALID) } },
    brokenRefused: { outcome: 'broken', causes: { slack: failure('slack', PERSONA_CREDENTIALS_REFUSED) } },
    brokenOther: { outcome: 'broken', causes: { slack: failure('slack', 'error') } },
    retryingSlack: { outcome: 'retrying', causes: { slack: failure('slack', PERSONA_SLACK_UNREACHABLE) } },
    retryingDirectory: {
      outcome: 'retrying',
      causes: { directory: failure('working-directory', PERSONA_DIRECTORY_MISSING) },
    },
    up: { outcome: 'up', causes: {} },
    /** Its first Slack attempt is in flight: no outcome yet, so no connection yet. */
    firstAttempt: { outcome: undefined, causes: {} },
    /** Held for its claude_config_dir: no connection, its launch waits for the directory. */
    heldConfigDir: { outcome: 'retrying', causes: { configDir: configDirHold() } },
    /** Slack unreachable at its bring-up and held for its claude_config_dir too. */
    heldAndRetryingSlack: {
      outcome: 'retrying',
      causes: { slack: failure('slack', PERSONA_SLACK_UNREACHABLE), configDir: configDirHold() },
    },
  } satisfies Record<string, PersonaBringUpState>

  test.each<[string, PersonaBringUpState | undefined, boolean, boolean]>([
    ['broken by a locally invalid credentials file', STATES.brokenLocally, true, false],
    ['broken because Slack refused its token', STATES.brokenRefused, true, false],
    ['broken by another Slack error', STATES.brokenOther, false, false],
    ['retrying: Slack unreachable', STATES.retryingSlack, false, true],
    ['retrying: working directory missing', STATES.retryingDirectory, false, true],
    ['up', STATES.up, false, false],
    ['in its first Slack attempt (no outcome yet)', STATES.firstAttempt, false, true],
    ['held for its claude_config_dir, with no connection', STATES.heldConfigDir, false, true],
    ['retrying for Slack and held for its claude_config_dir', STATES.heldAndRetryingSlack, false, true],
    [
      'held for its claude_config_dir with its working directory missing too',
      { outcome: 'retrying', causes: { directory: failure('working-directory', PERSONA_DIRECTORY_MISSING), configDir: configDirHold() } },
      false,
      true,
    ],
    [
      'broken because Slack refused its token, with the claude_config_dir hold beside it',
      { outcome: 'broken', causes: { slack: failure('slack', PERSONA_CREDENTIALS_REFUSED), configDir: configDirHold() } },
      true,
      false,
    ],
    ['the controller does not know', undefined, false, false],
  ])('a persona %s is credentials-broken and retrying exactly as its state says', (_label, state, broken, retrying) => {
    const { plan } = preview(applied(), { ...bravoRotated(), bringUpState: () => state })

    expect(isCredentialsBroken(state)).toBe(broken)
    expect(plan.credentials.map((p) => [p.credentialsBroken, p.retrying, p.problem])).toEqual([[broken, retrying, undefined]])
  })

  /** A credentials cause the check gives for `content` (sentinel-bearing), so a leak through the cause would show. */
  const causeOf = (content: string): string => {
    const cause = credentialsReadProblem({ ok: true, bytes: Buffer.from(content) })
    if (cause === undefined) throw new Error('fixture content is valid')
    return cause
  }
  const MISSING = 'credentials file does not exist'
  const DIRECTORY = 'credentials file is a directory'
  const NOT_REGULAR = 'credentials file is not a regular file'
  const NOT_JSON = (): string => causeOf(`{"bot_token": ${JSON.stringify(fakeToken(BOT_TOKEN_PREFIX))}`)
  const BAD_PREFIX = (): string => causeOf(JSON.stringify(makeCredentials({ bot_token: fakeToken('xoxp-') })))
  const EXTRA_KEY = (): string => causeOf(JSON.stringify(makeCredentials({ [fakeToken(BOT_TOKEN_PREFIX)]: 'pasted' })))

  /**
   * Every credentials effect (credentials row): the bring-up
   * state (`FACT_UNKNOWN` when it could not be queried) by whether the new
   * content can be used (`problem`, undefined when it can). `rest` is the
   * line after `credentials file "<path>" changed`, spelled out in full.
   */
  test.each<[string, PersonaBringUpState | undefined | typeof FACT_UNKNOWN, (() => string) | undefined, (cause: string) => string]>([
    ['up, content valid', STATES.up, undefined, () => ': a new connection opens, then the old one closes, instance kept.'],
    ['up, file missing', STATES.up, () => MISSING, (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`],
    ['up, a directory', STATES.up, () => DIRECTORY, (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`],
    ['up, not a regular file', STATES.up, () => NOT_REGULAR, (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`],
    ['up, malformed JSON holding a token', STATES.up, NOT_JSON, (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`],
    ['up, a bad token prefix', STATES.up, BAD_PREFIX, (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`],
    ['up, a token pasted as a key name', STATES.up, EXTRA_KEY, (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`],
    [
      'unknown to the controller (taken as not broken), content valid',
      undefined,
      undefined,
      () => ': a new connection opens, then the old one closes, instance kept.',
    ],
    [
      'unknown to the controller, file missing',
      undefined,
      () => MISSING,
      (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`,
    ],
    [
      'broken by another Slack error (not by its credentials), content valid',
      STATES.brokenOther,
      undefined,
      () => ': a new connection opens, then the old one closes, instance kept.',
    ],
    [
      'broken by another Slack error, content invalid',
      STATES.brokenOther,
      BAD_PREFIX,
      (c) => `, but it cannot be used (${c}): the current connection is kept, instance kept.`,
    ],
    [
      'retrying (Slack unreachable), content valid',
      STATES.retryingSlack,
      undefined,
      () => ': it has no connection yet, so it retries with the new content, instance kept.',
    ],
    [
      'retrying (working directory missing), content valid',
      STATES.retryingDirectory,
      undefined,
      () => ': it has no connection yet, so it retries with the new content, instance kept.',
    ],
    [
      'retrying (Slack unreachable), file missing',
      STATES.retryingSlack,
      () => MISSING,
      (c) => `, but it cannot be used (${c}): it keeps retrying with its current content, instance kept.`,
    ],
    [
      'retrying (working directory missing), malformed JSON holding a token',
      STATES.retryingDirectory,
      NOT_JSON,
      (c) => `, but it cannot be used (${c}): it keeps retrying with its current content, instance kept.`,
    ],
    [
      'in its first Slack attempt (no outcome yet), content valid',
      STATES.firstAttempt,
      undefined,
      () => ': it has no connection yet, so it retries with the new content, instance kept.',
    ],
    [
      'in its first Slack attempt (no outcome yet), file missing',
      STATES.firstAttempt,
      () => MISSING,
      (c) => `, but it cannot be used (${c}): it keeps retrying with its current content, instance kept.`,
    ],
    [
      'held for its claude_config_dir, content valid: it has no connection, so it retries with the new content',
      STATES.heldConfigDir,
      undefined,
      () => ': it has no connection yet, so it retries with the new content, instance kept.',
    ],
    [
      'held for its claude_config_dir, file missing',
      STATES.heldConfigDir,
      () => MISSING,
      (c) => `, but it cannot be used (${c}): it keeps retrying with its current content, instance kept.`,
    ],
    [
      'retrying for Slack and held for its claude_config_dir, content valid',
      STATES.heldAndRetryingSlack,
      undefined,
      () => ': it has no connection yet, so it retries with the new content, instance kept.',
    ],
    [
      'broken by its local credentials check, content valid',
      STATES.brokenLocally,
      undefined,
      () => ': it is broken by its credentials now, so it will be brought up.',
    ],
    [
      'broken by Slack refusing its token, content valid',
      STATES.brokenRefused,
      undefined,
      () => ': it is broken by its credentials now, so it will be brought up.',
    ],
    [
      'broken by its local credentials check, file missing',
      STATES.brokenLocally,
      () => MISSING,
      (c) => `, but it cannot be used (${c}): it stays broken by its credentials.`,
    ],
    [
      'broken by Slack refusing its token, a bad token prefix',
      STATES.brokenRefused,
      BAD_PREFIX,
      (c) => `, but it cannot be used (${c}): it stays broken by its credentials.`,
    ],
    [
      'whose state could not be queried, content valid',
      FACT_UNKNOWN,
      undefined,
      () => '; whether it is broken by its credentials now could not be checked.',
    ],
    [
      'whose state could not be queried, malformed JSON holding a token',
      FACT_UNKNOWN,
      NOT_JSON,
      (c) => `, but it cannot be used (${c}); whether it is broken by its credentials now could not be checked.`,
    ],
  ])('a persona %s: its credentials line states the effect', (_label, state, problemOf, rest) => {
    const problem = problemOf?.()
    const { plan, lines } = preview(applied(), { ...bravoRotated({ problem }), bringUpState: () => state })

    expect(plan.credentials.map((p) => p.problem)).toEqual([problem])
    expect(changePlanCounts(plan)).toEqual(counts({ credentials: 1 }))
    expect(lines).toEqual([
      header({ credentials: 1 }),
      `persona "bravo" (key=bravo): credentials file ${JSON.stringify(credentialsOf('bravo'))} changed${rest(problem ?? '')}`,
    ])
    // `render` ran assertNoLeak over the plan and every form: a cause from sentinel-bearing content leaked nothing.
  })

  test('why the content cannot be used is asked only for a credentials-changed persona, by its path, and never in dry run', () => {
    const asked: string[] = []
    const recording = (dryRun: boolean): ChangePlanFacts => ({
      ...bravoRotated(),
      dryRun,
      credentialsProblem: (path) => {
        asked.push(path)
        return MISSING
      },
    })

    const { plan } = preview(applied(), recording(false))
    expect(plan.credentials.map((p) => [p.key, p.problem])).toEqual([['bravo', MISSING]])
    expect(new Set(asked)).toEqual(new Set([credentialsOf('bravo')]))

    asked.length = 0
    const dry = preview(applied(), recording(true))
    expect(dry.plan.credentials).toEqual([])
    expect(dry.lines).toEqual([NO_EFFECT_LINE])
    expect(asked).toEqual([])
  })

  test.each<[string, () => { candidate: PersonaConfig; facts: ChangePlanFacts }]>([
    [
      'in dry run',
      () => ({
        candidate: applied(),
        facts: credentialsFacts({ dryRun: true, held: { bravo: DIGEST_OLD }, current: { [credentialsOf('bravo')]: DIGEST_NEW } }),
      }),
    ],
    [
      'when nothing is held',
      () => ({ candidate: applied(), facts: credentialsFacts({ current: { [credentialsOf('bravo')]: DIGEST_NEW } }) }),
    ],
    [
      'when the file was not read',
      () => ({ candidate: applied(), facts: credentialsFacts({ held: { bravo: DIGEST_OLD } }) }),
    ],
    [
      'when the digests are equal',
      () => ({
        candidate: applied(),
        facts: credentialsFacts({ held: { bravo: DIGEST_OLD }, current: { [credentialsOf('bravo')]: DIGEST_OLD } }),
      }),
    ],
  ])('credentials never count as changed %s', (_label, setup) => {
    const { candidate, facts: f } = setup()
    const { plan, lines } = preview(candidate, f)

    expect(plan.credentials).toEqual([])
    expect(plan.noEffectiveChange).toBe(true)
    expect(lines).toEqual([NO_EFFECT_LINE])
  })

  test('a changed credentials_file path with changed content is a destructive modify only', () => {
    const moved = join(root, 'moved-creds.json')
    const { plan, lines } = preview(
      edited((c) => (entry(c, 'bravo').credentials_file = moved)),
      credentialsFacts({ held: { bravo: DIGEST_OLD }, current: { [moved]: DIGEST_NEW, [credentialsOf('bravo')]: DIGEST_NEW } }),
    )

    expect(plan.credentials).toEqual([])
    expect(plan.destructive.map((p) => p.key)).toEqual(['bravo'])
    expect(changePlanCounts(plan)).toEqual(counts({ destructive: 1 }))
    expect(lines.filter((l) => l.includes('credentials file'))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Agent service transitions.
// ---------------------------------------------------------------------------

describe('Agent service preview', () => {
  test('the clauses pin the conditional conversation promise and own no final punctuation', () => {
    expect(restoredAgentClause('claude', 'claude')).toBe(
      'agent set to "claude": applied in place; it will be brought up when this change is confirmed; ' +
      'its conversation is kept if it runs on "claude" (every conversation started by an earlier release runs on "claude"); ' +
      'otherwise its next launch is an agent switch: it starts a new conversation on "claude", and the earlier conversation is not resumed, even after switching back',
    )
    expect(REFUSED_AGENT_KEPT_CLAUSE).toBe('It will not run until a supported agent is added; its session and conversation are kept')
    expect(restoredAgentClause).toBe(importFreeRestored)
    expect(REFUSED_AGENT_KEPT_CLAUSE).toBe(importFreeRefused)
    expect(restoredAgentLine(ref('alpha', 0), CLAUDE_PROFILE.agent))
      .toBe('persona "alpha" (key=alpha): ' + restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent) + '.')
    expect(refusedAgentLine({ ...ref('alpha', 0), reason: 'missing', reasonText: missingPersonaAgentReason() }))
      .toBe('persona "alpha" (key=alpha): ' + missingPersonaAgentReason() + ' ' + REFUSED_AGENT_KEPT_CLAUSE + '.')
  })

  test.each(['add', 'remove'] as const)('%s: one counted Bot line per change, in candidate order', (direction) => {
    const without = baseInput()
    for (const name of ['alpha', 'bravo']) Reflect.deleteProperty(entry(without, name), 'agent')
    const withAgent = structuredClone(without)
    for (const name of ['alpha', 'bravo']) entry(withAgent, name).agent = 'claude'
    const before = direction === 'add' ? without : withAgent
    const after = structuredClone(direction === 'add' ? withAgent : without)
    after.personas.reverse()
    const { plan, lines } = previewBetween(parse(before), parse(after))
    expect(plan.noEffectiveChange).toBe(false)
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 2 }))
    expect(lines).toEqual([
      header({ inPlace: 2 }),
      ...['bravo', 'alpha'].map((name, index) => direction === 'add'
        ? restoredAgentLine(ref(name, index + 1), CLAUDE_PROFILE.agent)
        : refusedAgentLine({ ...ref(name, index + 1), reason: 'missing', reasonText: missingPersonaAgentReason() })),
    ])
  })

  test('an unusual Bot name is escaped on one line, with other in-place and next-launch effects retained', () => {
    const before = baseInput()
    Reflect.deleteProperty(entry(before, 'bravo'), 'agent')
    const name = 'bravo "quoted"\nnext\\line'
    entry(before, 'bravo').name = name
    const after = structuredClone(before)
    const bot = entry(after, name)
    bot.agent = 'claude'
    bot.stop_hook_bootstrap = false
    bot.model = 'sonnet'
    const { plan, lines } = previewBetween(parse(before), parse(after))
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      `persona ${renderPersonaRef(name, plan.inPlace[0]!.key)}: stop_hook_bootstrap changed: applied in place immediately, instance kept; ` +
        `${restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent)}; model changed: ${nextLaunchClause('model', 'own')}.`,
    ])
    expect(lines[1]).toContain(JSON.stringify(name))
    expect(lines.every(line => !/[\r\n]/.test(line))).toBe(true)
    expect(lines[1]!.split('agent set to')).toHaveLength(2)
  })

  test('formatting and escaped spelling of the same parsed declaration retain no effective change', () => {
    const file = baseInput()
    entry(file, 'bravo').agent = 'claude'
    const rewritten = JSON.stringify(file, null, 4).replace('"agent": "claude"', '"agent": "\\u0063laude"')
    expect(rewritten).not.toBe(JSON.stringify(file))
    const { plan, lines } = previewBetween(parse(file), parse(undefined, rewritten))
    expect(plan.noEffectiveChange).toBe(true)
    expect(lines).toEqual([NO_EFFECT_LINE])
  })

  test('added, removed and destructively modified Bots keep their existing precedence', () => {
    const before = baseInput()
    entry(before, 'alpha').agent = 'claude'
    Reflect.deleteProperty(entry(before, 'bravo'), 'agent')
    const after = structuredClone(before)
    after.personas = after.personas.filter(p => p.name !== 'alpha')
    after.personas.push(persona('delta', 'C0D0001', { agent: 'claude' }))
    entry(after, 'bravo').agent = 'claude'
    entry(after, 'bravo').working_directory = join(root, 'moved')
    const { plan, lines } = previewBetween(parse(before), parse(after))
    expect(changePlanCounts(plan)).toEqual(counts({ added: 1, removed: 1, destructive: 1 }))
    expect(plan.inPlace).toEqual([])
    expect(lines.join('\n')).not.toContain(restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent))
    expect(lines.slice(1)).toEqual([
      removedLine(plan.removed[0]!),
      destructiveLine(plan.destructive[0]!),
      previousRefusalLine(plan.destructive[0]!.previousRefusal!, 'old'),
      'persona "delta" (key=delta) is added: it will be brought up and launched.',
    ])
  })
})

// ---------------------------------------------------------------------------
describe('refused candidate preview forms', () => {
  test.each(['missing', 'unsupported'] as const)('%s: unchanged, newly refused and all-refused candidates remain valid with one explanation each', reason => {
    const before = baseInput()
    const after = structuredClone(before)
    for (const bot of after.personas) {
      if (reason === 'missing') Reflect.deleteProperty(bot, 'agent')
      else Object.assign(bot, { agent: fakeToken(BOT_TOKEN_PREFIX, 'rejected-agent') })
    }
    for (const old of [before, after]) {
      const { plan, lines } = previewBetween(parse(old), parse(after))
      const unchanged = old === after
      expect(plan.valid).toBe(true)
      expect(plan.noEffectiveChange).toBe(unchanged)
      expect(changePlanCounts(plan)).toEqual(counts({ inPlace: unchanged ? 0 : 3 }))
      expect(lines).toEqual([
        unchanged ? NO_EFFECT_LINE : header({ inPlace: 3 }),
        ...after.personas.map((p, index) => refusedAgentLine({
          ...ref(p.name, index), reason,
          reasonText: reason === 'missing' ? missingPersonaAgentReason() : unsupportedPersonaAgentReason(),
        })),
      ])
      expect(lines.join(' ')).not.toContain('refused:')
      expect(lines.join(' ')).not.toContain('personas[')
      expect(lines.join(' ')).not.toMatch(/connection|launched/)
    }
  })

  test('mixed refusal and restoration retain independent effects in one line per persona', () => {
    const before = baseInput()
    Reflect.deleteProperty(entry(before, 'bravo'), 'agent')
    const after = structuredClone(before)
    entry(after, 'bravo').agent = 'claude'
    Reflect.deleteProperty(entry(after, 'alpha'), 'agent')
    entry(after, 'alpha').stop_hook_bootstrap = false
    const { plan, lines } = previewBetween(parse(before), parse(after), bravoRotated())
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 2, credentials: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 2, credentials: 1 }),
      'persona "alpha" (key=alpha): stop_hook_bootstrap changed: applied in place immediately, instance kept. ' +
        missingPersonaAgentReason() + ' ' + REFUSED_AGENT_KEPT_CLAUSE + '.',
      restoredAgentLine(ref('bravo', 1), CLAUDE_PROFILE.agent).slice(0, -1) +
        '; credentials file ' + JSON.stringify(credentialsOf('bravo')) + ' changed: the new content is used for bring-up.',
    ])
    expect(lines.join(' ')).not.toContain('new connection opens')
  })

  test.each([
    ['refused to supported', undefined, 'claude'],
    ['supported to refused', 'claude', undefined],
    ['refused to refused', undefined, 'unsupported'],
  ] as const)('%s replacement retires the old identity instead of promising restoration', (_label, oldAgent, newAgent) => {
    const before = baseInput()
    Object.assign(entry(before, 'bravo'), { agent: oldAgent })
    const after = structuredClone(before)
    Object.assign(entry(after, 'bravo'), { agent: newAgent, working_directory: join(root, 'replacement') })
    const { plan, lines } = previewBetween(parse(before), parse(after))
    expect(changePlanCounts(plan)).toEqual(counts({ destructive: 1 }))
    expect(plan.inPlace).toEqual([])
    expect(lines).toEqual([header({ destructive: 1 }), destructiveLine(plan.destructive[0]!, plan.refused[0]),
      ...(oldAgent === undefined && newAgent === 'claude' ? [previousRefusalLine(plan.destructive[0]!.previousRefusal!, 'old')] : [])])
    expect(lines.join(' ')).not.toContain('agent set to')
    if (newAgent !== 'claude') {
      expect(lines[1]).toBe(
        'DESTRUCTIVE: persona "bravo" (key=bravo) working_directory changed to ' + JSON.stringify(join(root, 'replacement')) +
        ': the old identity will be retired: its session stopped and never resumed. The new identity is recorded: ' +
        (newAgent === undefined ? missingPersonaAgentReason() : unsupportedPersonaAgentReason()) + ' It will not run until a supported agent is added.',
      )
      expect(lines.join(' ')).not.toContain('brought up fresh')
    }
  })

  test('a refused rename retains original-key queued work and explains the new refused addition once', () => {
    const before = baseInput()
    Reflect.deleteProperty(entry(before, 'bravo'), 'agent')
    const after = structuredClone(before)
    entry(after, 'bravo').name = 'delta'
    const { plan, lines } = previewBetween(parse(before), parse(after), facts({ queueOpenCount: () => 2 }))
    expect(changePlanCounts(plan)).toEqual(counts({ added: 1, removed: 1 }))
    expect(plan.removed[0]!.queueOpenCount).toBe(2)
    expect(lines).toEqual([
      header({ added: 1, removed: 1 }), removedLine(plan.removed[0]!),
      previousRefusalLine(plan.removed[0]!.previousRefusal!, 'removed'),
      'persona "delta" (key=delta) is added: ' + missingPersonaAgentReason() + ' It will not run until a supported agent is added.',
    ])
    expect(lines.join(' ')).not.toContain('launched')
  })

  test('a refused unusual name is escaped once and an independent violation still yields INVALID', () => {
    const before = baseInput()
    const after = structuredClone(before)
    const name = 'bravo "quoted"' + String.fromCharCode(10) + 'next'
    entry(before, 'bravo').name = name
    entry(after, 'bravo').name = name
    Reflect.deleteProperty(entry(after, name), 'agent')
    const { lines } = previewBetween(parse(before), parse(after))
    expect(lines[1]).toContain(JSON.stringify(name))
    expect(lines).toHaveLength(2)
    expect(lines[1]!.split(JSON.stringify(name))).toHaveLength(2)
    expect(lines.every(line => !line.includes(String.fromCharCode(10)))).toBe(true)
    Object.assign(after, { unknown_setting: true })
    expect(() => parse(after)).toThrow()
    const invalid = buildChangePlan(parse(before), { kind: 'invalid', error: 'independent configuration violation' }, facts())
    expect(invalid.valid).toBe(false)
    expect(render(invalid)[0]).toStartWith('INVALID:')
  })
})

// ---------------------------------------------------------------------------
// Several changes to one persona
// ---------------------------------------------------------------------------

describe('several changes to one persona', () => {
  test('an in-place and a credentials change give one line with both effects, counted in both classes', () => {
    const { plan, lines } = preview(edited((c) => (entry(c, 'bravo').channels![1]!.delivery = 'all')), bravoRotated())

    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1, credentials: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1, credentials: 1 }),
      'persona "bravo" (key=bravo): delivery changed: applied in place immediately, instance kept; ' +
        `credentials file ${JSON.stringify(credentialsOf('bravo'))} changed: a new connection opens, then the old one closes, instance kept.`,
    ])
  })

  test('an in-place and an own next-launch change give one line, counted once as modified in place', () => {
    const { plan, lines } = preview(
      edited((c) => {
        entry(c, 'bravo').channels![1]!.delivery = 'all'
        entry(c, 'bravo').claude_config_dir = join(root, 'bravo-claude-2')
      }),
    )

    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      'persona "bravo" (key=bravo): delivery changed: applied in place immediately, instance kept; ' +
        'claude_config_dir changed: takes effect at its next launch, which starts fresh (the conversation is not resumed), instance kept until then.',
    ])
  })

  test('an in-place change and own changes in both next-launch groups join with "; ", counted once as modified in place', () => {
    const { plan, lines } = preview(
      edited((c) => {
        const b = entry(c, 'bravo')
        b.stop_hook_bootstrap = false
        b.claude_config_dir = join(root, 'bravo-claude-2')
        b.ack_reaction = false
      }),
    )

    expect(plan.inPlace).toEqual([{ ...ref('bravo', 1), settings: ['stop_hook_bootstrap'] }])
    expect(plan.nextLaunch).toEqual([{ ...ref('bravo', 1), own: ['claude_config_dir', 'ack_reaction'], inherited: [] }])
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      'persona "bravo" (key=bravo): stop_hook_bootstrap changed: applied in place immediately, instance kept; ' +
        `claude_config_dir changed: ${nextLaunchClause('claude_config_dir', 'own')}; ` +
        `ack_reaction changed: ${nextLaunchClause('ack_reaction', 'own')}.`,
    ])
  })

  test('a destructive change with in-place, next-launch and credentials changes counts only as destructive', () => {
    const { plan, lines } = preview(
      edited((c) => {
        const b = entry(c, 'bravo')
        b.working_directory = join(root, 'new-work')
        b.channels![1]!.delivery = 'all'
        b.stop_hook_bootstrap = false
      }),
      bravoRotated(),
    )

    expect(plan.destructive.map((p) => [p.key, p.settings])).toEqual([['bravo', ['working_directory']]])
    expect([plan.inPlace, plan.credentials, plan.nextLaunch]).toEqual([[], [], []])
    expect(changePlanCounts(plan)).toEqual(counts({ destructive: 1 }))
    expect(lines).toHaveLength(2)
    expect(lines[1]!.startsWith('DESTRUCTIVE: persona "bravo" (key=bravo) working_directory changed')).toBe(true)
  })

  test('an in-place change beside own claude_config_dir, model and effort changes: in place first, then one effect per clause group', () => {
    const { plan, lines } = preview(
      edited((c) => {
        const b = entry(c, 'bravo')
        b.channels![1]!.delivery = 'all'
        b.claude_config_dir = join(root, 'bravo-claude-2')
        b.model = SENTINEL_MODEL
        b.effort = 'low'
      }),
    )

    expect(plan).toEqual(
      planWith({
        inPlace: [{ ...ref('bravo', 1), settings: ['delivery'] }],
        nextLaunch: [{ ...ref('bravo', 1), own: ['claude_config_dir', 'model', 'effort'], inherited: [] }],
        unchanged: [ref('alpha', 0), ref('charlie', 2)],
      }),
    )
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      'persona "bravo" (key=bravo): delivery changed: applied in place immediately, instance kept; ' +
        `${ownNextLaunchEffect(['claude_config_dir'])}; ${ownNextLaunchEffect(['model', 'effort'])}.`,
    ])
  })
})

// ---------------------------------------------------------------------------
// Next launch: own and inherited
// ---------------------------------------------------------------------------

describe('next-launch changes', () => {
  const noChange = (): void => {}

  // Rows: the settings changed, bravo's entry in the applied config, its edit
  // in the candidate, and the effect.
  test.each<[NextLaunchSetting[], (b: PersonaInput) => void, (b: PersonaInput) => void, string]>([
    [
      ['claude_config_dir'],
      noChange,
      (b) => (b.claude_config_dir = join(root, 'bravo-claude-2')),
      'claude_config_dir changed: takes effect at its next launch, which starts fresh (the conversation is not resumed), ' +
        'instance kept until then.',
    ],
    [['model'], noChange, (b) => (b.model = SENTINEL_MODEL), `${ownNextLaunchEffect(['model'])}.`],
    [['effort'], noChange, (b) => (b.effort = 'high'), `${ownNextLaunchEffect(['effort'])}.`],
    [
      ['model', 'effort'],
      noChange, (b) => {
        b.effort = 'max'
        b.model = SENTINEL_MODEL
      },
      `${ownNextLaunchEffect(['model', 'effort'])}.`,
    ],
    [
      ['queued_ack_reaction'],
      noChange,
      (b) => (b.queued_ack_reaction = 'hourglass'),
      'queued_ack_reaction changed: takes effect at its next launch or the next server start, whichever comes first, instance kept.',
    ],
    [
      ['ack_reaction'],
      noChange,
      (b) => (b.ack_reaction = false),
      `ack_reaction changed: ${nextLaunchClause('ack_reaction', 'own')}.`,
    ],
    [
      ['queued_ack_reaction'],
      (b) => (b.queued_ack_reaction = false),
      (b) => delete b.queued_ack_reaction,
      `queued_ack_reaction changed: ${nextLaunchClause('queued_ack_reaction', 'own')}.`,
    ],
    [
      ['queued_ack_reaction', 'ack_reaction'],
      noChange,
      (b) => {
        b.ack_reaction = 'eyes'
        b.queued_ack_reaction = false
      },
      `queued_ack_reaction, ack_reaction changed: ${nextLaunchClause('ack_reaction', 'own')}.`,
    ],
    [
      ['append_system_prompt_file'],
      noChange,
      (b) => (b.append_system_prompt_file = join(root, 'bravo-prompt.md')),
      'append_system_prompt_file changed: takes effect at its next launch, instance kept (a conversation started by an ' +
        'earlier release, or resumed with fresh_system_prompt false, gets it at its next fresh conversation).',
    ],
    [
      ['system_prompt_mode'],
      noChange,
      (b) => (b.system_prompt_mode = 'none'),
      `system_prompt_mode changed: ${nextLaunchClause('system_prompt_mode', 'own')}.`,
    ],
    [
      // Its mode changes with its file, so the file change is listed although the mode becomes none.
      ['append_system_prompt_file', 'system_prompt_mode'],
      noChange,
      (b) => {
        b.system_prompt_mode = 'none'
        b.append_system_prompt_file = join(root, 'bravo-prompt.md')
      },
      `append_system_prompt_file, system_prompt_mode changed: ${nextLaunchClause('append_system_prompt_file', 'own')}.`,
    ],
    [
      // Its mode leaves none with its file, so the file change is listed although the mode was none.
      ['append_system_prompt_file', 'system_prompt_mode'],
      (b) => (b.system_prompt_mode = 'none'),
      (b) => {
        b.system_prompt_mode = 'append'
        b.append_system_prompt_file = join(root, 'bravo-prompt.md')
      },
      `append_system_prompt_file, system_prompt_mode changed: ${nextLaunchClause('append_system_prompt_file', 'own')}.`,
    ],
  ])('a persona\'s own %p takes effect at its next launch and counts as modified in place', (settings, before, mutate, effect) => {
    const { plan, lines } = previewBetween(
      edited((c) => before(entry(c, 'bravo'))),
      edited((c) => {
        before(entry(c, 'bravo'))
        mutate(entry(c, 'bravo'))
      }),
    )

    expect(plan).toEqual(
      planWith({
        nextLaunch: [{ ...ref('bravo', 1), own: settings, inherited: [] }],
        unchanged: [ref('alpha', 0), ref('charlie', 2)],
      }),
    )
    expect(lines).toEqual([header({ inPlace: 1 }), `persona "bravo" (key=bravo): ${effect}`])
  })

  test("exact clauses: model and effort share one clause, claude_config_dir's own and top-level clauses are as they were", () => {
    const modelEffort =
      'takes effect at its next launch, which starts fresh (the conversation is not resumed) unless its model and ' +
      'effort then match the ones its conversation started with, instance kept until then'
    expect(nextLaunchClause('model', 'own')).toBe(modelEffort)
    expect(nextLaunchClause('effort', 'own')).toBe(modelEffort)
    expect(nextLaunchClause('claude_config_dir', 'own')).toBe(
      'takes effect at its next launch, which starts fresh (the conversation is not resumed), instance kept until then',
    )
    expect(nextLaunchClause('claude_config_dir', 'top-level')).toBe(
      "takes effect at each one's next launch, which starts fresh (the conversation is not resumed), instance kept until then",
    )
    // No top-level form: model and effort have no top-level value.
    expect(() => nextLaunchClause('model' as 'claude_config_dir', 'top-level')).toThrow()
  })

  test.each<[string, Array<'model' | 'effort'>, (b: PersonaInput) => void, (b: PersonaInput) => void]>([
    ['adding model', ['model'], () => {}, (b) => (b.model = SENTINEL_MODEL)],
    ['removing model', ['model'], (b) => (b.model = SENTINEL_MODEL), () => {}],
    ['changing model', ['model'], (b) => (b.model = 'opus'), (b) => (b.model = SENTINEL_MODEL)],
    ['respelling model (opus to Opus)', ['model'], (b) => (b.model = 'opus'), (b) => (b.model = 'Opus')],
    ['adding effort', ['effort'], () => {}, (b) => (b.effort = 'low')],
    ['removing effort', ['effort'], (b) => (b.effort = 'low'), () => {}],
    ['changing effort', ['effort'], (b) => (b.effort = 'low'), (b) => (b.effort = 'xhigh')],
    [
      'changing both',
      ['model', 'effort'],
      (b) => {
        b.model = 'opus'
        b.effort = 'medium'
      },
      (b) => {
        b.model = SENTINEL_MODEL
        b.effort = 'high'
      },
    ],
  ])('%s is an own next-launch change, compared as written', (_label, own, before, after) => {
    const { plan, lines } = previewBetween(
      edited((c) => before(entry(c, 'bravo'))),
      edited((c) => after(entry(c, 'bravo'))),
    )

    expect(plan).toEqual(
      planWith({
        nextLaunch: [{ ...ref('bravo', 1), own, inherited: [] }],
        unchanged: [ref('alpha', 0), ref('charlie', 2)],
      }),
    )
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(lines).toEqual([header({ inPlace: 1 }), `persona "bravo" (key=bravo): ${ownNextLaunchEffect(own)}.`])
  })

  test('own changes in both clause groups give one line: the claude_config_dir effect, then the reaction effect, joined with "; "', () => {
    const { plan, lines } = preview(
      edited((c) => {
        const b = entry(c, 'bravo')
        b.ack_reaction = false
        b.queued_ack_reaction = 'hourglass'
        b.claude_config_dir = join(root, 'bravo-claude-2')
      }),
    )

    expect(plan.nextLaunch).toEqual([
      { ...ref('bravo', 1), own: ['claude_config_dir', 'queued_ack_reaction', 'ack_reaction'], inherited: [] },
    ])
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      'persona "bravo" (key=bravo): claude_config_dir changed: takes effect at its next launch, which starts fresh ' +
        '(the conversation is not resumed), instance kept until then; queued_ack_reaction, ack_reaction changed: ' +
        'takes effect at its next launch or the next server start, whichever comes first, instance kept.',
    ])
  })

  // Rows: the setting, the applied config's edit (bravo overriding the
  // default, with its own value, emoji or Off, in both configurations), the
  // candidate's top-level change, and the effect. In the prompt-key rows
  // charlie also adds its own value equal to the new default, so it still
  // counts as inheriting; the top-level mode stays append or becomes none, so
  // the earlier-release clause is kept.
  test.each<[InheritedDefault, (c: EditableInput) => void, (c: EditableInput) => void, string]>([
    [
      'claude_config_dir',
      noChange,
      (c) => (c.claude_config_dir = join(root, 'claude-default-2')),
      "takes effect at each one's next launch, which starts fresh (the conversation is not resumed), instance kept until then.",
    ],
    [
      'queued_ack_reaction',
      (c) => (entry(c, 'bravo').queued_ack_reaction = 'hourglass'),
      (c) => (c.queued_ack_reaction = 'tada'),
      "takes effect at each one's next launch or the next server start, whichever comes first, instance kept.",
    ],
    [
      'ack_reaction',
      (c) => (entry(c, 'bravo').ack_reaction = false),
      (c) => (c.ack_reaction = 'eyes'),
      `${nextLaunchClause('ack_reaction', 'top-level')}.`,
    ],
    [
      'append_system_prompt_file',
      (c) => (entry(c, 'bravo').append_system_prompt_file = join(root, 'bravo-prompt.md')),
      (c) => {
        c.append_system_prompt_file = join(root, 'prompt.md')
        entry(c, 'charlie').append_system_prompt_file = join(root, 'prompt.md')
      },
      "takes effect at each one's next launch, instance kept (a conversation started by an earlier release, of any " +
        'persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation).',
    ],
    [
      'system_prompt_mode',
      (c) => (entry(c, 'bravo').system_prompt_mode = 'append'),
      (c) => {
        c.system_prompt_mode = 'none'
        entry(c, 'charlie').system_prompt_mode = 'none'
      },
      `${nextLaunchClause('system_prompt_mode', 'top-level')}.`,
    ],
  ])(
    'a changed top-level %s is one settings line listing exactly its inheritors, with no persona line',
    (setting, before, mutate, effect) => {
      const { plan, lines } = previewBetween(
        edited(before),
        edited((c) => {
          before(c)
          mutate(c)
        }),
      )

      expect(plan.settings).toEqual([{ name: setting, inheritedBy: [ref('alpha', 0), ref('charlie', 2)] }])
      expect(plan.nextLaunch.map((p) => [p.key, p.own, p.inherited])).toEqual([
        ['alpha', [], [setting]],
        ['charlie', [], [setting]],
      ])
      expect(changePlanCounts(plan)).toEqual(counts({ settings: 1 }))
      expect(lines).toEqual([
        header({ settings: 1 }),
        `server-wide setting ${setting} changed: inherited by "alpha" (key=alpha), "charlie" (key=charlie); ${effect}`,
      ])
    },
  )

  const REACTION_SETTINGS = ['queued_ack_reaction', 'ack_reaction'] as const
  test('reaction clauses pin own and inherited timing without a fresh conversation promise', () => {
    for (const setting of REACTION_SETTINGS) {
      expect(nextLaunchClause(setting, 'own')).toBe(
        'takes effect at its next launch or the next server start, whichever comes first, instance kept',
      )
      expect(nextLaunchClause(setting, 'top-level')).toBe(
        "takes effect at each one's next launch or the next server start, whichever comes first, instance kept",
      )
    }
  })

  test.each(REACTION_SETTINGS.flatMap((setting) => [
    [setting, 'name to Off', 'hourglass', false],
    [setting, 'Off to name', false, 'eyes'],
    [setting, 'return from Off to inheritance', false, undefined],
    [setting, 'return from name to inheritance', 'hourglass', undefined],
    [setting, 'name preserved as written', 'eyes', ' eyes '],
  ] as const))('%s: %s is an own change with no lifecycle or template inputs', (setting, _label, beforeValue, afterValue) => {
    const before = edited(c => { entry(c, 'bravo')[setting] = beforeValue })
    const after = edited(c => { entry(c, 'bravo')[setting] = afterValue })
    const { plan, lines } = previewBetween(before, after, facts({
      configDirProblem: () => { throw new Error('reaction-only changes must not check config directories') },
    }))
    expect(plan).toEqual(planWith({
      nextLaunch: [{ ...ref('bravo', 1), own: [setting], inherited: [] }],
      unchanged: [ref('alpha', 0), ref('charlie', 2)],
    }))
    expect(lines).toEqual([header({ inPlace: 1 }), `persona "bravo" (key=bravo): ${ownNextLaunchEffect([setting])}.`])
    expect(applyStepInputs(plan, before, after)).toEqual({
      previous: before, applied: after,
      removed: [], added: [], destructiveOld: [], destructiveNew: [], inPlace: [],
      credentials: [], credentialsBroken: [], refused: [],
    })
  })

  test.each([...REACTION_SETTINGS])('%s: ownership alone makes no effective change in either direction', (setting) => {
    const inherited = applied()
    const own = edited(c => { entry(c, 'bravo')[setting] = inherited[setting] })
    for (const [before, after] of [[inherited, own], [own, inherited]] as const) {
      const { plan, lines } = previewBetween(before, after)
      expect(plan).toEqual(planWith({ unchanged: baseRefs(), noEffectiveChange: true }))
      expect(lines).toEqual([NO_EFFECT_LINE])
    }
  })

  test.each([...REACTION_SETTINGS])('%s: inherited classification follows Effective values even for a newly own value', (setting) => {
    const before = edited(c => {
      c[setting] = 'old'
      entry(c, 'bravo')[setting] = false
      entry(c, 'charlie')[setting] = 'fixed'
    })
    const after = edited(c => {
      c[setting] = 'new'
      entry(c, 'alpha')[setting] = 'new'
      entry(c, 'bravo')[setting] = 'new'
      entry(c, 'charlie')[setting] = 'fixed'
    })
    expect(after.personas[0]!.own_settings[setting]).toBe(true)
    const { plan, lines } = previewBetween(before, after)
    expect(plan).toEqual(planWith({
      nextLaunch: [
        { ...ref('alpha', 0), own: [], inherited: [setting] },
        { ...ref('bravo', 1), own: [setting], inherited: [] },
      ],
      unchanged: [ref('charlie', 2)],
      settings: [{ name: setting, inheritedBy: [ref('alpha', 0)] }],
    }))
    expect(lines).toEqual([
      header({ inPlace: 1, settings: 1 }),
      `persona "bravo" (key=bravo): ${ownNextLaunchEffect([setting])}.`,
      `server-wide setting ${setting} changed: inherited by "alpha" (key=alpha); ${nextLaunchClause(setting, 'top-level')}.`,
    ])
    expect(applyStepInputs(plan, before, after)).toEqual({
      previous: before, applied: after,
      removed: [], added: [], destructiveOld: [], destructiveNew: [], inPlace: [],
      credentials: [], credentialsBroken: [], refused: [],
    })
  })

  test('both reactions keep separate inherited lines and one ordered own clause with correct counts', () => {
    const before = edited(c => {
      entry(c, 'bravo').queued_ack_reaction = false
      entry(c, 'bravo').ack_reaction = false
    })
    const after = edited(c => {
      c.ack_reaction = 'eyes'
      c.queued_ack_reaction = 'hourglass'
      entry(c, 'bravo').ack_reaction = 'wave'
      entry(c, 'bravo').queued_ack_reaction = 'wave'
    })
    const { plan, lines } = previewBetween(before, after)
    const keys = ['queued_ack_reaction', 'ack_reaction'] as const
    expect(plan).toEqual(planWith({
      nextLaunch: [
        { ...ref('alpha', 0), own: [], inherited: [...keys] },
        { ...ref('bravo', 1), own: [...keys], inherited: [] },
        { ...ref('charlie', 2), own: [], inherited: [...keys] },
      ],
      settings: keys.map(name => ({ name, inheritedBy: [ref('alpha', 0), ref('charlie', 2)] })),
    }))
    expect(lines).toEqual([
      header({ inPlace: 1, settings: 2 }),
      `persona "bravo" (key=bravo): ${ownNextLaunchEffect([...keys])}.`,
      ...keys.map(setting => `server-wide setting ${setting} changed: inherited by "alpha" (key=alpha), "charlie" (key=charlie); ${nextLaunchClause(setting, 'top-level')}.`),
    ])
  })

  test.each([...REACTION_SETTINGS])('%s: added and destructive identity changes take precedence over next-launch changes', (setting) => {
    const work = join(root, 'new-work')
    const { plan, lines } = preview(edited(c => {
      c[setting] = 'hourglass'
      entry(c, 'bravo').working_directory = work
      entry(c, 'bravo')[setting] = false
      c.personas.push(persona('delta', 'C0D0001', { [setting]: false }))
    }))
    const destructive = bravoDestructive(['working_directory'], { working_directory: work })
    expect(plan).toEqual(planWith({
      added: [{ ...ref('delta', 3), cannotComeUp: [] }],
      destructive: [destructive],
      nextLaunch: [
        { ...ref('alpha', 0), own: [], inherited: [setting] },
        { ...ref('charlie', 2), own: [], inherited: [setting] },
      ],
      settings: [{ name: setting, inheritedBy: [ref('alpha', 0), ref('charlie', 2)] }],
    }))
    expect(lines).toEqual([
      header({ added: 1, destructive: 1, settings: 1 }),
      destructiveLine(destructive),
      'persona "delta" (key=delta) is added: it will be brought up and launched.',
      `server-wide setting ${setting} changed: inherited by "alpha" (key=alpha), "charlie" (key=charlie); ${nextLaunchClause(setting, 'top-level')}.`,
    ])
  })

  test('a persona that left the old default for a value of its own is marked own, not an inheritor', () => {
    const { plan, lines } = preview(
      edited((c) => {
        c.claude_config_dir = join(root, 'claude-default-2')
        entry(c, 'charlie').claude_config_dir = join(root, 'charlie-claude')
      }),
    )

    expect(plan.settings).toEqual([{ name: 'claude_config_dir', inheritedBy: [ref('alpha', 0)] }])
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1, settings: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1, settings: 1 }),
      'persona "charlie" (key=charlie): claude_config_dir changed: takes effect at its next launch, ' +
        'which starts fresh (the conversation is not resumed), instance kept until then.',
      'server-wide setting claude_config_dir changed: inherited by "alpha" (key=alpha); ' +
        "takes effect at each one's next launch, which starts fresh (the conversation is not resumed), instance kept until then.",
    ])
  })

  test.each<[InheritedDefault, (c: EditableInput) => void]>([
    [
      'queued_ack_reaction',
      (c) => {
        c.queued_ack_reaction = 'tada'
        entry(c, 'charlie').queued_ack_reaction = 'hourglass'
      },
    ],
    [
      'ack_reaction',
      (c) => {
        c.ack_reaction = 'eyes'
        entry(c, 'charlie').ack_reaction = false
      },
    ],
    [
      'append_system_prompt_file',
      (c) => {
        c.append_system_prompt_file = join(root, 'prompt.md')
        entry(c, 'charlie').append_system_prompt_file = join(root, 'charlie-prompt.md')
      },
    ],
  ])('a persona that left the old default %s for its own value, emoji or Off is marked own, not an inheritor', (setting, mutate) => {
    const { plan, lines } = preview(edited(mutate))

    expect(plan.nextLaunch.map((p) => [p.key, p.own, p.inherited])).toEqual([
      ['alpha', [], [setting]],
      ['bravo', [], [setting]],
      ['charlie', [setting], []],
    ])
    expect(plan.settings).toEqual([{ name: setting, inheritedBy: [ref('alpha', 0), ref('bravo', 1)] }])
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1, settings: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1, settings: 1 }),
      `persona "charlie" (key=charlie): ${setting} changed: ${nextLaunchClause(setting, 'own')}.`,
      `server-wide setting ${setting} changed: inherited by "alpha" (key=alpha), "bravo" (key=bravo); ${nextLaunchClause(setting, 'top-level')}.`,
    ])
  })

  test('a persona with its own value that moves to exactly the new default is marked own, not an inheritor', () => {
    const newDefault = join(root, 'claude-default-2')
    const { plan, lines } = preview(
      edited((c) => {
        c.claude_config_dir = newDefault
        entry(c, 'bravo').claude_config_dir = newDefault
      }),
    )

    // bravo's value before was its own bravo-claude, not the old default, so it did not follow the default.
    expect(plan.nextLaunch.map((p) => [p.key, p.own, p.inherited])).toEqual([
      ['alpha', [], ['claude_config_dir']],
      ['bravo', ['claude_config_dir'], []],
      ['charlie', [], ['claude_config_dir']],
    ])
    expect(plan.settings).toEqual([{ name: 'claude_config_dir', inheritedBy: [ref('alpha', 0), ref('charlie', 2)] }])
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1, settings: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1, settings: 1 }),
      'persona "bravo" (key=bravo): claude_config_dir changed: takes effect at its next launch, ' +
        'which starts fresh (the conversation is not resumed), instance kept until then.',
      'server-wide setting claude_config_dir changed: inherited by "alpha" (key=alpha), "charlie" (key=charlie); ' +
        "takes effect at each one's next launch, which starts fresh (the conversation is not resumed), instance kept until then.",
    ])
  })

  // Rows: the setting, its new top-level value, and the inheritors left
  // (bravo keeps its own claude_config_dir, but inherits both reactions and both prompt keys).
  test.each<[NextLaunchSetting, () => string, ReturnType<typeof ref>[]]>([
    ['claude_config_dir', () => join(root, 'claude-default-2'), [ref('alpha', 0)]],
    ['queued_ack_reaction', () => 'tada', [ref('alpha', 0), ref('bravo', 1)]],
    ['ack_reaction', () => 'eyes', [ref('alpha', 0), ref('bravo', 1)]],
    ['append_system_prompt_file', () => join(root, 'prompt.md'), [ref('alpha', 0), ref('bravo', 1)]],
    ['system_prompt_mode', () => 'none', [ref('alpha', 0), ref('bravo', 1)]],
  ])('a destructively modified or added persona is not listed as inheriting a changed default %s', (setting, value, inheritedBy) => {
    const { plan } = preview(
      edited((c) => {
        c[setting] = value()
        entry(c, 'charlie').working_directory = join(root, 'new-work')
        c.personas.push(persona('delta', 'C0D0001'))
      }),
    )

    expect(plan.settings).toEqual([{ name: setting, inheritedBy }])
  })

  test('a destructive modify carrying model and effort changes gets only its DESTRUCTIVE: line; an added persona setting them gets the added line', () => {
    const work = join(root, 'new-work')
    const { plan, lines } = preview(
      edited((c) => {
        const b = entry(c, 'bravo')
        b.working_directory = work
        b.model = SENTINEL_MODEL
        b.effort = 'high'
        c.personas.push(persona('delta', 'C0D0001', { model: SENTINEL_MODEL, effort: 'max' }))
      }),
    )

    const expected = bravoDestructive(['working_directory'], { working_directory: work })
    expect(plan).toEqual(
      planWith({
        destructive: [expected],
        added: [{ ...ref('delta', 3), cannotComeUp: [] }],
        unchanged: [ref('alpha', 0), ref('charlie', 2)],
      }),
    )
    expect(lines).toEqual([
      header({ added: 1, destructive: 1 }),
      destructiveLine(expected),
      'persona "delta" (key=delta) is added: it will be brought up and launched.',
    ])
    for (const line of lines.slice(1)) expect(line).not.toMatch(/model|effort/)
  })

  test('no rendered form and not the plan holds a model value: own, beside claude_config_dir, destructive and added', () => {
    const plan = buildChangePlan(
      applied(),
      valid(
        edited((c) => {
          entry(c, 'alpha').model = SENTINEL_MODEL
          entry(c, 'bravo').claude_config_dir = join(root, 'bravo-claude-2')
          entry(c, 'bravo').model = SENTINEL_MODEL
          entry(c, 'charlie').working_directory = join(root, 'new-work')
          entry(c, 'charlie').model = SENTINEL_MODEL
          c.personas.push(persona('delta', 'C0D0001', { model: SENTINEL_MODEL }))
        }),
      ),
      facts(),
    )
    if (!plan.valid) throw new Error('expected a valid plan')

    // render() runs assertNoLeak over the plan, the lines, the joined text and the log form.
    const lines = render(plan)
    expect(plan.nextLaunch.map((p) => [p.key, p.own])).toEqual([
      ['alpha', ['model']],
      ['bravo', ['claude_config_dir', 'model']],
    ])
    expect(lines).toHaveLength(5)
    expect(lines.join('\n').toLowerCase()).not.toContain(LEAK_SENTINEL.toLowerCase())
  })

  const NO_INSTANCE = 'no persona inherits it, so no instance is affected'

  // Rows: the setting, the candidate's edit (every persona's own value equal
  // to the old default), and what the line says after "recorded; ". A prompt
  // key may still reach a conversation started by an earlier release.
  test.each<[InheritedDefault, (c: EditableInput) => void, string]>([
    [
      'claude_config_dir',
      (c) => {
        c.claude_config_dir = join(root, 'claude-default-2')
        entry(c, 'alpha').claude_config_dir = join(root, 'claude-default')
        entry(c, 'charlie').claude_config_dir = join(root, 'claude-default')
      },
      NO_INSTANCE,
    ],
    [
      'queued_ack_reaction',
      (c) => {
        c.queued_ack_reaction = 'tada'
        for (const p of c.personas) p.queued_ack_reaction = DEFAULT_QUEUED_ACK_REACTION
      },
      NO_INSTANCE,
    ],
    [
      'ack_reaction',
      (c) => {
        c.ack_reaction = 'eyes'
        for (const p of c.personas) p.ack_reaction = DEFAULT_ACK_REACTION
      },
      NO_INSTANCE,
    ],
    [
      'system_prompt_mode',
      (c) => {
        c.system_prompt_mode = 'none'
        for (const p of c.personas) p.system_prompt_mode = 'append'
      },
      'no persona inherits it; any conversation started by an earlier release gets it at its next launch, instance kept',
    ],
  ])('a changed default %s that no persona inherits is recorded and says which instances it affects', (setting, mutate, effect) => {
    const plan = buildChangePlan(applied(), valid(edited(mutate)), facts())
    if (!plan.valid) throw new Error('expected a valid plan')

    expect(plan.settings).toEqual([{ name: setting, inheritedBy: [] }])
    expect(plan.nextLaunch).toEqual([])
    expect(render(plan)).toEqual([
      header({ settings: 1 }),
      `server-wide setting ${setting} changed: once applied, it is recorded; ${effect}.`,
    ])
  })
})

// ---------------------------------------------------------------------------
// The prompt keys: the earlier-release clause, mode none and real paths
// ---------------------------------------------------------------------------

describe('the prompt keys append_system_prompt_file and system_prompt_mode', () => {
  const prompt = (): string => join(root, 'prompt.md')
  const inheritedLine = (setting: InheritedDefault, who: string): string =>
    `server-wide setting ${setting} changed: inherited by ${who}; ${nextLaunchClause(setting, 'top-level')}.`
  const everyone = '"alpha" (key=alpha), "bravo" (key=bravo), "charlie" (key=charlie)'

  // Rows: the applied config's edit, the candidate's further edit, the
  // settings the plan carries and the lines after the header. Only a file
  // change under a top-level mode that is none before and after leaves the
  // earlier-release clause out; a persona whose mode is none throughout is not
  // listed for the file.
  test.each<[string, (c: EditableInput) => void, (c: EditableInput) => void, () => ServerSettingChange[], () => string[]]>([
    [
      'only the file, top-level mode none throughout, alpha keeping append: the omission clause, alpha alone listed',
      (c) => {
        c.system_prompt_mode = 'none'
        entry(c, 'alpha').system_prompt_mode = 'append'
      },
      (c) => (c.append_system_prompt_file = prompt()),
      () => [{ name: 'append_system_prompt_file', inheritedBy: [ref('alpha', 0)], earlierReleaseUnaffected: true }],
      () => [
        'server-wide setting append_system_prompt_file changed: inherited by "alpha" (key=alpha); takes effect at ' +
          "each one's next launch, instance kept (a conversation resumed with fresh_system_prompt false gets it at its next fresh conversation).",
      ],
    ],
    [
      'only the file, top-level mode none throughout, every mode none: no instance is affected',
      (c) => (c.system_prompt_mode = 'none'),
      (c) => (c.append_system_prompt_file = prompt()),
      () => [{ name: 'append_system_prompt_file', inheritedBy: [], earlierReleaseUnaffected: true }],
      () => [
        'server-wide setting append_system_prompt_file changed: once applied, it is recorded; no persona inherits it, so no instance is affected.',
      ],
    ],
    [
      'only the file, top-level mode append, every persona with its own file: the earlier-release clause is kept',
      (c) => {
        for (const p of c.personas) p.append_system_prompt_file = join(root, `${p.name}-prompt.md`)
      },
      (c) => (c.append_system_prompt_file = prompt()),
      () => [{ name: 'append_system_prompt_file', inheritedBy: [] }],
      () => [
        `server-wide setting append_system_prompt_file changed: once applied, it is recorded; ${PROMPT_NO_INHERITOR_CLAUSE}.`,
      ],
    ],
    [
      'the file while the top-level mode changes to none: the clause is kept, every persona listed for both',
      () => {},
      (c) => {
        c.append_system_prompt_file = prompt()
        c.system_prompt_mode = 'none'
      },
      () => [
        { name: 'append_system_prompt_file', inheritedBy: baseRefs() },
        { name: 'system_prompt_mode', inheritedBy: baseRefs() },
      ],
      () => [inheritedLine('append_system_prompt_file', everyone), inheritedLine('system_prompt_mode', everyone)],
    ],
    [
      'the file while the top-level mode changes from none to append: the clause is kept, every persona listed for both',
      (c) => (c.system_prompt_mode = 'none'),
      (c) => {
        c.append_system_prompt_file = prompt()
        c.system_prompt_mode = 'append'
      },
      () => [
        { name: 'append_system_prompt_file', inheritedBy: baseRefs() },
        { name: 'system_prompt_mode', inheritedBy: baseRefs() },
      ],
      () => [inheritedLine('append_system_prompt_file', everyone), inheritedLine('system_prompt_mode', everyone)],
    ],
  ])('%s', (_label, before, mutate, settings, expected) => {
    const { plan, lines } = previewBetween(
      edited(before),
      edited((c) => {
        before(c)
        mutate(c)
      }),
    )

    expect(plan.settings).toEqual(settings())
    // Every persona listed is an inheritor only; none has a line of its own.
    const listed = new Set(plan.settings.flatMap((s) => s.inheritedBy ?? []).map((p) => p.key))
    expect(plan.nextLaunch.filter((p) => p.own.length === 0).map((p) => p.key)).toEqual([...listed])
    expect(lines).toEqual([header({ settings: plan.settings.length }), ...expected()])
  })

  test('a persona whose own file moves to exactly the new default file is marked own, not an inheritor', () => {
    const own = (c: EditableInput) => (entry(c, 'bravo').append_system_prompt_file = join(root, 'bravo-prompt.md'))
    const { plan } = previewBetween(
      edited(own),
      edited((c) => {
        c.append_system_prompt_file = prompt()
        entry(c, 'bravo').append_system_prompt_file = prompt()
      }),
    )

    expect(plan.nextLaunch.map((p) => [p.key, p.own, p.inherited])).toEqual([
      ['alpha', [], ['append_system_prompt_file']],
      ['bravo', ['append_system_prompt_file'], []],
      ['charlie', [], ['append_system_prompt_file']],
    ])
    expect(plan.settings).toEqual([{ name: 'append_system_prompt_file', inheritedBy: [ref('alpha', 0), ref('charlie', 2)] }])
  })

  // Rows: the candidate's file change, with bravo's own mode none in both
  // configurations, and the plan's settings.
  test.each<[string, (c: EditableInput) => void, () => ServerSettingChange[]]>([
    ['its own file changes', (c) => (entry(c, 'bravo').append_system_prompt_file = join(root, 'bravo-prompt.md')), () => []],
    [
      'the file it inherits changes',
      (c) => (c.append_system_prompt_file = prompt()),
      () => [{ name: 'append_system_prompt_file', inheritedBy: [ref('alpha', 0), ref('charlie', 2)] }],
    ],
  ])('a persona whose mode stays none is unchanged, with no line, when %s', (_label, mutate, settings) => {
    const noneMode = (c: EditableInput) => (entry(c, 'bravo').system_prompt_mode = 'none')
    const { plan, lines } = previewBetween(
      edited(noneMode),
      edited((c) => {
        noneMode(c)
        mutate(c)
      }),
    )

    expect(plan.nextLaunch.map((p) => p.key)).not.toContain('bravo')
    expect(plan.unchanged.map((p) => p.key)).toContain('bravo')
    expect(plan.settings).toEqual(settings())
    expect(lines.filter((l) => l.startsWith('persona "bravo"'))).toEqual([])
  })

  test('a persona line spanning claude_config_dir, the prompt keys and a reaction: one effect per group in order, the directory warning on its group only', () => {
    const problem = 'claude_config_dir cannot be resolved to a real path (ENOENT: a symlink on its path points to nothing)'
    const { plan, lines } = preview(
      edited((c) => {
        const b = entry(c, 'bravo')
        b.ack_reaction = false
        b.system_prompt_mode = 'none'
        b.append_system_prompt_file = join(root, 'bravo-prompt.md')
        b.claude_config_dir = join(root, 'bravo-claude-2')
      }),
      facts({ configDirProblem: (p) => (p.key === 'bravo' ? problem : undefined) }),
    )

    expect(plan.nextLaunch).toEqual([
      {
        ...ref('bravo', 1),
        own: ['claude_config_dir', 'append_system_prompt_file', 'system_prompt_mode', 'ack_reaction'],
        inherited: [],
        configDirUnresolvable: problem,
      },
    ])
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      `persona "bravo" (key=bravo): claude_config_dir changed: ${nextLaunchClause('claude_config_dir', 'own')}; ` +
        `but at that launch it cannot come up: ${problem}; ` +
        `append_system_prompt_file, system_prompt_mode changed: ${nextLaunchClause('system_prompt_mode', 'own')}; ` +
        `ack_reaction changed: ${nextLaunchClause('ack_reaction', 'own')}.`,
    ])
  })

  // Rows: the applied file (bravo's own, or the top-level one) and the
  // candidate's spelling of it. home is <root>/home.
  test.each<[string, 'own' | 'top-level', () => string, () => string]>([
    ['an own file in a ~ form', 'own', () => join(home, 'p.md'), () => '~/p.md'],
    [
      'an own file through a symlink',
      'own',
      () => join(root, 'p.md'),
      () => {
        aliases.set(join(root, 'link-p.md'), join(root, 'p.md'))
        return join(root, 'link-p.md')
      },
    ],
    ['the top-level file in a ~ form', 'top-level', () => join(home, 'p.md'), () => '~/p.md'],
    [
      'the top-level file through a symlink',
      'top-level',
      () => join(root, 'p.md'),
      () => {
        aliases.set(join(root, 'link-p.md'), join(root, 'p.md'))
        return join(root, 'link-p.md')
      },
    ],
  ])('%s of the same real path reads no effective change', (_label, where, from, to) => {
    const set = (path: string) => (c: EditableInput) => {
      if (where === 'own') entry(c, 'bravo').append_system_prompt_file = path
      else c.append_system_prompt_file = path
    }
    const { plan, lines } = previewBetween(edited(set(from())), edited(set(to())))

    expect(plan).toEqual(planWith({ unchanged: baseRefs(), noEffectiveChange: true }))
    expect(lines).toEqual([NO_EFFECT_LINE])
  })
})

describe('stop_hook_bootstrap is the immediate reply-reminder switch', () => {
  test('an own change is in place and has no next-launch effect', () => {
    const { plan, lines } = preview(edited(c => { entry(c, 'bravo').stop_hook_bootstrap = false }))
    expect(plan.inPlace).toEqual([{ ...ref('bravo', 1), settings: ['stop_hook_bootstrap'] }])
    expect(plan.nextLaunch).toEqual([])
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      'persona "bravo" (key=bravo): stop_hook_bootstrap changed: applied in place immediately, instance kept.',
    ])
  })

  test('a changed default updates its inheritors in place while an override is kept', () => {
    const { plan, lines } = preview(edited(c => {
      c.stop_hook_bootstrap = false
      entry(c, 'bravo').stop_hook_bootstrap = true
    }))
    expect(plan.inPlace.map(p => [p.key, p.settings])).toEqual([
      ['alpha', ['stop_hook_bootstrap']], ['charlie', ['stop_hook_bootstrap']],
    ])
    expect(plan.unchanged).toEqual([ref('bravo', 1)])
    expect(plan.nextLaunch).toEqual([])
    expect(lines.join('\n')).not.toMatch(/next (?:launch|server start)/)
  })

  test('a changed reminder default with explicit overrides on every persona has no instance effect', () => {
    const before = edited(c => { for (const persona of c.personas) persona.stop_hook_bootstrap = true })
    const after = edited(c => { c.stop_hook_bootstrap = false; for (const persona of c.personas) persona.stop_hook_bootstrap = true })
    const { plan, lines } = previewBetween(before, after)
    expect(plan.inPlace).toEqual([])
    expect(plan.nextLaunch).toEqual([])
    expect(plan.settings).toEqual([{ name: 'stop_hook_bootstrap', inheritedBy: [] }])
    expect(lines).toEqual([
      header({ settings: 1 }),
      'server-wide setting stop_hook_bootstrap changed: once applied, it is recorded; no persona inherits the change, so no reply reminder is affected.',
    ])
  })
})

// ---------------------------------------------------------------------------
// A changed claude_config_dir that cannot be resolved ( merge-prep)
// ---------------------------------------------------------------------------

describe('a changed claude_config_dir that cannot be resolved warns, as an added persona that cannot come up does', () => {
  const PROBLEM = 'claude_config_dir cannot be resolved to a real path (ENOENT: a symlink on its path points to nothing)'
  const FRESH = 'which starts fresh (the conversation is not resumed), instance kept until then'

  /** Facts whose claude_config_dir check answers `answers[key]` and records each persona it is asked about, with its directory. */
  function configDirFacts(answers: Record<string, string | typeof FACT_UNKNOWN | undefined>, extra: Partial<ChangePlanFacts> = {}) {
    const asked: [key: string, dir: string | undefined][] = []
    const f = facts({
      configDirProblem: (p) => {
        asked.push([p.key, p.claude_config_dir])
        return answers[p.key]
      },
      ...extra,
    })
    return { f, asked }
  }

  test.each<[string, string | typeof FACT_UNKNOWN | undefined, string]>([
    ['cannot be resolved', PROBLEM, `; but at that launch it cannot come up: ${PROBLEM}`],
    ['could not be checked', FACT_UNKNOWN, '; whether it can come up at that launch could not be checked'],
    ['resolves (the control)', undefined, ''],
  ])("a persona's own changed claude_config_dir that %s: the warning ends its line; still a next-launch change, counted in place", (_label, answer, warning) => {
    const newDir = join(root, 'bravo-claude-2')
    const { f, asked } = configDirFacts({ bravo: answer })
    const { plan, lines } = preview(edited((c) => (entry(c, 'bravo').claude_config_dir = newDir)), f)

    // Asked about the candidate's persona, with its new directory, and about no other persona.
    expect(asked).toEqual([['bravo', newDir]])
    expect(plan.nextLaunch).toEqual([
      { ...ref('bravo', 1), own: ['claude_config_dir'], inherited: [], ...(answer === undefined ? {} : { configDirUnresolvable: answer }) },
    ])
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(destructiveLines(lines)).toEqual([])
    expect(lines).toEqual([header({ inPlace: 1 }), `persona "bravo" (key=bravo): claude_config_dir changed: takes effect at its next launch, ${FRESH}${warning}.`])
  })

  test('with stop_hook_bootstrap changed too, the directory warning follows only its next-launch effect', () => {
    const { f } = configDirFacts({ bravo: PROBLEM })
    const { lines } = preview(
      edited((c) => {
        entry(c, 'bravo').claude_config_dir = join(root, 'bravo-claude-2')
        entry(c, 'bravo').stop_hook_bootstrap = false
      }),
      f,
    )

    expect(lines[1]).toBe(
      'persona "bravo" (key=bravo): stop_hook_bootstrap changed: applied in place immediately, instance kept; ' +
        `claude_config_dir changed: takes effect at its next launch, ${FRESH}; ` +
        `but at that launch it cannot come up: ${PROBLEM}.`,
    )
  })

  const modelEffortChanges: [Array<'model' | 'effort'>, (b: PersonaInput) => void][] = [
    [['model'], (b) => (b.model = SENTINEL_MODEL)],
    [['effort'], (b) => (b.effort = 'high')],
    [
      ['model', 'effort'],
      (b) => {
        b.model = SENTINEL_MODEL
        b.effort = 'xhigh'
      },
    ],
  ]
  const directoryAnswers: [string, string | typeof FACT_UNKNOWN | undefined, string][] = [
    ['cannot be resolved', PROBLEM, `; but at that launch it cannot come up: ${PROBLEM}`],
    ['could not be checked', FACT_UNKNOWN, '; whether it can come up at that launch could not be checked'],
    ['resolves (the control)', undefined, ''],
  ]

  test.each(
    modelEffortChanges.flatMap(([own, mutate]) =>
      directoryAnswers.map(([label, answer, warning]) => [own, label, mutate, answer, warning] as const),
    ),
  )(
    'an own claude_config_dir and %p changed, the directory %s: one line, one effect per group, the warning ending only the claude_config_dir effect',
    (own, _label, mutate, answer, warning) => {
      const newDir = join(root, 'bravo-claude-2')
      const { f, asked } = configDirFacts({ bravo: answer })
      const { plan, lines } = preview(
        edited((c) => {
          entry(c, 'bravo').claude_config_dir = newDir
          mutate(entry(c, 'bravo'))
        }),
        f,
      )

      expect(asked).toEqual([['bravo', newDir]])
      expect(plan).toEqual(
        planWith({
          nextLaunch: [
            {
              ...ref('bravo', 1),
              own: ['claude_config_dir', ...own],
              inherited: [],
              ...(answer === undefined ? {} : { configDirUnresolvable: answer }),
            },
          ],
          unchanged: [ref('alpha', 0), ref('charlie', 2)],
        }),
      )
      expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
      expect(lines).toEqual([
        header({ inPlace: 1 }),
        `persona "bravo" (key=bravo): ${ownNextLaunchEffect(['claude_config_dir'])}${warning}; ${ownNextLaunchEffect(own)}.`,
      ])
    },
  )

  test('with a reaction changed too, the directory warning follows only the claude_config_dir effect', () => {
    const { f } = configDirFacts({ bravo: PROBLEM })
    const { lines } = preview(
      edited((c) => {
        entry(c, 'bravo').claude_config_dir = join(root, 'bravo-claude-2')
        entry(c, 'bravo').queued_ack_reaction = false
      }),
      f,
    )

    expect(lines[1]).toBe(
      `persona "bravo" (key=bravo): claude_config_dir changed: ${nextLaunchClause('claude_config_dir', 'own')}; ` +
        `but at that launch it cannot come up: ${PROBLEM}; ` +
        `queued_ack_reaction changed: ${nextLaunchClause('queued_ack_reaction', 'own')}.`,
    )
  })

  test('no claude_config_dir change, no check: an own stop_hook_bootstrap change, an in-place change, a model-only change and unchanged personas are never asked about', () => {
    const { f, asked } = configDirFacts({ alpha: PROBLEM, bravo: PROBLEM, charlie: PROBLEM })
    const { plan, lines } = preview(
      edited((c) => {
        entry(c, 'bravo').stop_hook_bootstrap = false
        entry(c, 'alpha').permission_prompts = 'C0A0001'
        entry(c, 'alpha').channels = [{ id: 'C0A0001', delivery: 'mentions' }]
        entry(c, 'charlie').model = SENTINEL_MODEL
      }),
      f,
    )

    expect(asked).toEqual([])
    expect(plan.nextLaunch).toEqual([{ ...ref('charlie', 2), own: ['model'], inherited: [] }])
    expect(lines.join('\n')).not.toContain('cannot come up')
  })

  test.each<[string, Record<string, string | typeof FACT_UNKNOWN | undefined>, string]>([
    ['every inheritor cannot resolve it', { alpha: PROBLEM, charlie: PROBLEM }, `; but at that launch "alpha" (key=alpha), "charlie" (key=charlie) cannot come up: ${PROBLEM}`],
    [
      'one cannot resolve it and the other could not be checked',
      { alpha: PROBLEM, charlie: FACT_UNKNOWN },
      `; but at that launch "alpha" (key=alpha) cannot come up: ${PROBLEM}; whether "charlie" (key=charlie) can come up at that launch could not be checked`,
    ],
    ['it resolves for every inheritor (the control)', {}, ''],
  ])('a changed top-level claude_config_dir where %s: the warning ends its settings line', (_label, answers, warning) => {
    const newDefault = join(root, 'claude-default-2')
    const { f, asked } = configDirFacts(answers)
    const { plan, lines } = preview(edited((c) => (c.claude_config_dir = newDefault)), f)

    // Each inheritor is asked about, with the new default; bravo keeps its own directory and is not.
    expect(asked).toEqual([
      ['alpha', newDefault],
      ['charlie', newDefault],
    ])
    const withAnswer = (key: string, index: number) =>
      answers[key] === undefined ? ref(key, index) : { ...ref(key, index), configDirUnresolvable: answers[key] }
    expect(plan.settings).toEqual([{ name: 'claude_config_dir', inheritedBy: [withAnswer('alpha', 0), withAnswer('charlie', 2)] }])
    expect(changePlanCounts(plan)).toEqual(counts({ settings: 1 }))
    expect(lines).toEqual([
      header({ settings: 1 }),
      `server-wide setting claude_config_dir changed: inherited by "alpha" (key=alpha), "charlie" (key=charlie); takes effect at each one's next launch, ${FRESH}${warning}.`,
    ])
  })

  test("an inheritor of a changed top-level claude_config_dir that cannot resolve it changes its own model too: its persona line states only the model effect; the warning is on the settings line", () => {
    const newDefault = join(root, 'claude-default-2')
    const { f, asked } = configDirFacts({ alpha: PROBLEM })
    const { plan, lines } = preview(
      edited((c) => {
        c.claude_config_dir = newDefault
        entry(c, 'alpha').model = SENTINEL_MODEL
      }),
      f,
    )

    expect(asked).toEqual([
      ['alpha', newDefault],
      ['charlie', newDefault],
    ])
    expect(plan).toEqual(
      planWith({
        nextLaunch: [
          { ...ref('alpha', 0), own: ['model'], inherited: ['claude_config_dir'], configDirUnresolvable: PROBLEM },
          { ...ref('charlie', 2), own: [], inherited: ['claude_config_dir'] },
        ],
        unchanged: [ref('bravo', 1)],
        settings: [
          {
            name: 'claude_config_dir',
            inheritedBy: [{ ...ref('alpha', 0), configDirUnresolvable: PROBLEM }, ref('charlie', 2)],
          },
        ],
      }),
    )
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1, settings: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1, settings: 1 }),
      `persona "alpha" (key=alpha): ${ownNextLaunchEffect(['model'])}.`,
      `server-wide setting claude_config_dir changed: inherited by "alpha" (key=alpha), "charlie" (key=charlie); ` +
        `${nextLaunchClause('claude_config_dir', 'top-level')}; but at that launch "alpha" (key=alpha) cannot come up: ${PROBLEM}.`,
    ])
    expect(lines.filter((l) => l.includes('cannot come up'))).toEqual([lines[2]])
  })

  test('the top-level stop_hook_bootstrap line changed alongside never carries the claude_config_dir warning', () => {
    const { f } = configDirFacts({ alpha: PROBLEM, charlie: PROBLEM })
    const { plan, lines } = preview(
      edited((c) => {
        c.claude_config_dir = join(root, 'claude-default-2')
        c.stop_hook_bootstrap = false
      }),
      f,
    )

    expect(plan.inPlace.map(p => [p.key, p.settings])).toEqual([
      ['alpha', ['stop_hook_bootstrap']], ['bravo', ['stop_hook_bootstrap']], ['charlie', ['stop_hook_bootstrap']],
    ])
    const stopHookLine = lines.find(l => l.startsWith('server-wide setting stop_hook_bootstrap'))
    expect(stopHookLine).toBeDefined()
    expect(stopHookLine).not.toContain('cannot come up')
    expect(stopHookLine).not.toMatch(/next (?:launch|server start)/)
    expect(lines.find((l) => l.startsWith('server-wide setting claude_config_dir'))).toEndWith(
      `; but at that launch "alpha" (key=alpha), "charlie" (key=charlie) cannot come up: ${PROBLEM}.`,
    )
  })

  test.each<[string, string | typeof FACT_UNKNOWN | undefined, string]>([
    ['cannot be resolved', PROBLEM, `; but it cannot come up: ${PROBLEM}`],
    ['could not be checked', FACT_UNKNOWN, '; whether it can come up could not be checked'],
    ['resolves (the control)', undefined, ''],
  ])('a destructive modify whose claude_config_dir changed too and %s: the warning ends its DESTRUCTIVE line', (_label, answer, warning) => {
    const work = join(root, 'new-work')
    const newDir = join(root, 'bravo-claude-2')
    const { f, asked } = configDirFacts({ bravo: answer })
    const { plan, lines } = preview(
      edited((c) => {
        entry(c, 'bravo').working_directory = work
        entry(c, 'bravo').claude_config_dir = newDir
      }),
      f,
    )

    expect(asked).toEqual([['bravo', newDir]])
    const expected = bravoDestructive(['working_directory'], {
      working_directory: work,
      ...(answer === undefined ? {} : { configDirUnresolvable: answer }),
    })
    expect(plan.destructive).toEqual([expected])
    expect(plan.nextLaunch).toEqual([])
    expect(destructiveLines(lines)).toEqual([destructiveLine(expected)])
    // The warning form follows the retired clause and ends the line.
    expect(lines[1]).toEndWith(`${DESTRUCTIVE_RETIRED_CLAUSE}${warning}.`)
  })

  test("a destructive modify whose claude_config_dir did not change is not asked about, whatever the check would say", () => {
    const { f, asked } = configDirFacts({ bravo: PROBLEM })
    const { plan } = preview(edited((c) => (entry(c, 'bravo').working_directory = join(root, 'new-work'))), f)

    expect(asked).toEqual([])
    expect(plan.destructive[0]).not.toHaveProperty('configDirUnresolvable')
  })

  test('without the fact (a caller that gathers none), nothing warns', () => {
    const { lines } = preview(edited((c) => (entry(c, 'bravo').claude_config_dir = join(root, 'bravo-claude-2'))))
    expect(lines.join('\n')).not.toContain('cannot come up')
  })
})

// ---------------------------------------------------------------------------
// A persona's own Operator Prompt File that cannot be read
// ---------------------------------------------------------------------------

describe("a persona's own Operator Prompt File that cannot be read warns on each line listing it for a prompt key", () => {
  const MISSING = configReadFailurePredicate('ENOENT')
  const NOT_REGULAR = OPERATOR_PROMPT_FILE_NOT_REGULAR
  const DIR_PROBLEM = 'claude_config_dir cannot be resolved to a real path (ENOENT: a symlink on its path points to nothing)'
  type Answer = OwnPromptFileProblem | undefined
  /** A persona's own Operator Prompt File, by name. */
  const fileOf = (name: string): string => join(root, `${name}-prompt.md`)
  /** The top-level Operator Prompt File. */
  const topFile = (): string => join(root, 'prompt.md')

  /** Facts whose prompt file check answers `answer(path)` and records every path it is asked about. */
  function promptFacts(answer: (path: string) => Answer, extra: Partial<ChangePlanFacts> = {}) {
    const asked: string[] = []
    const f = facts({
      operatorPromptFileProblem: (path) => {
        asked.push(path)
        return answer(path)
      },
      ...extra,
    })
    return { f, asked }
  }

  /** The plan of `baseInput()` edited by `before`, then by `after` too, against `before` alone; rendered. */
  function between(before: (c: EditableInput) => void, after: (c: EditableInput) => void, f: ChangePlanFacts) {
    return previewBetween(
      edited(before),
      edited((c) => {
        before(c)
        after(c)
      }),
      f,
    )
  }

  /** `base` carrying `problem` when it is defined. */
  const withProblem = <T extends object>(base: T, problem: Answer): T =>
    problem === undefined ? base : { ...base, ownPromptFileProblem: problem }
  const who = (refs: readonly InheritingPersonaRef[]): string => refs.map((p) => renderPersonaRef(p.name, p.key)).join(', ')

  test('pin: the own and inherited warning forms, literally', () => {
    expect(ownPromptFileWarning(MISSING)).toBe(
      '; but at that launch its own append_system_prompt_file does not exist, so its persona prompt file holds the tag description only',
    )
    expect(ownPromptFileWarning(FACT_UNKNOWN)).toBe(
      '; whether its own append_system_prompt_file can be read at that launch could not be checked',
    )
    expect(ownPromptFileWarning(undefined)).toBe('')
    // Grouped by cause in order of first appearance (not sorted), each group in
    // candidate order, the not-checked group last; a persona with no problem is left out.
    expect(
      inheritedPromptFileWarnings([
        { ...ref('alpha', 0), ownPromptFileProblem: NOT_REGULAR },
        { ...ref('bravo', 1), ownPromptFileProblem: FACT_UNKNOWN },
        { ...ref('charlie', 2), ownPromptFileProblem: MISSING },
        ref('delta', 3),
        { ...ref('echo', 4), ownPromptFileProblem: NOT_REGULAR },
        { ...ref('foxtrot', 5), ownPromptFileProblem: FACT_UNKNOWN },
      ]),
    ).toBe(
      '; but at that launch the own append_system_prompt_file of "alpha" (key=alpha), "echo" (key=echo) is not a regular file, ' +
        "so each one's persona prompt file holds the tag description only" +
        '; but at that launch the own append_system_prompt_file of "charlie" (key=charlie) does not exist, ' +
        "so each one's persona prompt file holds the tag description only" +
        '; whether the own append_system_prompt_file of "bravo" (key=bravo), "foxtrot" (key=foxtrot) can be read at that launch could not be checked',
    )
    expect(inheritedPromptFileWarnings([ref('alpha', 0)])).toBe('')
  })

  test.each<[string, Answer]>([
    ['does not exist', MISSING],
    ['is not a regular file', NOT_REGULAR],
    ['could not be checked', FACT_UNKNOWN],
    ['is readable (the control)', undefined],
  ])("a persona's own new append_system_prompt_file that %s: the own form ends its next-launch line, counted in place", (_label, answer) => {
    const { f, asked } = promptFacts(() => answer)
    const { plan, lines } = preview(edited((c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo'))), f)

    // Asked once, with the candidate's absolute path, and about no other persona.
    expect(asked).toEqual([fileOf('bravo')])
    expect(plan.nextLaunch).toEqual([withProblem({ ...ref('bravo', 1), own: ['append_system_prompt_file'], inherited: [] }, answer)])
    expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1 }))
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      `persona "bravo" (key=bravo): append_system_prompt_file changed: ${nextLaunchClause('append_system_prompt_file', 'own')}` +
        `${ownPromptFileWarning(answer)}.`,
    ])
  })

  test("a line spanning claude_config_dir, the prompt keys and a reaction: each warning ends its own group's effect", () => {
    const before = (c: EditableInput) => {
      entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')
      entry(c, 'bravo').system_prompt_mode = 'none'
    }
    const { f, asked } = promptFacts(() => FACT_UNKNOWN, {
      configDirProblem: (p) => (p.key === 'bravo' ? DIR_PROBLEM : undefined),
    })
    const { plan, lines } = between(
      before,
      (c) => {
        const b = entry(c, 'bravo')
        b.system_prompt_mode = 'append'
        b.claude_config_dir = join(root, 'bravo-claude-2')
        b.ack_reaction = false
      },
      f,
    )

    expect(asked).toEqual([fileOf('bravo')])
    expect(plan.nextLaunch).toEqual([
      {
        ...ref('bravo', 1),
        own: ['claude_config_dir', 'system_prompt_mode', 'ack_reaction'],
        inherited: [],
        configDirUnresolvable: DIR_PROBLEM,
        ownPromptFileProblem: FACT_UNKNOWN,
      },
    ])
    expect(lines).toEqual([
      header({ inPlace: 1 }),
      `persona "bravo" (key=bravo): claude_config_dir changed: ${nextLaunchClause('claude_config_dir', 'own')}; ` +
        `but at that launch it cannot come up: ${DIR_PROBLEM}; ` +
        `system_prompt_mode changed: ${nextLaunchClause('system_prompt_mode', 'own')}${ownPromptFileWarning(FACT_UNKNOWN)}; ` +
        `ack_reaction changed: ${nextLaunchClause('ack_reaction', 'own')}.`,
    ])
  })

  // Rows: the applied config's edit, the candidate's prompt edit (beside
  // bravo's working_directory and claude_config_dir moving) and the answer.
  test.each<[string, (c: EditableInput) => void, (c: EditableInput) => void, Answer]>([
    ['its own file is set', () => {}, (c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')), MISSING],
    [
      'its Effective mode turns to append',
      (c) => {
        entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')
        entry(c, 'bravo').system_prompt_mode = 'none'
      },
      (c) => (entry(c, 'bravo').system_prompt_mode = 'append'),
      FACT_UNKNOWN,
    ],
  ])('a destructive modify where %s: the own form ends its DESTRUCTIVE line, after the claude_config_dir warning', (_label, before, mutate, answer) => {
    const work = join(root, 'new-work')
    const { f, asked } = promptFacts(() => answer, { configDirProblem: (p) => (p.key === 'bravo' ? DIR_PROBLEM : undefined) })
    const { plan, lines } = between(
      before,
      (c) => {
        mutate(c)
        entry(c, 'bravo').working_directory = work
        entry(c, 'bravo').claude_config_dir = join(root, 'bravo-claude-2')
      },
      f,
    )

    expect(asked).toEqual([fileOf('bravo')])
    const expected = bravoDestructive(['working_directory'], {
      working_directory: work,
      configDirUnresolvable: DIR_PROBLEM,
      ownPromptFileProblem: answer,
    })
    expect(plan.destructive).toEqual([expected])
    expect(changePlanCounts(plan)).toEqual(counts({ destructive: 1 }))
    expect(lines).toEqual([header({ destructive: 1 }), destructiveLine(expected)])
    expect(lines[1]).toEndWith(`${DESTRUCTIVE_RETIRED_CLAUSE}; but it cannot come up: ${DIR_PROBLEM}${ownPromptFileWarning(answer)}.`)
  })

  // Rows: why the added persona can or cannot come up, its line before the
  // warning, and the prompt file's answer.
  test.each<[string, AddedPersonaCause[] | typeof FACT_UNKNOWN, string, Answer]>([
    ['comes up', [], 'is added: it will be brought up and launched', MISSING],
    [
      'cannot come up',
      [{ step: 'working-directory', cause: 'working directory does not exist' }],
      'is added but cannot come up: working directory does not exist',
      NOT_REGULAR,
    ],
    ['could not be checked', FACT_UNKNOWN, 'is added; whether it can come up could not be checked', MISSING],
    ['comes up, its prompt file not checked', [], 'is added: it will be brought up and launched', FACT_UNKNOWN],
  ])('an added persona that %s: the own form ends its line', (_label, causes, form, answer) => {
    const { f, asked } = promptFacts(() => answer, { addedCannotComeUp: new Map([['delta', causes]]) })
    const { plan, lines } = preview(
      edited((c) => c.personas.push(persona('delta', 'C0D0001', { append_system_prompt_file: fileOf('delta') }))),
      f,
    )

    expect(asked).toEqual([fileOf('delta')])
    expect(plan.added).toEqual([
      { ...ref('delta', 3), cannotComeUp: causes === FACT_UNKNOWN ? undefined : causes, ownPromptFileProblem: answer },
    ])
    expect(lines).toEqual([header({ added: 1 }), `persona "delta" (key=delta) ${form}${ownPromptFileWarning(answer)}.`])
  })

  test('a top-level system_prompt_mode turned to append: one line listing every inheritor, then the own-file warnings grouped by cause', () => {
    const before = (c: EditableInput) => {
      c.system_prompt_mode = 'none'
      c.append_system_prompt_file = topFile()
      c.personas.push(persona('delta', 'C0D0001'), persona('echo', 'C0E0001'))
      for (const name of ['alpha', 'bravo', 'charlie', 'delta']) entry(c, name).append_system_prompt_file = fileOf(name)
    }
    // echo's file is the top-level one: it would not exist either, were it asked about.
    const answers = new Map<string, Answer>([
      [fileOf('alpha'), NOT_REGULAR],
      [fileOf('bravo'), MISSING],
      [fileOf('charlie'), NOT_REGULAR],
      [fileOf('delta'), FACT_UNKNOWN],
    ])
    const { f, asked } = promptFacts((path) => (answers.has(path) ? answers.get(path) : MISSING))
    const { plan, lines } = between(before, (c) => (c.system_prompt_mode = 'append'), f)

    expect(asked).toEqual(['alpha', 'bravo', 'charlie', 'delta'].map(fileOf))
    const inheritedBy: InheritingPersonaRef[] = [
      { ...ref('alpha', 0), ownPromptFileProblem: NOT_REGULAR },
      { ...ref('bravo', 1), ownPromptFileProblem: MISSING },
      { ...ref('charlie', 2), ownPromptFileProblem: NOT_REGULAR },
      { ...ref('delta', 3), ownPromptFileProblem: FACT_UNKNOWN },
      ref('echo', 4),
    ]
    expect(plan.settings).toEqual([{ name: 'system_prompt_mode', inheritedBy }])
    // Inheritors only: no persona has a line of its own.
    expect(plan.nextLaunch.map((p) => [p.key, p.own])).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo'].map((k) => [k, []]))
    expect(changePlanCounts(plan)).toEqual(counts({ settings: 1 }))
    expect(lines).toEqual([
      header({ settings: 1 }),
      `server-wide setting system_prompt_mode changed: inherited by ${who(inheritedBy)}; ` +
        `${nextLaunchClause('system_prompt_mode', 'top-level')}${inheritedPromptFileWarnings(inheritedBy)}.`,
    ])
  })

  test('a persona whose own file is set to the new top-level file in the same edit is listed as inheriting, yet checked as its own', () => {
    const { f, asked } = promptFacts(() => MISSING)
    const { plan, lines } = between(
      (c) => (c.append_system_prompt_file = topFile()),
      (c) => {
        c.append_system_prompt_file = fileOf('new')
        entry(c, 'bravo').append_system_prompt_file = fileOf('new')
      },
      f,
    )

    // alpha and charlie inherit the same file without setting it: only bravo is asked.
    expect(asked).toEqual([fileOf('new')])
    const inheritedBy: InheritingPersonaRef[] = [ref('alpha', 0), { ...ref('bravo', 1), ownPromptFileProblem: MISSING }, ref('charlie', 2)]
    expect(plan.settings).toEqual([{ name: 'append_system_prompt_file', inheritedBy }])
    expect(lines).toEqual([
      header({ settings: 1 }),
      `server-wide setting append_system_prompt_file changed: inherited by ${who(inheritedBy)}; ` +
        `${nextLaunchClause('append_system_prompt_file', 'top-level')}${inheritedPromptFileWarnings(inheritedBy)}.`,
    ])
  })

  test('a persona changing its own file while inheriting a top-level mode change carries the warning on both lines, asked once', () => {
    const { f, asked } = promptFacts(() => MISSING)
    const { plan, lines } = between(
      (c) => {
        c.system_prompt_mode = 'none'
        entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')
      },
      (c) => {
        c.system_prompt_mode = 'append'
        entry(c, 'bravo').append_system_prompt_file = fileOf('bravo-2')
      },
      f,
    )

    expect(asked).toEqual([fileOf('bravo-2')])
    expect(plan.nextLaunch.find((p) => p.key === 'bravo')).toEqual({
      ...ref('bravo', 1),
      own: ['append_system_prompt_file'],
      inherited: ['system_prompt_mode'],
      ownPromptFileProblem: MISSING,
    })
    const inheritedBy: InheritingPersonaRef[] = [ref('alpha', 0), { ...ref('bravo', 1), ownPromptFileProblem: MISSING }, ref('charlie', 2)]
    expect(plan.settings).toEqual([{ name: 'system_prompt_mode', inheritedBy }])
    expect(lines).toEqual([
      header({ inPlace: 1, settings: 1 }),
      `persona "bravo" (key=bravo): append_system_prompt_file changed: ${nextLaunchClause('append_system_prompt_file', 'own')}` +
        `${ownPromptFileWarning(MISSING)}.`,
      `server-wide setting system_prompt_mode changed: inherited by ${who(inheritedBy)}; ` +
        `${nextLaunchClause('system_prompt_mode', 'top-level')}${inheritedPromptFileWarnings(inheritedBy)}.`,
    ])
  })

  // Rows: the applied config's edit and the candidate's further edit. The
  // check would say every file does not exist; none is asked about.
  test.each<[string, (c: EditableInput) => void, (c: EditableInput) => void]>([
    [
      'its own file changes while its own mode stays none',
      (c) => (entry(c, 'bravo').system_prompt_mode = 'none'),
      (c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')),
    ],
    [
      'its own mode turns to none',
      (c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')),
      (c) => (entry(c, 'bravo').system_prompt_mode = 'none'),
    ],
    [
      'it inherits a top-level mode turned to none',
      (c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')),
      (c) => (c.system_prompt_mode = 'none'),
    ],
    [
      'every persona inherits a changed top-level file (its line carries nothing)',
      (c) => (c.append_system_prompt_file = topFile()),
      (c) => (c.append_system_prompt_file = fileOf('new')),
    ],
    [
      'a destructive modify keeps its file and mode',
      (c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')),
      (c) => (entry(c, 'bravo').working_directory = join(root, 'new-work')),
    ],
    [
      'a destructive modify writes the same file through a symlink',
      (c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')),
      (c) => {
        aliases.set(join(root, 'link-prompt.md'), fileOf('bravo'))
        entry(c, 'bravo').append_system_prompt_file = join(root, 'link-prompt.md')
        entry(c, 'bravo').working_directory = join(root, 'new-work')
      },
    ],
    [
      'an in-place-only change, a claude_config_dir-only change and an unchanged persona, each with its own file',
      (c) => {
        for (const p of c.personas) p.append_system_prompt_file = fileOf(p.name)
      },
      (c) => {
        entry(c, 'alpha').channels = [{ id: 'C0A0001', delivery: 'mentions' }]
        entry(c, 'bravo').claude_config_dir = join(root, 'bravo-claude-2')
      },
    ],
    [
      'an added persona with its own file and mode none',
      () => {},
      (c) => c.personas.push(persona('delta', 'C0D0001', { append_system_prompt_file: fileOf('delta'), system_prompt_mode: 'none' })),
    ],
    [
      'an added persona inheriting the top-level file',
      (c) => (c.append_system_prompt_file = topFile()),
      (c) => c.personas.push(persona('delta', 'C0D0001')),
    ],
  ])('never asked, and no warning, when %s', (_label, before, mutate) => {
    const { f, asked } = promptFacts(() => MISSING)
    const { plan, lines } = between(before, mutate, f)

    expect(asked).toEqual([])
    expect(JSON.stringify(plan)).not.toContain('ownPromptFileProblem')
    expect(lines.join('\n')).not.toContain('append_system_prompt_file of')
    expect(lines.join('\n')).not.toContain('its own append_system_prompt_file')
  })

  test.each(['agent', 'agent_delivery'] as const)('refused personas missing %s get own-file checks without service transitions', key => {
    const before = baseInput()
    for (const p of before.personas) delete (p as Partial<PersonaInput>)[key]
    const after = structuredClone(before)
    const delta = persona('delta', 'C0D0001')
    delete (delta as Partial<PersonaInput>)[key]
    after.personas.push(delta)
    entry(after, 'bravo').working_directory = join(root, 'moved')
    const paths = ['alpha', 'bravo', 'delta'].map(name => {
      const path = fileOf(name)
      entry(after, name).append_system_prompt_file = path
      return path
    })
    const { f, asked } = promptFacts(() => MISSING)
    const { plan, lines } = previewBetween(parse(before), parse(after), f)
    expect(asked).toEqual(paths)
    expect(plan.inPlace).toEqual([])
    const warned = lines.filter(line => line.includes(ownPromptFileWarning(MISSING)))
    expect(warned).toHaveLength(3)
    for (const line of warned) {
      expect(line).toContain(key === 'agent' ? missingPersonaAgentReason() : buildPersonaRefusalReason('agent_delivery_missing'))
    }
  })

  test.each(['absent', 'throws'])('a check that is %s warns that the fact is unknown', kind => {
    const f = facts({ operatorPromptFileProblem: kind === 'absent' ? undefined : () => { throw new Error('unavailable') } })
    const { plan, lines } = preview(edited((c) => (entry(c, 'bravo').append_system_prompt_file = fileOf('bravo'))), f)

    expect(plan.nextLaunch).toEqual([{ ...ref('bravo', 1), own: ['append_system_prompt_file'], inherited: [], ownPromptFileProblem: FACT_UNKNOWN }])
    expect(lines.join('\n')).toContain(ownPromptFileWarning(FACT_UNKNOWN))
  })

  test('warnings change nothing else: validity, noEffectiveChange, counts, header and apply inputs match the plan for a readable file', () => {
    const before = (c: EditableInput) => {
      c.system_prompt_mode = 'none'
      entry(c, 'alpha').append_system_prompt_file = fileOf('alpha')
      entry(c, 'charlie').append_system_prompt_file = fileOf('charlie')
    }
    // An own line (alpha), a DESTRUCTIVE line (bravo), an added line (echo)
    // and an inherited top-level line (alpha, charlie), each warned.
    const after = (c: EditableInput) => {
      c.system_prompt_mode = 'append'
      entry(c, 'alpha').append_system_prompt_file = fileOf('alpha-2')
      entry(c, 'bravo').working_directory = join(root, 'new-work')
      entry(c, 'bravo').append_system_prompt_file = fileOf('bravo')
      c.personas.push(persona('echo', 'C0E0001', { append_system_prompt_file: fileOf('echo') }))
    }
    const previous = edited(before)
    const candidate = edited((c) => {
      before(c)
      after(c)
    })
    const warned = buildChangePlan(previous, valid(candidate), promptFacts(() => MISSING).f)
    const plain = buildChangePlan(previous, valid(candidate), facts())
    if (!warned.valid || !plain.valid) throw new Error('expected valid plans')
    const warnedLines = render(warned)
    const plainLines = render(plain)

    expect(warnedLines.filter((l) => l.includes('tag description only')).map((l) => /\(key=(\w+)\)/.exec(l)?.[1])).toEqual([
      'bravo',
      'echo',
      'alpha',
      'alpha',
    ])
    expect(warned.noEffectiveChange).toBe(plain.noEffectiveChange)
    expect(changePlanCounts(warned)).toEqual(changePlanCounts(plain))
    expect(warnedLines[0]).toBe(plainLines[0]!)
    expect(applyStepInputs(warned, previous, candidate)).toEqual(applyStepInputs(plain, previous, candidate))
    // Without the warning fields the two plans are the same plan.
    const strip = <T extends object>(p: T): T => {
      const { ownPromptFileProblem: _dropped, ...rest } = p as T & { ownPromptFileProblem?: unknown }
      return rest as T
    }
    expect({
      ...warned,
      added: warned.added.map(strip),
      destructive: warned.destructive.map(strip),
      nextLaunch: warned.nextLaunch.map(strip),
      settings: warned.settings.map((s) => (s.inheritedBy === undefined ? s : { ...s, inheritedBy: s.inheritedBy.map(strip) })),
    }).toEqual(plain)
  })
})

// ---------------------------------------------------------------------------
// Server-wide settings
// ---------------------------------------------------------------------------

describe('prompt previews use the configured instruction timing', () => {
  const claudeOwn = 'takes effect at its next launch, instance kept (a conversation started by an earlier release, or resumed with fresh_system_prompt false, gets it at its next fresh conversation)'
  const claudeInherited = "takes effect at each one's next launch, instance kept (a conversation started by an earlier release, of any persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation)"
  const claudeInheritedWithoutEarlier = "takes effect at each one's next launch, instance kept (a conversation resumed with fresh_system_prompt false gets it at its next fresh conversation)"
  let calls: ReturnType<typeof makeStubCallLog>

  beforeEach(() => {
    calls = makeStubCallLog()
    setClientForTests(makeStubClient(calls) as unknown as Parameters<typeof setClientForTests>[0])
  })
  afterEach(() => {
    try {
      expect(calls).toEqual(makeStubCallLog())
    } finally {
      resetClientForTests()
    }
  })

  for (const agent of [CLAUDE_PROFILE.agent, CODEX_PROFILE.agent]) {
    for (const setting of ['append_system_prompt_file', 'system_prompt_mode'] as const) {
      test.each([undefined, false, true])(`${agent} own ${setting}, fresh_system_prompt=%s: literal timing and no AD call`, fresh_system_prompt => {
        const bot = makePersona({ name: 'alpha', agent }, root)
        const before = parse({ personas: [bot], fresh_system_prompt })
        const after = parse({ personas: [{ ...bot, [setting]: setting === 'system_prompt_mode' ? 'none' : join(root, 'new-prompt.md') }], fresh_system_prompt })
        const { plan, lines } = previewBetween(before, after)
        expect(plan.nextLaunch[0]!.own).toEqual([setting])
        expect(plan.nextLaunch[0]!.inherited).toEqual([])
        const clause = agent === CODEX_PROFILE.agent
          ? 'takes effect at its next fresh conversation, instance kept' : claudeOwn
        expect(lines).toEqual([header({ inPlace: 1 }), `persona "alpha" (key=alpha): ${setting} changed: ${clause}.`])
      })
    }
  }

  for (const setting of ['append_system_prompt_file', 'system_prompt_mode'] as const) {
    test.each(['Claude-only', 'Codex-only', 'mixed'] as const)(`${setting} inherited by %s: literal timing and no AD call`, population => {
      const bots = population === 'mixed'
        ? [makePersona({ name: 'alpha', agent: CLAUDE_PROFILE.agent }, root), makePersona({ name: 'bravo', agent: CODEX_PROFILE.agent }, root)]
        : [makePersona({ name: 'alpha', agent: population === 'Claude-only' ? CLAUDE_PROFILE.agent : CODEX_PROFILE.agent }, root)]
      const { plan, lines } = previewBetween(parse({ personas: bots }), parse({
        personas: bots, [setting]: setting === 'system_prompt_mode' ? 'none' : join(root, 'new-prompt.md'),
      }))
      expect(plan.nextLaunch.map(p => [p.key, p.own, p.inherited])).toEqual(bots.map(p => [p.name, [], [setting]]))
      const who = population === 'mixed' ? '"alpha" (key=alpha), "bravo" (key=bravo)' : '"alpha" (key=alpha)'
      const clause = population === 'Claude-only' ? claudeInherited : population === 'Codex-only'
        ? "takes effect at each one's next fresh conversation, instance kept (a conversation started by an earlier release, of any persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation)"
        : `for "alpha" (key=alpha): ${claudeInherited}; for "bravo" (key=bravo): takes effect at each one's next fresh conversation, instance kept`
      expect(lines).toEqual([header({ settings: 1 }), `server-wide setting ${setting} changed: inherited by ${who}; ${clause}.`])
    })
  }

  for (const setting of ['append_system_prompt_file', 'system_prompt_mode'] as const) {
    test.each([undefined, false, true])(`${setting}: a Codex inheritor keeps the legacy snapshot exception for a Claude sibling overriding the key, current fresh_system_prompt=%s`, fresh_system_prompt => {
      const bots = [
        makePersona({ name: 'alpha', agent: CLAUDE_PROFILE.agent, [setting]: setting === 'system_prompt_mode' ? 'append' : join(root, 'own-prompt.md') }, root),
        makePersona({ name: 'bravo', agent: CODEX_PROFILE.agent }, root),
      ]
      const before = parse({ personas: bots, fresh_system_prompt, append_system_prompt_file: join(root, 'old-prompt.md') })
      const after = parse({ personas: bots, fresh_system_prompt, append_system_prompt_file: join(root, 'old-prompt.md'),
        [setting]: setting === 'system_prompt_mode' ? 'none' : join(root, 'new-prompt.md') })
      const { plan, lines } = previewBetween(before, after)
      expect(plan.nextLaunch.map(p => [p.key, p.own, p.inherited])).toEqual([['bravo', [], [setting]]])
      expect(plan.settings).toEqual([{ name: setting, inheritedBy: [{ ...ref('bravo', 1), promptRequiresFreshConversation: true }] }])
      expect(lines).toEqual([
        header({ settings: 1 }),
        `server-wide setting ${setting} changed: inherited by "bravo" (key=bravo); takes effect at each one's next fresh conversation, instance kept (a conversation started by an earlier release, of any persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation).`,
      ])
    })
  }

  test('a Codex file inheritor and a Claude sibling overriding it: top-level mode staying none suppresses only the earlier-release warning', () => {
    const bots = [
      makePersona({ name: 'alpha', agent: CLAUDE_PROFILE.agent, append_system_prompt_file: join(root, 'own-prompt.md'), system_prompt_mode: 'append' }, root),
      makePersona({ name: 'bravo', agent: CODEX_PROFILE.agent, system_prompt_mode: 'append' }, root),
    ]
    const before = parse({ personas: bots, system_prompt_mode: 'none', append_system_prompt_file: join(root, 'old-prompt.md') })
    const after = parse({ personas: bots, system_prompt_mode: 'none', append_system_prompt_file: join(root, 'new-prompt.md') })
    const { plan, lines } = previewBetween(before, after)
    expect(plan.nextLaunch.map(p => [p.key, p.own, p.inherited])).toEqual([['bravo', [], ['append_system_prompt_file']]])
    expect(plan.settings).toEqual([{ name: 'append_system_prompt_file', earlierReleaseUnaffected: true,
      inheritedBy: [{ ...ref('bravo', 1), promptRequiresFreshConversation: true }] }])
    expect(lines).toEqual([
      header({ settings: 1 }),
      "server-wide setting append_system_prompt_file changed: inherited by \"bravo\" (key=bravo); takes effect at each one's next fresh conversation, instance kept.",
    ])
  })

  test.each(['Claude-only', 'Codex-only', 'mixed'] as const)('a top-level file change with top-level mode none, %s inheritors', population => {
    const bots = population === 'mixed'
      ? [makePersona({ name: 'alpha', agent: CLAUDE_PROFILE.agent, system_prompt_mode: 'append' }, root), makePersona({ name: 'bravo', agent: CODEX_PROFILE.agent, system_prompt_mode: 'append' }, root)]
      : [makePersona({ name: 'alpha', agent: population === 'Claude-only' ? CLAUDE_PROFILE.agent : CODEX_PROFILE.agent, system_prompt_mode: 'append' }, root)]
    const before = parse({ personas: bots, system_prompt_mode: 'none' })
    const after = parse({ personas: bots, system_prompt_mode: 'none', append_system_prompt_file: join(root, 'new-prompt.md') })
    const { plan, lines } = previewBetween(before, after)
    expect(plan.settings[0]!.earlierReleaseUnaffected).toBe(true)
    const who = population === 'mixed' ? '"alpha" (key=alpha), "bravo" (key=bravo)' : '"alpha" (key=alpha)'
    const clause = population === 'Claude-only' ? claudeInheritedWithoutEarlier : population === 'Codex-only'
      ? "takes effect at each one's next fresh conversation, instance kept"
      : `for "alpha" (key=alpha): ${claudeInheritedWithoutEarlier}; for "bravo" (key=bravo): takes effect at each one's next fresh conversation, instance kept`
    expect(lines).toEqual([header({ settings: 1 }), `server-wide setting append_system_prompt_file changed: inherited by ${who}; ${clause}.`])
  })
})

describe('Codex configuration previews', () => {
  const codex = (name = 'Ops Bot', codex_home?: string) => makePersona({ name, agent: CODEX_PROFILE.agent, codex_home }, root)
  const config = (...personas: PersonaInput[]) => parse({ personas })
  const problem = 'codex_home cannot be resolved to a real path (EACCES)'

  test('new clauses are identical import-free re-exports and the folder effect is pinned', () => {
    expect(agentSwitchClause).toBe(importFreeSwitch)
    expect(AGENT_FOLDER_NEXT_LAUNCH_CLAUSE).toBe(importFreeFolder)
    expect(mcpUrlChangeClause).toBe(importFreeMcp)
    expect(AGENT_FOLDER_NEXT_LAUNCH_CLAUSE).toBe('takes effect at its next launch, which starts fresh (the conversation is not resumed), instance kept until then')
    expect(nextLaunchClause('codex_home', 'own')).toBe(AGENT_FOLDER_NEXT_LAUNCH_CLAUSE)
    expect(mcpUrlChangeClause([])).toBe('')
    expect(mcpUrlChangeClause(['"Ops Bot" (key=ops)', '"reviewer" (key=reviewer)'])).toBe(
      'After that server start, the next launch of each of these personas starts a new conversation: "Ops Bot" (key=ops), "reviewer" (key=reviewer).',
    )
  })

  test.each([false, true])('supported switch to Codex=%s uses the actual clean_restart key and keeps the running session', toCodex => {
    const folder = join(home, 'shared-account')
    const claude = makePersona({ name: 'Ops Bot', claude_config_dir: folder }, root)
    const cx = codex('Ops Bot', folder)
    const before = config(toCodex ? claude : cx)
    const after = config(toCodex ? cx : claude)
    const { plan, lines } = previewBetween(before, after)
    const oldAgent = toCodex ? CLAUDE_PROFILE.agent : CODEX_PROFILE.agent
    const newAgent = toCodex ? CODEX_PROFILE.agent : CLAUDE_PROFILE.agent
    const bot = after.personas[0]!
    const clause = `agent changed from "${oldAgent}" to "${newAgent}": takes effect at its next launch; ` +
      `its running session is kept until then; clean_restart ${bot.key} applies it at once; ` +
      `that launch starts a new conversation on "${newAgent}", and the earlier conversation is not resumed, even after switching back`
    expect(agentSwitchClause(oldAgent, newAgent, bot.key)).toBe(clause)
    expect(plan.nextLaunch[0]!.own).toEqual(['agent', 'agent_delivery'])
    expect(lines).toEqual([header({ inPlace: 1 }), `persona ${renderPersonaRef(bot.name, bot.key)}: ${clause}; agent_delivery ${toCodex ? 'removed' : 'set to "busy_send"'}: takes effect with the agent switch.`])
  })

  test.each([
    { label: 'resolved', answer: undefined, suffix: '' },
    { label: 'unresolvable', answer: problem, suffix: `; but at that launch it cannot come up: ${problem}` },
    { label: 'unknown', answer: FACT_UNKNOWN, suffix: '; whether it can come up at that launch could not be checked' },
  ])('own codex_home $label has the approved warning and remains next-launch', ({ answer, suffix }) => {
    const after = config(codex('Ops Bot', join(home, 'new-account')))
    const asked: string[] = []
    const { plan, lines } = previewBetween(config(codex()), after, facts({ configDirProblem: p => { asked.push(p.key); return answer } }))
    const bot = after.personas[0]!
    expect(asked).toEqual([bot.key])
    expect(plan.nextLaunch[0]!.own).toEqual(['codex_home'])
    expect(lines).toEqual([header({ inPlace: 1 }), `persona ${renderPersonaRef(bot.name, bot.key)}: codex_home changed: ${AGENT_FOLDER_NEXT_LAUNCH_CLAUSE}${suffix}.`])
  })

  test.each(['added', 'destructive'] as const)('%s Codex warning composes with the existing bring-up clause', kind => {
    const original = codex()
    const changed = { ...codex('Ops Bot', join(home, 'new-account')), working_directory: join(root, 'new-work') }
    const { plan, lines } = previewBetween(config(...(kind === 'added' ? [] : [original])), config(changed), facts({
      configDirProblem: () => problem,
      addedCannotComeUp: new Map([[config(changed).personas[0]!.key, [{ step: 'claude-config-dir', cause: problem }]]]),
    }))
    expect(kind === 'added' ? plan.added : plan.destructive).toHaveLength(1)
    expect(plan.nextLaunch).toEqual([])
    expect(lines[1]).toContain(problem)
    expect(lines[1]!.startsWith('DESTRUCTIVE:')).toBe(kind === 'destructive')
    expect(lines[1]).not.toContain('codex_home changed:')
  })

  test.each(['alias', 'explicit-default', 'unknown'] as const)('%s folder equality uses only strict selected-folder facts', kind => {
    const oldPath = join(home, '.codex')
    const alias = join(root, 'alias')
    aliases.set(alias, oldPath)
    const after = config(codex('Ops Bot', kind === 'explicit-default' ? oldPath : alias))
    const f = kind === 'unknown' ? facts({
      realPath: () => oldPath, strictRealPath: () => FACT_UNKNOWN, agentFolderRealPath: () => FACT_UNKNOWN,
      configDirProblem: () => FACT_UNKNOWN,
    }) : facts()
    const { plan, lines } = previewBetween(config(codex()), after, f)
    expect(plan.noEffectiveChange).toBe(kind !== 'unknown')
    if (kind === 'unknown') expect(lines[1]).toContain('; whether it can come up at that launch could not be checked')
    else expect(lines).toEqual([NO_EFFECT_LINE])
  })

  test.each([false, true])('Claude defaults select only applicable inheritors (mixed=%s), and refused entries select no folder', mixed => {
    const refused = makePersona({ name: 'refused', agent: undefined }, root)
    const bots = [codex(), refused, ...(mixed ? [makePersona({ name: 'claude_bot' }, root)] : [])]
    const before = parse({ personas: bots, claude_config_dir: join(home, 'old-default') })
    const after = parse({ personas: bots, claude_config_dir: join(home, 'broken-default') })
    const selected: string[] = []
    const warned: string[] = []
    const f = facts({
      agentFolderRealPath: p => { selected.push(p.name); expect(p.agent).toBe(CLAUDE_PROFILE.agent); return resolvePersonaAgentFolder(p, home) },
      configDirProblem: p => { warned.push(p.name); expect(p.agent).toBe(CLAUDE_PROFILE.agent); return 'claude_config_dir cannot be resolved to a real path (EIO)' },
    })
    const { plan, lines } = previewBetween(before, after, f)
    expect(plan.settings[0]!.inheritedBy?.map(p => p.name)).toEqual(mixed ? ['claude_bot'] : [])
    expect(warned).toEqual(mixed ? ['claude_bot'] : [])
    expect(selected.every(name => name === 'claude_bot')).toBe(true)
    expect(lines.filter(line => line.startsWith('persona "Ops Bot"'))).toEqual([])
    expect(lines.join('\n')).toContain(REFUSED_AGENT_KEPT_CLAUSE)
  })

  test.each([false, true])('a top-level folder alias requires strict equality (unknown=%s)', unknown => {
    const target = join(home, 'claude-default')
    const alias = join(home, 'claude-alias')
    aliases.set(alias, target)
    const bots = [makePersona({ name: 'claude_bot' }, root), codex()]
    const before = parse({ personas: bots, claude_config_dir: target })
    const after = parse({ personas: bots, claude_config_dir: alias })
    const f = facts(unknown ? {
      // An ordinary best-effort path result must not override unknown strict facts.
      strictRealPath: () => FACT_UNKNOWN, agentFolderRealPath: () => FACT_UNKNOWN,
      configDirProblem: () => FACT_UNKNOWN,
    } : {})
    const { plan, lines } = previewBetween(before, after, f)
    expect(plan.noEffectiveChange).toBe(!unknown)
    expect(plan.settings.map(s => s.name)).toEqual(unknown ? ['claude_config_dir'] : [])
    if (unknown) expect(plan.settings[0]!.inheritedBy?.map(p => p.name)).toEqual(['claude_bot'])
    else expect(lines).toEqual([NO_EFFECT_LINE])
  })

  test.each(['port', 'bind'] as const)('%s lists eligible edited Bots in order, including additions and restorations', name => {
    const restored = makePersona({ name: 'restored', agent: undefined }, root)
    const before = config(codex('removed'), codex('kept'), restored)
    const after = parse({ [name]: name === 'port' ? 3200 : '0.0.0.0', personas: [
      codex('New Bot'), makePersona({ name: 'claude_bot' }, root), codex('restored'),
      makePersona({ name: 'refused', agent: undefined }, root), codex('kept'),
    ] })
    const eligible = after.personas.filter(isSupportedPersona).filter(p => agentProfileFor(p.agent).mcpUrlChangeStartsNewConversation)
    expect(eligible.map(p => p.name)).toEqual(['New Bot', 'restored', 'kept'])
    const { plan, lines } = previewBetween(before, after)
    const setting = plan.settings.find(s => s.name === name)!
    expect(setting.mcpUrlChangedFor?.map(p => p.name)).toEqual(name === 'bind' ? undefined : eligible.map(p => p.name))
    const original = `server-wide setting ${name} changed: once applied, it is recorded and takes effect at the next server start after that.`
    expect(lines.find(line => line.startsWith(`server-wide setting ${name} `))).toBe(name === 'bind' ? original : `${original} ${mcpUrlChangeClause(eligible.map(p => renderPersonaRef(p.name, p.key)))}`)
    expect(lines).toContain(restoredAgentLine(ref('restored', 2), CODEX_PROFILE.agent))
    const noEligible = parse({ [name]: name === 'port' ? 3200 : '0.0.0.0', personas: [makePersona({ name: 'claude_bot' }, root), restored] })
    expect(previewBetween(before, noEligible).lines.find(line => line.startsWith(`server-wide setting ${name} `))).toBe(original)
  })

  test.each([
    { label: 'port changes the URL', before: { port: 3100, bind: '127.0.0.1' }, after: { port: 3200, bind: '127.0.0.1' }, name: 'port', urlChanged: true },
    { label: 'bind changes the URL', before: { port: 3100, bind: '127.0.0.1' }, after: { port: 3100, bind: '127.0.0.2' }, name: 'bind', urlChanged: true },
    { label: 'loopback to wildcard keeps the URL', before: { port: 3100, bind: '127.0.0.1' }, after: { port: 3100, bind: '0.0.0.0' }, name: 'bind', urlChanged: false },
    { label: 'wildcard to loopback keeps the URL', before: { port: 3100, bind: '0.0.0.0' }, after: { port: 3100, bind: '127.0.0.1' }, name: 'bind', urlChanged: false },
    { label: 'IPv6 loopback to wildcard keeps the URL', before: { port: 3100, bind: '::1' }, after: { port: 3100, bind: '::' }, name: 'bind', urlChanged: false },
    { label: 'IPv6 wildcard to loopback keeps the URL', before: { port: 3100, bind: '::' }, after: { port: 3100, bind: '::1' }, name: 'bind', urlChanged: false },
    // Writing the implicit port explicitly edits both keys without changing the URL.
    { label: 'explicit default port and wildcard bind keep the URL', before: { bind: '127.0.0.1' }, after: { port: 3100, bind: '0.0.0.0' }, name: 'bind', urlChanged: false },
  ])('$label names only affected profiles in candidate order', ({ before, after, name, urlChanged }) => {
    const bots = [codex('zulu'), makePersona({ name: 'claude_bot' }, root), codex('alpha')]
    const { plan, lines } = previewBetween(parse({ ...before, personas: bots }), parse({ ...after, personas: bots }))
    expect(plan.settings).toEqual([urlChanged ? {
      name,
      mcpUrlChangedFor: [{ key: 'zulu', name: 'zulu', index: 0 }, { key: 'alpha', name: 'alpha', index: 2 }],
    } : { name }])
    const original = `server-wide setting ${name} changed: once applied, it is recorded and takes effect at the next server start after that.`
    expect(lines).toEqual([header({ settings: 1 }), urlChanged
      ? `${original} After that server start, the next launch of each of these personas starts a new conversation: "zulu" (key=zulu), "alpha" (key=alpha).`
      : original])

    const claudeOnly = [makePersona({ name: 'claude_bot' }, root)]
    const unchanged = previewBetween(parse({ ...before, personas: claudeOnly }), parse({ ...after, personas: claudeOnly }))
    expect(unchanged.plan.settings).toEqual([{ name }])
    expect(unchanged.lines).toEqual([header({ settings: 1 }), original])
  })
})

describe('server-wide settings', () => {
  /** The line of a server-wide setting the running server reads: recorded, effective at the next start. */
  const nextStartLine = (name: string) =>
    `server-wide setting ${name} changed: once applied, it is recorded and takes effect at the next server start after that.`
  /** The line of a setting only the CLI reads, from the last-applied record (`stop_timeout`, `exit_timeout`). */
  const cliRecordLine = (name: string) =>
    `server-wide setting ${name} changed: once applied, it is recorded, and the CLI takes it from the record ` +
    'from then on (the running server does not use it).'
  /**
   * The line of a setting both the CLI (from the last-applied record) and the
   * running server (from its next start) read (`agent_director_call_timeout_ms`,
   *).
   */
  const cliRecordAndNextStartLine = (name: string) =>
    `server-wide setting ${name} changed: once applied, it is recorded, the CLI takes it from the record ` +
    'from then on, and the running server uses it from its next start.'

  // Rows: a setting only the CLI reads (stop and clean_restart take it from the record), and a changed value.
  test.each<[string, number]>([
    ['stop_timeout', 45],
    ['exit_timeout', 300],
  ])('a changed %s is recorded and the CLI takes it from the record from then on (not at the next server start); it changes no persona', (name, value) => {
    const { plan, lines } = preview(edited((c) => (c[name] = value)))

    expect(plan).toEqual(
      planWith({ settings: [{ name }], unchanged: [ref('alpha', 0), ref('bravo', 1), ref('charlie', 2)] }),
    )
    expect(lines).toEqual([header({ settings: 1 }), cliRecordLine(name)])
  })

  // The one setting both the CLI and the running server read: the CLI from the
  // record from then on, the running server from its next start.
  const CALL_TIMEOUT = 'agent_director_call_timeout_ms'

  test('a changed agent_director_call_timeout_ms is recorded, the CLI takes it from the record from then on and the running server uses it from its next start; it changes no persona', () => {
    const { plan, lines } = preview(edited((c) => (c[CALL_TIMEOUT] = MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS)))

    expect(plan).toEqual(
      planWith({ settings: [{ name: CALL_TIMEOUT }], unchanged: [ref('alpha', 0), ref('bravo', 1), ref('charlie', 2)] }),
    )
    expect(changePlanCounts(plan)).toEqual(counts({ settings: 1 }))
    expect(lines).toEqual([header({ settings: 1 }), cliRecordAndNextStartLine(CALL_TIMEOUT)])
    // Neither of the other two server-wide wordings: not the CLI-only line
    // (which says the running server does not use it), not the plain next-start line.
    expect(lines[1]).not.toBe(cliRecordLine(CALL_TIMEOUT))
    expect(lines[1]).not.toBe(nextStartLine(CALL_TIMEOUT))
  })

  // Rows: every server-wide setting only the running server reads and no persona
  // inherits (all but the CLI's two above, the call timeout, the inheritable
  // claude_config_dir, append_system_prompt_file, system_prompt_mode,
  // queued_ack_reaction, ack_reaction and stop_hook_bootstrap, pinned with
  // their inheritors, and the switch, with
  // its own line below), and a changed value (made when the test runs: paths
  // are under its root).
  const NEXT_START_ROWS: Array<[string, () => unknown]> = [
    ['bind', () => '0.0.0.0'],
    ['port', () => 3200],
    ['session_restart_delay', () => 61],
    ['messages_waiting_grace_period', () => 121],
    ['health_check_interval', () => 121],
    ['box_admin_channel', () => 'C0ADMIN01'],
    ['mcp_config_path', () => join(root, 'other-mcp.json')],
    ['cozempic_prescription', () => 'gentle'],
    ['fresh_system_prompt', () => false], //
    ['message_archive_db', () => join(root, 'archive.db')],
    ['resume_enabled', () => false],
    ['agent_director_poll_interval_ms', () => 2000],
    ['cron_table_path', () => join(root, 'other-crontab')],
    ['cron_log_path', () => join(root, 'other-cron.log')],
    ['cron_log_max_bytes', () => 1024],
    ['reply_chunk_limit', () => 2000],
    ['reply_chunk_mode', () => 'length'],
  ]

  test('the next-start rows, the CLI\'s two, the call timeout, the six inheritable defaults and the switch are every server-wide setting (a new one needs its wording decided here)', () => {
    const covered = [
      ...NEXT_START_ROWS.map(([name]) => name),
      'stop_timeout',
      'exit_timeout',
      CALL_TIMEOUT,
      'claude_config_dir',
      'append_system_prompt_file',
      'system_prompt_mode',
      'queued_ack_reaction',
      'ack_reaction',
      'stop_hook_bootstrap',
      MODE_SWITCH_SETTING,
    ]
    expect(covered.sort()).toEqual(PERSONA_TOP_LEVEL_KEYS.filter((k) => k !== 'personas').sort())
  })

  test.each(NEXT_START_ROWS)('a changed %s keeps the E11 line: recorded, effective at the next server start; it changes no persona', (name, value) => {
    const { plan, lines } = preview(edited((c) => (c[name] = value())))

    expect(plan).toEqual(
      planWith({ settings: [{ name }], unchanged: [ref('alpha', 0), ref('bravo', 1), ref('charlie', 2)] }),
    )
    expect(lines).toEqual([header({ settings: 1 }), nextStartLine(name)])
  })

  // The switch's wording group: its line comes from
  // modeSwitchLine. Both configurations give every persona the same channel
  // fungible destination, which declarative mode does not read, so the
  // candidate is valid with the switch on and the switch is the only change.
  test('turning on only allow_invited_channels is one changed setting, with the line modeSwitchLine builds; it changes no persona', () => {
    const fungibleReady = (c: EditableInput) => {
      }
    const before = edited(fungibleReady)
    const after = edited((c) => {
      fungibleReady(c)
      c[MODE_SWITCH_SETTING] = 'open'
    })
    expect(channelModeOf(after)).not.toBe(channelModeOf(before))
    const plan = buildChangePlan(before, valid(after), facts())
    if (!plan.valid) throw new Error('expected a valid plan')
    const lines = render(plan)
    const everyone = [ref('alpha', 0), ref('bravo', 1), ref('charlie', 2)]

    expect(plan).toEqual(
      planWith({
        settings: [{ name: MODE_SWITCH_SETTING, mode: channelModeOf(after), personas: everyone }],
        unchanged: everyone,
      }),
    )
    expect(changePlanCounts(plan)).toEqual(counts({ settings: 1 }))
    expect(lines).toEqual([header({ settings: 1 }), modeSwitchLine(channelModeOf(after), everyone)])
  })

  test.each<[string, (c: EditableInput) => void, string[]]>([
    ['a path setting moved to another real path', (c) => (c.cron_log_path = join(root, 'other.log')), [nextStartLine('cron_log_path')]],
    ['a path setting that was unset', (c) => (c.message_archive_db = join(root, 'archive.db')), [nextStartLine('message_archive_db')]],
    [
      'several settings, in the fixed key order, each with its own wording',
      (c) => {
        c.stop_timeout = 45
        c.reply_chunk_limit = 2000
        c[CALL_TIMEOUT] = MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS
        c.bind = '0.0.0.0'
      },
      [
        nextStartLine('bind'),
        cliRecordLine('stop_timeout'),
        cliRecordAndNextStartLine(CALL_TIMEOUT),
        nextStartLine('reply_chunk_limit'),
      ],
    ],
  ])('%s is a changed setting', (_label, mutate, expected) => {
    const { plan, lines } = preview(edited(mutate))

    expect(plan.settings).toEqual(expected.map((line) => ({ name: /^server-wide setting (\w+) /.exec(line)![1] })))
    expect(changePlanCounts(plan)).toEqual(counts({ settings: expected.length }))
    expect(lines.slice(1)).toEqual(expected)
  })

  describe("the switch's line, in each direction", () => {
    // The contract gives this line's elements, not its text: each direction's pin
    // case checks the whole line against modeSwitchLine and each element
    // requires; every other case builds the line through modeSwitchLine.
    test.each(SWITCH_DIRECTIONS)(
      'pin, %s: the line names the mode turned on, applies in place at once from the next event, tool call, prompt and notice, names every persona in candidate order and no restart',
      (_label, from, to) => {
        const before = switched(from)
        const after = switched(to)
        const mode = channelModeOf(after)
        const otherMode = channelModeOf(before)
        expect(mode).not.toBe(otherMode)

        const { plan, lines } = previewBetween(before, after)
        const everyone = baseRefs()
        expect(plan.settings).toEqual([{ name: MODE_SWITCH_SETTING, mode, personas: everyone }])
        expect(lines).toEqual([header({ settings: 1 }), modeSwitchLine(mode, everyone)])

        const line = lines[1]!
        // The setting, and the mode it turns on (never the mode it leaves).
        expect(line).toContain(MODE_SWITCH_SETTING)
        expect(line).toContain(`${mode} mode`)
        expect(line).not.toContain(otherMode)
        // In place, at once, from the next event, tool call, prompt and notice.
        expect(line).toContain('in place at once')
        expect(line).toContain('from the next event, tool call, prompt and notice')
        // Every persona present in both configurations, in candidate order.
        const at = everyone.map((p) => line.indexOf(renderPersonaRef(p.name, p.key)))
        expect(at.every((i) => i >= 0)).toBe(true)
        expect(at).toEqual([...at].sort((a, b) => a - b))
        // No restart, and not the next-start wording.
        expect(line).not.toMatch(/restart|server start/i)
        expect(line).not.toBe(nextStartLine(MODE_SWITCH_SETTING))
      },
    )

    test.each(SWITCH_DIRECTIONS)('%s: a candidate that reorders the personas names them in candidate order', (_label, from, to) => {
      const after = switched(to, (c) => c.personas.reverse())
      const { plan, lines } = previewBetween(switched(from), after)

      const inCandidateOrder = [ref('charlie', 0), ref('bravo', 1), ref('alpha', 2)]
      expect(plan.unchanged).toEqual(inCandidateOrder)
      expect(lines).toEqual([header({ settings: 1 }), modeSwitchLine(channelModeOf(after), inCandidateOrder)])
    })

    test.each(SWITCH_DIRECTIONS)('%s: a candidate with no persona present in both says no persona is affected', (_label, from, to) => {
      const delta = persona('delta', 'C0D0001')
      const after = switched(to, (c) => (c.personas = [delta]))
      const { plan, lines } = previewBetween(switched(from), after)

      const mode = channelModeOf(after)
      expect(plan.settings).toEqual([{ name: MODE_SWITCH_SETTING, mode, personas: [] }])
      expect(plan.removed).toEqual(baseRefs().map(p => ({ ...p, queueOpenCount: 0 })))
      expect(plan.added.map((p) => p.key)).toEqual(['delta'])
      expect(lines[0]).toBe(header({ added: 1, removed: 3, settings: 1 }))
      expect(lines.at(-1)).toBe(modeSwitchLine(mode, []))
    })

    test('the header counts the switch among the changed server-wide settings, never as a modified persona', () => {
      const after = switched(true, (c) => (entry(c, 'bravo').dm = { enabled: false, contact: 'U0B0002' }))
      const { plan, lines } = previewBetween(switched(undefined), after)

      expect(changePlanCounts(plan)).toEqual(counts({ inPlace: 1, settings: 1 }))
      expect(lines).toEqual([
        header({ inPlace: 1, settings: 1 }),
        inPlaceLineOf({ ...ref('bravo', 1), settings: ['dm.contact'] }),
        modeSwitchLine(channelModeOf(after), baseRefs()),
      ])
    })

    test('beside another changed server-wide setting: both lines, in the fixed key order, the other keeping its next-start wording', () => {
      const after = switched(true, (c) => (c.bind = '0.0.0.0'))
      const { plan, lines } = previewBetween(switched(undefined), after)

      const byKey: Array<[string, string]> = [
        ['bind', nextStartLine('bind')],
        [MODE_SWITCH_SETTING, modeSwitchLine(channelModeOf(after), baseRefs())],
      ]
      byKey.sort(([a], [b]) => PERSONA_TOP_LEVEL_KEYS.indexOf(a) - PERSONA_TOP_LEVEL_KEYS.indexOf(b))
      expect(plan.settings.map((s) => s.name)).toEqual(byKey.map(([name]) => name))
      expect(changePlanCounts(plan)).toEqual(counts({ settings: 2 }))
      expect(lines).toEqual([header({ settings: 2 }), ...byKey.map(([, line]) => line)])
    })
  })
})

// ---------------------------------------------------------------------------
// Sections across a switch change, and recorded changes
// ---------------------------------------------------------------------------

describe('shared fields are applied in place across mode changes', () => {
  test.each([
    [undefined, undefined], [true, true], [undefined, true], [true, undefined],
  ] as const)('from %p to %p, delivery, list and destination changes stay active', (from, to) => {
    const before = switched(from)
    const after = switched(to, c => {
      const p = c.personas[1]!
      p.channels = [...p.channels!, { id: 'C0SHAREDNEW', delivery: 'off' }]
      p.permission_prompts = 'C0SHAREDNEW'
    })
    const { plan, lines } = previewBetween(before, after)
    expect(plan.inPlace).toEqual([{ ...ref('bravo', 1), settings: ['channels', 'permission_prompts'] }])
    expect(lines.some(line => line.includes('recorded (not applied)'))).toBe(false)
    expect(lines.some(line => line.includes('bravo') && line.includes('permission_prompts'))).toBe(true)
    assertNoLeak({ plan, lines })
  })
})

describe('no effective change', () => {
  test.each<[string, Record<string, number> | undefined, Record<string, number> | undefined]>([
    ['the block added', undefined, { dialog_ready_timeout_ms: 120_000 }],
    ['the block removed', { dialog_ready_timeout_ms: 120_000 }, undefined],
    ['a value changed', { unavailable_retry_base_s: 5, unavailable_retry_ceiling_s: 60 }, { unavailable_retry_base_s: 6, unavailable_retry_ceiling_s: 60 }],
    ['delivery-stuck timer added', undefined, { delivery_stuck_after_ms: 7_000 }],
    ['delivery-stuck timer removed', { delivery_stuck_after_ms: 7_000 }, undefined],
    ['delivery-stuck timer changed', { delivery_stuck_after_ms: 7_000 }, { delivery_stuck_after_ms: 9_000 }],
    ['compaction interval added', undefined, { queue_compact_interval_ms: 500 }],
    ['compaction interval removed', { queue_compact_interval_ms: 500 }, undefined],
    ['compaction interval changed', { queue_compact_interval_ms: 500 }, { queue_compact_interval_ms: 250 }],
    ['compaction interval added to a block', { delivery_stuck_after_ms: 7_000 }, { delivery_stuck_after_ms: 7_000, queue_compact_interval_ms: 500 }],
    ['compaction interval removed from a block', { delivery_stuck_after_ms: 7_000, queue_compact_interval_ms: 500 }, { delivery_stuck_after_ms: 7_000 }],
  ])('test_timer_overrides %s is no effective change', (_label, from, to) => {
    const withBlock = (block: Record<string, number> | undefined) => edited((c) => { if (block !== undefined) (c as Record<string, unknown>)['test_timer_overrides'] = block })
    const { plan, lines } = previewBetween(withBlock(from), withBlock(to))

    expect(plan).toEqual(planWith({ unchanged: baseRefs(), noEffectiveChange: true }))
    expect(changePlanCounts(plan)).toEqual(counts({}))
    expect(lines).toEqual([NO_EFFECT_LINE])
  })

  test('a delivery-stuck override beside a real change stays out of the settings count and preview', () => {
    const { plan, lines } = preview(edited((c) => {
      c.port = 3200
      c.test_timer_overrides = { delivery_stuck_after_ms: 7_000 }
    }))

    expect(plan.settings).toEqual([{ name: 'port' }])
    expect(changePlanCounts(plan)).toEqual(counts({ settings: 1 }))
    expect(lines).toEqual(preview(edited((c) => { c.port = 3200 })).lines)
  })

  // Every move between on, off and absent.
  test.each<[boolean | undefined, boolean | undefined]>([
    [undefined, true],
    [undefined, false],
    [true, false],
    [false, true],
    [true, undefined],
    [false, undefined],
  ])('test_measurements %p to %p is no effective change', (from, to) => {
    const withSwitch = (value: boolean | undefined) => edited((c) => { if (value !== undefined) c[TEST_MEASUREMENTS_KEY] = value })
    const { plan, lines } = previewBetween(withSwitch(from), withSwitch(to))

    expect(plan).toEqual(planWith({ unchanged: baseRefs(), noEffectiveChange: true }))
    expect(changePlanCounts(plan)).toEqual(counts({}))
    expect(lines).toEqual([NO_EFFECT_LINE])
  })

  test('test_measurements and a compaction interval beside a real change stay out of the settings count and preview', () => {
    const { plan, lines } = preview(edited((c) => {
      c.port = 3200
      c[TEST_MEASUREMENTS_KEY] = true
      c.test_timer_overrides = { queue_compact_interval_ms: 500 }
    }))

    expect(plan.settings).toEqual([{ name: 'port' }])
    expect(changePlanCounts(plan)).toEqual(counts({ settings: 1 }))
    expect(lines).toEqual(preview(edited((c) => { c.port = 3200 })).lines)
  })


  /** bravo with a `model` and `effort` of its own, its entry's keys in the order given. */
  const bravoModelEffort = (order: 'model-first' | 'effort-first'): PersonaConfig =>
    edited((c) => {
      const b = entry(c, 'bravo')
      if (order === 'model-first') Object.assign(b, { model: SENTINEL_MODEL, effort: 'high' })
      else Object.assign(b, { effort: 'high', model: SENTINEL_MODEL })
    })

  test.each<[string, () => PersonaConfig, (() => PersonaConfig)?]>([
    ['a whitespace-only edit', () => parse(baseInput(), JSON.stringify(baseInput()))],
    [
      'a key-reorder edit',
      () => {
        const input = baseInput()
        const reversed = (o: object) => Object.fromEntries(Object.entries(o).reverse())
        return parse(reversed({ ...input, personas: input.personas.map(reversed) }))
      },
    ],
    [
      'keys added with their default values',
      () =>
        edited((c) => {
          c.port = 3100
          c.bind = '127.0.0.1'
          c.stop_hook_bootstrap = true
          c.cron_table_path = join(root, 'crontab')
          entry(c, 'alpha').stop_hook_bootstrap = true
          entry(c, 'alpha').claude_config_dir = join(root, 'claude-default')
        }),
    ],
    ['a channel reorder', () => edited((c) => entry(c, 'bravo').channels!.reverse())],
    [
      'a credentials_file written as a symlink to the same file',
      () => {
        aliases.set(join(root, 'link-creds.json'), credentialsOf('bravo'))
        return edited((c) => (entry(c, 'bravo').credentials_file = join(root, 'link-creds.json')))
      },
    ],
    [
      'an own claude_config_dir written as a symlink to the same directory',
      () => {
        aliases.set(join(root, 'link-claude'), join(root, 'bravo-claude'))
        return edited((c) => (entry(c, 'bravo').claude_config_dir = join(root, 'link-claude')))
      },
    ],
    [
      'a working_directory written in a ~ form of the same directory',
      // The temp home is <root>/home, so this expands to <root>/personas/bravo/work.
      () => edited((c) => (entry(c, 'bravo').working_directory = '~/../personas/bravo/work')),
    ],
    [
      'a server-wide path setting through a symlink to the same file',
      () => {
        aliases.set(join(root, 'link-cron.log'), join(root, 'cron.log'))
        return edited((c) => (c.cron_log_path = join(root, 'link-cron.log')))
      },
    ],
    [
      'the same model and effort rewritten (against an applied config that sets them)',
      () => bravoModelEffort('effort-first'),
      () => bravoModelEffort('model-first'),
    ],
  ])('%s reads no effective change, with no DESTRUCTIVE: line', (_label, candidate, before = applied) => {
    const { plan, lines } = previewBetween(before(), candidate())

    expect(plan).toEqual(
      planWith({ unchanged: [ref('alpha', 0), ref('bravo', 1), ref('charlie', 2)], noEffectiveChange: true }),
    )
    expect(changePlanCounts(plan)).toEqual(counts({}))
    expect(lines).toEqual([NO_EFFECT_LINE])
  })

  test('a path written differently whose real path differs is compared by the injected real path, not the disk', () => {
    const target = join(root, 'personas', 'bravo', 'work')
    const link = join(root, 'link-work')
    mkdirSync(target, { recursive: true })
    symlinkSync(target, link)
    const candidate = edited((c) => (entry(c, 'bravo').working_directory = link))

    // The real symlink on disk is ignored: identity says the paths differ.
    const differs = buildChangePlan(applied(), valid(candidate), facts({ realPath: (p) => p }))
    expect(differs.valid && differs.destructive.map((p) => p.key)).toEqual(['bravo'])

    // And an alias the disk knows nothing of makes two unrelated paths the same.
    const unrelated = join(root, 'nowhere')
    const aliased = buildChangePlan(
      applied(),
      valid(edited((c) => (entry(c, 'bravo').working_directory = unrelated))),
      facts({ realPath: (p) => (p === unrelated ? target : p) }),
    )
    expect(aliased.valid && aliased.noEffectiveChange).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Facts that could not be gathered (FACT_UNKNOWN)
// ---------------------------------------------------------------------------

describe('facts that could not be gathered', () => {
  test('an added persona whose checks could not run says so, claiming neither answer', () => {
    const { plan, lines } = preview(
      edited((c) => c.personas.push(persona('delta', 'C0D0001'))),
      facts({ addedCannotComeUp: new Map([['delta', FACT_UNKNOWN]]) }),
    )

    expect(plan.added.map((p) => p.key)).toEqual(['delta'])
    expect(plan.added[0]!.cannotComeUp).toBeUndefined()
    expect(lines).toEqual([
      header({ added: 1 }),
      'persona "delta" (key=delta) is added; whether it can come up could not be checked.',
    ])
  })

  test('a credentials change whose bring-up state could not be queried says so, claiming neither answer', () => {
    const { plan, lines } = preview(applied(), { ...bravoRotated(), bringUpState: () => FACT_UNKNOWN })

    expect(plan.credentials.map((p) => [p.key, p.path])).toEqual([['bravo', credentialsOf('bravo')]])
    expect(plan.credentials[0]!.credentialsBroken).toBeUndefined()
    expect(lines).toEqual([
      header({ credentials: 1 }),
      `persona "bravo" (key=bravo): credentials file ${JSON.stringify(credentialsOf('bravo'))} changed; ` +
        'whether it is broken by its credentials now could not be checked.',
    ])
  })

  test('unknown facts leave every header count as it is', () => {
    const f: ChangePlanFacts = {
      ...bravoRotated(),
      bringUpState: () => FACT_UNKNOWN,
      addedCannotComeUp: new Map([['delta', FACT_UNKNOWN]]),
    }
    const { plan, lines } = preview(
      edited((c) => {
        c.personas.push(persona('delta', 'C0D0001'))
        entry(c, 'bravo').channels![1]!.delivery = 'all'
      }),
      f,
    )

    expect(changePlanCounts(plan)).toEqual(counts({ added: 1, inPlace: 1, credentials: 1 }))
    expect(lines).toEqual([
      header({ added: 1, inPlace: 1, credentials: 1 }),
      'persona "delta" (key=delta) is added; whether it can come up could not be checked.',
      'persona "bravo" (key=bravo): delivery changed: applied in place immediately, instance kept; ' +
        `credentials file ${JSON.stringify(credentialsOf('bravo'))} changed; ` +
        'whether it is broken by its credentials now could not be checked.',
    ])
  })
})

// ---------------------------------------------------------------------------
// Invalid candidates
// ---------------------------------------------------------------------------

describe('invalid candidates', () => {
  /** The loader's error for `text`. */
  function loaderError(text: string): string {
    try {
      parse(undefined, text)
    } catch (err) {
      return (err as Error).message
    }
    throw new Error('expected the loader to reject the fixture')
  }

  const tokenKeyed = (): string => {
    const input = baseInput() as EditableInput
    input[fakeToken(BOT_TOKEN_PREFIX)] = 'pasted'
    return JSON.stringify(input)
  }

  test.each<[string, () => ChangePlanCandidate, () => string]>([
    [
      'a malformed config (a pasted token in it)',
      () => ({ kind: 'invalid', error: loaderError(`{"personas": [${JSON.stringify(fakeToken(BOT_TOKEN_PREFIX))}`) }),
      () => loaderError(`{"personas": [${JSON.stringify(fakeToken(BOT_TOKEN_PREFIX))}`),
    ],
    [
      'an unknown key named with a token',
      () => ({ kind: 'invalid', error: loaderError(tokenKeyed()) }),
      () => loaderError(tokenKeyed()),
    ],
    [
      'a missing config file',
      () => ({ kind: 'unreadable', path: configPath, missing: true, code: 'ENOENT' }),
      () => `the configuration file ${JSON.stringify(configPath)} does not exist.`,
    ],
    [
      'an unreadable config file',
      () => ({ kind: 'unreadable', path: configPath, missing: false, code: 'EACCES' }),
      () => `the configuration file ${JSON.stringify(configPath)} cannot be read (EACCES).`,
    ],
    [
      'an unreadable config file with no errno code',
      () => ({ kind: 'unreadable', path: configPath, missing: false, code: undefined }),
      () => `the configuration file ${JSON.stringify(configPath)} cannot be read.`,
    ],
  ])('%s reads INVALID with the error and nothing will be applied, with no counts or persona lines', (_label, candidate, error) => {
    const plan = buildChangePlan(applied(), candidate(), facts()) as InvalidChangePlan
    const lines = render(plan)

    expect(plan.valid).toBe(false)
    expect(plan.error).toBe(error())
    expect(lines).toEqual([`INVALID: ${error()} Nothing will be applied.`])
    expect(lines[0]).not.toContain('personas:')
    expect(renderPreview(plan)).toBe(lines[0]!)
    expect(renderInvalidLogLine(plan, PENDING_FILE)).toBe(
      `[slack] reload-invalid: the pending configuration is invalid and nothing will be applied: ${error()} ` +
        `(preview in ${JSON.stringify(PENDING_FILE)})`,
    )
    expect(renderInvalidLogLine(plan)).toBe(
      `[slack] reload-invalid: the pending configuration is invalid and nothing will be applied: ${error()}`,
    )
  })

  test('the loader errors carry the parse position and do not echo a token-named key', () => {
    expect(loaderError(`{"personas": [${JSON.stringify(fakeToken(BOT_TOKEN_PREFIX))}`)).toMatch(/line 1, column \d+/)
    expect(loaderError(tokenKeyed())).toContain('whose name is not shown')
  })

  test('a multi-line error renders as one line in the preview and in the reload-invalid line', () => {
    const plan = buildChangePlan(applied(), { kind: 'invalid', error: 'first\nsecond' }, facts()) as InvalidChangePlan

    expect(render(plan)).toEqual(['INVALID: first\\nsecond Nothing will be applied.'])
    expect(renderInvalidLogLine(plan, PENDING_FILE)).not.toContain('\n')
  })
})

// ---------------------------------------------------------------------------
// Combined edit, ordering and the header
// ---------------------------------------------------------------------------

describe('a combined edit', () => {
  /**
   * Applied: alpha, bravo, charlie, foxtrot, golf. Candidate: zulu (added),
   * golf (credentials), charlie (destructive), bravo (in place), yankee
   * (added), alpha unchanged, port changed; foxtrot removed. Candidate order
   * differs from alphabetical order in every class.
   */
  function combined(): { plan: ValidChangePlan; lines: string[] } {
    const appliedInput = baseInput()
    appliedInput.personas.push(persona('foxtrot', 'C0F0001'), persona('golf', 'C0G0001'))
    const [alpha, bravo, charlie, , golf] = structuredClone(appliedInput.personas)
    bravo!.permission_prompts = 'C0B0002'
    charlie!.working_directory = join(root, 'charlie-new-work')
    const candidateInput = {
      ...appliedInput,
      port: 3200,
      personas: [persona('zulu', 'C0Z0001'), golf!, charlie!, bravo!, persona('yankee', 'C0Y0001'), alpha!],
    }
    const plan = buildChangePlan(
      parse(appliedInput),
      valid(parse(candidateInput)),
      credentialsFacts({ held: { golf: DIGEST_OLD }, current: { [credentialsOf('golf')]: DIGEST_NEW } }),
    )
    if (!plan.valid) throw new Error('expected a valid plan')
    return { plan, lines: render(plan) }
  }

  test('every header count matches the lines below it', () => {
    const { plan, lines } = combined()

    expect(changePlanCounts(plan)).toEqual({ added: 2, removed: 1, destructive: 1, inPlace: 1, credentials: 1, settings: 1 })
    expect(renderChangePlanCounts(changePlanCounts(plan))).toBe(
      'personas: 2 added, 1 removed, 1 destructively modified, 1 modified in place, 1 with changed credentials; ' +
        'server-wide settings: 1 changed',
    )
    expect(lines[0]).toBe(header(changePlanCounts(plan)))
    expect(lines.filter((l) => l.startsWith('persona ') && l.includes(' is added'))).toHaveLength(2)
    expect(lines.filter((l) => l.includes(' is removed:'))).toHaveLength(1)
    expect(destructiveLines(lines)).toHaveLength(2)
    expect(lines.filter((l) => l.includes('applied in place immediately'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('a new connection opens'))).toHaveLength(1)
    expect(lines.filter((l) => l.startsWith('server-wide setting '))).toHaveLength(1)
  })

  test('lines come in the fixed order: removals, destructive modifies, additions, other personas by candidate order, settings', () => {
    const { plan, lines } = combined()

    expect(plan.unchanged).toEqual([ref('alpha', 5)])
    expect(lines.map((l) => /\(key=(\w+)\)/.exec(l)?.[1] ?? l.split(':')[0])).toEqual([
      'A configuration change is pending; nothing has been applied. personas',
      'foxtrot',
      'charlie',
      'zulu',
      'yankee',
      'golf',
      'bravo',
      'server-wide setting port changed',
    ])
    expect(lines.filter((l) => l.includes('(key=alpha)'))).toEqual([])
  })

  test('the log form classes every line reload-preview and suffixes only the header with the pending file', () => {
    const { plan, lines } = combined()

    expect(renderPreviewLogLines(plan, PENDING_FILE)).toEqual(
      lines.map(
        (l, i) => `[slack] reload-preview: ${l}${i === 0 ? ` (preview in ${JSON.stringify(PENDING_FILE)})` : ''}`,
      ),
    )
    expect(renderPreviewLogLines(plan)).toEqual(lines.map((l) => `[slack] reload-preview: ${l}`))
  })

  test('the no-effect preview has one reload-preview log line', () => {
    const { plan } = preview(applied())

    expect(renderPreviewLogLines(plan, PENDING_FILE)).toEqual([
      `[slack] reload-preview: ${NO_EFFECT_LINE} (preview in ${JSON.stringify(PENDING_FILE)})`,
    ])
  })

  test('the same inputs give the same plan and byte-identical text; the text is the lines joined', () => {
    const first = combined()
    const second = combined()

    expect(second.plan).toEqual(first.plan)
    expect(renderPreview(second.plan)).toBe(renderPreview(first.plan))
    expect(renderPreview(first.plan)).toBe(first.lines.join('\n'))
  })

  test('building and rendering is pure: no log, no file written, inputs untouched, the prompt file fact taken as given', () => {
    // bravo's new own prompt file is on disk and readable; the plan says what the fact says.
    const promptFile = join(root, 'bravo-prompt.md')
    writeFileSync(promptFile, 'operator prompt')
    const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((m) => spyOn(console, m))
    const before = readdirSync(root, { recursive: true })
    const appliedConfig = applied()
    appliedConfig.personas[1] = refusedPersona(requireSupportedPersona(appliedConfig.personas[1]))
    const snapshot = structuredClone(appliedConfig)
    const candidate = edited((c) => {
      c.personas.splice(0, 1)
      entry(c, 'bravo').append_system_prompt_file = promptFile
      delete (entry(c, 'charlie') as Partial<PersonaInput>).agent_delivery
    })
    const candidateSnapshot = structuredClone(candidate)
    try {
      const plan = buildChangePlan(appliedConfig, valid(candidate), facts({ operatorPromptFileProblem: () => configReadFailurePredicate('ENOENT') }))
      if (!plan.valid) throw new Error('expected a valid plan')
      expect(plan.nextLaunch.map((p) => [p.key, p.ownPromptFileProblem])).toEqual([['bravo', configReadFailurePredicate('ENOENT')]])
      render(plan)
      renderInvalidLogLine(buildChangePlan(appliedConfig, { kind: 'invalid', error: 'e' }, facts()) as InvalidChangePlan)
      for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(readdirSync(root, { recursive: true })).toEqual(before)
    expect(appliedConfig).toEqual(snapshot)
    expect(candidate).toEqual(candidateSnapshot)
  })
})

// ---------------------------------------------------------------------------
// No preview line says "destroyed"
// ---------------------------------------------------------------------------

describe('no preview line says "destroyed"', () => {
  /**
   * Applied: alpha, bravo, charlie, foxtrot, golf. Candidate: foxtrot removed;
   * bravo and charlie destructively modified, bravo with a claude_config_dir
   * that cannot be resolved; alpha modified in place and at its next launch,
   * hotel inherits a changed default that could not be checked; golf's
   * credentials rotated; delta added, echo added but unable to come up; port
   * changed.
   */
  function everyKind(): ValidChangePlan {
    const problem = 'claude_config_dir cannot be resolved to a real path (ENOENT)'
    const appliedInput = baseInput()
    appliedInput.personas.push(persona('foxtrot', 'C0F0001'), persona('golf', 'C0G0001'), persona('hotel', 'C0H0001'))
    const [alpha, bravo, charlie, , golf, hotel] = structuredClone(appliedInput.personas)
    alpha!.channels![0]!.delivery = 'mentions'
    alpha!.claude_config_dir = join(root, 'alpha-claude-2')
    bravo!.working_directory = join(root, 'bravo-new-work')
    bravo!.claude_config_dir = join(root, 'bravo-claude-2')
    charlie!.working_directory = join(root, 'charlie-new-work')
    const candidateInput = {
      ...appliedInput,
      port: 3200,
      claude_config_dir: join(root, 'claude-default-2'),
      personas: [alpha!, bravo!, charlie!, golf!, hotel!, persona('delta', 'C0D0001'), persona('echo', 'C0E0001')],
    }
    const plan = buildChangePlan(parse(appliedInput), valid(parse(candidateInput)), {
      ...credentialsFacts({ held: { golf: DIGEST_OLD }, current: { [credentialsOf('golf')]: DIGEST_NEW } }),
      configDirProblem: (p) => ({ bravo: problem, hotel: FACT_UNKNOWN })[p.key],
      addedCannotComeUp: new Map([['echo', [{ step: 'working-directory', cause: 'working directory does not exist' }]]]),
    })
    if (!plan.valid) throw new Error('expected a valid plan')
    return plan
  }

  test('over a plan with every line kind, an invalid candidate and no effective change, no rendered form says "destroyed"', () => {
    const plan = everyKind()
    const lines = render(plan)

    // Every line kind is there, so the check below covers each of them.
    expect(lines[0]).toBe(header(changePlanCounts(plan)))
    expect(plan.removed.map((p) => p.key)).toEqual(['foxtrot'])
    expect(plan.destructive.map((p) => [p.key, p.configDirUnresolvable !== undefined])).toEqual([
      ['bravo', true],
      ['charlie', false],
    ])
    expect(destructiveLines(lines)).toEqual([
      removedLine(plan.removed[0]!),
      destructiveLine(plan.destructive[0]!),
      destructiveLine(plan.destructive[1]!),
    ])
    expect(destructiveLines(lines)[1]).toContain('cannot come up')
    expect(lines.filter((l) => l.includes(' is added: it will be brought up'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes(' is added but cannot come up'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('applied in place immediately') && l.includes('at its next launch'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('a new connection opens'))).toHaveLength(1)
    expect(lines.filter((l) => l.startsWith('server-wide setting claude_config_dir') && l.includes('could not be checked'))).toHaveLength(1)
    expect(lines.filter((l) => l.startsWith('server-wide setting port'))).toHaveLength(1)

    const invalid = buildChangePlan(applied(), { kind: 'invalid', error: 'e' }, facts()) as InvalidChangePlan
    const noEffect = preview(applied()).plan
    expect(render(invalid)).toEqual(['INVALID: e Nothing will be applied.'])
    expect(render(noEffect)).toEqual([NO_EFFECT_LINE])

    const forms = [
      ...lines,
      renderPreview(plan),
      ...renderPreviewLogLines(plan, PENDING_FILE),
      renderPreview(invalid),
      renderInvalidLogLine(invalid, PENDING_FILE),
      ...renderPreviewLogLines(noEffect, PENDING_FILE),
    ]
    expect(forms.filter((form) => /destroyed/i.test(form))).toEqual([])
  })
})

test('removal receives the open queue count as a pure fact and previews exact same-key retention', () => {
  const asked: string[] = []
  const { plan, lines } = preview(edited(c => c.personas.splice(1, 1)), facts({ queueOpenCount: key => { asked.push(key); return 3 } }))
  expect(asked).toEqual(['bravo'])
  expect(plan.removed).toEqual([{ ...ref('bravo', 1), queueOpenCount: 3 }])
  expect(lines[1]).toBe('DESTRUCTIVE: persona "bravo" (key=bravo) is removed: the persona will be retired: its session stopped and never resumed; 3 open queued items kept, delivered only if a persona with the same key is added again.')
})

describe('shared review projection wording and declared intent', () => {
  const base: ReviewedChannelView = { key: 'alpha', channel: 'C0A0001', kind: 'declared', saved: 'all', reviewed: 'all', previousOrder: 17,
    replacement: false, membership: { kind: 'eligible', lifetime: { incarnation: 'life', boundary: 1, leaveBoundary: 0 }, identity: 'identity', generation: 'generation' }, currentEffective: 'all', effective: 'all', activatesInStrict: false }
  test('pins saved order, independent current/reviewed projections and explicit same-value wording', () => {
    const text = reviewedChannelLine(base)
    expect(text).toBe('Channel persona=alpha channel=C0A0001: declared; saved=all; reviewed=all; saved order=17; membership=eligible; effective now=all; reviewed effective=all. Explicit same-value assignment.')
    assertNoLeak(text)
  })
  test.each([
    ['future', { saved: undefined, reviewed: 'mentions', membership: { kind: 'unresolved', reason: 'current-membership-missing' }, effective: 'unverified', currentEffective: 'unlisted' }, REVIEW_FUTURE_CLAUSE],
    ['omitted', { kind: 'omitted' }, REVIEW_OMISSION_CLAUSE],
    ['automatic', { kind: 'automatic' }, REVIEW_OMISSION_CLAUSE],
    ['reset', { kind: 'reset', replacement: true, reviewed: undefined, effective: 'unlisted' }, REVIEW_RESET_CLAUSE],
    ['retained', { replacement: true, inherited: 'all' }, REVIEW_RETENTION_CLAUSE],
  ] as Array<[string, Partial<ReviewedChannelView>, string]>)('%s adds its exact clause without confusing saved and reviewed value', (_label, fields, clause) => {
    const text = reviewedChannelLine({ ...base, ...fields })
    expect(text).toEndWith(clause); assertNoLeak(text)
    for (const other of [REVIEW_FUTURE_CLAUSE, REVIEW_OMISSION_CLAUSE, REVIEW_RESET_CLAUSE, REVIEW_RETENTION_CLAUSE].filter(x => x !== clause)) expect(text).not.toContain(other)
  })
  test('a deliberate overwrite and mode eligibility change are distinct from a same-value assignment', () => {
    const overwrite = reviewedChannelLine({ ...base, reviewed: 'off', effective: 'off' })
    expect(overwrite).toContain('Deliberately overwrites the current saved choice.')
    expect(overwrite).not.toContain('Explicit same-value assignment.')
    const eligible = reviewedChannelLine({ ...base, kind: 'copied', saved: 'mentions', reviewed: 'mentions', currentEffective: 'inactive (external-sharing)', effective: 'mentions', activatesInStrict: true })
    expect(eligible).toContain('effective now=inactive (external-sharing); reviewed effective=mentions.')
    expect(eligible).toEndWith('The saved mentions choice becomes eligible in strict; the saved value is unchanged.')
    expect(eligible).not.toContain('Explicit same-value assignment.')
    assertNoLeak([overwrite, eligible])
  })
})

describe('buildChangePlan calculates current and reviewed channel projections', () => {
  const eligible: MembershipReading = { kind: 'eligible', lifetime: { incarnation: 'life', boundary: 1, leaveBoundary: 0 }, identity: 'identity', generation: 'generation' }
  const absent: MembershipReading = { kind: 'ineligible', reason: 'absent' }
  const external: MembershipReading = { kind: 'ineligible', reason: 'external-sharing' }
  const unresolved: MembershipReading = { kind: 'unresolved', reason: 'current-membership-missing' }
  type Case = {
    label: string
    modes: [PersonaConfig['channel_mode'], PersonaConfig['channel_mode']]
    memberships: [MembershipReading | undefined, MembershipReading | undefined]
    otherDestination?: [boolean | string | null, boolean | string | null]
    effect?: Partial<ReviewedChannelEffect>
    expected: Pick<ReviewedChannelView, 'currentEffective' | 'effective' | 'membership' | 'activatesInStrict'>
  }
  // Expectations are contract examples, not values computed by a planner,
  // renderer or delivery helper. In particular both sides may differ.
  test.each<Case>([
    { label: 'eligible membership uses the saved and reviewed values separately', modes: ['strict', 'strict'], memberships: [eligible, eligible],
      expected: { currentEffective: 'all', effective: 'mentions', membership: eligible, activatesInStrict: false } },
    { label: 'absent membership holds a non-off choice inactive', modes: ['strict', 'strict'], memberships: [absent, absent],
      expected: { currentEffective: 'inactive (absent)', effective: 'inactive (absent)', membership: absent, activatesInStrict: false } },
    { label: 'missing membership stays unverified', modes: ['open', 'open'], memberships: [undefined, undefined],
      expected: { currentEffective: 'unverified', effective: 'unverified (current-membership-missing)', membership: unresolved, activatesInStrict: false } },
    { label: 'explicit off stays off even without membership', modes: ['open', 'open'], memberships: [unresolved, unresolved], effect: { saved: 'off', reviewed: 'off' },
      expected: { currentEffective: 'off', effective: 'off', membership: unresolved, activatesInStrict: false } },
    { label: 'no saved or reviewed choice stays unlisted', modes: ['strict', 'strict'], memberships: [eligible, eligible], effect: { saved: undefined, reviewed: undefined, kind: 'omitted' },
      expected: { currentEffective: 'unlisted', effective: 'unlisted', membership: eligible, activatesInStrict: false } },
    ...(['strict', 'open'] as const).flatMap(mode => (['off', 'mentions', 'all', 'thread_hybrid'] as const).flatMap(delivery =>
      ([['adding', 'dm', true], ['moving to DM', true, 'dm'], ['moving to another channel', true, false], ['removing', true, null]] as const).map(([label, before, after]): Case => ({
        label: `${mode}: ${label} another persona destination preserves current and reviewed ${delivery}`,
        modes: [mode, mode], memberships: [eligible, eligible], otherDestination: [before, after],
        effect: { saved: delivery, reviewed: delivery },
        expected: { currentEffective: delivery, effective: delivery, membership: eligible, activatesInStrict: false },
      })))),
    { label: 'the own destination never constrains an open choice', modes: ['open', 'open'], memberships: [eligible, eligible], effect: { reviewed: 'all' },
      expected: { currentEffective: 'all', effective: 'all', membership: eligible, activatesInStrict: false } },
    { label: 'strict mode ignores another persona destination', modes: ['strict', 'strict'], memberships: [eligible, eligible], otherDestination: [true, true], effect: { reviewed: 'thread_hybrid' },
      expected: { currentEffective: 'all', effective: 'thread_hybrid', membership: eligible, activatesInStrict: false } },
    { label: 'replacement cannot reuse eligible old membership for an explicit retention', modes: ['strict', 'strict'], memberships: [eligible, eligible], effect: { replacement: true, inherited: 'all', reviewed: 'all' },
      expected: { currentEffective: 'all', effective: 'unverified (current-membership-missing)', membership: unresolved, activatesInStrict: false } },
    { label: 'copied replacement reset has no reviewed choice', modes: ['open', 'open'], memberships: [eligible, eligible], effect: { replacement: true, kind: 'reset', inherited: 'all', reviewed: undefined },
      expected: { currentEffective: 'all', effective: 'unlisted', membership: unresolved, activatesInStrict: false } },
    { label: 'open to strict activates a saved external-sharing mentions choice', modes: ['open', 'strict'], memberships: [external, eligible], effect: { kind: 'copied', saved: 'mentions', reviewed: 'mentions' },
      expected: { currentEffective: 'inactive (external-sharing)', effective: 'mentions', membership: eligible, activatesInStrict: true } },
    { label: 'open to strict still refuses an absent membership', modes: ['open', 'strict'], memberships: [external, absent], effect: { kind: 'copied', saved: 'mentions', reviewed: 'mentions' },
      expected: { currentEffective: 'inactive (external-sharing)', effective: 'inactive (absent)', membership: absent, activatesInStrict: false } },
    { label: 'open to strict off is not an eligibility activation', modes: ['open', 'strict'], memberships: [external, eligible], effect: { kind: 'copied', saved: 'off', reviewed: 'off' },
      expected: { currentEffective: 'off', effective: 'off', membership: eligible, activatesInStrict: false } },
  ])('$label', ({ modes, memberships, otherDestination = [false, false], effect: fields, expected }) => {
    const configs = modes.map((mode, i) => {
      const input = baseInput(); input.channel_mode = mode
      if (otherDestination[i] === null) input.personas = input.personas.filter(p => p.name !== 'bravo')
      else if (otherDestination[i]) {
        const bravo = entry(input, 'bravo')
        if (otherDestination[i] === 'dm') {
          bravo.permission_prompts = 'dm'
          bravo.dm = { enabled: true, contact: 'U0OPERATOR' }
        } else {
          bravo.channels = [...bravo.channels!, { id: 'C0A0001', delivery: 'mentions' }]
          bravo.permission_prompts = 'C0A0001'
        }
      }
      return parse(input)
    })
    const effect: ReviewedChannelEffect = { key: 'alpha', channel: 'C0A0001', kind: 'declared', saved: 'all', reviewed: 'mentions', previousOrder: 17, replacement: false, ...fields }
    // Same-mode cases supply the same current fact; different-mode cases must
    // ask for the appropriate mode. Destinations never reduce either projection.
    const plan = buildChangePlan(configs[0]!, valid(configs[1]!), facts({
      sharedReview: { generation: 4, channels: [effect] },
      ...(memberships[0] === undefined ? {} : { membership: (key, channel, mode) => {
        expect([key, channel]).toEqual(['alpha', 'C0A0001'])
        return memberships[mode === modes[0] ? 0 : 1]!
      } }),
    }))
    expect(plan.valid).toBe(true)
    if (!plan.valid) throw new Error('expected valid review')
    expect(plan.sharedReview).toEqual({ generation: 4, channels: [{ ...effect, ...expected }] })
    render(plan)
  })
})


describe('busy_send_timing preview', () => {
  test.each(['after_turn', 'next_step'] as const)('%s takes effect only at next Launch and keeps the Conversation', timing => {
    const before = applied(), after = parse(baseInput())
    before.personas[1]!.busy_send_timing = timing === 'after_turn' ? 'next_step' : 'after_turn'
    after.personas[1]!.busy_send_timing = timing
    const plan = buildChangePlan(before, valid(after), facts())
    expect(plan.valid).toBe(true)
    expect(render(plan)).toContain('persona "bravo" (key=bravo): busy_send_timing changed: takes effect at its next Launch (fresh start or resume); the running session keeps its current Busy Send timing until then; its Conversation is kept.')
  })
  test('explicit next_step is equivalent to the absent default', () => {
    const before = applied(), after = parse(baseInput())
    after.personas[1]!.busy_send_timing = 'next_step'
    expect(buildChangePlan(before, valid(after), facts())).toMatchObject({ noEffectiveChange: true })
  })
})
