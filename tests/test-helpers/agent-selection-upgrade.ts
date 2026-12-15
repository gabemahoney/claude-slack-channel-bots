/** Historical generation is an explicit, isolated command; tests only materialize frozen evidence. */
import { createHash } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { PersonaConfigInput, PersonaInput } from '../../src/config.ts'
import type { ReloadHarness } from './reload-harness.ts'
import { runInFakeHome } from './fake-home-subprocess.ts'
import { isRealHome } from './host-safe-env.ts'
import { assertNoLeak, writtenFile } from './credentials.ts'
import { endedTurn, promptEntry, replyEntry, writeTranscript } from './working-row-panes.ts'

export const AGENT_UPGRADE_REVISIONS = {
  bridge: '1589b218b305941fae4d461164bb1e05cd5791e9',
  '0.19.1': '2246c2ff7c94d4286ec93d7b5136ea6570b0e45c',
} as const
export type UpgradeRelease = keyof typeof AGENT_UPGRADE_REVISIONS
export const AGENT_UPGRADE_FIXTURES = join(import.meta.dir, '../fixtures/agent-selection-upgrade')
const AT = 1_700_000_000_000

/** Filesystem relocation changes inode/mtime, not historical content. Give the
 * historical writer and current reader the same deterministic stat metadata;
 * both still read and hash the actual queue bytes through their production code. */
function portableSealFs(): typeof nodeFs {
  return { ...nodeFs, fstatSync: ((fd: number, options?: { bigint?: boolean }) => {
    const stat = nodeFs.fstatSync(fd, options)
    return Object.assign(stat, { ino: options?.bigint ? 1n : 1, mtimeNs: BigInt(AT) * 1_000_000n })
  }) as typeof nodeFs.fstatSync }
}

export interface HistoricalBot {
  key: string; instanceId: string; sessionId: string; state: 'waiting' | 'ended'
  incarnation: string; threadHybridSince: string; channel: string; root: string
  messages: string[]; storeId: string
}
export interface HistoricalCase {
  commit: string; generationHome: string; bots: HistoricalBot[]
  files: Record<string, { sha256: string; producer: string }>
}
export interface UpgradeManifest { version: 1; cases: Record<UpgradeRelease, HistoricalCase> }
export const readAgentUpgradeManifest = (): UpgradeManifest =>
  JSON.parse(readFileSync(join(AGENT_UPGRADE_FIXTURES, 'manifest.json'), 'utf8'))
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

function filesUnder(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? filesUnder(join(root, entry.name)).map(path => `${entry.name}/${path}`) : [entry.name]).sort()
}
function scratchPath(root: string, path: string): string {
  const rel = relative(realpathSync(root), resolve(path))
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('upgrade path must be strictly inside scratch root')
  return path
}

/** Preserve an exact evidence copy before relocating only the producer's scratch-home prefix.
 * The historical authority stores resolved identity paths even when its source uses ~/.
 * No JSON parser/serializer rewrites the envelope or any journal during this copy. */
export function materializeAgentUpgrade(h: ReloadHarness, release: UpgradeRelease) {
  const metadata = readAgentUpgradeManifest().cases[release]
  const source = join(AGENT_UPGRADE_FIXTURES, release)
  const evidence = join(h.root, 'historical-evidence')
  for (const [file, pin] of Object.entries(metadata.files)) {
    const bytes = readFileSync(join(source, file))
    if (sha256(bytes) !== pin.sha256) throw new Error(`Historical byte pin changed: ${release}/${file}`)
    const saved = scratchPath(h.root, join(evidence, file))
    mkdirSync(dirname(saved), { recursive: true })
    copyFileSync(join(source, file), saved)
    if (file === 'config.json') h.writeConfigBytes(bytes)
    else if (file === 'config.json.last-applied') {
      h.writeRecordBytes(bytes)
      h.writeRecordBytes(bytes.toString('utf8').split(metadata.generationHome).join(h.home))
    } else {
      const dest = scratchPath(h.root, join(h.stateDir, file.slice('state/'.length)))
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(saved, dest)
    }
  }
  const input: PersonaConfigInput = JSON.parse(h.readConfig()!.toString('utf8'))
  const expand = (path: string) => path.startsWith('~/') ? join(h.home, path.slice(2)) : path
  const personas: PersonaInput[] = input.personas.map(p => {
    const expanded = { ...p, credentials_file: expand(p.credentials_file), working_directory: expand(p.working_directory) }
    if (expanded.claude_config_dir !== undefined) expanded.claude_config_dir = expand(expanded.claude_config_dir)
    return expanded
  })
  h.materialize(...personas)
  for (const bot of metadata.bots) {
    const persona = personas.find(p => p.name === bot.key)!
    mkdirSync(persona.claude_config_dir!, { recursive: true })
    const transcript = join(h.home, 'historical-transcripts', `${bot.key}.jsonl`)
    mkdirSync(dirname(transcript), { recursive: true })
    writeTranscript(transcript, [...endedTurn(), promptEntry(`Earlier conversation with ${bot.key}`), replyEntry()])
    h.seedRow(persona, { state: bot.state, sessionId: bot.sessionId, transcriptPath: transcript })
  }
  assertNoLeak({ evidence: writtenFile(evidence), record: writtenFile(h.paths.lastApplied) })
  return { metadata, input, personas, evidence, sealFs: portableSealFs() }
}

