/**
 * Upgrading from, and downgrading to, the published 0.19.5 release.
 *
 * Every 0.19.5 byte comes from the frozen fixture in
 * `tests/fixtures/release-0.19.5/` (its README.md records where each byte
 * came from); the 0.19.4 authority comes from
 * `tests/fixtures/agent-delivery-upgrade/`. Nothing here reads a git tag,
 * git history, npm or the network.
 *
 * - Upgrade: this release accepts, unchanged, the authority 0.19.5 adopted
 *   and the config.json 0.19.4 adopted (the 0.19.4 record is
 *   `agent-delivery-upgrade.test.ts`'s). Adding `agent` serves each Bot with
 *   the delivery and settings it had.
 * - Downgrade: the runbook's steps for going back to 0.19.5 (remove every
 *   Codex Bot; remove `agent` from the rest; remove the five per-Bot keys
 *   0.19.5 lacks and both unsupported top-level keys)
 *   turn a configuration that uses every key this release accepts, a Bot it
 *   holds for its missing agent included, into one 0.19.5's own loader
 *   serves, `agent_delivery` and `busy_send_timing` included. Skipping any
 *   one step on that configuration leaves a file this release confirms but
 *   0.19.5 rejects, and a Codex Bot kept with no Codex-only value is held by
 *   0.19.5, never served. A held Bot can keep a value this release never
 *   checks but 0.19.5 rejects, so the runbook first fixes or removes each one.
 *
 * SPDX-License-Identifier: MIT
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as release0195 from './fixtures/release-0.19.5/loader/config.ts'
import * as current from '../src/config.ts'
import { parseSharedChannelState, sharedAppliedConfig } from '../src/shared-channels.ts'
import { materializeDeliveryUpgrade, withDeliveryUpgradeAgent } from './test-helpers/agent-delivery-upgrade.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'

type Json = Record<string, unknown>

const FIXTURE = join(import.meta.dir, 'fixtures', 'release-0.19.5')
const AUTHORITY = join(FIXTURE, 'authority')
const CONFIG = join(AUTHORITY, 'config.json')
const RECORD = join(AUTHORITY, 'config.json.last-applied')
/** The fixture's generation home: a fixed path that never exists, so no machine path enters a record. */
const HOME = '/nonexistent/cscb-0.19.5-home'
/** Where the synthetic configurations below claim to live; nothing is read or written there. */
const SYNTHETIC_DIR = join(HOME, 'state')
const SYNTHETIC = join(SYNTHETIC_DIR, 'config.json')

/** Every file of the fixture, and the pins of the ones tests read. */
const FIXTURE_FILES = [
  'README.md',
  'authority/config.json',
  'authority/config.json.last-applied',
  'generate.ts',
  'loader/config.ts',
  'loader/json-position.ts',
  'loader/persona-identity.ts',
  'manifest.json',
]
const PINNED_SHA256: Record<string, string> = {
  'loader/config.ts': 'a8c7644bf314c89241881fca6f484e94dbdbc5c5d74536fe73a71022f62af782',
  'loader/json-position.ts': '2056f1e66bf40a496d1a87f68a3ec33b8c92e7af7e98f4666ddf1f5a3f180182',
  'loader/persona-identity.ts': 'ad1cf29043cbf221ff9d2e246614f6140179cb66f0a61c231c4b45ae599865c8',
  'authority/config.json': '07505468503d9f3ecd985953c6b336c00f474673461a085bf0aca10e31082fd6',
  'authority/config.json.last-applied': '3f202a1358bafe8fcbea20a1444bd0962ec208912454e5929eac9dd33c9e5c6a',
  'manifest.json': '42b434e646c301931930cc77842a356d0417054420cfbf4940654a7bf5ed8c37',
}

interface Manifest {
  version: number
  release: string
  releaseTag: string
  releaseCommit: string
  npm: { name: string; version: string; integrity: string; shasum: string; tarballSha256: string; fileCount: number }
  generator: { file: string; sha256: string }
  generationHome: string
  bots: { key: string; channel: string; agent_delivery: string; busy_send_timing?: string; incarnation: string }[]
  files: Record<string, { sha256: string; bytes: number; from?: string; gitBlob?: string; producer?: string }>
  sourceFiles: Record<string, string>
}

const encode = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const gitBlob = (bytes: Uint8Array): string =>
  createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), Buffer.from(bytes)])).digest('hex')
