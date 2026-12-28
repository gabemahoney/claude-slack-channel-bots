/** Concrete R116 release pair on the existing live runtime, Slack session and login lease. */
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import type { CheckContext } from './context.ts'
import { pass, type CheckDef } from './framework.ts'
import { installCheck, preflightCheck } from './setup-checks.ts'
import { isFrom } from '../lib/human-session.ts'
import { PAIR_CASES, PAIR_ROOT, admitPair, digest, pairCredit, requirePair, verifyPairObservation,
  type PairAgent, type PairBinding, type PairObservation } from '../lib/release-pair.ts'
import { privateText, rawViolations } from '../lib/guided-files.ts'
import { retainedPack } from '../lib/retained-pack.ts'
import { GUIDED_NATIVE_ROOT } from '../lib/guided-setup.ts'
import { GUIDED_DRIVER_DIR } from '../lib/guided-run.ts'
import { GUIDED_DRIVER_FILES } from '../lib/docker.ts'
import type { ContainerExec } from '../lib/container.ts'
import type { LoginBridge } from '../lib/codex-login.ts'
import type { GuidedRow } from '../lib/guided-agent.ts'
import { REPLY_TIMEOUT_MS, POLL_MS } from '../lib/wait.ts'

const ENTRY = GUIDED_DRIVER_DIR + '/release-pair-native.ts'
const INSTALLED_INVENTORY = String.raw`
import hashlib,json,os,stat,tarfile
p=os.path.realpath('/home/testuser/.bun/install/global/node_modules/claude-slack-channel-bots')
t='/tmp/package.tgz'
rows=[]
with tarfile.open(t,'r:gz') as archive:
 seen=set()
 for m in archive.getmembers():
  if m.isdir(): continue
  if not m.isfile() or not m.name.startswith('package/') or '..' in m.name.split('/'): raise ValueError('unsafe pack')
  name=m.name[8:]
  if name in seen: raise ValueError('duplicate pack member')
  seen.add(name)
  target=os.path.join(p,name)
  if os.path.realpath(target)!=target or not stat.S_ISREG(os.lstat(target).st_mode): raise ValueError('installed alias')
  a=archive.extractfile(m).read();b=open(target,'rb').read()
  if a!=b or (os.stat(target).st_mode & 0o111)!=(m.mode & 0o111): raise ValueError('installed bytes/mode')
  rows.append([name,len(a),hashlib.sha256(a).hexdigest(),m.mode & 0o777])
actual=[]
for root,dirs,files in os.walk(p,followlinks=False):
 dirs[:]=[d for d in dirs if d!='node_modules']
 for name in files: actual.append(os.path.relpath(os.path.join(root,name),p))
if set(actual)!=seen: raise ValueError('installed population')
v=json.load(open(p+'/package.json'))['version']
print(json.dumps({'version':v,'packageRoot':p,'tarballSha256':hashlib.sha256(open(t,'rb').read()).hexdigest(),
 'inventorySha256':hashlib.sha256(json.dumps(sorted(rows),separators=(',',':')).encode()).hexdigest(),'files':len(rows)}))
`

export function loadPairBinding(path: string): PairBinding {
  const binding = JSON.parse(privateText(dirname(path), path)) as PairBinding
  admitPair(binding, Date.now())
  retainedPack(binding.pack.path, binding.pack.sha256).check()
  const suiteRaw = privateText(dirname(binding.suite.path), binding.suite.path)
  requirePair(digest(suiteRaw) === binding.suite.sha256, 'PAIR_SUITE_SEAL')
  const suite = JSON.parse(suiteRaw)
  requirePair(suite.schema === 'r116-full-suite-v1' && suite.producer === 'REAL_RUNNER' && suite.outcome === 'FULL_POPULATION_PASS'
    && suite.release.commit === binding.release.commit && suite.release.tree === binding.release.tree
    && suite.pack.sha256 === binding.pack.sha256 && suite.host === 'gmahoney-test2'
    && suite.unit.exit === 0 && suite.unit.classification === 'UNFILTERED_FULL_UNIT' && suite.unit.tests > 0
    && suite.heavy.outcome === 'ALL_VARIANTS_ONCE_PASS' && suite.integration.classification === 'ORDINARY_FULL_CI_PLUS_REQUIRED_CODEX_BOT'
    && suite.integration.complete === true && suite.integration.cleanup === true,
  'PAIR_SUITE_BINDING')
  return binding
}

