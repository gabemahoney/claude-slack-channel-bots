import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, realpathSync, type Stats } from 'node:fs'
import { join, resolve } from 'node:path'

export const UNSAFE_ENTRY_REASON = 'Unsafe or unreadable output entry'

/** Lossy decoding can make two different entries select the same safe file. */
export function readStrictNames(dir: string): { ok: true; names: string[] } | { ok: false; reason: typeof UNSAFE_ENTRY_REASON } {
  try {
    // A leading BOM is part of the filename.
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    const names: string[] = []
    for (const bytes of readdirSync(dir, { encoding: 'buffer' })) {
      const name = decoder.decode(bytes)
      if (!Buffer.from(name).equals(bytes)) return { ok: false, reason: UNSAFE_ENTRY_REASON }
      names.push(name)
    }
    return { ok: true, names }
  } catch { return { ok: false, reason: UNSAFE_ENTRY_REASON } }
}

/** npm writes one basename to stdout. Never select the last of several lines. */
export function packedTarballName(stdout: string): string | null {
  return /^([a-zA-Z0-9_][a-zA-Z0-9._+-]*\.tgz)(?:\r?\n)?$/.exec(stdout)?.[1] ?? null
}

function sameEntry(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

/** Capture the fresh directory before npm runs. A replacement is not ours. */
export function packDirectory(dir: string, expected?: Stats): Stats {
  const st = lstatSync(dir)
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o700
    || realpathSync.native(dir) !== resolve(dir) || (expected && !sameEntry(st, expected))) throw new Error(UNSAFE_ENTRY_REASON)
  return st
}

/** Only the checked descriptor may be read or chmod-ed. Recheck the name
 * and its parent before returning a path for a later bind. */
export function withPackedTarball<T>(dir: string, parent: Stats, name: string, use: (fd: number, st: Stats) => T): T {
  if (packedTarballName(name) !== name) throw new Error(UNSAFE_ENTRY_REASON)
  packDirectory(dir, parent)
  const entries = readStrictNames(dir)
  if (!entries.ok || entries.names.length !== 1 || entries.names[0] !== name) throw new Error(UNSAFE_ENTRY_REASON)
  const path = join(dir, name)
  const before = lstatSync(path)
  if (!before.isFile() || before.nlink !== 1 || before.uid !== parent.uid) throw new Error(UNSAFE_ENTRY_REASON)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const st = fstatSync(fd)
    const verify = () => {
      packDirectory(dir, parent)
      const current = lstatSync(path)
      if (!sameEntry(current, st) || !current.isFile() || current.nlink !== 1 || current.uid !== parent.uid) throw new Error(UNSAFE_ENTRY_REASON)
    }
    if (!sameEntry(before, st) || !st.isFile() || st.nlink !== 1 || st.uid !== parent.uid) throw new Error(UNSAFE_ENTRY_REASON)
    verify()
    const result = use(fd, st)
    verify()
    return result
  } finally { closeSync(fd) }
}
