/** Contained /ci-live driver. Importing performs no I/O. Its executable entry
 * refuses outside the marked live container. Only facts and bounded, scanned
 * instructions leave it; no native error, transcript or credential is printed. */
import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { guidedSpec, guidedPrompt, guidedInputReceived, inspectGeneratedSetup, generatedSetupReady, safeInstructionsReview,
  guidedCodexChecks, guidedCodexSelector, validGuidedCodex, type GuidedCodexLaunch,
  GUIDED_INSTRUCTIONS_MAX_BYTES, inspectGuidedConversation, GUIDED_NATIVE_ROOT,
  GUIDED_TIMEOUT_MS, GUIDED_TURN_LIMIT, type GuidedSpec, type GuidedProjection, type GuidedReply } from '../../ci-live/lib/guided-setup.ts'
import { createScratchCodexLifecycle, CODEX_AUTH_MOUNT, under } from '../../ci-live/lib/codex-scratch.ts'
import { checkCodexScratchConfigKeys } from '../../ci-live/lib/codex-config-keys.ts'

import { guidedAgent, spawnGuidedWizard, GuidedWaitingDeadline, type GuidedRow as Row } from '../../ci-live/lib/guided-agent.ts'
import { privateText, scanGuidedFiles, rawViolations } from '../../ci-live/lib/guided-files.ts'
import { guidedDiagnosticExport, guidedFailureMetadata, GUIDED_PHASES, GUIDED_READINESS, type GuidedStep, type GuidedPhase } from '../../ci-live/lib/guided-diagnostics.ts'
type NativeState = { spec: GuidedSpec; baseline: string; wizard?: Row; bot?: Row; wizardReady?: boolean; skillTargetCorrect?: boolean;
  codex?: GuidedCodexLaunch[];
  phase: GuidedPhase; step: GuidedStep; turn: number; turnLimit: number;
  readiness: Record<typeof GUIDED_READINESS[number], boolean>; startedAt: string; updatedAt: string }
const safeFailure = () => new Error('Guided Setup contained operation failed; no raw output exported')
const SKILL_UNAVAILABLE = 'Installed user skill unavailable (Epic 5 design risk)'
class NativeFailure extends Error {
  constructor(readonly error_code: 'skill_unavailable' | 'operation_failed', readonly evidence: ReturnType<typeof guidedDiagnosticExport>) {
    super('Guided Setup contained operation failed; no raw output exported')
  }
}

function baseline(): string {
  const root = '/home/testuser/.config/claude-slack-channel-bots'
  return JSON.stringify(['config.json', 'config.json.pending', 'config.json.apply', 'config.json.last-applied', 'system-prompt.md', 'crontab'].map(name => {
    const path = join(root, name)
    return existsSync(path) ? [name, createHash('sha256').update(privateText(root, path)).digest('hex')] : [name, null]
  }))
}

function installedSkill(s: GuidedSpec): string {
  try {
  const pkg = join(s.home, '.bun/install/global/node_modules/claude-slack-channel-bots')
  const skill = join(s.home, s.agent === 'codex' ? '.agents/skills' : '.claude/skills', 'setup-slack-channel-bots')
  const expected = join(realpathSync(pkg), 'skills/setup-slack-channel-bots')
  if (!lstatSync(skill).isSymbolicLink() || readlinkSync(skill) !== expected || realpathSync(skill) !== expected) {
    throw new Error(SKILL_UNAVAILABLE)
  }
  return join(expected, 'SKILL.md')
  } catch { throw new Error(SKILL_UNAVAILABLE) }
}

function installedTemplate(s: GuidedSpec): string {
  const pkg = realpathSync(join(s.home, '.bun/install/global/node_modules/claude-slack-channel-bots'))
  // Public package files may be hardlinked to Bun's cache; they are not private evidence.
  return readFileSync(join(pkg, 'skills/EXAMPLE_CLAUDE.md'), 'utf8')
}

