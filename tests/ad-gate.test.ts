/**
 * tests/ad-gate.test.ts — the agent-director release gate kit
 * (`scripts/ad-gate/ad-gate.ts`, Bug b.fr9): shard planning, run.log parsing,
 * the gate verdict, the dry-run `jobsched submit` commands, entry.sh's gate
 * line formats and the command line's flow.
 *
 * The exports these tests hold the module to (import-safe: its CLI runs only
 * under `if (import.meta.main)`):
 *
 *   type GateRole = 'candidate' | 'reference'
 *   type ScriptOutcome = 'pass' | 'fail' | 'notrun' | 'unfinished'
 *   type FilterOutcome = 'pass' | 'fail' | 'skipped'
 *   type RunnerEnd = 'done' | 'deadline' | 'exited'
 *
 *   // --- Planning (ci-run.ts's planner) ---
 *   interface ScriptText { fileName: string; text: string }   // one tests/integration/test-*.sh at the shipped tag
 *   interface PlanInput {
 *     scripts: readonly ScriptText[]  // every test-*.sh at the tag; the default set drops `-fmk-real-` scripts and test-13
 *     durations: string | null        // the tag's tests/ci-durations.tsv text; null when the tag has none
 *     measured?: string | null        // the gate's own measured times, same `script<TAB>seconds` form; its entries win
 *     shards: number                  // requested N; throws outside 1 to 6
 *     only?: readonly string[]        // a subset (test-<n> or file names): plans these, their prerequisites and test-1
 *     filterRegression: boolean       // whether one shard runs the permission filter regression
 *   }
 *   interface PlannedShard { shard: number; scripts: readonly string[]; expectedSeconds: number; filterRegression: boolean; network: 'on' | 'off' }
 *   interface ShardPlan { scripts: readonly string[]; shards: readonly PlannedShard[] }
 *   function planShardsWithNotes(input: PlanInput): { plan: ShardPlan; notes: string[] }
 *     - `scripts`: every planned file name, in canonical order; `shards`: consecutive k, ordinary
 *       offline LPT shards, one online shard for test-20/75 units, then one offline timing batch
 *       (test-1 first, test-31 last); distinct classes can require more than N jobs
 *     - with `filterRegression`, exactly one shard has it: the smallest total, the lowest k on a tie
 *     - throws on a prerequisite header ci-run refuses, and on an `only` name matching no script
 *     - `notes`: ci-run's duration-table notes, the measured table's named `--durations`
 *   function planShards(input: PlanInput): ShardPlan     // planShardsWithNotes' plan
 *   function planProblems(plan: ShardPlan): string[]     // [] when every listed script but test-1 is in
 *     exactly one shard, every shard runs test-1 first and only listed scripts, once each, shards are
 *     numbered 1..n, at most one shard runs the filter regression, and network assignments are valid
 *
 *   // --- run.log (the only evidence the scheduler returns) ---
 *   interface ScriptLine { file: string; outcome: ScriptOutcome; seconds: number | null; reason: string | null }
 *   type RunLogProblem =
 *     | { kind: 'malformed'; line: number; text: string }  // 1-based line number and the line as written
 *     | { kind: 'duplicate-expect' | 'duplicate-script'; file: string }
 *     | { kind: 'duplicate-filter' | 'duplicate-runner' | 'duplicate-verdict' | 'truncated' }
 *     // problems come in line order, `truncated` (no verdict line) last
 *   interface RunLog {
 *     expected: readonly string[]; scripts: readonly ScriptLine[]; filter: FilterOutcome | null
 *     runner: RunnerEnd | null; verdict: 'pass' | 'fail' | 'setup-failed' | null; problems: readonly RunLogProblem[]
 *   }
 *   function parseRunLog(text: string): RunLog
 *     - only a line beginning `AD-GATE-` or `AD-GATE ` is a gate line; every other line is noise
 *     - `AD-GATE-EXPECT <file>`; `AD-GATE-SCRIPT <file> <outcome> <seconds|-> [<reason>]` (seconds only
 *       for pass and fail, a reason exactly for notrun); `AD-GATE-FILTER <outcome>`; `AD-GATE-RUNNER
 *       <end>`; any other gate line (or an extra field) is malformed
 *
 *   // --- The verdict ---
 *   interface ShardResult { shard: number; jobId: string; state: string; exitCode: number | null; runLog: string | null; oomKilled?: boolean | null }
 *   interface RoleRun { plan: ShardPlan; shards: readonly ShardResult[] }
 *   interface GateReason { kind: GateReasonKind; role: GateRole | null; shard: number | null; script: string | null; detail: string }
 *     GateReasonKind: 'manifest-mismatch' | 'plan-coverage' | 'scheduler-state' | 'setup-failed' | 'no-run-log'
 *       | 'log-problem' | 'missing-script' | 'extra-script' | 'duplicate-script' | 'unfinished' | 'notrun'
 *       | 'filter' | 'candidate-failure' | 'reference-incomplete'
 *   interface GateVerdict { outcome: 'pass' | 'fail' | 'reference-needed'; referenceScripts: readonly string[]; excused: readonly string[]; reasons: readonly GateReason[] }
 *   function gateVerdict(input: { manifestProblems: readonly string[]; candidate: RoleRun; reference: RoleRun | null }): GateVerdict
 *     - fails at once, with no reference run: a manifest problem; a plan planProblems refuses
 *       ('plan-coverage'); a candidate plan without exactly one filter shard ('filter'); a planned shard
 *       with no result or two, a result for no planned shard, a state other than succeeded/failed, an
 *       exit or verdict line disagreeing with the state, an observed or unknowable OOM kill
 *       ('scheduler-state'); exit 2 or a setup verdict ('setup-failed'); no run.log ('no-run-log');
 *       parser problems, a FAIL verdict with nothing failing, a PASS verdict with something not passing
 *       ('log-problem', repeated script lines 'duplicate-script'); a runner line other than `done`, or
 *       an unfinished script ('unfinished'); planned scripts without both lines ('missing-script'),
 *       lines for others ('extra-script'); the filter not passing in the planned shard or not
 *       `skipped` elsewhere ('filter'); a notrun not excusable ('notrun'); a test-1 failure
 *       ('candidate-failure')
 *     - only `dependency:<X>` notruns, X not test-1 and failed in that shard, are excusable; candidate
 *       failures then need the reference ('reference-needed' while `reference` is null). Each must
 *       fail there: a reference pass is 'candidate-failure'; any other reference outcome, any
 *       problem in the reference run and a reference test-1 failure are 'reference-incomplete'
 *
 *   // --- The shard count ---
 *   interface ShardEstimate { perRelease: number; jobs: number; rounds: number; seconds: number }
 *   function fastestShardCount(free: number, releases: number, workSeconds: number | readonly PlannedWork[]): ShardEstimate
 *     - N from 4 to 6 with the least rounds × workSeconds / N, rounds = ceil(releases × N / max(free, 1));
 *       the fewer jobs on a tie; the work sizes `seconds` but never the choice
 *     - structured PlannedWork keeps fixed networkSeconds in one non-exclusive job, with timing
 *       serialized separately; only ordinarySeconds is divided among the remaining estimated jobs
 *   ShardChoice (state.json `shardChoice`): { source: 'slots' | 'option'; reading: SlotReading | null;
 *     releases; perRelease; estimate: ShardEstimate & { workSeconds } | null }
 *
 *   // --- Submission ---
 *   interface SubmitSettings { jobsched: string; context: string; cscbVersion: string; role: GateRole; channel: string; injectFail?: readonly string[] }
 *   function submitCommands(settings: SubmitSettings, plan: ShardPlan): string[][]
 *     - one argv per shard, the longest `expectedSeconds` first, the lowest k on a tie:
 *       <jobsched> submit --context <ctx> --name adg-<cscbVersion>-<cand|ref>-s<k> --channel <id>
 *       --bot horde_dev_claude_slack_channel_bots --network <shard.network> [--exclusive] [--cgroups writable] --cpus <5 timing, 2 ordinary>
 *       --memory 4g --disk 20g [--out-max 1g for timing] --timeout <ceil((2 × expectedSeconds + 1800) / 60)>m
 *       --env GATE_FILTER=<1 for the filter shard, else 0> --env GATE_DEADLINE_S=<whole seconds below the timeout>
 *       [--env GATE_INJECT_FAIL=<the injected scripts in this shard, run order, space-separated>] -- <the shard's scripts>
 *
 * The pure parts run in process on inline fixtures. The command-line cases
 * run the driver in child processes over a scratch git repository holding a
 * copy of the kit, with prepare.sh replaced by tests/fixtures/ad-gate/
 * fake-prepare.ts (no fetch) and `--jobsched` pointing at the recording
 * tests/fixtures/ad-gate/fake-jobsched.ts: no scheduler, Docker or network,
 * and no agent-director binary. The downgrade-fixture cases run the real
 * prepare.sh over stub `npm` and `curl` that copy served fixture files, and
 * scratch CSCB and AD checkouts: no network either.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  BURST_SHARD_CPUS_MAX,
  REVIEWED_TIMING_RUNNER_SHA256,
  fastestShardCount,
  gateArgumentProblem,
  gateVerdict,
  hostReferenceTag,
  parseRunLog,
  planProblems,
  planShards,
  planShardsWithNotes,
  submitCommands,
  type BurstDriver,
  type FilterOutcome,
  type GateReason,
  type GateVerdict,
  type PlanInput,
  type PlannedShard,
  type RoleRun,
  type RunLog,
  type RunnerEnd,
  type ScriptLine,
  type ScriptOutcome,
  type ShardChoice,
  type ShardPlan,
  type ShardResult,
  type SubmitSettings,
} from '../scripts/ad-gate/ad-gate.ts'
import { AD_RELEASE_VERSION_PATTERN, AD_RELEASE_VERSION_SOURCE } from '../scripts/ad-gate/template/filter-setup.ts'
import { BURST_DRIVER_SCRIPTS, CPUS_PER_SHARD, DRIVER_CPUS, DURATION_TABLE_HEADER, DURATION_TABLE_PATH, durationLineIgnoredNote, durationTableMissingNote, sortCanonical } from '../scripts/ci-run.ts'
import {
  AD_FIXTURE_NEWER_VERSION, AD_LATEST_RC6_RELEASE, BUSY_SEND_AD_CANDIDATE_VERSION,
  LEGACY_DISPLAYED_STATE_AD_VERSION, OLD_AD_VERSION, SYNTHETIC_AD_RC_VERSION, SYNTHETIC_AD_VERSION,
} from './test-helpers/agent-director-versions.ts'
import { CI_AD_CLIENT_VERSION, CI_AD_RUNTIME_COMMIT, CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { hostSafeChildEnv, resolveToolDir } from './test-helpers/host-safe-env.ts'

// --- Fixtures ---

/** Representative tag inventory, including both displayed-state fixtures and the renumbered persona gates. */
const LISTING = [
  'test-0-fmk-harness-self-check.sh', 'test-1-install-startup.sh', 'test-2-dryrun-spawn-skip.sh',
  'test-3-cozempic-restart.sh', 'test-4-resume-dialog.sh', 'test-5-two-personas.sh',
  'test-6-missing-working-dir.sh', 'test-7-dm-settings.sh', 'test-8-reload-confirm.sh',
  'test-9-reload-destructive-and-server-wide.sh', 'test-10-credentials-change.sh',
  'test-12-bot-hook-absoluteness.sh', 'test-13-fmk-switch-over.sh', 'test-14-fmk-kill-fails.sh',
  'test-15-fmk-prefix-neighbour.sh', 'test-16-fmk-conflict.sh', 'test-17-fmk-launch-pending.sh',
  'test-18-fmk-wedged.sh', 'test-19-fmk-reuse.sh', 'test-20-fmk-old-binary.sh', 'test-21-fmk-teardown.sh',
  'test-22-fmk-wrong-server.sh', 'test-23-fmk-latch-recheck.sh', 'test-24-fmk-stuck-launch.sh',
  'test-25-fmk-pre-trust.sh', 'test-26-fmk-timing-settings.sh', 'test-27-fmk-unusable-name.sh',
  'test-28-fmk-provenance.sh', 'test-29-invited-channels.sh', 'test-30-state-dir-upgrade.sh',
  'test-31-fmk-ack-burst.sh', 'test-32-fmk-real-order.sh', 'test-33-fmk-real-keys.sh',
  'test-41-fmk-real-codex.sh', 'test-42-fmk-displayed-current.sh', 'test-43-fmk-displayed-legacy.sh',
  'test-49-fmk-model-effort.sh', 'test-70-persona-reactions.sh', 'test-71-fmk-real-memory.sh',
]

/** The file name of test-<n> in LISTING. */
function f(n: number): string {
  const found = LISTING.find((name) => name.startsWith(`test-${n}-`))
  if (found === undefined) throw new Error(`no fixture script test-${n}`)
  return found
}

/** The default set: LISTING without test-13 and the `-fmk-real-` scripts. */
const DEFAULT_SET = LISTING.filter((name) => !name.startsWith('test-13-') && !name.includes('-fmk-real-'))

/** The prerequisite lines the tag's headers declare. */
const REQUIRES: Readonly<Record<string, string>> = { [f(3)]: 'test-2', [f(42)]: 'test-1', [f(43)]: 'test-1' }

/** A script's text: shebang, header comment block (with its `# ci-requires:` line, if any), body. */
function scriptText(requires: string | undefined): string {
  return ['#!/usr/bin/env bash', '# fixture integration script', ...(requires ? [`# ci-requires: ${requires}`] : []), 'set -euo pipefail', ''].join('\n')
}

function scriptsOf(names: readonly string[], requires: Readonly<Record<string, string>> = REQUIRES): PlanInput['scripts'] {
  return names.map((fileName) => ({ fileName, text: scriptText(requires[fileName]) }))
}

/** A duration table's text in the tag's `script<TAB>seconds` form; `extra` lines are appended as written. */
function durationsText(entries: readonly (readonly [number, number])[], extra: readonly string[] = []): string {
  return [DURATION_TABLE_HEADER, ...entries.map(([n, seconds]) => `test-${n}\t${seconds}`), ...extra, ''].join('\n')
}

/** The tag's duration table (figures from tests/ci-durations.tsv). */
const DURATIONS = durationsText([
  [1, 22], [2, 1], [3, 22], [4, 7], [0, 171], [5, 1], [6, 16], [7, 3], [8, 36], [9, 22], [10, 112], [12, 31],
  [13, 248], [14, 277], [15, 70], [16, 845], [17, 447], [18, 418], [19, 509], [20, 1061], [21, 388], [22, 524],
  [23, 740], [24, 1213], [25, 13], [26, 818], [27, 373], [28, 1187], [29, 101], [30, 2], [31, 5], [42, 180],
  [43, 180], [49, 55],
])

function plan(overrides: Partial<PlanInput> = {}): ShardPlan {
  return planShards({ scripts: scriptsOf(LISTING), durations: DURATIONS, shards: 6, filterRegression: true, ...overrides })
}

/** Explicit network for hand-built plans; also typechecks against the pre-fix API. */
function makeShard(input: Omit<PlannedShard, 'network'> & { network?: 'on' | 'off' }): PlannedShard {
  const shard = { network: 'off' as const, ...input }
  return shard
}

/** Missing network remains observable on pre-fix and persisted plans; never default it. */
function networkOf(shard: PlannedShard): unknown {
  return (shard as PlannedShard & { network?: unknown }).network
}

// --- planShards, planShardsWithNotes ---

describe('planShards', () => {
  const full = plan()

  test('the default set is every script but test-13 and the -fmk-real- scripts, in canonical order', () => {
    expect(full.scripts).toEqual(sortCanonical(DEFAULT_SET))
  })

  test('six shards, numbered from 1, each running test-1 first', () => {
    expect(full.shards.map((shard) => shard.shard)).toEqual([1, 2, 3, 4, 5, 6])
    expect(full.shards.map((shard) => shard.scripts[0])).toEqual(Array(6).fill(f(1)))
  })

  test('every other planned script runs in exactly one shard, with ACK last in its batch', () => {
    const placed = full.shards.flatMap((shard) => shard.scripts.slice(1))

    expect(sortCanonical(placed)).toEqual(full.scripts.filter((name) => name !== f(1)))
    for (const shard of full.shards) {
      const tail = shard.scripts.slice(1)
      expect(tail).toEqual([...sortCanonical(tail.filter(name => name !== f(31))), ...tail.filter(name => name === f(31))])
    }
  })

  test('test-3 runs in the shard of its prerequisite test-2, after it', () => {
    const shard = full.shards.find((candidate) => candidate.scripts.includes(f(3)))!

    expect(shard.scripts).toContain(f(2))
    expect(shard.scripts.indexOf(f(2))).toBeLessThan(shard.scripts.indexOf(f(3)))
  })

  test('test-42 and test-43 need only test-1, so they can run in separate shards', () => {
    const p = plan({ only: ['test-42', 'test-43'], shards: 2, durations: null })

    expect(p.shards.map((shard) => shard.scripts)).toEqual([[f(1), f(42)], [f(1), f(43)]])
  })

  test.each([
    ['the tag duration table', {}],
    ['default estimates, so totals tie', { durations: null }],
    ['one shard', { shards: 1 }],
  ] as const)('exactly one shard runs the filter regression, the smallest total, lowest k on a tie (%s)', (_label, overrides) => {
    const p = plan(overrides)
    const smallest = Math.min(...p.shards.map((shard) => shard.expectedSeconds))

    expect(p.shards.filter((shard) => shard.filterRegression).map((shard) => shard.shard)).toEqual([
      p.shards.find((shard) => shard.expectedSeconds === smallest)!.shard,
    ])
  })

  test('no shard runs the filter regression when the plan asks for none', () => {
    expect(plan({ filterRegression: false }).shards.some((shard) => shard.filterRegression)).toBe(false)
  })

  test('the measured times override the duration table entry by entry', () => {
    const small = { scripts: scriptsOf([f(1), f(5), f(6), f(7)]), shards: 2, durations: durationsText([[1, 22], [5, 100], [6, 100], [7, 100]]) }

    const tableOnly = plan(small)
    const measured = plan({ ...small, measured: durationsText([[7, 500]]) })

    expect(tableOnly.shards.map((shard) => [shard.scripts, shard.expectedSeconds])).toEqual([
      [[f(1), f(5), f(7)], 222],
      [[f(1), f(6)], 122],
    ])
    expect(measured.shards.map((shard) => [shard.scripts, shard.expectedSeconds])).toEqual([
      [[f(1), f(7)], 522],
      [[f(1), f(5), f(6)], 222],
    ])
  })

  test('the plan is deterministic: the same input, and the listing in another order, plan the same', () => {
    expect(plan()).toEqual(full)
    expect(plan({ scripts: scriptsOf([...LISTING].reverse()) })).toEqual(full)
  })

  test.each([
    ['test-3 brings its prerequisite test-2', ['test-3'], [[f(1), f(2), f(3)]]],
    ['file names and number forms, one shard per unit', [f(24), 'test-26'], [[f(1), f(24)], [f(1), f(26)]]],
    ['test-1 alone', ['test-1'], [[f(1)]]],
  ] as const)('a subset plan covers the named scripts, their prerequisites and test-1: %s', (_label, only, shards) => {
    const p = plan({ only })

    expect(p.scripts).toEqual(sortCanonical(shards.flat().filter((name, index, all) => all.indexOf(name) === index)))
    expect(p.shards.map((shard) => shard.scripts)).toEqual(shards.map((scripts) => [...scripts]))
  })

  test.each([0, 7])('refuses %d requested shards', (shards) => {
    expect(() => plan({ shards })).toThrow(RangeError)
  })

  test.each([
    ['a name that matches no script', ['test-99']],
    ['a -fmk-real- script', ['test-32']],
    ['test-13', ['test-13']],
  ] as const)('refuses a subset naming %s', (_label, only) => {
    expect(() => plan({ only })).toThrow(/ad-gate: /)
  })

  test('refuses a prerequisite header that names no script', () => {
    expect(() => plan({ scripts: scriptsOf(LISTING, { ...REQUIRES, [f(3)]: 'test-99' }) })).toThrow(/prerequisite headers are refused/)
  })

  test('every plan it makes is one planProblems accepts', () => {
    for (const p of [full, plan({ durations: null }), plan({ shards: 1 }), plan({ only: ['test-3', 'test-42'] }), plan({ filterRegression: false })]) {
      expect(planProblems(p)).toEqual([])
    }
  })
})

describe('planShardsWithNotes', () => {
  const tableNote = `duration table ${DURATION_TABLE_PATH}`

  test('gives planShards plan and, for a clean table, no note', () => {
    const input: PlanInput = { scripts: scriptsOf(LISTING), durations: DURATIONS, shards: 6, filterRegression: true }

    expect(planShardsWithNotes(input)).toEqual({ plan: planShards(input), notes: [] })
  })

  test.each([
    ['a tag with no table', { durations: null }, [durationTableMissingNote()]],
    ['an ignored line in the tag table', { durations: durationsText([[1, 22]], ['test-5\tabc']) }, [durationLineIgnoredNote(3, { kind: 'bad-seconds', seconds: 'abc' })]],
    [
      'an ignored line in the measured times, named --durations',
      { measured: durationsText([[5, 9]], ['test-6\tabc']) },
      [`--durations${durationLineIgnoredNote(3, { kind: 'bad-seconds', seconds: 'abc' }).slice(tableNote.length)}`],
    ],
  ] as const)('notes %s', (_label, overrides, notes) => {
    expect(planShardsWithNotes({ scripts: scriptsOf(LISTING), durations: DURATIONS, shards: 6, filterRegression: true, ...overrides }).notes).toEqual([...notes])
  })
})

// --- planProblems ---

/** The candidate plan of the verdict cases: test-24 alone beside test-1, the rest with the filter regression. */
const CAND: ShardPlan = {
  scripts: [f(1), f(2), f(3), f(5), f(24)],
  shards: [
    makeShard({ shard: 1, scripts: [f(1), f(24)], expectedSeconds: 1235, filterRegression: false }),
    makeShard({ shard: 2, scripts: [f(1), f(2), f(3), f(5)], expectedSeconds: 46, filterRegression: true }),
  ],
}

/** CAND with its shards changed by `edit`, or its script list replaced. */
function candWith(edit: (shards: PlannedShard[]) => PlannedShard[], scripts: readonly string[] = CAND.scripts): ShardPlan {
  return { scripts, shards: edit(CAND.shards.map((shard) => ({ ...shard }))) }
}

/** Plans planProblems refuses, each with the words its problem must hold. */
const UNSOUND_PLANS: readonly (readonly [string, ShardPlan, RegExp])[] = [
  ['a listed script no shard runs', candWith((s) => s, [...CAND.scripts, f(6)]), new RegExp(`${f(6)} is in 0 shards`)],
  ['a script in two shards', candWith(([a, b]) => [{ ...a, scripts: [...a.scripts, f(5)] }, b]), new RegExp(`${f(5)} is in 2 shards`)],
  ['a shard running an unlisted script', candWith(([a, b]) => [{ ...a, scripts: [...a.scripts, f(6)] }, b]), new RegExp(`runs ${f(6)}, which the plan does not list`)],
  ['a shard not starting with test-1', candWith(([a, b]) => [{ ...a, scripts: [f(24), f(1)] }, b]), /shard 1 does not run test-1 first/],
  ['a script twice in one shard', candWith(([a, b]) => [{ ...a, scripts: [f(1), f(24), f(24)] }, b]), /shard 1 names a script twice/],
  ['shards numbered out of order', candWith(([a, b]) => [b, a]), /numbered out of order/],
  ['two filter shards', candWith(([a, b]) => [{ ...a, filterRegression: true }, b]), /more than one shard runs the filter regression/],
  ['no shard', candWith(() => []), /the plan has no shard/],
  ['no test-1', { scripts: [f(24)], shards: [makeShard({ shard: 1, scripts: [f(24)], expectedSeconds: 1, filterRegression: true })] }, /the plan lists no test-1/],
]

describe('planProblems', () => {
  test('a sound plan has none', () => {
    expect(planProblems(CAND)).toEqual([])
  })

  test.each(UNSOUND_PLANS)('refuses %s', (_label, p, words) => {
    expect(planProblems(p).some((problem) => words.test(problem))).toBe(true)
  })
})

// --- fastestShardCount ---

/** A 170 min release's planned script time, the work the choice table assumes. */
const TABLE_WORK_SECONDS = 170 * 60

/**
 * The choice table (engineer fix round 3): per free slot count, the
 * [shards per release, rounds] chosen for one release and for two. Ties go
 * to the fewer jobs: free 0-2 tie all of 4-6, free 4 with two releases ties
 * 4 and 6.
 */
const SHARD_TABLE: readonly (readonly [number, readonly [number, number], readonly [number, number]])[] = [
  [0, [4, 4], [4, 8]],
  [1, [4, 4], [4, 8]],
  [2, [4, 2], [4, 4]],
  [3, [6, 2], [6, 4]],
  [4, [4, 1], [4, 2]],
  [5, [5, 1], [5, 2]],
  [6, [6, 1], [6, 2]],
  [7, [6, 1], [6, 2]],
  [8, [6, 1], [4, 1]],
  [9, [6, 1], [4, 1]],
  [10, [6, 1], [5, 1]],
  [11, [6, 1], [5, 1]],
  [12, [6, 1], [6, 1]],
]

describe('fastestShardCount', () => {
  test.each(SHARD_TABLE.flatMap(([free, one, two]) => [[free, 1, ...one] as const, [free, 2, ...two] as const]))(
    '%d free slots, %d release(s): %d shards per release in %d round(s)',
    (free, releases, perRelease, rounds) => {
      expect(fastestShardCount(free, releases, TABLE_WORK_SECONDS)).toEqual({
        perRelease,
        jobs: releases * perRelease,
        rounds,
        seconds: (rounds * TABLE_WORK_SECONDS) / perRelease,
      })
    },
  )

  test('the planned work sizes the estimate but never changes the choice', () => {
    for (let free = 0; free <= 12; free += 1) {
      for (let releases = 1; releases <= 3; releases += 1) {
        expect(fastestShardCount(free, releases, 1).perRelease).toBe(fastestShardCount(free, releases, TABLE_WORK_SECONDS).perRelease)
      }
    }
  })
})

// --- parseRunLog ---

/** A shard's run.log: entry.sh's own lines, a failed script's log dump and the machine-readable lines. */
const NOISY_LOG = [
  'ad-gate: subject: claude-slack-channel-bots 9.8.7 vs agent-director candidate (000000000000)',
  `AD-GATE-EXPECT ${f(1)}`,
  `AD-GATE-EXPECT ${f(2)}`,
  `AD-GATE-EXPECT ${f(3)}`,
  'ad-gate: filter regression: FILTER-REGRESSION PASS: found the held row at all 30 reads',
  `ad-gate: [   12 s] end ${f(1)} pass 11.038`,
  `ad-gate: ----- BEGIN full ${f(2)}.log (3 lines, 120 bytes) -----`,
  `FAIL: ${f(2)}: injected failure`,
  ` AD-GATE-SCRIPT ${f(4)} pass 1.000`,
  `ad-gate: AD-GATE-SCRIPT ${f(4)} pass 1.000`,
  `ad-gate: ----- END full ${f(2)}.log -----`,
  `AD-GATE-SCRIPT ${f(1)} pass 11.038`,
  `AD-GATE-SCRIPT ${f(2)} fail 0.017`,
  `AD-GATE-SCRIPT ${f(3)} notrun - dependency:${f(2)}`,
  'AD-GATE-RUNNER done',
  'AD-GATE-FILTER pass',
  `AD-GATE FAIL: claude-slack-channel-bots 9.8.7 vs agent-director candidate (000000000000): 1/3 scripts passed; failed: ${f(2)}`,
  '',
].join('\n')

/** A minimal valid log; `insertAt` puts lines in after its line `insertAt`. */
function baseLog(extra: readonly string[] = [], insertAt = 1): string {
  const lines = [`AD-GATE-EXPECT ${f(1)}`, `AD-GATE-SCRIPT ${f(1)} pass 1.000`, 'AD-GATE-RUNNER done', 'AD-GATE-FILTER skipped', 'AD-GATE PASS: fixture']
  return [...lines.slice(0, insertAt), ...extra, ...lines.slice(insertAt), ''].join('\n')
}

describe('parseRunLog', () => {
  test('reads the gate lines among noise; indented and prefixed copies are noise', () => {
    expect(parseRunLog(NOISY_LOG)).toEqual({
      expected: [f(1), f(2), f(3)],
      scripts: [
        { file: f(1), outcome: 'pass', seconds: 11.038, reason: null },
        { file: f(2), outcome: 'fail', seconds: 0.017, reason: null },
        { file: f(3), outcome: 'notrun', seconds: null, reason: `dependency:${f(2)}` },
      ],
      filter: 'pass',
      runner: 'done',
      verdict: 'fail',
      problems: [],
    })
  })

  test.each([
    [`AD-GATE-SCRIPT ${f(5)} notrun - unsafe-cleanup`, { file: f(5), outcome: 'notrun', seconds: null, reason: 'unsafe-cleanup' }],
    [`AD-GATE-SCRIPT ${f(5)} notrun - fail-fast`, { file: f(5), outcome: 'notrun', seconds: null, reason: 'fail-fast' }],
    [`AD-GATE-SCRIPT ${f(5)} unfinished -`, { file: f(5), outcome: 'unfinished', seconds: null, reason: null }],
  ] as const)('reads %s', (text, line) => {
    expect(parseRunLog(baseLog([text], 2)).scripts).toEqual([{ file: f(1), outcome: 'pass', seconds: 1, reason: null }, line])
  })

  test.each(['done', 'deadline', 'exited'] as const)('reads the runner line AD-GATE-RUNNER %s', (end) => {
    const parsed = parseRunLog(baseLog().replace('AD-GATE-RUNNER done', `AD-GATE-RUNNER ${end}`))

    expect([parsed.runner, parsed.problems]).toEqual([end, []])
  })

  test('a log with no runner line reads none, with no problem: the verdict judges it', () => {
    const parsed = parseRunLog(baseLog().replace('AD-GATE-RUNNER done\n', ''))

    expect([parsed.runner, parsed.problems]).toEqual([null, []])
  })

  test.each([
    ['AD-GATE PASS: claude-slack-channel-bots 9.8.7: 1/1 passed', 'pass'],
    ['AD-GATE FAIL: claude-slack-channel-bots 9.8.7: 0/1 scripts passed', 'fail'],
    ['AD-GATE FAIL: setup: no manifest', 'setup-failed'],
  ] as const)('reads the verdict line %s', (text, verdict) => {
    expect(parseRunLog(`${f(1)} noise\n${text}\n`).verdict).toBe(verdict)
  })

  test('a log with no verdict line is truncated', () => {
    const cut = NOISY_LOG.slice(0, NOISY_LOG.indexOf('AD-GATE FAIL:'))
    const parsed = parseRunLog(cut)

    expect(parsed.verdict).toBeNull()
    expect(parsed.problems).toEqual([{ kind: 'truncated' }])
  })

  test('a log cut inside a gate line is truncated and that line is malformed', () => {
    const partial = `AD-GATE-SCRIPT ${f(2)} fa`
    const cut = NOISY_LOG.slice(0, NOISY_LOG.indexOf(`AD-GATE-SCRIPT ${f(2)}`)) + partial
    const lineNumber = cut.split('\n').length

    expect(parseRunLog(cut).problems).toEqual([{ kind: 'malformed', line: lineNumber, text: partial }, { kind: 'truncated' }])
  })

  test('an empty log has no evidence and is truncated', () => {
    expect(parseRunLog('')).toEqual({ expected: [], scripts: [], filter: null, runner: null, verdict: null, problems: [{ kind: 'truncated' }] })
  })

  test.each([
    ['an expected script', `AD-GATE-EXPECT ${f(1)}`, { kind: 'duplicate-expect', file: f(1) }],
    ['a script outcome', `AD-GATE-SCRIPT ${f(1)} fail 2.000`, { kind: 'duplicate-script', file: f(1) }],
    ['the runner end', 'AD-GATE-RUNNER exited', { kind: 'duplicate-runner' }],
    ['the filter verdict', 'AD-GATE-FILTER pass', { kind: 'duplicate-filter' }],
    ['the shard verdict', 'AD-GATE FAIL: fixture', { kind: 'duplicate-verdict' }],
  ] as const)('a repeated line for %s is a problem, and only the first counts', (_label, repeat, problem) => {
    const parsed = parseRunLog(baseLog([repeat], 5))

    expect(parsed.problems).toEqual([problem])
    expect(parsed.scripts).toEqual([{ file: f(1), outcome: 'pass', seconds: 1, reason: null }])
    expect([parsed.runner, parsed.filter, parsed.verdict]).toEqual(['done', 'skipped', 'pass'])
  })

  test.each([
    ['an unknown outcome', `AD-GATE-SCRIPT ${f(5)} passed 1.000`],
    ['seconds that are no number', `AD-GATE-SCRIPT ${f(5)} pass abc`],
    ['a script line with no outcome', `AD-GATE-SCRIPT ${f(5)}`],
    ['a file that is no script', 'AD-GATE-SCRIPT ../evil.sh pass 1.000'],
    ['a notrun with no reason', `AD-GATE-SCRIPT ${f(5)} notrun -`],
    ['a pass with a reason', `AD-GATE-SCRIPT ${f(5)} pass 1.000 fail-fast`],
    ['an unfinished with a reason', `AD-GATE-SCRIPT ${f(5)} unfinished - fail-fast`],
    ['seconds on an unfinished', `AD-GATE-SCRIPT ${f(5)} unfinished 1.000`],
    ['an extra field after the reason', `AD-GATE-SCRIPT ${f(5)} notrun - dependency:${f(1)} extra`],
    ['an expect line with no file', 'AD-GATE-EXPECT'],
    ['an expect line with an extra field', `AD-GATE-EXPECT ${f(5)} extra`],
    ['an unknown filter word', 'AD-GATE-FILTER maybe'],
    ['a filter line with an extra field', 'AD-GATE-FILTER pass extra'],
    ['an unknown runner word', 'AD-GATE-RUNNER maybe'],
    ['a runner line with no word', 'AD-GATE-RUNNER'],
    ['an unknown keyword', `AD-GATE-RESULT ${f(5)} pass`],
    ['an unknown verdict word', 'AD-GATE MAYBE: fixture'],
  ] as const)('a gate line with %s is malformed, with its line number', (_label, text) => {
    expect(parseRunLog(baseLog([text], 1)).problems).toEqual([{ kind: 'malformed', line: 2, text }])
  })
})

// --- gateVerdict ---

interface Spec {
  readonly outcome: ScriptOutcome
  readonly reason?: string
}
type Specs = Readonly<Record<string, Spec>>

function scriptLine(file: string, spec: Spec = { outcome: 'pass' }): string {
  const seconds = spec.outcome === 'pass' || spec.outcome === 'fail' ? '1.000' : '-'
  return ['AD-GATE-SCRIPT', file, spec.outcome, seconds, ...(spec.reason === undefined ? [] : [spec.reason])].join(' ')
}

interface LogOptions {
  /** The filter word; null leaves the line out. Default: pass in the filter shard, else skipped. */
  readonly filter?: FilterOutcome | null
  /** The runner word; null leaves the line out. Default: done. */
  readonly runner?: RunnerEnd | null
  /** The verdict line's word; default PASS when every line passes, else FAIL. */
  readonly verdict?: 'PASS' | 'FAIL'
}

/** The run.log entry.sh writes for one shard, every script passing unless `specs` says otherwise. */
function shardLog(shard: PlannedShard, specs: Specs = {}, options: LogOptions = {}): string {
  const filter = options.filter === undefined ? (shard.filterRegression ? 'pass' : 'skipped') : options.filter
  const runner = options.runner === undefined ? 'done' : options.runner
  const passed = shard.scripts.every((file) => (specs[file]?.outcome ?? 'pass') === 'pass') && filter !== 'fail' && runner === 'done'
  return [
    'ad-gate: subject: claude-slack-channel-bots 9.8.7 vs agent-director candidate (000000000000)',
    ...shard.scripts.map((file) => `AD-GATE-EXPECT ${file}`),
    'ad-gate: runner pid 7; deadline 3600 s',
    ...shard.scripts.map((file) => scriptLine(file, specs[file])),
    ...(runner === null ? [] : [`AD-GATE-RUNNER ${runner}`]),
    ...(filter === null ? [] : [`AD-GATE-FILTER ${filter}`]),
    `AD-GATE ${options.verdict ?? (passed ? 'PASS' : 'FAIL')}: fixture`,
    '',
  ].join('\n')
}

/** Lines edited in a log's text. */
function editLog(text: string, edit: (lines: string[]) => string[]): string {
  return edit(text.split('\n')).join('\n')
}

/** One shard's result: succeeded (exit 0) when every script passes, else failed (exit 1), with its log; `over` wins. */
function shardResult(shard: PlannedShard, specs: Specs = {}, over: Partial<ShardResult> = {}): ShardResult {
  const passed = shard.scripts.every((file) => (specs[file]?.outcome ?? 'pass') === 'pass')
  return {
    shard: shard.shard,
    jobId: `j-fixture-s${shard.shard}`,
    state: passed ? 'succeeded' : 'failed',
    exitCode: passed ? 0 : 1,
    runLog: shardLog(shard, specs),
    ...over,
  }
}

