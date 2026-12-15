/** Historical writers run only on explicit regeneration in a bounded fake HOME.
 * Normal consumption verifies frozen bytes before copying, never regenerates. */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { isRealHome } from './host-safe-env.ts'
// The cscb-ci image has /tests but no src/ or node_modules. Its Test 75
// adapter loads this module, so host-only generator dependencies (credentials
// reaches src/) load lazily inside the two generator scopes below.

export const DELIVERY_BRIDGE_SOURCE_COMMIT = '9bd2f3af2d846b1ee0cc1f39a252632409052244'
export const DELIVERY_BRIDGE_VERSION = '0.19.4'
/** Frozen from the published npm 0.19.4 package, the first agent_delivery bridge
 * on npm (0.19.3 was never published there). All 157 manifest source files match
 * it byte for byte, and regeneration at its release commit reproduced every
 * fixture file exactly. Test 75 still requires the registry and the packed
 * tarball to serve this exact integrity and digest, so a different npm file
 * fails closed. A source difference requires FULL regeneration. */
export const PUBLISHED_BRIDGE_0194_IDENTITY: null | {
  integrity: string; sha256: string; sourceCommit: string
} = {
  integrity: 'sha512-An29n6NqljeeO6GHjzDXAgaY9D7Cp+GcWq10HSUEajzNuXpLvRMRwawutSXOi1aEtrF3w7UtzW+80DW7aEFSpQ==',
  sha256: 'c3b7284e1b7afd5f3a160f3d27fb901f2a8209a9d02ac21eb1dfe19048f20f32',
  sourceCommit: '9bd2f3af2d846b1ee0cc1f39a252632409052244',
}
export const DELIVERY_UPGRADE_FIXTURES = join(import.meta.dir, '../fixtures/agent-delivery-upgrade')
const AT = 1_700_000_000_000
export const deliveryUpgradeHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const encode = (value: unknown): string => JSON.stringify(value, null, 2) + '\n'
export interface DeliveryUpgradeManifest {
  version: 1
  producerCommit: string
  generationHome: string
  inputs: { at: number; initialDelivery: 'omitted'; channelDelivery: 'all'; nativeSessions: 'runtime-only' }
  bots: { key: string; channel: string; incarnation: string; delivery?: 'typed' | 'busy_send'; messages: string[] }[]
  files: Record<string, { sha256: string; producer: string }>
  sourceFiles: Record<string, string>
}
export function readDeliveryUpgradeManifest(fixtureDir = DELIVERY_UPGRADE_FIXTURES): DeliveryUpgradeManifest {
  const m = JSON.parse(readFileSync(join(fixtureDir, 'manifest.json'), 'utf8')) as DeliveryUpgradeManifest
  if (m.version !== 1 || m.producerCommit !== DELIVERY_BRIDGE_SOURCE_COMMIT || !isAbsolute(m.generationHome) ||
      m.bots.map(b => b.key).join(',') !== 'alpha,bravo,charlie' || m.bots[0]?.delivery !== 'typed' ||
      m.bots[1]?.delivery !== 'busy_send' || Object.hasOwn(m.bots[2]!, 'delivery')) throw new Error('invalid bridge manifest')
  return m
}

/** Contemporary consumption adds an explicit Agent only to a deep clone.
 * Historical evidence, hashes, delivery choices and per-Bot authority remain intact. */
export function withDeliveryUpgradeAgent<T extends { source: Record<string, unknown>; applied: Record<string, unknown>; sourceBytesBase64: string }>(record: T): T {
  const current = structuredClone(record)
  const addAgent = (config: Record<string, unknown>) => {
    if (!Array.isArray(config.personas)) throw new Error('upgrade config has no personas')
    config.personas = config.personas.map(persona => ({ ...persona, agent: 'claude' }))
  }
  addAgent(current.source); addAgent(current.applied)
  const encoded = JSON.parse(Buffer.from(current.sourceBytesBase64, 'base64').toString('utf8'))
  addAgent(encoded)
  current.sourceBytesBase64 = Buffer.from(encode(encoded)).toString('base64')
  return current
}

