import * as deliveryDiagnostics from '../real-agent/codex-delivery-diagnostics.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as failure from '../real-agent/codex-failure.ts'
import * as snapshot from '../real-agent/codex-failure-snapshot.ts'
import * as evidence from '../real-agent/codex-evidence.ts'
import { createCodexScan, under } from '../real-agent/codex-guards.ts'
import { emitCodexFailureSnapshot } from '../real-agent/ai-failure-diagnostics.ts'
import { redactRealObservation } from '../integration/fixtures/real-observations.ts'
import { BOT_TOKEN_PREFIX, fakeToken } from './credentials.ts'

/** Defaults for executing extracted driver functions with inert I/O. The
 * complete-driver controls shadow these with the entrypoint's own globals. */
export function diagnosticDriverFunction(...parameters: string[]) {
  const body = parameters.pop()!
  const run = new Function(...parameters, 'deliveryDiagnostics', 'deliveryMetadata', `
    let key = 'synthetic';
    let lastObservation = typeof deps === 'object' && deps.row ? { sampledAt: 0, source: 'helper', rolloutSampledAt: null, rolloutSource: null } : null;
    let deliveryContext = { substage: 'other', seq: null, part: null };
    return (function () { ${body} }).call(this);
  `)
  return (...args: any[]) => run(...args, deliveryDiagnostics, deliveryDiagnostics.createDeliveryMetadata(() => {}))
}

/** The connected sample/control harness. Runs actual driver declarations and
 * selectors; only external AD, disk, child and clock boundaries are injected. */