/** One role's run of `plan`: every shard ended with its log, `specs` and `over` per shard number. */
function roleRun(plan: ShardPlan, specs: Readonly<Record<number, Specs>> = {}, over: Readonly<Record<number, Partial<ShardResult>>> = {}): RoleRun {
  return { plan, shards: plan.shards.map((shard) => shardResult(shard, specs[shard.shard], over[shard.shard])) }
}

/** A reference subset plan: one shard, test-1 then `files`, no filter regression. */
function refPlan(...files: string[]): ShardPlan {
  const scripts = [f(1), ...files]
  return { scripts, shards: [makeShard({ shard: 1, scripts, expectedSeconds: 600, filterRegression: false })] }
}

const FAIL: Spec = { outcome: 'fail' }
const SETUP_LOG = 'ad-gate: setup failed: no manifest\nAD-GATE FAIL: setup: no manifest\n'

function verdict(candidate: RoleRun, reference: RoleRun | null = null, manifestProblems: readonly string[] = []): GateVerdict {
  return gateVerdict({ manifestProblems, candidate, reference })
}

/** Asserts `v.reasons` holds a reason with these fields. */
function expectReason(v: GateVerdict, reason: Partial<GateReason>): void {
  expect(v.reasons).toEqual(expect.arrayContaining([expect.objectContaining(reason)]))
}

/** Asserts the gate fails at once, with no reference run, and holds this reason. */
function expectImmediateFail(v: GateVerdict, reason: Partial<GateReason>): void {
  expect(v).toMatchObject({ outcome: 'fail', referenceScripts: [], excused: [] })
  expectReason(v, reason)
}

describe('gateVerdict', () => {
  test('every candidate script and the filter regression pass: PASS, nothing excused', () => {
    expect(verdict(roleRun(CAND))).toEqual({ outcome: 'pass', referenceScripts: [], excused: [], reasons: [] })
  })

  test('candidate failures need the reference run on just the failed scripts, canonical, each once', () => {
    expect(verdict(roleRun(CAND, { 1: { [f(24)]: FAIL } }))).toMatchObject({ outcome: 'reference-needed', referenceScripts: [f(24)], excused: [] })

    const two = roleRun(CAND, { 1: { [f(24)]: FAIL }, 2: { [f(2)]: FAIL, [f(3)]: { outcome: 'notrun', reason: `dependency:${f(2)}` } } })
    expect(verdict(two)).toMatchObject({ outcome: 'reference-needed', referenceScripts: [f(2), f(24)] })
  })

  test('a candidate failure the reference passes fails the gate', () => {
    const v = verdict(roleRun(CAND, { 1: { [f(24)]: FAIL } }), roleRun(refPlan(f(24))))

    expect(v).toMatchObject({ outcome: 'fail', excused: [] })
    expectReason(v, { kind: 'candidate-failure', role: 'candidate', script: f(24) })
  })

  test('a candidate failure the reference shares is excused', () => {
    const v = verdict(roleRun(CAND, { 1: { [f(24)]: FAIL } }), roleRun(refPlan(f(24)), { 1: { [f(24)]: FAIL } }))

    expect(v).toEqual({ outcome: 'pass', referenceScripts: [], excused: [f(24)], reasons: [] })
  })

  test('a notrun for a failed prerequisite other than test-1 is excused only when that prerequisite fails on both', () => {
    const candidate = roleRun(CAND, { 2: { [f(2)]: FAIL, [f(3)]: { outcome: 'notrun', reason: `dependency:${f(2)}` } } })

    expect(verdict(candidate, roleRun(refPlan(f(2)), { 1: { [f(2)]: FAIL } }))).toEqual({ outcome: 'pass', referenceScripts: [], excused: [f(2), f(3)], reasons: [] })

    const passesThere = verdict(candidate, roleRun(refPlan(f(2))))
    expect(passesThere).toMatchObject({ outcome: 'fail', excused: [] })
    expectReason(passesThere, { kind: 'candidate-failure', role: 'candidate', script: f(2) })
  })

  test.each([
    ['test-1 fails, so its shard is skipped', { 1: { [f(1)]: FAIL, [f(24)]: { outcome: 'notrun', reason: `dependency:${f(1)}` } } }, { kind: 'candidate-failure', script: f(1), shard: 1 }],
    [
      'test-1 fails in one shard of two',
      { 2: { [f(1)]: FAIL, [f(2)]: { outcome: 'notrun', reason: `dependency:${f(1)}` }, [f(3)]: { outcome: 'notrun', reason: `dependency:${f(1)}` }, [f(5)]: { outcome: 'notrun', reason: `dependency:${f(1)}` } } },
      { kind: 'candidate-failure', script: f(1), shard: 2 },
    ],
    ['a script is skipped for test-1', { 1: { [f(24)]: { outcome: 'notrun', reason: `dependency:${f(1)}` } } }, { kind: 'notrun', script: f(24), shard: 1 }],
  ] as const)('a candidate test-1 failure or a notrun for test-1 fails at once, whatever the reference says: %s', (_label, specs, reason) => {
    const candidate = roleRun(CAND, specs)

    expectImmediateFail(verdict(candidate), { ...reason, role: 'candidate' })
    expect(verdict(candidate, roleRun(refPlan(), { 1: { [f(1)]: FAIL } }))).toMatchObject({ outcome: 'fail', excused: [] })
  })

  test.each([
    ['unsafe cleanup', { 1: { [f(24)]: { outcome: 'notrun', reason: 'unsafe-cleanup' } }, 2: { [f(5)]: FAIL } }, f(24), f(5)],
    ['fail-fast', { 1: { [f(24)]: { outcome: 'notrun', reason: 'fail-fast' } }, 2: { [f(5)]: FAIL } }, f(24), f(5)],
    ['a prerequisite that passed', { 1: { [f(24)]: FAIL }, 2: { [f(3)]: { outcome: 'notrun', reason: `dependency:${f(2)}` } } }, f(3), f(24)],
  ] as const)('a notrun for %s is never excused, even by a failing reference', (_label, specs, skipped, failed) => {
    const candidate = roleRun(CAND, specs)

    expectImmediateFail(verdict(candidate), { kind: 'notrun', role: 'candidate', script: skipped })
    expect(verdict(candidate, roleRun(refPlan(failed), { 1: { [failed]: FAIL } })).outcome).toBe('fail')
  })

  test('an unfinished script fails the gate with no reference run', () => {
    expectImmediateFail(verdict(roleRun(CAND, { 1: { [f(24)]: { outcome: 'unfinished' } }, 2: { [f(5)]: FAIL } })), {
      kind: 'unfinished',
      role: 'candidate',
      shard: 1,
      script: f(24),
    })
  })

  test.each([
    ['has no runner line', null],
    ['was stopped at its deadline', 'deadline'],
    ['exited without its done marker', 'exited'],
  ] as const)('a shard whose runner %s fails the gate, even when a script there failed and would go to the reference', (_label, runner) => {
    const specs = { [f(24)]: FAIL }
    const v = verdict(roleRun(CAND, { 1: specs }, { 1: { runLog: shardLog(CAND.shards[0], specs, { runner }) } }))

    expectImmediateFail(v, { kind: 'unfinished', role: 'candidate', shard: 1, script: null })
  })

  test('a second runner line fails the gate', () => {
    const log = editLog(shardLog(CAND.shards[0]), (lines) => lines.flatMap((l) => (l === 'AD-GATE-RUNNER done' ? [l, l] : [l])))

    expectImmediateFail(verdict(roleRun(CAND, {}, { 1: { runLog: log } })), { kind: 'log-problem', role: 'candidate', shard: 1 })
  })

  test.each([
    ['no outcome line', 2, (lines: string[]) => lines.filter((l) => !l.startsWith(`AD-GATE-SCRIPT ${f(5)} `)), 'missing-script', f(5)],
    ['no expect line', 2, (lines: string[]) => lines.filter((l) => l !== `AD-GATE-EXPECT ${f(5)}`), 'missing-script', f(5)],
    ['a line for a script of another shard', 1, (lines: string[]) => lines.flatMap((l) => (l === 'AD-GATE-RUNNER done' ? [scriptLine(f(5)), l] : [l])), 'extra-script', f(5)],
    ['two outcome lines', 2, (lines: string[]) => lines.flatMap((l) => (l.startsWith(`AD-GATE-SCRIPT ${f(5)} `) ? [l, l] : [l])), 'duplicate-script', f(5)],
  ] as const)('%s fails the gate', (_label, shard, edit, kind, script) => {
    const log = editLog(shardLog(CAND.shards[shard - 1]), edit)

    expectImmediateFail(verdict(roleRun(CAND, {}, { [shard]: { runLog: log } })), { kind, role: 'candidate', shard, script })
  })

  test.each([
    ['with its setup verdict', SETUP_LOG],
    ['cut before its verdict', 'ad-gate: setup failed: no manifest\n'],
  ])('a setup failure (exit 2) fails the gate, %s', (_label, runLog) => {
    const v = verdict(roleRun(CAND, { 1: { [f(24)]: FAIL } }, { 2: { state: 'failed', exitCode: 2, runLog } }))

    expectImmediateFail(v, { kind: 'setup-failed', role: 'candidate', shard: 2 })
  })

  test.each(['timed-out', 'out-of-memory', 'disk-exceeded', 'build-failed', 'cancelled', 'rejected', 'infrastructure-error', 'running', 'queued'])(
    'a shard ending %s fails the gate, whatever its log says',
    (state) => {
      expectImmediateFail(verdict(roleRun(CAND, {}, { 1: { state, exitCode: null } })), { kind: 'scheduler-state', role: 'candidate', shard: 1 })
    },
  )

  test.each([
    ['succeeded (exit 0) beside a FAIL verdict', { [f(24)]: FAIL }, { state: 'succeeded', exitCode: 0 }],
    ['failed (exit 1) beside a PASS verdict', {}, { state: 'failed', exitCode: 1 }],
    ['failed with exit 0', { [f(24)]: FAIL }, { exitCode: 0 }],
    ['succeeded with exit 1', {}, { exitCode: 1 }],
  ] as const)('a scheduler state %s fails the gate with no reference run', (_label, specs, over) => {
    expectImmediateFail(verdict(roleRun(CAND, { 1: specs }, { 1: over })), { kind: 'scheduler-state', role: 'candidate', shard: 1 })
  })

  test("a FAIL verdict line when every line passes and the runner finished fails the gate", () => {
    const run = roleRun(CAND, {}, { 1: { state: 'failed', exitCode: 1, runLog: shardLog(CAND.shards[0], {}, { verdict: 'FAIL' }) } })

    expectImmediateFail(verdict(run), { kind: 'log-problem', role: 'candidate', shard: 1 })
  })

  test('a PASS verdict line beside a failed script fails the gate with no reference run', () => {
    const specs = { [f(24)]: FAIL }
    const run = roleRun(CAND, { 1: specs }, { 1: { state: 'succeeded', exitCode: 0, runLog: shardLog(CAND.shards[0], specs, { verdict: 'PASS' }) } })

    expectImmediateFail(verdict(run), { kind: 'log-problem', role: 'candidate', shard: 1 })
  })

  test.each([
    ['an OOM kill observed', true],
    ['result.json unreadable, so an OOM kill cannot be ruled out', null],
  ] as const)('a shard with %s fails the gate', (_label, oomKilled) => {
    expectImmediateFail(verdict(roleRun(CAND, {}, { 1: { oomKilled } })), { kind: 'scheduler-state', role: 'candidate', shard: 1 })
  })

  test('a shard with no OOM kill passes', () => {
    expect(verdict(roleRun(CAND, {}, { 1: { oomKilled: false }, 2: { oomKilled: false } })).outcome).toBe('pass')
  })

  test.each([
    ['no result for a planned shard', (shards: ShardResult[]) => shards.filter((s) => s.shard !== 2), 2],
    ['two results for one shard', (shards: ShardResult[]) => [...shards, shards[1]], 2],
    ['a result for no planned shard', (shards: ShardResult[]) => [...shards, { ...shards[1], shard: 3, jobId: 'j-fixture-s3' }], 3],
  ] as const)('%s fails the gate', (_label, edit, shard) => {
    const run = roleRun(CAND)

    expectImmediateFail(verdict({ plan: CAND, shards: edit([...run.shards]) }), { kind: 'scheduler-state', role: 'candidate', shard })
  })

  test.each(UNSOUND_PLANS)('a candidate plan with %s fails the gate', (_label, p) => {
    const run = roleRun(CAND)

    expectImmediateFail(verdict({ plan: p, shards: run.shards }), { kind: 'plan-coverage', role: 'candidate' })
  })

  test('a candidate plan with no filter shard fails the gate', () => {
    const p = candWith((shards) => shards.map((shard) => ({ ...shard, filterRegression: false })))

    expectImmediateFail(verdict(roleRun(p)), { kind: 'filter', role: 'candidate', shard: null })
  })

  test('a manifest or checksum mismatch fails the gate, with no reference run', () => {
    const problems = ['candidate binary sha256 differs from the manifest']

    expectImmediateFail(verdict(roleRun(CAND), null, problems), { kind: 'manifest-mismatch', role: null })
    expect(verdict(roleRun(CAND, { 1: { [f(24)]: FAIL } }), null, problems)).toMatchObject({ outcome: 'fail', referenceScripts: [] })
  })

  test.each([
    ['no run.log', { runLog: null }, 'no-run-log'],
    ['a run.log with no verdict line', { runLog: editLog(shardLog(CAND.shards[0]), (lines) => lines.filter((l) => !l.startsWith('AD-GATE PASS'))) }, 'log-problem'],
    ['a malformed gate line', { runLog: editLog(shardLog(CAND.shards[0]), (lines) => ['AD-GATE-SCRIPT ../evil.sh pass 1', ...lines]) }, 'log-problem'],
  ] as const)('%s fails the gate', (_label, over, kind) => {
    expectImmediateFail(verdict(roleRun(CAND, {}, { 1: over })), { kind, role: 'candidate', shard: 1 })
  })

  test.each([
    ['fails', 2, shardLog(CAND.shards[1], {}, { filter: 'fail' })],
    ['is skipped in its shard', 2, shardLog(CAND.shards[1], {}, { filter: 'skipped' })],
    ['also runs in another shard', 1, shardLog(CAND.shards[0], {}, { filter: 'pass' })],
    ['has no line in a shard', 1, shardLog(CAND.shards[0], {}, { filter: null })],
  ] as const)('the filter regression %s: the gate fails', (_label, shard, runLog) => {
    expectImmediateFail(verdict(roleRun(CAND, {}, { [shard]: { runLog } })), { kind: 'filter', role: 'candidate' })
  })

  const REF = refPlan(f(24))
  test.each([
    ['its shard timed out', roleRun(REF, { 1: { [f(24)]: FAIL } }, { 1: { state: 'timed-out', exitCode: null } })],
    ['its setup failed', roleRun(REF, {}, { 1: { state: 'failed', exitCode: 2, runLog: SETUP_LOG } })],
    ['its log has no verdict line', roleRun(REF, {}, { 1: { runLog: editLog(shardLog(REF.shards[0], { [f(24)]: FAIL }), (lines) => lines.filter((l) => !l.startsWith('AD-GATE FAIL'))) } })],
    ['its runner exited without its done marker', roleRun(REF, { 1: { [f(24)]: FAIL } }, { 1: { runLog: shardLog(REF.shards[0], { [f(24)]: FAIL }, { runner: 'exited' }) } })],
    ['an OOM kill was observed there', roleRun(REF, { 1: { [f(24)]: FAIL } }, { 1: { oomKilled: true } })],
    ['its plan does not cover its scripts', { plan: { ...REF, scripts: [...REF.scripts, f(5)] }, shards: roleRun(REF, { 1: { [f(24)]: FAIL } }).shards }],
    ['it has no outcome for the failed script', roleRun(REF, {}, { 1: { runLog: editLog(shardLog(REF.shards[0]), (lines) => lines.filter((l) => !l.startsWith(`AD-GATE-SCRIPT ${f(24)} `))) } })],
    ['the failed script is unfinished there', roleRun(REF, { 1: { [f(24)]: { outcome: 'unfinished' } } })],
    ['test-1 fails there, so the failed script is skipped', roleRun(REF, { 1: { [f(1)]: FAIL, [f(24)]: { outcome: 'notrun', reason: `dependency:${f(1)}` } } })],
    ['it has no shard result', { plan: REF, shards: [] }],
  ] as const)('an incomplete reference run never passes: %s', (_label, reference) => {
    const v = verdict(roleRun(CAND, { 1: { [f(24)]: FAIL } }), reference)

    expect(v).toMatchObject({ outcome: 'fail', excused: [] })
    expectReason(v, { kind: 'reference-incomplete', role: 'reference' })
  })

  test('a candidate failure the reference only skips, behind its own failed prerequisite, is not excused', () => {
    const candidate = roleRun(CAND, { 2: { [f(3)]: FAIL } })
    const reference = roleRun(refPlan(f(2), f(3)), { 1: { [f(2)]: FAIL, [f(3)]: { outcome: 'notrun', reason: `dependency:${f(2)}` } } })
    const v = verdict(candidate, reference)

    expect(v).toMatchObject({ outcome: 'fail', excused: [] })
    expectReason(v, { kind: 'reference-incomplete', role: 'reference', script: f(3) })
  })

  test('a reference whose test-1 fails excuses nothing, even a candidate failure it runs and fails too', () => {
    const v = verdict(roleRun(CAND, { 1: { [f(24)]: FAIL } }), roleRun(REF, { 1: { [f(1)]: FAIL, [f(24)]: FAIL } }))

    expect(v).toMatchObject({ outcome: 'fail', excused: [] })
    expectReason(v, { kind: 'reference-incomplete', role: 'reference', script: f(1) })
  })
})

// --- submitCommands ---

const SETTINGS: SubmitSettings = {
  jobsched: '/opt/job-scheduler/bin/jobsched',
  context: '/gate-out/context-candidate',
  cscbVersion: '9.8.7',
  role: 'candidate',
  channel: 'C0FAKE00001',
  burstDriver: null,
}

/** Each option's values before `--`, by flag. */
function optionsOf(argv: readonly string[]): Map<string, string[]> {
  const options = new Map<string, string[]>()
  const end = argv.indexOf('--')
  for (let index = 2; index < end; index += 1) {
    if (!argv[index].startsWith('--')) continue
    const value = argv[index + 1]
    if (value !== undefined && !value.startsWith('--')) options.set(argv[index], [...(options.get(argv[index]) ?? []), value])
    else options.set(argv[index], [...(options.get(argv[index]) ?? [])])
  }
  return options
}

/** An argv's `--env` values, by key. */
function envOf(argv: readonly string[]): Map<string, string> {
  return new Map((optionsOf(argv).get('--env') ?? []).map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]))
}

/** The shard an argv submits, by its `--name`'s `-s<k>`. */
function shardOf(plan: ShardPlan, argv: readonly string[]): PlannedShard {
  const name = optionsOf(argv).get('--name')![0]
  return plan.shards.find((shard) => name.endsWith(`-s${shard.shard}`))!
}

describe('submitCommands (dry run)', () => {
  test.each([1, 2, 6])('test-31 alone among timing scripts has one exclusive batch (%d requested shards)', count => {
    const p = plan({ shards: count })
    const isolated = p.shards.filter(s => s.scripts.includes(f(31)))
    expect(isolated).toHaveLength(1)
    expect(isolated[0]!.scripts).toEqual([f(1), f(31)])
    expect(planProblems(p)).toEqual([])
    expect(sortCanonical(p.shards.flatMap(s => s.scripts.slice(1)))).toEqual(sortCanonical(DEFAULT_SET.filter(n => n !== f(1))))
    const commands = submitCommands(SETTINGS, p)
    for (const command of commands) {
      const scripts = command.slice(command.indexOf('--') + 1)
      expect(command.includes('--exclusive')).toBe(scripts.includes(f(31)))
      expect(optionsOf(command).get('--out-max')).toEqual(scripts.includes(f(31)) ? ['1g'] : undefined)
      if (scripts.includes(f(31))) expect(scripts).toEqual([f(1), f(31)])
    }
  })

  test('selecting only test-31 produces one exclusive job without a burst driver', () => {
    const p = plan({ only: ['test-31'], shards: 1, filterRegression: false })
    expect(p.shards.map(s => s.scripts)).toEqual([[f(1), f(31)]])
    const [command] = submitCommands(SETTINGS, p)
    expect(command).toContain('--exclusive')
    expect(command).not.toContain('--cgroups')
    expect(optionsOf(command).get('--cpus')).toEqual(['5'])
    expect(optionsOf(command).get('--out-max')).toEqual(['1g'])
  })
  test('one submit per shard, the longest expected total first, the lowest k on a tie', () => {
    const p: ShardPlan = {
      scripts: [f(1), f(5), f(24), f(26)],
      shards: [
        makeShard({ shard: 1, scripts: [f(1), f(5)], expectedSeconds: 100, filterRegression: true }),
        makeShard({ shard: 2, scripts: [f(1), f(24)], expectedSeconds: 900, filterRegression: false }),
        makeShard({ shard: 3, scripts: [f(1), f(26)], expectedSeconds: 900, filterRegression: false }),
      ],
    }

    expect(submitCommands(SETTINGS, p).map((argv) => optionsOf(argv).get('--name'))).toEqual([
      ['adg-9.8.7-cand-s2'],
      ['adg-9.8.7-cand-s3'],
      ['adg-9.8.7-cand-s1'],
    ])
  })

  test('each command submits its shard with the planned resources, timeout, filter switch and scripts', () => {
    const commands = submitCommands(SETTINGS, CAND)

    expect(commands).toHaveLength(CAND.shards.length)
    for (const argv of commands) {
      const shard = shardOf(CAND, argv)
      const options = optionsOf(argv)
      const timeoutMinutes = Math.ceil((2 * shard.expectedSeconds + 30 * 60) / 60)
      const env = envOf(argv)

      expect(argv.slice(0, 2)).toEqual([SETTINGS.jobsched, 'submit'])
      expect(Object.fromEntries(['--context', '--name', '--channel', '--network', '--cpus', '--memory', '--disk', '--timeout'].map((flag) => [flag, options.get(flag)]))).toEqual({
        '--context': [SETTINGS.context],
        '--name': [`adg-9.8.7-cand-s${shard.shard}`],
        '--channel': [SETTINGS.channel],
        '--network': ['off'],
        '--cpus': ['2'],
        '--memory': ['4g'],
        '--disk': ['20g'],
        '--timeout': [`${timeoutMinutes}m`],
      })
      expect(options.get('--name')![0]).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/)
      expect(env.get('GATE_FILTER')).toBe(shard.filterRegression ? '1' : '0')
      expect(env.get('GATE_DEADLINE_S')).toMatch(/^[1-9][0-9]*$/)
      expect(Number(env.get('GATE_DEADLINE_S'))).toBeLessThan(timeoutMinutes * 60)
      expect(env.has('GATE_INJECT_FAIL')).toBe(false)
      expect(argv.slice(argv.indexOf('--') + 1)).toEqual([...shard.scripts])
    }
  })

  test('the timeout is twice the expected total plus 30 min, in whole minutes rounded up', () => {
    const p: ShardPlan = {
      scripts: [f(1), f(24), f(26)],
      shards: [
        makeShard({ shard: 1, scripts: [f(1), f(24)], expectedSeconds: 1501, filterRegression: true }),
        makeShard({ shard: 2, scripts: [f(1), f(26)], expectedSeconds: 1500, filterRegression: false }),
      ],
    }

    expect(submitCommands(SETTINGS, p).map((argv) => optionsOf(argv).get('--timeout'))).toEqual([['81m'], ['80m']])
  })

  test('a reference run names its jobs ref', () => {
    const [argv] = submitCommands({ ...SETTINGS, role: 'reference' }, refPlan(f(24)))

    expect(optionsOf(argv).get('--name')).toEqual(['adg-9.8.7-ref-s1'])
  })

  test('an injected failure is passed only to the shard that runs it, in run order', () => {
    const commands = submitCommands({ ...SETTINGS, injectFail: [f(24), f(5), f(2)] }, CAND)
    const injected = Object.fromEntries(commands.map((argv) => [shardOf(CAND, argv).shard, envOf(argv).get('GATE_INJECT_FAIL')]))

    expect(injected).toEqual({ 1: f(24), 2: `${f(2)} ${f(5)}` })
  })
})

// --- Burst-driver shards (b.ya4) ---

/** Two of v0.19.1's burst-driver scripts (BURST_DRIVER_SCRIPTS). */
const THREAD_BURST = 'test-44-fmk-thread-burst.sh'
const MEMBERSHIP_LOAD = 'test-51-fmk-membership-load-transient.sh'

/** v0.19.1's manifest block: its CPUS_PER_SHARD 2 plus DRIVER_CPUS 2, by the kit's own pattern. */
const BURST_V0191: BurstDriver = { cpus: 4, pattern: BURST_DRIVER_SCRIPTS.source }
/** v0.19.0's: DRIVER_CPUS 1, so 3, as its CI gave its burst shards. */
const BURST_V0190: BurstDriver = { cpus: 3, pattern: BURST_DRIVER_SCRIPTS.source }

// Independent workload inventory: do not infer timing isolation from manifest metadata.
const ACK = f(31)
const OPEN_MEMBERSHIP = 'test-48-fmk-membership-load-open.sh'
const TIMING_FILES = [THREAD_BURST, OPEN_MEMBERSHIP, MEMBERSHIP_LOAD, ACK]
const isTiming = (name: string): boolean => TIMING_FILES.includes(name)

// --- b.sms: the network class is numeric and preserves whole scheduling units ---

const DELIVERY_UPGRADE = 'test-75-fmk-agent-delivery-upgrade.sh'
const NETWORK_NAMES = [f(1), f(2), f(3), f(5), f(6), f(7), f(8), f(9), f(13), f(20), f(21), THREAD_BURST, ACK, DELIVERY_UPGRADE]
const NETWORK_REQUIRES = { [f(3)]: 'test-2', [f(20)]: 'test-3', [f(21)]: 'test-2', [DELIVERY_UPGRADE]: 'test-6' }
const NETWORK_DURATIONS = durationsText([[1, 10], [2, 5], [3, 7], [5, 90], [6, 11], [7, 50], [8, 40], [9, 30], [20, 100], [21, 13], [31, 5], [44, 300], [75, 200]])
const ONLINE_FILES = [f(1), f(2), f(3), f(6), f(20), f(21), DELIVERY_UPGRADE]

function networkPlan(overrides: Partial<PlanInput> = {}): ShardPlan {
  return planShards({ scripts: scriptsOf(NETWORK_NAMES, NETWORK_REQUIRES), durations: NETWORK_DURATIONS, shards: 4, filterRegression: true, ...overrides })
}

describe('b.sms network planning', () => {
  test.each([
    ['default candidate', undefined, true],
    ['selected candidate', ['test-20', 'test-21', 'test-75'], true],
    ['reference subset', ['test-20', 'test-21', 'test-75'], false],
  ] as const)('%s keeps both online units, transitive prerequisites and shared dependents together', (_label, only, filterRegression) => {
    const p = networkPlan({ only, filterRegression })
    expect(p.shards.filter(s => s.scripts.includes(f(20))).map(s => s.scripts)).toEqual([ONLINE_FILES])
    expect(p.shards.filter(s => networkOf(s) === 'on').map(s => s.scripts)).toEqual([ONLINE_FILES])
    expect(p.shards.find(s => networkOf(s) === 'on')!.expectedSeconds).toBe(346)
    expect(p.shards.filter(s => networkOf(s) !== 'on').map(networkOf)).toEqual(p.shards.filter(s => networkOf(s) !== 'on').map(() => 'off'))
    expect(sortCanonical(p.shards.flatMap(s => s.scripts.slice(1)))).toEqual(p.scripts.filter(file => file !== f(1)))
    expect(p.shards.filter(s => s.filterRegression)).toHaveLength(filterRegression ? 1 : 0)
    expect(p.scripts).not.toContain(f(13))
    expect(planProblems(p)).toEqual([])
  })

  test.each([1, 2, 4, 6])('N=%d preserves ordinary allocation, one online shard, one timing batch and one smallest filter', shards => {
    const p = networkPlan({ shards })
    const ordinaryCount = shards <= 2 ? 1 : shards - 2
    expect(p.shards.map(s => s.shard)).toEqual(Array.from({ length: ordinaryCount + 2 }, (_, i) => i + 1))
    expect(p.shards.map(networkOf)).toEqual([...Array(ordinaryCount).fill('off'), 'on', 'off'])
    expect(p.shards.map(s => s.scripts[0])).toEqual(Array(ordinaryCount + 2).fill(f(1)))
    expect(p.shards.filter(s => s.scripts.some(isTiming)).map(s => s.scripts)).toEqual([[f(1), THREAD_BURST, ACK]])
    expect(p.shards.at(-1)!.expectedSeconds).toBe(315)
    expect(p.shards[ordinaryCount].scripts).toEqual(ONLINE_FILES)
    expect(sortCanonical(p.shards.slice(0, ordinaryCount).flatMap(s => s.scripts.slice(1)))).toEqual([f(5), f(7), f(8), f(9)])
    const smallest = [...p.shards].sort((a, b) => a.expectedSeconds - b.expectedSeconds || a.shard - b.shard)[0]
    expect(p.shards.filter(s => s.filterRegression).map(s => s.shard)).toEqual([smallest.shard])
    expect(p).toEqual(networkPlan({ shards, scripts: [...scriptsOf(NETWORK_NAMES, NETWORK_REQUIRES)].reverse() }))
    expect(planProblems(p)).toEqual([])
  })

  test.each([1, 2, 4, 6])('an online-only N=%d selection stays one job, eligible for the filter', shards => {
    const p = networkPlan({ shards, only: ['test-20', 'test-75'] })
    expect(p.shards.map(s => [networkOf(s), s.scripts, s.filterRegression])).toEqual([
      ['on', ONLINE_FILES.filter(file => file !== f(21)), true],
    ])
  })

  test.each([
    ['test-20', [f(1), f(2), f(3), f(20)], 'on'],
    ['test-75', [f(1), f(6), DELIVERY_UPGRADE], 'on'],
    ['test-5', [f(1), f(5)], 'off'],
  ] as const)('a reference selecting %s adds only its prerequisites, even when both network scripts exist at the tag', (script, files, network) => {
    const p = networkPlan({ only: [script], filterRegression: false })
    expect(p.shards.map(s => [s.scripts, networkOf(s), s.filterRegression])).toEqual([[files, network, false]])
    expect(p.scripts).toEqual([...files])
  })

  test('a small online shard can own the filter beside ordinary and timing work', () => {
    const p = networkPlan({ durations: durationsText([[1, 1], [2, 1], [3, 1], [5, 50], [6, 1], [7, 40], [8, 30], [9, 20], [20, 1], [21, 1], [31, 1], [44, 100], [75, 1]]) })
    expect(p.shards.filter(s => s.filterRegression).map(s => [networkOf(s), s.expectedSeconds, s.scripts])).toEqual([['on', 7, ONLINE_FILES]])
  })

  test.each([
    ['older tag with test-20 but no test-75', [f(1), f(5), f(20)], [[f(1), f(20)]]],
    ['older tag with neither', [f(1), f(5)], []],
    ['bootstrap alone', [f(1)], []],
    ['renamed slugs', [f(1), 'test-20-renamed.sh', 'test-75-renamed.sh'], [[f(1), 'test-20-renamed.sh', 'test-75-renamed.sh']]],
    ['network slug on another number', [f(1), 'test-6-fmk-old-binary.sh'], []],
  ] as const)('%s classifies only present script numbers, without body or version inference', (_label, names, online) => {
    const p = networkPlan({ scripts: scriptsOf(names, {}), durations: null })
    expect(p.shards.filter(s => networkOf(s) === 'on').map(s => s.scripts)).toEqual([...online])
    expect(p.shards.map(networkOf)).toEqual(p.shards.map(s => online.some(files => files.includes(s.scripts.at(-1)!)) ? 'on' : 'off'))
    expect(p.scripts).toEqual(sortCanonical([...names]))
  })

  test.each([['default', undefined], ['selected', ['test-75']]] as const)('a transitive prerequisite reaching excluded test-13 is refused (%s)', (_label, only) => {
    const scripts = scriptsOf([f(1), f(13), f(20), DELIVERY_UPGRADE], { [f(20)]: 'test-13', [DELIVERY_UPGRADE]: 'test-20' })
    expect(() => networkPlan({ scripts, only })).toThrow(new Error(`ad-gate: ${f(13)} ${NOT_RUNNABLE}`))
  })

  test.each([THREAD_BURST, ACK])('a network unit mixed with %s is refused before the ACK rule', timing => {
    const scripts = scriptsOf([f(1), f(2), f(20), timing], { [f(20)]: 'test-2', [timing]: 'test-20' })
    expect(() => networkPlan({ scripts })).toThrow(new Error(`ad-gate: network-dependent scheduling unit mixes with timing work: ${[f(2), f(20), timing].join(', ')}`))
  })
})

/** Malformed persisted input crosses the real validators without changing production types. */
function networkFixturePlan(rows: readonly { scripts: readonly string[]; network?: unknown }[]): ShardPlan {
  return JSON.parse(JSON.stringify({
    scripts: sortCanonical([...new Set(rows.flatMap(row => row.scripts))]),
    shards: rows.map((row, i) => ({ shard: i + 1, expectedSeconds: 30, filterRegression: i === 0, ...row })),
  })) as ShardPlan
}

const NETWORK_PLAN_PROBLEMS = [
  ['missing', [{ scripts: [f(1), f(5)] }], ['shard 1 has no valid network setting']],
  ['invalid', [{ scripts: [f(1), f(20)], network: 'ON' }], ['shard 1 has no valid network setting', 'shard 1 needs network on']],
  ['offline network script', [{ scripts: [f(1), f(20)], network: 'off' }], ['shard 1 needs network on']],
  ['unnecessary network', [{ scripts: [f(1), f(5)], network: 'on' }], ['shard 1 enables network without a network script']],
  ['network plus timing', [{ scripts: [f(1), f(20), ACK], network: 'on' }], ['shard 1 mixes network and timing work']],
  ['offline network plus timing', [{ scripts: [f(1), f(20), ACK], network: 'off' }], ['shard 1 needs network on', 'shard 1 mixes network and timing work']],
  ['online timing without a network script', [{ scripts: [f(1), ACK], network: 'on' }], ['shard 1 enables network without a network script', 'shard 1 mixes network and timing work']],
  ['two online shards', [{ scripts: [f(1), f(20)], network: 'on' }, { scripts: [f(1), DELIVERY_UPGRADE], network: 'on' }], ['more than one network shard in this release/role plan']],
] as const

describe('b.sms network plan validation and submission', () => {
  test.each(NETWORK_PLAN_PROBLEMS)('planProblems diagnoses %s exactly', (_label, rows, problems) => {
    expect(planProblems(networkFixturePlan(rows))).toEqual([...problems])
  })

  test.each(NETWORK_PLAN_PROBLEMS)('submitCommands refuses %s in a hand-built plan', (_label, rows, problems) => {
    expect(() => submitCommands(SETTINGS, networkFixturePlan(rows))).toThrow(new Error(`the plan has invalid network assignments: ${problems.join('; ')}`))
  })

  test.each(['candidate', 'reference'] as const)('%s submission emits exactly one network flag per job and ordinary online resources', role => {
    const p = networkPlan({ filterRegression: role === 'candidate' })
    const commands = submitCommands({ ...SETTINGS, role, burstDriver: BURST_V0191 }, p)
    expect(commands.map(argv => shardOf(p, argv).shard)).toEqual([...p.shards].sort((a, b) => b.expectedSeconds - a.expectedSeconds || a.shard - b.shard).map(s => s.shard))
    for (const argv of commands) {
      const shard = shardOf(p, argv)
      expect(optionsOf(argv).get('--network')).toEqual([shard.scripts.includes(f(20)) ? 'on' : 'off'])
      if (!shard.scripts.includes(f(20))) continue
      expect(argv).not.toContain('--exclusive')
      expect(argv).not.toContain('--cgroups')
      expect(argv).not.toContain('--out-max')
      expect(optionsOf(argv).get('--cpus')).toEqual(['2'])
      expect(optionsOf(argv).get('--memory')).toEqual(['4g'])
      expect(optionsOf(argv).get('--disk')).toEqual(['20g'])
      expect(argv.slice(argv.indexOf('--') + 1)).toEqual(ONLINE_FILES)
    }
  })
})

