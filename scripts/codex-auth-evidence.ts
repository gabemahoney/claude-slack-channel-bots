/** Strict, import-safe proof reader shared by CI, collab1 and the contained
 * heavy reporter. Nothing from an untrusted row enters a refusal. */
const GATE = 'test-41-fmk-real-codex.sh'
const BOT = 'test-78-fmk-real-codex-bot.sh'
const DELIVERY = 'cscb_codex_delivery'
const PREFIX = 'recorded: codex-auth-contract '
const AI_CASES = [[11, 15], [12, 6], [15, 1], [20, 2], [106, 1]] as const

/** Only the host walks protected evidence. The contained proof reader
 * has no host detector at this relative location. */
export function unsafeCodexEvidencePath(name: string, path: string, known: readonly string[]): boolean {
  const detector: typeof import('../ci-live/lib/credential-text.ts') = require('../ci-live/lib/credential-text.ts')
  const options = { known, mode: 'values' } as const
  return detector.containsCredential(name, options) !== false ||
    (path !== name && detector.containsCredential(path, options) !== false)
}

const FAILURE_PREFIX = 'real-agent-failure-evidence: '
const MAX_FAILURE_EVENT_BYTES = 4096
const CODEX_FAILURE_SNAPSHOT_PREFIX = 'codex-failure-snapshot: '

/** Only the host reads the retired script log. The contained proof reader
 * lacks the host modules, and the driver's private snapshot files never
 * leave its tmpfs. Revalidate the published event including its scope. */
