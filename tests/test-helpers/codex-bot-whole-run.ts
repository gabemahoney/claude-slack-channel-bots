/** Source-driven Test 78 shell protocol replay. No native or serving process runs. */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { setTimeout as pause } from 'node:timers/promises'
import { hostSafeChildEnv } from './host-safe-env.ts'
import * as proof from '../integration/fixtures/codex-bot-records.ts'
import { runJsonlPersistenceSafeguard, runPersonaStorageCheck } from '../../src/jsonl-persistence-check.ts'
import { formatPersonaNotice } from '../../src/persona-notifier.ts'
import { makeNotifierHarness } from './persona-notifier.ts'
import { createCodexScan, createScratchCodexLifecycle, loginSummary } from '../real-agent/codex-guards.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys } from '../../src/codex-config-keys.ts'
import { createLoginControl, readCodexLogin, readObservedLogin, TMPFS_MAGIC } from '../../ci-live/lib/codex-auth.ts'
import { codexAuthEvidence, verifyCodexAuth } from '../../scripts/codex-auth-evidence.ts'
import { syntheticGrants } from './codex-driver-grants.ts'

// A complete shell replay measured 9.2 s here. Bound its child at 30 s and
// allow another 15 s for pipe draining, cleanup and assertions under host load.
export const CODEX_BOT_REPLAY_TIMEOUT_MS = 45000
const REPLAY_CHILD_TIMEOUT_MS = 30000

