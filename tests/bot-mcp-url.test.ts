import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { botMcpUrl, botMcpUrlLabelValue, BOT_MCP_URL_LABEL_KEY, BOT_MCP_URL_LABEL_PREFIX } from '../src/bot-mcp-url.ts'

test('MCP URL start-label vocabulary', () => {
  expect(BOT_MCP_URL_LABEL_KEY).toBe('mcp_url')
  expect(BOT_MCP_URL_LABEL_PREFIX).toBe('mcp_url=')
})

test.each([
  ['0.0.0.0', 4321, 'http://127.0.0.1:4321/mcp'],
  ['::', 4322, 'http://[::1]:4322/mcp'],
  ['[::]', 4322, 'http://[::1]:4322/mcp'],
  ['127.0.0.1', 4323, 'http://127.0.0.1:4323/mcp'],
  ['127.0.0.2', 4323, 'http://127.0.0.2:4323/mcp'],
  ['Router.Example', 4324, 'http://Router.Example:4324/mcp'],
  ['192.0.2.4', 4325, 'http://192.0.2.4:4325/mcp'],
  ['2001:db8::4', 4326, 'http://[2001:db8::4]:4326/mcp'],
  ['[2001:db8::4]', 4326, 'http://[2001:db8::4]:4326/mcp'],
] as const)('applied bind %s and port %d produce %s', (bind, port, expected) => {
  expect(botMcpUrl({ bind, port })).toBe(expected)
  expect(botMcpUrlLabelValue(expected)).toBe(createHash('sha256').update(expected, 'utf8').digest('hex'))
  expect(botMcpUrlLabelValue(expected)).toMatch(/^[0-9a-f]{64}$/)
})

test('hashes the exact UTF-8 URL without normalization or truncation', () => {
  const urls = ['http://Router.Example:4321/mcp', 'http://router.example:4321/mcp',
    'http://router.example:4322/mcp', 'http://router.example:4321/mcp/', 'http://雪.example:4321/mcp']
  const hashes = urls.map(url => botMcpUrlLabelValue(url))
  expect(hashes).toEqual(urls.map(url => createHash('sha256').update(Buffer.from(url, 'utf8')).digest('hex')))
  expect(new Set(hashes).size).toBe(urls.length)
})
