/** Exact retained npm pack custody, shared by release-pair admission and launch/restart. */
import { createHash } from 'node:crypto'
import { readFileSync, openSync, writeFileSync, fsyncSync, closeSync } from 'node:fs'
import { basename, dirname, isAbsolute } from 'node:path'
import { packDirectory, withPackedTarball } from './strict-names.ts'

/** Once-only public receipts; file and directory are durable before an effect. */
export function writePairReceipt(path: string, value: unknown) {
  const fd = openSync(path, 'wx', 0o600)
  try { writeFileSync(fd, JSON.stringify(value) + '\n'); fsyncSync(fd) } finally { closeSync(fd) }
  const parent = openSync(dirname(path), 'r')
  try { fsyncSync(parent) } finally { closeSync(parent) }
}

export function retainedPack(path: string, digest: string) {
  if (!isAbsolute(path) || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('RELEASE_PACK_BINDING')
  const dir = dirname(path), name = basename(path), parent = packDirectory(dir)
  const read = () => withPackedTarball(dir, parent, name, (fd, stat) => {
    if (stat.size <= 0 || stat.size > 256 * 1024 * 1024) throw new Error('RELEASE_PACK_SIZE')
    const bytes = readFileSync(fd)
    if (bytes.length !== stat.size || createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('RELEASE_PACK_SHA256')
    return { stat, bytes }
  })
  const original = read().stat
  const check = (candidate = path) => {
    if (candidate !== path) throw new Error('RELEASE_PACK_PATH')
    const next = read().stat
    if (next.dev !== original.dev || next.ino !== original.ino || next.ctimeMs !== original.ctimeMs
      || next.size !== original.size) throw new Error('RELEASE_PACK_CUSTODY')
  }
  return { path, sha256: digest, bytes: original.size, check }
}
