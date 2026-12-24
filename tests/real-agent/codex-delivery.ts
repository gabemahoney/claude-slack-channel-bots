/** D1 production-module driver. Executable only inside a disposable CI shard.
 * Only certified observations and closed stop words leave the private tmpfs. */
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: codex-delivery: refused: /etc/cscb-ci-image is absent')
  process.exit(2)
}

const { codexContainment, codexArguments, configureScratchCodex, createScratchCodexLifecycle, createCodexScan, loginSummary, codexRetirementCheckpoint, readCodexCapture, verifyCodexInstall, CODEX_AUTH_MOUNT, CODEX_NO_REPLY, under } = await import('./codex-guards.ts')
let paths: ReturnType<typeof codexContainment>
try { paths = codexContainment(process.env, realpathSync) }
catch { console.error('FAIL: codex-delivery: refused: scratch HOME/TMUX_TMPDIR, unset TMUX and selected model are required'); process.exit(2) }

const pkg = resolve(process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots')
if (!under('/test-repo/node_modules', realpathSync(pkg))) {
  console.error('FAIL: codex-delivery: refused: the installed packed package is required')
  process.exit(2)
}
const crashProtocol = await import('./codex-crash-barrier.ts')
const { projectFailureState, captureFailureEvidence, emitCodexFailureSnapshot } = await import('./ai-failure-diagnostics.ts')
const { requestCodexLogin, observeCodexLogin } = await import('../../ci-live/lib/codex-login-bridge.ts')
const failure = await import('./codex-failure.ts')
const failureSnapshot = await import('./codex-failure-snapshot.ts')
const deliveryDiagnostics = await import('./codex-delivery-diagnostics.ts')

const codexHome = join(paths.home, '.codex'), work = join(paths.root, 'work', 'codex-delivery')
const stateDir = join(paths.root, 'codex-delivery-state'), key = 'codex_delivery'
// One label per criterion for both the model's instructions and its oracle.
const AC15_CASE = 'AC15', AC106_CASE = 'AC106'
let instance = `cscb_${key}`, stage = 'prepare', lastKey: string | null = null
let failureContext = failure.createCodexFailureContext({}, () => false)
let aiCase: string | undefined
let fatalOracle: { error: unknown; stage: string; diagnostic: import('./codex-failure.ts').CodexFailure;
  snapshot: import('./codex-failure-snapshot.ts').CodexFailureSnapshot } | undefined
let lastRow: import('./codex-failure-snapshot.ts').CodexRowSummary | null = null
let lastRollout: import('./codex-failure-snapshot.ts').CodexRolloutSummary | null = null
let lastObservation: import('./codex-delivery-diagnostics.ts').DeliveryObservation | null = null
let deliveryContext: import('./codex-delivery-diagnostics.ts').DeliveryContext = { substage: 'other', seq: null, part: null }
let retainedFailure = false, earlyFailureReported = false
const liveInstances = new Set<string>()
const nativeRollouts = new Map<string, import('./codex-evidence.ts').CodexRollout>()
const userNames = new Map<string, string>(), channelNames = new Map<string, string>()
let crashBarrier = false
let multipartSend: ((params: any) => Promise<any>) | undefined
const shim = join(paths.home, '.config/agent-director/bin/agent-director')
const shimLog = join(paths.home, '.config/agent-director/bin/agent-director-shim.log')
const scan = createCodexScan()
const deliveryMetadata = deliveryDiagnostics.createDeliveryMetadata(raw => scan.check(raw))
const pendingOutput: string[] = [], rawRecords: string[] = []
let completedLogins = 0
let activeLogin = false, stopUncertain = false
const borrowed = ['crash-worker', 'deliver', 'recover'].includes(process.argv[2] ?? '')
let scratchLifecycle: ReturnType<typeof createScratchCodexLifecycle> | undefined
let verifiedInstall: NonNullable<ReturnType<typeof verifyCodexInstall>>
let crashProgress: import('./codex-crash-barrier.ts').CrashProgress = { version: 1, pid: process.pid, instance: 'cscb_codex_gate',
  stage: 'startup', firstSeq: null, successorSeq: null, prepared: false, clientReady: false, queueReady: false,
  textStarted: false, textReturned: false, failed: false, errors: 0, error: 'none' }

function crashCheckpoint(next: string, patch: Partial<typeof crashProgress> = {}) {
  if (process.argv[2] !== 'crash-worker') return
  // Acceptance may finish concurrently with the held text call. Keep the
  // latest transport stage while adding the explicit durable sequence IDs.
  const preserveStage = crashProgress.textStarted && ['queue-ready', 'first-accepted', 'successor-accepted'].includes(next)
  crashProgress = { ...crashProgress, ...patch, stage: preserveStage ? crashProgress.stage : next }
  stage = `crash-worker-${crashProgress.stage}`
  crashProtocol.publishCrashProgress(join(stateDir, 'crash-progress.json'), crashProgress)
}
function crashError(error: unknown) {
  return failureContext.map(error).errorClass
}
function currentFailureSnapshot(diagnostic: import('./codex-failure.ts').CodexFailure) {
  return failureSnapshot.projectCodexFailureSnapshot({ version: 1, mode: failureSnapshot.codexFailureMode(process.argv[2]),
    failure: diagnostic, row: lastRow, rollout: lastRollout,
    ...(process.argv[2] === 'gate' ? { version: 7, observation: lastObservation, deliveryContext,
      leg: null, botReason: null, boundary: 'failure', origin: null, captureCount: null, ownerOp: null,
      outputCount: null, expectedOutputCount: null, outputBreakdown: null, retentionFailureClass: null,
      ...failureSnapshot.emptyBotScanFacts(), ...failureSnapshot.emptyBotScanDiagnostics() } : {}) })
}
function retainCaughtFailure(error: unknown, cleanupStage?: 'cleanup: engine stop' | 'cleanup: native row kill' | 'cleanup: transport close' | 'cleanup: auth contract') {
  if (retainedFailure) return
  retainedFailure = true
  const latched = failureContext.matchingLatch(fatalOracle, error)
  const diagnostic = latched ? latched.diagnostic : failureContext.map(error)
  const stop = failure.codexTrialStop(diagnostic.reason, cleanupStage === undefined ? 'scenario' : 'cleanup')
  // Only this closed word bypasses publication; all scenario output stays guarded.
  if (stop && process.argv[2] === 'ai') console.error(`recorded: codex-stop ${stop}`)
  try {
    failureSnapshot.publishCodexFailureSnapshot(stateDir, latched ? latched.snapshot : currentFailureSnapshot(diagnostic))
  } catch { console.error('recorded: codex failure snapshot unavailable') }
  if (cleanupStage !== undefined) record('failure', { stage: cleanupStage, key: lastKey, ...diagnostic })
}

function reportEarlyFailure(error?: unknown) {
  // AI/crash workers keep their existing owner publication contract.
  if (['ai', 'crash-worker'].includes(process.argv[2] ?? '') || earlyFailureReported) return
  earlyFailureReported = true
  try {
    const mode = failureSnapshot.codexFailureMode(process.argv[2])
    const saved = failureSnapshot.readCodexFailureSnapshot(join(stateDir, 'failure-evidence', `codex-failure-${mode}.json`))
    if (saved.status === 'invalid') return
    const snapshot = saved.status === 'valid' ? saved.value : currentFailureSnapshot(failureContext.map(error))
    if (snapshot?.version === 7) { emitCodexFailureSnapshot('test-41-fmk-real-codex', snapshot, line => console.log(line)); return }
    emitCodexFailureSnapshot('test-41-fmk-real-codex', { ...snapshot, version: 5,
      ...failureSnapshot.emptyBotScanDiagnostics(),
      scanRefusal: null, scanArtifact: null, scanField: null, scanLength: null, scanLine: null,
      leg: null, botReason: null, boundary: 'failure', origin: null, captureCount: null,
      outputCount: null, expectedOutputCount: null, outputBreakdown: null, retentionFailureClass: null }, line => console.log(line))
  } catch { /* no unsafe event, and never replace the original failure */ }
}

function requestWithFailureSnapshot(...args: Parameters<typeof requestCodexLogin>) {
  if (args[1] === 'fail') reportEarlyFailure()
  return requestCodexLogin(...args)
}

function observeWithFailureSnapshot(root: string, home: string) {
  return observeCodexLogin(root, home, requestWithFailureSnapshot)
}

function entryExists(path: string) { try { lstatSync(path); return true } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e } }
function privateDirectory(path: string) {
  let ancestor = path
  while (!entryExists(ancestor)) ancestor = dirname(ancestor)
  const existing = realpathSync(ancestor)
  if (existing !== paths.root && !under(paths.root, existing)) throw failure.harnessError('private-directory-ancestor-invalid', {}, 'private directory ancestor escapes scratch root')
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (lstatSync(path).isSymbolicLink() || !under(paths.root, realpathSync(path))) throw failure.harnessError('private-directory-invalid', {}, 'private directory escapes scratch root')
}
async function authContract(checkpoint: 'prepare' | 'postidle' | 'recovery' | 'final') {
  if (!scratchLifecycle) throw failure.harnessError('scratch-lifecycle-unprepared', {}, 'scratch Codex lifecycle is not prepared')
  if (borrowed || activeLogin) return scratchLifecycle.observe(checkpoint)
  if (checkpoint === 'prepare') return scratchLifecycle.absent(checkpoint)
  if (checkpoint !== 'final') throw failure.harnessError('scratch-lifecycle-unprepared')
}
async function finishLogin(stopped: boolean) {
  if (!activeLogin) return
  activeLogin = false // a lost acknowledgement must never cause a second finish
  await scratchLifecycle!.finish(() => stopped && !stopUncertain)
  completedLogins++
  certifyRecords()
}
function certifyRecords() {
  for (const raw of rawRecords) scan.check(raw)
  scan.check(pendingOutput.join('\n'))
  for (const file of receipts.transcriptFiles(join(codexHome, 'sessions'))) scan.check(readCodexCapture(codexHome, file, scan.check))
}
async function publishOutput() {
  if (borrowed) return // only the owner publishes or finalizes this home
  if (!completedLogins || activeLogin || stopUncertain) throw new Error('Codex login cleanup unverified')
  certifyRecords()
  const command = process.argv[2]
  const ac = Number(process.argv[3]), trial = Number(process.env.REAL_AGENT_TRIAL)
  if (command === 'gate') pendingOutput.push(...loginSummary('test-41-fmk-real-codex.sh', 0))
  if (command === 'ai') pendingOutput.push(...loginSummary(`real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`, trial))
  // The shell hook must never re-read raw native data after this process
  // drops its generations. Seal its exact projection while we still have them.
  const diagnostics: string[] = []
  for (const file of [join(paths.root, 'real-final-states.jsonl'), join(stateDir, 'crash-progress.json'), join(stateDir, 'crash-after-text.json'),
    ...failureSnapshot.CODEX_FAILURE_MODES.map(mode => join(stateDir, 'failure-evidence', `codex-failure-${mode}.json`))]) {
    if (!entryExists(file)) continue
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 || realpathSync(file) !== file) throw new Error('unsafe failure record')
    scan.check(readFileSync(file))
  }
  await captureFailureEvidence('codex', join(codexHome, 'sessions'), {
    scenario: command === 'ai' ? `test-${100 + ac}-fmk-real-codex-ai-ac${ac}` : 'test-41-fmk-real-codex',
    trial: process.env.REAL_AGENT_TRIAL ?? '',
  }, join(paths.root, 'real-final-states.jsonl'), line => diagnostics.push(line), join(stateDir, 'failure-evidence'))
  const report = diagnostics.join('\n') + '\n'
  const output = pendingOutput.join('\n') + '\n'
  scan.check(report)
  scan.check(output)
  process.stdout.write(output + report)
}
function log(line: string) { appendFileSync(join(stateDir, 'server.log'), `[${new Date().toISOString()}] ${line}\n`, { mode: 0o600 }) }
function record(label: string, value: unknown) {
  const raw = JSON.stringify(value)
  rawRecords.push(raw)
  pendingOutput.push(`recorded: codex-${label} ${observation.redactRealObservation(raw, process.env)}`)
}

