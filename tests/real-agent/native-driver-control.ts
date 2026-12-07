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
${between(source, '  const journalPath =', '  const surface =')}
${between(source, '    const adapters =', '    const barrier =')}
${between(source, '    const barrier =', "    if (phase === 'seed-ready')")}
${between(source, "    if (phase === 'seed-ready')", "    } else if (phase === 'quiet')")}
}
` : `
const { packedReceiptAdapters, readTranscripts } = receipts
${between(source, "    assert.equal(raw.binaryVersion", '  } finally { raw.close() }')}
`
  const output = join(root, kind + '-driver-control.ts')
  const diagnostics = kind === 'custody' ? between(source, 'type CustodyStep =', '\ntry {') : ''
  const catchStart = source.lastIndexOf('\n} catch (error) {')
  const catchBody = kind === 'custody' ? source.slice(catchStart + '\n} catch (error) {'.length, source.lastIndexOf('\n}')) : ''
  const failureControl = kind === 'custody' ? `
export function failure(error: unknown) {
  const lines: string[] = []
  const console = { error(line: string) { lines.push(line) } }
  const process = { exitCode: 0 }
  ${catchBody}
  return { lines, exitCode: process.exitCode }
}
export function labeledFailure(step: CustodyStep, error: unknown) {
  try { atStep(step, () => { throw error }) } catch (caught) { return failure(caught) }
}
` : ''
  writeFileSync(output, imports + `
const oracleError = proof.CustodyEvidenceError
${diagnostics}
${failureControl}
export async function run(phase: string, context: any) {
  const { root, directory, instance, work, home, client, raw, pkg, evidenceDirectory, key = 'native' } = context
  const process = { env: { HOME: home, REAL_AGENT_EVIDENCE_DIR: evidenceDirectory,
    SLACK_STATE_DIR: context.state ?? join(root, 'state'), CUSTODY_SHIM: context.shim } }
  const console = { log() {} }
  ${body}
}
`)
  const loaded = await import(output)
  return Object.assign(loaded.run, { failure: loaded.failure, labeledFailure: loaded.labeledFailure }) as
    ((phase: string, context: any) => Promise<void>) & {
      failure(error: unknown): { lines: string[]; exitCode: number }
      labeledFailure(step: string, error: unknown): { lines: string[]; exitCode: number }
    }
}