const fixtureBytes = (file: string): Buffer => readFileSync(join(FIXTURE, file))
const manifest = JSON.parse(fixtureBytes('manifest.json').toString('utf8')) as Manifest

function filesUnder(root: string, prefix = ''): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = `${prefix}${entry.name}`
    if (entry.isSymbolicLink()) return [`${path} (symlink)`]
    return entry.isDirectory() ? filesUnder(join(root, entry.name), `${path}/`) : [path]
  }).sort()
}

/** The listed fields a persona sets, leaving out absent ones. */
function pick(persona: object, keys: readonly string[]): Json {
  const fields = persona as Json
  return Object.fromEntries(keys.filter(key => fields[key] !== undefined).map(key => [key, fields[key]]))
}
const statusOf = (persona: { key: string; agentStatus: string; refusal?: { reason: string } }) =>
  ({ key: persona.key, agentStatus: persona.agentStatus, reason: persona.refusal?.reason })
const SERVICE_FIELDS = ['key', 'agentStatus', 'agent_delivery', 'busy_send_timing', 'model', 'effort', 'reaction_notices']
/** Every resolved per-Bot field both releases carry, except `index`. */
const SHARED_PERSONA_FIELDS = [
  'name', 'key', 'credentials_file', 'working_directory', 'channels', 'dm', 'permission_prompts', 'claude_config_dir',
  'stop_hook_bootstrap', 'model', 'effort', 'reaction_notices', 'agentStatus', 'agent_delivery', 'busy_send_timing',
]
/** The shared fields this release resolves for a Bot it holds for its agent: all but its status and its Claude-only settings. */
const HELD_PERSONA_FIELDS = SHARED_PERSONA_FIELDS
  .filter(key => !['agentStatus', 'agent_delivery', 'busy_send_timing', 'claude_config_dir'].includes(key))

const withClaudeAgent = (config: Json): Json =>
  ({ ...config, personas: (config.personas as Json[]).map(persona => ({ ...persona, agent: 'claude' })) })
const loadHere = (bytes: Uint8Array, source = SYNTHETIC, dir = SYNTHETIC_DIR, home = HOME) =>
  current.parsePersonaConfigBytes(bytes, source, dir, { home, env: {} })
const load0195 = (bytes: Uint8Array, source = SYNTHETIC, dir = SYNTHETIC_DIR) =>
  release0195.parsePersonaConfigBytes(bytes, source, dir, { home: HOME, env: {} })

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'release-0195-')); roots.push(root)
  return { root, stateDir: join(root, 'state'), home: join(root, 'home') }
}

describe('the frozen 0.19.5 fixture', () => {
  test('holds exactly its committed files, with no symlink', () => {
    expect(filesUnder(FIXTURE)).toEqual(FIXTURE_FILES)
  })

  test.each(Object.entries(PINNED_SHA256))('%s has its pinned SHA-256', (file, pin) => {
    expect(sha256(fixtureBytes(file))).toBe(pin)
  })

  test('its manifest names release 0.19.5 and matches every file it lists, the generator included', () => {
    expect(pick(manifest, ['version', 'release', 'releaseTag', 'releaseCommit', 'generationHome'])).toEqual({
      version: 1, release: '0.19.5', releaseTag: 'v0.19.5', releaseCommit: 'dd0db0001d3d5f242af086d054ce10b5371621d0', generationHome: HOME,
    })
    expect(manifest.npm).toEqual({
      name: 'claude-slack-channel-bots', version: '0.19.5',
      integrity: 'sha512-5R/m+AcnYkScFsK3imNBbgQ1I469l1dc0Ht23MGIMooprG7/seW6LNFwg60b4Ai+e5Otb0sZK4XGlrCd0ckAlw==',
      shasum: 'dd254f87813260656823a57e4f75718facb46557',
      tarballSha256: 'afdc9d85105ce21466f16c46b9ab3538266e145a71365b9b1a043c2d34ab387e', fileCount: 184,
    })
    expect(Object.keys(manifest.files).sort()).toEqual(Object.keys(PINNED_SHA256).filter(file => file !== 'manifest.json').sort())
    for (const [file, entry] of Object.entries(manifest.files)) {
      const bytes = fixtureBytes(file)
      expect({ file, sha256: sha256(bytes), bytes: bytes.length }).toEqual({ file, sha256: entry.sha256, bytes: entry.bytes })
      if (!file.startsWith('loader/')) continue
      // A loader file is release-commit source: its git blob ID is the one
      // `git ls-tree v0.19.5 <from>` prints, and its hash is in sourceFiles.
      expect({ file, from: entry.from, gitBlob: entry.gitBlob })
        .toEqual({ file, from: `src/${file.slice('loader/'.length)}`, gitBlob: gitBlob(bytes) })
      expect(manifest.sourceFiles[entry.from!]).toBe(entry.sha256)
    }
    expect(manifest.generator).toEqual({ file: 'generate.ts', sha256: sha256(fixtureBytes('generate.ts')) })
    assertNoLeak({ fixture: writtenFile(FIXTURE) })
  })
})

