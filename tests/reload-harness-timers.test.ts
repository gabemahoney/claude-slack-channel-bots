import { describe, expect, spyOn, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { fileURLToPath } from 'node:url'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { makeReloadHarness, type ReloadRun, type ReloadRunOptions } from './test-helpers/reload-harness.ts'

const SDK_PROTOCOL = fileURLToPath(import.meta.resolve('@modelcontextprotocol/sdk/shared/protocol.js'))

/** Each timer-global replacement ends synchronously, before request() returns. */
function trackSdkRequests() {
  const originalRequest = Client.prototype.request
  const descriptor = Object.getOwnPropertyDescriptor(Client.prototype, 'request')
  const originalSet = globalThis.setTimeout
  const originalClear = globalThis.clearTimeout
  const clients = new Set<Client>()
  const handles: ReturnType<typeof setTimeout>[] = []
  const methods: string[] = []
  Client.prototype.request = function (this: Client, ...args: Parameters<Client['request']>) {
    clients.add(this)
    methods.push(args[0].method)
    const previousSet = globalThis.setTimeout
    globalThis.setTimeout = ((...timerArgs: Parameters<typeof setTimeout>) => {
      const handle = Reflect.apply(previousSet, globalThis, timerArgs) as ReturnType<typeof setTimeout>
      if ((new Error().stack ?? '').split('\n').some(line => line.includes('_setupTimeout') && line.includes(SDK_PROTOCOL))) {
        handles.push(handle)
      }
      return handle
    }) as typeof setTimeout
    try { return Reflect.apply(originalRequest, this, args) }
    finally { globalThis.setTimeout = previousSet }
  } as Client['request']

  return {
    clients, methods, handles,
    live: () => handles.filter(handle => handle.hasRef()).length,
    state() {
      const live = handles.filter(handle => handle.hasRef()).length
      // On Bun, ref() cannot revive a cleared timer. It does revive an unref'd
      // armed timer, so an unref-only workaround cannot satisfy this regression.
      const uncleared = handles.filter(handle => handle.ref().hasRef()).length
      return { live, uncleared }
    },
    expectGlobalsRestored() {
      expect(globalThis.setTimeout).toBe(originalSet)
      expect(globalThis.clearTimeout).toBe(originalClear)
    },
    restore() {
      // Clear even an orphaned client's handles when an expected regression fails.
      for (const handle of handles) originalClear(handle)
      if (descriptor) Object.defineProperty(Client.prototype, 'request', descriptor)
      else Reflect.deleteProperty(Client.prototype, 'request')
      expect(Client.prototype.request).toBe(originalRequest)
      expect(globalThis.setTimeout).toBe(originalSet)
      expect(globalThis.clearTimeout).toBe(originalClear)
    },
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

type Outcome = { value: unknown } | { error: unknown }
type Ending = 'stop' | 'crash' | 'cleanup'

/** Leak-check before removal, including failure cleanup and every observed caller. */
function leakCheck(h: ReturnType<typeof makeReloadHarness>, outcomes: Outcome[]) {
  for (const run of h.runs) assertNoLeak(run.captured())
  assertNoLeak(outcomes)
}

function fixture(release: () => void = () => {}) {
  const h = makeReloadHarness()
  const timers = trackSdkRequests()
  const outcomes: Outcome[] = []
  const callers: Promise<Outcome>[] = []
  return {
    h, timers, outcomes,
    watch(promise: Promise<unknown>) {
      const observed = promise.then(
        value => { const outcome = { value }; outcomes.push(outcome); return outcome },
        error => { const outcome = { error }; outcomes.push(outcome); return outcome },
      )
      callers.push(observed)
      return observed
    },
    async start(opts: ReloadRunOptions = {}, warm = true) {
      const alpha = h.persona('alpha')
      h.materialize(alpha)
      h.writeConfig({ personas: [alpha] })
      const run = await h.start(opts)
      expect(run.outcome.kind).toBe('applied')
      run.registerSession('alpha')
      if (warm) await run.listTools('alpha')
      timers.expectGlobalsRestored()
      return run
    },
    async end(run: ReloadRun, ending: Ending) {
      leakCheck(h, outcomes)
      if (ending === 'cleanup') await h.cleanup()
      else await run[ending]()
      await run.clock.flush() // Drain continuations, without moving virtual time.
      timers.expectGlobalsRestored()
      leakCheck(h, outcomes)
    },
    async cleanup() {
      try {
        // Close every observed client, including one the buggy map overwrote,
        // before releasing gates or awaiting otherwise orphaned callers.
        try { for (const client of timers.clients) await client.close() }
        finally { release() }
        await Promise.all(callers)
        leakCheck(h, outcomes)
      } finally {
        try { await h.cleanup() }
        finally { timers.restore() }
      }
    },
  }
}

function expectCloseError(run: ReloadRun, outcome: Outcome, capturedByCallTool = true) {
  assertNoLeak(outcome)
  expect('error' in outcome).toBe(true)
  if (!('error' in outcome)) throw new Error('Expected the pending MCP request to reject')
  expect(outcome.error).toBeInstanceOf(McpError)
  expect((outcome.error as McpError).code).toBe(ErrorCode.ConnectionClosed)
  const retained = run.captured().toolResults as Array<{ error?: unknown }>
  // Initialization and listing failures are outside callTool's capture block.
  if (capturedByCallTool) expect(retained.some(result => result.error === outcome.error)).toBe(true)
  else expect(retained).toEqual([])
}

describe('reload MCP request timer cleanup', () => {
  test('successful tool calls clear their SDK timers', async () => {
    const f = fixture()
    try {
      const run = await f.start({ dryRun: true })
      expect(f.timers.handles.length).toBeGreaterThan(0)
      expect(f.timers.state()).toEqual({ live: 0, uncleared: 0 })
      const before = f.timers.handles.length
      const result = await f.watch(run.callTool('alpha', 'reply', { reply_in: 'channel',
        chat_id: f.h.persona('alpha').channels![0]!.id, text: 'timer control',
      }))
      assertNoLeak(result)
      expect('value' in result).toBe(true)
      if (!('value' in result)) throw new Error('Expected the ordinary tool call to succeed')
      expect((result.value as { isError: boolean }).isError).toBe(false)
      expect(f.timers.handles.length).toBe(before + 1)
      expect(f.timers.state()).toEqual({ live: 0, uncleared: 0 })
      await f.end(run, 'cleanup')
      expect(f.timers.state()).toEqual({ live: 0, uncleared: 0 })
    } finally { await f.cleanup() }
  })

  test('lost tool response leaves no SDK timer after cleanup', async () => {
    const f = fixture()
    try {
      const run = await f.start({ beforeToolResponse: () => { expect(f.timers.live()).toBe(1) } })
      expect(f.timers.live()).toBe(0)
      const result = await f.watch(run.loseToolResponse('alpha', 'hwc-unknown-tool', {}))
      assertNoLeak(result)
      expect(result).toEqual({ value: undefined })
      expect(run.toolResponses()).toHaveLength(1)
      expect(run.toolResponses()[0]!.lost).toBe(true)
      const captured = run.captured().toolResults as Array<{ error: unknown }>
      expectCloseError(run, { error: captured[0]!.error })
      await f.end(run, 'cleanup')
      expect(f.timers.state()).toEqual({ live: 0, uncleared: 0 })
    } finally { await f.cleanup() }
  })

  test.each(['stop', 'crash'] as const)('pending tool call leaves no SDK timer after %s', async ending => {
    const entered = deferred(), release = deferred()
    const f = fixture(release.resolve)
    try {
      const run = await f.start({ beforeToolCall: async () => { entered.resolve(); await release.promise } })
      expect(f.timers.live()).toBe(0)
      f.watch(run.callTool('alpha', 'hwc-unknown-tool', {}))
      await entered.promise
      f.timers.expectGlobalsRestored()
      expect(f.timers.live()).toBe(1)
      await f.end(run, ending)
      for (const outcome of f.outcomes) expectCloseError(run, outcome)
      expect({ ...f.timers.state(), settled: f.outcomes.length }).toEqual({ live: 0, uncleared: 0, settled: 1 })
    } finally { await f.cleanup() }
  })

  test.each(['stop', 'crash', 'cleanup'] as const)('concurrent first calls settle and clear every SDK timer after %s', async ending => {
    const entered = deferred(), release = deferred()
    const f = fixture(release.resolve)
    let arrivals = 0
    try {
      // No warm-up: both callers race through the first client initialization.
      const run = await f.start({ beforeToolCall: async () => {
        if (++arrivals === 2) entered.resolve()
        await release.promise
      } }, false)
      f.watch(run.callTool('alpha', 'hwc-unknown-tool', {}))
      f.watch(run.callTool('alpha', 'hwc-unknown-tool', {}))
      await entered.promise
      f.timers.expectGlobalsRestored()
      expect(f.timers.live()).toBe(2)
      await f.end(run, ending)
      for (const outcome of f.outcomes) expectCloseError(run, outcome)
      expect({ ...f.timers.state(), settled: f.outcomes.length }).toEqual({ live: 0, uncleared: 0, settled: 2 })
    } finally { await f.cleanup() }
  })

  test.each(['stop', 'crash', 'cleanup'] as const)('initializing client is owned and settled at %s', async ending => {
    const entered = deferred(), release = deferred()
    const f = fixture(release.resolve)
    const send = InMemoryTransport.prototype.send
    const transport = spyOn(InMemoryTransport.prototype, 'send').mockImplementation(async function (this: InMemoryTransport, message, options) {
      if ('method' in message && message.method === 'initialize') {
        entered.resolve()
        await release.promise
      }
      return send.call(this, message, options)
    })
    try {
      const run = await f.start({}, false)
      f.watch(run.callTool('alpha', 'hwc-unknown-tool', {}))
      await entered.promise
      f.timers.expectGlobalsRestored()
      expect(f.timers.live()).toBe(1)
      expect(f.timers.methods).toEqual(['initialize'])
      await f.end(run, ending)
      for (const outcome of f.outcomes) expectCloseError(run, outcome, false)
      expect({ ...f.timers.state(), settled: f.outcomes.length, methods: f.timers.methods }).toEqual({
        live: 0, uncleared: 0, settled: 1, methods: ['initialize'],
      })
    } finally {
      try { await f.cleanup() }
      finally { transport.mockRestore() }
    }
  })

  test('failed initialization preserves the error and permits a clean retry', async () => {
    const f = fixture()
    const refusal = new Error('fixture initialize send refused')
    const send = InMemoryTransport.prototype.send
    let refuse = true
    const transport = spyOn(InMemoryTransport.prototype, 'send').mockImplementation(async function (this: InMemoryTransport, message, options) {
      if (refuse && 'method' in message && message.method === 'initialize') {
        refuse = false
        throw refusal
      }
      return send.call(this, message, options)
    })
    try {
      const run = await f.start({}, false)
      const first = await f.watch(run.listTools('alpha'))
      assertNoLeak(first)
      expect('error' in first).toBe(true)
      if (!('error' in first)) throw new Error('Expected initialization refusal')
      expect(first.error).toBe(refusal)
      expect(f.timers.state()).toEqual({ live: 0, uncleared: 0 })
      const retry = await f.watch(run.listTools('alpha'))
      assertNoLeak(retry)
      expect('value' in retry).toBe(true)
      if (!('value' in retry)) throw new Error('Expected initialization retry to succeed')
      expect((retry.value as { tools: unknown[] }).tools.length).toBeGreaterThan(0)
      expect(f.timers.methods.filter(method => method === 'initialize')).toHaveLength(2)
      await f.end(run, 'stop')
      expect(f.timers.state()).toEqual({ live: 0, uncleared: 0 })
    } finally {
      try { await f.cleanup() }
      finally { transport.mockRestore() }
    }
  })

  test('pending tool listing settles and clears its SDK timer at stop', async () => {
    const entered = deferred(), release = deferred()
    const f = fixture(release.resolve)
    const send = InMemoryTransport.prototype.send
    const transport = spyOn(InMemoryTransport.prototype, 'send').mockImplementation(async function (this: InMemoryTransport, message, options) {
      if ('method' in message && message.method === 'tools/list') {
        entered.resolve()
        await release.promise
      }
      return send.call(this, message, options)
    })
    try {
      const run = await f.start({}, false)
      f.watch(run.listTools('alpha'))
      await entered.promise
      f.timers.expectGlobalsRestored()
      expect(f.timers.live()).toBe(1)
      await f.end(run, 'stop')
      for (const outcome of f.outcomes) expectCloseError(run, outcome, false)
      expect({ ...f.timers.state(), settled: f.outcomes.length }).toEqual({ live: 0, uncleared: 0, settled: 1 })
    } finally {
      try { await f.cleanup() }
      finally { transport.mockRestore() }
    }
  })

  test('stopped run refuses new operations without sending SDK requests', async () => {
    const f = fixture()
    try {
      const run = await f.start()
      await f.end(run, 'stop')
      const methods = [...f.timers.methods]
      await f.watch(run.callTool('alpha', 'hwc-unknown-tool', {}))
      await f.watch(run.listTools('alpha'))
      await f.watch(run.loseToolResponse('alpha', 'hwc-unknown-tool', {}))
      leakCheck(f.h, f.outcomes)
      expect(f.outcomes).toHaveLength(3)
      for (const outcome of f.outcomes) expectCloseError(run, outcome, false)
      expect(f.timers.methods).toEqual(methods)
      expect(run.toolActivities()).toEqual([])
      expect(f.timers.state()).toEqual({ live: 0, uncleared: 0 })
    } finally { await f.cleanup() }
  })
})