/** Test 75's narrow upgrade oracle. Outcomes come from Test 74's shared
 * production-log reader; calls remain distinct from native worker launches. */
export function assertDeliveryUpgradeLaunch(input: {
  id: string; sid: string; work: string; delivery: string
  calls: { pos: number; at: number; parent: number; instance: string; verb: string; args: string[] }[]
  outcomes: { at: number; parent: number; verb: string; outcome: string }[]
  // Exact producer shape: stub-claude.sh writes no session_id here.
  native: { instance_id: string; cwd: string; argv: string[] }[]
  historical: { instance_id: string; session_id: string; cwd: string; agent: string; jsonl_path: string }
  current: { instance_id: string; session_id: string; cwd: string; agent: string; jsonl_path: string }
}): void {
  const check = (ok: unknown, why: string) => { if (!ok) throw new Error(`upgrade Launch: ${why}`) }
  const value = (args: string[], name: string) => args.flatMap((w, i) => w === name ? [args[i + 1]] : w.startsWith(name + '=') ? [w.slice(name.length + 1)] : [])
  const calls = input.calls.filter(c => c.verb === 'spawn' || c.verb === 'resume')
  check(calls.length > 0, 'no attempted Launch')
  const used = new Set<number>()
  let resumes = 0
  calls.forEach((call, i) => {
    check(call.instance === input.id && call.parent > 0 && (i === 0 || call.pos > calls[i - 1]!.pos), 'call identity/order')
    check(JSON.stringify(value(call.args, '--delivery')) === JSON.stringify([input.delivery]), 'explicit own delivery')
    check(!call.args.some(w => w === '--reuse-finished' || w.startsWith('--reuse-finished=')), 'reuse replacement')
    const matches = input.outcomes.map((o, index) => ({ o, index })).filter(({ o }) => o.parent === call.parent && o.verb === call.verb &&
      o.at + 1 > call.at && (calls[i + 1] === undefined || o.at <= calls[i + 1]!.at))
    check(matches.length === 1 && !used.has(matches[0]!.index), 'unique post-return outcome')
    const { o, index } = matches[0]!; used.add(index)
    if (call.verb === 'spawn') {
      check(resumes === 0 && o.outcome === 'ErrInstanceIdCollision', 'plain probe must be refused before resume')
      const next = calls[i + 1]
      check(next && input.calls.some(c => c.verb === 'get' && c.parent === call.parent && c.pos > call.pos && c.pos < next.pos), 'collision read')
    } else {
      check(o.outcome === 'ok' && i === calls.length - 1, 'one final successful resume'); resumes++
    }
  })
  check(resumes === 1 && used.size === input.outcomes.length, 'unaccounted result or successful Launch')
  // Session continuity belongs to the saved authoritative observations, not a
  // property synthesized on the fixture's launch records from the expectation.
  check(typeof input.sid === 'string' && input.sid.length > 0 &&
    [input.historical, input.current].every(r => r.instance_id === input.id && r.cwd === input.work &&
      r.agent === 'claude' && r.session_id === input.sid && typeof r.jsonl_path === 'string' && r.jsonl_path.length > 0) &&
    input.historical.jsonl_path === input.current.jsonl_path, 'saved AD Conversation continuity')
  check(input.native.length === 2 && input.native.every(n => n.instance_id === input.id && n.cwd === input.work &&
    Array.isArray(n.argv) && n.argv.every(w => typeof w === 'string')), 'exact historical/current native launches')
  check(value(input.native[0]!.argv, '--resume').length === 0 &&
    JSON.stringify(value(input.native[1]!.argv, '--resume')) === JSON.stringify([input.sid]), 'one actual native resume')
}

