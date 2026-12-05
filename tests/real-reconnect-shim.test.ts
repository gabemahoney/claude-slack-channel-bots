/** Recorded argv from real clients and the verbatim integration shim.
 * The executable behind the shim is inert; server logs alone are modeled. */
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DEFAULT_STORE_PATH } from '../src/agent-director-startup.ts'
import { shimWords, shimCommand } from './integration/fixtures/transcript-receipts.ts'
import { nativeReconnectLog } from './integration/fixtures/reconnect-native-log.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { runFixture } from './test-helpers/test33-receipt-boundary.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { clientHasBusySend } from './test-helpers/agent-director-client-coverage.ts'

const candidate = process.env.CSCB_TEST_AD_CLIENT_PACKAGE
const clients = [{ label: 'installed', args: [] as string[], covered: clientHasBusySend() },
  ...(candidate ? [{ label: 'candidate', args: [candidate], covered: true }] : [])]
test.each(clients)('$label real client and shim record CSCB global options for the proof CLI', async ({ label, args, covered }) => {
  const home = mkdtempSync(join(tmpdir(), 'real-reconnect-shim-'))
  try {
    const result = runInFakeHome({ home, stateDir: join(home, 'state'), tools: ['bun', 'bash'],
      scriptPath: join(import.meta.dir, 'integration/fixtures/reconnect-shim-controls.ts'), args })
    expect(result.observedHomedir).toBe(home)
    expect(result.status, result.stderr).toBe(0)
    const evidence = JSON.parse(result.payloadStdout.split('\n').find(l => l.startsWith('RECORDED::'))!.slice('RECORDED::'.length))
    const calls = evidence.shimLog.split('\n').filter((l: string) => l.startsWith('call\t')).map((line: string) => {
      const f = line.split('\t'); return { fields: f, at: Number(f[1]) * 1000, words: shimWords(f[5]!) }
    }).filter((c: { words: string[] }) => c.words.includes('--instance-id'))
    expect(calls).toHaveLength(16)
    for (const c of calls) {
      expect(c.words.slice(0, 2)).toEqual(['--store-path', DEFAULT_STORE_PATH])
      expect(c.words.some((w: string) => w.startsWith('--create-if-missing'))).toBe(false)
    }
    const [pause, resume, spawn, send] = calls
    expect(pause.words.includes('--only-if-waiting')).toBe(covered)
    expect(spawn.words).toContain('--reuse-finished')
    expect(send.words.includes('--send-mode')).toBe(covered)
    expect(send.words.includes('--confirmed-delivery=true')).toBe(covered)
    expect(send.words.includes('--caller-uuid')).toBe(covered)
    expect(send.words.includes('--delivery-request-id')).toBe(covered)
    console.log('recorded: inert real-shim ' + JSON.stringify({ client: label, calls: calls.slice(0, 4).map((c: { at: number; words: string[] }) => ({ at: c.at,
      words: c.words.map((w, i) => c.words[i - 1] === '--text' ? '[redacted]' : w) })) }))

    // Retain all 20 archived lines verbatim except the leading timestamps.
    // Their new timestamps are modeled inside actual recorded call windows.
    const archived = nativeReconnectLog.lines
    expect(archived).toHaveLength(20)
    const anchor = Date.parse('2026-12-02T23:20:48.397Z')
    const refusalAt = Math.ceil(resume.at) + 1, reuseAt = Math.ceil(spawn.at) + 1, connectAt = Math.ceil(spawn.at) + 3
    expect(refusalAt + 1).toBeLessThanOrEqual(spawn.at)
    expect(connectAt + 1).toBeLessThanOrEqual(send.at)
    const modeled = archived.map(line => line.replace(/^\[([^\]]+)\]/, (_match, stamp) => {
      const offset = Date.parse(stamp) - anchor
      const when = offset <= 0 ? refusalAt + offset : offset <= 42 ? reuseAt : offset <= 548 ? connectAt : Math.ceil(send.at) + 1
      return '[' + new Date(when).toISOString() + ']'
    }))
    const state = join(home, 'proof'), shimLog = join(home, 'calls.log')
    mkdirSync(join(state, 'queue'), { recursive: true })
    writeFileSync(shimLog, evidence.shimLog)
    writeFileSync(join(state, 'server.log'), modeled.join('\n') + '\n')
    writeFileSync(join(state, 'queue/mcp.jsonl'), [
      { v: 1, kind: 'accepted', seq: 1, source: 'slack', text: evidence.text, ts: '1.000001', channel: 'D0MCP', user: 'U0MCP', received_at: pause.at - 1 },
      { v: 1, kind: 'fixed', seq: 1, parts: [evidence.text] },
    ].map(r => JSON.stringify(r)).join('\n') + '\n')
    const cli = (...a: string[]) => runFixture('fixtures/real-case-assertions.ts', [a[0]!, state, 'mcp', shimLog, join(home, 'projects'), ...a.slice(1)])
    const proof = await cli('reconnect-proof', '1', String(pause.at - 1))
    const count = await cli('reconnects', '4', 'covered')
    if (covered) {
      expect(proof.code, proof.err.join('\n')).toBe(0)
      expect(proof.out.join('\n')).toContain('recorded: covered MCP reconnect precedes item 1')
      expect(count.code, count.err.join('\n')).toBe(0)
      const original = [...calls]
      for (const fault of ['unconditional', 'pause-in-hold', 'resume-in-hold', 'spawn-in-hold', 'no-reuse', 'two-reuses', 'plain-reuse', 'false-reuse', 'no-connect', 'foreign-instance']) {
        let mutated = original.map(c => ({ ...c, words: [...c.words] })), logs = modeled
        const hold = pause.at - 100, mark = pause.at - 1
        if (fault === 'unconditional') mutated.splice(1, 0, { ...pause, at: pause.at + 0.1, words: pause.words.filter((w: string) => w !== '--only-if-waiting') })
        if (fault.endsWith('-in-hold')) {
          const c = fault === 'pause-in-hold' ? pause : fault === 'resume-in-hold' ? resume : spawn
          mutated.unshift({ ...c, at: pause.at - 50 })
        }
        if (fault === 'no-reuse') mutated.splice(2, 1)
        if (fault === 'two-reuses') mutated.splice(3, 0, { ...spawn, at: spawn.at + 0.1 })
        if (fault === 'plain-reuse') mutated[2]!.words = spawn.words.filter((w: string) => w !== '--reuse-finished')
        if (fault === 'false-reuse') mutated[2]!.words = spawn.words.map((w: string) => w === '--reuse-finished' ? '--reuse-finished=false' : w)
        if (fault === 'foreign-instance') mutated[2]!.words = spawn.words.map((w: string) => w === 'cscb_mcp' ? 'cscb_foreign' : w)
        if (fault === 'no-connect') logs = modeled.filter(l => !l.includes('[slack] Session connected:'))
        // Only negative controls rewrite captured records; the positive CLI
        // above consumed the shim's original bytes, including its quoting.
        writeFileSync(shimLog, mutated.map(c => {
          const fields = [...c.fields]; fields[1] = (c.at / 1000).toFixed(6)
          fields[5] = c.words.map((w: string) => w.replace(/[\\ <>]/g, m => '\\' + m)).join(' ')
          return fields.join('\t')
        }).join('\n') + '\n')
        writeFileSync(join(state, 'server.log'), logs.join('\n') + '\n')
        const failed = await cli('reconnect-proof', '1', String(mark), ...(fault.endsWith('-in-hold') ? [String(hold)] : []))
        expect(failed.code, fault).toBe(1)
        expect(failed.out.some(l => l.startsWith('recorded: reconnect-proof AD calls ')), fault).toBe(true)
        if (fault.endsWith('-in-hold')) expect(failed.err, fault).toEqual(['real-case-assertions: covered reconnect inside the gate hold'])
        if (fault === 'unconditional') expect(failed.err).toEqual(['real-case-assertions: covered reconnect used an unconditional pause'])
      }
    } else {
      // A non-covering serializer drops covered fields: its prefix and
      // reuse are proven, but a conditional covered reconnect is not.
      expect(proof.code).toBe(1); expect(count.code).toBe(1)
    }
    assertNoLeak([result.stderr, proof.err, count.err])
  } finally { rmSync(home, { recursive: true, force: true }) }
})
