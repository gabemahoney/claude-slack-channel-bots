import { expectRejection, expectRejectionToThrow, expectResolution } from './test-helpers/promise-assertions.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync, rmSync, readFileSync, statSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { guidedSpec, guidedPrompt, guidedProblems, guidedInputReceived, inspectGeneratedSetup, generatedSetupReady, safeInstructionsReview,
  guidedCodexChecks, guidedCodexLaunch, guidedCodexSelector, GUIDED_INSTRUCTIONS_MAX_BYTES, GUIDED_TURN_LIMIT, inspectGuidedConversation,
  type GuidedProjection, type GuidedCodexLaunch, type GuidedCodexIO } from '../ci-live/lib/guided-setup.ts'
import { guidedAgent, spawnGuidedWizard, GuidedWaitingDeadline } from '../ci-live/lib/guided-agent.ts'
import { privateText, scanGuidedFiles } from '../ci-live/lib/guided-files.ts'
import { createScratchCodexLifecycle, CODEX_AUTH_MOUNT, CODEX_NATIVE, CODEX_RELEASE, CODEX_VERIFIER } from '../ci-live/lib/codex-scratch.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys } from '../ci-live/lib/codex-config-keys.ts'
import { createGuidedService, guidedStateSink, GUIDED_DRIVER_FILES } from '../ci-live/lib/guided-run.ts'
import { guidedDiagnosticExport, GUIDED_STEPS, GUIDED_AD_STATES, GUIDED_READINESS, GUIDED_STATE_MAX_BYTES } from '../ci-live/lib/guided-diagnostics.ts'
import { GUIDED_CHECKS, guidedCompleteCheck } from '../ci-live/checks/guided-setup-checks.ts'
import { runChecks, verdictOf } from '../ci-live/checks/framework.ts'
import { DRY_RUN_IDS, type CheckContext } from '../ci-live/checks/context.ts'
import { Redactor } from '../ci-live/lib/redact.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, LEAK_SENTINEL, writtenFile } from './test-helpers/credentials.ts'
import { virtualClock } from './test-helpers/ci-live.ts'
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
function refusal(call: () => unknown): unknown {
  try { call() } catch (error) { return error }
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
function proof(s = spec(), codex = launches(s)): GuidedProjection {
  return {
    run: s.run, agent: s.agent, nonce: s.nonce, codex,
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
    const s = spec(agent), state = { ...diagnosticState(s, 'finish', 'finish'), spec: s, codex: launches(s) }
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

function conversation(text: string, tool = 'Read', input: unknown = { file_path: '/fixture/skill/SKILL.md' }) {
  return [
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '$setup-slack-channel-bots' }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: tool, input }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } },
  ].map(r => JSON.stringify(r)).join('\n') + '\n'
}

// This fake enforces the pinned AD distinction; it never launches anything.
async function wizardAd(args: string[]) {
  if (args[2] === 'codex' && args.includes('--delivery')) throw new Error('ErrDeliveryUnsupported')
  return { instance_id: args[4] }
}

