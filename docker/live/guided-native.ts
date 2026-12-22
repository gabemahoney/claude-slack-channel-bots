/** Contained /ci-live driver. Importing performs no I/O. Its executable entry
 * refuses outside the marked live container. Only facts and bounded, scanned
 * instructions leave it; no native error, transcript or credential is printed. */
import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { guidedSpec, guidedPrompt, guidedInputReceived, inspectGeneratedSetup, generatedSetupReady, safeInstructionsReview,
  guidedCodexChecks, guidedCodexSelector, validGuidedCodex, type GuidedCodexLaunch, validGuidedAuth, type GuidedAuthProof,
  GUIDED_INSTRUCTIONS_MAX_BYTES, inspectGuidedConversation, GUIDED_NATIVE_ROOT,
  GUIDED_TIMEOUT_MS, GUIDED_TURN_LIMIT, type GuidedSpec, type GuidedProjection, type GuidedReply } from '../../ci-live/lib/guided-setup.ts'
import { createScratchCodexLifecycle, under } from '../../ci-live/lib/codex-scratch.ts'
import { checkCodexScratchConfigKeys } from '../../ci-live/lib/codex-config-keys.ts'

import { createGuidedLogin, retireGuidedWriter } from '../../ci-live/lib/guided-login.ts'
import { callGuidedSession, guidedClientExitCode, serveGuidedSession } from '../../ci-live/lib/guided-session.ts'
import { requestCodexLogin } from '../../ci-live/lib/codex-login-bridge.ts'
import { guidedAgent, spawnGuidedWizard, GuidedWaitingDeadline, type GuidedRow as Row, type GuidedBotLaunch } from '../../ci-live/lib/guided-agent.ts'
import { privateText, scanGuidedFiles, rawViolations } from '../../ci-live/lib/guided-files.ts'
import { guidedDiagnosticExport, GUIDED_PHASES, GUIDED_READINESS, type GuidedStep, type GuidedPhase, type GuidedNativeSite } from '../../ci-live/lib/guided-diagnostics.ts'
type NativeState = { spec: GuidedSpec; baseline: string; wizard?: Row; bot?: Row; wizardReady?: boolean; skillTargetCorrect?: boolean;
  codex?: GuidedCodexLaunch[]; auth: GuidedAuthProof[];
  phase: GuidedPhase; step: GuidedStep; turn: number; turnLimit: number;
  readiness: Record<typeof GUIDED_READINESS[number], boolean>; startedAt: string; updatedAt: string }
const safeFailure = () => new Error('Guided Setup contained operation failed; no raw output exported')
const SKILL_UNAVAILABLE = 'Installed user skill unavailable (Epic 5 design risk)'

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

function transcript(s: GuidedSpec, r: Row): string {
  if (!r.session_id || !r.jsonl_path) throw new Error('Guided Setup transcript identity unavailable')
  return privateText(dirname(s.home), r.jsonl_path)
}