/** Adapt only a scratch declaration copy to the delivery setting introduced
 * after these historical Agent-selection fixtures. Preserve Agent omissions. */
export function withAgentUpgradeDelivery<T extends PersonaConfigInput>(config: T): T {
  const current = structuredClone(config)
  current.personas = current.personas.map(persona => {
    if (persona.agent === 'codex') throw new Error('historical upgrade fixture must not contain Codex')
    return { ...persona, agent_delivery: 'typed' }
  })
  return current
}

/** Called only inside runInFakeHome by the generate command below. All value imports
 * of storage/config code resolve against the explicitly extracted historical root. */
export async function generateHistoricalCase(input: { release: UpgradeRelease; sourceRoot: string; outputRoot: string; home: string }): Promise<void> {
  const { release, sourceRoot, outputRoot, home } = input
  const { spyOn } = await import('bun:test')
  const crypto = await import('node:crypto')
  let uuid = 0
  const ids = spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`)
  const random = spyOn(crypto, 'randomBytes').mockImplementation(((size: number) => Buffer.alloc(size, 0x6a)) as typeof crypto.randomBytes)
  const config: typeof import('../../src/config.ts') = await import(join(sourceRoot, 'src/config.ts'))
  const shared: typeof import('../../src/shared-channels.ts') = await import(join(sourceRoot, 'src/shared-channels.ts'))
  const review: typeof import('../../src/reload-review.ts') = await import(join(sourceRoot, 'src/reload-review.ts'))
  const fingerprint: typeof import('../../src/reload-fingerprint.ts') = await import(join(sourceRoot, 'src/reload-fingerprint.ts'))
  const queues: typeof import('../../src/delivery-queue.ts') = await import(join(sourceRoot, 'src/delivery-queue.ts'))
  const threads: typeof import('../../src/thread-memory.ts') = await import(join(sourceRoot, 'src/thread-memory.ts'))
  const seals: typeof import('../../src/thread-memory-seal.ts') = await import(join(sourceRoot, 'src/thread-memory-seal.ts'))
  const tree = scratchPath(outputRoot, join(outputRoot, release))
  if (existsSync(tree)) throw new Error('generation refuses to overwrite an existing case')
  mkdirSync(join(tree, 'state'), { recursive: true })
  const configPath = join(tree, 'config.json'), authorityPath = `${configPath}.last-applied`
  const names = ['alpha', 'bravo']
  const bots: HistoricalBot[] = names.map((key, index) => ({
    key, instanceId: `cscb_${key}`, sessionId: index === 0
      ? '88be7ac0-526f-4810-89c5-00a11a000001' : '39ff7ac0-526f-4810-89c5-00b22b000002',
    state: index === 0 ? 'waiting' : 'ended', incarnation: `historical-incarnation-${index + 1}`,
    threadHybridSince: `historical-thread-${index + 1}`, channel: `CUPGRADE${index + 1}`,
    root: `1700000000.00000${index + 1}`, messages: [`${key} retained first`, `${key} retained second`], storeId: '',
  }))
  const before = { channel_mode: 'strict', resume_enabled: true, personas: bots.map(bot => ({
    name: bot.key, credentials_file: `~/personas/${bot.key}/credentials.json`,
    working_directory: `~/personas/${bot.key}/work`, claude_config_dir: `~/personas/${bot.key}/claude`,
    channels: [{ id: bot.channel, delivery: 'thread_hybrid' }], permission_prompts: bot.channel,
    dm: { enabled: false },
  })) }
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n')
  const initialBytes = encode(before)
  const parsed = config.parsePersonaConfigBytes(initialBytes, configPath, tree, { home })
  let incarnation = 0, since = 0
  const initial = shared.initialSharedChannelState(initialBytes, parsed,
    () => `historical-incarnation-${++incarnation}`, () => `historical-thread-${++since}`)
  writeFileSync(authorityPath, shared.serializeSharedChannelState(initial))
  const authority = shared.createSharedChannelAuthority(authorityPath, initial, { home, now: () => AT,
    incarnation: () => `historical-incarnation-${++incarnation}`, threadHybridSince: () => `historical-thread-${++since}` })
  let finalBytes = initialBytes
  if (release === 'bridge') {
    finalBytes = encode({ ...before, personas: before.personas.map(p => ({ ...p, agent: 'claude' })) })
    const sourceHash = fingerprint.reloadFingerprint(finalBytes, [])
    const observed = review.createReviewObserver()(authority, sourceHash, true, 0, sourceHash)
    if (!observed.review || review.beginReviewAttempt(authority, observed.review).kind !== 'applied' ||
        authority.commitReview(finalBytes, authority.revision, observed.review, authority.declaredAssignments(finalBytes)).kind !== 'applied') {
      throw new Error('historical confirmed application failed')
    }
  }
  writeFileSync(configPath, finalBytes)
  const queue = queues.createDeliveryQueue({ stateDir: join(tree, 'state'), now: () => AT })
  const seal = seals.createThreadMemorySeal({ stateDir: join(tree, 'state'), fs: portableSealFs(),
    queueJournalPath: key => join(tree, 'state/queue', `${key}.jsonl`), appliedKeys: () => names,
    threadHybrid: key => authority.threadView().threadHybridChannels(key).length > 0,
    created: authority.threadMemoryCreated,
  })
  const memory = threads.createThreadMemory({ stateDir: join(tree, 'state'), now: () => AT, seal,
    appliedKeys: () => names, stamp: authority.channelStamp,
    threadHybridChannels: key => authority.threadView().threadHybridChannels(key),
    markerKeys: authority.threadMemoryCreatedKeys, setCreated: authority.setThreadMemoryCreated, clearCreated: authority.clearThreadMemoryCreated,
  })
  try {
    memory.readAtStart()
    const loaded = await seal.loadAtStart(memory.journalFacts())
    if (loaded.kind !== 'written' && loaded.kind !== 'skipped') throw new Error('historical seal start failed')
    await queue.start()
    await memory.activate()
    for (const bot of bots) {
      const saved = await memory.saveJoins(bot.key, [{ channel: bot.channel, root: bot.root, source: 'mention', at: AT,
        stamp: { incarnation: bot.incarnation, threadHybridSince: bot.threadHybridSince } }])
      if (saved.kind !== 'saved') throw new Error('historical Thread Memory write failed')
      bot.storeId = memory.store(bot.key)!.storeId!
      for (const text of bot.messages) {
        if ((await queue.accept(bot.key, { source: 'interject', text, sender: 'historical-operator' })).status !== 'accepted') {
          throw new Error('historical queue acceptance failed')
        }
      }
    }
    await queue.stop(); await memory.quiesce()
    if ((await seal.writeShutdown(memory.completedStores())).kind !== 'written') throw new Error('historical clean shutdown failed')
  } finally {
    await queue.stop(); await memory.stop(); await seal.stop(); ids.mockRestore(); random.mockRestore()
  }
  const manifestPath = join(outputRoot, 'manifest.json')
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { version: 1, cases: {} }
  manifest.cases[release] = { commit: AGENT_UPGRADE_REVISIONS[release], generationHome: home, bots,
    files: Object.fromEntries(filesUnder(tree).map(file => [file, { sha256: sha256(readFileSync(join(tree, file))),
      producer: file === 'config.json' ? 'historical config input, validated by parsePersonaConfigBytes'
        : file === 'config.json.last-applied' ? `shared-channels.ts: initialSharedChannelState/serializeSharedChannelState${release === 'bridge' ? '/commitReview' : ''}/setThreadMemoryCreated`
          : file.startsWith('state/queue/') ? 'delivery-queue.ts: createDeliveryQueue/accept'
            : file === 'state/thread-memory-seal.json' ? 'thread-memory-seal.ts: createThreadMemorySeal/loadAtStart/writeShutdown'
            : 'thread-memory.ts: createThreadMemory/activate/saveJoins',
    }])) }
  writeFileSync(manifestPath, encode(manifest))
  assertNoLeak({ files: writtenFile(tree), manifest: writtenFile(manifestPath) })
}

if (import.meta.main) {
  const [command, release, sourceRoot, outputRoot] = process.argv.slice(2)
  if (command !== 'generate' || !(release! in AGENT_UPGRADE_REVISIONS) || !sourceRoot || !outputRoot ||
      !isAbsolute(sourceRoot) || !isAbsolute(outputRoot) || isRealHome(outputRoot) ||
      resolve(outputRoot).startsWith(resolve(join(import.meta.dir, '../..')) + '/')) {
    throw new Error('usage: generate bridge|0.19.1 ABSOLUTE_EXTRACTED_SOURCE ABSOLUTE_SCRATCH_OUTPUT')
  }
  mkdirSync(outputRoot, { recursive: true })
  const home = join(outputRoot, `home-${release}`)
  mkdirSync(home, { recursive: true })
  const result = runInFakeHome({ home, stateDir: join(home, 'state'), tools: [], timeoutMs: 30_000,
    modulePath: import.meta.path, call: 'await mod.generateHistoricalCase(input)',
    input: { release, sourceRoot, outputRoot, home } })
  assertNoLeak(result)
  if (result.observedHomedir !== home || result.status !== 0) throw new Error(`historical generation failed: ${result.stderr}`)
  process.stdout.write(`Generated ${release} from ${AGENT_UPGRADE_REVISIONS[release as UpgradeRelease]}\n`)
}
