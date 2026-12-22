/** Additive fake-Slack byte transfer controls; all material is synthetic. */
import { expect, test } from 'bun:test'
import { ErrorCode, LogLevel, WebClient } from '@slack/web-api'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkedReplyFiles, parseControl, startSlackStub } from './integration/fixtures/slack-stub-server.ts'
import { digest, FILE_BYTES, fileResponse, verifyFileTransfer, verifyUpload, type FileRequestEvidence } from './integration/fixtures/codex-bot-file-host.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { verifyOutputPopulation } from './integration/fixtures/codex-bot-records.ts'

const path = `/cscb-fixture/${'a'.repeat(32)}/fixture.txt`
const file = { id: 'F78ATTACHMENT', name: 'fixture.txt', mimetype: 'text/plain' as const, size: Buffer.byteLength(FILE_BYTES), url_private_download: `https://files.slack.com${path}` }
const body = { replies: { C0CODEX78: { '1.000001': { message: { ts: '1.000001', user: 'U0HUMAN78', files: [file] } } } } }
function refused(fn: () => unknown) {
  let error: unknown
  try { fn() } catch (caught) { error = caught }
  assertNoLeak(error); expect(error).toBeInstanceOf(Error)
}
test('configured replies accept only contained synthetic file metadata, retaining legacy replies', () => {
  expect(parseControl(body).replies).toEqual(body.replies as any)
  const legacy = { replies: { C0CODEX78: { '1.000001': { message: { ts: '1.000001', user: 'U0HUMAN78' } } } } }
  expect(parseControl(legacy).replies).toEqual(legacy.replies)
  const token = fakeToken(BOT_TOKEN_PREFIX)
  for (const update of [
    { url_private_download: 'http://files.slack.com' + path },
    { url_private_download: 'https://other.invalid' + path },
    { url_private_download: 'https://files.slack.com:444' + path },
    { url_private_download: 'https://files.slack.com' + path + '?token=' + token },
    { url_private_download: token }, { url_private_download: undefined },
    { authorization: token }, { name: '../fixture.txt' }, { id: token }, { size: -1 }, { size: 1048577 }, { mimetype: 'application/json' },
  ]) refused(() => checkedReplyFiles([{ ...file, ...update }]))
  refused(() => parseControl({ file_evidence: true, history: { messages: [{ channel: 'C0CODEX78',
    message: { ts: '1.000001', files: [{ ...file, url_private_download: 'https://other.invalid' + path }] } }] } }))
  refused(() => parseControl({ file_evidence: token }))
  assertNoLeak(parseControl(body))
})

