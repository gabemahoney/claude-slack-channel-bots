import { thisLaunchRowOf, timedOutReuseNewLifeLine } from '../src/session-manager.ts'
import { recordSequenceStarts } from './test-helpers/recovery-harness.ts'
import { errInstanceIdCollision } from './test-helpers/agent-director-stub.ts'


import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT, LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE } from '../src/ad-error-class.ts'
import { durableUnlinkSync, durableWriteFileSync, type DurableWriteFs } from '../src/atomic-write.ts'
import {
  CONFIG_NOT_REGULAR_FILE_CODE,
  configReadFailurePredicate,
  MAX_RELOAD_FILE_BYTES,
  type PersonaConfigFs,
} from '../src/config.ts'
import { LATCH_CASE_CONFLICTING_LABELS, latchRowStateRead, REFUSED_OPERATION_BRING_UP } from '../src/conflict-latch.ts'
import { isHandoffBindingInWindow, type HandoffDiscard } from '../src/handoff-binding.ts'
import { AGENT_DIRECTOR_DEAD_STATES, AGENT_DIRECTOR_LIVE_STATES, AGENT_DIRECTOR_PENDING_STATE } from '../src/liveness-reading.ts'
import { errnoSuffix } from '../src/persona-credentials.ts'
import { personaInstanceId, renderPersonaRef } from '../src/persona-identity.ts'
import {
  loadRetiredKeyStore,
  parseRetiredKeys,
  readRetiredKeysAtStart,
  RETIRED_KEY_CAUSE_ABSENT_AT_START,
  RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY,
  RETIRED_KEY_CAUSE_REMOVED,
  RETIRED_KEY_CAUSES,
  RETIRED_KEY_WRITTEN_HELD,
  RETIRED_KEY_WRITTEN_MARK_CLEARED,
  RETIRED_KEYS_FILE_NAME,
  RETIRED_KEYS_FORMAT_VERSION,
  RETIRED_KEYS_HANDOFF_FORMAT_VERSION,
  RETIRED_KEYS_LOG_PREFIX,
  RETIRED_KEYS_NOT_RECORDED,
  RETIRED_KEYS_REMOVED,
  RETIRED_KEYS_UNCHANGED,
  RETIRED_KEYS_UNREADABLE_LABEL,
  RETIRED_KEYS_WRITE_FAILED,
  RETIRED_KEYS_WRITTEN,
  restoreReviewedRetirement,
  retiredReviewRecovery,
  retiredKeysCannotClearLine,
  retiredKeysCannotDiscardHandoffsAtStartLine,
  retiredKeysCannotPutHandoffLine,
  retiredKeysCannotRemoveHandoffLine,
  retiredKeysHandoffsCarriedLine,
  validateRetiredReviewRecovery,
  retiredKeysCannotMarkLine,
  retiredKeysCannotRecordLine,
  retiredKeysCannotRestoreEmptyLine,
  retiredKeysCannotRestoreLine,
  retiredKeysCarriedSuffix,
  retiredKeysClearedLine,
  retiredKeysMarkedLine,
  retiredKeysPath,
  retiredKeysRecordedLine,
  retiredKeysRestoredEmptyRemovedLine,
  retiredKeysRestoredEmptyWrittenLine,
  retiredKeysRestoredLine,
  retiredKeysUnreadableMessage,
  retiredKeyWrittenText,
  serializeRetiredKeys,
  type RetiredKeyCause,
  type RetiredKeyEntry,
  type RetiredKeyRecord,
  type RetiredKeysRecordResult,
  type RetiredKeyStore,
  type RetiredKeysWriter,
} from '../src/retired-keys.ts'
import {
  decideOwnRowRead,
  decideRetiredEntryClear,
  RETIRED_ENTRY_CLEARING_STATES,
  ROW_READ_LAUNCH_START_NOT_RECORDED,
  ROW_READ_NO_DECISION,
  type RowReadDecision,
  type RowReadRow,
} from '../src/row-read-rules.ts'
import { readPersonaRowState, RETRY_ROW_READ_SITE, SPAWN_ACTION_FRESH_RETIRED, SPAWN_ACTION_RETRYING } from '../src/session-manager.ts'
import { recordStartupError } from '../src/startup-errors.ts'
import { cannedGetResult, cannedListRow, cannedStatusResult, errSpawnNotFound, provenanceNote } from './test-helpers/agent-director-stub.ts'
import {
  LAUNCH_START_ANOTHER_CALLERS_ID,
  LAUNCH_START_READ_SHAPES,
  NO_LAUNCH_START_FORM_NAMES,
  NO_LAUNCH_START_FORMS,
  type LaunchStartReadShape,
} from './test-helpers/conflict-cases.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import { createFakeClock, type FakeClock } from './test-helpers/fake-clock.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { hostSafeChildEnv, osTempDir } from './test-helpers/host-safe-env.ts'
import { lineParts } from './test-helpers/line-parts.ts'
import { readStartupEntries, type StartupEntry } from './test-helpers/persona-notifier.ts'
import {
  makeRecoveryHarness,
  personaOf,
  personaRow,
  recordCallOrder,
  retiredEntryClearedLine,
  retiredKeyLinesIn,
  retryNow,
  reuseSpawnOf,
  scriptTimedLaunch,
  type RecoveryHarness,
  type TimedLaunch,
  type TimedLaunchOptions
} from './test-helpers/recovery-harness.ts'
import {
  handoffBindingFor,
  readHandoffBindings,
  readRetiredKeysRecord,
  retiredKeysRecordOf,
  RFC3339_UTC,
  SAMPLE_NEW_LIFE_BEGUN_AT,
  SAMPLE_RETIRED_AT,
  writeRetiredKeysRecord,
  type RetiredKeySeed,
} from './test-helpers/retired-keys.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** The fake clock's start: a whole second, so every stamp is distinct from the helper's samples. */
const START_MS = Date.UTC(2026, 9, 2, 9, 30, 0)

let root: string
/** The state directory under test. */
let dir: string
/** The startup-errors log directory (`recordStartupError`'s `logDir`). */
let logDir: string
let savedStateDirEnv: string | undefined
/** Keep each reopened store's outputs, including attempts that never reached disk. */
let storeOutputs: Pick<Rig, 'logs' | 'writes' | 'removes'>[]

beforeEach(() => {
  storeOutputs = []
  root = mkdtempSync(join(tmpdir(), 'cscb-retired-keys-'))
  dir = join(root, 'state')
  logDir = join(root, 'logs')
  mkdirSync(dir)
  savedStateDirEnv = process.env['SLACK_STATE_DIR']
})

afterEach(() => {
  try {
    // Refusal cases can put hostile input or a FIFO in dir. Only store writers
    // produce output there. An unlink can leave just the attempted images.
    const files = storeOutputs.some(({ writes }) => writes.length > 0) ? writtenFile(dir) : undefined
    assertNoLeak({ storeOutputs, files })
  } finally {
    if (savedStateDirEnv === undefined) delete process.env['SLACK_STATE_DIR']
    else process.env['SLACK_STATE_DIR'] = savedStateDirEnv
    rmSync(root, { recursive: true, force: true })
  }
})