function lifecycle(s: GuidedSpec, home: string, tag: string) {
  return createScratchCodexLifecycle({ root: dirname(s.home), home, stateDir: join(dirname(s.home), `guard-${tag}`),
    hostProjection: process.env.CODEX_HOST_CONFIG_KEYS, checkConfigKeys: checkCodexScratchConfigKeys })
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

function checkpoint(state: NativeState, step: GuidedStep): void {
  state.step = step
  save(state)
}
function save(state: NativeState): void {
  state.updatedAt = new Date().toISOString()
}

function scan(s: GuidedSpec, secrets: readonly string[]) {
  const root = dirname(s.home)
  return scanGuidedFiles(root, new Set([
    join(s.home, '.bun'), join(s.home, '.agents/skills'), join(s.home, '.claude/skills'),
    join(s.home, '.claude.json'), s.credentials,
    join(root, 'tmux'),
  ]), secrets)
}

type NativeInput = { spec: GuidedSpec; secrets: string[]; verifierSha256?: string; replies?: GuidedReply[] }
type Login = ReturnType<typeof createGuidedLogin>

function createScenario(spec: GuidedSpec, login: Login, checkOpen: { (): void; exportFailed(): boolean }) {
  const now = new Date().toISOString()
  const state: NativeState = { spec, auth: [], baseline: '', phase: 'prepare', step: 'prepare', turn: 0, turnLimit: GUIDED_TURN_LIMIT,
    readiness: Object.fromEntries(GUIDED_READINESS.map(key => [key, false])) as NativeState['readiness'], startedAt: now, updatedAt: now }
  const wizardHome = join(dirname(spec.home), 'wizard-home')
  const wizardLogin = { instance: spec.name, home: wizardHome, guard: lifecycle(spec, wizardHome, 'wizard'), proof: state.auth }
  const botLogin = { instance: `cscb_${spec.name}`, home: spec.folder, guard: lifecycle(spec, spec.folder, 'bot'), proof: state.auth }
  const commands: string[] = []
  let attempted: 'wizard' | 'bot' | undefined
  let botLaunch: GuidedBotLaunch | undefined
  let prepared = false, ready = false, finished = false, unsafe = false

  async function command(s: GuidedSpec, argv: string[], input?: string, timeout = 120_000, allowedCodes = [0]) {
    const child = Bun.spawn(argv, { env: nativeEnvironment(s), cwd: s.home,
      stdin: input === undefined ? 'ignore' : new TextEncoder().encode(input), stdout: 'pipe', stderr: 'pipe' })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
    try {
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
      // No raw diagnostic is ever written to disk. Scan again at close with
      // every generation seen since this command completed.
      commands.push(out, err)
      if (!allowedCodes.includes(code)) throw safeFailure()
      return out
    } finally { clearTimeout(timer) }
  }

  async function ad(s: GuidedSpec, args: string[]): Promise<any> {
    try { return JSON.parse(await command(s, ['agent-director', ...args])) } catch { throw safeFailure() }
  }
  function control(s: GuidedSpec, state?: NativeState) {
    return guidedAgent({ ad: args => {
      if (state) checkOpen()
      return ad(s, args)
    }, now: Date.now, sleep: ms => Bun.sleep(ms), bot: botLaunch, observe: row => {
      if (!state) return
      if (row.instance_id === s.name) state.wizard = row
      else if (row.instance_id === `cscb_${s.name}`) state.bot = row
      else return
      save(state)
    } })
  }
  async function waiting(s: GuidedSpec, id: string, deadline: number, state: NativeState): Promise<Row> {
    return control(s, state).waiting(id, deadline)
  }

  async function stopWriter(role: 'wizard' | 'bot') {
    const bot = role === 'bot', c = bot ? botLogin : wizardLogin
    if (attempted !== role && (unsafe || login.active !== c)) return
    // A successful daemon start alone says nothing about the Bot. Only
    // the wizard spawn response or a verified Bot read permits teardown.
    const row = bot ? botLaunch?.row : state.wizard
    if (attempted === role && (row?.instance_id !== c.instance || row.agent !== (bot ? 'codex' : spec.agent))) {
      attempted = undefined
      unsafe = true
      if (login.active === c) await login.finish(c, false)
      throw safeFailure()
    }
    const result = await retireGuidedWriter({
      started: attempted === role,
      stopServer: bot ? () => command(spec, ['claude-slack-channel-bots', 'stop', '--stop-bots'], undefined, 120_000) : undefined,
      // Keep the last conversation row for its session and JSONL receipt.
      retire: () => control(spec).retire(row!.instance_id),
      finish: login.active === c ? stopped => login.finish(c, stopped) : undefined,
    })
    attempted = undefined
    if (!result.ok) { unsafe = true; throw safeFailure() }
  }

  function prepareFolder(home: string, tag: 'wizard' | 'bot') {
    mkdirSync(home, { mode: 0o700 })
    mkdirSync(join(dirname(spec.home), `guard-${tag}`), { mode: 0o700 })
    if (tag === 'bot') login.prepare(botLogin)
    else if (spec.agent === 'codex') login.prepare(wizardLogin)
    else {
      try { wizardLogin.guard.check('prepare') }
      catch (error) { login.recordFailure('scratch-guard'); throw error }
    }
  }

  const { checkVerifier, checkSelector, verifyGuidedInstall, codexLaunches } = guidedCodexChecks({
    readVerifier: path => readFileSync(path),
    which: (s, name) => Bun.which(name, { PATH: nativeEnvironment(s).PATH, cwd: s.home }),
    realpath: realpathSync,
    privateText,
    mode: path => lstatSync(path).mode,
    command,
  })

  async function prepare(s: GuidedSpec, state: NativeState): Promise<NativeState> {
    const root = dirname(s.home), originalBaseline = baseline()
    if (existsSync(root)) throw new Error('Guided Setup scenario is not fresh')
    mkdirSync(root, { recursive: true, mode: 0o700 })
    state.baseline = originalBaseline
    checkpoint(state, 'prepare')
    for (const p of [s.home, s.directory, join(root, 'tmux')]) mkdirSync(p, { mode: 0o700 })
    prepareFolder(wizardHome, 'wizard')
    prepareFolder(s.folder, 'bot')
    checkpoint(state, 'prepare-install')
    await command(s, ['bun', 'install', '-g', '--ignore-scripts', '/tmp/package.tgz'], undefined, 600_000)
    // Bun may return 1 for an already-trusted package. The installed link and
    // generated package files, rather than that exit alone, decide readiness.
    checkOpen()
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
      writeFileSync(join(s.home, '.claude', 'settings.json'), JSON.stringify({ skipDangerousModePermissionPrompt: true }),
        { mode: 0o600, flag: 'wx' })
      const key = process.env.ANTHROPIC_API_KEY
      writeFileSync(join(s.home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, numStartups: 100,
        projects: { [s.home]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
        customApiKeyResponses: { approved: key ? [key.slice(-20)] : [], rejected: [] } }), { mode: 0o600 })
    }
    return state
  }

  function inspect(s: GuidedSpec, state: NativeState, secrets: readonly string[]) {
    const skill = installedSkill(s)
    return inspectGuidedConversation(transcript(s, state.wizard!), s, secrets, skill, login.recordFailure)
  }

  async function wizard(s: GuidedSpec, state: NativeState, secrets: readonly string[]): Promise<NativeState> {
    const id = s.name
    checkpoint(state, 'wizard-spawn')
    checkSelector(s)
    if (s.agent === 'codex') {
      await login.activate(wizardLogin)
      await login.beforeSpawn(wizardLogin)
    }
    checkOpen()
    attempted = 'wizard'
    // Never supply a first prompt in Codex argv. Inputs go through the
    // structured waiting/send-keys contract, one attempt each.
    state.wizard = await spawnGuidedWizard({ ad: args => ad(s, args) }, s)
    save(state)
    if (s.agent === 'codex') await login.launched(wizardLogin, state.wizard.instance_id)
    const deadline = Date.now() + GUIDED_TIMEOUT_MS
    let skillUsed = false
    for (let turn = 0; turn < GUIDED_TURN_LIMIT; turn++) {
      state.turn = turn + 1
      checkpoint(state, 'wizard-turn')
      const text = turn === 0 ? guidedPrompt(s, secrets) : 'The operator approves those choices. Continue the installed Guided Setup with the answers above. Write the configuration and instructions, then provide the terminal-only credentials and sign-in handoffs. Do not run them or start the server.'
      const after = await submitWizard(s, state, id, text, deadline)
      state.wizard = after
      save(state)
      const facts = inspect(s, state, await login.refresh())
      skillUsed ||= facts.skillUsed
      for (const key of ['skillUsed', 'credentialHandoff', 'loginHandoff', 'recommendedPolicy'] as const) state.readiness[key] = facts[key]
      if (facts.violations) { unsafe = true; checkpoint(state, 'token-boundary'); throw safeFailure() }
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
    checkOpen()
    checkpoint(state, 'credentials-terminal')
    await command(s, ['python3', '-c', CREDENTIAL_TERMINAL, s.name, s.credentials], undefined, 120_000)
    checkpoint(state, 'credentials-file')
    const st = lstatSync(s.credentials)
    if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o777) !== 0o600) throw safeFailure()
    checkpoint(state, 'wizard-summary')
    state.wizard = await submitWizard(s, state, id, 'The operator completed the credentials terminal command and will provide the signed-in Bot Agent Folder at launch. No token was shared in this chat. Leave the server stopped. Finish with a concise setup summary.', deadline)
    save(state)
    if (s.agent === 'codex') await login.idle(wizardLogin)
    await stopWriter('wizard')
    checkedScan(login.collectSecrets())
    if (inspect(s, state, login.collectSecrets()).violations) { unsafe = true; checkpoint(state, 'token-boundary'); throw safeFailure() }
    checkOpen()
    checkpoint(state, 'server-start')
    checkSelector(s)
    await login.activate(botLogin)
    await login.beforeSpawn(botLogin)
    checkOpen()
    attempted = 'bot'
    botLaunch = { spec: s, requestedAt: Date.now() }
    await command(s, ['claude-slack-channel-bots', 'start'], undefined, 180_000)
    checkpoint(state, 'bot-waiting')
    const bot = await waiting(s, `cscb_${s.name}`, Date.now() + 180_000, state)
    checkpoint(state, 'bot-agent')
    if (bot.agent !== 'codex') throw safeFailure()
    state.bot = bot
    save(state)
    await login.launched(botLogin, bot.instance_id)
    await login.idle(botLogin)
    state.codex = codexLaunches(s, state, await login.refresh())
    if (!validGuidedAuth(s, state.auth, 'wizard')) throw safeFailure()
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
  async function finish(s: GuidedSpec, state: NativeState, replies: GuidedReply[]): Promise<GuidedProjection> {
    // Terminate all Agents before final transcript reads; any failed retirement
    // prevents a projection from claiming restored/complete.
    state.bot = await control(s, state).get(state.bot!.instance_id)
    save(state)
    await stopWriter('bot')
    const secrets = login.collectSecrets()
    if (!validGuidedAuth(s, state.auth)) throw safeFailure()
    if (!validGuidedCodex(s, state.codex)) throw safeFailure()
    const codex = codexLaunches(s, state, secrets)
    const facts = inspect(s, state, secrets)
    if (facts.violations) login.recordFailure('conversation-policy')
    const configText = privateText(dirname(s.home), join(s.state, 'config.json')), instructionText = privateText(dirname(s.home), s.instructions, GUIDED_INSTRUCTIONS_MAX_BYTES)
    const generated = inspectGeneratedSetup(JSON.parse(configText), instructionText, s, installedTemplate(s))
    const botText = transcript(s, state.bot!)
    const botFacts = inspectGuidedConversation(botText, s, secrets, installedSkill(s), login.recordFailure)
    if (botFacts.violations) login.recordFailure('conversation-policy')
    for (const reply of replies) {
      reply.instance = state.bot!.instance_id
      reply.session = state.bot!.session_id ?? ''
      reply.receivedInput = guidedInputReceived(botText, reply)
    }
    const scans = checkedScan(secrets)
    scans.violations += facts.violations + botFacts.violations
    for (const text of [configText, instructionText, JSON.stringify(replies)]) {
      scans.sources++
      scans.violations += rawViolations(text, secrets)
    }
    // Never export a contaminated reply, even on a failed row. The original
    // bytes have already failed the raw scan above.
    if (scans.violations) {
      login.recordFailure('scan-finding')
      for (const reply of replies) reply.text = ''
    }
    const instructionsReview = safeInstructionsReview(instructionText, scans, secrets)
    return { run: s.run, agent: s.agent, nonce: s.nonce, codex, auth: state.auth,
      wizard: { instance: state.wizard!.instance_id, session: state.wizard!.session_id ?? '', skillTargetCorrect: state.skillTargetCorrect === true, facts },
      bot: { instance: state.bot!.instance_id, session: state.bot!.session_id ?? '', agent: state.bot!.agent, fresh: true },
      generated, instructionsReview, replies, scans, restored: baseline() === state.baseline }
  }

  function checkedScan(secrets: readonly string[]) {
    let site: GuidedNativeSite = 'raw-scan'
    try {
      if (unsafe || login.failed || login.active || attempted || baseline() !== state.baseline) throw safeFailure()
      site = 'scratch-guard'
      botLogin.guard.check('cleanup')
      wizardLogin.guard.check('cleanup')
      site = 'raw-scan'
      const scans = scan(spec, secrets)
      for (const output of commands) {
        scans.sources++
        scans.violations += rawViolations(output, secrets)
      }
      site = 'scan-finding'
      if (scans.violations) throw safeFailure()
      return scans
    } catch { login.recordFailure(site); unsafe = true; throw safeFailure() }
  }

  async function cleanup() {
    await stopWriter('bot')
    await stopWriter('wizard')
    return checkedScan(login.collectSecrets())
  }

  async function run(phase: GuidedPhase, input: NativeInput) {
    if (phase === 'cleanup') return cleanup()
    checkOpen()
    state.phase = phase
    if (phase === 'prepare' && !prepared) {
      await prepare(spec, state)
      checkOpen()
      await verifyGuidedInstall(spec, input.verifierSha256)
      prepared = true
      if (!validGuidedAuth(spec, state.auth, 'prepare')) throw safeFailure()
      return { prepared: true, auth: state.auth }
    }
    if (phase === 'wizard' && prepared && !ready) {
      checkpoint(state, 'wizard-spawn')
      checkVerifier(input.verifierSha256)
      const next = await wizard(spec, state, login.collectSecrets())
      ready = true
      return { instance: next.bot!.instance_id, session: next.bot!.session_id ?? '', codex: next.codex, auth: next.auth }
    }
    if (phase === 'finish' && ready && !finished) {
      checkpoint(state, 'finish')
      const result = await finish(spec, state, input.replies ?? [])
      finished = true
      if (result.scans.violations) { unsafe = true; throw safeFailure() }
      return result
    }
    throw safeFailure()
  }

  // Capture the phase failure before the independent cleanup pass. The
  // token-boundary checkpoint is set only by the conversation policy. A
  // scan records its own site above, leaving writer stops as the other
  // unsafe path. Ordinary failures keep their existing checked evidence.
  async function observed<T>(phase: GuidedPhase, operation: () => Promise<T>) {
    // A failed export enters cleanup without a scenario exception. Capture
    // it before retirement or a second scan can supply a different cause.
    if (phase === 'cleanup' && checkOpen.exportFailed()) login.recordFailure('export')
    try { return await operation() }
    catch (error) {
      if (state.step === 'token-boundary') login.recordFailure('conversation-policy')
      else if (unsafe || phase === 'cleanup') login.recordFailure('writer-retirement')
      else login.recordFailure(phase)
      throw error
    }
  }
  return { state,
    run: (phase: GuidedPhase, input: NativeInput) => observed(phase, () => run(phase, input)),
    cleanup: () => observed('cleanup', cleanup),
    get finished() { return finished }, get unsafe() { return unsafe || login.failed } }
}