/** Whole-trace take-in check, run only after producers have stopped. */
export async function assertDeliveryUpgradeTrace(input: {
  id: string; sid: string; expectedTexts: string[]
  queue: Record<string, any>[]; hooks: import('../integration/fixtures/stub-submission-audit.ts').HookRecord[]
  transcript: Record<string, any>[]
}): Promise<void> {
  const { auditSubmissions, textHash } = await import('../integration/fixtures/stub-submission-audit.ts')
  const check = (ok: unknown, why: string) => { if (!ok) throw new Error(`upgrade trace: ${why}`) }
  const accepts = input.queue.filter(q => q.kind === 'accepted' && !q.compact).sort((a, b) => a.seq - b.seq)
  check(JSON.stringify(accepts.map(q => q.text)) === JSON.stringify(input.expectedTexts) && new Set(accepts.map(q => q.seq)).size === accepts.length, 'exact accepted workload/FIFO')
  const parts = accepts.map(a => {
    const fixed = input.queue.filter(q => q.kind === 'fixed' && q.seq === a.seq)
    check(fixed.length === 1 && fixed[0]!.parts?.length === 1, 'single exact part')
    return fixed[0]!.parts[0] as string
  })
  const takes = input.transcript.filter(t => t.type === 'user')
  check(JSON.stringify(takes.map(t => t.message?.content)) === JSON.stringify(parts) && takes.every(t => t.sessionId === input.sid), 'whole native take-in count/order/session')
  check(auditSubmissions(input.queue as any, input.hooks).length === 0, 'shared submission audit')
  const submitted = input.hooks.filter(h => h.command === 'submitted')
  check(submitted.length === parts.length && submitted.every(h => h.instance_id === input.id && h.session_id === input.sid), 'whole submission count/session')
  parts.forEach(text => {
    const hash = textHash(text)
    check(submitted.filter(h => h.text_hash === hash).length === 1, 'one submission per part')
  })
  check(JSON.stringify(input.queue.filter(q => q.kind === 'delivered').map(q => q.seq)) === JSON.stringify(accepts.map(q => q.seq)), 'whole delivered FIFO')
}

/** Reject symlinks at every existing component, including dangling leaves.
 * No mkdir/write occurs until every source and destination passed validation. */
