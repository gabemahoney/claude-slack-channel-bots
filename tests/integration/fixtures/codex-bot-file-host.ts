/** Import-safe handlers. The guarded CLI starts the contained file transport. */
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { connect, type Socket } from 'node:net'

export const FILE_BYTES = 'Test 78 independent attachment content.\n'
export const FILE_NAME = 'codex-bot-fixture.txt'
export const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export interface FileRequestEvidence {
  event: 'download'; path: string; bearer_present: boolean; byte_count: number; sha256: string
  host: 'files.slack.com'; tls: true; at: number
}

/** No request object, header value, query or caller-controlled path is logged. */
export function fileResponse(req: Request, path: string, bytes: Uint8Array, record: (e: FileRequestEvidence) => void): Response {
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.protocol !== 'https:' || url.port || url.pathname !== path || url.search || url.hostname !== 'files.slack.com') return new Response(null, { status: 404 })
  const bearer = /^Bearer\s+\S+$/.test(req.headers.get('authorization') ?? '')
  // No-bearer CA probes test TLS but cannot manufacture download evidence.
  if (!bearer) return new Response(null, { status: 401 })
  record({ event: 'download', path, bearer_present: true, byte_count: bytes.byteLength, sha256: digest(bytes),
    host: 'files.slack.com', tls: true, at: Date.now() })
  return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'text/plain' } })
}

export function verifyDownload(input: {
  path: string; sha256: string; bytes: number; downloads: readonly unknown[]
}): void {
  const refuse = (): never => { throw new Error('file-transfer-evidence-invalid') }
  if (!/^\/cscb-fixture\/[a-f0-9]{32}\/[a-z0-9_-]+\.txt$/.test(input.path)
    || !/^[a-f0-9]{64}$/.test(input.sha256) || !Number.isSafeInteger(input.bytes) || input.bytes <= 0) refuse()
  const keys = ['event', 'path', 'bearer_present', 'byte_count', 'sha256', 'host', 'tls', 'at'].sort().join(',')
  if (input.downloads.length !== 1) refuse()
  const download = input.downloads[0] as FileRequestEvidence
  if (!download || Object.keys(download).sort().join(',') !== keys || download.event !== 'download' || download.path !== input.path
    || download.bearer_present !== true || download.host !== 'files.slack.com' || download.tls !== true
    || download.sha256 !== input.sha256 || download.byte_count !== input.bytes || !Number.isFinite(download.at)) refuse()
}

export interface UploadEvidence {
  sha256: string; bytes: number; uploads: readonly any[]; completions: readonly any[]
  label: string; channel: string; thread: string; filePath: string; since: number; until: number
  reply: { name: string; arguments: string; at: number; resultAt: number; output: any }
}
export function verifyFileTransfer(input: UploadEvidence & { path: string; downloads: readonly unknown[] }) {
  verifyDownload(input); verifyUpload(input)
}

export function verifyUpload(input: UploadEvidence) {
  const refuse = (): never => { throw new Error('upload-evidence-invalid') }
  const { reply } = input
  let args: any
  try { args = JSON.parse(reply.arguments) } catch { refuse() }
  if (!Number.isFinite(input.since) || !Number.isFinite(input.until) || input.since > input.until
    || reply.name !== 'reply' || !(reply.at >= input.since && reply.resultAt >= reply.at && reply.resultAt <= input.until)
    || reply.output?.isError === true || !Array.isArray(reply.output?.content)
    || args?.chat_id !== input.channel || args?.reply_in !== 'thread' || args?.thread_ts !== input.thread
    || args?.text !== 'UPLOAD78-DONE'
    || JSON.stringify(args?.files) !== JSON.stringify([input.filePath])) refuse()
  const uploads = input.uploads.filter(u => u.event === 'upload')
  if (uploads.length !== 1 || uploads[0].sha256 !== input.sha256 || uploads[0].byte_count !== input.bytes
    || typeof uploads[0].file_id !== 'string' || !/^F[A-Z0-9]+$/.test(uploads[0].file_id)
    || !(Date.parse(uploads[0].ts) >= reply.at && Date.parse(uploads[0].ts) <= reply.resultAt)
    || Object.keys(uploads[0]).some(k => !['event', 'seq', 'ts', 'file_id', 'byte_count', 'sha256'].includes(k))) refuse()
  const complete = input.completions.filter(c => c.event === 'api' && c.method === 'files.completeUploadExternal')
  if (complete.length !== 1 || complete[0].answer !== 'ok' || complete[0].label !== input.label || complete[0].channel !== input.channel
    || complete[0].thread_ts !== input.thread || JSON.stringify(complete[0].file_ids) !== JSON.stringify([uploads[0].file_id])
    || !(Date.parse(complete[0].ts) >= Date.parse(uploads[0].ts) && Date.parse(complete[0].ts) <= reply.resultAt)) refuse()
  return complete[0]
}

/** Per-process name routing, without root, host DNS changes, or external
 * egress. CONNECT accepts exactly the production host/default port and its
 * only upstream is this function's loopback TLS listener. Headers and tunnel
 * bytes are never retained. Bun's fetch must still validate the generated CA. */
