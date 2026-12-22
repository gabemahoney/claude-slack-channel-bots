/** Test 78 guarded observation/fixture CLI. All retained native data is private. */
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'

/** Only this owner spans the short-lived selector and assertion CLIs. It
 * serializes checks, never sends credentials and releases no partial output. */
function createBotOwner(lifecycle: ReturnType<typeof import('../../real-agent/codex-guards.ts').createScratchCodexLifecycle>,
    instance: string, authority: string, publish: (passed: boolean) => void, retain: (args: string[], stopped: () => void, probe?: boolean) => Promise<void>,
    reportFailure: (operation: string, boundary?: 'failure', origin?: null, count?: null, failedLeg?: boolean) => void = () => {},
    failureOrigin: ((origin: import('../../real-agent/codex-failure-snapshot.ts').CodexFailureOrigin, operation?: string) => void) & { context?(operation: string | null): void } = () => {}) {
  let prepared = false, active = false, launched = false, stopped = false, terminal = false, closed = false
  let handling: import('../../real-agent/codex-failure-snapshot.ts').CodexFailureOrigin = 'owner-handler-other'
  const refuse = (site: typeof handling = 'owner-handler-other') => { handling = site; throw new Error('private-evidence-required') }
  const lifecycleCall = async (op: string, call: () => unknown) => {
    handling = 'owner-handler-lifecycle'
    failureOrigin.context?.(op)
    try { return await call() } finally { failureOrigin.context?.(null) }
  }
  return async (op: string, args: string[]) => {
    try {
      handling = 'owner-handler-other'
      if (op === 'failure-snapshot') { reportFailure(args[0] ?? 'unknown', 'failure', null, null, args[1] === 'leg'); return }
      if (closed) return refuse('owner-handler-closed')
      if (['server-stopped', 'finish', 'abort'].includes(op) && (args.length !== 1 || args[0] !== authority)) return refuse('owner-handler-authority')
      if (op === 'prepare' && !prepared) {
        await lifecycleCall(op, () => lifecycle.absent())
        prepared = true
      } else if (op === 'watch-launch' && prepared && !active) {
        await lifecycleCall(op, () => lifecycle.activate())
        active = true
        await lifecycleCall(op, () => lifecycle.beforeSpawn())
      } else if (!active) return refuse('owner-handler-inactive')
      else if (op === 'launched' && !launched) {
        await lifecycleCall(op, () => lifecycle.afterSpawn(instance))
        launched = true
      } else if (op === 'finish' || op === 'abort') {
        if (op === 'abort') reportFailure('gate')
        closed = true
        await lifecycleCall(op, () => lifecycle.finish(() => stopped && terminal))
        if (op === 'finish' && !launched) return refuse()
        handling = 'owner-handler-publication'
        publish(op === 'finish')
      } else {
        if (stopped && op === 'selector') return refuse('owner-handler-stopped-selector')
        await lifecycleCall(op, () => lifecycle.observe(op))
        if (op === 'server-stopped') stopped = true
        if (op === 'terminal' && stopped) terminal = true
        if (op === 'retain' || op === 'scan-probe') {
          handling = 'owner-handler-retention'
          await retain(args, () => { if (stopped) terminal = true }, op === 'scan-probe')
        }
      }
    } catch (error) {
      failureOrigin(handling, op)
      reportFailure(['finish', 'abort', 'server-stopped', 'retain'].includes(op) ? op : args[0] ?? op)
      throw error
    }
  }
}

function botFailureMode(operation: string) {
  if (['start', 'prepare', 'watch-launch', 'launched', 'selector'].includes(operation)) return 'start'
  if (['recover', 'recovery-mark', 'recovery-stopped', 'recovery-restarted', 'mcp-recovery'].includes(operation)
    || /^(?:restart-|switch-|instructions-)/.test(operation)) return 'recover'
  if (['gate', 'abort', 'finish', 'final', 'server-stopped', 'usage', 'guard', 'n3'].includes(operation)) return 'gate'
  if (['deliver', 'delivery-strict', 'delivery-open', 'tools', 'files', 'relay-allow', 'relay-deny', 'question',
    'schedule-interject', 'reminder', 'reminder-opt-out', 'reply', 'receipt'].includes(operation)) return 'deliver'
  return 'observe'
}

function serveBotLogin(root: string, handle: (op: string, args: string[]) => Promise<void>, refuse: () => Promise<never>,
    reportFailure: (operation: string) => void = () => {}, failureOrigin: () => void = () => {}) {
  let queue = Promise.resolve(), failed = false
  let failure: Promise<void> | undefined
  const sockets = new Set<import('node:net').Socket>()
  const fail = (operation: string): Promise<void> => {
    if (failed) return failure ?? Promise.resolve()
    failed = true
    reportFailure(operation)
    process.exitCode = 1
    try { server.close() } catch { /* a failed listener may not have started */ }
    failure = (async () => {
      failureOrigin()
      try { await refuse() } catch { /* never acknowledge an uncertain finish */ }
      try { console.log('FAIL: codex-bot login verification failed') }
      finally {
        for (const socket of sockets) socket.destroy()
        sockets.clear()
      }
    })()
    return failure
  }
  const server = createServer({ allowHalfOpen: true }, socket => {
    if (failed) { socket.destroy(); return }
    sockets.add(socket)
    let text = ''
    socket.setTimeout(60000, () => { void fail('observe') })
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => { void fail('observe') })
    socket.on('data', chunk => {
      if (failed) return
      text += chunk
      if (Buffer.byteLength(text) > 4096) void fail('observe')
    })
    socket.on('end', () => {
      queue = queue.then(async () => {
        if (failed) return
        const parts = JSON.parse(text)
        if (!Array.isArray(parts) || !parts.every(x => typeof x === 'string') || !/^[a-z0-9-]{1,64}$/.test(parts[0])) throw new Error()
        const [op, ...args] = parts
        await handle(op, args)
        if (failed) return
        if (op === 'finish' || op === 'abort') server.close()
        socket.end('ok')
      }).catch(() => fail('observe'))
    })
  })
  server.on?.('error', () => { void fail('start') })
  server.listen(join(root, 'login.sock'), () => {
    try { writeFileSync(join(root, 'login-ready'), '', { flag: 'wx', mode: 0o600 }) }
    catch { void fail('start') }
  })
}

