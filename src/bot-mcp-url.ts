import { createHash } from 'node:crypto'

export const BOT_MCP_URL_LABEL_KEY = 'mcp_url'
export const BOT_MCP_URL_LABEL_PREFIX = `${BOT_MCP_URL_LABEL_KEY}=`

/** Dial the applied bind address, replacing only wildcard addresses. */
export function botMcpUrl(config: { bind: string; port: number }): string {
  let host = config.bind.replace(/^\[(.*)\]$/, '$1')
  if (host === '0.0.0.0') host = '127.0.0.1'
  if (host === '::') host = '::1'
  if (host.includes(':')) host = `[${host}]`
  return `http://${host}:${config.port}/mcp`
}

export function botMcpUrlLabelValue(url: string): string {
  return createHash('sha256').update(url, 'utf8').digest('hex')
}