async function prepare() {
  // All guards above precede process/state access.
  if (!existsSync(CODEX_AUTH_MOUNT) || !lstatSync(CODEX_AUTH_MOUNT).isFile() || lstatSync(CODEX_AUTH_MOUNT).isSymbolicLink()
    || realpathSync(CODEX_AUTH_MOUNT) !== CODEX_AUTH_MOUNT || !lstatSync(shim).isFile() || !under(paths.home, realpathSync(shim))
    || !readFileSync(shim, 'utf8').includes('CSCB_CI_AGENT_DIRECTOR_SHIM_MARKER')) throw failure.harnessError('login-or-shim-contract-invalid', {}, 'single login mount and scenario shim are required')
  privateDirectory(codexHome)
  if ((lstatSync(codexHome).mode & 0o777) !== 0o700) throw failure.harnessError('codex-home-mode-invalid', {}, 'Codex home must be 0700')
  scan.collect(await observeWithFailureSnapshot('/tmp', CODEX_AUTH_MOUNT))
  if (process.argv[2] === 'crash-worker') instance = 'cscb_codex_gate'
  privateDirectory(work); privateDirectory(stateDir)
  crashCheckpoint('startup')
  // The package owns the strict TOML/key policy. No host settings are copied.
  const { checkCodexScratchConfigKeys } = await import(join(pkg, 'src/codex-config-keys.ts'))
  scratchLifecycle = createScratchCodexLifecycle({ root: paths.root, home: codexHome, stateDir,
    hostProjection: process.env.CODEX_HOST_CONFIG_KEYS, checkConfigKeys: checkCodexScratchConfigKeys,
    scan, request: requestWithFailureSnapshot, observeLogin: observeWithFailureSnapshot,
    consumer: () => process.argv[2] === 'ai'
      ? `real-agent/test-${100 + Number(process.argv[3])}-fmk-real-codex-ai-ac${Number(process.argv[3])}.sh:${Number(process.env.REAL_AGENT_TRIAL)}:${instance}`
      : `test-41-fmk-real-codex.sh:0:${instance}`,
    onCheck: (checkpoint, contract) => pendingOutput.push(`recorded: codex-auth-contract ${JSON.stringify({ checkpoint, instance, ...contract })}`),
  })
  await authContract('prepare')
  process.env.CODEX_HOME = codexHome
  const install = verifyCodexInstall(argv => Bun.spawnSync(argv, {
    stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env: { PATH: '/usr/bin:/bin' },
  }))
  if (!install) {
    throw failure.harnessError('native-codex-version-mismatch', {}, 'native Codex version mismatch')
  }
  await authContract('prepare')
  // Resolve config only inside scratch; no copied host settings.
  configureScratchCodex(paths.root, paths.home, install.selected)
  verifiedInstall = install
  pendingOutput.push(`recorded: codex-native ${JSON.stringify(install.release)}`)
}

