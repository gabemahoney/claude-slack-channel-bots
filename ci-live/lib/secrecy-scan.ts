/**
 * secrecy-scan.ts — the closing scan over everything the run wrote on the
 * host side (the results dir, run.log, the container's docker logs): per
 * file, how many token-shaped strings and how many occurrences of a secret
 * value the process knows. Only checked names may appear in the report.
 * An unsafe entry or incomplete read fails the scan without naming it.
 *
 * File access is injected (`ScanFs`), so tests scan an in-memory tree.
 */

import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { countKnownSecrets, countTokenShaped } from './redact.ts'
import { privateBytes } from './guided-files.ts'
import { readStrictNames, UNSAFE_ENTRY_REASON } from './strict-names.ts'

export interface ScanFs {
  /** Check names before descent, including empty directories. */
  listFiles(dir: string, checkName: (path: string) => void): string[]
  readFile(path: string): string
}

export const nodeScanFs: ScanFs = {
  listFiles(dir, checkName) {
    const out: string[] = []
    const walk = (d: string): void => {
      if (!lstatSync(d).isDirectory() || realpathSync.native(d) !== resolve(d)) throw new Error(UNSAFE_ENTRY_REASON)
      const entries = readStrictNames(d)
      if (!entries.ok) throw new Error(entries.reason)
      for (const entry of entries.names.sort()) {
        const path = join(d, entry)
        checkName(path)
        const st = lstatSync(path)
        if (st.isDirectory()) walk(path)
        else if (st.isFile() && st.nlink === 1) out.push(path)
        else throw new Error(UNSAFE_ENTRY_REASON)
      }
    }
    walk(dir)
    return out
  },
  // No-follow, nonblocking open with regular-file and identity checks
  // around the read. A late scan must never follow a link into a login.
  readFile: path => privateBytes(dirname(path), path).toString('latin1'),
}

const UNSAFE_NAME = 'Credential in output name'

export interface ScanCount {
  source: string
  tokenShaped: number
  knownSecrets: number
}

export interface ScanReport {
  counts: ScanCount[]
  total: number
  refusal?: string
}

export function scanText(source: string, text: string, secrets: readonly string[]): ScanCount {
  return { source, tokenShaped: countTokenShaped(text), knownSecrets: countKnownSecrets(text, secrets) }
}

/**
 * What a file read as `nodeScanFs` reads it (latin1: one character per byte)
 * shows of `secrets`: each as it is, and each holding a character past ASCII
 * also as its UTF-8 bytes read that way, the spelling it has there.
 */
export function latin1Spellings(secrets: readonly string[]): string[] {
  const out = new Set(secrets)
  for (const s of secrets) if (/[^\x00-\x7f]/.test(s)) out.add(Buffer.from(s, 'utf-8').toString('latin1'))
  return [...out]
}

/**
 * Scan every file under `dirs` and the extra named texts. `secrets` are the
 * redactor's known forms (`knownSecrets`, every escaped form included); a
 * file is also scanned for their latin1 spellings (`latin1Spellings`).
 */
export function scanOutputs(
  dirs: readonly string[],
  extra: ReadonlyArray<{ source: string; text: string }>,
  secrets: readonly string[],
  fs: ScanFs = nodeScanFs,
): ScanReport {
  const counts: ScanCount[] = []
  const inFiles = latin1Spellings(secrets)
  let refusal: string | undefined
  function checkName(name: string) {
    if (countTokenShaped(name) || countKnownSecrets(name, inFiles)) {
      refusal = UNSAFE_NAME
      throw new Error(UNSAFE_NAME)
    }
  }
  try {
    for (const dir of dirs) {
      checkName(dir)
      for (const file of fs.listFiles(dir, checkName)) {
        checkName(file)
        counts.push(scanText(file, fs.readFile(file), inFiles))
      }
    }
    for (const { source, text } of extra) {
      checkName(source)
      counts.push(scanText(source, text, secrets))
    }
  } catch { refusal ??= UNSAFE_ENTRY_REASON }
  const total = counts.reduce((n, c) => n + c.tokenShaped + c.knownSecrets, 0)
  return refusal ? { counts, total: total + 1, refusal } : { counts, total }
}

/** One line per source with a non-zero count, plus a total. Names and numbers only. */
export function describeScan(report: ScanReport): string[] {
  const lines = report.counts
    .filter((c) => c.tokenShaped + c.knownSecrets > 0)
    .map((c) => `${c.source}: ${c.tokenShaped} token-shaped, ${c.knownSecrets} known-secret`)
  if (report.refusal) lines.push(report.refusal)
  lines.push(`secrecy scan: ${report.counts.length} sources, ${report.total} finding(s)`)
  return lines
}
