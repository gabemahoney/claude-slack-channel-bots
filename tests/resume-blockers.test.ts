/**
 * The two first-blocker decisions share comparison facts, but have different
 * priorities. Exercise them without the server and check the CLI import boundary
 * in a child where none of the parent suite's fixture imports are cached.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { configDirLabelValue, EFFORT_LABEL_KEY, MODEL_LABEL_KEY, type StartLabelKey } from '../src/persona-identity.ts'
import {
  compareRowToPersona,
  findCollisionResumeBlocker,
  findResumePointBlocker,
  personaConfigDirLabelValue,
  type CollisionResumeBlocker,
  type ResumePointBlocker,
  type RowPersonaComparison,
} from '../src/resume-blockers.ts'
import { cannedGetResult, type CannedGetResult } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { makePersonaConfig } from './test-helpers/persona-config.ts'
import { forbiddenServerLoads, importedSpecifiers, stripComments } from './test-helpers/source-audit.ts'
import { startLabelsOf, type StartValues } from './test-helpers/start-values.ts'
import { treeSnapshot } from './test-helpers/tree-snapshot.ts'

let home: string
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'cscb-resume-blockers-')))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** A matching, finished row, optionally launched with other Start Values. */
function fixture(values: StartValues = {}) {
  const persona = makePersonaConfig({}, home).personas[0]!
  mkdirSync(persona.working_directory, { recursive: true })
  const row = cannedGetResult({ state: 'ended', session_id: 'session' }, persona, home)
  row.labels = { ...row.labels, ...startLabelsOf(values) }
  const comparison = compareRowToPersona(row, persona, home)
  assertNoLeak(comparison)
  return { persona, row, comparison }
}

describe('findCollisionResumeBlocker', () => {
  const deferred = { workingDirectoryResolved: false, cwdCheckDeferred: true, cwdMatches: false }
  test.each<[string, Partial<RowPersonaComparison>, CollisionResumeBlocker]>([
    ['missing tag before deferral', { ...deferred, tagPrompt: false }, { kind: 'tag-prompt-missing' }],
    ['missing tag before mismatch', { tagPrompt: false, cwdMatches: false }, { kind: 'tag-prompt-missing' }],
    ['deferred non-match before retirement', deferred, { kind: 'cwd-deferred' }],
    ['other directory before retirement', { cwdMatches: false }, { kind: 'cwd-mismatch' }],
    ['retirement after a match', {}, { kind: 'retired-key' }],
  ])('%s', (_name, changes, expected) => {
    const comparison = { ...fixture().comparison, ...changes }
    const omitted = findCollisionResumeBlocker({ comparison })
    const result = findCollisionResumeBlocker({ comparison, retiredKeyRecorded: true })
    assertNoLeak({ omitted, result })
    expect(omitted).toStrictEqual(expected.kind === 'retired-key' ? undefined : expected)
    expect(result).toStrictEqual(expected)
  })

  test('lexically equal unresolved paths pass the cwd guard and still reach retirement', () => {
    const { row, persona } = fixture()
    const unavailable = () => { throw Object.assign(new Error('unavailable'), { code: 'EIO' }) }
    const comparison = compareRowToPersona(row, persona, home, unavailable, { realpath: realpathSync })
    const clear = findCollisionResumeBlocker({ comparison })
    const retired = findCollisionResumeBlocker({ comparison, retiredKeyRecorded: true })
    assertNoLeak({ comparison, clear, retired })
    expect(comparison).toMatchObject({
      workingDirectoryResolved: false, cwdMatches: true, cwdCheckDeferred: true, configDirMatches: true,
    })
    expect(clear).toBeUndefined()
    expect(retired).toStrictEqual({ kind: 'retired-key' })
  })
})

