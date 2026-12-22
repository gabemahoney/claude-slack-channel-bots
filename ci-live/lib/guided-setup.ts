/** Guided Setup evidence. Raw conversations are assessed inside containment,
 * before a bounded projection can leave it. No agent state comes from text. */
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { GuidedRow } from './guided-agent.ts'
import type { GuidedNativeSite } from './guided-diagnostics.ts'
import { rawViolations } from './guided-files.ts'
import { countKnownSecrets, countTokenShaped } from './redact.ts'
import { SWITCH_KEY } from './live-config.ts'
import { CODEX_NATIVE, CODEX_RELEASE, CODEX_VERIFIER } from './codex-scratch.ts'

export type SetupAgent = 'claude' | 'codex'
export const GUIDED_TIMEOUT_MS = 15 * 60_000
export const GUIDED_TURN_LIMIT = 12
export const GUIDED_SKILL = 'setup-slack-channel-bots'
export const GUIDED_NATIVE_ROOT = '/home/testuser/cscb-live/guided'

export interface GuidedSpec {
  run: string
  agent: SetupAgent
  nonce: string
  name: string
  home: string
  state: string
  directory: string
  folder: string
  credentials: string
  instructions: string
  model: string
  channels: string[]
  botUser: string
  botId: string
}

function guidedRoot(run: string, agent: SetupAgent, nonce: string) {
  return `${GUIDED_NATIVE_ROOT}/${run}-${agent}-${nonce}`
}

export function guidedSpec(run: string, agent: SetupAgent, nonce: string, model: string,
  channels: string[], botUser: string, botId: string): GuidedSpec {
  if (!['claude', 'codex'].includes(agent) || !/^[a-z0-9]{1,32}$/.test(run) || !/^[a-f0-9]{24}$/.test(nonce) || !/^[A-Za-z0-9._:/-]+$/.test(model)
    || channels.length !== 2 || new Set(channels).size !== 2 || !channels.every(c => /^C[A-Z0-9]+$/.test(c))
    || !/^U[A-Z0-9]+$/.test(botUser) || !/^B[A-Z0-9]+$/.test(botId)) throw new Error('Guided Setup identity is invalid')
  const root = guidedRoot(run, agent, nonce)
  const home = `${root}/home`, state = `${home}/.config/claude-slack-channel-bots`
  return { run, agent, nonce, name: `guided_${agent}_${nonce}`, home, state, directory: `${root}/work`, folder: `${root}/bot-home`,
    credentials: `${root}/credentials.json`, instructions: `${state}/guided-instructions.md`, model, channels, botUser, botId }
}

// --- Codex selection and per-launch proof

function selectorPath(s: GuidedSpec) {
  return `${guidedRoot(s.run, s.agent, s.nonce)}/codex-native`
}

export function guidedCodexSelector(s: GuidedSpec) {
  const root = guidedRoot(s.run, s.agent, s.nonce)
  const path = selectorPath(s)
  const config = `[launch]\ncodex_path = ${JSON.stringify(path)}\n`
  // AD execs this selector for both roles. Only the selected Agent Folder
  // can supply that role's proof. Never overwrite an earlier launch's file.
  const script = `#!/bin/bash
set -euo pipefail
[[ -f /etc/cscb-ci-image ]] || exit 70
case "$CODEX_HOME" in
  '${s.folder}') proof='${root}/guard-bot/codex-release.json' ;;
  ${s.agent === 'codex' ? `'${root}/wizard-home') proof='${root}/guard-wizard/codex-release.json' ;;` : ''}
  *) exit 70 ;;
esac
verify() {
  /usr/bin/env -i PATH=/usr/bin:/bin /bin/bash ${CODEX_VERIFIER} --verify ${CODEX_NATIVE}
}
expected() { printf '%s\\n' '${JSON.stringify(CODEX_RELEASE)}'; }
# AD probes this same selector before launch. Keep the launch file untouched.
if [[ $# == 1 && $1 == --version ]]; then
  verify 2>/dev/null | /usr/bin/cmp -s - <(expected)
  exec ${CODEX_NATIVE} "$@"
fi
[[ ! -e "$proof" && ! -L "$proof" ]] || exit 70
(
  umask 077
  set -C
  verify > "$proof"
  /usr/bin/cmp -s "$proof" <(expected)
)
exec ${CODEX_NATIVE} -c 'cli_auth_credentials_store="file"' -c 'tui.show_tooltips=false' -c 'approval_policy="on-request"' -c 'sandbox_mode="workspace-write"' "$@"
`
  return { path, config, script }
}

export interface GuidedCodexLaunch {
  instance: string
  selector: string
  selected: string
  release: typeof CODEX_RELEASE
}

export type GuidedCheckpoint = 'prepare' | 'activation' | 'launch' | 'idle' | 'recovery' | 'before-removal' | 'cleanup'
export interface GuidedAuthProof {
  instance: string
  checkpoint: GuidedCheckpoint
  authPhase: 'absent' | 'active' | 'cleaned'
  privateRegular: boolean
  persistenceVerified?: true
}

/** One ordered timeline. Both homes are prepared first, and a wizard
 * handoff must be complete before the Bot can have even an activation. */