function canonical(path: string): string {
  const absolute = resolve(path)
  let prefix = absolute
  const tail: string[] = []
  while (!existsSync(prefix)) {
    try { lstatSync(prefix); throw new Error('symlink path refused') } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    tail.unshift(prefix.slice(dirname(prefix).length + (dirname(prefix) === '/' ? 0 : 1)))
    prefix = dirname(prefix)
  }
  let part = prefix
  while (part !== dirname(part)) {
    if (lstatSync(part).isSymbolicLink()) throw new Error('symlink path refused')
    part = dirname(part)
  }
  return join(realpathSync(prefix), ...tail)
}
function under(root: string, path: string): string {
  const r = relative(canonical(root), canonical(path))
  if (!r || r === '..' || r.startsWith('../') || isAbsolute(r)) throw new Error('path must be strictly inside scratch root')
  return path
}
export const deliveryUpgradeScratchPath = under
function scratchRoot(root: string): void {
  const temp = canonical(tmpdir()), actual = canonical(root)
  const scope = process.env.SCENARIO_ROOT
  const scoped = scope && isAbsolute(scope) ? canonical(scope) : undefined
  if (!actual.startsWith(temp + '/') && !(scoped && (actual === scoped || actual.startsWith(scoped + '/')))) throw new Error('caller-owned scratch root required')
  if (!isAbsolute(root) || isRealHome(root) || canonical(root) === '/' ||
      canonical(root) === canonical(resolve(import.meta.dir, '../..')) ||
      canonical(root).startsWith(canonical(resolve(import.meta.dir, '../..')) + '/')) throw new Error('caller-owned scratch root required')
}
function filesUnder(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(e => {
    if (e.isSymbolicLink()) throw new Error('fixture symlink refused')
    return e.isDirectory() ? filesUnder(join(root, e.name)).map(p => `${e.name}/${p}`) : [e.name]
  }).sort()
}
function absentGenerationOutputs(outputRoot: string): void {
  scratchRoot(outputRoot)
  for (const name of ['manifest.json', 'bridge', 'bridge/config.json', 'bridge/config.json.last-applied',
    'bridge/state', 'bridge/state/queue', ...['alpha', 'bravo', 'charlie'].map(k => `bridge/state/queue/${k}.jsonl`)]) {
    const path = under(outputRoot, join(outputRoot, name))
    try { lstatSync(path) } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw err
    }
    throw new Error('generation refuses overwrite')
  }
}
export function materializeDeliveryUpgrade(input: {
  root: string; stateDir: string; home: string; fixtureDir?: string
}): DeliveryUpgradeManifest {
  const { root, stateDir, home, fixtureDir = DELIVERY_UPGRADE_FIXTURES } = input
  scratchRoot(root); under(root, stateDir); under(root, home)
  const evidenceRoot = join(root, 'historical-evidence')
  const a = canonical(stateDir), b = canonical(evidenceRoot)
  if (a === b || a.startsWith(b + '/') || b.startsWith(a + '/')) throw new Error('state and preserved evidence must be disjoint')
  const relocations = under(root, join(root, 'fixture-relocations.json'))
  if (existsSync(relocations)) throw new Error('materialization refuses overwrite')
  const m = readDeliveryUpgradeManifest(fixtureDir)
  const source = join(fixtureDir, 'bridge')
  const names = Object.keys(m.files).sort()
  if (filesUnder(source).join('\n') !== names.join('\n')) throw new Error('bridge file inventory changed')
  const planned = names.map(file => {
    if (file !== 'config.json' && file !== 'config.json.last-applied' && !file.startsWith('state/')) throw new Error('unknown bridge file')
    const src = under(source, join(source, file))
    const bytes = readFileSync(src)
    if (deliveryUpgradeHash(bytes) !== m.files[file]!.sha256) throw new Error(`historical byte pin changed: ${file}`)
    const evidence = under(root, join(root, 'historical-evidence', file))
    const dest = under(root, join(stateDir, file.startsWith('state/') ? file.slice(6) : file))
    if (existsSync(evidence) || existsSync(dest)) throw new Error('materialization refuses overwrite')
    return { src, bytes, evidence, dest }
  })
  for (const p of planned) {
    mkdirSync(dirname(p.evidence), { recursive: true }); copyFileSync(p.src, p.evidence)
    mkdirSync(dirname(p.dest), { recursive: true })
    // Only the declared scratch-home prefix changes. Authority/history remain
    // historical bytes: no current parser or serializer is called here.
    writeFileSync(p.dest, p.bytes.toString('utf8').split(m.generationHome).join(home))
  }
  writeFileSync(relocations, encode({
    from: m.generationHome, to: home, files: names, method: 'literal scratch-home prefix substitution',
  }))
  return m
}

/** Imported inside runInFakeHome only. Every state-producing value import is
 * resolved against the explicit extracted historical source. */