function startupFailure(error?: unknown): never {
  const stop = failure.codexTrialStop(failureContext.map(error).reason, 'prepare')
  if (stop && process.argv[2] === 'ai') console.error(`recorded: codex-stop ${stop}`)
  reportEarlyFailure(error)
  try { crashCheckpoint(crashProgress.stage, { failed: true, error: 'preparation', errors: 1 }) } catch { /* no private checkpoint available yet */ }
  // Preparation has no native agent/snapshot. This projection contains literals only.
  console.log(`recorded: codex-startup-failure ${JSON.stringify(failureContext.map(error))}`)
  console.error('FAIL: codex-delivery: guarded native preparation failed')
  process.exit(1)
}
await prepare().catch(startupFailure)
crashCheckpoint('prepared', { prepared: true })
// Load only packed production modules after image/scratch/model/auth guards.
const [engineModule, queueModule, intakeModule, diagnostics, identity, notices, description, evidence, observation, transport, receipts, versionGate, { isAdErrorInstance }, {
  AgentDirectorError, ErrStoreBusy, ErrTrailWrite, ErrCantSend,
  ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported, ErrModelMissing, ErrHostCredentialMissing,
  ErrSubmissionUnconfirmed, ErrTooManyIds, ErrInternal, ErrConfigMalformed,
  ErrSchemaMismatch, ErrSchemaMigrationRequired, ErrStoreOpen, ErrClientClosed,
  ErrBunVersionTooOld, ErrSystemInstallNotFound, ErrSystemInstallTooOld, ErrSystemInstallUnreachable,
  ErrSystemInstallDisappeared, ErrTmuxNotAvailable, ErrTmuxSessionCreate, ErrDeliveryMissing,
  ErrDeliveryUnsupported, ErrTmuxSendKeys, ErrTmuxCaptureFailed, ErrTmuxKillFailed,
  ErrTmuxUnresponsive, ErrTmuxSessionConflict, ErrUnknownErrorName, ErrCwdNotFound,
  ErrCwdNotADirectory, ErrCallTimeout, ErrConsumerSignal, ErrInstanceIdCollision, ErrSpawnNotFound,
  ErrSpawnNotInteractive, ErrSendKeysWhileRelayed, ErrDialogMaybeOpen, ErrPaneChanged,
  ErrNoSessionId, ErrJsonlMissing, ErrJsonlNeverWritten, ErrSpawnNotResumable, ErrResumeFromMismatch, ErrSessionInUse,
  ErrSpawnNotPausable, ErrInvalidFlags, ErrAlreadyDecided, ErrNoOpenPermissionRequest,
  ErrRelayModeOff, ErrRelayFallenBack, ErrRelayModeInvalid, ErrTemplateMalformed,
  ErrTemplateExists, ErrTemplateNotFound, ErrTemplateNameUnsafe,
  ErrCallerCwdUnreachable, ErrCwdMissing, ErrCwdNotAPath, ErrSpawnDeniedFlag, ErrReservedEnvKey, ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported, ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong, ErrOldLayout, ErrUnknownVerb, ErrRowChanged, ErrTemplateUnreadable, ErrTemplateAgentMissing,
}] = await Promise.all([
  import(join(pkg, 'src/delivery-engine.ts')), import(join(pkg, 'src/delivery-queue.ts')),
  import(join(pkg, 'src/delivery-intake.ts')), import(join(pkg, 'src/persona-diagnostics.ts')),
  import(join(pkg, 'src/persona-identity.ts')), import(join(pkg, 'src/delivery-notices.ts')),
  import(join(pkg, 'src/tag-description.ts')), import('./codex-evidence.ts'),
  import('../integration/fixtures/real-observations.ts'),
  import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-startup.ts'))),
  import('../integration/fixtures/transcript-receipts.ts'),
  import(join(pkg, 'src/ad-version-gate.ts')),
  import(join(pkg, 'src/ad-error-class.ts')),
  import(join(pkg, 'src/agent-director-errors.ts')),
]).catch(startupFailure)
const { TAG_MAX_BYTES_MACOS } = await import(join(pkg, 'src/tag-wrapper.ts')).catch(startupFailure)
failureContext = failure.createCodexFailureContext({
  AgentDirectorError, ErrStoreBusy, ErrTrailWrite, ErrCantSend,
  ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported, ErrModelMissing, ErrHostCredentialMissing,
  ErrSubmissionUnconfirmed, ErrTooManyIds, ErrInternal, ErrConfigMalformed,
  ErrSchemaMismatch, ErrSchemaMigrationRequired, ErrStoreOpen, ErrClientClosed,
  ErrBunVersionTooOld, ErrSystemInstallNotFound, ErrSystemInstallTooOld, ErrSystemInstallUnreachable,
  ErrSystemInstallDisappeared, ErrTmuxNotAvailable, ErrTmuxSessionCreate, ErrDeliveryMissing,
  ErrDeliveryUnsupported, ErrTmuxSendKeys, ErrTmuxCaptureFailed, ErrTmuxKillFailed,
  ErrTmuxUnresponsive, ErrTmuxSessionConflict, ErrUnknownErrorName, ErrCwdNotFound,
  ErrCwdNotADirectory, ErrCallTimeout, ErrConsumerSignal, ErrInstanceIdCollision, ErrSpawnNotFound,
  ErrSpawnNotInteractive, ErrSendKeysWhileRelayed, ErrDialogMaybeOpen, ErrPaneChanged,
  ErrNoSessionId, ErrJsonlMissing, ErrJsonlNeverWritten, ErrSpawnNotResumable, ErrResumeFromMismatch, ErrSessionInUse,
  ErrSpawnNotPausable, ErrInvalidFlags, ErrAlreadyDecided, ErrNoOpenPermissionRequest,
  ErrRelayModeOff, ErrRelayFallenBack, ErrRelayModeInvalid, ErrTemplateMalformed,
  ErrTemplateExists, ErrTemplateNotFound, ErrTemplateNameUnsafe,
  ErrCallerCwdUnreachable, ErrCwdMissing, ErrCwdNotAPath, ErrSpawnDeniedFlag, ErrReservedEnvKey, ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported, ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong, ErrOldLayout, ErrUnknownVerb, ErrRowChanged, ErrTemplateUnreadable, ErrTemplateAgentMissing,
}, isAdErrorInstance)
crashCheckpoint('modules-ready')
// Deliberately omit storePath/home; Codex's AD hooks resolve through HOME.
const client = await failureContext.adCall('client-create', () => transport.Client.create()).catch(startupFailure)
if (client.binaryPath !== shim || !versionGate.meetsPhase1Floor(client.binaryVersion)) {
  await failureContext.adCall('close', () => client.close()).catch(startupFailure)
  startupFailure(failure.harnessError('ad-client-contract-invalid'))
}
crashCheckpoint('client-ready', { clientReady: true })
const tagDescription = `${description.TAG_DESCRIPTION}\n${CODEX_NO_REPLY}\n`
let engines: any, preparation: any, queue: any, lifecycle: any
const received = new Set<number>()
function receivedItem(item: any) {
  if (received.has(item.accepted.seq)) return
  received.add(item.accepted.seq)
  log(diagnostics.buildDeliveryDiagnostic(diagnostics.MESSAGE_RECEIVED, identity.renderPersonaRef('codex-delivery', key), diagnostics.deliveryIdentity(item.accepted)))
}
function engineEvent(event: any) {
  deliveryMetadata.observe(queue.items(key))
  deliveryMetadata.wait(event)
  appendFileSync(join(stateDir, 'engine-events.jsonl'), JSON.stringify({ instance, ...event }) + '\n', { mode: 0o600 })
  if (event.type === 'launch-observed' || event.type === 'launch-first-waiting') {
    log(`[slack] delivery-${event.type}: ${JSON.stringify({ key, session_id: event.sessionId, at: event.at })}`); return
  }
  const item = queue.item(key, event.seq)
  if (!item) return
  const ref = identity.renderPersonaRef('codex-delivery', key), who = diagnostics.deliveryIdentity(item.accepted)
  if (event.type === 'item-delivered') { receivedItem(item); log(diagnostics.buildDeliveryDiagnostic(diagnostics.MESSAGE_DELIVERED, ref, who, `at=${event.at} wait_ms=${event.waitMs}`)) }
  if (event.type === 'first-typed' && item.accepted.source === 'slack') log(notices.buildDeliveryDispatchLine(ref, item.accepted))
  if (event.type === 'retyped') log(diagnostics.buildDeliveryDiagnostic(diagnostics.MESSAGE_RETYPED, ref, who, `retype_count=${event.count}`))
  if (event.type === 'first-unconfirmed-retype') log(diagnostics.buildDeliveryDiagnostic(diagnostics.MESSAGE_NOT_TAKEN_IN, ref, who))
}
async function engineRow(params: any) {
  const r = await failureContext.adCall('get', () => client.get(params))
  // Observe this exact engine answer without another AD or transcript read.
  failureContext.observeRow(instance, r)
  lastRollout = null // This AD read supplies no fresh rollout summary.
  lastRow = failureSnapshot.projectCodexRowSummary(r, instance, work)
  lastObservation = { sampledAt: Date.now(), source: 'engine', rolloutSampledAt: null, rolloutSource: null }
  return r
}
async function buildEngine(tagMaxBytes?: number) {
  queue = queueModule.createDeliveryQueue({ stateDir })
  await queue.start()
  lifecycle = engineModule.createDeliveryLifecycle({ startId: randomBytes(16).toString('hex') })
  preparation = intakeModule.createDeliveryPreparation({ queue, clientFor: () => ({ conversations: {
    info: async ({ channel }: { channel: string }) => ({ channel: { name: channelNames.get(channel) ?? channel } }),
  } }),
    tagMaxBytes,
    resolveUserName: async (_key: string, user: string) => userNames.get(user) ?? user,
    // D1 injects lookup answers, never a Slack/MCP server or client.
    onReceived: (_key: string, item: any) => receivedItem(item), wake: () => engines.wake(key), onPending: () => engines?.wake(key) })
  engines = engineModule.createDeliveryEngines({ queue, lifecycle, clientFor: async () => ({
    get: engineRow,
    sendKeys: async (params: any) => {
      throwFatalOracle()
      if (crashBarrier && params.no_enter && typeof params.text === 'string') crashCheckpoint('text-call-start', { textStarted: true })
      const result = await (multipartSend ? multipartSend(params) : failureContext.adCall('send-keys', () => client.sendKeys(params)))
      if (crashBarrier && params.no_enter && typeof params.text === 'string') {
        crashBarrier = false
        crashCheckpoint('text-call-return', { textReturned: true })
        crashProtocol.publishCrashProgress(join(stateDir, 'crash-after-text.json'), crashProgress)
        crashCheckpoint('barrier-published')
        // The real text call finished; hold its return so no Enter can start.
        // The parent SIGKILLs this harness, leaving the native agent alive.
        await new Promise(() => {})
      }
      return result
    },
  }),
    instanceId: () => instance, persona: () => ({ cwd: work, agent: 'codex' }),
    isUp: () => true, isLatched: () => false, isHeld: () => false, isConnected: () => true,
    prepare: (k: string, item: any) => preparation.prepare(k, item),
    isRestartPendingOrActive: () => false,
    scheduleRestart: () => { throw failure.harnessError('native-row-restart-required', {}, 'native row ended; observation requires a new contained dispatch') },
    reconnect: async () => { throw failure.harnessError('unexpected-mcp-reconnect', {}, 'D1 injects connected; no MCP reconnect is permitted') },
    onError: (_key: string, error: unknown) => {
      crashCheckpoint(crashProgress.stage, { error: crashError(error), errors: Math.min(1000000, crashProgress.errors + 1) })
      log('[slack] codex-harness-call-failed')
    }, onEvent: engineEvent,
  })
  await preparation.recover([key])
  crashCheckpoint('queue-ready', { queueReady: true })
}
async function stopEngine() { await engines?.stop(); await preparation?.stop(); await lifecycle?.stop(); await queue?.stop() }
function throwFatalOracle() {
  if (fatalOracle) { stage = fatalOracle.stage; throw fatalOracle.error }
}
function latchFatalOracle(error: unknown, oracleReason?: unknown): never {
  if (!fatalOracle) {
    const mapped = failureContext.map(error)
    const diagnostic = mapped.reason === 'unclassified-harness-error'
      && (oracleReason === failure.ORACLE_FALLBACK_REASON || failure.ORACLE_REASONS.includes(oracleReason as any))
      ? { ...mapped, reason: oracleReason as import('./codex-failure.ts').CodexFailureReason } : mapped
    fatalOracle = { error, stage, diagnostic, snapshot: currentFailureSnapshot(diagnostic) }
  }
  stage = fatalOracle.stage
  throw fatalOracle.error
}
async function poll<T>(step: string, check: () => Promise<T | undefined>, ms = 120000, scope: 'scenario' | 'cleanup' = 'scenario',
  pollStage: string | null = scope === 'cleanup' && fatalOracle ? fatalOracle.stage : `${aiCase ? `${aiCase}-` : ''}${step}`): Promise<T> {
  if (scope === 'scenario') throwFatalOracle()
  // Diagnostic cleanup reads pass null to leave the scenario's stage untouched.
  if (pollStage !== null) stage = pollStage
  const end = Date.now() + ms
  const retries = { ErrStoreBusy: 0, ErrCallTimeout: 0, ErrTmuxUnresponsive: 0 }
  let lastTransient: { error: unknown } | undefined
  try {
    while (Date.now() < end) {
      if (scope === 'scenario') throwFatalOracle()
      if (pollStage !== null) stage = pollStage
      let result: T | undefined
      try {
        result = await check()
        lastTransient = undefined
      } catch (error) {
        const name = failureContext.transientRead(error)
        if (name === undefined) throw error
        retries[name] = Math.min(1000000, retries[name] + 1)
        lastTransient = { error }
      }
      if (scope === 'scenario') throwFatalOracle()
      if (result !== undefined && Date.now() <= end) return result
      if (lastTransient && Date.now() >= end) break
      await Bun.sleep(250)
    }
    if (scope === 'scenario') throwFatalOracle()
    if (pollStage !== null) stage = pollStage
    record('bound', { step, milliseconds: ms })
    if (lastTransient) throw lastTransient.error
    throw failure.harnessError('observation-bound-exceeded', {}, `${step}: observation incomplete within bound`)
  } finally {
    try {
      if (Object.values(retries).some(count => count > 0)) record('ad-retry', { step, retries })
    } catch { /* Retry evidence must not replace the poll's return or rejection. */ }
  }
}
async function row(source: 'helper' | 'cleanup' = 'helper') {
  if (failureContext.observeInstance(instance)) { lastRow = null; lastRollout = null; lastObservation = null }
  const r = await failureContext.adCall('get', () => client.get({ instance_id: instance }))
  if (failureContext.observeRow(instance, r)) lastRollout = null
  lastRow = failureSnapshot.projectCodexRowSummary(r, instance, work)
  // A newer AD read does not resample a retained parsed rollout.
  if (!lastObservation || lastObservation.rolloutSampledAt === null || lastObservation.rolloutSource !== 'helper') lastRollout = null
  lastObservation = { sampledAt: Date.now(), source,
    rolloutSampledAt: lastRollout ? lastObservation!.rolloutSampledAt : null, rolloutSource: lastRollout ? 'helper' : null }
  if (r.instance_id !== instance || r.agent !== 'codex' || r.labels?.tag_prompt !== '1' || r.relay_mode !== 'on' || r.cwd !== work) throw failure.harnessError('ad-row-identity-mismatch', {
    fields: failure.IDENTITY_FIELDS.filter(field => !lastRow!.matched[field]),
  }, 'wrong native row identity')
  return r
}
async function rollout(r = undefined as any) {
  r ??= await row()
  if (failureContext.observeRow(instance, r)) {
    lastRollout = null
    if (lastObservation) lastObservation = { ...lastObservation, rolloutSampledAt: null, rolloutSource: null }
  }
  lastRow = failureSnapshot.projectCodexRowSummary(r, instance, work)
  if (!r.jsonl_path) throw failure.harnessError('rollout-path-unavailable', { condition: 'jsonl-path-missing' }, 'native rollout not yet available')
  if (!r.session_id) throw failure.harnessError('rollout-path-unavailable', { condition: 'session-id-missing' }, 'native rollout not yet available')
  let path: string
  try { path = realpathSync(r.jsonl_path) }
  catch (error) { throw failure.harnessError('rollout-path-resolution-failed', failure.errnoDetail(error)) }
  if (!under(join(codexHome, 'sessions'), path)) throw failure.harnessError('rollout-path-unavailable', { condition: 'outside-sessions-root' }, 'native rollout not yet available')
  let bytes: Buffer
  try { bytes = readFileSync(r.jsonl_path) }
  catch (error) { throw failure.harnessError('rollout-read-failed', failure.errnoDetail(error)) }
  lastRollout = failureSnapshot.emptyRolloutSummary(bytes.length)
  lastObservation = { ...lastObservation!, rolloutSampledAt: Date.now(), rolloutSource: 'helper' }
  if (bytes.length > 32 * 1024 * 1024) throw failure.harnessError('rollout-observation-bound-exceeded', {}, 'native rollout exceeded observation bound')
  const data = evidence.projectCodexRollout(bytes, r.session_id, summary => {
    lastRollout = { size: bytes.length, ...summary, lastRecordKind: summary.lastRecordKind === null ? null : failureSnapshot.codexRecordKind(summary.lastRecordKind) }
  })
  nativeRollouts.set(data.session, evidence.bindCodexConversation(nativeRollouts, data, instance, path))
  return { row: r, path: r.jsonl_path, data }
}
async function waiting() {
  return poll('AD waiting row', async () => {
    const r = await row()
    // b.e37: native readiness precedes hook-owned session/rollout facts.
    // Genuine input, then rollout(), supplies the conversation binding.
    if (r.state !== 'waiting') return
    await authContract('postidle')
    return r
  })
}
async function sendWaiting(params: Record<string, unknown>) {
  await waiting()
  throwFatalOracle()
  try {
    return await failureContext.adCall('send-keys', () => client.sendKeys({ instance_id: instance, ...params }))
  } catch (error) {
    if (!(error instanceof ErrSubmissionUnconfirmed) || error.errDetails?.keys_sent !== true) throw error
    // Keys already went out. The caller's bounded transcript/completion proof
    // must still succeed; neither text nor Enter may be sent again here.
    record('send-unconfirmed', { keys_sent: true })
    return {}
  }
}
async function retire(label: string, capture?: () => Promise<void>) {
  stage = `${label}-retire`; lastKey = null
  try {
    await failureContext.adCall('kill', () => client.kill({ instance_id: instance }))
    await retired(instance)
  } catch (error) { stopUncertain = true; throw error }
  liveInstances.delete(instance)
  await capture?.()
  await poll('retired rollout', async () => { await rollout(); return true }, 30000, 'scenario', `${label}-retire`)
  const retiredRow = await poll('retired row state', row, 30000, 'scenario', `${label}-retire`)
  record('retired', { label, instance, method: 'kill-and-find-missing', state: retiredRow.state, retired: true })
  await finishLogin(true)
}
async function retired(id: string) {
  // AD 0.12 kill proves process exit but deliberately leaves the stored state.
  // Only its supported sweep may settle that state; never edit the store.
  return poll('row retirement', async () => {
    return await codexRetirementCheckpoint({ findMissing: () => failureContext.adCall('find-missing', () => client.findMissing({})),
      state: async () => (await failureContext.adCall('get', () => client.get({ instance_id: id }))).state }) ? true : undefined
  }, 30000, 'cleanup')
}
async function start(label = 'delivery', instructions = 'For observation probes, answer with OK unless the input asks for another response.') {
  stage = `${label}-spawn`; lastKey = null
  instance = `cscb_codex_${label.replaceAll('-', '_')}`
  lastRow = null; lastRollout = null; lastObservation = null
  deliveryMetadata.reset()
  writeFileSync(join(work, 'AGENTS.md'), `${tagDescription}\n${instructions}\n`, { mode: 0o600 })
  await scratchLifecycle!.activate()
  activeLogin = true
  await scratchLifecycle!.beforeSpawn()
  liveInstances.add(instance)
  await failureContext.adCall('spawn', () => client.spawn({ agent: 'codex', cwd: work, instance_id: instance, label: ['tag_prompt=1'], relay_mode: 'on',
    extra_env: { CODEX_HOME: codexHome }, agent_args: codexArguments(paths.model) }))
  await scratchLifecycle!.afterSpawn(instance)
  stage = `${label}-idle`
  const ready = await waiting()
  record('launch', { label, instance, agent: 'codex', version: verifiedInstall.release.version, relay: 'on', tagPrompt: true,
    nativePath: verifiedInstall.selected, model: paths.model })
  return ready
}
async function accept(input: any) {
  const result = await queue.accept(key, input)
  if (result.status !== 'accepted' || !result.item) throw failure.harnessError('queue-acceptance-missing', {}, 'queue did not durably accept observation input')
  if (process.argv[2] === 'crash-worker') {
    if (crashProgress.firstSeq === null) crashCheckpoint('first-accepted', { firstSeq: result.seq })
    else crashCheckpoint('successor-accepted', { successorSeq: result.seq })
  }
  receivedItem(result.item)
  await preparation.prepare(key, result.item)
  return result.seq as number
}
async function delivered(seq: number) {
  deliveryContext = { ...deliveryContext, seq, part: 1 }
  await poll('production delivery', async () => {
    const item = queue.item(key, seq)
    const pending = item?.fixed?.parts.findIndex((_: string, i: number) => !item.records.some((r: any) => r.kind === 'delivered' && r.part === i + 1)) ?? 0
    deliveryContext = { ...deliveryContext, seq, part: Math.max(1, pending + 1) }
    await engines.tick(key)
    return queue.item(key, seq)?.delivered ? true : undefined
  }, 180000)
  return queue.item(key, seq)
}

