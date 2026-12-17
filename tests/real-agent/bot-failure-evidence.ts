/** Test 78 failure snapshots. Importing performs no I/O or native calls. */
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { debugLogRedactor } from './real-debug-log.ts'
import { scrubDiagnosticText } from './ai-failure-diagnostics.ts'

export const BOT_FAILURE_DIRECTORY = 'test-78-fmk-real-codex-bot.sh.evidence'
export const BOT_FAILURE_FILE_BYTES = 1024 * 1024
export const BOT_FAILURE_TOTAL_BYTES = 4 * 1024 * 1024
export const BOT_FAILURE_MAX_FILES = 128
const WITHHELD = '[evidence unavailable or over limit]\n'

/** Complete lines only when bounded: never cut a token then try to redact it.
 * No links, credential files, TLS material, native homes or raw transcripts. */
export async function captureBotFailureEvidence(options: {
  root: string; directory: string; stateDir: string; shimLog: string
  row: (id: string) => Promise<string>; redact: (text: string) => string
}, env: NodeJS.ProcessEnv): Promise<{ files: number; bytes: number; incomplete: boolean }> {
  const root = realpathSync(options.root), destination = resolve(options.directory)
  // The caller supplies a new snapshot, never overlays another leg or follows
  // an existing parent alias. A failed snapshot remains available to the scan.
  if (realpathSync(dirname(destination)) !== dirname(destination)) throw new Error('unsafe-evidence-destination')
  mkdirSync(destination, { mode: 0o700 })
  let files = 0, bytes = 0, visited = 0, incomplete = false
  const debug = debugLogRedactor(env)
  const redact = (text: string) => options.redact(scrubDiagnosticText(text.split('\n').map(debug).join('\n'), env))
  const underRoot = (path: string) => {
    const part = relative(root, path)
    return part !== '' && !part.startsWith('..') && !part.startsWith('/') && realpathSync(path) === path
  }
  const keep = (name: string, text: string) => {
    if (files >= BOT_FAILURE_MAX_FILES || bytes >= BOT_FAILURE_TOTAL_BYTES) { incomplete = true; return }
    text = redact(text)
    const length = Buffer.byteLength(text)
    if (length > BOT_FAILURE_FILE_BYTES || bytes + length > BOT_FAILURE_TOTAL_BYTES) { text = WITHHELD; incomplete = true }
    if (bytes + Buffer.byteLength(text) > BOT_FAILURE_TOTAL_BYTES) return
    const path = join(destination, name)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try { writeFileSync(fd, text) } finally { closeSync(fd) }
    files++; bytes += Buffer.byteLength(text)
  }
  const read = (path: string, log = false) => {
    if (!underRoot(path)) throw new Error()
    const before = lstatSync(path)
    if (!before.isFile() || before.nlink !== 1) throw new Error()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.nlink !== 1) throw new Error()
      if (!log && stat.size > BOT_FAILURE_FILE_BYTES) throw new Error()
      const offset = Math.max(0, stat.size - BOT_FAILURE_FILE_BYTES), buffer = Buffer.alloc(Math.min(stat.size, BOT_FAILURE_FILE_BYTES))
      let length = 0
      while (length < buffer.length) {
        const n = readSync(fd, buffer, length, buffer.length - length, offset + length)
        if (!n) break
        length += n
      }
      const after = lstatSync(path), final = fstatSync(fd)
      if (!after.isFile() || after.dev !== stat.dev || after.ino !== stat.ino || after.nlink !== 1
        || !underRoot(path) || (!log && (length !== stat.size || final.size !== stat.size || final.mtimeMs !== stat.mtimeMs))) throw new Error()
      if (offset) incomplete = true
      let text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))
      // Discard both partial boundary lines, including a growing log's tail.
      if (log) {
        if (offset) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : ''
        if (text && !text.endsWith('\n')) { text = text.slice(0, text.lastIndexOf('\n') + 1); incomplete = true }
      }
      return text
    } finally { closeSync(fd) }
  }
  const copy = (source: string, name: string, log = false) => {
    try {
      // Keep a marker at the original path; do not even open credential/key bytes.
      if (/\.credentials\.json$|\.(?:key|pem|csr|srl)$|\/(?:config\.toml|settings\.json)$/.test(source)) keep(name, '[credential material withheld]\n')
      else keep(name, read(source, log))
    } catch { incomplete = true; keep(name, WITHHELD) }
  }
  // Live rows and the two logs get their budget before the optional Bot tree.
  for (const id of ['cscb_codex78', 'cscb_peer78']) {
    try {
      const text = await options.row(id)
      if (Buffer.byteLength(text) > BOT_FAILURE_FILE_BYTES) throw new Error()
      const value = JSON.parse(text)
      if (value.instance_id !== id) throw new Error()
      keep(`ad-${id}.json`, JSON.stringify(value, (key, item) =>
        /token|secret|password|credential|authorization|cookie/i.test(key) ? '[credential field withheld]' : item) + '\n')
    } catch { incomplete = true; keep(`ad-${id}.json`, '{"unavailable":true}\n') }
  }
  copy(join(options.stateDir, 'server.log'), 'server.log', true)
  copy(options.shimLog, 'agent-director-shim.log', true)
  const walk = (path: string, name: string, depth = 0) => {
    if (++visited > BOT_FAILURE_MAX_FILES || depth > 8 || bytes >= BOT_FAILURE_TOTAL_BYTES) { incomplete = true; return }
    try {
      if (!underRoot(path)) throw new Error()
      const stat = lstatSync(path)
      if (stat.isDirectory()) {
        mkdirSync(join(destination, name), { recursive: true, mode: 0o700 })
        // Generated names are ASCII. Foreign/credential-shaped names never leave scratch.
        for (const entry of readdirSync(path).sort()) {
          // The remote export validator refuses these basenames regardless of
          // contents. Omit the entire entry before inspecting or copying it.
          if (entry === 'auth.json' || entry === '.codex') continue
          if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(entry) || redact(entry) !== entry) { incomplete = true; continue }
          walk(join(path, entry), `${name}/${entry}`, depth + 1)
          if (visited >= BOT_FAILURE_MAX_FILES) { incomplete = true; break }
        }
      } else if (stat.isFile()) copy(path, name, /\.(?:log|out)$/.test(path))
      else throw new Error()
    } catch { incomplete = true }
  }
  walk(join(root, 'codex-bot'), 'codex-bot')
  return { files, bytes, incomplete }
}

