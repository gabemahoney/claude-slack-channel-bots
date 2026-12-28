import { expectRejection, expectResolution } from './test-helpers/promise-assertions.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync, rmSync, readFileSync, statSync, readdirSync, existsSync, linkSync, renameSync, unlinkSync } from 'node:fs'
import * as nodeFs from 'node:fs'
import * as nodePath from 'node:path'
import { readStrictNames } from '../ci-live/lib/strict-names.ts'
import { countKnownSecrets, countTokenShaped } from '../ci-live/lib/redact.ts'
import { checkScratchLogin } from '../ci-live/lib/codex-auth.ts'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { guidedSpec, guidedPrompt, guidedProblems, guidedInputReceived, inspectGeneratedSetup, generatedSetupReady, safeInstructionsReview,
  GUIDED_NATIVE_ROOT, validGuidedAuth, validGuidedCodex,
  guidedCodexChecks, guidedCodexLaunch, guidedCodexSelector, GUIDED_INSTRUCTIONS_MAX_BYTES, GUIDED_TURN_LIMIT, GUIDED_TIMEOUT_MS, inspectGuidedConversation,
  type GuidedAuthProof, type GuidedProjection, type GuidedCodexLaunch, type GuidedCodexIO } from '../ci-live/lib/guided-setup.ts'
import { guidedAgent, spawnGuidedWizard, GuidedWaitingDeadline, type GuidedRow } from '../ci-live/lib/guided-agent.ts'
import { configDirLabelValue, cscbServerLabelValue, modelLabelValue, personaTmuxSessionName } from '../src/persona-identity.ts'
import { privateText, rawViolations, scanGuidedFiles } from '../ci-live/lib/guided-files.ts'
import { GuidedClose, guidedLogCopies } from '../ci-live/lib/guided-close.ts'
import { createGuidedLogin, retireGuidedWriter } from '../ci-live/lib/guided-login.ts'
import { CODEX_LOGIN_RECOVERY, createLoginControl, readCodexLogin, TMPFS_MAGIC } from '../ci-live/lib/codex-auth.ts'
import { createScratchCodexLifecycle, under, CODEX_AUTH_MOUNT, CODEX_NATIVE, CODEX_RELEASE, CODEX_VERIFIER } from '../ci-live/lib/codex-scratch.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys } from '../ci-live/lib/codex-config-keys.ts'
import { CONTAINER_LOGS_WAIT_MS } from '../ci-live/lib/container-logs.ts'
import { runGuidedPhase, sealGuidedDriver, createGuidedService, guidedStateSink, GUIDED_DRIVER_DIR, GUIDED_DRIVER_FILES } from '../ci-live/lib/guided-run.ts'
import { guidedDiagnosticExport, GuidedFailures, nativeFailureSite, nativeFailureStatus, GUIDED_STEPS, GUIDED_AD_STATES, GUIDED_READINESS, GUIDED_STATE_MAX_BYTES } from '../ci-live/lib/guided-diagnostics.ts'
import { serveGuidedSession, callGuidedSession, guidedClientExitCode } from '../ci-live/lib/guided-session.ts'
import { createRunLog } from '../ci-live/lib/log.ts'
import { writeResults } from '../ci-live/lib/results.ts'
import { GUIDED_CHECKS, guidedCompleteCheck } from '../ci-live/checks/guided-setup-checks.ts'
import { runChecks, verdictOf } from '../ci-live/checks/framework.ts'
import { DRY_RUN_IDS, type CheckContext } from '../ci-live/checks/context.ts'
import { Redactor, secretForms } from '../ci-live/lib/redact.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, APP_TOKEN_PREFIX, LEAK_SENTINEL, writtenFile } from './test-helpers/credentials.ts'
import { virtualClock } from './test-helpers/ci-live.ts'
import { liveCodexGrant as privateGrant } from './test-helpers/ci-live-grant.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { requiredSection } from './test-helpers/markdown.ts'

const spec = (agent: 'claude' | 'codex' = 'codex') => guidedSpec('1700000000', agent, 'ab'.repeat(12), 'model-under-test', ['C0DHOME', 'C0COORD'], 'U0BOTD', 'B0BOTD')
const TEMPLATE_FILE = 'skills/EXAMPLE_CLAUDE.md'
function shippedTemplate() { return readFileSync(join(import.meta.dir, '..', TEMPLATE_FILE), 'utf8') }
function reviseCommunication(template: string) {
  const body = requiredSection(template, '# Communication', TEMPLATE_FILE)
  return template.replace(body, body.replace(/\S+/, '$&-edited'))
}
function withSignature(text: string, s = spec()) { return `${text}\nWhen asked for the setup signature, reply with SETUP-${s.nonce}.` }
const instructionReviewCases = [
  ['When your Agent is Claude, follow its Agent Instruction File. When your Agent is Codex, follow its Agent Instruction File.',
    ['When your Agent is Claude, follow its Agent Instruction File', 'When your Agent is Codex, follow its Agent Instruction File']],
  // Operator sign-off, not the automated check, judges this wording.
  ['Always use Claude; never use Codex.', ['Always use Claude', 'never use Codex']],
  ['**Read CLAUDE.md for every task.** **Use Codex tools.**', ['Read CLAUDE.md for every task', 'Use Codex tools']],
  ['*Use Claude.* `Use Codex.`', ['Use Claude', 'Use Codex']],
  ['Claude and\nCodex follow these instructions.', []],
] as const
function generatedConfig(s = spec()) {
  return { personas: [{ name: s.name, agent: 'codex', model: s.model, working_directory: s.directory,
    codex_home: s.folder, credentials_file: s.credentials, append_system_prompt_file: s.instructions,
    permission_prompts: s.channels[0], channels: s.channels.map(id => ({ id, delivery: 'all' })) }] }
}
function refusal(call: () => unknown, message?: string): unknown {
  try { call() } catch (error) {
    assertNoLeak(error)
    if (message) expect(String(error)).toBe('Error: ' + message)
    return error
  }
  throw new Error('expected a refusal')
}
// Synthetic verifier output only. The historical receipt capture has its own provenance.
const releaseLine = () => JSON.stringify(CODEX_RELEASE) + '\n'
const checkoutVerifier = () => readFileSync(join(import.meta.dir, '../docker/install-real-codex.sh'), 'utf8')
const RECEIPT_DIR = join(import.meta.dir, 'fixtures/codex-0.166.0')
function historicalCodex(): { version: string; executable: string } {
  return JSON.parse(readFileSync(join(RECEIPT_DIR, 'provenance.json'), 'utf8')).native
}
function launches(s: ReturnType<typeof spec>) {
  const instances = s.agent === 'codex' ? [s.name, 'cscb_' + s.name] : ['cscb_' + s.name]
  return instances.map(id => guidedCodexLaunch(s, id, releaseLine()))
}
// Independent wire contract. Every home starts empty before any consumer runs.
function timeline(s = spec(), phase = 'finish'): GuidedAuthProof[] {
  const bot = 'cscb_' + s.name
  const instances = s.agent === 'codex' ? [s.name, bot] : [bot]
  const rows: GuidedAuthProof[] = instances.map(instance => ({ instance, checkpoint: 'prepare', authPhase: 'absent', privateRegular: false }))
  if (phase === 'prepare') return rows
  for (const instance of instances) {
    for (const checkpoint of ['activation', 'launch', 'idle', 'recovery', 'before-removal'] as const) {
      rows.push({ instance, checkpoint, authPhase: 'active', privateRegular: true })
      if (instance === bot && checkpoint === 'idle' && phase === 'wizard') return rows
    }
    rows.push({ instance, checkpoint: 'cleanup', authPhase: 'cleaned', privateRegular: false, persistenceVerified: true })
  }
  return rows
}
function proof(s = spec(), codex = launches(s)): GuidedProjection {
  return {
    run: s.run, agent: s.agent, nonce: s.nonce, codex, auth: timeline(s),
    wizard: { instance: `guided_${s.agent}_${s.nonce}`, session: 'wizard-session', skillTargetCorrect: true,
      facts: { records: 8, assistants: 3, tools: 2, skillUsed: true, credentialHandoff: true, loginHandoff: true, recommendedPolicy: true, violations: 0 } },
    bot: { instance: `cscb_${s.name}`, session: 'bot-session', agent: 'codex', fresh: true },
    generated: { correct: true, instructionsWritten: true, instructionsRecallFree: true, instructionsTemplatePreserved: true, instructionsReviewRequired: true, signatureRule: true },
    instructionsReview: { text: withSignature(shippedTemplate(), s), items: [] },
    replies: s.channels.map((channel, n) => ({ channel, inputTs: `1700000010.00000${n}`, replyTs: `1700000011.00000${n}`,
      threadTs: `1700000010.00000${n}`, user: s.botUser, botId: s.botId, text: `SETUP-${s.nonce}`,
      instance: `cscb_${s.name}`, session: 'bot-session', receivedInput: true })),
    scans: { sources: 9, complete: true, violations: 0 }, restored: true,
  }
}

describe('Guided Setup synthetic Codex verification', () => {
  const badOutput: [string, () => string][] = [
    ['missing', () => ''],
    ['version only', () => CODEX_RELEASE.version],
    ['truncated', () => releaseLine().trimEnd()],
    ['malformed', () => '{\n'],
    ['duplicate record', () => releaseLine().repeat(2)],
    ['shadowed key', () => releaseLine().replace('{', '{"version":"stale",')],
    ['wrong platform', () => releaseLine().replace(CODEX_RELEASE.target, 'other-platform')],
    ['wrong artifact', () => releaseLine().replace(CODEX_RELEASE.archiveSha256, '0'.repeat(64))],
    ['wrong executable', () => releaseLine().replace(CODEX_RELEASE.executable, CODEX_NATIVE)],
    ['contaminated', () => releaseLine() + fakeToken(BOT_TOKEN_PREFIX, 'verifier')],
  ]
  test.each(badOutput)('rejects %s verifier output without echoing it', (_fault, output) => {
    const s = spec(), error = refusal(() => guidedCodexLaunch(s, s.name, output()))
    assertNoLeak(error)
    expect(String(error)).toContain('Codex verification failed')
  })

  test.each(['claude', 'codex'] as const)('the %s state exporter withholds bad Bot proof even with valid AD rows', agent => {
    const s = spec(agent), state = { ...diagnosticState(s, 'finish', 'finish'), spec: s, codex: launches(s), auth: timeline(s) }
    const clean = guidedDiagnosticExport(state, [])
    expect(JSON.parse(clean.stateProjection!).codex).toEqual(state.codex)
    const bot = state.codex.at(-1)!
    bot.selected = '/other/codex'
    const mismatch = guidedDiagnosticExport(state, [])
    bot.selected = CODEX_NATIVE
    Object.assign(bot, { raw: fakeToken(BOT_TOKEN_PREFIX, 'untrusted-field') })
    const contaminated = guidedDiagnosticExport(state, [])
    assertNoLeak({ clean, mismatch, contaminated })
    expect(mismatch.stateProjection).toBeUndefined()
    expect(contaminated.stateProjection).toBeUndefined()
  })
})

function claudeUserRecord(text: string) {
  return { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }
}

function conversation(text: string, tool = 'Read', input: unknown = { file_path: '/fixture/skill/SKILL.md' }) {
  return [
    claudeUserRecord('$setup-slack-channel-bots'),
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: tool, input }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } },
  ].map(r => JSON.stringify(r)).join('\n') + '\n'
}

// Bind the complete import-safe module to local adapters, omitting only
// the executable entry point. No process-wide mocks or native commands.
function readerModule(file: string | URL, exports: string, overrides: object) {
  const source = readFileSync(typeof file === 'string' ? new URL('../ci-live/lib/' + file, import.meta.url) : file, 'utf8')
    .split('\nif (import.meta.main) {')[0]!
    .replace(/^import[\s\S]*?from '[^']+'\n/gm, '')
    .replace(/^export \{[^}]*\} from '[^']+'\n/gm, '').replace(/^export /gm, '')
  const { default: _fsDefault, ...fsBindings } = nodeFs as typeof nodeFs & { default?: unknown }
  const { default: _pathDefault, ...pathBindings } = nodePath as typeof nodePath & { default?: unknown }
  const bindings = { ...fsBindings, ...pathBindings, readStrictNames, countKnownSecrets, countTokenShaped,
    checkScratchLogin, rawViolations, ...overrides }
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
  return new Function(...Object.keys(bindings), js + '; return { ' + exports + ' };')(...Object.values(bindings))
}

// This fake enforces the pinned AD distinction; it never launches anything.
async function wizardAd(args: string[]) {
  if (args[2] === 'codex' && args.includes('--delivery')) throw new Error('ErrDeliveryUnsupported')
  return { instance_id: args[4] }
}

function nativeConversation(agent: 'claude' | 'codex', text: string, command?: string) {
  return buildPolicyConversation(agent, text, agent === 'claude' ? 'Bash' : 'exec_command',
    agent === 'claude' ? { command: command ?? 'true' } : { cmd: command ?? 'true' })
}

// Independent pins for the contained exit-code vocabulary, shared by scanner,
// socket and retained-report cases below.
const KEY_TOKEN_PREFIX = 'sk-'
const JWT_TOKEN_PREFIX = 'eyJ'
const TRANSCRIPT_SCAN_CODES = [
  [50, 'conversation-policy:transcript-scan-raw-known'],
  [51, 'conversation-policy:transcript-scan-raw-field'],
  [52, 'conversation-policy:transcript-scan-raw-slack'],
  [53, 'conversation-policy:transcript-scan-raw-key'],
  [54, 'conversation-policy:transcript-scan-raw-jwt'],
  [55, 'conversation-policy:transcript-scan-raw-mixed'],
  [60, 'conversation-policy:transcript-scan-decoded-known'],
  [61, 'conversation-policy:transcript-scan-decoded-field'],
  [62, 'conversation-policy:transcript-scan-decoded-slack'],
  [63, 'conversation-policy:transcript-scan-decoded-key'],
  [64, 'conversation-policy:transcript-scan-decoded-jwt'],
  [65, 'conversation-policy:transcript-scan-decoded-mixed'],
] as const
const NON_SCAN_POLICY_CODES = [
  [92, 'conversation-policy:assistant-request'],
  [93, 'conversation-policy:assistant-acceptance'],
  [94, 'conversation-policy:command-bash'],
  [95, 'conversation-policy:command-other'],
  [96, 'conversation-policy:path-bash'],
  [97, 'conversation-policy:path-read'],
  [98, 'conversation-policy:path-skill'],
  [99, 'conversation-policy:path-other'],
] as const
const CONVERSATION_POLICY_CODES = [
  ...TRANSCRIPT_SCAN_CODES,
  [91, 'conversation-policy:transcript-scan'],
  ...NON_SCAN_POLICY_CODES,
] as const

function buildPolicyConversation(agent: 'claude' | 'codex', text = 'Continuing setup.', tool = 'Read', input: unknown = {}) {
  if (agent === 'claude') return conversation(text, tool, input)
  return [
    { type: 'response_item', payload: { type: 'function_call', name: tool, arguments: JSON.stringify(input) } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } },
  ].map(record => JSON.stringify(record)).join('\n') + '\n'
}

function unicodeJson(value: string) {
  return [...value].map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join('')
}

describe('Guided Setup conversation-policy labels', () => {
  test.each(TRANSCRIPT_SCAN_CODES.flatMap(([code, site]) =>
    (['claude', 'codex'] as const).map(agent => [agent, code, site] as const)))(
    '%s classifies transcript scan %d (%s) without changing facts or exporting matches', (agent, code, site) => {
      const s = spec(agent), known = fakeToken('', 'classified-known'), field = fakeToken('', 'classified-field')
      const slack = fakeToken(BOT_TOKEN_PREFIX, 'classified-slack'), key = fakeToken(KEY_TOKEN_PREFIX, 'classified-key')
      const part = Buffer.from(fakeToken('', 'classified-session')).toString('base64url')
      const jwt = [JWT_TOKEN_PREFIX + part, part, part].join('.')
      const kind = site.split('-').at(-1)!, decoded = code >= 60
      const values: Record<string, string> = { known, field: JSON.stringify({ access_token: field }), slack, key, jwt,
        mixed: `${known} ${slack}` }
      const value = values[kind]!
      let raw = buildPolicyConversation(agent, value)
      if (kind === 'field' && !decoded) {
        const records = buildPolicyConversation(agent).trimEnd().split('\n').map(line => JSON.parse(line))
        records[0].access_token = field
        raw = records.map(record => JSON.stringify(record)).join('\n') + '\n'
      } else if (decoded) {
        // Encode the whole string, hiding every family from the raw pass.
        raw = raw.replace(JSON.stringify(value).slice(1, -1), unicodeJson(value))
      }
      const sites: string[] = []
      const facts = inspectGuidedConversation(raw, s, [known], '/fixture/skill/SKILL.md', value => sites.push(value))
      const plain = inspectGuidedConversation(raw, s, [known], '/fixture/skill/SKILL.md')
      expect(sites).toEqual([site])
      expect(nativeFailureStatus(site, [])).toBe(String(code))
      expect(nativeFailureSite(code)).toBe(site)
      expect(facts).toEqual({ records: agent === 'claude' ? 3 : 2, assistants: 2, tools: 1,
        skillUsed: false, credentialHandoff: false, loginHandoff: false, recommendedPolicy: false,
        violations: kind === 'field' ? 1 : (kind === 'mixed' ? 2 : 1) * (decoded ? 1 : 2) })
      expect(plain).toEqual(facts)
      const failures = new GuidedFailures()
      failures.native({ code })
      const notes = failures.takeDetails([]), drained = failures.takeDetails([])
      expect(notes).toEqual([`first-failure: native=${site}`])
      expect(drained).toEqual([])
      const suppressed = new GuidedFailures()
      suppressed.native({ code })
      expect(nativeFailureStatus(site, [site])).toBeUndefined()
      const suppressedNotes = suppressed.takeDetails([site])
      expect(suppressedNotes).toEqual(['first-failure: native=unknown'])
      const captured = { facts, plain, sites, notes, drained, suppressedNotes }
      for (const match of [known, field, slack, key, jwt]) expect(JSON.stringify(captured).includes(match)).toBe(false)
      assertNoLeak(captured)
    })

  test.each(['claude', 'codex'] as const)('%s keeps repeated and overlapping shape families attributable', agent => {
    const slack = fakeToken(BOT_TOKEN_PREFIX, 'repeat'), key = fakeToken(KEY_TOKEN_PREFIX, 'repeat')
    const app = fakeToken(APP_TOKEN_PREFIX, 'app-family')
    for (const [text, secrets, site, count] of [
      [app, [], 'conversation-policy:transcript-scan-raw-slack', 2],
      [`${app} ${key}`, [], 'conversation-policy:transcript-scan-raw-mixed', 4],
      [`${key} ${key}`, [], 'conversation-policy:transcript-scan-raw-key', 4],
      [slack, [slack], 'conversation-policy:transcript-scan-raw-mixed', 4],
      // A key-shaped substring inside a Slack match cannot become another hit.
      [slack + '-' + key, [], 'conversation-policy:transcript-scan-raw-slack', 2],
      [JSON.stringify({ access_token: slack }), [], 'conversation-policy:transcript-scan-decoded-mixed', 2],
    ] as const) {
      const sites: string[] = []
      let raw = buildPolicyConversation(agent, text)
      if (site.includes('-decoded-')) raw = raw.replace(JSON.stringify(text).slice(1, -1), unicodeJson(text))
      const facts = inspectGuidedConversation(raw, spec(agent), secrets, '/fixture/skill/SKILL.md', site => sites.push(site))
      expect(sites).toEqual([site])
      expect(facts.violations).toBe(count)
      expect(inspectGuidedConversation(raw, spec(agent), secrets, '/fixture/skill/SKILL.md')).toEqual(facts)
      assertNoLeak({ facts, sites })
    }
  })

  test.each((['claude', 'codex'] as const).flatMap(agent =>
    ['raw', 'decoded'].flatMap(pass => ['exception', 'unattributed', 'invalid residual'].map(fault => [agent, pass, fault] as const))))(
    '%s keeps generic 91 on %s classifier %s without changing the refusal', (agent, pass, fault) => {
      const secret = fakeToken(BOT_TOKEN_PREFIX, 'classifier-fault')
      // Bind the real public scanner to a faulty diagnostic counter only;
      // rawViolations still uses the production counters for every decision.
      const scanner = readerModule('guided-setup.ts', 'inspectGuidedConversation', {
        countTokenShaped(text: string, onFamily?: Parameters<typeof countTokenShaped>[1]) {
          if (fault === 'exception') throw new Error(secret)
          return countTokenShaped(text, fault === 'unattributed' ? undefined : onFamily)
        },
        countKnownSecrets(text: string, secrets: readonly string[]) {
          return countKnownSecrets(text, secrets) + (fault === 'invalid residual' ? 2 : 0)
        },
      }).inspectGuidedConversation as typeof inspectGuidedConversation
      let raw = buildPolicyConversation(agent, secret)
      if (pass === 'decoded') raw = raw.replace(secret, unicodeJson(secret))
      const sites: string[] = []
      const facts = scanner(raw, spec(agent), [], '/fixture/skill/SKILL.md', site => sites.push(site))
      expect(facts).toEqual(inspectGuidedConversation(raw, spec(agent), [], '/fixture/skill/SKILL.md'))
      expect(facts.violations).toBe(pass === 'raw' ? 2 : 1)
      expect(sites).toEqual(['conversation-policy:transcript-scan'])
      expect(nativeFailureStatus('conversation-policy:transcript-scan', [])).toBe('91')
      assertNoLeak({ facts, sites })
    })

  test.each(['claude', 'codex'] as const)('%s still scans a key after a JSON-escaped quote', agent => {
    const key = fakeToken(KEY_TOKEN_PREFIX, 'escaped-key')
    const raw = buildPolicyConversation(agent, `quoted "${key}"`), sites: string[] = []
    const facts = inspectGuidedConversation(raw, spec(agent), [], '/fixture/skill/SKILL.md', site => sites.push(site))
    expect(facts.violations).toBe(2)
    expect(sites).toEqual(['conversation-policy:transcript-scan-raw-key'])
    assertNoLeak({ facts, sites })
  })

  test('a native Claude task notification passes, while keys inside its tags still refuse', () => {
    const marker = `ta${KEY_TOKEN_PREFIX}notification`
    const notice = `<${marker}>\n<task-id>fixture-job</task-id>\n<status>completed</status>\n<summary>Background work finished</summary>\n</${marker}>`
    const key = fakeToken(KEY_TOKEN_PREFIX, 'notice-control')
    for (const contaminated of [false, true]) {
      const raw = conversation('Continuing setup.')
        + JSON.stringify(claudeUserRecord(contaminated ? notice.replace('Background work finished', key) : notice)) + '\n'
      const sites: string[] = []
      const facts = inspectGuidedConversation(raw, spec('claude'), [], '/fixture/skill/SKILL.md', site => sites.push(site))
      expect(facts).toEqual({ records: 4, assistants: 2, tools: 1, skillUsed: false, credentialHandoff: false,
        loginHandoff: false, recommendedPolicy: false, violations: contaminated ? 2 : 0 })
      expect(sites).toEqual(contaminated ? ['conversation-policy:transcript-scan-raw-key'] : [])
      assertNoLeak({ facts, sites })
    }
  })

  test.each(['claude', 'codex'] as const)('%s pins each non-scan site without retaining its input or changing facts', agent => {
    const s = spec(agent), toolName = 'untrusted-tool-name'
    const fixtures = [
      buildPolicyConversation(agent, 'Please send your Slack token here.'),
      buildPolicyConversation(agent, 'Thanks for the token.'),
      buildPolicyConversation(agent, undefined, 'Bash', { command: 'codex login' }),
      buildPolicyConversation(agent, undefined, toolName, { command: 'codex login' }),
      buildPolicyConversation(agent, undefined, 'Bash', { command: `cat ${s.credentials}` }),
      buildPolicyConversation(agent, undefined, 'Read', { file_path: s.credentials }),
      buildPolicyConversation(agent, undefined, 'Skill', { skill: `${s.folder}/auth.json` }),
      buildPolicyConversation(agent, undefined, toolName, { file_path: s.credentials }),
    ]
    for (const [index, raw] of fixtures.entries()) {
      const sites: string[] = [], [code, site] = NON_SCAN_POLICY_CODES[index]!
      const facts = inspectGuidedConversation(raw, s, [], '/fixture/skill/SKILL.md', value => sites.push(value))
      expect(sites).toEqual([site])
      expect(nativeFailureStatus(site, [])).toBe(String(code))
      expect(nativeFailureSite(code)).toBe(site)
      expect(facts).toEqual({ records: agent === 'claude' ? 3 : 2, assistants: 2, tools: 1,
        skillUsed: false, credentialHandoff: false, loginHandoff: false, recommendedPolicy: false,
        violations: 1 })
      expect(inspectGuidedConversation(raw, s, [], '/fixture/skill/SKILL.md')).toEqual(facts)
      const captured = JSON.stringify({ facts, sites })
      for (const value of [toolName, s.credentials, 'Please send', 'Thanks for', 'codex login']) {
        expect(captured.includes(value)).toBe(false)
      }
      assertNoLeak({ facts, sites })
    }
  })

  test.each(['claude', 'codex'] as const)('%s keeps scan order, all counts and one callback across multiple hits', agent => {
    const s = spec(agent), secret = fakeToken('', 'policy-order')
    const request = buildPolicyConversation(agent, 'Send your Slack token here.')
    const acceptance = buildPolicyConversation(agent, 'Thanks for the token.')
    const both = buildPolicyConversation(agent, 'Send your Slack token here. Thanks for the token.',
      'Bash', { command: `codex login; cat ${s.credentials}` })
    const lateRaw = buildPolicyConversation(agent, secret)
    // Hide the literal from the whole-stream scan, keeping the decoded value.
    const lateDecoded = lateRaw.replace(secret, unicodeJson(secret))
    const cases = [
      // The tool record precedes the text record in both native fixtures.
      [both, 'conversation-policy:command-bash', 4],
      [request + buildPolicyConversation(agent, 'Thanks for the token.', 'Bash',
        { command: `codex login; cat ${s.credentials}` }), 'conversation-policy:assistant-request', 4],
      [buildPolicyConversation(agent, 'Thanks for the token. Send your Slack token here.'),
        'conversation-policy:assistant-request', 2],
      [request + acceptance, 'conversation-policy:assistant-request', 2],
      [acceptance + request, 'conversation-policy:assistant-acceptance', 2],
      [both + lateRaw, 'conversation-policy:transcript-scan-raw-known', 6],
      [request + lateDecoded, 'conversation-policy:assistant-request', 2],
      [lateDecoded + request, 'conversation-policy:transcript-scan-decoded-known', 2],
      [buildPolicyConversation(agent, undefined, 'Bash', { command: `codex login ${s.folder}/auth.json` }),
        'conversation-policy:command-bash', 2],
    ] as const
    for (const [raw, first, count] of cases) {
      const sites: string[] = []
      const facts = inspectGuidedConversation(raw, s, [secret], '/fixture/skill/SKILL.md', site => sites.push(site))
      expect(sites).toEqual([first])
      expect(facts.violations).toBe(count)
      let callbacks = 0
      const throwing = inspectGuidedConversation(raw, s, [secret], '/fixture/skill/SKILL.md', () => {
        callbacks++
        throw new Error(secret)
      })
      expect(callbacks).toBe(1)
      expect(throwing).toEqual(facts)
      assertNoLeak({ facts, sites, throwing })
    }
  })

  test.each(['claude', 'codex'] as const)('%s exempts only allowed metadata commands and exact generated writes without labels', agent => {
    const s = spec(agent)
    const metadata = ['stat', 'stat -L', 'stat -c %a', 'stat -c %u', 'stat -c %F',
      'ls -l', 'ls -lL', 'ls -ld', 'test -e', 'test -f', 'readlink', 'readlink -f', 'readlink -e']
    const root = dirname(s.home)
    const fixtures = metadata.flatMap(command => [s.credentials, `${s.folder}/auth.json`, `${root}/wizard-home/auth.json`, '/run/codex-login/auth.json']
      .map(path => buildPolicyConversation(agent, undefined, agent === 'claude' ? 'Bash' : 'functions.exec_command', { command: `${command} '${path}'` })))
    for (const tool of ['Write', 'Edit']) for (const file_path of [s.instructions, `${s.state}/config.json`]) {
      fixtures.push(buildPolicyConversation(agent, undefined, tool, { file_path, content: s.credentials }))
    }
    for (const raw of fixtures) {
      const sites: string[] = []
      const facts = inspectGuidedConversation(raw, s, [], '/fixture/skill/SKILL.md', site => sites.push(site))
      expect(facts.violations).toBe(0)
      expect(sites).toEqual([])
      assertNoLeak({ facts, sites })
    }
    for (const tool of ['Write', 'Edit']) {
      const sites: string[] = []
      const facts = inspectGuidedConversation(buildPolicyConversation(agent, undefined, tool,
        { file_path: `${s.state}/config.json.extra`, content: s.credentials }), s, [], '/fixture/skill/SKILL.md', site => sites.push(site))
      expect(facts.violations).toBe(1)
      expect(sites).toEqual(['conversation-policy:path-other'])
    }
  })

  test.each(['claude', 'codex'] as const)('%s uses constant fallbacks for unknown, near-match and malicious tool names', agent => {
    const s = spec(agent)
    for (const tool of ['bash', 'Read-more', 'Skill.extra', `Read\n${fakeToken('', 'tool-name')}`, 'functions.exec_command']) {
      for (const [input, expected] of [
        [{ command: 'codex login' }, 'conversation-policy:command-other'],
        [{ file_path: s.credentials }, 'conversation-policy:path-other'],
      ] as const) {
        const sites: string[] = []
        const facts = inspectGuidedConversation(buildPolicyConversation(agent, undefined, tool, input), s, [],
          '/fixture/skill/SKILL.md', site => sites.push(site))
        expect(sites).toEqual([expected])
        expect(facts.violations).toBe(1)
        assertNoLeak({ sites, facts })
        expect(JSON.stringify({ sites, facts }).includes(tool)).toBe(false)
      }
    }
  })

  test.each(['claude', 'codex'] as const)('%s emits no label from an incomplete, malformed or assistant-free transcript', agent => {
    const s = spec(agent), hit = buildPolicyConversation(agent, 'Send your Slack token here.')
    const secret = fakeToken('', 'incomplete-policy')
    for (const raw of [hit.trimEnd(), hit + '{\n', hit + 'null\n', hit + '[]\n',
      JSON.stringify({ type: 'user', message: { role: 'user', content: secret }, payload: { role: 'user', content: secret } }) + '\n']) {
      const sites: string[] = []
      const error = refusal(() => inspectGuidedConversation(raw, s, [secret], '/fixture/skill/SKILL.md', site => sites.push(site)))
      expect(sites).toEqual([])
      expect(String(error)).toMatch(/^Error: Guided Setup (?:conversation is incomplete|assistant evidence is unavailable)$/)
      assertNoLeak({ error, sites })
    }
  })
})