export async function startFileTransport(options: {
  key: Buffer; cert: Buffer; path: string; bytes: Buffer; record(event: FileRequestEvidence): void
}) {
  const tls = Bun.serve({ hostname: '127.0.0.1', port: 0, tls: { key: options.key, cert: options.cert },
    fetch: req => fileResponse(req, options.path, options.bytes, options.record) })
  const sockets = new Set<Socket>()
  const proxy = createServer({ maxHeaderSize: 2048 }, (_req, res) => { res.writeHead(404); res.end() })
  proxy.on('connection', socket => { sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket)) })
  proxy.on('connect', (request, downstream, head) => {
    if (request.url !== 'files.slack.com:443') { downstream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return }
    const upstream = connect({ host: '127.0.0.1', port: tls.port! })
    sockets.add(upstream); upstream.on('close', () => sockets.delete(upstream))
    upstream.on('error', () => downstream.destroy()); downstream.on('error', () => upstream.destroy())
    downstream.on('close', () => upstream.destroy())
    upstream.on('connect', () => {
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      downstream.pipe(upstream); upstream.pipe(downstream)
    })
  })
  try {
    await new Promise<void>((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve) })
    const address = proxy.address()
    if (!address || typeof address === 'string') throw new Error('file-proxy-unavailable')
    return { proxyUrl: `http://127.0.0.1:${address.port}`, stop() { for (const socket of sockets) socket.destroy(); proxy.close(); tls.stop(true) } }
  } catch { proxy.close(); tls.stop(true); throw new Error('file-proxy-unavailable') }
}

async function main() {
  if (!existsSync('/etc/cscb-ci-image')) throw new Error('image-required')
  const { codexContainment, under } = await import('../../real-agent/codex-guards.ts')
  const paths = codexContainment(process.env, realpathSync)
  const dir = resolve(process.argv[3] ?? '')
  if (!under(paths.root, dir) || lstatSync(dir).isSymbolicLink() || realpathSync(dir) !== dir) throw new Error('scratch-required')
  const manifestPath = join(dir, 'manifest.json')
  if (process.argv[2] === 'seed') {
    writeFileSync(join(dir, FILE_NAME), FILE_BYTES, { mode: 0o600 })
  } else if (process.argv[2] === 'prepare') {
    if (existsSync(manifestPath)) throw new Error('file-host-already-prepared')
    const nonce = randomBytes(16).toString('hex'), path = `/cscb-fixture/${nonce}/${FILE_NAME}`
    const certificate = join(dir, 'server.pem'), key = join(dir, 'server.key'), ca = join(dir, 'ca.pem')
    const commands = [
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=CSCB disposable test CA', '-keyout', join(dir, 'ca.key'), '-out', ca],
      ['req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=files.slack.com', '-keyout', key, '-out', join(dir, 'server.csr')],
      ['x509', '-req', '-in', join(dir, 'server.csr'), '-CA', ca, '-CAkey', join(dir, 'ca.key'), '-CAcreateserial', '-days', '1', '-extfile', join(dir, 'extensions'), '-out', certificate],
    ]
    writeFileSync(join(dir, 'extensions'), 'subjectAltName=DNS:files.slack.com,DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n', { mode: 0o600 })
    for (const args of commands) {
      const child = Bun.spawn(['openssl', ...args], { env: { PATH: process.env.PATH, HOME: paths.home }, stdout: 'ignore', stderr: 'ignore' })
      if (await child.exited !== 0) throw new Error('test-ca-generation-failed')
    }
    writeFileSync(manifestPath, JSON.stringify({ path, ca, certificate, key,
      sha256: digest(FILE_BYTES), byte_count: Buffer.byteLength(FILE_BYTES) }), { mode: 0o600 })
    writeFileSync(join(dir, FILE_NAME), FILE_BYTES, { mode: 0o600 })
  } else if (process.argv[2] === 'cleanup') {
    // scenario.sh has already retired the tracked listener. No global DNS or
    // trust-store mutation exists to undo; scratch cleanup removes CA material.
    return
  } else if (process.argv[2] === 'serve') {
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const bytes = readFileSync(join(dir, FILE_NAME))
    if (digest(bytes) !== m.sha256 || bytes.length !== m.byte_count) throw new Error('file-host-content-changed')
    const server = await startFileTransport({ key: readFileSync(m.key), cert: readFileSync(m.certificate), path: m.path, bytes,
      record: event => appendFileSync(join(dir, 'requests.jsonl'), JSON.stringify(event) + '\n', { mode: 0o600 }) })
    writeFileSync(join(dir, 'ready'), server.proxyUrl, { mode: 0o600 })
    const stop = () => { server.stop(); process.exit(0) }
    process.on('SIGTERM', stop); process.on('SIGINT', stop)
  } else throw new Error('file-host-command-invalid')
}
if (import.meta.main) main().catch(() => {
  console.error('FAIL: codex-bot-file-host contained-transport-unavailable'); process.exitCode = 1
})
