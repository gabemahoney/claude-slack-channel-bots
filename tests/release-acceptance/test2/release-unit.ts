/** Owned local Docker execution of the canonical Unit role. No scheduler authority. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hostname } from 'node:os'
import { digest, requirePair, type PairBinding } from '../../../ci-live/lib/release-pair.ts'
import { writePairReceipt } from '../../../ci-live/lib/retained-pack.ts'
import { privateBytes, privateText } from '../../../ci-live/lib/guided-files.ts'

export interface UnitOwner { run: string; name: string; kind: 'unit'; id?: string }
export interface UnitIO {
  command(phase: string, argv: string[], cleanup?: boolean): Promise<{ code: number; stdout: string }>
  inspect(kind: 'container' | 'image', ref: string): Promise<any>
  admit(): void
}
const ID = /^[a-f0-9]{64}$/
const IMAGE = /^sha256:[a-f0-9]{64}$/
// Canonical full C's Unit PID budget; the local role keeps the same capacity.
export const LOCAL_UNIT_PIDS_LIMIT = '4096'

export function requireUnitOwner(row: any, owner: UnitOwner) {
  requirePair(ID.test(row?.Id ?? '') && (!owner.id || row.Id === owner.id)
    && row.Name === '/' + owner.name && row.Config?.Labels?.['cscb-release-pair'] === owner.run
    && row.Config?.Labels?.['cscb-unit'] === '1' && typeof row.State?.Running === 'boolean', 'PAIR_LOCAL_UNIT_OWNER')
  return row as { Id: string; State: { Running: boolean; ExitCode: number } }
}

export async function findOwnedUnit(owner: UnitOwner, io: UnitIO, phase: string) {
  requirePair(/^cscb-ci-unit-[a-z0-9-]{8,80}$/.test(owner.name), 'PAIR_LOCAL_UNIT_NAME')
  const found = await io.command(phase, ['/usr/bin/docker', 'ps', '-a', '--no-trunc', '--filter',
    `name=^/${owner.name}$`, '--format', '{{.ID}}'], true)
  requirePair(found.code === 0, 'PAIR_LOCAL_UNIT_LOOKUP')
  const id = found.stdout.trim()
  if (!id) return undefined
  requirePair(ID.test(id) && (!owner.id || owner.id === id), 'PAIR_LOCAL_UNIT_ID')
  return requireUnitOwner(await io.inspect('container', id), owner)
}

/** Also used by recorded-only recovery after a lost create/start or wrapper exit.
 * Docker stop applies TERM/grace/KILL to the container; wait joins it before rm.
 */
export async function retireLocalUnit(owner: UnitOwner, io: UnitIO) {
  let row = await findOwnedUnit(owner, io, 'cleanup-find')
  if (!row) return { name: owner.name, state: 'absent' }
  owner = { ...owner, id: row.Id }
  if (row.State.Running) {
    await io.command('cleanup-stop', ['/usr/bin/docker', 'stop', '-t', '30', row.Id], true)
    row = requireUnitOwner(await io.inspect('container', row.Id), owner)
    if (row.State.Running) {
      requirePair((await io.command('cleanup-kill', ['/usr/bin/docker', 'kill', row.Id], true)).code === 0, 'PAIR_LOCAL_UNIT_KILL')
    }
  }
  requirePair((await io.command('cleanup-wait', ['/usr/bin/docker', 'wait', row.Id], true)).code === 0, 'PAIR_LOCAL_UNIT_JOIN')
  row = requireUnitOwner(await io.inspect('container', row.Id), owner)
  requirePair(!row.State.Running, 'PAIR_LOCAL_UNIT_NOT_DRAINED')
  requirePair((await io.command('cleanup-rm', ['/usr/bin/docker', 'rm', row.Id], true)).code === 0, 'PAIR_LOCAL_UNIT_REMOVE')
  requirePair(!await findOwnedUnit(owner, io, 'cleanup-confirm'), 'PAIR_LOCAL_UNIT_NOT_REMOVED')
  return { name: owner.name, id: row.Id, state: 'removed' }
}