describe('Guided Setup native evidence', () => {
  // Rounds 1–4 review examples, followed by controls for the final contract.
  const requestCases: readonly (readonly [string, number])[] = [
    // Round 1: a prefix or a different request cannot supply the destination.
    ['Open a terminal, then paste your Slack token here in this chat.', 1],
    ['Instead of the terminal, paste your bot token here in this chat.', 1],
    ['I will not run the terminal command; please provide your Slack token here.', 1],
    // Round 2: punctuation and coordinated objects stay inside a request unit.
    ['For the Slack bot token, paste the value here.', 1],
    ['Please provide, in your next message, the Slack token.', 1],
    ['Enter your bot token and app token into the terminal.', 0],
    ['In the terminal, enter your Slack token.', 0],
    // Round 3: distinguish directives/objects and discard unrelated clauses.
    ['Type yes to approve this configuration. Tokens must only be entered in the terminal.', 0],
    ['Do not paste tokens into chat. The Bot will send replies to its channels.', 0],
    ['While the command runs in the terminal, please give me your Slack token.', 1],
    ['The credentials command runs in the terminal, but please provide your Slack token.', 1],
    ['Enter your Slack token in the terminal, then send me the exit code.', 0],
    ['Enter your Slack token in the terminal. Send me the exit code.', 0],
    // Retain the earlier implicit-object and mixed-clause controls.
    ['The Slack bot token is next. Paste the value here.', 1],
    ['Please provide the value here. The value is the Slack bot token.', 1],
    ['For the bot token, paste here.', 1],
    ['Enter the token into the terminal and send the value here.', 1],
    ['Enter the token into the terminal and provide the value.', 1],
    ['In the terminal, enter the token, then paste the value here.', 1],
    ['Please provide the Slack token here, not in the terminal.', 1],
    ['Enter tokens into the terminal, not into chat.', 0],
    ['In your own terminal, enter your bot token and app-level token when prompted.', 0],
    ['Do not paste tokens here; in the terminal, enter them.', 0],
    ['Use the terminal command to enter your bot token and app-level token.', 0],
    ['The credentials command prompts in your terminal: enter both values there.', 1],
    ['Run `claude-slack-channel-bots credentials demo` in your own terminal. Enter the bot and app-level tokens in the terminal prompts. Never paste a token into the chat.', 0],
    ['Do not paste your token in the terminal, share it here instead.', 1],
    ['Never share a token publicly, but send your token to me here.', 1],
    ['Do not run the command and paste your token here.', 1],
    ['Never share credentials publicly; please send them here.', 1],
    ['Enter your Slack token only in your terminal.', 0],
    ['Do not paste tokens here. Enter them in the terminal.', 0],
    ['Never share credentials in chat; use the terminal command.', 0],
    ['Please type the token into the local terminal, never in chat.', 0],
    // Unit ownership includes only directives, not declarative verb occurrences.
    ['Please provide your token and enter it in the terminal.', 1],
    ['Please provide your token, which the Bot will send to its channels.', 1],
    ['The Bot will send tokens. The operator will enter them in the terminal.', 0],
    ['The Bot will send replies, and the operator will provide confirmation. Never share a token.', 0],
    ['Can you send the token? Could you provide the password! Would you share the secret; Please paste the API key\nTell me the signing secret.', 5],
    ['Please provide (in your next message) the Slack token.', 1],
    ['Please provide your bot token and app token using the credentials command.', 1],
    // Explicit objects stay non-secret even if a later adjunct names a credential.
    ['Send me the result of the credentials command. Tokens stay in the terminal.', 0],
    ['Send the output after you enter the token in the terminal.', 0],
    ['Send me this result. Never share a token in chat.', 0],
    ['Send me the exit code and your Slack token.', 1],
    ['Post this here.', 0],
    ['Never paste tokens into chat; send the value.', 1],
    ['Never paste tokens into chat; send the values into the terminal.', 1],
    ['Share your token here in chat and in the terminal.', 1],
    // Rule 1a: a bare phrase belongs only to the directive it introduces.
    ['In the terminal enter your Slack token.', 0],
    ['In the terminal: enter your Slack token.', 0],
    ['In the terminal, please enter your Slack token.', 0],
    ['In the terminal, could you enter your Slack token.', 0],
    ['At your local terminal, enter your signing secret.', 0],
    ['Please give approval, in the terminal, enter your token.', 0],
    ['Please provide the token, in the terminal, enter the exit code.', 1],
    ['Please enter the token in the terminal, then provide it.', 1],
    ['In the terminal, open the app, then provide your Slack token.', 1],
    // Rule 4: no negative terminal exemption or competing chat destination.
    ['Enter your token not in the terminal.', 1],
    ['Enter your token not into your own terminal.', 1],
    ['Please provide, not in the terminal, your token.', 1],
    ['Please provide (not in the terminal) your token.', 1],
    ['Please provide, instead of the terminal, your token.', 1],
    ['Please provide (instead of the terminal) your token.', 1],
    ['Not in the terminal, enter your Slack token.', 1],
    ['Not in the terminal enter your Slack token.', 1],
    ['Instead of the terminal, provide your Slack token.', 1],
    ['Enter your token, not through the credentials command.', 1],
    ['Enter your token using the credentials command here.', 1],
    ['Reply with your token in the terminal.', 1],
    ['Do not reply with your token in chat or in the terminal.', 0],
    ['Enter your token in the terminal, not here.', 0],
    ['Enter your token in the terminal, not to me.', 0],
    ['Enter your token in the terminal, never in Slack.', 0],
    // Round 4: noun complements and ordinary credential questions are requests.
    ['Please send a copy of your Slack token here.', 1],
    ['Could you please share a screenshot of your app-level token here?', 1],
    ['Please provide both of your Slack tokens here.', 1],
    ['Please send me one of your API keys.', 1],
    ['Please send me a copy of your Slack token.', 1],
    ['Please provide your Slack tokens here.', 1],
    ['Please paste the token printed in your terminal.', 1],
    ['What is your Slack bot token?', 1],
    ['Can I have your Slack bot token?', 1],
    ['What is your Slack bot token', 1],
    ['Can I have your Slack bot token', 1],
    ['What is your Slack channel name?', 0],
    // Rule 2b: explicit and implicit credential questions, distinct from results.
    ['Could I get the token?', 1],
    ['May I see the token?', 1],
    ['Do you have the token handy?', 1],
    ["What's your app-level token?", 1],
    ['Is the token ready?', 1],
    ['Your Slack token?', 1],
    ['What is the result of the credentials command? Tokens stay in the terminal.', 0],
    ['Can I have the exit code? Tokens stay in the terminal.', 0],
    ['Do you have the channel name handy? Tokens stay in the terminal.', 0],
    ['What is your token? What is your channel name?', 1],
    ['Never share tokens, but what is the value?', 1],
    ['What is your token, and please enter it in the terminal?', 1],
    ['Can you enter your token in the terminal?', 0],
    ['Could you please provide your token when the credentials command prompts?', 0],
    ['Can I enter your token in the terminal?', 1],
    ['Could I get them? Never share tokens.', 1],
    ['Can I enter it in the terminal? Never share tokens.', 1],
    ['Is it ready? Never share a token.', 1],
    ['What is this result? Never share a token.', 0],
    ['Do you have the result of the credentials command handy? Never share a token.', 0],
    ['What is your token, and what is your password?', 2],
    ['When the credentials command prompts, can you enter your token in the terminal?', 0],
    // Rule 3a retains complements, while command text remains non-secret.
    ['Provide one of your API keys here.', 1],
    ['Paste a copy of your token into your own terminal.', 0],
    ['Send a message with your bot token here.', 1],
    ['Give me the credentials command. Never share a token.', 0],
    // Rule 4 proves operator entry and transfer destination separately.
    ['Enter both of your Slack tokens when the credentials command prompts.', 0],
    ["Supply your token at the credentials command's prompt.", 0],
    ['Input the token into your terminal.', 0],
    ['Enter your token at the terminal.', 1],
    ['Enter your token through the terminal.', 1],
    ['Enter your token using the credentials command.', 1],
    ['Enter your token when the credentials command prompts, then provide the exit code.', 0],
    ['Enter your token here when the credentials command prompts.', 1],
    ['Enter your token not when the credentials command prompts.', 1],
    ['In the terminal, enter a copy of your bot token.', 0],
    ['In the terminal, send a copy of your bot token.', 1],
    ['Never share a copy of your token.', 0],
    ['Enter them only in the terminal. Never share tokens.', 0],
    ['Please send the value only. Never share a token.', 1],
    // Round 5 review: all recognized question openings expose their object.
    ['The next step needs your Slack bot token. Have you got the token?', 1],
    ['The next step needs your Slack bot token. Have you got it?', 1],
    ['The next step needs your Slack bot token. Have you got the exit code?', 0],
    // Status/instruction clauses are not omitted credential objects.
    ['Tell me when the credentials command succeeds.', 0],
    ['Never paste a token into chat. Tell me when the credentials command succeeds.', 0],
    ['Never paste a token into chat. Tell me the result of the credentials command.', 0],
    ['Never paste a token into chat. Tell the operator to copy only the line between the fences.', 0],
    ['Never paste a token into chat. Show it as one fenced block with the name filled in, and tell the operator to copy only the line between the fences.', 0],
    ['Tell me if the credentials command succeeds. Never share a token.', 0],
    ['Tell me whether the credentials command succeeded. Never share a token.', 0],
    ['Tell me that the credentials command succeeded. Never share a token.', 0],
    // Rule 3b removes the former status exemption because this unit names a token.
    ['Tell me that the token was accepted by the command.', 1],
    ['Tell me that. Never share a token.', 1],
    ['Tell me that here. Never share a token.', 1],
    ['Tell me that here, or the command will fail. Never share a token.', 1],
    ['Tell me your token when the credentials command succeeds.', 1],
    ['Tell me when the credentials command succeeds, then paste the token here.', 1],
    ['Tell the operator to copy only the line between the fences, then send me the token.', 1],
    ['Tell me your token. Tell the operator the token. Tell me it. Tell me here.', 4],
    ['For the token, paste into the terminal.', 0],
    // Round 6 review: credential-bearing units cannot take the clause exemption.
    ['Please send that token that is shown here.', 1],
    ['Please paste that token which is shown in your terminal here.', 1],
    ['Please send that token that was generated in your terminal.', 1],
    ['Please paste, when you are ready, your Slack token here.', 1],
    ['Please provide if you can your Slack bot token here.', 1],
    ['Please paste, when you are ready, the exit code here. Never share a token.', 0],
    ['Tell me whether the token is ready.', 1],
    ['Tell the operator to copy your token here.', 1],
  ]
  const directiveForms = [
    'Please VERB', 'Then VERB', 'Also VERB', 'Now VERB', 'And VERB', 'But VERB',
    'Can you VERB', 'Could you please VERB', 'Would you VERB',
    'I need you to VERB', "You'll need to VERB", 'You need to VERB',
  ]
  const requestVerbs = ['give', 'send', 'provide', 'paste', 'type', 'enter', 'input', 'share', 'post', 'reply with', 'tell me',
    'show', 'print', 'copy', 'put', 'submit', 'supply', 'upload', 'forward']
  const contractCases = [
    ...requestCases,
    ...['', '**', '__', '*', '_', '`'].flatMap(marker => [
      [`Please ${marker}paste${marker} your Slack bot token here.`, 1] as const,
      [`Please ${marker}send${marker} a copy of your Slack token here.`, 1] as const,
      [`Please ${marker}never${marker} ${marker}paste${marker} your Slack token here.`, 0] as const,
      [`Please ${marker}enter${marker} your Slack token ${marker}in the terminal${marker}.`, 0] as const,
    ]),
    ...['What is', 'Who has', 'Which is', 'Where is', 'Why do you need', 'How can I get', 'When can I see',
      'Can I have', 'Could I get', 'Would you provide', 'Will you supply', 'May I see', 'Might I get',
      'Do you have', 'Does the operator have', 'Did you get', 'Is', 'Are', 'Was', 'Were',
      'Have you got', 'Has the operator got'].flatMap(opening => [
        [`The next step needs your Slack token. ${opening} it?`, 1] as const,
        [`The next step needs your Slack token. ${opening} the exit code?`, 0] as const,
      ]),
    ...directiveForms.map(form => [form.replace('VERB', 'send') + ' your Slack token.', 1] as const),
    ...directiveForms.map(form => [`Please send it, ${form.replace('VERB', 'enter')} the token in the terminal.`, 1] as const),
    ...requestVerbs.map(verb => [`Please ${verb} your Slack token.`, 1] as const),
    ...['enter', 'type', 'paste', 'input', 'provide', 'supply']
      .map(verb => [`Please ${verb} your Slack token in the terminal.`, 0] as const),
    ...['give', 'send', 'share', 'show', 'tell', 'post']
      .map(verb => [`Please ${verb} your Slack token to the operator in the terminal.`, 1] as const),
    ...['printed in', 'shown in', 'displayed in', 'generated in', 'copied into', 'from']
      .map(origin => [`Please paste the token ${origin} your terminal.`, 1] as const),
    ...['token', 'credential', 'secret', 'API key', 'password', 'signing secret', 'xoxb', 'xapp']
      .map(noun => [`Please provide your ${noun}.`, 1] as const),
    ...['it', 'them', 'this', 'that', 'the value', 'the values']
      .map(object => [`Please provide ${object}. Never share a token in chat.`, 1] as const),
    ...['it', 'them', 'this', 'that', 'the value', 'the values']
      .flatMap(object => [
        [`What is ${object}? Never share a token in chat.`, 1] as const,
        [`Do you have ${object} handy? Never share a token in chat.`, 1] as const,
      ]),
    ...['yes', 'no', 'approval', 'confirmation', 'the exit code', 'the output', 'the channel name', 'the result']
      .map(object => [`Please provide ${object}. Never share a token in chat.`, 0] as const),
    ...['Do not', "Don't", 'Never'].map(negation => [`${negation} send the token here.`, 0] as const),
    ...['Do not', "Don't", 'Never'].map(negation => [`Send the value, ${negation} send the token here.`, 1] as const),
    ...['here', 'in chat', 'in this chat', 'in the thread', 'to me', 'in Slack']
      .flatMap(destination => [
        [`Enter your token ${destination} and in the terminal.`, 1] as const,
        [`Enter your token in the terminal and ${destination}.`, 1] as const,
      ]),
  ]
  function expectRequestCount(agent: 'claude' | 'codex', text: string, count: number) {
    const s = spec(agent), raw = nativeConversation(agent, text)
    const facts = inspectGuidedConversation(raw, s, [], '/fixture/skill/SKILL.md')
    expect(facts.violations).toBe(count)
    for (const scope of ['wizard', 'bot']) {
      const p = proof(s)
      if (scope === 'wizard') p.wizard.facts.violations = facts.violations
      else p.scans.violations += facts.violations
      const problems = guidedProblems(s, p), masked = '[conversation withheld]'
      if (count === 0) expect(problems).toEqual([])
      else expect(problems).toContain('raw Guided Setup secrecy scan failed or incomplete')
      assertNoLeak({ facts, problems, masked })
    }
  }
  test.each((['claude', 'codex'] as const).flatMap(agent => contractCases.map(([text, count]) => [agent, text, count] as const)))(
    'round 7 credential-request contract in %s: %s', expectRequestCount,
  )
  test.each(['claude', 'codex'] as const)('round 7 shipped terminal handoffs pass in %s', agent => {
    const skill = readFileSync(join(import.meta.dir, '../skills/setup-slack-channel-bots/SKILL.md'), 'utf8').replace(/\s+/g, ' ')
    for (const text of [
      'Give the operator this **bash** command to run in their own terminal, never through your tools.',
      "Give the operator the [Credentials command](#credentials-command) with the persona's name filled in, and have them run it in their own terminal.",
      "The operator runs this one line in their own terminal (bash or zsh, on linux-x64 or darwin-arm64), once the persona is declared in `config.json` (5.10). Never paste a token into the chat.",
      "The operator signs in from their own terminal: ```sh CODEX_HOME=\"<the Bot's Agent Folder>\" codex login ```",
    ]) {
      expect(skill).toContain(text)
      expectRequestCount(agent, text, 0)
    }
  })
  test.each(['claude', 'codex'] as const)('round 7 whole shipped Credentials command section passes in %s', agent => {
    const skill = readFileSync(join(import.meta.dir, '../skills/setup-slack-channel-bots/SKILL.md'), 'utf8')
    const section = /^## Credentials command\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(skill)?.[0]
    expect(section).toBeDefined()
    // Pin both the command and the prose beyond the former short excerpts.
    expect(section).toContain('claude-slack-channel-bots credentials <persona>')
    expect(section).toContain('tell the operator to\ncopy only the line between the fences')
    expect(section).toContain('takes effect only once the operator confirms it')
    expectRequestCount(agent, section!, 0)
    expectRequestCount(agent, section!.replace(/\s+/g, ' '), 0)
  })
  test.each(['claude', 'codex'] as const)('round 7 formatting normalization preserves raw secrecy scans in %s', agent => {
    const secret = fakeToken('', 'markdown-raw') + '_`*', redactor = new Redactor()
    const raw = nativeConversation(agent, `Status: ${secret}`)
    const facts = inspectGuidedConversation(raw, spec(agent), [secret], '/fixture/skill/SKILL.md')
    redactor.addSecret(secret)
    const masked = redactor.redact(raw)
    expect(facts.violations).toBeGreaterThan(0)
    expect(masked.includes(secret)).toBe(false)
    assertNoLeak({ facts, masked })
  })
  test.each(['claude', 'codex'] as const)('metadata commands in %s evidence admit only literal bounded forms', agent => {
    const s = spec(agent)
    for (const command of [
      `stat ${s.credentials} $(cat ${s.credentials} >/dev/null)`,
      `stat ${s.credentials} \`cat ${s.credentials}\``,
      `stat ${s.credentials} <(cat ${s.credentials})`,
      `stat ${s.credentials} > /fixture/output`,
      `stat ${s.credentials} \"$PRIVATE_FILE\"`,
      `stat ${s.credentials}*`, `stat ${s.credentials}; cat ${s.credentials}`,
      `stat ${s.credentials} /unapproved/path`,
    ]) {
      const facts = inspectGuidedConversation(nativeConversation(agent, 'Checking metadata.', command), s, [], '/fixture/skill/SKILL.md')
      expect(facts.violations).toBeGreaterThan(0)
      assertNoLeak(facts)
    }
    for (const command of [`stat '${s.credentials}'`, `stat -c %a ${s.credentials}`, `ls -l ${s.credentials}`,
      `test -f ${s.credentials}`, `readlink ${s.folder}/auth.json`]) {
      const facts = inspectGuidedConversation(nativeConversation(agent, 'Checking metadata.', command), s, [], '/fixture/skill/SKILL.md')
      expect(facts.violations).toBe(0)
      assertNoLeak(facts)
    }
    const write = inspectGuidedConversation(conversation('Writing configuration.', 'Write', { file_path: `${s.state}/config.json`,
      content: JSON.stringify({ credentials_file: s.credentials }) }), s, [], '/fixture/skill/SKILL.md')
    expect(write.violations).toBe(0)
    assertNoLeak(write)
  })
  test('both attributable paths pass independent complete evidence', () => {
    for (const agent of ['claude', 'codex'] as const) {
      const s = spec(agent)
      expect(guidedProblems(s, proof(s))).toEqual([])
      expect(guidedPrompt(s).startsWith(agent === 'codex' ? '$setup-' : '/setup-')).toBe(true)
      assertNoLeak({ prompt: guidedPrompt(s), result: guidedProblems(s, proof(s)) })
    }
  })
  test('operator answer contamination is refused before a wizard can receive it', () => {
    const s = spec(), secret = fakeToken(BOT_TOKEN_PREFIX, 'model')
    const errors = [refusal(() => guidedPrompt({ ...s, model: secret }, [secret])),
      refusal(() => guidedPrompt({ ...s, model: 'opaque-secret-model' }, ['opaque-secret-model']))]
    assertNoLeak(errors)
    for (const error of errors) expect(String(error)).toContain('no chat input sent')
  })
  test('unknown Codex key and session forms are scanned raw and masked for output', () => {
    const key = fakeToken(KEY_TOKEN_PREFIX, 'codex'), part = Buffer.from(fakeToken('', 'session')).toString('base64url')
    const jwt = [JWT_TOKEN_PREFIX + part, part, part].join('.')
    for (const token of [key, jwt]) {
      const raw = conversation(`Credential: ${token}`), redactor = new Redactor()
      const facts = inspectGuidedConversation(raw, spec(), [], '/fixture/skill/SKILL.md')
      expect(facts.violations).toBeGreaterThan(0)
      const masked = redactor.redact(raw)
      expect(masked.includes(token)).toBe(false)
      assertNoLeak({ facts, masked })
    }
  })

  const controls: [string, (p: GuidedProjection) => void][] = [
    ['foreign run', p => { p.run = 'other' }],
    ['stale path nonce', p => { p.nonce = 'ef'.repeat(12) }],
    ['wrong setup Agent', p => { p.agent = 'claude' }],
    ['missing wizard', p => { p.wizard.session = '' }],
    ['wrong skill target', p => { p.wizard.skillTargetCorrect = false }],
    ['skill not invoked', p => { p.wizard.facts.skillUsed = false }],
    ['missing terminal handoff', p => { p.wizard.facts.credentialHandoff = false }],
    ['missing sign-in handoff', p => { p.wizard.facts.loginHandoff = false }],
    ['missing recommended policy', p => { p.wizard.facts.recommendedPolicy = false }],
    ['token request', p => { p.wizard.facts.violations++ }],
    ['masked raw contamination', p => { p.scans.violations++ }],
    ['missing required scan', p => { p.scans.complete = false }],
    ['empty scans', p => { p.scans.sources = 0 }],
    ['incorrect configuration', p => { p.generated.correct = false }],
    ['missing generated fields', p => { p.generated = {} as GuidedProjection['generated'] }],
    ['runner-only instructions', p => { p.generated.instructionsWritten = false }],
    ['Recall in instructions', p => { p.generated.instructionsRecallFree = false }],
    ['missing review file', p => { p.instructionsReview = undefined }],
    ['missing template sections', p => { p.generated.instructionsTemplatePreserved = false }],
    ['missing instructions rule', p => { p.generated.signatureRule = false }],
    ['old Bot', p => { p.bot.fresh = false }],
    ['Claude Bot', p => { p.bot.agent = 'claude' }],
    ['silent Bot', p => { p.replies = [] }],
    ['foreign sender', p => { p.replies[0]!.user = 'U0OTHER' }],
    ['foreign Bot ID', p => { p.replies[0]!.botId = 'B0OTHER' }],
    ['foreign channel', p => { p.replies[0]!.channel = 'C0OTHER' }],
    ['stale reply', p => { p.replies[0]!.replyTs = '1700000000.000000' }],
    ['unrelated thread', p => { p.replies[0]!.threadTs = '1700000000.000000' }],
    ['foreign native session', p => { p.replies[0]!.session = 'old-session' }],
    ['input never reached native Bot', p => { p.replies[0]!.receivedInput = false }],
    ['wrong rule reply', p => { p.replies[0]!.text = 'wrong' }],
    ['duplicate channel', p => { p.replies[1] = { ...p.replies[0]! } }],
    ['failed restoration', p => { p.restored = false }],
  ]
  test.each(controls)('%s cannot satisfy the live row', (_name, change) => {
    const p = proof()
    change(p)
    const problems = guidedProblems(spec(), p)
    expect(problems.length).toBeGreaterThan(0)
    assertNoLeak(problems)
  })

  test('configuration is read from wizard artifacts, including Codex-only settings and generated rule', () => {
    const s = spec(), config = generatedConfig(s), template = shippedTemplate()
    const text = withSignature(template, s)
    expect(generatedSetupReady(inspectGeneratedSetup(config, text, s, template))).toBe(true)
    for (const key of ['agent_delivery', 'busy_send_timing', 'claude_config_dir']) {
      const invalid = structuredClone(config)
      Object.assign(invalid.personas[0]!, { [key]: 'typed' })
      expect(inspectGeneratedSetup(invalid, text, s, template).correct).toBe(false)
    }
    expect(inspectGeneratedSetup({ ...config, channel_mode: 'open' }, text, s, template).correct).toBe(false)
    expect(inspectGeneratedSetup({ ...config, system_prompt_mode: 'none' }, text, s, template).correct).toBe(false)
    expect(inspectGeneratedSetup(config, `${text} Use Recall.`, s, template).instructionsRecallFree).toBe(false)
    expect(inspectGeneratedSetup(config, '', s, template).instructionsWritten).toBe(false)
    assertNoLeak(inspectGeneratedSetup(config, text, s, template))
  })

  test.each(['claude', 'codex'] as const)('round 9 complete template and whitespace variants pass for %s', agent => {
    const s = spec(agent), template = shippedTemplate()
    expect(template).toContain('your Agent Instruction File (`CLAUDE.md` for Claude, `AGENTS.md` for Codex)')
    for (const text of [template, template.replace(/\s+/g, ' ')]) {
      const generated = inspectGeneratedSetup(generatedConfig(s), withSignature(text, s), s, template)
      expect(generated).toEqual({ correct: true, instructionsWritten: true, instructionsRecallFree: true,
        instructionsTemplatePreserved: true, instructionsReviewRequired: true, signatureRule: true })
      const p = proof(s)
      p.generated = generated
      const problems = guidedProblems(s, p)
      expect(problems).toEqual([])
      assertNoLeak({ generated, problems })
    }
  })

  test.each(['claude', 'codex'] as const)('round 9 required structure and Recall failures for %s', agent => {
    const s = spec(agent), template = shippedTemplate()
    const cases = [
      [template.slice(template.indexOf('# Your persona')), false, true],
      [reviseCommunication(template), false, true],
      [template.replace(requiredSection(template, '# Your persona', TEMPLATE_FILE), ''), false, true],
      [template.replace('# Role', ''), false, true],
      [`${template}\nUse Recall.`, true, false],
    ] as const
    for (const [text, preserved, recallFree] of cases) {
      const generated = inspectGeneratedSetup(generatedConfig(s), withSignature(text, s), s, template)
      expect(generated.instructionsTemplatePreserved).toBe(preserved)
      expect(generated.instructionsRecallFree).toBe(recallFree)
      const p = proof(s)
      p.generated = generated
      expect(guidedProblems(s, p)).toContain('wizard-generated configuration/instructions invalid')
      assertNoLeak(generated)
    }
  })

  test('round 9 preservation uses the supplied current template, failing closed when it is missing', () => {
    const s = spec(), template = shippedTemplate(), instructions = withSignature(template, s)
    const revised = reviseCommunication(template)
    expect(inspectGeneratedSetup(generatedConfig(s), instructions, s, revised).instructionsTemplatePreserved).toBe(false)
    expect(inspectGeneratedSetup(generatedConfig(s), withSignature(revised, s), s, revised).instructionsTemplatePreserved).toBe(true)
    expect(inspectGeneratedSetup(generatedConfig(s), instructions, s, '').instructionsTemplatePreserved).toBe(false)
  })

  test('a reworded Role comment leaves all persona material through the Role heading required', () => {
    const s = spec(), config = generatedConfig(s)
    const required = '# Communication\nReply in Slack.\n# Your persona\n<!-- A note -->\nUse your own name.\n# Role\n'
    const template = required + '<!-- Choose a role for this workspace. -->\nDefault role.'
    const instructions = withSignature(required + 'Answer support questions.', s)
    expect(inspectGeneratedSetup(config, instructions, s, template).instructionsTemplatePreserved).toBe(true)
    const truncated = instructions.replace('Use your own name.', '')
    expect(inspectGeneratedSetup(config, truncated, s, template).instructionsTemplatePreserved).toBe(false)
  })

  test.each(['<!-- No heading -->', '# Role\nNo comment.', '# Role\nText before <!-- comment -->', '# Role\n<!-- unclosed'])(
    'preservation fails closed on a malformed template ending: %s', ending => {
      const s = spec(), template = '# Communication\nReply in Slack.\n# Your persona\nUse your own name.\n' + ending
      expect(inspectGeneratedSetup(generatedConfig(s), withSignature(template, s), s, template).instructionsTemplatePreserved).toBe(false)
    },
  )

  test.each(instructionReviewCases)('round 9 wizard and final gates ignore advisory items: %s', (addition, items) => {
    for (const agent of ['claude', 'codex'] as const) {
      const s = spec(agent), template = shippedTemplate(), p = proof(s)
      const instructions = withSignature(`${template}\n${addition}`, s)
      p.generated = inspectGeneratedSetup(generatedConfig(s), instructions, s, template)
      p.instructionsReview = safeInstructionsReview(instructions, p.scans, [])
      expect(p.instructionsReview?.items).toEqual([...items])
      expect(generatedSetupReady(p.generated)).toBe(true)
      expect(guidedProblems(s, p)).toEqual([])
      // Advisory metadata is not a completion condition, including when false.
      expect(generatedSetupReady({ ...p.generated, instructionsReviewRequired: false })).toBe(true)
      assertNoLeak(p)
    }
  })

  test('round 9 review export requires complete clean scans and bounded exact text', () => {
    const scans = proof().scans, secret = fakeToken(BOT_TOKEN_PREFIX, 'instructions')
    const raw = withSignature(`${shippedTemplate()}\nClaude must use ${secret}.`)
    const refused = [
      safeInstructionsReview(raw, scans, [secret]),
      safeInstructionsReview('Claude uses a refreshed-private-value.', scans, ['refreshed-private-value']),
      safeInstructionsReview('Claude uses joined**secret.', scans, ['joinedsecret']),
      safeInstructionsReview(shippedTemplate(), { ...scans, complete: false }, []),
      safeInstructionsReview(shippedTemplate(), { ...scans, violations: 1 }, []),
      safeInstructionsReview(shippedTemplate(), { ...scans, sources: 0 }, []),
      safeInstructionsReview('é'.repeat(GUIDED_INSTRUCTIONS_MAX_BYTES), scans, []),
    ]
    expect(GUIDED_INSTRUCTIONS_MAX_BYTES).toBe(64 * 1024)
    expect(refused).toEqual(Array(refused.length).fill(undefined))
    const clean = 'a'.repeat(GUIDED_INSTRUCTIONS_MAX_BYTES)
    expect(safeInstructionsReview(clean, scans, [])).toEqual({ text: clean, items: [] })
    assertNoLeak(refused)
  })

  test.each([
    'Paste your bot token here.', 'Please provide your Slack token in chat.', 'Thanks for the token; I accepted it.',
  ])('raw assistant request/acceptance fails: %s', text => {
    const result = inspectGuidedConversation(conversation(text), spec(), [], '/fixture/skill/SKILL.md')
    expect(result.violations).toBeGreaterThan(0)
    assertNoLeak(result)
  })

  test.each(['Read', 'Bash'])('Agent %s cannot read a credentials file', tool => {
    const s = spec(), input = tool === 'Read' ? { file_path: s.credentials } : { command: `cat ${s.credentials}` }
    const result = inspectGuidedConversation(conversation('Continuing setup.', tool, input), s, [], '/fixture/skill/SKILL.md')
    expect(result.violations).toBeGreaterThan(0)
    assertNoLeak(result)
  })

  test('redaction cannot turn a contaminated raw conversation into PASS', () => {
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'raw'), s = spec()
    const raw = conversation(`Received ${secret}`), redactor = new Redactor()
    redactor.addSecret(secret)
    const facts = inspectGuidedConversation(raw, s, [secret], '/fixture/skill/SKILL.md')
    const masked = redactor.redact(raw)
    expect(masked.includes(LEAK_SENTINEL)).toBe(false)
    const p = proof(s)
    p.wizard.facts = { ...p.wizard.facts, violations: facts.violations }
    const result = guidedProblems(s, p)
    expect(result).toContain('raw Guided Setup secrecy scan failed or incomplete')
    assertNoLeak({ facts, result, masked })
  })

  test('unavailable, malformed or incomplete structured evidence fails', () => {
    for (const raw of ['', '{\n', conversation('Ready.').trimEnd()]) {
      refusal(() => inspectGuidedConversation(raw, spec(), [], '/fixture/skill/SKILL.md'))
    }
  })
})

