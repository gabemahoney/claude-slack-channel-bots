/** Local transport for the contained driver. One process holds scan values
 * across calls. Only the existing phase inputs and safe responses cross the
 * socket. The socket lives beside the login bridge on private tmpfs. */
import { createConnection, createServer } from 'node:net'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { GUIDED_NATIVE_ROOT } from './guided-setup.ts'
import { GUIDED_PHASES } from './guided-diagnostics.ts'

const sessionSocket = join(GUIDED_NATIVE_ROOT, '.cscb-login', 'guided.sock')
const refused = () => new Error('Guided Setup contained operation unavailable')

const LIMIT = 2 * 1024 * 1024
const PHASES = new Set<string>([...GUIDED_PHASES, 'diagnostics', 'seal'])

export function serveGuidedSession(run: (phase: string, input: unknown) => Promise<Response>, stop: () => void, socket = sessionSocket) {
  let current = Promise.resolve()
  let closing = false
  const server = createServer({ allowHalfOpen: true }, client => {
    let text = ''
    client.setEncoding('utf8')
    client.setTimeout(10_000, () => client.destroy())
    client.on('error', () => client.destroy())
    client.on('data', part => {
      text += part
      if (text.length > LIMIT) client.destroy()
    })
    client.on('end', () => {
      client.setTimeout(0)
      const split = text.indexOf('\n'), phase = text.slice(0, split)
      if (closing || split < 0 || !PHASES.has(phase)) return client.destroy()
      if (phase === 'seal') {
        closing = true
        server.close()
      }
      if (closing || phase === 'cleanup') stop()
      // The exec client can time out while native work continues. Never
      // race its cleanup against a launch or a credential write.
      current = current.then(async () => {
        const result = await run(phase, JSON.parse(text.slice(split + 1)))
        if (![200, 422].includes(result.status)) throw refused()
        client.end((result.ok ? 'ok' : 'no') + await result.text())
      }).catch(() => { client.destroy() })
    })
  })
  server.on('error', () => { stop(); server.close() })
  server.listen(socket)
}

export async function callGuidedSession(phase: string, input: string, socket = sessionSocket) {
  if (!PHASES.has(phase)) throw refused()
  if (phase === 'prepare' || phase === 'seal') {
    const until = Date.now() + 10_000
    while (!existsSync(socket) && Date.now() < until) await Bun.sleep(25)
  }
  return new Promise<{ ok: boolean; text: string }>((resolve, reject) => {
    const client = createConnection(socket)
    let result = ''
    const fail = () => { client.destroy(); reject(refused()) }
    client.setEncoding('utf8')
    client.on('error', fail)
    client.on('connect', () => client.end(phase + '\n' + input))
    client.on('data', part => {
      result += part
      if (result.length > LIMIT) fail()
    })
    client.on('end', () => {
      if (result.length <= 2 || !['ok', 'no'].includes(result.slice(0, 2))) return fail()
      resolve({ ok: result.startsWith('ok'), text: result.slice(2) })
    })
  })
}
