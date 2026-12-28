/** Contained persistent R116 driver. No CLI output contains raw native diagnostics or credentials. */
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createGuidedLogin } from '../../ci-live/lib/guided-login.ts'
import { createScratchCodexLifecycle } from '../../ci-live/lib/codex-scratch.ts'
import { checkCodexScratchConfigKeys } from '../../ci-live/lib/codex-config-keys.ts'
import { guidedAgent, type GuidedRow } from '../../ci-live/lib/guided-agent.ts'
import { privateText, scanGuidedFiles, rawViolations } from '../../ci-live/lib/guided-files.ts'
import { requestCodexLogin } from '../../ci-live/lib/codex-login-bridge.ts'
import { callGuidedSession, serveGuidedSession } from '../../ci-live/lib/guided-session.ts'
import { GUIDED_NATIVE_ROOT } from '../../ci-live/lib/guided-setup.ts'
import { PAIR_ROOT, PAIR_PHASES, admitPair, digest, requirePair, verifyPairRow, type PairAgent, type PairBinding } from '../../ci-live/lib/release-pair.ts'
import { nativePairFacts } from '../../ci-live/lib/release-pair-native-facts.ts'

const HOME = '/home/testuser', STATE = HOME + '/.config/claude-slack-channel-bots'
const PKG = HOME + '/.bun/install/global/node_modules/claude-slack-channel-bots'
const socket = GUIDED_NATIVE_ROOT + '/.cscb-login/release-pair.sock'
type Input = { binding: PairBinding; ids?: { aHome: string; coordination: string }; agent?: PairAgent;
  message?: { channel: string; ts: string; user: string; nonce: string }; reply?: any }