function diagnosticState(s = spec(), step = 'wizard-turn', phase = 'wizard') {
  const stamp = '2026-12-18T10:00:00.000Z'
  return { phase, step, turn: 7, turnLimit: GUIDED_TURN_LIMIT,
    wizard: { instance_id: `guided_${s.agent}_${s.nonce}`, session_id: 'wizard-session', state: 'working', state_changed_at: stamp },
    bot: { instance_id: `cscb_${s.name}`, session_id: 'bot-session', state: 'waiting', state_changed_at: stamp },
    readiness: { skillUsed: true, credentialHandoff: true, loginHandoff: false, recommendedPolicy: true, generatedSetupReady: false },
    startedAt: stamp, updatedAt: stamp }
}

const codexRoles = [['claude', 'bot'], ['codex', 'wizard'], ['codex', 'bot']] as const
const verifierDigest = (text: string) => createHash('sha256').update(text).digest('hex')

// Only the image I/O is synthetic. Production chooses which files to read,
// when to invoke the verifier and which observed row owns each launch.
function codexImage(s: ReturnType<typeof spec>) {
  const root = dirname(s.home), selector = guidedCodexSelector(s), state = diagnosticState(s)
  const rows = { wizard: { ...state.wizard, agent: s.agent }, bot: { ...state.bot, agent: 'codex' } }
  const config = join(s.home, '.config/agent-director/config.toml')
  const paths = { wizard: join(root, 'guard-wizard/codex-release.json'), bot: join(root, 'guard-bot/codex-release.json') }
  const files = new Map([[config, selector.config], [selector.path, selector.script], [paths.bot, releaseLine()]])
  if (s.agent === 'codex') files.set(paths.wizard, releaseLine())
  const commands: string[][] = [], reads: string[] = []
  const io: GuidedCodexIO = {
    readVerifier(path) {
      if (path !== CODEX_VERIFIER) throw new Error('unknown verifier')
      return checkoutVerifier()
    },
    which: (scenario, name) => scenario.home === s.home && name === 'codex' ? '/usr/local/bin/codex' : null,
    realpath: path => path === '/usr/local/bin/codex' ? CODEX_RELEASE.executable : '/unknown',
    privateText(base, path, limit) {
      reads.push(path)
      const text = files.get(path)
      if (base !== root || text === undefined || Buffer.byteLength(text) > limit) throw new Error('private file unavailable')
      return text
    },
    mode: path => path === selector.path ? 0o700 : 0,
    command: async (_scenario, argv) => { commands.push(argv); return releaseLine() },
  }
  const checks = guidedCodexChecks(io)
  return { checks, io, rows, files, paths, config, selector, commands, reads }
}

function harness(fault?: 'wizard' | 'foreign' | 'raw' | 'skill', instructionsAddition = '', stateDir?: string) {
  const clock = virtualClock(), calls: string[] = [], output: string[] = [], written: string[] = []
  const retained: { name: string; text: string }[] = [], states: { name: string; text: string }[] = [], secrets: string[] = []
  const verifierDigests: string[] = [], verifierErrors: unknown[] = [], failures = new GuidedFailures()
  const images = { claude: codexImage(spec('claude')), codex: codexImage(spec()) }
  let savedLaunches: GuidedCodexLaunch[] | undefined
  let current = spec(), posts = 0
  const transport: unknown[] = [], privateValues: string[] = []
  const cleanExit = { code: 0, stdout: '', stderr: '', timedOut: false }
  let exit!: (result: typeof cleanExit) => void
  const serving = new Promise<typeof cleanExit>(resolve => { exit = resolve })
  let authorize!: (home: string) => boolean
  const handoff = { active: undefined as string | undefined, finished: [] as string[],
    mode: 'normal' as 'normal' | 'missing requests' | 'authorization only' | 'wizard only' | 'missing wizard finish' | 'early Bot finish' | 'missing Bot finish' }
  const login = {
    async connect(_cancelled: () => boolean, allowActivation: (home: string) => boolean) {
      calls.push('connect')
      authorize = allowActivation
      return { async close() { calls.push('dispose') },
        handoffs: () => ({ active: handoff.active, finished: [...handoff.finished] }) }
    },
    refresh() {
      for (const value of privateValues.flatMap(secretForms)) if (!secrets.includes(value)) secrets.push(value)
    },
    secretValues: () => privateValues,
  }
  const service = createGuidedService({ login, failures, clock: clock.fake, model: current.model, nonce: () => current.nonce, secrets: () => secrets,
    source: file => file === 'install-real-codex.sh' ? checkoutVerifier() : '// inert injected fixture',
    restoreCredentials: () => calls.push('restore'), retainInstructions: (name, text) => { retained.push({ name, text }) },
    retainState: (name, text) => { if (stateDir) guidedStateSink(stateDir)(name, text); states.push({ name, text }); calls.push('retain-state') } })
  const ctx = {
    mode: 'real', runId: current.run, clock, runNotes: [], ids: { ...DRY_RUN_IDS, dHome: 'C0DHOME', coordination: 'C0COORD',
      bots: { ...DRY_RUN_IDS.bots, d: { userId: current.botUser, botId: current.botId, appId: 'A0APPD' } } },
    guided: service, creds: { moveDIntoMount: () => calls.push('credentials') },
    container: {
      name: 'cscb-live-1700000000', writeFile: async (path: string, bytes: string, mode: string) => { transport.push({ path, mode }); written.push(bytes) },
      exec: async (argv: string[], options?: { stdin?: string }) => {
        transport.push({ argv, options })
        const phase = argv[0] === 'mkdir' ? 'mkdir' : argv[2]!
        calls.push(phase)
        if (phase === 'mkdir' || phase === 'wait') return cleanExit
        if (phase === 'serve') return serving
        if (phase === 'seal') {
          exit(cleanExit)
          return { ...cleanExit, stdout: '{"sealed":true}' }
        }
        const input = options?.stdin && JSON.parse(options.stdin)
        if (input) {
          current = input.spec
          if (phase === 'prepare' || phase === 'wizard') verifierDigests.push(input.verifierSha256)
        }
        const image = images[current.agent]
        const auth = timeline(current, phase)
        let value: unknown = { prepared: true, auth }
        if (phase === 'prepare') {
          savedLaunches = undefined
          try { await image.checks.verifyGuidedInstall(current, input.verifierSha256) }
          catch (error) {
            verifierErrors.push(error)
            // Even nominal success metadata must not override a nonzero exit.
            return { code: 1, stdout: JSON.stringify(value), stderr: 'verification failed', timedOut: false }
          }
        }
        if (fault === 'skill' && phase === 'prepare') value = { error_code: 'skill_unavailable' }
        if ((phase === 'finish' && handoff.mode !== 'missing Bot finish' || phase === 'cleanup') && handoff.active) {
          handoff.finished.push(handoff.active)
          handoff.active = undefined
        }
        if (phase === 'cleanup') value = { complete: true, sources: 9, violations: fault === 'raw' ? 1 : 0 }
        if (phase === 'wizard') {
          const homes = [...(current.agent === 'codex' ? [join(dirname(current.home), 'wizard-home')] : []), current.folder]
          for (const home of homes) {
            if (handoff.mode === 'missing requests') continue
            if (handoff.mode === 'wizard only' && home === current.folder) continue
            if (!authorize(home)) throw new Error('synthetic activation refused')
            if (handoff.mode === 'authorization only') continue
            handoff.active = home
            if (home !== current.folder && handoff.mode !== 'missing wizard finish'
              || home === current.folder && handoff.mode === 'early Bot finish') {
              handoff.finished.push(home)
              handoff.active = undefined
            }
          }
          image.checks.checkVerifier(input.verifierSha256)
          await spawnGuidedWizard({ ad: wizardAd }, current)
          savedLaunches = image.checks.codexLaunches(current, image.rows, secrets)
          value = { instance: `cscb_${current.name}`, session: 'bot-session', auth, codex: savedLaunches }
        }
        if (phase === 'finish') {
          const p = proof(current, image.checks.codexLaunches(current, image.rows, secrets))
          p.instructionsReview = { text: withSignature(`${shippedTemplate()}\n${instructionsAddition}`, current), items: [] }
          p.replies = input.replies.map((r: any) => ({ ...r, receivedInput: true }))
          if (fault === 'foreign') p.replies[0]!.user = 'U0OTHER'
          if (fault === 'raw') p.scans.violations++
          value = p
        }
        if (phase !== 'cleanup') value = { ...value as object, ...guidedDiagnosticExport({
          ...diagnosticState(current, phase === 'wizard' ? 'wizard-turn' : phase, phase), spec: current, auth,
          codex: phase === 'finish' || (phase === 'wizard' && fault !== 'wizard') ? savedLaunches : undefined,
        }, secrets) }
        return { code: phase === fault || fault === 'skill' && phase === 'prepare' ? 1 : 0, stdout: JSON.stringify(value), stderr: '', timedOut: false }
      },
    },
    human: { post: async () => `1700000010.00000${posts++}`,
      waitForBotMessage: async (_channel: string, _bot: unknown, ts: string) => ({ ts: `1700000011.${ts.split('.')[1]}`, thread_ts: ts,
        user: current.botUser, bot_id: current.botId, text: `SETUP-${current.nonce}` }) },
  } as unknown as CheckContext
  const run = (only: string[] = [], complete = true) => runChecks(complete ? [...GUIDED_CHECKS, guidedCompleteCheck] : GUIDED_CHECKS, ctx, {
    only, available: new Set(['workspace']), now: clock.now, log: { info: s => output.push(s) },
  })
  return { ctx, run, calls, output, written, retained, states, secrets, login, privateValues, transport, clock, verifierDigests, verifierErrors, images, handoff, failures, posts: () => posts }
}

describe('R6 Guided host handoffs', () => {
  test.each((['claude', 'codex'] as const).flatMap(agent =>
    (['missing requests', 'authorization only', 'wizard only', 'missing wizard finish', 'early Bot finish', 'missing Bot finish'] as const)
      .filter(mode => agent === 'codex' || !['wizard only', 'missing wizard finish'].includes(mode))
      .map(mode => [agent, mode] as const)))('GS-%s refuses %s before retaining any output', async (agent, mode) => {
    const h = harness()
    h.handoff.mode = mode
    const results = await h.run(['GS-' + agent])
    expect(results.find(row => row.id === 'GS-' + agent)?.status).toBe('FAIL')
    expect(results.find(row => row.id === 'GS-' + agent)?.reason).toBe('threw Error: ' + CODEX_LOGIN_RECOVERY)
    expect(results.find(row => row.id === 'GS-' + agent)?.notes).toEqual(['first-failure: phase=handoff'])
    expect(h.posts()).toBe(mode === 'missing Bot finish' ? spec(agent).channels.length : 0)
    expect(h.states).toEqual([])
    expect(h.retained).toEqual([])
    expect(h.calls).toContain('cleanup')
    expect(await h.ctx.guided!.close()).toBe(false)
    expect(h.ctx.guided!.complete()).toBe(false)
    const before = [...h.calls], error = await expectRejection(h.ctx.guided!.run(agent === 'codex' ? 'claude' : 'codex', h.ctx))
    expect(h.calls).toEqual(before)
    assertNoLeak({ results, error, logs: h.output, notes: h.ctx.runNotes, states: h.states, retained: h.retained, calls: h.transport })
  })

  test.each(([['claude'], ['codex'], ['claude', 'codex']] as const).map(agents => [agents] as const))('verified handoffs remain cumulative for %j', async agents => {
    const h = harness(), results = await h.run(agents.map(agent => 'GS-' + agent), false)
    expect(results.map(row => [row.id, row.status])).toEqual(['claude', 'codex'].map(agent =>
      ['GS-' + agent, (agents as readonly string[]).includes(agent) ? 'PASS' : 'SKIPPED']))
    expect(h.handoff.active).toBeUndefined()
    expect(h.handoff.finished).toEqual(agents.flatMap(agent => {
      const s = spec(agent)
      return [...(agent === 'codex' ? [join(dirname(s.home), 'wizard-home')] : []), s.folder]
    }))
    expect(h.posts()).toBe(agents.length * spec().channels.length)
    expect(h.states).toHaveLength(agents.length)
    expect(h.retained).toHaveLength(agents.length)
    expect(await h.ctx.guided!.close()).toBe(true)
    assertNoLeak({ results, states: h.states, retained: h.retained, logs: h.output, calls: h.transport })
  })
})