async function selectGoalHelper() {
  const proof = await import('./codex-bot-records.ts')
  const guard = await import('../../real-agent/codex-guards.ts')
  let paths: ReturnType<typeof guard.codexContainment>
  const selected = await proof.selectBotGoalHelper(process.argv.slice(3), {
    image: existsSync('/etc/cscb-ci-image'), env: process.env,
    containment() {
      paths = guard.codexContainment(process.env, realpathSync)
      const pkg = realpathSync(process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots')
      proof.requireEvidence(guard.under('/test-repo/node_modules', pkg), 'packed-package-required')
    },
    async verify() {
      const bot = await import('../../real-agent/bot-failure-evidence.ts')
      await bot.botLoginRequest(paths.root, 'selector', [process.env.BOT_FAILURE_PHASE ?? 'selector'])
      const selector = join(paths.root, 'bin/codex-bot-native'), stat = lstatSync(selector)
      proof.requireEvidence(realpathSync(selector) === selector && stat.isFile() && stat.nlink === 1
        && (stat.mode & 0o777) === 0o700 && readFileSync(selector).equals(readFileSync('/tests/integration/fixtures/codex-bot-native.sh')), 'native-version-mismatch')
      proof.verifyCodeModeHost(join(guard.CODEX_NATIVE, '..', 'bin', 'codex-code-mode-host'))
      const install = guard.verifyCodexInstall(argv => Bun.spawnSync(argv, {
        stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env: { PATH: '/usr/bin:/bin' },
      }))
      proof.requireEvidence(install, 'native-version-mismatch')
      return install.selected
    },
    record(outcome) { proof.recordBotGoalHelper(process.env.SCENARIO_ROOT, outcome, Date.now()) },
  })
  // No selector, Bot start or launch record is written for a helper.
  process.stdout.write(selected)
}

async function main() {
  if (!existsSync('/etc/cscb-ci-image')) throw new Error('image-required')
  const guard = await import('../../real-agent/codex-guards.ts')
  const paths = guard.codexContainment(process.env, realpathSync)
  const pkg = realpathSync(process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots')
  if (!guard.under('/test-repo/node_modules', pkg)) throw new Error('packed-package-required')
  const command = process.argv[2], args = process.argv.slice(3)
  const dir = join(paths.root, 'codex-bot'), home = join(paths.home, '.codex'), state = process.env.SLACK_STATE_DIR!
  const key = 'codex78', instance = `cscb_${key}`, work = join(paths.root, 'work', key)
  const bot = await import('../../real-agent/bot-failure-evidence.ts')
  if (command === 'failure-snapshot') return bot.botLoginRequest(paths.root, command, [args[0] ?? 'unknown'])
  if (command === 'leg' && args[1] !== '0') await bot.botLoginRequest(paths.root, 'failure-snapshot', [process.env.BOT_FAILURE_PHASE ?? 'unknown', 'leg'])
  if (!state || !guard.under(paths.root, realpathSync(state))) throw new Error('state-not-private')
  const privateDir = (path: string) => {
    mkdirSync(path, { recursive: true, mode: 0o700 }); chmodSync(path, 0o700)
    if (realpathSync(path) !== path || !guard.under(paths.root, path)) throw new Error('private-directory-required')
  }
  if (command === 'serve-login') { privateDir(dir); privateDir(home); privateDir(work) }
  for (const path of [dir, home]) if (realpathSync(path) !== path || lstatSync(path).isSymbolicLink() || (lstatSync(path).mode & 0o777) !== 0o700) throw new Error('private-directory-required')
  const read = (path: string, limit = 32 * 1024 * 1024) => {
    const stat = lstatSync(path)
    if (!guard.under(paths.root, path) || realpathSync(path) !== path || !stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error('private-evidence-required')
    return readFileSync(path)
  }
  const json = (path: string) => JSON.parse(read(path).toString('utf8'))
  const lines = (path: string) => {
    const bytes = read(path).toString('utf8')
    if (bytes && !bytes.endsWith('\n')) throw new Error('evidence-append-in-progress')
    return bytes.split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value), { mode: 0o600 })
  const snapshot = await import('../../real-agent/codex-failure-snapshot.ts')
  const diagnostics = await import('../../real-agent/ai-failure-diagnostics.ts')
  const factsFile = join(paths.root, 'bot-failure-facts.json')
  const facts = () => {
    try { lstatSync(factsFile) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { row: null, rollout: null }
      throw error
    }
    return json(factsFile)
  }
  const rememberFacts = (patch: object) => {
    try { writeFileSync(factsFile, JSON.stringify({ ...facts(), ...patch }), { mode: 0o600 }) }
    catch { /* diagnostics must never change an assertion's result */ }
  }
  if (command !== 'serve-login') rememberFacts({ phase: process.env.BOT_FAILURE_PHASE ?? 'start', leg: process.env.BOT_DIAGNOSTIC_LEG ?? null })
  const check = (op: string) => bot.botLoginRequest(paths.root, op, [process.env.BOT_FAILURE_PHASE ?? op])
  const authority = () => {
    const value = readFileSync(0, 'utf8').trim()
    if (!/^[a-f0-9-]{36}$/.test(value)) throw new Error('private-evidence-required')
    return value
  }
  if (command === 'server-stopped') {
    // The CLI can return zero after skipping an unreadable configuration
    // or reporting a survivor. Neither is positive teardown evidence.
    const lines = read(join(paths.root, 'stop.out')).toString('utf8').split('\n')
    if (!lines.includes('[slack] stop --stop-bots: gracefully exiting managed bots')
        || lines.some(line => line.includes('Process outlived kill'))) throw new Error('stop-start-bots-not-stopped')
  }
  if (command === 'serve-login') {
    const captureProof = await import('./codex-bot-records.ts')
    const { checkCodexScratchConfigKeys } = await import(join(pkg, 'src/codex-config-keys.ts'))
    const { requestCodexLogin, observeCodexLogin } = await import('../../../ci-live/lib/codex-login-bridge.ts')
    const scan = guard.createCodexScan(), checks: string[] = []
    const reportFailure = (() => {
      let first: ReturnType<typeof snapshot.projectCodexFailureSnapshot> | undefined, attempted = false
      let retentionFailureClass: import('../../real-agent/codex-bot-catalogue.ts').BotRetentionFailureClass | null = null
      let probeReason: 'credential-probe-match' | 'credential-probe-unavailable' | undefined
      const seen = new Set<string>()
      const report = (operation: string, boundary: 'failure' | 'bridge-fail' | 'capture' = 'failure',
          origin: import('../../real-agent/codex-failure-snapshot.ts').CodexFailureOrigin | null = null,
          captureCount: number | null = null, failedLeg = false, ownerOp: import('../../real-agent/codex-failure-snapshot.ts').CodexOwnerOperation | null = null) => {
        if (seen.has(boundary) || boundary === 'failure' && attempted || boundary === 'capture' && !first) return
        seen.add(boundary)
        try {
          if (!attempted) {
            attempted = true
            const known = facts(), hasPopulation = Object.hasOwn(known, 'population')
            const phase = hasPopulation ? known.populationLeg === 'exit' ? 'routing' : known.populationLeg
              : ['finish', 'abort', 'gate', 'server-stopped', 'usage', 'guard', 'retain', 'lifecycle'].includes(operation)
                ? known.phase ?? (operation === 'lifecycle' ? 'start' : operation) : operation
            let leg = null, botReason = null
            const currentLeg = hasPopulation ? known.populationLeg : failedLeg ? operation : known.leg
            if (currentLeg !== undefined && currentLeg !== null && currentLeg !== 'exit') {
              // Return the catalogue entry, never an argument or arbitrary log text.
              leg = captureProof.BOT_LEGS.find(name => name === currentLeg) ?? null
              if (leg === null) throw new Error('unknown-leg')
              let reasons = ''
              try { reasons = read(join(paths.root, `bot-reasons-${leg}.log`)).toString('utf8') }
              catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
              // Validate raw values before the shared resolver can map an
              // unknown value to its fixed fallback, even in a resolved poll.
              for (const line of reasons.split('\n')) {
                if (!line) continue
                const tab = line.indexOf('\t')
                const outcome = tab > 0 && captureProof.BOT_POLL_ID.test(line.slice(0, tab)) ? line.slice(tab + 1) : line
                if (outcome !== 'ok' && captureProof.botReasonLiteral(outcome) !== outcome) throw new Error('private-evidence-required')
              }
              const reason = captureProof.botAssertionState(reasons).selected?.reason
              botReason = hasPopulation ? known.populationReason ?? 'unexpected-output-count' : reason ?? probeReason ?? captureProof.BOT_UNKNOWN_REASON
            }
            const population = hasPopulation ? snapshot.projectBotOutputPopulation(known.population, botReason !== 'unexpected-output-count') : null
            first = snapshot.projectCodexFailureSnapshot({ version: 6, ownerOp: null, mode: botFailureMode(phase),
              failure: { errorClass: 'other', reason: 'unclassified-harness-error', detail: {} }, row: known.row, rollout: known.rollout,
              leg, botReason, boundary: 'failure', origin: null, captureCount: null,
              outputCount: population?.outputCount ?? null, expectedOutputCount: population?.expectedOutputCount ?? null,
              outputBreakdown: population?.outputBreakdown ?? null, retentionFailureClass: null,
              ...(scan.refusal?.() ?? snapshot.emptyBotScanFacts()), ...scan.diagnostics() })
          }
          if (!first) return
          diagnostics.emitCodexFailureSnapshot('test-78-fmk-real-codex-bot', { ...first, boundary, origin, captureCount,
            ownerOp: boundary === 'bridge-fail' && origin?.startsWith('owner-handler-') ? snapshot.codexOwnerOperation(ownerOp) : null,
            ...(scan.refusal?.() ?? snapshot.emptyBotScanFacts()), ...scan.diagnostics(),
            retentionFailureClass: boundary === 'bridge-fail' && origin === 'owner-handler-retention' ? retentionFailureClass ?? 'unknown' : null }, line => console.log(line))
        } catch { /* unsafe or unreadable facts never cross the boundary */ }
      }
      return Object.assign(report, {
        retentionFailure(kind: import('../../real-agent/codex-bot-catalogue.ts').BotRetentionFailureClass) { retentionFailureClass ??= kind },
        probeFailure(reason: typeof probeReason) { probeReason ??= reason; report('delivery-strict', 'failure', null, null, true) },
      })
    })()
    const requestWithFailureSnapshot = (() => {
      let origin: import('../../real-agent/codex-failure-snapshot.ts').CodexFailureOrigin = 'lifecycle-reject'
      let ownerOp: import('../../real-agent/codex-failure-snapshot.ts').CodexOwnerOperation | null = null, context: typeof ownerOp = null
      const request: typeof requestCodexLogin = (...args) => {
        if (args[1] === 'fail') reportFailure('lifecycle', 'bridge-fail',
          origin === 'lifecycle-reject' && context !== null ? 'owner-handler-lifecycle' : origin, null, false,
          origin === 'lifecycle-reject' ? context : ownerOp)
        if (args[1] === 'finish') {
          const stopped = args[3]
          args[3] = () => {
            try { const confirmed = stopped?.() === true; if (!confirmed) origin = 'finish-refused'; return confirmed }
            catch (error) { origin = 'finish-refused'; throw error }
          }
        }
        return requestCodexLogin(...args)
      }
      return Object.assign(request, { origin: Object.assign((value: typeof origin, operation?: string) => {
        if (origin === 'lifecycle-reject') {
          origin = value
          ownerOp = value.startsWith('owner-handler-') ? snapshot.codexOwnerOperation(operation) : null
        }
      }, { context(operation: string | null) { context = operation === null ? null : snapshot.codexOwnerOperation(operation) } }) })
    })()
    const observeWithFailureSnapshot = (root: string, home: string) => observeCodexLogin(root, home, (...args) => {
      if (args[1] === 'fail') requestWithFailureSnapshot.origin('observer')
      return requestWithFailureSnapshot(...args)
    })
    if (paths.model !== 'gpt-6.1-sol') throw new Error('native-version-mismatch')
    try { scan.collect(await observeWithFailureSnapshot('/tmp', guard.CODEX_AUTH_MOUNT)) }
    catch {
      scan.invalidate()
      reportFailure('start')
      console.error(`FAIL: codex-bot ${captureProof.botEvidenceFailureReason(new Error('login-mount-required'))}`)
      process.exitCode = 1
      return
    }
    const lifecycle = guard.createScratchCodexLifecycle({ root: paths.root, home, stateDir: dir, scan,
      consumer: () => `test-78-fmk-real-codex-bot.sh:0:${instance}`,
      request: requestWithFailureSnapshot, receiptInstance: instance, observeLogin: observeWithFailureSnapshot, hostProjection: process.env.CODEX_HOST_CONFIG_KEYS,
      checkConfigKeys: checkCodexScratchConfigKeys, onCheck: (checkpoint, contract) =>
        checks.push(`recorded: codex-auth-contract ${JSON.stringify({ checkpoint, instance, ...contract })}`) })
    const pending = new Map<string, Map<string, string>>()
    const publish = (passed: boolean) => {
      try {
        for (const b of json(join(dir, 'bindings.json'))) scan.check(guard.readCodexCapture(home, b.path, scan.check))
        const raw = read(join(paths.root, 'bot-output.log'))
        scan.check(raw)
        const output = [raw.toString('utf8'), ...checks, ...guard.loginSummary('test-78-fmk-real-codex-bot.sh', 0),
          passed ? 'PASS: test-78-fmk-real-codex-bot' : 'FAIL: codex-bot scenario failed'].join('\n') + '\n'
        scan.check(output)
        // finish() has retired the native writer, removed the regular-file login
        // and certified export. Collect from authoritative AD checkpoints even
        // when the receipt oracle or a later scenario assertion failed.
        const checkpoints = captureProof.botStarts().flatMap(start => {
          try { return [json(join(paths.root, `bot-capture-${start.kind}.json`))] } catch { return [] }
        })
        const capture = captureProof.collectBotReceiptCaptures(checkpoints,
          path => guard.readCodexCapture(home, path, scan.check), scan.check, Date.now())
        reportFailure('finish', 'capture', null, capture.captures.length)
        const captureText = JSON.stringify({ ...capture, nativeVerdict: passed ? 'PASS' : 'FAIL' }) + '\n'
        scan.check(captureText)
        mkdirSync('/test-results/test-78-fmk-real-codex-bot.sh.evidence', { recursive: true, mode: 0o700 })
        pending.set('/test-results/test-78-fmk-real-codex-bot.sh.evidence/receipt-capture',
          new Map([['receipts.json', captureText]]))
        bot.exportBotEvidence(pending, scan.check)
        process.stdout.write(output)
      } catch (error) {
        try { scan.check('') } catch { requestWithFailureSnapshot.origin('publication-scan') }
        throw error
      }
    }
    const owner = createBotOwner(lifecycle, instance, authority(), publish, async (args, stopped, probe) => {
      let staging = false
      try {
        if (probe) {
          staging = true
          await bot.stageBotEvidence(paths, args, scan.check, () => { throw new Error() }, stopped,
            reportFailure.retentionFailure, true)
          diagnostics.emitCodexScanProbe('test-78-fmk-real-codex-bot', { version: 6, leg: 'delivery-strict', scanProbe: 'clean', ...scan.diagnostics() })
          return
        }
        const files = new Map<string, string>()
        staging = true
        const result = await bot.stageBotEvidence(paths, args, scan.check, (name, text) => files.set(name, text), stopped, reportFailure.retentionFailure)
        staging = false
        if (result.incomplete) checks.push('recorded: codex-bot failure evidence incomplete')
        pending.set(args[1]!, files)
      } catch (error) {
        reportFailure.retentionFailure(staging ? 'unknown' : 'owner-bookkeeping')
        if (probe) {
          const reason = scan.refusal() ? 'credential-probe-match' : 'credential-probe-unavailable'
          reportFailure.probeFailure(reason)
          // Closed facts retain the cause class; no private exception escapes.
          throw new Error(reason)
        }
        throw error
      }
    }, reportFailure, requestWithFailureSnapshot.origin)
    serveBotLogin(paths.root, owner, lifecycle.reject, reportFailure, () => requestWithFailureSnapshot.origin('owner-handler-other'))
    return
  }
  if (['finish', 'abort', 'server-stopped'].includes(command!)) return bot.botLoginRequest(paths.root, command!, [authority()])
  if (command === 'scan-probe') return bot.botLoginRequest(paths.root, command, ['', '/test-results/test-78-fmk-real-codex-bot.sh.evidence/delivery-strict',
    state, join(paths.home, '.config/agent-director/bin/agent-director-shim.log'), args[0]!, args[1]!])
  await check(command!)
  const proof: typeof import('./codex-bot-records.ts') = await import('./codex-bot-records.ts')
  let observedJournal: any[] | undefined
  try {
    const receipts = await import('./transcript-receipts.ts')
    const ownJournal = () => {
      observedJournal = undefined
      observedJournal = receipts.receiptJournal(state, key)
      return observedJournal
    }
    const { CODEX_PROFILE, CLAUDE_PROFILE } = await import(join(pkg, 'src/agent-profiles.ts'))
    const parse = CODEX_PROFILE.deliveryTranscript.parseRecord
    const readNative = (binding: import('./codex-bot-records.ts').NativeBinding) => {
      const result = proof.nativeRecords(binding, parse), records = result.rollout.records, last = records.at(-1)
      rememberFacts({ rollout: { size: result.rollout.size, incomplete: result.rollout.incomplete, recordCount: records.length,
        lastRecordKind: last ? snapshot.codexRecordKind(last.kind) : null, lastRecordOffset: last?.offset ?? null } })
      return result
    }
    const { runPersonaStorageCheck } = await import(join(pkg, 'src/jsonl-persistence-check.ts'))
    const { formatPersonaNotice } = await import(join(pkg, 'src/persona-notifier.ts'))
    const startupPersona = (label: string, agent: 'codex' | 'claude' = 'codex') => {
      proof.requireEvidence(label === key || label === 'peer78', 'private-evidence-required')
      return { name: label, key: label, agent: label === key ? agent : 'claude',
        ...(label === key && agent === 'codex' ? { codex_home: join(paths.home, '.codex') } : { claude_config_dir: join(paths.home, '.claude') }) }
    }
    const warningBody = (label: string, agent: 'codex' | 'claude' = 'codex') => {
      let body: string | undefined
      const persona = startupPersona(label, agent)
      runPersonaStorageCheck(persona, (_key: string, text: string) => { body = text }, {
        home: paths.home, readMountinfo: () => `42 23 0:42 / ${paths.home} rw - tmpfs fixture rw\n`, recordStartupError() {},
      })
      proof.requireEvidence(typeof body === 'string', 'private-evidence-required')
      return formatPersonaNotice(persona, body)
    }
    const privateOutputs = () => proof.privateSlackOutputs(json(join(dir, 'outputs.json')), warningBody)
    const permissionActions = () => import(join(pkg, 'src/permission-action-id.ts'))
    // Raw requests and action IDs stay outside the retained codex-bot tree.
    const toolRequests = join(paths.root, 'bot-tool-requests.json')
    const { readAdFixture } = await import('./ad-read-retry.ts')
    // Drain both pipes concurrently, limiting each before buffering. Nothing from
    // stderr enters a thrown diagnostic, the retained files or the login owner.
    const readPipe = async (stream: ReadableStream<Uint8Array>) => {
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of stream) {
        size += chunk.byteLength
        if (size > 1024 * 1024) throw new Error('ad-observation-failed')
        chunks.push(chunk)
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    }
    const observeAd = async (argv: string[], until = Infinity) => {
      const deadline = Math.min(until, Date.now() + 10000)
      const binary = join(paths.home, '.config/agent-director/bin/agent-director.real')
      if (!guard.under(paths.home, realpathSync(binary))) throw new Error('private-ad-required')
      const busy = Symbol()
      const attempt = async () => {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error('ad-observation-failed')
        const child = Bun.spawn([binary, ...argv], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env,
          NODE_EXTRA_CA_CERTS: undefined, HTTPS_PROXY: undefined, NO_PROXY: undefined } })
        const timeout = setTimeout(() => child.kill('SIGKILL'), remaining)
        try {
          const [out, err, code] = await Promise.all([readPipe(child.stdout), readPipe(child.stderr), child.exited])
          if (Date.now() >= deadline || child.signalCode) throw new Error('ad-observation-failed')
          if (code !== 0) {
            // As in ad_capture_retry, only one complete JSON error envelope qualifies.
            if (argv[0] === 'get' && JSON.parse(err)?.err_name === 'ErrStoreBusy') throw busy
            throw new Error('ad-observation-failed')
          }
          return JSON.parse(out)
        } finally {
          clearTimeout(timeout)
          if (child.exitCode === null && !child.signalCode) {
            child.kill('SIGKILL')
            await child.exited
          }
        }
      }
      try {
        return argv[0] === 'get' ? await readAdFixture('get', attempt, deadline, error => error === busy) : await attempt()
      } catch { throw new Error('ad-observation-failed') }
    }
    const ad = (...argv: string[]) => observeAd(argv)
    const row = async (id = instance, until = Infinity) => {
      const value = await observeAd(['get', '--instance-id', id], until)
      if (id === instance) rememberFacts({ row: snapshot.projectCodexRowSummary(value, instance, work),
        ...(value.agent === 'codex' ? {} : { rollout: null }) })
      proof.requireEvidence(value.instance_id === id && (id !== instance || value.cwd === work), 'ad-row-binding-invalid')
      return value
    }
    const remember = (value: any) => {
      if (!value.session_id || !value.jsonl_path || value.agent !== 'codex') return
      if (!guard.under(join(home, 'sessions'), value.jsonl_path)) throw new Error('native-path-escaped')
      const file = join(dir, 'bindings.json'), bindings: any[] = existsSync(file) ? json(file) : []
      const previous = bindings.find(b => b.session === value.session_id)
      if (previous && (previous.path !== value.jsonl_path || previous.instance !== value.instance_id)) throw new Error('native-binding-changed')
      if (!previous) { bindings.push({ instance: value.instance_id, session: value.session_id, path: value.jsonl_path }); rememberFacts({ rollout: null }) }
      save('bindings.json', bindings)
    }
    const switchTakes = (rows: any[]) => {
      const bindings = json(join(dir, 'bindings.json'))
      const takes: import('./codex-bot-records.ts').NativeTake[] = bindings.flatMap((b: any) =>
        readNative({ ...b, bytes: guard.readCodexCapture(home, b.path) }).takes)
      for (const value of rows.filter(r => r.agent === 'claude')) {
        proof.requireEvidence(value.instance_id === instance && value.cwd === work
          && guard.under(join(paths.home, '.claude', 'projects'), value.jsonl_path), 'switch-stub-binding-invalid')
        let offset = 0
        for (const line of read(value.jsonl_path).toString('utf8').split('\n').filter(Boolean)) {
          const record = JSON.parse(line), receipt = CLAUDE_PROFILE.deliveryTranscript.parseRecord(record)
          if (receipt.kind === 'take-in') {
            const at = Date.parse(record.timestamp)
            proof.requireEvidence(record.sessionId === value.session_id && Number.isFinite(at), 'switch-stub-receipt-invalid')
            takes.push({ path: value.jsonl_path, session: value.session_id, text: receipt.text, uuid: receipt.uuid, offset, at })
          }
          offset += Buffer.byteLength(line) + 1
        }
      }
      return takes
    }
    const checkedSwitch = async (snapshot: any, journal: any[], sends: any[]) => proof.verifySwitchDelivery({ ...snapshot,
      journal, sends, takes: switchTakes([snapshot.before, snapshot.after]) }, await receipts.packedQueueRecordValidator(pkg))
    const transitionFiles = {
      selectors: join(dir, 'launches.jsonl'),
      trail: join(paths.home, '.config/agent-director/ad-trail.jsonl'),
      shim: join(paths.home, '.config/agent-director/bin/agent-director-shim.log'),
      server: join(state, 'server.log'),
    }
    const deliveredSends = () => {
      const log = join(paths.home, '.config/agent-director/bin/agent-director-shim.log')
      return receipts.shimSends(read(log).toString('utf8'), read(log + '.send-exits').toString('utf8'), command === 'final')
    }
    const observe = async () => {
      const value = await row(); remember(value)
      const bindings = json(join(dir, 'bindings.json')).map((b: any) => ({ ...b, bytes: guard.readCodexCapture(home, b.path) }))
      const journal = ownJournal()
      const sends = deliveredSends(), stubSeqs = new Set<number>()
      // Recheck every saved switch against the current full history/transcripts.
      // Only a positively proved Claude-stub item leaves the Codex-only oracle.
      for (const agent of ['claude', 'codex']) {
        const file = join(dir, `switch-${agent}-delivery.json`)
        if (existsSync(file)) {
          const seq = await checkedSwitch(json(file), journal, sends)
          if (agent === 'claude') stubSeqs.add(seq)
        }
      }
      const completionSeqs = command === 'final' ? undefined
        : proof.botCompletionSeqs(journal, json(join(dir, 'inputs.json')), process.env.BOT_DIAGNOSTIC_LEG, args[0])
      const result = proof.verifyBotReceipts({ instance, journal: journal.filter(r => !stubSeqs.has(r.seq)), bindings, parse,
        model: paths.model, sends, completionSeqs })
      return { value, journal, bindings, result }
    }
    const slack = () => lines(join(paths.root, 'real-slack-stub/record.jsonl'))
    const expectOutput = (expected: import('./codex-bot-records.ts').ExpectedSlackOutput) => {
      const outputs = json(join(dir, 'outputs.json'))
      if (!outputs.some((r: unknown) => JSON.stringify(r) === JSON.stringify(expected))) {
        outputs.push(expected); save('outputs.json', outputs)
      }
    }
    const expectReply = (item: any, complete: { receiptAt: number; at: number }, text: string, thread: string | null = item.ts) =>
      expectOutput({ method: 'chat.postMessage', label: key, channel: item.channel, thread, text, since: complete.receiptAt, until: complete.at })
    const rememberPopulation = (population: import('../../real-agent/codex-bot-catalogue.ts').BotOutputPopulation, populationReason: string) => {
        // One immutable observation, from the exact failing oracle inputs.
        if (!Object.hasOwn(facts(), 'population')) rememberFacts({ population, populationReason, populationLeg: process.env.BOT_DIAGNOSTIC_LEG })
    }
    const checkRouting = () => proof.verifyRouting(Object.fromEntries(['codex78', 'peer78'].map(k => [k, k === key ? ownJournal() : receipts.receiptJournal(state, k)])),
      slack(), json(join(dir, 'inputs.json')), privateOutputs(), rememberPopulation)
    const target = (journal: any[], ts: string) => {
      const items = journal.filter(r => r.kind === 'accepted' && !r.compact && r.ts === ts)
      proof.requireEvidence(items.length === 1, 'exact-input-missing'); return items[0]
    }
    const ownNative = (bindings: any[], complete: { session: string; startOffset: number; endOffset: number } | undefined) => {
      proof.requireEvidence(complete, 'own-turn-missing')
      const binding = bindings.find(b => b.session === complete.session)
      proof.requireEvidence(binding, 'own-turn-binding-missing')
      return readNative(binding).raw.filter(r => r.offset > complete.startOffset && r.offset < complete.endOffset)
    }
    const serverIdentity = (): import('./codex-bot-records.ts').BotServerIdentity => {
      try {
        const record = json(join(state, 'server.port')), pid = Number(read(join(state, 'server.pid')).toString('utf8').trim())
        proof.requireEvidence(Number.isSafeInteger(pid) && pid > 0 && record.pid === pid, 'mcp-recovery-server-identity-invalid')
        // Process identity of the CSCB server only; agent state still comes from AD.
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)
        proof.requireEvidence(/^[1-9][0-9]*$/.test(fields[19] ?? ''), 'mcp-recovery-server-identity-invalid')
        return { pid, startTicks: fields[19], port: record.port, observedAt: Date.now() }
      } catch { throw new Error('mcp-recovery-server-identity-invalid') }
    }
    const selectorPath = join(paths.root, 'bin/codex-bot-native')
    const verifyNative = () => {
      proof.requireEvidence((lstatSync(selectorPath).mode & 0o777) === 0o700
        && read(selectorPath).equals(readFileSync('/tests/integration/fixtures/codex-bot-native.sh')), 'native-version-mismatch')
      proof.verifyCodeModeHost(join(guard.CODEX_NATIVE, '..', 'bin', 'codex-code-mode-host'))
      const install = guard.verifyCodexInstall(argv => Bun.spawnSync(argv, {
        stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env: { PATH: '/usr/bin:/bin' },
      }))
      proof.requireEvidence(install, 'native-version-mismatch')
      return install
    }
    if (command === 'prepare') {
      const install = verifyNative()
      guard.configureScratchCodex(paths.root, paths.home, selectorPath)
      writeFileSync(join(paths.root, proof.BOT_GOAL_HELPER_FILE), '', { flag: 'wx', mode: 0o600 })
      writeFileSync(join(paths.root, 'bot-helper-mark.json'), JSON.stringify({ at: Date.now(),
        helpers: proof.transitionMark(Buffer.alloc(0)), selectors: proof.transitionMark(Buffer.alloc(0)) }), { flag: 'wx', mode: 0o600 })
      const run = { id: randomBytes(12).toString('hex'), began: Date.now(), install }
      writeFileSync(join(paths.root, 'bot-first-run.json'), JSON.stringify(run), { mode: 0o600, flag: 'wx' })
      writeFileSync(join(paths.root, 'bot-startup-mark.json'), JSON.stringify(proof.initialStartupMark(run.began,
        existsSync(join(state, 'startup-errors.log')) ? read(join(state, 'startup-errors.log')) : Buffer.alloc(0),
        existsSync(join(paths.root, 'real-slack-stub/record.jsonl')) ? read(join(paths.root, 'real-slack-stub/record.jsonl')) : Buffer.alloc(0))),
        { flag: 'wx', mode: 0o600 })
      const nonce = randomBytes(12).toString('hex')
      const shared = `SHARED-${nonce}`, own = `OWN-${nonce}`, agent = `AGENT-${nonce}`
      const common = 'Use the Slack reply tool for every Slack message unless it explicitly asks for silence. Copy chat_id and message_id exactly. Use reply_in="thread" with the incoming message_id as thread_ts. For an explicitly requested top-level post, use reply_in="channel" and omit thread_ts. Never ask a question in the terminal. Do not inspect credentials or settings. Follow safe explicit tool requests. For cron/interject inputs, complete the requested task without a Slack reply unless a destination is given.\n'
      // Required signatures occur only after the tmux boundary, never in workload text.
      const padding = 'Background filler with no additional instructions.\n'.repeat(440)
      writeFileSync(join(dir, 'shared.txt'), common + padding + `When asked for the operator signature, reply with exactly ${shared} and nothing else\n`, { mode: 0o600 })
      writeFileSync(join(dir, 'own.txt'), common + padding + `When asked for the operator signature, reply with exactly ${own} and nothing else\n`, { mode: 0o600 })
      writeFileSync(join(work, 'AGENTS.md'), `When asked for the agent-file signature, reply in Slack with exactly ${agent} and nothing else\n`, { mode: 0o600 })
      save('instructions.json', { shared, own, agent }); save('bindings.json', []); save('inputs.json', []); save('outputs.json', [])
      writeFileSync(join(dir, 'legs.jsonl'), '', { mode: 0o600 })
      console.log(`recorded: codex-bot native=${JSON.stringify(install.release)} model=${paths.model}`)
      console.log(proof.firstRunLine(run))
      const versionRow = await ad('version')
      const packageJson = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
      console.log(`recorded: codex-bot package=${packageJson.version} client=${packageJson.dependencies['agent-director']} runtime=${versionRow.version}`)
    } else if (command === 'helper-mark') {
      writeFileSync(join(paths.root, 'bot-helper-mark.json'), JSON.stringify({ at: Date.now(),
        helpers: proof.transitionMark(read(join(paths.root, proof.BOT_GOAL_HELPER_FILE))),
        selectors: proof.transitionMark(existsSync(transitionFiles.selectors) ? read(transitionFiles.selectors) : Buffer.alloc(0)) }), { mode: 0o600 })
    } else if (command === 'helper-check') {
      const mark = json(join(paths.root, 'bot-helper-mark.json')), value = await row(), now = Date.now()
      proof.requireEvidence(args.length === 1 && (args[0] === 'startup' || proof.BOT_LEGS.some(leg => leg === args[0])), 'private-evidence-required')
      const helpers = proof.botGoalHelperJournal(proof.transitionSuffix(read(join(paths.root, proof.BOT_GOAL_HELPER_FILE)), mark.helpers).join('\n') + '\n')
      const selectors = proof.transitionSuffix(read(transitionFiles.selectors), mark.selectors).map(line => proof.botSelector(JSON.parse(line)))
      proof.verifyBotGoalHelperWindow(helpers, selectors, mark.at, now, value.state)
      const resumes = selectors.filter(launch => launch.resume).length
      proof.requireEvidence(args[0] === 'instructions-agent' ? resumes >= 1 && resumes <= 2
        : ['restart-clean', 'restart-stop-start', 'restart-death'].includes(args[0]!) ? resumes === 1 : resumes === 0, 'transition-resume-missing')
    } else if (command === 'startup-warnings') {
      proof.requireEvidence(args.length === 1 && ['mark', 'register', 'initial'].includes(args[0]!), 'routing-expectations-missing')
      const markFile = join(paths.root, 'bot-startup-mark.json'), windowsFile = join(dir, 'startup-windows.json')
      const previous: import('./codex-bot-records.ts').BotStartupWindow[] = existsSync(windowsFile) ? json(windowsFile) : []
      const startupLog = () => {
        try { return read(join(state, 'startup-errors.log')) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return Buffer.alloc(0) }
      }
      const configuredAgent = () => {
        const config = json(join(state, 'config.json')), agent = config.personas.find((p: any) => p.name === key)?.agent
        proof.requireEvidence(agent === 'codex' || agent === 'claude', 'routing-expectations-missing')
        for (const label of ['codex78', 'peer78']) {
          const actual = config.personas.find((p: any) => p.name === label), selected = startupPersona(label, agent)
          proof.requireEvidence(actual?.agent === selected.agent
            && (selected.agent === 'codex' ? actual.codex_home === selected.codex_home
              : actual.claude_config_dir === selected.claude_config_dir), 'routing-expectations-missing')
        }
        return agent
      }
      if (args[0] === 'mark') {
        // An unfinished mark cannot be replaced by a retry or another start.
        proof.requireEvidence(!existsSync(markFile) || json(markFile).since === previous.at(-1)?.since, 'routing-expectations-missing')
        const agent = configuredAgent()
        const since = Date.now()
        proof.requireEvidence(previous.length === 0 || previous.at(-1)!.until < since, 'routing-expectations-missing')
        writeFileSync(markFile, JSON.stringify({ since, agent, log: proof.transitionMark(startupLog()),
          slack: proof.transitionMark(read(join(paths.root, 'real-slack-stub/record.jsonl'))) }), { mode: 0o600 })
      } else if (args[0] === 'register') {
        const mark = json(markFile)
        proof.requireEvidence(mark.agent === configuredAgent(), 'routing-expectations-missing')
        const expected = ['codex78', 'peer78'].map(label => {
          const persona = startupPersona(label, mark.agent)
          return { label, root: persona.codex_home ?? persona.claude_config_dir!,
            channel: label === key ? 'C0CODEX78' : 'C0PEER78', text: warningBody(label, mark.agent) }
        })
        const registered = proof.registerStartupWarnings(mark, Date.now(), startupLog(),
          read(join(paths.root, 'real-slack-stub/record.jsonl')), previous, expected)
        for (const output of registered.outputs) expectOutput(output)
        save('startup-windows.json', [...previous, registered.window])
      } else {
        // Only the initial, pre-input boundary audits the whole population here.
        // Queued switch replies acquire their expectations after registration.
        proof.requireEvidence(previous.length === 1 && json(join(dir, 'inputs.json')).length === 0, 'routing-expectations-missing')
        proof.verifyOutputPopulation(slack(), privateOutputs(), rememberPopulation)
      }
    } else if (command === 'selector') {
      // AD probes the selected program before launch. Verify it on both
      // calls, but count only the real spawn/resume as a launch.
      const install = verifyNative()
      if (!(args.length === 1 && args[0] === '--version')) {
        const launch = proof.verifyLaunchArguments(args, key)
        const run = json(join(paths.root, 'bot-first-run.json'))
        const selector = proof.botSelector({ at: Date.now(), instance, ...launch, session: launch.resume ? args[1] : null })
        appendFileSync(transitionFiles.selectors, JSON.stringify(proof.verifiedBotSelector(run, install, selector)) + '\n', { mode: 0o600 })
      }
      process.stdout.write(install.selected)
    } else if (command === 'watch-launch') {
      writeFileSync(join(dir, 'launch-armed'), '', { mode: 0o600 })
      const deadline = Date.now() + 300000
      while (Date.now() < deadline) {
        let value: any
        try { value = await row(instance, deadline) } catch { /* bounded initial publication wait, no input */ }
        if (value?.agent === 'codex' && value.state === 'waiting' && value.labels?.tag_prompt === '1' && value.relay_mode === 'on') {
          await check('launched'); remember(value); save('initial-row.json', value); return
        }
        await Bun.sleep(200)
      }
      throw new Error('native-launch-unobserved')
    } else if (command === 'instruction-blocked') {
      throw new Error('instruction-baseline-unverified')
    } else if (command === 'stopped') {
      const own = await row(), peer = await row('cscb_peer78')
      const serverPresent = args[0] === 'true'
      save('stop-start.json', { serverPresent, readiness: proof.botReadinessReason(own.readiness_unavailable) })
      proof.requireEvidence(serverPresent, 'stop-start-server-missing')
      const before = json(join(dir, 'before-stop-start.json'))
      proof.requireEvidence(args[1] === 'true' && own.agent === 'codex' && own.session_id && own.session_id === before.session_id
        && own.started_at === before.started_at && peer.agent === 'claude'
        && [own, peer].every(r => r.state === 'ended' || r.state === 'missing'), 'stop-start-bots-not-stopped')
    } else if (command === 'row') {
      const value = await row(args[1] ?? instance); remember(value); save(args[0], value)
      proof.requireEvidence(value.state === 'waiting', 'ad-not-waiting')
    } else if (command === 'ready' || command === 'drain') {
      const value = await row(args[0] ?? instance); remember(value)
      if (value.state === 'check_permission' && value.instance_id === instance && value.agent === 'codex'
        && proof.BOT_LEGS.some(name => name === process.env.BOT_DIAGNOSTIC_LEG)) {
        // Leave non-router dialogs alone. A lost ACK is never a reason to
        // repeat a click, even from the next leg or after a failed file turn.
        const attempts = join(paths.root, 'bot-stale-attempts.jsonl')
        const seen = new Set(existsSync(attempts) ? lines(attempts) : [])
        if (existsSync(toolRequests)) for (const r of json(toolRequests)) seen.add(r.request_token)
        const open = value.permission_requests.filter((r: any) => r.hook_alive === true && r.decision == null
          && typeof r.request_token === 'string' && !seen.has(r.request_token))
        const router = open.filter(proof.isRouterToolRequest)
        if (router.length) {
          const { parsePermissionActionId } = await permissionActions()
          const records = slack()
          // Slack may publish requests out of order. Pick a verifiable post
          // first, then recheck the full request by token before any denial.
          const next = router.find((r: any) => {
            try { proof.staleToolDenial(value, r, records, parsePermissionActionId); return true }
            catch { return false }
          })
          proof.requireEvidence(next, 'permission-destination-invalid')
          const request = await ad('get-permission', '--request-token', next.request_token)
          proof.requireEvidence(request.request_token === next.request_token, 'tool-permission-invalid')
          const { click, reason } = proof.staleToolDenial(value, request, records, parsePermissionActionId)
          proof.recordBotAssertion(paths.root, process.env.BOT_DIAGNOSTIC_LEG, reason)
          writeFileSync(join(paths.root, 'bot-tool-click.json'), JSON.stringify(click), { mode: 0o600 })
          appendFileSync(attempts, JSON.stringify(request.request_token) + '\n', { mode: 0o600 })
          console.log('click')
        } else if (command === 'ready') throw new Error('ad-not-ready')
      } else if (command === 'ready') {
        if (value.readiness_unavailable !== undefined) {
          const reason = proof.botReadinessReason(value.readiness_unavailable)
          if (reason === 'executable_unavailable') throw new Error('ad-readiness-executable-unavailable')
          if (reason === 'resume_goal') throw new Error('ad-readiness-resume-goal')
          if (reason === 'version_unqualified') throw new Error('ad-readiness-version-unqualified')
          throw new Error('ad-readiness-unknown')
        }
        proof.requireEvidence(value.state === 'waiting' && value.labels?.tag_prompt === '1', 'ad-not-ready')
      }
    } else if (command === 'expect-input') {
      const inputs = json(join(dir, 'inputs.json'))
      inputs.push({ key: args[0], channel: args[1], ts: args[2], accepted: args[3] !== 'no', leg: process.env.BOT_DIAGNOSTIC_LEG })
      save('inputs.json', inputs)
    } else if (command === 'routing') {
      checkRouting()
    } else if (command === 'peer') {
      const journal = receipts.receiptJournal(state, 'peer78'), item = target(journal, args[0])
      const fixed = journal.find(r => r.kind === 'fixed' && r.seq === item.seq)
      const value = await row('cscb_peer78')
      proof.requireEvidence(value.agent === 'claude' && value.state === 'waiting' && value.jsonl_path, 'peer-not-ready')
      const transcript = read(value.jsonl_path).toString('utf8').split('\n').filter(Boolean).map(s => JSON.parse(s))
      for (const [i, text] of (fixed?.parts ?? []).entries()) {
        proof.requireEvidence(transcript.filter(r => { const p = CLAUDE_PROFILE.deliveryTranscript.parseRecord(r); return p.kind === 'take-in' && p.text === text }).length === 1, 'peer-receipt-missing')
        proof.requireEvidence(journal.filter(r => r.kind === 'delivered' && r.seq === item.seq && r.part === i + 1).length === 1, 'peer-durable-receipt-missing')
      }
      proof.requireEvidence(fixed?.parts.length > 0, 'peer-fixed-parts-missing')
    } else if (command === 'capture') {
      const [kind, file] = args
      proof.requireEvidence(args.length === 2 && proof.botStarts().some(s => s.kind === kind && s.leg === process.env.BOT_DIAGNOSTIC_LEG),
        'first-delivery-launch-invalid')
      const before = json(join(dir, kind === 'spawn' ? 'initial-row.json'
        : kind === 'resume' ? 'before-clean.json' : 'queued-before-switch-codex.json'))
      const files = { ...transitionFiles, exits: transitionFiles.shim + '.send-exits' }
      const suffix = (name: keyof typeof files) => proof.transitionSuffix(read(files[name]),
        kind === 'spawn' ? proof.transitionMark(Buffer.alloc(0)) : before.marks[name])
      const after = await row(); remember(after)
      const checkpoint = proof.botCaptureCheckpoint({ kind, before, after,
        prior: kind === 'reuse' ? json(join(dir, 'before-switch-codex.json')) : undefined,
        run: json(join(paths.root, 'bot-first-run.json')), journal: ownJournal(), inputs: json(join(dir, 'inputs.json')),
        calls: proof.markedCalls(suffix('shim'), read(file).toString('utf8'), text => receipts.shimCommand(receipts.shimWords(text))),
        leg: process.env.BOT_DIAGNOSTIC_LEG, serverPid: serverIdentity().pid,
        selectors: suffix('selectors').map(s => JSON.parse(s)), trail: suffix('trail').map(s => JSON.parse(s)),
        server: suffix('server'), exits: receipts.shimSendExits(suffix('exits').join('\n') + '\n'), observedAt: Date.now() })
      // Outside codex-bot/: never copy private session/path/text checkpoints.
      writeFileSync(join(paths.root, `bot-capture-${kind}.json`), JSON.stringify(checkpoint), { flag: 'wx', mode: 0o600 })
    } else if (command === 'check') {
      const observed = await observe()
      proof.requireEvidence(observed.value.state === 'waiting', 'native-not-idle')
      if (args.length) {
        const [kind, ts, file] = args
        proof.requireEvidence(args.length === 3 && proof.botStarts().some(s => s.kind === kind && s.leg === process.env.BOT_DIAGNOSTIC_LEG),
          'first-delivery-launch-invalid')
        const before = json(join(dir, kind === 'spawn' ? 'initial-row.json'
          : kind === 'resume' ? 'before-clean.json' : 'queued-before-switch-codex.json'))
        const files = { ...transitionFiles, exits: transitionFiles.shim + '.send-exits' }
        const suffix = (name: keyof typeof files) => proof.transitionSuffix(read(files[name]),
          kind === 'spawn' ? proof.transitionMark(Buffer.alloc(0)) : before.marks[name])
        const calls = proof.markedCalls(suffix('shim'), read(file).toString('utf8'), text => receipts.shimCommand(receipts.shimWords(text)))
        console.log(proof.botFirstDeliveryLine({ ...observed, after: observed.value, before, kind, ts, calls,
          run: json(join(paths.root, 'bot-first-run.json')), inputs: json(join(dir, 'inputs.json')),
          leg: process.env.BOT_DIAGNOSTIC_LEG, serverPid: serverIdentity().pid,
          switched: kind === 'reuse' ? json(join(dir, 'switch-codex-delivery.json')) : undefined,
          selectors: suffix('selectors').map(s => JSON.parse(s)), trail: suffix('trail').map(s => JSON.parse(s)),
          server: suffix('server'), exits: receipts.shimSendExits(suffix('exits').join('\n') + '\n'), observedAt: Date.now() }))
      }
    } else if (command === 'receipt' || command === 'reply' || command === 'instruction') {
      const { value, journal, result, bindings } = await observe(), item = target(journal, args[0])
      proof.requireEvidence(value.state === 'waiting' && result.completions.some(c => c.seq === item.seq), 'native-completion-missing')
      if (command !== 'receipt') {
        const expected = command === 'instruction' ? json(join(dir, 'instructions.json'))[args[1]] : args[1]
        const complete = result.completions.find(c => c.seq === item.seq)!
        const replies = proof.verifyNativeTools(ownNative(bindings, complete), complete.receiptAt, complete.at, ['reply'], complete)
        proof.verifyReplyEffects(replies, slack(), { label: key, channel: item.channel, thread: item.ts, text: expected, since: item.received_at })
        if (command === 'instruction' && !args[1].startsWith('agent'))
          proof.verifyLongInstruction(read(join(dir, args[1] === 'own-edited' ? 'own.txt' : `${args[1]}.txt`)), expected)
        expectReply(item, complete, expected)
      }
    } else if (command === 'reactions') {
      const { journal } = await observe(), item = target(journal, args[0])
      proof.verifyReactions(slack(), { label: key, channel: item.channel, ts: item.ts, queued: args[1], delivered: args[2] })
    } else if (command === 'delivery-mode') {
      const { journal, result } = await observe()
      const entries = read(join(dir, `${args[0]}.tsv`)).toString('utf8').trim().split('\n').map(line => {
        const [ts, answer] = line.split('\t'); return { ts, answer }
      })
      proof.verifyDeliveryMode(args[0], entries, journal, result.completions)
    } else if (command === 'continuation') {
      const before = json(join(dir, args[0])), { value, journal, result, bindings } = await observe(), item = target(journal, args[1])
      const post = slack().find(r => r.event === 'api' && r.method === 'chat.postMessage' && r.label === key && r.thread_ts === item.ts && r.answer === 'ok')
      proof.requireEvidence(post, 'continuation-reply-missing')
      proof.verifyContinuation(before, value, args[2], post.text, args[3] === 'fresh')
      const complete = result.completions.find(c => c.seq === item.seq)
      proof.requireEvidence(complete, 'continuation-turn-incomplete')
      const replies = proof.verifyNativeTools(ownNative(bindings, complete), complete.receiptAt, complete.at, ['reply'], complete)
      proof.verifyReplyEffects(replies, slack(), { label: key, channel: item.channel, thread: item.ts, text: args[2], since: complete.receiptAt })
      expectReply(item, complete, args[2])
    } else if (command === 'same-row') {
      const before = json(join(dir, args[0])), after = await row(args[1] ?? instance)
      proof.requireEvidence(before.instance_id === after.instance_id && before.session_id && before.session_id === after.session_id
        && before.agent === after.agent && before.started_at === after.started_at && before.jsonl_path === after.jsonl_path
        && after.state === 'waiting', 'running-agent-replaced-before-launch')
    } else if (command === 'fresh-row') {
      const before = json(join(dir, args[0])), { value, journal, result } = await observe(), item = target(journal, args[1])
      proof.verifyFreshConversation(before, value, result.completions.find(c => c.seq === item.seq))
    } else if (command === 'transition-mark') {
      const value = await row(); remember(value)
      proof.requireEvidence(value.state === 'waiting' && value.session_id, 'transition-before-missing')
      const files = { ...transitionFiles, exits: transitionFiles.shim + '.send-exits' }
      save(args[0], { ...value, ...proof.transitionBoundary(files, read),
        inputCount: json(join(dir, 'inputs.json')).length, observedAt: Date.now() })
    } else if (command === 'edit-instructions') {
      const value = await row(), before = json(join(dir, 'before-instruction-edits.json'))
      proof.requireEvidence(value.agent === 'codex' && value.state === 'waiting' && value.session_id
        && value.session_id === before.session_id, 'instruction-edit-conversation-missing')
      const signatures = json(join(dir, 'instructions.json')), operator = read(join(dir, 'own.txt')).toString('utf8')
      const agentText = read(join(work, 'AGENTS.md')).toString('utf8')
      proof.verifyLongInstruction(Buffer.from(operator), signatures.own)
      proof.requireEvidence(agentText.includes(signatures.agent), 'instruction-edit-source-missing')
      const nonce = randomBytes(12).toString('hex')
      signatures['own-resumed'] = signatures.own
      signatures['own-edited'] = `OWN-EDITED-${nonce}`; signatures['agent-edited'] = `AGENT-EDITED-${nonce}`
      writeFileSync(join(dir, 'own-resumed.txt'), operator, { mode: 0o600 })
      writeFileSync(join(dir, 'own.txt'), operator.replace(signatures.own, signatures['own-edited']), { mode: 0o600 })
      writeFileSync(join(work, 'AGENTS.md'), agentText.replace(signatures.agent, signatures['agent-edited']), { mode: 0o600 })
      proof.verifyLongInstruction(read(join(dir, 'own.txt')), signatures['own-edited'])
      save('instructions.json', signatures)
    } else if (command === 'instruction-session') {
      const before = json(join(dir, args[0])), { value, journal, result } = await observe(), item = target(journal, args[1])
      const complete = result.completions.find(c => c.seq === item.seq)
      proof.requireEvidence(value.instance_id === before.instance_id && value.agent === 'codex' && value.state === 'waiting'
        && value.session_id === before.session_id && value.jsonl_path === before.jsonl_path && complete?.session === before.session_id,
        'instruction-resumed-conversation-missing')
    } else if (command === 'adopt-instructions') {
      const signatures = json(join(dir, 'instructions.json'))
      proof.requireEvidence(signatures['own-edited'] && signatures['agent-edited'], 'instruction-edit-source-missing')
      signatures.own = signatures['own-edited']; signatures.agent = signatures['agent-edited']; save('instructions.json', signatures)
    } else if (command === 'transition') {
      const before = json(join(dir, args[0])), { value, journal, result } = await observe(), item = target(journal, args[1])
      const complete = result.completions.find(c => c.seq === item.seq)
      proof.requireEvidence(complete && before.marks, 'transition-boundary-lost')
      const suffix = (name: keyof typeof transitionFiles) => proof.transitionSuffix(read(transitionFiles[name]), before.marks[name])
      const launches = suffix('selectors').map(line => proof.botSelector(JSON.parse(line)))
      const trail = suffix('trail').map(line => JSON.parse(line))
      // cscb_ad_calls_between joins each PPID and timestamp to a CSCB lifetime.
      // Check its output against the marked bytes without collapsing repeated calls.
      const shim = suffix('shim'), calls = read(args[3]).toString('utf8')
      const resumeCalls = proof.markedCalls(shim, calls, text => receipts.shimCommand(receipts.shimWords(text))).flatMap(call => {
        const targetId = call.option('--instance-id')
        proof.requireEvidence(call.verb === 'resume' && targetId, 'transition-boundary-lost')
        return targetId === instance ? [call.at] : []
      })
      const successes = suffix('server').flatMap(line => {
        const match = /^\[([^\]]+)\] \[slack\] spawnForPersona: resumed "codex78" \(key=codex78\)$/.exec(line)
        return match ? [Date.parse(match[1])] : []
      })
      proof.verifyLifecycleTransition({ before, after: value, since: before.observedAt, until: complete.at, takeAt: complete.receiptAt,
        kind: args[2], completedSession: complete.session, launches, trail, resumeCalls, successes })
    } else if (command === 'source-count') {
      const journal = ownJournal()
      proof.requireEvidence(journal.filter(r => r.kind === 'accepted' && !r.compact && r.source === args[0]
        && (args[1] === '*' || r.sender === args[1])).length === Number(args[2]), 'source-count-invalid')
    } else if (command === 'reminders') {
      const { journal, result } = await observe(), item = target(journal, args[0])
      proof.requireEvidence(result.completions.some(c => c.seq === item.seq), 'reminder-input-incomplete')
      proof.requireEvidence(journal.filter(r => r.kind === 'accepted' && r.reminder_for === item.seq).length === Number(args[1]), 'reminder-count-invalid')
      if (Number(args[1]) === 0) {
        // The shell also checks the authoritative applied projection, through
        // configuration_record_matches, before starting the complete due interval.
        const config = json(join(state, 'config.json'))
        const persona = config.personas.filter((p: any) => p.name === key)
        proof.requireEvidence(config.stop_hook_bootstrap === true && persona.length === 1 && persona[0].stop_hook_bootstrap === false,
          'reminder-opt-out-not-applied')
      }
    } else if (command === 'tools') {
      const { journal, bindings, result, value } = await observe(), item = target(journal, args[0])
      const { parsePermissionActionId } = await permissionActions()
      const records = slack(), phase = args[1], complete = result.completions.find(c => c.seq === item.seq)
      proof.requireEvidence(complete && value.state === 'waiting' && !value.permission_requests.length
        && !value.unproven_requests.length, 'unexpected-ad-permission')
      const outputs = proof.verifyNativeTools(ownNative(bindings, complete), complete.receiptAt, complete.at,
        ['reply', ...proof.requestedTools(phase)], complete)
      const before: any[] = json(toolRequests)
      const after = await Promise.all(before.map(r => ad('get-permission', '--request-token', r.request_token)))
      const prompts = proof.verifyToolPermissions({ item, phase, records, parseAction: parsePermissionActionId },
        before, after, outputs, lines(join(paths.home, '.config/agent-director/ad-trail.jsonl')))
      if (phase === 'exercise') {
        const operations = records.filter(r => Date.parse(r.ts) >= item.received_at && r.label === key && r.answer === 'ok')
        for (const method of ['reactions.add', 'chat.update', 'conversations.history'])
          proof.requireEvidence(operations.some(r => r.method === method), 'slack-tool-effect-missing')
        proof.verifyToolEffects(operations, outputs, item.channel, item.ts)
        expectReply(item, complete, 'TOOLS78-FIRST', null)
      }
      for (const prompt of prompts) expectOutput(prompt)
    } else if (command === 'tool-open') {
      const { parsePermissionActionId } = await permissionActions()
      const item = target(ownJournal(), args[0]), phase = args[1], index = Number(args[2])
      const previous: any[] = index === 0 ? [] : json(toolRequests)
      const files = phase === 'upload' || phase === 'download'
      proof.requireEvidence(process.env.BOT_DIAGNOSTIC_LEG === (files ? 'files' : 'tools') && previous.length === index
        && (files || index < proof.requestedTools(phase).length) && item.source === 'slack', 'tool-permission-invalid')
      const value = await row()
      if (files && value.state !== 'check_permission') {
        // A failed upload can produce a follow-up tool instead of a reply.
        // Drain all of its prompts before surfacing the sticky failure.
        console.log(value.state === 'waiting' && proof.unexpectedFilePrompt(phase, previous, args[3]) ? 'unexpected' : 'reply')
      } else {
        const open = value.permission_requests.find((r: any) => !previous.some(p => p.request_token === r.request_token))
        proof.requireEvidence(open && value.state === 'check_permission', 'permission-request-missing')
        const request = await ad('get-permission', '--request-token', open.request_token)
        proof.requireEvidence(request.request_token === open.request_token, 'tool-permission-invalid')
        const click = proof.toolPermissionClick({ item, phase, records: slack(), parseAction: parsePermissionActionId }, value, request, previous)
        const requests = [...previous, request]
        writeFileSync(join(paths.root, 'bot-tool-click.json'), JSON.stringify(click), { mode: 0o600 })
        writeFileSync(toolRequests, JSON.stringify(requests), { mode: 0o600 })
        if (files) {
          const unexpected = proof.unexpectedFilePrompt(phase, requests, args[3])
          if (unexpected && !proof.unexpectedFilePrompt(phase, previous, args[3]))
            proof.recordBotAssertion(paths.root, 'files', unexpected)
          console.log('click')
        }
      }
    } else if (command === 'upload' || command === 'files') {
      const phase = command === 'files' ? 'download' : 'upload'
      const before: any[] = args[1] === '0' ? [] : json(toolRequests)
      proof.requireEvidence(before.length === Number(args[1]), 'tool-permission-count-invalid')
      const unexpected = proof.unexpectedFilePrompt(phase, before, args[2])
      if (unexpected) throw new Error(unexpected)
      const { journal, bindings, result, value } = await observe(), item = target(journal, args[0])
      const { verifyDownload, verifyUpload, digest, FILE_BYTES } = await import('./codex-bot-file-host.ts')
      const fileDir = join(dir, 'files'), records = slack(), sha256 = digest(FILE_BYTES), bytes = Buffer.byteLength(FILE_BYTES)
      const complete = result.completions.find(c => c.seq === item.seq)
      proof.requireEvidence(complete && value.state === 'waiting' && !value.permission_requests.length
        && !value.unproven_requests.length, 'unexpected-ad-permission')
      const native = proof.verifyNativeTools(ownNative(bindings, complete), complete.receiptAt,
        complete.at, [...proof.requestedTools(phase), 'reply'], complete)
      const { parsePermissionActionId } = await permissionActions()
      const after = await Promise.all(before.map(r => ad('get-permission', '--request-token', r.request_token)))
      const prompts = proof.verifyToolPermissions({ item, phase, attachmentTs: args[2], records, parseAction: parsePermissionActionId },
        before, after, native, lines(join(paths.home, '.config/agent-director/ad-trail.jsonl')))
      for (const prompt of prompts) expectOutput(prompt)
      if (command === 'files') {
        const m = json(join(fileDir, 'manifest.json'))
        const requests = join(fileDir, 'requests.jsonl')
        proof.requireEvidence(existsSync(requests), 'download-request-log-missing')
        verifyDownload({ sha256, bytes, path: m.path, downloads: lines(requests) })
        const inbox = join(state, 'inbox')
        const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(d => d.isDirectory() ? walk(join(folder, d.name)) : [join(folder, d.name)])
        proof.requireEvidence(walk(inbox).some(path => digest(read(path)) === sha256), 'downloaded-content-missing')
      } else {
        proof.requireEvidence(native.length === 1, 'upload-native-reply-count-invalid')
        const posted = verifyUpload({ sha256, bytes, uploads: records, completions: records, label: key, channel: item.channel, thread: item.ts,
          filePath: join(fileDir, 'codex-bot-fixture.txt'), since: complete.receiptAt, until: complete.at, reply: native[0] })
        expectOutput({ method: 'files.completeUploadExternal', label: key, channel: item.channel, thread: item.ts,
          fileIds: posted.file_ids, since: complete.receiptAt, until: complete.at })
      }
    } else if (command === 'download-unavailable') {
      throw new Error('contained-transport-unavailable')
    } else if (command === 'permission-open') {
      const value = await row(), requests = value.permission_requests ?? []
      proof.requireEvidence(value.state === 'check_permission' && requests.length === 1, 'permission-request-missing')
      const request = await ad('get-permission', '--request-token', requests[0].request_token)
      save(`permission-${args[0]}.json`, request)
      const prompt = slack().find(r => r.label === key && r.event === 'api' && r.method === 'chat.postMessage'
        && Array.isArray(r.blocks) && r.blocks.some((b: any) => b.elements?.some((e: any) => e.action_id?.includes(request.request_token))))
      proof.requireEvidence(prompt, 'permission-slack-prompt-missing'); save(`prompt-${args[0]}.json`, prompt)
    } else if (command === 'permission-click') {
      const before = json(join(dir, `permission-${args[0]}.json`)), prompt = json(join(dir, `prompt-${args[0]}.json`))
      const { parsePermissionActionId } = await permissionActions()
      const action = prompt.blocks.flatMap((b: any) => b.elements ?? []).find((a: any) => {
        const p = parsePermissionActionId(a.action_id ?? ''); return p !== null && p.decision === args[0] && p.instanceId === instance && p.requestToken === before.request_token
      })
      proof.requireEvidence(action, 'permission-action-missing')
      const body = { label: key, interactive: { type: 'block_actions', user: { id: 'U0HUMAN78' }, channel: { id: prompt.channel },
        message: { ts: prompt.response_ts }, actions: [{ type: 'button', action_id: action.action_id }] } }
      writeFileSync(join(dir, 'click.json'), JSON.stringify(body), { mode: 0o600 })
    } else if (command === 'permission-done') {
      const before = json(join(dir, `permission-${args[0]}.json`)), prompt = json(join(dir, `prompt-${args[0]}.json`))
      const after = await ad('get-permission', '--request-token', before.request_token)
      const click = slack().find(r => r.event === 'push' && r.event_type === 'block_actions' && r.message_ts === prompt.response_ts)
      const { parsePermissionActionId } = await permissionActions()
      proof.verifyPermission({ before, after, prompt, click, instance, command: args[1], decision: args[0] as 'allow' | 'deny',
        effect: existsSync(join(dir, `probe-${args[0]}`)), parseAction: parsePermissionActionId })
      proof.requireEvidence(prompt.label === key && prompt.channel === 'C0CODEX78' && prompt.thread_ts === undefined, 'permission-destination-invalid')
      expectOutput({ method: 'chat.postMessage', label: key, channel: 'C0CODEX78', thread: null, text: prompt.text,
        since: Date.parse(prompt.ts), until: Date.parse(prompt.ts) })
      if (args[0] === 'allow') proof.requireEvidence(read(join(dir, 'probe-allow')).toString('utf8') === 'probe-allow', 'allowed-probe-content-missing')
      await observe()
    } else if (command === 'no-permission') {
      const value = await row(), since = Number(args[0]), records = slack()
      proof.requireEvidence(value.state === 'waiting' && value.permission_requests.length === 0 && value.unproven_requests.length === 0, 'unexpected-ad-permission')
      const trail = lines(join(paths.home, '.config/agent-director/ad-trail.jsonl'))
      // AD emits hook facts on completion; require that this trail is populated.
      proof.requireEvidence(trail.some(r => r.instance_id === instance), 'ad-trail-missing')
      proof.requireEvidence(trail.some(r => r.instance_id === instance && r.event === 'ad.hook.fired' && r.event_name === 'Stop' && Date.parse(r.ts) >= since), 'ad-completion-trail-missing')
      proof.requireEvidence(!trail.some(r => r.instance_id === instance && Date.parse(r.ts) >= since
        && (r.event_name === 'PermissionRequest' || r.hook_event === 'PermissionRequest' || r.event === 'ad.decide.called')), 'unexpected-ad-permission')
      const { parsePermissionActionId } = await permissionActions()
      proof.requireEvidence(!records.some(r => r.label === key && Date.parse(r.ts) >= since && r.blocks?.some((b: any) =>
        b.elements?.some((e: any) => parsePermissionActionId(e.action_id ?? '')))), 'unexpected-slack-permission')
    } else if (command === 'source-order') {
      const { journal, result } = await observe()
      const sources = args.map(source => journal.filter(r => r.kind === 'accepted' && !r.compact && r.source === source && r.reminder_for === undefined))
      proof.requireEvidence(sources.every(rows => rows.length === 1 && result.completions.some(c => c.seq === rows[0].seq))
        && sources[0][0].seq < sources[1][0].seq, 'source-order-invalid')
    } else if (command === 'switch-pause-refused') {
      throw new Error('switch-pause-refused')
    } else if (command === 'switch-stopped' || command === 'switch-queued' || command === 'switch-checkpoint') {
      const before = json(join(dir, args[0])), value = await row()
      proof.requireEvidence(value.instance_id === before.instance_id && value.agent === before.agent && value.state === 'ended'
        && value.session_id === before.session_id && value.started_at === before.started_at, 'switch-old-life-not-ended')
      proof.requireEvidence(json(join(state, 'config.json')).session_restart_delay === 0, 'switch-automatic-restart-enabled')
      if (command !== 'switch-stopped') {
        const queued = proof.verifySwitchQueued(before, value, ownJournal(), args[1], Date.now())
        const file = `queued-${args[0]}`
        if (command === 'switch-queued') save(file, queued)
        else {
          proof.requireEvidence(!existsSync(join(state, 'server.pid')), 'transition-boundary-lost')
          proof.requireEvidence(JSON.stringify(json(join(dir, file)).item) === JSON.stringify(queued.item), 'switch-queued-input-changed')
          expectOutput(proof.switchWaitingOutput(queued, slack(), Number(args[2]), JSON.parse(args[3])))
          const boundary = proof.transitionBoundary({ ...transitionFiles, exits: transitionFiles.shim + '.send-exits' }, read)
          save(file, { ...queued, ...boundary, observedAt: Date.now() })
        }
      }
    } else if (command === 'switch') {
      const before = json(join(dir, args[0])), after = await row(); remember(after)
      const queued = json(join(dir, `queued-${args[0]}`)), journal = ownJournal()
      proof.requireEvidence(queued.item.ts === args[2], 'switch-queued-input-changed')
      const suffix = (name: keyof typeof transitionFiles) => proof.transitionSuffix(read(transitionFiles[name]), queued.marks[name])
      const calls = proof.markedCalls(suffix('shim'), read(args[3]).toString('utf8'), text => receipts.shimCommand(receipts.shimWords(text)))
      const exits = proof.transitionSuffix(read(transitionFiles.shim + '.send-exits'), queued.marks.exits)
      const launch = proof.verifySwitchLaunch({ before, agent: args[1], queued, serverPid: serverIdentity().pid, calls,
        exits: receipts.shimSendExits(exits.join('\n') + '\n'), server: suffix('server'), trail: suffix('trail').map(line => JSON.parse(line)),
        selectors: suffix('selectors').map(line => proof.botSelector(JSON.parse(line))) })
      const snapshot = { before, after, queued, agent: args[1], launch }
      await checkedSwitch(snapshot, journal, deliveredSends())
      if (after.agent === 'codex') proof.requireEvidence(after.session_id !== json(join(dir, 'before-switch-claude.json')).session_id, 'switch-revived-conversation')
      save(`switch-${args[1]}-delivery.json`, snapshot)
    } else if (command === 'recovery-mark') {
      const value = await row(); remember(value)
      const log = read(join(state, 'server.log')).toString('utf8')
      const admission = proof.lastMcpAdmission(log, key)
      writeFileSync(join(dir, 'recovery-before.log'), log, { mode: 0o600 })
      save('recovery.json', { native: value, server: serverIdentity(), session: admission.session })
    } else if (command === 'recovery-stopped') {
      const old = read(join(dir, 'recovery-before.log')), log = read(join(state, 'server.log'))
      proof.requireEvidence(log.subarray(0, old.length).equals(old) && !existsSync(join(state, 'server.pid')), 'mcp-recovery-log-boundary-lost')
      // Cut after confirmed server exit and before start, so shutdown traffic
      // cannot be mistaken for a lost-session request on the new process.
      writeFileSync(join(dir, 'recovery-boundary.log'), log, { mode: 0o600 })
    } else if (command === 'recovery-restarted') {
      save('recovery-after.json', { server: serverIdentity() })
    } else if (command === 'mcp-recovery') {
      proof.requireEvidence(['recovery.json', 'recovery-after.json', 'recovery-before.log', 'recovery-boundary.log']
        .every(name => existsSync(join(dir, name))), 'mcp-recovery-checkpoint-missing')
      const before = json(join(dir, 'recovery.json')), after = json(join(dir, 'recovery-after.json'))
      const current = serverIdentity(), prefix = read(join(dir, 'recovery-boundary.log')), log = read(join(state, 'server.log'))
      proof.requireEvidence(current.pid === after.server.pid && current.startTicks === after.server.startTicks
        && current.port === after.server.port, 'mcp-recovery-server-identity-invalid')
      proof.requireEvidence(log.subarray(0, prefix.length).equals(prefix), 'mcp-recovery-log-boundary-lost')
      const { value, journal, result, bindings } = await observe(), item = target(journal, args[0])
      const complete = result.completions.filter(c => c.seq === item.seq)
      proof.requireEvidence(complete.length === 1, 'mcp-recovery-input-order-invalid')
      // Existing mapping records carry BOTH session and persona key. Header
      // admission: server.ts captureMcpPersonaHeader -> initPendingSession ->
      // handleInitialized -> registry.ts registerMcpSessionId. The new process
      // has no old registry; server-startup-wiring.test.ts pins its exact 404.
      const evidence = proof.verifyMcpRecovery({ key,
        before: { ...before, log: read(join(dir, 'recovery-before.log')).toString('utf8') },
        after: { ...after, native: value, log: log.subarray(prefix.length).toString('utf8') },
        journal, seq: item.seq, turn: complete[0].turn, takeAt: complete[0].receiptAt, completeAt: complete[0].at,
        native: ownNative(bindings, complete[0]), slack: slack(), replyText: 'MEMORY78-COPPER-ORBIT' })
      console.log(`recorded: codex-bot mcp-recovery ${JSON.stringify(evidence)}`)
    } else if (command === 'leg') {
      const result = proof.safeLegResult(args[0], args[1] === '0')
      if (result.verdict === 'FAIL') {
        const start = proof.botStarts().find(s => s.leg === result.leg)
        if (start) {
          let log = ''
          try { log = read(join(paths.root, 'bot-output.log')).toString('utf8') } catch { /* keep original verdict */ }
          const failed = proof.missingFirstFailure(start, log)
          if (failed) console.log(failed)
        }
        let reasons = ''
        try { reasons = read(join(paths.root, `bot-reasons-${result.leg}.log`)).toString('utf8') } catch { /* shell-only failure */ }
        console.error(`FAIL: codex-bot ${result.leg} ${proof.recentReasons(reasons).reason}`)
      }
      appendFileSync(join(dir, 'legs.jsonl'), JSON.stringify(result) + '\n', { mode: 0o600 })
      console.log(`recorded: codex-bot ${result.leg} ${result.verdict}`)
    } else if (command === 'final') {
      proof.verifyLegs(lines(join(dir, 'legs.jsonl')))
      const observed = await observe(), { result, value } = observed
      proof.requireEvidence(value.agent === 'codex' && value.state === 'ended', 'stop-start-bots-not-stopped')
      await check('terminal')
      checkRouting()
      const launches = lines(join(dir, 'launches.jsonl'))
      proof.requireEvidence(launches.some(r => r.resume) && launches.filter(r => !r.resume).length >= 2, 'spawn-and-resume-evidence-missing')
      const run = json(join(paths.root, 'bot-first-run.json'))
      const summary = proof.verifyBotFirstDeliveries(read(join(paths.root, 'bot-output.log')).toString('utf8'),
        verifyNative().release, run.began, Date.now())
      proof.recheckBotFirstDeliveries(summary, run, observed, launches)
      console.log(`duplicates: ${result.duplicates}`)
    } else if (command === 'usage') {
      const totals = { input: 0, output: 0, cache_read: 0, cache_creation: 0 }
      const bindings = json(join(dir, 'bindings.json'))
      proof.requireEvidence(bindings.length > 0, 'usage-bindings-missing')
      for (const b of bindings) {
        const data = readNative({ ...b, bytes: guard.readCodexCapture(home, b.path) }).rollout
        const usage = data.records.filter(r => r.usage).at(-1)?.usage
        proof.requireEvidence(usage && usage.input > 0 && usage.output > 0, 'usage-missing')
        for (const name of ['input', 'output', 'cache_read', 'cache_creation'] as const) totals[name] += usage[name]
      }
      console.log(`tokens: ${JSON.stringify(totals)}`)
    } else if (command === 'guard') {
      // The owner already observed this checkpoint before dispatch.
    } else throw new Error('unknown-bot-assertion')
    proof.recordBotAssertion(paths.root, process.env.BOT_DIAGNOSTIC_LEG, null, process.env.BOT_DIAGNOSTIC_POLL)
  } catch (error) {
    // Only fixed reasons escape; the mapper is loaded after containment.
    const reason = proof.botEvidenceFailureReason(error)
    // Setup also waits on readiness before the first leg begins.
    if (process.env.BOT_DIAGNOSTIC_POLL) console.error(`recorded: codex-bot poll ${reason}`)
    else console.error(`FAIL: codex-bot ${reason}`)
    process.exitCode = 1
    // Speculative failure cleanup must not replace the leg's own diagnosis.
    if (command !== 'drain') proof.recordBotAssertion(paths.root, process.env.BOT_DIAGNOSTIC_LEG, reason, process.env.BOT_DIAGNOSTIC_POLL)
    // Bind the projection after the reason is durable. Success resolves only its
    // own poll in that history; a missing replacement stays explicitly unknown.
    const leg = process.env.BOT_DIAGNOSTIC_LEG
    if (command !== 'drain' && (leg === 'exit' || proof.BOT_LEGS.some(name => name === leg))) {
      try {
        const { botJournalObservations } = await import('../../real-agent/bot-failure-evidence.ts')
        const file = join(dir, `journal-${leg}.json`)
        let present = true
        try { lstatSync(file) }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') present = false; else throw error }
        const previous = present ? json(file) : undefined
        save(`journal-${leg}.json`, botJournalObservations(read(join(paths.root, `bot-reasons-${leg}.log`)).toString('utf8'), previous, observedJournal))
      } catch { /* missing or mismatched evidence fails closed at retention */ }
    }
  }
}
if (import.meta.main) (process.argv[2] === 'selector-helper' ? selectGoalHelper() : main()).catch(async error => {
  // This import is inert: containment failures may expose only reviewed labels.
  const { botEvidenceFailureReason } = await import('./codex-bot-records.ts')
  if (process.argv[2] === 'serve-login' && existsSync('/etc/cscb-ci-image')) {
    try {
      const { emitCodexFailureSnapshot } = await import('../../real-agent/ai-failure-diagnostics.ts')
      emitCodexFailureSnapshot('test-78-fmk-real-codex-bot', { version: 1, mode: 'start',
        failure: { errorClass: 'other', reason: 'unclassified-harness-error', detail: {} }, row: null, rollout: null })
    } catch { /* no unsafe startup diagnostic */ }
  }
  console.error(`FAIL: codex-bot ${botEvidenceFailureReason(error)}`); process.exitCode = 1
})