test.each(['ok', 'invalid_auth'] as const)('filesUploadV2 checks the SDK multipart body and diagnostics on loopback, auth=%s', async auth => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-sdk-upload-')), record = join(root, 'record.jsonl')
  try {
    const path = join(root, 'fixture.txt')
    writeFileSync(path, FILE_BYTES)
    const diagnostics: unknown[][] = []
    const capture = (...values: unknown[]) => { diagnostics.push(values) }
    let result: Awaited<ReturnType<WebClient['filesUploadV2']>> | undefined, error: unknown
    const stub = startSlackStub({ recordPath: record, control: { file_evidence: true, default: { auth } } })
    try {
      const client = new WebClient(fakeToken(BOT_TOKEN_PREFIX, 'files'), {
        slackApiUrl: stub.apiUrl, retryConfig: { retries: 0 },
        logger: { debug: capture, info: capture, warn: capture, error: capture,
          setLevel() {}, getLevel: () => LogLevel.DEBUG, setName() {} },
      })
      result = await client.filesUploadV2({ channel_id: 'C0CODEX78', thread_ts: '1.000001',
        file_uploads: [{ file: path, filename: 'fixture.txt' }] })
    } catch (caught) { error = caught }
    finally { await stub.stop() }
    // Scan every surface before an assertion can print SDK or stub data.
    assertNoLeak({ result, error, diagnostics, record: writtenFile(record) })
    expect(diagnostics.length).toBeGreaterThan(0)
    const rows = readFileSync(record, 'utf8').trim().split('\n').map(s => JSON.parse(s))
    const uploads = rows.filter(r => r.event === 'upload')
    const api = rows.filter(r => r.event === 'api')
    if (auth === 'invalid_auth') {
      expect(error instanceof Error && 'code' in error && error.code === ErrorCode.PlatformError).toBe(true)
      expect(result === undefined).toBe(true)
      expect(uploads).toHaveLength(0)
      expect(api.at(-1)).toMatchObject({ method: 'files.getUploadURLExternal', answer: auth })
      return
    }
    expect(error === undefined && result?.ok === true).toBe(true)
    expect(uploads).toHaveLength(1)
    expect(uploads[0]).toMatchObject({ byte_count: Buffer.byteLength(FILE_BYTES), sha256: digest(FILE_BYTES) })
    expect(api.at(-1)).toMatchObject({ method: 'files.completeUploadExternal', file_ids: [uploads[0].file_id],
      channel: 'C0CODEX78', thread_ts: '1.000001' })
    expect(JSON.stringify(rows)).not.toContain(FILE_BYTES.trim())
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['legacy', 'digests', 'history'])('upload and exact attachment lookup, mode=%s', async mode => {
  const enabled = mode !== 'legacy'
  const root = mkdtempSync(join(tmpdir(), 'cscb-upload-')), record = join(root, 'record.jsonl')
  const prior = { ts: '0.999999', text: 'earlier' }
  let control = parseControl({ ...body, file_evidence: enabled, default: { auth: 'ok' } })
  if (mode === 'history') {
    try {
      mkdirSync(join(root, 'real-slack-stub')); mkdirSync(join(root, 'files'))
      const config = join(root, 'real-slack-stub/control.json')
      writeFileSync(config, JSON.stringify({ default: { auth: 'ok' }, file_evidence: true,
        history: { messages: [{ channel: 'C0CODEX78', message: prior }] } }))
      writeFileSync(join(root, 'files/manifest.json'), JSON.stringify({ path, byte_count: file.size }))
      const source = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
      const download = source.match(/^bot_download\(\) \{[\s\S]*?^\}/m)![0]
      const child = spawnSync('bash', ['-c', `set -euo pipefail
${download}
BOT_DIR="$HOME"; SCENARIO_ROOT="$HOME"; BOT_FILES_READY=1; BOT_CHANNEL=C0CODEX78
scenario_ts() { echo 1.000001; }
bot_file_turn() { [[ "$1" == files && "$4" == 1.000001 ]]; }
bot_download
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'mv'] }), encoding: 'utf8', timeout: 3000 })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
      expect(child.status).toBe(0)
      control = parseControl(JSON.parse(readFileSync(config, 'utf8')))
    } catch (error) { rmSync(root, { recursive: true, force: true }); throw error }
  }
  const stub = startSlackStub({ recordPath: record, control })
  const token = fakeToken(BOT_TOKEN_PREFIX, 'files')
  const api = async (method: string, fields: Record<string, string>) => {
    const response = await fetch(stub.apiUrl + method, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams(fields) })
    return response.json() as Promise<any>
  }
  try {
    const reply = await api('conversations.replies', { channel: 'C0CODEX78', ts: '1.000001' })
    if (mode === 'history') {
      const expected = { ts: '1.000001', user: 'U0HUMAN78', files: [{ ...file, name: 'codex-bot-fixture.txt' }] }
      expect(control.replies?.C0CODEX78?.['1.000001']).toEqual({ message: expected })
      expect(reply.messages).toEqual([expected])
      for (const [channel, ts] of [['C0PEER78', '1.000001'], ['C0CODEX78', '1.000002']])
        expect((await api('conversations.replies', { channel, ts })).messages).toEqual([])
      expect((await api('conversations.replies', { channel: 'C0CODEX78', ts: prior.ts })).messages).toEqual([prior])
    } else expect(reply.messages[0].files).toEqual([file])
    const post = await api('chat.postMessage', { channel: 'C0CODEX78', text: 'own-post' })
    await api('chat.update', { channel: 'C0CODEX78', ts: post.ts, text: 'own-edit' })
    const edited = readFileSync(record, 'utf8').trim().split('\n').map(s => JSON.parse(s)).find(r => r.method === 'chat.update')
    expect(edited.message_ts).toBe(enabled ? post.ts : undefined)
    for (const multipart of [false, true]) {
      const start = await api('files.getUploadURLExternal', { filename: 'fixture.txt', length: String(Buffer.byteLength(FILE_BYTES)) })
      assertNoLeak(start)
      const form = new FormData(); form.set('file', new Blob([FILE_BYTES]), 'fixture.txt')
      const uploaded = await fetch(start.upload_url, { method: 'POST', body: multipart ? form : FILE_BYTES })
      expect(uploaded.status).toBe(200)
      const uploadThread = mode === 'history' ? '1.000002' : '1.000001'
      const complete = await api('files.completeUploadExternal', { channel_id: 'C0CODEX78', thread_ts: uploadThread, files: JSON.stringify([{ id: start.file_id, title: 'fixture.txt' }]) })
      assertNoLeak(complete)
      expect(complete.ok).toBe(true)
      const rows = readFileSync(record, 'utf8').trim().split('\n').map(s => JSON.parse(s))
      const upload = rows.find(r => r.event === 'upload' && r.file_id === start.file_id)
      expect(upload).toBeDefined()
      const completed = rows.filter(r => r.method === 'files.completeUploadExternal').at(-1)
      if (enabled) {
        expect(upload.byte_count).toBe(Buffer.byteLength(FILE_BYTES)); expect(upload.sha256).toBe(digest(FILE_BYTES))
        expect(completed.file_ids).toEqual([start.file_id])
        expect(completed.channel).toBe('C0CODEX78'); expect(completed.thread_ts).toBe(uploadThread)
      } else {
        expect(upload.byte_count).toBeUndefined(); expect(upload.sha256).toBeUndefined(); expect(completed.file_ids).toBeUndefined()
        expect(completed.channel).toBeUndefined()
      }
      expect(JSON.stringify(rows)).not.toContain(FILE_BYTES.trim())
    }
    if (enabled) {
      const bad = await fetch(stub.apiUrl.replace('/api/', '/upload/') + encodeURIComponent(token), { method: 'POST', body: token })
      expect(bad.status).toBe(400); assertNoLeak(await bad.text())
      await api('files.completeUploadExternal', { channel_id: token, thread_ts: token, files: '[]' })
      const invalid = readFileSync(record, 'utf8').trim().split('\n').map(s => JSON.parse(s)).at(-1)
      expect(invalid.channel).toBe('invalid'); expect(invalid.thread_ts).toBe('invalid'); assertNoLeak(invalid)
    }
  } finally {
    try { await stub.stop(); assertNoLeak(writtenFile(record)) }
    finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('file host authorizes the fixed HTTPS path without retaining a bearer or file bytes', async () => {
  const records: FileRequestEvidence[] = [], bytes = Buffer.from(FILE_BYTES), token = fakeToken(BOT_TOKEN_PREFIX)
  const request = (url: string, bearer = true) => new Request(url, { headers: bearer ? { authorization: `Bearer ${token}` } : {} })
  expect(fileResponse(request(`https://files.slack.com${path}`, false), path, bytes, r => records.push(r)).status).toBe(401)
  expect(records).toHaveLength(0)
  for (const url of [`https://outside.invalid${path}`, `http://files.slack.com${path}`, `https://files.slack.com:444${path}`, `https://files.slack.com${path}?secret=${token}`, 'https://files.slack.com/wrong']) {
    expect(fileResponse(request(url), path, bytes, r => records.push(r)).status).toBe(404)
  }
  expect(records).toHaveLength(0)
  const response = fileResponse(request(`https://files.slack.com${path}`), path, bytes, r => records.push(r))
  expect(await response.text()).toBe(FILE_BYTES)
  expect(records).toHaveLength(1); expect(records[0]).toMatchObject({ path, bearer_present: true, byte_count: bytes.length, sha256: digest(bytes), host: 'files.slack.com', tls: true })
  assertNoLeak(records)
  const f = { ...uploadFixture(), path, downloads: records as any[] }
  verifyFileTransfer(f)
  refused(() => verifyFileTransfer({ ...f, downloads: [] }))
  for (const change of [{ sha256: '0'.repeat(64) }, { byte_count: bytes.length - 1 }, { host: 'outside.invalid' }, { tls: false }, { bearer_present: false }, { path: '/another' }, { authorization: token }]) {
    refused(() => verifyFileTransfer({ ...f, downloads: [{ ...records[0], ...change }] }))
  }
  refused(() => verifyFileTransfer({ ...f, uploads: [{ ...f.uploads[0], sha256: '0'.repeat(64) }] }))
  refused(() => verifyFileTransfer({ ...f, completions: [{ ...f.completions[0], file_ids: ['F78OTHER'] }] }))
  refused(() => verifyFileTransfer({ ...f, downloads: [...records, ...records] }))
})

function uploadFixture() {
  const channel = 'C0CODEX78', thread = '1.000001', filePath = '/private/fixture.txt'
  return { sha256: digest(FILE_BYTES), bytes: Buffer.byteLength(FILE_BYTES), label: 'codex78', channel, thread, filePath, since: 1000, until: 2000,
    reply: { name: 'reply', arguments: JSON.stringify({ chat_id: channel, reply_in: 'thread', thread_ts: thread, files: [filePath], text: 'UPLOAD78-DONE' }),
      at: 1100, resultAt: 1800, output: { content: [] } },
    uploads: [{ event: 'upload', file_id: 'F78UPLOAD', byte_count: Buffer.byteLength(FILE_BYTES), sha256: digest(FILE_BYTES), ts: new Date(1200).toISOString() }],
    completions: [{ event: 'api', method: 'files.completeUploadExternal', answer: 'ok', file_ids: ['F78UPLOAD'], label: 'codex78', channel, thread_ts: thread, ts: new Date(1400).toISOString() }] }
}

test('file share requires exact persona, destination, file and own native turn', () => {
  const f = uploadFixture()
  const expected = [{ method: 'files.completeUploadExternal' as const, label: f.label, channel: f.channel, thread: f.thread,
    fileIds: ['F78UPLOAD'], since: f.since, until: f.until }]
  verifyUpload(f); verifyOutputPopulation(f.completions, expected)
  for (const change of [{ channel: 'C0PEER78' }, { thread_ts: '2.000001' }, { thread_ts: undefined }, { label: 'peer78' },
    { ts: new Date(2100).toISOString() }, { file_ids: ['F78OTHER'] }]) {
    const bad = { ...f, completions: [{ ...f.completions[0], ...change }] }
    refused(() => verifyUpload(bad)); refused(() => verifyOutputPopulation(bad.completions, expected))
  }
  refused(() => verifyUpload({ ...f, completions: [...f.completions, { ...f.completions[0], channel: 'C0PEER78' }] }))
  const args = JSON.parse(f.reply.arguments)
  for (const change of [{ at: 900 }, { resultAt: 1300 }, { output: { content: [], isError: true } },
    { arguments: JSON.stringify({ ...args, reply_in: undefined }) },
    { arguments: JSON.stringify({ ...args, reply_in: 'channel' }) },
    { arguments: JSON.stringify({ ...args, chat_id: 'C0PEER78' }) },
    { arguments: JSON.stringify({ ...args, files: ['/other/fixture.txt'] }) }]) {
    refused(() => verifyUpload({ ...f, reply: { ...f.reply, ...change } }))
  }
  assertNoLeak({ f, expected })
})

test('Bun trusts a generated CA only in the bounded child receiving NODE_EXTRA_CA_CERTS', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-file-ca-')), key = join(root, 'key.pem'), cert = join(root, 'cert.pem')
  try {
    const generated = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert], {
      env: hostSafeChildEnv(root, { tools: ['openssl'] }), encoding: 'utf8', timeout: 10000,
    })
    assertNoLeak({ stdout: generated.stdout, stderr: generated.stderr })
    expect(generated.error).toBeUndefined(); expect(generated.status).toBe(0)
    for (const trust of [false, true, false]) {
      // The bounded child owns BOTH listener and fetch, so the synchronous
      // shared helper cannot starve a server running in its parent.
      const child = runInFakeHome({ home: root, tools: [], timeoutMs: 6000,
        modulePath: join(import.meta.dir, 'integration/fixtures/codex-bot-file-host.ts'), input: { key, cert },
        env: trust ? { NODE_EXTRA_CA_CERTS: cert } : {}, call: `
          const fs = await import('node:fs');
          const server = Bun.serve({ hostname: '127.0.0.1', port: 0,
            tls: { key: fs.readFileSync(input.key), cert: fs.readFileSync(input.cert) }, fetch: () => new Response('contained') });
          try {
            try { console.log((await fetch('https://127.0.0.1:' + server.port, {signal: AbortSignal.timeout(3000)})).status); }
            catch { console.log('TLS-refused'); }
          } finally { server.stop(true); }
        ` })
      assertNoLeak(child); expect(child.observedHomedir).toBe(root); expect(child.status).toBe(0)
      expect(child.payloadStdout.trim()).toBe(trust ? '200' : 'TLS-refused')
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 25000)

test('bounded Bun child routes the production files.slack.com URL through the contained HTTPS tunnel', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-file-route-')), key = join(root, 'key.pem'), cert = join(root, 'cert.pem')
  try {
    const generated = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=files.slack.com',
      '-addext', 'subjectAltName=DNS:files.slack.com', '-keyout', key, '-out', cert], {
      env: hostSafeChildEnv(root, { tools: ['openssl'] }), encoding: 'utf8', timeout: 10000,
    })
    assertNoLeak({ stdout: generated.stdout, stderr: generated.stderr }); expect(generated.status).toBe(0)
    const token = fakeToken(BOT_TOKEN_PREFIX, 'route')
    for (const [url, trust, expected] of [
      [`https://files.slack.com${path}`, false, 'refused'],
      [`https://files.slack.com:444${path}`, true, 'refused'],
      [`https://outside.invalid${path}`, true, 'refused'],
      [`https://files.slack.com${path}`, true, '200'],
    ] as const) {
      const child = runInFakeHome({ home: root, tools: [], timeoutMs: 6000,
        modulePath: join(import.meta.dir, 'integration/fixtures/codex-bot-file-host.ts'), input: { key, cert, path, url },
        env: { FIXTURE_BEARER: token, ...(trust ? { NODE_EXTRA_CA_CERTS: cert } : {}) }, call: `
          const fs = await import('node:fs'), records = [];
          const server = await mod.startFileTransport({ key: fs.readFileSync(input.key), cert: fs.readFileSync(input.cert),
            path: input.path, bytes: Buffer.from(mod.FILE_BYTES), record: r => records.push(r) });
          process.env.HTTPS_PROXY = server.proxyUrl; process.env.NO_PROXY = '127.0.0.1,localhost';
          let status = 'refused';
          try {
            try { status = String((await fetch(input.url, { headers: { authorization: 'Bearer ' + process.env.FIXTURE_BEARER },
              signal: AbortSignal.timeout(3000) })).status); } catch {}
          } finally { server.stop(); }
          console.log(JSON.stringify({status, records}));
        ` })
      assertNoLeak(child); expect(child.observedHomedir).toBe(root); expect(child.status).toBe(0)
      const result = JSON.parse(child.payloadStdout)
      assertNoLeak(result); expect(result.status).toBe(expected)
      expect(result.records).toHaveLength(expected === '200' ? 1 : 0)
      if (expected === '200') expect(result.records[0].sha256).toBe(digest(FILE_BYTES))
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)