export function createReleasePairService(o: {
  binding: PairBinding
  source(name: typeof GUIDED_DRIVER_FILES[number] | 'install-real-codex.sh'): string
  connect(cancelled: () => boolean, allow: (home: string) => boolean): Promise<LoginBridge>
  refresh(): void
  secrets(): readonly string[]
  retain(name: string, value: unknown): void
}) {
  let container: ContainerExec | undefined, bridge: LoginBridge | undefined, driver: Promise<boolean> | undefined
  let starting: Promise<void> | undefined, closing: Promise<boolean> | undefined, cancelled = false, consumed = false
  let stopped = false
  const observations: PairObservation[] = []
  const closedFacts = { stopped: false, scanned: false, credentialsClosed: false }
  function open() {
    requirePair(!cancelled, 'PAIR_CANCELLED')
    admitPair(o.binding, Date.now())
    retainedPack(o.binding.pack.path, o.binding.pack.sha256).check()
  }
  async function native(phase: string, extra: object = {}) {
    if (phase !== 'pair-close' && phase !== 'seal') open()
    const result = await container!.exec(['bun', ENTRY, phase], { stdin: JSON.stringify({ binding: o.binding, ...extra }), timeoutMs: 15 * 60_000 })
    o.refresh()
    requirePair(!rawViolations(result.stdout, o.secrets()) && !rawViolations(result.stderr, o.secrets()), 'PAIR_EXPORT_SCAN')
    requirePair(result.code === 0 && !result.timedOut && !result.stderr, 'PAIR_NATIVE_PHASE:' + phase)
    return JSON.parse(result.stdout)
  }
  async function start(ctx: CheckContext) {
    requirePair(!starting, 'PAIR_START_ONCE')
    starting = (async () => {
      open(); container = ctx.container
      const made = await container.exec(['mkdir', '-m', '700', '-p', GUIDED_DRIVER_DIR])
      requirePair(made.code === 0, 'PAIR_DRIVER_STAGE')
      for (const file of GUIDED_DRIVER_FILES) { open(); await container.writeFile(`${GUIDED_DRIVER_DIR}/${file}`, o.source(file), '600') }
      const wait = container.exec(['bun', `${GUIDED_DRIVER_DIR}/codex-login-bridge.ts`, 'wait', GUIDED_NATIVE_ROOT], { timeoutMs: 35_000 })
      const [boot, connected] = await Promise.allSettled([wait, o.connect(() => cancelled, home => {
        if (cancelled || consumed || home !== `${PAIR_ROOT}/codex-home`) return false
        consumed = true; return true
      })])
      if (connected.status === 'fulfilled') bridge = connected.value
      requirePair(bridge && boot.status === 'fulfilled' && boot.value.code === 0 && !boot.value.timedOut
        && !boot.value.stdout && !boot.value.stderr, 'PAIR_LOGIN_BRIDGE')
      open()
      driver = container.exec(['bun', ENTRY, 'serve'], { timeoutMs: 4 * 60 * 60_000 })
        .then(r => r.code === 0 && !r.timedOut && !r.stdout && !r.stderr, () => false)
    })()
    await starting
    return native('pair-prepare', { ids: { aHome: ctx.ids.aHome, coordination: ctx.ids.coordination } })
  }
  async function close() {
    if (stopped) return true
    cancelled = true
    try { await starting } catch { /* A partial stage still closes an acquired bridge. */ }
    try {
      if (!driver) { if (bridge) await bridge.close(); return !bridge }
      admitPair(o.binding, Date.now(), 'stop')
      const ended = await native('pair-close')
      requirePair(ended.stopped && ended.credentialsClosed && ended.scanned?.complete && ended.scanned.violations === 0, 'PAIR_NATIVE_CLEANUP')
      const seal = await native('seal')
      requirePair(seal.sealed === true && await driver === true, 'PAIR_NATIVE_SEAL')
      await bridge!.close()
      const handoffs = bridge!.handoffs?.()
      requirePair(handoffs && !handoffs.active && handoffs.finished.length === 1
        && handoffs.finished[0] === `${PAIR_ROOT}/codex-home`, 'PAIR_LOGIN_CLOSURE')
      Object.assign(closedFacts, { stopped: true, scanned: true, credentialsClosed: true })
      stopped = true
      return true
    } catch { try { await bridge?.close() } catch {} return false }
  }
  const closeOnce = () => closing ??= close()
  const check: CheckDef<CheckContext> = {
    id: 'release-pair', title: 'R116 one actual Codex and one API-only Claude: setup, messages, restart, retained resume',
    needs: ['workspace', 'claude'], row: null, blocking: true,
    async run(ctx) {
      open()
      const setup = await start(ctx)
      const initial = { codex: setup.codex, claude: setup.claude } as Record<PairAgent, GuidedRow>
      o.retain('release-pair-setup.json', { ...setup, ids: ctx.ids })
      const secrets = { codex: crypto.randomUUID(), claude: crypto.randomUUID() }
      for (const phase of ['initial', 'restart', 'resume'] as const) {
        if (phase !== 'initial') {
          open()
          const restart = await native(phase === 'restart' ? 'pair-restart' : 'pair-resume')
          requirePair(restart.serverRestarted && restart.retainedSessions, 'PAIR_RESTART_RESUME')
          o.retain(`release-pair-${phase}.json`, restart)
        }
        for (const agent of ['codex', 'claude'] as const) {
          open()
          const bot = ctx.ids.bots[agent === 'codex' ? 'a' : 'b']
          const channel = agent === 'codex' ? ctx.ids.aHome : ctx.ids.coordination
          const nonce = secrets[agent]
          const request = phase === 'initial'
            ? `Remember this release secret for the rest of this conversation: ${nonce}. Reply in this message's thread with exactly that secret.`
            : 'Recall the release secret established earlier in this conversation. Reply in this message\'s thread with exactly the secret, and no other text.'
          // Immutable intent before each Slack write. A lost answer permits observation only.
          o.retain(`release-pair-${agent}-${phase}-intent.json`, { at: new Date().toISOString(), run: o.binding.run,
            phase, agent, channel, requestSha256: digest(request), automaticRetry: false })
          const ts = await ctx.human!.post(channel, `<@${bot.userId}> ${request} Request correlation ${o.binding.run}/${agent}/${phase}.`)
          const answer = await ctx.human!.waitForBotMessage(channel, bot, ts, (_t, m) => m.thread_ts === ts, REPLY_TIMEOUT_MS)
          requirePair(answer, 'PAIR_SLACK_REPLY_DEADLINE')
          await ctx.clock.sleep(POLL_MS)
          const replies = (await ctx.human!.everythingAfter(channel, ts)).filter(m => m.thread_ts === ts && isFrom(m, bot))
          const reply = { channel, ts: answer.ts, thread: answer.thread_ts, user: answer.user,
            bot: answer.bot_id, text: answer.text, count: replies.length }
          const observation = await native('pair-observe', { agent, message: { channel, ts, user: ctx.ids.humanUserId, nonce }, reply }) as PairObservation
          verifyPairObservation(o.binding, observation, { agent, channel, ts, user: ctx.ids.humanUserId,
            botUser: bot.userId, botId: bot.botId, nonce, initial: initial[agent] })
          observations.push(observation)
          o.retain(`release-pair-${agent}-${phase}-observation.json`, observation)
          if (!initial[agent].session_id) initial[agent] = observation.row
        }
      }
      requirePair(await closeOnce(), 'PAIR_CLOSE')
      o.retain('release-pair-complete.json', { schema: 'r116-native-pair-v1',
        producer: observations.every(o => o.producer === 'INSTALLED_NATIVE_PAIR') ? 'REAL_RUNNER' : 'FAKE_DEPENDENCIES',
        run: o.binding.run, release: o.binding.release, pack: o.binding.pack, suite: o.binding.suite, c: o.binding.c,
        admissionReference: o.binding.admission.reference, observations, cases: [...PAIR_CASES], cleanup: closedFacts,
        outcome: 'NATIVE_PAIR_COMPLETE_PENDING_HOST_RETIREMENT_AND_C', stoppedAt: new Date().toISOString() })
      return pass([`release ${o.binding.release.commit}; retained pack ${o.binding.pack.sha256}; six correlated native/Slack observations`,
        'Both retained sessions resumed; Codex refresh persisted, API-only Claude, raw scans complete. C remains an independent final gate.'])
    },
  }
  return { check, close: closeOnce, closedFacts, observations }
}