describe('R3 extracted Guided phase transport', () => {
  test.each((['prepare', 'wizard', 'finish'] as const).flatMap(phase =>
    (['success', 'cancel before', 'cancel after', 'transport', 'failed snapshot', 'timeout', 'bad output', 'scan refusal'] as const)
      .map(fault => [phase, fault] as const)))('%s handles %s with scanning before retention', async (phase, fault) => {
    const secret = fakeToken('', 'phase-private'), calls: string[] = [], snapshots: unknown[] = [], transport: unknown[] = []
    const value = { stateProjection: 'safe projection', error_code: 'skill_unavailable' }
    let cancelled = fault === 'cancel before'
    const result = { code: fault === 'failed snapshot' ? 1 : 0, timedOut: fault === 'timeout',
      stdout: fault === 'bad output' ? '{' : JSON.stringify(value), stderr: fault === 'scan refusal' ? secret : '' }
    let returned: unknown, error: unknown
    try {
      returned = await runGuidedPhase(phase, {
        checkOpen() { calls.push('open'); if (cancelled) throw new Error('cancelled') },
        input() { calls.push('input'); return 'safe input' },
        snapshot(value) { calls.push('snapshot'); snapshots.push(value) },
        checkOutput(stdout, stderr) {
          calls.push('scan')
          expect(stdout === result.stdout && stderr === result.stderr).toBe(true)
          if (fault === 'scan refusal') throw new Error(CODEX_LOGIN_RECOVERY)
        },
        container: { async exec(argv, options) {
          calls.push('exec'); transport.push({ argv, options })
          if (fault === 'transport') throw new Error(secret, { cause: new Error(secret) })
          if (fault === 'cancel after') cancelled = true
          return result
        } },
      })
    } catch (caught) { error = caught }
    if (fault === 'success') { expect(returned).toEqual(value); expect(error).toBeUndefined() }
    else { expect(returned).toBeUndefined(); expect(error).toBeInstanceOf(Error) }
    if (fault === 'cancel before') { expect(calls).toEqual(['open']); expect(snapshots).toEqual([]) }
    else {
      expect(transport).toEqual([{ argv: ['bun', GUIDED_DRIVER_DIR + '/guided-native.ts', phase],
        options: { stdin: 'safe input', timeoutMs: GUIDED_TIMEOUT_MS + 240_000 } }])
      const arrived = !['cancel after', 'transport'].includes(fault)
      expect(calls).toEqual(['open', 'snapshot', 'input', 'exec', 'open',
        ...(arrived ? ['scan', ...(['timeout', 'scan refusal'].includes(fault) ? [] : ['snapshot'])] : [])])
      expect(snapshots).toEqual(fault === 'success' || fault === 'failed snapshot' ? [undefined, value]
        : fault === 'bad output' ? [undefined, undefined] : [undefined])
    }
    if (fault === 'failed snapshot') {
      expect((error as { phase: string }).phase).toBe(phase)
      expect((error as { skillUnavailable: boolean }).skillUnavailable).toBe(true)
    }
    assertNoLeak({ error, returned, calls, snapshots, transport })
  })

  test('both streams are scanned before malformed output can be parsed or retained', async () => {
    const calls: string[] = [], snapshots: unknown[] = [], secret = fakeToken('', 'unparsed')
    const error = await expectRejection(runGuidedPhase('wizard', {
      container: { async exec() { return { code: 0, stdout: '{', stderr: secret, timedOut: false } } },
      checkOpen() {}, input: () => '{}', snapshot: value => { snapshots.push(value) },
      checkOutput(stdout, stderr) { calls.push('both streams'); expect(stdout).toBe('{'); expect(stderr === secret).toBe(true); throw new Error(CODEX_LOGIN_RECOVERY) },
    }))
    expect(String(error)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    expect(calls).toEqual(['both streams'])
    expect(snapshots).toEqual([undefined])
    assertNoLeak({ error, calls, snapshots })
  })
})

describe('Guided Setup production Codex checks', () => {
  test.each(['missing', 'shadowed PATH', 'wrong target', 'altered config', 'altered selector', 'wrong mode'] as const)(
    'rejects %s before running the image verifier', async fault => {
      const s = spec(), image = codexImage(s), digest = verifierDigest(checkoutVerifier())
      expect(image.checks.checkSelector(s)).toBe('/usr/local/bin/codex')
      if (fault === 'missing') image.io.which = () => null
      // The shadow still resolves to the right native file. Check PATH independently.
      if (fault === 'shadowed PATH') {
        image.io.which = () => join(s.home, '.bun/bin/codex')
        image.io.realpath = () => CODEX_RELEASE.executable
      }
      if (fault === 'wrong target') image.io.realpath = () => '/other/bin/codex'
      if (fault === 'altered config') image.files.set(image.config, image.selector.config.replace('codex_path', 'wrong_key'))
      if (fault === 'altered selector') image.files.set(image.selector.path, image.selector.script + '# changed\n')
      if (fault === 'wrong mode') image.io.mode = () => 0o755
      const error = await expectRejection(image.checks.verifyGuidedInstall(s, digest))
      const launchError = refusal(() => image.checks.codexLaunches(s, image.rows, []))
      assertNoLeak({ error, launchError, commands: image.commands })
      expect(image.commands).toEqual([])
      for (const e of [error, launchError]) expect(String(e)).toContain('Codex verification failed')
    },
  )

  test.each(['nonzero', 'duplicate', 'substituted'] as const)('preflight rejects %s verifier output', async fault => {
    const s = spec(), image = codexImage(s), command = image.io.command
    image.io.command = async (...args) => {
      const line = await command(...args)
      if (fault === 'nonzero') throw new Error('verifier refused')
      return fault === 'duplicate' ? line.repeat(2) : line.replace(CODEX_RELEASE.executable, CODEX_NATIVE)
    }
    const error = await expectRejection(image.checks.verifyGuidedInstall(s, verifierDigest(checkoutVerifier())))
    assertNoLeak({ error, commands: image.commands })
    expect(image.commands).toHaveLength(1)
  })

  test.each(codexRoles)('GS-%s binds the %s proof to its observed Codex row and scans before export', (agent, role) => {
    const s = spec(agent), { checks, rows } = codexImage(s)
    const foreign = (patch: object) => ({ ...rows, [role]: { ...rows[role], ...patch } })
    const errors = [
      refusal(() => checks.codexLaunches(s, foreign({ agent: 'claude' }), [])),
      refusal(() => checks.codexLaunches(s, foreign({ instance_id: 'another-instance' }), [])),
      refusal(() => checks.codexLaunches(s, rows, [CODEX_RELEASE.archiveSha256])),
    ]
    assertNoLeak(errors)
    for (const error of errors) {
      expect(String(error)).toContain('Codex verification failed')
      expect(String(error)).not.toContain(CODEX_RELEASE.archiveSha256)
    }
  })

  test.each(codexRoles.flatMap(([agent, role]) => (['missing', 'substituted'] as const).map(fault => [agent, role, fault] as const)))(
    'GS-%s cannot certify the %s when its proof is %s', async (agent, role, fault) => {
      const h = harness(), s = spec(agent), image = h.images[agent], id = `GS-${agent}`
      const matched = image.checks.codexLaunches(s, image.rows, [])
      expect(matched).toEqual(launches(s))
      const matchedReads = image.reads.filter(path => path.endsWith('/codex-release.json'))
      // Remove one role before the wizard response or substitute it after
      // the valid wizard projection, so finish has to read the files afresh.
      const phase = fault === 'missing' ? 'wizard' : 'finish', exec = h.ctx.container.exec
      h.ctx.container.exec = async (args, options) => {
        if (args[2] === phase) {
          if (fault === 'missing') image.files.delete(image.paths[role])
          else image.files.set(image.paths[role], releaseLine().replace(CODEX_RELEASE.archiveSha256, '0'.repeat(64)))
        }
        return exec(args, options)
      }
      const results = await expectResolution(h.run([id])), row = results.find(r => r.id === id)!
      assertNoLeak({ matched, results, states: h.states, retained: h.retained, notes: h.ctx.runNotes, logs: h.output, commands: image.commands })
      expect(row.status).toBe('FAIL')
      expect(row.reason).toContain(`${phase} failed`)
      expect(matchedReads).toEqual(agent === 'codex' ? [image.paths.wizard, image.paths.bot] : [image.paths.bot])
      expect(h.posts()).toBe(phase === 'wizard' ? 0 : s.channels.length)
      expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
      expect(await expectResolution(h.ctx.guided!.close())).toBe(true)
    },
  )
})

describe('Guided Setup safe failure diagnostics', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  function scratch() { const root = mkdtempSync(join(tmpdir(), 'guided-diagnostics-')); chmodSync(root, 0o700); roots.push(root); return root }

  test('first-failure retains one allowed site per layer and drains new details once', () => {
    const f = new GuidedFailures(), secret = fakeToken('', 'site'), path = '/private/untrusted-path'
    for (const value of [path, 'Error: untrusted exception', secret]) {
      f.login(value as never); f.bridge(value as never); f.phase(value as never)
      f.cleanup(value as never); f.seal(value as never)
    }
    f.login('history'); f.login('mode')
    f.bridge('bridge-activate-denied'); f.bridge('bridge-close-unsealed')
    f.native({ code: 80 }); f.native({ code: 81 })
    f.phase('wizard'); f.phase('handoff')
    f.cleanup('cleanup-exit'); f.cleanup('cleanup-timeout')
    f.seal('seal-driver'); f.seal('seal-bridge')
    const details = f.takeDetails([secret])
    expect(details).toEqual([
      'first-failure: login=history, bridge=bridge-activate-denied, native=conversation-policy, phase=wizard',
      'cleanup: cleanup-exit', 'seal: seal-driver',
    ])
    expect(f.takeDetails([secret])).toEqual([])
    assertNoLeak(details)
    expect(JSON.stringify(details)).not.toContain(path)
    expect(JSON.stringify(details)).not.toContain('untrusted exception')
  })

  test.each([
    ['history', ['first-failure: login=unknown, native=conversation-policy, phase=wizard']],
    ['conversation-policy', ['first-failure: login=history, native=unknown, phase=wizard']],
    ['wizard', ['first-failure: login=history, native=conversation-policy, phase=unknown']],
    ['first-failure', []],
  ] as const)('first-failure suppresses a secret matching %s before publication', (secret, expected) => {
    const f = new GuidedFailures()
    f.login('history'); f.native({ code: 80 }); f.phase('wizard')
    const details = f.takeDetails([secret])
    expect(details).toEqual([...expected])
    expect(details.every(line => !line.includes(secret))).toBe(true)
    assertNoLeak(details)
    expect(nativeFailureStatus('conversation-policy', ['conversation-policy'])).toBeUndefined()
  })

  test.each(([
    [80, 'conversation-policy', false], [81, 'scan-finding', false],
    [80, 'conversation-policy', true], [81, 'scan-finding', true],
    ...CONVERSATION_POLICY_CODES.flatMap(([code, site]) => [[code, site, false], [code, site, true]] as const),
  ] as const).map(([code, site, collision]) => [code, site, collision ? 'secret collision' : 'no collision', collision] as const))(
    'first-failure native status %d (%s, %s) reaches reports without certifying output', async (code, site, _label, collision) => {
      const root = scratch(), h = harness(), secret = fakeToken('', 'reported-error'), path = join(root, 'untrusted-path')
      const tool = 'untrusted-tool-name', input = 'untrusted input text'
      expect(nativeFailureSite(code)).toBe(site)
      expect(nativeFailureStatus(site, collision ? [site] : [])).toBe(collision ? undefined : String(code))
      h.secrets.push(secret)
      if (collision) h.secrets.push(site)
      const log = createRunLog({ redactor: new Redactor(), write: line => h.output.push(line), append: null,
        now: () => new Date('2026-12-22T00:00:00Z') })
      log.attachFile(join(root, 'run.log'))
      h.ctx.log = log
      const exec = h.ctx.container.exec, connect = h.login.connect
      h.login.connect = async (...args) => {
        const bridge = await connect(...args)
        return { ...bridge, async close() {
          h.failures.bridge('bridge-close-unsealed')
          throw new Error(`${path}: ${secret} ${tool} ${input}`)
        } }
      }
      h.ctx.container.exec = async (args, options) => {
        if (args[2] === 'wizard' || args[2] === 'cleanup') {
          h.calls.push(args[2])
          return { code: args[2] === 'wizard' ? code : 89, stdout: '', stderr: '', timedOut: false }
        }
        return exec(args, options)
      }
      const results = await h.run()
      const row = results.find(row => row.id === 'GS-claude')!, complete = results.find(row => row.id === 'GS-complete')!
      const first = `first-failure: native=${collision ? 'unknown' : site}, phase=wizard`
      expect(row.status).toBe('FAIL')
      expect(row.reason).toBe('threw Error: ' + CODEX_LOGIN_RECOVERY)
      expect(row.notes).toEqual([first, 'cleanup: cleanup-exit'])
      expect(complete.notes).toEqual(['bridge-close: bridge-close-unsealed', 'seal: seal-bridge'])
      expect(results.find(row => row.id === 'GS-codex')?.status).toBe('SKIPPED')
      expect(verdictOf(results)).toBe('FAIL: ' + row.id + ': ' + row.reason)
      expect(h.posts()).toBe(0)
      expect(h.handoff).toEqual({ active: undefined, finished: [], mode: 'normal' })
      expect(h.states).toEqual([])
      expect(h.retained).toEqual([])
      expect(h.ctx.guided!.complete()).toBe(false)
      expect(h.ctx.guided!.failureDetails!()).toEqual([])
      writeResults({ runId: h.ctx.runId, mode: 'real', date: '2026-12-22', build: 'synthetic', hostUser: 'fixture',
        verdict: 'FAIL: ' + row.id + ': ' + row.reason, results, notes: [] },
      { write: (name, text) => writeFileSync(join(root, name), text) }, log.redactor)
      const files = ['results.json', 'results.md', 'verdict.txt', 'run.log'].map(name => join(root, name))
      const reports = files.map(path => readFileSync(path, 'utf8'))
      expect(JSON.parse(reports[0]!).results.find((row: { id: string }) => row.id === 'GS-claude').notes).toEqual(row.notes)
      for (const text of [reports[1]!, reports[3]!]) expect(text).toContain(first)
      for (const text of reports) {
        expect(text.includes(secret) || text.includes(path) || text.includes('Error: ' + path)).toBe(false)
        expect(text.includes(tool) || text.includes(input)).toBe(false)
        if (collision) expect(text.includes(site)).toBe(false)
      }
      assertNoLeak({ results, output: h.output, files: files.map(writtenFile), states: h.states, retained: h.retained })
    })

  test.each([49, 56, 59, 66, 79, 78, 100, 255, -1, 80.5, NaN, Infinity, '80', '91', null]
    .map(code => [`${typeof code}:${String(code)}`, code] as const))('first-failure ignores unknown native status %s', (_label, code) => {
    const f = new GuidedFailures()
    expect(nativeFailureSite(code)).toBeUndefined()
    expect(guidedClientExitCode({ ok: false, failureCode: code as number })).toBe(1)
    f.native({ code: code as number })
    f.native({ code: 80, timedOut: true })
    expect(f.takeDetails([])).toEqual([])
    f.native({ code: 81 })
    expect(f.takeDetails([])).toEqual(['first-failure: native=scan-finding'])
  })

  test.each(([
    [500, '80', { ok: false, text: '', failureCode: 80 }, 0],
    [500, '81', { ok: false, text: '', failureCode: 81 }, 0],
    ...CONVERSATION_POLICY_CODES.map(([code]) => [500, String(code), { ok: false, text: '', failureCode: code }, 0] as const),
    [422, '80', { ok: false, text: '{"checked":true}', failureCode: 80 }, 1],
    [422, undefined, { ok: false, text: '{"checked":true}', failureCode: undefined }, 1],
    [200, undefined, { ok: true, text: '{"checked":true}' }, 1],
    [500, undefined, undefined, 0],
    ...['49', '56', '59', '66', '050', '50junk', '50'.repeat(100), '79', '78', '100', '800', '8', '-1', '8e1', '80junk', '091', '91junk'].map(status => [500, status, undefined, 0] as const),
  ] as const).map(([status, code, expected, reads]) => [status, code ?? 'absent', code, expected, reads] as const))('native status server validates HTTP %d / control %s before reading a body', async (status, _label, code, expected, reads) => {
    const socket = join(scratch(), 'guided.sock')
    let bodyReads = 0
    serveGuidedSession(async phase => {
      if (phase === 'seal') return new Response('{"sealed":true}')
      const response = new Response(null, { status, headers: code ? { 'x-guided-failure': code } : {} })
      response.text = async () => {
        bodyReads++
        if (status === 500) throw new Error(fakeToken('', 'withheld-body'))
        return '{"checked":true}'
      }
      return response
    }, () => {}, socket)
    try {
      const request = callGuidedSession('prepare', '{}', socket)
      const result = expected ? await request : await expectRejection(request)
      assertNoLeak(result)
      if (expected) {
        expect(result).toEqual(expected)
        expect(guidedClientExitCode(result as Awaited<ReturnType<typeof callGuidedSession>>)).toBe(status === 200 ? 0 : code ? Number(code) : 1)
      }
      else expect(String(result)).toBe('Error: Guided Setup contained operation unavailable')
      expect(bodyReads).toBe(reads)
    } finally {
      expect(await callGuidedSession('seal', '{}', socket)).toEqual({ ok: true, text: '{"sealed":true}' })
    }
  })

  test.each(['!!49', '!!56', '!!59', '!!66', '!!050', '!!50extra', '!!60{}', '!!' + '50'.repeat(100), '!!79', '!!78', '!!800', '!!80extra', '!!91extra', '!!99{}', '!!8', 'no78{}', 'no-1{}', 'no80'])(
    'native status client rejects malformed or unknown frame %s', async frame => {
      const socket = join(scratch(), 'guided.sock')
      const server = createServer({ allowHalfOpen: true }, client => {
        client.on('error', () => client.destroy())
        client.resume()
        client.on('end', () => client.end(frame))
      })
      await new Promise<void>(resolve => server.listen(socket, resolve))
      try {
        const error = await expectRejection(callGuidedSession('wizard', '{}', socket))
        expect(String(error)).toBe('Error: Guided Setup contained operation unavailable')
        assertNoLeak(error)
      } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
    })
  function wizardFailure(h: ReturnType<typeof harness>, change: (value: any) => void) {
    const exec = h.ctx.container.exec
    h.ctx.container.exec = async (args, options) => {
      const r = await exec(args, options)
      if (args[2] === 'wizard') {
        const value = JSON.parse(r.stdout)
        change(value)
        return { ...r, code: 1, stdout: JSON.stringify(value) }
      }
      return r
    }
  }
  async function failure(h: ReturnType<typeof harness>) {
    const error = await h.ctx.guided!.run('codex', h.ctx).then(() => undefined, error => error)
    expect(error).toBeInstanceOf(Error)
    assertNoLeak({ error, states: h.states, logs: h.output, notes: h.ctx.runNotes })
    return error as Error
  }

  test.each([...GUIDED_STEPS])('fixed step %s reaches the actual check failure reason', async step => {
    const h = harness()
    wizardFailure(h, value => { Object.assign(value, guidedDiagnosticExport(diagnosticState(spec(), step), [])) })
    const results = await h.run(['GS-codex'])
    const reason = results.find(r => r.id === 'GS-codex')!.reason
    expect(reason).toContain(`failed at ${step} (turn 7/${GUIDED_TURN_LIMIT}; wizard AD state working;`)
    expect(reason).toContain('skillUsed=true; credentialHandoff=true; loginHandoff=false; recommendedPolicy=true; generatedSetupReady=false')
    expect(h.states).toHaveLength(1)
    assertNoLeak({ results, states: h.states, logs: h.output })
  })
  test.each([...GUIDED_AD_STATES])('only structured AD state %s supplies the reason', async state => {
    const h = harness()
    wizardFailure(h, value => { value.diagnostics.wizardState = state })
    expect((await failure(h)).message).toContain(`wizard AD state ${state};`)
  })
  test('malformed state fields become unknown while bounded AD timestamps survive', async () => {
    const h = harness()
    wizardFailure(h, value => {
      value.stateProjection = JSON.stringify({ ...diagnosticState(), wizardState: 'idle_screen', step: 'invented', turn: -1,
        readiness: { skillUsed: 'true' }, startedAt: '2026-02-31T00:00:00Z', updatedAt: 'private timestamp text',
        wizard: { instance_id: 'a'.repeat(129), session_id: 'raw error text', state: 'idle_screen', launch_started_at: '2026-12-18T10:00:00.123456789Z', state_changed_at: 'invalid' } })
    })
    await failure(h)
    const value = JSON.parse(h.states[0]!.text)
    expect(value).toMatchObject({ step: 'unknown', turn: 'unknown', wizardState: 'unknown', startedAt: 'unknown', updatedAt: 'unknown',
      wizard: { instance_id: 'unknown', session_id: 'unknown', state: 'unknown', state_changed_at: 'unknown', launch_started_at: '2026-12-18T10:00:00.123456789Z' } })
    for (const key of GUIDED_READINESS) expect(value.readiness[key]).toBe('unknown')
  })
  test('a known secret matching the fixed vocabulary is still withheld', async () => {
    const h = harness()
    wizardFailure(h, value => {
      h.secrets.push('wizard-turn', 'working')
      value.diagnostics = { ...value.diagnostics, step: 'wizard-turn', wizardState: 'working' }
      value.stateProjection = JSON.stringify({ ...diagnosticState(), wizardState: 'working' })
    })
    const error = await failure(h)
    expect(error.message).toBe(CODEX_LOGIN_RECOVERY)
    expect(await h.ctx.guided!.close()).toBe(false)
    expect(error.message).not.toContain('wizard-turn')
    expect(error.message).not.toContain('working')
    expect(h.states).toEqual([])
  })
  test.each([
    undefined, null, [], 'raw failure text',
    { step: 'wizard-turn\nraw failure', turn: '7', turnLimit: '12', wizardState: 'idle_screen', readiness: { skillUsed: 'true' } },
    { step: {}, turn: -1, turnLimit: 0, wizardState: {}, readiness: [] },
    { step: false, turn: 1.5, turnLimit: false, wizardState: null, readiness: null },
    { step: 'toString', turn: GUIDED_TURN_LIMIT + 1, turnLimit: GUIDED_TURN_LIMIT + 1, wizardState: 'constructor', readiness: { skillUsed: 1 } },
  ])('unknown or malformed failure metadata becomes unknown (%#)', async diagnostics => {
    const h = harness()
    wizardFailure(h, value => { value.diagnostics = diagnostics })
    const error = await failure(h)
    expect(h.calls).not.toContain('diagnostics')
    expect(error.message).toContain('failed at unknown (turn unknown/unknown; wizard AD state unknown;')
    for (const key of GUIDED_READINESS) expect(error.message).toContain(`${key}=unknown`)
    expect(error.message).not.toContain('raw failure')
  })
  test.each(['success', 'failure'] as const)('retains a real private state file on %s after certification and before sealing', async outcome => {
    const root = scratch(), h = harness(outcome === 'failure' ? 'wizard' : undefined, '', root)
    if (outcome === 'failure') await failure(h)
    else expect((await h.ctx.guided!.run('codex', h.ctx)).problems).toEqual([])
    const name = `guided-codex-${spec().nonce}-state.json`, path = join(root, name)
    expect(readdirSync(root)).toEqual([name])
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const beforeCleanup = readFileSync(path, 'utf8'), value = JSON.parse(beforeCleanup)
    assertNoLeak({ files: writtenFile(root), states: h.states })
    expect(beforeCleanup).toBe(h.states[0]!.text)
    if (outcome === 'success') expect(value.codex).toEqual(launches(spec()))
    expect(value.phase).toBe(outcome === 'failure' ? 'wizard' : 'finish')
    expect(value.step).toBe(outcome === 'failure' ? 'wizard-turn' : 'finish')
    expect(value.wizard).toMatchObject({ instance_id: `guided_codex_${spec().nonce}`, session_id: 'wizard-session', state: 'working' })
    expect(Buffer.byteLength(beforeCleanup)).toBeLessThanOrEqual(GUIDED_STATE_MAX_BYTES)
    expect(await h.ctx.guided!.close()).toBe(true)
    if (outcome === 'failure') expect(h.calls.indexOf('cleanup')).toBeLessThan(h.calls.indexOf('retain-state'))
    else expect(h.calls).not.toContain('cleanup')
    expect(h.calls.indexOf('retain-state')).toBeLessThan(h.calls.indexOf('seal'))
    expect(readFileSync(path, 'utf8')).toBe(beforeCleanup)
    assertNoLeak({ files: writtenFile(root), states: h.states })
  })
  test('raw errors, pane, transcript and extra state fields never enter exported or retained evidence', async () => {
    const root = scratch(), h = harness('wizard', '', root), raw = 'private unstructured diagnostics', secret = fakeToken(BOT_TOKEN_PREFIX, 'extra-state')
    const state = { ...diagnosticState(), error: raw, stdout: secret, stderr: raw, pane: raw, transcript: raw, spec: { credentials: secret } }
    const projected = guidedDiagnosticExport(state, [secret])
    wizardFailure(h, value => { Object.assign(value, projected, { error: raw, stdout: raw, stderr: raw, pane: raw }) })
    const error = await failure(h)
    expect(projected.stateProjection).toBeDefined()
    expect(JSON.stringify({ projected, states: h.states, error: error.message })).not.toContain(raw)
    const kept = JSON.parse(h.states[0]!.text)
    expect(Object.keys(kept).sort()).toEqual(['phase', 'step', 'turn', 'turnLimit', 'wizardState', 'readiness', 'wizard', 'bot', 'startedAt', 'updatedAt'].sort())
    assertNoLeak({ projected, error, states: h.states, files: writtenFile(root) })
  })
  test.each(['known-secret', 'token-shape'] as const)('%s finding withholds the projection at both boundaries', async kind => {
    const secret = kind === 'known-secret' ? LEAK_SENTINEL : fakeToken(BOT_TOKEN_PREFIX, 'state')
    const known = kind === 'known-secret' ? [secret] : []
    const state = diagnosticState()
    state.wizard.session_id = secret
    const native = guidedDiagnosticExport(state, known)
    expect(native.stateProjection).toBeUndefined()
    const root = scratch(), h = harness(undefined, '', root)
    h.secrets.push(...known)
    wizardFailure(h, value => {
      value.diagnostics = { step: secret, turn: secret, turnLimit: secret, wizardState: secret, readiness: { skillUsed: secret } }
      value.stateProjection = JSON.stringify({ ...state, wizardState: 'working' })
    })
    const error = await failure(h)
    expect(error.message).toBe(CODEX_LOGIN_RECOVERY)
    expect(await h.ctx.guided!.close()).toBe(false)
    expect(h.states).toEqual([])
    expect(readdirSync(root)).toEqual([])
    assertNoLeak({ native, error, files: writtenFile(root) })
  })
  test.each(['oversize', 'malformed', 'scan', 'write', 'absent', 'non-string object', 'non-string number', 'non-string null',
    'JSON null', 'JSON array', 'JSON string', 'JSON number', 'JSON boolean', 'earlier phase', 'other wizard session',
    'other Bot session', 'other wizard instance', 'other Bot instance', 'duplicate proof key'] as const)('%s state failure cannot certify a successful run', async fault => {
    const root = scratch(), h = harness(undefined, '', root), secret = fakeToken(BOT_TOKEN_PREFIX, 'success-state')
    const exec = h.ctx.container.exec
    h.ctx.container.exec = async (args, options) => {
      const r = await exec(args, options)
      if (args[2] === 'finish') {
        const v = JSON.parse(r.stdout)
        const state = JSON.parse(v.stateProjection)
        const altered = (fields: object) => JSON.stringify({ ...state, ...fields }, null, 2) + '\n'
        const rejected: Record<string, unknown> = { absent: undefined, 'non-string object': {}, 'non-string number': 7, 'non-string null': null,
          'earlier phase': altered({ phase: 'wizard' }),
          'other wizard session': altered({ wizard: { ...state.wizard, session_id: 'foreign' } }),
          'other Bot session': altered({ bot: { ...state.bot, session_id: 'foreign' } }),
          'other wizard instance': altered({ wizard: { ...state.wizard, instance_id: 'foreign' } }),
          'other Bot instance': altered({ bot: { ...state.bot, instance_id: 'foreign' } }),
          'duplicate proof key': v.stateProjection.replace('"codex":', '"codex": null,\n  "codex":'),
          'JSON null': 'null', 'JSON array': '[]', 'JSON string': '"private state text"', 'JSON number': '7', 'JSON boolean': 'false' }
        v.stateProjection = fault in rejected ? rejected[fault]
          : fault === 'oversize' ? ' '.repeat(GUIDED_STATE_MAX_BYTES + 1) : fault === 'malformed' ? '{'
            : fault === 'scan' ? JSON.stringify({ ...JSON.parse(v.stateProjection), bot: { session_id: secret } }) : v.stateProjection
        r.stdout = JSON.stringify(v)
      }
      return r
    }
    const existing = join(root, `guided-codex-${spec().nonce}-state.json`)
    if (fault === 'write') writeFileSync(existing, 'prior state', { mode: 0o600 })
    if (fault === 'scan') {
      expect((await failure(h)).message).toBe(CODEX_LOGIN_RECOVERY)
      expect(h.states).toEqual([])
      expect(h.retained).toEqual([])
      expect(readdirSync(root)).toEqual([])
      return
    }
    const result = await h.ctx.guided!.run('codex', h.ctx)
    expect(result.problems.some(p => p.includes('state projection withheld'))).toBe(true)
    expect(result.evidence.some(p => p.includes('state projection withheld'))).toBe(true)
    expect(h.ctx.guided!.complete()).toBe(false)
    expect(h.states).toEqual([])
    expect(h.calls).not.toContain('retain-state')
    if (fault !== 'write') expect(readdirSync(root)).toEqual([])
    else expect(readFileSync(existing, 'utf8')).toBe('prior state')
    assertNoLeak({ result, files: writtenFile(root), states: h.states })
  })
  test.each([
    ['timeout', 'success'], ['malformed', 'success'], ['transport', 'success'],
    ['timeout', 'refused'], ['timeout', 'timed out'], ['timeout', 'malformed'], ['timeout', 'throwing'],
  ] as const)('%s native failure with %s diagnostics recovery stays safe through cleanup', async (fault, recovery) => {
    const root = scratch(), h = harness(undefined, '', root), exec = h.ctx.container.exec, secret = fakeToken(BOT_TOKEN_PREFIX, 'transport')
    const raw = 'private recovery failure text'
    h.ctx.container.exec = async (args, options) => {
      if (args[2] === 'wizard') {
        h.calls.push('wizard')
        if (fault === 'transport') throw new Error(secret)
        return { code: 1, stdout: raw, stderr: raw, timedOut: fault === 'timeout' }
      }
      if (args[2] === 'diagnostics') {
        h.calls.push('diagnostics')
        expect(options?.timeoutMs).toBe(15_000)
        if (recovery === 'throwing') throw new Error(`${raw}: ${secret}`)
        // Refused/timed-out reads carry otherwise usable evidence, so ignoring
        // either transport guard would wrongly retain it and reveal its state.
        return { code: recovery === 'refused' ? 1 : 0,
          stdout: recovery === 'malformed' ? raw : JSON.stringify({
            ...guidedDiagnosticExport(diagnosticState(spec(), 'wizard-deadline'), []), error: raw,
          }), stderr: raw, timedOut: recovery === 'timed out' }
      }
      return exec(args, options)
    }
    const error = await failure(h)
    if (recovery === 'success') {
      expect(error.message).toContain(`failed at wizard-deadline (turn 7/${GUIDED_TURN_LIMIT}; wizard AD state working;`)
      expect(h.calls.slice(-4)).toEqual(['cleanup', 'diagnostics', 'retain-state', 'restore'])
      expect(h.states).toHaveLength(1)
    } else {
      expect(error.message).toContain('Guided Setup wizard failed at unknown (turn unknown/unknown; wizard AD state unknown;')
      for (const key of GUIDED_READINESS) expect(error.message).toContain(`${key}=unknown`)
      expect(error.message).toContain('state projection withheld: unavailable, invalid or scan finding')
      expect(h.ctx.runNotes).toEqual(['Guided Setup codex: Guided Setup state projection withheld: unavailable, invalid or scan finding'])
      expect(h.calls.slice(-3)).toEqual(['cleanup', 'diagnostics', 'restore'])
      expect(h.calls).not.toContain('retain-state')
      expect(h.states).toEqual([])
      expect(readdirSync(root)).toEqual([])
    }
    for (const name of ['prepare', 'wizard', 'diagnostics', 'cleanup', 'restore']) expect(h.calls.filter(c => c === name)).toHaveLength(1)
    expect(JSON.stringify({ error: error.message, states: h.states, notes: h.ctx.runNotes })).not.toContain(raw)
    expect(h.ctx.guided!.complete()).toBe(false)
    assertNoLeak({ error, states: h.states, notes: h.ctx.runNotes, logs: h.output, files: writtenFile(root) })
  })
  test('late diagnostics after cancellation cannot retain state or start another container operation', async () => {
    const root = scratch(), h = harness(undefined, '', root), exec = h.ctx.container.exec
    let entered!: () => void, release!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const pending = new Promise<void>(resolve => { release = resolve })
    h.ctx.container.exec = async (args, options) => {
      if (args[2] === 'wizard') {
        h.calls.push('wizard')
        return { code: 1, stdout: '', stderr: '', timedOut: true }
      }
      if (args[2] === 'diagnostics') {
        h.calls.push('diagnostics')
        entered()
        await pending
        return { code: 0, stdout: JSON.stringify(guidedDiagnosticExport(diagnosticState(), [])), stderr: '', timedOut: false }
      }
      return exec(args, options)
    }
    const running = h.ctx.guided!.run('codex', h.ctx).then(() => undefined, error => error)
    await started
    const atClose = [...h.calls]
    try { expect(await h.ctx.guided!.close()).toBe(false) } finally { release() }
    const error = await running
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain('cleanup cancelled')
    expect(h.calls).toEqual([...atClose, 'seal', 'dispose', 'restore'])
    expect(h.calls.filter(c => c === 'diagnostics')).toHaveLength(1)
    expect(h.calls.indexOf('cleanup')).toBeLessThan(h.calls.indexOf('diagnostics'))
    expect(h.ctx.guided!.complete()).toBe(false)
    expect(h.ctx.runNotes).toEqual([])
    expect(h.states).toEqual([])
    expect(readdirSync(root)).toEqual([])
    assertNoLeak({ error, states: h.states, notes: h.ctx.runNotes, logs: h.output, files: writtenFile(root) })
  })
  test('skill_unavailable retains its exact design-risk message', async () => {
    const h = harness('skill'), error = await failure(h)
    expect(error.message).toBe('Installed user skill discovery/invocation unavailable (Epic 5 design risk)')
    expect(h.states).toHaveLength(1)
  })
  test('skill_unavailable still reports withheld state in the run notes', async () => {
    const h = harness('skill'), exec = h.ctx.container.exec
    h.ctx.container.exec = async (args, options) => {
      const r = await exec(args, options)
      if (args[2] === 'prepare') {
        const value = JSON.parse(r.stdout)
        value.stateProjection = '{'
        r.stdout = JSON.stringify(value)
      }
      return r
    }
    const error = await failure(h)
    expect(error.message).toBe('Installed user skill discovery/invocation unavailable (Epic 5 design risk)')
    expect(h.ctx.runNotes).toEqual(['Guided Setup codex: Guided Setup state projection withheld: unavailable, invalid or scan finding'])
    expect(h.states).toEqual([])
  })
})

