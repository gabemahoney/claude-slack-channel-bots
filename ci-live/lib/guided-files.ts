/** Bounded, descriptor-checked reads of contained evidence. No real paths are
 * selected on import; callers must supply the private scenario root. */
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { countKnownSecrets, countTokenShaped } from './redact.ts'
import { readStrictNames } from './strict-names.ts'

export function privateBytes(root: string, path: string, limit = 64 * 1024 * 1024): Buffer {
  try {
    const part = relative(root, path)
    if (!part || part === '..' || part.startsWith('../') || isAbsolute(part) || realpathSync(root) !== root || realpathSync(path) !== path) throw new Error()
    const before = lstatSync(path)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid?.() || before.size > limit) throw new Error()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.nlink !== 1 || opened.uid !== before.uid
        || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error()
      const bytes = Buffer.alloc(before.size)
      let offset = 0
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, offset)
        if (!n) throw new Error()
        offset += n
      }
      const after = lstatSync(path), final = fstatSync(fd)
      if (after.isSymbolicLink() || after.nlink !== 1 || after.dev !== before.dev || after.ino !== before.ino
        || final.nlink !== 1 || final.uid !== before.uid || final.size !== before.size || final.mtimeMs !== before.mtimeMs
        || after.size !== before.size || realpathSync(path) !== path) throw new Error()
      return bytes
    } finally { closeSync(fd) }
  } catch { throw new Error('Guided Setup evidence file unavailable or invalid') }
}
export function privateText(root: string, path: string, limit?: number): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(privateBytes(root, path, limit)) }
  catch { throw new Error('Guided Setup evidence file unavailable or invalid') }
}
export function rawViolations(text: string, secrets: readonly string[]): number {
  return countKnownSecrets(text, secrets) + countTokenShaped(text)
    + Number(/"(?:access_token|refresh_token|id_token|OPENAI_API_KEY)"\s*:\s*"[^"\s]+"/i.test(text))
}
/** Scan every regular file except exact private-account inputs and the
 * installed package. Native session/history, tool JSON and SQLite are included.
 * Native aliases (for example Claude's debug/latest) must resolve inside the
 * same root; every canonical target is scanned once. Escapes fail closed. */
export function scanGuidedFiles(root: string, excluded: ReadonlySet<string>, secrets: readonly string[]) {
  let sources = 0, violations = 0
  const seen = new Set<string>()
  function walk(dir: string) {
    if (seen.has(dir)) return
    seen.add(dir)
    const entries = readStrictNames(dir)
    if (!entries.ok) throw new Error(entries.reason)
    for (const name of entries.names) {
      const path = join(dir, name)
      if (rawViolations(relative(root, path), secrets)) throw new Error('Credential in Guided Setup evidence name')
      const st = lstatSync(path)
      if (excluded.has(path)) continue
      if (st.isSymbolicLink()) {
        const target = realpathSync(path), part = relative(root, target)
        if (rawViolations(part, secrets)) throw new Error('Credential in Guided Setup evidence name')
        if (!part || part === '..' || part.startsWith('../') || isAbsolute(part) || excluded.has(target)) throw new Error('Guided Setup evidence contains an unverified alias')
        const targetStat = lstatSync(target)
        if (targetStat.isDirectory()) walk(target)
        else if (targetStat.isFile()) scan(target)
        else throw new Error('Guided Setup evidence contains an unverified alias')
        if (realpathSync(path) !== target || lstatSync(path).ino !== st.ino) throw new Error('Guided Setup evidence alias changed')
        continue
      }
      if (st.isDirectory()) walk(path)
      else if (st.isFile()) scan(path)
    }
  }
  function scan(path: string) {
    if (seen.has(path)) return
    seen.add(path)
    violations += rawViolations(privateBytes(root, path).toString('utf8'), secrets)
    sources++
  }
  walk(root)
  return { complete: true, sources, violations }
}