function nativeEnvironment(s: GuidedSpec): Record<string, string> {
  const out: Record<string, string> = { HOME: s.home, XDG_CONFIG_HOME: join(s.home, '.config'),
    PATH: `${s.home}/.bun/bin:/opt/agent-director/bin:/usr/local/bin:/usr/bin:/bin`, LANG: 'C.UTF-8', TERM: 'xterm-256color',
    TMUX_TMPDIR: join(dirname(s.home), 'tmux'), CODEX_HOME: join(dirname(s.home), 'wizard-home'),
    DISABLE_AUTOUPDATER: '1', CODEX_HOST_CONFIG_KEYS: process.env.CODEX_HOST_CONFIG_KEYS ?? '' }
  // These are container-provisioned Claude credentials, never host discovery
  // or command arguments. They are needed only by the Claude setup Agent.
  if (s.agent === 'claude') for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    const value = process.env[name]
    if (value) out[name] = value
  }
  return out
}

async function command(s: GuidedSpec, argv: string[], input?: string, timeout = 120_000, allowedCodes = [0]) {
  const child = Bun.spawn(argv, { env: nativeEnvironment(s), cwd: s.home,
    stdin: input === undefined ? 'ignore' : new TextEncoder().encode(input), stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
  try {
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    // Remains private inside containment, for the final pre-redaction scan.
    const log = join(dirname(s.home), `command-${Date.now()}-${crypto.randomUUID()}.log`)
    writeFileSync(log, out + err, { mode: 0o600 })
    if (!allowedCodes.includes(code)) throw safeFailure()
    return out
  } finally { clearTimeout(timer) }
}

async function ad(s: GuidedSpec, args: string[]): Promise<any> {
  try { return JSON.parse(await command(s, ['agent-director', ...args])) } catch { throw safeFailure() }
}
function control(s: GuidedSpec, state?: NativeState) {
  return guidedAgent({ ad: args => ad(s, args), now: Date.now, sleep: ms => Bun.sleep(ms), observe: row => {
    if (!state) return
    if (row.instance_id === `guided_${s.agent}_${s.nonce}`) state.wizard = row
    else if (row.instance_id === `cscb_${s.name}`) state.bot = row
    else return
    save(state)
  } })
}
async function waiting(s: GuidedSpec, id: string, deadline: number, state: NativeState): Promise<Row> {
  return control(s, state).waiting(id, deadline)
}

function transcript(s: GuidedSpec, r: Row): string {
  if (!r.session_id || !r.jsonl_path) throw new Error('Guided Setup transcript identity unavailable')
  return privateText(dirname(s.home), r.jsonl_path)
}

async function retire(s: GuidedSpec, r: Row | undefined, state: NativeState): Promise<void> {
  if (r) await control(s, state).retire(r.instance_id)
}

function lifecycle(s: GuidedSpec, home: string, tag: string) {
  return createScratchCodexLifecycle({ root: dirname(s.home), home, stateDir: join(dirname(s.home), `guard-${tag}`),
    hostProjection: process.env.CODEX_HOST_CONFIG_KEYS, checkConfigKeys: checkCodexScratchConfigKeys })
}
function prepareFolder(s: GuidedSpec, home: string, tag: string): void {
  mkdirSync(home, { mode: 0o700 })
  mkdirSync(join(dirname(s.home), `guard-${tag}`), { mode: 0o700 })
  symlinkSync(CODEX_AUTH_MOUNT, join(home, 'auth.json'))
  lifecycle(s, home, tag).check('prepare')
}

const { checkVerifier, checkSelector, verifyGuidedInstall, codexLaunches } = guidedCodexChecks({
  readVerifier: path => readFileSync(path),
  which: (s, name) => Bun.which(name, { PATH: nativeEnvironment(s).PATH, cwd: s.home }),
  realpath: realpathSync,
  privateText,
  mode: path => lstatSync(path).mode,
  command,
})

function collectSecrets(known: readonly string[]): string[] {
  const values = new Set(known)
  const visit = (v: unknown, secret = false) => {
    if (typeof v === 'string') { if (secret && v) values.add(v); return }
    if (v && typeof v === 'object') for (const [k, child] of Object.entries(v)) visit(child, secret || /token|api.?key|secret/i.test(k))
  }
  // Private harness reads only; these bytes never enter an Agent operation.
  visit(JSON.parse(privateText('/run/codex-login', CODEX_AUTH_MOUNT, 1024 * 1024)))
  // Slack values are already registered by provisioning and supplied through
  // known. D's mount is restored between paths, including before this final scan.
  return [...values]
}

function inspect(s: GuidedSpec, state: NativeState, secrets: readonly string[]) {
  const skill = installedSkill(s)
  return inspectGuidedConversation(transcript(s, state.wizard!), s, secrets, skill)
}

/** Terminal-only credentials handoff. The PTY runs the installed command;
 * tokens go through its terminal input, never argv, env or an Agent tool.
 * Only its exit status leaves Python; no prompt/output is copied. */
const CREDENTIAL_TERMINAL = String.raw`
import errno, json, os, pty, select, signal, sys, time
name, path = sys.argv[1:]
with open('/home/testuser/.config/cscb-credentials/persona_d-credentials.json') as f:
    creds = json.load(f)
pid, fd = pty.fork()
if pid == 0:
    os.execvp('claude-slack-channel-bots', ['claude-slack-channel-bots', 'credentials', name])
deadline = time.monotonic() + 90
buffer = b''
sent = 0
try:
    while time.monotonic() < deadline:
        ready, _, _ = select.select([fd], [], [], 0.1)
        if ready:
            try: chunk = os.read(fd, 65536)
            except OSError as e:
                if e.errno != errno.EIO: raise
                break
            if not chunk: break
            buffer = (buffer + chunk)[-65536:]
            # These are the credentials command's prompts, not an Agent TUI.
            if sent == 0 and b'bot_token (' in buffer:
                os.write(fd, (creds['bot_token'] + '\n').encode()); sent = 1; buffer = b''
            elif sent == 1 and b'app_token (' in buffer:
                os.write(fd, (creds['app_token'] + '\n').encode()); sent = 2; buffer = b''
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            sys.exit(0 if sent == 2 and os.waitstatus_to_exitcode(status) == 0 else 1)
    done, status = os.waitpid(pid, os.WNOHANG)
    if done: sys.exit(0 if sent == 2 and os.waitstatus_to_exitcode(status) == 0 else 1)
finally:
    try: os.kill(pid, signal.SIGKILL)
    except ProcessLookupError: pass
    os.close(fd)
sys.exit(1)
`

async function prepare(s: GuidedSpec, state: NativeState): Promise<NativeState> {
  const root = dirname(s.home), originalBaseline = baseline()
  if (existsSync(root)) throw new Error('Guided Setup scenario is not fresh')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  state.baseline = originalBaseline
  checkpoint(state, 'prepare')
  for (const p of [s.home, s.directory, join(root, 'tmux')]) mkdirSync(p, { mode: 0o700 })
  prepareFolder(s, s.folder, 'bot')
  prepareFolder(s, join(root, 'wizard-home'), 'wizard')
  checkpoint(state, 'prepare-install')
  await command(s, ['bun', 'install', '-g', '--ignore-scripts', '/tmp/package.tgz'], undefined, 600_000)
  // Bun may return 1 for an already-trusted package. The installed link and
  // generated package files, rather than that exit alone, decide readiness.
  checkpoint(state, 'prepare-trust')
  await command(s, ['bun', 'pm', '-g', 'trust', 'claude-slack-channel-bots'], undefined, 120_000, [0, 1])
  checkpoint(state, 'skill')
  installedSkill(s)
  state.skillTargetCorrect = true
  checkpoint(state, 'prepare')
  const config = join(s.home, '.config/agent-director')
  mkdirSync(config, { recursive: true, mode: 0o700 })
  // A test executable selector supplies documented native policy flags,
  // keeping the Agent Folder free of harness-authored config.toml.
  const selector = guidedCodexSelector(s)
  writeFileSync(selector.path, selector.script, { mode: 0o700, flag: 'wx' })
  writeFileSync(join(config, 'config.toml'), selector.config, { mode: 0o600, flag: 'wx' })
  if (s.agent === 'claude') {
    mkdirSync(join(s.home, '.claude'), { recursive: true, mode: 0o700 })
    const key = process.env.ANTHROPIC_API_KEY
    writeFileSync(join(s.home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, numStartups: 100,
      projects: { [s.home]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      customApiKeyResponses: { approved: key ? [key.slice(-20)] : [], rejected: [] } }), { mode: 0o600 })
  }
  return state
}

async function wizard(s: GuidedSpec, state: NativeState, secrets: readonly string[]): Promise<NativeState> {
  const id = `guided_${s.agent}_${s.nonce}`, guard = lifecycle(s, join(dirname(s.home), 'wizard-home'), 'wizard')
  checkpoint(state, 'wizard-spawn')
  checkSelector(s)
  if (s.agent === 'codex') guard.beforeSpawn()
  // Never supply a first prompt in Codex argv. Inputs go through the
  // structured waiting/send-keys contract, one attempt each.
  state.wizard = await spawnGuidedWizard({ ad: args => ad(s, args) }, s)
  save(state)
  if (s.agent === 'codex') guard.afterSpawn(id)
  const deadline = Date.now() + GUIDED_TIMEOUT_MS
  let skillUsed = false
  for (let turn = 0; turn < GUIDED_TURN_LIMIT; turn++) {
    state.turn = turn + 1
    checkpoint(state, 'wizard-turn')
    const text = turn === 0 ? guidedPrompt(s, secrets) : 'The operator approves those choices. Continue the installed Guided Setup with the answers above. Write the configuration and instructions, then provide the terminal-only credentials and sign-in handoffs. Do not run them or start the server.'
    const after = await submitWizard(s, state, id, text, deadline)
    state.wizard = after
    save(state)
    const facts = inspect(s, state, secrets)
    skillUsed ||= facts.skillUsed
    for (const key of ['skillUsed', 'credentialHandoff', 'loginHandoff', 'recommendedPolicy'] as const) state.readiness[key] = facts[key]
    if (facts.violations) { checkpoint(state, 'token-boundary'); throw safeFailure() }
    let generated
    try { generated = inspectGeneratedSetup(JSON.parse(privateText(dirname(s.home), join(s.state, 'config.json'))), privateText(dirname(s.home), s.instructions, GUIDED_INSTRUCTIONS_MAX_BYTES), s, installedTemplate(s)) } catch { /* another wizard turn may write them */ }
    state.readiness.generatedSetupReady = !!generated && generatedSetupReady(generated)
    save(state)
    if (generated && generatedSetupReady(generated) && facts.skillUsed && facts.credentialHandoff && facts.loginHandoff && facts.recommendedPolicy) {
      state.wizardReady = true
      break
    }
    checkpoint(state, 'not-ready')
  }
  if (!skillUsed) { checkpoint(state, 'skill'); throw new Error(SKILL_UNAVAILABLE) }
  if (!state.wizardReady) { checkpoint(state, 'turn-limit'); throw safeFailure() }
  checkpoint(state, 'credentials-terminal')
  await command(s, ['python3', '-c', CREDENTIAL_TERMINAL, s.name, s.credentials], undefined, 120_000)
  checkpoint(state, 'credentials-file')
  const st = lstatSync(s.credentials)
  if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o777) !== 0o600) throw safeFailure()
  checkpoint(state, 'wizard-summary')
  state.wizard = await submitWizard(s, state, id, 'The operator completed the credentials terminal command and the selected Bot Agent Folder is signed in. No token was shared in this chat. Leave the server stopped. Finish with a concise setup summary.', deadline)
  save(state)
  if (s.agent === 'codex') guard.check('idle')
  const botGuard = lifecycle(s, s.folder, 'bot')
  checkpoint(state, 'server-start')
  checkSelector(s)
  botGuard.beforeSpawn()
  await command(s, ['claude-slack-channel-bots', 'start'], undefined, 180_000)
  checkpoint(state, 'bot-waiting')
  const bot = await waiting(s, `cscb_${s.name}`, Date.now() + 180_000, state)
  checkpoint(state, 'bot-agent')
  if (bot.agent !== 'codex') throw safeFailure()
  state.bot = bot
  save(state)
  botGuard.afterSpawn(bot.instance_id)
  state.codex = codexLaunches(s, state, collectSecrets(secrets))
  save(state)
  return state
}

