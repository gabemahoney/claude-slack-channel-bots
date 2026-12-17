/**
 * persona-identity.test.ts — persona key rule and derived identifiers.
 *
 * Covers (key rule and fit constraints)(instance ID,
 * tmux name, labels, spawn env, with Claude Code's prompt suggestions off in
 * every persona env; a notice's quoted session and the exact attach
 * target), the `model` and `effort` Start Labels (keys, the model's full
 * SHA-256 digest and the label order), the effective config-dir set (
 * step 5)(persona target resolution),
 * (persona-reference rendering) and (no import side effects),
 * plus the test helper's token matcher (`TOKEN_LIKE` / `isTokenLike`), which
 * `assertNoLeak` applies.
 *
 * Expected keys are literals computed independently from the spec (SHA-256
 * of the UTF-8 name, outside this code base), never by calling personaKey:
 * keys become persisted agent-director identifiers, so an algorithm change
 * must fail here.
 *
 * Isolation: every home and config dir is a mkdtempSync path,
 * removed in afterEach. Nothing touches the real home directory. The
 * module-import child gets its environment from `hostSafeChildEnv`: its temp HOME, no PATH entries, and only the extras
 * it needs, so no Slack variable or host PATH reaches it.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs, * as fsExports from 'node:fs'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  EFFORT_LABEL_KEY,
  EFFORT_LABEL_PREFIX,
  MODEL_LABEL_KEY,
  MODEL_LABEL_PREFIX,
  PERSONA_KEY_MAX_LENGTH,
  PROMPT_SUGGESTION_OFF_ENV,
  AUTOUPDATER_OFF_ENV,
  FEEDBACK_SURVEY_OFF_ENV,
  configDirLabelValue,
  effectiveClaudeConfigDirs,
  effortLabelValue,
  modelLabelValue,
  personaInstanceId,
  personaKey,
  personaLabels,
  personaSpawnEnv,
  personaSystemPromptPath,
  personaTmuxSessionName,
  quotedPersonaSessionName,
  renderPersonaRef,
  resolveClaudeConfigDir,
  resolvePersonaTarget,
  startValueLabels,
  tmuxExactSessionTarget,
} from '../src/persona-identity.ts'
import { encodePermissionActionId, parsePermissionActionId } from '../src/permission-action-id.ts'
import { APP_TOKEN_PREFIX, BOT_TOKEN_PREFIX, fakeToken, isTokenLike } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import * as identity from '../src/persona-identity.ts'
import { callArguments, callsOf, insideMain, objectProperties, onlyCallArguments, splitTopLevel, stripComments } from './test-helpers/source-audit.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'persona-identity-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Independent full SHA-256 of the text's UTF-8 bytes, in lowercase hex. */
function expectedDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Independent expectation for a config_dir label value. */
function expectedDirHash(absPath: string): string {
  return expectedDigest(absPath).slice(0, 12)
}

