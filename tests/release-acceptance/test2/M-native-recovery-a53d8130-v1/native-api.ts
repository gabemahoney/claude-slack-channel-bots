/** Exact original API composition. Imports only built-ins until main admission. */
import { createHash } from 'node:crypto'
import { constants, openSync, fstatSync, readFileSync, closeSync, readSync, writeSync, lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
export const MODEL = 'gpt-6.1-sol'
export const TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
export const SOURCE = '/home/horde/projects/claude-slack-channel-bots-project/claude-slack-channel-bots-main'
export const ROOT = dirname(new URL(import.meta.url).pathname)
type Answer = { code: number; text: string }
type Transfer = { call(argv: string[], input?: Uint8Array): Promise<Answer> }
export function need(ok: unknown): asserts ok { if (!ok) throw new Error('native bridge refused; no retry') }
export function word(s: string): string { return `'${s.replaceAll("'", "'\\''")}'` }
export function sha(s: string | Uint8Array): string { return createHash('sha256').update(s).digest('hex') }
export function original(remote: string): { runner: string; launch: string } {
  need(new RegExp(`^cscb-sched-lanes/${COMMIT}-[a-f0-9]{16}$`).test(remote))
  const runner = `umask 022; export PATH="$HOME/.local/bin:$PATH"; exec bun "$HOME/${remote}/kit/scripts/sched-lanes/collab1-remote.ts" "$HOME/${remote}" ${COMMIT} ${MODEL} scripts/ci-run.ts "$(date -u +%Y%m%dt%H%M%Sz)-slcodex1"`
  return { runner, launch: `chmod -R u=rwX,go=rX ${word(remote + '/kit')} && (umask 077; nohup bash -lc ${word(runner)} >${word(remote + '/launch.log')} 2>&1 </dev/null &)` }
}
export function bridged(remote: string, command: string, prologue: string): string {
  const expected = original(remote)
  need(command === expected.launch && expected.runner.split('exec bun ').length === 2)
  // The original shell still expands the same original date expression ONCE.
  const runner = expected.runner.replace('exec bun ', `exec python3 -I -S -B -c ${word(prologue)} bun `)
  return `chmod -R u=rwX,go=rX ${word(remote + '/kit')} && (umask 077; nohup bash -lc ${word(runner)} 3>&1 4<&0 >${word(remote + '/launch.log')} 2>&1 </dev/null &)`
}
export type BridgeDeps = {
  state(): { commit: string; remote: string; phase: string; treeHash: string }
  prologue: string
  handshake(argv: string[], remote: string): Promise<Answer>
}
export function makeTransfer(plain: Transfer, deps: BridgeDeps): Transfer {
  let launched = false
  return { async call(argv, input) {
    if (argv[0] === 'ssh' && argv[1] === 'gmahoney-test2' && argv.length === 3 && argv[2]!.startsWith('chmod -R ')) {
      need(!launched && input === undefined)
      const state = deps.state()
      need(state.commit === COMMIT && state.phase === 'starting' && /^[a-f0-9]{64}$/.test(state.treeHash))
      const changed = bridged(state.remote, argv[2]!, deps.prologue)
      launched = true // a lost reply NEVER permits another dispatch
      return deps.handshake([argv[0]!, argv[1]!, changed], state.remote)
    }
    return plain.call(argv, input) // original archive/SCP/scan/collect untouched
  } }
}
export async function runAPI(api: { operatorTransport(): Transfer; runCollabPart(args: string[], transfer: Transfer, source: string): Promise<number> }, output: string, deps: BridgeDeps): Promise<number> {
  return api.runCollabPart([COMMIT, '--output', output], makeTransfer(api.operatorTransport(), deps), SOURCE)
}
function checked(path: string, bound = 1048576, tool = false): Uint8Array {
  need(realpathSync(path) === path)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const st = fstatSync(fd)
    need(st.isFile() && (tool ? st.nlink >= 1 : st.nlink === 1) && (st.uid === process.getuid!() || tool && st.uid === 0) && st.size <= bound && !(st.mode & 0o022))
    const raw = readFileSync(fd), after = fstatSync(fd), named = lstatSync(path)
    need(raw.length <= bound && st.ino === after.ino && st.dev === after.dev && st.ino === named.ino && st.dev === named.dev && st.mtimeMs === after.mtimeMs && st.ctimeMs === after.ctimeMs)
    return raw
  } finally { closeSync(fd) }
}
export function publish(line: string): string {
  need(Buffer.byteLength(line) <= 8192 && line.endsWith('\n') && line.split('\n').length === 2)
  need(writeSync(3, line) === Buffer.byteLength(line))
  const response = Buffer.alloc(128), count = readSync(4, response, 0, response.length, null)
  const ack = response.subarray(0, count).toString()
  need(ack === `GO ${sha(line)}\n`)
  return ack
}
export async function handshake(child: { stdout: ReadableStream<Uint8Array>; stdin: { write(data: string): unknown; end(): unknown }; exited: Promise<number> }, remote: string, send = publish): Promise<Answer> {
  const reader = child.stdout.getReader(); let buffer = '', saw = false
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += new TextDecoder('utf-8', { fatal: true }).decode(chunk.value)
      need(Buffer.byteLength(buffer) <= 8192)
      const at = buffer.indexOf('\n')
      if (at >= 0) {
        need(!saw && at === buffer.length - 1)
        const frame = JSON.parse(buffer)
        need(frame.type === 'remote-exec-ready' && frame.root === '/home/horde/' + remote)
        const ack = send(buffer) // parent writes/fsyncs identity BEFORE returning GO
        child.stdin.write(ack); child.stdin.end(); saw = true; buffer = ''
      }
    }
    need(saw && buffer === '' && await child.exited === 0)
    return { code: 0, text: '' }
  } finally { reader.releaseLock() }
}
export async function main(args: string[]): Promise<number> {
  need(args.length === 2 && /^[a-f0-9]{64}$/.test(args[1]!))
  const bindingRaw = checked(args[0]!), binding = JSON.parse(new TextDecoder().decode(bindingRaw))
  need(sha(bindingRaw) === args[1] && binding.accepted === true)
  const nativeRaw = checked(binding.native.path), authorityRaw = checked(binding.authority.path)
  need(sha(nativeRaw) === binding.native.sha256 && sha(authorityRaw) === binding.authority.sha256)
  const native = JSON.parse(new TextDecoder().decode(nativeRaw)), authority = JSON.parse(new TextDecoder().decode(authorityRaw))
  need(native.accepted === true && authority.accepted === true && native.commit === COMMIT && native.source === SOURCE)
  need(Date.now() >= Date.parse('2026-12-25T17:30:00Z') && Date.now() < Date.parse('2026-12-26T20:00:00Z'))
  // Repeat committed-byte and runtime checks immediately before Source import.
  const mapRaw = checked(join(ROOT, '../M-native-a53d8130-v2/source-inputs.json'))
  need(sha(mapRaw) === binding.source_map_sha256)
  const map = JSON.parse(new TextDecoder().decode(mapRaw))
  need(map.commit === COMMIT && map.tree === TREE && Object.keys(map.files).length === 1655)
  for (const [relative, expected] of Object.entries(map.files) as [string, { bytes: number; sha256: string; mode: string }][]) {
    need(!relative.startsWith('/') && !relative.split('/').some(s => s === '..' || s === '.git'))
    const path = join(SOURCE, relative), raw = checked(path, expected.bytes)
    need(raw.length === expected.bytes && sha(raw) === expected.sha256 && Boolean(lstatSync(path).mode & 0o111) === (expected.mode === '100755'))
  }
  const runtime = native.bindings.bun
  need(realpathSync(process.execPath) === runtime.path && sha(checked(runtime.path, 134217728, true)) === runtime.sha256)
  need(Date.now() < Date.parse('2026-12-26T20:00:00Z') && sha(checked(args[0]!)) === args[1] && sha(checked(binding.native.path)) === binding.native.sha256 && sha(checked(binding.authority.path)) === binding.authority.sha256)
  const api = await import(pathToFileURL(join(SOURCE, 'scripts/sched-lanes/collab1-part.ts')).href)
  const context = await import(pathToFileURL(join(SOURCE, 'scripts/sched-lanes/context.ts')).href)
  const prologue = new TextDecoder().decode(checked(join(ROOT, 'exec-prologue.py')))
  return runAPI(api, native.output, {
    prologue,
    state: () => JSON.parse(new TextDecoder().decode(checked(join(native.output, 'collab1-state.json')))),
    handshake: async (argv, remote) => {
      // Exactly original operatorTransport's environment construction. No PATH
      // shim or persistent configuration/credential alteration is involved.
      const child = Bun.spawn([native.bindings.ssh.path, '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no', '-o', 'ForwardAgent=no', '-o', 'ConnectionAttempts=1', '-o', 'ConnectTimeout=10', ...argv.slice(1)], { env: { ...context.preparationEnv(process.env.HOME!), SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([handshake(child, remote), new Promise<never>((_, reject) => { timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('handshake uncertain; no retry')) }, 90000) })])
      } finally { if (timer) clearTimeout(timer) }
    },
  })
}
if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)) }
  catch { process.stderr.write('NATIVE BRIDGE UNCERTAIN/REFUSED; preserve custody, no retry.\n'); process.exitCode = 78 }
}