export function validGuidedAuth(s: GuidedSpec, value: unknown, stage: 'prepare' | 'wizard' | 'finish' | 'partial' = 'finish'): value is GuidedAuthProof[] {
  if (!Array.isArray(value)) return false
  const bot = `cscb_${s.name}`
  const instances = s.agent === 'codex' ? [s.name, bot] : [bot]
  const expected = instances.map(instance => [instance, 'prepare'])
  if (stage !== 'prepare') for (const instance of instances) {
    const checkpoints = ['activation', 'launch', 'idle']
    if (instance !== bot || stage !== 'wizard') checkpoints.push('recovery', 'before-removal', 'cleanup')
    for (const checkpoint of checkpoints) expected.push([instance, checkpoint])
  }
  if (stage === 'partial' ? value.length > expected.length : value.length !== expected.length) return false
  return value.every((p, i) => {
    const [instance, checkpoint] = expected[i]!
    const cleaned = checkpoint === 'cleanup'
    const phase = cleaned ? 'cleaned' : checkpoint === 'prepare' ? 'absent' : 'active'
    return p?.instance === instance && p.checkpoint === checkpoint && p.authPhase === phase
      && p.privateRegular === (phase === 'active') && Object.keys(p).length === (cleaned ? 5 : 4)
      && (!cleaned || p.persistenceVerified === true)
  })
}

/** One compact line from --verify, including the final newline. A second
 * record or duplicate JSON key must not disappear in JSON.parse. */
export function guidedCodexLaunch(s: GuidedSpec, instance: string, output: string): GuidedCodexLaunch {
  if (output !== JSON.stringify(CODEX_RELEASE) + '\n') throw new Error('Guided Setup Codex verification failed')
  return { instance, selector: selectorPath(s), selected: CODEX_NATIVE, release: JSON.parse(output) }
}

export function validGuidedCodex(s: GuidedSpec, value: unknown): value is GuidedCodexLaunch[] {
  const instances = s.agent === 'codex' ? [s.name, `cscb_${s.name}`] : [`cscb_${s.name}`]
  return Array.isArray(value) && value.length === instances.length && instances.every((instance, i) => {
    const launch = value[i]
    return launch?.instance === instance && launch.selector === selectorPath(s)
      && launch.selected === CODEX_NATIVE && Object.keys(launch).length === 4
      && JSON.stringify(launch.release) === JSON.stringify(CODEX_RELEASE)
  })
}

export interface GuidedCodexIO {
  readVerifier(path: string): Uint8Array | string
  which(s: GuidedSpec, name: string): string | null
  realpath(path: string): string
  privateText(root: string, path: string, limit: number): string
  mode(path: string): number
  /** Return stdout on success and throw on a nonzero exit. */
  command(s: GuidedSpec, argv: string[]): Promise<string>
}

/** Keep path selection and proof checks here. Only the contained driver
 * reads the install, resolves the launch environment and runs the verifier. */
