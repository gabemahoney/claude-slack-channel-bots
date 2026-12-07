/** Receipt evidence since the last admitted MCP connection, in memory only. */
declare const epochBrand: unique symbol
export interface McpDeliveryEpoch { readonly [epochBrand]: true }

const states = new Map<string, { epoch: McpDeliveryEpoch; confirmed: boolean }>()
function newState() { return { epoch: Object.freeze({}) as McpDeliveryEpoch, confirmed: false } }

export function captureMcpDeliveryEpoch(key: string): McpDeliveryEpoch {
  let state = states.get(key)
  if (!state) { state = newState(); states.set(key, state) }
  return state.epoch
}

export function noteDeliveryReceiptConfirmed(key: string, epoch: McpDeliveryEpoch): void {
  const state = states.get(key)
  if (state?.epoch === epoch) state.confirmed = true
}

export function hasDeliveryReceiptSinceMcpConnected(key: string): boolean {
  return states.get(key)?.confirmed === true
}

export function noteMcpConnected(key: string): void { states.set(key, newState()) }
export function forgetMcpDeliveryState(key: string): void { states.delete(key) }
export function clearMcpDeliveryState(): void { states.clear() }
