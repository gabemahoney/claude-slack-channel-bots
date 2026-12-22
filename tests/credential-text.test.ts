import { expect, test } from 'bun:test'
import { codexCredentialName, containsCredential, decodeDiagnosticEscapes, evidenceReader } from '../ci-live/lib/credential-text.ts'
import { expectCredentialSafeRefusal } from './test-helpers/codex-driver-grants.ts'
import { APP_TOKEN_PREFIX, assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, formEncodedJsonToken } from './test-helpers/credentials.ts'

test.each([
  'api_key=', 'Pre.Access-TokenBackup :', 'refresh\tTOKEN=', '"IdToken"', 'x.OpenAI.private.key:',
  'token_for_CODEX=', 'agent-identity=', 'bedrock.access.keys=', 'oauth_provenance:', 'Bearer ',
])('recognizes credential vocabulary even without a known value in %s', field => {
  expect(containsCredential(field)).toBe(true)
})

test('ambient credential names can have a suffix or put the provider last', () => {
  for (const name of ['OPENAI_API_KEY_BACKUP', 'secretForCodex', 'other_ACCESS_token_bak', 'refreshToken2'])
    expect(codexCredentialName(name)).toBe(true)
  for (const name of ['CODEX_HOME', 'OPENAI_MODEL', 'TOKEN_COUNT']) expect(codexCredentialName(name)).toBe(false)
})

test('scheduler secret declaration names remain unsafe to the generic credential scanner', async () => {
  const text = JSON.stringify({ secret_names: ['ANTHROPIC_API_KEY'] })
  expectShape(text)
  await expectUnsafeRead(text)
})

async function expectUnsafeRead(...chunks: string[]) {
  const read = evidenceReader()
  for (const chunk of chunks.slice(0, -1)) expect(read(chunk)).toBe(false)
  await expectCredentialSafeRefusal(() => read(chunks.at(-1)!), 'Unsafe scheduler evidence')
}

function expectShape(text: string) {
  const detected = containsCredential(text)
  assertNoLeak(detected)
  expect(detected).toBe(true)
}

test.each(['sk-', BOT_TOKEN_PREFIX, APP_TOKEN_PREFIX, 'xoxe.', 'eyJabc.e30.'])('detects a %s shape whole and across a split encoded prefix', async prefix => {
  const token = fakeToken(prefix, 'shape-g1z')
  expectShape('note: ' + token)
  // Split the percent-encoded backslash of the first character's Unicode escape.
  await expectUnsafeRead('note: %5', 'Cu00' + token.charCodeAt(0).toString(16) + token.slice(1))
})

test('a JWT stays detectable when the first read ends 500 characters into its payload', async () => {
  const header = 'eyJabc.'
  const token = fakeToken(header + 'a'.repeat(1200) + '.', 'signature-g1z')
  const split = header.length + 500
  expectShape(token)
  await expectUnsafeRead(token.slice(0, split), token.slice(split))
})

test('repeated JWT starts in a 64 KiB run do not hide a later token', async () => {
  const starts = 'eyJ-'.repeat(16 * 1024)
  const end = '!' + fakeToken('eyJabc.e30.', 'signature-g1z')
  expectShape(starts + end)
  await expectUnsafeRead(starts, end)
})

const percent = (layers: number, byte = '61') => '%' + '25'.repeat(layers - 1) + byte
const unicode = (layers: number) => '\\' + 'u005c'.repeat(layers - 1) + 'u0062'

function expectKnownOnly(known: string, note: string) {
  const result = { unknown: containsCredential(note), known: containsCredential(note, { known: [known] }) }
  assertNoLeak(result)
  expect(result).toEqual({ unknown: false, known: true })
}

test('form then JSON detects the known value and admits the same opaque input without it', () => {
  const { known, form } = formEncodedJsonToken()
  expectKnownOnly(known, form)
})

test.each([
  ['component preserving plus', '+tail', (s: string) => 'detail=' + s.replace('tail', '%74ail')],
  ['JSON preserving literal Unicode escape', '"\\u0061', (s: string) => s.replace('"', '\\"')],
  ['Unicode preserving literal JSON escape', '"\\n', (s: string) => s.replace('"', '\\u0022')],
  ['percent then Unicode at layer 16', 'b', (s: string) => s.slice(0, -1) + percent(15, '5C') + 'u0062'],
] as const)('%s detects the known value and admits the same opaque input without it', (_, suffix, encode) => {
  const known = fakeToken('', 'known-g1z') + suffix
  expectKnownOnly(known, encode(known))
})

test('allows clean usage and 16 percent layers, but refuses an unresolved 17th layer', () => {
  expect(containsCredential('tokens: {"input":2,"output":1}')).toBe(false)
  expect(containsCredential(percent(16))).toBe(false)
  expect(containsCredential(percent(17))).toBe(true)
})

test('inspects and admits all 64 views of two independent seven-layer chains', () => {
  const text = percent(7) + '|' + unicode(7)
  const seen = new Set<string>()
  decodeDiagnosticEscapes(text, undefined, view => { seen.add(view); return false })
  expect(seen.size).toBe(64)
  expect(containsCredential(text)).toBe(false)
  const read = evidenceReader()
  expect(read(text)).toBe(false)
  expect(read('')).toBe(false)
})

test('refuses the 65th distinct view within the 16-layer limit', async () => {
  // Including each original, the independent chains yield exactly 5 × 13 views.
  const text = percent(4) + '|' + unicode(12)
  expect(containsCredential(text)).toBe(true)
  await expectUnsafeRead(text)
})

test.each(['%a', '\\', '\\u01', '%E2%80', '%5Cu01'])('an unfinished %s waits for more input but fails closed at EOF', async partial => {
  expect(containsCredential(partial)).toBe(true)
  await expectUnsafeRead(partial, '')
})

test('the 1 MiB cap counts raw run bytes across reads, including a run terminated in the last block', async () => {
  const block = '%61' + 'a'.repeat(64 * 1024 - 3)
  const chunks = ['ordinary!', ...Array<string>(16).fill(block)]
  await expectUnsafeRead(...chunks, 'a!')

  const read = evidenceReader()
  for (const chunk of [...chunks, '!', 'more ordinary text', '']) expect(read(chunk)).toBe(false)
})

test.each([0, 1, 2])('recognizes a Unicode space split %i characters into its second percent triplet', async offset => {
  const text = encodeURIComponent('API\u00a0KEY=' + fakeToken('', 'split-g1z'))
  const split = text.indexOf('%A0') + offset
  await expectUnsafeRead(text.slice(0, split), text.slice(split))
})

test('a split Unicode space in a non-credential field stays readable', () => {
  const read = evidenceReader()
  expect(read('API%C2')).toBe(false)
  expect(read('%A0calls=3')).toBe(false)
  expect(read('')).toBe(false)
})