export function releasePairChecks(binding: PairBinding, service: ReturnType<typeof createReleasePairService>, retain: (name: string, value: unknown) => void): CheckDef<CheckContext>[] {
  return [preflightCheck, installCheck, {
    id: 'RP-02', title: 'Every installed package member matches the retained exact release pack', needs: [], row: null, blocking: true,
    async run(ctx) {
      retainedPack(binding.pack.path, binding.pack.sha256).check()
      const r = await ctx.container.exec(['python3', '-I', '-S', '-c', INSTALLED_INVENTORY])
      requirePair(r.code === 0 && !r.stderr && !r.timedOut, 'PAIR_INSTALLED_INVENTORY')
      const identity = JSON.parse(r.stdout)
      requirePair(identity.version === binding.release.version && identity.tarballSha256 === binding.pack.sha256
        && identity.files > 0 && /^[a-f0-9]{64}$/.test(identity.inventorySha256), 'PAIR_INSTALLED_IDENTITY')
      retain('release-pair-installed.json', identity)
      return pass([`Installed ${identity.files} exact members, inventory ${identity.inventorySha256}`])
    },
  }, service.check]
}

/** Called only after the existing runtime's mandatory retirement, lease close and HOST checks. */
export function writePairFinal(binding: PairBinding, service: ReturnType<typeof createReleasePairService>, results: readonly { id: string; status: string }[], dir: string) {
  requirePair(results.length > 0 && results.every(r => r.status === 'PASS') && ['HOST', 'teardown', 'release-pair', 'RP-02'].every(id => results.some(r => r.id === id)), 'PAIR_REQUIRED_CHECKS')
  const cleanup = { ...service.closedFacts, retired: true, hostUnchanged: true }
  const outcome = pairCredit('REAL_RUNNER', service.observations, cleanup, PAIR_CASES)
  writeFileSync(join(dir, 'release-pair-final.json'), JSON.stringify({ schema: 'r116-test2-pair-v1',
    producer: outcome === 'TEST2_PASS_PENDING_C' ? 'REAL_RUNNER' : 'FAKE_DEPENDENCIES',
    run: binding.run, release: binding.release, source: binding.source, c: binding.c, pack: binding.pack, suite: binding.suite,
    observations: service.observations, cleanup, cases: PAIR_CASES, outcome }) + '\n', { mode: 0o600, flag: 'wx' })
}