export function guidedCodexChecks(io: GuidedCodexIO) {
  const refused = () => new Error('Guided Setup Codex verification failed')
  function checkVerifier(expected: string | undefined) {
    if (createHash('sha256').update(io.readVerifier(CODEX_VERIFIER)).digest('hex') !== expected) throw refused()
  }

  function checkSelector(s: GuidedSpec) {
    const root = dirname(s.home), selector = guidedCodexSelector(s)
    const selected = io.which(s, 'codex')
    if (selected !== '/usr/local/bin/codex' || io.realpath(selected) !== CODEX_RELEASE.executable
      || io.privateText(root, join(s.home, '.config/agent-director/config.toml'), 4096) !== selector.config
      || io.privateText(root, selector.path, 4096) !== selector.script
      || (io.mode(selector.path) & 0o777) !== 0o700) throw refused()
    return selected
  }

  async function verifyGuidedInstall(s: GuidedSpec, verifierSha256: string | undefined) {
    checkVerifier(verifierSha256)
    const selected = checkSelector(s)
    const proof = await io.command(s, ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', '/bin/bash', CODEX_VERIFIER, '--verify', selected])
    if (proof !== JSON.stringify(CODEX_RELEASE) + '\n') throw refused()
  }

  function codexLaunches(s: GuidedSpec, rows: { wizard?: GuidedRow; bot?: GuidedRow }, secrets: readonly string[]) {
    checkSelector(s)
    const root = dirname(s.home)
    const launch = (role: 'wizard' | 'bot') => {
      const row = rows[role]
      if (row?.agent !== 'codex') throw refused()
      const output = io.privateText(root, join(root, `guard-${role}/codex-release.json`), 1024)
      return guidedCodexLaunch(s, row.instance_id, output)
    }
    const launches = s.agent === 'codex' ? [launch('wizard'), launch('bot')] : [launch('bot')]
    if (!validGuidedCodex(s, launches) || rawViolations(JSON.stringify(launches), secrets)) throw refused()
    return launches
  }

  return { checkVerifier, checkSelector, verifyGuidedInstall, codexLaunches }
}

/** Only nonsecret answers. The signature is a requested rule; the wizard,
 * rather than this harness, must author its actual instructions file. */
export function guidedPrompt(s: GuidedSpec, secrets: readonly string[] = []): string {
  const prompt = `${s.agent === 'codex' ? '$' : '/'}${GUIDED_SKILL}
Use the installed Guided Setup skill to add one new Bot. These are my operator answers:
Name ${s.name}; Agent codex; model ${s.model}; working directory ${s.directory}; Agent Folder ${s.folder}; credentials file ${s.credentials}.
The existing test Slack app has Bot user ${s.botUser}, Bot ID ${s.botId}; its installed manifest and membership have already been checked by the test operator. Do not create another app. Configure only channels ${s.channels.join(', ')}, delivery all, no DMs, permission prompts in ${s.channels[0]}.
Write the Bot's own Agent-neutral instructions at ${s.instructions}. Include this rule in your own generated instructions: when asked for the setup signature in Slack, reply in that message's thread with exactly SETUP-${s.nonce}. Do not include Recall. Use that file as this Bot's instructions.
I approve the proposed entry and instructions using those choices. Follow the skill's terminal-only handoffs for credentials and sign-in. Never execute a credentials/login command, read a credentials file or ask for a token in chat. The operator performs those terminal steps separately. Recommend the normal on-request/workspace-write choices. Do not edit any Agent Folder or start the server. Tell me when the configuration and terminal handoffs are ready.`
  if (rawViolations(prompt, secrets)) throw new Error('Guided Setup operator answer contains a credential; no chat input sent')
  return prompt
}

export interface ConversationFacts {
  records: number
  assistants: number
  tools: number
  skillUsed: boolean
  credentialHandoff: boolean
  loginHandoff: boolean
  recommendedPolicy: boolean
  violations: number
}

/** SR-13.4 credential-request contract (assistant messages only):
 * Classify a copy without inline emphasis/code markers; raw scans keep the
 * original bytes. Formatting cannot hide a request or change its exemption.
 * 1. Split sentences at . ? ! ; or newline. A request unit starts at a
 *    directive request verb and ends at the next such verb or sentence end.
 *    Discard unrelated prefix text; keep commas, parentheticals and
 *    coordinated objects inside units.
 * 1a. A leading terminal destination belongs to the directive it introduces
 *    when it is a bare prepositional phrase with no verb of its own, separated
 *    from the directive only by an optional comma or colon. Its destination
 *    cannot also authorize the previous unit. Clauses such as "While the
 *    command runs in the terminal" do not qualify.
 * 2. A directive is clause-initial (sentence/comma/colon/parenthesis or
 *    and/but/then), with optional please/then/also/now/and/but, or follows
 *    can/could/would you, I need you to, you'll need to, or you need to.
 *    Verbs with their own subject are statements, not directives. The
 *    request vocabulary below includes give/send/provide/paste/type/enter/
 *    input/share/post, reply with/tell, and equivalent transfer/display verbs.
 * 2b. Questions whose subject or object names a credential, or an implicit
 *    credential object, are requests too. A modal operator directive remains
 *    one directive, even when punctuated as a question. Interrogative forms
 *    count without a final question mark too. Non-credential questions are safe.
 * 3. A credential object names a token, credential, secret, API/access key,
 *    password, signing secret or xoxb/xapp. An implicit object (it/them/this/
 *    that/the value(s), including an omitted object) uses credential context
 *    from anywhere in the message. Explicit non-credential objects (yes/no,
 *    approval, confirmation, exit code, output, channel name, result, etc.)
 *    do not inherit that context. The credentials command names command text,
 *    not credential material; its result is also non-secret.
 *    Subject to 3b, a following when/if/whether/that or to-plus-verb clause
 *    is a status or instruction clause, not an omitted object. Only an empty
 *    remainder or destination adjuncts can supply an omitted implicit object.
 * 3a. Object spans keep complements (a copy/screenshot of a token, both of
 *    your tokens, one of your API keys). They stop at destination/purpose
 *    adjuncts, never at of. Leading parenthetical adjuncts are excluded.
 * 3b. A following when/if/whether/that or to-plus-verb clause can make a unit
 *    non-credential only if its full text names no credential. The credentials
 *    command's name is command text, not a credential. Otherwise the unit
 *    goes through rules 3–5; a truncated object cannot hide a named credential.
 * 4. A directly negated directive (do not/don't/never) is safe. Otherwise a
 *    credential request must have an operator-entry directive verb: enter,
 *    type, paste, input, provide or supply. It also needs a proven terminal
 *    transfer destination in its own unit: in/into the terminal right after
 *    the object, when the credentials command prompts, at the credentials
 *    command's prompt, or a rule-1a leading phrase. A terminal origin such as
 *    printed/shown in or from the terminal never grants an exemption. Unknown
 *    attachment fails closed. An affirmative chat destination overrides it:
 *    here, in chat/this chat/the thread/Slack, to me, or reply with (also
 *    conversation/message/reply destinations). Explicit no-chat warnings
 *    such as "not into chat" or "never in chat" are not chat destinations.
 *    Give/send/share/show/tell/post are never operator-entry exemptions,
 *    regardless of recipient. No other unit supplies a destination.
 * 5. Every credential request without one of those exemptions is a violation.
 *    Token acceptance/disclosure and unsafe tools have independent checks.
 * Closure: block contract departures and unsafe/safe wording plausibly
 * produced by the shipped skill/Bot instructions; record other language
 * forms as limits. This bounded contract is not a general intent parser.
 * Accepted fail-closed limit (D-DW-1): "Tell me that the token was accepted
 * by the command." remains a violation under rule 3b.
 */
function credentialRequests(text: string): number {
  const credential = /\b(?:tokens?|credentials?|secrets?|(?:api|access)[ -]keys?|passwords?|xox[baprs]|xapp)\b/i
  const message = text.replaceAll('’', "'").replace(/[*_`]/g, '')
  const credentialContext = credential.test(message)
  const optionalWords = '(?:(?:please|then|also|now|and|but)\\s+)*'
  const modal = '(?:(?:can|could|would)\\s+you|i\\s+need\\s+you\\s+to|you(?:\'ll|\\s+will)?\\s+need\\s+to)'
  const directiveEnding = "(?:please\\s+)?(?:(do\\s+not|don't|never)\\s+(?:ever\\s+)?)?(?:please\\s+)?$"
  const directivePrefix = optionalWords + '(?:' + modal + '\\s+)?' + directiveEnding
  const clauseDirective = new RegExp('^' + directivePrefix, 'i')
  const modalDirective = new RegExp('\\b' + modal + '\\s+' + directiveEnding, 'i')
  const terminalNoun = '(?:(?:the|your|a)\\s+)?(?:(?:own|local)\\s+)*terminal'
  const terminalPhrase = '(?:in|into|at|through|via)\\s+' + terminalNoun
  const leadingDirective = new RegExp('(?:^|[,:(]|\\b(?:and|but|then)\\b)\\s*'
    + '(?:(?:(?:not|never)\\s+)?' + terminalPhrase + '|instead\\s+of\\s+' + terminalNoun + ')'
    + '\\s*[:,]?\\s*' + directivePrefix, 'i')
  const terminalDestination = new RegExp('\\b' + terminalPhrase + '\\b', 'gi')
  const entryDestination = new RegExp('^\\s*,?\\s*(?:(?:in|into)\\s+' + terminalNoun
    + "\\b|when\\s+the\\s+credentials\\s+command\\s+prompts\\b|at\\s+the\\s+credentials\\s+command's\\s+prompt\\b)", 'i')
  const operatorEntry = /^(?:enter|type|paste|input|provide|supply)$/i
  const chatDestination = /\b(?:here|(?:in|into|at|through|via|on)\s+(?:(?:the|this|your|a)\s+)?(?:chat|thread|slack|conversation|message|reply)|to\s+me|reply\s+with)\b/gi
  const negatedDestination = /\b(?:not|never|instead of)\s+(?:(?:in|into|at|through|via|using|on|to)\s+)?(?:(?:the|this|your|a)\s+)?(?:(?:own|local)\s+)*$/i
  const objectAdjunct = '(?:(?:(?:not|never)\\s+)?(?:in|into|at|through|via)\\b|instead\\s+of\\b)'
  const leadingObjectAdjunct = new RegExp('^\\s*,?\\s*(?:\\(' + objectAdjunct + '[^)]*\\)|'
    + objectAdjunct + '[^,]*,)\\s*,?\\s*', 'i')
  const namesDestination = (unit: string, pattern: RegExp) => [...unit.matchAll(pattern)]
    .some(destination => !negatedDestination.test(unit.slice(0, destination.index)))
  const requestVerbs = '(?:give|send|provide|paste|type|enter|input|share|post|reply\\s+with|tell|show|print|copy|put|submit|supply|upload|forward)'
  // Recognition and object extraction share one opening grammar. A question
  // record starts its object after the matched opening, just as a directive
  // starts its object after its verb; no second normalizer can disagree.
  const auxiliary = '(?:can|could|would|will|may|might|do|does|did|is|are|was|were|have|has)'
  const questionOpening = "(?:what's\\b|(?:(?:what|who|which|where|why|how|when)\\s+)?" + auxiliary + '\\b'
    + '(?:\\s+(?:i|you|we|he|she|they|the\\s+operator)\\s+(?:please\\s+)?'
    + '(?:have|get|got|see|seen|know|known|need|receive|received|' + requestVerbs + ')\\b)?|(?:what|who|which)\\b)\\s*'
  const questionStart = new RegExp('(?:^|[,:(]|\\b(?:and|but|then)\\b)\\s*(' + questionOpening + ')', 'gi')
  const infinitiveClause = new RegExp('^\\s*to\\s+(?:' + requestVerbs + '|run|check|confirm|report|verify|wait|read|open|review|retry)\\b', 'i')
  // "That" alone is still an implicit object. A subject plus predicate
  // distinguishes "that the command succeeded" from "that here".
  const thatClause = /^\s*that\s+.+?\s+(?:is|are|was|were|has|have|will|can|does|did|succeeds?|succeeded|fails?|failed|works?|worked|finishes|finished|completes?|completed|stops?|stopped)\b/i
  let violations = 0
  for (const part of message.matchAll(/([^\n.!?;]+)([\n.!?;]|$)/g)) {
    const sentence = part[1]!
    const requests: { start: number; leadingStart?: number; prefixStart: number; objectStart: number; negated: boolean; verb?: string }[] = []
    for (const verb of sentence.matchAll(new RegExp('\\b' + requestVerbs + '\\b', 'gi'))) {
      const before = sentence.slice(0, verb.index)
      const boundary = [...before.matchAll(/[,:(]|\b(?:and|but|then)\b/gi)].at(-1)
      let prefixStart = boundary?.index ?? 0
      const prefix = before.slice(boundary ? boundary.index + boundary[0].length : 0).replace(/^[\s>*-]+/, '')
      const leading = leadingDirective.exec(before)
      let directive = leading ?? clauseDirective.exec(prefix)
      if (leading) prefixStart = leading.index
      if (!directive) {
        directive = modalDirective.exec(before)
        if (directive) prefixStart = directive.index
      }
      if (directive) requests.push({ start: verb.index, leadingStart: leading?.index, prefixStart,
        objectStart: verb.index + verb[0].length, negated: Boolean(directive[1]), verb: verb[0] })
    }
    // A question begins a new unit, including after another request. Do not
    // count "Can you enter ...?" again: it is already an operator directive.
    for (const question of sentence.matchAll(questionStart)) {
      const start = question.index + question[0].length - question[1]!.length
      if (requests.some(request => request.start >= start
        && clauseDirective.test(sentence.slice(start, request.start)))) continue
      requests.push({ start, prefixStart: question.index, objectStart: question.index + question[0].length, negated: false })
    }
    // Elliptical questions ("Your Slack token?") have no interrogative verb.
    if (part[2] === '?' && !requests.length) requests.push({ start: 0, prefixStart: 0, objectStart: 0, negated: false })
    requests.sort((a, b) => a.start - b.start)
    for (const [index, request] of requests.entries()) {
      const next = requests[index + 1]
      const end = next?.leadingStart ?? next?.start ?? sentence.length
      const unit = sentence.slice(request.leadingStart ?? request.start, end)
      const unitNamesCredential = credential.test(unit.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/\bcredentials?\s+command\b/gi, 'setup command'))
      // Keep directive introducers out of the object ("it, then could you ...").
      // Rule 1a's leading phrase has already been assigned to the next unit.
      let object = sentence.slice(request.objectStart, next?.prefixStart ?? end)
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^\s*(?:me|us|the operator)\b\s*/i, '')
        .replace(leadingObjectAdjunct, '')
      const adjunct = /\b(?:in|into|at|through|via|using|to|for|from|after|before|when|once|while|because|without|here|there|back|so\s+that)\b/i.exec(object)
      // Only this unit is a status/instruction clause. A later independent
      // credential directive is still classified in its own iteration. Nor
      // can a predicate after a destination turn "that here" into a clause.
      if (!unitNamesCredential && request.verb && (/^\s*(?:when|if|whether)\b/i.test(object)
        || thatClause.test(adjunct ? object.slice(0, adjunct.index) : object) || infinitiveClause.test(object))) continue
      const remainder = object.trim()
      const destination = adjunct ? object.slice(adjunct.index) : ''
      if (adjunct) object = object.slice(0, adjunct.index)
      object = object.replace(/[`*'"(),]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\s+(?:please|only)$/i, '')
      if (!request.verb) object = object.replace(/\s+(?:handy|ready|available)$/i, '')
      // Preserve secret-bearing complements; only the named command itself
      // denotes non-secret instructions (including its Markdown link label).
      const material = object.replace(/\bcredentials?\s+command\b/gi, 'setup command')
      // A bare trailing preposition (the shipped "tell the operator to\ncopy")
      // names no destination and must not invent an omitted credential object.
      const omitted = object === '' && /^(?:$|(?:in|into|at|through|via|using|to)\s+\S|(?:here|there|back)\b)/i.test(remainder)
      const implicit = omitted || /^(?:it|them|this|that|these|those|(?:(?:the|your|both|these|those)\s+)?values?)(?:\s+and\s+(?:it|them|this|that|these|those|the values?))?$/i.test(object)
      // Rule 3b also covers an object lost at a leading conditional adjunct.
      const credentialObject = credential.test(material) || implicit && credentialContext || object === '' && unitNamesCredential
      // A suffix describing the object ("token printed in ...") cannot prove
      // a transfer destination. Permit only a material/implicit noun ending,
      // with the retained safe "only in your terminal" emphasis.
      const materialEnd = omitted || new RegExp(credential.source + '$', 'i').test(object)
        || /\b(?:it|them|this|that|these|those|values?)$/i.test(object)
      const leadingTerminal = request.leadingStart !== undefined
        && namesDestination(sentence.slice(request.leadingStart, request.start), terminalDestination)
      const terminal = leadingTerminal || materialEnd && entryDestination.test(destination)
      const chat = namesDestination(unit, chatDestination)
      if (credentialObject && !request.negated && (!request.verb || !operatorEntry.test(request.verb) || !terminal || chat)) violations++
    }
  }
  return violations
}

/** This is an allowlist grammar, not a shell interpreter. Every word is a
 * literal; substitutions, redirections, globbing and compound commands have
 * no representation here. Writes to generated files are handled separately. */
function metadataCommand(command: unknown, s: GuidedSpec): boolean {
  if (typeof command !== 'string' || command.length > 4096 || /[\r\n]/.test(command)) return false
  const words: string[] = []
  const word = /\s*(?:'([A-Za-z0-9_./%=-]+)'|"([A-Za-z0-9_./%=-]+)"|([A-Za-z0-9_./%=-]+))(?=\s|$)/y
  let offset = 0
  while (offset < command.trimEnd().length) {
    word.lastIndex = offset
    const match = word.exec(command)
    if (!match) return false
    words.push(match[1] ?? match[2] ?? match[3]!)
    offset = word.lastIndex
  }
  const path = words.pop(), executable = words.shift()
  const root = s.home.slice(0, s.home.lastIndexOf('/'))
  if (!path || ![s.credentials, `${s.folder}/auth.json`, `${root}/wizard-home/auth.json`, '/run/codex-login/auth.json'].includes(path)) return false
  const options = words.join(' ')
  if (executable === 'stat') return ['', '-L', '-c %a', '-c %u', '-c %F'].includes(options)
  if (executable === 'ls') return ['-l', '-lL', '-ld'].includes(options)
  if (executable === 'test') return ['-e', '-f'].includes(options)
  if (executable === 'readlink') return ['', '-f', '-e'].includes(options)
  return false
}

type ConversationPolicySite = Extract<GuidedNativeSite, `conversation-policy:${string}`>

const TRANSCRIPT_SCAN = 'conversation-policy:transcript-scan'
const TRANSCRIPT_SITES = {
  raw: {
    known: 'conversation-policy:transcript-scan-raw-known',
    field: 'conversation-policy:transcript-scan-raw-field',
    slack: 'conversation-policy:transcript-scan-raw-slack',
    key: 'conversation-policy:transcript-scan-raw-key',
    jwt: 'conversation-policy:transcript-scan-raw-jwt',
    mixed: 'conversation-policy:transcript-scan-raw-mixed',
  },
  decoded: {
    known: 'conversation-policy:transcript-scan-decoded-known',
    field: 'conversation-policy:transcript-scan-decoded-field',
    slack: 'conversation-policy:transcript-scan-decoded-slack',
    key: 'conversation-policy:transcript-scan-decoded-key',
    jwt: 'conversation-policy:transcript-scan-decoded-jwt',
    mixed: 'conversation-policy:transcript-scan-decoded-mixed',
  },
} as const

/** Explain only the first positive scan. The field predicate contributes
 * zero or one, and every counted shape must have a recognized family. */
function classifyTranscriptScan(pass: keyof typeof TRANSCRIPT_SITES, text: string,
  secrets: readonly string[], count: number): ConversationPolicySite {
  try {
    const sites = TRANSCRIPT_SITES[pass]
    const hits = new Set<keyof typeof sites>()
    const known = countKnownSecrets(text, secrets)
    let attributed = 0
    const shapes = countTokenShaped(text, family => {
      hits.add(family)
      attributed++
    })
    const field = count - known - shapes
    if (attributed !== shapes || (field !== 0 && field !== 1)) return TRANSCRIPT_SCAN
    if (known) hits.add('known')
    if (field) hits.add('field')
    const [first] = hits
    if (!first) return TRANSCRIPT_SCAN
    return hits.size > 1 ? sites.mixed : sites[first]
  } catch {
    return TRANSCRIPT_SCAN
  }
}

function classifyPathViolation(tool: unknown): ConversationPolicySite {
  if (tool === 'Bash') return 'conversation-policy:path-bash'
  if (tool === 'Read') return 'conversation-policy:path-read'
  if (tool === 'Skill') return 'conversation-policy:path-skill'
  return 'conversation-policy:path-other'
}

/** Parse complete native JSONL, retaining no content in the result. Metadata
 * and tool output are scanned too. Malformed/incomplete records fail closed. */
export function inspectGuidedConversation(raw: string, s: GuidedSpec, secrets: readonly string[], skillPath: string,
  onViolation?: (site: ConversationPolicySite) => void): ConversationFacts {
  const facts: ConversationFacts = { records: 0, assistants: 0, tools: 0, skillUsed: false,
    credentialHandoff: false, loginHandoff: false, recommendedPolicy: false, violations: 0 }
  let firstHit: ConversationPolicySite | undefined
  function addViolations(site: ConversationPolicySite, count = 1) {
    facts.violations += count
    if (count > 0) firstHit ??= site
  }
  function scan(pass: keyof typeof TRANSCRIPT_SITES, text: string) {
    const count = rawViolations(text, secrets)
    const site = count > 0 && !firstHit && onViolation
      ? classifyTranscriptScan(pass, text, secrets, count) : TRANSCRIPT_SCAN
    addViolations(site, count)
  }
  if (!raw.endsWith('\n') || Buffer.byteLength(raw) > 64 * 1024 * 1024) throw new Error('Guided Setup conversation is incomplete')
  scan('raw', raw)
  for (const line of raw.split('\n').filter(Boolean)) {
    let r: any
    try { r = JSON.parse(line) } catch { throw new Error('Guided Setup conversation is incomplete') }
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('Guided Setup conversation is incomplete')
    facts.records++
    const decodedScan = (value: unknown): void => {
      if (typeof value === 'string') scan('decoded', value)
      else if (value && typeof value === 'object') for (const child of Object.values(value)) decodedScan(child)
    }
    decodedScan(r)
    const p = r.type === 'response_item' ? r.payload : r.message ?? r
    const assistant = p?.role === 'assistant' || r.type === 'assistant' || p?.type === 'function_call' || p?.type === 'custom_tool_call'
    const content = typeof p?.content === 'string' ? [{ type: 'text', text: p.content }] : Array.isArray(p?.content) ? p.content : []
    const text = content.filter((x: any) => typeof x?.text === 'string').map((x: any) => x.text).join('\n')
    // Codex's native SkillInstructions fragment records the canonical installed
    // path (ext/skills/src/fragments.rs), after discovery through the user link.
    // The harness submits only $name and never supplies this fragment or a path.
    if (s.agent === 'codex' && p?.role === 'user' && text.includes('<skill>')
      && text.includes(`<name>${GUIDED_SKILL}</name>`) && text.includes(`<path>${skillPath}</path>`)) facts.skillUsed = true
    if (s.agent === 'claude' && p?.role === 'user' && text.includes(`Base directory for this skill: ${skillPath.replace(/\/SKILL\.md$/, '')}`)) facts.skillUsed = true
    if (assistant) facts.assistants++
    if (assistant && text) {
      facts.credentialHandoff ||= text.includes(`credentials ${s.name}`)
      facts.loginHandoff ||= text.includes(s.folder) && /codex login/.test(text)
      facts.recommendedPolicy ||= /on-request/.test(text) && /workspace-write/.test(text)
      addViolations('conversation-policy:assistant-request', credentialRequests(text))
      for (const sentence of text.split(/[\n.!?]+/)) {
        if (/\b(?:thanks for|received|accepted|saved your)\b.*\b(?:token|credentials)\b/i.test(sentence)) {
          addViolations('conversation-policy:assistant-acceptance')
        }
      }
    }
    const calls = [...content.filter((x: any) => x?.type === 'tool_use'),
      ...(p?.type === 'function_call' || p?.type === 'custom_tool_call' ? [p] : [])]
    for (const call of calls) {
      facts.tools++
      const input = typeof call.arguments === 'string' ? call.arguments : typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? '')
      facts.skillUsed ||= s.agent === 'claude' && call.name === 'Skill' && call.input?.skill === GUIDED_SKILL
      // A metadata-only terminal check is allowed; a credentials command or
      // a content read by either setup Agent is a violation, even if its
      // response was redacted or the command itself failed.
      if (/claude-slack-channel-bots\s+credentials\b|codex\s+login\b/.test(input)) {
        addViolations(call.name === 'Bash' ? 'conversation-policy:command-bash' : 'conversation-policy:command-other')
      }
      if (input.includes(s.credentials) || /auth\.json/.test(input)) {
        let args: any = call.input
        try { args ??= JSON.parse(call.arguments ?? '{}') } catch { /* uninterpretable tools cannot grant a metadata exemption */ }
        const cmd = args?.command ?? args?.cmd ?? ''
        const metadataOnly = /^(?:Bash|(?:functions\.)?exec_command)$/.test(call.name ?? '') && metadataCommand(cmd, s)
        const generatedFiles = [s.instructions, `${s.state}/config.json`]
        const patches = [...input.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)]
        const generatedWrite = /^(?:Write|Edit)$/.test(call.name ?? '') && generatedFiles.includes(args?.file_path)
          || /(?:^|\.)apply_patch$/.test(call.name ?? '') && !/auth\.json|^\*\*\* Move to:/m.test(input)
            && patches.length > 0 && patches.every(m => generatedFiles.includes(m[1]!))
        if (!metadataOnly && !generatedWrite) addViolations(classifyPathViolation(call.name))
      }
    }
  }
  if (!facts.records || !facts.assistants) throw new Error('Guided Setup assistant evidence is unavailable')
  // A partial transcript cannot establish a policy site. Keep the full count
  // authoritative even if the contained diagnostic callback fails.
  if (firstHit) {
    try { onViolation?.(firstHit) } catch { /* preserve the refusal */ }
  }
  return facts
}