describe('b.sms fixed online estimates', () => {
  test.each([
    ['online only', 6, [{ ordinarySeconds: 0, timingSeconds: 0, networkSeconds: 600 }], { perRelease: 4, jobs: 1, rounds: 1, seconds: 600 }],
    ['online limits the ordinary lane', 4, [{ ordinarySeconds: 900, timingSeconds: 0, networkSeconds: 600 }], { perRelease: 4, jobs: 4, rounds: 1, seconds: 600 }],
    ['timing reserves one slot beside online work', 3, [{ ordinarySeconds: 1200, timingSeconds: 100, networkSeconds: 600 }], { perRelease: 6, jobs: 6, rounds: 3, seconds: 900 }],
    ['one slot serializes every class', 1, [{ ordinarySeconds: 800, timingSeconds: 100, networkSeconds: 600 }], { perRelease: 4, jobs: 4, rounds: 3, seconds: 1500 }],
    ['heterogeneous releases share non-exclusive slots', 2, [{ ordinarySeconds: 0, timingSeconds: 50, networkSeconds: 600 }, { ordinarySeconds: 0, timingSeconds: 100, networkSeconds: 300 }], { perRelease: 4, jobs: 4, rounds: 2, seconds: 900 }],
  ] as const)('%s', (_label, free, work, expected) => {
    expect(fastestShardCount(free, work.length, work)).toEqual(expected)
  })

  test('omitting or zeroing networkSeconds preserves the numeric and existing structured estimate', () => {
    for (const free of [0, 1, 3, 6]) {
      const ordinary = [{ ordinarySeconds: TABLE_WORK_SECONDS, timingSeconds: 0 }]
      expect(fastestShardCount(free, 1, ordinary)).toEqual(fastestShardCount(free, 1, TABLE_WORK_SECONDS))
      expect(fastestShardCount(free, 1, ordinary.map(row => ({ ...row, networkSeconds: 0 })))).toEqual(fastestShardCount(free, 1, ordinary))
    }
  })
})

describe('one AD timing batch (b.4uo)', () => {
  test.each([1, 2, 6])('folds timing units into one batch, leaving ordinary units on LPT shards (--shards %d)', shards => {
    const names = [f(1), f(2), f(3), f(5), ...TIMING_FILES]
    const input: PlanInput = { scripts: scriptsOf(names), durations: durationsText([[1, 10], [2, 5], [3, 5], [5, 100], [31, 7], [44, 30], [48, 20], [51, 40]]), shards, filterRegression: true }
    const p = planShards(input)
    expect(p).toEqual(planShards({ ...input, scripts: [...input.scripts].reverse() }))
    const batches = p.shards.filter(shard => shard.scripts.some(isTiming))
    expect(batches).toHaveLength(1)
    expect(batches[0]!.scripts).toEqual([f(1), THREAD_BURST, OPEN_MEMBERSHIP, MEMBERSHIP_LOAD, ACK])
    expect(batches[0]!.expectedSeconds).toBe(107)
    expect(p.shards.filter(shard => !shard.scripts.some(isTiming))).toHaveLength(shards === 6 ? 2 : 1)
    const ordinary = p.shards.filter(shard => !shard.scripts.some(isTiming)).sort((a, b) => b.expectedSeconds - a.expectedSeconds)
    expect(ordinary.map(shard => [shard.scripts, shard.expectedSeconds])).toEqual(shards === 6
      ? [[[f(1), f(5)], 110], [[f(1), f(2), f(3)], 20]]
      : [[[f(1), f(2), f(3), f(5)], 120]])
    expect(sortCanonical(p.shards.flatMap(shard => shard.scripts.slice(1)))).toEqual(sortCanonical(names.filter(name => name !== f(1))))
    expect(p.shards.filter(shard => shard.filterRegression)).toHaveLength(1)
    expect(planProblems(p)).toEqual([])
  })

  test.each([
    ['ACK only', [ACK], [f(1), ACK]],
    ['bursts only', [OPEN_MEMBERSHIP, THREAD_BURST], [f(1), THREAD_BURST, OPEN_MEMBERSHIP]],
    ['ACK and bursts', [ACK, OPEN_MEMBERSHIP, THREAD_BURST], [f(1), THREAD_BURST, OPEN_MEMBERSHIP, ACK]],
  ] as const)('%s makes one selected batch without adding unselected timing scripts', (_name, only, expected) => {
    const p = planShards({ scripts: scriptsOf([f(1), f(5), ...TIMING_FILES]), durations: null, shards: 6, filterRegression: false, only })
    expect(p.shards.map(shard => shard.scripts)).toEqual([[...expected]])
    expect(p.shards.some(shard => shard.filterRegression)).toBe(false)
  })

  test('keeps an ordinary prerequisite in its timing unit before the dependent burst', () => {
    const p = planShards({ scripts: scriptsOf([f(1), f(5), THREAD_BURST, OPEN_MEMBERSHIP, ACK], { [THREAD_BURST]: 'test-5' }), durations: null, shards: 6, filterRegression: true })
    expect(p.shards.map(shard => shard.scripts)).toEqual([[f(1), f(5), THREAD_BURST, OPEN_MEMBERSHIP, ACK]])
  })

  test('refuses a future burst dependency on ACK because ACK must run last', () => {
    expect(() => planShards({ scripts: scriptsOf([f(1), THREAD_BURST, ACK], { [THREAD_BURST]: 'test-31' }), durations: null, shards: 6, filterRegression: false })).toThrow(/test-31|ACK/)
  })

  test.each([3, 4, 5])('declared historical CPUs %d remain facts while direct submission requests exclusive 5', cpus => {
    const driver = { cpus, pattern: BURST_DRIVER_SCRIPTS.source }
    const before = JSON.stringify(driver)
    const commands = submitCommands({ ...SETTINGS, burstDriver: driver }, BURST_PLAN)
    expect(commands).toEqual([burstS2Argv('5', true), ORDINARY_S1_ARGV])
    expect(JSON.stringify(driver)).toBe(before)
  })

  test('direct submission refuses a required CPU size above 5', () => {
    expect(BURST_SHARD_CPUS_MAX).toBe(5)
    expect(() => submitCommands({ ...SETTINGS, burstDriver: { cpus: 6, pattern: BURST_DRIVER_SCRIPTS.source } }, BURST_PLAN)).toThrow(/5/)
  })

  test.each([THREAD_BURST, ACK])('missing middle/last result %s fails despite a PASS verdict', missing => {
    const p: ShardPlan = { scripts: sortCanonical([f(1), THREAD_BURST, OPEN_MEMBERSHIP, ACK]), shards: [makeShard({ shard: 1, scripts: [f(1), THREAD_BURST, OPEN_MEMBERSHIP, ACK], expectedSeconds: 100, filterRegression: true })] }
    const role = roleRun(p)
    const result = role.shards[0]!
    const runLog = editLog(result.runLog!, lines => lines.filter(line => !line.startsWith(`AD-GATE-SCRIPT ${missing} `)))
    expect(verdict({ ...role, shards: [{ ...result, runLog }] }).outcome).toBe('fail')
  })
})

/** An ordinary shard (s1, the filter's) and a burst-driver shard (s2), the burst one longer. */
const BURST_PLAN: ShardPlan = {
  scripts: [f(1), f(5), THREAD_BURST, MEMBERSHIP_LOAD],
  shards: [
    makeShard({ shard: 1, scripts: [f(1), f(5)], expectedSeconds: 100, filterRegression: true }),
    makeShard({ shard: 2, scripts: [f(1), THREAD_BURST, MEMBERSHIP_LOAD], expectedSeconds: 600, filterRegression: false }),
  ],
}

describe('AD submission boundary timing guards (TR-2)', () => {
  const ordinary: PlannedShard = makeShard({ shard: 1, scripts: [f(1), f(5)], expectedSeconds: 20, filterRegression: true })
  const timing: PlannedShard = makeShard({ shard: 2, scripts: [f(1), THREAD_BURST, ACK], expectedSeconds: 50, filterRegression: false })
  const valid: ShardPlan = { scripts: sortCanonical([f(1), f(5), THREAD_BURST, ACK]), shards: [ordinary, timing] }

  test('a valid partition reaches one exclusive 5-CPU batch beside ordinary work', () => {
    expect(planProblems(valid)).toEqual([])
    const commands = submitCommands(SETTINGS, valid)
    expect(commands).toHaveLength(2)
    const batch = commands.find(argv => argv.includes(THREAD_BURST))!
    expect(batch).toContain('--exclusive')
    expect(optionsOf(batch).get('--cpus')).toEqual(['5'])
    expect(batch.slice(batch.indexOf('--') + 1)).toEqual([...timing.scripts])
  })

  test.each([
    ['two timing batches', [ordinary,
      { ...timing, scripts: [f(1), THREAD_BURST], expectedSeconds: 30 },
      { ...timing, shard: 3, scripts: [f(1), ACK], expectedSeconds: 30 },
    ], 'more than one timing batch in this release/role plan', /one timing batch per release and role/],
    ['ACK before a burst', [ordinary, { ...timing, scripts: [f(1), ACK, THREAD_BURST] }], 'shard 2 does not run test-31 last', /test-31 must run last/],
  ] as const)('rejects %s in both plan validation and direct submission', (_label, shards, problem, refusal) => {
    const invalid: ShardPlan = { ...valid, shards }
    // Only the timing invariant is broken: numbering, filter ownership and
    // exactly-once partition are otherwise the valid control's.
    expect(planProblems(invalid)).toEqual([problem])
    expect(() => submitCommands(SETTINGS, invalid)).toThrow(refusal)
  })
})

/** BURST_PLAN's s1 as submitted before b.ya4, and still for any shard holding no burst-driver script. */
const ORDINARY_S1_ARGV = [
  SETTINGS.jobsched, 'submit',
  '--context', SETTINGS.context,
  '--name', 'adg-9.8.7-cand-s1',
  '--channel', SETTINGS.channel,
  '--bot', 'horde_dev_claude_slack_channel_bots',
  '--network', 'off',
  '--cpus', '2',
  '--memory', '4g',
  '--disk', '20g',
  '--timeout', '34m',
  '--env', 'GATE_FILTER=1',
  '--env', `GATE_DEADLINE_S=${34 * 60 - 600}`,
  '--', f(1), f(5),
]

/** BURST_PLAN's exclusive s2 and, when `writable`, the scheduler's writable cgroup. */
function burstS2Argv(cpus: string, writable: boolean): string[] {
  return [
    SETTINGS.jobsched, 'submit',
    '--context', SETTINGS.context,
    '--name', 'adg-9.8.7-cand-s2',
    '--channel', SETTINGS.channel,
    '--bot', 'horde_dev_claude_slack_channel_bots',
    '--network', 'off',
    '--exclusive',
    ...(writable ? ['--cgroups', 'writable'] : []),
    '--cpus', cpus,
    '--memory', '4g',
    '--disk', '20g',
    '--out-max', '1g',
    '--timeout', '50m',
    '--env', 'GATE_FILTER=0',
    '--env', `GATE_DEADLINE_S=${50 * 60 - 600}`,
    '--', f(1), THREAD_BURST, MEMBERSHIP_LOAD,
  ]
}

describe('submitCommands: burst-driver shards (b.ya4)', () => {
  test("the fixtures are burst-driver scripts by the kit's rule; historical tag resources remain independent", () => {
    expect([THREAD_BURST, MEMBERSHIP_LOAD].every((file) => BURST_DRIVER_SCRIPTS.test(file))).toBe(true)
    expect([f(1), f(5)].some((file) => BURST_DRIVER_SCRIPTS.test(file))).toBe(false)
    expect(submitCommands({ ...SETTINGS, burstDriver: BURST_V0191 }, BURST_PLAN)).toEqual([burstS2Argv('5', true), ORDINARY_S1_ARGV])
  })

  test('a burst batch gets --cgroups writable and 5 CPUs; the ordinary shard keeps its exact argv', () => {
    expect(submitCommands({ ...SETTINGS, burstDriver: BURST_V0191 }, BURST_PLAN)).toEqual([burstS2Argv('5', true), ORDINARY_S1_ARGV])
  })

  test('a null-driver historical tag still gets an exclusive 5-CPU timing batch, without a cgroup split', () => {
    const commands = submitCommands({ ...SETTINGS, burstDriver: null }, BURST_PLAN)

    expect(commands).toEqual([burstS2Argv('5', false), ORDINARY_S1_ARGV])
    expect(commands.flat()).not.toContain('--cgroups')
  })

  test("v0.19.0's manifest retains 3 CPUs while the approved batch requests 5", () => {
    expect(submitCommands({ ...SETTINGS, burstDriver: BURST_V0190 }, BURST_PLAN)).toEqual([burstS2Argv('5', true), ORDINARY_S1_ARGV])
    expect(BURST_V0190.cpus).toBe(3)
  })

  test('a reference burst-driver shard gets the same options', () => {
    const [argv] = submitCommands({ ...SETTINGS, role: 'reference', burstDriver: BURST_V0191 }, refPlan(THREAD_BURST))

    expect([optionsOf(argv).get('--cgroups'), optionsOf(argv).get('--cpus'), optionsOf(argv).get('--out-max')]).toEqual([['writable'], ['5'], ['1g']])
  })

  test('a plan with no burst-driver script is submitted exactly as with burst_driver null', () => {
    expect(submitCommands({ ...SETTINGS, burstDriver: BURST_V0191 }, CAND)).toEqual(submitCommands(SETTINGS, CAND))
  })

  test("a context whose burst-driver pattern is not the kit's is refused", () => {
    const other: BurstDriver = { cpus: 4, pattern: '-fmk-thread-burst\\.sh$' }

    expect(() => submitCommands({ ...SETTINGS, burstDriver: other }, BURST_PLAN)).toThrow(
      `the tag classifies burst-driver scripts by /${other.pattern}/, not the kit's /${BURST_DRIVER_SCRIPTS.source}/`,
    )
  })
})

const REPO_ROOT = join(import.meta.dir, '..')

const FIXTURE_ADAPTATIONS = ['patch-gate-fixtures.py', 'cscb-tests-by9b.diff', 'cscb-tests-bqzj.diff'] as const
// Every kit file that adapts the copied tests: the fixture adaptations and the check_ad_runtime version adaptation.
const TEST_ADAPTATIONS = [...FIXTURE_ADAPTATIONS, 'patch-runtime-check.py'] as const
const GATE_TEMPLATE = join(REPO_ROOT, 'scripts/ad-gate/template')

