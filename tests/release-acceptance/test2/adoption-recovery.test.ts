/** R113a/b: real checked-in CLI/record contracts, disposable Git repos and inert external inputs only. */
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostSafeChildEnv } from '../../test-helpers/host-safe-env.ts'

const ROUTE = join(import.meta.dir, '..')
// Reuse the unchanged successor owner: 3s work, 150ms TERM grace, 700ms KILL/join/drain.
// Its complete settlement proof precedes any assertion/cleanup; Bun retains its default 5s budget.
const OUTPUT_BYTES = 8 * 1024 * 1024

type Command = { exit: number; doc: { state?: string; code?: string; ok?: boolean; record?: string } }
type Observation = {
  preview: Command; attempt?: Command; patch_is_original: boolean;
  failed_files_identical: boolean; history_identical: boolean; handoffs_identical: boolean;
  failed_intent_absent: boolean; attempt2_intent: boolean; new_attempt_present: boolean;
  new_decision_absent_after_preview: boolean; freeze_exit?: number;
  preview_exit?: number; old_v3_retained?: boolean;
  ordinary?: { exit: number; code: string }; latest_complete?: boolean | null; pre_candidate?: boolean | null; candidate?: [string, boolean | string];
  new_records?: string[]; links?: string[]; attempts?: Command[]; failures?: { exit: number; state: string }[];
  final?: { exit: number; state: string; ok: boolean }; latest_intent?: boolean; new_paths_bound?: boolean; freeze_again?: number;
}

let root = ''
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

function runCase(name: string): Observation {
  root = mkdtempSync(join(tmpdir(), 'adoption-recovery-'))
  const home = join(root, 'home')
  mkdirSync(home)
  const work = join(root, 'work')
  mkdirSync(work)
  const child = spawnSync('/usr/bin/python3', ['-I', '-S', '-B', join(ROUTE, 'mi-phase-fixture.py'),
    '--successor-owner', join(ROUTE, 'mi-phase.py'), work, `successor-recovery-${name}`], {
    cwd: root, encoding: 'utf8', maxBuffer: OUTPUT_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'], env: hostSafeChildEnv(home, { tools: [], extras: { GIT_CONFIG_NOSYSTEM: '1' } }),
  })
  type Owned = { owner?: { complete: boolean; failure: string | null }; run: { code: number; signal: string | null; stdout: string; stderr: string } }
  let owned: Owned | undefined
  try { owned = JSON.parse(child.stdout) as Owned } catch { /* fail closed below */ }
  if (child.error || child.status !== 0 || child.stderr !== '' || owned?.owner?.complete !== true) {
    console.error('recovery fixture owner did not establish settlement; refusing fixture cleanup')
    console.error(JSON.stringify({ status: child.status, owner: owned?.owner, supervisorStderr: child.stderr }))
    process.exit(1)
  }
  expect(owned.owner.failure).toBe(null)
  expect(owned.run.signal).toBe(null)
  expect(owned.run.code).toBe(0)
  expect(owned.run.stderr).toBe('')
  return JSON.parse(owned.run.stdout) as Observation
}

function preserved(out: Observation, intentAbsent = true, previewCode?: string): void {
  if (previewCode === undefined) expect(out.preview.exit).toBe(0)
  else expect(out.preview).toEqual({ exit: 3, doc: { state: 'STOP', code: previewCode } })
  expect(out.patch_is_original).toBe(true)
  expect(out.new_decision_absent_after_preview).toBe(true)
  expect(out.failed_files_identical).toBe(true)
  expect(out.history_identical).toBe(true)
  expect(out.handoffs_identical).toBe(true)
  expect(out.failed_intent_absent).toBe(intentAbsent)
}