export async function replayCodexBotRun(mode: 'success' | 'leg-failure' | 'early-failure', options: {
  missingStart?: boolean; childTimeoutMs?: number; watchDeadlineMs?: number; contracts?: 'host' | 'scratch'; readyDelayMs?: number
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'd1-whole-run-'))
  const scenarioRoot = join(root, 'scenario'), integration = join(root, 'integration')
  const home = join(scenarioRoot, 'home'), state = join(scenarioRoot, 'state'), dir = join(scenarioRoot, 'codex-bot')
  const fixture = join(integration, 'fixtures'), lib = join(integration, 'lib'), socket = join(root, 'owner.sock')
  const sourceRoot = join(import.meta.dir, '..', 'integration')
  const assertions = readFileSync(join(sourceRoot, 'fixtures/codex-bot-assertions.ts'), 'utf8')
  const shell = readFileSync(join(sourceRoot, 'lib/scenario.sh'), 'utf8')
  const scenario = readFileSync(join(sourceRoot, 'lib/codex-bot-scenario.sh'), 'utf8')
  const entrypoint = readFileSync(join(sourceRoot, 'test-78-fmk-real-codex-bot.sh'), 'utf8')
  const transpile = (text: string) => new Bun.Transpiler({ loader: 'ts' }).transformSync(text)
  const create = new Function(transpile(assertions.match(/^function createBotOwner\([\s\S]*?^\}/m)![0]) + ';return createBotOwner')()
  // Select complete branch bodies with the TS parser; no hand-written owner-op timeline.
  const ts = require('typescript') as typeof import('typescript')
  const tree = ts.createSourceFile('assertions.ts', assertions, ts.ScriptTarget.Latest, true)
  const branches = new Map<string, string>()
  const visit = (node: import('typescript').Node) => {
    if (ts.isIfStatement(node) && node.expression.getText(tree).startsWith('command === '))
      branches.set(node.expression.getText(tree), node.thenStatement.getText(tree))
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const branch = (command: string) => {
    const text = branches.get(`command === '${command}'`)
    if (!text) throw new Error('missing CLI branch: ' + command)
    return text
  }
  const ops: { op: string; args: string[]; leg: string; refused?: string }[] = []
  const startupCalls: { mode: string; leg: string }[] = []
  const startupWindows: proof.BotStartupWindow[] = []
  const records: any[] = []
  const events: string[] = [], origins: string[] = [], publications: boolean[] = [], legs: string[] = []
  const dispatches = new Set<Promise<void>>(), watches = new Set<Promise<void>>()
  const connections = new Set<import('node:net').Socket>()
  const cancellation = new AbortController()
  const cancelReplay = () => { cancellation.abort() }
  let stopping = false
  let pendingWaits = 0, watchRequests = 0, settledWatchRequests = 0, cancelledWatches = 0
  let authority = '', started = false, owner: (op: string, args: string[]) => Promise<void>
  const authRecords: string[] = [], bridgeOps: string[] = [], notifierRoots: string[] = []
  let notifierBoots = 0, cleanedNotifiers = 0, allowLaunched = !options.contracts
  let scratch: ReturnType<typeof createScratchCodexLifecycle> | undefined
  const lifecycle = {
    absent() { events.push('absent'); return scratch?.absent() }, activate() { events.push('activate'); return scratch?.activate() },
    beforeSpawn() { events.push('prespawn'); return scratch?.beforeSpawn() }, afterSpawn(instance: string) { events.push('postspawn'); return scratch?.afterSpawn(instance) },
    observe(op: string) { events.push('observe:' + op); return scratch?.observe(op) },
    finish(stopped: () => boolean) { if (!stopped()) throw new Error('unconfirmed-close'); events.push('cleanup'); return scratch?.finish(stopped) },
  }
  const callOwner = async (op: string, args: string[], leg: string) => {
    const record: (typeof ops)[number] = { op, args, leg }; ops.push(record)
    try { await owner(op, args) }
    catch (error) { record.refused = (error as Error).message; throw error }
  }
  const runBranch = new Map(['watch-launch', 'leg', 'final', 'startup-warnings'].map(command => [command,
    new Function('deps', `with(deps) { ${transpile(`async function run() ${branch(command)}`)}; return run() }`)]))
  const boot = async () => {
    const config = JSON.parse(readFileSync(join(state, 'config.json'), 'utf8'))
    config.personas = config.personas.map((persona: any) => ({ ...persona, key: persona.name, agentStatus: 'supported' }))
    const pending: Promise<void>[] = []
    const h = makeNotifierHarness(config)
    notifierBoots++; notifierRoots.push(h.logDir)
    try {
      await runJsonlPersistenceSafeguard(config, (key, text, options) => {
        const sent = h.notifier.notify(key, text, options); pending.push(sent); return sent
      }, { home, readMountinfo: () => `42 23 0:42 / ${home} rw - tmpfs fixture rw\n`,
        configDirFs: { realpath: path => path, lstat: () => ({ isSymbolicLink: () => false }) },
        getRow: async (_key, instance) => ({ instance_id: instance, cwd: '/synthetic/other', agent: 'codex', labels: { tag_prompt: '1' } }) as any,
        recordStartupError: (kind, text) => appendFileSync(join(state, 'startup-errors.log'), `[${new Date().toISOString()}] [${kind}] ${text}\n`),
      })
      await Promise.all(pending)
      for (const persona of config.personas) for (const post of h.posts(persona.key)) {
        const record = { event: 'api', method: 'chat.postMessage', label: persona.key, channel: post.channel,
          text: post.text, thread_ts: null, answer: 'ok', server_post: post.metadata?.event_type === 'cscb_server_post', ts: new Date().toISOString() }
        records.push(record)
        appendFileSync(join(scenarioRoot, 'real-slack-stub/record.jsonl'), JSON.stringify(record) + '\n')
      }
    } finally { h.hold.cancelAll(); h.cleanup(); cleanedNotifiers++ }
  }
  const dispatch = async (argv: string[], leg: string, phase: string, input: string): Promise<string> => {
    cancellation.signal.throwIfAborted()
    const file = basename(argv[0] ?? ''), command = argv[1] ?? '', args = argv.slice(2)
    if (file === 'event') {
      if (command === 'launch-wait') { allowLaunched = true; return '' }
      if (!options.missingStart) {
        if (!started && options.contracts) {
          await callOwner('selector', [], leg)
          // The external native writer may create this permitted config before
          // watch-launch receives the successful spawn/ready observation.
          if (options.contracts === 'scratch') writeFileSync(join(home, '.codex/config.toml'), '[tui]\nscreen_reader_detection_done = true\n', { mode: 0o600 })
        }
        started = true; await boot()
      }
      events.push(command); return ''
    }
    if (file === 'bot-failure-evidence.ts') {
      events.push('retain:' + basename(argv[1]!))
      await callOwner('retain', argv.slice(1), leg); return ''
    }
    if (file === 'codex-bot-file-host.ts') {
      if (mode === 'early-failure' && command === 'seed') throw new Error('injected-setup-failure')
      if (command === 'seed') writeFileSync(join(dir, 'files/manifest.json'), '{"path":"/fixture","byte_count":1}')
      if (command === 'prepare') writeFileSync(join(dir, 'files/ready'), 'http://127.0.0.1:1')
      if (command === 'cleanup') events.push('file-cleanup')
      return ''
    }
    if (file === 'slack-stub-server.ts') {
      // Model a ready-file producer scheduled later than its shell consumer.
      if (options.readyDelayMs) await pause(options.readyDelayMs, undefined, { signal: cancellation.signal })
      writeFileSync(join(scenarioRoot, 'real-slack-stub/record.jsonl'), '')
      writeFileSync(join(scenarioRoot, 'real-slack-stub/ready.json'), JSON.stringify({ api_url: 'http://127.0.0.1:1/api/' })); return ''
    }
    if (file === 'real-case-assertions.ts' && (command === 'socket-tickets' || command === 'socket-reopened')) {
      const label = args[5]
      if (args[1] !== label || (label !== 'codex78' && label !== 'peer78')
          || args[4] !== join(scenarioRoot, 'real-slack-stub/record.jsonl')) throw new Error('unexpected socket query')
      const tickets = JSON.stringify([label + '-' + notifierBoots])
      if (command === 'socket-tickets') return tickets
      if (args[6] !== JSON.stringify([label + '-' + (notifierBoots - 1)])) throw new Error('stale socket baseline')
      return ''
    }
    if (file === 'fmk-texts.ts') return '1'
    if (file === '-e' || file === 'sr8-evidence.ts') return ''
    if (file !== 'codex-bot-assertions.ts') throw new Error('unexpected external command: ' + file)
    if (command === 'serve-login') {
      authority = input.trim()
      owner = create(lifecycle, 'cscb_codex78', authority, (passed: boolean) => { publications.push(passed); if (scratch) authRecords.push(...loginSummary('test-78-fmk-real-codex-bot.sh', 0)) },
        async (_args: string[], stopped: () => void) => { stopped() }, () => {}, (origin: string) => origins.push(origin))
      writeFileSync(join(scenarioRoot, 'login-ready'), ''); return ''
    }
    const bot = { botLoginRequest: (_root: string, op: string, values: string[]) => callOwner(op, values, leg) }
    const check = (op: string) => bot.botLoginRequest(scenarioRoot, op, [phase || op])
    // Execute the source's early CLI boundary, including failed-leg reporting,
    // authority-bearing close calls and the ordinary check before every body.
    const earlyStart = assertions.indexOf("  if (command === 'failure-snapshot') return")
    const earlyEnd = assertions.indexOf('  if (!state ||', earlyStart)
    const early = assertions.slice(earlyStart, earlyEnd)
    const boundaryStart = assertions.indexOf("  if (['finish', 'abort', 'server-stopped'].includes(command!)) return")
    const boundaryEnd = assertions.indexOf('  const proof:', boundaryStart)
    const boundary = assertions.slice(boundaryStart, boundaryEnd)
    let returned = false
    const boundaryRun = new Function('deps', `with(deps) { ${transpile(`async function run() {
      ${early}
      ${boundary}
      returned();
    }`)}; return run() }`)
    await boundaryRun({ command, args, paths: { root: scenarioRoot, home }, state, join, bot, check,
      authority: () => input.trim(), process: { env: { BOT_FAILURE_PHASE: phase } }, returned: () => { returned = true } })
    if (!returned) return ''
    if (command === 'prepare') {
      writeFileSync(join(dir, 'outputs.json'), '[]'); writeFileSync(join(dir, 'inputs.json'), '[]')
      const prepare = ts.createSourceFile('prepare.ts', branch('prepare'), ts.ScriptTarget.Latest, true)
      let initialMark = ''
      const findMark = (node: import('typescript').Node) => {
        if (ts.isExpressionStatement(node) && node.getText(prepare).includes("join(paths.root, 'bot-startup-mark.json')")) initialMark = node.getText(prepare)
        ts.forEachChild(node, findMark)
      }
      findMark(prepare)
      if (initialMark) {
        new Function('deps', `with(deps) { ${transpile(initialMark)} }`)({ proof, writeFileSync, join, paths: { root: scenarioRoot },
          state, Buffer, existsSync, read: (path: string) => readFileSync(path), run: { began: Date.now() } })
        startupCalls.push({ mode: 'mark', leg })
      }
      return '' // other native preparation has its separate connected control.
    }
    if (command === 'startup-warnings') {
      const variable = (name: string) => {
        let found = ''
        const walk = (node: import('typescript').Node) => {
          if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) found = 'const ' + node.getText(tree)
          ts.forEachChild(node, walk)
        }
        walk(tree); if (!found) throw new Error('missing startup declaration: ' + name)
        return found
      }
      const startup = new Function('deps', `with(deps) { ${transpile(`${variable('startupPersona')}; ${variable('warningBody')}; ${variable('privateOutputs')}; async function run() ${branch('startup-warnings')}`)}; return run() }`)
      await startup({ command, args, paths: { root: scenarioRoot, home }, dir, state, key: 'codex78', join, proof,
        runPersonaStorageCheck, formatPersonaNotice, Buffer, Date, existsSync, writeFileSync,
        read: (path: string) => readFileSync(path), json: (path: string) => JSON.parse(readFileSync(path, 'utf8')),
        save: (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value)),
        expectOutput: (output: proof.ExpectedSlackOutput) => {
          const outputs = JSON.parse(readFileSync(join(dir, 'outputs.json'), 'utf8')); outputs.push(output)
          writeFileSync(join(dir, 'outputs.json'), JSON.stringify(outputs))
        }, slack: () => records, rememberPopulation() { throw new Error('unexpected population failure') },
      })
      startupCalls.push({ mode: args[0]!, leg })
      if (args[0] === 'register') startupWindows.splice(0, startupWindows.length,
        ...JSON.parse(readFileSync(join(dir, 'startup-windows.json'), 'utf8')))
      return ''
    }
    const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value))
    if (runBranch.has(command)) {
      await runBranch.get(command)!({ command, args, dir, paths: { root: scenarioRoot }, join, writeFileSync,
        Date: { now: () => Date.now() * (300000 / (options.watchDeadlineMs ?? 300000)) },
        check, instance: 'cscb_codex78', remember() {}, save,
        Bun: { sleep: async () => {
          pendingWaits++
          try { await pause(0, undefined, { signal: cancellation.signal }) } finally { pendingWaits-- }
        } },
        row: async () => {
          cancellation.signal.throwIfAborted()
          return started && allowLaunched ? { agent: 'codex', state: 'waiting', labels: { tag_prompt: '1' }, relay_mode: 'on' } : {}
        },
        proof: { ...proof, recheckBotFirstDeliveries() {}, verifyBotFirstDeliveries() {} },
        read: (path: string) => readFileSync(path), appendFileSync: (_path: string, text: string) => legs.push(text),
        json: () => ({}), lines: (path: string) => path.endsWith('legs.jsonl') ? legs.map(line => JSON.parse(line)) : [{ resume: true }, { resume: false }, { resume: false }],
        observe: async () => ({ result: { duplicates: 0 }, value: { agent: 'codex', state: 'ended' } }),
        checkRouting() {}, verifyNative: () => ({ release: 'synthetic' }), console: { log() {}, error() {} },
      })
    }
    if (command === 'tools' && mode === 'leg-failure' && args[1] === 'exercise') throw new Error('injected-leg-failure')
    if (command === 'row' || command === 'transition-mark') save(args[0]!, { shimLines: 0, state: 'waiting', state_changed_at: '2026-01-01T00:00:00Z' })
    if (command === 'switch-checkpoint') save('queued-' + args[0], { shimLines: 0 })
    if (command === 'tool-open' && ['upload', 'download'].includes(args[1]!)) return 'reply'
    return ''
  }
  let queue = Promise.resolve()
  const server = createServer({ allowHalfOpen: true }, connection => {
    connections.add(connection)
    connection.on('close', () => connections.delete(connection))
    connection.on('error', () => connection.destroy())
    if (stopping) { connection.destroy(); return }
    let text = ''
    connection.on('data', chunk => { text += chunk })
    connection.on('end', () => {
      if (stopping) { connection.destroy(); return }
      // watch-launch waits for a separate start_server event, just as the real CLI.
      const request = JSON.parse(text)
      const watch = request.argv[1] === 'watch-launch'
      const task = async () => {
        let response: object
        try { response = { output: await dispatch(request.argv, request.leg, request.phase, request.input) } }
        catch (error) {
          if (watch && (error as Error).name === 'AbortError') cancelledWatches++
          response = { error: (error as Error).message }
        }
        if (!connection.destroyed && !connection.writableEnded) connection.end(JSON.stringify(response))
      }
      if (watch) watchRequests++
      const tracked = (watch ? task() : queue.then(task)).finally(() => {
        dispatches.delete(tracked)
        if (watch) { watches.delete(tracked); settledWatchRequests++ }
      })
      dispatches.add(tracked)
      if (watch) watches.add(tracked)
      else queue = tracked
    })
  })
  const resources = {
    get pendingWatches() { return watches.size }, get pendingDispatches() { return dispatches.size },
    get connections() { return connections.size }, get pendingWaits() { return pendingWaits },
    get listenerOpen() { return server.listening }, get watchRequests() { return watchRequests },
    get settledWatchRequests() { return settledWatchRequests }, get cancelledWatches() { return cancelledWatches },
  }
  // Closing the listener alone leaves accepted sockets and their async watch
  // bodies alive. Cancel injected waits/reads, drain every dispatch, then close
  // and await each socket before allowing the private tree to be removed.
  const stopReplay = async () => {
    stopping = true
    cancelReplay()
    const listenerClosed = new Promise<void>(resolve => {
      if (server.listening) server.close(() => resolve())
      else resolve()
    })
    await Promise.allSettled([...dispatches])
    await Promise.all([...connections].map(connection => new Promise<void>(resolve => {
      connection.once('close', () => resolve())
      connection.destroy()
    })))
    await listenerClosed
  }
  try {
    for (const path of [home, state, dir, lib, fixture, join(scenarioRoot, 'bin'), join(dir, 'files')]) mkdirSync(path, { recursive: true, mode: 0o700 })
    if (options.contracts) {
      const codexHome = join(home, '.codex'), mount = join(root, 'synthetic-login.json'), instance = 'cscb_codex78'
      mkdirSync(codexHome, { mode: 0o700 })
      writeFileSync(mount, JSON.stringify(syntheticGrants('su-replay')['su-replay']), { mode: 0o600 })
      const scan = createCodexScan(), lease = createLoginControl({ uid: process.getuid!(), initial: readCodexLogin(mount),
        host: () => readCodexLogin(mount), unlock() {} })
      scan.collect(readCodexLogin(mount))
      const bridge = lease.start({ mount, home: dir => ({ dir, close() {} }), _fsType: () => TMPFS_MAGIC })
      scratch = createScratchCodexLifecycle({ root: scenarioRoot, home: codexHome, stateDir: dir, scan, receiptInstance: instance,
        consumer: () => `test-78-fmk-real-codex-bot.sh:0:${instance}`,
        _fsType: () => TMPFS_MAGIC, hostProjection: encodeCodexHostConfigKeys([['model']]), checkConfigKeys: checkCodexScratchConfigKeys,
        observeLogin: async (_base, path) => readObservedLogin(join(path, 'auth.json'), async stamp => bridge.observe(path, stamp)),
        request: async (_base, op, path, stopped) => {
          bridgeOps.push(op)
          if (op === 'finish') bridge.finish(path, stopped!)
          else if (op === 'fail') lease.fail()
          else bridge[op](path)
        }, onCheck: (checkpoint, fields) => authRecords.push('recorded: codex-auth-contract ' + JSON.stringify({ checkpoint, instance, ...fields })) })
    }
    writeFileSync(join(root, 'image'), '')
    writeFileSync(join(root, 'mount.json'), '{}')
    writeFileSync(join(root, 'shell-env.sh'), 'export HOME="$D1_HOME"\nexport TMUX_TMPDIR="$SCENARIO_ROOT/tmux"\nunset TMUX TMUX_PANE\n')
    writeFileSync(join(dir, 'files/manifest.json'), '{"path":"/fixture","byte_count":1}')
    // bot_prepare owns mkdir files; the external owner creates only codex-bot.
    rmSync(join(dir, 'files'), { recursive: true })
    for (const name of ['codex-bot-native.sh', 'stub-claude.sh', 'stub-mcp-session.ts']) writeFileSync(join(fixture, name), '')
    writeFileSync(join(lib, 'real-recovery.sh'), readFileSync(join(sourceRoot, 'lib/real-recovery.sh')))
    writeFileSync(join(root, 'client.js'), `
const { createConnection } = require('node:net');
let input = ''; if (['serve-login','server-stopped','finish','abort'].includes(process.argv[3])) input = require('node:fs').readFileSync(0,'utf8');
const socket = createConnection(process.env.D1_SOCKET); let text = '';
socket.on('connect', () => socket.end(JSON.stringify({argv:process.argv.slice(2),leg:process.env.BOT_DIAGNOSTIC_LEG||'',phase:process.env.BOT_FAILURE_PHASE||'',input})));
socket.on('data', chunk => text += chunk);
socket.on('end', () => { const result=JSON.parse(text); if(result.error) { console.error(result.error); process.exitCode=1 } else process.stdout.write(result.output); });
socket.on('error', () => { process.exitCode=1 });
`)
    // Keep the complete shared shell library and cleanup implementation. Replace
    // its container bootstrap (installer/ports/tmux) with owned fixture setup.
    const setupStart = shell.indexOf('[[ "${TEST_NAME}" =~ ^test-([0-9]+)- ]]')
    const setupEnd = shell.indexOf('# queue_accepted <persona-key>', setupStart)
    if (setupStart < 0 || setupEnd < 0) throw new Error('missing scenario bootstrap')
    const backend = `
bun() { BOT_FAILURE_PHASE="\${BOT_FAILURE_PHASE:-}" BOT_DIAGNOSTIC_LEG="\${BOT_DIAGNOSTIC_LEG:-}" "$D1_BUN" "$D1_CLIENT" "$@"; }
rm() { if [[ -f "$SCENARIO_ROOT/bot-output.log" ]]; then cp "$SCENARIO_ROOT/bot-output.log" "$D1_TRANSCRIPT"; fi; command rm "$@"; }
sleep() { :; }
wait() { if [[ "$#" == 1 && -n "\${D1_CONTRACTS:-}" ]]; then bun event launch-wait; fi; builtin wait "$@"; }
track_pid() { :; }
_scenario_tmux_shim_reset() { :; }
_scenario_cscb_after() { :; }
_scenario_stop_tmux() { :; }
_scenario_stop_recorded_servers() { :; }
assert_no_server_tmux() { _SCENARIO_CLOSED+=(assert_no_server_tmux); }
assert_no_cscb_include_finished() { _SCENARIO_CLOSED+=(assert_no_cscb_include_finished); }
assert_no_cscb_delete() { _SCENARIO_CLOSED+=(assert_no_cscb_delete); }
_scenario_closing_passed() { [[ " \${_SCENARIO_CLOSED[*]} " == *" $1 "* ]]; }
_scenario_closing_recheck() { assert_no_server_tmux; assert_no_cscb_include_finished; assert_no_cscb_delete; }
_scenario_poll_until() { shift; "$@"; }
wait_for_file() {
  if [[ "$1" == */config.json.pending ]]; then cp "$SLACK_STATE_DIR/config.json" "$1"; fi
  # Preserve the caller's seconds bound while yielding to the ready-file child.
  # The replay's sleep() is a no-op, so use the external command explicitly.
  local deadline=$((SECONDS + $2))
  until [[ -e "$1" ]]; do
    ((SECONDS < deadline)) || fail "\${3:-external ready file missing}: $1 (not within \${2}s)"
    command sleep 0.01
  done
}
make_workdir() { mkdir -p "$SCENARIO_ROOT/work/$1"; printf '%s' "$SCENARIO_ROOT/work/$1"; }
shared_stub_notice_setup() { :; }
fake_token() { printf synthetic; }
write_config() { cat > "$SLACK_STATE_DIR/config.json"; cp "$SLACK_STATE_DIR/config.json" "$SLACK_STATE_DIR/config.json.last-applied"; }
configuration_record_matches() { cp "$SLACK_STATE_DIR/config.json" "$SLACK_STATE_DIR/config.json.last-applied"; }
start_server() { bun event server-start; cp "$SLACK_STATE_DIR/config.json" "$SLACK_STATE_DIR/config.json.last-applied"; }
stop_server() { :; }
wait_membership_complete() { :; }
slack_push_message() { printf envelope; }
slack_push_reply() { printf envelope; }
slack_wait_one_ack() { :; }
curl() { printf '{"envelope_id":"synthetic"}'; }
expect_interject() { :; }
cscb_ad_calls_between() { :; }
_scenario_cscb_exec() { :; }
_scenario_harness_tmux() { :; }
_scenario_tmux_check() { :; }
completion_match() { printf complete; }
count_log() { printf 0; }
wait_for_count() { :; }
slack_post_mark() { printf 0; }
slack_wait_messages_waiting() { printf '{}'; }
ad_shim_mark() { printf 0; }
ad_cscb_calls() { :; }
`
    const setup = `SCENARIO_FMK=1\nSCENARIO_TAG=t78\ntrap _scenario_cleanup EXIT\n`
    writeFileSync(join(lib, 'scenario.sh'), (shell.slice(0, setupStart) + setup + shell.slice(setupEnd)).replaceAll('/etc/cscb-ci-image', join(root, 'image')) + backend)
    writeFileSync(join(lib, 'codex-bot-scenario.sh'), scenario.replaceAll('/run/codex-login/auth.json', join(root, 'mount.json'))
      .replaceAll('/test-results/test-78-fmk-real-codex-bot.sh.evidence', join(root, 'retained')))
    writeFileSync(join(integration, 'test-78-fmk-real-codex-bot.sh'), entrypoint)
    const ad = join(home, '.config/agent-director/bin')
    mkdirSync(ad, { recursive: true })
    writeFileSync(join(ad, 'agent-director.real'), `#!/bin/bash\nprintf '%s' '{"instance_id":"cscb_codex78","session_id":"synthetic","state":"ended","last_seen_at":"synthetic","kill_sent":true}'\n`, { mode: 0o700 })
    writeFileSync(join(scenarioRoot, 'harness-tmux'), '1\t1\t/absent\n')
    writeFileSync(join(state, 'server.log'), '')
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const child = Bun.spawn(['/bin/bash', join(integration, 'test-78-fmk-real-codex-bot.sh')], {
      timeout: options.childTimeoutMs ?? REPLAY_CHILD_TIMEOUT_MS,
      env: hostSafeChildEnv(join(root, 'launch-home'), { tools: ['bash', 'bun', 'sed', 'jq', 'cat', 'cp', 'chmod', 'mkdir', 'mv', 'mktemp', 'dirname', 'date', 'realpath', 'wc', 'rm', 'sleep'], extras: {
        SCENARIO_ROOT: scenarioRoot, SLACK_STATE_DIR: state, SCENARIO_BIN: join(scenarioRoot, 'bin'), SCENARIO_PORT: '1',
        SCENARIO_AD_SHIM_LOG: join(root, 'shim.log'), CODEX_TEST_MODEL: 'gpt-6.1-sol',
        D1_SOCKET: socket, D1_CLIENT: join(root, 'client.js'), D1_BUN: process.execPath,
        D1_TRANSCRIPT: join(root, 'transcript.log'), D1_CONTRACTS: options.contracts ?? '',
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', D1_HOME: home,
        BASH_ENV: join(root, 'shell-env.sh'),
      } }), stdout: 'pipe', stderr: 'pipe',
    })
    const status = await child.exited
    cancelReplay()
    const output = await new Response(child.stdout).text() + await new Response(child.stderr).text()
    const log = (() => { try { return readFileSync(join(root, 'transcript.log'), 'utf8') } catch { return '' } })()
    const reader = codexAuthEvidence('test-78-fmk-real-codex-bot.sh', 0)
    const rejected = authRecords.find(line => !reader.accept(line))
    const firstRejectedCheckpoint = rejected ? JSON.parse(rejected.slice('recorded: codex-auth-contract '.length)).checkpoint : null
    return { status, ops, events, origins, publications, root, resources, startupCalls, startupWindows,
      authRecords, bridgeOps, firstRejectedCheckpoint, hostProof: verifyCodexAuth('test-78-fmk-real-codex-bot.sh', 0, authRecords),
      notifierBoots, cleanedNotifiers, notifierRoots,
      declaredLegs: [...entrypoint.matchAll(/^bot_leg ([a-z0-9-]+) /gm)].map(match => match[1]!),
      legs: legs.map(line => JSON.parse(line)), output: output + log }
  } finally { await stopReplay(); rmSync(root, { recursive: true, force: true }) }
}