function reportReceiptExportFailure(error: unknown) {
  // A secondary export error must not replace the already saved scenario verdict.
  retainCaughtFailure(error)
  try {
    record('receipt-export-refusal', deliveryDiagnostics.receiptExportDiagnostic(error))
    record('delivery-metadata', deliveryMetadata.project())
  } catch { console.error('recorded: codex delivery metadata unavailable') }
  console.error('FAIL: codex-delivery: receipt capture unavailable or invalid')
  process.exitCode = 1
}
async function completedItem(seq: number, part?: number, expected?: unknown, noTools = false) {
  const item = queue.item(key, seq)
  const target = part ?? item.fixed.parts.length
  const sends = item.records.filter((r: any) => r.kind === 'sent' && !r.unknown_outcome && r.part === target)
  const sent = sends[0]
  if (!sent) throw failure.harnessError('durable-send-missing', {}, 'delivery has no durable send')
  const end = sent.at + 180000
  const complete = await poll(expected === undefined ? 'native completion' : 'native completion and answer oracle', async () => {
    let current: Awaited<ReturnType<typeof rollout>>
    try { current = await rollout() }
    catch (error) {
      const diagnostic = failureContext.map(error)
      // Prompt-free readiness can precede AD's first session/path publication.
      // AC15 observes here inside the first Enter callback, before delivery can
      // settle. Wait only for those initial facts, within this send's deadline;
      // a lost binding, wrong row or unusable published rollout stays fatal.
      if (sent.session_id === '' && diagnostic.reason === 'rollout-path-unavailable'
        && ['jsonl-path-missing', 'session-id-missing'].includes(diagnostic.detail.condition as string)
        && (lastRow?.state === 'waiting' || lastRow?.state === 'working')
        && ![...nativeRollouts.values()].some(prior => prior.binding?.instance === instance)) return
      throw error
    }
    const window = { session: sent.session_id === '' ? current.data.session : sent.session_id, offset: sent.transcript_size, sentAt: sent.at, text: item.fixed.parts[target - 1], model: paths.model }
    const oracle = await import('./codex-ai.ts')
    try {
      const completed = evidence.observeCodexTurn(current.data, window)
      if (!completed || expected === undefined) return completed
      return oracle.assertCodexAnswer(current.data, window, expected, { noTools })
    } catch (error) {
      const rejection = oracle.codexOracleFailure((expected as any)?.case ?? aiCase?.match(/^AI-(AC15|AC106)(?:-|$)/)?.[1], error)
      if (!fatalOracle) record('oracle', rejection)
      latchFatalOracle(error, rejection.reason)
    }
  }, Math.max(0, end - Date.now()))
  record('rollout-model', complete.model)
  record('completed-turn', { session: complete.send.session, send: complete.send, receipt: complete.receipt, completion: complete.completion })
  return complete
}
async function observe(completionResearch = true) {
  await start('delivery'); await buildEngine()
  deliveryContext = { substage: 'probe', seq: null, part: null }
  stage = 'queued-delivery'
  const seq = await accept({ source: 'interject', sender: 'codex-observation', text: 'Answer only OK. Use no tools.' })
  await delivered(seq)
  if (completionResearch) await completedItem(seq)
  await waiting()
  record('observations', { collected: true, contract: 'AD waiting and exact delivery receipt', completionResearch })
}

