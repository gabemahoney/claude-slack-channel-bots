// Containment helper; reference: tests/real-agent/codex-guards.ts.
/** D1 containment checks. Importing does no I/O; probes are injected. */
import { isAbsolute, relative, resolve } from 'node:path'
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { checkScratchLogin, type LoginRead } from './codex-auth.ts'

export const CODEX_VERSION = '0.179.0'
export const CODEX_NATIVE = `/opt/codex/${CODEX_VERSION}/codex`
export const CODEX_VERIFIER = '/opt/cscb-ci/install-real-codex.sh'
// Expected output of this checkout's verifier. The image's own release
// record alone cannot certify the executable selected by a live launch.
export const CODEX_RELEASE = Object.freeze({
  version: CODEX_VERSION,
  target: 'x86_64-unknown-linux-musl',
  archiveSha256: '415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf',
  executable: `/opt/codex/${CODEX_VERSION}/bin/codex`,
})
export { CODEX_LOGIN_TARGET as CODEX_AUTH_MOUNT } from './codex-auth.ts'
export function under(root: string, path: string): boolean {
  const part = relative(root, path)
  return part !== '' && part !== '..' && !part.startsWith('../') && !isAbsolute(part)
}

/** Expose only structural facts. A replaced private file is legitimate,
 * a replaced home, alias or mounted file is not. */
export function scratchCodexContract(home: string, authPhase: 'absent' | 'active' = 'absent', fsType?: (path: string) => number, observed?: LoginRead) {
  const exists = (path: string) => { try { lstatSync(path); return true } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error } }
  checkScratchLogin(home, authPhase, fsType, observed)
  return { authPhase, privateRegular: authPhase === 'active', scratchConfigPresent: exists(join(home, 'config.toml')), privateHome: true }
}

type ConfigKeys = { readonly allowed: boolean; readonly keyNames: readonly string[]; readonly unknownKeyCount: number }
export type ScratchCodexCheck = ReturnType<typeof scratchCodexContract> & ConfigKeys & { nativeSpawnRecorded: boolean }
const scratchRefusal = () => new Error('scratch Codex auth/config lifecycle contract failed')

/** The names-only checker is loaded from the installed package by the driver.
 * A receipt is created only after a guarded spawn successfully returns. A
 * crash before that receipt is durable fails closed if a config appeared.
 * Receipt bytes bind the native launch to this exact private home inode;
 * neither a config alone nor an incomplete/prepared receipt grants provenance.
 */
export function createScratchCodexLifecycle(options: {
  root: string; home: string; stateDir: string; hostProjection: string | undefined
  checkConfigKeys(text: string | undefined, hostProjection: string | undefined): ConfigKeys
  onCheck?(checkpoint: string, check: ScratchCodexCheck): void
  _fsType?(path: string): number
}) {
  const { root, home, stateDir } = options
  const receipt = join(stateDir, 'codex-native-spawn.json')
  let spawning: string | undefined
  let original: string | undefined
  let recorded: string | undefined
  const exists = (path: string) => {
    try { lstatSync(path); return true }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw scratchRefusal() }
  }
  function directory(path: string) {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700
      || stat.uid !== process.getuid!() || !under(root, path) || realpathSync(path) !== path) throw scratchRefusal()
    return stat
  }
  function readPrivate(path: string, limit: number) {
    const before = lstatSync(path)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid!()
      || (before.mode & 0o022) !== 0 || before.size > limit || !under(root, realpathSync(path))) throw scratchRefusal()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1
        || opened.uid !== before.uid || (opened.mode & 0o022) !== 0 || opened.size > limit) throw scratchRefusal()
      const bytes = Buffer.alloc(limit + 1)
      let length = 0
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, length)
        if (!count) break
        length += count
      }
      const after = lstatSync(path)
      if (length > limit || !after.isFile() || after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino
        || after.nlink !== 1 || !under(root, realpathSync(path))) throw scratchRefusal()
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))
    } finally { closeSync(fd) }
  }
  function identity() {
    if (realpathSync(root) !== root || !lstatSync(root).isDirectory()) throw scratchRefusal()
    const stat = directory(home)
    directory(stateDir)
    const record = { version: 1, native: CODEX_NATIVE, home, device: stat.dev, inode: stat.ino }
    original ??= JSON.stringify(record)
    if (original !== JSON.stringify(record)) throw scratchRefusal()
    return record
  }
  function hasReceipt() {
    const expected = identity()
    if (!exists(receipt)) {
      if (recorded) throw scratchRefusal()
      return false
    }
    const stat = lstatSync(receipt)
    if ((stat.mode & 0o777) !== 0o400) throw scratchRefusal()
    const value = JSON.parse(readPrivate(receipt, 4096))
    if (!value || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...Object.keys(expected), 'instance'].sort())
      || !Object.entries(expected).every(([key, wanted]) => value[key] === wanted)
      || typeof value.instance !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.instance)) throw scratchRefusal()
    // The contained driver stays alive across phases. Only its own
    // completed afterSpawn may establish provenance for this instance.
    if (recorded !== value.instance) throw scratchRefusal()
    return true
  }
  function check(checkpoint = 'prepare', observed?: LoginRead, successfulSpawn = false): ScratchCodexCheck {
    try {
      const nativeSpawnRecorded = hasReceipt()
      const absent = ['prepare', 'inactive', 'cleanup'].includes(checkpoint)
      const contract = scratchCodexContract(home, absent ? 'absent' : 'active', options._fsType, observed)
      if (['prepare', 'inactive', 'activation'].includes(checkpoint) && (nativeSpawnRecorded || contract.scratchConfigPresent)) throw scratchRefusal()
      if (checkpoint === 'idle' && !nativeSpawnRecorded) throw scratchRefusal()
      // Validate the environment projection even when config is absent. Do
      // not open a preexisting config without successful native provenance.
      let keys = options.checkConfigKeys(undefined, options.hostProjection)
      if (contract.scratchConfigPresent) {
        if (!nativeSpawnRecorded && !successfulSpawn) throw scratchRefusal()
        keys = options.checkConfigKeys(readPrivate(join(home, 'config.toml'), 1024 * 1024), options.hostProjection)
      }
      const result = { ...contract, ...keys, nativeSpawnRecorded }
      if (!keys.allowed) throw scratchRefusal()
      identity()
      options.onCheck?.(checkpoint, result)
      return result
    } catch { throw scratchRefusal() }
  }
  return {
    check,
    beforeSpawn(observed?: LoginRead) { spawning = undefined; check('prespawn', observed); spawning = JSON.stringify(identity()) },
    afterSpawn(instance: string, observed?: LoginRead) {
      try {
        if (!spawning || spawning !== JSON.stringify(identity()) || !/^[A-Za-z0-9_-]{1,128}$/.test(instance)) throw scratchRefusal()
        spawning = undefined
        check('postspawn', observed, true)
        if (recorded && recorded !== instance) throw scratchRefusal()
        if (!hasReceipt()) {
          const bytes = Buffer.from(JSON.stringify({ ...identity(), instance }))
          const fd = openSync(receipt, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400)
          try {
            let offset = 0
            while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)
            fsyncSync(fd)
          } finally { closeSync(fd) }
          const parent = openSync(stateDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
          try { fsyncSync(parent) } finally { closeSync(parent) }
          recorded = instance
        }
        return check('postspawn', observed)
      } catch { throw scratchRefusal() }
    },
  }
}