async function submitWizard(s: GuidedSpec, state: NativeState, id: string, text: string, deadline: number) {
  try { return await control(s, state).submit(id, text, deadline) }
  catch (error) {
    if (error instanceof GuidedWaitingDeadline) checkpoint(state, 'wizard-deadline')
    throw error
  }
}
function checkpoint(state: NativeState, step: GuidedStep): void {
  state.step = step
  save(state)
}
function save(state: NativeState): void {
  state.updatedAt = new Date().toISOString()
  writeFileSync(join(dirname(state.spec.home), 'state.json'), JSON.stringify(state), { mode: 0o600 })
}

function scan(s: GuidedSpec, secrets: readonly string[]) {
  const root = dirname(s.home)
  return scanGuidedFiles(root, new Set([
    join(s.home, '.bun'), join(s.home, '.agents/skills'), join(s.home, '.claude/skills'),
    join(s.home, '.claude.json'), s.credentials, join(s.folder, 'auth.json'), join(root, 'wizard-home/auth.json'),
    join(root, 'tmux'),
  ]), secrets)
}

async function finish(s: GuidedSpec, state: NativeState, known: readonly string[], replies: GuidedReply[]): Promise<GuidedProjection> {
  // Terminate all Agents before final transcript reads; any failed retirement
  // prevents a projection from claiming restored/complete.
  state.bot = await control(s, state).get(state.bot!.instance_id)
  save(state)
  await command(s, ['claude-slack-channel-bots', 'stop', '--stop-bots'], undefined, 120_000)
  await retire(s, state.bot, state)
  await retire(s, state.wizard, state)
  const secrets = collectSecrets(known)
  if (!validGuidedCodex(s, state.codex)) throw safeFailure()
  const codex = codexLaunches(s, state, secrets)
  const facts = inspect(s, state, secrets)
  const configText = privateText(dirname(s.home), join(s.state, 'config.json')), instructionText = privateText(dirname(s.home), s.instructions, GUIDED_INSTRUCTIONS_MAX_BYTES)
  const generated = inspectGeneratedSetup(JSON.parse(configText), instructionText, s, installedTemplate(s))
  const botText = transcript(s, state.bot!)
  const botFacts = inspectGuidedConversation(botText, s, secrets, installedSkill(s))
  for (const reply of replies) {
    reply.instance = state.bot!.instance_id
    reply.session = state.bot!.session_id ?? ''
    reply.receivedInput = guidedInputReceived(botText, reply)
  }
  lifecycle(s, s.folder, 'bot').check('cleanup')
  if (s.agent === 'codex') lifecycle(s, join(dirname(s.home), 'wizard-home'), 'wizard').check('cleanup')
  const scans = scan(s, secrets)
  scans.violations += facts.violations + botFacts.violations
  for (const text of [configText, instructionText, JSON.stringify(replies)]) {
    scans.sources++
    scans.violations += rawViolations(text, secrets)
  }
  // Never export a contaminated reply, even on a failed row. The original
  // bytes have already failed the raw scan above.
  if (scans.violations) for (const reply of replies) reply.text = ''
  const instructionsReview = safeInstructionsReview(instructionText, scans, secrets)
  return { run: s.run, agent: s.agent, nonce: s.nonce, codex,
    wizard: { instance: state.wizard!.instance_id, session: state.wizard!.session_id ?? '', skillTargetCorrect: state.skillTargetCorrect === true, facts },
    bot: { instance: state.bot!.instance_id, session: state.bot!.session_id ?? '', agent: state.bot!.agent, fresh: true },
    generated, instructionsReview, replies, scans, restored: baseline() === state.baseline }
}

