/** Inert unit controls extract the actual branches; image entrypoints never run. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'

function between(source: string, first: string, last: string) {
  const start = source.indexOf(first), end = source.indexOf(last, start + first.length)
  assert(start >= 0 && end > start, 'native driver control lost its source boundary')
  return source.slice(start, end)
}

export async function nativeDriverControl(root: string, kind: 'custody' | 'legacy') {
  const file = kind === 'custody' ? 'covered-custody-driver.ts' : 'legacy-native-input.ts'
  const source = readFileSync(join(import.meta.dir, file), 'utf8')
  const imports = `
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { strict as assert } from 'node:assert'
import { nativeInputAdmission, nativeInputObservation } from ${JSON.stringify(join(import.meta.dir, 'native-input-proof.ts'))}
import { legacyNativeReady, legacyNativeProof, LEGACY_NATIVE_INPUT } from ${JSON.stringify(join(import.meta.dir, 'legacy-native-proof.ts'))}
import * as proof from ${JSON.stringify(join(import.meta.dir, 'covered-custody-proof.ts'))}
import * as receiptModule from ${JSON.stringify(join(import.meta.dir, '../integration/fixtures/transcript-receipts.ts'))}
import { parseDeliveryTranscriptRecord, receiptTextMatches } from ${JSON.stringify(join(import.meta.dir, '../../src/delivery-receipt.ts'))}
import { gatePaths } from ${JSON.stringify(join(import.meta.dir, 'custody-gate.ts'))}
import * as singleton from ${JSON.stringify(join(import.meta.dir, '../../src/agent-director-client.ts'))}
// Replace only the image package locator with the same production adapters.
// The image guard itself is never invoked or bypassed in this host control.
const receipts = { ...receiptModule, packedReceiptAdapters: async () => ({ parseDeliveryTranscriptRecord, receiptTextMatches }) }
`
  // Only external AD answers and the scenario locations are supplied by the
  // unit. Admissions, exclusive markers, send calls and observers are verbatim.
  const body = kind === 'custody' ? `
${between(source, '  const read =', '  const pkg =')}
const setup = read('setup')
const evidence = save
${between(source, '    const adapters =', '    const calls =')}
${between(source, '    const barrier =', "    if (phase === 'seed-ready')")}
${between(source, "    if (phase === 'seed-ready')", "    } else if (phase === 'held' || phase === 'final')")}
}
` : `
const { packedReceiptAdapters, readTranscripts } = receipts
${between(source, "    assert.equal(raw.binaryVersion", '  } finally { raw.close() }')}
`
  const output = join(root, kind + '-driver-control.ts')
  writeFileSync(output, imports + `
export async function run(phase: string, context: any) {
  const { root, directory, instance, work, home, client, raw, pkg, evidenceDirectory } = context
  const process = { env: { HOME: home, REAL_AGENT_EVIDENCE_DIR: evidenceDirectory } }
  const console = { log() {} }
  ${body}
}
`)
  return (await import(output)).run as (phase: string, context: any) => Promise<void>
}