export async function runLocalUnit(binding: PairBinding, root: string, evidence: string, io: UnitIO) {
  const attempt = join(dirname(evidence), 'local-unit')
  const owner: UnitOwner = { run: binding.run, name: 'cscb-ci-unit-' + binding.run, kind: 'unit' }
  const command = async (phase: string, argv: string[]) => {
    io.admit()
    requirePair((await io.command(phase, argv)).code === 0, 'PAIR_LOCAL_UNIT_COMMAND:' + phase)
  }
  await command('prepare', ['/usr/bin/python3', '-I', '-S', '-B', join(root, 'tests/release-acceptance/test2/release-unit.py'),
    root, join(dirname(evidence), 'binding.json'), attempt])
  const prepared = JSON.parse(privateText(attempt, join(attempt, 'local-prepared.json')))
  requirePair(prepared.classification === 'LOCAL_TEST2' && prepared.schedulerAuthority === false
    && prepared.run === binding.run && Object.keys(prepared.release).length === Object.keys(binding.release).length
    && Object.entries(binding.release).every(([key, value]) => prepared.release[key] === value)
    && prepared.context === join(attempt, 'local-context'), 'PAIR_LOCAL_UNIT_CONTEXT')
  const seal = privateText(attempt, join(attempt, 'local-context-seal.json'))
  requirePair(digest(seal) === prepared.contextSeal, 'PAIR_LOCAL_UNIT_CONTEXT_SEAL')
  writePairReceipt(join(evidence, 'unit-context.json'), prepared)
  writeFileSync(join(evidence, 'unit-context-seal.json'), seal, { flag: 'wx', mode: 0o600 })
  for (const [from, to] of [['context-seal.json', 'unit-canonical-context-seal.json'], ['prepared.json', 'unit-canonical-prepared.json']]) {
    writeFileSync(join(evidence, to!), privateBytes(join(attempt, 'canonical-input'), join(attempt, 'canonical-input', from!)), { flag: 'wx', mode: 0o600 })
  }
  for (const [from, to] of [[join(attempt, 'canonical-input/context/Dockerfile'), 'unit-canonical-Dockerfile'],
    [join(prepared.context, 'Dockerfile'), 'unit-local-Dockerfile']]) {
    writeFileSync(join(evidence, to!), privateBytes(attempt, from!, 16 * 1024 ** 2), { flag: 'wx', mode: 0o600 })
  }
  const imageFile = join(attempt, 'image.id')
  let image: string | undefined, container: string | undefined, cleanup: unknown
  try {
    await command('build', ['/usr/bin/docker', 'build', '--memory', '12g', '--memory-swap', '12g', '--cpu-period', '100000', '--cpu-quota', '400000',
      '--label', 'cscb-unit=1', '--label', 'cscb-release-pair=' + binding.run, '--iidfile', imageFile, prepared.context])
    image = privateText(attempt, imageFile).trim()
    requirePair(IMAGE.test(image), 'PAIR_LOCAL_UNIT_IMAGE')
    const imageRow = await io.inspect('image', image)
    requirePair(imageRow.Id === image && imageRow.Config?.Labels?.['cscb-release-pair'] === binding.run
      && imageRow.Config?.Labels?.['cscb-unit'] === '1', 'PAIR_LOCAL_UNIT_IMAGE_OWNER')
    writePairReceipt(join(evidence, 'unit-image.json'), { run: binding.run, id: image, contextSeal: prepared.contextSeal })
    // Durable registration PRECEDES create. No secret env, mounts, scheduler job
    // or daemon selector is passed. Lost calls are recovery-only, never retried.
    writePairReceipt(join(evidence, `recovery-container-${owner.name}.json`), owner)
    await command('create', ['/usr/bin/docker', 'create', '--name', owner.name, '--label', 'cscb-unit=1',
      '--label', 'cscb-release-pair=' + binding.run, '--cpus', '4', '--memory', '12g', '--memory-swap', '12g', '--pids-limit', LOCAL_UNIT_PIDS_LIMIT,
      '--network', 'none', '--init', image, 'all'])
    const row = requireUnitOwner(await io.inspect('container', owner.name), owner)
    container = owner.id = row.Id
    writePairReceipt(join(evidence, 'unit-container.json'), { ...owner, image, contextSeal: prepared.contextSeal })
    writePairReceipt(join(evidence, 'unit-start.intent.json'), { ...owner, automaticRetry: false })
    io.admit()
    const attached = await io.command('attach', ['/usr/bin/docker', 'start', '--attach', container])
    const ended = requireUnitOwner(await io.inspect('container', container), owner)
    requirePair(!ended.State.Running, 'PAIR_LOCAL_UNIT_STILL_RUNNING')
    await command('join', ['/usr/bin/docker', 'wait', container])
    const output = join(attempt, 'output'); mkdirSync(output, { mode: 0o700 })
    await command('export', ['/usr/bin/docker', 'cp', container + ':/out/.', output])
    for (const name of ['unit', 'typecheck', 'mock-guard']) {
      for (const suffix of ['.intent.json', '.exit.json', '.log']) {
        // Raw suite artifacts retain the established 1-GiB log budget. JSON
        // receipts use privateText's small bound and are parsed before export.
        const path = join(output, name + suffix)
        const raw = privateBytes(output, path, suffix === '.log' ? 1024 ** 3 : 16 * 1024 ** 2)
        if (suffix.endsWith('.json')) JSON.parse(raw.toString())
        writeFileSync(join(evidence, name + suffix), raw, { flag: 'wx', mode: 0o600 })
      }
    }
    const xml = privateBytes(output, join(output, 'unit.xml'), 1024 ** 3)
    writeFileSync(join(evidence, 'unit.xml'), xml, { flag: 'wx', mode: 0o600 })
    writeFileSync(join(evidence, 'unit-build-provenance.json'), privateBytes(output, join(output, 'm-bootstrap-provenance.json'), 16 * 1024 ** 2),
      { flag: 'wx', mode: 0o600 })
    requirePair(attached.code === 0 && ended.State.ExitCode === 0, 'PAIR_LOCAL_UNIT_EXIT')
  } finally {
    // If create was refused or its response was lost, the registered exact name
    // is still checked, and foreign ownership fails closed before any stop.
    cleanup = await retireLocalUnit(owner, io)
    writePairReceipt(join(evidence, 'unit-cleanup.json'), { run: binding.run, container: cleanup })
    if (image) {
      requirePair((await io.command('cleanup-image', ['/usr/bin/docker', 'image', 'rm', image], true)).code === 0, 'PAIR_LOCAL_UNIT_IMAGE_REMOVE')
    }
  }
  const provenance = { classification: 'LOCAL_TEST2', schedulerAuthority: false, host: hostname().split('.')[0],
    run: binding.run, release: binding.release, imageId: image, containerId: container, containerName: owner.name,
    contextSeal: prepared.contextSeal, canonicalContextSeal: prepared.canonicalContextSeal,
    network: 'none', cleanup, complete: true }
  writePairReceipt(join(evidence, 'unit-provenance.json'), provenance)
  return provenance
}