export async function generateDeliveryUpgrade(input: { sourceRoot: string; outputRoot: string; home: string }): Promise<void> {
  const { sourceRoot, outputRoot, home } = input
  absentGenerationOutputs(outputRoot); under(outputRoot, home)
  if (canonical(home) !== canonical(homedir()) || !lstatSync(home).isDirectory()) throw new Error('generator requires its exclusively created fake HOME')
  if (!isAbsolute(sourceRoot)) throw new Error('explicit extracted source required')
  if (readFileSync(join(sourceRoot, 'SOURCE_COMMIT'), 'utf8').trim() !== DELIVERY_BRIDGE_SOURCE_COMMIT) throw new Error('wrong extracted bridge commit')
  const { spyOn } = await import('bun:test')
  const crypto = await import('node:crypto')
  let uuid = 0
  const ids = spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`)
  const random = spyOn(crypto, 'randomBytes').mockImplementation(((n: number) => Buffer.alloc(n, 0x6a)) as typeof crypto.randomBytes)
  const config: typeof import('../../src/config.ts') = await import(join(sourceRoot, 'src/config.ts'))
  const shared: typeof import('../../src/shared-channels.ts') = await import(join(sourceRoot, 'src/shared-channels.ts'))
  const review: typeof import('../../src/reload-review.ts') = await import(join(sourceRoot, 'src/reload-review.ts'))
  const fingerprint: typeof import('../../src/reload-fingerprint.ts') = await import(join(sourceRoot, 'src/reload-fingerprint.ts'))
  const queues: typeof import('../../src/delivery-queue.ts') = await import(join(sourceRoot, 'src/delivery-queue.ts'))
  const threads: typeof import('../../src/thread-memory.ts') = await import(join(sourceRoot, 'src/thread-memory.ts'))
  const seals: typeof import('../../src/thread-memory-seal.ts') = await import(join(sourceRoot, 'src/thread-memory-seal.ts'))
  const tree = under(outputRoot, join(outputRoot, 'bridge'))
  if (existsSync(tree)) throw new Error('generation refuses overwrite')
  // Reserve the whole new tree exclusively. Only historical writers may
  // subsequently replace their own files inside this newly owned directory.
  mkdirSync(tree)
  mkdirSync(join(tree, 'state'))
  const path = join(tree, 'config.json'), record = `${path}.last-applied`
  const bots: DeliveryUpgradeManifest['bots'] = ['alpha', 'bravo', 'charlie'].map((key, i) => ({
    key, channel: `C0T75${key.toUpperCase()}`, incarnation: `delivery-upgrade-incarnation-${i + 1}`,
    ...(i === 0 ? { delivery: 'typed' as const } : i === 1 ? { delivery: 'busy_send' as const } : {}),
    messages: [`${key} bridge retained first`, `${key} bridge retained second`],
  }))
  const before = { channel_mode: 'strict', resume_enabled: true, stop_hook_bootstrap: false,
    personas: bots.map(b => ({ name: b.key, credentials_file: `~/${b.key}/credentials.json`,
      working_directory: `~/${b.key}/work`, claude_config_dir: '~/.claude',
      channels: [{ id: b.channel, delivery: 'all' }], permission_prompts: b.channel, dm: { enabled: false } })) }
  const initialBytes = Buffer.from(encode(before))
  const parsed = config.parsePersonaConfigBytes(initialBytes, path, tree, { home })
  let incarnation = 0
  const mint = () => `delivery-upgrade-incarnation-${++incarnation}`
  const initial = shared.initialSharedChannelState(initialBytes, parsed, mint)
  writeFileSync(record, shared.serializeSharedChannelState(initial), { flag: 'wx' })
  const authority = shared.createSharedChannelAuthority(record, initial, { home, now: () => AT, incarnation: mint })
  const finalBytes = Buffer.from(encode({ ...before, personas: before.personas.map((p, i) => ({
    ...p, ...(bots[i]!.delivery === undefined ? {} : { agent_delivery: bots[i]!.delivery }),
  })) }))
  const hash = fingerprint.reloadFingerprint(finalBytes, [])
  const observed = review.createReviewObserver()(authority, hash, true, 0, hash)
  if (!observed.review || review.beginReviewAttempt(authority, observed.review).kind !== 'applied' ||
      authority.commitReview(finalBytes, authority.revision, observed.review, authority.declaredAssignments(finalBytes)).kind !== 'applied') throw new Error('bridge confirmation failed')
  writeFileSync(path, finalBytes, { flag: 'wx' })
  const stateDir = join(tree, 'state'), names = bots.map(b => b.key)
  const queue = queues.createDeliveryQueue({ stateDir, now: () => AT })
  const seal = seals.createThreadMemorySeal({ stateDir, queueJournalPath: k => join(stateDir, 'queue', `${k}.jsonl`),
    appliedKeys: () => names, threadHybrid: () => false, created: authority.threadMemoryCreated })
  const memory = threads.createThreadMemory({ stateDir, now: () => AT, seal, appliedKeys: () => names,
    stamp: authority.channelStamp, threadHybridChannels: k => authority.threadView().threadHybridChannels(k),
    markerKeys: authority.threadMemoryCreatedKeys, setCreated: authority.setThreadMemoryCreated, clearCreated: authority.clearThreadMemoryCreated })
  try {
    memory.readAtStart(); await seal.loadAtStart(memory.journalFacts()); await queue.start(); await memory.activate()
    for (const b of bots) for (const text of b.messages) {
      if ((await queue.accept(b.key, { source: 'interject', sender: 'historical-operator', text })).status !== 'accepted') throw new Error('bridge queue accept failed')
    }
    await queue.stop(); await memory.quiesce()
    const shutdown = await seal.writeShutdown(memory.completedStores())
    if (shutdown.kind !== 'written' && shutdown.kind !== 'skipped') throw new Error('bridge shutdown failed')
  } finally { await queue.stop(); await memory.stop(); await seal.stop(); ids.mockRestore(); random.mockRestore() }
  const manifest: DeliveryUpgradeManifest = { version: 1, producerCommit: DELIVERY_BRIDGE_SOURCE_COMMIT,
    generationHome: home, inputs: { at: AT, initialDelivery: 'omitted', channelDelivery: 'all', nativeSessions: 'runtime-only' }, bots,
    sourceFiles: Object.fromEntries(filesUnder(join(sourceRoot, 'src')).map(f => [`src/${f}`, deliveryUpgradeHash(readFileSync(join(sourceRoot, 'src', f)))])),
    files: Object.fromEntries(filesUnder(tree).map(f => [f, { sha256: deliveryUpgradeHash(readFileSync(join(tree, f))),
      producer: f === 'config.json' ? 'parsePersonaConfigBytes (validated input)'
        : f === 'config.json.last-applied' ? 'initialSharedChannelState/serializeSharedChannelState/createReviewObserver/beginReviewAttempt/commitReview'
          : f.startsWith('state/queue/') ? 'createDeliveryQueue/start/accept/stop'
            : 'createThreadMemory/createThreadMemorySeal/readAtStart/loadAtStart/activate/quiesce/writeShutdown/stop' }])) }
  writeFileSync(under(outputRoot, join(outputRoot, 'manifest.json')), encode(manifest), { flag: 'wx' })
  const { assertNoLeak, writtenFile } = await import('./credentials.ts')
  assertNoLeak({ fixture: writtenFile(tree), manifest: writtenFile(join(outputRoot, 'manifest.json')) })
}

if (import.meta.main) {
  const [command, sourceRoot, outputRoot] = process.argv.slice(2)
  if (command !== 'generate' || !sourceRoot || !outputRoot || !isAbsolute(sourceRoot)) throw new Error('usage: generate ABSOLUTE_EXTRACTED_SOURCE ABSOLUTE_SCRATCH_OUTPUT')
  absentGenerationOutputs(outputRoot)
  const home = under(outputRoot, join(outputRoot, 'producer-home'))
  // Check every output before mkdir or importing historical source, including
  // a dangling HOME/manifest symlink. Existing generator homes are never reused.
  try { lstatSync(home); throw new Error('generation refuses existing HOME') } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  mkdirSync(outputRoot, { recursive: true })
  mkdirSync(home)
  const { runInFakeHome } = await import('./fake-home-subprocess.ts')
  const { assertNoLeak } = await import('./credentials.ts')
  const result = runInFakeHome({ home, stateDir: join(home, 'state'), tools: [], timeoutMs: 30_000,
    modulePath: import.meta.path, call: 'await mod.generateDeliveryUpgrade(input)', input: { sourceRoot, outputRoot, home } })
  assertNoLeak(result)
  if (result.status !== 0 || result.observedHomedir !== home) throw new Error(`bridge generation failed: ${result.stderr}`)
  process.stdout.write(`Generated bridge fixture from ${DELIVERY_BRIDGE_SOURCE_COMMIT}\n`)
}