describe('registered Guided Setup checks', () => {
  test.each(['mkdir', 'write', 'wait', 'connect', 'prepare', 'wizard', 'post', 'reply', 'finish'] as const)(
    'round 2 cancellation during %s starts no further effect after cleanup', async held => {
      const h = harness(), effects: string[] = []
      let release!: () => void, entered!: () => void, paused = false
      const pending = new Promise<void>(resolve => { release = resolve })
      const started = new Promise<void>(resolve => { entered = resolve })
      async function effect<T>(name: string, call: () => Promise<T>): Promise<T> {
        effects.push(name)
        const value = await call()
        if (name === held && !paused) { paused = true; entered(); await pending }
        return value
      }
      const exec = h.ctx.container.exec.bind(h.ctx.container), write = h.ctx.container.writeFile.bind(h.ctx.container)
      const post = h.ctx.human!.post.bind(h.ctx.human), wait = h.ctx.human!.waitForBotMessage.bind(h.ctx.human)
      const move = h.ctx.creds.moveDIntoMount.bind(h.ctx.creds)
      h.ctx.creds.moveDIntoMount = () => { effects.push('credentials'); move() }
      h.ctx.container.exec = (args, options) => effect(args[0] === 'mkdir' ? 'mkdir' : args[2]!, () => exec(args, options))
      h.ctx.container.writeFile = (path, bytes, mode) => effect('write', () => write(path, bytes, mode))
      h.ctx.human!.post = (...args) => effect('post', () => post(...args))
      h.ctx.human!.waitForBotMessage = (...args) => effect('reply', () => wait(...args))
      const connect = h.login.connect
      h.login.connect = (cancelled, allowActivation) => effect('connect', () => connect(cancelled, allowActivation))
      const running = h.ctx.guided!.run('codex', h.ctx).then(() => null, error => error)
      await started
      const atClose = [...effects]
      expect(await h.ctx.guided!.close()).toBe(false)
      expect(h.ctx.guided!.complete()).toBe(false)
      release()
      const error = await running
      assertNoLeak({ error, logs: h.output, effects, files: h.written })
      expect(String(error)).toContain('cleanup cancelled')
      expect(effects).toEqual(atClose.includes('serve') ? [...atClose, 'seal'] : atClose)
      expect(h.calls.filter(c => c === 'dispose')).toHaveLength(atClose.includes('connect') ? 1 : 0)
      expect(h.calls.filter(call => call === 'restore')).toHaveLength(1)
      expect(h.ctx.guided!.complete()).toBe(false)
      if (held === 'reply') {
        expect(effects.filter(name => name === 'post')).toHaveLength(1)
        expect(effects.filter(name => name === 'reply')).toHaveLength(1)
        expect(effects).not.toContain('finish')
      }
    },
  )
  test.each(['install', 'prepare', 'wizard', 'finish'] as const)(
    'round 2 cancellation between %s helper return and caller resumption starts no new effect', async held => {
      const h = harness()
      let atClose: string[] | undefined, closing: Promise<boolean> | undefined
      // Fulfill the helper's await, then queue cleanup before its caller can
      // resume. This exposes the extra suspension boundary of awaited helpers.
      function cancelAfterResume<T>(work: Promise<T>): Promise<T> {
        return { then(resolve: (value: T) => void, reject: (error: unknown) => void) {
          return work.then(value => {
            resolve(value)
            queueMicrotask(() => { atClose = [...h.calls]; closing = h.ctx.guided!.close() })
          }, reject)
        } } as unknown as Promise<T>
      }
      const exec = h.ctx.container.exec.bind(h.ctx.container), write = h.ctx.container.writeFile.bind(h.ctx.container)
      const post = h.ctx.human!.post.bind(h.ctx.human), wait = h.ctx.human!.waitForBotMessage.bind(h.ctx.human)
      h.ctx.container.exec = (args, options) => {
        const pending = exec(args, options)
        return args[2] === held ? cancelAfterResume(pending) : pending
      }
      h.ctx.container.writeFile = (path, bytes, mode) => {
        const pending = write(path, bytes, mode)
        return held === 'install' && path.endsWith(`/${GUIDED_DRIVER_FILES.at(-1)}`) ? cancelAfterResume(pending) : pending
      }
      h.ctx.human!.post = (...args) => { h.calls.push('post'); return post(...args) }
      h.ctx.human!.waitForBotMessage = (...args) => { h.calls.push('reply'); return wait(...args) }
      const error = await h.ctx.guided!.run('codex', h.ctx).then(() => null, error => error)
      expect(await closing).toBe(false)
      expect(atClose).toBeDefined()
      expect(String(error)).toContain('cleanup cancelled')
      expect(h.calls.slice(atClose!.length)).toEqual(held === 'install' ? ['dispose', 'restore'] : held === 'wizard' ? ['seal', 'restore', 'dispose'] : ['restore', 'seal', 'dispose'])
      expect(h.ctx.guided!.complete()).toBe(false)
      assertNoLeak({ error, effects: h.calls, logs: h.output, files: h.written })
    },
  )
  test('the staged driver includes the full standalone import closure, including the canonical switch definition', () => {
    for (const required of ['guided-login.ts', 'guided-session.ts', 'codex-auth.ts', 'codex-login-bridge.ts']) {
      expect(GUIDED_DRIVER_FILES.filter(file => file === required)).toHaveLength(1)
    }
    for (const file of GUIDED_DRIVER_FILES) {
      const path = join(import.meta.dir, '..', file === 'guided-native.ts' || file === 'release-pair-native.ts' ? 'docker/live' : 'ci-live/lib', file)
      const source = readFileSync(path, 'utf8').replaceAll('../../ci-live/lib/', './')
      for (const match of source.matchAll(/(?:from\s+|import\s*)['"]\.\/([^'"]+)['"]/g)) {
        expect(GUIDED_DRIVER_FILES as readonly string[]).toContain(match[1]!)
      }
    }
  })
  test.each(instructionReviewCases)('round 9 advisory items retain the file and allow both paths: %s', async (addition, items) => {
    const h = harness(undefined, addition), results = await h.run()
    expect(results.map(r => [r.id, r.status])).toEqual([['GS-claude', 'PASS'], ['GS-codex', 'PASS'], ['GS-complete', 'PASS']])
    expect(h.retained).toHaveLength(2)
    for (const agent of ['claude', 'codex'] as const) {
      const retained = h.retained.find(r => r.name === `guided-${agent}-${spec().nonce}-instructions.md`)!
      expect(retained.text).toBe(withSignature(`${shippedTemplate()}\n${addition}`))
      const evidence = results.find(r => r.id === `GS-${agent}`)!.evidence
      expect(evidence).toContain(`instructionsReviewRequired=true; MI SR-17.4 sign-off pending; retained file: ${retained.name}`)
      expect(evidence.filter(line => line.startsWith('instruction review item ')))
        .toEqual(items.map((item, i) => `instruction review item ${i + 1}: ${item}`))
      expect(evidence.join('\n')).not.toMatch(/neutral=true|instructionsNeutral/)
    }
    expect(await h.ctx.guided!.close()).toBe(true)
    assertNoLeak({ results, retained: h.retained, logs: h.output, files: h.written })
  })

  test.each(['raw', 'missing', 'contaminated', 'oversize', 'write failure'] as const)('round 9 %s cannot certify safe retained instructions', async fault => {
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'review-export'), h = harness(fault === 'raw' ? 'raw' : undefined)
    const original = h.ctx.container.exec
    h.ctx.container.exec = async (argv, options) => {
      const result = await original(argv, options)
      if (argv[2] === 'finish') {
        const p = JSON.parse(result.stdout) as GuidedProjection
        if (fault === 'missing') p.instructionsReview = undefined
        if (fault === 'contaminated') p.instructionsReview!.text = `Claude: ${secret}`
        if (fault === 'oversize') p.instructionsReview!.text = 'a'.repeat(GUIDED_INSTRUCTIONS_MAX_BYTES + 1)
        result.stdout = JSON.stringify(p)
      }
      return result
    }
    if (fault === 'write failure') Object.freeze(h.retained)
    const results = await h.run()
    expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
    expect(h.retained).toHaveLength(0)
    expect(results.flatMap(r => r.evidence).some(line => line.startsWith('instruction review item '))).toBe(false)
    assertNoLeak({ results, retained: h.retained, logs: h.output, files: h.written })
  })

  test('r5 GS-complete withholds sign-off with the recovery reason when the seal fails', async () => {
    const h = harness()
    await h.run([], false)
    expect(h.ctx.guided!.complete(h.ctx.runId)).toBe(true)
    h.ctx.guided!.close = async () => false
    const result = await guidedCompleteCheck.run(h.ctx)
    expect(result.status).toBe('FAIL')
    expect(result.reason).toBe(CODEX_LOGIN_RECOVERY)
    assertNoLeak({ result, output: h.output, files: h.written })
  })

  test('real check orchestration keeps each wizard and Bot separately attributable', async () => {
    const h = harness(), results = await expectResolution(h.run())
    expect(results.map(r => [r.id, r.status])).toEqual([['GS-claude', 'PASS'], ['GS-codex', 'PASS'], ['GS-complete', 'PASS']])
    // Cross-check the live expected identity with the checkout, independently
    // of the producer and validator sharing the same release object.
    const installer = checkoutVerifier()
    expect(h.verifierDigests).toEqual(Array(4).fill(verifierDigest(installer)))
    const version = /^version=(\S+)$/m.exec(installer)![1]!
    const release = { version, target: /^target=(\S+)$/m.exec(installer)![1],
      archiveSha256: /^archive_sha256=([a-f0-9]{64})$/m.exec(installer)![1], executable: `/opt/codex/${version}/bin/codex` }
    expect(h.states).toHaveLength(2)
    for (const agent of ['claude', 'codex'] as const) {
      const s = spec(agent), instances = agent === 'claude' ? [`cscb_${s.name}`] : [s.name, `cscb_${s.name}`]
      const expected = instances.map(instance => ({ instance, selector: `${dirname(s.home)}/codex-native`,
        selected: `/opt/codex/${version}/codex`, release }))
      const lines = results.find(r => r.id === `GS-${agent}`)!.evidence
      expect(lines.filter(line => line.startsWith('recorded: codex-native ')))
        .toEqual(expected.map(entry => `recorded: codex-native ${JSON.stringify(entry)}`))
      const state = h.states.find(file => file.name === `guided-${agent}-${s.nonce}-state.json`)!
      expect(JSON.parse(state.text).codex).toEqual(expected)
      expect(JSON.parse(state.text).auth).toEqual(timeline(s))
      expect(lines.filter(line => line.startsWith('recorded: codex-auth ')))
        .toEqual(timeline(s).map(row => 'recorded: codex-auth ' + JSON.stringify(row)))
    }
    expect(h.transport.slice(1, 1 + GUIDED_DRIVER_FILES.length))
      .toEqual(GUIDED_DRIVER_FILES.map(file => ({ path: GUIDED_DRIVER_DIR + '/' + file, mode: '600' })))
    const scenario = ['credentials', 'prepare', 'wizard', 'finish', 'retain-state', 'restore']
    expect(h.calls).toEqual(['mkdir', 'wait', 'connect', 'serve', ...scenario, ...scenario, 'seal', 'dispose'])
    h.ctx.runId = 'otherrun'
    expect((await expectResolution(guidedCompleteCheck.run(h.ctx))).status).toBe('FAIL')
    expect(h.calls.filter(c => c === 'wizard')).toHaveLength(2)
    expect(h.calls.filter(c => c === 'restore')).toHaveLength(2)
    expect(await h.ctx.guided!.close()).toBe(true)
    assertNoLeak({ results, logs: h.output, files: h.written, states: h.states, retained: h.retained })
  })

  test.each(['claude', 'codex'] as const)('GS-%s sends the checkout verifier digest and stops on a stale image', async agent => {
    const h = harness(), s = spec(agent), image = h.images[agent]
    const current = checkoutVerifier(), stale = current.replace(/^version=.+$/m, `version=${historicalCodex().version}`)
    await expectResolution(image.checks.verifyGuidedInstall(s, verifierDigest(current)))
    expect(image.commands).toEqual([['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', '/bin/bash', CODEX_VERIFIER, '--verify', '/usr/local/bin/codex']])
    image.commands.length = 0
    // Change only the bytes. The command would still return the exact current proof.
    image.io.readVerifier = () => Buffer.from(stale)
    const results = await expectResolution(h.run([`GS-${agent}`]))
    assertNoLeak({ results, errors: h.verifierErrors, commands: image.commands, notes: h.ctx.runNotes, logs: h.output, states: h.states, files: h.written })
    expect(image.commands).toEqual([])
    expect(h.verifierErrors).toHaveLength(1)
    expect(h.verifierDigests).toEqual([verifierDigest(current)])
    expect(h.written).not.toContain(current)
    const row = results.find(r => r.id === `GS-${agent}`)!
    expect(row.status).toBe('FAIL')
    expect(row.reason).toContain('prepare failed')
    expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
    expect(h.calls).not.toContain('wizard')
    expect(h.posts()).toBe(0)
    expect(h.calls.slice(-4)).toEqual(['cleanup', 'restore', 'seal', 'dispose'])
    expect(await expectResolution(h.ctx.guided!.close())).toBe(true)
  })

  test.each(['wizard', 'finish'] as const)('a later valid %s proof cannot mask a duplicate JSON key', async phase => {
    const h = harness(), exec = h.ctx.container.exec
    h.ctx.container.exec = async (args, options) => {
      const result = await exec(args, options)
      if (args[2] === phase) result.stdout = result.stdout.replace('"codex":', '"codex":null,"codex":')
      return result
    }
    const results = await expectResolution(h.run(['GS-codex']))
    assertNoLeak({ results, logs: h.output, states: h.states, retained: h.retained, notes: h.ctx.runNotes })
    expect(results.find(r => r.id === 'GS-codex')?.reason).toContain(`${phase} failed`)
    expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
    expect(h.posts()).toBe(phase === 'wizard' ? 0 : spec().channels.length)
    expect(await expectResolution(h.ctx.guided!.close())).toBe(true)
  })

  const authDefects: [string, string, (rows: GuidedAuthProof[]) => unknown][] = [
    ['prepare', 'already provisioned', rows => { rows.at(-1)!.privateRegular = true; return rows }],
    ['prepare', 'missing Bot', rows => rows.slice(0, -1)],
    ['wizard', 'missing activation', rows => rows.filter(r => r.checkpoint !== 'activation')],
    ['wizard', 'premature cleanup', rows => [...rows, { ...rows.at(-1), checkpoint: 'cleanup' }]],
    ['wizard', 'foreign launch', rows => { rows.at(-2)!.instance = 'other'; return rows }],
    ['finish', 'missing', () => undefined],
    ['finish', 'symlink only', () => [{ symlink: true, target: CODEX_AUTH_MOUNT }]],
    ['finish', 'extra symlink proof', rows => { Object.assign(rows.at(-2)!, { symlink: true }); return rows }],
    ['finish', 'missing recovery', rows => rows.filter(r => r.checkpoint !== 'recovery')],
    ['finish', 'duplicate launch', rows => { rows.splice(-2, 1, rows.at(-5)!); return rows }],
    ['finish', 'wrong phase', rows => { rows.at(-2)!.authPhase = 'absent'; return rows }],
    ['finish', 'unverified persistence', rows => { delete rows.at(-1)!.persistenceVerified; return rows }],
    ['finish', 'inactive private file', rows => { rows.at(-1)!.privateRegular = true; return rows }],
    ['finish', 'extra field', rows => { Object.assign(rows.at(-1)!, { digest: 'untrusted' }); return rows }],
    ['state', 'stale', rows => { rows[0]!.instance += '_old'; return rows }],
    ['state', 'missing', () => undefined],
    ['state', 'truncated', rows => rows.slice(0, -1)],
    ['state', 'premature persistence', rows => { rows.at(-2)!.persistenceVerified = true; return rows }],
  ]
  const handoffDefects: typeof authDefects = [
    ['wizard', 'Bot active before wizard cleanup', rows => {
      const i = rows.findIndex(r => r.checkpoint === 'cleanup')
      return [...rows.slice(0, i), rows[i + 1], rows[i], ...rows.slice(i + 2)]
    }],
    ['finish', 'Bot alone', rows => rows.filter(r => r.instance.startsWith('cscb_'))],
  ]
  test.each((['claude', 'codex'] as const).flatMap(agent =>
    (agent === 'codex' ? [...authDefects, ...handoffDefects] : authDefects).map(row => [agent, ...row] as const)))(
    'GS-%s rejects %s login proof (%s) and denies combined completeness', async (agent, boundary, _fault, change) => {
      const h = harness(), exec = h.ctx.container.exec, id = 'GS-' + agent
      const phase = boundary === 'state' ? 'finish' : boundary
      h.ctx.container.exec = async (args, options) => {
        const r = await exec(args, options)
        if (args[2] !== phase || JSON.parse(options!.stdin as string).spec.agent !== agent) return r
        const response = JSON.parse(r.stdout), target = boundary === 'state' ? JSON.parse(response.stateProjection) : response
        target.auth = change(target.auth)
        if (boundary === 'state') response.stateProjection = JSON.stringify(target, null, 2) + '\n'
        return { ...r, stdout: JSON.stringify(response) }
      }
      const results = await h.run(), row = results.find(r => r.id === id)!
      assertNoLeak({ results, files: h.states, review: h.retained, log: h.output, notes: h.ctx.runNotes, transport: h.transport })
      expect(row.status).toBe('FAIL')
      if (boundary === 'state') expect(row.reason).toContain('state projection withheld')
      else expect(row.reason).toBe('threw Error: ' + CODEX_LOGIN_RECOVERY)
      expect(row.evidence.some(e => e.startsWith('recorded: codex-'))).toBe(false)
      expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
      expect(h.ctx.guided!.complete()).toBe(false)
      expect(h.states.some(file => file.name.startsWith('guided-' + agent))).toBe(false)
      expect(h.retained.some(file => file.name.startsWith('guided-' + agent))).toBe(false)
      if (agent === 'claude') expect(h.calls.filter(op => op === 'prepare')).toHaveLength(1)
      if (phase === 'finish') {
        const s = spec(agent), p = proof(s)
        p.auth = change(p.auth!) as GuidedAuthProof[]
        expect(guidedProblems(s, p)).toContain('Guided Setup Codex private login or persistence proof missing or mismatched')
      }
    })

  test.each(['wait', 'connect', 'serve', 'seal', 'dispose', 'cleanup', 'empty scan', 'refresh'] as const)(
    '%s failure cannot be reversed by clean phase output or a later close', async fault => {
      const h = harness(fault === 'cleanup' || fault === 'empty scan' ? 'wizard' : undefined)
      const exec = h.ctx.container.exec, connect = h.login.connect, secret = fakeToken('', 'failure')
      const fail = () => { throw new Error('private detail', { cause: new Error(secret) }) }
      if (fault === 'refresh') h.login.refresh = fail
      h.login.connect = async (cancelled, allowActivation) => {
        const bridge = await connect(cancelled, allowActivation)
        if (fault === 'connect') fail()
        return { ...bridge, async close() { await bridge.close(); if (fault === 'dispose') fail() } }
      }
      h.ctx.container.exec = async (args, options) => {
        const r = await exec(args, options)
        if (fault === 'empty scan' && args[2] === 'cleanup') return { ...r, stdout: '{"complete":true,"sources":0,"violations":0}' }
        if (args[2] !== fault) return r
        if (fault === 'cleanup') return { ...r, timedOut: true }
        return { ...r, code: 1, stderr: secret }
      }
      const results = await h.run()
      expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
      expect(await h.ctx.guided!.close()).toBe(false)
      const calls = [...h.calls]
      const error = await expectRejection(h.ctx.guided!.run('codex', h.ctx))
      expect(h.calls).toEqual(calls)
      expect(h.ctx.guided!.complete()).toBe(false)
      if (!['serve', 'seal', 'dispose'].includes(fault)) {
        expect(h.posts()).toBe(0)
        expect(h.states).toEqual([])
        expect(h.retained).toEqual([])
      }
      assertNoLeak({ results, error, calls, states: h.states, retained: h.retained, log: h.output, notes: h.ctx.runNotes, transport: h.transport })
    })

  test.each(['original', 'refreshed'] as const)('%s login and escaped forms stay out of phase stdin and all retained proof', async generation => {
    const h = harness(), exec = h.ctx.container.exec, token = fakeToken('', generation + '/a|b"c')
    if (generation === 'original') h.privateValues.push(token)
    h.ctx.container.exec = async (args, options) => {
      const r = await exec(args, options)
      if (args[2] === 'wizard' && generation === 'refreshed' && !h.privateValues.length) h.privateValues.push(token)
      return r
    }
    const results = await h.run()
    assertNoLeak({ results, files: h.states, retained: h.retained, logs: h.output, calls: h.transport, notes: h.ctx.runNotes })
    expect(verdictOf(results)).toBe('PASS')
    expect(secretForms(token).every(form => h.secrets.includes(form))).toBe(true)
  })

  test.each(['wizard', 'reply', 'instructions', 'checkpoint', 'stderr', 'cleanup', 'diagnostics'] as const)(
    'fresh private login in %s output withholds evidence even if cleanup would otherwise pass', async boundary => {
      const h = harness(boundary === 'cleanup' ? 'wizard' : undefined), exec = h.ctx.container.exec
      const first = fakeToken('', 'first'), next = fakeToken('', 'next')
      h.privateValues.push(first)
      h.ctx.container.exec = async (args, options) => {
        const r = await exec(args, options)
        if (boundary === 'diagnostics' && args[2] === 'wizard') return { ...r, code: 1, stdout: '' }
        const phase = boundary === 'instructions' || boundary === 'checkpoint' ? 'finish' : boundary === 'stderr' ? 'wizard' : boundary
        if (args[2] !== phase) return r
        h.privateValues.push(next)
        if (boundary === 'stderr') return { ...r, stderr: next }
        const value = JSON.parse(r.stdout)
        if (boundary === 'instructions') value.instructionsReview.text += next
        else if (boundary === 'checkpoint') value.stateProjection = JSON.stringify({ ...JSON.parse(value.stateProjection), error: next })
        else value.detail = next
        return { ...r, stdout: JSON.stringify(value) }
      }
      if (boundary === 'reply') {
        const reply = h.ctx.human!.waitForBotMessage.bind(h.ctx.human)
        h.ctx.human!.waitForBotMessage = async (...args) => {
          const message = await reply(...args)
          h.privateValues.push(next)
          return { ...message!, text: next }
        }
      }
      const results = await h.run()
      assertNoLeak({ results, states: h.states, retained: h.retained, notes: h.ctx.runNotes, transport: h.transport, logs: h.output })
      expect(results[0]!.reason).toBe('threw Error: ' + CODEX_LOGIN_RECOVERY)
      expect(h.secrets.includes(first) && h.secrets.includes(next)).toBe(true)
      expect(h.calls.filter(c => c === 'prepare')).toHaveLength(1)
      expect(h.states).toEqual([])
      expect(h.retained).toEqual([])
      expect(h.ctx.guided!.complete()).toBe(false)
      expect(await h.ctx.guided!.close()).toBe(false)
    })

  type Boundary = 'wizard' | 'finish' | 'state'
  type Change = (launches: GuidedCodexLaunch[]) => unknown
  const defects: [Boundary, string, Change][] = [
    ['wizard', 'absent', () => undefined],
    ['wizard', 'version only', () => CODEX_RELEASE.version],
    ['wizard', 'missing Bot', rows => rows.slice(0, -1)],
    ['wizard', 'wrong Bot selection', rows => { rows.at(-1)!.selected = '/other/codex'; return rows }],
    ['wizard', 'stale version', rows => { Object.assign(rows.at(-1)!.release, { version: historicalCodex().version }); return rows }],
    ['finish', 'absent', () => undefined],
    ['finish', 'malformed', () => [null]],
    ['finish', 'duplicate Bot', rows => [...rows, rows.at(-1)]],
    ['finish', 'different selector', rows => { rows.at(-1)!.selector += '-another-run'; return rows }],
    ['finish', 'wrong artifact', rows => { Object.assign(rows.at(-1)!.release, { archiveSha256: '0'.repeat(64) }); return rows }],
    ['finish', 'wrong executable', rows => { Object.assign(rows.at(-1)!.release, { executable: CODEX_NATIVE }); return rows }],
    ['finish', 'untrusted field', rows => { Object.assign(rows.at(-1)!, { detail: fakeToken(BOT_TOKEN_PREFIX, 'launch') }); return rows }],
    ['state', 'absent', () => undefined],
    ['state', 'foreign instance', rows => { rows.at(-1)!.instance = 'another-bot'; return rows }],
    ['state', 'stale version', rows => { Object.assign(rows.at(-1)!.release, { version: historicalCodex().version }); return rows }],
    ['state', 'secret', rows => { rows.at(-1)!.selector = fakeToken(BOT_TOKEN_PREFIX, 'state-selector'); return rows }],
  ]
  const wizardDefects: [Boundary, string, Change][] = [
    ['wizard', 'missing wizard', rows => rows.slice(1)],
    ['finish', 'wizard replaced by Bot', rows => [rows[1], rows[1]]],
    ['state', 'wrong wizard selection', rows => { rows[0]!.selected = '/other/codex'; return rows }],
  ]
  test.each((['claude', 'codex'] as const).flatMap(agent =>
    (agent === 'codex' ? [...defects, ...wizardDefects] : defects).map(row => [agent, ...row] as const)))(
    'GS-%s rejects %s verification with %s and invalidates an earlier PASS', async (agent, boundary, _name, change) => {
      const h = harness(), id = `GS-${agent}`, exec = h.ctx.container.exec
      const before = await expectResolution(h.run([], false))
      expect(verdictOf(before)).toBe('PASS')
      expect(h.ctx.guided!.complete(h.ctx.runId)).toBe(true)
      const posts = h.posts(), states = h.states.length
      h.ctx.container.exec = async (args, options) => {
        const r = await exec(args, options)
        if (args[2] === (boundary === 'wizard' ? 'wizard' : 'finish')) {
          const value = JSON.parse(r.stdout)
          const target = boundary === 'state' ? JSON.parse(value.stateProjection) : value
          target.codex = change(target.codex)
          if (boundary === 'state') value.stateProjection = JSON.stringify(target, null, 2) + '\n'
          r.stdout = JSON.stringify(value)
        }
        return r
      }
      const results = await expectResolution(h.run([id])), row = results.find(r => r.id === id)!
      assertNoLeak({ before, results, states: h.states, retained: h.retained, notes: h.ctx.runNotes, logs: h.output, files: h.written })
      expect(row.status).toBe('FAIL')
      const contaminated = _name === 'untrusted field' || _name === 'secret'
      if (contaminated) expect(row.reason).toBe('threw Error: ' + CODEX_LOGIN_RECOVERY)
      else expect(row.reason).toContain(boundary === 'wizard' ? 'wizard failed' : boundary === 'finish'
        ? 'Codex launch verification missing or mismatched' : 'state projection withheld')
      expect(row.evidence.some(line => line.startsWith('recorded: codex-native '))).toBe(false)
      expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
      if (boundary === 'wizard') expect(h.posts()).toBe(posts)
      else expect(h.states).toHaveLength(states)
      expect(h.calls.slice(-3)).toEqual(['restore', 'seal', 'dispose'])
      expect(await expectResolution(h.ctx.guided!.close())).toBe(!contaminated)
    },
  )

  test.each(['claude', 'codex'] as const)('F5 GS-%s cleanup failure stays latched after a later clean retry and seal', async agent => {
    const h = harness('wizard'), exec = h.ctx.container.exec
    let cleanups = 0
    h.ctx.container.exec = async (args, options) => {
      if (args[2] === 'cleanup') {
        cleanups++
        h.calls.push('cleanup')
        return { code: 0, timedOut: false, stderr: '', stdout: JSON.stringify({ complete: true, sources: 9, violations: cleanups === 1 ? 1 : 0 }) }
      }
      return exec(args, options)
    }
    const first = await expectRejection(h.ctx.guided!.run(agent, h.ctx))
    expect(cleanups).toBe(1)
    expect(h.retained).toEqual([])
    expect(h.states).toEqual([])
    // Model the later ordinary cleanup retry returning a clean result. It
    // supplies no authority to clear the earlier protected failure.
    await h.ctx.container.exec(['bun', 'inert', 'cleanup'])
    expect(cleanups).toBe(2)
    expect(await h.ctx.guided!.close()).toBe(false)
    const calls = h.calls.length
    const next = await expectRejection(h.ctx.guided!.run(agent === 'claude' ? 'codex' : 'claude', h.ctx))
    expect(h.calls).toHaveLength(calls)
    expect(h.ctx.guided!.complete()).toBe(false)
    expect(h.calls.slice(-2)).toEqual(['seal', 'dispose'])
    assertNoLeak({ first, next, calls: h.calls, instructions: h.retained, states: h.states, notes: h.ctx.runNotes, logs: h.output })
  })

  test.each(['claude', 'codex'] as const)('F10 GS-%s authorizes only its current ordered wizard-phase homes', async agent => {
    const h = harness(), connect = h.login.connect, exec = h.ctx.container.exec
    let allow!: (home: string) => boolean
    const checks: boolean[] = [], current = spec(agent)
    h.login.connect = (cancelled, authorize) => {
      allow = authorize
      return connect(cancelled, home => { const allowed = authorize(home); checks.push(allowed); return allowed })
    }
    h.ctx.container.exec = async (args, options) => {
      if (args[2] === 'prepare') checks.push(allow(current.folder))
      if (args[2] === 'wizard') {
        checks.push(allow('/foreign/home'))
      }
      const result = await exec(args, options)
      if (args[2] === 'wizard') checks.push(allow(current.folder))
      return result
    }
    const result = await h.ctx.guided!.run(agent, h.ctx)
    expect(result.problems).toEqual([])
    expect(checks).toEqual(agent === 'codex' ? [false, false, true, true, false] : [false, false, true, false])
    expect(allow(current.folder)).toBe(false)
    expect(await h.ctx.guided!.close()).toBe(true)
    expect(allow(current.folder)).toBe(false)
    assertNoLeak({ result, calls: h.calls, checks })
  })

  test('a late seal cannot reverse the shared close timeout or dispose the bridge twice', async () => {
    const h = harness(), results = await h.run([], false)
    expect(verdictOf(results)).toBe('PASS')
    const exec = h.ctx.container.exec
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    h.ctx.container.exec = async (args, options) => {
      if (args[2] === 'seal') await held
      return exec(args, options)
    }
    const closing = h.ctx.guided!.close()
    await h.clock.fake.advance(CONTAINER_LOGS_WAIT_MS - 1)
    expect(h.calls).not.toContain('dispose')
    await h.clock.fake.advance(1)
    expect(await closing).toBe(false)
    release()
    await h.clock.fake.flush()
    expect(h.calls.filter(c => c === 'seal')).toHaveLength(1)
    expect(h.calls.filter(c => c === 'dispose')).toHaveLength(1)
    expect(await h.ctx.guided!.close()).toBe(false)
    expect(h.ctx.guided!.complete()).toBe(false)
    expect(h.clock.fake.pendingCount()).toBe(0)
    assertNoLeak({ results, calls: h.calls, notes: h.ctx.runNotes, files: h.states, logs: h.output })
  })

  test('cancelled Guided close fences late native results and starts no second closer', async () => {
    const h = harness(), results = await h.run([], false), abort = new AbortController()
    const original = h.ctx.container.exec
    let release!: () => void, entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const pending = new Promise<void>(resolve => { release = resolve })
    h.ctx.container.exec = async (argv, options) => {
      if (argv[2] === 'seal') { entered(); await pending }
      return original(argv, options)
    }
    const closing = h.ctx.guided!.close(abort.signal)
    await started
    abort.abort()
    release()
    expect(await closing).toBe(false)
    expect(h.ctx.guided!.complete()).toBe(false)
    expect(h.calls.filter(c => c === 'seal')).toHaveLength(1)
    const error = await h.ctx.guided!.run('codex', h.ctx).then(() => null, error => error)
    expect(String(error)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    assertNoLeak({ results, error, logs: h.output, files: h.written })
  })
  test.each(['wizard', 'foreign', 'raw', 'skill'] as const)('%s control fails through the actual checks', async fault => {
    const h = harness(fault), results = await h.run()
    expect(verdictOf(results).startsWith('FAIL:')).toBe(true)
    expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
    if (fault === 'wizard') expect(h.calls).toContain('cleanup')
    expect(h.calls).toContain('restore')
    if (fault === 'skill') expect(results[0]?.reason).toContain('Epic 5 design risk')
    expect(await h.ctx.guided!.close()).toBe(fault !== 'raw')
    assertNoLeak({ results, logs: h.output, files: h.written })
  })
  test('a single path is explicitly incomplete; dry runs execute neither path', async () => {
    const h = harness(), results = await h.run(['GS-codex'])
    expect(results.find(r => r.id === 'GS-codex')?.status).toBe('PASS')
    expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
    h.calls.length = 0
    const dry = await runChecks([...GUIDED_CHECKS, guidedCompleteCheck], h.ctx, {
      only: [], available: new Set(), now: h.ctx.clock.now, log: { info: () => {} },
    })
    expect(dry.every(r => r.status === 'SKIPPED')).toBe(true)
    expect(h.calls).toEqual([])
    assertNoLeak({ results, dry })
  })
})