export function codexFailureSnapshotLine(script: string, known: ReadonlySet<string>,
    read: (pattern: RegExp, accept: (line: string) => boolean) => boolean): string {
  const label = script === GATE ? 'test-41' : script === BOT ? 'test-78' : 'unknown'
  const prefix = CODEX_FAILURE_SNAPSHOT_PREFIX + label + ' '
  const invalid = prefix + 'invalid'
  if (label === 'unknown') return invalid
  try {
    const schema: typeof import('../tests/real-agent/codex-failure-snapshot.ts') = require('../tests/real-agent/codex-failure-snapshot.ts')
    const detector: typeof import('../ci-live/lib/credential-text.ts') = require('../ci-live/lib/credential-text.ts')
    const modes = new Map<string, { version: number; boundary: number; first: string; captureCount: number | null }>()
    let projection: string | undefined, projectionMode: string | undefined, count = 0, slots = 0
    let cleanProbe = false, scanFacts: string | undefined, v4 = false
    let scanDiagnostics: ReturnType<typeof schema.projectBotScanDiagnostics> | undefined
    let extendedStream: number | undefined
    const sameVersion = (version: number) => {
      const next = version >= 5 ? version : 0
      if (extendedStream !== undefined && extendedStream !== next) return false
      extendedStream = next; return true
    }
    const valid = read(/^real-agent-failure-evidence:/, line => {
      if (!line.startsWith(FAILURE_PREFIX)) return false
      const text = line.slice(FAILURE_PREFIX.length)
      const row = JSON.parse(text)
      if (row?.event === 'codex-scan-probe') {
        if (label !== 'test-78' || cleanProbe || scanFacts || text.length > MAX_FAILURE_EVENT_BYTES || JSON.stringify(row) !== text ||
            Object.keys(row).length !== 5 || row.scenario !== script.slice(0, -3) || row.trial !== '' || row.agent !== 'codex' ||
            detector.containsCredential(text, { known }) !== false) return false
        const probe = schema.projectCodexScanProbe(row.probe)
        if (!sameVersion(probe.version)) return false
        if ((probe.version === 5 || probe.version === 6)) {
          const next = schema.projectBotScanDiagnostics(Object.fromEntries(schema.SCAN_DIAGNOSTIC_FIELDS.map(key => [key, probe[key]])))
          if (scanDiagnostics && !schema.botScanDiagnosticsAdvance(scanDiagnostics, next)) return false
          scanDiagnostics = next
        }
        cleanProbe = true
        return true
      }
      if (row?.event !== 'codex-failure-snapshot') return ['failure', 'transcript', 'ad-state'].includes(row?.event)
      // Compact producer JSON also rules out duplicate or escaped keys.
      if (++count > schema.CODEX_FAILURE_MODES.length * 3 || text.length > MAX_FAILURE_EVENT_BYTES || JSON.stringify(row) !== text ||
          Object.keys(row).length !== 5 || row.scenario !== script.slice(0, -3) || row.trial !== '' || row.agent !== 'codex' ||
          detector.containsCredential(text, { known }) !== false) return false
      if (Object.hasOwn(row, 'status')) return ++slots <= schema.CODEX_FAILURE_MODES.length && row.status === 'missing'
      const snapshot = schema.projectCodexFailureSnapshot(row.snapshot)
      schema.checkCodexFailureSnapshotScope(row.scenario, snapshot)
      if (!sameVersion(snapshot.version)) return false
      if (snapshot.version === 4 || snapshot.version === 5 || snapshot.version === 6) {
        v4 = true
        const next = JSON.stringify(Object.fromEntries(schema.SCAN_FACT_FIELDS.map(key => [key, snapshot[key]])))
        // Scan refusal is a separate sticky observation: it may arrive after
        // the assertion failure, but may never change or disappear after that.
        if (scanFacts && scanFacts !== next) return false
        if (snapshot.scanRefusal !== null) scanFacts ??= next
      }
      if (snapshot.version === 5 || snapshot.version === 6) {
        const next = schema.projectBotScanDiagnostics(Object.fromEntries(schema.SCAN_DIAGNOSTIC_FIELDS.map(key => [key, snapshot[key]])))
        if (scanDiagnostics && !schema.botScanDiagnosticsAdvance(scanDiagnostics, next)) return false
        scanDiagnostics = next
      }
      const { mode, failure, row: state, rollout } = snapshot
      const boundary = snapshot.version === 1 ? 0 : ['failure', 'capture', 'bridge-fail'].indexOf(snapshot.boundary)
      const first = JSON.stringify({ mode, failure, state, rollout,
        ...(snapshot.version !== 1 ? { leg: snapshot.leg, botReason: snapshot.botReason } : {}),
        ...((snapshot.version === 3 || snapshot.version === 4 || snapshot.version === 5 || snapshot.version === 6) ? { outputCount: snapshot.outputCount, expectedOutputCount: snapshot.expectedOutputCount,
          outputBreakdown: snapshot.outputBreakdown } : {}) })
      const previous = modes.get(mode)
      // Test 78 has one persistent owner. A later phase cannot introduce
      // another first failure; Test 41 still permits its crash worker.
      if (label === 'test-78' && !previous && modes.size &&
          (snapshot.version !== 1 || [...modes.values()].some(value => value.version !== 1))) return false
      if (!previous && ++slots > schema.CODEX_FAILURE_MODES.length) return false
      // Each boundary occurs once, in order, with the same latched failure.
      // Legacy streams still allow exactly one snapshot per mode.
      if (previous && (previous.version !== snapshot.version || boundary <= previous.boundary || previous.first !== first)) return false
      const captureCount = snapshot.version !== 1 && snapshot.boundary === 'capture'
        ? snapshot.captureCount : previous?.captureCount ?? null
      modes.set(mode, { version: snapshot.version, boundary, first, captureCount })
      // A failed crash worker can accompany the gate's own failure.
      if (!projection || mode === 'gate' || mode === projectionMode) {
        projectionMode = mode
        projection = `mode=${mode} reason=${failure.reason} errorClass=${failure.errorClass}`
        if (state) projection += ` state=${state.state}`
        if (rollout?.lastRecordKind) projection += ` lastRecordKind=${rollout.lastRecordKind}`
        if (rollout) projection += ` recordCount=${rollout.recordCount}`
        if (snapshot.version !== 1) projection += ` leg=${snapshot.leg ?? 'none'} botReason=${snapshot.botReason ?? 'none'}` +
          ` origin=${snapshot.origin ?? 'none'} captureCount=${captureCount ?? 'none'}`
        if (snapshot.version === 6) projection += ` ownerOp=${snapshot.ownerOp ?? 'none'}`
        if ((snapshot.version === 3 || snapshot.version === 4 || snapshot.version === 5 || snapshot.version === 6)) {
          projection += ` outputCount=${snapshot.outputCount ?? 'none'} expectedOutputCount=${snapshot.expectedOutputCount ?? 'none'}`
          const b = snapshot.outputBreakdown
          projection += b ? ` matchedOutput=${b.matched} omittedOutput=${b.omitted} unmatchedOutput=` +
            (b.unmatched.length ? b.unmatched.map(post =>
              `${post.method}:${post.result}:${post.poster}:${post.noticeKind ?? 'none'}:${post.destination}`).join(',') : 'none')
            : ' outputBreakdown=none'
          projection += ` retentionFailureClass=${snapshot.retentionFailureClass ?? 'none'}`
        }
      }
      return true
    })
    if (v4 && projection) {
      const facts = scanFacts ? JSON.parse(scanFacts) : schema.emptyBotScanFacts()
      projection += schema.SCAN_FACT_FIELDS.map(key => ` ${key}=${facts[key] ?? 'none'}`).join('')
    }
    if (v4 && projection || cleanProbe) projection = (projection ?? '') + `${projection ? ' ' : ''}scanProbe=${cleanProbe ? 'clean' : 'none'}`
    if (scanDiagnostics) {
      projection = (projection ?? '') + `${projection ? ' ' : ''}headerAccount=${scanDiagnostics.headerAccount ?? 'none'} headerUser=${scanDiagnostics.headerUser ?? 'none'}` +
        ` scanMatchCount=${scanDiagnostics.scanMatchCount ?? 'none'} scanMatchSet=` +
        (scanDiagnostics.scanMatchSet?.length ? scanDiagnostics.scanMatchSet.map(tuple => tuple.join(':')).join(',') : 'none')
    }
    const result = prefix + (projection ?? 'missing')
    return valid && detector.containsCredential(result, { known }) === false ? result : invalid
  } catch { return invalid }
}

