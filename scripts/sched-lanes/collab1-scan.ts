/** The sender and merge independently apply their pattern detector to
 * the same names, paths and contents. Neither changes the evidence. */
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { CODEX_LOGIN_TARGET } from '../../ci-live/lib/codex-auth.ts'
import { readStrictNames, UNSAFE_ENTRY_REASON } from '../codex-login.ts'
import { LOGIN_ENTRIES, readCheckedFile } from './context.ts'

const LOGIN_PATH = /^\/[^",\u0000-\u001f\u007f]*\/auth\.json$/

// Only a byte-for-byte round trip may use the exception. In particular,
// duplicate keys and alternative escape spellings must keep the raw scan.
// Insert a separator before the closing quote the detector treats as an
// assignment, preserving every original character of the source and target.
function resultsText(raw: string): string {
  const end = raw.endsWith('\n') ? '\n' : ''
  const results = JSON.parse(raw)
  if (!Array.isArray(results?.shards) || JSON.stringify(results, null, 2) + end !== raw) return raw
  for (const shard of results.shards) {
    const mounts = shard?.inspection?.mounts
    if (!Array.isArray(mounts)) continue
    for (const mount of mounts) {
      if (mount?.target !== CODEX_LOGIN_TARGET || mount.readOnly !== false ||
          typeof mount.source !== 'string' || !LOGIN_PATH.test(mount.source) || Object.keys(mount).length !== 3) continue
      mount.source += '/'
      mount.target += '/'
    }
  }
  return JSON.stringify(results, null, 2) + end
}

const DOCKER_RUN = 'docker run: '
const MOUNT_START = 'type=bind,source='
const MOUNT_END = ',target=' + CODEX_LOGIN_TARGET

function dockerLine(line: string): string {
  const args = JSON.parse(line.slice(DOCKER_RUN.length))
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string') ||
      DOCKER_RUN + JSON.stringify(args) !== line || args[0] !== 'docker' || args[1] !== 'run' || args[2] !== '--detach') return line
  // ci-run emits option/value pairs, then the pinned image and command.
  // Only its final mount and the two bare environment names qualify.
  const i = args.lastIndexOf('--mount')
  if (i < 5 || i % 2 !== 1 || !args[i + 1]?.startsWith(MOUNT_START) || !args[i + 1].endsWith(MOUNT_END) ||
      !LOGIN_PATH.test(args[i + 1].slice(MOUNT_START.length, -MOUNT_END.length)) ||
      args[i + 2] !== '--env' || args[i + 3] !== 'CODEX_TEST_MODEL' ||
      args[i + 4] !== '--env' || args[i + 5] !== 'CODEX_HOST_CONFIG_KEYS' ||
      !/^sha256:[a-f0-9]{64}$/.test(args[i + 6]) || !args[i + 7]) return line
  for (let j = 3; j < i; j += 2) {
    if (!/^--[a-z-]+$/.test(args[j]) || !args[j + 1]) return line
  }
  args[i + 1] += '/'
  args[i + 5] += '/'
  return DOCKER_RUN + JSON.stringify(args)
}

function patternText(path: string, raw: string): string {
  try {
    if (path === 'lane/results.json') return resultsText(raw)
    if (path === 'lane/runner.log') return raw.replace(/^docker run: .*$/gm, dockerLine)
  } catch { /* A malformed record never qualifies for the exception. */ }
  return raw
}

export function evidenceFlagged(root: string, unsafe: (text: string) => boolean, prefix = ''): boolean {
  if (!lstatSync(root).isDirectory()) throw new Error(UNSAFE_ENTRY_REASON)
  const listed = readStrictNames(root)
  if (!listed.ok) throw new Error(listed.reason)
  for (const name of listed.names) {
    const relative = prefix ? prefix + '/' + name : name
    if (LOGIN_ENTRIES.includes(name) || unsafe(name) || (prefix && unsafe(relative))) return true
    const path = join(root, name), st = lstatSync(path)
    if (st.isDirectory()) {
      if (evidenceFlagged(path, unsafe, relative)) return true
    } else if (st.isFile()) {
      if (unsafe(patternText(relative, readCheckedFile(path).toString('utf8')))) return true
    } else throw new Error('Unsafe collab1 evidence entry')
  }
  return false
}