if (import.meta.main) {
  try {
    if (!existsSync('/etc/cscb-ci-image')) throw new Error()
    const { codexContainment, under } = await import('./codex-guards.ts')
    const paths = codexContainment(process.env, realpathSync)
    const [directory, stateDir, shimLog] = process.argv.slice(2)
    if (!directory || !stateDir || !shimLog || !under(paths.root, stateDir) || !under(paths.root, shimLog)) throw new Error()
    const pkg = realpathSync(process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots')
    if (!under('/test-repo/node_modules', pkg)) throw new Error()
    const { redactSlackLogText } = await import(join(pkg, 'src/slack-log-redaction.ts'))
    const binary = join(paths.home, '.config/agent-director/bin/agent-director.real')
    if (!under(paths.home, realpathSync(binary))) throw new Error()
    const row = async (id: string) => {
      const child = Bun.spawn([binary, 'get', '--instance-id', id], { stdout: 'pipe', stderr: 'ignore',
        env: { ...process.env, NODE_EXTRA_CA_CERTS: undefined, HTTPS_PROXY: undefined, NO_PROXY: undefined } })
      const timer = setTimeout(() => child.kill(), 10000)
      try {
        const chunks: Uint8Array[] = []; let bytes = 0
        for await (const chunk of child.stdout) {
          bytes += chunk.length
          if (bytes > BOT_FAILURE_FILE_BYTES) { child.kill(); throw new Error() }
          chunks.push(chunk)
        }
        if (await child.exited !== 0) throw new Error()
        return Buffer.concat(chunks).toString('utf8')
      } finally { clearTimeout(timer) }
    }
    const result = await captureBotFailureEvidence({ root: paths.root, directory, stateDir, shimLog, row, redact: redactSlackLogText }, process.env)
    if (result.incomplete) console.error('recorded: codex-bot failure evidence incomplete')
  } catch {
    console.error('recorded: codex-bot failure evidence unavailable'); process.exitCode = 1
  }
}