describe('CSCB server identity (b.agu)', () => {
  test('the server label key is cscb_server', () => {
    expect(identity.CSCB_SERVER_LABEL_KEY).toBe('cscb_server')
  })

  test.each(['state', 'état-日本', 'state with spaces', 'state ', 'State/'])('hashes the exact UTF-8 canonical path (%s)', suffix => {
    const path = join(makeTempDir(), suffix)
    const expected = createHash('sha256').update(path, 'utf8').digest('hex').slice(0, 12)
    expect(identity.cscbServerLabelValue(path)).toBe(expected)
    expect(identity.cscbServerLabelValue(path)).toMatch(/^[0-9a-f]{12}$/)
  })

  test('hashing is pure: a nonexistent path needs no filesystem reads or writes', () => {
    const root = makeTempDir()
    const path = join(root, 'does-not-exist')
    const expected = expectedDirHash(path)
    // Bun exposes distinct ESM and CommonJS builtin surfaces; watch both.
    const spies = [...new Set([fs, fsExports])].flatMap(surface => [
      spyOn(surface, 'realpathSync'), spyOn(surface, 'statSync'), spyOn(surface, 'lstatSync'),
      spyOn(surface, 'accessSync'), spyOn(surface, 'existsSync'), spyOn(surface, 'readFileSync'),
      spyOn(surface, 'mkdirSync'), spyOn(surface, 'writeFileSync'),
    ])
    try {
      expect(identity.cscbServerLabelValue(path)).toBe(expected)
      for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(readdirSync(root)).toEqual([])
  })

  test('different real state directories have different independently computed identities', () => {
    const root = makeTempDir()
    const dirs = ['a', 'b'].map(name => {
      const path = join(root, name)
      mkdirSync(path)
      return realpathSync(path)
    })
    const values = dirs.map(path => identity.cscbServerLabelValue(path))
    expect(values).toEqual(dirs.map(expectedDirHash))
    expect(values[0]).not.toBe(values[1])
  })

  test('a symlink and its target share the identity after realpath canonicalization', () => {
    const root = makeTempDir()
    const target = join(root, 'state')
    const alias = join(root, 'state-alias')
    mkdirSync(target)
    symlinkSync(target, alias)
    const canonical = realpathSync(target)
    expect(identity.cscbServerLabelValue(realpathSync(alias))).toBe(expectedDirHash(canonical))
    expect(identity.cscbServerLabelValue(realpathSync(alias))).toBe(identity.cscbServerLabelValue(canonical))
    // Canonicalization belongs to the caller, never hidden in the pure hash.
    expect(identity.cscbServerLabelValue(alias)).toBe(expectedDirHash(alias))
    expect(identity.cscbServerLabelValue(alias)).not.toBe(identity.cscbServerLabelValue(canonical))
  })

  test('startup hashes the real state directory once, before the sweep, and supplies that identity to both consumers', () => {
    const code = stripComments(readFileSync(join(import.meta.dir, '../src/server.ts'), 'utf8'))
    const hashCalls = callsOf(code, 'cscbServerLabelValue')
    expect(hashCalls).toHaveLength(1)
    const hashAt = hashCalls[0]!
    expect(insideMain(code, hashAt)).toBe(true)
    expect(onlyCallArguments(code, 'cscbServerLabelValue').trim()).toBe('realpathSync(STATE_DIR)')
    const binding = /const\s+(\w+)\s*=\s*$/.exec(code.slice(0, hashAt))?.[1]
    expect(binding).toBeDefined()
    const mkdirAt = callsOf(code, 'mkdirSync').find(at => splitTopLevel(callArguments(code, at))[0] === 'STATE_DIR')
    expect(mkdirAt).toBeDefined()
    expect(mkdirAt!).toBeLessThan(hashAt)
    expect(onlyCallArguments(code, 'setCscbServerLabelValue').trim()).toBe(binding!)
    const setAt = callsOf(code, 'setCscbServerLabelValue')[0]!
    expect(setAt).toBeGreaterThan(hashAt)
    expect(insideMain(code, setAt)).toBe(true)
    expect(setAt).toBeLessThan(callsOf(code, 'reconcileOrphans')[0]!)
    const poller = objectProperties(onlyCallArguments(code, 'startPermissionPoller'))
    expect(poller.get('serverLabelValue')).toBe(binding!)
  })
})

/** Exactly 40 in-form characters: the longest name that is its own key. */
const FORTY_IN_FORM = 'release_coordinator_for_platform_team_01'

// ---------------------------------------------------------------------------
// Key rule
// ---------------------------------------------------------------------------

describe('personaKey', () => {
  test.each(['a', 'ops_bot', '_ops_', 'bot9', FORTY_IN_FORM])('in-form name %p is its own key', (name) => {
    expect(personaKey(name)).toBe(name)
  })

  // [name, expected key]; expected values computed from the spec, outside this code base.
  test.each([
    ['OpsBot', 'opsbot_589a9456'],
    ['Ops Bot', 'ops_bot_5e2526f3'],
    ['ops - bot!!', 'ops_bot_f3b981b2'],
    ['  --Ops Bot--  ', 'ops_bot_1d9dc977'],
    ['a'.repeat(41), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa_c0f8bd4d'],
    ['Release Coordinator For The Platform Team', 'release_coordinator_for_the_platform_tea_14d20503'],
    ['The Quick Brown Fox Jumps Over The Lazy Dog Again', 'the_quick_brown_fox_jumps_over_the_lazy__0d9e3fff'],
    ['Café Bot', 'caf_bot_ac93e21d'],
    ['!!!', 'e84c538e'],
    ['日本語', '77710aed'],
    ['🤖', 'b0d12518'],
  ])('normalises %p to %p', (name, expected) => {
    expect(personaKey(name)).toBe(expected)
  })

  test('the empty name yields the bare 8-hex suffix without throwing', () => {
    expect(personaKey('')).toBe('e3b0c442')
  })

  test('names sharing a normalised stem differ only in the 8-hex suffix; same name, same key', () => {
    const keys = ['Ops Bot', 'ops bot', 'OPS-BOT'].map(personaKey)
    expect(keys).toEqual(['ops_bot_5e2526f3', 'ops_bot_b8921f56', 'ops_bot_40bfde32'])
    expect(personaKey('Ops Bot')).toBe(keys[0])
  })

  test.each(['a,b', 'x\ty', 'x\ny', '🤖 bot', 'a b', '100%'])(
    'a name with crontable-breaking characters (%p) yields a key matching ^[a-z0-9_]+$',
    (name) => {
      expect(personaKey(name)).toMatch(/^[a-z0-9_]+$/)
    },
  )
})

// ---------------------------------------------------------------------------
// Fit constraints
// ---------------------------------------------------------------------------

describe('fit constraints', () => {
  const longestKey = personaKey('Z'.repeat(200))
  const requestToken = 'deadbeef-cafe-4bad-9bad-feedfacef00d'

  test('the longest key is 49 characters and its tmux name fits in 64 bytes', () => {
    expect(longestKey.length).toBe(49)
    expect(PERSONA_KEY_MAX_LENGTH).toBe(49)
    expect(Buffer.byteLength(personaTmuxSessionName(longestKey), 'utf8')).toBeLessThanOrEqual(64)
  })

  test.each([
    longestKey,
    'the_quick_brown_fox_jumps_over_the_lazy__0d9e3fff',
    'e84c538e',
  ])('cscb_%s round-trips through the permission action-id encoder within 255 chars', (key) => {
    const instanceId = personaInstanceId(key)
    const actionId = encodePermissionActionId('allow', instanceId, requestToken)
    expect(actionId.length).toBeLessThanOrEqual(255)
    expect(parsePermissionActionId(actionId)).toEqual({
      decision: 'allow',
      instanceId: instanceId,
      requestToken,
    })
  })
})

// ---------------------------------------------------------------------------
// Derived identifiers
// ---------------------------------------------------------------------------

describe('derived identifiers', () => {
  test.each([
    ['ops_bot', 'bot-system-prompt.ops_bot.md'],
    ['!!!', 'bot-system-prompt.e84c538e.md'],
    ['Release Coordinator For The Platform Team', 'bot-system-prompt.release_coordinator_for_the_platform_tea_14d20503.md'],
  ])('the prompt path keeps the full key for %p', (name, filename) => {
    const state = makeTempDir()
    const key = personaKey(name)
    const path = join(state, filename)
    expect(personaSystemPromptPath(state, key)).toBe(path)
    mkdirSync(path)
    expect(personaSystemPromptPath(state, key)).toBe(path)
  })

  test.each(['', 'Ops', 'a-b', '../other', 'a/b', 'a\nb', 'a'.repeat(PERSONA_KEY_MAX_LENGTH + 1)])(
    'the prompt path rejects an invalid key %p', key => {
      expect(() => personaSystemPromptPath(makeTempDir(), key)).toThrow('Invalid persona key')
    },
  )

  test('instance ID is cscb_<key> and tmux name is slack_bot_<key>', () => {
    expect(personaInstanceId('ops_bot_5e2526f3')).toBe('cscb_ops_bot_5e2526f3')
    expect(personaTmuxSessionName('ops_bot_5e2526f3')).toBe('slack_bot_ops_bot_5e2526f3')
  })

  test('a notice\'s <session> is the tmux name in double quotes, and an attach target is the exact name, =<name>', () => {
    expect(quotedPersonaSessionName('dev')).toBe('"slack_bot_dev"')
    expect(quotedPersonaSessionName('dev_2')).toBe('"slack_bot_dev_2"')
    expect(tmuxExactSessionTarget('slack_bot_dev')).toBe('=slack_bot_dev')
    // Keys that prefix one another stay apart: the closing quote ends the name.
    expect(quotedPersonaSessionName('dev_2').includes(quotedPersonaSessionName('dev'))).toBe(false)
  })

  test('labels are service, persona and a 12-hex config_dir hash of the resolved dir', () => {
    const home = makeTempDir()
    const dir = join(home, 'cfg')
    expect(personaLabels('ops_bot', dir, home)).toEqual([
      'service=cscb',
      'persona=ops_bot',
      `config_dir=${expectedDirHash(dir)}`,
    ])
  })

  test.each([
    ['absent', undefined],
    ['empty', ''],
    ['~/.claude', '~/.claude'],
  ])('unconfigured and explicit default dirs share a label (%s)', (_label, configDir) => {
    const home = makeTempDir()
    expect(resolveClaudeConfigDir(configDir, home)).toBe(join(home, '.claude'))
    expect(configDirLabelValue(configDir, home)).toBe(expectedDirHash(join(home, '.claude')))
  })

  test.each([
    ['trailing slash', (home: string) => join(home, 'x') + '/'],
    ['~/x', () => '~/x'],
    ['dot segments', (home: string) => join(home, 'y', '..', 'x')],
  ])('two spellings of the same dir give the same label (%s)', (_label, spell) => {
    const home = makeTempDir()
    expect(configDirLabelValue(spell(home), home)).toBe(configDirLabelValue(join(home, 'x'), home))
  })

  test('bare ~ resolves to the injected home', () => {
    const home = makeTempDir()
    expect(resolveClaudeConfigDir('~', home)).toBe(resolve(home))
  })

  test('different dirs give different labels', () => {
    const home = makeTempDir()
    expect(configDirLabelValue(join(home, 'a'), home)).not.toBe(configDirLabelValue(join(home, 'b'), home))
  })
})

// ---------------------------------------------------------------------------
// Start Labels (model and effort)
// ---------------------------------------------------------------------------

describe('Start Labels', () => {
  // Each value holds a letter outside a-f and is no part of `model=`,
  // `effort=` or a level, so a label that contains it can only be a leak.
  const MODEL_VALUES: [string, string][] = [
    ['an ordinary value', 'opus'],
    ['a non-ASCII value', 'modèle-日本'],
    ['a leading space', ' opus'],
    ['a trailing space', 'opus '],
    ['a different case', 'Opus'],
    ['a leading -', '-opus'],
    ['spaces', 'opus fast mode'],
    ['an =', 'opus=fast'],
  ]

  test('pin: the label keys and prefixes', () => {
    expect([MODEL_LABEL_KEY, MODEL_LABEL_PREFIX, EFFORT_LABEL_KEY, EFFORT_LABEL_PREFIX]).toEqual([
      'model',
      'model=',
      'effort',
      'effort=',
    ])
  })

  test.each(MODEL_VALUES)(
    'the model label value is the 64-hex SHA-256 of the UTF-8 value as written (%s)',
    (_label, model) => {
      expect(modelLabelValue(model)).toMatch(/^[0-9a-f]{64}$/)
      expect(modelLabelValue(model)).toBe(expectedDigest(model))
    },
  )

  test('the effort label value is the level unchanged', () => {
    const levels = ['low', 'medium', 'high', 'xhigh', 'max']
    expect(levels.map(effortLabelValue)).toEqual(levels)
  })

  test.each([
    ['neither key gives no labels', {}, []],
    ['model alone gives its label', { model: 'opus' }, [`${MODEL_LABEL_PREFIX}${expectedDigest('opus')}`]],
    ['effort alone gives its label', { effort: 'high' }, [`${EFFORT_LABEL_PREFIX}high`]],
    [
      'both give the model label, then the effort label',
      { model: 'opus', effort: 'high' },
      [`${MODEL_LABEL_PREFIX}${expectedDigest('opus')}`, `${EFFORT_LABEL_PREFIX}high`],
    ],
  ])('startValueLabels: %s', (_label, values, expected) => {
    expect(startValueLabels(values)).toEqual(expected)
  })

  test.each(MODEL_VALUES)('no Start Label holds the model value (%s)', (_label, model) => {
    const labels = startValueLabels({ model, effort: 'high' })
    expect(labels).toHaveLength(2)
    for (const label of labels) expect(label.includes(model)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Effective config-dir set (step 5)
// ---------------------------------------------------------------------------

describe('effectiveClaudeConfigDirs', () => {
  test('an empty persona set yields the default dir alone', () => {
    const home = makeTempDir()
    expect(effectiveClaudeConfigDirs([], home)).toEqual([join(home, '.claude')])
  })

  test('a persona with no dir, an empty dir, ~/.claude and an explicit <home>/.claude are one default entry', () => {
    const home = makeTempDir()
    const personas = [
      {},
      { claude_config_dir: '' },
      { claude_config_dir: '~/.claude' },
      { claude_config_dir: join(home, '.claude') },
      { claude_config_dir: join(home, '.claude') + '/' },
    ]
    expect(effectiveClaudeConfigDirs(personas, home)).toEqual([join(home, '.claude')])
  })

  test('distinct dirs are de-duplicated after lexical resolution and sorted', () => {
    const home = makeTempDir()
    const personas = [
      { claude_config_dir: join(home, 'zeta') },
      { claude_config_dir: '~/alpha' },
      {},
      { claude_config_dir: join(home, 'x', '..', 'alpha') },
      { claude_config_dir: join(home, 'zeta') },
    ]
    expect(effectiveClaudeConfigDirs(personas, home)).toEqual([
      join(home, '.claude'),
      join(home, 'alpha'),
      join(home, 'zeta'),
    ])
  })

  test('no symlink is followed: a link to a dir is its own entry beside the dir', () => {
    const home = makeTempDir()
    const target = join(home, 'real-claude')
    const link = join(home, 'link-claude')
    mkdirSync(target)
    symlinkSync(target, link)
    expect(effectiveClaudeConfigDirs([{ claude_config_dir: link }, { claude_config_dir: target }], home)).toEqual([
      link,
      target,
    ])
  })
})

// ---------------------------------------------------------------------------
// Spawn environment
// ---------------------------------------------------------------------------

describe('personaSpawnEnv', () => {
  test('carries key, crontable path and the configured config dir', () => {
    const home = makeTempDir()
    const env = personaSpawnEnv({
      key: 'ops_bot',
      crontablePath: join(home, 'crontab'),
      claudeConfigDir: join(home, 'alt'),
    })
    expect(env).toEqual({
      CSCB_PERSONA: 'ops_bot',
      CLAUDE_MANAGED_CHANNEL: 'ops_bot',
      CSCB_CRONTABLE_PATH: join(home, 'crontab'),
      CLAUDE_CONFIG_DIR: join(home, 'alt'),
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
    })
  })

  test.each([undefined, ''])('omits CLAUDE_CONFIG_DIR entirely when unconfigured (%p)', (claudeConfigDir) => {
    const home = makeTempDir()
    const env = personaSpawnEnv({ key: 'ops_bot', crontablePath: join(home, 'crontab'), claudeConfigDir })
    expect(Object.keys(env).sort()).toEqual([
      'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY',
      'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION',
      'CLAUDE_MANAGED_CHANNEL',
      'CSCB_CRONTABLE_PATH',
      'CSCB_PERSONA',
      'DISABLE_AUTOUPDATER',
    ])
  })

  // Claude Code's end-of-turn prompt-suggestion fork runs the
  // session's PreToolUse hooks and flips an idle persona to `working`.
  describe('prompt suggestions off (PROMPT_SUGGESTION_OFF_ENV)', () => {
    test('the constant is exactly CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false, and frozen', () => {
      expect(PROMPT_SUGGESTION_OFF_ENV).toEqual({ CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false' })
      expect(Object.isFrozen(PROMPT_SUGGESTION_OFF_ENV)).toBe(true)
      // Module code is strict, so a write to the frozen object throws rather than landing.
      expect(() => {
        ;(PROMPT_SUGGESTION_OFF_ENV as Record<string, string>)['CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION'] = 'true'
      }).toThrow(TypeError)
      expect(PROMPT_SUGGESTION_OFF_ENV.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION).toBe('false')
    })

    test.each([
      ['a config dir and a crontable path', { claudeConfigDir: '/srv/claude-alt', crontablePath: '/srv/crontab' }],
      ['no config dir', { claudeConfigDir: undefined, crontablePath: '/srv/crontab' }],
      ['inputs named like the variable', { claudeConfigDir: 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION', crontablePath: 'true' }],
    ])('every persona env carries it as the literal "false", whatever the inputs (%s)', (_name, input) => {
      const env = personaSpawnEnv({ key: 'ops_bot', ...input })
      expect(env['CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION']).toBe('false')
      // It is spread last: the final key of the env object.
      expect(Object.keys(env).slice(-3)).toEqual(['CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY'])
      expect(env).toMatchObject({ ...AUTOUPDATER_OFF_ENV, ...FEEDBACK_SURVEY_OFF_ENV })
      expect(Object.keys(env).filter((k) => k.startsWith('AGENT_DIRECTOR_'))).toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

describe('renderPersonaRef', () => {
  test('shows the JSON-quoted name with its key', () => {
    expect(renderPersonaRef('Ops Bot')).toBe('"Ops Bot" (key=ops_bot_5e2526f3)')
  })

  test('escapes quotes, backslashes and newlines onto one line', () => {
    expect(renderPersonaRef('Say "hi"\\\nnow', 'k1')).toBe('"Say \\"hi\\"\\\\\\nnow" (key=k1)')
  })
})

// ---------------------------------------------------------------------------
// The test helper's token matcher (tests/test-helpers/credentials.ts)
//
// Persona names have no format rule, so the source has no
// token matcher. `TOKEN_LIKE` / `isTokenLike` still define what
// `assertNoLeak` flags and what the secrecy audit's no-token-literal scan
// looks for, so their boundary and after-dash rules are pinned here.
// ---------------------------------------------------------------------------

describe('TOKEN_LIKE / isTokenLike (the rule assertNoLeak applies)', () => {
  /** `xox`, cut from the bot prefix so the file holds no token-like literal. */
  const XOX = BOT_TOKEN_PREFIX.slice(0, 3)

  // Every token-shaped row is built at runtime, so the file holds no token
  // literal. A match needs a boundary before the prefix (the start of the text
  // or anything but an ASCII letter or digit) and a letter or digit after the
  // dash; the match is case-sensitive.
  const ROWS: [string, string, boolean][] = [
    ['an xoxb- token (fakeToken: a digit after the dash)', fakeToken(BOT_TOKEN_PREFIX), true],
    ['an xapp- token', fakeToken(APP_TOKEN_PREFIX), true],
    ['an xoxp- token', fakeToken('xoxp-'), true],
    ['an xoxe- token', fakeToken('xoxe-'), true],
    ['a token inside a longer text', `Ops ${fakeToken('xoxp-')} bot`, true],
    ['a token after a colon', `bot:${fakeToken(BOT_TOKEN_PREFIX)}`, true],
    ['a token in parentheses', `(${fakeToken(APP_TOKEN_PREFIX)})`, true],
    ['a token after an underscore', `a_${fakeToken(BOT_TOKEN_PREFIX)}`, true],
    ['a token after a dash', `a-${fakeToken(BOT_TOKEN_PREFIX)}`, true],
    ['a token after a non-ASCII letter', `é${fakeToken(BOT_TOKEN_PREFIX)}`, true],
    ['a prefix followed by a letter', `${BOT_TOKEN_PREFIX}abc`, true],
    ['an xapp- prefix followed by a letter', `${APP_TOKEN_PREFIX}bot`, true],
    ['a bare prefix', BOT_TOKEN_PREFIX, false],
    ['the bare prefix in rule text', `must start with ${APP_TOKEN_PREFIX}`, false],
    ['a prefix followed by a space', `${BOT_TOKEN_PREFIX} x`, false],
    ['a prefix followed by an underscore', `${BOT_TOKEN_PREFIX}_x`, false],
    ['a prefix with no dash', `${BOT_TOKEN_PREFIX.slice(0, -1)}abc`, false],
    ['a word such as "Xoxo bot"', 'Xoxo bot', false],
    ['inboxapp-bot (a prefix glued after a letter)', 'inboxapp-bot', false],
    ['a token glued after a letter', `bot${fakeToken(BOT_TOKEN_PREFIX)}`, false],
    ['a token glued after a digit', `7${fakeToken(APP_TOKEN_PREFIX)}`, false],
    ['an upper-case xoxb- prefix', fakeToken(BOT_TOKEN_PREFIX.toUpperCase()), false],
    ['xox and a digit', `${XOX}1-1abc`, false],
    ['xox and two letters', `${XOX}bb-1abc`, false],
    ['an ordinary name', 'Ops Bot', false],
  ]

  test.each(ROWS)('%s', (_label, text, expected) => {
    expect(isTokenLike(text)).toBe(expected)
  })
})

// ---------------------------------------------------------------------------
// Target resolution
// ---------------------------------------------------------------------------

describe('resolvePersonaTarget', () => {
  // Ops Bot's key is its hashed form (see renderPersonaRef above), so its name
  // and key differ; Build Bot comes second so a match is not just personas[0].
  const OPS = { name: 'Ops Bot', key: 'ops_bot_5e2526f3' }
  const BUILD = { name: 'Build Bot', key: 'build_bot_0a1b2c3d' }
  const CONFIG = { personas: [OPS, BUILD] }

  test.each([
    ['Ops Bot by name', 'Ops Bot', OPS],
    ['Ops Bot by key', 'ops_bot_5e2526f3', OPS],
    ['Build Bot by name', 'Build Bot', BUILD],
    ['Build Bot by key', 'build_bot_0a1b2c3d', BUILD],
  ])('%s returns that persona', (_label, target, expected) => {
    expect(resolvePersonaTarget(CONFIG, target)).toBe(expected)
  })

  test.each([
    ['an unknown target', CONFIG, 'Nobody'],
    ['a name in a different case', CONFIG, 'ops bot'],
    ['a key in a different case', CONFIG, 'OPS_BOT_5E2526F3'],
    ['a name with a trailing space', CONFIG, 'Ops Bot '],
    ['a key with a trailing space', CONFIG, 'ops_bot_5e2526f3 '],
    ['an empty target', CONFIG, ''],
    ['a null config', null, 'Ops Bot'],
    ['an undefined config', undefined, 'Ops Bot'],
  ])('%s returns undefined', (_label, config, target) => {
    expect(resolvePersonaTarget(config, target)).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// No import side effects
// ---------------------------------------------------------------------------

describe('module import', () => {
  test('importing in a child with a fresh HOME exits 0, prints nothing and leaves HOME empty', () => {
    const home = makeTempDir()
    const modulePath = resolve(import.meta.dir, '../src/persona-identity.ts')
    // The child runs this bun by absolute path and needs nothing else on PATH.
    const result = Bun.spawnSync([process.execPath, '-e', `await import(${JSON.stringify(modulePath)})`], {
      cwd: home,
      env: hostSafeChildEnv(home, {
        tools: [],
        extras: {
          SLACK_STATE_DIR: join(home, 'state'),
          // Bun's own runtime transpiler cache would otherwise land in $HOME/.bun.
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        },
      }),
    })
    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString()).toBe('')
    expect(result.stderr.toString()).toBe('')
    expect(readdirSync(home)).toEqual([])
  })
})

// frozen literal launch controls, never user-wide settings.
test('updater and survey controls are fixed and frozen', () => {
  expect(AUTOUPDATER_OFF_ENV).toEqual({ DISABLE_AUTOUPDATER: '1' })
  expect(FEEDBACK_SURVEY_OFF_ENV).toEqual({ CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' })
  expect(Object.isFrozen(AUTOUPDATER_OFF_ENV)).toBe(true)
  expect(Object.isFrozen(FEEDBACK_SURVEY_OFF_ENV)).toBe(true)
})
