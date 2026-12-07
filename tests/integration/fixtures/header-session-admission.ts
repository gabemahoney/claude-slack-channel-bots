/** Test 29's final, no-model MCP admission leg. Never opens GET SSE or supplies roots.
 * Args: root endpoint log alpha-key alpha-name alpha-cwd alpha-sessions
 *       bravo-key bravo-name bravo-cwd bravo-sessions result-file
 * Session inputs are snapshots of the existing stub clients' observations.
 * All reads/writes except installed package/SDK loads stay under root. The
 * caller has drained delivery and disabled automatic restarts before this leg.
 */
import { existsSync, lstatSync, realpathSync, readdirSync, openSync, closeSync, fstatSync, readSync, writeSync, constants } from 'node:fs'
import { dirname, basename, join, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: header-session-admission: refused outside the CI image')
  process.exit(2)
}

let step = 'arguments'
function requireFact(value: unknown): asserts value {
  if (!value) throw new Error('header admission assertion failed')
}

function isUnknownSessionReply(status: number, contentType: string, messages: unknown[]): boolean {
  return status === 404 && contentType.split(';', 1)[0]!.trim().toLowerCase() === 'application/json' &&
    isDeepStrictEqual(messages, [{ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }])
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  requireFact(args.length === 12)
  const [rootArg, endpoint, logArg, aKey, aName, aCwd, aSessions, bKey, bName, bCwd, bSessions, resultArg] = args as string[]
  const root = realpathSync(rootArg!)
  requireFact(root === resolve(rootArg!) && /^\/tmp\/test-29-invited-channels\.[^/]+$/.test(root))
  requireFact(root === realpathSync(process.env.SCENARIO_ROOT ?? ''))
  const url = new URL(endpoint!)
  requireFact(url.protocol === 'http:' && url.hostname === '127.0.0.1' && Number(url.port) > 0 && url.port === process.env.SCENARIO_PORT &&
    url.pathname === '/mcp' && !url.username && !url.password && !url.search && !url.hash)
  function scratchPath(path: string, directory = false): string {
    requireFact(resolve(path).startsWith(root + sep))
    requireFact(realpathSync(directory ? path : dirname(path)).startsWith(root + sep))
    if (existsSync(path)) {
      const st = lstatSync(path)
      requireFact(!st.isSymbolicLink() && (directory ? st.isDirectory() : st.isFile()))
    } else requireFact(!directory)
    return path
  }
  function read(path: string): { text: string; bytes: Buffer; inode: string; size: number } {
    const fd = openSync(scratchPath(path), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    try {
      const st = fstatSync(fd)
      requireFact(st.isFile() && st.size <= 64 * 1024 * 1024)
      const bytes = Buffer.alloc(st.size)
      requireFact(readSync(fd, bytes, 0, bytes.length, 0) === bytes.length)
      return { text: bytes.toString('utf8'), bytes, inode: `${st.dev}:${st.ino}`, size: st.size }
    } finally { closeSync(fd) }
  }
  const log = scratchPath(logArg!)
  const output = scratchPath(resultArg!)
  requireFact(!existsSync(output))
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  step = 'package-load'
  const { MCP_PERSONA_HEADER } = await import(join(pkg, 'src/codex-launch-args.ts'))
  const { PERSONA_KEY_RE, renderPersonaRef } = await import(join(pkg, 'src/persona-identity.ts'))
  const { sessionHeaderUnmatchedLine, channelDeliveryValueRefusal } = await import(join(pkg, 'src/registry.ts'))
  const { SET_CHANNEL_DELIVERY_TOOL } = await import(join(pkg, 'src/channel-delivery.ts'))
  const { LATEST_PROTOCOL_VERSION, JSONRPCMessageSchema, InitializeResultSchema, CallToolResultSchema } =
    await import(Bun.resolveSync('@modelcontextprotocol/sdk/types.js', join(pkg, 'src')))
  function persona(key: string, name: string, cwd: string, observations: string) {
    requireFact(PERSONA_KEY_RE.test(key))
    const rows = read(observations).text.trim().split('\n').map(line => JSON.parse(line))
    const id = rows.filter(row => row.event === 'connected').at(-1)?.session_id
    requireFact(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
    return { key, name, cwd: realpathSync(scratchPath(cwd, true)), id }
  }
  const alpha = persona(aKey!, aName!, aCwd!, aSessions!)
  const bravo = persona(bKey!, bName!, bCwd!, bSessions!)
  requireFact(alpha.key !== bravo.key && alpha.id !== bravo.id && alpha.cwd !== bravo.cwd)
  const unknownKey = 'header_probe_unconfigured'
  const invalidKey = 'header-probe-invalid'
  requireFact(PERSONA_KEY_RE.test(unknownKey) && ![alpha.key, bravo.key].includes(unknownKey) && !PERSONA_KEY_RE.test(invalidKey))

  // Retain byte cursors by inode so rotation cannot turn old lines into new
  // evidence. Losing the initially active file fails instead of hiding logs.
  function logFiles() {
    return readdirSync(dirname(log)).filter(name => name === basename(log) ||
      new RegExp(`^${basename(log).replaceAll('.', '\\.')}\\.\\d+$`).test(name)).map(name => read(join(dirname(log), name)))
  }
  const activeInode = read(log).inode
  const marks = new Map(logFiles().map(file => [file.inode, file.size]))
  function lines(): string[] {
    const files = logFiles()
    requireFact(files.some(file => file.inode === activeInode))
    return files.flatMap(file => {
      const offset = marks.get(file.inode) ?? 0
      requireFact(file.size >= offset)
      return file.bytes.subarray(offset).toString('utf8').split('\n').slice(0, -1)
        .map(line => line.replace(/^\[\d{4}-\d\d-\d\dT[0-9:.]+Z\] /, ''))
    })
  }
  const deadline = Date.now() + 30_000
  const owned = new Set<string>()
  const observations: Array<Record<string, unknown>> = []
  const httpMethods: string[] = []
  const rpcMethods: string[] = []
  let requestId = 0
  let protocol = LATEST_PROTOCOL_VERSION
  async function request(method: 'POST' | 'DELETE', message: unknown, id?: string, header?: string, cleanup = false) {
    const remaining = cleanup ? 2_000 : Math.min(5_000, deadline - Date.now())
    requireFact(remaining > 0)
    const headers = new Headers({ accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': protocol })
    if (id) headers.set('mcp-session-id', id)
    if (header !== undefined) headers.set(MCP_PERSONA_HEADER, header)
    httpMethods.push(method)
    if (method === 'POST') {
      const sent = message as { method: string; params?: { capabilities?: object } }
      requireFact(['initialize', 'notifications/initialized', 'tools/call', 'ping'].includes(sent.method))
      if (sent.method === 'initialize') requireFact(isDeepStrictEqual(sent.params?.capabilities, {}))
      rpcMethods.push(sent.method)
    }
    const response = await fetch(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(remaining),
      ...(method === 'POST' ? { body: JSON.stringify(message) } : {}) })
    const sid = response.headers.get('mcp-session-id')
    if (!id && sid) {
      requireFact(/^[a-f0-9-]{36}$/.test(sid))
      owned.add(sid)
    }
    const text = await response.text()
    requireFact(Buffer.byteLength(text) <= 1024 * 1024)
    const contentType = response.headers.get('content-type') ?? ''
    const messages = text.trim() === '' ? [] : contentType.split(';', 1)[0]!.trim().toLowerCase() === 'text/event-stream'
      ? text.replaceAll('\r\n', '\n').split('\n\n').map(frame => frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')).filter(Boolean).map(data => JSON.parse(data))
      : [JSON.parse(text)]
    // The SDK rejects id:null in the server's exact unknown-session reply.
    // missing() still checks it exactly; other responses use the SDK schema.
    const unknownSession = isUnknownSessionReply(response.status, contentType, messages)
    for (const item of messages) {
      if (!unknownSession) JSONRPCMessageSchema.parse(item)
      requireFact(!('method' in item)) // No server request, including roots/list, can supply this probe's identity.
    }
    return { status: response.status, sid, messages, contentType }
  }
  async function rpc(method: string, params: unknown, id: string, header?: string) {
    const request = { jsonrpc: '2.0', id: ++requestId, method, params }
    const answer = await post(request, id, header)
    requireFact(answer.status === 200 && answer.messages.length === 1 && answer.messages[0].id === request.id && !answer.messages[0].error)
    return answer.messages[0].result
  }
  const post = (message: unknown, id?: string, header?: string) => request('POST', message, id, header)
  async function initialize(header: string) {
    const id = ++requestId
    const answer = await post({ jsonrpc: '2.0', id, method: 'initialize', params: {
      protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'header-admission-probe', version: '0.0.0-stub' },
    } }, undefined, header)
    requireFact(answer.status === 200 && answer.sid && answer.messages.length === 1 && answer.messages[0].id === id)
    const result = InitializeResultSchema.parse(answer.messages[0].result)
    protocol = result.protocolVersion
    return answer.sid
  }
  async function initialized(id: string, laterHeader: string) {
    const answer = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, id, laterHeader)
    requireFact(answer.status === 202 && answer.messages.length === 0)
  }
  async function usable(persona: typeof alpha, id: string, laterHeader: string) {
    // This validation-only call checks the promoted entry, incarnation, up
    // state and current-session identity before returning a persona-bound
    // result. It makes no assignment, Slack request or delivery/receipt.
    const result = CallToolResultSchema.parse(await rpc('tools/call', { name: SET_CHANNEL_DELIVERY_TOOL, arguments: {} }, id, laterHeader))
    requireFact(result.isError === true && isDeepStrictEqual(result.content, [
      { type: 'text', text: channelDeliveryValueRefusal(persona.name, persona.key, undefined) },
    ]))
  }
  async function missing(id: string, header: string) {
    const answer = await post({ jsonrpc: '2.0', id: ++requestId, method: 'ping' }, id, header)
    requireFact(answer.status === 404 && answer.sid === null && answer.contentType.includes('application/json') &&
      isDeepStrictEqual(answer.messages, [{ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }]))
  }
  async function waitFor(check: () => boolean) {
    while (!check()) {
      requireFact(Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  const connected = (persona: typeof alpha) => `[slack] Session connected: persona ${renderPersonaRef(persona.name, persona.key)} cwd="${persona.cwd}"`
  const count = (line: string) => lines().filter(item => item === line).length
  function noRegistration() {
    requireFact(!lines().some(line => line.startsWith('[slack] Session connected:') || line.startsWith('[slack] Session replaced existing connection')))
  }
  function refusalLogs() {
    requireFact(count(sessionHeaderUnmatchedLine(unknownKey)) === 1 && count(sessionHeaderUnmatchedLine(invalidKey)) === 1)
    requireFact(!lines().some(line => line.includes(invalidKey) || line.includes('— no matching persona')))
  }
  let passed = false
  let cleanupFailed = false
  try {
    step = 'original-sessions'
    await usable(alpha, alpha.id, bravo.key)
    await usable(bravo, bravo.id, alpha.key)
    observations.push({ check: step, alpha_session: alpha.id, bravo_session: bravo.id })
    for (const [label, value] of [['unknown-key', unknownKey], ['invalid-key', invalidKey]]) {
      step = label!
      const id = await initialize(value!)
      noRegistration() // initialize allocates a transport; it does not admit it.
      await initialized(id, alpha.key)
      await waitFor(() => count(sessionHeaderUnmatchedLine(value!)) > 0)
      await missing(id, alpha.key)
      owned.delete(id) // The server already closed only this pending transport.
      await usable(alpha, alpha.id, bravo.key)
      await usable(bravo, bravo.id, alpha.key)
      requireFact(count(sessionHeaderUnmatchedLine(value!)) === 1)
      noRegistration()
      observations.push({ check: step, refused_session: id, original_and_sibling_usable: true })
    }
    step = 'unknown-session'
    const beforeUnknown = lines().filter(line => line.includes(' initialized')).length
    await missing(crypto.randomUUID(), alpha.key)
    await usable(alpha, alpha.id, bravo.key)
    await usable(bravo, bravo.id, alpha.key)
    requireFact(lines().filter(line => line.includes(' initialized')).length === beforeUnknown)
    noRegistration()
    refusalLogs()
    observations.push({ check: step, status: 404, original_and_sibling_usable: true })

    step = 'configured-header'
    const id = await initialize(alpha.key)
    noRegistration()
    await initialized(id, bravo.key)
    await waitFor(() => count(connected(alpha)) > 0)
    await usable(alpha, id, bravo.key)
    await usable(bravo, bravo.id, alpha.key)
    requireFact(count(connected(alpha)) === 1 && count(connected(bravo)) === 0)
    requireFact(count(`[slack] Session replaced existing connection for persona ${renderPersonaRef(alpha.name, alpha.key)}`) === 1)
    refusalLogs()
    observations.push({ check: step, session: id, key: alpha.key, cwd: alpha.cwd, later_header_kept_identity: true, sibling_session: bravo.id })
    passed = true
  } finally {
    // Only IDs allocated by this probe are ours to close. Original roots
    // clients stay with Test 29's existing stop/cleanup. Automatic restarts
    // are disabled there; deleting the accepted replacement cannot launch.
    for (const id of owned) {
      try {
        const answer = await request('DELETE', undefined, id, undefined, true)
        requireFact(answer.status === 200 || isUnknownSessionReply(answer.status, answer.contentType, answer.messages))
      } catch { cleanupFailed = true }
    }
    if (cleanupFailed) {
      if (passed) step = 'probe-cleanup'
      passed = false
    }
    const fd = openSync(output, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try { writeSync(fd, JSON.stringify({ passed, step, cleanup_failed: cleanupFailed, observations, http_methods: httpMethods, rpc_methods: rpcMethods }) + '\n') }
    finally { closeSync(fd) }
    requireFact(passed)
  }
  console.log('PASS: header-session-admission: refusals preserve both roots sessions; configured header retains identity without roots/SSE')
}

try { await main() }
catch {
  // Errors may contain HTTP bodies or arbitrary paths. Only this fixed stage
  // vocabulary is diagnostic; raw errors, headers and bodies never print.
  console.error(`FAIL: header-session-admission: ${step}`)
  process.exitCode = 1
}