/** An errno-style error, as `node:fs` throws. */
function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: injected failure`), { code })
}

/** How the store's lines name its file: its path JSON-quoted. */
function fileOf(rig: Rig): string {
  return JSON.stringify(rig.store.path)
}

/**
 * `line` is `build`'s line with a failed write's detail in its place: the
 * head before the detail followed by `failure`'s errno (`errnoSuffix`, how
 * the detail starts), and the tail after it.
 */
function expectWithWriteDetail(line: string, build: (detail: string) => string, failure: Error): void {
  const [head, tail] = lineParts(build) as [string, string]
  expect(line.startsWith(`${head}${errnoSuffix(failure)}`)).toBe(true)
  expect(line.endsWith(tail)).toBe(true)
}

/** What `act` throws; fails when it returns. */
function thrownBy(act: () => unknown): NodeJS.ErrnoException {
  try {
    act()
  } catch (err) {
    return err as NodeJS.ErrnoException
  }
  throw new Error('expected a throw; none came')
}

/** The record file's bytes, or null when there is none. */
function fileBytes(): Uint8Array | null {
  const path = retiredKeysPath(dir)
  return existsSync(path) ? new Uint8Array(readFileSync(path)) : null
}

/** A store over `dir` and what it did: its writer's and remover's calls, its log lines. */
interface Rig {
  store: RetiredKeyStore
  clock: FakeClock
  logs: string[]
  /** The bytes of every writer call, failed ones included. */
  writes: Uint8Array[]
  removes: string[]
  /** Thrown by every writer call while set, before the file is touched. */
  writeFails: Error | undefined
  /** Thrown by every remover call while set, before the file is touched. */
  removeFails: Error | undefined
  /** The clock's time as the store writes it. */
  stamp(): string
}

/**
 * Load the store over `dir` with a fake clock and recording writer and
 * remover over the real durable primitives. `write` replaces the writer (a
 * `DurableWriteFs` seam). Fails unless the store loads.
 */
function openStore(opts: { write?: RetiredKeysWriter; clock?: FakeClock } = {}): Rig {
  const clock = opts.clock ?? createFakeClock({ start: START_MS })
  const rig: Rig = {
    store: undefined as unknown as RetiredKeyStore,
    clock,
    logs: [],
    writes: [],
    removes: [],
    writeFails: undefined,
    removeFails: undefined,
    stamp: () => new Date(clock.now()).toISOString(),
  }
  storeOutputs.push({ logs: rig.logs, writes: rig.writes, removes: rig.removes })
  const loaded = loadRetiredKeyStore(dir, {
    log: (line) => rig.logs.push(line),
    now: () => clock.now(),
    write: (path, bytes) => {
      rig.writes.push(bytes)
      if (rig.writeFails !== undefined) throw rig.writeFails
      ;(opts.write ?? durableWriteFileSync)(path, bytes)
    },
    remove: (path) => {
      rig.removes.push(path)
      if (rig.removeFails !== undefined) throw rig.removeFails
      return durableUnlinkSync(path)
    },
  })
  if (loaded.kind !== 'loaded') throw new Error(`the store did not load: ${loaded.message}`)
  rig.store = loaded.store
  return rig
}

/** The record a fresh store over `dir` reads (a new server instance). */
function freshRecord(): RetiredKeyRecord {
  return openStore().store.snapshot().entries
}

/** Two retired keys: `alpha` marked, `beta` not. */
const SEED: Readonly<Record<string, RetiredKeySeed>> = {
  alpha: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: true },
  beta: { cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY },
}

// ---------------------------------------------------------------------------
// The contract's values (the one place they are typed)
// ---------------------------------------------------------------------------

describe('the record\'s fixed values', () => {
  test('pin: the file name, the format version, the three causes in the format\'s order and the startup-errors class', () => {
    expect(RETIRED_KEYS_HANDOFF_FORMAT_VERSION).toBe(2)
    expect([RETIRED_KEYS_FILE_NAME, RETIRED_KEYS_FORMAT_VERSION, [...RETIRED_KEY_CAUSES], RETIRED_KEYS_UNREADABLE_LABEL]).toEqual([
      'retired-keys.json',
      1,
      ['removed', 'destructive-modify', 'absent-at-start'],
      'retired-keys-unreadable',
    ])
  })
})

// ---------------------------------------------------------------------------
// Location
// ---------------------------------------------------------------------------

describe('where the record lives', () => {
  test('a store over a state directory writes exactly <dir>/<file name> and leaves no temporary file', () => {
    const rig = openStore()
    expect(rig.store.path).toBe(join(dir, RETIRED_KEYS_FILE_NAME))

    expect(rig.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome).toBe(RETIRED_KEYS_WRITTEN)

    expect(readdirSync(dir)).toEqual([RETIRED_KEYS_FILE_NAME])
  })

  test('with no directory given, the path follows SLACK_STATE_DIR as it is at call time; a given directory wins', () => {
    const first = join(root, 'first')
    const second = join(root, 'second')
    process.env['SLACK_STATE_DIR'] = first
    expect(retiredKeysPath()).toBe(join(first, RETIRED_KEYS_FILE_NAME))
    process.env['SLACK_STATE_DIR'] = second
    expect(retiredKeysPath()).toBe(join(second, RETIRED_KEYS_FILE_NAME))
    expect(retiredKeysPath(dir)).toBe(join(dir, RETIRED_KEYS_FILE_NAME))
  })

  test('a new store over the same directory reads what an earlier one wrote (a server restart)', async () => {
    const earlier = openStore()
    earlier.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED }, { key: 'beta', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY }])
    await earlier.clock.advance(1_000)
    earlier.store.mark('alpha')

    const later = openStore()
    expect(later.store.keys()).toEqual(['alpha', 'beta'])
    expect(later.store.snapshot().entries).toEqual(earlier.store.snapshot().entries)
    expect(later.store.isMarked('alpha')).toBe(true)
    expect(later.store.isMarked('beta')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Format and round trip
// ---------------------------------------------------------------------------

describe('the record\'s format and round trip', () => {
  test('wire bytes pin sorted keys, marks, unusual names, UTF-8, millisecond payloads and the final newline', () => {
    const seeds: Record<string, RetiredKeySeed> = {
      'é !': { cause: RETIRED_KEY_CAUSE_REMOVED },
      ['__proto__']: { cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, mark: true },
    }
    const record = retiredKeysRecordOf(seeds)
    const handoffs = new Map([
      ['z', handoffBindingFor('z', START_MS + 123, 317)],
      ['constructor', handoffBindingFor('λ', START_MS + 9, 1)],
    ])
    const keys = `  "keys": {
    "__proto__": {
      "retired_at": "2026-05-24T12:00:00.000Z",
      "cause": "destructive-modify",
      "new_life_begun_at": "2026-05-24T12:05:00.000Z"
    },
    "é !": {
      "retired_at": "2026-05-24T12:00:00.000Z",
      "cause": "removed",
      "new_life_begun_at": null
    }
  }`
    const v1 = new TextEncoder().encode('{\n  "version": 1,\n' + keys + '\n}\n')
    const v2 = new TextEncoder().encode('{\n  "version": 2,\n' + keys + `,
  "handoffs": {
    "constructor": {
      "from_agent": "agent-λ",
      "request_id": "request-λ",
      "acknowledged_at": "2026-10-02T09:30:00.009Z",
      "window_ms": 1
    },
    "z": {
      "from_agent": "agent-z",
      "request_id": "request-z",
      "acknowledged_at": "2026-10-02T09:30:00.123Z",
      "window_ms": 317
    }
  }
}
`)
    expect(serializeRetiredKeys(record)).toEqual(v1)
    expect(serializeRetiredKeys(record, new Map())).toEqual(v1)
    expect(readHandoffBindings(dir)).toBeNull()
    writeRetiredKeysRecord(dir, seeds, handoffs)
    expect(fileBytes()).toEqual(v2)
    expect(parseRetiredKeys(v2)).toEqual({ ok: true, record, handoffs })
    expect(readRetiredKeysRecord(dir)).toEqual(record)
    expect(readHandoffBindings(dir)).toEqual(handoffs)
    const { store, writes } = openStore()
    for (const [key, binding] of handoffs) expect(store.handoffBinding(key)).toEqual(binding)
    expect(store.snapshot().entries).toEqual(record)
    expect(writes).toEqual([])
    assertNoLeak(writtenFile(dir))
  })

  test('the parser reads back exactly what the serialiser writes: every cause, a mark and none, and keys that are no persona key', () => {
    const record = retiredKeysRecordOf({
      ...Object.fromEntries(RETIRED_KEY_CAUSES.map((cause) => [`key-${cause}`, { cause }])),
      'Not A Persona Key!': { cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, mark: true },
      ['__proto__']: { cause: RETIRED_KEY_CAUSE_REMOVED },
    })
    const parsed = parseRetiredKeys(serializeRetiredKeys(record))
    expect(parsed).toEqual({ ok: true, record, handoffs: new Map() })
    expect(parseRetiredKeys(serializeRetiredKeys(new Map()))).toEqual({ ok: true, record: new Map(), handoffs: new Map() })
  })

  test('the store\'s record, mark and clear read back through a fresh store and the helper: version 1, the clock\'s RFC 3339 UTC times, a new key unmarked', async () => {
    const rig = openStore()
    const recordedAt = rig.stamp()
    rig.store.record([...RETIRED_KEY_CAUSES.map((cause) => ({ key: `key-${cause}`, cause })), { key: 'gone', cause: RETIRED_KEY_CAUSE_REMOVED }])
    await rig.clock.advance(5_000)
    const markedAt = rig.stamp()
    const marked = `key-${RETIRED_KEY_CAUSE_REMOVED}`
    rig.store.mark(marked)
    rig.store.clear('gone')

    const expected = new Map(
      RETIRED_KEY_CAUSES.map((cause) => [`key-${cause}`, { retiredAt: recordedAt, cause, newLifeBegunAt: `key-${cause}` === marked ? markedAt : null }]),
    )
    expect(freshRecord()).toEqual(expected)
    expect(readRetiredKeysRecord(dir)).toEqual(expected)
    expect(JSON.parse(new TextDecoder().decode(fileBytes()!)).version).toBe(RETIRED_KEYS_FORMAT_VERSION)
    for (const stamp of [recordedAt, markedAt]) expect(stamp).toMatch(RFC3339_UTC)
    expect(rig.store.entry(`key-${RETIRED_KEY_CAUSE_ABSENT_AT_START}`)!.newLifeBegunAt).toBeNull()
  })

  test('helper round trip: what writeRetiredKeysRecord writes the store reads, and what the store writes readRetiredKeysRecord reads; an absent file reads null, an empty record an empty map', () => {
    expect(readRetiredKeysRecord(dir)).toBeNull()
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    expect(rig.store.snapshot().entries).toEqual(retiredKeysRecordOf(SEED))
    expect(rig.store.entry('alpha')!.newLifeBegunAt).toBe(SAMPLE_NEW_LIFE_BEGUN_AT)

    rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
    expect(readRetiredKeysRecord(dir)).toEqual(rig.store.snapshot().entries)

    for (const key of rig.store.keys()) rig.store.clear(key)
    expect(readRetiredKeysRecord(dir)).toEqual(new Map())
  })

  test('writeRetiredKeysRecord writes exactly the serialiser\'s bytes for its seeds: a given retired_at and mark time kept, true the sample mark, false, null or unset no mark', () => {
    const givenRetiredAt = new Date(START_MS).toISOString()
    const givenMark = new Date(START_MS + 1_000).toISOString()
    const seeds: Readonly<Record<string, RetiredKeySeed>> = {
      given: { cause: RETIRED_KEY_CAUSE_REMOVED, retiredAt: givenRetiredAt, mark: givenMark },
      sample: { cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, mark: true },
      off: { cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, mark: false },
      none: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: null },
      unset: { cause: RETIRED_KEY_CAUSE_REMOVED },
    }
    const expected: RetiredKeyRecord = new Map([
      ['given', { retiredAt: givenRetiredAt, cause: RETIRED_KEY_CAUSE_REMOVED, newLifeBegunAt: givenMark }],
      ['sample', { retiredAt: SAMPLE_RETIRED_AT, cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, newLifeBegunAt: SAMPLE_NEW_LIFE_BEGUN_AT }],
      ['off', { retiredAt: SAMPLE_RETIRED_AT, cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, newLifeBegunAt: null }],
      ['none', { retiredAt: SAMPLE_RETIRED_AT, cause: RETIRED_KEY_CAUSE_REMOVED, newLifeBegunAt: null }],
      ['unset', { retiredAt: SAMPLE_RETIRED_AT, cause: RETIRED_KEY_CAUSE_REMOVED, newLifeBegunAt: null }],
    ])
    expect(retiredKeysRecordOf(seeds)).toEqual(expected)

    expect(writeRetiredKeysRecord(dir, seeds)).toBe(retiredKeysPath(dir))

    expect(fileBytes()).toEqual(new Uint8Array(serializeRetiredKeys(expected)))
    expect(readdirSync(dir)).toEqual([RETIRED_KEYS_FILE_NAME])
    expect(readRetiredKeysRecord(dir)).toEqual(expected)
  })

  test('writeRetiredKeysRecord refuses the real home (the launch-time home), the OS temp directory itself and a directory outside it, writing nothing', () => {
    // When the launch-time home is a scratch HOME under the OS temp directory
    // (`HOME=$(mktemp -d)`), only the real-home rule refuses it.
    for (const refused of [homedir(), osTempDir(), '/']) {
      const path = retiredKeysPath(refused)
      const existed = existsSync(path)
      expect(() => writeRetiredKeysRecord(refused, SEED)).toThrow(writeRetiredKeysRecord.name)
      expect(() => writeRetiredKeysRecord(refused, SEED, new Map([['p', handoffBindingFor('p', START_MS)]]))).toThrow(writeRetiredKeysRecord.name)
      expect(existsSync(path)).toBe(existed)
    }
  })

  test('readRetiredKeysRecord throws, naming the file and the parser\'s problem, on a record the parser refuses, and rethrows a read failure other than a missing file', () => {
    const path = writeRetiredKeysRecord(dir, SEED)
    const truncated = readFileSync(path).subarray(0, 40)
    writeFileSync(path, truncated)
    const parsed = parseRetiredKeys(truncated)
    if (parsed.ok) throw new Error('the truncated record parsed')
    const refused = thrownBy(() => readRetiredKeysRecord(dir))
    assertNoLeak({ parsed, refused })
    expect(refused.message).toContain(readRetiredKeysRecord.name)
    expect(refused.message).toContain(path)
    expect(refused.message).toContain(parsed.problem)

    rmSync(path)
    mkdirSync(path)
    const unreadable = thrownBy(() => readRetiredKeysRecord(dir))
    assertNoLeak(unreadable)
    expect(unreadable.code).toBe('EISDIR')
  })
})

// ---------------------------------------------------------------------------
// The primitives
// ---------------------------------------------------------------------------

describe('record, mark and clear', () => {
  test('a batch is one write; a new key gets the clock\'s time, its cause and no mark', () => {
    const rig = openStore()
    const result = rig.store.record([
      { key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED },
      { key: 'beta', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY },
      { key: 'gamma', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START },
    ])
    expect(result.outcome).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.writes).toHaveLength(1)
    expect(rig.store.entry('beta')).toEqual({ retiredAt: rig.stamp(), cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, newLifeBegunAt: null })
  })

  test('re-recording a marked key clears its mark and updates retired_at and cause, in one write', async () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    await rig.clock.advance(60_000)

    expect(rig.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY }]).outcome).toBe(RETIRED_KEYS_WRITTEN)

    expect(rig.writes).toHaveLength(1)
    const now: RetiredKeyEntry = { retiredAt: rig.stamp(), cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, newLifeBegunAt: null }
    expect(rig.store.entry('alpha')).toEqual(now)
    expect(readRetiredKeysRecord(dir)!.get('alpha')).toEqual(now)
  })

  test('re-recording an unmarked key with any cause makes no writer call and leaves its entry', () => {
    writeRetiredKeysRecord(dir, SEED)
    const before = fileBytes()
    const rig = openStore()

    const result = rig.store.record([{ key: 'beta', cause: RETIRED_KEY_CAUSE_REMOVED }])

    expect(result.outcome).toBe(RETIRED_KEYS_UNCHANGED)
    expect(rig.writes).toEqual([])
    expect(rig.store.entry('beta')).toEqual(retiredKeysRecordOf(SEED).get('beta'))
    expect(fileBytes()).toEqual(before)
    expect(rig.logs).toEqual([])
  })

  test.each([
    ['an empty key', '', RETIRED_KEY_CAUSE_REMOVED],
    ['an unknown cause', 'alpha', 'retired'],
  ])('record throws a RangeError on %s before any change or write', (_label, key, cause) => {
    const rig = openStore()
    expect(() => rig.store.record([{ key: 'ok', cause: RETIRED_KEY_CAUSE_REMOVED }, { key, cause } as never])).toThrow(RangeError)
    expect(rig.writes).toEqual([])
    expect(rig.store.keys()).toEqual([])
  })

  test('mark sets the clock\'s time in one write; a key not recorded, or already marked, writes nothing', async () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    await rig.clock.advance(1_000)

    expect(rig.store.mark('gamma')).toBe(RETIRED_KEYS_NOT_RECORDED)
    expect(rig.store.mark('alpha')).toBe(RETIRED_KEYS_UNCHANGED)
    expect(rig.writes).toEqual([])

    expect(rig.store.mark('beta')).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.writes).toHaveLength(1)
    expect(readRetiredKeysRecord(dir)!.get('beta')!.newLifeBegunAt).toBe(rig.stamp())
  })

  test('clear removes only that key\'s entry in one write; a key not recorded writes nothing; clearing the last entry writes an empty record', () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()

    expect(rig.store.clear('gamma')).toBe(RETIRED_KEYS_NOT_RECORDED)
    expect(rig.writes).toEqual([])

    expect(rig.store.clear('alpha')).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.writes).toHaveLength(1)
    expect(readRetiredKeysRecord(dir)).toEqual(new Map([['beta', retiredKeysRecordOf(SEED).get('beta')!]]))

    expect(rig.store.clear('beta')).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.removes).toEqual([])
    expect(readRetiredKeysRecord(dir)).toEqual(new Map())
  })

  test('each change and each failed write logs one line naming the file; a change that writes nothing logs nothing; a throwing log changes nothing', () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    rig.store.record([{ key: 'beta', cause: RETIRED_KEY_CAUSE_REMOVED }])
    rig.store.mark('alpha')
    rig.store.clear('gamma')
    expect(rig.logs).toEqual([])

    rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    rig.store.mark('gamma')
    const failure = errnoError('EIO')
    rig.writeFails = failure
    rig.store.clear('gamma')
    expect(rig.logs).toHaveLength(3)
    for (const line of rig.logs) {
      expect(line.startsWith(RETIRED_KEYS_LOG_PREFIX)).toBe(true)
      expect(line).toContain(rig.store.path)
    }
    expectWithWriteDetail(rig.logs[2]!, (detail) => retiredKeysCannotClearLine('gamma', fileOf(rig), undefined, detail), failure)

    const loaded = loadRetiredKeyStore(dir, { log: line => { rig.logs.push(line); throw new Error('log down') } })
    expect(loaded.kind).toBe('loaded')
    if (loaded.kind === 'loaded') expect(loaded.store.clear('gamma')).toBe(RETIRED_KEYS_WRITTEN)
  })

  // each retired-key record change, through its builder. The
  // recording's `described` is what it says of each key written
  // (`retiredKeyWrittenText`).
  test('a record, a mark and a clear (with and without the read that cleared it) each log the line their builder gives', () => {
    const rig = openStore()
    const file = JSON.stringify(rig.store.path)
    const onRead = 'a status read of its new life'

    rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    rig.store.mark('gamma')
    rig.store.clear('gamma', onRead)
    rig.store.record([{ key: 'delta', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
    rig.store.clear('delta')

    expect(rig.logs).toEqual([
      retiredKeysRecordedLine(retiredKeyWrittenText('gamma', RETIRED_KEY_CAUSE_REMOVED), file, ''),
      retiredKeysMarkedLine('gamma', file, ''),
      retiredKeysClearedLine('gamma', file, onRead, ''),
      retiredKeysRecordedLine(retiredKeyWrittenText('delta', RETIRED_KEY_CAUSE_ABSENT_AT_START), file, ''),
      retiredKeysClearedLine('delta', file, undefined, ''),
    ])
    assertNoLeak(rig.logs)
  })
})

describe('restore puts back the record held before a batch', () => {
  test('after a written batch: the keys it recorded removed, the mark it cleared restored, earlier keys kept, the previous bytes exactly', async () => {
    writeRetiredKeysRecord(dir, SEED)
    const before = fileBytes()
    const rig = openStore()
    await rig.clock.advance(1_000)
    const { outcome, snapshot } = rig.store.record([
      { key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED },
      { key: 'gamma', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY },
    ])
    expect(outcome).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.store.isMarked('alpha')).toBe(false)

    expect(rig.store.restore(snapshot)).toEqual({ outcome: RETIRED_KEYS_WRITTEN, removedHandoffs: [] })

    expect(fileBytes()).toEqual(before)
    expect(rig.store.snapshot().entries).toEqual(retiredKeysRecordOf(SEED))
    expect(freshRecord()).toEqual(retiredKeysRecordOf(SEED))
  })

  test.each([
    ['an absent file stays absent', false],
    ['a file holding an empty record is removed', true],
  ])('to a record that was empty: %s', (_label, emptyFile) => {
    if (emptyFile) writeRetiredKeysRecord(dir, {})
    const rig = openStore()
    const { snapshot } = rig.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED }])

    expect(rig.store.restore(snapshot)).toEqual({ outcome: RETIRED_KEYS_REMOVED, removedHandoffs: [] })

    expect(readdirSync(dir)).toEqual([])
    expect(rig.store.keys()).toEqual([])
  })

  test('to an empty record whose file cannot be removed: an empty record is written in its place', () => {
    const rig = openStore()
    const { snapshot } = rig.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED }])
    rig.removeFails = errnoError('EACCES')

    expect(rig.store.restore(snapshot)).toEqual({ outcome: RETIRED_KEYS_WRITTEN, removedHandoffs: [] })

    expect(readRetiredKeysRecord(dir)).toEqual(new Map())
    expect(rig.store.keys()).toEqual([])
  })

  // a restore, written or failed, is a record change; it logs one
  // line, after the batch's own, its builder's for the form the restore took.
  // Rows: the form, what the record held before the batch (null: no file),
  // the failures, and the line's check.
  test.each<[string, Readonly<Record<string, RetiredKeySeed>> | null, { remove?: Error; write?: Error }, (rig: Rig, line: string) => void]>([
    ['a record held before, written back', { beta: { cause: RETIRED_KEY_CAUSE_REMOVED } }, {}, (rig, line) => expect(line).toBe(retiredKeysRestoredLine(fileOf(rig)))],
    [
      'a record held before, whose write fails',
      { beta: { cause: RETIRED_KEY_CAUSE_REMOVED } },
      { write: errnoError('EIO') },
      (rig, line) => expectWithWriteDetail(line, (detail) => retiredKeysCannotRestoreLine(fileOf(rig), detail), rig.writeFails!),
    ],
    ['an empty record, its file removed', null, {}, (rig, line) => expect(line).toBe(retiredKeysRestoredEmptyRemovedLine(fileOf(rig)))],
    [
      'an empty record whose remove fails, written empty',
      null,
      { remove: errnoError('EACCES') },
      (rig, line) => expect(line).toBe(retiredKeysRestoredEmptyWrittenLine(fileOf(rig), errnoSuffix(rig.removeFails))),
    ],
    [
      'an empty record whose remove and write both fail',
      null,
      { remove: errnoError('EACCES'), write: errnoError('EIO') },
      (rig, line) => expectWithWriteDetail(line, (detail) => retiredKeysCannotRestoreEmptyLine(fileOf(rig), errnoSuffix(rig.removeFails), detail), rig.writeFails!),
    ],
  ])('%s: one line after the batch\'s own, its builder\'s', (_label, seed, fails, check) => {
    if (seed !== null) writeRetiredKeysRecord(dir, seed)
    const rig = openStore()
    const { snapshot } = rig.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED }])
    rig.removeFails = fails.remove
    rig.writeFails = fails.write

    rig.store.restore(snapshot)

    expect(rig.logs).toHaveLength(2)
    check(rig, rig.logs[1]!)
    assertNoLeak(rig.logs)
  })

  test('a restore that cannot remove or write leaves the keys it could not remove retired, in memory and in the file', () => {
    const rig = openStore()
    const { snapshot } = rig.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED }])
    const written = fileBytes()
    rig.removeFails = errnoError('EACCES')
    rig.writeFails = errnoError('EIO')

    expect(rig.store.restore(snapshot)).toEqual({ outcome: RETIRED_KEYS_WRITE_FAILED, removedHandoffs: [] })

    expect(rig.store.isRecorded('alpha')).toBe(true)
    expect(fileBytes()).toEqual(written)
  })

  test('the restored record keeps the keys and marks held only in memory before the batch', async () => {
    writeRetiredKeysRecord(dir, { beta: { cause: RETIRED_KEY_CAUSE_REMOVED } })
    const rig = openStore()
    rig.writeFails = errnoError('EIO')
    rig.store.record([{ key: 'held', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
    const heldAt = rig.stamp()
    await rig.clock.advance(1_000)
    rig.store.mark('beta')
    const markedAt = rig.stamp()
    rig.writeFails = undefined
    await rig.clock.advance(1_000)

    const { outcome, snapshot } = rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    expect(outcome).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.store.restore(snapshot)).toEqual({ outcome: RETIRED_KEYS_WRITTEN, removedHandoffs: [] })

    const expected = new Map<string, RetiredKeyEntry>([
      ['beta', { retiredAt: SAMPLE_RETIRED_AT, cause: RETIRED_KEY_CAUSE_REMOVED, newLifeBegunAt: markedAt }],
      ['held', { retiredAt: heldAt, cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, newLifeBegunAt: null }],
    ])
    expect(rig.store.snapshot().entries).toEqual(expected)
    expect(freshRecord()).toEqual(expected)
  })
})

// ---------------------------------------------------------------------------
// The start read
// ---------------------------------------------------------------------------

/** The startup-errors entries the real `recordStartupError` wrote to the temp `logDir`, each as its class and text. */
function startupEntries(): StartupEntry[] {
  return readStartupEntries(logDir)
}

/** The one `retired-keys-unreadable` entry the start read writes for the record at `path` with `problem`. */
function unreadableEntry(path: string, problem: string): StartupEntry {
  return { classLabel: RETIRED_KEYS_UNREADABLE_LABEL, text: retiredKeysUnreadableMessage(path, problem) }
}

/** The start read over `dir`, recording through the real `recordStartupError` into the temp `logDir`. */
function startRead(readFs?: Partial<PersonaConfigFs>, logs: string[] = []) {
  const outcome = readRetiredKeysAtStart(dir, {
    log: (line) => logs.push(line),
    readFs,
    recordStartupError: (classLabel, message) => recordStartupError(classLabel, message, undefined, { logDir }),
  })
  assertNoLeak({ outcome, logs, entries: outcome.kind === 'refused' ? writtenFile(logDir) : undefined })
  return outcome
}

/** The seed's bytes, as the serialiser writes them. */
const seededBytes = (): Uint8Array => serializeRetiredKeys(retiredKeysRecordOf(SEED))

/** The seed's serialised record, parsed, altered by `alter` (which may return a replacement) and written back as JSON. */
function altered(alter: (doc: Record<string, any>) => unknown, seed = seededBytes()): Uint8Array {
  const doc = JSON.parse(new TextDecoder().decode(seed))
  const out = alter(doc)
  return new TextEncoder().encode(JSON.stringify(out === undefined ? doc : out))
}

/** `bytes` with `prefix` in front. */
const prefixed = (prefix: number[], bytes: Uint8Array): Uint8Array => new Uint8Array([...prefix, ...bytes])

describe('the start read', () => {
  test('a missing file: an empty record, nothing written, no startup-errors entry', () => {
    const logs: string[] = []
    const outcome = startRead(undefined, logs)
    expect(outcome.kind).toBe('loaded')
    if (outcome.kind === 'loaded') {
      expect(outcome.store.keys()).toEqual([])
      expect(outcome.store.handoffBinding('missing')).toBeUndefined()
    }
    expect(readdirSync(dir)).toEqual([])
    expect(startupEntries()).toEqual([])
    expect(logs).toEqual([])
  })

  test('a valid record loads, logs nothing and records no entry', () => {
    writeRetiredKeysRecord(dir, SEED)
    const logs: string[] = []
    const outcome = startRead(undefined, logs)
    expect(outcome.kind).toBe('loaded')
    if (outcome.kind === 'loaded') expect(outcome.store.snapshot().entries).toEqual(retiredKeysRecordOf(SEED))
    expect([logs, startupEntries()]).toEqual([[], []])
  })

  test('a valid record grown past the readers\' size limit by real entries loads whole: every entry, no log, no entry, no refusal', () => {
    const seeds: Record<string, RetiredKeySeed> = {}
    for (let i = 0; serializeRetiredKeys(retiredKeysRecordOf(seeds)).length <= MAX_RELOAD_FILE_BYTES; i++) {
      seeds[`persona-${String(i).padStart(5, '0')}`] = { cause: RETIRED_KEY_CAUSES[i % RETIRED_KEY_CAUSES.length]!, mark: i % 2 === 0 }
    }
    writeRetiredKeysRecord(dir, seeds)
    expect(fileBytes()!.length).toBeGreaterThan(MAX_RELOAD_FILE_BYTES)
    const logs: string[] = []

    const outcome = startRead(undefined, logs)

    expect(outcome.kind).toBe('loaded')
    if (outcome.kind === 'loaded') expect(outcome.store.snapshot().entries).toEqual(retiredKeysRecordOf(seeds))
    expect([logs, startupEntries()]).toEqual([[], []])
  })

  test('a cause the format does not name: the problem lists the causes from the module, in the format\'s order, and echoes no file content', () => {
    const unknownCause = 'unlisted-cause-value'
    const bytes = altered((doc) => { doc.keys.beta.cause = unknownCause })
    const causes = `${RETIRED_KEY_CAUSES.slice(0, -1).join(', ')} or ${RETIRED_KEY_CAUSES.at(-1)}`

    const parsed = parseRetiredKeys(bytes)

    // `beta` is the seed's second key, and the problem names an entry by its position.
    assertNoLeak(parsed)
    expect(parsed).toEqual({ ok: false, problem: `is invalid: entry 2 of \`keys\` has a \`cause\` that is not one of ${causes}` })
    const path = retiredKeysPath(dir)
    writeFileSync(path, bytes)
    expect(startRead()).toEqual({ kind: 'refused', path })
    const entries = startupEntries()
    expect(entries).toEqual([unreadableEntry(path, (parsed as { problem: string }).problem)])
    expect(entries[0]!.text).not.toContain(unknownCause)
    expect(entries[0]!.text).not.toContain('beta')
  })

  // Each malformed form is the seed's serialised bytes altered. The problem is
  // the parser's own; the case checks it is refused and how the start reports it.
  const MALFORMED: Array<[string, () => Uint8Array]> = [
    ['not JSON (cut short)', () => seededBytes().slice(0, 40)],
    ['not UTF-8', () => prefixed([0xff], seededBytes())],
    ['a byte order mark', () => prefixed([0xef, 0xbb, 0xbf], seededBytes())],
    ['a top level that is not an object', () => altered((doc) => [doc])],
    ['no version', () => altered((doc) => { delete doc.version })],
    ['an unsupported version', () => altered((doc) => { doc.version = RETIRED_KEYS_HANDOFF_FORMAT_VERSION + 1 })],
    ['a version given as a string', () => altered((doc) => { doc.version = String(doc.version) })],
    ['no keys', () => altered((doc) => { delete doc.keys })],
    ['keys that are an array', () => altered((doc) => { doc.keys = Object.values(doc.keys) })],
    ['a top-level field the format does not name', () => altered((doc) => { doc.extra = true })],
    ['an entry that is not an object', () => altered((doc) => { doc.keys.beta = doc.keys.beta.cause })],
    ['an entry field the format does not name', () => altered((doc) => { doc.keys.alpha.note = 'x' })],
    ['an entry with no retired_at', () => altered((doc) => { delete doc.keys.alpha.retired_at })],
    ['an entry with no cause', () => altered((doc) => { delete doc.keys.alpha.cause })],
    ['an entry with no new_life_begun_at', () => altered((doc) => { delete doc.keys.beta.new_life_begun_at })],
    ['a retired_at that does not end in Z', () => altered((doc) => { doc.keys.beta.retired_at = doc.keys.beta.retired_at.replace(/Z$/, '+00:00') })],
    ['a retired_at that is null', () => altered((doc) => { doc.keys.beta.retired_at = null })],
    ['a retired_at on a day that does not exist', () => altered((doc) => { doc.keys.beta.retired_at = doc.keys.beta.retired_at.replace(/^(\d{4})-\d{2}-\d{2}/, '$1-02-30') })],
    ['a new_life_begun_at that is a number', () => altered((doc) => { doc.keys.alpha.new_life_begun_at = 0 })],
    ['a new_life_begun_at that does not end in Z', () => altered((doc) => { doc.keys.alpha.new_life_begun_at = doc.keys.alpha.new_life_begun_at.replace(/Z$/, '+00:00') })],
    ['an empty key', () => altered((doc) => { doc.keys[''] = doc.keys.beta })],
  ]

  const mixed = () => serializeRetiredKeys(retiredKeysRecordOf(SEED), new Map([
    ['first', handoffBindingFor('first', START_MS)], ['live', handoffBindingFor('live', START_MS)],
  ]))
  const invalidImages: Array<[string, (doc: Record<string, any>) => void]> = [
    ['v1 with a handoffs section', doc => { doc.version = RETIRED_KEYS_FORMAT_VERSION }],
    ['v2 with no handoffs', doc => { delete doc.handoffs }],
    ['v2 with no keys', doc => { delete doc.keys }],
    ['v2 with null keys', doc => { doc.keys = null }],
    ['v2 with a malformed retirement', doc => { doc.keys.alpha.cause = null }],
    ['v2 with an unknown field', doc => { doc[sentinelInMessage('unknown')] = 1 }],
    ['null section', doc => { doc.handoffs = null }],
    ['array section', doc => { doc.handoffs = [] }],
    ['empty handoff key', doc => { doc.handoffs[''] = doc.handoffs.live }],
    ['a marked retirement in both sections', doc => { doc.handoffs.alpha = doc.handoffs.live }],
    ['an unmarked retirement in both sections', doc => { doc.handoffs.beta = doc.handoffs.live }],
    ['null binding', doc => { doc.handoffs.live = null }],
    ['array binding', doc => { doc.handoffs.live = [] }],
    ['unknown binding field', doc => { doc.handoffs.live[sentinelInMessage('field')] = 1 }],
    ['hostile key and IDs', doc => {
      doc.handoffs[sentinelInMessage('key')] = {
        ...doc.handoffs.live, from_agent: sentinelInMessage('agent'), request_id: sentinelInMessage('request'), window_ms: 0,
      }
    }],
  ]
  for (const [field, values] of Object.entries({
    from_agent: ['', 3], request_id: ['', false],
    acknowledged_at: ['', 1, '2026-02-29T00:00:00Z', '2026-01-01T00:00:00+00:00'],
    window_ms: ['42', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1],
  })) {
    invalidImages.push(['missing ' + field, doc => { delete doc.handoffs.live[field] }])
    for (const value of [null, ...values]) {
      invalidImages.push([field + ' = ' + JSON.stringify(value), doc => { doc.handoffs.live[field] = value }])
    }
  }
  for (const [label, change] of invalidImages) MALFORMED.push([label, () => altered(change, mixed())])
  MALFORMED.push(['v2 invalid UTF-8', () => prefixed([0xff], mixed())], ['v2 BOM', () => prefixed([0xef, 0xbb, 0xbf], mixed())])

  test('empty v2 is accepted verbatim until a successful write normalizes to v1', () => {
    const bytes = altered(doc => { doc.handoffs = {} }, mixed())
    writeFileSync(retiredKeysPath(dir), bytes)
    const rig = openStore()
    expect(readHandoffBindings(dir)).toEqual(new Map())
    expect(rig.store.discardHandoffBindingsAtStart(new Set(), START_MS)).toEqual({ outcome: 'unchanged', discarded: [] })
    expect(rig.writes).toEqual([])
    rig.writeFails = errnoError('EIO')
    expect(rig.store.clear('alpha')).toBe(RETIRED_KEYS_WRITE_FAILED)
    expect(fileBytes()).toEqual(bytes)
    rig.writeFails = undefined
    expect(rig.store.clear('alpha')).toBe(RETIRED_KEYS_WRITTEN)
    expect(fileBytes()).toEqual(serializeRetiredKeys(retiredKeysRecordOf({ beta: SEED.beta! })))
    assertNoLeak({ logs: rig.logs, writes: rig.writes, files: writtenFile(dir) })
  })

  test.each(MALFORMED)('%s: refused with exactly one retired-keys-unreadable entry whose text is the builder\'s, and no store', (_label, build) => {
    const bytes = build()
    const parsed = parseRetiredKeys(bytes)
    assertNoLeak(parsed)
    expect(parsed.ok).toBe(false)
    const path = retiredKeysPath(dir)
    writeFileSync(path, bytes)
    const logs: string[] = []
    const outcome = startRead(undefined, logs)
    expect(outcome).toEqual({ kind: 'refused', path })

    expect(startupEntries()).toEqual([unreadableEntry(path, (parsed as { problem: string }).problem)])
    expect(logs).toEqual([])
    expect(new Uint8Array(readFileSync(path)) as Uint8Array).toEqual(bytes)
  })

  const UNREADABLE: Array<[string, () => Partial<PersonaConfigFs> | undefined, string | undefined]> = [
    ['a directory at the path', () => { mkdirSync(retiredKeysPath(dir)); return undefined }, 'EISDIR'],
    ['an open that fails (EACCES, through the read seam)', () => ({ openFile: () => { throw errnoError('EACCES') } }), 'EACCES'],
    ['a read that fails (EIO, through the read seam)', () => ({ readFileFd: () => { throw errnoError('EIO') } }), 'EIO'],
    ['a path that is not a regular file (as fstat reports it)', () => ({ fstatFile: () => ({ isFile: () => false, isDirectory: () => false }) }), CONFIG_NOT_REGULAR_FILE_CODE],
  ]

  test.each(UNREADABLE)('%s: refused with exactly one retired-keys-unreadable entry naming the file and the read failure', (_label, setUp, code) => {
    const readFs = setUp()
    if (!existsSync(retiredKeysPath(dir))) writeRetiredKeysRecord(dir, SEED)
    const path = retiredKeysPath(dir)

    const logs: string[] = []
    const outcome = startRead(readFs, logs)
    expect(outcome).toEqual({ kind: 'refused', path })
    expect(logs).toEqual([])
    expect(startupEntries()).toEqual([unreadableEntry(path, configReadFailurePredicate(code))])
  })

  // The refusal's one literal pin; every other case builds it with `retiredKeysUnreadableMessage`.
  test('the refusal names the file, what is wrong, that the server does not start and the move-aside remedy with its cost (pin)', () => {
    expect(retiredKeysUnreadableMessage('/state/retired-keys.json', 'cannot be read (EACCES)')).toBe(
      'The retired-key record "/state/retired-keys.json" cannot be read (EACCES), so the server does not start: it never guesses which persona keys are retired. ' +
        'Moving the file aside (for example, renaming it) lets the server start, at the cost that the keys it held are no longer retired, ' +
        'so a persona whose key it held may resume the conversation of the life that was retired.',
    )
  })

  test.skipIf(!mkfifoAvailable())('a real FIFO at the path with no writer: refused at once, unread, with one entry (child process, 10 s bound; skipped where mkfifo is unavailable)', () => {
    const path = retiredKeysPath(dir)
    makeFifo(path)
    const home = join(root, 'home')
    mkdirSync(home)
    const modulePath = join(import.meta.dir, '..', 'src', 'retired-keys.ts')
    const script = `
      const mod = await import(${JSON.stringify(modulePath)})
      const entries = [], logs = []
      const outcome = mod.readRetiredKeysAtStart(${JSON.stringify(dir)}, { log: line => logs.push(line), recordStartupError: (c, m) => entries.push([c, m]) })
      console.log(JSON.stringify({ outcome, entries, logs }))
    `
    const child = spawnSync(process.execPath, ['-e', script], {
      timeout: 10_000,
      encoding: 'utf-8',
      env: hostSafeChildEnv(home, { tools: [], extras: { SLACK_STATE_DIR: join(home, 'state') } }),
    })

    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.signal).toBeNull()
    expect(child.status).toBe(0)
    expect(JSON.parse(child.stdout.trim())).toEqual({
      outcome: { kind: 'refused', path },
      logs: [],
      entries: [[RETIRED_KEYS_UNREADABLE_LABEL, retiredKeysUnreadableMessage(path, configReadFailurePredicate(CONFIG_NOT_REGULAR_FILE_CODE))]],
    })
  }, 15_000)

  test.each<[string, () => Uint8Array]>([
    ['not JSON, cut short right after a token', () => {
      const token = fakeToken(BOT_TOKEN_PREFIX, 'cut')
      const text = new TextDecoder().decode(altered((doc) => { doc.keys.beta.cause = token }))
      return new TextEncoder().encode(text.slice(0, text.indexOf(token) + token.length))
    }],
    ['an unknown field holding a token', () => altered((doc) => { doc.keys.alpha.note = fakeToken(BOT_TOKEN_PREFIX, 'field') })],
    ['a cause that is a token', () => altered((doc) => { doc.keys.alpha.cause = fakeToken(BOT_TOKEN_PREFIX, 'cause') })],
    ['an invalid entry whose key is a token', () => altered((doc) => { doc.keys[fakeToken(BOT_TOKEN_PREFIX, 'key')] = doc.keys.alpha.cause })],
  ])('%s: the entry, the outcome and the log carry no file content', (_label, build) => {
    writeFileSync(retiredKeysPath(dir), build())
    const outcome = startRead()
    expect(outcome.kind).toBe('refused')
    expect(startupEntries()).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Interrupted writes (the tests/atomic-write.test.ts pattern)
// ---------------------------------------------------------------------------

/** A step of `durableWriteFileSync`, as tests/atomic-write.test.ts names them. */
type Step = 'open-temp' | 'write' | 'fsync-temp' | 'close-temp' | 'rename' | 'open-dir' | 'fsync-dir'

/** A `DurableWriteFs` over the real file system whose `step` throws EIO each time it runs (a close fails after closing). */
function failingAt(step: Step): DurableWriteFs {
  const dirFds = new Set<number>()
  const fail = (at: Step): void => {
    if (at === step) throw errnoError('EIO')
  }
  return {
    openSync(path, flags) {
      fail(flags === 'r' ? 'open-dir' : 'open-temp')
      const fd = openSync(path, flags)
      if (flags === 'r') dirFds.add(fd)
      return fd
    },
    writeSync(fd, buffer, offset, length) {
      fail('write')
      return writeSync(fd, buffer, offset, length)
    },
    fsyncSync(fd) {
      fail(dirFds.has(fd) ? 'fsync-dir' : 'fsync-temp')
      fsyncSync(fd)
    },
    closeSync(fd) {
      closeSync(fd)
      if (!dirFds.delete(fd)) fail('close-temp')
    },
    renameSync: (from, to) => {
      fail('rename')
      renameSync(from, to)
    },
    unlinkSync: (path) => unlinkSync(path),
  }
}

/** Include all attempts, even bytes refused by the writer, alongside the durable result. */
function checkBindingOutputs(rig: Rig, results: unknown): void {
  assertNoLeak({ results, logs: rig.logs, writes: rig.writes, files: writtenFile(dir) })
}

describe('one-shot handoff bindings', () => {
  test('the stored window is half-open down to the millisecond, and time alone never spends it', async () => {
    const ack = START_MS + 137
    const binding = handoffBindingFor('short', ack, 23)
    const { clock, store, writes, logs } = openStore()
    expect(store.putHandoffBinding('p', binding)).toEqual({ outcome: 'written', previous: undefined })
    const before = fileBytes()
    for (const [at, open] of [[ack - 1, false], [ack, true], [ack + 22, true], [ack + 23, false], [ack + 24, false]] as const) {
      await clock.advanceTo(at)
      expect(isHandoffBindingInWindow(store.handoffBinding('p')!, clock.now())).toBe(open)
    }
    expect(isHandoffBindingInWindow(binding, ack - 1)).toBe(false)
    expect(isHandoffBindingInWindow(binding, NaN)).toBe(false)
    for (const acknowledgedAt of ['bad', '2016-12-31T23:59:60Z']) {
      expect(isHandoffBindingInWindow({ ...binding, acknowledgedAt }, Date.UTC(2017, 0))).toBe(false)
    }
    expect(clock.pending()).toEqual([])
    expect(writes).toHaveLength(1)
    expect(fileBytes()).toEqual(before)
    expect(openStore().store.handoffBinding('p')).toEqual(binding)
    expect(logs).toEqual([])
    assertNoLeak({ logs, writes, files: writtenFile(dir) })
  })

  test('a put snapshots the payload, a committed replacement returns it, and a stale removal cannot spend the replacement', () => {
    const rig = openStore()
    const { store, writes, logs } = rig
    const first = handoffBindingFor('first', START_MS)
    const next = handoffBindingFor('next', START_MS + 1)
    const input = { ...first }
    expect(store.putHandoffBinding('p', input)).toEqual({ outcome: 'written', previous: undefined })
    input.requestId = 'changed'
    Reflect.set(store.handoffBinding('p')!, 'requestId', 'modified')
    expect(store.handoffBinding('p')).toEqual(first)
    const replacement = store.putHandoffBinding('p', next)
    expect(replacement).toEqual({ outcome: 'written', previous: first })
    if (replacement.outcome === 'written') Reflect.set(replacement.previous!, 'requestId', 'changed')
    expect(store.removeHandoffBinding('p', first.requestId)).toEqual({ outcome: 'unchanged' })
    expect(store.removeHandoffBinding('other', next.requestId)).toEqual({ outcome: 'unchanged' })
    expect(writes).toHaveLength(2)
    expect(openStore().store.handoffBinding('p')).toEqual(next)
    const removed = store.removeHandoffBinding('p', next.requestId)
    expect(removed).toEqual({ outcome: 'written', removed: next })
    expect(store.handoffBinding('p')).toBeUndefined()
    expect(readHandoffBindings(dir)).toEqual(new Map())
    expect(fileBytes()).toEqual(serializeRetiredKeys(new Map()))
    expect(writes).toHaveLength(3)
    expect(logs).toEqual([])
    checkBindingOutputs(rig, { replacement, removed })
  })

  test('invalid or retired puts and a failed membership lookup disclose no values and make no partial change', () => {
    const binding = handoffBindingFor('current', START_MS)
    const live = new Map([['p', binding], ['q', handoffBindingFor('q', START_MS)]])
    writeRetiredKeysRecord(dir, SEED, live)
    const rig = openStore()
    const { store } = rig
    const hostile = sentinelInMessage('invalid')
    const failures = [
      store.putHandoffBinding('', binding),
      store.putHandoffBinding('alpha', binding),
      store.putHandoffBinding('beta', binding),
      store.putHandoffBinding(hostile, { ...binding, fromAgent: '' }),
      store.putHandoffBinding('p', { ...binding, requestId: '' }),
      store.putHandoffBinding('p', { ...binding, acknowledgedAt: hostile }),
      store.putHandoffBinding('p', { ...binding, windowMs: Number.MAX_SAFE_INTEGER + 1 }),
      store.putHandoffBinding('p', { ...binding, get fromAgent(): string { throw new Error(hostile) } }),
    ]
    const configured = new Set<string>()
    configured.has = key => { if (key === 'q') throw new Error(hostile); return false }
    const cleanup = [store.discardHandoffBindingsAtStart(configured, START_MS), store.discardHandoffBindingsAtStart(new Set(), NaN)]
    checkBindingOutputs(rig, { failures, cleanup })
    for (const failure of failures) expect(failure).toEqual({ outcome: 'failed', failureLine: expect.any(String) })
    for (const result of cleanup) expect(result).toEqual({
      outcome: 'failed', discarded: [], failureLine: retiredKeysCannotDiscardHandoffsAtStartLine(fileOf(rig)),
    })
    expect([rig.writes, rig.logs]).toEqual([[], []])
    for (const [key, value] of live) expect(store.handoffBinding(key)).toEqual(value)
    expect(readHandoffBindings(dir)).toEqual(live)
  })

  test.each(['put', 'remove', 'cleanup', 'record', 'mark', 'clear', 'restore'] as const)(
    'a successful %s carries all failed removals, even across no-ops and a refused replacement',
    action => {
      const live = new Map(['p', 'q', 'r', 'peer'].map(key => [key, handoffBindingFor(key, START_MS)]))
      writeRetiredKeysRecord(dir, SEED, live)
      const rig = openStore()
      const { store, writes, logs } = rig
      const before = fileBytes()
      const snapshot = store.snapshot()
      rig.writeFails = Object.assign(new Error(sentinelInMessage('write')), { code: 'EIO' })
      const removed = ['p', 'q'].map(key => {
        const binding = live.get(key)!
        const result = store.removeHandoffBinding(key, binding.requestId)
        expect(result).toEqual({
          outcome: 'failed', removed: binding,
          failureLine: retiredKeysCannotRemoveHandoffLine(key, fileOf(rig), errnoSuffix(rig.writeFails) + '; the file is unchanged'),
        })
        expect(store.handoffBinding(key)).toBeUndefined()
        expect(store.isHeldInMemory(key)).toBe(false)
        return result
      })
      const put = store.putHandoffBinding('r', handoffBindingFor('refused', START_MS))
      expect(put).toEqual({
        outcome: 'failed', failureLine: retiredKeysCannotPutHandoffLine('r', fileOf(rig), errnoSuffix(rig.writeFails) + '; the file is unchanged'),
      })
      expect(store.handoffBinding('r')).toEqual(live.get('r'))
      expect(fileBytes()).toEqual(before)
      const reopened = openStore().store
      for (const [key, binding] of live) expect(reopened.handoffBinding(key)).toEqual(binding)
      rig.writeFails = undefined
      expect(store.removeHandoffBinding('p', live.get('p')!.requestId)).toEqual({ outcome: 'unchanged' })
      expect(store.discardHandoffBindingsAtStart(new Set(['peer', 'r']), START_MS)).toEqual({ outcome: 'unchanged', discarded: [] })
      expect(store.mark('alpha')).toBe(RETIRED_KEYS_UNCHANGED)
      expect(store.record([]).outcome).toBe(RETIRED_KEYS_UNCHANGED)
      expect(writes).toHaveLength(3)
      expect(logs).toEqual([])
      const expected = new Map([['peer', live.get('peer')!], ['r', live.get('r')!]])
      const keys = new Map(retiredKeysRecordOf(SEED))
      const binding = live.get('r')!
      switch (action) {
        case 'put': {
          const added = handoffBindingFor('added', START_MS)
          expect(store.putHandoffBinding('added', added)).toEqual({ outcome: 'written', previous: undefined })
          expected.set('added', added)
          break
        }
        case 'remove':
          expect(store.removeHandoffBinding('r', binding.requestId)).toEqual({ outcome: 'written', removed: binding })
          expected.delete('r')
          break
        case 'cleanup':
          expect(store.discardHandoffBindingsAtStart(new Set(['peer']), START_MS)).toEqual({
            outcome: 'written', discarded: [{ key: 'r', binding, at: START_MS, reason: 'key-not-configured-at-start' }],
          })
          expected.delete('r')
          break
        case 'record':
          expect(store.record([{ key: 'new', cause: RETIRED_KEY_CAUSE_REMOVED }])).toMatchObject({ outcome: 'written', removedHandoffs: [] })
          keys.set('new', { cause: RETIRED_KEY_CAUSE_REMOVED, retiredAt: rig.stamp(), newLifeBegunAt: null })
          break
        case 'mark':
          expect(store.mark('beta')).toBe(RETIRED_KEYS_WRITTEN)
          keys.set('beta', { ...keys.get('beta')!, newLifeBegunAt: rig.stamp() })
          break
        case 'clear':
          expect(store.clear('beta')).toBe(RETIRED_KEYS_WRITTEN)
          keys.delete('beta')
          break
        case 'restore':
          expect(store.restore(snapshot)).toEqual({ outcome: 'written', removedHandoffs: [] })
      }
      expect(writes.slice(3)).toEqual([serializeRetiredKeys(keys, expected)])
      expect(fileBytes()).toEqual(writes[3]!)
      expect(readHandoffBindings(dir)).toEqual(expected)
      const after = openStore().store
      expect(after.snapshot().entries).toEqual(keys)
      for (const key of live.keys()) expect(after.handoffBinding(key)).toEqual(expected.get(key))
      const suffix = retiredKeysCarriedSuffix(['p', 'q'])
      expect(logs).toHaveLength(1)
      expect(logs[0]!.endsWith(suffix)).toBe(true)
      if (['put', 'remove', 'cleanup'].includes(action)) expect(logs[0]).toBe(retiredKeysHandoffsCarriedLine(fileOf(rig), suffix))
      checkBindingOutputs(rig, { removed, put })
    },
  )

  test.each([false, true])('unsynced replacement with rollback failure = %p keeps prior memory and flushes the right disk image', rollbackFails => {
    const old = handoffBindingFor('old', START_MS)
    const next = handoffBindingFor('new', START_MS)
    const other = handoffBindingFor('other', START_MS)
    writeRetiredKeysRecord(dir, SEED, new Map([['p', old], ['other', other]]))
    const before = fileBytes()
    const faults: Step[] = rollbackFails ? ['fsync-dir', 'rename'] : ['fsync-dir']
    const rig = openStore({ write(path, bytes) {
      const fault = faults.shift()
      durableWriteFileSync(path, bytes, fault && failingAt(fault))
    } })
    const { store } = rig
    rig.writeFails = errnoError('EIO')
    const removal = store.removeHandoffBinding('other', other.requestId)
    expect(removal.outcome).toBe('failed')
    expect(store.record([{ key: 'held', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }]).outcome).toBe(RETIRED_KEYS_WRITE_FAILED)
    expect(store.mark('beta')).toBe(RETIRED_KEYS_WRITE_FAILED)
    const held = retiredKeysRecordOf({
      ...SEED, held: { cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, retiredAt: rig.stamp() },
      beta: { ...SEED.beta!, mark: rig.stamp() },
    })
    expect(rig.logs).toHaveLength(2)
    rig.writeFails = undefined
    const result = store.putHandoffBinding('p', next)
    checkBindingOutputs(rig, { result, removal })
    expect(result).toEqual({ outcome: 'failed', failureLine: expect.any(String) })
    if (result.outcome !== 'failed') throw new Error('unsynced put acknowledged')
    expect(result.failureLine).toContain(rollbackFails ? 'the file holds the new record' : 'the previous record was written back')
    expect(store.handoffBinding('p')).toEqual(old)
    expect(store.handoffBinding('other')).toBeUndefined()
    expect(store.isHeldInMemory('p')).toBe(false)
    expect(store.isHeldInMemory('held')).toBe(true)
    expect(store.snapshot().entries).toEqual(held)
    expect(rig.logs).toHaveLength(2)
    const candidate = serializeRetiredKeys(held, new Map([['p', next]]))
    expect(rig.writes.slice(3)).toEqual([candidate, before!])
    expect(fileBytes()).toEqual(rollbackFails ? candidate : before)
    const restarted = openStore().store
    expect(restarted.handoffBinding('p')).toEqual(rollbackFails ? next : old)
    expect(isHandoffBindingInWindow(restarted.handoffBinding('p')!, START_MS)).toBe(true)
    expect(store.mark('beta')).toBe(RETIRED_KEYS_WRITTEN)
    const carried = retiredKeysCarriedSuffix(['other', 'held', 'beta', ...(rollbackFails ? ['p'] : [])])
    expect(rig.logs.slice(2)).toEqual([retiredKeysMarkedLine('beta', fileOf(rig), carried)])
    expect(store.isHeldInMemory('held')).toBe(false)
    expect(readRetiredKeysRecord(dir)).toEqual(held)
    expect(readHandoffBindings(dir)).toEqual(new Map([['p', old]]))
    expect(openStore().store.handoffBinding('p')).toEqual(old)
    checkBindingOutputs(rig, result)
  })
})

describe('handoff cleanup and retirement recovery', () => {
  test.each([false, true].flatMap(fail => [false, true].map(reverse => ({ fail, reverse }))))(
    'one startup batch on either side of a live deadline (reverse=$reverse, write fails=$fail)',
    ({ fail, reverse }) => {
      const expired = reverse ? 'b' : 'a'
      const valid = reverse ? 'a' : 'b'
      const live = new Map([
        [expired, handoffBindingFor('expired', START_MS - 4, 4)],
        [valid, handoffBindingFor('valid', START_MS - 4, 5)],
        ['future', handoffBindingFor('future', START_MS + 1)],
        ['removed', handoffBindingFor('removed', START_MS)],
      ])
      writeRetiredKeysRecord(dir, SEED, live)
      const rig = openStore()
      const { store, clock } = rig
      const configured = new Set([valid, expired, 'future'])
      if (fail) rig.writeFails = errnoError('EIO')
      const result = store.discardHandoffBindingsAtStart(configured, clock.now())
      const discarded: HandoffDiscard[] = [expired, 'future', 'removed'].map(key => ({
        key, binding: live.get(key)!, at: START_MS, reason: key === 'removed' ? 'key-not-configured-at-start' : 'past-window',
      }))
      expect(result).toEqual(fail ? {
        outcome: 'failed', discarded,
        failureLine: retiredKeysCannotDiscardHandoffsAtStartLine(fileOf(rig), errnoSuffix(rig.writeFails) + '; the file is unchanged'),
      } : { outcome: 'written', discarded })
      const kept = new Map([[valid, live.get(valid)!]])
      expect(store.handoffBinding(valid)).toEqual(kept.get(valid))
      for (const { key } of discarded) expect(store.handoffBinding(key)).toBeUndefined()
      expect(store.discardHandoffBindingsAtStart(configured, clock.now())).toEqual({ outcome: 'unchanged', discarded: [] })
      expect(rig.writes).toEqual([serializeRetiredKeys(retiredKeysRecordOf(SEED), kept)])
      expect(rig.logs).toEqual([])
      expect(readHandoffBindings(dir)).toEqual(fail ? live : kept)
      rig.writeFails = undefined
      expect(store.mark('beta')).toBe(RETIRED_KEYS_WRITTEN)
      expect(readHandoffBindings(dir)).toEqual(kept)
      expect(rig.logs).toEqual([retiredKeysMarkedLine('beta', fileOf(rig), retiredKeysCarriedSuffix(fail ? [expired, 'future', 'removed'] : []))])
      checkBindingOutputs(rig, result)
    },
  )

  test.each([false, true])('one mixed retirement removes each binding once, preserving cause-specific holds and generations (failure=%p)', fail => {
    const batch = RETIRED_KEY_CAUSES.map(cause => ({ key: 'key-' + cause, cause }))
    const peer = handoffBindingFor('peer', START_MS)
    const live = new Map(batch.map(({ key }) => [key, handoffBindingFor(key, START_MS)]))
    live.set('peer', peer)
    writeRetiredKeysRecord(dir, SEED, live)
    const rig = openStore()
    if (fail) rig.writeFails = errnoError('EIO')
    const { store } = rig
    const result = store.record([...batch, batch[0]!, { key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED }])
    const discarded: HandoffDiscard[] = batch.map(({ key }) => ({ key, binding: live.get(key)!, reason: 'persona-state-torn-down', at: START_MS }))
    expect(result.outcome).toBe(fail ? RETIRED_KEYS_WRITE_FAILED : RETIRED_KEYS_WRITTEN)
    expect(result.removedHandoffs).toEqual(discarded)
    const next = new Map(retiredKeysRecordOf(SEED))
    for (const { key, cause } of [...batch, { key: 'alpha', cause: RETIRED_KEY_CAUSE_REMOVED } as const]) {
      next.set(key, { cause, retiredAt: rig.stamp(), newLifeBegunAt: null })
      expect(store.handoffBinding(key)).toBeUndefined()
      expect(store.recordGeneration(key)).toBe(1)
      expect(store.isHeldInMemory(key)).toBe(fail && cause === RETIRED_KEY_CAUSE_ABSENT_AT_START)
      expect(store.isRecorded(key)).toBe(!fail || key === 'alpha' || cause === RETIRED_KEY_CAUSE_ABSENT_AT_START)
    }
    const kept = new Map([['peer', peer]])
    expect(rig.writes).toEqual([serializeRetiredKeys(next, kept)])
    expect(store.isMarked('alpha')).toBe(fail)
    expect(readHandoffBindings(dir)).toEqual(fail ? live : kept)
    expect(rig.logs).toHaveLength(1)
    if (fail) {
      const description = [...batch.map(({ key, cause }) => retiredKeyWrittenText(key, cause)),
        retiredKeyWrittenText('alpha', RETIRED_KEY_CAUSE_REMOVED, RETIRED_KEY_WRITTEN_MARK_CLEARED)].join(', ')
      expectWithWriteDetail(rig.logs[0]!, detail => retiredKeysCannotRecordLine(description, fileOf(rig), detail,
        ['key-' + RETIRED_KEY_CAUSE_ABSENT_AT_START], result.removedHandoffs), rig.writeFails!)
    }
    rig.writeFails = undefined
    const retry = store.record(batch)
    expect(retry.removedHandoffs).toEqual([])
    expect(retry.outcome).toBe(fail ? RETIRED_KEYS_WRITTEN : RETIRED_KEYS_UNCHANGED)
    for (const { key } of batch) expect(store.recordGeneration(key)).toBe(2)
    expect(readHandoffBindings(dir)).toEqual(kept)
    expect(openStore().store.isMarked('alpha')).toBe(fail)
    checkBindingOutputs(rig, { result, retry })
  })

  test('review evidence is exactly the requested v1 subset and refuses binding-bearing or empty-v2 evidence', () => {
    const binding = handoffBindingFor('p', START_MS)
    writeRetiredKeysRecord(dir, SEED, new Map([['p', binding]]))
    const rig = openStore()
    const evidence = retiredReviewRecovery(rig.store, ['p', 'alpha', 'alpha'])
    const bytes = serializeRetiredKeys(retiredKeysRecordOf({ alpha: SEED.alpha! }))
    expect(evidence).toEqual({ keys: ['alpha', 'p'], beforeBase64: Buffer.from(bytes).toString('base64') })
    validateRetiredReviewRecovery(evidence)
    const mixed = serializeRetiredKeys(retiredKeysRecordOf({ alpha: SEED.alpha! }), new Map([['p', binding]]))
    for (const invalid of [mixed, altered(doc => { doc.handoffs = {} }, mixed), altered(doc => { doc.version = RETIRED_KEYS_FORMAT_VERSION }, mixed)]) {
      const rejected = { ...evidence, beforeBase64: Buffer.from(invalid).toString('base64') }
      const errors = [thrownBy(() => validateRetiredReviewRecovery(rejected)), thrownBy(() => restoreReviewedRetirement(rig.store, rejected))]
      assertNoLeak(errors)
    }
    expect(rig.writes).toEqual([])
    checkBindingOutputs(rig, evidence)
  })

  test('an empty retirement snapshot neither revives old handoffs nor unlinks newer live bindings', () => {
    const prior = handoffBindingFor('prior', START_MS)
    writeRetiredKeysRecord(dir, {}, new Map([['p', prior], ['q', prior]]))
    const rig = openStore()
    const { store } = rig
    const { snapshot, removedHandoffs } = store.record(['p', 'q'].map(key => ({ key, cause: RETIRED_KEY_CAUSE_REMOVED })))
    expect(snapshot).toEqual({ entries: new Map(), heldKeys: new Set(), heldMarks: new Set() })
    expect(removedHandoffs).toHaveLength(2)
    store.clear('p')
    const newer = handoffBindingFor('newer', START_MS)
    store.putHandoffBinding('p', newer)
    const result = store.restore(snapshot)
    expect(result).toEqual({ outcome: 'written', removedHandoffs: [] })
    expect(rig.removes).toEqual([])
    expect(readRetiredKeysRecord(dir)).toEqual(new Map())
    expect(readHandoffBindings(dir)).toEqual(new Map([['p', newer]]))
    expect(store.recordGeneration('q')).toBe(1)
    checkBindingOutputs(rig, { result, removedHandoffs })
  })

  test.each(['snapshot', 'review'].flatMap(kind => [false, true].map(fail => ({ kind, fail }))))(
    '$kind restore re-retiring the same key returns its new binding and keeps its removal on failure=$fail',
    ({ kind, fail }) => {
      const peer = handoffBindingFor('peer', START_MS)
      writeRetiredKeysRecord(dir, SEED, new Map([['peer', peer]]))
      const rig = openStore()
      const { store } = rig
      const snapshot = store.snapshot()
      const recovery = retiredReviewRecovery(store, ['alpha'])
      store.clear('alpha')
      const binding = handoffBindingFor('new', START_MS)
      store.putHandoffBinding('alpha', binding)
      const before = fileBytes()
      if (fail) rig.writeFails = errnoError('EIO')
      const result = kind === 'review' ? restoreReviewedRetirement(store, recovery) : store.restore(snapshot)
      expect(result).toEqual({
        outcome: fail ? 'failed' : 'written',
        removedHandoffs: [{ key: 'alpha', binding, at: START_MS, reason: 'persona-state-torn-down' }],
      })
      expect(store.handoffBinding('alpha')).toBeUndefined()
      expect(store.handoffBinding('peer')).toEqual(peer)
      expect(store.isRecorded('alpha')).toBe(!fail)
      expect(store.isMarked('alpha')).toBe(!fail)
      expect(store.isHeldInMemory('alpha')).toBe(false)
      const restored = serializeRetiredKeys(retiredKeysRecordOf(SEED), new Map([['peer', peer]]))
      expect(rig.writes.slice(2)).toEqual([restored])
      expect(fileBytes()).toEqual(fail ? before : restored)
      expect(rig.logs).toHaveLength(2)
      if (fail) expectWithWriteDetail(rig.logs[1]!, detail => retiredKeysCannotRestoreLine(fileOf(rig), detail, result.removedHandoffs), rig.writeFails!)
      rig.writeFails = undefined
      expect(store.mark('beta')).toBe(RETIRED_KEYS_WRITTEN)
      expect(readHandoffBindings(dir)).toEqual(new Map([['peer', peer]]))
      expect(openStore().store.isMarked('alpha')).toBe(!fail)
      checkBindingOutputs(rig, result)
    },
  )
})

describe('an interrupted write leaves the previous record', () => {
  const PRIMITIVES: Array<[string, (store: RetiredKeyStore) => string]> = [
    ['a batch record', (store) => store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome],
    ['a clear', (store) => store.clear('alpha')],
  ]
  const BEFORE_RENAME: Step[] = ['open-temp', 'write', 'fsync-temp', 'close-temp', 'rename']

  test.each(PRIMITIVES.flatMap(([label, act]) => BEFORE_RENAME.map((step) => [label, step, act] as const)))(
    '%s failing at %s: the previous bytes, no temporary file, and the previous record in memory',
    (_label, step, act) => {
      writeRetiredKeysRecord(dir, SEED)
      const before = fileBytes()
      const rig = openStore({ write: (path, bytes) => durableWriteFileSync(path, bytes, failingAt(step)) })

      expect(act(rig.store)).toBe(RETIRED_KEYS_WRITE_FAILED)

      expect(fileBytes()).toEqual(before)
      expect(readdirSync(dir)).toEqual([RETIRED_KEYS_FILE_NAME])
      expect(rig.store.snapshot().entries).toEqual(retiredKeysRecordOf(SEED))
      expect(rig.logs).toHaveLength(1)
    },
  )

  test.each<Step>(['open-dir', 'fsync-dir'])(
    'a %s failure after the rename: the previous bytes written back, the record in memory unchanged',
    (step) => {
      writeRetiredKeysRecord(dir, SEED)
      const before = fileBytes()
      const rig = openStore({ write: (path, bytes) => durableWriteFileSync(path, bytes, failingAt(step)) })

      expect(rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome).toBe(RETIRED_KEYS_WRITE_FAILED)

      expect(fileBytes()).toEqual(before)
      expect(readdirSync(dir)).toEqual([RETIRED_KEYS_FILE_NAME])
      expect(rig.store.isRecorded('gamma')).toBe(false)
    },
  )

  test('a directory-sync failure of the first write: the file, absent before, is removed again', () => {
    const rig = openStore({ write: (path, bytes) => durableWriteFileSync(path, bytes, failingAt('fsync-dir')) })

    expect(rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome).toBe(RETIRED_KEYS_WRITE_FAILED)

    expect(readdirSync(dir)).toEqual([])
    expect(rig.store.keys()).toEqual([])
  })
})

describe('the record-change lines of a mark cleared, a key held in memory and a failed write, through their builders', () => {
  test('a marked key recorded again: its mark cleared; a key held only in memory written by the next record, and carried by the next write of another key', () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    rig.store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY }])
    rig.writeFails = errnoError('EIO')
    rig.store.record([{ key: 'held', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
    rig.writeFails = undefined
    rig.store.mark('beta')
    rig.writeFails = errnoError('EIO')
    rig.store.record([{ key: 'kept', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
    rig.writeFails = undefined
    rig.store.record([{ key: 'kept', cause: RETIRED_KEY_CAUSE_REMOVED }, { key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    const file = fileOf(rig)

    expect(rig.logs).toHaveLength(5)
    expect(rig.logs[0]).toBe(retiredKeysRecordedLine(retiredKeyWrittenText('alpha', RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, RETIRED_KEY_WRITTEN_MARK_CLEARED), file, ''))
    expect(rig.logs[2]).toBe(retiredKeysMarkedLine('beta', file, retiredKeysCarriedSuffix(['held'])))
    expect(rig.logs[4]).toBe(
      retiredKeysRecordedLine(
        [retiredKeyWrittenText('kept', RETIRED_KEY_CAUSE_ABSENT_AT_START, RETIRED_KEY_WRITTEN_HELD), retiredKeyWrittenText('gamma', RETIRED_KEY_CAUSE_REMOVED)].join(', '),
        file,
        retiredKeysCarriedSuffix(['kept']),
      ),
    )
    assertNoLeak(rig.logs)
  })

  test.each<[string, RetiredKeyCause, string[]]>([
    ['a removed key: the record in memory is unchanged', RETIRED_KEY_CAUSE_REMOVED, []],
    ['an absent-at-start key: held as retired in memory', RETIRED_KEY_CAUSE_ABSENT_AT_START, ['gamma']],
  ])('a recording whose write fails, %s: its one line', (_label, cause, held) => {
    const rig = openStore()
    const failure = errnoError('EIO')
    rig.writeFails = failure

    rig.store.record([{ key: 'gamma', cause }])

    expect(rig.logs).toHaveLength(1)
    expectWithWriteDetail(rig.logs[0]!, (detail) => retiredKeysCannotRecordLine(retiredKeyWrittenText('gamma', cause), fileOf(rig), detail, held), failure)
    assertNoLeak(rig.logs)
  })

  test('a mark whose write fails: its one line', () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    const failure = errnoError('EIO')
    rig.writeFails = failure

    rig.store.mark('beta')

    expect(rig.logs).toHaveLength(1)
    expectWithWriteDetail(rig.logs[0]!, (detail) => retiredKeysCannotMarkLine('beta', fileOf(rig), detail), failure)
  })
})

// ---------------------------------------------------------------------------
// Changes held in memory (design A3)
// ---------------------------------------------------------------------------

describe('changes held in memory after a failed write', () => {
  /** A store over the seed whose `absent-at-start` batch of `held` has just failed to write. */
  function afterFailedSweepWrite(): { rig: Rig; before: Uint8Array | null; heldAt: string } {
    writeRetiredKeysRecord(dir, SEED)
    const before = fileBytes()
    const rig = openStore()
    rig.writeFails = errnoError('EIO')
    const result = rig.store.record([{ key: 'held', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
    expect(result.outcome).toBe(RETIRED_KEYS_WRITE_FAILED)
    return { rig, before, heldAt: rig.stamp() }
  }

  test('a failed absent-at-start batch leaves the file unchanged and its keys recorded by this store, held only in memory', () => {
    const { rig, before, heldAt } = afterFailedSweepWrite()

    expect(fileBytes()).toEqual(before)
    expect(rig.store.isRecorded('held')).toBe(true)
    expect(rig.store.entry('held')).toEqual({ retiredAt: heldAt, cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, newLifeBegunAt: null })
    expect(rig.store.isHeldInMemory('held')).toBe(true)
    expect(rig.store.isHeldInMemory('alpha')).toBe(false)
  })

  test('re-recording a held key makes one writer call that writes it; then it is no longer held', () => {
    const { rig } = afterFailedSweepWrite()
    rig.writeFails = undefined
    const calls = rig.writes.length

    expect(rig.store.record([{ key: 'held', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome).toBe(RETIRED_KEYS_WRITTEN)

    expect(rig.writes).toHaveLength(calls + 1)
    expect(readRetiredKeysRecord(dir)!.get('held')!.cause).toBe(RETIRED_KEY_CAUSE_ABSENT_AT_START)
    expect(rig.store.isHeldInMemory('held')).toBe(false)
  })

  test.each<[string, (store: RetiredKeyStore) => string]>([
    ['a record of another key', (store) => store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome],
    ['a mark of another key', (store) => store.mark('beta')],
    ['a clear of another key', (store) => store.clear('alpha')],
  ])('the next write that succeeds, %s, carries the held keys, and a fresh store reads them', (_label, act) => {
    const { rig, heldAt } = afterFailedSweepWrite()
    rig.writeFails = undefined

    expect(act(rig.store)).toBe(RETIRED_KEYS_WRITTEN)

    expect(rig.store.isHeldInMemory('held')).toBe(false)
    expect(freshRecord().get('held')).toEqual({ retiredAt: heldAt, cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, newLifeBegunAt: null })
  })

  test('a failed batch of mixed causes holds only its absent-at-start keys; the others are not recorded', () => {
    const rig = openStore()
    rig.writeFails = errnoError('EIO')

    rig.store.record([
      { key: 'removed', cause: RETIRED_KEY_CAUSE_REMOVED },
      { key: 'modified', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY },
      { key: 'swept', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START },
    ])

    expect(rig.store.keys()).toEqual(['swept'])
    expect(readdirSync(dir)).toEqual([])
  })

  test('a failed mark is held: read as marked by this store, the file unmarked; the next mark writes it with its first time; a fresh store reads it', async () => {
    writeRetiredKeysRecord(dir, SEED)
    const before = fileBytes()
    const rig = openStore()
    rig.writeFails = errnoError('EIO')

    expect(rig.store.mark('beta')).toBe(RETIRED_KEYS_WRITE_FAILED)
    const markedAt = rig.stamp()
    expect(rig.store.isMarked('beta')).toBe(true)
    expect(fileBytes()).toEqual(before)

    rig.writeFails = undefined
    await rig.clock.advance(10_000)
    expect(rig.store.mark('beta')).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.store.mark('beta')).toBe(RETIRED_KEYS_UNCHANGED)
    expect(freshRecord().get('beta')!.newLifeBegunAt).toBe(markedAt)
  })

  test('a held mark is carried by the next write that succeeds of another primitive', () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    rig.writeFails = errnoError('EIO')
    rig.store.mark('beta')
    rig.writeFails = undefined

    rig.store.clear('alpha')

    expect(freshRecord().get('beta')!.newLifeBegunAt).toBe(rig.stamp())
  })

  test.each<[string, (store: RetiredKeyStore) => string]>([
    ['a batch with the removed cause', (store) => store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome],
    ['a batch with the destructive-modify cause', (store) => store.record([{ key: 'alpha', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY }]).outcome],
    ['a clear', (store) => store.clear('alpha')],
  ])('%s whose write fails leaves the record in memory and the file unchanged, and holds nothing', (_label, act) => {
    writeRetiredKeysRecord(dir, SEED)
    const before = fileBytes()
    const rig = openStore()
    rig.writeFails = errnoError('EIO')

    expect(act(rig.store)).toBe(RETIRED_KEYS_WRITE_FAILED)

    expect(rig.store.snapshot().entries).toEqual(retiredKeysRecordOf(SEED))
    expect(fileBytes()).toEqual(before)
    for (const key of ['alpha', 'beta', 'gamma']) expect(rig.store.isHeldInMemory(key)).toBe(false)
  })

  test('a key whose absent-at-start recording was written is not held in memory', () => {
    const rig = openStore()
    rig.store.record([{ key: 'swept', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
    expect(rig.store.isRecorded('swept')).toBe(true)
    expect(rig.store.isHeldInMemory('swept')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The record generation: an in-memory count of the batches that
// named a key, so a reader holding a reading across a wait sees a re-record
// that wrote nothing
// ---------------------------------------------------------------------------

describe('the record generation', () => {
  test('a key no batch named reads 0, a key loaded from the file included', () => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    expect(['alpha', 'beta', 'gamma'].map((key) => rig.store.recordGeneration(key))).toEqual([0, 0, 0])
  })

  test.each<[string, (rig: Rig) => void, string, RetiredKeysRecordResult['outcome']]>([
    ['a new key, written', () => {}, 'gamma', RETIRED_KEYS_WRITTEN],
    ['a marked key, its mark cleared and written', () => {}, 'alpha', RETIRED_KEYS_WRITTEN],
    ['an unmarked key, unchanged with no write', () => {}, 'beta', RETIRED_KEYS_UNCHANGED],
    [
      'a key held only in memory, now written',
      (rig) => {
        rig.writeFails = errnoError('EIO')
        rig.store.record([{ key: 'held', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
        rig.writeFails = undefined
      },
      'held',
      RETIRED_KEYS_WRITTEN,
    ],
    [
      'a new key whose write fails, so it is not recorded',
      (rig) => {
        rig.writeFails = errnoError('EIO')
      },
      'gamma',
      RETIRED_KEYS_WRITE_FAILED,
    ],
    [
      'a key held only in memory whose write fails again',
      (rig) => {
        rig.writeFails = errnoError('EIO')
        rig.store.record([{ key: 'held', cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
      },
      'held',
      RETIRED_KEYS_WRITE_FAILED,
    ],
  ])('a batch naming %s increases its generation by exactly one, whatever it wrote', (_label, setup, key, outcome) => {
    writeRetiredKeysRecord(dir, SEED)
    const rig = openStore()
    setup(rig)
    const before = rig.store.recordGeneration(key)
    const writes = rig.writes.length

    expect(rig.store.record([{ key, cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome).toBe(outcome)

    expect(rig.store.recordGeneration(key)).toBe(before + 1)
    expect(rig.writes.length - writes).toBe(outcome === RETIRED_KEYS_UNCHANGED ? 0 : 1)
  })

  test('a key named twice in one batch counts once, beside another key of the batch; a batch that throws a RangeError counts nothing', () => {
    const rig = openStore()

    rig.store.record([
      { key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED },
      { key: 'gamma', cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY },
      { key: 'delta', cause: RETIRED_KEY_CAUSE_REMOVED },
    ])
    expect([rig.store.recordGeneration('gamma'), rig.store.recordGeneration('delta')]).toEqual([1, 1])

    expect(() => rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }, { key: '', cause: RETIRED_KEY_CAUSE_REMOVED }])).toThrow(RangeError)
    expect(() => rig.store.record([{ key: 'epsilon', cause: 'retired' } as never])).toThrow(RangeError)
    expect([rig.store.recordGeneration('gamma'), rig.store.recordGeneration('epsilon')]).toEqual([1, 0])
  })

  test('mark, clear, snapshot and a restore that removes the key leave it as it is: it only increases', () => {
    const rig = openStore()
    const { snapshot } = rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    expect(rig.store.recordGeneration('gamma')).toBe(1)

    expect(rig.store.restore(snapshot)).toEqual({ outcome: RETIRED_KEYS_REMOVED, removedHandoffs: [] })
    expect([rig.store.isRecorded('gamma'), rig.store.recordGeneration('gamma')]).toEqual([false, 1])

    rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    rig.store.mark('gamma')
    rig.store.snapshot()
    expect(rig.store.recordGeneration('gamma')).toBe(2)
    expect(rig.store.clear('gamma')).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.store.recordGeneration('gamma')).toBe(2)
  })

  test('it is never written: the file holds the record\'s bytes only, and a store loaded anew reads every key at 0', () => {
    const rig = openStore()
    rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }])
    expect(rig.store.recordGeneration('gamma')).toBe(2)

    expect(fileBytes()).toEqual(serializeRetiredKeys(rig.store.snapshot().entries))
    expect(openStore().store.recordGeneration('gamma')).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// When an entry is cleared (the clear rule of the contract and
// latch beside it)
// ---------------------------------------------------------------------------

/** The fields a read's row is built from; a `status` result carries no note. */
interface RowFields {
  readonly state: string
  readonly launch_started_at?: string | null
  readonly liveness_note?: string
}

/**
 * Row `rowId` as the rule reads it, from the stub's builder for `shape`: a
 * `get` or `list` row as built; a `status` result given `rowId`, as the
 * own-row `status` step gives it (its note, which `status` never carries,
 * dropped). A `pending` row with no `launch_started_at` key gets the stub's
 * default launch start.
 */
function rowRead(shape: LaunchStartReadShape, rowId: string, fields: RowFields): RowReadRow {
  if (shape === 'status') {
    const { liveness_note: _status_carries_no_note, ...statusFields } = fields
    return { ...cannedStatusResult(statusFields), instance_id: rowId }
  }
  return shape === 'get' ? cannedGetResult({ instance_id: rowId, ...fields }) : cannedListRow({ instance_id: rowId, ...fields })
}

/** Key `key`'s own row (`cscb_<key>`), read with `shape`. */
const ownRow = (shape: LaunchStartReadShape, key: string, fields: RowFields): RowReadRow => rowRead(shape, personaInstanceId(key), fields)

/** The rule's decision over a read made for `key`, its mark answered by `store`, as the shared reads ask it. */
function decide(store: RetiredKeyStore, key: string, row: RowReadRow, configured: boolean): RowReadDecision {
  return decideOwnRowRead({ key, row, configured, launchStartQualified: true, retiredMarked: store.isMarked(key) })
}

/** A store over a record holding `seed`. */
function storeOver(seed: Readonly<Record<string, RetiredKeySeed>>): RetiredKeyStore {
  writeRetiredKeysRecord(dir, seed)
  return openStore().store
}

/** The four states that clear, in agent-director's order, as the pin case checks them. */
const CLEARING_STATES = [...RETIRED_ENTRY_CLEARING_STATES]

/** A state CSCB does not know: a clearing state's spelling with more after it, so a prefix match clears on it. */
const UNKNOWN_STATE = `${CLEARING_STATES[0]}_elsewhere`

/** Every read shape × every clearing state × configured or not. */
const CLEARING_ROWS = LAUNCH_START_READ_SHAPES.flatMap((shape) =>
  CLEARING_STATES.flatMap((state) => [true, false].map((configured) => [shape, state, configured] as const)),
)

/** The row fields that never clear, by name: `pending` with and without a launch start, the dead states, and a state CSCB does not know. */
const NON_CLEARING_FIELDS: ReadonlyArray<readonly [string, RowFields]> = [
  ['pending with a launch start', { state: AGENT_DIRECTOR_PENDING_STATE }],
  ...NO_LAUNCH_START_FORM_NAMES.map((form) => [
    `pending with no launch start (${form})`,
    { state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: NO_LAUNCH_START_FORMS[form] },
  ] as const),
  ...[...AGENT_DIRECTOR_DEAD_STATES].map((state) => [state, { state }] as const),
  ['a state CSCB does not know', { state: UNKNOWN_STATE }],
]

/** Every read shape × every non-clearing row × configured or not. */
const NON_CLEARING_ROWS = LAUNCH_START_READ_SHAPES.flatMap((shape) =>
  NON_CLEARING_FIELDS.flatMap(([name, fields]) => [true, false].map((configured) => [shape, name, configured, fields] as const)),
)

/**
 * Reads that never clear whatever their state, over {@link SEED} (`alpha`
 * marked, `beta` not, `gamma` not recorded), by name: the key the read is
 * made for and the id of the row it reads.
 */
const OTHER_KEY_READS: ReadonlyArray<readonly [string, string, string]> = [
  ['the own row of a key recorded with no mark', 'beta', personaInstanceId('beta')],
  ['the own row of a key not recorded', 'gamma', personaInstanceId('gamma')],
  ['the marked key\'s own row, read for an unmarked key', 'beta', personaInstanceId('alpha')],
  ['another key\'s own row, read for the marked key', 'alpha', personaInstanceId('beta')],
  ['another caller\'s row, read for the marked key', 'alpha', LAUNCH_START_ANOTHER_CALLERS_ID],
  ['a row whose id only starts with the marked key\'s own, read for it', 'alpha', `${personaInstanceId('alpha')}_x`],
]

describe('the entry-clear decision over one read of a key\'s row', () => {
  test('pin: the clearing states are waiting, working, ask_user and check_permission: the live states other than pending', () => {
    expect(CLEARING_STATES).toEqual(['waiting', 'working', 'ask_user', 'check_permission'])
    expect(CLEARING_STATES).toEqual([...AGENT_DIRECTOR_LIVE_STATES].filter((state) => state !== AGENT_DIRECTOR_PENDING_STATE))
  })

  test.each(CLEARING_ROWS)('the marked key\'s own %s row read %s (configured: %p) decides the clear alone, with the state read', (shape, state, configured) => {
    const store = storeOver(SEED)
    expect(decide(store, 'alpha', ownRow(shape, 'alpha', { state }), configured)).toEqual({ clearRetiredEntry: { stateRead: state } })
  })

  test.each(NON_CLEARING_ROWS)('the marked key\'s own %s row reading %s (configured: %p) never clears: the mark changes nothing the rule decides', (shape, _name, configured, fields) => {
    const store = storeOver(SEED)
    const row = ownRow(shape, 'alpha', fields)

    const decision = decide(store, 'alpha', row, configured)

    expect(decision.clearRetiredEntry).toBeUndefined()
    expect(decision).toEqual(decideOwnRowRead({ key: 'alpha', row, configured, launchStartQualified: true, retiredMarked: false }))
  })

  test.each(LAUNCH_START_READ_SHAPES.flatMap((shape) => OTHER_KEY_READS.map(([name, key, rowId]) => [shape, name, key, rowId] as const)))(
    'a %s read of %s, in a clearing state, never clears',
    (shape, _name, key, rowId) => {
      const store = storeOver(SEED)
      const row = rowRead(shape, rowId, { state: 'working' })
      expect(decide(store, key, row, true)).toEqual(ROW_READ_NO_DECISION)
      expect(decideRetiredEntryClear({ key, row, configured: true, retiredMarked: store.isMarked(key) })).toBeUndefined()
    },
  )

  test.each([...LAUNCH_START_READ_SHAPES])('a %s read of the marked key\'s own live row with no mark answer given clears nothing (absent counts as unmarked)', (shape) => {
    expect(decideOwnRowRead({ key: 'alpha', row: ownRow(shape, 'alpha', { state: 'working' }), configured: true })).toEqual(ROW_READ_NO_DECISION)
  })

  test.each(
    LAUNCH_START_READ_SHAPES.flatMap((shape) => NO_LAUNCH_START_FORM_NAMES.flatMap((form) => [true, false].map((mark) => [shape, form, mark] as const))),
  )(
    'a configured persona\'s own %s row reading pending with no launch start (%s), recorded as a destructive modify\'s old half (mark: %p), decides the launch-start latch only, never a clear',
    (shape, form, mark) => {
      const store = storeOver({ alpha: { cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, mark } })
      const row = ownRow(shape, 'alpha', { state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: NO_LAUNCH_START_FORMS[form] })
      expect(decide(store, 'alpha', row, true)).toEqual(ROW_READ_LAUNCH_START_NOT_RECORDED)
    },
  )

  test.each(
    (['get', 'list'] as const).flatMap((shape) => [...CLEARING_STATES, AGENT_DIRECTOR_PENDING_STATE].map((state) => [shape, state] as const)),
  )('the marked key\'s own %s row read %s with the latching note: configured, the note latch and the clear (only off pending) on the one read; not configured, the clear alone', (shape, state) => {
    const store = storeOver(SEED)
    const row = ownRow(shape, 'alpha', { state, liveness_note: provenanceNote })
    const clears = state !== AGENT_DIRECTOR_PENDING_STATE
    const clear = clears ? { clearRetiredEntry: { stateRead: state } } : {}

    expect(decide(store, 'alpha', row, true)).toEqual({
      latch: { latchCase: LATCH_CASE_CONFLICTING_LABELS, refusedOperation: REFUSED_OPERATION_BRING_UP, rowState: latchRowStateRead(state) },
      ...clear,
    })
    expect(decide(store, 'alpha', row, false)).toEqual(clears ? clear : ROW_READ_NO_DECISION)
  })
})

describe('the clear end to end over the store: only a qualifying read removes an entry, durably (hatch A3)', () => {
  /** The seed with a second marked key, so a clear that removes more than its own entry shows. */
  const MARKED_SEED: Readonly<Record<string, RetiredKeySeed>> = { ...SEED, delta: { cause: RETIRED_KEY_CAUSE_ABSENT_AT_START, mark: true } }

  /** What the clear's line names of the read, as the shared reads hand it to the store. */
  const readNamed = (state: string): string => `its row read ${state} with its mark set (retired-keys.test: own-row read)`

  /**
   * One read acted on as the shared reads act on it: the rule asked with the
   * store's mark, and its clear decision handed to the store's `clear`.
   * Answers the decision and the clear's outcome (undefined with no clear).
   */
  function readAndAct(rig: Rig, key: string, row: RowReadRow, configured = true): { decision: RowReadDecision; cleared: string | undefined } {
    const decision = decide(rig.store, key, row, configured)
    const clear = decision.clearRetiredEntry
    return { decision, cleared: clear === undefined ? undefined : rig.store.clear(key, readNamed(clear.stateRead)) }
  }

  /** The seed's record without `key`'s entry. */
  function seedWithout(key: string): RetiredKeyRecord {
    const record = new Map(retiredKeysRecordOf(MARKED_SEED))
    record.delete(key)
    return record
  }

  test.each([...LAUNCH_START_READ_SHAPES])('a %s read of the marked key\'s own working row removes only its entry, in one write, durably, with one line naming the file and the read; the next read of it writes nothing', (shape) => {
    writeRetiredKeysRecord(dir, MARKED_SEED)
    const rig = openStore()
    const row = ownRow(shape, 'alpha', { state: 'working' })

    expect(readAndAct(rig, 'alpha', row).cleared).toBe(RETIRED_KEYS_WRITTEN)

    expect(rig.writes).toHaveLength(1)
    expect(rig.store.snapshot().entries).toEqual(seedWithout('alpha'))
    expect(freshRecord()).toEqual(seedWithout('alpha'))
    expect(rig.logs).toHaveLength(1)
    expect(rig.logs[0]).toContain(rig.store.path)
    expect(rig.logs[0]).toContain(readNamed('working'))

    // No longer recorded, so no longer marked: the same read decides nothing more.
    expect(readAndAct(rig, 'alpha', row)).toEqual({ decision: ROW_READ_NO_DECISION, cleared: undefined })
    expect(rig.writes).toHaveLength(1)
  })

  test('no other read, record or mark removes an entry: every non-qualifying read of every key, a record of a new key and a mark leave every entry, on disk too', async () => {
    writeRetiredKeysRecord(dir, MARKED_SEED)
    const rig = openStore()

    for (const shape of LAUNCH_START_READ_SHAPES) {
      for (const key of ['alpha', 'beta', 'delta', 'gamma']) {
        for (const [, fields] of NON_CLEARING_FIELDS) {
          for (const configured of [true, false]) expect(readAndAct(rig, key, ownRow(shape, key, fields), configured).cleared).toBeUndefined()
        }
      }
      for (const [, key, rowId] of OTHER_KEY_READS) {
        expect(readAndAct(rig, key, rowRead(shape, rowId, { state: 'working' })).cleared).toBeUndefined()
      }
    }
    expect([rig.writes, rig.logs]).toEqual([[], []])

    await rig.clock.advance(1_000)
    expect(rig.store.record([{ key: 'gamma', cause: RETIRED_KEY_CAUSE_REMOVED }]).outcome).toBe(RETIRED_KEYS_WRITTEN)
    expect(rig.store.mark('beta')).toBe(RETIRED_KEYS_WRITTEN)

    const expected = new Map(retiredKeysRecordOf(MARKED_SEED))
    expected.set('gamma', { retiredAt: rig.stamp(), cause: RETIRED_KEY_CAUSE_REMOVED, newLifeBegunAt: null })
    expected.set('beta', { ...expected.get('beta')!, newLifeBegunAt: rig.stamp() })
    expect(freshRecord()).toEqual(expected)
  })

  test('a clear whose write fails keeps the entry, in memory and in the file, with one line naming the read; the next qualifying read clears it', () => {
    writeRetiredKeysRecord(dir, MARKED_SEED)
    const before = fileBytes()
    const rig = openStore()
    rig.writeFails = errnoError('EIO')

    const failed = readAndAct(rig, 'alpha', ownRow('status', 'alpha', { state: 'ask_user' }))

    expect(failed.cleared).toBe(RETIRED_KEYS_WRITE_FAILED)
    expect(rig.store.snapshot().entries).toEqual(retiredKeysRecordOf(MARKED_SEED))
    expect(rig.store.isMarked('alpha')).toBe(true)
    expect(fileBytes()).toEqual(before)
    expect(rig.logs).toHaveLength(1)
    expect(rig.logs[0]).toContain(rig.store.path)
    expect(rig.logs[0]).toContain(readNamed('ask_user'))

    rig.writeFails = undefined
    expect(readAndAct(rig, 'alpha', ownRow('get', 'alpha', { state: 'check_permission' })).cleared).toBe(RETIRED_KEYS_WRITTEN)
    expect(freshRecord()).toEqual(seedWithout('alpha'))
  })
})

// ---------------------------------------------------------------------------
// End to end over the session manager and the stub, on `makeRecoveryHarness`, whose one store is installed as
// `main()` installs it. A recorded key whose row `expire` already removed is
// launched by its reuse, an ordinary fresh spawn; the reuse that succeeds sets
// the mark, which a store loaded anew over the same directory reads (a server
// restart); the new life's first read live other than `pending` removes the
// entry, durably, through the shared own-row read's clear.
// ---------------------------------------------------------------------------

describe('a recorded key\'s reuse sets its mark, which survives a restart, and its new life\'s first live read clears the entry, end to end', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
  })

  /** The store the next server start loads over `stateDir`. */
  function restartedStore(stateDir: string): RetiredKeyStore {
    const loaded = loadRetiredKeyStore(stateDir, { log: () => {} })
    if (loaded.kind !== 'loaded') throw new Error(`the store did not load: ${loaded.message}`)
    return loaded.store
  }

  test('P recorded with no row: one spawn carrying the reuse flag, no get or resume, fresh-retired; the mark read by a store loaded anew; a pending read of the new life clears nothing; its first waiting read removes the entry, in the file and after a restart, with the store\'s one clear line', async () => {
    const h = (harness = makeRecoveryHarness())
    const [p, q] = h.keys as [string, string]
    h.retireKey(p)
    h.retireKey(q, { mark: true })
    h.script({ getError: errSpawnNotFound(), statusResult: cannedStatusResult({ state: AGENT_DIRECTOR_PENDING_STATE }) })

    expect(await h.launch(p)).toStrictEqual({ key: p, action: SPAWN_ACTION_FRESH_RETIRED })

    expect(h.stub.calls.spawnCalls).toEqual([reuseSpawnOf(h, p)])
    expect([h.stub.calls.getCalls, h.stub.calls.resumeCalls]).toEqual([[], []])

    const marked = readRetiredKeysRecord(h.stateDir)
    expect(marked?.get(p)?.newLifeBegunAt).toMatch(RFC3339_UTC)
    expect([restartedStore(h.stateDir).isMarked(p), restartedStore(h.stateDir).entry(p)]).toEqual([true, marked?.get(p)])

    expect(await readPersonaRowState(p)).toMatchObject({ state: AGENT_DIRECTOR_PENDING_STATE })
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(marked)

    h.script({ statusResult: cannedStatusResult({ state: 'waiting' }) })
    expect(await readPersonaRowState(p)).toEqual({ state: 'waiting' })

    const afterClear = new Map(marked)
    afterClear.delete(p)
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(afterClear)
    expect([h.retiredKeys.isRecorded(p), restartedStore(h.stateDir).isRecorded(p), restartedStore(h.stateDir).isMarked(q)]).toEqual([false, false, true])
    expect(retiredKeyLinesIn(h.errors).at(-1)).toBe(retiredEntryClearedLine(h.retiredKeys.path, p, 'waiting', RETRY_ROW_READ_SITE))
  })
})

// ---------------------------------------------------------------------------
// second trigger end to end, on `makeRecoveryHarness` built with `harnessNow`, so the session
// manager reads each launch call's window on the harness clock, and
// `scriptTimedLaunch` times P's reuse spawn and places its row's launch start
// against that window. A reuse of a recorded key that ended in a launch
// timeout, whose one `get` read this launch's row (its launch start inside the
// window), launched: its mark is set, read back through the helper and a store
// loaded anew over the same directory, and the record stays, across a restart
// (a new harness over the record the first one wrote), until the new life's
// row reads live other than `pending`; that row is never replaced. A row whose

// the live-row sequence. What the launch answers in every other
// respect, and the window itself, are tests/session-manager.test.ts's.
// ---------------------------------------------------------------------------

describe('a recorded key\'s reuse that timed out but launched sets its mark, kept across a restart until its new life reads live other than pending, its row never replaced (second trigger)', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
  })

  /** The harness clock's time when the case makes P's launch: a whole minute, so the placed launch starts are plain 2026 times. */
  const LAUNCH_AT_MS = Date.UTC(2026, 9, 2, 10, 0, 0)

  /** How long P's timed reuse spawn takes on the harness clock. */
  const CALL_MS = 5_000

  /** Both launch-timeout forms. */
  const FORMS = [LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT, LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE] as const

  /** A harness on its own session-manager clock, moved to `LAUNCH_AT_MS`, with P recorded as removed and not marked; Q recorded and marked. */
  async function recordedP(): Promise<{ h: RecoveryHarness; p: string; q: string; ref: string }> {
    const h = (harness = makeRecoveryHarness({ harnessNow: true }))
    const [p, q] = h.keys as [string, string]
    h.retireKey(p)
    h.retireKey(q, { mark: true })
    await h.clock.advanceTo(LAUNCH_AT_MS)
    return { h, p, q, ref: renderPersonaRef(personaOf(h, p).name, p) }
  }

  function timedReuse(h: RecoveryHarness, p: string, options: TimedLaunchOptions): TimedLaunch {
    const t = scriptTimedLaunch(h, p, { reuse: true, takesMs: CALL_MS, ...options })
    h.script({ statusFn: (params) => (params.instance_id === personaInstanceId(p) && t.window()?.endMs !== undefined ? t.statusRow() : cannedStatusResult()) })
    return t
  }

  /** The store the next server start loads over `stateDir`. */
  function restartedStore(stateDir: string): RetiredKeyStore {
    const loaded = loadRetiredKeyStore(stateDir, { log: () => {} })
    if (loaded.kind !== 'loaded') throw new Error(`the store did not load: ${loaded.message}`)
    return loaded.store
  }

  /** A stand-in for what the mark's write did, to cut the new-life line's fixed words from its builder. */
  const MARK_PROBE = '<mark>'

  /** The new-life lines of a timed-out reuse among `h.errors` for `ref` (`timedOutReuseNewLifeLine`, whatever its mark's write did). */
  function newLifeLinesIn(h: RecoveryHarness, ref: string): string[] {
    const probe = timedOutReuseNewLifeLine(ref, MARK_PROBE)
    const head = probe.slice(0, probe.indexOf(MARK_PROBE))
    const tail = probe.slice(probe.indexOf(MARK_PROBE) + MARK_PROBE.length)
    return h.errors.filter((line) => line.startsWith(head) && line.endsWith(tail))
  }

  /** P's own calls the stub recorded, by verb (a replacement would be a `spawn`, a `resume` or a `kill`). */
  function replacementsOf(h: RecoveryHarness, p: string): { spawns: number; resumes: number; kills: number } {
    const id = personaInstanceId(p)
    const on = (calls: readonly { instance_id?: unknown }[]): number => calls.filter((params) => params.instance_id === id).length
    return { spawns: on(h.stub.calls.spawnCalls), resumes: on(h.stub.calls.resumeCalls), kills: on(h.stub.calls.killCalls) }
  }

  test.each(FORMS.flatMap((form) => (['at-start', 'at-end'] as const).map((launchStart) => [form, launchStart] as const)))(
    'a timed-out reuse (%s, launch start %s) marks this new life once; its pending retry keeps the record and replaces nothing',
    async (form, launchStart) => {
      const { h, p, q, ref } = await recordedP()
      const before = readRetiredKeysRecord(h.stateDir)!
      const sequences = recordSequenceStarts()
      const t = timedReuse(h, p, { end: form, launchStart })

      expect(await h.launch(p)).toStrictEqual({ key: p, action: SPAWN_ACTION_RETRYING })

      // One reuse spawn, then the one get; this launch's row recorded.
      expect(h.stub.calls.spawnCalls).toEqual([reuseSpawnOf(h, p)])
      expect(h.stub.calls.getCalls.map((params) => params.instance_id)).toEqual([personaInstanceId(p)])
      expect(thisLaunchRowOf(p)?.launchStartMs).toBe(Date.parse(t.launchStartedAt()!))
      // The mark: written once, in the file, P's entry otherwise as it was; Q's untouched.
      const marked = readRetiredKeysRecord(h.stateDir)!
      expect(marked.get(p)).toEqual({ ...before.get(p)!, newLifeBegunAt: expect.stringMatching(RFC3339_UTC) })
      expect(marked.get(q)).toEqual(before.get(q))
      expect(h.retiredKeyWrites.slice(-1)).toEqual([{ path: h.retiredKeys.path, ok: true }])
      expect([restartedStore(h.stateDir).isMarked(p), restartedStore(h.stateDir).entry(p)]).toEqual([true, marked.get(p)])
      expect(newLifeLinesIn(h, ref)).toHaveLength(1)
      // The mark came before the cover decision: P's row is its covered new life, never the old life's sequence.
      expect(sequences).toEqual([])

      expect(readRetiredKeysRecord(h.stateDir)).toEqual(marked)
      // The retry the launch's outcome armed reads the row (its read and its pending step's get) and launches nothing over it.
      const order = recordCallOrder(h)
      await retryNow(h, p)
      expect(order).toEqual(['status', 'get'])
      expect(readRetiredKeysRecord(h.stateDir)).toEqual(marked)
      expect(replacementsOf(h, p)).toEqual({ spawns: 1, resumes: 0, kills: 0 })
      expect(newLifeLinesIn(h, ref)).toHaveLength(1)
    },
  )

  test.each([...FORMS])(
    '(%s): across a restart the record a timed-out reuse marked is still in place while the new life reads pending, a pending-only retry over it replaces nothing, and its first read live other than pending removes the entry, in the file and for the next start',
    async (form) => {
      const first = await recordedP()
      const { p, q } = first
      const t = timedReuse(first.h, p, { end: form })
      expect(await first.h.launch(p)).toStrictEqual({ key: p, action: SPAWN_ACTION_RETRYING })

      const marked = readRetiredKeysRecord(first.h.stateDir)!
      const entry = marked.get(p)!
      expect(entry.newLifeBegunAt).toMatch(RFC3339_UTC)
      const pendingRow = { state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: t.launchStartedAt()! } as const

      // The restart: a new server over the record the first one wrote.
      harness = undefined
      first.h.cleanup()
      const h = (harness = makeRecoveryHarness({
        harnessNow: true,
        retiredKeys: () => Object.fromEntries([...marked].map(([key, e]) => [key, { cause: e.cause, retiredAt: e.retiredAt, mark: e.newLifeBegunAt }])),
      }))
      expect(h.keys).toEqual(first.h.keys)
      expect(h.retiredEntry(p)).toEqual({ recorded: true, marked: true, entry })

      // The new life still pending: a shared row read, then a pending-only retry (its read and its step's get), clear nothing and launch nothing.
      h.script({ statusResult: cannedStatusResult(pendingRow), getResult: personaRow(h, p, pendingRow) })
      expect(await readPersonaRowState(p)).toMatchObject({ state: AGENT_DIRECTOR_PENDING_STATE })
      h.controller.armPendingOnly(p)
      const order = recordCallOrder(h)
      await retryNow(h, p)
      expect(order).toEqual(['status', 'get'])
      expect(readRetiredKeysRecord(h.stateDir)).toEqual(marked)
      expect(replacementsOf(h, p)).toEqual({ spawns: 0, resumes: 0, kills: 0 })
      h.controller.stop(p, 'the case is over')

      // Its first read live other than pending removes the entry, durably; Q's stays.
      h.script({ statusResult: cannedStatusResult({ state: 'waiting' }) })
      expect(await readPersonaRowState(p)).toEqual({ state: 'waiting' })
      const afterClear = new Map(marked)
      afterClear.delete(p)
      expect(readRetiredKeysRecord(h.stateDir)).toEqual(afterClear)
      expect([restartedStore(h.stateDir).isRecorded(p), restartedStore(h.stateDir).isMarked(q)]).toEqual([false, true])
      expect(retiredKeyLinesIn(h.errors).at(-1)).toBe(retiredEntryClearedLine(h.retiredKeys.path, p, 'waiting', RETRY_ROW_READ_SITE))
    },
  )

  // Test clause for the second trigger: a mark whose write failed
  // after a timed-out reuse is written again at the key's next launch decision
  // (the ladder's start, `retiredLaunchReadingOf`), with writes working again.
  // P is read as marked, so that launch is a reuse that collides with its new
  // life, still `pending` with this launch's start; the ladder handles the row
  // as any live row of P, and nothing replaces it.

  test('a timed-out reuse whose mark write failed: P\'s next launch decision writes the held mark once, in the file and for the next start; the reuse collides with the pending new life, which is not replaced, killed or sequenced', async () => {
    const { h, p, q } = await recordedP()
    const before = readRetiredKeysRecord(h.stateDir)!
    const sequences = recordSequenceStarts()
    timedReuse(h, p, {})
    h.failRetiredKeyWrites()
    expect(await h.launch(p)).toStrictEqual({ key: p, action: SPAWN_ACTION_RETRYING })
    expect([h.retiredEntry(p).marked, restartedStore(h.stateDir).isMarked(p)]).toEqual([true, false])
    const writes = h.retiredKeyWrites.length
    const storeLines = retiredKeyLinesIn(h.errors).length

    h.script({ spawnError: errInstanceIdCollision() })
    expect(await h.launch(p)).toStrictEqual({ key: p, action: 'no-op' })

    expect(h.retiredKeyWrites.slice(writes)).toEqual([{ path: h.retiredKeys.path, ok: true }])
    expect(retiredKeyLinesIn(h.errors).slice(storeLines)).toHaveLength(1)
    const written = readRetiredKeysRecord(h.stateDir)!
    expect(written.get(p)).toEqual({ ...before.get(p)!, newLifeBegunAt: expect.stringMatching(RFC3339_UTC) })
    expect(written.get(q)).toEqual(before.get(q))
    expect([restartedStore(h.stateDir).isMarked(p), restartedStore(h.stateDir).entry(p)]).toEqual([true, written.get(p)])
    expect(sequences).toEqual([])
    expect(replacementsOf(h, p)).toEqual({ spawns: 2, resumes: 0, kills: 0 })
    expect(h.stub.calls.spawnCalls.at(-1)).toEqual(reuseSpawnOf(h, p))
    h.controller.stop(p, 'the case is over')
  })
})