/** What each Bot of the 0.19.5 authority is served with once `agent` is added. */
const SERVED_0195 = [
  { key: 'alpha', agentStatus: 'supported', agent_delivery: 'typed', reaction_notices: true },
  { key: 'bravo', agentStatus: 'supported', agent_delivery: 'busy_send', busy_send_timing: 'after_turn', model: 'opus', effort: 'high', reaction_notices: true },
  { key: 'charlie', agentStatus: 'supported', agent_delivery: 'busy_send', busy_send_timing: 'next_step', reaction_notices: false },
]

describe('upgrading from 0.19.5', () => {
  test('this release reads the record 0.19.5 wrote, unchanged, and holds every Bot for its missing agent', () => {
    const state = parseSharedChannelState(readFileSync(RECORD), RECORD, { home: HOME })
    expect(state).toBeDefined()
    const personas = sharedAppliedConfig(state!, RECORD, { home: HOME }).personas
    expect(personas.map(statusOf)).toEqual(manifest.bots.map(bot => ({ key: bot.key, agentStatus: 'refused', reason: 'missing' })))
    expect(Object.fromEntries(Object.entries(state!.personas).map(([key, persona]) => [key, persona.incarnation])))
      .toEqual(Object.fromEntries(manifest.bots.map(bot => [bot.key, bot.incarnation])))
    expect(Buffer.from(state!.sourceBytesBase64, 'base64').equals(readFileSync(CONFIG))).toBe(true)
  })

  test('with agent "claude" added, the record serves every Bot with the delivery, timing and settings 0.19.5 confirmed', () => {
    const state = parseSharedChannelState(readFileSync(RECORD), RECORD, { home: HOME })
    const upgraded = withDeliveryUpgradeAgent(state!)
    const checked = parseSharedChannelState(Buffer.from(JSON.stringify(upgraded)), RECORD, { home: HOME })
    expect(checked).toBeDefined()
    const personas = sharedAppliedConfig(checked!, RECORD, { home: HOME }).personas
    expect(personas.map(persona => pick(persona, SERVICE_FIELDS))).toEqual(SERVED_0195)
    expect(personas.map((persona): (string | undefined)[] => [persona.agent_delivery, persona.busy_send_timing]))
      .toEqual(manifest.bots.map(bot => [bot.agent_delivery, bot.busy_send_timing]))
    for (const bot of manifest.bots) expect(checked!.personas[bot.key].incarnation).toBe(bot.incarnation)
  })

  test('this release loads the config.json 0.19.5 confirmed, unchanged and with agent "claude" added', () => {
    const unchanged = loadHere(readFileSync(CONFIG), CONFIG, AUTHORITY)
    expect(unchanged.personas.map(statusOf)).toEqual(manifest.bots.map(bot => ({ key: bot.key, agentStatus: 'refused', reason: 'missing' })))
    expect(pick(unchanged, ['channel_mode', 'resume_enabled', 'stop_hook_bootstrap']))
      .toEqual({ channel_mode: 'strict', resume_enabled: true, stop_hook_bootstrap: false })
    const withAgent = encode(withClaudeAgent(JSON.parse(readFileSync(CONFIG, 'utf8'))))
    const upgraded = loadHere(withAgent, CONFIG, AUTHORITY)
    expect(upgraded.personas.map(persona => pick(persona, SERVICE_FIELDS))).toEqual(SERVED_0195)
    expect(upgraded.personas.map(persona => persona.agent)).toEqual(['claude', 'claude', 'claude'])
  })
})