export function createPairNative() {
  const login = createGuidedLogin(), commands: string[] = []
  let binding: PairBinding | undefined, active = false, attempted = false, closed = false, failed = false
  let initial: Partial<Record<PairAgent, GuidedRow>> = {}
  let consumer: Parameters<typeof login.prepare>[0] | undefined
  const env = () => {
    const e: Record<string, string> = { HOME, PATH: HOME + '/.bun/bin:/opt/agent-director/bin:/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8', TERM: 'xterm-256color', DISABLE_AUTOUPDATER: '1' }
    for (const n of ['CSCB_RELEASE_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'DISABLE_PROMPT_CACHING', 'CODEX_HOST_CONFIG_KEYS']) {
      if (process.env[n]) e[n] = process.env[n]!
    }
    return e
  }
  async function command(argv: string[], timeout = 180_000) {
    const p = Bun.spawn(argv, { env: env(), cwd: HOME, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout)
    try {
      const [code, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
      commands.push(stdout, stderr)
      requirePair(code === 0, 'PAIR_CONTAINED_COMMAND')
      return stdout
    } finally { clearTimeout(timer) }
  }
  const ad = async (args: string[]) => {
    const row = JSON.parse(await command(['agent-director', ...args]))
    // Recheck each AD read inside retire/wait as well as the call before it.
    // A replacement row cannot inherit this driver's cleanup authority.
    if (args[0] === 'get' && binding) {
      const agent = args.includes('cscb_persona_a') ? 'codex' : args.includes('cscb_persona_b') ? 'claude' : undefined
      if (agent) { verifyPairRow(row, agent, initial[agent]); requirePair(row.labels?.model === digest(binding.models[agent]), 'PAIR_MODEL') }
    }
    return row
  }
  const control = guidedAgent({ ad, now: Date.now, sleep: ms => Bun.sleep(ms) })
  const id = (agent: PairAgent) => `cscb_persona_${agent === 'codex' ? 'a' : 'b'}`
  async function own(agent: PairAgent, ready = true) {
    const row = ready ? await control.waiting(id(agent), Date.now() + 360_000) : await control.get(id(agent))
    verifyPairRow(row, agent, initial[agent])
    requirePair(row.labels?.model === digest(binding!.models[agent]), 'PAIR_MODEL')
    return row
  }
  async function stop() {
    if (closed) return
    let stopped = true
    if (attempted) {
      try { await command(['claude-slack-channel-bots', 'stop']) } catch { stopped = false }
      for (const agent of ['codex', 'claude'] as const) {
        try {
          await own(agent, false) // no mutation of a foreign or unverified row
          await control.retire(id(agent))
        } catch { stopped = false }
      }
    }
    if (active && consumer) {
      await login.finish(consumer, stopped)
      active = false
    }
    requirePair(stopped, 'PAIR_STOP_UNVERIFIED')
    closed = true
  }
  async function scan() {
    const api = process.env.CSCB_RELEASE_API_KEY ?? ''
    const secrets = [...await login.refresh(), api, api.slice(-20)].filter(Boolean)
    requirePair(commands.every(s => rawViolations(s, secrets) === 0), 'PAIR_RAW_SCAN')
    const result = scanGuidedFiles(PAIR_ROOT, new Set([join(PAIR_ROOT, 'codex-home/auth.json')]), secrets)
    const state = scanGuidedFiles(STATE, new Set(), secrets)
    requirePair(result.violations === 0 && state.violations === 0, 'PAIR_RAW_SCAN')
    return { complete: true, violations: 0, sources: result.sources + state.sources }
  }
  async function prepare(input: Input) {
    requirePair(!binding && !existsSync(PAIR_ROOT) && input.ids, 'PAIR_PREPARE_ONCE')
    binding = input.binding
    requirePair(!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_AUTH_TOKEN && !process.env.ANTHROPIC_API_KEY
      && process.env.CSCB_RELEASE_API_KEY && process.env.ANTHROPIC_BASE_URL === binding.models.claudeBaseUrl
      && process.env.ANTHROPIC_MODEL === binding.models.claude, 'PAIR_API_ONLY')
    mkdirSync(PAIR_ROOT, { mode: 0o700 })
    for (const p of ['codex-home', 'claude-home', 'guard-codex']) mkdirSync(join(PAIR_ROOT, p), { mode: 0o700 })
    const guard = createScratchCodexLifecycle({ root: PAIR_ROOT, home: join(PAIR_ROOT, 'codex-home'),
      stateDir: join(PAIR_ROOT, 'guard-codex'), hostProjection: process.env.CODEX_HOST_CONFIG_KEYS,
      checkConfigKeys: checkCodexScratchConfigKeys })
    consumer = { instance: id('codex'), home: join(PAIR_ROOT, 'codex-home'), guard, proof: [] }
    login.prepare(consumer)
    // No harness-authored config.toml in the Agent Folder. The native selector checks
    // the installed binary on every spawn/resume, with the established policy flags.
    const selector = join(PAIR_ROOT, 'codex-selector.sh')
    writeFileSync(selector, '#!/bin/bash\nset -euo pipefail\n/opt/cscb-ci/install-real-codex.sh --verify /usr/local/bin/codex >/dev/null\nexec /usr/local/bin/codex -c \'cli_auth_credentials_store="file"\' -c \'approval_policy="on-request"\' -c \'sandbox_mode="workspace-write"\' "$@"\n', { mode: 0o700, flag: 'wx' })
    const adConfig = HOME + '/.config/agent-director/config.toml'
    requirePair(!existsSync(adConfig), 'PAIR_FRESH_AD_CONFIG')
    mkdirSync(HOME + '/.config/agent-director', { recursive: true, mode: 0o700 })
    writeFileSync(adConfig, `[launch]\ncodex_path = ${JSON.stringify(selector)}\n`, { mode: 0o600, flag: 'wx' })
    await login.activate(consumer); active = true
    await login.beforeSpawn(consumer)
    const paths = [HOME + '/cscb-live/a', HOME + '/cscb-live/b']
    for (const path of paths) mkdirSync(path, { recursive: true, mode: 0o700 })
    const prompt = STATE + '/pair-instructions.md'
    writeFileSync(prompt, 'You are a release acceptance bot. Use the reply tool for each Slack request, in the request thread. Follow its instructions exactly. Keep the remembered release secret within this conversation.\n', { mode: 0o600, flag: 'wx' })
    const config = { personas: (['codex', 'claude'] as const).map((agent, i) => ({ name: `persona_${i === 0 ? 'a' : 'b'}`, agent,
      ...(agent === 'codex' ? { codex_home: consumer!.home } : { claude_config_dir: join(PAIR_ROOT, 'claude-home'), agent_delivery: 'typed' }),
      model: binding!.models[agent], working_directory: paths[i],
      credentials_file: HOME + `/.config/cscb-credentials/persona_${i === 0 ? 'a' : 'b'}-credentials.json`,
      channels: [{ id: i === 0 ? input.ids!.aHome : input.ids!.coordination, delivery: 'mentions' }],
      permission_prompts: i === 0 ? input.ids!.aHome : input.ids!.coordination,
      append_system_prompt_file: prompt, reaction_notices: false,
    })), cron_table_path: STATE + '/crontab' }
    // Claude's separate Agent Folder needs the image's onboarding/settings policy, without a key.
    writeFileSync(join(PAIR_ROOT, 'claude-home/settings.json'), privateText(HOME, HOME + '/.claude/settings.json'), { mode: 0o600, flag: 'wx' })
    writeFileSync(join(PAIR_ROOT, 'claude-home/.claude.json'), privateText(HOME, HOME + '/.claude.json'), { mode: 0o600, flag: 'wx' })
    writeFileSync(STATE + '/config.json', JSON.stringify(config) + '\n', { mode: 0o600 })
    attempted = true // A lost start reply is collect-only, never another start.
    await command(['claude-slack-channel-bots', 'start'])
    const codex = await own('codex'), claude = await own('claude')
    initial = { codex, claude }
    await login.launched(consumer, codex.instance_id)
    await login.idle(consumer)
    return { codex, claude, configSha256: digest(JSON.stringify(config)), provisioning: 'HARNESS_CONFIG_NOT_NATIVE_WIZARD',
      packageRoot: realpathSync(PKG) }
  }
  async function observe(input: Input) {
    requirePair(input.agent && input.message && input.reply && binding && !closed, 'PAIR_OBSERVE_INPUT')
    const row = await own(input.agent)
    const profiles = await import(join(realpathSync(PKG), 'src/agent-profiles.ts'))
    const parser = profiles.agentProfileFor(input.agent).deliveryTranscript.parseRecord
    requirePair(typeof row.jsonl_path === 'string' && row.jsonl_path.startsWith(PAIR_ROOT + '/'), 'PAIR_TRANSCRIPT_PATH')
    const raw = privateText(PAIR_ROOT, row.jsonl_path)
    const journal = privateText(STATE, `${STATE}/queue/persona_${input.agent === 'codex' ? 'a' : 'b'}.jsonl`)
    const facts = nativePairFacts(raw, journal, parser, { ...input.message, agent: input.agent, model: binding.models[input.agent] })
    requirePair(facts.model, 'PAIR_NATIVE_MODEL')
    await login.idle(consumer!)
    return { producer: 'INSTALLED_NATIVE_PAIR', agent: input.agent, row, model: binding.models[input.agent],
      provider: input.agent === 'codex' ? 'codex-login' : 'inferencehub-api', apiOnly: true,
      input: { ...input.message, received: facts.received, durable: facts.durable }, reply: { ...input.reply, nativeTool: facts.nativeTool },
      usage: facts.usage, transcriptSha256: facts.transcriptSha256, journalSha256: facts.journalSha256 }
  }
  async function restart(resume: boolean) {
    const before = JSON.parse(privateText(STATE, STATE + '/server.pid').trim())
    await command(['claude-slack-channel-bots', 'stop'])
    if (resume) {
      for (const agent of ['codex', 'claude'] as const) { await own(agent, false); await control.retire(id(agent)) }
      await login.beforeSpawn(consumer!)
    }
    await command(['claude-slack-channel-bots', 'start'])
    const codex = await own('codex'), claude = await own('claude')
    if (resume) await login.launched(consumer!, codex.instance_id)
    const after = JSON.parse(privateText(STATE, STATE + '/server.pid').trim())
    requirePair(JSON.stringify(before) !== JSON.stringify(after), 'PAIR_SERVER_NOT_RESTARTED')
    return { codex, claude, serverRestarted: true, retainedSessions: true }
  }
  return {
    stop() { /* The serialized seal operation performs retirement before closing the socket. */ },
    async run(phase: string, raw: unknown): Promise<Response> {
      const input = raw as Input
      try {
        if (phase === 'seal') {
          await stop(); const scanned = await scan()
          await requestCodexLogin(GUIDED_NATIVE_ROOT, 'seal', GUIDED_NATIVE_ROOT)
          requirePair(!failed, 'PAIR_PREVIOUS_FAILURE')
          return new Response(JSON.stringify({ sealed: true, stopped: true, credentialsClosed: true, scanned }))
        }
        requirePair(PAIR_PHASES.includes(phase as any), 'PAIR_PHASE')
        admitPair(input.binding, Date.now(), phase === 'pair-close' ? 'stop' : 'start')
        if (binding) requirePair(JSON.stringify(input.binding) === JSON.stringify(binding), 'PAIR_BINDING_CHANGED')
        requirePair(!failed || phase === 'pair-close', 'PAIR_PREVIOUS_FAILURE')
        const value = phase === 'pair-prepare' ? await prepare(input) : phase === 'pair-observe' ? await observe(input)
          : phase === 'pair-close' ? (await stop(), { stopped: true, credentialsClosed: true, scanned: await scan() })
          : await restart(phase === 'pair-resume')
        const secrets = [...await login.refresh(), process.env.CSCB_RELEASE_API_KEY ?? ''].filter(Boolean)
        requirePair(!rawViolations(JSON.stringify(value), secrets), 'PAIR_EXPORT_SCAN')
        return new Response(JSON.stringify(value))
      } catch {
        failed = true
        return new Response(null, { status: 500 })
      }
    },
  }
}

if (import.meta.main) {
  try {
    requirePair(existsSync('/etc/cscb-ci-image') && process.env.CSCB_LIVE_RELEASE_PAIR === '1' && process.getuid?.() !== 0, 'PAIR_CONTAINER_ONLY')
    const phase = process.argv[2]
    if (phase === 'serve') { const service = createPairNative(); serveGuidedSession(service.run, service.stop, socket) }
    else {
      requirePair(phase === 'seal' || PAIR_PHASES.includes(phase as any), 'PAIR_PHASE')
      const result = await callGuidedSession(phase!, await Bun.stdin.text(), socket)
      if (result.ok) process.stdout.write(result.text + '\n')
      else process.exitCode = 1
    }
  } catch { process.exitCode = 1 }
}