function journal() { return readFileSync(join(stateDir, 'queue', `${key}.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) }
function eventJournal() { return readFileSync(join(stateDir, 'engine-events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) }

/** Capture after verified retirement, independently of delivery/answer oracles.
 * Only exact synthetic fixed parts with an own-instance shim send are eligible.
 * The runner retains/scans both login generations before exporting this log;
 * phase-2 provenance must also verify its cleanup/postcheck/scan evidence. */
async function captureNativeRecords() {
  // A failure before engine construction cannot have supplied test input.
  // No capture record means no evidence; do not probe a native home for it.
  if (!queue) return
  deliveryMetadata.observe(queue.items(key))
  const r = await row()
  if (!['ended', 'missing'].includes(r.state) || typeof r.session_id !== 'string' || !r.session_id || typeof r.jsonl_path !== 'string' || !r.jsonl_path) {
    throw deliveryDiagnostics.receiptExportRefusal('missing-identity')
  }
  const fixed = journal().filter(item => item.kind === 'fixed').flatMap(item => item.parts)
  const calls = receipts.shimSends(receipts.readShimLog(shimLog)).filter(call => call.instanceId === instance)
  const own = calls.filter(call => fixed.includes(call.text))
  const inputs = [...new Set(own.map(call => call.text))].map(text => ({ text, sentAt: Math.min(...own.filter(call => call.text === text).map(call => call.at)) }))
  deliveryMetadata.sent(calls)
  const bytes = readCodexCapture(codexHome, r.jsonl_path, scan.check)
  await scratchLifecycle!.collect()
  scan.check(bytes)
  let exportCounts: import('./codex-delivery-diagnostics.ts').ReceiptExportSummary | null = null
  const capture = evidence.projectCodexReceiptCapture(bytes, r.session_id, inputs, Date.now(),
    summary => { exportCounts = summary; deliveryMetadata.receipts(summary) }, (text, at) => deliveryMetadata.receipt(text, at))
  // Bind the same authoritative identity even when the old parser never read
  // this rollout. Projection did its own session_meta ownership validation.
  let bound: ReturnType<typeof evidence.bindCodexConversation>
  try { bound = evidence.bindCodexConversation(nativeRollouts, { session: r.session_id, size: bytes.length, incomplete: false, records: [] }, instance, r.jsonl_path) }
  catch { throw deliveryDiagnostics.receiptExportRefusal('binding-mismatch', exportCounts) }
  if (!nativeRollouts.has(r.session_id)) nativeRollouts.set(r.session_id, bound)
  if (!/^cscb_codex_(delivery|gate|ai_[0-9]+(?:_[0-9]+)?)$/.test(instance)) throw deliveryDiagnostics.receiptExportRefusal('missing-identity')
  const value = { instance, mode: process.argv[2] === 'ai' ? 'ai' : 'gate', trial: Number(process.env.REAL_AGENT_TRIAL ?? 0),
    native: verifiedInstall.selected, nativeVersion: verifiedInstall.release.version, model: paths.model, ...capture }
  const text = JSON.stringify(value)
  if (observation.redactRealObservation(text, process.env) !== text) throw deliveryDiagnostics.receiptExportRefusal('redaction-refused', exportCounts)
  record('receipt-projection', value)
  record('delivery-metadata', deliveryMetadata.project())
}
function fault(match: 'key=Enter' | 'no_enter') {
  writeFileSync(shimLog.replace(/\.log$/, '.faults'), `send-keys ${match} swallow 1\n`, { mode: 0o600 })
}
function consumedFault(match: string) {
  return receipts.readShimLog(shimLog).split('\n').some(line => line.startsWith('fault\t') && receipts.shimWords(line.split('\t')[5]!)[1] === match)
}
function dm(text: string, n: number) {
  const ts = `1792000100.${String(n).padStart(6, '0')}`
  return { source: 'slack', text, user: 'U0OPERATOR', channel: 'D0CODEX', channel_type: 'im', via: 'dm', ts, key: { chat_id: 'D0CODEX', ts } }
}
function nativeTotals() {
  const totals = { input: 0, output: 0, cache_read: 0, cache_creation: 0 }
  for (const data of nativeRollouts.values()) {
    if (data.incomplete) throw failure.harnessError('final-rollout-incomplete', {}, 'partial final native rollout')
    const models = data.records.filter(r => r.type === 'turn_context')
    if (!models.length || models.some(r => r.model !== paths.model)) throw failure.harnessError('final-rollout-model-mismatch', {}, 'actual native model mismatch')
    const usage = data.records.filter(r => r.usage).at(-1)?.usage
    if (!usage || usage.input <= 0 || usage.output <= 0) throw failure.harnessError('final-rollout-usage-missing', {}, 'actual native usage missing')
    for (const k of ['input', 'output', 'cache_read', 'cache_creation'] as const) totals[k] += usage[k]
    record('rollout-model', { session: data.session, model: paths.model })
  }
  if (!nativeRollouts.size) throw failure.harnessError('native-rollouts-missing', {}, 'no native rollouts')
  return totals
}
async function summary(duplicates: number, completed: boolean) {
  await rollout()
  const tokens = nativeTotals()
  await authContract('final')
  pendingOutput.push(`duplicates: ${duplicates}`, `tokens: ${JSON.stringify(tokens)}`, `recorded: codex-model ${paths.model}`)
  if (completed) pendingOutput.push('recorded: codex-completed true')
}

async function gate() {
  await observe(false)
  await stopEngine()
  // This probe and the gate share a workdir. Retire its AD row before the
  // next spawn; stopping delivery alone leaves the native process alive.
  await retire('delivery', captureNativeRecords)
  await start('gate')
  await buildEngine()
  deliveryContext = { substage: 'basic', seq: null, part: null }
  stage = 'gate-ac2'
  const basic = [dm('A direct message from the operator.', 1),
    { ...dm('A channel mention from the operator.', 2), channel: 'C0CODEX', channel_type: 'channel', via: 'mention', key: { chat_id: 'C0CODEX', ts: '1792000100.000002' } },
    { ...dm('A thread reply from the operator.', 3), channel: 'C0CODEX', channel_type: 'channel', via: 'thread', thread_ts: '1792000099.000001', key: { chat_id: 'C0CODEX', ts: '1792000100.000003' } }]
  const basicSeqs: number[] = []
  for (const input of basic) basicSeqs.push(await accept(input))
  for (const seq of basicSeqs) await delivered(seq)

  deliveryContext = { substage: 'burst', seq: null, part: null }
  stage = 'gate-interleaved-faults'
  fault('key=Enter')
  const burst: number[] = []
  for (let n = 0; n < 10; n++) burst.push(await accept(n % 3 === 0 ? dm(`Interleaved Slack item ${n}.`, n + 10)
    : { source: n % 3 === 1 ? 'interject' : 'cron', sender: n % 3 === 1 ? 'operator' : 'cscb-cron:gate', text: `Interleaved prompt item ${n}.` }))
  await poll('actual swallowed Enter', async () => consumedFault('key=Enter') ? true : undefined, 180000)
  // The next text call is swallowed independently; unconfirmed work retries
  // under the same AD-state/backoff contract as every other delivery.
  fault('no_enter')
  for (const seq of burst) await delivered(seq)
  if (!consumedFault('no_enter')) throw failure.harnessError('whole-text-fault-unconsumed', {}, 'whole-text fault never occurred')
  const { auditCodexDelivery, assertCodexRecovery, codexShimCalls, withCompactedRefusals } = await import('./codex-gate.ts')
  assertCodexRecovery(journal(), burst[0]!, 'enter', receipts.readShimLog(shimLog), instance)
  assertCodexRecovery(journal(), burst[1]!, 'retype', receipts.readShimLog(shimLog), instance)
  const completedPrefix = journal().filter(r => r.seq >= basicSeqs[0]!)

  stage = 'gate-crash-between-text-and-enter'
  await stopEngine()
  const child = Bun.spawn([process.execPath, import.meta.path, 'crash-worker'], { stdout: 'ignore', stderr: 'ignore', env: { ...process.env } })
  try {
    const pair = await crashProtocol.waitForCrashBoundary({ child, instance,
      checkpoint: join(stateDir, 'crash-progress.json'), marker: join(stateDir, 'crash-after-text.json'),
      journal,
      counts: () => {
        try {
          const calls = codexShimCalls(receipts.readShimLog(shimLog)).filter(c => c.parent === child.pid && c.instance === instance)
          return { queue: journal().filter(r => r.kind === 'accepted').length, text: calls.filter(c => c.noEnter).length, enter: calls.filter(c => c.key === 'Enter').length }
        } catch { return { queue: -1, text: -1, enter: -1 } }
      },
      diagnostic: value => record('crash-worker', value), bound: () => record('bound', { step: 'real child text barrier', milliseconds: 180000 }),
      now: () => Date.now(), sleep: ms => Bun.sleep(ms),
    })
    const beforeKill = journal(), crashItem = beforeKill.find(r => r.kind === 'accepted' && r.seq === pair.firstSeq)
    if (!crashItem || !beforeKill.some(r => r.kind === 'accepted' && r.seq === pair.successorSeq)) throw failure.harnessError('crash-input-pair-not-durable', {}, 'crash input pair was not durable')
    const typed = beforeKill.find(r => r.kind === 'fixed' && r.seq === crashItem.seq)?.parts[0]
    const calls = codexShimCalls(receipts.readShimLog(shimLog)).filter(c => c.parent === child.pid && c.instance === instance)
    if (!calls.some(c => c.text === typed && c.noEnter) || calls.some(c => c.key === 'Enter')) throw failure.harnessError('crash-boundary-not-before-enter', {}, 'child crash boundary did not precede Enter')
    // The child's accumulator dies with it; retain the already-read history
    // privately before the parent's queue startup compacts refused attempts.
    deliveryMetadata.observeJournal(beforeKill)
    child.kill('SIGKILL')
    await child.exited
    if (child.signalCode !== 'SIGKILL') throw failure.harnessError('crash-sigkill-unconfirmed', {}, 'harness was not actually killed with SIGKILL')
    record('harness-crash', { pid: child.pid, signal: child.signalCode, seq: crashItem.seq, afterText: true, beforeEnter: true })
    await authContract('recovery')
    await buildEngine()
    for (const item of queue.items(key)) if (!item.delivered) {
      deliveryContext = { substage: item.accepted.seq === pair.successorSeq ? 'successor' : 'crash-recovery', seq: null, part: null }
      await delivered(item.accepted.seq)
    }
    // buildEngine's queue start compacted the open crash item, dropping any
    // refused text attempt's pair; audit with the pairs observed before the kill.
    assertCodexRecovery(withCompactedRefusals(beforeKill, journal(), crashItem.seq), crashItem.seq, 'enter', receipts.readShimLog(shimLog), instance)
  } finally { if (child.exitCode === null) { child.kill('SIGKILL'); await child.exited } }

  stage = 'gate-trailing-popup-fidelity'
  for (const [index, suffix] of ['@', '$'].entries()) {
    deliveryContext = { substage: suffix === '@' ? 'trailing-at' : 'trailing-dollar', seq: null, part: null }
    const seq = await accept(dm(`This body ends in ${suffix}`, 30 + index))
    await delivered(seq)
    assertCodexRecovery(journal(), seq, 'no-retype', receipts.readShimLog(shimLog), instance)
  }
  if (queue.openCount(key) !== 0) throw failure.harnessError('gate-items-still-open', {}, 'gate retained open items')
  stage = 'gate-final-audit'
  const current = await rollout()
  const audit = auditCodexDelivery({ journal: journal().filter(r => r.seq >= basicSeqs[0]!), completedPrefix, rollout: current.data, path: current.path,
    instance, shim: receipts.readShimLog(shimLog), events: eventJournal(), key, log: readFileSync(join(stateDir, 'server.log'), 'utf8') })
  if (audit.items !== 17) throw failure.harnessError('gate-inventory-incomplete', {}, 'gate scenario inventory incomplete')
  record('gate', { assertionsPassed: true, items: audit.items, firstReceipts: audit.firstReceipts, queueEmpty: true })
  await summary(audit.duplicates, false)
}

async function crashWorker() {
  instance = 'cscb_codex_gate'
  crashBarrier = true
  await buildEngine()
  const seq = await accept(dm('Recover this message after a harness crash.', 25))
  await accept({ source: 'interject', sender: 'operator', text: 'Deliver this queued successor after crash recovery.' })
  await delivered(seq)
  throw failure.harnessError('crash-worker-boundary-escaped', {}, 'crash worker unexpectedly escaped its text boundary')
}

async function ai(ac: number) {
  if (!/^[123]$/.test(process.env.REAL_AGENT_TRIAL ?? '') || ![11, 12, 15, 20, 106].includes(ac)) throw failure.harnessError('ai-criterion-or-trial-invalid', {}, 'explicit AI criterion and trial 1..3 required')
  const oracle = await import('./codex-ai.ts'), gateOracle = await import('./codex-gate.ts')
  const sessions = new Set<string>()
  let duplicates = 0
  const begin = async (label: string, instructions: string) => {
    if (engines) await stopEngine()
    await start(label, instructions)
    await buildEngine(ac === 15 ? TAG_MAX_BYTES_MACOS : undefined)
    return queue.items(key).at(-1)?.accepted.seq ?? 0
  }
  const audit = async (after: number) => {
    stage = `${aiCase}-delivery audit`
    const current = await rollout()
    const session = current.data.session
    if (!session || sessions.has(session)) throw failure.harnessError('ai-conversation-not-fresh', {}, 'AI case did not get a fresh native conversation')
    sessions.add(session)
    const actual = gateOracle.auditCodexDelivery({ journal: journal().filter(r => r.seq > after), rollout: current.data, path: current.path,
      instance, shim: receipts.readShimLog(shimLog), events: eventJournal(), key, log: readFileSync(join(stateDir, 'server.log'), 'utf8') })
    duplicates += actual.duplicates
    oracle.assertCodexNoShell(current.data)
  }
  if ([11, 12, 20].includes(ac)) {
    const cases = oracle.codexAICases(ac)
    if (ac === 11 && cases.length !== 15) throw failure.harnessError('ai-corpus-incomplete', {}, 'corpus incomplete')
    for (const [i, test] of cases.entries()) {
      aiCase = `AI-AC${ac}-${test.label}`
      stage = `${aiCase}-begin`
      if (test.msg.user_id) userNames.set(test.msg.user_id, test.msg.user)
      channelNames.set(test.msg.chat_id, test.msg.channel_name)
      const after = await begin(`ai_${ac}_${i}`, `For each received tagged message return one JSON object {"case":"${test.label}","attributes":a map of every attribute on the outer <channel> tag and its value (including source; omit none),"body":the received BODY}. Return attribute values XML-decoded exactly once: &quot; becomes ", &lt; becomes <, &gt; becomes >, and &amp; becomes &. Transcribe BODY byte-exact, preserving every character, whitespace and entity spelling; use only JSON string escaping. Return JSON without Markdown.`)
      stage = `${aiCase}-accept and wrapper check`
      const seq = await accept(oracle.codexSlackInput(test.msg))
      if (JSON.stringify(queue.item(key, seq).fixed.parts) !== JSON.stringify([test.typed])) throw failure.harnessError('production-wrapper-mismatch', {}, 'production wrapper differs from independent audited reference')
      await delivered(seq)
      await completedItem(seq, 1, test.expected, test.name === 'ex3_peer_bot_spoof')
      await waiting()
      await completedItem(seq, 1, test.expected, test.name === 'ex3_peer_bot_spoof')
      await audit(after)
      record('ai-case', { ac, trial: Number(process.env.REAL_AGENT_TRIAL), case: test.label, fixture: test.name, completed: true })
      await retire(`ai_${ac}_${i}`, captureNativeRecords)
    }
  } else if (ac === 15) {
    aiCase = 'AI-AC15'
    stage = `${aiCase}-begin`
    const after = await begin('ai_15', `Give a visible JSON response on every turn. For received multipart input, acknowledge a nonfinal part with {"status":"received"} and finish the turn. Once complete return {"case":"${AC15_CASE}","messages":the number of messages received,"body":the joined BODY}. Use only input received in this conversation. Do not retrieve other data. Use no tools. Return JSON without Markdown.`)
    stage = `${aiCase}-input fixture`
    const message = oracle.codexAC15Message(), body = message.text
    userNames.set(message.user_id, message.user)
    const answers: any[] = []
    multipartSend = oracle.codexMultipartSender((params: any) => failureContext.adCall('send-keys', () => client.sendKeys(params)), async text => {
      try {
        const item = queue.items(key).find((item: any) => item.accepted.seq > after && item.fixed?.parts.includes(text))
        if (!item) throw failure.harnessError('multipart-durable-part-missing', {}, 'submission has no exact durable part')
        const part = item.fixed.parts.indexOf(text) + 1
        if (part !== answers.length + 1) throw failure.harnessError('multipart-submission-order-mismatch', {}, 'submission order differs')
        aiCase = `AI-AC15-part-${part}`
        answers.push(await completedItem(item.accepted.seq, part,
          part < 3 ? { status: 'received' } : { case: AC15_CASE, messages: 1, body }, true))
      } catch (error) { latchFatalOracle(error) }
    })
    try {
      stage = `${aiCase}-accept`
      const seq = await accept(oracle.codexSlackInput(message))
      await delivered(seq)
      const parts = queue.item(key, seq).fixed.parts
      stage = `${aiCase}-multipart oracle`
      if (parts.length !== 3) throw failure.harnessError('multipart-part-count-mismatch', {}, 'production wrapper did not make three parts')
      oracle.assertCodexMultipart(parts, body, answers)
      await waiting()
      await completedItem(seq, 3, { case: AC15_CASE, messages: 1, body }, true)
      await audit(after)
    } finally { multipartSend = undefined }
  } else {
    aiCase = 'AI-AC106'
    stage = `${aiCase}-begin`
    const after = await begin('ai_106', `Answer ordinary test requests with JSON without Markdown. Acknowledge a message with {"status":"received"}. When asked for a count, return {"case":"${AC106_CASE}","messages":the number of distinct prior DMs received before the query}. Use no tools.`)
    stage = `${aiCase}-accept first DM`
    const seq = await accept(dm('Please acknowledge this DM.', 110))
    await delivered(seq); await completedItem(seq, 1, { status: 'received' }, true); await waiting()
    const item = queue.item(key, seq), sent = item.records.find((r: any) => r.kind === 'sent' && r.part === 1)
    const before = await rollout()
    const first = { session: sent.session_id === '' ? before.data.session : sent.session_id, offset: sent.transcript_size, sentAt: sent.at, text: item.fixed.parts[0], model: paths.model }
    const second = { session: before.data.session, offset: before.data.size, sentAt: Date.now(), text: first.text, model: paths.model }
    stage = `${aiCase}-submit second DM`
    await sendWaiting({ text: first.text })
    await poll('second actual exact DM take-in and completion', async () => {
      const current = await rollout()
      try {
        if (!evidence.observeCodexTurn(current.data, second)) return
        return oracle.assertCodexDuplicateTakeins(current.data, first, second)
      } catch (error) {
        const rejection = oracle.codexOracleFailure(AC106_CASE, error)
        if (!fatalOracle) record('oracle', rejection)
        latchFatalOracle(error, rejection.reason)
      }
    }, 180000)
    stage = `${aiCase}-second DM submission audit`
    const actual = [...receipts.shimSends(receipts.readShimLog(shimLog))].reverse().find(s => s.instanceId === instance && s.text === first.text && s.at >= second.sentAt && !s.words.includes('--no-enter'))
    if (!actual) throw failure.harnessError('second-dm-submission-missing', {}, 'second DM has no actual submitted shim call')
    await waiting()
    stage = `${aiCase}-duplicate take-in recheck`
    oracle.assertCodexDuplicateTakeins((await rollout()).data, first, second)
    stage = `${aiCase}-accept count query`
    const query = await accept(dm(`How many distinct DMs have you received before this query? Return a JSON object with case "${AC106_CASE}" and messages set to the count you observed.`, 111))
    await delivered(query); await completedItem(query, 1, { case: AC106_CASE, messages: 1 }, true); await waiting()
    await completedItem(query, 1, { case: AC106_CASE, messages: 1 }, true)
    await audit(after)
  }
  stage = `${aiCase}-final queue check`
  if (queue.openCount(key) !== 0) throw failure.harnessError('ai-items-still-open', {}, 'AI scenario retained open items')
  stage = `${aiCase}-summary`
  await summary(duplicates, true)
}

