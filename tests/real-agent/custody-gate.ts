/** Explicit native MCP tool barrier. Importing performs no I/O. */
import { existsSync, linkSync, readFileSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export type GateName = 'seed' | 'head'
// Below the observed >176s tool ceiling and 30-minute stdio idle ceiling.
export const CUSTODY_GATE_TIMEOUT_MS = 170_000
// Successful phases must release with ten seconds left on the tool cap.
export const CUSTODY_GATE_RELEASE_WINDOW_MS = 160_000
export function gatePaths(directory: string, gate: GateName) {
  if (gate !== 'seed' && gate !== 'head') throw new Error('invalid native gate')
  return { entered: join(directory, gate + '-entered.json'), release: join(directory, gate + '-release.json'),
    ended: join(directory, gate + '-ended.json') }
}
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const create = (path: string, value: unknown) => {
  const temporary = path + '.' + randomUUID()
  writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
  try { linkSync(temporary, path) } finally { unlinkSync(temporary) }
}

/** A release names the specific entered call. No early release or repeated call
 * can look like a held native tool. Files only coordinate this test tool;
 * neither side writes AD state, hooks, queue records or native transcripts.
 */
export function releaseGate(directory: string, gate: GateName, nonce: string, now = Date.now()) {
  const paths = gatePaths(directory, gate), entered = read(paths.entered)
  if (entered.gate !== gate || entered.nonce !== nonce || !Number.isFinite(entered.at) || entered.at > now
    || now - entered.at >= CUSTODY_GATE_RELEASE_WINDOW_MS
    || existsSync(paths.ended)) throw new Error('native gate release lacks its pending call')
  create(paths.release, { gate, nonce, entered_at: entered.at, at: now })
}

export async function holdGate(directory: string, gate: GateName, nonce: string, signal: AbortSignal) {
  if (!/^[a-f0-9-]{36}$/.test(nonce)) throw new Error('invalid native gate nonce')
  signal.throwIfAborted()
  const paths = gatePaths(directory, gate)
  if (existsSync(paths.release) || existsSync(paths.ended)) throw new Error('native gate was already released')
  const entered = { gate, nonce, at: Date.now() }
  create(paths.entered, entered)
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const observer = watch(directory, () => inspect())
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        observer.close(); signal.removeEventListener('abort', abort)
        error ? reject(error) : resolve()
      }
      const abort = () => finish(new Error('native gate cancelled'))
      const inspect = () => {
        if (!existsSync(paths.release)) return
        try {
          const release = read(paths.release)
          if (release.gate !== gate || release.nonce !== nonce || release.entered_at !== entered.at
            || !Number.isFinite(release.at) || release.at < entered.at) throw new Error('foreign native gate release')
          finish()
        } catch { finish(new Error('invalid native gate release')) }
      }
      observer.on('error', () => finish(new Error('native gate observation failed')))
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      else inspect() // read after watch registration closes the release race
    })
    create(paths.ended, { ...entered, ended_at: Date.now(), outcome: 'released' })
  } catch (error) {
    create(paths.ended, { ...entered, ended_at: Date.now(), outcome: 'failed' })
    throw error
  }
}