export function createDiagnosticGate(options: {
  items?: any[]; capture?: Buffer; fileReadAt?: number; grants?: any; queueModule?: any; stateDir?: string
  journal?: () => any[]; get?: (params: any) => any; child?: any; pair?: any; calls?: any[]
  accept?: (input: any) => number; tick?: () => Promise<void>
} = {}) {
  const source = readFileSync(new URL('../real-agent/codex-delivery.ts', import.meta.url), 'utf8')
  const declaration = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}(?:<[^\\n]+>)?\\([\\s\\S]*?^\\}`, 'm'))![0]
  const between = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))
  const caught = between('} catch (error) {\n  retainCaughtFailure(error)', '\n} finally {\n  const captureCleanup').slice(18)
  // Locate by the unchanged outer stage, so a wrong diagnostic label is still
  // executed and rejected by assertions rather than breaking extraction.
  const selectorStart = (stage: string) => source.lastIndexOf('\n', source.indexOf(`  stage = '${stage}'`) - 2) + 1
  const basic = source.slice(selectorStart('gate-ac2'), selectorStart('gate-interleaved-faults'))
  const burst = source.slice(selectorStart('gate-interleaved-faults'), source.indexOf('  const { auditCodexDelivery,'))
  const handoff = between('    const beforeKill = journal()', '    // buildEngine\'s queue start compacted')
  const recovery = source.match(/    for \(const item of queue\.items\(key\)\) if \(!item\.delivered\) \{[\s\S]*?^    \}/m)![0]
  const trailing = between("  stage = 'gate-trailing-popup-fidelity'", '  if (queue.openCount(key)')
  const cleanup = between("      const result = await poll('final AD state'", '      finalStates.push(')
  const pendingOutput: string[] = [], consoleOutput: string[] = [], rawRecords: string[] = [], scans: string[] = [], saved: any[] = [], errors: unknown[] = []
  const realScan = createCodexScan()
  realScan.collect({ json: options.grants ?? { tokens: { access_token: fakeToken(BOT_TOKEN_PREFIX, 'connected-default') } } } as any)
  const scan = { check(raw: string | Buffer) { scans.push(String(raw)); realScan.check(raw) } }
  const items = options.items ?? []
  let clock = 3000
  const adRow = { instance_id: 'cscb_codex_gate', state: 'waiting', agent: 'codex', relay_mode: 'on', labels: { tag_prompt: '1' },
    cwd: '/synthetic/work', session_id: 'private-session', jsonl_path: '/synthetic/home/sessions/rollout' }
  const queueFixture = { start: async () => {}, stop: async () => {}, items: (key: string) => key === 'codex_delivery' ? items : [],
    item: (key: string, seq: number) => key === 'codex_delivery' ? items.find(item => item.accepted.seq === seq) : undefined }
  const program = `
    let stage = 'synthetic', lastKey = null, instance = adRow.instance_id, lastRow = null, lastRollout = null, lastObservation = null;
    let retainedFailure = false, earlyFailureReported = false, fatalOracle, aiCase, crashBarrier = false, multipartSend;
    let crashProgress = { stage: 'barrier-published', errors: 0 }, deliveryContext = { substage: 'other', seq: null, part: null };
    let queue = queueFixture, lifecycle, preparation, engines = { tick: async () => {
      await engineRow({ instance_id: instance }); engineEvent({ type: 'waiting', seq: deliveryContext.seq, reason: 'receipt' }); await tick();
    } };
    const failureContext = failure.createCodexFailureContext({}, () => false);
    const deliveryMetadata = deliveryDiagnostics.createDeliveryMetadata(raw => scan.check(raw));
    ${['record', 'engineEvent', 'engineRow', 'buildEngine', 'currentFailureSnapshot', 'retainCaughtFailure', 'reportEarlyFailure', 'throwFatalOracle', 'poll', 'row', 'rollout', 'delivered', 'observe', 'captureNativeRecords', 'reportReceiptExportFailure'].map(declaration).join('\n')}
    const steps = { basic: async () => { ${basic} }, burst: async () => { ${burst} }, probe: () => observe(false),
      recovery: async () => { ${recovery} }, trailing: async () => { ${trailing} }, handoff: async () => { ${handoff} } };
    return { row, rollout, engineRow, buildEngine, run: step => steps[step](),
      changeInstance: value => { instance = value },
      snapshot: () => currentFailureSnapshot({ errorClass: 'other', reason: 'observation-bound-exceeded', detail: {} }),
      cleanup: async () => { const id = instance; ${cleanup} },
      fail: async action => { try { await action() } catch (error) { errors.push(error); ${caught} } },
      capture: async () => { try { await captureNativeRecords() } catch (error) { reportReceiptExportFailure(error) } },
      early: () => reportEarlyFailure(), metadata: () => deliveryMetadata.project(),
      queue: () => queue, context: () => deliveryContext };
  `
  const defaultTick = async () => {}
  const handle = new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
    failure, failureSnapshot: { ...snapshot, publishCodexFailureSnapshot: (_root: string, value: any) => saved.push(value),
      readCodexFailureSnapshot: () => saved.length ? { status: 'valid', value: saved[0] } : { status: 'missing' } },
    evidence, deliveryDiagnostics, emitCodexFailureSnapshot, scan, pendingOutput, consoleOutput, rawRecords, errors,
    adRow, queueFixture, key: 'codex_delivery', instance: adRow.instance_id, work: adRow.cwd,
    stateDir: options.stateDir ?? '/synthetic/state', codexHome: '/synthetic/home', shimLog: '/synthetic/shim', nativeRollouts: new Map(),
    client: { get: async (params: any) => options.get ? options.get(params) : { ...adRow } },
    queueModule: options.queueModule ?? { createDeliveryQueue: () => queueFixture },
    engineModule: { createDeliveryLifecycle: () => ({ stop: defaultTick }), createDeliveryEngines: (config: any) => ({
      tick: async () => { await config.clientFor().then((client: any) => client.get({ instance_id: adRow.instance_id })); config.onEvent({ type: 'waiting', seq: handle.context().seq, reason: 'receipt' }); await (options.tick ?? defaultTick)() },
    }) },
    intakeModule: { createDeliveryPreparation: () => ({ recover: defaultTick }) }, channelNames: new Map(), userNames: new Map(),
    start: defaultTick, waiting: defaultTick, completedItem: defaultTick, fault() {}, consumedFault: () => true,
    accept: options.accept ?? (() => items[0]?.accepted.seq), dm: (text: string) => ({ text }),
    tick: options.tick ?? defaultTick, join, under, randomBytes: () => ({ toString: () => 'synthetic' }),
    log() {}, receivedItem() {}, crashCheckpoint() {},
    identity: { renderPersonaRef: () => '' }, diagnostics: { deliveryIdentity: () => '' }, observation: { redactRealObservation },
    process: { argv: ['bun', 'driver', 'gate'], env: {}, exitCode: 0 },
    Date: { now: () => clock }, Bun: { sleep: async (ms: number) => { clock += ms } },
    readFileSync: () => { if (options.fileReadAt !== undefined) clock = options.fileReadAt; return options.capture ?? Buffer.alloc(0) },
    realpathSync: (path: string) => path, appendFileSync() {},
    journal: options.journal ?? (() => items.flatMap(item => item.records)),
    receipts: { readShimLog: () => '', shimSends: () => options.calls ?? items.flatMap(item => (item.fixed?.parts ?? []).map((text: string) => ({ text, at: 1000, instanceId: adRow.instance_id }))) },
    readCodexCapture: () => options.capture ?? Buffer.alloc(0), scratchLifecycle: { collect: defaultTick },
    verifiedInstall: { selected: 'synthetic', release: { version: 'synthetic' } }, paths: { model: 'synthetic' },
    console: { log: (line: string) => consoleOutput.push(line), error: (line: string) => consoleOutput.push(line) },
    child: options.child, pair: options.pair, authContract: defaultTick,
    codexShimCalls: () => options.calls ?? [], assertCodexRecovery() {},
  })
  return { ...handle, at: (time: number) => { clock = time }, saved, scans, adRow, pendingOutput, rawRecords, errors,
    lines: () => [...pendingOutput, ...consoleOutput],
    certify: () => { for (const raw of rawRecords) scan.check(raw); scan.check(pendingOutput.join('\n')) } }
}