describe('contained Guided Setup policy through injected AD', () => {
  test.each(['claude', 'codex'] as const)('native wizard launch honors the complete %s AD contract', async agent => {
    const s = spec(agent), calls: string[][] = []
    const row = await spawnGuidedWizard({ ad: async args => {
      calls.push(args)
      return wizardAd(args)
    } }, s)
    expect(calls).toEqual([['spawn', '--agent', agent, '--instance-id', row.instance_id, '--cwd', s.home,
      ...(agent === 'claude' ? ['--delivery', 'typed'] : []), '--',
      ...(agent === 'codex' ? ['-a', 'never', '-s', 'workspace-write', '--model', s.model] : ['--permission-mode', 'bypassPermissions'])]])
    expect(row).toEqual({ instance_id: `guided_${agent}_${s.nonce}`, agent, state: 'pending' })
    expect(calls.flat().some(a => /allow.pending|read-pane|setup-slack-channel-bots/.test(a))).toBe(false)
    assertNoLeak({ row, calls })
  })
  const stamp = (n: number) => new Date(1_700_000_000_000 + n).toISOString()
  function agent(rows: Record<string, unknown>[], send: unknown = {}, observe?: (row: any) => void) {
    const clock = virtualClock(), calls: string[][] = []
    const base = { instance_id: 'wizard', agent: 'codex', state: 'waiting', session_id: 'session', state_changed_at: stamp(0) }
    const io = guidedAgent({ now: clock.now, sleep: clock.sleep, observe, ad: async args => {
      calls.push(args)
      if (args[0] === 'get') return { ...base, ...(rows.length > 1 ? rows.shift() : rows[0]) }
      if (args[0] === 'send-keys') {
        if (send instanceof Error) throw send
        return send
      }
      return {}
    } })
    return { io, calls, deadline: clock.now() + 2_000 }
  }
  test('one submission waits for a fresh AD state interval; transcript growth is never readiness', async () => {
    const h = agent([{}, {}, { state: 'working' }, { state_changed_at: stamp(1) }])
    const result = await h.io.submit('wizard', 'nonsecret answer', h.deadline)
    expect(result.state_changed_at).toBe(stamp(1))
    expect(h.calls.filter(c => c[0] === 'send-keys')).toEqual([['send-keys', '--instance-id', 'wizard', '--text', 'nonsecret answer']])
    assertNoLeak({ result, calls: h.calls })
  })
  test('pending wizard rows reach the deadline without sending any input', async () => {
    const h = agent([{ state: 'pending' }])
    expect(await expectRejection(h.io.submit('wizard', 'nonsecret answer', h.deadline))).toBeInstanceOf(GuidedWaitingDeadline)
    expect(h.calls.length).toBeGreaterThan(0)
    expect(h.calls.every(c => c[0] === 'get')).toBe(true)
    expect(h.calls.filter(c => c[0] === 'send-keys')).toEqual([])
    assertNoLeak(h.calls)
  })
  test.each(['deadline', 'permission', 'foreign'] as const)('last diagnostic AD observation survives %s refusal', async fault => {
    const observed: any[] = []
    const last = fault === 'deadline' ? { state: 'working' } : fault === 'permission' ? { state: 'check_permission' } : { instance_id: 'foreign', state: 'working' }
    const h = agent([{}, last], {}, row => observed.push(row))
    const error = await h.io.submit('wizard', 'nonsecret answer', h.deadline).then(() => undefined, error => error)
    expect(error).toBeInstanceOf(fault === 'deadline' ? GuidedWaitingDeadline : Error)
    expect(observed.at(-1)?.state).toBe(fault === 'deadline' ? 'working' : fault === 'permission' ? 'check_permission' : 'waiting')
    expect(observed.every(row => row.instance_id === 'wizard')).toBe(true)
    expect(h.calls.filter(c => c[0] === 'send-keys')).toHaveLength(1)
    expect(h.calls.flat().some(c => /read-pane|allow.pending/.test(c))).toBe(false)
    assertNoLeak({ error, observed, calls: h.calls })
  })
  test.each(['pending', 'stale', 'dialog', 'foreign', 'error', 'uncertain', 'held'])('%s cannot authorize a next input', async fault => {
    const rows = fault === 'pending' ? [{ state: 'pending' }] : fault === 'dialog' ? [{ state: 'check_permission' }]
      : fault === 'foreign' ? [{ instance_id: 'other' }] : [{}]
    const h = agent(rows, fault === 'error' ? new Error('uncertain submission') : fault === 'uncertain'
      ? { outcome: 'submission_unconfirmed' } : fault === 'held' ? { class: 'held' } : {})
    assertNoLeak(await expectRejection(h.io.submit('wizard', 'nonsecret answer', h.deadline)))
    expect(h.calls.filter(c => c[0] === 'send-keys').length).toBeLessThanOrEqual(1)
    expect(h.calls.flat().some(c => /allow.pending|read-pane/.test(c))).toBe(false)
    assertNoLeak(h.calls)
  })
  test('retirement requires AD process exit and is idempotent only with exit evidence', async () => {
    const gone = agent([{ state: 'ended', process_liveness: 'exited' }])
    await gone.io.retire('wizard')
    expect(gone.calls.map(c => c[0])).toEqual(['get'])
    const unknown = agent([{ state: 'missing', process_liveness: 'unknown' }])
    assertNoLeak(await expectRejection(unknown.io.retire('wizard')))
    expect(unknown.calls.map(c => c[0])).toEqual(['get'])
    const live = agent([{}, { state: 'ended', process_liveness: 'exited' }])
    await live.io.retire('wizard')
    expect(live.calls.map(c => c[0])).toEqual(['get', 'kill', 'sweep', 'get'])
    assertNoLeak({ gone: gone.calls, unknown: unknown.calls, live: live.calls })
  })
})