describe('phase recovery: strict preview and linked pre-effect reruns', () => {
  test.each(['pass', 'plain'])('%s patch passes preview and adoption, preserves old freeze and selects attempt2', name => {
    const out = runCase(name)
    preserved(out)
    expect(out.freeze_exit).toBe(0)
    expect(out.preview_exit).toBe(0)
    expect(out.old_v3_retained).toBe(true)
    expect(out.attempt).toMatchObject({ exit: 0, doc: { state: 'DERIVED', ok: true, record: 'successor-adopt.2' } })
    expect(out.links).toEqual(['successor-adopt'])
    expect(out.new_paths_bound).toBe(true)
    expect(out.latest_complete).toBe(true)
    expect(out.candidate).toEqual(['PASS', true])
    expect(out.pre_candidate).toBe(true)
    expect(out.new_records).toEqual(['successor-adopt.2.intent.json', 'successor-adopt.2.result.json'])
    expect(out.ordinary).toEqual({ exit: 3, state: 'STOP', ok: null, code: 'PHASE_ALREADY_RUN_NEVER_REPLAY' })
    expect(out.freeze_again).toBe(3)
  })

  test.each([
    ['intent', 'INTENT_NEVER_REPLAY:successor-adopt', 'successor-adopt', false],
    ['post-effect', 'POST_EFFECT_NEVER_REPLAY:successor-adopt', 'successor-adopt', true],
    ['success', 'PHASE_ALREADY_RUN_NEVER_REPLAY', 'successor-adopt', true],
    ['record-phase', 'RETRY_RECORD_IDENTITY', 'successor-adopt', true],
  ] as const)('refuses %s before any attempt2 record or effect', (name, code, phase, intentAbsent) => {
    const out = runCase(name)
    preserved(out, intentAbsent)
    expect(out.attempt).toEqual({ exit: 3, doc: { phase, state: 'STOP', code } })
    expect(out.attempt2_intent).toBe(false)
    expect(out.new_attempt_present).toBe(false)
  })

  test.each([
    ['patch-prologue-a', 'GUIDE_PATCH_PATH'],
    ['patch-prologue-b', 'GUIDE_PATCH_PATH'],
    ['patch-header-a', 'GUIDE_PATCH_PATH'],
    ['patch-header-b', 'GUIDE_PATCH_PATH'],
    ['patch-two-files', 'GUIDE_PATCH_SHAPE'],
    ['patch-rename', 'GUIDE_PATCH_SHAPE'],
    ['patch-mode', 'GUIDE_PATCH_SHAPE'],
    ['patch-new-file', 'GUIDE_PATCH_SHAPE'],
    ['patch-deleted-file', 'GUIDE_PATCH_SHAPE'],
    ['patch-binary', 'GUIDE_PATCH_SHAPE'],
    ['patch-index-old', 'GUIDE_PATCH_INDEX'],
    ['patch-index-new', 'GUIDE_PATCH_INDEX'],
  ] as const)('preview refuses %s before decision creation, retaining all old bytes', (name, code) => {
    const out = runCase(name)
    preserved(out, true, code)
    expect(out.attempt2_intent).toBe(false)
    expect(out.new_attempt_present).toBe(false)
  })

  test('a failed latest attempt stays STOP until its next decision exists; earlier results supply no fallback', () => {
    const out = runCase('latest-stop')
    preserved(out)
    expect(out.attempt).toEqual({ exit: 3, doc: { phase: 'successor-adopt', state: 'STOP', code: 'SUCCESSOR_DECISION' } })
    expect(out.links).toEqual(['successor-adopt'])
    expect(out.new_records).toEqual(['successor-adopt.2.result.json'])
    expect(out.latest_complete).toBe(false)
    expect(out.candidate).toEqual(['STOP', 'SUCCESSOR_NOT_ADOPTED'])
    expect(out.attempt2_intent).toBe(false)
    expect(out.ordinary).toEqual({ exit: 3, state: 'HELD', ok: null, code: 'DECISION_MISSING:successor' })
  })

  test('a lost attempt2 result remains UNCERTAIN with no automatic replay or fallback', () => {
    const out = runCase('uncertain')
    preserved(out)
    expect(out.attempt).toEqual({ exit: 4, doc: { phase: 'successor-adopt', state: 'STOP', code: 'ERROR:OSError' } })
    expect(out.links).toEqual(['successor-adopt'])
    expect(out.new_records).toEqual(['successor-adopt.2.intent.json'])
    expect(out.candidate).toEqual(['STOP', 'UNCERTAIN_NEVER_REPLAY:successor-adopt.2'])
    expect(out.attempt2_intent).toBe(true)
    expect(out.ordinary).toEqual({ exit: 3, state: 'STOP', ok: null, code: 'UNCERTAIN_NEVER_REPLAY:successor-adopt.2' })
  })

  test('successive pre-effect stops can each be rerun into a new immutable numbered attempt', () => {
    const out = runCase('repeat-stops')
    preserved(out)
    expect(out.attempts?.map(run => [run.exit, run.doc.state])).toEqual([[3, 'STOP'], [3, 'STOP'], [0, 'DERIVED']])
    expect(out.links).toEqual(['successor-adopt', 'successor-adopt.2', 'successor-adopt.3'])
    expect(out.new_paths_bound).toBe(true)
    expect(out.new_records).toEqual(['successor-adopt.2.result.json', 'successor-adopt.3.result.json',
      'successor-adopt.4.intent.json', 'successor-adopt.4.result.json'])
    expect(out.latest_complete).toBe(true)
    expect(out.candidate).toEqual(['PASS', true])
    expect(out.pre_candidate).toBe(true)
  })

  test.each(['generic', 'generic-repeated'])('%s: ordinary guide-apply reruns succeed without recovery flags', name => {
    const out = runCase(name)
    const count = name === 'generic' ? 1 : 3
    expect(out.failures?.map(run => [run.exit, run.state])).toEqual(Array.from({ length: count }, () => [3, 'STOP']))
    expect(out.final).toEqual({ exit: 0, state: 'EXITED', ok: true, code: null })
    expect(out.links).toEqual(Array.from({ length: count }, (_, n) => n === 0 ? 'guide-apply' : `guide-apply.${n + 1}`))
    expect(out.failed_files_identical).toBe(true)
    expect(out.latest_complete).toBe(true)
    expect(out.latest_intent).toBe(true)
  })

})