function nativeConversation(agent: 'claude' | 'codex', text: string, command?: string) {
  if (agent === 'claude') return conversation(text, 'Bash', { command: command ?? 'true' })
  return [
    { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: command ?? 'true' }) } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } },
  ].map(r => JSON.stringify(r)).join('\n') + '\n'
}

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
    const key = fakeToken('sk-', 'codex'), part = Buffer.from(fakeToken('', 'session')).toString('base64url')
    const jwt = ['eyJ' + part, part, part].join('.')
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
      expect(() => inspectGuidedConversation(raw, spec(), [], '/fixture/skill/SKILL.md')).toThrow()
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
  const verifierDigests: string[] = [], verifierErrors: unknown[] = []
  const images = { claude: codexImage(spec('claude')), codex: codexImage(spec()) }
  let savedLaunches: GuidedCodexLaunch[] | undefined
  let current = spec(), posts = 0
  const service = createGuidedService({ model: current.model, nonce: () => current.nonce, secrets: () => secrets,
    source: file => file === 'install-real-codex.sh' ? checkoutVerifier() : '// inert injected fixture',
    restoreCredentials: () => calls.push('restore'), retainInstructions: (name, text) => { retained.push({ name, text }) },
    retainState: (name, text) => { if (stateDir) guidedStateSink(stateDir)(name, text); states.push({ name, text }); calls.push('retain-state') } })
  const ctx = {
    mode: 'real', runId: current.run, clock, runNotes: [], ids: { ...DRY_RUN_IDS, dHome: 'C0DHOME', coordination: 'C0COORD',
      bots: { ...DRY_RUN_IDS.bots, d: { userId: current.botUser, botId: current.botId, appId: 'A0APPD' } } },
    guided: service, creds: { moveDIntoMount: () => calls.push('credentials') },
    container: {
      name: 'cscb-live-1700000000', writeFile: async (_p: string, bytes: string) => { written.push(bytes) },
      exec: async (argv: string[], options?: { stdin?: string }) => {
        const phase = argv[2] ?? 'mkdir'
        const input = options?.stdin && JSON.parse(options.stdin)
        if (input) {
          current = input.spec
          if (phase === 'prepare' || phase === 'wizard') verifierDigests.push(input.verifierSha256)
        }
        calls.push(phase)
        const image = images[current.agent]
        let value: unknown = { prepared: true }
        if (phase === 'prepare') {
          savedLaunches = undefined
          try { await image.checks.verifyGuidedInstall(current, input.verifierSha256) }
          catch (error) {
            verifierErrors.push(error)
            // Even nominal success metadata must not override a nonzero exit.
            return { code: 1, stdout: JSON.stringify(value), stderr: fakeToken(BOT_TOKEN_PREFIX, 'old-image'), timedOut: false }
          }
        }
        if (fault === 'skill' && phase === 'prepare') value = { error_code: 'skill_unavailable' }
        if (phase === 'cleanup') value = { complete: true, sources: 9, violations: fault === 'raw' ? 1 : 0 }
        if (phase === 'wizard') {
          image.checks.checkVerifier(input.verifierSha256)
          await spawnGuidedWizard({ ad: wizardAd }, current)
          savedLaunches = image.checks.codexLaunches(current, image.rows, secrets)
          value = { instance: `cscb_${current.name}`, session: 'bot-session', codex: savedLaunches }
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
          ...diagnosticState(current, phase === 'wizard' ? 'wizard-turn' : phase, phase), spec: current,
          codex: phase === 'finish' || (phase === 'wizard' && fault !== 'wizard') ? savedLaunches : undefined,
        }, secrets) }
        return { code: phase === fault || fault === 'skill' && phase === 'prepare' ? 1 : 0, stdout: JSON.stringify(value), stderr: '', timedOut: false }
      },
    },
    human: { post: async () => `1700000010.00000${posts++}`,
      waitForBotMessage: async (_channel: string, _bot: unknown, ts: string) => ({ ts: `1700000011.${ts.split('.')[1]}`, thread_ts: ts,
        user: current.botUser, bot_id: current.botId, text: `SETUP-${current.nonce}` }) },
  } as unknown as CheckContext
  const run = (only: string[] = []) => runChecks([...GUIDED_CHECKS, guidedCompleteCheck], ctx, {
    only, available: new Set(['workspace']), now: clock.now, log: { info: s => output.push(s) },
  })
  return { ctx, run, calls, output, written, retained, states, secrets, verifierDigests, verifierErrors, images, posts: () => posts }
}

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
  function scratch() { const root = mkdtempSync(join(tmpdir(), 'guided-diagnostics-')); roots.push(root); return root }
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
    expect(error.message).toContain('failed at unknown')
    expect(error.message).toContain('wizard AD state unknown')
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
  test.each(['success', 'failure'] as const)('retains a real private state file on %s before cleanup', async outcome => {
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
    expect(h.calls.indexOf('retain-state')).toBeLessThan(h.calls.indexOf('cleanup'))
    expect(readFileSync(path, 'utf8')).toBe(beforeCleanup)
    assertNoLeak({ files: writtenFile(root), states: h.states })
  })
  test('raw errors, pane, transcript and extra state fields never enter exported or retained evidence', async () => {
    const root = scratch(), h = harness('wizard', '', root), raw = 'private unstructured diagnostics', secret = fakeToken(BOT_TOKEN_PREFIX, 'extra-state')
    const state = { ...diagnosticState(), error: raw, stdout: secret, stderr: raw, pane: raw, transcript: raw, spec: { credentials: secret } }
    const projected = guidedDiagnosticExport(state, [secret])
    wizardFailure(h, value => { Object.assign(value, projected, { error: raw, stdout: secret, stderr: raw, pane: raw }) })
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
    expect(error.message).toContain('failed at unknown (turn unknown/unknown; wizard AD state unknown;')
    expect(error.message).toContain('state projection withheld')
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
        return { code: 1, stdout: secret, stderr: secret, timedOut: fault === 'timeout' }
      }
      if (args[2] === 'diagnostics') {
        h.calls.push('diagnostics')
        expect(options?.timeoutMs).toBe(15_000)
        if (recovery === 'throwing') throw new Error(`${raw}: ${secret}`)
        // Refused/timed-out reads carry otherwise usable evidence, so ignoring
        // either transport guard would wrongly retain it and reveal its state.
        return { code: recovery === 'refused' ? 1 : 0,
          stdout: recovery === 'malformed' ? `${raw}: ${secret}` : JSON.stringify({
            ...guidedDiagnosticExport(diagnosticState(spec(), 'wizard-deadline'), []), error: `${raw}: ${secret}`,
          }), stderr: `${raw}: ${secret}`, timedOut: recovery === 'timed out' }
      }
      return exec(args, options)
    }
    const error = await failure(h)
    if (recovery === 'success') {
      expect(error.message).toContain(`failed at wizard-deadline (turn 7/${GUIDED_TURN_LIMIT}; wizard AD state working;`)
      expect(h.calls.slice(-4)).toEqual(['diagnostics', 'retain-state', 'cleanup', 'restore'])
      expect(h.states).toHaveLength(1)
    } else {
      expect(error.message).toContain('Guided Setup wizard failed at unknown (turn unknown/unknown; wizard AD state unknown;')
      for (const key of GUIDED_READINESS) expect(error.message).toContain(`${key}=unknown`)
      expect(error.message).toContain('state projection withheld: unavailable, invalid or scan finding')
      expect(h.ctx.runNotes).toEqual(['Guided Setup codex: Guided Setup state projection withheld: unavailable, invalid or scan finding'])
      expect(h.calls.slice(-3)).toEqual(['diagnostics', 'cleanup', 'restore'])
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
    expect(h.calls).toEqual([...atClose, 'restore'])
    expect(h.calls.filter(c => c === 'diagnostics')).toHaveLength(1)
    expect(h.calls).not.toContain('cleanup')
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
        value.stateProjection = JSON.stringify({ ...diagnosticState(), wizard: { session_id: fakeToken(BOT_TOKEN_PREFIX, 'skill-state') } })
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
  test.each(['mkdir', 'write', 'prepare', 'wizard', 'post', 'reply', 'finish'] as const)(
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
      const running = h.ctx.guided!.run('codex', h.ctx).then(() => null, error => error)
      await started
      const atClose = [...effects]
      expect(await h.ctx.guided!.close()).toBe(false)
      expect(h.ctx.guided!.complete()).toBe(false)
      release()
      const error = await running
      assertNoLeak({ error, logs: h.output, effects, files: h.written })
      expect(String(error)).toContain('cleanup cancelled')
      expect(effects).toEqual(atClose)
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
      expect(h.calls).toEqual([...atClose!, 'restore'])
      expect(h.ctx.guided!.complete()).toBe(false)
      assertNoLeak({ error, effects: h.calls, logs: h.output, files: h.written })
    },
  )
  test('the staged driver includes the full standalone import closure, including the canonical switch definition', () => {
    for (const file of GUIDED_DRIVER_FILES) {
      const path = join(import.meta.dir, '..', file === 'guided-native.ts' ? 'docker/live' : 'ci-live/lib', file)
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
    }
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
    expect(h.calls.slice(-2)).toEqual(['cleanup', 'restore'])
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
      const before = await expectResolution(h.run())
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
      expect(row.reason).toContain(boundary === 'wizard' ? 'wizard failed' : boundary === 'finish'
        ? 'Codex launch verification missing or mismatched' : 'state projection withheld')
      expect(row.evidence.some(line => line.startsWith('recorded: codex-native '))).toBe(false)
      expect(results.find(r => r.id === 'GS-complete')?.status).toBe('FAIL')
      if (boundary === 'wizard') expect(h.posts()).toBe(posts)
      else expect(h.states).toHaveLength(states)
      expect(h.calls.at(-1)).toBe('restore')
      expect(await expectResolution(h.ctx.guided!.close())).toBe(true)
    },
  )

  test('cancelled Guided close fences late native results and starts no second closer', async () => {
    const h = harness(), results = await h.run(), abort = new AbortController()
    const original = h.ctx.container.exec
    let release!: () => void, entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const pending = new Promise<void>(resolve => { release = resolve })
    h.ctx.container.exec = async (argv, options) => {
      if (argv[2] === 'cleanup') { entered(); await pending }
      return original(argv, options)
    }
    const closing = h.ctx.guided!.close(abort.signal)
    await started
    abort.abort()
    release()
    expect(await closing).toBe(false)
    expect(h.ctx.guided!.complete()).toBe(false)
    expect(h.calls.filter(c => c === 'cleanup')).toHaveLength(1)
    const error = await h.ctx.guided!.run('codex', h.ctx).then(() => null, error => error)
    expect(String(error)).toContain('after cleanup')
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
    await expectRejectionToThrow(h.io.submit('wizard', 'nonsecret answer', h.deadline))
    expect(h.calls.filter(c => c[0] === 'send-keys').length).toBeLessThanOrEqual(1)
    expect(h.calls.flat().some(c => /allow.pending|read-pane/.test(c))).toBe(false)
    assertNoLeak(h.calls)
  })
  test('retirement requires AD process exit and is idempotent only with exit evidence', async () => {
    const gone = agent([{ state: 'ended', process_liveness: 'exited' }])
    await gone.io.retire('wizard')
    expect(gone.calls.map(c => c[0])).toEqual(['get'])
    const unknown = agent([{ state: 'missing', process_liveness: 'unknown' }])
    await expectRejectionToThrow(unknown.io.retire('wizard'))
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
  function scratch() { const root = mkdtempSync(join(tmpdir(), 'guided-policy-')); roots.push(root); return root }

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
    'the %s selector keeps the AD probe separate from the %s launch', (agent, role) => {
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
  test('scratch auth target, private modes and native-written configuration are enforced at each checkpoint', () => {
    const root = scratch(), home = join(root, 'agent'), stateDir = join(root, 'guard')
    mkdirSync(home, { mode: 0o700 }); mkdirSync(stateDir, { mode: 0o700 })
    symlinkSync(CODEX_AUTH_MOUNT, join(home, 'auth.json'))
    const guard = createScratchCodexLifecycle({ root, home, stateDir, hostProjection: encodeCodexHostConfigKeys([['model']]), checkConfigKeys: checkCodexScratchConfigKeys })
    const checks = [guard.check()], errors: unknown[] = []
    expect(checks[0]!.nativeSpawnRecorded).toBe(false)
    rmSync(join(home, 'auth.json'))
    symlinkSync('/wrong/auth.json', join(home, 'auth.json'))
    errors.push(refusal(() => guard.check()))
    rmSync(join(home, 'auth.json'))
    symlinkSync(CODEX_AUTH_MOUNT, join(home, 'auth.json'))
    guard.beforeSpawn()
    writeFileSync(join(home, 'config.toml'), '[tui]\nscreen_reader_detection_done=true', { mode: 0o600 })
    errors.push(refusal(() => guard.check()))
    checks.push(guard.afterSpawn('wizard'), guard.check('cleanup'))
    expect(checks[1]!.nativeSpawnRecorded).toBe(true)
    expect(checks[2]!.allowed).toBe(true)
    writeFileSync(join(home, 'config.toml'), 'model="forbidden-copy"', { mode: 0o600 })
    errors.push(refusal(() => guard.check('cleanup')))
    writeFileSync(join(home, 'config.toml'), '[tui]\nscreen_reader_detection_done=true', { mode: 0o600 })
    chmodSync(home, 0o755)
    errors.push(refusal(() => guard.check()))
    assertNoLeak({ checks, errors, receipt: writtenFile(join(stateDir, 'codex-native-spawn.json')) })
    for (const error of errors) expect(String(error)).toContain('lifecycle contract failed')
  })
})