describe('findResumePointBlocker', () => {
  type Input = Parameters<typeof findResumePointBlocker>[0]
  type Cause = Partial<Omit<Input, 'row' | 'comparison'>> & { comparison?: Partial<RowPersonaComparison> }
  type EarlierKind = Exclude<ResumePointBlocker['kind'], 'start-values-differ'>

  const unresolved = { comparison: { configDirResolved: false, configDirMatches: undefined, expectedConfigDirLabel: undefined } }
  const retired = { retiredKeyRecorded: true }
  const disabled = { resumeEnabled: false }
  const untagged = { comparison: { tagPrompt: false } }
  const mismatch = { comparison: { configDirMatches: false, configDirLabel: undefined } }
  const hold = { ambiguityHold: true }
  const fallback = { unreportedResumeFallback: true }
  const changed = { comparison: { startValuesDiffering: [MODEL_LABEL_KEY] } } as const

  test.each<[EarlierKind, Cause, Cause]>([
    ['config-dir-unresolved', unresolved, retired],
    ['retired-key', retired, disabled],
    ['resume-disabled', disabled, untagged],
    ['tag-prompt-missing', untagged, mismatch],
    ['config-dir-mismatch', mismatch, hold],
    ['ambiguity-hold', hold, fallback],
    ['unreported-resume-fallback', fallback, changed],
  ])('%s blocks alone, beats the next cause, and still blocks without a session', (kind, first, next) => {
    const { row, comparison } = fixture()
    const input = { row, resumeEnabled: true, ...first, comparison: { ...comparison, ...first.comparison } }
    const alone = findResumePointBlocker(input)
    const conflict = findResumePointBlocker({ ...input, ...next, comparison: { ...input.comparison, ...next.comparison } })
    const differing = { ...input, comparison: { ...input.comparison, ...changed.comparison } }
    row.session_id = ''
    const empty = findResumePointBlocker(differing)
    delete (row as Partial<CannedGetResult>).session_id
    const absent = findResumePointBlocker(differing)
    assertNoLeak({ alone, conflict, empty, absent })
    expect(alone).toStrictEqual({ kind })
    expect(conflict).toStrictEqual({ kind })
    expect(empty).toStrictEqual({ kind })
    expect(absent).toStrictEqual({ kind })
  })

  test.each<[string, StartValues, StartLabelKey[]]>([
    ['model', { model: 'Oriole' }, [MODEL_LABEL_KEY]],
    ['effort', { effort: 'high' }, [EFFORT_LABEL_KEY]],
    ['model before effort', { model: 'Oriole', effort: 'high' }, [MODEL_LABEL_KEY, EFFORT_LABEL_KEY]],
  ])('with a session, differing Start Values return only keys (%s)', (_name, values, differing) => {
    const { comparison, row } = fixture(values)
    const result = findResumePointBlocker({ comparison, row, resumeEnabled: true })
    assertNoLeak(result)
    expect(result).toStrictEqual({ kind: 'start-values-differ', differing })
  })

  test.each(['absent', 'empty'])('%s session_id suppresses differing Start Values', variant => {
    const { comparison, row } = fixture({ model: 'Oriole', effort: 'high' })
    if (variant === 'absent') delete (row as Partial<CannedGetResult>).session_id
    else row.session_id = ''
    const result = findResumePointBlocker({ comparison, row, resumeEnabled: true })
    assertNoLeak(result)
    expect(result).toBeUndefined()
  })

  test('the supplied home determines the default config label and a match clears both decisions', () => {
    const { row, persona, comparison } = fixture()
    const label = personaConfigDirLabelValue(undefined, home)
    const collision = findCollisionResumeBlocker({ comparison })
    const resume = findResumePointBlocker({ comparison, row, resumeEnabled: true })
    const other = compareRowToPersona(row, persona, join(home, 'other'))
    const mismatch = findResumePointBlocker({ comparison: other, row, resumeEnabled: true })
    assertNoLeak({ label, collision, resume, other, mismatch })
    expect(label).toBe(configDirLabelValue(join(home, '.claude'), home))
    expect(comparison.expectedConfigDirLabel).toBe(label)
    expect(collision).toBeUndefined()
    expect(resume).toBeUndefined()
    expect(mismatch).toStrictEqual({ kind: 'config-dir-mismatch' })
  })
})