/** Counts come from the audited corpus in tests/real-agent/codex-ai.ts. */
export function codexConsumers(script: string, trial: number): string[] {
  if (trial === 0 && script === GATE) return [DELIVERY, 'cscb_codex_gate']
  if (trial === 0 && script === BOT) return ['cscb_codex78']
  if (![1, 2, 3].includes(trial)) return []
  for (const [ac, count] of AI_CASES) {
    if (script === `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`) {
      return Array.from({ length: count }, (_, i) => `cscb_codex_ai_${ac}${count === 1 ? '' : '_' + i}`)
    }
  }
  return []
}

export function codexAuthRecords(script: string, trial: number): string[] {
  return [`recorded: codex-auth-context ${script}:${trial}`, 'recorded: codex-auth-private true', 'recorded: codex-auth-cleaned true']
}

const FIELDS = ['checkpoint', 'instance', 'privateHome', 'privateRegular', 'authPhase',
  'scratchConfigPresent', 'allowed', 'unknownKeyCount', 'keyNames', 'nativeSpawnRecorded']
function contract(line: string) {
  const text = line.slice(PREFIX.length)
  const row = JSON.parse(text)
  // Producers use compact JSON.stringify. Exact round-trip also rejects
  // duplicate members (including escaped spellings) before trusting a field.
  const cleaned = row?.authPhase === 'cleaned'
  if (!row || JSON.stringify(row) !== text || Object.keys(row).length !== FIELDS.length + Number(cleaned) ||
      !FIELDS.every(key => Object.hasOwn(row, key)) || (cleaned && row.persistenceVerified !== true) ||
      row.privateHome !== true || row.privateRegular !== (row.authPhase === 'active') ||
      row.allowed !== true || row.unknownKeyCount !== 0 || typeof row.nativeSpawnRecorded !== 'boolean' ||
      typeof row.scratchConfigPresent !== 'boolean' || !Array.isArray(row.keyNames) ||
      (!row.scratchConfigPresent && row.keyNames.length) || new Set(row.keyNames).size !== row.keyNames.length ||
      (row.keyNames.length && !row.keyNames.includes('tui')) ||
      row.keyNames.some((name: unknown) => name !== 'tui' && name !== 'tui.screen_reader_detection_done')) return
  return row as { instance: string; checkpoint: string; authPhase: string; nativeSpawnRecorded: boolean; scratchConfigPresent: boolean }
}

// Test 78's persistent owner observes each guarded assertion, including
// retries. Only the specified lifecycle checkpoints advance the proof.
const BOT_OBSERVATIONS = [
  'helper-mark', 'helper-check', 'capture', 'startup-warnings', 'scan-probe', 'selector', 'ready', 'drain', 'row', 'expect-input', 'routing', 'peer', 'check', 'receipt', 'reply',
  'instruction', 'reactions', 'delivery-mode', 'continuation', 'same-row', 'fresh-row', 'transition-mark',
  'edit-instructions', 'instruction-session', 'adopt-instructions', 'transition', 'source-count', 'reminders',
  'tools', 'tool-open', 'upload', 'files', 'download-unavailable', 'permission-open', 'permission-click',
  'permission-done', 'no-permission', 'source-order', 'switch-pause-refused', 'switch-stopped', 'switch-queued',
  'switch-checkpoint', 'switch', 'stopped', 'leg', 'retain', 'guard', 'usage',
]

