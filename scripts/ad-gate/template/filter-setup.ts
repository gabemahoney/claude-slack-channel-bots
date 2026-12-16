// Setup only: older shipped clients drop delivery, so modern candidates are
// spawned through that client's resolved binary. All observations stay on the
// shipped client. Importing this module performs no discovery or launch.
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'
import { isAbsolute } from 'node:path'

export const FILTER_DELIVERY_FLOOR = '0.19.0'
export const FILTER_SPAWN_TIMEOUT_MS = 30_000
export const FILTER_SPAWN_MAX_OUTPUT_BYTES = 1024 * 1024

export interface FilterSpawnParams {
  readonly cwd: string
  readonly agent: 'claude'
  readonly relay_mode: 'on'
  readonly label: readonly string[]
}
export interface FilterSpawnResult { readonly instance_id: string }
export interface FilterSetupClient {
  readonly binaryVersion: string
  readonly binaryPath: string
  spawn(params: FilterSpawnParams): Promise<FilterSpawnResult>
}
/** Injectable child operation; callers observe only the fields the adapter reads. */
export type FilterRunChild = (
  command: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding,
) => Pick<SpawnSyncReturns<string>, 'error' | 'status' | 'stdout'>
export interface FilterSetupOptions {
  readonly timeoutMs?: number
  readonly runChild?: FilterRunChild
}

/** Capability comparison only; the pinned client still owns its minimum-version check. */
export function filterRequiresDelivery(version: string): boolean {
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(version)
  const parts = match?.slice(1).map(Number)
  if (parts === undefined || !parts.every(Number.isSafeInteger)) {
    throw new Error('filter setup: candidate binary version must be plain X.Y.Z')
  }
  const floor = FILTER_DELIVERY_FLOOR.split('.').map(Number)
  for (let i = 0; i < floor.length; i += 1) {
    if (parts[i] !== floor[i]) return parts[i] > floor[i]
  }
  return true
}

/** Parse only a successful, bounded reply; never expose captured child output. */
function spawnThroughBinary(binaryPath: string, params: FilterSpawnParams, timeoutMs: number, runChild: FilterRunChild): unknown {
  if (typeof binaryPath !== 'string' || !isAbsolute(binaryPath)) throw new Error('filter setup: resolved binary path must be absolute')
  let result: ReturnType<FilterRunChild>
  try {
    result = runChild(binaryPath, [
      'spawn', '--cwd', params.cwd, '--agent', params.agent, '--relay-mode', params.relay_mode,
      ...params.label.flatMap(label => ['--label', label]), '--delivery', 'busy_send',
    ], {
      shell: false, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
      timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: FILTER_SPAWN_MAX_OUTPUT_BYTES,
    })
  } catch {
    throw new Error('filter setup: binary spawn could not start')
  }
  if (result.error !== undefined) {
    const code = (result.error as NodeJS.ErrnoException).code
    if (code === 'ETIMEDOUT') throw new Error('filter setup: binary spawn timed out')
    if (code === 'ENOBUFS') throw new Error('filter setup: binary spawn output exceeded its limit')
    throw new Error('filter setup: binary spawn could not start')
  }
  if (result.status === null) throw new Error('filter setup: binary spawn terminated without an exit code')
  if (result.status !== 0) throw new Error(`filter setup: binary spawn exited with status ${result.status}`)
  try { return JSON.parse(result.stdout.toString()) } catch {
    throw new Error('filter setup: binary spawn returned invalid JSON')
  }
}

/** Launch once, never retry a possibly-created row or fall back to a different path. */
export async function spawnFilterRow(client: FilterSetupClient, work: string, options?: FilterSetupOptions): Promise<FilterSpawnResult> {
  const modern = filterRequiresDelivery(client.binaryVersion)
  const timeoutMs = options?.timeoutMs === undefined ? FILTER_SPAWN_TIMEOUT_MS : options.timeoutMs
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('filter setup: spawn timeout must be a positive safe integer')
  const params: FilterSpawnParams = { cwd: work, agent: 'claude', relay_mode: 'on', label: ['service=cscb', 'persona=adgate'] }
  let result: unknown
  if (modern) {
    result = spawnThroughBinary(client.binaryPath, params, timeoutMs, options?.runChild ?? spawnSync)
  } else {
    try { result = await client.spawn(params) } catch {
      throw new Error('filter setup: client spawn failed')
    }
  }
  const id = result !== null && typeof result === 'object' && !Array.isArray(result)
    ? (result as Record<string, unknown>).instance_id : undefined
  if (typeof id !== 'string' || id.trim().length === 0) throw new Error('filter setup: spawn returned no nonempty instance_id')
  return { instance_id: id }
}