test('the AD gate template installs the tested Bun pin and asserts the installed version', () => {
  const recipe = readFileSync(join(GATE_TEMPLATE, 'Dockerfile'), 'utf8').replace(/^\s*#.*$/gm, '').replace(/\\\n/g, ' ')
  expect(recipe.match(/^ARG BUN_VERSION=.*$/gm)).toEqual(['ARG BUN_VERSION=1.4.4'])
  const install = recipe.split('\n').filter(line => /^RUN /.test(line) && line.includes('https://bun.sh/install'))
  expect(install).toHaveLength(1)
  expect(install[0]).toContain('bash -s "bun-v${BUN_VERSION}"')
  expect(install[0]).toMatch(/(?:test|\[)\s+"\$\(bun --version\)"\s+=\s+"\$\{BUN_VERSION\}"/)
})

const HISTORICAL_FIXTURES = join(import.meta.dir, 'fixtures/ad-gate/cscb-0.19.5')
const HISTORICAL_PATHS = [
  'tests/integration/fixtures/stub-claude.sh',
  'tests/integration/fixtures/displayed-states.ts',
  'tests/integration/test-14-fmk-kill-fails.sh',
] as const
// Independent oracle from the reviewed defect-3 design, not the patcher's output.
const PATCHED_FIXTURE_HASHES = [
  'f71981f7805751368944bc9b32f2fb0f8d7b9d123a7f6d086342edbe2b1bcfe3',
  '32930312478cad2f71f47440add115bae35d9eede7e5c2f3a121716284bc81e2',
  '40a6eea15bfc8912a0b7bf3452bac4985556511e549f0030f5e3caf4e62a013b',
]

function requireFixtureAdaptations(): void {
  for (const asset of FIXTURE_ADAPTATIONS) {
    expect(existsSync(join(GATE_TEMPLATE, asset)), `b.sms missing fixture adaptation: ${asset}`).toBe(true)
  }
}

describe('b.sms defect 3 archived gate fixtures', () => {
  function withArchive(run: (dir: string, copied: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), 'ad-gate-fixtures-'))
    try {
      mkdirSync(join(dir, 'home'))
      cpSync(HISTORICAL_FIXTURES, join(dir, 'archive'), { recursive: true })
      cpSync(join(dir, 'archive'), join(dir, 'copied'), { recursive: true })
      writeFileSync(join(dir, 'copied/tests/unrelated.txt'), 'leave this alone\n')
      run(dir, join(dir, 'copied'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  function snapshot(base: string): (string | null)[] {
    return [...HISTORICAL_PATHS, 'tests/unrelated.txt'].map(path =>
      existsSync(join(base, path)) ? readFileSync(join(base, path), 'utf8') : null)
  }

  function patch(dir: string, copied: string, version = '0.19.5', diffs = FIXTURE_ADAPTATIONS.slice(1).map(name => join(GATE_TEMPLATE, name))) {
    // Explicit absence failure: refusal cases must not pass on Python's ENOENT.
    requireFixtureAdaptations()
    const result = Bun.spawnSync([join(resolveToolDir('python3')!, 'python3'), '-I', join(GATE_TEMPLATE, FIXTURE_ADAPTATIONS[0]), join(copied, 'tests'), version, ...diffs], {
      cwd: copied,
      env: hostSafeChildEnv(join(dir, 'home'), { tools: ['git', 'python3'], extras: { GIT_CONFIG_NOSYSTEM: '1' } }),
      stdout: 'pipe', stderr: 'pipe', timeout: 2_000,
    })
    expect(result.signalCode ?? null).toBeNull()
    return { code: result.exitCode, log: result.stdout.toString() + result.stderr.toString() }
  }

  function gitApply(dir: string, copied: string, diff: string, check?: 'forward' | 'reverse'): void {
    const result = Bun.spawnSync([join(resolveToolDir('git')!, 'git'), 'apply', '-p1', ...(check ? ['--check'] : []), ...(check === 'reverse' ? ['--reverse'] : []), diff], {
      cwd: copied,
      env: hostSafeChildEnv(join(dir, 'home'), { tools: ['git'], extras: { GIT_CONFIG_NOSYSTEM: '1' } }),
      stdout: 'pipe', stderr: 'pipe', timeout: 2_000,
    })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
  }

  function reviewedBytes(copied: string): void {
    expect(HISTORICAL_PATHS.map(path => createHash('sha256').update(readFileSync(join(copied, path))).digest('hex'))).toEqual(PATCHED_FIXTURE_HASHES)
  }

  function prepareFixed(dir: string, copied: string): void {
    requireFixtureAdaptations()
    for (const asset of FIXTURE_ADAPTATIONS.slice(1)) gitApply(dir, copied, join(GATE_TEMPLATE, asset))
    reviewedBytes(copied)
  }

  test('historical fixtures retain their recorded source identity and bytes', () => {
    const manifest = JSON.parse(readFileSync(join(HISTORICAL_FIXTURES, 'manifest.json'), 'utf8'))
    expect(manifest.map((file: { path: string }) => file.path)).toEqual([...HISTORICAL_PATHS])
    for (const file of manifest) {
      expect(file.sourceCommit).toBe('dd0db0001d3d5f242af086d054ce10b5371621d0')
      expect(createHash('sha256').update(readFileSync(join(HISTORICAL_FIXTURES, file.path))).digest('hex')).toBe(file.sha256)
    }
    expect(manifest.map((file: { patchedSha256: string }) => file.patchedSha256)).toEqual(PATCHED_FIXTURE_HASHES)
  })

  test('patches v0.19.5 gate fixtures to the reviewed fixes', () => withArchive((dir, copied) => {
    const original = snapshot(join(dir, 'archive'))
    const result = patch(dir, copied)
    expect(result.code, result.log).toBe(0)
    expect(result.log).toMatch(/applied/i)
    expect(result.log).toMatch(/pause/i)
    reviewedBytes(copied)
    expect(snapshot(join(dir, 'archive'))).toEqual(original)
    expect(readFileSync(join(copied, 'tests/unrelated.txt'), 'utf8')).toBe('leave this alone\n')
  }))

  test.each(['different-version', 'already-fixed', 'mixed'] as const)('selects fixture patches by content and is idempotent: %s', form => withArchive((dir, copied) => {
    requireFixtureAdaptations()
    if (form === 'already-fixed') prepareFixed(dir, copied)
    if (form === 'mixed') gitApply(dir, copied, join(GATE_TEMPLATE, 'cscb-tests-bqzj.diff'))
    const before = snapshot(copied)
    const version = form === 'different-version' ? '9.8.7' : '0.19.5'
    const first = patch(dir, copied, version)
    expect(first.code, first.log).toBe(0)
    reviewedBytes(copied)
    if (form === 'already-fixed') expect(snapshot(copied)).toEqual(before)
    if (form !== 'different-version') expect(first.log).toMatch(/already present/i)
    if (form === 'mixed') expect(first.log).toMatch(/applied/i)
    const fixed = snapshot(copied)
    const second = patch(dir, copied, version)
    expect(second.code, second.log).toBe(0)
    expect(second.log).toMatch(/already present/i)
    expect(snapshot(copied)).toEqual(fixed)
  }))

  test.each(['damaged-bqzj', 'missing-stub', 'missing-details', 'missing-diff', 'partial-bqzj'] as const)(
    'refuses unknown or partially patched fixtures before writing: %s', form => withArchive((dir, copied) => {
      requireFixtureAdaptations()
      const diffs = FIXTURE_ADAPTATIONS.slice(1).map(name => join(GATE_TEMPLATE, name))
      if (form === 'partial-bqzj') {
        gitApply(dir, copied, diffs[1])
        cpSync(join(dir, 'archive', HISTORICAL_PATHS[2]), join(copied, HISTORICAL_PATHS[2]))
      }
      if (form === 'damaged-bqzj') writeFileSync(join(copied, HISTORICAL_PATHS[1]), '// unsupported fixture\n')
      if (form === 'missing-stub') rmSync(join(copied, HISTORICAL_PATHS[0]))
      if (form === 'missing-details') rmSync(join(copied, HISTORICAL_PATHS[1]))
      if (form === 'missing-diff') diffs[1] = join(dir, 'missing-bqzj.diff')
      const before = snapshot(copied)
      const result = patch(dir, copied, '0.19.5', diffs)
      expect(result.code, result.log).not.toBe(0)
      expect(result.log).toContain('0.19.5')
      expect(result.log).toMatch(form === 'missing-stub' ? /(?:b\.y9b|by9b|stub)/i : /(?:b\.qzj|bqzj|displayed-states)/i)
      expect(snapshot(copied)).toEqual(before)
    }),
  )

  test('refuses ambiguous patch applicability before writing either patch', () => withArchive((dir, copied) => {
    requireFixtureAdaptations()
    const path = HISTORICAL_PATHS[1]
    const context = ['// ambiguity context 1', '// ambiguity context 2', '// ambiguity context 3']
    const block = (marker: string) => [...context, `// ${marker}`, ...context].join('\n') + '\n'
    const start = readFileSync(join(copied, path), 'utf8').split('\n').length + 1
    // Both sides occur in the file, so either direction can independently
    // replace its own block. The real stub patch still needs applying.
    appendFileSync(join(copied, path), '\n' + block('before') + '\n' + block('after'))
    const ambiguous = join(dir, 'ambiguous-bqzj.diff')
    const contextDiff = context.map(line => ' ' + line).join('\n')
    writeFileSync(ambiguous, `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${start},7 +${start},7 @@\n${contextDiff}\n-// before\n+// after\n${contextDiff}\n`)
    const by9b = join(GATE_TEMPLATE, 'cscb-tests-by9b.diff')
    const before = snapshot(copied)
    gitApply(dir, copied, ambiguous, 'forward')
    gitApply(dir, copied, ambiguous, 'reverse')
    gitApply(dir, copied, by9b, 'forward')
    const result = patch(dir, copied, '0.19.5', [by9b, ambiguous])
    expect(result.code, result.log).not.toBe(0)
    expect(result.log).toContain('0.19.5')
    expect(result.log).toMatch(/b\.qzj.*preflight.*ambiguous/i)
    expect(snapshot(copied)).toEqual(before)
  }))

  // These independent diffs only add a first-line comment. Their reverse
  // checks remain valid after breaking a pause handler: a preflight refusal
  // cannot substitute for the mandatory postcheck.
  function postcheckDiff(copied: string, paths: readonly string[], destination: string): void {
    let diff = ''
    for (const path of paths) {
      const text = readFileSync(join(copied, path), 'utf8')
      const lines = text.split('\n')
      const first = lines[0]
      const context = lines.slice(1, 4).map(line => ' ' + line).join('\n')
      const marker = '# fixture postcheck marker'
      diff += `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,4 +1,5 @@\n ${first}\n+${marker}\n${context}\n`
      writeFileSync(join(copied, path), text.replace(first + '\n', first + '\n' + marker + '\n'))
    }
    writeFileSync(destination, diff)
  }

  test.each([
    ['ISIG', 'stty -icanon -echo -isig ', 'stty -icanon -echo '],
    ['shared clear', "$'\\025'|$'\\003')", "$'\\025')"],
    ['shared composer clear', "$'\\025'|$'\\003')\n            composer=\"\"", "$'\\025'|$'\\003')\n            :"],
    ['CSI-u recognition', '*$\'\\e[13u\'', '*$\'\\e[14u\''],
    ['CSI-u composer clear', '                composer=""\n                handle_line', '                :\n                handle_line'],
    ['CSI-u submission', '                handle_line "${submitted}"', '                : "${submitted}"'],
  ])('checks pause handling even when no patch is needed: %s', (_name, from, to) => withArchive((dir, copied) => {
    prepareFixed(dir, copied)
    const diffs = [join(dir, 'by9b.diff'), join(dir, 'bqzj.diff')]
    postcheckDiff(copied, HISTORICAL_PATHS.slice(0, 1), diffs[0])
    postcheckDiff(copied, HISTORICAL_PATHS.slice(1), diffs[1])
    const good = patch(dir, copied, '0.19.5', diffs)
    expect(good.code, good.log).toBe(0)
    expect(good.log).toMatch(/already present/i)
    const stub = join(copied, HISTORICAL_PATHS[0])
    const text = readFileSync(stub, 'utf8')
    expect(text.split(from)).toHaveLength(2)
    // The old spelling remains in comments: source checks must establish
    // active handlers, not match inert text somewhere else in the fixture.
    writeFileSync(stub, text.replace(from, to) + '\n' + from.split('\n').map(line => '# ' + line).join('\n') + '\n')
    for (const diff of diffs) gitApply(dir, copied, diff, 'reverse')
    const before = snapshot(copied)
    const result = patch(dir, copied, '0.19.5', diffs)
    expect(result.code, result.log).not.toBe(0)
    expect(result.log).toContain('0.19.5')
    expect(result.log).toMatch(/pause|postcheck/i)
    expect(snapshot(copied)).toEqual(before)
  }))

  function probePause(dir: string, copied: string, sequence: string) {
    const probeRoot = join(dir, 'pty')
    mkdirSync(join(probeRoot, 'home'), { recursive: true })
    const probeTmp = join(probeRoot, 'tmp')
    mkdirSync(probeTmp)
    // The Python fixture owns its process group and bounded cleanup. An outer
    // kill timeout would strand the real bash reader and its cat child.
    const result = Bun.spawnSync([join(resolveToolDir('python3')!, 'python3'), '-I', join(import.meta.dir, 'fixtures/ad-gate/stub-pause.py'), probeRoot, join(copied, HISTORICAL_PATHS[0]), sequence], {
      env: hostSafeChildEnv(join(probeRoot, 'home'), { tools: ['bash', 'jq', 'cat', 'rm', 'mkdir', 'sed', 'sha256sum', 'date', 'stat', 'mv', 'stty'], extras: { TMPDIR: probeTmp } }),
      stdout: 'pipe', stderr: 'pipe',
    })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    return JSON.parse(result.stdout.toString())
  }

  // Measured at 50–65 ms locally; backstop exceeds patcher's 2 s limit,
  // Python's 3 s observation deadline and two 1 s cleanup bounds.
  const PAUSE_PROBE_CASE_MS = 8_000
  for (const sequence of ['cc-csi', 'cu-cr'] as const) {
    test(`staged gate stub survives clear and exits on Enter: ${sequence}`, () => withArchive((dir, copied) => {
      const result = patch(dir, copied)
      expect(result.code, result.log).toBe(0)
      reviewedBytes(copied)
      const observed = probePause(dir, copied, sequence)
      expect(observed).toMatchObject({ sequence, draftConsumed: true, clearConsumed: true, aliveAfterClear: true, exitCode: 0, sessionEnds: 1 })
      expect(observed.sessionEndParents).toEqual([observed.pid])
    }), PAUSE_PROBE_CASE_MS)
  }

  test('unpatched historical negative control dies on C-c before SessionEnd', () => withArchive((dir, copied) => {
    const observed = probePause(dir, copied, 'historical-cc')
    expect(observed).toMatchObject({ sequence: 'historical-cc', draftConsumed: true, exitCode: -2, sessionEnds: 0 })
    expect(observed.sessionEndParents).toEqual([])
  }), PAUSE_PROBE_CASE_MS)

  test('unpatched historical control still exits using C-u and CR', () => withArchive((dir, copied) => {
    const observed = probePause(dir, copied, 'cu-cr')
    expect(observed).toMatchObject({ clearConsumed: true, aliveAfterClear: true, exitCode: 0, sessionEnds: 1 })
    expect(observed.sessionEndParents).toEqual([observed.pid])
  }), PAUSE_PROBE_CASE_MS)
})

// --- patch-client-check.py's supported release forms ---

describe('patch-client-check.py', () => {
  const current = readFileSync(join(REPO_ROOT, 'docker', 'ad-client-check.sh'), 'utf8')
  // Byte-for-byte copies of docker/ad-client-check.sh from these CSCB tags.
  const legacy = readFileSync(join(import.meta.dir, 'fixtures', 'ad-gate', 'ad-client-check-v0.18.1.sh'), 'utf8')
  const native = readFileSync(join(import.meta.dir, 'fixtures', 'ad-gate', 'ad-client-check-v0.18.7.sh'), 'utf8')
  // The current check's overlay read takes only boolean true; v0.19.x's took any value printing `true`.
  const overlayLine = "CANDIDATE=$(jq '.candidate_overlay == true' \"${RELEASE_RECORD}\")\n"
  const previousOverlayLine = "CANDIDATE=$(jq -r '.candidate_overlay // false' \"${RELEASE_RECORD}\")\n"
  // CSCB v0.19.0–v0.19.5's form: the current check with the plain-only VERSION_RE and the older overlay read.
  const previous = current.replace(/^VERSION_RE=.*$/m, 'VERSION_RE="${PLAIN_RELEASE_RE}"').replace(overlayLine, () => previousOverlayLine)
  const PLAIN_DEFINITION = "PLAIN_RELEASE_RE='^[0-9]+\\.[0-9]+\\.[0-9]+$'\n"
  const PUBLISHED_DEFINITION = `PUBLISHED_RELEASE_RE='${AD_RELEASE_VERSION_SOURCE}'\n`

  test('the preceding overlay form differs from the current check in VERSION_RE and the overlay read', () => {
    expect(current.split(overlayLine)).toHaveLength(2)
    expect(previous.split(previousOverlayLine)).toHaveLength(2)
    expect(previous.split(overlayLine)).toHaveLength(1)
    expect(previous).not.toMatch(/^VERSION_RE='/m)
    expect(current.split(PLAIN_DEFINITION)).toHaveLength(2)
  })

  function patch(original: string): { code: number; stderr: string; text: string } {
    const dir = mkdtempSync(join(tmpdir(), 'ad-gate-patch-'))
    const path = join(dir, 'ad-client-check.sh')
    try {
      writeFileSync(path, original)
      const result = Bun.spawnSync([join(resolveToolDir('python3') ?? '', 'python3'), '-I', join(REPO_ROOT, 'scripts', 'ad-gate', 'template', 'patch-client-check.py'), path], {
        env: hostSafeChildEnv(dir, { tools: ['python3'] }),
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 2_000,
      })
      return { code: result.exitCode, stderr: result.stderr.toString(), text: readFileSync(path, 'utf8') }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  test('the working tree check changes only the candidate overlay assignment', () => {
    expect(current.split(overlayLine)).toHaveLength(2)
    const result = patch(current)
    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.text).toBe(current.replace(overlayLine, 'CANDIDATE=false\n'))
    // Nonempty current-floor controls keep this byte comparison meaningful if
    // the source loses a floor before the patcher ever sees it.
    for (const name of ['PHASE1_FLOOR_VERSION', 'AGENT_DELIVERY_FLOOR_VERSION', 'CODEX_BOTS_FLOOR_VERSION']) {
      expect(result.text).toContain(`"${name}"`)
    }
    const floors = current.slice(current.indexOf('# --- 6 floor'), current.indexOf('# --- 7 client-create'))
    expect(floors).toContain('min_binary_version')
    expect(floors).toContain('CSCB_FLOORS')
    expect(result.text).toContain(floors)
  })

  test('the preceding overlay form (v0.19.x) gets the published version pattern and the overlay off', () => {
    const result = patch(previous)
    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.text).toBe(current.replace(overlayLine, () => 'CANDIDATE=false\n'))
  })

  test('the v0.18.1 check reads client_version and tests both versions on the published pattern', () => {
    const runtimeFail = ` \\\n    || fail '2 (version)' "the release record's version \${AD_VERSION} is not a plain major.minor.patch release"\n`
    const clientCheck = `[[ "\${AD_CLIENT_VERSION}" =~ \${PUBLISHED_RELEASE_RE} ]] \\\n    || fail '2 (version)' "the release record's client_version \${AD_CLIENT_VERSION} is not an exact major.minor.patch or major.minor.patch-rc.N release"\n`
    const edits = [
      ['AD_TGZ_SHA256=$(record_field client_tarball_sha256)\n', 'AD_TGZ_SHA256=$(record_field client_tarball_sha256)\nAD_CLIENT_VERSION=$(record_field client_version)\n'],
      [`[[ "\${AD_VERSION}" =~ \${PLAIN_RELEASE_RE} ]]${runtimeFail}`, `[[ "\${AD_VERSION}" =~ \${PUBLISHED_RELEASE_RE} ]]${runtimeFail}${clientCheck}`],
      ['[ "${CLIENT_VERSION}" = "${AD_VERSION}" ]', '[ "${CLIENT_VERSION}" = "${AD_CLIENT_VERSION}" ]'],
      [PLAIN_DEFINITION, `${PLAIN_DEFINITION}${PUBLISHED_DEFINITION}`],
    ] as const
    let expected = legacy
    for (const [old, replacement] of edits) {
      expect(expected.split(old)).toHaveLength(2)
      // A function replacement: the published pattern holds `$'`, a String.replace pattern.
      expected = expected.replace(old, () => replacement)
    }
    expect(patch(legacy)).toEqual({ code: 0, stderr: '', text: expected })
  })

  test('the v0.18.7 check moves only its two version tests to the published pattern', () => {
    const edits = [
      ['[[ "${AD_VERSION}" =~ ${PLAIN_RELEASE_RE} ]]', '[[ "${AD_VERSION}" =~ ${PUBLISHED_RELEASE_RE} ]]'],
      ['[[ "${AD_CLIENT_VERSION}" =~ ${PLAIN_RELEASE_RE} ]]', '[[ "${AD_CLIENT_VERSION}" =~ ${PUBLISHED_RELEASE_RE} ]]'],
      [PLAIN_DEFINITION, `${PLAIN_DEFINITION}${PUBLISHED_DEFINITION}`],
    ] as const
    let expected = native
    for (const [old, replacement] of edits) {
      expect(expected.split(old)).toHaveLength(2)
      // A function replacement: the published pattern holds `$'`, a String.replace pattern.
      expected = expected.replace(old, () => replacement)
    }
    expect(patch(native)).toEqual({ code: 0, stderr: '', text: expected })
  })

  test('every other PLAIN_RELEASE_RE use stays plain', () => {
    // The three package floors use CORE_RE. The older single-floor check
    // must still reject prereleases after the patch updates the two pins.
    for (const original of [current, previous]) {
      const checked = patch(original)
      expect(checked.code).toBe(0)
      expect(checked.text).toContain('[[ "${CSCB_FLOOR}" =~ ${CORE_RE} ]]')
    }
    const phase1 = '[[ "${P1}" =~ ${PLAIN_RELEASE_RE} ]]'
    const singleFloor = patch(previous + '\n' + phase1 + '\n')
    expect(singleFloor.code).toBe(0)
    expect(singleFloor.text.match(/=~ \$\{PLAIN_RELEASE_RE\}/g)).toEqual(['=~ ${PLAIN_RELEASE_RE}'])
    for (const original of [legacy, native]) expect(patch(original).text).not.toContain('=~ ${PLAIN_RELEASE_RE}')
  })

  test.each([
    ['changed overlay assignment', current.replace(overlayLine, () => overlayLine.replace('== true', '!= false'))],
    ['changed v0.19.x overlay assignment', previous.replace(previousOverlayLine, () => previousOverlayLine.replace('// false', '// true'))],
    ['both overlay reads', current.replace(overlayLine, () => overlayLine + previousOverlayLine)],
    ['unrecognized published version pattern', current.replace(/^VERSION_RE=.*$/m, "VERSION_RE='^.*$'")],
    ['duplicate overlay assignment', current.replace(overlayLine, overlayLine + overlayLine)],
    ['duplicate overlay mention', `${current}\n# candidate_overlay\n`],
    ['native check with an overlay mention', `${native}\n# candidate_overlay\n`],
    ['legacy runtime comparison reintroduced', current + '\n[ "${CLIENT_VERSION}" = "${AD_VERSION}" ]\n'],
    ['extra version-pattern assignment', `${current}\nVERSION_RE=unexpected\n`],
  ])('refuses an unknown candidate_overlay form: %s', (_name, original) => {
    const result = patch(original)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('ERROR: patch-client-check:')
    expect(result.stderr).toContain('candidate_overlay')
    expect(result.text).toBe(original)
  })

  test.each([
    'AD_CLIENT_VERSION=$(record_field client_version)\n',
    current.match(/^VERSION_RE=.*\n/m)![0],
    '[[ "${AD_VERSION}" =~ ${VERSION_RE} ]]',
    '[[ "${AD_CLIENT_VERSION}" =~ ${VERSION_RE} ]]',
    '[ "${CLIENT_VERSION}" = "${AD_CLIENT_VERSION}" ]',
  ].flatMap(token => ['missing', 'duplicate'].map(form => ({ token, form }))))(
    'refuses $form native overlay token $token without writing', ({ token, form }) => {
      expect(current.split(token)).toHaveLength(2)
      const original = current.replace(token, () => form === 'missing' ? '' : token + token)
      expect(patch(original)).toEqual({
        code: 1,
        stderr: "ERROR: patch-client-check: ad-client-check.sh reads candidate_overlay, but not in v0.19.0's form\n",
        text: original,
      })
    },
  )

  // --- The patched checks, run ---
  //
  // Each form's own release-record, step 2 (version) and step 5 (binary)
  // text, cut from the patched check and run by bash over a scratch release
  // record, client package.json and an inert binary stub that prints one
  // version JSON line. `MODE=--dir`, so step 2's package pin block
  // is skipped; steps 1, 3, 4, 6 and 7 are not run.

  interface CheckRun { version: string; commit?: string; clientVersion?: string; overlay?: unknown; reports?: { version: string; commit: string }; packageVersion?: string; binarySha256?: string }

  function slice(text: string, from: string, to: string): string {
    const start = text.indexOf(from)
    const end = text.indexOf(to, start)
    if (start < 0 || end < 0) throw new Error(`the check has no ${from} … ${to} section`)
    return text.slice(start, end)
  }

  /** Step 5 with its one PATH lookup replaced by the harness's third argument. */
  function binaryStep(step: string): string {
    const lookup = /^BIN=\$\(command -v agent-director\) \|\| fail .*$/m
    if (!lookup.test(step)) throw new Error('step 5 has no agent-director PATH lookup')
    return step.replace(lookup, () => 'BIN="$3"')
  }

  function runChecks(checkText: string, run: CheckRun): { code: number; stdout: string; stderr: string } {
    const dir = mkdtempSync(join(tmpdir(), 'ad-gate-check-'))
    try {
      const commit = run.commit ?? CI_AD_RUNTIME_COMMIT
      const reports = run.reports ?? { version: run.version, commit }
      // The host-safety guard refuses a PATH holding any `agent-director`,
      // so step 5's PATH lookup is replaced by this stub's path.
      const binary = join(dir, 'inert-binary')
      const clientDir = join(dir, 'client')
      mkdirSync(clientDir)
      const stub = `#!/bin/bash\nprintf '%s\\n' '${JSON.stringify(reports)}'\n`
      writeFileSync(binary, stub)
      chmodSync(binary, 0o755)
      const clientVersion = run.clientVersion ?? CI_AD_CLIENT_VERSION
      writeFileSync(join(clientDir, 'package.json'), JSON.stringify({ name: 'agent-director', version: run.packageVersion ?? clientVersion }))
      const record: Record<string, unknown> = {
        version: run.version, commit, binary_sha256: run.binarySha256 ?? createHash('sha256').update(stub).digest('hex'),
        client_version: clientVersion, client_tarball: join(dir, 'client.tgz'), client_tarball_sha256: '0'.repeat(64),
      }
      if (run.overlay !== undefined) record.candidate_overlay = run.overlay
      writeFileSync(join(dir, 'release.json'), JSON.stringify(record))
      const head = checkText.slice(0, checkText.indexOf('# --- The release record'))
      const script = [
        'set -euo pipefail',
        'RELEASE_RECORD="$1"', 'CLIENT_DIR="$2"', 'MODE=--dir',
        ...(head.match(/^(PLAIN_RELEASE_RE|PUBLISHED_RELEASE_RE)=.*$/gm) ?? []),
        'fail() { echo "ERROR: ad-client check $1: $2" >&2; exit 1; }',
        'SCRATCH=$(mktemp -d)', `trap 'rm -rf "\${SCRATCH}"' EXIT`,
        'first_line() { local line=; read -r line < "$1" || true; printf "%s" "${line:-(no output)}"; }',
        slice(checkText, '# --- The release record', '# --- Which client'),
        slice(checkText, '# --- 2 version', '# --- 3 content'),
        binaryStep(slice(checkText, '# --- 5 binary', '# --- 6 floor')),
        'echo "checked ${AD_VERSION} ${BIN_VERSION}"',
      ].join('\n')
      writeFileSync(join(dir, 'checks.sh'), script)
      const result = Bun.spawnSync([join(resolveToolDir('bash') ?? '', 'bash'), join(dir, 'checks.sh'), join(dir, 'release.json'), clientDir, binary], {
        env: hostSafeChildEnv(dir, { tools: ['jq', 'mktemp', 'rm', 'sha256sum', 'cut'] }),
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 5_000,
      })
      return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const PLAIN_CORE = CI_AD_RUNTIME_VERSION.replace(/-.*$/, '')
  const UNAPPROVED = [
    ['an unapproved prerelease', `${PLAIN_CORE}-beta.1`],
    ['a branch candidate', BUSY_SEND_AD_CANDIDATE_VERSION],
    ['a build suffix', `${PLAIN_CORE}+build.5`],
    ['an rc with a build suffix', `${AD_LATEST_RC6_RELEASE.version}+build.5`],
    ['a leading zero', `0${PLAIN_CORE}`],
  ] as const
  const FORMS = [['the current', () => current], ['the v0.19.x', () => previous], ['the v0.18.7', () => native], ['the v0.18.1', () => legacy]] as const
  const patchedForm = (original: () => string): string => {
    const result = patch(original())
    if (result.code !== 0) throw new Error(result.stderr)
    return result.text
  }

  describe.each(FORMS)('%s check, patched', (_form, original) => {
    test('accepts the pinned stable runtime and client', () => {
      const result = runChecks(patchedForm(original), { version: CI_AD_RUNTIME_VERSION })
      expect(result.stderr).toBe('')
      expect(result.code).toBe(0)
      expect(result.stdout).toBe(`checked ${CI_AD_RUNTIME_VERSION} ${CI_AD_RUNTIME_VERSION}\n`)
    })

    test('accepts the historical published rc runtime and client', () => {
      const result = runChecks(patchedForm(original), { version: AD_LATEST_RC6_RELEASE.version, clientVersion: AD_LATEST_RC6_RELEASE.clientVersion })
      expect(result.stderr).toBe('')
      expect(result.code).toBe(0)
    })

    test.each(UNAPPROVED.flatMap(([name, version]) => [undefined, true, 'true'].map((overlay) => [name, version, overlay] as const)))(
      'refuses %s runtime version (%s), candidate_overlay %p', (_name, version, overlay) => {
        const result = runChecks(patchedForm(original), { version, overlay })
        expect(result.code).toBe(1)
        expect(result.stderr).toContain(`ERROR: ad-client check 2 (version): the release record's version ${version} is not`)
      },
    )

    test.each(UNAPPROVED)('refuses %s client_version (%s)', (_name, version) => {
      const result = runChecks(patchedForm(original), { version: CI_AD_RUNTIME_VERSION, clientVersion: version, overlay: 'true' })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain(`ERROR: ad-client check 2 (version): the release record's client_version ${version} is not`)
    })

    test('refuses a client whose package version is not the record client_version', () => {
      const result = runChecks(patchedForm(original), { version: CI_AD_RUNTIME_VERSION, packageVersion: AD_FIXTURE_NEWER_VERSION })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('ERROR: ad-client check 2 (version): the client at')
    })

    test('refuses a binary reporting another version', () => {
      const result = runChecks(patchedForm(original), { version: CI_AD_RUNTIME_VERSION, reports: { version: AD_FIXTURE_NEWER_VERSION, commit: CI_AD_RUNTIME_COMMIT } })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain(`ERROR: ad-client check 5 (binary): the first agent-director binary on PATH`)
    })

    test('refuses a binary reporting another commit', () => {
      const result = runChecks(patchedForm(original), { version: CI_AD_RUNTIME_VERSION, reports: { version: CI_AD_RUNTIME_VERSION, commit: '0'.repeat(40) } })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain(`ERROR: ad-client check 5 (binary): the first agent-director binary on PATH`)
    })
  })

  // v0.18.1's check has no binary digest test; the gate image's build checks
  // the candidate binary against the manifest's digest before it runs
  // (template/Dockerfile's `sha256sum --check`).
  test.each(FORMS.slice(0, 3))('%s check, patched, refuses a binary with another digest', (_form, original) => {
    const result = runChecks(patchedForm(original), { version: CI_AD_RUNTIME_VERSION, binarySha256: '0'.repeat(64) })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('ERROR: ad-client check 5 (binary): the agent-director binary')
    expect(result.stderr).toContain(`not the pinned ${'0'.repeat(64)}`)
  })

  test("the gate image checks the candidate binary's digest before it patches the check", () => {
    const recipe = readFileSync(join(GATE_TEMPLATE, 'Dockerfile'), 'utf8')
    const digest = recipe.indexOf('| sha256sum --check --status')
    expect(digest).toBeGreaterThan(0)
    expect(recipe.indexOf('python3 /opt/ad-gate/patch-client-check.py')).toBeGreaterThan(digest)
  })

  // Controls: the same runs over the unpatched checks.
  test.each([['the v0.19.x', () => previous], ['the v0.18.7', () => native]] as const)('%s check, unpatched, refuses the historical rc runtime', (_form, original) => {
    const result = runChecks(original(), { version: AD_LATEST_RC6_RELEASE.version })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`ERROR: ad-client check 2 (version): the release record's version ${AD_LATEST_RC6_RELEASE.version} is not`)
  })

  test('the current check, unpatched, widens to any prerelease under candidate_overlay true', () => {
    const version = UNAPPROVED[0][1]
    expect(runChecks(current, { version, overlay: true }).code).toBe(0)
    expect(runChecks(current, { version }).code).toBe(1)
  })

  test.each(['true', 1, 'yes'])('the current check, unpatched, does not widen under candidate_overlay %p', (overlay) => {
    const version = UNAPPROVED[0][1]
    const result = runChecks(current, { version, overlay })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`ERROR: ad-client check 2 (version): the release record's version ${version} is not an exact major.minor.patch or major.minor.patch-rc.N release`)
  })

  test('the v0.19.x overlay read, unpatched, widened under a string "true" (the patch turns it off)', () => {
    const version = UNAPPROVED[0][1]
    expect(runChecks(previous, { version, overlay: 'true' }).code).toBe(0)
    expect(runChecks(patchedForm(() => previous), { version, overlay: 'true' }).code).toBe(1)
  })
})

// --- The AD gate's version policy: X.Y.Z or a published X.Y.Z-rc.N ---

describe("the AD gate's version policy", () => {
  const CHECK = readFileSync(join(REPO_ROOT, 'docker', 'ad-client-check.sh'), 'utf8')
  const PLAIN_CORE = CI_AD_RUNTIME_VERSION.replace(/-.*$/, '')
  const UNAPPROVED = [
    ['an unapproved prerelease', `${PLAIN_CORE}-beta.1`],
    ['a branch candidate', BUSY_SEND_AD_CANDIDATE_VERSION],
    ['a dotted rc', `${AD_LATEST_RC6_RELEASE.version}.1`],
    ['a bare rc', `${PLAIN_CORE}-rc`],
    ['an upper-case rc', `${PLAIN_CORE}-RC.1`],
    ['an rc leading zero', `${PLAIN_CORE}-rc.01`],
    ['a build suffix', `${PLAIN_CORE}+build.5`],
    ['an rc with a build suffix', `${AD_LATEST_RC6_RELEASE.version}+build.5`],
    ['a leading zero', `0${PLAIN_CORE}`],
    ['two parts', PLAIN_CORE.split('.').slice(0, 2).join('.')],
    ['a v prefix', `v${PLAIN_CORE}`],
    ['empty', ''],
  ] as const
  const ACCEPTED: string[] = [CI_AD_RUNTIME_VERSION, CI_AD_CLIENT_VERSION, PLAIN_CORE, AD_FIXTURE_NEWER_VERSION, `${PLAIN_CORE}-rc.0`, SYNTHETIC_AD_RC_VERSION]
  const argv = (version: string, ...extra: string[]): string[] =>
    ['--candidate-dist', '/nonexistent/dist', '--candidate-version', version, '--channel', 'C0TEST', '--out', '/nonexistent/out', ...extra]

  test("one pattern: filter-setup.ts's source is ad-client-check.sh's VERSION_RE and the copies in patch-client-check.py and patch-runtime-check.py", () => {
    expect(/^VERSION_RE='([^']+)'$/m.exec(CHECK)?.[1]).toBe(AD_RELEASE_VERSION_SOURCE)
    for (const name of ['patch-client-check.py', 'patch-runtime-check.py']) {
      const patcher = readFileSync(join(GATE_TEMPLATE, name), 'utf8')
      expect(/^PUBLISHED_RELEASE_RE = r'([^']+)'$/m.exec(patcher)?.[1], name).toBe(AD_RELEASE_VERSION_SOURCE)
    }
    expect(AD_RELEASE_VERSION_PATTERN.source).toBe(new RegExp(AD_RELEASE_VERSION_SOURCE).source)
  })

  test('no gate check names the moving pin itself', () => {
    for (const file of ['ad-gate.ts', 'prepare.sh', 'template/filter-setup.ts', 'template/patch-client-check.py', 'template/patch-runtime-check.py']) {
      expect(readFileSync(join(REPO_ROOT, 'scripts', 'ad-gate', file), 'utf8')).not.toContain(CI_AD_RUNTIME_VERSION)
    }
  })

  test.each(ACCEPTED)('the pattern accepts %s', (version) => {
    expect(AD_RELEASE_VERSION_PATTERN.test(version)).toBe(true)
  })

  test.each(UNAPPROVED)('the pattern refuses %s (%p)', (_name, version) => {
    expect(AD_RELEASE_VERSION_PATTERN.test(version)).toBe(false)
  })

  test.each(ACCEPTED)('--candidate-version and --reference-tag accept %s', (version) => {
    expect(gateArgumentProblem(argv(version))).toBeNull()
    expect(gateArgumentProblem(argv(PLAIN_CORE, '--reference-tag', `v${version}`))).toBeNull()
  })

  test.each(UNAPPROVED)('--candidate-version refuses %s (%p)', (_name, version) => {
    expect(gateArgumentProblem(argv(version))).toBe('--candidate-version must be X.Y.Z or X.Y.Z-rc.N')
  })

  test.each(UNAPPROVED.filter(([name]) => name !== 'a v prefix'))('--reference-tag refuses %s (v%p)', (_name, version) => {
    expect(gateArgumentProblem(argv(PLAIN_CORE, '--reference-tag', `v${version}`))).toBe('--reference-tag must be vX.Y.Z or vX.Y.Z-rc.N')
  })

  test('--reference-tag needs its v', () => {
    expect(gateArgumentProblem(argv(PLAIN_CORE, '--reference-tag', PLAIN_CORE))).toBe('--reference-tag must be vX.Y.Z or vX.Y.Z-rc.N')
  })

  test('--cscb-version stays a plain release', () => {
    expect(gateArgumentProblem(argv(PLAIN_CORE, '--cscb-version', PLAIN_CORE))).toBeNull()
    expect(gateArgumentProblem(argv(PLAIN_CORE, '--cscb-version', `${PLAIN_CORE}-rc.1`))).toBe('--cscb-version must be X.Y.Z')
  })

  test.each(ACCEPTED)("the host's agent-director reporting %s names its tag", (version) => {
    expect(hostReferenceTag(JSON.stringify({ version, commit: CI_AD_RUNTIME_COMMIT }))).toBe(`v${version}`)
  })

  test.each(UNAPPROVED)("the host's agent-director reporting %s (%p) is refused", (_name, version) => {
    expect(() => hostReferenceTag(JSON.stringify({ version, commit: CI_AD_RUNTIME_COMMIT }))).toThrow(`the host's agent-director reports version ${JSON.stringify(version)}`)
  })

  test("the host's agent-director reporting no string version is refused", () => {
    expect(() => hostReferenceTag(JSON.stringify({ version: 22, commit: CI_AD_RUNTIME_COMMIT }))).toThrow("the host's agent-director reports version 22")
    expect(() => hostReferenceTag('[]')).toThrow("agent-director version's output is not a JSON object")
  })

  // --- prepare.sh: CSCB's AD pin and --ad-tag ---

  const PREPARE = readFileSync(join(REPO_ROOT, 'scripts', 'ad-gate', 'prepare.sh'), 'utf8')
  const PREPARE_DEFINITION = PREPARE.match(/^AD_RELEASE_RE='[^']*'$/gm) ?? []
  const PIN_CHECK = /^\[\[ "\$\{AD_PIN\}" =~ .*\n.*\|\| die .*$/m.exec(PREPARE)?.[0]
  const TAG_CHECK = /^ *\[\[ "\$\{AD_TAG\}" .* \|\| die .*$/m.exec(PREPARE)?.[0]

  /** prepare.sh's pattern definition and one of its version checks, run by bash with `die` exiting 2. */
  function runPrepareCheck(check: string | undefined, name: string, value: string): { code: number; stderr: string } {
    expect(check).toBeDefined()
    const shell = `set -euo pipefail\ndie() { echo "prepare.sh: $*" >&2; exit 2; }\n${PREPARE_DEFINITION[0]}\nCSCB_VERSION=9.8.7\n${name}="$1"\n${check}\n`
    const result = Bun.spawnSync([join(resolveToolDir('bash')!, 'bash'), '-c', shell, 'prepare-check', value], {
      env: hostSafeChildEnv(tmpdir(), { tools: [] }), stdout: 'pipe', stderr: 'pipe', timeout: 2_000,
    })
    return { code: result.exitCode, stderr: result.stderr.toString() }
  }

  test("prepare.sh defines the pattern once, equal to ad-client-check.sh's VERSION_RE, and its pin and --ad-tag checks both use it", () => {
    expect(PREPARE_DEFINITION).toEqual([`AD_RELEASE_RE='${AD_RELEASE_VERSION_SOURCE}'`])
    expect(PIN_CHECK).toStartWith('[[ "${AD_PIN}" =~ ${AD_RELEASE_RE} ]]')
    expect(TAG_CHECK?.trim()).toStartWith('[[ "${AD_TAG}" == v* && "${AD_TAG#v}" =~ ${AD_RELEASE_RE} ]]')
    // No other version pattern for AD: the inline patterns left are the commit's and CSCB's plain version.
    expect(PREPARE.match(/=~ \S+/g)).toEqual(['=~ ^[0-9a-f]{7,40}$', '=~ ^[0-9]+\\.[0-9]+\\.[0-9]+$', '=~ ${AD_RELEASE_RE}', '=~ ${AD_RELEASE_RE}'])
  })

  test.each(ACCEPTED)('prepare.sh accepts the AD pin %s and the --ad-tag v%s', (version) => {
    expect(runPrepareCheck(PIN_CHECK, 'AD_PIN', version)).toEqual({ code: 0, stderr: '' })
    expect(runPrepareCheck(TAG_CHECK, 'AD_TAG', `v${version}`)).toEqual({ code: 0, stderr: '' })
  })

  test.each(UNAPPROVED)('prepare.sh refuses %s (%p) as the AD pin and, with its v, as --ad-tag', (_name, version) => {
    expect(runPrepareCheck(PIN_CHECK, 'AD_PIN', version)).toEqual({ code: 2, stderr: `prepare.sh: CSCB 9.8.7 pins agent-director '${version}', not an exact X.Y.Z or X.Y.Z-rc.N\n` })
    expect(runPrepareCheck(TAG_CHECK, 'AD_TAG', `v${version}`)).toEqual({ code: 2, stderr: `prepare.sh: --ad-tag 'v${version}' is not vX.Y.Z or vX.Y.Z-rc.N\n` })
  })

  test('prepare.sh refuses an --ad-tag without its v', () => {
    expect(runPrepareCheck(TAG_CHECK, 'AD_TAG', PLAIN_CORE)).toEqual({ code: 2, stderr: `prepare.sh: --ad-tag '${PLAIN_CORE}' is not vX.Y.Z or vX.Y.Z-rc.N\n` })
  })

  // --- patch-runtime-check.py: the copied tests' check_ad_runtime ---
  //
  // The gate record names the candidate's own version with no overlay, and
  // the copied tests' check_ad_runtime tests it. Byte copies of that function
  // from the shipped tags: v0.18.2 to v0.18.7 share the inline form, v0.19.0
  // to v0.19.5 the plain version_re form (v0.18.0 and v0.18.1 have none).

  describe('patch-runtime-check.py', () => {
    const PATCHER = join(GATE_TEMPLATE, 'patch-runtime-check.py')
    const FUNCTION = /^check_ad_runtime\(\) \{\n[\s\S]*?^\}\n/m
    const inline = readFileSync(join(import.meta.dir, 'fixtures', 'ad-gate', 'check-ad-runtime-v0.18.7.sh'), 'utf8')
    const plain = readFileSync(join(import.meta.dir, 'fixtures', 'ad-gate', 'check-ad-runtime-v0.19.5.sh'), 'utf8')
    const current = FUNCTION.exec(readFileSync(join(import.meta.dir, 'integration', 'lib', 'scenario.sh'), 'utf8'))?.[0] ?? ''
    const REST = ' && "${commit}" =~ ^[0-9a-f]{40}$ && "${digest}" =~ ^[0-9a-f]{64}$ ]] \\\n'
    const INLINE_TEST = `    [[ "\${version}" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+$${REST}`
    const VARIABLE_TEST = `    [[ "\${version}" =~ \${version_re}${REST}`
    const PLAIN_DEFINITION = "    local version_re='^[0-9]+\\.[0-9]+\\.[0-9]+$'\n"
    const PUBLISHED_DEFINITION = `    local version_re='${AD_RELEASE_VERSION_SOURCE}'\n`
    // Wrapped so a test sees that nothing outside the function changes.
    const wrap = (fn: string): string => `# scenario.sh head\ncheck_ad_runtime "\${bin}" "\${record}"\n${fn}\nad_release_at_least() { :; }\n`
    const COMMIT = 'a'.repeat(40)

    function patch(text: string): { code: number; stdout: string; stderr: string; text: string } {
      const dir = mkdtempSync(join(tmpdir(), 'ad-gate-runtime-patch-'))
      try {
        mkdirSync(join(dir, 'tests', 'integration', 'lib'), { recursive: true })
        const path = join(dir, 'tests', 'integration', 'lib', 'scenario.sh')
        writeFileSync(path, text)
        const result = Bun.spawnSync([join(resolveToolDir('python3')!, 'python3'), '-I', PATCHER, join(dir, 'tests'), '9.8.7'], {
          env: hostSafeChildEnv(dir, { tools: ['python3'] }), stdout: 'pipe', stderr: 'pipe', timeout: 2_000,
        })
        return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString(), text: readFileSync(path, 'utf8') }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    interface RuntimeRun { reports?: { version: string; commit: string }; digest?: string; overlay?: unknown }

    /** The function in `text`, run by bash over a scratch release record and an inert binary printing one version line. Exit 91 is fail(). */
    function runRuntime(text: string, version: string, run: RuntimeRun = {}): { code: number; stderr: string } {
      const fn = FUNCTION.exec(text)?.[0]
      expect(fn).toBeDefined()
      const root = mkdtempSync(join(tmpdir(), 'ad-gate-runtime-run-'))
      try {
        const binary = join(root, 'inert-ad'), record = join(root, 'release.json')
        const bytes = `#!/bin/bash\nprintf '%s\\n' '${JSON.stringify(run.reports ?? { version, commit: COMMIT })}'\n`
        writeFileSync(binary, bytes, { mode: 0o755 })
        writeFileSync(record, JSON.stringify({ version, commit: COMMIT, binary_sha256: run.digest ?? createHash('sha256').update(bytes).digest('hex'),
          ...(run.overlay === undefined ? {} : { candidate_overlay: run.overlay }) }))
        const shell = 'set -euo pipefail\nrequire_ci_image() { :; }\nrequire_scenario_home() { :; }\n' +
          `fail() { printf '%s\\n' "$1" >&2; exit 91; }\n${fn}SCENARIO_ROOT="$3"\ncheck_ad_runtime "$1" "$2" gate\n`
        const result = Bun.spawnSync([join(resolveToolDir('bash')!, 'bash'), '-c', shell, 'gate', binary, record, root], {
          env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'sha256sum'] }), stdout: 'pipe', stderr: 'pipe', timeout: 5_000,
        })
        return { code: result.exitCode, stderr: result.stderr.toString() }
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }

    const patched = (fn: string): string => {
      const result = patch(wrap(fn))
      expect([result.code, result.stderr]).toEqual([0, ''])
      return result.text
    }
    const FORMS = [['v0.18.7 inline', (): string => inline], ['v0.19.5 plain version_re', (): string => plain], ['current', (): string => current]] as const

    test('the byte copies are the reviewed tag sections', () => {
      // sha256 of check_ad_runtime() { … } at v0.18.2..v0.18.7 and at v0.19.0..v0.19.5.
      expect(createHash('sha256').update(inline).digest('hex')).toBe('97963aa8f87d2237cb0f954cdcda3ab37e833def6932288050fb50e5f0765bcb')
      expect(createHash('sha256').update(plain).digest('hex')).toBe('3272e968d15b5355c2bff12d6e549185a0ddf3b0dc0100dadeef53e04ad5ba89')
      expect(current.split(PUBLISHED_DEFINITION)).toHaveLength(2)
    })

    test('the inline form gets a published version_re for its one version test, and nothing else changes', () => {
      expect(inline.split(INLINE_TEST)).toHaveLength(2)
      const result = patch(wrap(inline))
      expect(result).toEqual({ code: 0, stdout: 'patch-runtime-check: CSCB 9.8.7: check_ad_runtime inline test; ordinary records take X.Y.Z or a published X.Y.Z-rc.N\n',
        stderr: '', text: wrap(inline.replace(INLINE_TEST, () => PUBLISHED_DEFINITION + VARIABLE_TEST)) })
    })

    test('the plain version_re form gets the published pattern, its overlay branch unchanged', () => {
      expect(plain.split(PLAIN_DEFINITION)).toHaveLength(2)
      const result = patch(wrap(plain))
      expect(result.code).toBe(0)
      expect(result.stdout).toContain('check_ad_runtime plain version_re;')
      expect(result.text).toBe(wrap(plain.replace(PLAIN_DEFINITION, () => PUBLISHED_DEFINITION)))
      // The patched v0.19.x function is the current one, comments aside.
      const code = (text: string): string => text.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n')
      expect(code(FUNCTION.exec(result.text)![0])).toBe(code(current))
    })

    test.each([['the current form', (): string => wrap(current), 'published version_re (already adapted)'], ['a tree with no check_ad_runtime', (): string => '# v0.18.1 scenario.sh\n', 'no check_ad_runtime']] as const)(
      '%s is left unchanged', (_name, text, form) => {
        expect(patch(text())).toEqual({ code: 0, stdout: `patch-runtime-check: CSCB 9.8.7: check_ad_runtime ${form}; ordinary records take X.Y.Z or a published X.Y.Z-rc.N\n`, stderr: '', text: text() })
      })

    test.each([
      ['two definitions', (): string => wrap(plain) + plain],
      ['a call with no definition', (): string => 'check_ad_runtime "${bin}" "${record}"\n'],
      ['a changed inline test', (): string => wrap(inline.replace('{40}$ &&', '{7,40}$ &&'))],
      ['an inline test beside a version_re', (): string => wrap(inline.replace(INLINE_TEST, () => PLAIN_DEFINITION + INLINE_TEST))],
      ['a changed plain version_re', (): string => wrap(plain.replace(PLAIN_DEFINITION, () => PLAIN_DEFINITION.replace('+$', '*$')))],
      ['both version_re definitions', (): string => wrap(plain.replace(PLAIN_DEFINITION, () => PLAIN_DEFINITION + PUBLISHED_DEFINITION))],
      ['a second version test', (): string => wrap(plain.replace(VARIABLE_TEST, () => VARIABLE_TEST + '        || true\n' + VARIABLE_TEST))],
      ['a changed refusal', (): string => wrap(plain.replace('malformed identity fields', 'bad fields'))],
    ] as const)('refuses an unknown form: %s, and writes nothing', (_name, text) => {
      const result = patch(text())
      expect(result.code).toBe(1)
      expect(result.stderr).toStartWith('ERROR: patch-runtime-check: CSCB 9.8.7: ')
      expect(result.text).toBe(text())
    })

    // The patched forms, run.
    const RUNNABLE = UNAPPROVED.filter(([name]) => name !== 'empty')

    test.each(FORMS.flatMap(([form, fn]) => ACCEPTED.map((version) => [form, fn, version] as const)))('%s check, patched, accepts a record and binary at %s', (_form, fn, version) => {
      expect(runRuntime(patched(fn()), version)).toEqual({ code: 0, stderr: '' })
    })

    test.each(FORMS.flatMap(([form, fn]) => RUNNABLE.map(([name, version]) => [form, fn, name, version] as const)))('%s check, patched, refuses %s (%s)', (_form, fn, _name, version) => {
      for (const overlay of [undefined, false, 'true']) {
        expect(runRuntime(patched(fn()), version, { overlay })).toEqual({ code: 91, stderr: 'gate: runtime record has malformed identity fields\n' })
      }
    })

    test.each(FORMS)('%s check, patched, refuses a binary reporting another version or commit, or with another digest', (_form, fn) => {
      const text = patched(fn())
      const mismatch = { code: 1, stderr: expect.stringContaining('ad-runtime rejected: version/commit mismatch') }
      expect(runRuntime(text, CI_AD_RUNTIME_VERSION, { reports: { version: AD_FIXTURE_NEWER_VERSION, commit: COMMIT } })).toEqual(mismatch)
      expect(runRuntime(text, CI_AD_RUNTIME_VERSION, { reports: { version: CI_AD_RUNTIME_VERSION, commit: 'b'.repeat(40) } })).toEqual(mismatch)
      expect(runRuntime(text, CI_AD_RUNTIME_VERSION, { digest: '0'.repeat(64) })).toEqual({ code: 1, stderr: expect.stringContaining('ad-runtime rejected: binary digest mismatch') })
    })

    test('the v0.19.5 check, patched, still widens only under a boolean overlay', () => {
      const version = UNAPPROVED[0][1]
      expect(runRuntime(patched(plain), version, { overlay: true }).code).toBe(0)
      expect(runRuntime(patched(plain), version, { overlay: 'true' }).code).toBe(91)
    })

    // Controls: the unpatched tag forms refuse the historical rc, so the gate needs the patch.
    test.each([['v0.18.7 inline', inline], ['v0.19.5 plain version_re', plain]] as const)('the %s check, unpatched, refuses the historical rc', (_form, fn) => {
      expect(runRuntime(fn, AD_LATEST_RC6_RELEASE.version)).toEqual({ code: 91, stderr: 'gate: runtime record has malformed identity fields\n' })
      expect(runRuntime(fn, PLAIN_CORE)).toEqual({ code: 0, stderr: '' })
    })

    test('the gate image patches the copied tests after the fixture adaptations and before anything runs them', () => {
      const recipe = readFileSync(join(GATE_TEMPLATE, 'Dockerfile'), 'utf8')
      const fixtures = recipe.indexOf('python3 /opt/ad-gate/patch-gate-fixtures.py /tests ')
      expect(fixtures).toBeGreaterThan(recipe.indexOf('cp -a "${SRC}/tests" /tests;'))
      expect(recipe.split(`python3 /opt/ad-gate/patch-runtime-check.py /tests "$(jq -er '.cscb.version' /opt/ad-gate/inputs/manifest.json)"; \\\n`)).toHaveLength(2)
      expect(recipe.indexOf('python3 /opt/ad-gate/patch-runtime-check.py')).toBeGreaterThan(fixtures)
    })
  })
})

// --- prepare.sh's earlier-CSCB downgrade fixture ---

/**
 * The real prepare.sh over stub `npm` and `curl` (they copy served fixture
 * files, so nothing is fetched), a scratch CSCB checkout whose tags carry
 * variants of this repository's docker/Dockerfile.test.base, and a scratch
 * AD checkout holding the legacy installer. Each CSCB version below is one
 * tag, so one prepare run.
 */
describe("prepare.sh's downgrade fixture", () => {
  const BASE = readFileSync(join(REPO_ROOT, 'docker', 'Dockerfile.test.base'), 'utf8')
  const SHA_ARG = /^ARG CSCB_DOWNGRADE_SHA256=[0-9a-f]{64}$/m
  const PUBLISHED = BASE.match(/"published":"([^"]+)"/)?.[1] ?? ''
  // This repository's burst-driver split (b.ya4): its ci-run.ts constants and its entrypoint.
  const CI_RUN = readFileSync(join(REPO_ROOT, 'scripts', 'ci-run.ts'), 'utf8')
  const ENTRYPOINT = readFileSync(join(REPO_ROOT, 'docker', 'entrypoint.sh'), 'utf8')
  const DRIVER_LINE = /^export const DRIVER_CPUS = [0-9]+$/m
  const PER_SHARD_LINE = /^export const CPUS_PER_SHARD = [0-9]+$/m
  const PATTERN_LINE = /^export const BURST_DRIVER_SCRIPTS = \/.*\/$/m
  /** A tag's ci-run.ts before the split (v0.18.x): it declares no DRIVER_CPUS. */
  const PRE_SPLIT_CI_RUN = CI_RUN.replace(DRIVER_LINE, '')
  const AD_PIN = SYNTHETIC_AD_RC_VERSION
  let work = ''
  let serve = ''
  let stubBin = ''
  let cscbRepo = ''
  let adRepo = ''
  let adDist = ''
  let downgradeSha = ''

  const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

  function run(argv: readonly string[], cwd: string): { code: number; stdout: string; stderr: string } {
    const result = Bun.spawnSync([join(resolveToolDir(argv[0] ?? '') ?? '', argv[0] ?? ''), ...argv.slice(1)], {
      cwd,
      env: hostSafeChildEnv(join(work, 'home'), {
        pathDirs: [stubBin],
        tools: ['bash', 'git', 'jq', 'tar', 'gzip', 'sha256sum', 'sed', 'awk', 'grep', 'python3', 'du'],
        extras: { GIT_CONFIG_NOSYSTEM: '1' },
      }),
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 30_000,
    })
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
  }

  function must(argv: readonly string[], cwd: string = work): void {
    const result = run(argv, cwd)
    if (result.code !== 0) throw new Error(`${argv.join(' ')} failed: ${result.stderr}`)
  }

  /** Serves an npm tarball `<name>-<file version>.tgz` whose package.json names `version`. */
  function servePackage(name: string, fileVersion: string, version: string, dependencies: Record<string, string> = {}): string {
    const dir = join(work, 'pack', `${name}-${fileVersion}`)
    mkdirSync(join(dir, 'package'), { recursive: true })
    writeFileSync(join(dir, 'package', 'package.json'), `${JSON.stringify({ name, version, dependencies })}\n`)
    const tgz = join(serve, 'npm', `${name}-${fileVersion}.tgz`)
    must(['tar', '-czf', tgz, '-C', dir, 'package'])
    return tgz
  }

  /** Serves a release asset at `<tag>/<asset>`, an ELF64 x86-64 header and `text`. */
  function serveAsset(tag: string, asset: string, text: string): string {
    const path = join(serve, 'gh', tag, asset)
    mkdirSync(join(serve, 'gh', tag), { recursive: true })
    writeFileSync(path, Buffer.concat([elfHeader(), Buffer.from(text)]))
    return path
  }

  function elfHeader(): Buffer {
    const header = Buffer.alloc(20)
    Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(header)
    header.writeUInt16LE(62, 18)
    return header
  }

  /**
   * Commits `base` as the CSCB checkout's docker/Dockerfile.test.base, with
   * `burst`'s scripts/ci-run.ts and docker/entrypoint.sh (a tag before the
   * burst-driver split by default), tags it v<version> and serves that CSCB.
   */
  function cscbTag(version: string, base: string, burst: { readonly ciRun?: string; readonly entrypoint?: string } = {}): void {
    writeFileSync(join(cscbRepo, 'docker', 'Dockerfile.test.base'), base)
    writeFileSync(join(cscbRepo, 'scripts', 'ci-run.ts'), burst.ciRun ?? PRE_SPLIT_CI_RUN)
    writeFileSync(join(cscbRepo, 'docker', 'entrypoint.sh'), burst.entrypoint ?? 'exit 0\n')
    must(['git', '-C', cscbRepo, 'add', '-A'])
    must(['git', '-C', cscbRepo, '-c', 'user.name=ad-gate test', '-c', 'user.email=ad-gate-test@example.invalid', 'commit', '-q', '--allow-empty', '-m', version])
    must(['git', '-C', cscbRepo, 'tag', `v${version}`])
    servePackage('claude-slack-channel-bots', version, version, { 'agent-director': AD_PIN })
  }

  /** prepare.sh for the CSCB tag v<version>; its inputs directory. */
  function prepare(version: string): { code: number; stdout: string; stderr: string; inputs: string } {
    const inputs = join(work, `run-${version}`, 'inputs')
    const result = run([
      'bash', join(REPO_ROOT, 'scripts', 'ad-gate', 'prepare.sh'), '--inputs', inputs, '--cscb-version', version,
      '--ad-dist', adDist, '--ad-install-sh', join(adDist, 'install.sh'), '--ad-expected-version', SYNTHETIC_AD_VERSION,
      '--ad-role', 'cand', '--cscb-repo', cscbRepo, '--ad-repo', adRepo,
    ], work)
    return { ...result, inputs }
  }

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'ad-gate-prepare-'))
    serve = join(work, 'serve')
    stubBin = join(work, 'bin')
    cscbRepo = join(work, 'cscb')
    adRepo = join(work, 'ad')
    adDist = join(work, 'dist')
    for (const dir of [join(work, 'home'), join(serve, 'npm'), stubBin, adDist,
      join(cscbRepo, 'tests', 'integration'), join(cscbRepo, 'testplans'), join(cscbRepo, 'docker'), join(cscbRepo, 'scripts'),
      join(adRepo, 'skills', 'install-agent-director')]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(stubBin, 'npm'), [
      '#!/usr/bin/env bash',
      '# fixture npm: `npm pack ... --pack-destination DIR NAME@VERSION` copies the served tarball.',
      '[[ "$1" == pack ]] || exit 1',
      "dest='' spec=''",
      'while (( $# )); do case "$1" in --pack-destination) dest="$2"; shift 2 ;; pack | -*) shift ;; *) spec="$1"; shift ;; esac; done',
      `cp ${quoted(join(serve, 'npm'))}"/\${spec%@*}-\${spec##*@}.tgz" "\${dest}/"`,
      '',
    ].join('\n'))
    writeFileSync(join(stubBin, 'curl'), [
      '#!/usr/bin/env bash',
      '# fixture curl: `curl ... -o DEST <base>/releases/download/<tag>/<asset>` copies the served asset.',
      "out='' url=''",
      'while (( $# )); do case "$1" in -o) out="$2"; shift 2 ;; --retry) shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done',
      `src=${quoted(join(serve, 'gh'))}"/\${url#*/releases/download/}"`,
      '[[ -f "${src}" ]] || exit 22',
      'cp "${src}" "${out}"',
      '',
    ].join('\n'))
    chmodSync(join(stubBin, 'npm'), 0o755)
    chmodSync(join(stubBin, 'curl'), 0o755)

    for (const name of ['agent-director', 'agent-director-admin']) writeFileSync(join(adDist, name), Buffer.concat([elfHeader(), Buffer.from(`fixture ${name}\n`)]))
    writeFileSync(join(adDist, 'install.sh'), 'fixture installer (never run)\n')
    servePackage('agent-director', AD_PIN, AD_PIN)
    // prepare.sh fetches the last release before Phase 1 (its AD_010_VERSION) and the legacy
    // displayed-state release (its LEGACY_TAG); the fixture module names both.
    const legacyTag = `v${LEGACY_DISPLAYED_STATE_AD_VERSION}`
    servePackage('agent-director', OLD_AD_VERSION, OLD_AD_VERSION)
    servePackage('claude-slack-channel-bots', '0.10.0', '0.10.0')
    serveAsset(`v${OLD_AD_VERSION}`, 'agent-director-linux-amd64', `fixture ${OLD_AD_VERSION}\n`)
    const legacy = ['agent-director-linux-amd64', 'agent-director-admin-linux-amd64'].map((asset) => `${sha256(serveAsset(legacyTag, asset, `fixture legacy ${asset}\n`))}  ${asset}`)
    writeFileSync(join(serve, 'gh', legacyTag, 'SHA256SUMS'), `${legacy.join('\n')}\n`)
    writeFileSync(join(adRepo, 'skills', 'install-agent-director', 'install.sh'), 'fixture legacy installer (never run)\n')
    must(['git', 'init', '-q', adRepo])
    must(['git', '-C', adRepo, 'add', '-A'])
    must(['git', '-C', adRepo, '-c', 'user.name=ad-gate test', '-c', 'user.email=ad-gate-test@example.invalid', 'commit', '-q', '-m', 'ad'])
    must(['git', '-C', adRepo, 'tag', legacyTag])

    downgradeSha = sha256(servePackage('claude-slack-channel-bots', '0.18.0', '0.18.0'))
    // Its file name says 0.18.1, its package.json 0.18.0.
    const mislabelledSha = sha256(servePackage('claude-slack-channel-bots', '0.18.1', '0.18.0'))
    writeFileSync(join(cscbRepo, 'tests', 'integration', 'test-1-fixture.sh'), 'exit 0\n')
    writeFileSync(join(cscbRepo, 'testplans', 'README.md'), 'fixture\n')
    writeFileSync(join(cscbRepo, 'docker', 'ad-client-check.sh'), 'exit 0\n')
    must(['git', 'init', '-q', cscbRepo])
    const pinned = BASE.replace(SHA_ARG, `ARG CSCB_DOWNGRADE_SHA256=${downgradeSha}`)
    cscbTag('1.0.0', pinned)
    cscbTag('1.0.1', BASE)
    cscbTag('1.0.2', pinned.replace(/^ARG CSCB_DOWNGRADE_(VERSION|SHA256)=.*\n/gm, ''))
    cscbTag('1.0.3', pinned.replace(SHA_ARG, (line) => `${line}\n${line}`))
    cscbTag('1.0.4', pinned.replace(/"published":"[^"]+",/, ''))
    cscbTag('1.0.5', pinned.replace(/^ARG CSCB_DOWNGRADE_VERSION=.*$/m, 'ARG CSCB_DOWNGRADE_VERSION=0.18.1').replace(SHA_ARG, `ARG CSCB_DOWNGRADE_SHA256=${mislabelledSha}`))
    // The burst-driver split (b.ya4): v0.19.1's form, v0.19.0's DRIVER_CPUS, then broken forms.
    const split = { ciRun: CI_RUN, entrypoint: ENTRYPOINT }
    cscbTag('1.1.0', pinned, split)
    cscbTag('1.1.1', pinned, { ...split, ciRun: CI_RUN.replace(DRIVER_LINE, 'export const DRIVER_CPUS = 1') })
    cscbTag('1.1.2', pinned, { ciRun: CI_RUN })
    cscbTag('1.1.3', pinned, { entrypoint: ENTRYPOINT })
    cscbTag('1.1.4', pinned, { ...split, ciRun: CI_RUN.replace(DRIVER_LINE, (line) => `${line}\n${line}`) })
    cscbTag('1.1.5', pinned, { ...split, ciRun: CI_RUN.replace(DRIVER_LINE, 'export const DRIVER_CPUS = two') })
    cscbTag('1.1.6', pinned, { ...split, ciRun: CI_RUN.replace(PER_SHARD_LINE, '') })
    cscbTag('1.1.7', pinned, { ...split, ciRun: CI_RUN.replace(PATTERN_LINE, '') })
    cscbTag('1.1.8', pinned, { ...split, ciRun: CI_RUN.replace(PATTERN_LINE, (line) => `${line}i`) })
    cscbTag('1.1.9', pinned, { ciRun: CI_RUN.replace(DRIVER_LINE, 'export const DRIVER_CPUS = 2'), entrypoint: 'split_driver_cpu() {\n    :\n}\n' })
  }, 30_000)

  afterAll(() => {
    if (work !== '') rmSync(work, { recursive: true, force: true })
  })

  test('this repository pins one downgrade release, its SHA-256 and its publication time', () => {
    expect(BASE.match(/^ARG CSCB_DOWNGRADE_VERSION=[0-9]+\.[0-9]+\.[0-9]+$/gm)).toHaveLength(1)
    expect(BASE.match(new RegExp(SHA_ARG.source, 'gm'))).toHaveLength(1)
    expect(PUBLISHED).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$/)
  })

  test('it fetches the pinned release, checks it and records it as the manifest\'s cscb_downgrade', () => {
    const result = prepare('1.0.0')
    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    const tgz = join(result.inputs, 'fixtures', 'downgrade', 'claude-slack-channel-bots-0.18.0.tgz')
    expect(sha256(tgz)).toBe(downgradeSha)
    const manifest = JSON.parse(readFileSync(join(result.inputs, 'manifest.json'), 'utf8')) as Record<string, unknown>
    expect(manifest['cscb_downgrade']).toEqual({ version: '0.18.0', tarball_sha256: downgradeSha, published: PUBLISHED })
  }, 30_000)

  test.each([
    ['the tarball differs from the pinned SHA-256', '1.0.1', /claude-slack-channel-bots 0\.18\.0 has SHA-256 [0-9a-f]{64}, v1\.0\.1:docker\/Dockerfile\.test\.base pins [0-9a-f]{64}/],
    ['the tag pins no downgrade release', '1.0.2', /v1\.0\.2:docker\/Dockerfile\.test\.base pins no single CSCB_DOWNGRADE_VERSION/],
    ['the tag pins two SHA-256 values', '1.0.3', /v1\.0\.3:docker\/Dockerfile\.test\.base pins no single CSCB_DOWNGRADE_SHA256/],
    ['the tag records no publication time', '1.0.4', /v1\.0\.4:docker\/Dockerfile\.test\.base records no single published time/],
    ['the pinned tarball holds another version', '1.0.5', /the packed downgrade fixture is not claude-slack-channel-bots 0\.18\.1/],
  ])('prepare fails loudly, writing no manifest, when %s', (_name, version, message) => {
    const result = prepare(version)
    expect(result.code).toBe(2)
    expect(result.stderr).toMatch(new RegExp(`^prepare\\.sh: ${message.source}`, 'm'))
    expect(existsSync(join(result.inputs, 'manifest.json'))).toBe(false)
  }, 30_000)

  /** A successful prepare's manifest burst_driver. */
  function burstDriverOf(version: string): unknown {
    const result = prepare(version)
    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    const manifest = JSON.parse(readFileSync(join(result.inputs, 'manifest.json'), 'utf8')) as Record<string, unknown>
    expect(Object.keys(manifest)).toContain('burst_driver')
    return manifest['burst_driver']
  }

  test("this repository declares each burst-driver constant once, and its entrypoint splits", () => {
    for (const line of [DRIVER_LINE, PER_SHARD_LINE, PATTERN_LINE]) expect(CI_RUN.match(new RegExp(line.source, 'gm'))).toHaveLength(1)
    expect(ENTRYPOINT).toMatch(/^split_driver_cpu\(\) \{$/m)
  })

  test("a tag with the split records its CI's burst-shard CPUs and pattern as the manifest's burst_driver", () => {
    expect(burstDriverOf('1.1.0')).toEqual({ cpus: CPUS_PER_SHARD + DRIVER_CPUS, pattern: BURST_DRIVER_SCRIPTS.source })
  }, 30_000)

  test("v0.19.0's DRIVER_CPUS 1 gives 3 CPUs, as its CI did", () => {
    expect(burstDriverOf('1.1.1')).toEqual({ cpus: CPUS_PER_SHARD + 1, pattern: BURST_DRIVER_SCRIPTS.source })
  }, 30_000)

  test("an older tag's DRIVER_CPUS 2 still gives four CPUs despite this checkout's harness split", () => {
    expect(burstDriverOf('1.1.9')).toEqual({ cpus: 4, pattern: BURST_DRIVER_SCRIPTS.source })
  }, 30_000)

  test('a tag before the split (no DRIVER_CPUS, no split_driver_cpu) records burst_driver null', () => {
    expect(burstDriverOf('1.0.0')).toBeNull()
  }, 30_000)

  test.each([
    ['DRIVER_CPUS is declared but the entrypoint has no split', '1.1.2', /v1\.1\.2:scripts\/ci-run\.ts declares DRIVER_CPUS, but v1\.1\.2:docker\/entrypoint\.sh defines no split_driver_cpu/],
    ['the entrypoint splits but no DRIVER_CPUS is declared', '1.1.3', /v1\.1\.3:docker\/entrypoint\.sh defines split_driver_cpu, but v1\.1\.3:scripts\/ci-run\.ts declares no DRIVER_CPUS/],
    ['DRIVER_CPUS is declared twice', '1.1.4', /v1\.1\.4:scripts\/ci-run\.ts declares no single DRIVER_CPUS/],
    ['DRIVER_CPUS is no count', '1.1.5', /v1\.1\.5:scripts\/ci-run\.ts declares no single DRIVER_CPUS/],
    ['CPUS_PER_SHARD is missing', '1.1.6', /v1\.1\.6:scripts\/ci-run\.ts declares no single CPUS_PER_SHARD/],
    ['BURST_DRIVER_SCRIPTS is missing', '1.1.7', /v1\.1\.7:scripts\/ci-run\.ts declares no single BURST_DRIVER_SCRIPTS/],
    ['BURST_DRIVER_SCRIPTS has flags', '1.1.8', /v1\.1\.8:scripts\/ci-run\.ts declares no single BURST_DRIVER_SCRIPTS/],
  ])('prepare fails loudly, writing no manifest, when %s (b.ya4)', (_name, version, message) => {
    const result = prepare(version)
    expect(result.code).toBe(2)
    expect(result.stderr).toMatch(new RegExp(`^prepare\\.sh: ${message.source}`, 'm'))
    expect(existsSync(join(result.inputs, 'manifest.json'))).toBe(false)
  }, 30_000)
})

describe("the template's downgrade fixture", () => {
  const TEMPLATE = readFileSync(join(REPO_ROOT, 'scripts', 'ad-gate', 'template', 'Dockerfile'), 'utf8')
  const BASE = readFileSync(join(REPO_ROOT, 'docker', 'Dockerfile.test.base'), 'utf8')

  test("it writes the base image's release.json, the publication time taken from the manifest", () => {
    const record = BASE.match(/printf '(\{"version":"%s","published":")[^"]+(","sha256":"%s","registry":"[^"]+"\}\\n)'/)
    expect(record).not.toBeNull()
    expect(TEMPLATE).toContain(`printf '${record?.[1]}%s${record?.[2]}' "\${V}" "\${PUBLISHED}" "\${SHA}" > "$d/release.json"`)
  })

  test('it installs the manifest\'s release at the base image\'s path, checked against the manifest', () => {
    expect(BASE).toContain('d="/opt/claude-slack-channel-bots-${CSCB_DOWNGRADE_VERSION}"')
    for (const line of [
      'V=$(jq -er \'.cscb_downgrade.version\' "${IN}/manifest.json")',
      'SHA=$(jq -er \'.cscb_downgrade.tarball_sha256\' "${IN}/manifest.json")',
      'PUBLISHED=$(jq -er \'.cscb_downgrade.published\' "${IN}/manifest.json")',
      'd="/opt/claude-slack-channel-bots-${V}"',
      'f="$d/claude-slack-channel-bots-${V}.tgz"',
      'cp "${IN}/fixtures/downgrade/claude-slack-channel-bots-${V}.tgz" "$f"',
      'printf \'%s  %s\\n\' "${SHA}" "$f" | sha256sum --check --status',
      'test "$(tar -xOf "$f" package/package.json | jq -r .version)" = "${V}"',
      'chmod -R a+rX "$d"',
    ]) expect(TEMPLATE).toContain(line)
    expect(TEMPLATE).not.toContain('no 0.18.0 downgrade fixture')
  })
})

describe("the template's offline warm of test-47's downgrade install", () => {
  const TEMPLATE = readFileSync(join(REPO_ROOT, 'scripts', 'ad-gate', 'template', 'Dockerfile'), 'utf8')
  const BASE = readFileSync(join(REPO_ROOT, 'docker', 'Dockerfile.test.base'), 'utf8')
  const TEST_47 = readFileSync(join(REPO_ROOT, 'tests', 'integration', 'test-47-shared-channel-upgrade.sh'), 'utf8')
  const ENTRYPOINT = readFileSync(join(REPO_ROOT, 'docker', 'entrypoint.sh'), 'utf8')
  const WARM_START = TEMPLATE.indexOf("# test-47 installs the downgrade fixture with no lockfile")
  const WARM = TEMPLATE.slice(WARM_START, TEMPLATE.indexOf('WORKDIR /test-repo'))
  /** test-47's own install command, as its script runs it. */
  const INSTALL = TEST_47.match(/\(cd "\$\{EARLIER_INSTALL\}" && (bun install[^>]*?) >/)?.[1]

  test('test-47 installs the tarball the template warms, as testuser with HOME /home/testuser', () => {
    expect(WARM_START).toBeGreaterThan(0)
    expect(WARM).toContain('RUN set -eu; \\')
    const pinned = BASE.match(/^ARG CSCB_DOWNGRADE_VERSION=([0-9]+\.[0-9]+\.[0-9]+)$/m)?.[1]
    expect(pinned).toBeDefined()
    expect(TEST_47).toContain(`EARLIER_TGZ="/opt/claude-slack-channel-bots-${pinned}/claude-slack-channel-bots-${pinned}.tgz"`)
    expect(WARM).toContain('TGZ="/opt/claude-slack-channel-bots-${V}/claude-slack-channel-bots-${V}.tgz"')
    expect(WARM).toContain('V=$(jq -er \'.cscb_downgrade.version\' /opt/ad-gate/inputs/manifest.json)')
    // The runner runs as testuser through gosu, and test-47 is no fmk script,
    // so scenario.sh keeps the container's HOME, whose bun cache the warm fills.
    expect(ENTRYPOINT).toContain('exec gosu testuser bash /tests/runner.sh "$@"')
    expect(TEST_47).toMatch(/^TEST_NAME="test-47-[a-z-]+"$/m)
    expect(TEST_47.match(/^TEST_NAME="([^"]+)"$/m)?.[1]).not.toContain('-fmk-')
    expect(WARM).toContain('[ "$(gosu testuser sh -c \'echo "${HOME}"\')" = /home/testuser ]')
  })

  test("it runs test-47's exact package.json and install, online first, after testuser and the fixture exist", () => {
    const filter = TEST_47.match(/jq -n --arg tgz "file:\$\{EARLIER_TGZ\}" '([^']+)'/)?.[1]
    expect(filter).toBeDefined()
    expect(INSTALL).toBe('bun install --ignore-scripts')
    const userAt = TEMPLATE.indexOf('useradd -m -s /bin/bash testuser')
    const fixtureAt = TEMPLATE.indexOf('cp "${IN}/fixtures/downgrade/claude-slack-channel-bots-${V}.tgz" "$f"')
    expect(userAt).toBeGreaterThan(0)
    expect(fixtureAt).toBeGreaterThan(0)
    expect(WARM_START).toBeGreaterThan(userAt)
    expect(WARM_START).toBeGreaterThan(fixtureAt)
    expect(WARM).toContain(`jq -n --arg tgz "file:\${TGZ}" '${filter}' > "\${W}/\${d}/package.json"`)
    expect(WARM).toContain(`(cd "\${W}/online" && gosu testuser ${INSTALL});`)
  })

  test("testuser's bun then prefers cached metadata of any age, set after the online install and before every offline proof", () => {
    const bunfig = 'printf \'[install]\\nprefer = "offline"\\n\' > /home/testuser/.bunfig.toml;'
    expect(WARM).toContain(bunfig)
    expect(WARM).toContain('chown testuser:testuser /home/testuser/.bunfig.toml;')
    expect(WARM.indexOf('"${W}/online" && gosu')).toBeGreaterThan(0)
    expect(WARM.indexOf(bunfig)).toBeGreaterThan(WARM.indexOf('"${W}/online" && gosu'))
    expect(WARM.indexOf(bunfig)).toBeLessThan(WARM.indexOf('"${W}/offline" && gosu'))
  })

  test("the build fails unless an invalid prefer in testuser's bunfig first fails testuser's install with bun's own error", () => {
    const invalid = 'printf \'[install]\\nprefer = "not-a-prefer-setting"\\n\' > /home/testuser/.bunfig.toml;'
    const probe = `if (cd "\${W}/bunfig" && gosu testuser ${INSTALL} > "\${W}/bunfig.log" 2>&1); then \\\n`
    const real = 'printf \'[install]\\nprefer = "offline"\\n\' > /home/testuser/.bunfig.toml;'
    expect(WARM).toContain('for d in online bunfig offline control blocked; do')
    expect(WARM).toContain(invalid)
    expect(WARM).toContain(
      probe + '        echo "ERROR: bun, run as testuser, installed despite an invalid prefer in /home/testuser/.bunfig.toml: it does not read that file" >&2; exit 1; \\\n' + '    fi;',
    )
    // bun 1.4.2 prints `error: Invalid prefer setting, must be one of online or offline`.
    expect(WARM).toContain('grep -q \'Invalid prefer setting\' "${W}/bunfig.log" \\\n        || {')
    expect(WARM).toContain('echo "bun, run as testuser, reads /home/testuser/.bunfig.toml')
    expect(WARM.indexOf(invalid)).toBeGreaterThan(WARM.indexOf('"${W}/online" && gosu'))
    expect(WARM.indexOf(probe)).toBeGreaterThan(WARM.indexOf(invalid))
    expect(WARM.indexOf(real)).toBeGreaterThan(WARM.indexOf(probe))
    expect(WARM.indexOf('chown testuser:testuser /home/testuser/.bunfig.toml;')).toBeGreaterThan(WARM.indexOf(invalid))
    expect(WARM.indexOf('chown testuser:testuser /home/testuser/.bunfig.toml;')).toBeLessThan(WARM.indexOf(probe))
  })

  test('the build fails unless bun --offline installs it from the cache alone', () => {
    expect(WARM).toContain(
      `(cd "\${W}/offline" && gosu testuser ${INSTALL} --offline) \\\n` +
        '        || { echo "ERROR: bun --offline cannot install the CSCB ${V} downgrade fixture from testuser\'s cache" >&2; exit 1; };',
    )
  })

  test('the build fails unless every proxy at a closed port stops an empty-cache install by a refused connection', () => {
    expect(WARM).toContain(
      'BLOCK="HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 http_proxy=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9 NO_PROXY= no_proxy=";',
    )
    expect(WARM).toContain(
      `if (cd "\${W}/control" && gosu testuser env \${BLOCK} BUN_INSTALL_CACHE_DIR="\${W}/empty-cache" ${INSTALL} > "\${W}/control.log" 2>&1); then \\\n` +
        '        echo "ERROR: bun installed the CSCB ${V} downgrade fixture from an empty cache with every proxy at a closed port: the network block does not hold" >&2; exit 1; \\\n' +
        '    fi;',
    )
    expect(WARM).toContain('grep -q ConnectionRefused "${W}/control.log" \\\n        || {')
  })

  test("the build fails unless test-47's exact install, so blocked, installs the fixture's version with the online lockfile", () => {
    expect(WARM).toContain(
      `(cd "\${W}/blocked" && gosu testuser env \${BLOCK} ${INSTALL}) \\\n` +
        '        || { echo "ERROR: test-47\'s install of the CSCB ${V} downgrade fixture needs the network" >&2; exit 1; };',
    )
    expect(WARM).toContain(
      'for d in online offline blocked; do \\\n' +
        '        test "$(jq -r .version "${W}/${d}/node_modules/claude-slack-channel-bots/package.json")" = "${V}"; \\\n' +
        '    done;',
    )
    expect(WARM).toContain('cmp "${W}/online/bun.lock" "${W}/blocked/bun.lock" \\\n        || {')
    expect(WARM).toContain('RUN set -eu; \\')
    expect(WARM).toContain(
      'echo "CSCB ${V} downgrade fixture: test-47\'s install warmed in testuser\'s bun cache and proved offline (--offline, and with the network blocked)"',
    )
  })
})

// --- entry.sh's gate lines ---

const ENTRY_SH = readFileSync(join(REPO_ROOT, 'scripts', 'ad-gate', 'template', 'entry.sh'), 'utf8')

/** printf as entry.sh uses it: each `%s` or `%d` takes the next argument, `\n` ends the line. */
function printf(format: string, args: readonly string[]): string {
  let next = 0
  return format.replace(/%[sd]/g, () => args[next++]).replace(/\\n$/, '')
}

const SUBJECT = `claude-slack-channel-bots 9.8.7 vs agent-director ${SYNTHETIC_AD_VERSION} (0123456789ab)`

/** One script line as parseRunLog reads it. */
function lineOf(file: string, outcome: ScriptOutcome, seconds: number | null, reason: string | null): ScriptLine[] {
  return [{ file, outcome, seconds, reason }]
}

/**
 * Each gate-line printf format entry.sh holds, as written; what parseRunLog's
 * reading of its line is taken from; and sample arguments, each with that
 * reading.
 */
const ENTRY_FORMATS: readonly (readonly [string, (log: RunLog) => unknown, readonly (readonly [readonly string[], unknown])[]])[] = [
  ['AD-GATE FAIL: setup: %s\\n', (log) => log.verdict, [[['no manifest'], 'setup-failed']]],
  ['AD-GATE-EXPECT %s\\n', (log) => log.expected, [[[f(1)], [f(1)]]]],
  [
    'AD-GATE-SCRIPT %s notrun - %s\\n',
    (log) => log.scripts,
    [
      [[f(3), `dependency:${f(2)}`], lineOf(f(3), 'notrun', null, `dependency:${f(2)}`)],
      [[f(5), 'unsafe-cleanup'], lineOf(f(5), 'notrun', null, 'unsafe-cleanup')],
      [[f(5), 'fail-fast'], lineOf(f(5), 'notrun', null, 'fail-fast')],
    ],
  ],
  ['AD-GATE-SCRIPT %s unfinished -\\n', (log) => log.scripts, [[[f(4)], lineOf(f(4), 'unfinished', null, null)]]],
  [
    'AD-GATE-SCRIPT %s %s %s\\n',
    (log) => log.scripts,
    [
      [[f(1), 'pass', '11.038'], lineOf(f(1), 'pass', 11.038, null)],
      [[f(2), 'fail', '0.017'], lineOf(f(2), 'fail', 0.017, null)],
      [[f(5), 'pass', '-'], lineOf(f(5), 'pass', null, null)],
    ],
  ],
  ['AD-GATE-RUNNER %s\\n', (log) => log.runner, [[['done'], 'done'], [['deadline'], 'deadline'], [['exited'], 'exited']]],
  ['AD-GATE-FILTER %s\\n', (log) => log.filter, [[['pass'], 'pass'], [['fail'], 'fail'], [['skipped'], 'skipped']]],
  [
    'AD-GATE PASS: %s: %d/%d no-model integration scripts passed; permission filter regression %s\\n',
    (log) => log.verdict,
    [
      [[SUBJECT, '3', '3', 'passed'], 'pass'],
      [[SUBJECT, '3', '3', 'skipped (another shard runs it)'], 'pass'],
    ],
  ],
  ['AD-GATE FAIL: %s: %s\\n', (log) => log.verdict, [[[SUBJECT, `1/3 scripts passed; failed: ${f(2)}`], 'fail']]],
]

describe("entry.sh's gate lines", () => {
  test('entry.sh prints gate lines with exactly these printf formats', () => {
    const found = [...ENTRY_SH.matchAll(/printf '(AD-GATE[^']*)'/g)].map((match) => match[1])

    expect([...new Set(found)].sort()).toEqual(ENTRY_FORMATS.map(([format]) => format).sort())
  })

  test.each(ENTRY_FORMATS.flatMap(([format, read, samples]) => samples.map(([args, reading]) => [printf(format, args), format, read, reading] as const)))(
    'parseRunLog reads %s as written',
    (line, format, read, reading) => {
      const verdictLine = format.startsWith('AD-GATE ')
      const log = parseRunLog(verdictLine ? `${line}\n` : `${line}\nAD-GATE PASS: fixture\n`)

      expect(log.problems).toEqual([])
      expect(read(log)).toEqual(reading)
    },
  )

  test("its manifest line is `ad-gate: manifest: <json>`, which the driver compares with the context's manifest", () => {
    expect(ENTRY_SH).toMatch(/^say\(\) \{ printf 'ad-gate: %s\\n' "\$\*"; \}$/m)
    expect(ENTRY_SH).toMatch(/^say "manifest: \$\(jq -c \. "\$\{MANIFEST\}"\)"$/m)
  })

  test("it runs the tag's entrypoint.sh as a background child with shard number 1, then the canary, flags and scripts as separate arguments", () => {
    const launches = ENTRY_SH.split('\n').filter((line) => line.includes('/usr/local/bin/entrypoint.sh'))

    expect(launches).toEqual([
      '/usr/local/bin/entrypoint.sh 1 "${canary}" "${runner_flags[@]}" "${inject_flags[@]}" "${scripts[@]}" &',
    ])
  })
})

// --- The command line, over a fake scheduler ---

/** What a command-line run's fakes read (tests/fixtures/ad-gate/fake-jobsched.ts and fake-prepare.ts). */
interface FakeScenario {
  readonly tagCommit: string
  /** Each script of the fake tag and its `# ci-requires:` words, or null. */
  readonly scripts: Readonly<Record<string, string | null>>
  readonly durations: string
  /** Scripts (test-<n>) each role's jobs fail. */
  readonly fail: { readonly cand: readonly string[]; readonly ref: readonly string[] }
  /** The CSCB release `fail` and `badInputs` apply to; every release when absent. */
  readonly onlyRelease?: string
  /** `jobsched list`'s slots: 6, none active or queued, when absent. */
  readonly slots?: { readonly limit: number; readonly active: number; readonly queued: number }
  /** `jobsched list`'s output, as written, in place of the slots. */
  readonly listOutput?: string
  /** `jobsched list` fails (exit 4). */
  readonly listFails?: boolean
  readonly listFailsAfter?: number
  readonly listOutputAfterSlots?: string
  readonly otherJobs?: readonly { readonly id: string; readonly name: string; readonly bot: string; readonly exclusive: boolean; readonly state: string }[]
  /** The role whose prepared manifest gets a wrong binary sha256. */
  readonly badInputs?: 'cand' | 'ref'
  /** The role whose jobs print a manifest other than their context's. */
  readonly badManifestLine?: 'cand' | 'ref'
  /** The first `jobsched wait` fails. */
  readonly failWaitOnce?: boolean
  /** Limit the interrupted wait to one that includes this role. */
  readonly failWaitRole?: 'cand' | 'ref'
  /** Job names to end on successive successful waits; after these batches, end all requested jobs. */
  readonly waitBatches?: readonly (readonly string[])[]
  /** Unfinished jobs report this state; running by default. */
  readonly pendingState?: 'queued' | 'running'
  /** The role whose jobs' result.json reports an OOM kill. */
  readonly oomKilled?: 'cand' | 'ref'
  /** The role whose jobs keep no result.json. */
  readonly noResult?: 'cand' | 'ref'
  /** The role whose jobs `status` shows under another name. */
  readonly wrongName?: 'cand' | 'ref'
  /** The role whose jobs `status` shows with another context directory. */
  readonly wrongContextDir?: 'cand' | 'ref'
  /** The role whose jobs each have a context hash of their own. */
  readonly contextHashDiffers?: 'cand' | 'ref'
  /** The reference is prepared with another CSCB package than the candidate. */
  readonly refCscbDiffers?: boolean
  /** The manifests' burst_driver, any JSON value (malformed ones too): null when absent; `'absent'` leaves the key out. */
  readonly burstDriver?: unknown
  /** The reference manifest's burst_driver, when it differs from `burstDriver`. */
  readonly refBurstDriver?: unknown
  /** Scratch-only extensions of the inert fakes, staged by buildScratchKit. */
  readonly runnerSource?: string | null
  readonly runnerKind?: 'directory' | 'symlink' | 'unreadable'
  readonly statusCpus?: number
  readonly statusExclusive?: boolean | 'absent'
  /** Omitted override echoes submitted argv; omitted value removes the status field. */
  readonly statusNetwork?: { readonly role: 'cand' | 'ref'; readonly value?: unknown }
}

// Pin both complete implementations independently of the production allowlist.
const SHIPPED_RUNNER_HASH = '1632fab888035df0375b3752ee0abbb3a4af5ada73198735f4d049a6d738a5c1'
const REVIEWED_RUNNER_HASH = 'cee6ffc0c6d73fd2a8e6765e4ad443f73046487391d3051c6013358b462c09a7'
const LEGACY_RUNNER_HASH = '04f2c1dbb2597aa508b9b6a93466a3806f09ae35953a9c8c50e6d7ff77af7942'
const ACK_CAPABLE_RUNNER = readFileSync(join(REPO_ROOT, 'tests/runner.sh'), 'utf8')
// Frozen v0.19.0 runner bytes, also shipped by v0.18.2 and v0.19.1.
// LEGACY_RUNNER_HASH pins their complete SHA-256 (04f2c1db...).
const LEGACY_RUNNER = readFileSync(join(REPO_ROOT, 'tests/fixtures/ad-gate/runner-v0.19.0.sh'), 'utf8')
// v0.19.2 through v0.19.5 extended the frozen runner's exclusive guard to
// Test 31. Recreate those bytes without reading tags or copying a second file.
const SHIPPED_RUNNER = LEGACY_RUNNER
  .replace('exec 9<', "PERFORMANCE_EXCLUSIVE_PATTERN='^test-(31|32)-'\nexec 9<")
  .replaceAll('== test-32-*', '=~ ${PERFORMANCE_EXCLUSIVE_PATTERN}')
const runnerHash = (text: string): string => createHash('sha256').update(text).digest('hex')

/** A fixture mutation must change exactly the reviewed boundary it names. */
function replaceRunnerOnce(source: string, from: string, to: string): string {
  expect(source.split(from)).toHaveLength(2)
  return source.replace(from, () => to)
}

function cleanupAfterMeasurement(source: string): string {
  const start = source.indexOf('    if [[ ${name} =~ ${PERFORMANCE_EXCLUSIVE_PATTERN} ]]; then\n')
  const end = source.indexOf('    write_result_line "${RESULT_WORD_START}', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const block = source.slice(start, end)
  return replaceRunnerOnce(replaceRunnerOnce(source, block, ''), '    ended_us=$(now_us)', `${block}    ended_us=$(now_us)`)
}

const RUNNER_REFUSAL_CASES = ['legacy', 'cleanup-after-measurement', 'cleanup-noop', 'one-byte', 'missing', 'directory', 'symlink'] as const
const isRoot = process.getuid?.() === 0

test('a changed repository runner must be reviewed and its hash added to REVIEWED_TIMING_RUNNER_SHA256', () => {
  const message = 'A changed runner must be reviewed and its hash added to REVIEWED_TIMING_RUNNER_SHA256'
  expect(REVIEWED_TIMING_RUNNER_SHA256, message).toContain(runnerHash(ACK_CAPABLE_RUNNER))
  expect(runnerHash(ACK_CAPABLE_RUNNER), message).toBe(REVIEWED_RUNNER_HASH)
  expect(REVIEWED_TIMING_RUNNER_SHA256).toContain(SHIPPED_RUNNER_HASH)
  expect(REVIEWED_TIMING_RUNNER_SHA256).toHaveLength(2)
  expect(Object.isFrozen(REVIEWED_TIMING_RUNNER_SHA256)).toBe(true)
})

const FIXTURE_DIR = join(import.meta.dir, 'fixtures', 'ad-gate')
const CSCB_VERSION = '9.8.7'
/** A second CSCB release, tagged on the same commit, for the runs gating two releases together. */
const SECOND_CSCB_VERSION = '9.8.6'
const CANDIDATE_VERSION = SYNTHETIC_AD_VERSION
/** The release candidate before CANDIDATE_VERSION. */
const REFERENCE_TAG = `v${SYNTHETIC_AD_RC_VERSION}`

/**
 * The fake tag: three units the gate runs (test-2 and test-3, test-5, test-6),
 * so three shards, the filter going to test-2/test-3's; and test-13 and a
 * `-fmk-real-` script, which it never runs.
 */
const CLI_SCRIPTS: Readonly<Record<string, string | null>> = {
  'test-1-install-startup.sh': null,
  'test-2-first.sh': null,
  'test-3-second.sh': 'test-2',
  'test-5-alpha.sh': null,
  'test-6-beta.sh': null,
  'test-13-switch-over.sh': null,
  'test-32-fmk-real-order.sh': null,
}
const CLI_DURATIONS = durationsText([[1, 10], [2, 5], [3, 5], [5, 100], [6, 50]])

/**
 * A context with six units, so the shard count the slots choose shows in the
 * plan; its scripts plan 260 s in all, test-1 counted once.
 */
const SLOT_SCRIPTS: Readonly<Record<string, string | null>> = { ...CLI_SCRIPTS, 'test-7-gamma.sh': null, 'test-8-delta.sh': null, 'test-9-epsilon.sh': null }
const SLOT_DURATIONS = durationsText([[1, 10], [2, 5], [3, 5], [5, 100], [6, 50], [7, 40], [8, 30], [9, 20]])
const SLOT_WORK_SECONDS = 260

/** The fake tag with a burst-driver script of its own unit (b.ya4). */
const BURST_CLI_SCRIPTS: Readonly<Record<string, string | null>> = { ...CLI_SCRIPTS, [THREAD_BURST]: null }
const BURST_CLI_DURATIONS = durationsText([[1, 10], [2, 5], [3, 5], [5, 100], [6, 50], [44, 30]])

/** One timing batch (two bursts then ACK), plus three ordinary units. */
const ISOLATION_SCRIPTS: Readonly<Record<string, string | null>> = { ...BURST_CLI_SCRIPTS, [MEMBERSHIP_LOAD]: null, [ACK]: null }
const ISOLATION_DURATIONS = durationsText([[1, 10], [2, 5], [3, 5], [5, 100], [6, 50], [31, 5], [44, 300], [51, 200]])

/** Three independent workload classes; the online unit has a transitive prerequisite. */
const NETWORK_CLI_SCRIPTS = { ...ISOLATION_SCRIPTS, [f(20)]: 'test-3', [DELIVERY_UPGRADE]: null }
const NETWORK_CLI_DURATIONS = durationsText([[1, 10], [2, 5], [3, 5], [5, 100], [6, 50], [20, 600], [31, 5], [44, 300], [51, 200], [75, 300]])
const NETWORK_STATUS_CASES = (['cand', 'ref'] as const).flatMap(role => [
  { name: `network-${role}-mismatch`, role, value: 'off', reported: 'off' },
  { name: `network-${role}-absent`, role, value: undefined, reported: 'unknown' },
  { name: `network-${role}-invalid-string`, role, value: 'RAW_INVALID_NETWORK_SENTINEL', reported: 'unknown' },
  { name: `network-${role}-invalid-object`, role, value: { raw: 'RAW_INVALID_NETWORK_SENTINEL' }, reported: 'unknown' },
] as const)
const NETWORK_RESUME_CASES: readonly {
  name: string; role: 'candidate' | 'reference'; submitted: boolean; invalidNetwork?: 'maybe' | null
}[] = (['candidate', 'reference'] as const).flatMap(role => [
  ...[false, true].map(submitted => ({ name: `network-old-${role}-${submitted ? 'submitted' : 'unsubmitted'}`, role, submitted })),
  ...(['maybe', null] as const).map(invalidNetwork => ({ name: `network-invalid-${role}-${invalidNetwork ?? 'null'}`, role, submitted: false, invalidNetwork })),
])

/** Independent arithmetic over our fixture table, without planner helpers. */
function isolationWork() {
  const durations = new Map(ISOLATION_DURATIONS.split('\n').flatMap(line => {
    const match = /^test-([0-9]+)\t([0-9]+)$/.exec(line)
    return match === null ? [] : [[Number(match[1]), Number(match[2])] as const]
  }))
  const sum = (numbers: readonly number[]): number => numbers.reduce((total, number) => total + durations.get(number)!, 0)
  return { bootstrap: sum([1]), ordinary: sum([2, 3, 5, 6]), timing: sum([1, 31, 44, 51]) }
}

describe('AD serialized timing estimate floor (CR-2)', () => {
  test.each([0, 1, 2, 4, 6, 12])('%d free slots never divide away timing work across releases', free => {
    const work = isolationWork()
    const releases = [{ ordinarySeconds: work.ordinary, timingSeconds: work.timing }, { ordinarySeconds: work.ordinary, timingSeconds: work.timing }]
    const estimate = fastestShardCount(free, 2, releases)
    expect(estimate.seconds).toBeGreaterThanOrEqual(2 * work.timing)
    if (free <= 1) expect(estimate.seconds).toBe(2 * (work.timing + work.ordinary))
  })
})

const BURST_RESUME_CASES = (['cand', 'ref'] as const).flatMap((role) =>
  (['queued', 'running'] as const).map((pendingState) => ({ role, pendingState, name: `burst-resume-${role}-${pendingState}` })),
)

/** Manifest burst_driver values readManifest refuses, by scenario name (b.ya4); `'absent'` leaves the key out. */
const MALFORMED_BURST_DRIVERS: readonly (readonly [string, unknown])[] = [
  ['burst-driver-absent', 'absent'],
  ['burst-driver-cpus-zero', { cpus: 0, pattern: BURST_DRIVER_SCRIPTS.source }],
  ['burst-driver-cpus-negative', { cpus: -4, pattern: BURST_DRIVER_SCRIPTS.source }],
  ['burst-driver-cpus-fraction', { cpus: 2.5, pattern: BURST_DRIVER_SCRIPTS.source }],
  ['burst-driver-cpus-string', { cpus: '4', pattern: BURST_DRIVER_SCRIPTS.source }],
  ['burst-driver-cpus-missing', { pattern: BURST_DRIVER_SCRIPTS.source }],
  ['burst-driver-pattern-missing', { cpus: 4 }],
  ['burst-driver-pattern-number', { cpus: 4, pattern: 4 }],
  ['burst-driver-pattern-null', { cpus: 4, pattern: null }],
  ['burst-driver-array', [4, BURST_DRIVER_SCRIPTS.source]],
  ['burst-driver-number', 4],
  ['burst-driver-string', '4'],
  ['burst-driver-empty-object', {}],
]

/** A fake tag script's text, as fake-prepare.ts writes it into a context: the tag and the context agree. */
function tagScriptText(requires: string | null): string {
  return ['#!/usr/bin/env bash', '# fixture integration script', ...(requires === null ? [] : [`# ci-requires: ${requires}`]), 'exit 0', ''].join('\n')
}

/** What the kit loads at run time, copied into the scratch repository; prepare.sh is the fake's. */
const APT_HELPER = 'docker/ubuntu-apt-install.sh'
const APT_CONTEXT_HELPER = 'ubuntu-apt-install.sh'
const HELPER_RESUME_CASES = (['candidate', 'reference'] as const).flatMap(role =>
  (['missing', 'changed'] as const).flatMap(kind =>
    ([false, true] as const).map(submitted => ({ role, kind, submitted, name: `resume-apt-${role}-${kind}-${submitted ? 'submitted' : 'unsubmitted'}` }))))

const KIT_COPY = [
  APT_HELPER, 'scripts/ad-gate/ad-gate.ts', 'scripts/ad-gate/template', 'scripts/ci-run.ts', 'scripts/lib/ad-latest.ts',
  'scripts/codex-login.ts', 'scripts/codex-auth-evidence.ts', 'scripts/non-reclaimable-memory.ts', 'scripts/safe-docker-inspect.ts',
  'src/codex-config-keys.ts', 'ci-live/lib/codex-auth.ts', 'ci-live/lib/codex-login-bridge.ts', 'ci-live/lib/redact.ts', 'ci-live/lib/strict-names.ts',
  'ci-live/lib/release-pair.ts', 'ci-live/lib/retained-pack.ts', 'ci-live/lib/guided-files.ts',
]

/**
 * One command-line run's limit. A run with a reference launches about 25
 * processes (Bun on the driver, git, bash and Bun for each fake call): about
 * 1 s on a host where a launch costs ~30 ms, more with the runs sharing the CPU.
 * The whole shared hook measured 0.3 s on the development host.
 */
const CLI_RUN_LIMIT_MS = 30_000

/**
 * Backstop for the shared hook: it builds the scratch repository and runs
 * every command-line case concurrently, the resumed ones twice in turn.
 * Above twice `CLI_RUN_LIMIT_MS`, so a stuck run is killed and fails its own
 * test's assertions first.
 */
const CLI_SETUP_TIMEOUT_MS = 75_000

interface CliRun {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly out: string
  /** Every fake `jobsched` call's arguments, in order. */
  readonly calls: readonly (readonly string[])[]
  /** Every fake prepare.sh call's role, in order. */
  readonly prepared: readonly string[]
  /** Scheduler lifecycle facts, including ends before a resumed invocation. */
  readonly events: readonly SchedulerEvent[]
  readonly npmCalls: readonly (readonly string[])[]
}

interface SchedulerEvent {
  readonly event: 'submit' | 'end'
  readonly id: string
  readonly name: string
  readonly scripts: readonly string[]
}

let root = ''
let repo = ''
let home = ''
let jobsched = ''
let dist = ''
/** A candidate dist holding no install.sh. */
let bareDist = ''

/** `git` in the scratch repository's environment; its stdout. */
function git(args: readonly string[]): string {
  const result = Bun.spawnSync([join(resolveToolDir('git') ?? '', 'git'), ...args], {
    env: hostSafeChildEnv(home, { tools: ['git'], extras: { GIT_CONFIG_NOSYSTEM: '1' } }),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`)
  return result.stdout.toString().trim()
}

/** A shell word for the wrappers the setup writes. */
function quoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`
}

/**
 * Builds the scratch repository: the kit copy with a fake prepare.sh and the
 * fake tag's tests/integration and duration table, the CSCB tag and the
 * reference tag; the fake jobsched; and two candidate dists, one without
 * install.sh. Returns the CSCB tag's commit.
 */
function buildScratchKit(): string {
  root = mkdtempSync(join(tmpdir(), 'ad-gate-cli-'))
  home = join(root, 'home')
  repo = join(root, 'repo')
  dist = join(root, 'dist')
  bareDist = join(root, 'bare-dist')
  jobsched = join(root, 'bin', 'jobsched')
  for (const dir of [home, dist, bareDist, join(root, 'bin'), join(repo, 'tests', 'integration')]) mkdirSync(dir, { recursive: true })
  for (const path of KIT_COPY) cpSync(join(REPO_ROOT, path), join(repo, path), { recursive: true })
  // Preflight resolves --only against git before prepare. The archive must
  // include timing selectors too, even when a scenario prepares fewer files.
  for (const [fileName, requires] of Object.entries({ ...SLOT_SCRIPTS, ...NETWORK_CLI_SCRIPTS })) writeFileSync(join(repo, 'tests', 'integration', fileName), tagScriptText(requires))
  writeFileSync(join(repo, 'tests', 'runner.sh'), ACK_CAPABLE_RUNNER)
  writeFileSync(join(repo, 'tests', 'ci-durations.tsv'), CLI_DURATIONS)
  // Extend inert fakes on scratch copies only; other writers own the shared fixtures.
  const prepareSource = readFileSync(join(FIXTURE_DIR, 'fake-prepare.ts'), 'utf8')
  const runnerSeam = "const burstDriver = role === 'ref'"
  expect(prepareSource.split(runnerSeam)).toHaveLength(2)
  writeFileSync(join(root, 'fake-prepare.ts'), prepareSource.replace(runnerSeam, () => `
const runnerFixture = scenario as Scenario & {runnerSource?: string | null; runnerKind?: string}
const runnerPath = join(inputs, 'cscb-src', 'tests', 'runner.sh')
const runnerText = runnerFixture.runnerSource ?? ${JSON.stringify(ACK_CAPABLE_RUNNER)}
if (runnerFixture.runnerKind === 'directory') mkdirSync(runnerPath)
else if (runnerFixture.runnerKind === 'symlink') {
  put(join('cscb-src', 'tests', 'reviewed-runner.sh'), runnerText)
  symlinkSync('reviewed-runner.sh', runnerPath)
} else if (runnerFixture.runnerSource !== null) {
  put(join('cscb-src', 'tests', 'runner.sh'), runnerText)
  if (runnerFixture.runnerKind === 'unreadable') chmodSync(runnerPath, 0)
}
${runnerSeam}`)
    .replace("import { appendFileSync,", 'import { chmodSync, symlinkSync, appendFileSync,'))
  let schedulerSource = readFileSync(join(FIXTURE_DIR, 'fake-jobsched.ts'), 'utf8')
  for (const [from, to] of [
    ["  readonly pendingState?: 'queued' | 'running'", "  readonly statusExclusive?: boolean | 'absent'\n  readonly statusCpus?: number\n  readonly statusNetwork?: {role: Role; value?: unknown}\n  readonly pendingState?: 'queued' | 'running'"],
    ['  readonly cgroups: string', '  readonly cgroups: string\n  readonly exclusive: boolean\n  readonly network?: string'],
    ['    scripts,\n  }', "    scripts,\n    exclusive: options.includes('--exclusive'),\n    network: optionValues(options, '--network')[0],\n  }"],
    ['      cpus: job.cpus,', "      ...(scenario.statusExclusive === 'absent' ? {} : {exclusive: scenario.statusExclusive ?? job.exclusive}),\n      network: scenario.statusNetwork?.role === job.role ? scenario.statusNetwork.value : job.network,\n      cpus: scenario.statusCpus ?? job.cpus,"],
  ]) {
    expect(schedulerSource.split(from)).toHaveLength(2)
    schedulerSource = schedulerSource.replace(from, to)
  }
  const roleSeam = '  const env = new Map'
  expect(schedulerSource.split(roleSeam)).toHaveLength(2)
  schedulerSource = schedulerSource.replace(roleSeam, `  // Stop after the real driver prepared a context, before any fake job exists.
  if ((scenario as Scenario & {stopBeforeRoleSubmit?: Role}).stopBeforeRoleSubmit === role) process.exit(3)
${roleSeam}`)
  writeFileSync(join(root, 'fake-jobsched.ts'), schedulerSource)
  writeFileSync(join(repo, 'scripts', 'ad-gate', 'prepare.sh'), `#!/usr/bin/env bash\nexec ${quoted(process.execPath)} ${quoted(join(root, 'fake-prepare.ts'))} "$@"\n`)
  writeFileSync(jobsched, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(join(root, 'fake-jobsched.ts'))} "$@"\n`)
  chmodSync(jobsched, 0o755)
  writeFileSync(join(root, 'fake-npm.ts'), `
import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const args = process.argv.slice(2)
appendFileSync(join(dirname(process.env.AD_GATE_FAKE_SCENARIO!), 'npm-calls.jsonl'), JSON.stringify(args) + '\\n')
if (JSON.stringify(args) !== JSON.stringify(['view', 'claude-slack-channel-bots@latest', 'version'])) process.exit(64)
process.stdout.write(${JSON.stringify(CSCB_VERSION + '\n')})
`)
  writeFileSync(join(root, 'bin/npm'), `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(join(root, 'fake-npm.ts'))} "$@"\n`)
  chmodSync(join(root, 'bin/npm'), 0o755)
  writeFileSync(join(dist, 'install.sh'), 'fixture installer (never run)\n')
  git(['init', '-q', repo])
  git(['-C', repo, 'add', '-A'])
  git(['-C', repo, '-c', 'user.name=ad-gate test', '-c', 'user.email=ad-gate-test@example.invalid', 'commit', '-q', '-m', 'kit\n\nCo-authored-by: Codex <noreply@openai.com>'])
  git(['-C', repo, 'tag', `v${CSCB_VERSION}`])
  git(['-C', repo, 'tag', `v${SECOND_CSCB_VERSION}`])
  git(['-C', repo, 'tag', REFERENCE_TAG])
  return git(['-C', repo, 'rev-parse', `v${CSCB_VERSION}^{commit}`])
}

/** The gate's arguments for a run writing to `out` with the candidate in `candidateDist`, then `extra`. */
function gateArgs(out: string, extra: readonly string[], candidateDist: string, latest: boolean): string[] {
  return [
    '--candidate-dist', candidateDist, '--candidate-version', CANDIDATE_VERSION, '--reference-tag', REFERENCE_TAG,
    ...(latest ? [] : ['--cscb-version', CSCB_VERSION]), '--channel', 'C0FAKE00001', '--out', out, '--ad-repo', repo, '--jobsched', jobsched,
    ...extra,
  ]
}

function jsonLines<T>(path: string): T[] {
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as T) : []
}

/** After a kill, how long to wait for the run's output: a child it left behind can hold the pipes open. */
const KILLED_OUTPUT_GRACE_MS = 1_000

/**
 * Runs the driver once in `dir` (its scenario beside its `out`). The runs
 * share the scratch repository, so its git commands take no optional lock.
 */
async function runGate(dir: string, extra: readonly string[], candidateDist: string = dist, latest = false): Promise<CliRun> {
  const out = join(dir, 'out')
  const child = Bun.spawn([process.execPath, join(repo, 'scripts', 'ad-gate', 'ad-gate.ts'), ...gateArgs(out, extra, candidateDist, latest)], {
    env: hostSafeChildEnv(home, {
      tools: ['git', 'bash'],
      pathDirs: [join(root, 'bin')],
      extras: { AD_GATE_FAKE_SCENARIO: join(dir, 'scenario.json'), BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' },
    }),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: CLI_RUN_LIMIT_MS,
    killSignal: 'SIGKILL',
  })
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  const code = await child.exited
  const [stdout, stderr] =
    child.signalCode === null ? await output : await Promise.race([output, Bun.sleep(KILLED_OUTPUT_GRACE_MS).then((): [string, string] => ['', `killed by ${child.signalCode}`])])
  return {
    code,
    stdout,
    stderr,
    out,
    calls: jsonLines<string[]>(join(dir, 'jobsched-calls.jsonl')),
    prepared: jsonLines<{ role: string }>(join(dir, 'prepare-calls.jsonl')).map((call) => call.role),
    events: jsonLines<SchedulerEvent>(join(dir, 'jobsched-events.jsonl')),
    npmCalls: jsonLines<string[]>(join(dir, 'npm-calls.jsonl')),
  }
}

/** A run directory with its scenario: every script passes unless `scenario` says otherwise. */
function scenarioDir(name: string, scenario: Partial<FakeScenario>, tagCommit: string): string {
  const dir = join(root, 'runs', name)
  mkdirSync(dir, { recursive: true })
  const full: FakeScenario = { tagCommit, scripts: CLI_SCRIPTS, durations: CLI_DURATIONS, fail: { cand: [], ref: [] }, ...scenario }
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify(full))
  return dir
}

/** The submit calls' `--name`s, in order. */
function submittedNames(run: CliRun): string[] {
  return run.calls.filter((call) => call[0] === 'submit').map((call) => call[call.indexOf('--name') + 1])
}

/** The submit call for a job name. */
function submitCall(run: CliRun, name: string): readonly string[] {
  return run.calls.find((call) => call[0] === 'submit' && call[call.indexOf('--name') + 1] === name)!
}

/** Independent known burst scripts, rather than resource flags or the production classifier. */
function hasIsolationBurst(scripts: readonly string[]): boolean {
  return scripts.some(isTiming)
}

function isBurstSubmit(call: readonly string[]): boolean {
  return call[0] === 'submit' && hasIsolationBurst(call.slice(call.indexOf('--') + 1))
}

/** A submitted job stays active until the scheduler actually ends it, even across failed waits. */
function expectBurstIsolation(run: CliRun, role?: 'ref'): void {
  const active = new Map<string, string>()
  for (const event of run.events.filter((event) => hasIsolationBurst(event.scripts) && (role === undefined || event.name.includes(`-${role}-`)))) {
    if (event.event === 'submit') {
      expect([...active.values()], `burst ${event.name} submitted before earlier burst jobs ended`).toEqual([])
      active.set(event.id, event.name)
    } else {
      expect(active.get(event.id)).toBe(event.name)
      active.delete(event.id)
    }
  }
  expect([...active.values()]).toEqual([])
}

interface ReleaseVerdict {
  readonly outcome: string
  readonly release: boolean
  readonly kit: { readonly revision: string; readonly dirty: boolean; readonly files: Readonly<Record<string, string>> } | null
  readonly reference: { readonly ran: boolean }
  readonly verdict: GateVerdict
  readonly jobs: Readonly<Record<'candidate' | 'reference', readonly {
    readonly shard: number; readonly jobId: string; readonly scripts: readonly string[]
    readonly plannedNetwork: 'on' | 'off'; readonly network: 'on' | 'off' | null
    readonly cpus: number; readonly cgroups: string; readonly exclusive: boolean
  }[]>>
}

function releaseVerdict(run: CliRun, cscbVersion: string = CSCB_VERSION): ReleaseVerdict {
  return JSON.parse(readFileSync(join(run.out, `cscb-${cscbVersion}`, 'verdict.json'), 'utf8')) as ReleaseVerdict
}

/** The fields of a run's state.json these tests read. */
interface RecordedState {
  readonly shardChoice: ShardChoice | null
  readonly versions: Readonly<Record<string, { readonly candidate: { readonly plan: ShardPlan; readonly jobs: Readonly<Record<string, string>> }; readonly reference: { readonly plan: ShardPlan; readonly jobs: Readonly<Record<string, string>> } | null }>>
}

function stateOf(run: CliRun): RecordedState {
  return JSON.parse(readFileSync(join(run.out, 'state.json'), 'utf8')) as RecordedState
}

/** The driver's one slot reading. */
const LIST_CALL = ['list', '--json', '--limit', '1']

/** How many times a run read the slots. */
function listCalls(run: CliRun): number {
  return run.calls.filter((call) => call[0] === 'list').length
}

/** The job IDs a `wait` call names. */
function waitedIds(call: readonly string[]): string[] {
  return call.filter((arg) => /^j[0-9]{14}-[0-9a-f]{6}$/.test(arg))
}

function kinds(v: GateVerdict): string[] {
  return v.reasons.map((reason) => reason.kind)
}

/** Asserts `v` holds a reason of `kind` whose detail matches `detail`. */
function expectDetail(v: GateVerdict, kind: string, detail: RegExp): void {
  expect(v.reasons.filter((reason) => reason.kind === kind).map((reason) => reason.detail)).toEqual(expect.arrayContaining([expect.stringMatching(detail)]))
}

/**
 * Asserts a run stopped with the line `ad-gate: <message>` (exit 2, no kit-bug
 * line) before preparing anything or calling the scheduler; a message ending
 * in `: ` stands for that text followed by a reason.
 */
function expectRefusedUpFront(run: CliRun, message: string): void {
  const line = `ad-gate: ${message}`
  const lines = run.stderr.split('\n')

  expect([run.code, run.prepared, run.calls]).toEqual([2, [], []])
  expect(message.endsWith(': ') ? lines.filter((each) => each.startsWith(line) && each.length > line.length) : lines.filter((each) => each === line)).toHaveLength(1)
  expect(run.stderr).not.toContain('(unexpected error)')
}

const CAND_NAMES = ['adg-9.8.7-cand-s1', 'adg-9.8.7-cand-s2', 'adg-9.8.7-cand-s3']

/** A run's state.json path, which the resumed-state cases write before the run. */
function statePath(name: string): string {
  return join(root, 'runs', name, 'out', 'state.json')
}

/** A run's candidate context. */
function candidateContext(name: string): string {
  return join(root, 'runs', name, 'out', `cscb-${CSCB_VERSION}`, 'candidate', 'context')
}

/** The not-runnable reason the driver gives for test-13 and `-fmk-real-` scripts. */
const NOT_RUNNABLE = 'cannot run in the gate: -fmk-real- scripts need a model and test-13 is excluded from this gate'

describe('the command line over a fake scheduler', () => {
  const runs: Record<string, CliRun> = {}
  const runnerFixtures = new Map<string, Partial<FakeScenario>>()
  const oldNetworkPlans = new Map<string, ShardPlan>()
  const oldNetworkPlanFiles = new Map<string, string>()
  const oldNetworkStateFiles = new Map<string, string>()
  let tagCommit = ''

  beforeAll(async () => {
    expect(runnerHash(ACK_CAPABLE_RUNNER)).toBe(REVIEWED_RUNNER_HASH)
    expect(runnerHash(SHIPPED_RUNNER)).toBe(SHIPPED_RUNNER_HASH)
    expect(runnerHash(LEGACY_RUNNER)).toBe(LEGACY_RUNNER_HASH)
    runnerFixtures.set('legacy', { runnerSource: LEGACY_RUNNER })
    runnerFixtures.set('cleanup-after-measurement', { runnerSource: cleanupAfterMeasurement(ACK_CAPABLE_RUNNER) })
    runnerFixtures.set('cleanup-noop', { runnerSource: replaceRunnerOnce(ACK_CAPABLE_RUNNER, 'verified_cleanup() {\n', 'verified_cleanup() {\n    return 0\n') })
    runnerFixtures.set('one-byte', { runnerSource: ACK_CAPABLE_RUNNER + '\n' })
    runnerFixtures.set('missing', { runnerSource: null })
    for (const runnerKind of ['directory', 'symlink', 'unreadable'] as const) runnerFixtures.set(runnerKind, { runnerKind })
    tagCommit = buildScratchKit()
    const twice = async (name: string, scenario: Partial<FakeScenario>, extra: readonly string[] = []): Promise<void> => {
      const dir = scenarioDir(name, scenario, tagCommit)
      runs[name] = await runGate(dir, extra)
      runs[`${name}-resumed`] = await runGate(dir, [...extra, '--resume'])
    }
    /** A finished run, then `edit` on its candidate context, then the run resumed. */
    const resumedAfter = async (name: string, edit: (context: string) => void): Promise<void> => {
      const dir = scenarioDir(name, {}, tagCommit)
      runs[name] = await runGate(dir, [])
      edit(candidateContext(name))
      runs[`${name}-resumed`] = await runGate(dir, ['--resume'])
    }
    /** One run; `before` gets its `--out` path first. */
    const once = async (
      name: string,
      scenario: Partial<FakeScenario>,
      extra: readonly string[] = [],
      setup: { readonly before?: (out: string) => void; readonly dist?: string; readonly latest?: boolean } = {},
    ): Promise<void> => {
      const dir = scenarioDir(name, scenario, tagCommit)
      setup.before?.(join(dir, 'out'))
      runs[name] = await runGate(dir, extra, setup.dist, setup.latest)
    }
    /** A `--resume` run over a state.json holding `text`. */
    const resumedState = (name: string, text: string): Promise<void> =>
      once(name, {}, ['--resume'], {
        before: (out) => {
          mkdirSync(out, { recursive: true })
          writeFileSync(join(out, 'state.json'), text)
        },
      })
    /** A run, then the fake's slots changed to `slotsAfter`, then the run resumed. */
    const resumedWithSlots = async (name: string, scenario: Partial<FakeScenario>, slotsAfter: FakeScenario['slots']): Promise<void> => {
      const dir = scenarioDir(name, scenario, tagCommit)
      runs[name] = await runGate(dir, [])
      scenarioDir(name, { ...scenario, slots: slotsAfter }, tagCommit)
      runs[`${name}-resumed`] = await runGate(dir, ['--resume'])
    }
    /** A dry run, then the real run with `--resume`. */
    const dryRunThenResumed = async (name: string): Promise<void> => {
      const dir = scenarioDir(name, {}, tagCommit)
      runs[name] = await runGate(dir, ['--dry-run'])
      runs[`${name}-resumed`] = await runGate(dir, ['--resume'])
    }
    const resumedHelper = async ({ role, kind, submitted, name }: typeof HELPER_RESUME_CASES[number]): Promise<void> => {
      const stopRole = role === 'candidate' ? 'cand' : 'ref'
      const scenario = { fail: { cand: ['test-5'], ref: ['test-5'] }, ...(!submitted ? { stopBeforeRoleSubmit: stopRole } : {}) }
      const dir = scenarioDir(name, scenario, tagCommit)
      runs[name] = await runGate(dir, [])
      const helper = join(runs[name].out, `cscb-${CSCB_VERSION}`, role, 'context', APT_CONTEXT_HELPER)
      if (kind === 'missing') rmSync(helper, { force: true })
      else writeFileSync(helper, '# stale helper must not be submitted\n')
      scenarioDir(name, { fail: scenario.fail }, tagCommit)
      runs[`${name}-resumed`] = await runGate(dir, ['--resume'])
    }
    const slotScenario = { scripts: SLOT_SCRIPTS, durations: SLOT_DURATIONS }
    const isolationScenario = { scripts: ISOLATION_SCRIPTS, durations: ISOLATION_DURATIONS, burstDriver: BURST_V0191, waitBatches: [] }
    const networkScenario = { scripts: NETWORK_CLI_SCRIPTS, durations: NETWORK_CLI_DURATIONS, burstDriver: BURST_V0191 }
    const sharedNetworkFailure = { cand: ['test-20', 'test-75'], ref: ['test-20', 'test-75'] }
    const resumedOldNetwork = async ({ name, role, submitted, invalidNetwork }: typeof NETWORK_RESUME_CASES[number]): Promise<void> => {
      // Include all three classes in the reference too: invalidating one shard
      // must leave valid siblings, rather than a single-shard special case.
      const failed = ['test-5', 'test-20', 'test-31', 'test-75']
      const scenario = { ...networkScenario, fail: { cand: failed, ref: failed } }
      const dir = scenarioDir(name, { ...scenario, ...(!submitted ? { stopBeforeRoleSubmit: role === 'candidate' ? 'cand' : 'ref' } : {}) }, tagCommit)
      runs[name] = await runGate(dir, ['--shards', '4'])
      expect(existsSync(statePath(name)), `initial ${name}: ${JSON.stringify(runs[name])}`).toBe(true)
      const state = JSON.parse(readFileSync(statePath(name), 'utf8'))
      const recorded = state.versions[CSCB_VERSION][role]
      expect(Object.keys(recorded.jobs).length > 0).toBe(submitted)
      if (invalidNetwork === undefined) {
        for (const shard of recorded.plan.shards) delete shard.network
      } else {
        expect(recorded.plan.shards.length).toBeGreaterThan(1)
        const networks = recorded.plan.shards.map((shard: PlannedShard) => networkOf(shard))
        expect(networks.every((network: unknown) => network === 'on' || network === 'off')).toBe(true)
        recorded.plan.shards[1].network = invalidNetwork
        expect(recorded.plan.shards.map((shard: PlannedShard) => networkOf(shard))).toEqual(networks.map((network: unknown, index: number) => index === 1 ? invalidNetwork : network))
      }
      oldNetworkPlans.set(name, recorded.plan)
      const planPath = join(runs[name].out, `cscb-${CSCB_VERSION}`, role, 'plan.json')
      oldNetworkPlanFiles.set(name, readFileSync(planPath, 'utf8'))
      const stateText = JSON.stringify(state)
      oldNetworkStateFiles.set(name, stateText)
      writeFileSync(statePath(name), stateText)
      scenarioDir(name, scenario, tagCommit)
      runs[`${name}-resumed`] = await runGate(dir, ['--shards', '4', '--resume'])
    }
    const otherExclusive = { id: 'j20261216070344-573cb7', name: 'sched-lanes-other-bursts', bot: 'horde_dev_claude_slack_channel_bots', exclusive: true, state: 'queued' }
    const secondExclusive = { ...otherExclusive, id: 'j20261216082242-fb7193', name: 'ad-gate-other-timing', state: 'building' }
    const twoReleases = ['--cscb-version', SECOND_CSCB_VERSION]
    await Promise.all([
      once('network-match', networkScenario, ['--shards', '4']),
      once('network-shared', { ...networkScenario, fail: sharedNetworkFailure }, ['--shards', '4']),
      ...NETWORK_STATUS_CASES.map(({ name, role, value }) => once(name, {
        ...networkScenario, fail: sharedNetworkFailure, statusNetwork: { role, value },
      }, ['--only', 'test-20', '--only', 'test-75', '--shards', '1'])),
      once('network-offline-mismatch', { statusNetwork: { role: 'cand', value: 'on' } }, ['--only', 'test-5', '--shards', '1']),
      ...NETWORK_RESUME_CASES.map(resumedOldNetwork),
      twice('network-valid-resume', { ...networkScenario, waitBatches: [], failWaitOnce: true }, ['--shards', '4']),
      once('network-estimate-mixed', networkScenario),
      once('network-estimate-two-releases', { ...networkScenario, slots: { limit: 4, active: 0, queued: 0 } }, twoReleases),
      once('network-estimate-one-slot', { ...networkScenario, slots: { limit: 1, active: 0, queued: 0 } }),
      once('network-estimate-no-timing', networkScenario, ['--only', 'test-5', '--only', 'test-20', '--only', 'test-75']),
      once('network-estimate-only-online', networkScenario, ['--only', 'test-20', '--only', 'test-75']),
      ...HELPER_RESUME_CASES.map(resumedHelper),
      // The shard count from the free slots (engineer fix round 3).
      once('slot-choice', { ...slotScenario, slots: { limit: 6, active: 1, queued: 0 } }),
      once('shards-option', {}, ['--shards', '2']),
      resumedWithSlots('resume-slots', { ...slotScenario, slots: { limit: 6, active: 0, queued: 2 }, failWaitOnce: true }, { limit: 12, active: 0, queued: 0 }),
      dryRunThenResumed('dry-run-then-resume'),
      once('list-bad-count', { listOutput: '{"summary": {"active_slots_limit": 6, "active_slots_used": -1, "queued": 0}, "jobs": []}' }),
      once('list-no-summary', { listOutput: '{"jobs": []}' }),
      once('list-not-json', { listOutput: 'jobs: none' }),
      once('list-not-object', { listOutput: '[]' }),
      once('list-fails', { listFails: true }),
      // Releases submitted together.
      once('two-releases', isolationScenario, twoReleases),
      once('two-releases-one-reference', { fail: { cand: ['test-5'], ref: ['test-5'] }, onlyRelease: SECOND_CSCB_VERSION }, twoReleases),
      once('two-releases-staged-reference', {
        fail: { cand: ['test-5'], ref: ['test-5'] },
        onlyRelease: CSCB_VERSION,
        waitBatches: [CAND_NAMES, [`adg-${CSCB_VERSION}-ref-s1`, ...[1, 2, 3].map((k) => `adg-${SECOND_CSCB_VERSION}-cand-s${k}`)]],
      }, twoReleases),
      once('two-releases-bad-inputs', { badInputs: 'cand', onlyRelease: SECOND_CSCB_VERSION }, twoReleases),
      // Wrong evidence (review round 2, finding 3).
      once('oom-killed', { oomKilled: 'cand' }),
      once('no-result', { noResult: 'cand' }),
      once('wrong-name', { wrongName: 'cand' }),
      once('wrong-context-dir', { wrongContextDir: 'cand' }),
      once('context-hash-differs', { contextHashDiffers: 'cand' }),
      once('reference-cscb-differs', { fail: { cand: ['test-5'], ref: ['test-5'] }, refCscbDiffers: true }),
      once('only-fail', { fail: { cand: ['test-5'], ref: [] } }, ['--only', 'test-5']),
      once('duration-notes', { durations: durationsText([[1, 10], [2, 5], [3, 5], [6, 50]], ['test-5\tabc']) }, ['--dry-run']),
      resumedAfter('resume-template-edit', (context) => appendFileSync(join(context, 'Dockerfile'), '# edited after the jobs were submitted\n')),
      resumedAfter('resume-plan-change', (context) =>
        writeFileSync(join(context, 'inputs', 'cscb-src', 'tests', 'ci-durations.tsv'), durationsText([[1, 10], [2, 5], [3, 5], [5, 7], [6, 50]])),
      ),
      // Input checked before prepare (engineer fix round 2, finding 4).
      once('missing-durations', {}, ['--durations', join(root, 'no-such-durations.tsv')]),
      resumedState('state-not-json', '{'),
      resumedState('state-not-object', '[]\n'),
      resumedState('state-wrong-shape', '{"options": 1}\n'),
      once('out-is-file', {}, [], { before: (out) => writeFileSync(out, 'not a directory\n') }),
      once('unknown-cscb-tag', {}, ['--cscb-version', '1.2.3']),
      once('missing-install-sh', {}, ['--candidate-install-sh', join(root, 'no-such-install.sh')]),
      once('commit-without-installer', {}, ['--candidate-commit', tagCommit], { dist: bareDist }),
      once('only-unknown', {}, ['--only', 'test-99']),
      once('only-test-13', {}, ['--only', 'test-13']),
      once('only-real-agent', {}, ['--only', 'test-32']),
      once('inject-unknown', {}, ['--inject-fail', 'test-99']),
      once('inject-unplanned', {}, ['--only', 'test-6', '--inject-fail', 'test-5']),
      // Flow.
      once('dry-run', {}, ['--dry-run']),
      once('dry-run-bad-inputs', { badInputs: 'cand' }, ['--dry-run']),
      once('bad-inputs', { badInputs: 'cand' }),
      twice('pass', {}),
      twice('wait-interrupted', { failWaitOnce: true }),
      once('shared-failure', { fail: { cand: ['test-5'], ref: ['test-5'] } }),
      once('candidate-only-failure', { fail: { cand: ['test-5'], ref: [] } }),
      once('bad-reference-inputs', { fail: { cand: ['test-5'], ref: ['test-5'] }, badInputs: 'ref' }),
      once('bad-manifest-line', { badManifestLine: 'cand' }),
      once('only', {}, ['--only', 'test-6']),
      once('inject-fail', { fail: { cand: [], ref: ['test-5'] } }, ['--inject-fail', 'test-5']),
      // Burst-driver shards (b.ya4).
      once('burst-isolation', isolationScenario),
      ...['queued', 'building', 'running', 'future-state'].map(state => once(`bvan-other-${state}`, { ...isolationScenario, otherJobs: [{ ...otherExclusive, state }] })),
      once('bvan-two-blockers', { ...isolationScenario, otherJobs: [otherExclusive, secondExclusive], waitBatches: [[otherExclusive.name], [secondExclusive.name]] }),
      once('bvan-list-fails-timing', { ...isolationScenario, listFailsAfter: 1 }),
      once('bvan-list-invalid-timing', { ...isolationScenario, listOutputAfterSlots: 'not json' }),
      once('bvan-list-missing-jobs', { ...isolationScenario, listOutputAfterSlots: '{}' }),
      ...[
        ['records', [{ id: otherExclusive.id, error: 'private-record-error-bvan' }]],
        ['null', null], ['object', {}], ['string', 'invalid'],
      ].map(([name, unreadable]) => once(`bvan-list-unreadable-${name}`, { ...isolationScenario, listOutputAfterSlots: JSON.stringify({ jobs: [], unreadable }) })),
      once('bvan-list-unreadable-empty', { ...isolationScenario, listOutputAfterSlots: '{"jobs":[],"unreadable":[]}' }),
      once('burst-isolation-reference', { ...isolationScenario, fail: { cand: ['test-44', 'test-51'], ref: ['test-44', 'test-51'] } }, twoReleases),
      once('burst-isolation-dry-run', isolationScenario, [...twoReleases, '--dry-run']),
      once('timing-null-driver', { ...isolationScenario, burstDriver: null }, twoReleases),
      once('timing-failed-subset', { ...isolationScenario, fail: { cand: ['test-44'], ref: ['test-44'] } }, twoReleases),
      once('timing-ack-reference', { ...isolationScenario, fail: { cand: ['test-31'], ref: ['test-31'] } }, twoReleases),
      once('timing-exclusive-false', { ...isolationScenario, statusExclusive: false }),
      once('timing-exclusive-absent', { ...isolationScenario, statusExclusive: 'absent' }),
      ...RUNNER_REFUSAL_CASES.map(name => once(`timing-runner-${name}`, { ...isolationScenario, ...runnerFixtures.get(name) })),
      ...(isRoot ? [] : [once('timing-runner-unreadable', { ...isolationScenario, ...runnerFixtures.get('unreadable') })]),
      once('timing-supported-archive', { ...isolationScenario, runnerSource: SHIPPED_RUNNER }),
      once('timing-default-latest', { ...isolationScenario, runnerSource: ACK_CAPABLE_RUNNER }, [], { latest: true }),
      once('timing-selected-burst-only', isolationScenario, ['--only', 'test-44']),
      ...[4, 6].map(statusCpus => once(`timing-cpus-${statusCpus}`, { ...isolationScenario, statusCpus })),
      once('estimate-mixed', { ...isolationScenario, slots: { limit: 4, active: 0, queued: 0 } }),
      once('estimate-two-releases', { ...isolationScenario, slots: { limit: 4, active: 0, queued: 0 } }, twoReleases),
      once('estimate-single-slot', { ...isolationScenario, slots: { limit: 1, active: 0, queued: 0 } }),
      ...(['queued', 'running'] as const).map(pendingState => twice(`ack-reference-resume-${pendingState}`, {
        ...isolationScenario, pendingState, failWaitOnce: true, failWaitRole: 'ref', fail: { cand: ['test-31'], ref: ['test-31'] },
      }, [...twoReleases, '--only', 'test-31'])),
      ...BURST_RESUME_CASES.map(({ role, pendingState, name }) => twice(name, {
        ...isolationScenario, pendingState, failWaitOnce: true, failWaitRole: role,
        ...(role === 'ref' ? { fail: { cand: ['test-44', 'test-51'], ref: ['test-44', 'test-51'] } } : {}),
      }, twoReleases)),
      once('burst', { scripts: BURST_CLI_SCRIPTS, durations: BURST_CLI_DURATIONS, burstDriver: BURST_V0191, fail: { cand: ['test-44'], ref: ['test-44'] } }),
      once('burst-pattern-mismatch', { scripts: BURST_CLI_SCRIPTS, durations: BURST_CLI_DURATIONS, burstDriver: { cpus: 4, pattern: '-fmk-thread-burst\\.sh$' } }),
      once('burst-reference-differs', {
        scripts: BURST_CLI_SCRIPTS, durations: BURST_CLI_DURATIONS, burstDriver: BURST_V0191, refBurstDriver: BURST_V0190, fail: { cand: ['test-44'], ref: ['test-44'] },
      }),
      once('burst-reference-pattern-differs', {
        scripts: BURST_CLI_SCRIPTS, durations: BURST_CLI_DURATIONS, burstDriver: BURST_V0191, refBurstDriver: { cpus: 4, pattern: '-fmk-thread-burst\\.sh$' }, fail: { cand: ['test-44'], ref: ['test-44'] },
      }),
      once('burst-dry-run-cpus-max', {
        scripts: BURST_CLI_SCRIPTS, durations: BURST_CLI_DURATIONS, burstDriver: { cpus: 5, pattern: BURST_DRIVER_SCRIPTS.source },
      }, ['--dry-run']),
      once('burst-driver-cpus-above-scheduler-max', { burstDriver: { cpus: 6, pattern: BURST_DRIVER_SCRIPTS.source } }),
      ...MALFORMED_BURST_DRIVERS.map(([name, burstDriver]) => once(name, { burstDriver })),
    ])
  }, CLI_SETUP_TIMEOUT_MS)

  afterAll(() => {
    if (root !== '') rmSync(root, { recursive: true, force: true })
  })

  test.each(['network-match', 'network-shared'])('b.sms %s persists one online shard per role and matching scheduler provenance', name => {
    const run = runs[name]
    expect(run.code).toBe(0)
    const v = releaseVerdict(run)
    expect(v.verdict.reasons).toEqual([])
    expect(v.verdict.excused).toEqual(name === 'network-shared' ? [f(20), DELIVERY_UPGRADE] : [])
    const state = stateOf(run)
    for (const role of (name === 'network-shared' ? ['candidate', 'reference'] : ['candidate']) as ('candidate' | 'reference')[]) {
      const saved = state.versions[CSCB_VERSION][role]!
      expect(saved.plan.shards.filter(s => networkOf(s) === 'on')).toHaveLength(1)
      expect(v.jobs[role].filter(job => job.plannedNetwork === 'on').map(job => job.scripts)).toEqual([
        [f(1), 'test-2-first.sh', 'test-3-second.sh', f(20), DELIVERY_UPGRADE],
      ])
      expect(saved.plan.shards.map(s => [s.shard, networkOf(s), networkOf(s)])).toEqual(v.jobs[role].map(job => [job.shard, job.plannedNetwork, job.network]))
      const on = v.jobs[role].find(job => job.plannedNetwork === 'on')!
      expect([on.cpus, on.cgroups, on.exclusive]).toEqual([2, 'readonly', false])
      expect(JSON.parse(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, role, 'plan.json'), 'utf8'))).toEqual(saved.plan)
      const report = readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')
      expect(report).toContain('| exclusive | network (planned / reported) |')
      for (const job of v.jobs[role]) {
        const cells = report.split('\n').find(line => line.startsWith('| ') && line.includes(`| ${job.jobId} |`))!.split('|').map(cell => cell.trim())
        expect(cells[8]).toBe(`${job.plannedNetwork} / ${job.network}`)
        const status = JSON.parse(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, role, `shard-${job.shard}`, 'status.json'), 'utf8'))
        expect(status.network).toBe(job.plannedNetwork)
      }
    }
    const submits = run.calls.filter(call => call[0] === 'submit')
    expect(submits.map(call => optionsOf([jobsched, ...call]).get('--network'))).toEqual(submits.map(call => [call.includes(f(20)) ? 'on' : 'off']))
    expectBurstIsolation(run)
  })

  test.each(NETWORK_STATUS_CASES)('b.sms $name fails provenance despite shared script failures and normalizes reports', ({ name, role, reported }) => {
    const run = runs[name]
    expect(run.code).toBe(1)
    const roleName = role === 'cand' ? 'candidate' : 'reference'
    const v = releaseVerdict(run)
    const id = stateOf(run).versions[CSCB_VERSION][roleName]!.jobs['1']
    expect(v.verdict.reasons.map(reason => reason.detail)).toEqual([`${roleName} shard 1: job ${id} network is ${reported}, not on`])
    expect(v.verdict.reasons.map(reason => reason.kind)).toEqual(['manifest-mismatch'])
    expect(v.verdict.excused).toEqual([])
    expect(v.jobs[roleName].map(job => [job.plannedNetwork, job.network])).toEqual([['on', reported === 'unknown' ? null : reported]])
    if (role === 'cand') expect(run.prepared).toEqual(['cand'])
    const report = readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')
    const status = readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, roleName, 'shard-1', 'status.json'), 'utf8')
    expect(JSON.parse(status).network).toBe(reported === 'unknown' ? null : reported)
    expect(report).toContain(`| on / ${reported} |`)
    for (const text of [run.stdout, run.stderr, status, report, JSON.stringify(v), readFileSync(join(run.out, 'verdict.json'), 'utf8')]) {
      expect(text).not.toContain('RAW_INVALID_NETWORK_SENTINEL')
    }
  })

  test('b.sms an offline job reported online fails provenance too', () => {
    const run = runs['network-offline-mismatch']
    const id = stateOf(run).versions[CSCB_VERSION].candidate.jobs['1']
    expect(run.code).toBe(1)
    expect(releaseVerdict(run).verdict.reasons.map(reason => reason.detail)).toEqual([`candidate shard 1: job ${id} network is on, not off`])
    expect(releaseVerdict(run).jobs.candidate.map(job => [job.plannedNetwork, job.network])).toEqual([['off', 'on']])
    expect(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')).toContain('| off / on |')
  })

  test.each([...NETWORK_RESUME_CASES])('b.sms $name refuses an old plan before replanning or submitting', ({ name, role, submitted }) => {
    const first = runs[name]
    const resumed = runs[`${name}-resumed`]
    expect(first.code).toBe(submitted ? 0 : 2)
    expect(resumed.code).toBe(2)
    expect(resumed.stderr).toContain(`ad-gate: the ${role} plan recorded in state.json differs from the one its context gives now${submitted ? ', and jobs were submitted from it' : ''}: start a new --out\n`)
    expect(resumed.stderr).not.toContain('(unexpected error)')
    expect(resumed.prepared).toEqual(first.prepared)
    expect(resumed.calls.slice(first.calls.length).filter(call => call[0] === 'submit')).toEqual([])
    expect(resumed.events).toEqual(first.events)
    expect(readFileSync(statePath(name), 'utf8')).toBe(oldNetworkStateFiles.get(name)!)
    expect(stateOf(resumed).versions[CSCB_VERSION][role]!.plan).toEqual(oldNetworkPlans.get(name)!)
    expect(readFileSync(join(resumed.out, `cscb-${CSCB_VERSION}`, role, 'plan.json'), 'utf8')).toBe(oldNetworkPlanFiles.get(name)!)
  })

  test('b.sms a valid network plan resumes an interrupted wait and submits each shard once', () => {
    const first = runs['network-valid-resume']
    const resumed = runs['network-valid-resume-resumed']
    expect(first.code).toBe(2)
    expect(first.stderr).toContain('fake jobsched: wait interrupted')
    expect(resumed.code).toBe(0)
    expect([...submittedNames(resumed)].sort()).toEqual([1, 2, 3, 4].map(k => `adg-${CSCB_VERSION}-cand-s${k}`))
    expect(resumed.prepared).toEqual(['cand'])
    expect(stateOf(resumed).versions[CSCB_VERSION].candidate.plan.shards.map(networkOf)).toEqual(['off', 'off', 'on', 'off'])
    expect(releaseVerdict(resumed).verdict.reasons).toEqual([])
    expectBurstIsolation(resumed)
  })

  test.each([
    ['network-estimate-mixed', 0, { perRelease: 4, jobs: 4, rounds: 1, seconds: 910, workSeconds: 1575, timingSeconds: 515, networkSeconds: 910 }],
    ['network-estimate-two-releases', 0, { perRelease: 4, jobs: 8, rounds: 2, seconds: 1030, workSeconds: 1575, timingSeconds: 1030, networkSeconds: 1820 }],
    ['network-estimate-one-slot', 0, { perRelease: 4, jobs: 4, rounds: 3, seconds: 1575, workSeconds: 1575, timingSeconds: 515, networkSeconds: 910 }],
    ['network-estimate-no-timing', 3, { perRelease: 4, jobs: 4, rounds: 1, seconds: 920, workSeconds: 1020, networkSeconds: 920 }],
    ['network-estimate-only-online', 3, { perRelease: 4, jobs: 1, rounds: 1, seconds: 920, workSeconds: 920, networkSeconds: 920 }],
  ] as const)('b.sms %s counts bootstrap once, retains fixed online work and reports non-exclusive rounds', (name, code, expected) => {
    const run = runs[name]
    expect(run.code).toBe(code)
    expect(stateOf(run).shardChoice!.estimate).toEqual(expected)
    for (const text of [run.stdout, readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')]) {
      expect(text).toContain(`${(expected.networkSeconds / 60).toFixed(1)} min`)
      expect(text).toMatch(/fixed (?:online|network) work/)
      expect(text).toContain(`${expected.rounds} non-exclusive round(s)`)
    }
  })

  test('b.sms the staged context carries filter-setup.ts on both candidate and reference', () => {
    for (const role of ['candidate', 'reference']) {
      const context = join(runs['network-shared'].out, `cscb-${CSCB_VERSION}`, role, 'context')
      expect(existsSync(join(context, 'filter-setup.ts'))).toBe(true)
      expect(readFileSync(join(context, 'filter-setup.ts'), 'utf8')).toBe(readFileSync(join(REPO_ROOT, 'scripts/ad-gate/template/filter-setup.ts'), 'utf8'))
    }
  })

  test('b.sms Dockerfile copies filter-setup.ts into the same image directory as filter-regression.ts', () => {
    const dockerfile = readFileSync(join(REPO_ROOT, 'scripts/ad-gate/template/Dockerfile'), 'utf8').replace(/\\\n/g, ' ')
    const copies = dockerfile.split('\n').filter(line => /^COPY\s/.test(line)).map(line => line.trim().split(/\s+/))
    expect(copies.filter(words => words.includes('filter-setup.ts')).map(words => words.at(-1))).toEqual(['/opt/ad-gate/'])
  })

  test('b.sms defect 3 stages and hashes test adaptations for both roles', () => {
    const run = runs['network-shared']
    expect(run.code).toBe(0)
    for (const role of ['candidate', 'reference']) {
      const context = join(run.out, `cscb-${CSCB_VERSION}`, role, 'context')
      for (const asset of TEST_ADAPTATIONS) {
        expect(existsSync(join(context, asset)), `${role} context missing ${asset}`).toBe(true)
        const expected = readFileSync(join(GATE_TEMPLATE, asset))
        expect(readFileSync(join(context, asset))).toEqual(expected)
        expect(releaseVerdict(run).kit?.files[`scripts/ad-gate/template/${asset}`]).toBe(createHash('sha256').update(expected).digest('hex'))
      }
    }
  })

  test('b.sms defect 3 Dockerfile copies all test adaptation assets', () => {
    const dockerfile = readFileSync(join(GATE_TEMPLATE, 'Dockerfile'), 'utf8').replace(/\\\n/g, ' ')
    const copies = dockerfile.split('\n').filter(line => /^COPY\s/.test(line)).map(line => line.trim().split(/\s+/))
    for (const asset of TEST_ADAPTATIONS) {
      expect(copies.filter(words => words.includes(asset)).map(words => words.at(-1)), `Docker COPY missing ${asset}`).toEqual(['/opt/ad-gate/'])
    }
  })

  test.each([{ patchExit: 0 }, { patchExit: 37 }])('b.sms defect 3 Docker RUN patches the copied tests with the manifest version and fails closed (patch exit $patchExit)', ({ patchExit }) => {
    const dockerfile = readFileSync(join(GATE_TEMPLATE, 'Dockerfile'), 'utf8').replace(/\\\n/g, ' ')
    const run = dockerfile.split('\n').find(line => line.startsWith('RUN ') && line.includes('cp -a "${SRC}/tests" /tests;'))!
    expect(run).toMatch(/^RUN set -eu;/)
    expect(run, 'Docker RUN has no fixture adaptation call').toContain('/opt/ad-gate/patch-gate-fixtures.py')
    const sandbox = mkdtempSync(join(tmpdir(), 'ad-gate-docker-fixtures-'))
    try {
      // Execute the actual RUN body with shell-builtin stand-ins. No Docker,
      // image paths, system users or package files are read or changed.
      const script = `
record() { printf '%s' "$1"; shift; printf '|%s' "$@"; printf '\\n'; }
cp() { record cp "$@"; }
mkdir() { record mkdir "$@"; }
chmod() { :; }
touch() { :; }
useradd() { :; }
chown() { :; }
jq() {
  [[ "$#" == 3 && ( "$1" == -r || "$1" == -er ) && "$2" == '.cscb.version' && "$3" == /opt/ad-gate/inputs/manifest.json ]] || return 64
  printf '%s\\n' 8.7.6
}
python3() { record patch "$@"; return ${patchExit}; }
${run.slice(4)}
`
      const result = Bun.spawnSync([join(resolveToolDir('bash')!, 'bash'), '-c', script], {
        env: hostSafeChildEnv(sandbox, { tools: [] }), stdout: 'pipe', stderr: 'pipe', timeout: 2_000,
      })
      expect(result.exitCode, result.stderr.toString()).toBe(patchExit)
      const events = result.stdout.toString().trim().split('\n')
      const copied = events.indexOf('cp|-a|/opt/ad-gate/inputs/cscb-src/tests|/tests')
      expect(copied).toBeGreaterThanOrEqual(0)
      expect(events[copied + 1]).toBe('patch|/opt/ad-gate/patch-gate-fixtures.py|/tests|8.7.6|/opt/ad-gate/cscb-tests-by9b.diff|/opt/ad-gate/cscb-tests-bqzj.diff')
      if (patchExit === 0) {
        expect(events[copied + 2]).toBe('patch|/opt/ad-gate/patch-runtime-check.py|/tests|8.7.6')
        expect(events[copied + 3]).toBe('mkdir|-p|/test-repo')
      } else expect(events).toHaveLength(copied + 2)
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })

  // Each asset independently crosses both sides of the submission boundary;
  // roles alternate across the four conditions instead of a larger product.
  const adaptationResumeCases = FIXTURE_ADAPTATIONS.flatMap(asset => [
    { asset, kind: 'missing', submitted: false, role: 'candidate' },
    { asset, kind: 'changed', submitted: false, role: 'reference' },
    { asset, kind: 'missing', submitted: true, role: 'reference' },
    { asset, kind: 'changed', submitted: true, role: 'candidate' },
  ] as const)
  test.each(adaptationResumeCases)('b.sms defect 3 $asset $role/$kind (submitted: $submitted) refreshes or refuses resume', async ({ asset, kind, submitted, role }) => {
    requireFixtureAdaptations()
    const name = `adaptation-${asset}-${kind}-${submitted}`
    const roleKey = role === 'candidate' ? 'cand' : 'ref'
    const fail = { cand: ['test-5'], ref: ['test-5'] }
    const dir = scenarioDir(name, { fail, ...(!submitted ? { stopBeforeRoleSubmit: roleKey } : {}) }, tagCommit)
    const first = await runGate(dir, ['--shards', '1'])
    expect(first.code, first.stderr).toBe(submitted ? 0 : 2)
    expect(Object.keys(stateOf(first).versions[CSCB_VERSION][role]!.jobs).length > 0).toBe(submitted)
    const context = join(first.out, `cscb-${CSCB_VERSION}`, role, 'context')
    const assetPath = join(context, asset)
    expect(existsSync(assetPath)).toBe(true)
    const inputs = readFileSync(join(context, 'inputs/manifest.json'))
    if (kind === 'missing') rmSync(assetPath)
    else writeFileSync(assetPath, '# changed fixture adaptation\n')
    scenarioDir(name, { fail }, tagCommit)
    const resumed = await runGate(dir, ['--shards', '1', '--resume'])
    expect(readFileSync(join(context, 'inputs/manifest.json'))).toEqual(inputs)
    expect(resumed.prepared.filter(preparedRole => preparedRole === roleKey)).toEqual(first.prepared.filter(preparedRole => preparedRole === roleKey))
    if (submitted) {
      expect(resumed.code).toBe(2)
      expect(resumed.stderr).toContain(`the ${role} context's ${asset} differ from the kit's, and jobs were submitted from it: start a new --out`)
      expect(resumed.events).toEqual(first.events)
      expect(resumed.calls.filter(call => call[0] === 'submit')).toEqual(first.calls.filter(call => call[0] === 'submit'))
      if (kind === 'missing') expect(existsSync(assetPath)).toBe(false)
      else expect(readFileSync(assetPath, 'utf8')).toBe('# changed fixture adaptation\n')
    } else {
      expect(resumed.code, resumed.stderr).toBe(0)
      expect(resumed.stdout).toContain(`refreshing ${asset} from the kit; nothing was submitted from this context`)
      expect(readFileSync(assetPath)).toEqual(readFileSync(join(GATE_TEMPLATE, asset)))
      expect(resumed.events.filter(event => event.event === 'submit' && event.name.includes(`-${roleKey}-`)).length).toBeGreaterThan(0)
    }
  })

  test('a dry run prepares and plans the candidate, reads the slots once, prints its shard choice and submit commands, and records no choice', () => {
    const run = runs['dry-run']
    const printed = run.stdout.split('\n').filter((line) => line.startsWith(`${jobsched} submit `))

    expect([run.code, run.calls, run.prepared]).toEqual([0, [LIST_CALL], ['cand']])
    expect(run.stdout).toMatch(/^ad-gate: shards: 6 candidate shards per release, from 6 free scheduler slots \(6 slots, 0 active, 0 queued at /m)
    expect(printed.map((line) => /--name (\S+)/.exec(line)?.[1]).sort()).toEqual(CAND_NAMES)
    expect(existsSync(join(run.out, `cscb-${CSCB_VERSION}`, 'candidate', 'submit-commands.txt'))).toBe(true)
    expect(existsSync(join(run.out, `cscb-${CSCB_VERSION}`, 'verdict.json'))).toBe(false)
    expect(stateOf(run).shardChoice).toBeNull()
  })

  test('a dry run whose inputs differ from the manifest exits 1 and submits nothing', () => {
    const run = runs['dry-run-bad-inputs']

    expect([run.code, run.calls]).toEqual([1, [LIST_CALL]])
  })

  test('inputs that differ from the manifest fail the gate before anything is submitted', () => {
    const run = runs['bad-inputs']
    const v = releaseVerdict(run)

    expect([run.code, run.calls, run.prepared]).toEqual([1, [LIST_CALL], ['cand']])
    expect(v.outcome).toBe('fail')
    expect(kinds(v.verdict).length).toBeGreaterThan(0)
    expect(new Set(kinds(v.verdict))).toEqual(new Set(['manifest-mismatch']))
  })

  test('a passing candidate: every shard submitted once, the reference neither prepared nor run', () => {
    const run = runs['pass']
    const v = releaseVerdict(run)

    expect([run.code, run.prepared]).toEqual([0, ['cand']])
    expect([...submittedNames(run)].sort()).toEqual(CAND_NAMES)
    expect([v.outcome, v.release, v.reference.ran, v.verdict.reasons]).toEqual(['pass', true, false, []])
    expect(existsSync(join(run.out, `cscb-${CSCB_VERSION}`, 'reference'))).toBe(false)
    expect((JSON.parse(readFileSync(join(run.out, 'verdict.json'), 'utf8')) as { outcome: string }).outcome).toBe('pass')
  })

  test("verdict.json records the kit's revision, that it is clean, and each kit file's sha256", () => {
    const kitFiles = [
      ...readdirSync(join(repo, 'scripts', 'ad-gate', 'template')).map((file) => `scripts/ad-gate/template/${file}`),
      'scripts/ad-gate/prepare.sh',
      'scripts/ad-gate/ad-gate.ts',
      'scripts/ci-run.ts',
      APT_HELPER,
    ]
    const sha256 = (path: string): string => createHash('sha256').update(readFileSync(join(repo, path))).digest('hex')

    expect(releaseVerdict(runs['pass']).kit).toEqual({
      revision: git(['-C', repo, 'rev-parse', 'HEAD']),
      dirty: false,
      files: Object.fromEntries(kitFiles.map((path) => [path, sha256(path)])),
    })
  })

  test('--resume after a finished run submits and prepares nothing again and gives the same verdict', () => {
    const run = runs['pass-resumed']

    expect([run.code, run.prepared]).toEqual([0, ['cand']])
    expect([...submittedNames(run)].sort()).toEqual(CAND_NAMES)
    expect(releaseVerdict(run).outcome).toBe('pass')
  })

  test('--resume after an interrupted wait collects the submitted jobs without submitting any again', () => {
    const first = runs['wait-interrupted']
    const resumed = runs['wait-interrupted-resumed']

    expect(first.code).toBe(2)
    expect([...submittedNames(first)].sort()).toEqual(CAND_NAMES)
    expect([resumed.code, [...submittedNames(resumed)].sort(), resumed.prepared]).toEqual([0, CAND_NAMES, ['cand']])
    expect(releaseVerdict(resumed).outcome).toBe('pass')
  })

  test('a candidate failure the reference shares: the reference is prepared and runs just that script and test-1, and the gate passes', () => {
    const run = runs['shared-failure']
    const v = releaseVerdict(run)
    const refNames = submittedNames(run).filter((name) => name.includes('-ref-'))

    expect([run.code, run.prepared]).toEqual([0, ['cand', 'ref']])
    expect(refNames).toEqual(['adg-9.8.7-ref-s1'])
    const call = submitCall(run, 'adg-9.8.7-ref-s1')
    expect(call.slice(call.indexOf('--') + 1)).toEqual(['test-1-install-startup.sh', 'test-5-alpha.sh'])
    expect([v.outcome, v.reference.ran, v.verdict.excused]).toEqual(['pass', true, ['test-5-alpha.sh']])
  })

  test('a candidate failure the reference passes fails the gate', () => {
    const run = runs['candidate-only-failure']
    const v = releaseVerdict(run)

    expect([run.code, run.prepared, v.outcome, v.reference.ran]).toEqual([1, ['cand', 'ref'], 'fail', true])
    expect(v.verdict.reasons).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'candidate-failure', script: 'test-5-alpha.sh' })]))
  })

  test('reference inputs that differ from the manifest fail the gate before the reference is submitted', () => {
    const run = runs['bad-reference-inputs']

    expect([run.code, run.prepared]).toEqual([1, ['cand', 'ref']])
    expect(submittedNames(run).filter((name) => name.includes('-ref-'))).toEqual([])
    expect(kinds(releaseVerdict(run).verdict)).toContain('manifest-mismatch')
  })

  test('a job whose run.log shows another manifest than its context fails the gate', () => {
    const run = runs['bad-manifest-line']

    expect(run.code).toBe(1)
    expect(kinds(releaseVerdict(run).verdict)).toContain('manifest-mismatch')
  })

  test('--only runs the subset and its pass is no release pass: exit 3', () => {
    const run = runs['only']
    const v = releaseVerdict(run)
    const scripts = run.calls.filter((call) => call[0] === 'submit').flatMap((call) => call.slice(call.indexOf('--') + 1))

    expect(run.code).toBe(3)
    expect([...new Set(scripts)].sort()).toEqual(['test-1-install-startup.sh', 'test-6-beta.sh'])
    expect([v.outcome, v.release]).toEqual(['non-release-pass', false])
    expect(run.stdout).toMatch(/verdict: NON-RELEASE PASS/)
  })

  test('--inject-fail reaches only the candidate shard that runs the script, and its pass is no release pass: exit 3', () => {
    const run = runs['inject-fail']
    const v = releaseVerdict(run)
    const injectedEnv = run.calls
      .filter((call) => call[0] === 'submit')
      .map((call) => [call[call.indexOf('--name') + 1], call.filter((arg) => arg.startsWith('GATE_INJECT_FAIL='))] as const)
      .filter(([, env]) => env.length > 0)

    expect(run.code).toBe(3)
    expect(injectedEnv).toEqual([[expect.stringMatching(/-cand-s/), ['GATE_INJECT_FAIL=test-5-alpha.sh']]])
    expect([v.outcome, v.release, v.reference.ran, v.verdict.excused]).toEqual(['non-release-pass', false, true, ['test-5-alpha.sh']])
  })

  test.each(['queued', 'building', 'running', 'future-state'])('b.van CLI waits for the bot\'s other %s exclusive job, keeps ordinary work moving and sends --bot', state => {
    const run = runs[`bvan-other-${state}`]
    expect(run.code).toBe(0)
    const firstWait = run.calls.findIndex(call => call[0] === 'wait')
    expect(firstWait).toBeGreaterThan(-1)
    expect(run.calls[firstWait]).toContain('j20261216070344-573cb7')
    const beforeWait = run.calls.slice(0, firstWait).filter(call => call[0] === 'submit')
    expect(beforeWait.length).toBeGreaterThan(0)
    expect(beforeWait.some(call => call.includes('--exclusive'))).toBe(false)
    expect(run.calls.slice(firstWait + 1).some(call => call[0] === 'submit' && call.includes('--exclusive'))).toBe(true)
    const end = run.events.findIndex(event => event.event === 'end' && event.id === 'j20261216070344-573cb7')
    const timing = run.events.findIndex(event => event.event === 'submit' && hasIsolationBurst(event.scripts))
    expect(end).toBeGreaterThan(-1); expect(timing).toBeGreaterThan(end)
    for (const call of run.calls.filter(call => call[0] === 'submit')) {
      expect(call).toContain('--bot')
      expect(call[call.indexOf('--bot') + 1]).toBe('horde_dev_claude_slack_channel_bots')
    }
    expect(run.stdout).toContain(`j20261216070344-573cb7 sched-lanes-other-bursts ${state}`)
    expect(run.stdout).toContain(`adg-${CSCB_VERSION}-cand-s1`)
  })

  test('b.van CLI retains two foreign blockers until their separate waits end each job', () => {
    const run = runs['bvan-two-blockers']
    const first = 'j20261216070344-573cb7', second = 'j20261216082242-fb7193'
    expect(run.code).toBe(0)
    const waits = run.calls.map((call, index) => ({ call, index })).filter(({ call }) => call[0] === 'wait')
    expect(waits[0]!.call).toContain(first); expect(waits[0]!.call).toContain(second)
    expect(waits[1]!.call).not.toContain(first); expect(waits[1]!.call).toContain(second)
    expect(run.calls.slice(0, waits[1]!.index + 1).some(call => call[0] === 'submit' && call.includes('--exclusive'))).toBe(false)
    const firstEnd = run.events.findIndex(event => event.event === 'end' && event.id === first)
    const secondEnd = run.events.findIndex(event => event.event === 'end' && event.id === second)
    const timing = run.events.findIndex(event => event.event === 'submit' && hasIsolationBurst(event.scripts))
    expect(firstEnd).toBeGreaterThan(-1); expect(secondEnd).toBeGreaterThan(firstEnd); expect(timing).toBeGreaterThan(secondEnd)
    for (const id of [first, second]) {
      expect(run.events.filter(event => event.event === 'end' && event.id === id)).toHaveLength(1)
      expect(run.stdout.split('\n').filter(line => line === `ad-gate: job ${id} ended succeeded`)).toHaveLength(1)
    }
    const holds = run.stdout.split('\n').filter(line => line.startsWith('ad-gate: holding '))
    expect(holds).toHaveLength(2)
    expect(holds[1]).toContain(second); expect(holds[1]).not.toContain(first)
  })

  test('b.van CLI accepts an empty unreadable list and submits its timing batch', () => {
    const run = runs['bvan-list-unreadable-empty']
    expect(run.code).toBe(0)
    expect(run.calls.filter(call => call[0] === 'submit' && call.includes('--exclusive'))).toHaveLength(1)
  })

  test.each(['fails-timing', 'invalid-timing', 'missing-jobs', 'unreadable-records', 'unreadable-null', 'unreadable-object', 'unreadable-string'])('b.van CLI list %s stops timing submission with --resume recovery', name => {
    const run = runs[`bvan-list-${name}`]
    expect(run.code).toBe(2)
    expect(run.calls.some(call => call[0] === 'submit' && call.includes('--exclusive'))).toBe(false)
    expect(run.stderr).toContain('--resume')
    expect(run.stdout + run.stderr).not.toContain('private-record-error-bvan')
    expect(existsSync(join(run.out, 'state.json'))).toBe(true)
  })

  test('a burst batch is submitted exclusive at 5 CPUs on both roles; ordinary shards retain 2 CPUs', () => {
    const run = runs['burst']
    const submits = run.calls.filter((call) => call[0] === 'submit')
    const isBurst = (call: readonly string[]): boolean => call.slice(call.indexOf('--') + 1).includes(THREAD_BURST)
    const limits = (call: readonly string[]): unknown[] => {
      const options = optionsOf([jobsched, ...call])
      return [options.get('--cgroups'), options.get('--cpus'), options.get('--out-max')]
    }

    expect([run.code, run.prepared]).toEqual([0, ['cand', 'ref']])
    expect(submits.filter(isBurst).map((call) => call[call.indexOf('--name') + 1].replace(/-s[0-9]+$/, ''))).toEqual(['adg-9.8.7-cand', 'adg-9.8.7-ref'])
    for (const call of submits.filter(isBurst)) {
      expect(limits(call)).toEqual([['writable'], ['5'], ['1g']])
      expect(call).toContain('--exclusive')
    }
    expect(submits.filter((call) => !isBurst(call))).toHaveLength(3)
    for (const call of submits.filter((call) => !isBurst(call))) expect(limits(call)).toEqual([undefined, ['2'], undefined])
  })

  test.each([
    ['one release', 'burst-isolation', 1],
    ['two releases', 'two-releases', 2],
    ['candidate and reference roles across two releases', 'burst-isolation-reference', 4],
  ] as const)('burst isolation: %s never has two submitted, unfinished burst shards', (_label, name, burstCount) => {
    const run = runs[name]
    expect(run.code).toBe(0)
    expect(run.calls.filter(isBurstSubmit)).toHaveLength(burstCount)
    expectBurstIsolation(run)
    for (const version of name === 'burst-isolation' ? [CSCB_VERSION] : [CSCB_VERSION, SECOND_CSCB_VERSION]) {
      expect(releaseVerdict(run, version).outcome).toBe('pass')
    }
    if (name === 'burst-isolation-reference') {
      expect(run.calls.filter(isBurstSubmit).filter((call) => call.some((word) => /-ref-s\d+$/.test(word)))).toHaveLength(2)
      for (const version of [CSCB_VERSION, SECOND_CSCB_VERSION]) {
        expect(releaseVerdict(run, version).verdict.excused).toEqual([THREAD_BURST, MEMBERSHIP_LOAD])
      }
    }
  })

  test('burst isolation: reference reruns across releases wait for the preceding reference burst to end', () => {
    const run = runs['burst-isolation-reference']
    expect(run.code).toBe(0)
    expect(run.events.filter((event) => event.event === 'submit' && event.name.includes('-ref-') && hasIsolationBurst(event.scripts))).toHaveLength(2)
    expectBurstIsolation(run, 'ref')
  })

  test('null-driver historical workloads still hold the invocation timing slot and request exclusive 5 CPUs', () => {
    const run = runs['timing-null-driver']
    expect(run.code).toBe(0)
    const batches = run.calls.filter(isBurstSubmit)
    expect(batches).toHaveLength(2)
    for (const call of batches) {
      expect(call).toContain('--exclusive')
      expect(optionsOf([jobsched, ...call]).get('--cpus')).toEqual(['5'])
      expect(optionsOf([jobsched, ...call]).get('--out-max')).toEqual(['1g'])
      expect(call).not.toContain('--cgroups')
      expect(call.slice(call.indexOf('--') + 1)).toEqual([f(1), THREAD_BURST, MEMBERSHIP_LOAD, ACK])
    }
    expectBurstIsolation(run)
  })

  test.each([
    ['timing-failed-subset', THREAD_BURST],
    ['timing-ack-reference', ACK],
  ] as const)('%s reruns only failed timing scripts, with one batch per reference and one filter per candidate', (name, failed) => {
    const run = runs[name]
    expect(run.code).toBe(0)
    const calls = run.calls.filter(call => call[0] === 'submit')
    const refs = calls.filter(call => call.some(word => /-ref-s\d+$/.test(word)))
    expect(refs).toHaveLength(2)
    for (const call of refs) {
      expect(call.slice(call.indexOf('--') + 1)).toEqual([f(1), failed])
      expect(envOf([jobsched, ...call]).get('GATE_FILTER')).toBe('0')
      expect(call).toContain('--exclusive')
      expect(optionsOf([jobsched, ...call]).get('--out-max')).toEqual(['1g'])
    }
    for (const version of [CSCB_VERSION, SECOND_CSCB_VERSION]) {
      const candidates = calls.filter(call => call.some(word => word.startsWith(`adg-${version}-cand-s`)))
      expect(candidates.filter(call => envOf([jobsched, ...call]).get('GATE_FILTER') === '1')).toHaveLength(1)
      expect(releaseVerdict(run, version).verdict.excused).toEqual([failed])
    }
    expect(run.calls.filter(isBurstSubmit)).toHaveLength(4)
    expectBurstIsolation(run)
  })

  test.each(['queued', 'running'])('ACK-only references keep the timing slot through %s resume', pendingState => {
    const first = runs[`ack-reference-resume-${pendingState}`]
    const resumed = runs[`ack-reference-resume-${pendingState}-resumed`]
    expect(first.code).toBe(2)
    expect(first.stderr).toContain('fake jobsched: wait interrupted')
    expect(resumed.code).toBe(3)
    const batches = resumed.calls.filter(isBurstSubmit)
    expect(batches).toHaveLength(4)
    expect(new Set(submittedNames(resumed)).size).toBe(4)
    for (const call of batches) expect(call.slice(call.indexOf('--') + 1)).toEqual([f(1), ACK])
    expectBurstIsolation(resumed)
  })

  test.each([['false', false], ['absent', null]] as const)('scheduler exclusive=%s fails a fully passing batch and remains in its report', (name, expected) => {
    const run = runs[`timing-exclusive-${name}`]
    expect(run.code).toBe(1)
    expect(releaseVerdict(run).verdict.reasons.some(reason => /exclusiv/i.test(reason.detail))).toBe(true)
    const doc = JSON.parse(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'verdict.json'), 'utf8')) as { jobs: { candidate: { scripts: string[]; exclusive: boolean | null }[] } }
    const batches = doc.jobs.candidate.filter(job => job.scripts.some(isTiming))
    expect(batches).toHaveLength(1)
    expect(batches[0]!.exclusive).toBe(expected)
    expect(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')).toMatch(/exclusive/i)
  })

  function expectUnsupportedRunner(kind: string): void {
    const run = runs[`timing-runner-${kind}`]
    const fixture = runnerFixtures.get(kind)!
    const observed = fixture.runnerSource == null ? 'unavailable' : runnerHash(fixture.runnerSource)
    expect(run.code).toBe(2)
    expect(submittedNames(run)).toEqual([])
    expect(run.events).toEqual([])
    expect(run.stderr).toContain(`CSCB ${CSCB_VERSION}: unsupported test-31 ACK batch`)
    expect(run.stderr).toContain(`archived runner SHA-256 ${observed}`)
    expect(run.stderr).not.toContain('(unexpected error)')
  }

  test.each([...RUNNER_REFUSAL_CASES])('refuses an ACK batch with %s archived cleanup capability before scheduling', expectUnsupportedRunner)

  test.skipIf(isRoot)('refuses an unreadable archived runner before scheduling (skipped as root: root can read chmod-0 files)', () => {
    expectUnsupportedRunner('unreadable')
  })

  test.each(['burst-isolation', 'timing-supported-archive', 'timing-default-latest'])('%s qualifies a complete reviewed runner and reaches one exclusive 5-CPU batch', name => {
    const run = runs[name]
    expect(run.code).toBe(0)
    const batches = run.calls.filter(isBurstSubmit)
    expect(batches).toHaveLength(1)
    expect(batches[0]).toContain('--exclusive')
    expect(optionsOf([jobsched, ...batches[0]!]).get('--cpus')).toEqual(['5'])
    expect(batches[0]!.slice(batches[0]!.indexOf('--') + 1)).toEqual([f(1), THREAD_BURST, MEMBERSHIP_LOAD, ACK])
    const expectedHash = name === 'timing-supported-archive' ? SHIPPED_RUNNER_HASH : REVIEWED_RUNNER_HASH
    expect(createHash('sha256').update(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'candidate/context/inputs/cscb-src/tests/runner.sh'))).digest('hex')).toBe(expectedHash)
    expect(run.npmCalls).toEqual(name === 'timing-default-latest' ? [['view', 'claude-slack-channel-bots@latest', 'version']] : [])
  })

  test('selected burst-only work qualifies its runner without adding ACK', () => {
    const run = runs['timing-selected-burst-only']
    expect(run.code).toBe(3)
    expect(run.calls.filter(isBurstSubmit).map(call => call.slice(call.indexOf('--') + 1))).toEqual([[f(1), THREAD_BURST]])
  })

  test.each([4, 6])('an otherwise valid timing job reporting %d CPUs fails provenance', cpus => {
    const run = runs[`timing-cpus-${cpus}`]
    expect(run.code).toBe(1)
    expect(releaseVerdict(run).verdict.reasons.some(reason => /timing batch.*5 CPUs/.test(reason.detail))).toBe(true)
    const batch = run.calls.filter(isBurstSubmit)
    expect(batch).toHaveLength(1)
    expect(optionsOf([jobsched, ...batch[0]!]).get('--cpus')).toEqual(['5'])
  })

  test.each(BURST_RESUME_CASES)('burst isolation: --resume after an interrupted $role wait with $pendingState jobs never overlaps or resubmits a shard', ({ role, name }) => {
    const first = runs[name]
    const resumed = runs[`${name}-resumed`]
    expect(first.code).toBe(2)
    expect(first.stderr).toContain('fake jobsched: wait interrupted')
    expect(resumed.code).toBe(0)
    const expectedNames = [CSCB_VERSION, SECOND_CSCB_VERSION].flatMap((version) => [
      ...[1, 2, 3, 4].map((k) => `adg-${version}-cand-s${k}`),
      ...(role === 'ref' ? [`adg-${version}-ref-s1`] : []),
    ])
    expect(submittedNames(resumed).sort()).toEqual(expectedNames.sort())
    expect(resumed.events.filter((event) => event.event === 'submit').map((event) => event.name).sort()).toEqual(expectedNames.sort())
    expect(resumed.calls.filter(isBurstSubmit)).toHaveLength(role === 'ref' ? 4 : 2)
    expectBurstIsolation(resumed)
    for (const version of [CSCB_VERSION, SECOND_CSCB_VERSION]) expect(releaseVerdict(resumed, version).outcome).toBe('pass')
  })

  test('burst isolation: every ordinary candidate shard is submitted before the first wait beside a burst shard', () => {
    for (const name of ['burst-isolation', 'two-releases']) {
      const run = runs[name]
      expect(run.code).toBe(0)
      const firstWait = run.calls.findIndex((call) => call[0] === 'wait')
      expect(firstWait).toBeGreaterThan(0)
      const submits = run.calls.filter((call) => call[0] === 'submit')
      const beforeWait = run.calls.slice(0, firstWait).filter((call) => call[0] === 'submit')
      expect(beforeWait.filter((call) => !isBurstSubmit(call))).toEqual(submits.filter((call) => !isBurstSubmit(call)))
      expect(beforeWait.filter((call) => !isBurstSubmit(call))).toHaveLength(name === 'two-releases' ? 6 : 3)
      expect(beforeWait.filter(isBurstSubmit).length).toBeGreaterThan(0)
      // Held jobs end only in a successful wait: those ordinary submissions
      // really share the first burst's active lifetime, whichever was submitted first.
      const firstEnd = run.events.findIndex((event) => event.event === 'end')
      expect(run.events.slice(0, firstEnd).filter((event) => event.event === 'submit')).toHaveLength(beforeWait.length)
    }
  })

  test('burst isolation: a dry run lists every command and explains which shards run one at a time', () => {
    const run = runs['burst-isolation-dry-run']
    expect([run.code, run.calls, run.prepared]).toEqual([0, [LIST_CALL], ['cand', 'cand']])
    const printed = run.stdout.split('\n').filter((line) => line.startsWith(`${jobsched} submit `))
    const expectedNames = [1, 2, 3, 4].flatMap((k) => [CSCB_VERSION, SECOND_CSCB_VERSION].map((version) => `adg-${version}-cand-s${k}`))
    expect(printed.map((line) => /--name (\S+)/.exec(line)?.[1]).sort()).toEqual(expectedNames.sort())
    expect(printed.filter(line => line.includes(THREAD_BURST))).toHaveLength(2)
    for (const line of printed) {
      expect(line.includes('--exclusive')).toBe(line.includes(THREAD_BURST))
      expect(line).toContain(line.includes(THREAD_BURST) ? '--cpus 5' : '--cpus 2')
      expect(line.includes('--out-max 1g')).toBe(line.includes(THREAD_BURST))
      if (line.includes(THREAD_BURST)) expect(line).toMatch(new RegExp(`${MEMBERSHIP_LOAD} ${ACK}$`))
    }
    for (const version of [CSCB_VERSION, SECOND_CSCB_VERSION]) {
      const recorded = readFileSync(join(run.out, `cscb-${version}`, 'candidate', 'submit-commands.txt'), 'utf8').trim().split('\n')
      expect(printed.filter((line) => line.includes(`adg-${version}-cand-`))).toEqual(recorded)
    }
    // Wording belongs to the driver; require the plan to identify burst
    // serialization without pinning a new sentence before implementation.
    expect(run.stdout).toMatch(/burst[^\n]*(?:one at a time|serial|sequential)|(?:one at a time|serial|sequential)[^\n]*burst/i)
  })

  test('report.md and verdict.json retain CPU, cgroup and exclusivity evidence for every shard', () => {
    const run = runs['burst']
    const doc = JSON.parse(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'verdict.json'), 'utf8')) as {
      readonly jobs: Readonly<Record<'candidate' | 'reference', readonly { readonly jobId: string; readonly scripts: readonly string[]; readonly cpus: number | null; readonly cgroups: string | null; readonly exclusive: boolean | null }[]>>
    }
    const jobs = [...doc.jobs.candidate, ...doc.jobs.reference]
    const report = readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')
    const row = (jobId: string): string[] => (report.split('\n').find((line) => line.startsWith('| s') && line.includes(` ${jobId} `)) ?? '').split('|').map((cell) => cell.trim())
    const header = (report.split('\n').find(line => line.startsWith('| shard |')) ?? '').split('|').map(cell => cell.trim())

    expect(jobs).toHaveLength(5)
    expect(header).toEqual(expect.arrayContaining(['cpus', 'cgroups', 'exclusive']))
    for (const job of jobs) {
      const want = job.scripts.includes(THREAD_BURST) ? [5, 'writable'] : [2, 'readonly']
      expect([job.cpus, job.cgroups]).toEqual(want)
      expect(job.exclusive).toBe(job.scripts.includes(THREAD_BURST))
      expect([row(job.jobId)[header.indexOf('cpus')], row(job.jobId)[header.indexOf('cgroups')]]).toEqual(want.map(String))
      expect(row(job.jobId)[header.indexOf('exclusive')]).toMatch(job.exclusive ? /^(?:true|yes)$/ : /^(?:false|no)$/)
    }
  })

  test("a context whose burst-driver pattern is not the kit's is refused before anything is submitted (b.ya4)", () => {
    const run = runs['burst-pattern-mismatch']

    expect([run.code, run.prepared, submittedNames(run)]).toEqual([2, ['cand'], []])
    expect(run.stderr).toContain(`ad-gate: the tag classifies burst-driver scripts by /-fmk-thread-burst\\.sh$/, not the kit's /${BURST_DRIVER_SCRIPTS.source}/`)
    expect(run.stderr).not.toContain('(unexpected error)')
  })

  test("a dry run's plan marks the approved maximum batch size of 5 CPUs", () => {
    const run = runs['burst-dry-run-cpus-max']
    const shardLines = run.stdout.split('\n').filter((line) => /^ad-gate: {3}s[0-9]+: ~/.test(line))
    expect([run.code, run.prepared]).toEqual([0, ['cand']])
    expect(shardLines.length).toBeGreaterThan(1)
    expect(shardLines.filter(line => line.includes(THREAD_BURST))).toHaveLength(1)
    expect(shardLines.find(line => line.includes(THREAD_BURST))).toMatch(/5 CPUs/)
    const printed = run.stdout.split('\n').filter(line => line.startsWith(`${jobsched} submit `))
    expect(printed.find(line => line.includes(THREAD_BURST))).toContain('--exclusive')
    expect(printed.find(line => line.includes(THREAD_BURST))).toContain('--cpus 5')
    expect(printed.find(line => line.includes(THREAD_BURST))).toContain('--out-max 1g')
  })

  test.each(MALFORMED_BURST_DRIVERS.map(([name, value]) => [name, JSON.stringify(value)] as const))(
    'a manifest whose burst_driver is not null or {cpus, pattern} (%s: %s) is refused before anything is submitted (b.ya4)',
    (name) => {
      const run = runs[name]

      expect([run.code, run.prepared, submittedNames(run)]).toEqual([2, ['cand'], []])
      expect(run.stderr).toMatch(
        /^ad-gate: the manifest \S+\/inputs\/manifest\.json has no valid burst_driver \(null or \{cpus, pattern\}\); an earlier kit's context has none: start a new --out$/m,
      )
      expect(run.stderr).not.toContain('(unexpected error)')
    },
  )

  test('a manifest requiring more than 5 CPUs is refused before anything is submitted', () => {
    const run = runs['burst-driver-cpus-above-scheduler-max']

    expect([run.code, run.prepared, submittedNames(run)]).toEqual([2, ['cand'], []])
    expect(run.stderr).toMatch(/6 CPUs.*5|5.*6 CPUs/)
    expect(run.stderr).not.toContain('(unexpected error)')
  })

  test("a reference whose burst_driver differs from the candidate's fails the gate as a manifest problem before the reference is submitted (b.ya4)", () => {
    const run = runs['burst-reference-differs']

    expect([run.code, run.prepared]).toEqual([1, ['cand', 'ref']])
    expect(submittedNames(run).filter((name) => name.includes('-ref-'))).toEqual([])
    expectDetail(releaseVerdict(run).verdict, 'manifest-mismatch', /^the reference context gives burst-driver shards other resources than the candidate$/)
  })

  test("a reference whose burst-driver pattern is not the kit's is that same manifest problem, not an error mid-gate (b.ya4)", () => {
    const run = runs['burst-reference-pattern-differs']

    expect([run.code, run.prepared]).toEqual([1, ['cand', 'ref']])
    expect(submittedNames(run).filter((name) => name.includes('-ref-'))).toEqual([])
    expectDetail(releaseVerdict(run).verdict, 'manifest-mismatch', /^the reference context gives burst-driver shards other resources than the candidate$/)
    expect(run.stderr).not.toContain('classifies burst-driver scripts')
  })

  test('a FAIL of an --only run is labelled as no release verdict', () => {
    const run = runs['only-fail']
    const v = releaseVerdict(run)

    expect([run.code, v.outcome, v.release]).toEqual([1, 'fail', false])
    expect(run.stdout).toContain('ad-gate: verdict: FAIL (not a release verdict: --only test-5 ran a subset of the scripts)')
  })

  test.each([
    ['an OOM kill in a job (result.json)', 'oom-killed', 'scheduler-state', /observed an OOM kill/],
    ['a job that kept no result.json', 'no-result', 'scheduler-state', /result\.json could not be read/],
    ['a job under another name', 'wrong-name', 'manifest-mismatch', /is named adg-9\.8\.7-cand-s[0-9]+-other, not adg-9\.8\.7-cand-s[0-9]+/],
    ['a job that ran another context directory', 'wrong-context-dir', 'manifest-mismatch', /ran context .*-other, not /],
    ['jobs that ran different contexts', 'context-hash-differs', 'manifest-mismatch', /context_sha256 differs/],
  ] as const)('%s fails the gate though every script passed', (_label, name, kind, detail) => {
    const run = runs[name]
    const v = releaseVerdict(run)

    expect([run.code, v.outcome]).toEqual([1, 'fail'])
    expectDetail(v.verdict, kind, detail)
  })

  test('a reference prepared from another CSCB package than the candidate fails the gate before the reference is submitted', () => {
    const run = runs['reference-cscb-differs']

    expect([run.code, run.prepared]).toEqual([1, ['cand', 'ref']])
    expect(submittedNames(run).filter((name) => name.includes('-ref-'))).toEqual([])
    expectDetail(releaseVerdict(run).verdict, 'manifest-mismatch', /the reference context tests another CSCB package or tag than the candidate/)
  })

  test("the context's duration-table notes are printed", () => {
    const run = runs['duration-notes']

    expect(run.code).toBe(0)
    expect(run.stdout).toContain(`ad-gate: CSCB ${CSCB_VERSION} candidate: ${durationLineIgnoredNote(6, { kind: 'bad-seconds', seconds: 'abc' })}\n`)
  })

  test.each([
    ['a template file changed', 'resume-template-edit', "the candidate context's Dockerfile differ from the kit's, and jobs were submitted from it: start a new --out"],
    ['a plan the context no longer gives', 'resume-plan-change', 'the candidate plan recorded in state.json differs from the one its context gives now, and jobs were submitted from it: start a new --out'],
  ] as const)('--resume refuses a run whose jobs were submitted with %s, submitting nothing again', (_label, name, message) => {
    const first = runs[name]
    const resumed = runs[`${name}-resumed`]

    expect(first.code).toBe(0)
    expect(resumed.code).toBe(2)
    expect(resumed.stderr).toContain(`ad-gate: ${message}\n`)
    expect(resumed.stderr).not.toContain('(unexpected error)')
    expect([...submittedNames(resumed)].sort()).toEqual(CAND_NAMES)
  })

  test('both AD role contexts carry the kit helper bytes and normalized mode', () => {
    const run = runs['shared-failure']
    expect(run.code).toBe(0)
    for (const role of ['candidate', 'reference']) {
      const context = join(run.out, `cscb-${CSCB_VERSION}`, role, 'context')
      expect(readFileSync(join(context, APT_CONTEXT_HELPER))).toEqual(readFileSync(join(repo, APT_HELPER)))
      expect(statSync(join(context, APT_CONTEXT_HELPER)).mode & 0o777).toBe(0o644)
      const dockerfile = readFileSync(join(context, 'Dockerfile'), 'utf8')
      expect(dockerfile).toContain('ARG BUN_VERSION=1.4.4')
      expect(dockerfile).toContain('bash -s "bun-v${BUN_VERSION}"')
      expect(dockerfile).toMatch(/(?:test|\[)\s+"\$\(bun --version\)"\s+=\s+"\$\{BUN_VERSION\}"/)
      expect(dockerfile).toContain(`COPY ${APT_CONTEXT_HELPER} /opt/cscb-ci/ubuntu-apt-install.sh`)
      expect(dockerfile).toContain('bash /opt/cscb-ci/ubuntu-apt-install.sh install')
      expect(dockerfile).toContain('bash /opt/cscb-ci/ubuntu-apt-install.sh nodesource-20')
    }
  })

  test.each(HELPER_RESUME_CASES)('apt helper $role/$kind (submitted: $submitted) obeys refresh/refuse boundary', ({ role, kind, submitted, name }) => {
    const first = runs[name], resumed = runs[`${name}-resumed`]
    const context = join(resumed.out, `cscb-${CSCB_VERSION}`, role, 'context'), helper = join(context, APT_CONTEXT_HELPER)
    const roleKey = role === 'candidate' ? 'cand' : 'ref'
    if (submitted) {
      expect(first.code).toBe(0)
      expect(resumed.code).toBe(2)
      expect(resumed.stderr).toContain(`the ${role} context's ${APT_CONTEXT_HELPER} differ from the kit's, and jobs were submitted from it: start a new --out`)
      expect(resumed.events).toEqual(first.events)
      expect(resumed.calls.filter(call => call[0] === 'submit')).toEqual(first.calls.filter(call => call[0] === 'submit'))
      if (kind === 'missing') expect(existsSync(helper)).toBe(false)
      else expect(readFileSync(helper, 'utf8')).toBe('# stale helper must not be submitted\n')
    } else {
      expect(first.code).toBe(2)
      expect(first.events.filter(event => event.event === 'submit' && event.name.includes(`-${roleKey}-`))).toEqual([])
      expect(resumed.code).toBe(0)
      expect(resumed.stdout).toContain(`refreshing ${APT_CONTEXT_HELPER} from the kit; nothing was submitted from this context`)
      expect(readFileSync(helper)).toEqual(readFileSync(join(repo, APT_HELPER)))
      expect(statSync(helper).mode & 0o777).toBe(0o644)
      expect(resumed.prepared.filter(preparedRole => preparedRole === roleKey)).toEqual(first.prepared.filter(preparedRole => preparedRole === roleKey))
      expect(resumed.events.filter(event => event.event === 'submit' && event.name.includes(`-${roleKey}-`)).length).toBeGreaterThan(0)
    }
  })

  /** Each refusal before prepare: its case, its run and its message (paths are known only once the hook ran). */
  const UP_FRONT_REFUSALS: readonly (readonly [string, string, () => string])[] = [
    ['a missing --durations file', 'missing-durations', () => `--durations ${join(root, 'no-such-durations.tsv')} cannot be read: no such file or directory (ENOENT)`],
    ['a state.json that is not JSON', 'state-not-json', () => `--resume: ${statePath('state-not-json')} is not JSON: `],
    ['a state.json that is no JSON object', 'state-not-object', () => `--resume: ${statePath('state-not-object')} is not a JSON object`],
    ['a state.json of another shape', 'state-wrong-shape', () => `--resume: ${statePath('state-wrong-shape')} is not an ad-gate state file`],
    ['an --out that is a file', 'out-is-file', () => `--out ${join(root, 'runs', 'out-is-file', 'out')} is not a directory`],
    ['a CSCB release with no tag in the kit checkout', 'unknown-cscb-tag', () => "claude-slack-channel-bots 1.2.3 has no tag v1.2.3 in the kit's checkout: fetch its tags"],
    ['a missing --candidate-install-sh', 'missing-install-sh', () => `--candidate-install-sh ${join(root, 'no-such-install.sh')} is no file`],
    [
      '--candidate-commit with no installer at that commit, the dist holding none',
      'commit-without-installer',
      () => `--candidate-commit ${tagCommit}: the AD checkout ${repo} has no ${tagCommit}:skills/install-agent-director/install.sh`,
    ],
    ['--only naming no script of the tag', 'only-unknown', () => '--only test-99 names no integration script of claude-slack-channel-bots 9.8.7'],
    ['--only naming test-13', 'only-test-13', () => `--only test-13 names test-13-switch-over.sh, which ${NOT_RUNNABLE}`],
    ['--only naming a -fmk-real- script', 'only-real-agent', () => `--only test-32 names test-32-fmk-real-order.sh, which ${NOT_RUNNABLE}`],
    ['--inject-fail naming no script of the tag', 'inject-unknown', () => '--inject-fail test-99 names no integration script of claude-slack-channel-bots 9.8.7'],
    ['--inject-fail naming a script outside the --only plan', 'inject-unplanned', () => '--inject-fail test-5 is not a planned script'],
  ]

  test.each(UP_FRONT_REFUSALS)('%s stops the gate (exit 2) before anything is prepared or submitted', (_label, name, message) => {
    expectRefusedUpFront(runs[name], message())
  })

  test.each([
    ['estimate-mixed', 1, 4, 1],
    ['estimate-two-releases', 2, 4, 2],
    ['estimate-single-slot', 1, 1, 3],
  ] as const)('%s records all unique work and the invocation serialized timing estimate', (name, releases, free, ordinaryRounds) => {
    const run = runs[name]
    const work = isolationWork()
    const timingSeconds = releases * work.timing
    const seconds = free === 1 ? releases * (work.ordinary + work.timing) : timingSeconds
    const choice = stateOf(run).shardChoice!
    expect(run.code).toBe(0)
    expect(choice.releases).toBe(releases)
    expect(choice.estimate).toEqual({
      perRelease: 4, jobs: 4 * releases, rounds: ordinaryRounds, seconds,
      workSeconds: work.ordinary + work.timing, timingSeconds,
    })
    // Both physical classes bootstrap. The unique-work estimate includes it
    // once (inside timing), unlike simply summing the two class totals.
    expect(choice.estimate!.workSeconds).toBeLessThan(work.ordinary + work.bootstrap + work.timing)
    expect(choice.estimate!.seconds).toBeGreaterThanOrEqual(timingSeconds)
    for (const text of [run.stdout, readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')]) {
      expect(text).toContain(`an estimated ${(seconds / 60).toFixed(1)} min`)
      expect(text).toContain(`${(timingSeconds / 60).toFixed(1)} min serialized timing work`)
      expect(text).toContain(`the longest release plans ${((work.ordinary + work.timing) / 60).toFixed(1)} min of scripts`)
    }
  })

  test('without --shards, the count is the fastest of 4-6 for the free slots, recorded with its reading and estimate and stated in the log and report.md', () => {
    const run = runs['slot-choice']
    const choice = stateOf(run).shardChoice
    const readAt = choice?.reading?.readAt ?? ''
    const text =
      `5 candidate shards per release, from 5 free scheduler slots (6 slots, 1 active, 0 queued at ${readAt}) shared by 1 release(s): ` +
      'an estimated 0.9 min (5 jobs in 1 round(s) of 0.9 min; the longest release plans 4.3 min of scripts), the fastest of 4-6'

    expect([run.code, listCalls(run)]).toEqual([0, 1])
    expect(choice).toEqual({
      source: 'slots',
      reading: { readAt: expect.any(String), limit: 6, active: 1, queued: 0, free: 5 },
      releases: 1,
      perRelease: 5,
      estimate: { perRelease: 5, jobs: 5, rounds: 1, seconds: SLOT_WORK_SECONDS / 5, workSeconds: SLOT_WORK_SECONDS },
    })
    expect(Number.isNaN(Date.parse(readAt))).toBe(false)
    expect(choice?.estimate).not.toHaveProperty('timingSeconds')
    expect([...submittedNames(run)].sort()).toEqual([1, 2, 3, 4, 5].map((k) => `adg-${CSCB_VERSION}-cand-s${k}`))
    expect(run.stdout).toContain(`ad-gate: shards: ${text}\n`)
    expect(readFileSync(join(run.out, `cscb-${CSCB_VERSION}`, 'report.md'), 'utf8')).toContain(`- Shards: ${text}\n`)
  })

  test('--shards sets the count without reading the slots, recorded with no reading or estimate', () => {
    const run = runs['shards-option']

    expect([run.code, listCalls(run)]).toEqual([0, 0])
    expect(stateOf(run).shardChoice).toEqual({ source: 'option', reading: null, releases: 1, perRelease: 2, estimate: null })
    expect(submittedNames(run).sort()).toEqual([`adg-${CSCB_VERSION}-cand-s1`, `adg-${CSCB_VERSION}-cand-s2`])
    expect(run.stdout).toContain('ad-gate: shards: 2 candidate shards per release, from --shards\n')
  })

  test('--resume reuses the recorded count and never reads the slots again, though they changed', () => {
    const first = runs['resume-slots']
    const resumed = runs['resume-slots-resumed']
    const choice = stateOf(resumed).shardChoice
    const shardsLine = resumed.stdout.split('\n').find((line) => line.startsWith('ad-gate: shards: '))

    expect([first.code, listCalls(first), submittedNames(first).length]).toEqual([2, 1, 4])
    expect([resumed.code, listCalls(resumed), submittedNames(resumed).length]).toEqual([0, 1, 4])
    expect([choice?.perRelease, choice?.reading?.free, choice?.reading?.queued]).toEqual([4, 4, 2])
    expect(shardsLine).toMatch(/^ad-gate: shards: 4 candidate shards per release, from 4 free scheduler slots \(6 slots, 0 active, 2 queued at .* \(recorded; --resume reuses it\)$/)
  })

  test('a dry run records no choice, so the real run after it reads the slots once at submission', () => {
    const dry = runs['dry-run-then-resume']
    const resumed = runs['dry-run-then-resume-resumed']

    expect([dry.code, dry.calls]).toEqual([0, [LIST_CALL]])
    expect([resumed.code, listCalls(resumed), submittedNames(resumed).sort(), resumed.prepared]).toEqual([0, 2, CAND_NAMES, ['cand']])
    expect(resumed.calls.findIndex((call) => call[0] === 'list')).toBe(0)
    expect(resumed.calls.slice(1).findIndex((call) => call[0] === 'list')).toBeLessThan(resumed.calls.slice(1).findIndex((call) => call[0] === 'submit'))
    expect(stateOf(resumed).shardChoice?.source).toBe('slots')
  })

  test.each([
    ['a negative count', 'list-bad-count', "jobsched list's output has no summary with active_slots_limit, active_slots_used and queued: give --shards N"],
    ['no summary', 'list-no-summary', "jobsched list's output has no summary with active_slots_limit, active_slots_used and queued: give --shards N"],
    ['output that is not JSON', 'list-not-json', "jobsched list's output is not JSON: "],
    ['output that is no JSON object', 'list-not-object', "jobsched list's output is not a JSON object"],
    ['a failed call', 'list-fails', 'jobsched list failed (exit 4): fake jobsched: list refused'],
  ] as const)('a slot reading with %s stops the gate (exit 2) before anything is submitted', (_label, name, message) => {
    const run = runs[name]
    const line = `ad-gate: ${message}`
    const lines = run.stderr.split('\n')

    expect([run.code, run.calls, run.prepared]).toEqual([2, [LIST_CALL], ['cand']])
    expect(message.endsWith(': ') ? lines.filter((each) => each.startsWith(line) && each.length > line.length) : lines.filter((each) => each === line)).toHaveLength(1)
    expect(run.stderr).not.toContain('(unexpected error)')
  })

  test('two releases: candidates stay longest first within each lane, ordinary shards precede the first wait and burst shards wait their turn', () => {
    const run = runs['two-releases']
    const state = stateOf(run)
    const firstWait = run.calls.findIndex((call) => call[0] === 'wait')
    const submits = run.calls.filter((call) => call[0] === 'submit')
    const candidateJobs = [CSCB_VERSION, SECOND_CSCB_VERSION].flatMap((version) => Object.values(state.versions[version].candidate.jobs))
    const beforeWait = run.calls.slice(0, firstWait).filter((call) => call[0] === 'submit')
    const firstJobIds = run.events.filter((event) => event.event === 'submit').slice(0, beforeWait.length).map((event) => event.id)
    const namesOf = (calls: readonly (readonly string[])[]): string[] => calls.map((call) => call[call.indexOf('--name') + 1])

    // One slot reading, then one fresh cross-run exclusive check per batch.
    expect([run.code, listCalls(run), state.shardChoice?.releases]).toEqual([0, 3, 2])
    expect(namesOf(submits.filter(isBurstSubmit)).map(name => name.replace(/-s\d+$/, ''))).toEqual([`adg-${CSCB_VERSION}-cand`, `adg-${SECOND_CSCB_VERSION}-cand`])
    const ordinary = submits.filter((call) => !isBurstSubmit(call))
    expect(ordinary.map(call => [optionsOf([jobsched, ...call]).get('--name')![0].replace(/-s\d+$/, ''), call.slice(call.indexOf('--') + 2)])).toEqual(
      ['test-5-alpha.sh', 'test-6-beta.sh', 'test-2-first.sh'].flatMap(file => [CSCB_VERSION, SECOND_CSCB_VERSION].map(version => [
        `adg-${version}-cand`, file === 'test-2-first.sh' ? [file, 'test-3-second.sh'] : [file],
      ])),
    )
    expect(beforeWait.filter((call) => !isBurstSubmit(call))).toEqual(ordinary)
    expect(beforeWait.filter(isBurstSubmit)).toHaveLength(1)
    expect(waitedIds(run.calls[firstWait]).sort()).toEqual(firstJobIds.sort())
    expect([...new Set(run.calls.filter((call) => call[0] === 'wait').flatMap(waitedIds))].sort()).toEqual(candidateJobs.sort())
    expect([releaseVerdict(run).outcome, releaseVerdict(run, SECOND_CSCB_VERSION).outcome]).toEqual(['pass', 'pass'])
    expect((JSON.parse(readFileSync(join(run.out, 'verdict.json'), 'utf8')) as { outcome: string }).outcome).toBe('pass')
  })

  test('two releases completed together: only the release needing its reference submits one', () => {
    const run = runs['two-releases-one-reference']
    const state = stateOf(run)
    const firstWait = run.calls.findIndex((call) => call[0] === 'wait')
    const refSubmit = run.calls.findIndex((call) => call[0] === 'submit' && call.includes(`adg-${SECOND_CSCB_VERSION}-ref-s1`))
    const waits = run.calls.filter((call) => call[0] === 'wait')
    const first = releaseVerdict(run)
    const second = releaseVerdict(run, SECOND_CSCB_VERSION)

    expect([run.code, run.prepared]).toEqual([0, ['cand', 'cand', 'ref']])
    expect(submittedNames(run).filter((name) => name.includes('-ref-'))).toEqual([`adg-${SECOND_CSCB_VERSION}-ref-s1`])
    expect(refSubmit).toBeGreaterThan(firstWait)
    expect(waitedIds(waits[waits.length - 1])).toEqual(Object.values(state.versions[SECOND_CSCB_VERSION].reference?.jobs ?? {}))
    expect([first.outcome, first.reference.ran]).toEqual(['pass', false])
    expect([second.outcome, second.reference.ran, second.verdict.excused]).toEqual(['pass', true, ['test-5-alpha.sh']])
    expect((JSON.parse(readFileSync(join(run.out, 'verdict.json'), 'utf8')) as { outcome: string }).outcome).toBe('pass')
  })

  test("staged completion: release A submits its reference before the next wait, alongside release B's pending candidates", () => {
    const run = runs['two-releases-staged-reference']
    const state = stateOf(run)
    const aCandidates = Object.values(state.versions[CSCB_VERSION].candidate.jobs)
    const bCandidates = Object.values(state.versions[SECOND_CSCB_VERSION].candidate.jobs)
    const aReferences = Object.values(state.versions[CSCB_VERSION].reference?.jobs ?? {})
    const waits = run.calls.flatMap((call, index) => call[0] === 'wait' ? [index] : [])
    const refSubmit = run.calls.findIndex((call) => call[0] === 'submit' && call.includes(`adg-${CSCB_VERSION}-ref-s1`))

    expect([run.code, run.prepared]).toEqual([0, ['cand', 'cand', 'ref']])
    expect([aCandidates.length, bCandidates.length, aReferences.length]).toEqual([3, 3, 1])
    expect(submittedNames(run).filter((name) => name.includes('-ref-'))).toEqual([`adg-${CSCB_VERSION}-ref-s1`])
    expect(waitedIds(run.calls[waits[0]]).sort()).toEqual([...aCandidates, ...bCandidates].sort())
    expect(refSubmit).toBeGreaterThan(waits[0])
    expect(refSubmit).toBeLessThan(waits[1])
    expect(waitedIds(run.calls[waits[1]]).sort()).toEqual([...aReferences, ...bCandidates].sort())
    expect(waits).toHaveLength(2)

    const a = releaseVerdict(run)
    const b = releaseVerdict(run, SECOND_CSCB_VERSION)
    expect([a.outcome, a.release, a.reference.ran, a.verdict.excused, a.verdict.reasons]).toEqual(['pass', true, true, ['test-5-alpha.sh'], []])
    expect([b.outcome, b.release, b.reference.ran, b.verdict.excused, b.verdict.reasons]).toEqual(['pass', true, false, [], []])
    expect((JSON.parse(readFileSync(join(run.out, 'verdict.json'), 'utf8')) as { outcome: string }).outcome).toBe('pass')
  })

  test('two releases, one with inputs that differ from its manifest: it fails without submitting, the other is submitted and judged, and the gate fails', () => {
    const run = runs['two-releases-bad-inputs']
    const second = releaseVerdict(run, SECOND_CSCB_VERSION)

    expect(run.code).toBe(1)
    expect(submittedNames(run).sort()).toEqual(CAND_NAMES)
    expect(releaseVerdict(run).outcome).toBe('pass')
    expect([second.outcome, new Set(kinds(second.verdict))]).toEqual(['fail', new Set(['manifest-mismatch'])])
    expect((JSON.parse(readFileSync(join(run.out, 'verdict.json'), 'utf8')) as { outcome: string }).outcome).toBe('fail')
    expect(run.stdout).toMatch(/^ad-gate: verdict: FAIL: /m)
  })
})

// --- Module properties ---

describe('module properties', () => {
  test('a fresh import adds no SIGINT, SIGTERM, SIGHUP, uncaughtException or unhandledRejection listener', async () => {
    const events = ['SIGINT', 'SIGTERM', 'SIGHUP', 'uncaughtException', 'unhandledRejection'] as const
    const before = events.map((event) => process.listenerCount(event))

    const fresh = await import(`../scripts/ad-gate/ad-gate.ts?fresh=${crypto.randomUUID()}`)

    expect(events.map((event) => process.listenerCount(event))).toEqual(before)
    const exported = [fresh.planShards, fresh.planShardsWithNotes, fresh.planProblems, fresh.parseRunLog, fresh.gateVerdict, fresh.submitCommands]
    expect(exported.map((value) => typeof value)).toEqual(Array(exported.length).fill('function'))
  })
})