function lifecycle(script: string, instance: string) {
  const steps = ['before-activation', 'activation', 'prespawn']
  if (script === BOT) steps.push('selector')
  // The first postspawn checks the selection before creating a receipt.
  // The second checks the durable receipt. Both checks are required.
  steps.push('postspawn', 'postspawn')
  if (script === BOT) steps.push('ready', 'recovery-mark', 'recovery-stopped', 'recovery-restarted',
    'mcp-recovery', 'server-stopped', 'final', 'terminal')
  else {
    steps.push('postidle')
    if (instance === 'cscb_codex_gate') steps.push('recovery', 'final')
    if (instance === 'cscb_codex_ai_15' || instance === 'cscb_codex_ai_106') steps.push('final')
  }
  return [...steps, 'before-removal', 'cleanup']
}

function repeated(script: string, checkpoint: string, previous: string, launched: boolean) {
  if (script !== BOT) return launched && previous !== 'final' &&
    (checkpoint === 'postidle' || previous === checkpoint && checkpoint === 'recovery')
  // The exit hooks still observe usage and verify the guard after terminal.
  if (previous === 'terminal') return checkpoint === 'usage' || checkpoint === 'guard'
  if (previous === 'final') return false
  if (!launched) return previous === 'selector' && checkpoint === 'selector'
  return BOT_OBSERVATIONS.includes(checkpoint)
}

/** Each consumer must independently check absence just before activation.
 * The earlier preparation around install verification never satisfies it. */
export function codexAuthEvidence(script: string, trial: number) {
  const expected = codexConsumers(script, trial)
  const summary = codexAuthRecords(script, trial)
  let done = 0, step = 0, prepares = 0, receipt = false, failed = !expected.length
  let steps = lifecycle(script, expected[0]!)
  function advance(line: string) {
    if (done === expected.length) return line === summary.shift()
    if (!line.startsWith(PREFIX) || line.length >= 64 * 1024) return false
    const row = contract(line)
    if (!row) return false
    const { checkpoint, authPhase, instance, nativeSpawnRecorded, scratchConfigPresent } = row
    if (checkpoint === 'prepare') {
      return !step && !done && ++prepares <= (script === BOT ? 1 : 2) && authPhase === 'absent' &&
        instance === (trial ? DELIVERY : expected[0]) && !scratchConfigPresent && !nativeSpawnRecorded
    }
    // A repeated pre-install absence check is harmless. It never replaces
    // any consumer's own before-activation checkpoint.
    if (!prepares || instance !== expected[done] ||
        authPhase !== (checkpoint === 'before-activation' ? 'absent' : checkpoint === 'cleanup' ? 'cleaned' : 'active')) return false
    const previous = steps[step - 1]!
    const required = checkpoint === steps[step]
    // Only the first check inside afterSpawn can see a newly written config
    // before its receipt. Retries must prove the same provenance as any row.
    const successfulSpawn = required && checkpoint === 'postspawn' && previous !== 'postspawn'
    if (required && checkpoint === 'postspawn' && previous === 'postspawn') receipt = true
    if (nativeSpawnRecorded !== receipt || (!receipt && scratchConfigPresent && !successfulSpawn)) return false
    if (!required) {
      return authPhase === 'active' && previous !== 'before-removal' &&
        repeated(script, checkpoint, previous, step > steps.lastIndexOf('postspawn'))
    }
    if (++step === steps.length) {
      step = 0
      if (++done < expected.length) steps = lifecycle(script, expected[done]!)
    }
    return true
  }
  return {
    accept(line: string) {
      try { failed ||= !advance(line) } catch { failed = true }
      return !failed
    },
    complete: () => !failed && done === expected.length && !summary.length,
    count: () => done,
  }
}

export function verifyCodexAuth(script: string, trial: number, lines: readonly string[]) {
  const proof = codexAuthEvidence(script, trial)
  return lines.every(proof.accept) && proof.complete()
    ? { ok: true as const, consumers: codexConsumers(script, trial) }
    : { ok: false as const, reason: 'Codex login proof incomplete or invalid' }
}

// The Python reporter sends only the protected record stream via stdin.
// Failure is an exit status, never an echo of malformed evidence.
if (import.meta.main) {
  try {
    const [, , script, trial] = process.argv
    const lines = (await Bun.stdin.text()).split('\n').filter(line => line.startsWith('recorded: codex-auth'))
    if (!verifyCodexAuth(script!, Number(trial), lines).ok) process.exitCode = 1
  } catch { process.exitCode = 1 }
}