describe('upgrading from 0.19.4', () => {
  // The record 0.19.4 adopted: agent-delivery-upgrade.test.ts, "frozen bridge evidence stays byte-identical".
  test('this release loads the config.json 0.19.4 adopted, unchanged and with agent "claude" added', () => {
    const h = scratch()
    materializeDeliveryUpgrade(h)
    const path = join(h.stateDir, 'config.json')
    const unchanged = loadHere(readFileSync(path), path, h.stateDir, h.home)
    expect(unchanged.personas.map(statusOf)).toEqual(['alpha', 'bravo', 'charlie'].map(key => ({ key, agentStatus: 'refused', reason: 'missing' })))
    const upgraded = loadHere(encode(withClaudeAgent(JSON.parse(readFileSync(path, 'utf8')))), path, h.stateDir, h.home)
    expect(upgraded.personas.map(persona => ({ ...statusOf(persona), agent_delivery: persona.agent_delivery }))).toEqual([
      { key: 'alpha', agentStatus: 'supported', reason: undefined, agent_delivery: 'typed' },
      { key: 'bravo', agentStatus: 'supported', reason: undefined, agent_delivery: 'busy_send' },
      { key: 'charlie', agentStatus: 'refused', reason: 'agent_delivery_missing', agent_delivery: undefined },
    ])
  })
})

/**
 * Along with the two unsupported top-level keys, step 3 removes
 * these keys from every Bot left after step 1. The first four are settings whose
 * top-level settings of the same names stay. `codex_home` is left only on a
 * Bot this release holds for a missing, miscased or unknown agent, since it
 * refuses the key on a Claude Bot.
 */
const STEP_3_TOP_LEVEL_KEYS: readonly string[] = ['box_admin_channel', 'messages_waiting_grace_period']
const STEP_3_BOT_KEYS: readonly string[] = ['queued_ack_reaction', 'ack_reaction', 'append_system_prompt_file', 'system_prompt_mode', 'codex_home']

interface DowngradeSteps {
  removeCodexBots: boolean
  removeAgent: boolean
  removeBotKeys: readonly string[]
  removeTopLevelKeys: readonly string[]
}
const DOCUMENTED_STEPS: DowngradeSteps = {
  removeCodexBots: true, removeAgent: true, removeBotKeys: STEP_3_BOT_KEYS, removeTopLevelKeys: STEP_3_TOP_LEVEL_KEYS,
}

/** The runbook's edit for going back to 0.19.5, or that edit with a step skipped. */
function downgradeTo0195(config: Json, steps: DowngradeSteps = DOCUMENTED_STEPS): Json {
  const { personas, ...topLevel } = structuredClone(config)
  const kept = (personas as Json[]).filter(persona => !(steps.removeCodexBots && persona.agent === 'codex'))
  for (const persona of kept) {
    if (steps.removeAgent) delete persona.agent
    for (const key of steps.removeBotKeys) delete persona[key]
  }
  for (const key of steps.removeTopLevelKeys) delete topLevel[key]
  return { ...topLevel, personas: kept }
}

/** Every top-level key this release accepts, each set away from its default. */
const MAXIMAL_TOP_LEVEL = {
  bind: '127.0.0.2',
  port: 18431,
  session_restart_delay: 45,
  messages_waiting_grace_period: 30,
  health_check_interval: 20,
  exit_timeout: 7,
  stop_timeout: 9,
  mcp_config_path: '~/mcp/slack-mcp.json',
  append_system_prompt_file: '~/prompts/shared.md',
  cozempic_prescription: 'gentle',
  system_prompt_mode: 'append',
  fresh_system_prompt: false,
  message_archive_db: '~/archive/messages.db',
  claude_config_dir: '~/.claude-shared',
  resume_enabled: false,
  agent_director_poll_interval_ms: 1500,
  agent_director_call_timeout_ms: 45000,
  stop_hook_bootstrap: true,
  cron_table_path: '~/cron/crontab',
  cron_log_path: '~/cron/cron.log',
  cron_log_max_bytes: 65536,
  channel_mode: 'open',
  box_admin_channel: 'C0MAXADMIN',
  queued_ack_reaction: 'hourglass',
  ack_reaction: 'eyes',
  reply_chunk_limit: 3000,
  reply_chunk_mode: 'length',
}
/**
 * A Typed Claude Bot with only required keys; a Codex Bot; two Busy Send
 * Claude Bots with their own settings; and a Bot held for its missing agent,
 * the only kind of Bot left after step 1 that can carry `codex_home`.
 */