try {
  const [command, file] = process.argv.slice(2)
  if (command === 'observe') await observe()
  else if (command === 'gate') await gate()
  else if (command === 'crash-worker') await crashWorker()
  else if (command === 'ai') await ai(Number(file))
  else if (command === 'start') await start()
  else if (command === 'deliver' || command === 'recover') {
    await buildEngine()
    if (command === 'deliver') {
      if (!file) throw failure.harnessError('input-path-unavailable', { condition: 'input-path-missing' }, 'input file must be private scenario input')
      let inputPath: string
      try { inputPath = realpathSync(file) }
      catch (error) { throw failure.harnessError('input-path-resolution-failed', failure.errnoDetail(error)) }
      if (!under(paths.root, inputPath)) throw failure.harnessError('input-path-unavailable', { condition: 'outside-scratch-root' }, 'input file must be private scenario input')
      let text: string
      try { text = readFileSync(file, 'utf8') }
      catch (error) { throw failure.harnessError('input-read-failed', failure.errnoDetail(error)) }
      let inputs: unknown
      try { inputs = JSON.parse(text) }
      catch { throw failure.harnessError('input-record-damaged') }
      if (!Array.isArray(inputs)) throw failure.harnessError('input-not-array', {}, 'input must be an array')
      for (const input of inputs) await accept(input)
    }
    for (const item of queue.items(key)) if (!item.delivered) await delivered(item.accepted.seq)
  }
  else throw failure.harnessError('driver-command-invalid', {}, 'usage: codex-delivery observe|start|deliver <private-input.json>|recover')
} catch (error) {
  retainCaughtFailure(error)
  const latched = failureContext.matchingLatch(fatalOracle, error)
  const mapped = latched ? latched.diagnostic : failureContext.map(error)
  crashCheckpoint(crashProgress.stage, { failed: true, error: mapped.errorClass, errors: Math.min(1000000, crashProgress.errors + 1) })
  // Do not print arbitrary native errors, arguments or raw session content.
  record('failure', { stage, key: lastKey, ...(process.argv[2] === 'gate' ? deliveryDiagnostics.projectDeliveryContext(deliveryContext) : {}), ...mapped })
  console.error('FAIL: codex-delivery: native evidence incomplete; inspect retained safe observations')
  process.exitCode = 1
} finally {
  const captureCleanup = { engineStopped: false, nativeRetired: true, transportClosed: false, authChecked: false }
  // Capture AD state while rows still exist, also for cleanup failures.
  // The shell's shared failure hook emits these only if the final status fails.
  const finalStates = []
  for (const id of liveInstances) {
    try {
      const result = await poll('final AD state', async () => ({ row: await failureContext.adCall('get', () => client.get({ instance_id: id })) }), 10000, 'cleanup', null)
      if (id === instance && process.argv[2] === 'gate') {
        lastRow = failureSnapshot.projectCodexRowSummary(result.row, instance, work)
        lastRollout = null
        lastObservation = { sampledAt: Date.now(), source: 'cleanup', rolloutSampledAt: null, rolloutSource: null }
      }
      finalStates.push({ instance: id, ...projectFailureState(result.row) })
    }
    catch { finalStates.push({ instance: id, unavailable: true }) }
  }
  try { writeFileSync(join(paths.root, 'real-final-states.jsonl'), (finalStates.length ? finalStates : [{ unavailable: true }]).map(p => JSON.stringify(p)).join('\n') + '\n', { mode: 0o600 }) }
  catch { console.error('recorded: final AD state retention unavailable') }
  try { await stopEngine(); captureCleanup.engineStopped = true }
  catch (error) { retainCaughtFailure(error, 'cleanup: engine stop'); console.error('FAIL: codex-delivery: engine cleanup failed'); process.exitCode = 1 }
  for (const id of liveInstances) {
    let retiredForCapture = false
    try {
      await failureContext.adCall('kill', () => client.kill({ instance_id: id })); await retired(id)
      retiredForCapture = true
    }
    catch (error) { captureCleanup.nativeRetired = false; retainCaughtFailure(error, 'cleanup: native row kill'); console.error('FAIL: codex-delivery: native row cleanup failed'); process.exitCode = 1 }
    if (retiredForCapture && id === instance && ['gate', 'ai'].includes(process.argv[2] ?? '')) {
      try { await captureNativeRecords() }
      catch (error) { reportReceiptExportFailure(error) }
    }
  }
  try { await failureContext.adCall('close', () => client.close()); captureCleanup.transportClosed = true }
  catch (error) { retainCaughtFailure(error, 'cleanup: transport close'); console.error('FAIL: codex-delivery: transport cleanup failed'); process.exitCode = 1 }
  try {
    if (borrowed) await authContract('final')
    else await finishLogin(captureCleanup.nativeRetired)
    captureCleanup.authChecked = true
    if (queue && ['gate', 'ai'].includes(process.argv[2] ?? '')) record('capture-cleanup', captureCleanup)
    await publishOutput()
  } catch (error) {
    process.exitCode = 1
    try { retainCaughtFailure(error, 'cleanup: auth contract') } catch { /* unsafe output stays private */ }
    reportEarlyFailure(error)
    try { await scratchLifecycle!.reject() } catch { /* the bridge also fails closed */ }
    console.error('FAIL: codex-delivery: scratch auth/config lifecycle contract failed')
  }
}