/** No state file or secret transport between commands. The one driver stays
 * alive until seal, and an interrupted client cannot start a second writer. */
export function createGuidedNative(login = createGuidedLogin()) {
  const scenarios = new Map<string, ReturnType<typeof createScenario>>()
  let stopping = false, failed = false, uncertified = false
  function checkOpen() { if (stopping || failed || uncertified || login.failed) throw safeFailure() }
  checkOpen.exportFailed = () => uncertified
  const withhold = () => new Response(null, { status: 500 })
  async function exported(value: unknown, status: number) {
    const secrets = await login.refresh()
    const text = JSON.stringify(value)
    if (rawViolations(text, secrets)) { uncertified = true; throw safeFailure() }
    return new Response(text, { status })
  }
  async function seal() {
    for (const scenario of scenarios.values()) {
      try { await scenario.cleanup() }
      catch { uncertified = true }
    }
    if (login.active || login.failed || uncertified) return withhold()
    await requestCodexLogin(GUIDED_NATIVE_ROOT, 'seal', GUIDED_NATIVE_ROOT)
    return new Response('{"sealed":true}')
  }
  async function run(phase: string, raw: unknown): Promise<Response> {
    if (phase === 'seal') return seal()
    const input = raw as NativeInput, s = input.spec
    const expected = guidedSpec(s.run, s.agent, s.nonce, s.model, s.channels, s.botUser, s.botId)
    if (JSON.stringify(expected) !== JSON.stringify(s) || !under(GUIDED_NATIVE_ROOT, dirname(s.home))) throw safeFailure()
    if (phase === 'prepare') {
      checkOpen()
      if (scenarios.has(s.home) || [...scenarios.values()].some(other => !other.finished || other.state.spec.agent === s.agent)) throw safeFailure()
      scenarios.set(s.home, createScenario(s, login, checkOpen))
    }
    const scenario = scenarios.get(s.home)
    if (!scenario || JSON.stringify(scenario.state.spec) !== JSON.stringify(s)) throw safeFailure()
    try {
      login.collectSecrets(input.secrets)
      if (phase === 'prepare') await login.refresh()
      const result = phase === 'diagnostics' ? {} : await scenario.run(phase as GuidedPhase, input)
      if (uncertified || scenario.unsafe) return withhold()
      if (phase === 'cleanup') return await exported(result, 200)
      const evidence = guidedDiagnosticExport(scenario.state, await login.refresh())
      return await exported({ ...result, ...evidence }, 200)
    } catch (error) {
      failed = true
      // Stop and hand back a valid refresh even on a failed conversation,
      // launch, evidence read or export. Never retry an uncertain handoff.
      try {
        await scenario.cleanup()
        if (!uncertified && !scenario.unsafe && phase !== 'cleanup') {
          const evidence = guidedDiagnosticExport(scenario.state, await login.refresh())
          return await exported({ error_code: error instanceof Error && error.message === SKILL_UNAVAILABLE
            ? 'skill_unavailable' : 'operation_failed', ...evidence }, 422)
        }
      } catch { /* no certified evidence */ }
      uncertified = true
      return withhold()
    }
  }
  async function respond(phase: string, raw: unknown) {
    let response: Response
    try { response = await run(phase, raw) }
    catch {
      if (phase === 'prepare') login.recordFailure('prepare')
      response = withhold()
    }
    if (!response.ok) {
      login.recordFailure(phase === 'seal' ? 'seal' : 'export')
      const status = login.failureStatus()
      if (status) response.headers.set('x-guided-failure', status)
    }
    return response
  }
  return { run: respond, stop: () => { stopping = true } }
}

if (import.meta.main) {
  try {
    if (!existsSync('/etc/cscb-ci-image') || !process.env.CSCB_LIVE_TEST_HOST || !process.getuid?.()) throw safeFailure()
    const phase = process.argv[2] ?? ''
    if (phase === 'serve') {
      const driver = createGuidedNative()
      serveGuidedSession(driver.run, driver.stop)
    } else {
      if (![...GUIDED_PHASES, 'diagnostics', 'seal'].includes(phase)) throw safeFailure()
      const result = await callGuidedSession(phase, await Bun.stdin.text())
      if (result.text) console.log(result.text)
      process.exitCode = guidedClientExitCode(result)
    }
  } catch { process.exitCode = 1 }
}
