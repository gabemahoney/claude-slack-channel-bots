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
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { strict as assert, AssertionError } from 'node:assert'
import { nativeInputAdmission, nativeInputObservation } from ${JSON.stringify(join(import.meta.dir, 'native-input-proof.ts'))}
import { legacyNativeReady, legacyNativeProof, LEGACY_NATIVE_INPUT } from ${JSON.stringify(join(import.meta.dir, 'legacy-native-proof.ts'))}
import * as proof from ${JSON.stringify(join(import.meta.dir, 'covered-custody-proof.ts'))}
import * as identity from ${JSON.stringify(join(import.meta.dir, '../../src/persona-identity.ts'))}
import { debugLogRedactor } from ${JSON.stringify(join(import.meta.dir, 'real-debug-log.ts'))}
import * as receiptModule from ${JSON.stringify(join(import.meta.dir, '../integration/fixtures/transcript-receipts.ts'))}
import { receiptTextMatches } from ${JSON.stringify(join(import.meta.dir, '../../src/delivery-receipt.ts'))}
import { CLAUDE_PROFILE } from ${JSON.stringify(join(import.meta.dir, '../../src/agent-profiles.ts'))}
import { gatePaths } from ${JSON.stringify(join(import.meta.dir, 'custody-gate.ts'))}
import * as singleton from ${JSON.stringify(join(import.meta.dir, '../../src/agent-director-client.ts'))}
// Replace only the image package locator with the same production adapters.
// The image guard itself is never invoked or bypassed in this host control.
const receipts = { ...receiptModule, packedReceiptAdapters: async () => receiptModule.profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches) }
`
  // Only external AD answers and the scenario locations are supplied by the
  // unit. Admissions, exclusive markers, send calls and observers are verbatim.
  const body = kind === 'custody' ? `
${between(source, '  const read =', '  const pkg =')}
const setup = read('setup')
const evidence = save
${between(source, "  if (phase === 'server')", "  if (phase === 'release')").replace('process.exit(0)', 'return')}
${between(source, '  const journalPath =', '  const surface =')}
${between(source, '  const surface =', "  if (phase === 'surface')").replace('const surface =', 'const observedSurface =')}
const surface = context.surface ?? observedSurface
${between(source, "  if (phase === 'surface')", "  if (phase === 'cli')").replace('process.exit(0)', 'return')}
${between(source, '    const adapters =', '    const barrier =')}
${between(source, '    const barrier =', "    if (phase === 'seed-ready')")}
${between(source, "    if (phase === 'seed-ready')", "    } else throw new Error('unknown custody phase')")}
}
` : `
const { packedReceiptAdapters, readTranscripts } = receipts
${between(source, "    legacyStep = 'binary'", '  } finally { raw.close() }')}
`
  const output = join(root, kind + '-driver-control.ts')
  const diagnostics = between(source, kind === 'custody' ? 'type CustodyStep =' : 'type LegacyStep =', '\ntry {')
  const catchStart = source.lastIndexOf('\n} catch (error) {')
  const catchBody = source.slice(catchStart + '\n} catch (error) {'.length, source.lastIndexOf('\n}'))
  const failureControl = `
export function failure(error: unknown, phaseArgument = 'complete') {
  const lines: string[] = []
  const console = { error(line: string) { lines.push(line) } }
  const process = { exitCode: 0, argv: ['bun', 'control', phaseArgument] }
  ${catchBody}
  return { lines, exitCode: process.exitCode }
}
` + (kind === 'custody' ? `export function labeledFailure(step: CustodyStep, error: unknown) {
  try { atStep(step, () => { throw error }) } catch (caught) { return failure(caught) }
}
` : `export function labeledFailure(step: LegacyStep, error: unknown) {
  legacyStep = step
  return failure(error)
}
`)
  writeFileSync(output, imports + `
const oracleError = proof.CustodyEvidenceError
${diagnostics}
${failureControl}
export async function run(phase: string, context: any) {
  const { root, directory, instance, work, home, client, raw, pkg, evidenceDirectory, key = 'native', arg, persona = { name: key } } = context
  const process = { env: { HOME: home, REAL_AGENT_EVIDENCE_DIR: evidenceDirectory,
    SLACK_STATE_DIR: context.state ?? join(root, 'state'), CUSTODY_SHIM: context.shim, CUSTODY_SLACK: context.slack } }
  const redact = debugLogRedactor(process.env)
  const console = { log() {} }
  ${body}
}
`)
  const loaded = await import(output)
  return Object.assign(loaded.run, { failure: loaded.failure, labeledFailure: loaded.labeledFailure }) as
    ((phase: string, context: any) => Promise<void>) & {
      failure(error: unknown, phase?: string): { lines: string[]; exitCode: number }
      labeledFailure(step: string, error: unknown): { lines: string[]; exitCode: number }
    }
}