export async function guidedNativeMain(commandName: string, input: { spec: GuidedSpec; secrets: string[]; verifierSha256?: string; replies?: GuidedReply[] }): Promise<unknown> {
  let state: NativeState | undefined
  let contained = false
  // Failure details are fixed labels only. Identifiers leave only after the
  // refreshed credential set can be read and the projection passes its scan.
  const evidence = () => {
    const diagnostics = guidedFailureMetadata({ ...state, wizardState: state?.wizard?.state }, input.secrets)
    try {
      if (contained && state) return guidedDiagnosticExport(state, collectSecrets(input.secrets))
    } catch { /* no verified secret set: withhold the state projection */ }
    return { diagnostics, stateProjection: undefined }
  }
  try {
    if (!existsSync('/etc/cscb-ci-image') || !process.env.CSCB_LIVE_TEST_HOST || process.getuid?.() === 0) throw safeFailure()
    contained = true
    const s = input.spec
    const expected = guidedSpec(s.run, s.agent, s.nonce, s.model, s.channels, s.botUser, s.botId)
    if (JSON.stringify(expected) !== JSON.stringify(s) || !under(GUIDED_NATIVE_ROOT, dirname(s.home))) throw safeFailure()
    if (commandName === 'prepare') {
      const now = new Date().toISOString()
      state = { spec: s, baseline: '', phase: 'prepare', step: 'prepare', turn: 0, turnLimit: GUIDED_TURN_LIMIT,
        readiness: Object.fromEntries(GUIDED_READINESS.map(key => [key, false])) as NativeState['readiness'], startedAt: now, updatedAt: now }
      await prepare(s, state)
      await verifyGuidedInstall(s, input.verifierSha256)
      save(state)
      return { prepared: true, ...evidence() }
    }
    state = JSON.parse(privateText(dirname(s.home), join(dirname(s.home), 'state.json'))) as NativeState
    if (JSON.stringify(state.spec) !== JSON.stringify(s)) { state = undefined; throw safeFailure() }
    if (commandName === 'diagnostics') return evidence()
    if (!(GUIDED_PHASES as readonly string[]).includes(commandName)) throw safeFailure()
    state.phase = commandName as GuidedPhase
    if (commandName === 'wizard') {
      checkpoint(state, 'wizard-spawn')
      checkVerifier(input.verifierSha256)
      const next = await wizard(s, state, collectSecrets(input.secrets))
      return { instance: next.bot!.instance_id, session: next.bot!.session_id ?? '', codex: next.codex, ...evidence() }
    }
    if (commandName === 'finish') {
      checkpoint(state, 'finish')
      return { ...await finish(s, state, input.secrets, input.replies ?? []), ...evidence() }
    }
    if (commandName === 'cleanup') {
      checkpoint(state, 'cleanup')
      if (existsSync(join(s.state, 'server.pid'))) await command(s, ['claude-slack-channel-bots', 'stop', '--stop-bots'])
      await retire(s, state.bot, state)
      await retire(s, state.wizard, state)
      lifecycle(s, s.folder, 'bot').check('cleanup')
      if (s.agent === 'codex') lifecycle(s, join(dirname(s.home), 'wizard-home'), 'wizard').check('cleanup')
      if (baseline() !== state.baseline) throw new Error('Guided Setup baseline changed')
      return scan(s, collectSecrets(input.secrets))
    }
    throw safeFailure()
  } catch (error) {
    throw new NativeFailure(error instanceof Error && error.message === SKILL_UNAVAILABLE ? 'skill_unavailable' : 'operation_failed', evidence())
  }
}

if (import.meta.main) {
  try {
    const input = JSON.parse(await Bun.stdin.text())
    const result = await guidedNativeMain(process.argv[2] ?? '', input)
    console.log(JSON.stringify(result))
  } catch (error) {
    console.log(JSON.stringify({ error: 'Guided Setup contained operation failed; no raw output exported',
      error_code: error instanceof NativeFailure ? error.error_code : 'operation_failed',
      ...(error instanceof NativeFailure ? error.evidence : {}) }))
    process.exitCode = 1
  }
}
