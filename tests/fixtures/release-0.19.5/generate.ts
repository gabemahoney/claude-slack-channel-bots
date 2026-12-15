/**
 * The explicit, one-time generator of this fixture. Tests never run it.
 *
 * It copies 0.19.5's three loader files byte for byte, adopts one
 * configuration with 0.19.5's own writers and confirms one review that adds
 * `busy_send_timing`. Every 0.19.5 module comes from ABSOLUTE_EXTRACTED_SOURCE,
 * an extraction of release commit dd0db000's `src/` (README.md,
 * "Regeneration"); nothing of the current release is imported. Output goes to
 * a new directory: `loader/`, `authority/` and `manifest.json`. The
 * generation home is a fixed path that never exists, so no machine path can
 * enter the record.
 *
 * Usage: bun generate.ts ABSOLUTE_EXTRACTED_SOURCE ABSOLUTE_NEW_OUTPUT_DIR
 *
 * SPDX-License-Identifier: MIT
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

const RELEASE = '0.19.5'
const RELEASE_COMMIT = 'dd0db0001d3d5f242af086d054ce10b5371621d0'
const NPM = {
  name: 'claude-slack-channel-bots',
  version: RELEASE,
  integrity: 'sha512-5R/m+AcnYkScFsK3imNBbgQ1I469l1dc0Ht23MGIMooprG7/seW6LNFwg60b4Ai+e5Otb0sZK4XGlrCd0ckAlw==',
  shasum: 'dd254f87813260656823a57e4f75718facb46557',
  tarballSha256: 'afdc9d85105ce21466f16c46b9ab3538266e145a71365b9b1a043c2d34ab387e',
  fileCount: 184,
}
const HOME = '/nonexistent/cscb-0.19.5-home'
const AT = 1_700_000_000_000
const LOADER_FILES = ['config.ts', 'json-position.ts', 'persona-identity.ts']

const encode = (value: unknown): string => JSON.stringify(value, null, 2) + '\n'
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const gitBlob = (bytes: Uint8Array): string =>
  createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), Buffer.from(bytes)])).digest('hex')

const [sourceRoot, outputRoot] = process.argv.slice(2)
if (!sourceRoot || !outputRoot || !isAbsolute(sourceRoot) || !isAbsolute(outputRoot)) {
  throw new Error('usage: bun generate.ts ABSOLUTE_EXTRACTED_SOURCE ABSOLUTE_NEW_OUTPUT_DIR')
}
if (readFileSync(join(sourceRoot, 'SOURCE_COMMIT'), 'utf8').trim() !== RELEASE_COMMIT) throw new Error('wrong extracted commit')
if (existsSync(HOME)) throw new Error('the generation home must not exist')
try { lstatSync(outputRoot); throw new Error('output exists') } catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
}
mkdirSync(outputRoot)

function filesUnder(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(e => {
    if (e.isSymbolicLink()) throw new Error(`symlink refused: ${join(root, e.name)}`)
    return e.isDirectory() ? filesUnder(join(root, e.name)).map(p => `${e.name}/${p}`) : [e.name]
  }).sort()
}

const releaseSource = join(sourceRoot, 'src')
mkdirSync(join(outputRoot, 'loader'))
for (const file of LOADER_FILES) copyFileSync(join(releaseSource, file), join(outputRoot, 'loader', file))

const bots = [
  { key: 'alpha', channel: 'C0R195ALPHA', agent_delivery: 'typed' },
  { key: 'bravo', channel: 'C0R195BRAVO', agent_delivery: 'busy_send', reviewAdds: { busy_send_timing: 'after_turn' }, extra: { model: 'opus', effort: 'high' } },
  { key: 'charlie', channel: 'C0R195CHARLIE', agent_delivery: 'busy_send', extra: { busy_send_timing: 'next_step', reaction_notices: false } },
] as const
const persona = (b: (typeof bots)[number], reviewed: boolean) => ({
  name: b.key, credentials_file: `~/${b.key}/credentials.json`, working_directory: `~/${b.key}/work`,
  claude_config_dir: '~/.claude', channels: [{ id: b.channel, delivery: 'all' }], permission_prompts: b.channel,
  dm: { enabled: false }, agent_delivery: b.agent_delivery,
  ...('extra' in b ? b.extra : {}), ...(reviewed && 'reviewAdds' in b ? b.reviewAdds : {}),
})

const tree = join(outputRoot, 'authority')
const path = join(tree, 'config.json'), record = `${path}.last-applied`
const config = await import(join(releaseSource, 'config.ts'))
const shared = await import(join(releaseSource, 'shared-channels.ts'))
const review = await import(join(releaseSource, 'reload-review.ts'))
const fingerprint = await import(join(releaseSource, 'reload-fingerprint.ts'))
mkdirSync(tree)
const before = { channel_mode: 'strict', resume_enabled: true, stop_hook_bootstrap: false, personas: bots.map(b => persona(b, false)) }
const initialBytes = Buffer.from(encode(before))
const parsed = config.parsePersonaConfigBytes(initialBytes, path, tree, { home: HOME, env: {} })
let incarnation = 0
const mint = () => `release-0195-incarnation-${++incarnation}`
const initial = shared.initialSharedChannelState(initialBytes, parsed, mint)
writeFileSync(record, shared.serializeSharedChannelState(initial), { flag: 'wx' })
const authority = shared.createSharedChannelAuthority(record, initial, { home: HOME, now: () => AT, incarnation: mint })
const finalBytes = Buffer.from(encode({ ...before, personas: bots.map(b => persona(b, true)) }))
const hash = fingerprint.reloadFingerprint(finalBytes, [])
const observed = review.createReviewObserver()(authority, hash, true, 0, hash)
if (!observed.review) throw new Error('no review observed')
const begun = review.beginReviewAttempt(authority, observed.review)
if (begun.kind !== 'applied') throw new Error(`beginReviewAttempt: ${begun.kind}`)
const committed = authority.commitReview(finalBytes, authority.revision, observed.review, authority.declaredAssignments(finalBytes))
if (committed.kind !== 'applied') throw new Error(`commitReview: ${committed.kind}`)
writeFileSync(path, finalBytes, { flag: 'wx' })

// Self-check with 0.19.5's own reader and loader.
const state = shared.parseSharedChannelState(readFileSync(record), record, { home: HOME })
if (!state) throw new Error('0.19.5 rejects its own record')
const applied = shared.sharedAppliedConfig(state, record, { home: HOME })
const loaded = config.parsePersonaConfigBytes(readFileSync(path), path, tree, { home: HOME, env: {} })
const pick = (p: Record<string, unknown>) => ({ name: p.name, agent_delivery: p.agent_delivery, busy_send_timing: p.busy_send_timing,
  model: p.model, effort: p.effort, reaction_notices: p.reaction_notices })
const incarnations = Object.fromEntries(Object.entries(state.personas as Record<string, { incarnation: string }>).map(([k, v]) => [k, v.incarnation]))
const summary = { revision: authority.revision, applied: applied.personas.map(pick), loaded: loaded.personas.map(pick), incarnations }

const describeFile = (file: string) => {
  const bytes = readFileSync(join(outputRoot, file))
  if (file.startsWith('loader/')) return { from: `src/${file.slice('loader/'.length)}`, sha256: sha256(bytes), gitBlob: gitBlob(bytes), bytes: bytes.length }
  return { sha256: sha256(bytes), bytes: bytes.length, producer: file === 'authority/config.json'
    ? 'parsePersonaConfigBytes validated it; commitReview confirmed it'
    : 'initialSharedChannelState, serializeSharedChannelState, createSharedChannelAuthority, createReviewObserver, beginReviewAttempt, commitReview' }
}
const manifest = {
  version: 1,
  release: RELEASE,
  releaseTag: `v${RELEASE}`,
  releaseCommit: RELEASE_COMMIT,
  npm: NPM,
  generator: { file: 'generate.ts', sha256: sha256(readFileSync(import.meta.path)) },
  generationHome: HOME,
  inputs: { at: AT, channelDelivery: 'all', review: 'bravo adds busy_send_timing after_turn' },
  bots: bots.map(b => {
    const final = persona(b, true) as Record<string, unknown>
    return { key: b.key, channel: b.channel, agent_delivery: b.agent_delivery,
      ...(final.busy_send_timing !== undefined ? { busy_send_timing: final.busy_send_timing } : {}), incarnation: incarnations[b.key] }
  }),
  files: Object.fromEntries(filesUnder(outputRoot).map(file => [file, describeFile(file)])),
  sourceFiles: Object.fromEntries(filesUnder(releaseSource).map(f => [`src/${f}`, sha256(readFileSync(join(releaseSource, f)))])),
}
writeFileSync(join(outputRoot, 'manifest.json'), encode(manifest), { flag: 'wx' })

// No machine path may enter any output.
const forbidden = [tmpdir(), process.env.HOME ?? '', sourceRoot, outputRoot, '/run/', '/tmp/', '/home/'].filter(s => s.length > 1)
const leaks = filesUnder(outputRoot).filter(f => !f.startsWith('loader/')).flatMap(f => {
  const text = readFileSync(join(outputRoot, f), 'utf8')
  return forbidden.filter(s => text.includes(s)).map(s => `${f} contains ${s}`)
})
console.log(JSON.stringify({ summary, files: filesUnder(outputRoot), leaks }, null, 2))
if (leaks.length > 0) process.exit(1)
