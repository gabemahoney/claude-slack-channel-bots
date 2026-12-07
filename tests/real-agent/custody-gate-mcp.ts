/** Native child entry: deliberately runs in the agent's own tmux process tree. */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { strict as assert } from 'node:assert'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: custody-gate-mcp requires the CI image')
  process.exit(2)
}
try {
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  for (const key of ['HOME', 'TMUX_TMPDIR', 'SLACK_STATE_DIR', 'CUSTODY_DIR']) {
    assert(realpathSync(process.env[key]!).startsWith(root + sep), 'native gate escaped scenario')
  }
  const directory = realpathSync(process.env.CUSTODY_DIR!)
  const { nonce } = JSON.parse(readFileSync(join(directory, 'setup.json'), 'utf8'))
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  const from = join(pkg, 'src', 'mcp.ts')
  const { Server } = await import(import.meta.resolve('@modelcontextprotocol/sdk/server/index.js', from))
  const { StdioServerTransport } = await import(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js', from))
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import(import.meta.resolve('@modelcontextprotocol/sdk/types.js', from))
  const { holdGate, CUSTODY_GATE_TIMEOUT_MS } = await import('./custody-gate.ts')
  const server = new Server({ name: 'custody_gate', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'hold',
    description: 'Wait at the explicitly requested test gate until the test harness releases this call. Call only when asked.',
    inputSchema: { type: 'object', properties: { gate: { type: 'string', enum: ['seed', 'head'] },
      nonce: { type: 'string' } }, required: ['gate', 'nonce'], additionalProperties: false } }] }))
  server.setRequestHandler(CallToolRequestSchema, async (request: any, extra: any) => {
    const args = request.params.arguments
    assert(request.params.name === 'hold' && args?.nonce === nonce
      && ['seed', 'head'].includes(args.gate) && Object.keys(args).sort().join(',') === 'gate,nonce', 'invalid gate request')
    // Functional hang cap only; no delay, resend, AD setting or production timer override.
    await holdGate(directory, args.gate, nonce, AbortSignal.any([extra.signal, AbortSignal.timeout(CUSTODY_GATE_TIMEOUT_MS)]))
    return { content: [{ type: 'text', text: 'The requested gate was released. Acknowledge and end your turn.' }] }
  })
  await server.connect(new StdioServerTransport())
} catch {
  console.error('FAIL: native custody gate setup failed')
  process.exitCode = 1
}