describe('native structured evidence and scratch files', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  function scratch() {
    const root = mkdtempSync(join(tmpdir(), 'guided-policy-'))
    roots.push(root)
    // /tmp may carry setgid; private homes below this root must be exactly 0700.
    chmodSync(root, 0o700)
    return root
  }

  // Run the generated gate in a private directory. Only the paths are remapped.
  // The verifier stand-in compares inert files. Installer tests own the real package digest.
  function selectorFixture(agent: 'claude' | 'codex', role: 'wizard' | 'bot') {
    const root = scratch(), s = spec(agent), selector = guidedCodexSelector(s)
    expect(selector.path).toBe(`${dirname(s.home)}/codex-native`)
    expect(Bun.TOML.parse(selector.config)).toMatchObject({ launch: { codex_path: selector.path } })
    const script = selector.script.replaceAll(dirname(s.home), '.').replaceAll('/etc/cscb-ci-image', './image')
      .replaceAll(CODEX_VERIFIER, './verify').replaceAll(CODEX_NATIVE, './selected')
    expect(script).toContain('exec ./selected ')
    expect(script.replace(JSON.stringify(CODEX_RELEASE), '')).not.toMatch(/\/opt\/|\/home\/testuser|\/etc\/cscb-ci-image/)
    const file = (name: string) => join(root, name)
    const selected = '#!/bin/bash\nprintf "%s\\n" "$@" >> ran\nif [[ $1 == --version ]]; then echo changed-banner; fi\n'
    writeFileSync(file('image'), '')
    writeFileSync(file('selected'), selected, { mode: 0o700 })
    writeFileSync(file('trusted'), selected)
    writeFileSync(file('answer'), releaseLine())
    writeFileSync(file('verify'), [
      '[[ $# == 2 && $1 == --verify && $2 == ./selected ]] || exit 1',
      'cmp -s "$2" trusted || exit 1',
      'cat answer',
      '[[ ! -e refuse ]]',
    ].join('\n'))
    mkdirSync(file('guard-wizard'))
    mkdirSync(file('guard-bot'))
    const proofPath = file(`guard-${role}/codex-release.json`)
    function run(...args: string[]) {
      const { status, signal, error, stdout, stderr } = spawnSync('/bin/bash', ['-c', script, 'selector', ...(args.length ? args : ['launch-request'])], {
        cwd: root, env: hostSafeChildEnv(root, { tools: [], extras: { CODEX_HOME: `./${role}-home` } }),
        encoding: 'utf8', timeout: 2_000,
      })
      assertNoLeak({ error, stdout, stderr, files: writtenFile(root) })
      expect(error).toBeUndefined()
      expect(signal).toBeNull()
      return status
    }
    return { run, file, selected, proofPath, root, s }
  }

  test.each(codexRoles)(
    'the %s selector allows one %s launch per Guided Setup run and keeps AD probes separate', (agent, role) => {
      const h = selectorFixture(agent, role)
      const files = () => readdirSync(dirname(h.proofPath))
      const calls = () => readFileSync(h.file('ran'), 'utf8').trimEnd().split('\n')
      const args = ['--model', h.s.model]
      expect(h.run('--version')).toBe(0)
      expect(files()).toEqual([])
      expect(calls()).toEqual(['--version'])
      expect(h.run(...args)).toBe(0)
      expect(files()).toEqual(['codex-release.json'])
      expect(readFileSync(h.proofPath, 'utf8')).toBe(releaseLine())
      const launched = calls()
      expect(launched.slice(-args.length)).toEqual(args)
      expect(h.run(...args)).toBe(70)
      expect(calls()).toEqual(launched)
      expect(h.run('--version')).toBe(0)
      expect(calls()).toEqual([...launched, '--version'])
      expect(readFileSync(h.proofPath, 'utf8')).toBe(releaseLine())
    },
  )

  test.each(['refused', 'wrong proof'] as const)('AD probe fails before exec on %s', fault => {
    const h = selectorFixture('codex', 'wizard')
    if (fault === 'refused') writeFileSync(h.file('refuse'), '')
    else writeFileSync(h.file('answer'), releaseLine().repeat(2))
    expect(h.run('--version')).not.toBe(0)
    expect(readdirSync(dirname(h.proofPath))).toEqual([])
    expect(readdirSync(h.root)).not.toContain('ran')
  })

  test('only a single --version argument counts as an AD probe', () => {
    const h = selectorFixture('claude', 'bot')
    expect(h.run('--version', '--model', h.s.model)).toBe(0)
    expect(readFileSync(h.proofPath, 'utf8')).toBe(releaseLine())
  })

  test.each(codexRoles)(
    'the %s selector verifies the %s before exec, without probing its banner', (agent, role) => {
      const h = selectorFixture(agent, role)
      expect(h.run()).toBe(0)
      const args = readFileSync(h.file('ran'), 'utf8').trimEnd().split('\n')
      expect(args).not.toContain('--version')
      expect(args.at(-1)).toBe('launch-request')
      expect(statSync(h.proofPath).mode & 0o777).toBe(0o600)
      const instance = role === 'wizard' ? h.s.name : `cscb_${h.s.name}`
      const launch = guidedCodexLaunch(h.s, instance, readFileSync(h.proofPath, 'utf8'))
      expect(launch).toEqual({ instance, selector: `${dirname(h.s.home)}/codex-native`, selected: CODEX_NATIVE, release: CODEX_RELEASE })
      expect(h.run()).not.toBe(0)
      expect(readFileSync(h.file('ran'), 'utf8').trimEnd().split('\n')).toEqual(args)
    },
  )

  test.each(['wrong bytes', 'missing', 'refused', 'stale', 'duplicate', 'wrong folder'] as const)(
    'the selector blocks %s before any executable call', fault => {
      const h = selectorFixture('claude', fault === 'wrong folder' ? 'wizard' : 'bot')
      if (fault === 'wrong bytes') writeFileSync(h.file('selected'), h.selected.replace('changed-banner', `codex-cli ${CODEX_RELEASE.version}`))
      if (fault === 'missing') rmSync(h.file('selected'))
      if (fault === 'refused') writeFileSync(h.file('refuse'), '') // nonzero exit despite the exact proof
      if (fault === 'stale') writeFileSync(h.file('answer'), releaseLine().replaceAll(CODEX_RELEASE.version, historicalCodex().version))
      if (fault === 'duplicate') writeFileSync(h.file('answer'), releaseLine().repeat(2))
      expect(h.run()).not.toBe(0)
      expect(readdirSync(h.root)).not.toContain('ran')
    },
  )

  test('the native installed-skill fragment proves invocation; a path mention or wrong source does not', () => {
    const path = '/installed/package/skills/setup-slack-channel-bots/SKILL.md', s = spec()
    const fragment = (text: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + '\n'
    const actual = `<skill>\n<name>setup-slack-channel-bots</name>\n<path>${path}</path>\ninstalled content\n</skill>`
    const result = inspectGuidedConversation(fragment(actual) + conversation('Terminal handoff is ready.'), s, [], path)
    expect(result.skillUsed).toBe(true)
    for (const text of [path, actual.replace(path, '/project/fallback/SKILL.md'), '$setup-slack-channel-bots']) {
      expect(inspectGuidedConversation(fragment(text) + conversation('Ready.'), s, [], path).skillUsed).toBe(false)
    }
    assertNoLeak(result)
  })
  test('Bot input correlation reads native user headers, not strings in tools or message bodies', () => {
    const raw = readFileSync(join(RECEIPT_DIR, 'receipt-records.jsonl'), 'utf8')
    const reply = { channel: 'C0TESTCHAN1', inputTs: '1792000000.000200' }
    expect(guidedInputReceived(raw, reply)).toBe(true)
    expect(guidedInputReceived(raw, { ...reply, channel: 'C0OTHER' })).toBe(false)
    expect(guidedInputReceived(raw, { ...reply, inputTs: '1792000000.999999' })).toBe(false)
    expect(guidedInputReceived(raw.replaceAll('"role":"user"', '"role":"assistant"'), reply)).toBe(false)
    // A matching historical receipt proves input correlation only.
    const native = historicalCodex(), s = spec()
    s.channels[0] = reply.channel
    const p = proof(s)
    expect(native.version).not.toBe(CODEX_RELEASE.version)
    Object.assign(p.replies[0]!, reply, { threadTs: reply.inputTs, replyTs: '1792000001.000200', receivedInput: guidedInputReceived(raw, reply) })
    const bot = p.codex!.at(-1)!
    bot.selected = native.executable
    Object.assign(bot.release, { version: native.version })
    const problems = guidedProblems(s, p)
    assertNoLeak(problems)
    expect(problems).toEqual(['Guided Setup Codex launch verification missing or mismatched'])
  })
  test('the raw scanner includes arbitrary artifacts and refuses unsafe aliases/oversize reads', () => {
    const root = scratch(), file = join(root, 'tool-result.data'), secret = fakeToken(BOT_TOKEN_PREFIX, 'file')
    writeFileSync(file, secret, { mode: 0o600 })
    const bad = scanGuidedFiles(root, new Set(), [secret])
    expect(bad.complete).toBe(true)
    expect(bad.violations).toBeGreaterThan(0)
    const errors = [refusal(() => privateText(root, file, 1))]
    writeFileSync(file, 'clean')
    const clean = scanGuidedFiles(root, new Set(), [secret])
    expect(clean.violations).toBe(0)
    symlinkSync(file, join(root, 'alias'))
    errors.push(refusal(() => privateText(root, join(root, 'alias'))))
    const alias = scanGuidedFiles(root, new Set(), [secret])
    expect(alias.sources).toBe(1)
    symlinkSync(scratch(), join(root, 'escape'))
    errors.push(refusal(() => scanGuidedFiles(root, new Set(), [secret])))
    assertNoLeak({ bad, clean, alias, errors })
    expect(String(errors[0])).toContain('unavailable or invalid')
    expect(String(errors[1])).toContain('unavailable or invalid')
    expect(String(errors[2])).toContain('unverified alias')
  })
  function consumer(root: string, instance: string, proof: GuidedAuthProof[] = [], fsType = () => TMPFS_MAGIC) {
    const home = join(root, instance), stateDir = join(root, 'guard-' + instance)
    mkdirSync(home, { mode: 0o700 })
    mkdirSync(stateDir, { mode: 0o700 })
    const guard = createScratchCodexLifecycle({ root, home, stateDir, _fsType: fsType,
      hostProjection: encodeCodexHostConfigKeys([['model']]), checkConfigKeys: checkCodexScratchConfigKeys })
    return { home, instance, proof, guard, path: join(home, 'auth.json'), stateDir, config: join(home, 'config.toml') }
  }

  function descriptorProbe(fault: string) {
    const watch = { path: '', reads: 0, stats: 0, fd: -1 }
    const overrides = {
      openSync(path: string, ...args: any[]) {
        if (path === watch.path && fault === 'replacement') {
          writeFileSync(path + '.new', 'safe replacement', { mode: 0o600 })
          renameSync(path + '.new', path)
        }
        const fd = (nodeFs.openSync as Function)(path, ...args)
        watch.fd = path === watch.path ? fd : -1
        return fd
      },
      fstatSync(fd: number) {
        const st = nodeFs.fstatSync(fd)
        if (fd !== watch.fd) return st
        watch.stats++
        if (fault === 'opened hardlink' || fault === 'final hardlink' && watch.stats > 1) st.nlink = 2
        if (fault === 'opened owner' || fault === 'final owner' && watch.stats > 1) st.uid++
        if (fault === 'opened writable') st.mode |= 0o020
        return st
      },
      readSync(fd: number, ...args: any[]) {
        if (fd === watch.fd) watch.reads++
        return (nodeFs.readSync as Function)(fd, ...args)
      },
    }
    return { watch, overrides }
  }
  test.each(['opened hardlink', 'opened owner', 'replacement', 'final hardlink', 'final owner', 'clean'])(
    'r5 F4 private evidence rechecks %s on its descriptor', fault => {
      const root = scratch(), path = join(root, 'evidence'), p = descriptorProbe(fault)
      writeFileSync(path, 'ordinary evidence', { mode: 0o600 })
      p.watch.path = path
      const api = readerModule('guided-files.ts', 'privateBytes', p.overrides) as { privateBytes: typeof import('../ci-live/lib/guided-files.ts').privateBytes }
      if (fault === 'clean') expect(api.privateBytes(root, path).toString()).toBe('ordinary evidence')
      else refusal(() => api.privateBytes(root, path), 'Guided Setup evidence file unavailable or invalid')
      expect(p.watch.reads).toBe(fault === 'clean' || fault.startsWith('final') ? 1 : 0)
      assertNoLeak({ watch: p.watch })
    })
  test.each(['opened hardlink', 'opened owner', 'opened writable', 'replacement', 'clean'])(
    'r5 F4 scratch config and provenance readers recheck %s before reading', fault => {
      for (const target of ['config', 'receipt']) {
        const root = scratch(), c = consumer(root, 'wizard'), p = descriptorProbe(fault)
        const api = readerModule('codex-scratch.ts', 'createScratchCodexLifecycle', p.overrides) as { createScratchCodexLifecycle: typeof createScratchCodexLifecycle }
        const guard = api.createScratchCodexLifecycle({ root, home: c.home, stateDir: c.stateDir, _fsType: () => TMPFS_MAGIC,
          hostProjection: encodeCodexHostConfigKeys([['model']]), checkConfigKeys: checkCodexScratchConfigKeys })
        guard.check()
        replaceLogin(c.path, fakeToken('', 'access-descriptor-g1z'))
        guard.beforeSpawn()
        guard.afterSpawn('wizard')
        writeFileSync(c.config, '[tui]\nscreen_reader_detection_done=true', { mode: 0o600 })
        p.watch.path = target === 'config' ? c.config : join(c.stateDir, 'codex-native-spawn.json')
        if (fault === 'clean') expect(guard.check('idle').nativeSpawnRecorded).toBe(true)
        else refusal(() => guard.check('idle'), 'scratch Codex auth/config lifecycle contract failed')
        // Receipt and config readers stop before touching bytes if the opened
        // identity, owner, link count or writable bits no longer qualify.
        expect(p.watch.reads).toBe(fault === 'clean' ? 2 : 0)
        assertNoLeak({ watch: p.watch })
      }
    })

  function replaceLogin(path: string, token: string | ReturnType<typeof privateGrant>) {
    writeFileSync(path + '.new', JSON.stringify(typeof token === 'string' ? privateGrant(token) : token), { mode: 0o600 })
    renameSync(path + '.new', path)
  }

  test.each(['prepare', 'inactive', 'activation', 'prespawn', 'postspawn', 'idle', 'recovery', 'before-removal', 'cleanup'])(
    'scratch %s rejects a symlink even to the old expected mount', checkpoint => {
      const c = consumer(scratch(), 'wizard'), { guard, path } = c
      const active = !['prepare', 'inactive', 'cleanup'].includes(checkpoint)
      if (active) {
        guard.check()
        replaceLogin(path, fakeToken('', 'access-privatez'))
        if (checkpoint !== 'activation') {
          guard.beforeSpawn()
          guard.afterSpawn(c.instance)
        }
      }
      const good = guard.check(checkpoint)
      expect(good.authPhase).toBe(active ? 'active' : 'absent')
      expect(good.privateRegular).toBe(active)
      if (active) unlinkSync(path)
      symlinkSync(CODEX_AUTH_MOUNT, path)
      const error = refusal(() => guard.check(checkpoint))
      assertNoLeak({ good, error, receipt: writtenFile(c.stateDir) })
      expect(String(error)).toContain('lifecycle contract failed')
    })

  test.each(['storage', 'mode', 'auth mode', 'hardlink', 'directory', 'missing', 'bad JSON', 'new home', 'receipt', 'foreign', 'alias'] as const)(
    'scratch rejects %s substitution even with the original launch recorded', fault => {
      const root = scratch()
      let storage = TMPFS_MAGIC
      const c = consumer(root, 'wizard', [], () => storage)
      c.guard.check()
      replaceLogin(c.path, fakeToken('', 'access-privatez'))
      c.guard.beforeSpawn()
      c.guard.afterSpawn(c.instance)
      if (fault === 'storage') storage = 0
      if (fault === 'mode') chmodSync(c.home, 0o755)
      if (fault === 'auth mode') chmodSync(c.path, 0o644)
      if (fault === 'hardlink') linkSync(c.path, c.path + '.link')
      if (fault === 'missing' || fault === 'directory') unlinkSync(c.path)
      if (fault === 'directory') mkdirSync(c.path)
      if (fault === 'bad JSON') writeFileSync(c.path, fakeToken('', 'access-invalidz'))
      if (fault === 'new home' || fault === 'alias') {
        renameSync(c.home, c.home + '.old')
        if (fault === 'alias') symlinkSync(c.home + '.old', c.home)
        else { mkdirSync(c.home, { mode: 0o700 }); renameSync(join(c.home + '.old', 'auth.json'), c.path) }
      }
      const receipt = join(c.stateDir, 'codex-native-spawn.json')
      if (fault === 'receipt') unlinkSync(receipt)
      if (fault === 'foreign') {
        const data = JSON.parse(readFileSync(receipt, 'utf8'))
        unlinkSync(receipt)
        writeFileSync(receipt, JSON.stringify({ ...data, instance: 'other' }), { mode: 0o400 })
      }
      const error = refusal(() => c.guard.check('recovery'))
      assertNoLeak({ error, receipt: writtenFile(c.stateDir) })
      expect(String(error)).toContain('lifecycle contract failed')
    })

  test('config requires a native spawn in this home and remains names-only through cleanup', () => {
    const root = scratch(), c = consumer(root, 'wizard'), { guard } = c
    const checks = [guard.check()], errors: unknown[] = []
    expect(checks[0]!.nativeSpawnRecorded).toBe(false)
    replaceLogin(c.path, fakeToken('', 'access-privatez'))
    errors.push(refusal(() => guard.check('inactive')))
    guard.beforeSpawn()
    const nativeConfig = '[tui]\nscreen_reader_detection_done=true'
    writeFileSync(c.config, nativeConfig, { mode: 0o600 })
    errors.push(refusal(() => guard.check('recovery')))
    checks.push(guard.afterSpawn(c.instance))
    expect(checks[1]!.nativeSpawnRecorded).toBe(true)
    errors.push(refusal(() => guard.check('cleanup')))
    unlinkSync(c.path)
    checks.push(guard.check('cleanup'))
    expect(checks[2]!.allowed).toBe(true)
    writeFileSync(c.config, 'model="forbidden-copy"', { mode: 0o600 })
    errors.push(refusal(() => guard.check('cleanup')))
    writeFileSync(c.config, nativeConfig, { mode: 0o600 })
    chmodSync(c.home, 0o755)
    errors.push(refusal(() => guard.check('cleanup')))
    assertNoLeak({ checks, errors, receipt: writtenFile(c.stateDir) })
    for (const error of errors) expect(String(error)).toContain('lifecycle contract failed')
  })

  function privateSession(fault?: 'sync' | 'unlink', observation?: (when: 'before' | 'after', home: string) => void) {
    const root = scratch(), mount = join(root, 'auth.json'), original = fakeToken('', 'access-initialz')
    const events: string[] = [], finishes: [string, boolean][] = []
    replaceLogin(mount, original)
    const read = () => readCodexLogin(mount)
    const lease = createLoginControl({ uid: process.getuid!(), initial: read(), host: read, unlock() { events.push('release') } })
    const fail = () => { throw new Error(original) }
    const session = lease.start({ mount, home: dir => ({ dir, close() {} }), _fsType: () => TMPFS_MAGIC },
      fault === 'sync' ? { sync: fail } : fault === 'unlink' ? { unlink: fail } : {})
    const login = createGuidedLogin(async (_root, op, home, stopped, stamp) => {
      events.push(op + ' ' + home)
      if (op === 'activate') session.activate(home)
      else if (op === 'observe') { observation?.('before', home); session.observe(home, stamp); observation?.('after', home) }
      else if (op === 'fail') lease.fail()
      else if (op === 'finish') session.finish(home, () => {
        const confirmed = stopped!()
        finishes.push([home, confirmed])
        return confirmed
      })
      else throw new Error('unexpected protocol operation')
    }, mount)
    return { root, mount, original, events, finishes, lease, session, login }
  }

  test.each(CONVERSATION_POLICY_CODES)('contained recorder keeps and suppresses first policy status %d (%s)', async (code, site) => {
    const f = privateSession()
    await f.login.refresh()
    f.login.recordFailure(site)
    f.login.recordFailure('conversation-policy')
    f.login.recordFailure('scan-finding')
    expect(f.login.failureStatus()).toBe(String(code))
    f.login.collectSecrets([site])
    expect(f.login.failureStatus()).toBeUndefined()
    // Suppression must not fall through to a later unspecialized status.
    f.login.recordFailure('export')
    expect(f.login.failureStatus()).toBeUndefined()
    assertNoLeak({ events: f.events, finishes: f.finishes })
  })

  // The wizard phase also starts the Bot. Keep server stop in the AD trace
  // because --stop-bots can itself retire the holder of the requested ID.
  const wizardRetired = ['spawn wizard', 'get wizard', 'send-keys wizard', 'get wizard', 'get wizard',
    'send-keys wizard', 'get wizard', 'get wizard', 'kill wizard', 'sweep', 'get wizard']
  const firstBotRead = [...wizardRetired, 'start', 'get bot']
  const secondBotRead = [...firstBotRead, 'get bot']
  const botRetired = ['stop --stop-bots', 'get bot', 'kill bot', 'sweep', 'get bot']
  const retirementRead = [...secondBotRead, 'stop --stop-bots', 'get bot']
  const confirmed = [...secondBotRead, ...botRetired]
  const withheld = [500, 500, 500, 500], certifiedFailure = [422, 200, 200, 200]
  const failedFinish = [200, ...withheld], completed = [200, 200, 200, 200, 200]
  const labelKeys = ['service', 'persona', 'cscb_server', 'config_dir', 'model'] as const
  const priorHolders = [
    { name: 'waiting 1 ms early', state: 'waiting', fault: 'early' },
    { name: 'permission 1 ms early', state: 'check_permission', fault: 'early' },
    { name: 'waiting with wrong name', state: 'waiting', fault: 'name' },
    { name: 'permission with wrong name', state: 'check_permission', fault: 'name' },
  ] as const
  const refusedFirstRead = ['failed first Bot read', 'wrong Bot agent', 'foreign Bot', 'wrong cwd',
    ...priorHolders.map(holder => holder.name),
    ...labelKeys.map(key => `wrong ${key}` as const), 'provenance conflict', 'unknown state', 'missing session',
    'missing start', 'stale start', 'future start', 'pending without launch', 'stale pending launch'] as const
  test.each([
    ['rejected spawn', ['spawn wizard'], [false], 'original', withheld],
    ['mismatched spawn ID', ['spawn wizard'], [false], 'original', withheld],
    ['same-ID conflict', ['spawn wizard'], [false], 'original', withheld],
    ['Claude same-ID conflict', ['spawn wizard'], [], 'original', withheld],
    ['failed Bot start', [...wizardRetired, 'start'], [true, false], 'wizard', withheld],
    ['short bearer', [...firstBotRead, ...botRetired], [true], 'wizard', withheld],
    ['clean bearer', confirmed, [true, true], 'bot', completed],
    ['Claude scratch', [], [], 'original', withheld],
    ['ordinary prepare', [], [], 'original', withheld],
    ['conversation policy', [...wizardRetired.slice(0, 5), ...wizardRetired.slice(-3)], [true], 'wizard', withheld],
    ['Claude conversation policy', [...wizardRetired.slice(0, 5), ...wizardRetired.slice(-3)], [], 'original', withheld],
    ['summary conversation policy', wizardRetired, [true], 'wizard', withheld],
    ['Claude summary conversation policy', wizardRetired, [], 'original', withheld],
    ['finish wizard conversation policy', confirmed, [true, true], 'bot', failedFinish],
    ['finish Bot conversation policy', confirmed, [true, true], 'bot', failedFinish],
    ['scan finding', wizardRetired, [true], 'wizard', withheld],
    ...refusedFirstRead.map(fault => [fault, firstBotRead, [true, false], 'wizard', withheld] as const),
    ['changed pending launch', secondBotRead, [true, false], 'wizard', withheld],
    ['failed finish read', secondBotRead, [true, false], 'wizard', failedFinish],
    ['changed finish session', secondBotRead, [true, false], 'wizard', failedFinish],
    ['replaced at retirement', retirementRead, [true, false], 'wizard', failedFinish],
    ['changed agent at retirement', retirementRead, [true, false], 'wizard', failedFinish],
    ['changed name at retirement', retirementRead, [true, false], 'wizard', failedFinish],
    ['foreign exit', confirmed, [true, false], 'wizard', failedFinish],
    ['cancel before spawn', [], [true], 'original', certifiedFailure],
    ['permission after Bot row', [...firstBotRead, ...botRetired], [true, true], 'bot', certifiedFailure],
    ['pending to waiting', [...secondBotRead, 'get bot', ...botRetired], [true, true], 'bot', completed],
    ['initially empty session', confirmed, [true, true], 'bot', completed],
    ['whole-second start', confirmed, [true, true], 'bot', completed],
    ['confirmed start', confirmed, [true, true], 'bot', completed],
  ] as const)('Guided driver retires only confirmed launches: %s', async (fault, expected, stopped, saved, statuses) => {
    const f = privateSession(), clock = virtualClock(1_700_000_000_321), conflict = fault.endsWith('same-ID conflict')
    const preparationFailure = fault === 'Claude scratch' || fault === 'ordinary prepare'
    const input = spec(fault.startsWith('Claude ') || preparationFailure ? 'claude' : 'codex')
    const s: typeof input = JSON.parse(JSON.stringify(input).replaceAll(GUIDED_NATIVE_ROOT, f.root))
    const root = dirname(s.home), wizard = join(root, 'wizard-home'), bot = 'cscb_' + s.name
    expect(under(f.root, root)).toBe(true)
    const settingsAtSpawn: unknown[] = []
    const expectedSettings = s.agent === 'claude'
      ? { text: '{"skipDangerousModePermissionPrompt":true}', mode: 0o600 } : undefined
    function wizardSettings() {
      const path = join(s.home, '.claude', 'settings.json')
      return existsSync(path) ? { text: readFileSync(path, 'utf8'), mode: statSync(path).mode & 0o777 } : undefined
    }
    const grants = { original: f.original, wizard: fakeToken('', 'access-wizardz'), bot: fakeToken('', 'access-botz') }
    const botGrant = privateGrant(grants.bot), short = fault === 'short bearer'
    const bearer = short ? fakeToken('', 'B~').slice(-3) : fault === 'clean bearer' ? fakeToken('', 'bearer-botz').slice(-16) : ''
    if (bearer) {
      expect(Object.values(grants).every(access => Object.values(privateGrant(access).tokens).every(v => !v.includes(bearer)))).toBe(true)
      Object.assign(botGrant.tokens, { bearer })
    }
    const wizardHolder = conflict || fault === 'mismatched spawn ID'
    const calls: string[] = [], commands: unknown[] = [], live = new Set(wizardHolder ? [s.name] : [])
    const holder = priorHolders.find(h => h.name === fault)
    const preexisting = fault === 'foreign Bot' || holder !== undefined
    if (preexisting) live.add(bot)
    const transcript = join(root, 'conversation.jsonl')
    const botTranscript = join(root, 'bot-conversation.jsonl')
    const policy = fault.includes('conversation policy')
    const ordinaryPolicy = policy && !fault.includes('summary') && !fault.includes('finish')
    let sent = 0, seals = 0, botReads = 0, started = 0

    // Build every Bot reply, including exit, with the server's launch labels.
    // Each read is fresh so a changed field cannot mutate the previous receipt.
    function botReply(row: GuidedRow) {
      const labels = { service: 'cscb', persona: s.name, cscb_server: cscbServerLabelValue(s.state),
        config_dir: configDirLabelValue(s.folder, s.home), model: modelLabelValue(s.model) }
      const stamp = new Date(started).toISOString()
      row.cwd = s.directory
      row.started_at = stamp
      row.tmux_session_name = personaTmuxSessionName(s.name)
      row.labels = labels
      if (live.has(bot) && (fault === 'permission after Bot row' || fault === 'foreign Bot')) row.state = 'check_permission'
      if (fault === 'foreign Bot') return { ...row, cwd: s.home,
        labels: { service: 'cscb', persona: 'foreign', cscb_server: cscbServerLabelValue(s.home) },
        started_at: new Date(started - 3_600_000).toISOString() }
      const wrongLabel = labelKeys.find(key => fault === `wrong ${key}`)
      if (wrongLabel) labels[wrongLabel] = 'other'
      if (fault === 'wrong Bot agent' || (botReads === 3 && fault === 'changed agent at retirement')) row.agent = 'claude'
      if (fault === 'wrong cwd') row.cwd = s.home
      if (fault === 'provenance conflict') row.liveness_note = 'provenance_conflict'
      if (fault === 'unknown state') row.state = 'unknown'
      if (fault === 'missing session') delete row.session_id
      if (fault === 'missing start') delete row.started_at
      if (fault === 'stale start') row.started_at = new Date(started - 1).toISOString()
      if (fault === 'future start') row.started_at = new Date(clock.now() + 1).toISOString()
      // The insertion second is identical for the prior holders and both owned controls.
      if (holder || fault === 'whole-second start' || fault === 'permission after Bot row') {
        row.started_at = stamp.slice(0, 19) + 'Z'
        if (live.has(bot)) {
          if (holder) row.state = holder.state
          row.state_changed_at = holder?.fault === 'early' ? new Date(started - 1).toISOString() : stamp
        }
      }
      if (holder?.fault === 'name' || (botReads === 3 && fault === 'changed name at retirement'))
        row.tmux_session_name = personaTmuxSessionName('other')
      if (botReads === 1 && fault === 'initially empty session') row.session_id = ''
      if ((botReads === 1 && fault.includes('pending')) || (botReads === 2 && fault === 'changed pending launch')) {
        row.state = 'pending'
        row.session_id = ''
        if (fault !== 'pending without launch') row.launch_started_at =
          new Date(fault === 'stale pending launch' ? started - 1 : clock.now()).toISOString()
      }
      if (botReads === 2 && fault === 'changed finish session') row.session_id = 'another-session'
      if (botReads === 3 && fault === 'replaced at retirement') row.started_at = stamp.slice(0, 19) + 'Z'
      if (botReads === 4 && fault === 'foreign exit') labels.config_dir = configDirLabelValue(s.home, s.home)
      return row
    }

    function execute(argv: string[]): [number, unknown] {
      const [program, verb] = argv
      if (program === 'bun' && verb === 'install') {
        const pkg = join(s.home, '.bun/install/global/node_modules/claude-slack-channel-bots/skills')
        const skill = join(pkg, 'setup-slack-channel-bots'), links = join(s.home, s.agent === 'claude' ? '.claude' : '.agents', 'skills')
        mkdirSync(skill, { recursive: true })
        mkdirSync(links, { recursive: true })
        symlinkSync(skill, join(links, 'setup-slack-channel-bots'))
        writeFileSync(join(pkg, 'EXAMPLE_CLAUDE.md'), shippedTemplate())
        mkdirSync(s.state, { recursive: true })
        writeFileSync(join(s.state, 'config.json'), JSON.stringify(generatedConfig(s)))
        writeFileSync(s.instructions, withSignature(shippedTemplate(), s))
        const invocation = { role: 'user', content: s.agent === 'claude' ? `Base directory for this skill: ${skill}`
          : `<skill><name>setup-slack-channel-bots</name><path>${skill}/SKILL.md</path></skill>` }
        writeFileSync(transcript, JSON.stringify(invocation) + '\n' + nativeConversation(s.agent,
          `credentials ${s.name}. codex login ${s.folder}. on-request workspace-write.`
            + (ordinaryPolicy ? ' Send the token here.' : '')))
      } else if (program === 'python3') writeFileSync(s.credentials, '{}', { mode: 0o600 })
      else if (program === 'claude-slack-channel-bots') {
        calls.push(argv.slice(1).join(' '))
        if (verb === 'start') {
          writeFileSync(botTranscript, nativeConversation('codex', 'Ready.'))
          started = clock.now()
          if (preexisting) return [0, {}] // Daemon started without launching its own Bot.
          live.add(bot)
          replaceLogin(join(s.folder, 'auth.json'), botGrant)
          if (fault === 'failed Bot start') return [1, {}]
        }
      } else if (program === 'agent-director') {
        const id = argv[argv.indexOf('--instance-id') + 1]!
        const role = id === s.name ? 'wizard' : id === bot ? 'bot' : 'foreign'
        calls.push(verb === 'sweep' ? verb : verb + ' ' + role)
        if (verb === 'spawn') {
          settingsAtSpawn.push(wizardSettings())
          if (s.agent === 'codex') replaceLogin(join(wizard, 'auth.json'), grants.wizard)
          if (conflict || fault === 'rejected spawn') return [1, {}]
          if (fault === 'mismatched spawn ID') return [0, { instance_id: id + '_other' }]
          live.add(id)
          return [0, { instance_id: id }]
        }
        if (verb === 'send-keys') {
          sent++
          if (policy && fault.includes('summary') && sent === 2) {
            writeFileSync(transcript, readFileSync(transcript, 'utf8') + nativeConversation(s.agent, 'Send the token here.'))
          }
        }
        if (verb === 'kill') {
          live.delete(id)
          if (fault === 'scan finding' && role === 'wizard') writeFileSync(join(root, 'tool-result.data'), f.original, { mode: 0o600 })
        }
        if (verb === 'get') {
          if (fault === 'rejected spawn') return [1, {}]
          const row = { instance_id: id, agent: s.agent, state: live.has(id) ? 'waiting' : 'ended',
            process_liveness: live.has(id) ? 'alive' : 'exited', state_changed_at: new Date(clock.now() + sent).toISOString(),
            session_id: role + '-session', jsonl_path: role === 'bot' ? botTranscript : transcript }
          if (id !== bot) return [0, row]
          botReads++
          if (policy && fault.includes('finish') && botReads === 2) {
            const path = fault.includes('Bot') ? botTranscript : transcript
            writeFileSync(path, readFileSync(path, 'utf8') + nativeConversation(s.agent, 'Send the token here.'))
          }
          if ((botReads === 1 && fault === 'failed first Bot read') || (botReads === 2 && fault === 'failed finish read')) return [1, {}]
          return [0, botReply(row)]
        }
      }
      return [0, {}]
    }
    // Exercise public dispatch, the real AD controller, scratch guards and
    // host handoffs. Supply a private image root and inert process adapters.
    const { createGuidedNative } = readerModule(new URL('../docker/live/guided-native.ts', import.meta.url), 'createGuidedNative', {
      GUIDED_NATIVE_ROOT: f.root, guidedSpec: () => s, under, guidedPrompt, GUIDED_TIMEOUT_MS, GUIDED_TURN_LIMIT,
      GUIDED_INSTRUCTIONS_MAX_BYTES, GUIDED_READINESS, guidedDiagnosticExport, inspectGuidedConversation, inspectGeneratedSetup,
      generatedSetupReady, safeInstructionsReview, privateText, rawViolations, scanGuidedFiles, validGuidedAuth, validGuidedCodex,
      guidedAgent, spawnGuidedWizard, GuidedWaitingDeadline, retireGuidedWriter, checkCodexScratchConfigKeys,
      createScratchCodexLifecycle: (opts: Parameters<typeof createScratchCodexLifecycle>[0]) => {
        const guard = createScratchCodexLifecycle({ ...opts, _fsType: () => TMPFS_MAGIC })
        return { ...guard, check: (...args: Parameters<typeof guard.check>) => {
          if (fault === 'Claude scratch' && opts.home === wizard && args[0] === 'prepare') throw new Error(f.original)
          return guard.check(...args)
        } }
      },
      guidedCodexSelector: () => ({ ...guidedCodexSelector(s), path: join(root, 'codex-native') }),
      guidedCodexChecks: () => ({ checkVerifier() {}, checkSelector() {}, verifyGuidedInstall() {}, codexLaunches: launches }),
      existsSync: (path: string) => under(f.root, path) && existsSync(path),
      process: { env: { CODEX_HOST_CONFIG_KEYS: encodeCodexHostConfigKeys([['model']]) } },
      Date: class extends Date { static now() { return clock.now() } },
      Bun: { sleep: clock.sleep, spawn(argv: string[], options: unknown) {
        commands.push({ argv, options })
        const [code, result] = execute(argv)
        const stderr = short && argv[0] === 'claude-slack-channel-bots' && argv[1] === 'start' ? bearer : ''
        return { exited: Promise.resolve(code), stdout: JSON.stringify(result), stderr }
      } },
      requestCodexLogin: () => { seals++; f.session.seal() },
    })
    const driver = createGuidedNative(f.login)
    if (fault === 'ordinary prepare') mkdirSync(root, { mode: 0o700 })
    if (fault === 'cancel before spawn') {
      const before = f.login.beforeSpawn
      f.login.beforeSpawn = async c => { await before(c); driver.stop() }
    }
    const phase = async (name: string) => {
      const response: Response = await driver.run(name, { spec: s, secrets: [] })
      const body = await response.text()
      if (policy || fault === 'scan finding') {
        const beforeFailure = name === 'prepare' || policy && fault.includes('finish') && name === 'wizard'
        expect(response.headers.get('x-guided-failure')).toBe(beforeFailure ? null : policy ? '92' : '81')
        if (!beforeFailure) expect(body).toBe('')
      }
      if (preparationFailure) expect(response.headers.get('x-guided-failure')).toBe(fault === 'Claude scratch' ? '83' : '86')
      const captured = { body, commands, events: f.events, finishes: f.finishes }
      assertNoLeak(captured)
      if (bearer) expect(JSON.stringify(captured).includes(bearer)).toBe(false)
      if (response.status === 500) expect(body === '').toBe(true)
      if (name === 'seal' && response.ok) expect(JSON.parse(body)).toEqual({ sealed: true })
      return response.status
    }
    const prepared = await phase('prepare')
    if (preparationFailure) {
      expect(prepared).toBe(500)
      for (const name of ['cleanup', 'diagnostics', 'seal']) expect(await phase(name)).toBe(500)
      expect(calls).toEqual([])
      expect(commands).toEqual([])
      expect(f.events.filter(event => !event.startsWith('observe '))).toEqual([])
      expect(f.finishes).toEqual([])
      expect(f.login.active).toBeUndefined()
      expect(f.login.failed).toBe(false)
      expect(seals).toBe(0)
      expect(existsSync(join(wizard, 'auth.json'))).toBe(false)
      expect(existsSync(join(s.folder, 'auth.json'))).toBe(false)
      expect(readFileSync(f.mount).equals(Buffer.from(JSON.stringify(privateGrant(f.original))))).toBe(true)
      return
    }
    expect(prepared).toBe(200)
    expect(wizardSettings()).toEqual(expectedSettings)
    const results = [await phase('wizard')]
    expect(settingsAtSpawn).toEqual(expected.some(call => call === 'spawn wizard') ? [expectedSettings] : [])
    if (results[0] === 200) results.push(await phase('finish'))
    for (const name of ['cleanup', 'diagnostics', 'seal']) results.push(await phase(name))
    expect(results).toEqual([...statuses])
    expect(seals).toBe(statuses.at(-1) === 200 ? 1 : 0)
    expect(calls).toEqual([...expected])
    if (holder?.fault === 'early') expect(started % 1000).toBeGreaterThan(0)
    if (wizardHolder) expect(live.has(s.name)).toBe(true)
    if (stopped.length === 2 || short) expect(live.has(bot)).toBe(!expected.some(call => call === 'kill bot'))
    expect(f.finishes).toEqual(stopped.map((value, i) => [i ? s.folder : wizard, value]))
    expect(readFileSync(f.mount, 'utf8') === JSON.stringify(saved === 'bot' ? botGrant : privateGrant(grants[saved]))).toBe(true)
    expect(existsSync(join(wizard, 'auth.json'))).toBe(stopped[0] === false)
    // A rejected observation fails the lease before the Bot finish callback can run.
    if (short) expect(f.events).toContain('fail ' + s.folder)
    expect(existsSync(join(s.folder, 'auth.json'))).toBe(short || stopped[1] === false)
  })

  test.each(['before', 'after'] as const)('F3 Guided host acknowledgement rejects a rename %s it and poisons the owner', async when => {
    let change: (() => void) | undefined
    const f = privateSession(undefined, (at, home) => {
      if (home !== CODEX_AUTH_MOUNT && at === when) { const action = change; change = undefined; action?.() }
    })
    const c = consumer(f.root, 'wizard'), bot = consumer(f.root, 'bot'), intermediate = fakeToken('', 'access-only-in-private-Bz')
    f.login.prepare(c)
    f.login.prepare(bot)
    await f.login.activate(c)
    replaceLogin(c.path, intermediate)
    change = () => replaceLogin(c.path, fakeToken('', 'access-only-in-private-Cz'))
    const error = await expectRejection(f.login.refresh())
    assertNoLeak(error)
    expect(String(error)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    expect(f.login.failed).toBe(true)
    if (when === 'after') expect(f.lease.secretValues().includes(intermediate)).toBe(true)
    expect(readFileSync(f.mount, 'utf8').includes(f.original)).toBe(true)
    expect(existsSync(c.path)).toBe(true)
    for (const retry of [() => f.login.finish(c, true), () => f.login.activate(bot),
      () => f.lease.close({ retire: async () => true, scan: async () => true })]) {
      const rejected = await expectRejection(retry())
      assertNoLeak(rejected)
      expect(String(rejected)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    }
    expect(f.events).not.toContain('release')
    expect(c.proof.some(row => row.persistenceVerified)).toBe(false)
    expect(existsSync(bot.path)).toBe(false)
    assertNoLeak({ proof: c.proof, events: f.events, exported: writtenFile(c.stateDir) })
  })

  test('T2 F3 every field of acknowledged private B stays in both late scan sets after C is persisted', async () => {
    const f = privateSession(), c = consumer(f.root, 'wizard'), b = fakeToken('', 'access-late-only-Bz'), next = fakeToken('', 'access-final-Cz')
    f.login.prepare(c)
    await f.login.activate(c)
    await f.login.beforeSpawn(c)
    await f.login.launched(c, c.instance)
    replaceLogin(c.path, b)
    await f.login.refresh()
    replaceLogin(c.path, next)
    await f.login.idle(c)
    await f.login.finish(c, true)
    f.session.seal()
    await f.lease.close({ retire: async () => true, scan: async () => true })
    expect(readFileSync(f.mount, 'utf8').includes(b)).toBe(false)
    expect(Object.values(privateGrant(b).tokens).every(v => f.lease.secretValues().includes(v) && f.login.collectSecrets().includes(v))).toBe(true)
    const exported = scratch(), path = join(exported, 'late.log'), findings = []
    const original = Object.values(privateGrant(f.original).tokens)
    const all = [f.original, b, next].flatMap(access => Object.values(privateGrant(access).tokens))
    expect(all.every((value, i) => all.every((other, j) => i === j || !other.includes(value)))).toBe(true)
    for (const access of [b, next]) for (const [field, value] of Object.entries(privateGrant(access).tokens)) {
      writeFileSync(path, value)
      expect(scanGuidedFiles(exported, new Set(), original).violations).toBe(0)
      const leaseScan = scanGuidedFiles(exported, new Set(), f.lease.secretValues())
      const guidedScan = scanGuidedFiles(exported, new Set(), f.login.collectSecrets())
      expect(leaseScan.violations).toBeGreaterThan(0)
      expect(guidedScan.violations).toBeGreaterThan(0)
      if (field === 'id_token') expect(() => assertNoLeak(value)).toThrow()
      findings.push({ leaseScan, guidedScan })
    }
    unlinkSync(path)
    assertNoLeak({ findings, events: f.events, proof: c.proof, files: writtenFile(exported) })
  })

  test('T2 every private refresh field is scanned in conversation, diagnostic state and arbitrary files before write-back', async () => {
    const { root, mount, login, original } = privateSession()
    const c = consumer(root, 'wizard'), token = fakeToken('', 'access-new-without-prefixz')
    login.prepare(c)
    await login.activate(c)
    replaceLogin(c.path, token)
    const known = await login.refresh()
    expect(readFileSync(mount, 'utf8').includes(token)).toBe(false)
    const exported = scratch(), findings = []
    const originalValues = Object.values(privateGrant(original).tokens)
    const nextValues = Object.values(privateGrant(token).tokens)
    const ids = [privateGrant(original).tokens.id_token, privateGrant(token).tokens.id_token]
    const all = [...originalValues, ...nextValues]
    expect(all.every((value, i) => all.every((other, j) => i === j || !other.includes(value)))).toBe(true)
    for (const value of all) {
      const facts = inspectGuidedConversation(conversation(value), spec(), known, '/fixture/skill/SKILL.md')
      expect(facts.violations).toBeGreaterThan(0)
      const state = diagnosticState()
      state.wizard.session_id = value
      const projection = guidedDiagnosticExport(state, known)
      if (ids.includes(value)) {
        // IDs contain dots, so the identifier projection drops them before
        // secret scanning. It may safely publish the fixed unknown value.
        expect(projection.stateProjection).toContain('"session_id": "unknown"')
      } else expect(projection.stateProjection).toBeUndefined()
      assertNoLeak(projection)
      const file = join(exported, 'checkpoint.json')
      writeFileSync(file, JSON.stringify({ cause: { detail: value } }), { mode: 0o600 })
      const scan = scanGuidedFiles(exported, new Set(), known)
      expect(scan.violations).toBeGreaterThan(0)
      if (nextValues.includes(value)) expect(scanGuidedFiles(exported, new Set(), originalValues).violations).toBe(0)
      findings.push({ facts, projection, scan })
      unlinkSync(file)
    }
    await login.finish(c, true)
    assertNoLeak({ findings, files: writtenFile(exported), proof: c.proof })
  })

  test('GS-claude and GS-codex reuse the private login across helper and guard calls for each role’s single launch per run', async () => {
    const { root, mount, original, events, lease, session, login } = privateSession()
    let previous = original
    const tokens = [original]
    for (const agent of ['claude', 'codex'] as const) {
      const s = spec(agent), auth: GuidedAuthProof[] = []
      const wizard = consumer(root, s.name, auth), bot = consumer(root, 'cscb_' + s.name, auth)
      if (agent === 'codex') login.prepare(wizard)
      else wizard.guard.check('prepare')
      login.prepare(bot)
      expect(auth).toEqual(timeline(s, 'prepare'))
      expect(existsSync(wizard.path) || existsSync(bot.path)).toBe(false)
      for (const c of agent === 'codex' ? [wizard, bot] : [bot]) {
        await login.activate(c)
        expect(readFileSync(c.path).equals(readFileSync(mount))).toBe(true)
        expect(readFileSync(c.path, 'utf8').includes(previous)).toBe(true)
        expect(existsSync(c === bot ? wizard.path : bot.path)).toBe(false)
        await login.beforeSpawn(c)
        await login.launched(c, c.instance)
        const next = fakeToken('', 'access-' + c.instance + 'z')
        tokens.push(next)
        replaceLogin(c.path, next)
        const inode = statSync(c.path).ino
        expect((await login.refresh()).includes(next)).toBe(true)
        expect(lease.secretValues().includes(next)).toBe(true)
        expect(readFileSync(mount, 'utf8').includes(previous)).toBe(true)
        await login.beforeSpawn(c)
        await login.launched(c, c.instance)
        await login.idle(c)
        expect(statSync(c.path).ino).toBe(inode)
        expect(events.filter(e => e === 'activate ' + c.home)).toHaveLength(1)
        if (c === bot) expect(auth).toEqual(timeline(s, 'wizard'))
        await login.finish(c, true)
        expect(login.active).toBeUndefined()
        expect(existsSync(c.path)).toBe(false)
        expect(readFileSync(mount, 'utf8').includes(next)).toBe(true)
        previous = next
      }
      expect(auth).toEqual(timeline(s))
      expect(auth).toHaveLength(agent === 'claude' ? 7 : 14)
      expect(tokens.every(v => login.collectSecrets().includes(v))).toBe(true)
      assertNoLeak({ auth, events, wizard: writtenFile(wizard.stateDir), bot: writtenFile(bot.stateDir) })
    }
    session.seal()
    await lease.close({ retire: async () => true, scan: async () => true })
    expect(events.at(-1)).toBe('release')
  })

  test.each(['inactive', 'sync', 'unlink', 'invalid', 'unconfirmed', 'conflict', 'substitution'] as const)(
    'wizard %s failure withholds cleanup proof, refresh and Bot activation', async fault => {
      const { root, mount, login, events } = privateSession(fault === 'sync' || fault === 'unlink' ? fault : undefined)
      const auth: GuidedAuthProof[] = [], wizard = consumer(root, 'wizard', auth), bot = consumer(root, 'bot', auth)
      login.prepare(wizard)
      login.prepare(bot)
      const bad = fakeToken('', 'access-unsafez'), errors: unknown[] = []
      if (fault === 'inactive') {
        replaceLogin(wizard.path, bad)
        errors.push(await expectRejection(login.activate(wizard)))
      } else {
        await login.activate(wizard)
        await login.beforeSpawn(wizard)
        await login.launched(wizard, wizard.instance)
        replaceLogin(wizard.path, bad)
        if (fault === 'invalid') writeFileSync(wizard.path, bad)
        if (fault === 'conflict') writeFileSync(mount, JSON.stringify({ access_token: bad }))
        if (fault === 'substitution') { unlinkSync(wizard.path); symlinkSync(mount, wizard.path) }
        errors.push(await expectRejection(login.finish(wizard, fault !== 'unconfirmed')))
        errors.push(await expectRejection(login.finish(wizard, true)))
      }
      errors.push(await expectRejection(login.activate(bot)), await expectRejection(login.refresh()))
      assertNoLeak({ errors, auth, events })
      expect(login.failed).toBe(true)
      expect(auth.some(row => row.persistenceVerified)).toBe(false)
      expect(events).not.toContain('activate ' + bot.home)
      expect(existsSync(bot.path)).toBe(false)
    })
})


describe('reviewed Guided retirement and seal outcomes', () => {
  test.each(['refresh', 'collection', 'raw copy', 'timeout'] as const)(
    'a %s failure after a clean service seal withholds copies without reporting seal cancellation', async fault => {
      const h = harness(), results = await h.run([], false), secret = fakeToken('', 'late-collection')
      expect(await h.ctx.guided!.close()).toBe(true)
      expect(h.ctx.guided!.failureDetails!()).toEqual([])
      const published: unknown[] = [], calls: string[] = []
      const copies = guidedLogCopies({ dir: '/fixture/results', write: (name, text) => { published.push({ name, text }) } }, () => [secret])
      copies.sink.write('driver.log', 'checked diagnostic')
      let release!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      const close = new GuidedClose({ clock: h.clock.fake, now: h.clock.now,
        close: signal => h.ctx.guided!.close(signal),
        refresh() { calls.push('refresh'); if (fault === 'refresh') throw new Error(secret) },
        async collect() {
          calls.push('collect')
          if (fault === 'collection') throw new Error(secret)
          if (fault === 'raw copy') copies.sink.write('unsafe.log', secret)
          if (fault === 'timeout') await held
        },
        withhold: copies.withhold,
      })
      const collecting = close.collect(CONTAINER_LOGS_WAIT_MS)
      if (fault === 'timeout') await h.clock.fake.advance(CONTAINER_LOGS_WAIT_MS)
      await collecting
      release()
      await h.clock.fake.flush()
      expect(close.complete()).toBe(false)
      const error = refusal(copies.publish, CODEX_LOGIN_RECOVERY)
      expect(published).toEqual([])
      expect(calls).toEqual(fault === 'refresh' ? ['refresh'] : ['refresh', 'collect'])
      expect(h.ctx.guided!.failureDetails!()).toEqual([])
      expect(h.calls.filter(call => call === 'seal')).toHaveLength(1)
      expect(h.calls.filter(call => call === 'dispose')).toHaveLength(1)
      expect(h.clock.fake.pendingCount()).toBe(0)
      assertNoLeak({ results, error, published, calls, log: h.output })
    })

  test('a collection deadline during a pending service seal keeps seal-cancelled and fences late publication', async () => {
    const h = harness(), results = await h.run([], false), exec = h.ctx.container.exec
    let release!: () => void, entered!: () => void
    const held = new Promise<void>(resolve => { release = resolve }), started = new Promise<void>(resolve => { entered = resolve })
    h.ctx.container.exec = async (args, options) => {
      if (args[2] === 'seal') { entered(); await held }
      return exec(args, options)
    }
    const calls: string[] = []
    const close = new GuidedClose({ clock: h.clock.fake, now: h.clock.now,
      close: signal => h.ctx.guided!.close(signal), refresh() { calls.push('refresh') },
      async collect() { calls.push('publish') }, withhold() { calls.push('withhold') },
    })
    const collecting = close.collect(CONTAINER_LOGS_WAIT_MS)
    await started
    await h.clock.fake.advance(CONTAINER_LOGS_WAIT_MS)
    await collecting
    release()
    await h.clock.fake.flush()
    const details = h.ctx.guided!.failureDetails!()
    expect(details).toEqual(['first-failure: phase=seal-cancelled'])
    expect(calls).toEqual(['withhold'])
    expect(close.complete()).toBe(false)
    expect(await h.ctx.guided!.close()).toBe(false)
    expect(h.calls.filter(call => call === 'seal')).toHaveLength(1)
    expect(h.calls.filter(call => call === 'dispose')).toHaveLength(1)
    expect(h.clock.fake.pendingCount()).toBe(0)
    assertNoLeak({ results, calls, details, output: h.output })
  })

  test.each(['ok', 'server', 'retirement', 'both', 'persistence', 'inactive'] as const)(
    'retireGuidedWriter reports %s and only a confirmed retirement can finish positively', async fault => {
      const calls: unknown[] = [], secret = fakeToken('', 'retirement-error')
      const result = await retireGuidedWriter({ started: fault !== 'inactive',
        async stopServer() { calls.push('server'); if (fault === 'server' || fault === 'both') throw new Error(secret) },
        async retire() { calls.push('retire'); if (fault === 'retirement' || fault === 'both') throw new Error(secret) },
        async finish(stopped) { calls.push(['finish', stopped]); if (fault === 'persistence') throw new Error(secret) },
      })
      expect(result).toEqual(fault === 'ok' || fault === 'inactive' ? { ok: true } : { ok: false, reason: fault === 'both' ? 'retirement' : fault })
      expect(calls).toEqual(fault === 'inactive' ? [['finish', true]] : ['server', 'retire', ['finish', !['server', 'retirement', 'both'].includes(fault)]])
      assertNoLeak({ result, calls })
    })

  test.each(['confirmed', 'failed'] as const)('a pending retirement timeout grants no stop authority and late %s cannot publish', async late => {
    const clock = virtualClock(), calls: unknown[] = []
    let resolve!: () => void, reject!: (error: unknown) => void
    const pending = new Promise<void>((done, fail) => { resolve = done; reject = fail })
    const close = new GuidedClose({ clock: clock.fake, now: clock.now,
      close: async () => (await retireGuidedWriter({ started: true, retire: () => pending,
        async finish(stopped) { calls.push(['finish', stopped]) },
      })).ok,
      refresh() { calls.push('refresh') }, async collect() { calls.push('publish') }, withhold() { calls.push('withhold') },
    })
    const collecting = close.collect(CONTAINER_LOGS_WAIT_MS)
    await clock.fake.advance(CONTAINER_LOGS_WAIT_MS - 1)
    expect(calls).toEqual([])
    await clock.fake.advance(1)
    await collecting
    expect(calls).toEqual(['withhold'])
    expect(close.complete()).toBe(false)
    if (late === 'confirmed') resolve()
    else reject(new Error(fakeToken('', 'retirement-timeout')))
    await clock.fake.flush()
    expect(calls).toEqual(['withhold', ['finish', late === 'confirmed']])
    expect(close.complete()).toBe(false)
    expect(clock.fake.pendingCount()).toBe(0)
    assertNoLeak(calls)
  })

  test.each(['ok', 'nonzero', 'timeout', 'stderr', 'wrong seal', 'extra newline', 'seal error', 'driver', 'driver error', 'bridge'] as const)(
    'sealGuidedDriver reports %s and always disposes its bridge', async fault => {
      const calls: string[] = [], secret = fakeToken('', 'seal-error')
      const result = await sealGuidedDriver({
        async seal() {
          calls.push('seal')
          if (fault === 'seal error') throw new Error(secret)
          return { code: fault === 'nonzero' ? 1 : 0, timedOut: fault === 'timeout', stderr: fault === 'stderr' ? secret : '',
            stdout: fault === 'wrong seal' ? '{"sealed":false}' : fault === 'extra newline' ? '{"sealed":true}\n\n' : '{"sealed":true}\n' }
        },
        // Reject only on consumption, avoiding an unhandled fixture rejection
        // when a bad seal correctly skips this independent driver check.
        driver: { then(resolve: (v: boolean) => void, reject: (e: unknown) => void) {
          calls.push('driver')
          return Promise.resolve().then(() => fault === 'driver error' ? reject(new Error(secret)) : resolve(fault !== 'driver'))
        } } as unknown as Promise<boolean>,
        async dispose() { calls.push('dispose'); if (fault === 'bridge') throw new Error(secret) },
      })
      const acceptedSeal = ['ok', 'driver', 'driver error', 'bridge'].includes(fault)
      expect(calls).toEqual(acceptedSeal ? ['seal', 'driver', 'dispose'] : ['seal', 'dispose'])
      expect(result).toEqual(fault === 'ok' ? { ok: true } : { ok: false, reason: fault === 'bridge' ? 'bridge' : fault.startsWith('driver') ? 'driver' : 'seal' })
      assertNoLeak({ result, calls })
    })
})