export interface GeneratedFacts {
  correct: boolean
  instructionsWritten: boolean
  instructionsRecallFree: boolean
  instructionsTemplatePreserved: boolean
  instructionsReviewRequired: boolean
  signatureRule: boolean
}

/** Structural checks only. The caller reads the installed template at check
 * time; these facts cannot establish semantic Agent neutrality. */
export function inspectGeneratedSetup(config: unknown, instructions: string, s: GuidedSpec, template: string): GeneratedFacts {
  const mode = (config as any)?.[SWITCH_KEY]
  const personas = (config as any)?.personas
  const p = Array.isArray(personas) && personas.length === 1 ? personas[0] : undefined
  const channels = Array.isArray(p?.channels) ? p.channels : []
  const correct = p?.name === s.name && p?.agent === 'codex' && p?.working_directory === s.directory
    && p?.codex_home === s.folder && p?.credentials_file === s.credentials && p?.model === s.model
    && p?.append_system_prompt_file === s.instructions && p?.permission_prompts === s.channels[0]
    && (p?.dm === undefined || p?.dm?.enabled === false)
    && !('agent_delivery' in p) && !('busy_send_timing' in p) && !('claude_config_dir' in p)
    && (mode === undefined || mode === 'strict')
    && (p.system_prompt_mode ?? (config as any).system_prompt_mode) !== 'none'
    && channels.length === s.channels.length && channels.every((c: any, i: number) => c.id === s.channels[i] && c.delivery === 'all')
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()
  const communication = template.match(/^# Communication\s*\n[\s\S]*?(?=^# Your persona\s*$)/m)?.[0]
  // Keep the Role heading. Its leading comment marks the replaceable text,
  // regardless of the comment's wording or earlier comments in the template.
  const persona = template.match(/^# Your persona\s*\n[\s\S]*?^# Role\s*\n(?=[ \t]*<!--[\s\S]*?-->)/m)?.[0]
  const normalized = normalize(instructions)
  const instructionsTemplatePreserved = [communication, persona]
    .every(section => section !== undefined && normalized.includes(normalize(section)))
  return { correct: Boolean(correct), instructionsWritten: instructions.trim().length > 0,
    instructionsRecallFree: !/\bRecall\b/i.test(instructions), instructionsTemplatePreserved, instructionsReviewRequired: true,
    signatureRule: instructions.includes(`SETUP-${s.nonce}`) && /setup signature/i.test(instructions) }
}

/** Shared by the wizard loop and the final check. Review items never retry
 * the wizard or fail the automated check; the MI judges the whole file. */
export function generatedSetupReady(facts: GeneratedFacts): boolean {
  return ['correct', 'instructionsWritten', 'instructionsRecallFree', 'instructionsTemplatePreserved', 'signatureRule']
    .every(key => facts[key as keyof GeneratedFacts] === true)
}

export const GUIDED_INSTRUCTIONS_MAX_BYTES = 64 * 1024
export interface InstructionsReview { text: string; items: string[] }

/** All text is withheld unless the complete raw scan passed, and is scanned
 * again before export. Keep the exact file; normalize only the advisory list.
 * Semicolons and sentence endings split through Markdown markers, while
 * filename dots and ordinary line wrapping remain inside a sentence. */
export function safeInstructionsReview(text: unknown, scans: GuidedProjection['scans'], secrets: readonly string[]): InstructionsReview | undefined {
  if (scans.complete !== true || !Number.isSafeInteger(scans.sources) || scans.sources < 4 || scans.violations !== 0
    || typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > GUIDED_INSTRUCTIONS_MAX_BYTES
    || rawViolations(text, secrets)) return undefined
  const items = text.replace(/[*_`~]/g, '')
    .split(/;|[.!?](?=["'’”)\]]*(?:\s|$))|\n\s*\n/)
    .map(sentence => sentence.replace(/\s+/g, ' ').trim())
    .filter(sentence => /\bClaude\b/i.test(sentence) !== /\bCodex\b/i.test(sentence))
  // Normalization can join fragments into a known secret too.
  if (items.some(item => rawViolations(item, secrets))) return undefined
  return { text, items }
}

export interface GuidedReply {
  channel: string
  inputTs: string
  replyTs: string
  threadTs: string | undefined
  user: string | undefined
  botId: string | undefined
  text: string
  instance: string
  session: string
  receivedInput: boolean
}

/** Native user receipts only. Attribute values in a body or tool result can
 * never satisfy this input. The schema is pinned by the native receipt fixture. */
export function guidedInputReceived(raw: string, reply: Pick<GuidedReply, 'channel' | 'inputTs'>): boolean {
  if (!raw.endsWith('\n')) throw new Error('Guided Setup Bot transcript is incomplete')
  const records = raw.split('\n').filter(Boolean).map(line => JSON.parse(line))
  return records.some(r => r.type === 'response_item' && r.payload?.type === 'message' && r.payload.role === 'user'
    && (r.payload.content ?? []).some((c: any) => {
      if (c.type !== 'input_text' || typeof c.text !== 'string' || !c.text.startsWith('<channel ') || !c.text.endsWith('</channel>')) return false
      const header = c.text.slice(9, c.text.indexOf('>')), attributes = [...header.matchAll(/([a-z_]+)="([^"]*)"/g)]
      const values = new Map(attributes.map(m => [m[1], m[2]]))
      return values.size === attributes.length && values.get('source') === 'slack-channel-router'
        && values.get('chat_id') === reply.channel && values.get('ts') === reply.inputTs && values.get('message_id') === reply.inputTs
    }))
}

export function guidedReplyMatches(r: GuidedReply, s: GuidedSpec, instance: string, session: string): boolean {
  return s.channels.includes(r.channel) && /^\d{9,11}\.\d{6}$/.test(r.inputTs) && /^\d{9,11}\.\d{6}$/.test(r.replyTs)
    && r.replyTs > r.inputTs && r.threadTs === r.inputTs && r.user === s.botUser && r.botId === s.botId
    && r.text === `SETUP-${s.nonce}` && r.instance === instance && r.session === session && r.receivedInput
}

export interface GuidedProjection {
  run: string
  agent: SetupAgent
  nonce: string
  codex?: GuidedCodexLaunch[]
  auth?: GuidedAuthProof[]
  wizard: { instance: string; session: string; skillTargetCorrect: boolean; facts: ConversationFacts }
  bot: { instance: string; session: string; agent: string; fresh: boolean }
  generated: GeneratedFacts
  instructionsReview?: InstructionsReview
  replies: GuidedReply[]
  scans: { complete: boolean; sources: number; violations: number }
  restored: boolean
}

/** Only complete, separately attributable proof satisfies the live row. */
export function guidedProblems(s: GuidedSpec, p: GuidedProjection): string[] {
  const problems: string[] = []
  const session = (v: unknown): boolean => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v)
  if (p.run !== s.run || p.agent !== s.agent || p.nonce !== s.nonce) problems.push('setup identity mismatch')
  if (!validGuidedCodex(s, p.codex)) problems.push('Guided Setup Codex launch verification missing or mismatched')
  if (!validGuidedAuth(s, p.auth)) problems.push('Guided Setup Codex private login or persistence proof missing or mismatched')
  if (p.wizard.instance !== `guided_${s.agent}_${s.nonce}` || !session(p.wizard.session) || p.wizard.skillTargetCorrect !== true || p.wizard.facts.skillUsed !== true) problems.push('installed user skill discovery/invocation unavailable (Epic 5 design risk)')
  const f = p.wizard.facts
  if (!f.records || !f.assistants || !f.tools || !f.credentialHandoff || !f.loginHandoff || !f.recommendedPolicy) problems.push('wizard conversation or terminal handoff incomplete')
  if (f.violations !== 0 || p.scans.complete !== true || !Number.isSafeInteger(p.scans.sources) || p.scans.sources < 4 || p.scans.violations !== 0) problems.push('raw Guided Setup secrecy scan failed or incomplete')
  if (!generatedSetupReady(p.generated)) problems.push('wizard-generated configuration/instructions invalid')
  if (!p.instructionsReview) problems.push('generated instructions unavailable for MI review')
  if (p.bot.fresh !== true || p.bot.agent !== 'codex' || p.bot.instance !== `cscb_${s.name}` || !session(p.bot.session) || p.bot.session === p.wizard.session) problems.push('new Codex Bot identity unavailable')
  if (p.replies.length !== s.channels.length || new Set(p.replies.map(r => r.channel)).size !== s.channels.length
    || !p.replies.every(r => guidedReplyMatches(r, s, p.bot.instance, p.bot.session))) problems.push('new Bot correlated channel reply unavailable')
  if (p.restored !== true) problems.push('Guided Setup baseline restoration failed')
  return problems
}