const source = resolve(import.meta.dir, '../src/resume-blockers.ts')

test('no direct session-manager import or transitive server, Slack or runtime AD client load', () => {
  const { loads, forbidden } = forbiddenServerLoads('resume-blockers.ts')
  expect(loads.modules.has('config.ts')).toBe(true)
  expect(loads.modules.has('persona-identity.ts')).toBe(true)
  expect(forbidden).toEqual([])
  expect(loads.packages.filter(({ specifier }) => /^agent-director(?:\/|$)/.test(specifier))).toEqual([])
  const specifiers = importedSpecifiers(stripComments(readFileSync(source, 'utf8')))
  expect(specifiers).not.toContain('./session-manager.ts')
})

// Bun loads source natively. Watch application calls on both the CommonJS
// and ESM builtin surfaces before the first dynamic import. A swallowed
// failure still leaves its operation name in the report, never its arguments.
const importProbe = String.raw`
  import { spyOn } from 'bun:test'
  import fs, * as fsExports from 'node:fs'
  import promises, * as promiseExports from 'node:fs/promises'
  import timers, * as timerExports from 'node:timers'
  import delays, * as delayExports from 'node:timers/promises'

  const effects = []
  function refuse(name) {
    effects.push(name)
    throw new Error('unexpected effect: ' + name)
  }
  function watch(surfaces, methods) {
    for (const surface of new Set(surfaces)) {
      for (const method of methods) spyOn(surface, method).mockImplementation(() => refuse(method))
    }
  }
  const paths = ['access', 'appendFile', 'lstat', 'mkdir', 'mkdtemp', 'open', 'readFile', 'readdir', 'readlink', 'realpath', 'stat', 'writeFile']
  watch([fs, fsExports], [...paths, ...paths.map(name => name + 'Sync'), 'existsSync', 'createReadStream', 'createWriteStream'])
  watch([fs.promises, promises, promiseExports], paths)
  watch([Bun], ['file', 'write'])
  watch([globalThis, timers, timerExports, delays, delayExports], ['setTimeout', 'setInterval', 'setImmediate'])
  Bun.plugin({
    name: 'no-client',
    setup(build) {
      build.onLoad({ filter: /\/node_modules\/(?:agent-director|@slack)\// }, () => refuse('client load'))
    },
  })

  const mod = await import(process.argv[2])
  const input = JSON.parse(process.argv[3])
  const collision = mod.findCollisionResumeBlocker(input)
  const resume = mod.findResumePointBlocker(input)
  process.stdout.write(JSON.stringify({ effects, collision, resume }))
`

test('a fresh import and both decisions do no application I/O, construct no client, schedule nothing and log nothing', () => {
  const { comparison, row } = fixture({ effort: 'high' })
  const input = { comparison: { ...comparison, cwdMatches: false }, row: { session_id: row.session_id }, resumeEnabled: true }
  const scriptPath = join(home, 'observe-import.ts')
  writeFileSync(scriptPath, importProbe)
  // The helper creates and removes its preload under home, changing only the root mtime.
  const before = treeSnapshot(home).slice(1)
  try {
    const result = runInFakeHome({
      home, cwd: home, stateDir: join(home, 'state'), tools: [], noInstall: true, timeoutMs: 3000,
      scriptPath, args: [source, JSON.stringify(input)],
      env: { TMPDIR: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    })
    expect(result.observedHomedir).toBe(home)
    assertNoLeak({ result, files: writtenFile(home) })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.payloadStdout).toBe(JSON.stringify({
      effects: [], collision: { kind: 'cwd-mismatch' },
      resume: { kind: 'start-values-differ', differing: [EFFORT_LABEL_KEY] },
    }))
    expect(treeSnapshot(home).slice(1)).toEqual(before)
  } catch (error) {
    assertNoLeak(error)
    throw error
  }
})