const MAXIMAL_PERSONAS: Json[] = [
  {
    name: 'writer', agent: 'claude', credentials_file: '~/writer/credentials.json', working_directory: '~/writer/work',
    channels: [{ id: 'C0MAXWRITER', delivery: 'all' }], permission_prompts: 'C0MAXWRITER', agent_delivery: 'typed',
  },
  {
    name: 'coder', agent: 'codex', codex_home: '~/coder/.codex', credentials_file: '~/coder/credentials.json',
    working_directory: '~/coder/work', channels: [{ id: 'C0MAXCODER', delivery: 'all' }], permission_prompts: 'C0MAXCODER',
    model: 'gpt-5.5', effort: 'ultra', append_system_prompt_file: '~/coder/prompt.md', system_prompt_mode: 'none',
    queued_ack_reaction: 'gear', ack_reaction: false,
  },
  {
    name: 'reviewer', agent: 'claude', credentials_file: '~/reviewer/credentials.json', working_directory: '~/reviewer/work',
    channels: [{ id: 'C0MAXREVIEW', delivery: 'mentions' }, { id: 'C0MAXSHARED', delivery: 'thread_hybrid' }],
    dm: { enabled: true, contact: 'U0MAXOWNER' }, permission_prompts: 'dm', claude_config_dir: '~/reviewer/.claude',
    stop_hook_bootstrap: false, model: 'opus', effort: 'max', reaction_notices: false,
    append_system_prompt_file: '~/reviewer/prompt.md', system_prompt_mode: 'none', queued_ack_reaction: false, ack_reaction: 'robot_face',
    agent_delivery: 'busy_send', busy_send_timing: 'next_step',
  },
  {
    name: 'planner', agent: 'claude', credentials_file: '~/planner/credentials.json', working_directory: '~/planner/work',
    channels: [{ id: 'C0MAXPLAN', delivery: 'off' }, { id: 'C0MAXSHARED', delivery: 'all' }], permission_prompts: 'C0MAXPLAN',
    queued_ack_reaction: 'inbox_tray', ack_reaction: false, agent_delivery: 'busy_send', busy_send_timing: 'after_turn',
  },
  {
    name: 'drafter', credentials_file: '~/drafter/credentials.json', working_directory: '~/drafter/work',
    channels: [{ id: 'C0MAXDRAFT', delivery: 'all' }], permission_prompts: 'C0MAXDRAFT', codex_home: '~/drafter/.codex',
    agent_delivery: 'typed',
  },
]
const maximalConfig = (): Json => structuredClone({ ...MAXIMAL_TOP_LEVEL, personas: MAXIMAL_PERSONAS })
/** The first Bot left after the documented edit that sets `key`: the one 0.19.5 names when that key is kept. */
const firstRemainingBotSetting = (key: string): string =>
  (MAXIMAL_PERSONAS.find(persona => persona.agent !== 'codex' && persona[key] !== undefined)!.name as string)

