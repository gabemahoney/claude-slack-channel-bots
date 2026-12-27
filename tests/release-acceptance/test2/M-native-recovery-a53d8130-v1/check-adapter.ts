/** Own connected tiny fake Source API/transport; imports no original Source. */
import { makeTransfer, original, bridged, runAPI, handshake, sha, COMMIT, SOURCE } from './native-api.ts'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const need = (ok: unknown) => { if (!ok) throw new Error('fake control failed') }
const remote = `cscb-sched-lanes/${COMMIT}-ffffffffffffffff`
const root = '/home/horde/' + remote
const originalDateValue = '20261226t010000z-slcodex1'
const prologue = '# FAKE external prologue body; actual Python body checked separately'
const controls: string[] = [], events: string[] = []
const frame = JSON.stringify({ type: 'remote-exec-ready', root, argv: ['bun', root + '/kit/scripts/sched-lanes/collab1-remote.ts', root, COMMIT, 'gpt-6.1-sol', 'scripts/ci-run.ts', originalDateValue] }) + '\n'
let dispatched: string[][] = [], captured: string[] = [], acked = false
const child = () => ({
  stdout: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(frame)); c.close() } }),
  stdin: { write(ack: string) { need(events.at(-1) === 'durable-before-ACK' && ack === `GO ${sha(frame)}\n`); acked = true; events.push('remote-GO') }, end() {} },
  exited: Promise.resolve(0),
})
const plain = { async call(argv: string[], input?: Uint8Array) { dispatched.push(argv); if (input) need(input[0] === 77); return { code: 0, text: 'original-result' } } }
const deps = {
  state: () => ({ commit: COMMIT, remote, phase: 'starting', treeHash: 'a'.repeat(64) }), prologue,
  handshake: async (argv: string[], target: string) => {
    captured.push(argv[2]!); need(argv[0] === 'ssh' && argv[1] === 'gmahoney-test2' && target === remote)
    need(argv[2]!.includes('3>&1 4<&0') && argv[2]!.split('$(date -u +%Y%m%dt%H%M%Sz)').length === 2)
    return handshake(child(), target, line => { need(line === frame); events.push('durable-before-ACK'); return `GO ${sha(line)}\n` })
  },
}
const fakeAPI = {
  operatorTransport: () => plain,
  async runCollabPart(args: string[], transfer: typeof plain, source: string) {
    need(JSON.stringify(args) === JSON.stringify([COMMIT, '--output', '/FAKE/original-output']) && source === SOURCE)
    await transfer.call(['ssh', 'gmahoney-test2', 'ORIGINAL-ARCHIVE'], new Uint8Array([77]))
    await transfer.call(['scp', '-r', '/FAKE/original-kit', 'gmahoney-test2:ORIGINAL/kit'])
    await transfer.call(['ssh', 'gmahoney-test2', original(remote).launch])
    await transfer.call(['ssh', 'gmahoney-test2', 'ORIGINAL-COLLECT'])
    return 0
  },
}
need(await runAPI(fakeAPI, '/FAKE/original-output', deps) === 0 && acked)
need(dispatched.length === 3 && captured.length === 1 && dispatched[2]![2] === 'ORIGINAL-COLLECT')
controls.push('actual-exported-entry-adapter-fake-SourceAPI-original-prep-SCP-collect-unchanged')
controls.push('original-date-expression-once-control-FDs-and-durable-before-GO')
const transfer = makeTransfer(plain, deps)
await transfer.call(['ssh', 'gmahoney-test2', original(remote).launch])
try { await transfer.call(['ssh', 'gmahoney-test2', original(remote).launch]); throw new Error('duplicate accepted') } catch (e) { need(String(e).includes('no retry')) }
controls.push('second-launch-dispatch-refused')
for (const changed of [original(remote).launch + ' ', original(remote).launch.replace('gpt-6.1-sol', 'wrong'), original(remote).launch.replace('launch.log', 'other.log')]) {
  try { bridged(remote, changed, prologue); throw new Error('changed shape accepted') } catch (e) { need(String(e).includes('no retry')) }
}
controls.push('exact-original-launch-shape-model-path-no-extra-command')
for (const kind of ['wrong-root', 'partial', 'no-frame', 'lost-reply', 'wrong-ACK']) {
  const text = kind === 'wrong-root' ? frame.replace(root, '/other') : kind === 'partial' ? frame.slice(0, -1) : kind === 'no-frame' ? '' : frame
  let writes = 0
  const fake = { stdout: new ReadableStream<Uint8Array>({ start(c) { if (text) c.enqueue(new TextEncoder().encode(text)); c.close() } }), stdin: { write() { writes++ }, end() {} }, exited: Promise.resolve(kind === 'lost-reply' ? 255 : 0) }
  try {
    await handshake(fake, remote, () => { if (kind === 'wrong-ACK') throw new Error('ACK refused'); return `GO ${sha(frame)}\n` })
    throw new Error('uncertain handshake accepted')
  } catch (e) { need(!String(e).includes('uncertain handshake accepted')) }
  if (kind !== 'lost-reply') need(writes === 0)
}
controls.push('wrong-root-partial-EOF-ACK-loss-no-false-confirmation-no-retry')
const out = join(import.meta.dir, '../r53-cw-receipts/native')
mkdirSync(out, { recursive: true, mode: 0o700 })
writeFileSync(join(out, 'generated-launch.sh'), bridged(remote, original(remote).launch, readFileSync(join(import.meta.dir, 'exec-prologue.py'), 'utf8')) + '\n')
writeFileSync(join(out, 'adapter.json'), JSON.stringify({ kind: 'OWN_CONNECTED_FAKES_NOT_ADMISSION', controls, passed: controls.length, events, actual_Source_imports_host_calls: 0 }, null, 2) + '\n')
console.log(JSON.stringify({ passed: controls.length, actual_Source_imports_host_calls: 0 }))