describe('downgrading to 0.19.5', () => {
  test('this release adds only agent and the step-3 keys to the 0.19.5 key lists and keeps the shared value lists', () => {
    const known0195 = release0195.PERSONA_ENTRY_KEYS as readonly string[]
    const knownHere = current.PERSONA_ENTRY_KEYS as readonly string[]
    expect(knownHere.filter(key => !known0195.includes(key)).sort())
      .toEqual(['agent', ...STEP_3_BOT_KEYS].sort())
    expect(known0195.filter(key => !knownHere.includes(key))).toEqual([])
    expect([...STEP_3_BOT_KEYS].sort()).toEqual([...current.PERSONA_OWN_SETTING_KEYS, 'codex_home'].sort())
    expect([...current.PERSONA_TOP_LEVEL_KEYS].sort()).toEqual([...release0195.PERSONA_TOP_LEVEL_KEYS, ...STEP_3_TOP_LEVEL_KEYS].sort())
    expect({
      dm: current.PERSONA_DM_KEYS, channel: current.CHANNEL_ENTRY_KEYS, delivery: current.DELIVERY_MODES,
      agentDelivery: current.AGENT_DELIVERY_VALUES, timing: current.BUSY_SEND_TIMING_VALUES, mode: current.CHANNEL_MODES,
      chunk: current.REPLY_CHUNK_MODES, prescription: current.ALLOWED_PRESCRIPTIONS, prompt: current.ALLOWED_SYSTEM_PROMPT_MODES,
      claudeEffort: current.EFFORT_LEVELS, channelId: current.CHANNEL_ID_RE.source, contact: current.DM_CONTACT_RE.source,
    }).toEqual({
      dm: release0195.PERSONA_DM_KEYS, channel: release0195.CHANNEL_ENTRY_KEYS, delivery: release0195.DELIVERY_MODES,
      agentDelivery: release0195.AGENT_DELIVERY_VALUES, timing: release0195.BUSY_SEND_TIMING_VALUES, mode: release0195.CHANNEL_MODES,
      chunk: release0195.REPLY_CHUNK_MODES, prescription: release0195.ALLOWED_PRESCRIPTIONS, prompt: release0195.ALLOWED_SYSTEM_PROMPT_MODES,
      claudeEffort: release0195.EFFORT_LEVELS, channelId: release0195.CHANNEL_ID_RE.source, contact: release0195.DM_CONTACT_RE.source,
    })
  })

  test('the configuration under test sets every key this release accepts; this release serves every Bot but the one it holds for its missing agent', () => {
    const config = maximalConfig()
    expect(Object.keys(config).sort()).toEqual([...current.PERSONA_TOP_LEVEL_KEYS].sort())
    const entryKeys = new Set((config.personas as Json[]).flatMap(persona => Object.keys(persona)))
    expect([...entryKeys].sort()).toEqual([...current.PERSONA_ENTRY_KEYS].sort())
    const loaded = loadHere(encode(config))
    expect(loaded.personas.map(persona => ({ ...statusOf(persona), agent: persona.agent }))).toEqual([
      { key: 'writer', agentStatus: 'supported', reason: undefined, agent: 'claude' },
      { key: 'coder', agentStatus: 'supported', reason: undefined, agent: 'codex' },
      { key: 'reviewer', agentStatus: 'supported', reason: undefined, agent: 'claude' },
      { key: 'planner', agentStatus: 'supported', reason: undefined, agent: 'claude' },
      { key: 'drafter', agentStatus: 'refused', reason: 'missing', agent: undefined },
    ])
  })

  test('after the documented steps this release confirms the edit, and 0.19.5 serves every remaining Bot with the same settings', () => {
    const before = loadHere(encode(maximalConfig()))
    const downgraded = downgradeTo0195(maximalConfig())
    expect(before.box_admin_channel).toBe(MAXIMAL_TOP_LEVEL.box_admin_channel)
    expect(before.messages_waiting_grace_period).toBe(MAXIMAL_TOP_LEVEL.messages_waiting_grace_period)
    expect(Object.keys(downgraded).sort()).toEqual([...release0195.PERSONA_TOP_LEVEL_KEYS].sort())
    const edited = encode(downgraded)
    // Confirmed on the running release first: it holds each remaining Bot for its missing agent.
    expect(loadHere(edited).personas.map(statusOf))
      .toEqual(['writer', 'reviewer', 'planner', 'drafter'].map(key => ({ key, agentStatus: 'refused', reason: 'missing' })))
    const loaded = load0195(edited)
    expect(loaded.personas.map(persona => pick(persona, ['key', 'agentStatus', 'agent_delivery', 'busy_send_timing']))).toEqual([
      { key: 'writer', agentStatus: 'supported', agent_delivery: 'typed' },
      { key: 'reviewer', agentStatus: 'supported', agent_delivery: 'busy_send', busy_send_timing: 'next_step' },
      { key: 'planner', agentStatus: 'supported', agent_delivery: 'busy_send', busy_send_timing: 'after_turn' },
      // 0.19.5 has no Agent, so it serves the Bot this release held, with the delivery that Bot declares.
      { key: 'drafter', agentStatus: 'supported', agent_delivery: 'typed' },
    ])
    // A Bot this release served keeps every setting; the held Bot keeps every setting this release resolved for it.
    const remaining = before.personas.filter(persona => persona.agent !== 'codex')
    expect(remaining.map(persona => persona.agentStatus)).toEqual(['supported', 'supported', 'supported', 'refused'])
    const fieldsOf = (persona: object, held: boolean) => pick(persona, held ? HELD_PERSONA_FIELDS : SHARED_PERSONA_FIELDS)
    expect(loaded.personas.map((persona, i) => fieldsOf(persona, remaining[i]!.agentStatus === 'refused')))
      .toEqual(remaining.map(persona => fieldsOf(persona, persona.agentStatus === 'refused')))
    // As a 0.19.5 Claude Bot, the held Bot takes the top-level claude_config_dir, as the Typed Bot does on both releases.
    const sharedClaudeDir = { claude_config_dir: join(HOME, '.claude-shared') }
    expect(pick(before.personas[0]!, ['claude_config_dir'])).toEqual(sharedClaudeDir)
    expect(pick(loaded.personas.at(-1)!, ['claude_config_dir'])).toEqual(sharedClaudeDir)
    // Every supported top-level setting stays, and 0.19.5 resolves each one as this release does.
    for (const key of release0195.PERSONA_TOP_LEVEL_KEYS.filter(key => key !== 'personas')) {
      expect({ key, set: (before as unknown as Json)[key] !== undefined }).toEqual({ key, set: true })
      expect({ key, value: (loaded as unknown as Json)[key] }).toEqual({ key, value: (before as unknown as Json)[key] })
    }
  })

  /** 0.19.5's rejection of a Bot entry that still sets `key`. */
  const unknownField = (bot: string, key: string) => `"${bot}" (key=${bot}): unknown field(s) in the persona entry: "${key}".`
  const SKIPPED_STEPS: [string, DowngradeSteps, string][] = [
    // Step 3 also strips the kept Codex Bot, so 0.19.5 meets its Codex-only effort.
    ['step 1, keeping the Codex Bot', { ...DOCUMENTED_STEPS, removeCodexBots: false },
      `"coder" (key=coder): effort is invalid. Allowed values are: ${release0195.EFFORT_LEVELS.join(', ')}.`],
    ['step 2, keeping agent', { ...DOCUMENTED_STEPS, removeAgent: false }, unknownField('writer', 'agent')],
    ...STEP_3_BOT_KEYS.map((key): [string, DowngradeSteps, string] =>
      [`step 3 for ${key}`, { ...DOCUMENTED_STEPS, removeBotKeys: STEP_3_BOT_KEYS.filter(other => other !== key) }, unknownField(firstRemainingBotSetting(key), key)]),
    ...STEP_3_TOP_LEVEL_KEYS.map((key): [string, DowngradeSteps, string] =>
      [`step 3 for top-level ${key}`, { ...DOCUMENTED_STEPS, removeTopLevelKeys: STEP_3_TOP_LEVEL_KEYS.filter(other => other !== key) },
        `unknown top-level field(s) in config.json: "${key}".`]),
  ]
  test.each(SKIPPED_STEPS)('skipping %s leaves a file this release confirms but 0.19.5 rejects', (_step, steps, message) => {
    const edited = encode(downgradeTo0195(maximalConfig(), steps))
    expect(() => loadHere(edited)).not.toThrow()
    let rejection: unknown
    try { load0195(edited) } catch (err) { rejection = err }
    expect(String(rejection)).toContain(message)
    assertNoLeak({ rejection })
  })

  test('a Codex Bot kept past step 1 is never served by 0.19.5: with no Codex-only value, 0.19.5 holds it for its missing agent_delivery', () => {
    const config = maximalConfig()
    delete (config.personas as Json[])[1].effort
    const edited = encode(downgradeTo0195(config, { ...DOCUMENTED_STEPS, removeCodexBots: false }))
    expect(() => loadHere(edited)).not.toThrow()
    expect(load0195(edited).personas.map(statusOf).find(status => status.key === 'coder'))
      .toEqual({ key: 'coder', agentStatus: 'refused', reason: 'agent_delivery_missing' })
  })

  test('keeping agent_delivery and busy_send_timing is what keeps each Bot served under 0.19.5', () => {
    const withoutDelivery = downgradeTo0195(maximalConfig())
    for (const persona of withoutDelivery.personas as Json[]) delete persona.agent_delivery
    expect(() => load0195(encode(withoutDelivery))).toThrow(`"reviewer" (key=reviewer): ${release0195.BUSY_SEND_TIMING_REQUIRES_BUSY_SEND}`)
    for (const persona of withoutDelivery.personas as Json[]) delete persona.busy_send_timing
    expect(load0195(encode(withoutDelivery)).personas.map(statusOf))
      .toEqual(['writer', 'reviewer', 'planner', 'drafter'].map(key => ({ key, agentStatus: 'refused', reason: 'agent_delivery_missing' })))
  })

  test('a Claude Bot cannot carry codex_home, so only a Bot this release holds for its agent keeps it past step 1', () => {
    const config = maximalConfig()
    ;(config.personas as Json[])[0].codex_home = '~/writer/.codex'
    expect(() => loadHere(encode(config))).toThrow('"writer" (key=writer): codex_home applies only to agent "codex".')
  })

  /** Each way this release holds a Bot for its agent; a held Bot may carry `codex_home`. */
  const HELD_AGENTS: [kind: string, agent: Json, reason: string][] = [
    ['missing', {}, 'missing'],
    ['miscased', { agent: 'Claude' }, 'unsupported'],
    ['unknown', { agent: 'gemini' }, 'unsupported'],
  ]
  test.each(HELD_AGENTS)('a Bot held for its %s agent keeps codex_home past step 1, and 0.19.5 loads the file once step 3 removes it', (_kind, agent, reason) => {
    const config = maximalConfig()
    config.personas = (config.personas as Json[]).map(persona => (persona.name === 'drafter' ? { ...persona, ...agent } : persona))
    expect(statusOf(loadHere(encode(config)).personas.at(-1)!)).toEqual({ key: 'drafter', agentStatus: 'refused', reason })
    const keepingCodexHome: DowngradeSteps = { ...DOCUMENTED_STEPS, removeBotKeys: STEP_3_BOT_KEYS.filter(key => key !== 'codex_home') }
    expect(() => load0195(encode(downgradeTo0195(config, keepingCodexHome)))).toThrow(unknownField('drafter', 'codex_home'))
    expect(pick(load0195(encode(downgradeTo0195(config))).personas.at(-1)!, ['key', 'agentStatus', 'agent_delivery']))
      .toEqual({ key: 'drafter', agentStatus: 'supported', agent_delivery: 'typed' })
  })

  /**
   * The runbook's precondition (Task t2.1yd.7f.ob `## Decisions`): this release
   * skips a held Bot's model/effort and delivery/timing checks, so it confirms
   * values 0.19.5 rejects. Fixing the Bot (its agent set, so this release checks
   * its values) or removing it before the edits is what lets 0.19.5 load the file.
   */
  const HELD_VALUES: [kind: string, held: Json, corrected: Json, message: string][] = [
    ['an effort outside low to max', { effort: 'ultra' }, { effort: 'max' },
      `effort is invalid. Allowed values are: ${release0195.EFFORT_LEVELS.join(', ')}.`],
    ['an empty model', { model: '' }, { model: 'opus' }, 'model must be a non-empty string with no control characters when set.'],
    ['busy_send_timing without Busy Send', { busy_send_timing: 'after_turn' },
      { agent_delivery: 'busy_send', busy_send_timing: 'after_turn' }, release0195.BUSY_SEND_TIMING_REQUIRES_BUSY_SEND],
  ]
  test.each(HELD_VALUES)('a held Bot with %s stops 0.19.5 until it is fixed or removed before the edits', (_kind, heldValue, corrected, message) => {
    const drafter = (value: Json): Json => ({
      name: 'drafter', credentials_file: '~/drafter/credentials.json', working_directory: '~/drafter/work',
      channels: [{ id: 'C0MAXDRAFT', delivery: 'all' }], permission_prompts: 'C0MAXDRAFT', agent_delivery: 'typed', ...value,
    })
    const configWith = (...personas: Json[]): Json => structuredClone({ ...MAXIMAL_TOP_LEVEL, personas: [MAXIMAL_PERSONAS[0]!, ...personas] })
    const rejection = `"drafter" (key=drafter): ${message}`
    const served = (...keys: string[]) => keys.map(key => ({ key, agentStatus: 'supported', reason: undefined }))
    // Held: this release skips the value and confirms the file, but 0.19.5 rejects it after the documented edits.
    const held = configWith(drafter(heldValue))
    expect(statusOf(loadHere(encode(held)).personas.at(-1)!)).toEqual({ key: 'drafter', agentStatus: 'refused', reason: 'missing' })
    expect(() => load0195(encode(downgradeTo0195(held)))).toThrow(rejection)
    // Fixed: with its agent set, this release checks the value and confirms only a corrected one, which 0.19.5 serves.
    expect(() => loadHere(encode(configWith(drafter({ ...heldValue, agent: 'claude' }))))).toThrow(rejection)
    const fixed = configWith(drafter({ ...corrected, agent: 'claude' }))
    expect(loadHere(encode(fixed)).personas.map(statusOf)).toEqual(served('writer', 'drafter'))
    expect(load0195(encode(downgradeTo0195(fixed))).personas.map(statusOf)).toEqual(served('writer', 'drafter'))
    // Removed: 0.19.5 serves the Bots left after the documented edits.
    expect(load0195(encode(downgradeTo0195(configWith()))).personas.map(statusOf)).toEqual(served('writer'))
  })
})
