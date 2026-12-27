/**
 * Checked-in test2 release acceptance: the R66 kit, its R rebind builder and every transitive packet
 * check, run from the committed bytes under tests/release-acceptance/test2.
 *
 * Each run copies that tree into a private mkdtemp directory and runs the original Python/TS checks
 * there unchanged (they write receipts and temporary directories beside themselves). Every old check
 * ID listed in test2/check-map.json is one test named `<runner> <id>`, and each runner also fails on
 * any failing case the map does not list, so no case can drop out silently. A map-integrity test fixes
 * the legacy population (1053) and the retained v1 fakes (60) so the map itself cannot shrink. The test2 observer
 * runners run from its root-bound successor packet, whose root-bound controls (check-map.json `successor`) are tests
 * named `test2-observer-root-bound <id>`, counted apart from those totals. Everything here is fake
 * or static: no Docker, SSH, native, capture or network call, and no authority becomes established.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const REPO = join(import.meta.dir, '..')
const SOURCE = join(import.meta.dir, 'release-acceptance', 'test2')
// Every lifted packet names this interpreter in its commands and argv catalogues.
const PYTHON = '/usr/bin/python3'
const PY_FLAGS = ['-I', '-S', '-B']
const BUN_FLAGS = ['--no-env-file', '--config=/dev/null']
const KIT = 'M-native-recovery-a53d8130-r66'

// The old drivers' bounds (`/usr/bin/timeout` in run-check.sh): 60 s for a fakes/controls run or tsc.
const CHECK_TIMEOUT_MS = 60_000
// The R66 mutation driver bound: nine full check-fakes runs, each in its own kit copy.
const MUTATION_TIMEOUT_MS = 300_000
// Bun's per-test budget: the child's own bound plus room for spawning and parsing.
const TEST_MARGIN_MS = 30_000
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

const V1 = 'M-native-recovery-a53d8130-v1'
// The mapped legacy population and the retained v1 fakes, fixed here so a map edit cannot shrink either silently.
const LEGACY_TOTAL = 1053
const RETAINED_V1 = { 'v1-check-adapter': 5, 'v1-check-fakes': 55 } as const
// The functions check-collector.py reports as changed from the v3 collector (sorted).
const COLLECTOR_CHANGED_FUNCTIONS = ['check', 'establish_private_group', 'main', 'parent_safe', 'parse_private_group']

// The test2 observer's root-bound successor (check-map.json `successor`, written by generate-bindings.py
// pin-observer-successor). Its root-bound controls run in the same check-fakes run as test2-observer-fakes but are
// counted apart from the legacy and retained totals, as registry.successor_controls.
const OBSERVER = 'M-test2-current-a53d8130-v3-root-bound'
const OBSERVER_ROOT_BOUND = 'test2-observer-root-bound'
const OBSERVER_TEMPLATES = ['mi-check.argv.json', 'mi-observe.argv.json']

type Runner = { ids: string[]; expect?: Record<string, string[]> }
const MAP = JSON.parse(readFileSync(join(SOURCE, 'check-map.json'), 'utf8')) as {
  runners: Record<string, Runner>
  counts: Record<string, number>
  registry: { legacy_total: number; retained_v1_runners: string[]; retained_v1_total: number; total: number; successor_controls: number }
  successor: {
    packet: string; origin: string; runner: string; placeholder_member: string; templates: string[]
    old_to_new: { runner: string; old: string; new: string }[]; controls: { id: string; behavior: string }[]
  }
}

let root = ''
let home = ''
let work = ''
let evidence = ''

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'test2-acceptance-'))
  home = join(root, 'home')
  work = join(root, 'test2')
  evidence = join(root, 'evidence')
  mkdirSync(home)
  mkdirSync(evidence)
  cpSync(SOURCE, work, { recursive: true })
})

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

type Run = { code: number | null; signal: string | null; stdout: string; stderr: string }

function python(args: string[], timeoutMs = CHECK_TIMEOUT_MS): Run {
  const child = spawnSync(PYTHON, [...PY_FLAGS, ...args], {
    cwd: work, env: hostSafeChildEnv(home), encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (child.error) throw child.error
  return { code: child.status, signal: child.signal, stdout: child.stdout, stderr: child.stderr }
}

function bun(args: string[], timeoutMs = CHECK_TIMEOUT_MS): Run {
  const child = spawnSync(process.execPath, [...BUN_FLAGS, ...args], {
    cwd: work, env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (child.error) throw child.error
  return { code: child.status, signal: child.signal, stdout: child.stdout, stderr: child.stderr }
}

function json(run: Run): any {
  try {
    return JSON.parse(run.stdout)
  } catch {
    throw new Error(`unparseable stdout (exit ${run.code}, signal ${run.signal}): ${run.stdout.slice(0, 400)} ${run.stderr.slice(0, 400)}`)
  }
}

function lastJsonLine(run: Run): any {
  const lines = run.stdout.trim().split('\n')
  return json({ ...run, stdout: lines[lines.length - 1] ?? '' })
}

function memo<T>(make: () => T): () => T {
  let value: { v: T } | undefined
  return () => (value ??= { v: make() }).v
}

function sha256(raw: Buffer | string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function failing(results: Map<string, boolean>): string[] {
  return [...results].filter(([, ok]) => !ok).map(([id]) => id)
}

type Handler = { timeoutMs: number; overall?: () => void; check: (id: string) => void }

/** A runner whose one run yields a pass/fail per case ID. */
function cases(timeoutMs: number, run: () => { results: Map<string, boolean>; overall: () => void }): Handler {
  const once = memo(run)
  return {
    timeoutMs,
    overall: () => {
      const r = once()
      expect(failing(r.results)).toEqual([])
      r.overall()
    },
    check: id => {
      const ok = once().results.get(id)
      expect(ok === undefined ? `${id}: missing from the run` : ok ? 'ok' : `${id}: failed`).toBe('ok')
    },
  }
}

const fakes = memo(() => {
  const run = python([`${KIT}/check-fakes.py`])
  const path = join(evidence, 'r66-check-fakes.stdout')
  writeFileSync(path, run.stdout)
  return { run, path }
})

const observerFakes = memo(() => {
  const run = python([`${OBSERVER}/check-fakes.py`])
  const receipt = JSON.parse(readFileSync(join(work, 'r53-cw-receipts', 'observer-v3-root-bound', 'fake-results.json'), 'utf8'))
  return { run, out: lastJsonLine(run), receipt }
})
function adapter(kitDir: string, name: string): Run {
  const out = join(evidence, name)
  mkdirSync(out)
  return bun([join(work, kitDir, 'check-adapter.ts'), out, fakes().path])
}

function unittest(script: string) {
  return () => {
    const run = python([script])
    const results = new Map<string, boolean>()
    for (const m of run.stderr.matchAll(/^(test_\S+) \(.*\) \.\.\. (.*)$/gm)) results.set(m[1]!, m[2] === 'ok')
    return {
      results,
      overall: () => {
        expect(run.code).toBe(0)
        expect(run.stderr).toMatch(new RegExp(`^Ran ${results.size} tests? in `, 'm'))
        expect(run.stderr.trimEnd().endsWith('\nOK')).toBe(true)
      },
    }
  }
}

function staticCheck(args: string[], verify: (doc: any) => void, parse: (run: Run) => any = lastJsonLine): Handler {
  const once = memo(() => python(args))
  return {
    timeoutMs: CHECK_TIMEOUT_MS,
    check: () => {
      const run = once()
      expect(run.code).toBe(0)
      verify(parse(run))
    },
  }
}

function regenerate(script: string, extraArgs: (copy: string) => string[], compared: string[]) {
  const copy = join(root, `regen-${script.replace(/\W+/g, '-')}`)
  cpSync(join(work, KIT), copy, { recursive: true })
  const run = python([script, copy, ...extraArgs(copy)])
  expect(run.code).toBe(0)
  expect(run.stderr).toBe('')
  for (const name of compared) expect(sha256(readFileSync(join(copy, name)))).toBe(sha256(readFileSync(join(work, KIT, name))))
  return copy
}

const prologueCopy = memo(() => regenerate('mutation-r66/gen-prologue.py',
  () => [join(work, KIT), join(evidence, 'gen-prologue.json')], ['prologue.assembled.py']))

function sumsRows(raw: string): [string, string][] {
  return raw.trim().split('\n').map(line => {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line)
    if (!m) throw new Error(`malformed SHA256SUMS row: ${line}`)
    return [m[2]!, m[1]!]
  })
}

const HANDLERS: Record<string, Handler> = {
  'r66-check-fakes': cases(CHECK_TIMEOUT_MS, () => {
    const { run } = fakes()
    const doc = json(run)
    return {
      results: new Map((doc.results as { id: string; ok: boolean }[]).map(r => [r.id, r.ok === true])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(run.stderr).toBe('')
        expect(doc.kind).toBe('OWN_CONNECTED_FAKES_NOT_ADMISSION')
        expect(doc.failed).toEqual(0)
        // check-fakes.py reports `violations` as the integer len(VIOLATIONS).
        expect(doc.violations).toBe(0)
        expect(doc.cases).toBe(doc.results.length)
      },
    }
  }),
  'r66-check-adapter': cases(CHECK_TIMEOUT_MS * 2, () => {
    const run = adapter(KIT, 'r66-check-adapter')
    const doc = json(run)
    return {
      results: new Map((doc.cases as { id: string; ok: boolean }[]).map(c => [c.id, c.ok === true])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(run.stderr).toBe('')
        expect(doc.mirror_error).toBeNull()
        // check-adapter.ts reports `violations` as a count and the violations themselves in `violation_list`.
        expect(doc.violations).toBe(0)
        expect(doc.violation_list).toEqual([])
      },
    }
  }),
  'r66-static': staticCheck([`${KIT}/native-launch.py`, 'check'], doc => {
    expect(doc.state).toBe('STATIC_CHECK_OK')
    // recovery.py lists the unestablished authority kinds, in KINDS order, rather than counting them.
    expect(doc.authority_unestablished).toEqual(['semantics', 'current_facts', 'admission', 'interpreter', 'socket', 'client', 'capsule_trust'])
    expect(doc.operational).toBe('HELD')
    expect(doc.host_calls).toBe(0)
    expect(doc.native_admission).toBeNull()
  }),
  'r66-tsc': {
    timeoutMs: CHECK_TIMEOUT_MS,
    check: () => {
      const run = bun([join(REPO, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022',
        '--module', 'ESNext', '--moduleResolution', 'Bundler', '--allowImportingTsExtensions',
        '--typeRoots', join(REPO, 'node_modules/@types'), '--types', 'bun',
        join(work, KIT, 'native-api.ts'), join(work, KIT, 'check-adapter.ts'), join(work, KIT, 'sealed-authority.generated.ts')])
      expect(`${run.stdout}${run.stderr}`).toBe('')
      expect(run.code).toBe(0)
    },
  },
  'rebind-controls': cases(CHECK_TIMEOUT_MS, () => {
    const run = python(['R-bindings-r66/check_rebind.py'])
    const doc = json(run)
    return {
      results: new Map((doc.results as { id: string; ok: boolean }[]).map(r => [r.id, r.ok === true])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(run.stderr).toBe('')
        expect(doc.failed).toEqual([])
        expect(doc.cases).toBe(doc.results.length)
      },
    }
  }),
  // rebind_builder.py prints one indented JSON document, so the whole stdout must parse as exactly that document.
  'rebind-default-plan': staticCheck(['R-bindings-r66/rebind_builder.py', 'plan'], doc => {
    expect(doc.status).toBe('DRAFT_HELD_UNADMITTED')
    expect(Object.values(doc.gates)).toEqual(Array(7).fill('UNESTABLISHED'))
    expect(doc.operational).toBe('HELD')
    expect([doc.binding, doc.vectors, doc.admission_proposed]).toEqual([null, null, null])
    expect(doc.missing.map((m: { field: string }) => m.field)).toContain('source.identity')
  }, json),
  'r66-mutation': (() => {
    const once = memo(() => {
      const run = python(['mutation-r66/mutation-controls.py', join(evidence, 'r66-mutants'), join(work, KIT), work], MUTATION_TIMEOUT_MS)
      return { run, doc: json(run) }
    })
    return {
      timeoutMs: MUTATION_TIMEOUT_MS,
      overall: () => {
        const { run, doc } = once()
        expect(doc.all_caught).toBe(true)
        expect(run.code).toBe(0)
        expect(run.stderr).toBe('')
      },
      check: (id: string) => {
        const m = once().doc.mutants[id]
        expect(m?.expect).toEqual(MAP.runners['r66-mutation']!.expect![id])
        expect(m?.caught).toBe(true)
      },
    }
  })(),
  'b2-mutation': (() => {
    const once = memo(() => {
      const run = python(['mutation-r64/b2-mutation-controls.py', join(work, KIT)])
      return { run, doc: json(run) }
    })
    return {
      timeoutMs: CHECK_TIMEOUT_MS,
      overall: () => {
        const { run, doc } = once()
        expect(doc.ok).toBe(true)
        expect(run.code).toBe(0)
      },
      check: (id: string) => {
        const [kind, name] = id.split(':') as [string, string]
        const doc = once().doc
        if (kind === 'baseline') expect(doc.baseline[name]).toBe('PASS')
        else if (kind === 'mutant') {
          expect(Object.keys(doc.mutants[name]?.cases ?? {}).sort()).toEqual([...MAP.runners['b2-mutation']!.expect![name]!].sort())
          expect(doc.mutants[name]?.detected).toBe(true)
        } else if (name === 'baseline') expect(doc.static.baseline).toBe('STATIC_CHECK_OK')
        else expect(String(doc.static[name])).toStartWith('REFUSED')
      },
    }
  })(),
  'ts-mutation': {
    timeoutMs: CHECK_TIMEOUT_MS * 2,
    check: id => {
      const dir = `tsmut-${id}`
      const made = python(['mutation-r64/b2-ts-mutant.py', join(work, KIT), join(work, dir), id])
      expect(made.code).toBe(0)
      const run = adapter(dir, dir)
      const doc = json(run)
      const ok = new Map((doc.cases as { id: string; ok: boolean }[]).map(c => [c.id, c.ok === true]))
      expect(run.code).not.toBe(0)
      for (const expected of MAP.runners['ts-mutation']!.expect![id]!) expect(`${expected}:${ok.get(expected)}`).toBe(`${expected}:false`)
    },
  },
  'regeneration': {
    timeoutMs: CHECK_TIMEOUT_MS,
    check: id => {
      if (id === 'gen-prologue-identical') prologueCopy()
      else if (id === 'sealed-ts-identical') {
        regenerate('mutation-r64/b2-gen-sealed-ts.py', () => [join(work, KIT), join(evidence, 'gen-sealed-ts.json')], ['sealed-authority.generated.ts'])
      } else if (id === 'repin-identical') {
        const report = join(evidence, 'repin.json')
        regenerate('mutation-r66/repin.py', () => [report], ['manifest.json', 'SHA256SUMS'])
        expect(JSON.parse(readFileSync(report, 'utf8')).changed).toEqual({})
      } else {
        const run = python(['mutation-r64/b2-verify-prologue.py', prologueCopy(), join(work, KIT)])
        expect(run.code).toBe(0)
      }
    },
  },
  'v2-check-native': cases(CHECK_TIMEOUT_MS, unittest('M-native-a53d8130-v2/check-native.py')),
  'v2-check-capture': cases(CHECK_TIMEOUT_MS, unittest('M-native-a53d8130-v2/check-capture.py')),
  'r59-check-collector': cases(CHECK_TIMEOUT_MS, () => {
    const run = python(['M-qualification-a53d8130-r59/check-collector.py'])
    const doc = lastJsonLine(run)
    const results = new Map<string, boolean>((doc.cases as { name: string; pass_expected: boolean }[]).map(c => [c.name, c.pass_expected === true]))
    // `changed_functions` is the informational list of changed function names, not a verdict; every other AST check is a boolean.
    for (const [k, v] of Object.entries(doc.ast_checks as Record<string, unknown>)) {
      results.set(`ast:${k}`, k === 'changed_functions' ? Bun.deepEquals(v, COLLECTOR_CHANGED_FUNCTIONS) : v === true)
    }
    return {
      results,
      overall: () => {
        expect(run.code).toBe(0)
        expect(doc.kind).toBe('R59_CONNECTED_FAKE_ONLY')
        expect([doc.failures, doc.ast_failures]).toEqual([[], []])
        expect(doc.actual_capture_or_host_calls).toBe(0)
      },
    }
  }),
  'r59-records': cases(CHECK_TIMEOUT_MS, () => {
    const run = python(['M-qualification-a53d8130-r59/qualification-records.py', '--self-check'])
    const doc = lastJsonLine(run)
    return {
      results: new Map((doc.cases as { name: string; ok: boolean }[]).map(c => [c.name, c.ok === true])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(doc.kind).toBe('R59_RECORDS_SELF_CHECK_FAKE_ONLY')
        expect(doc.failures).toEqual([])
      },
    }
  }),
  'r59-collector-static': staticCheck(['M-qualification-a53d8130-r59/collector.py', '--check'], doc => {
    expect(doc.kind).toBe('STATIC_CHECK_ONLY')
    expect([doc.accepted, doc.native_admission]).toEqual([null, null])
  }),
  'r60-check-diagnostic': cases(CHECK_TIMEOUT_MS, () => {
    const run = python(['M-context-diagnostic-a53d8130-r60/check-diagnostic.py'])
    const results = new Map<string, boolean>()
    for (const m of run.stdout.matchAll(/^(PASS|FAIL) (.*)$/gm)) results.set(m[2]!, m[1] === 'PASS')
    return {
      results,
      overall: () => {
        expect(run.code).toBe(0)
        expect(run.stdout).toContain(`SUMMARY total=${results.size} passed=${results.size} failed=0`)
      },
    }
  }),
  'r60-diagnostic-static': staticCheck(['M-context-diagnostic-a53d8130-r60/diagnostic.py', '--check'], doc => {
    expect(doc.status).toBe('STATIC_OK_CLOSED')
    expect(doc.execution).toBe('CLOSED')
  }),
  'v3-check-capture-facts': cases(CHECK_TIMEOUT_MS, () => {
    const run = python(['M-recovery-facts-a53d8130-v3/check-capture-facts.py'])
    const doc = JSON.parse(readFileSync(join(work, 'r56-cw-fix', 'connected-results.json'), 'utf8'))
    return {
      results: new Map((doc.cases as { name: string; pass_expected: boolean }[]).map(c => [c.name, c.pass_expected === true])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(lastJsonLine(run).failures).toEqual([])
        expect(doc.kind).toBe('R56_CONNECTED_FAKE_ONLY')
        expect(doc.actual_capture_or_host_calls).toBe(0)
      },
    }
  }),
  'v3-capture-facts-static': staticCheck(['M-recovery-facts-a53d8130-v3/capture-facts.py', '--check'], doc => {
    expect(doc.kind).toBe('STATIC_CHECK_ONLY')
  }),
  'test2-observer-fakes': cases(CHECK_TIMEOUT_MS, () => {
    const { run, out, receipt } = observerFakes()
    return {
      results: new Map((receipt.controls as string[]).map(c => [c, run.code === 0])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(receipt.packet).toBe(OBSERVER)
        expect(receipt.origin).toBe(MAP.successor.origin)
        // One run covers the legacy controls and the successor's root-bound controls (test2-observer-root-bound).
        expect(out.passed).toBe(receipt.controls.length + receipt.root_bound_controls.length)
        expect(out.actual_host_or_Source_calls).toBe(0)
        // check-fakes.py writes its fake-only receipt effect; DATA_ONLY_NOT_ADMISSION is mi-qualify.py's output effect.
        expect(receipt.effect).toBe('FAKE_ONLY_NOT_ADMISSION')
      },
    }
  }),
  'test2-observer-static': staticCheck([`${OBSERVER}/mi-qualify.py`, 'check'], doc => {
    expect(doc.state).toBe('STATIC_CHECK_OK')
    expect(doc.host_calls).toBe(0)
  }),
  'closure-pins': {
    timeoutMs: CHECK_TIMEOUT_MS,
    check: id => {
      if (id === 'r66-kit-manifest-equals-builder-constant') {
        const builder = readFileSync(join(SOURCE, 'R-bindings-r66', 'rebind_builder.py'), 'utf8')
        const constant = /^EXPECTED_M_MANIFEST = '([0-9a-f]{64})'$/m.exec(builder)?.[1]
        const raw = readFileSync(join(SOURCE, KIT, 'manifest.json'))
        expect(sha256(raw)).toBe(constant!)
        for (const [name, pin] of Object.entries(JSON.parse(raw.toString()).files as Record<string, string>)) {
          expect(`${name}:${sha256(readFileSync(join(SOURCE, KIT, name)))}`).toBe(`${name}:${pin}`)
        }
        return
      }
      const rows: [string, string][] = id === 'M-native-a53d8130-v2'
        ? Object.entries(JSON.parse(readFileSync(join(SOURCE, id, 'packet-sha256.json'), 'utf8')) as Record<string, string>)
        : sumsRows(readFileSync(join(SOURCE, id, 'SHA256SUMS'), 'utf8'))
      expect(rows.length).toBeGreaterThan(0)
      for (const [name, pin] of rows) expect(`${name}:${sha256(readFileSync(join(SOURCE, id, name)))}`).toBe(`${name}:${pin}`)
    },
  },
  // Retained R53 v1 fakes: no per-case R66 successor is established, so each case still runs (fake-only).
  // They run last because they write their receipts beside the copied packets.
  'v1-check-fakes': cases(CHECK_TIMEOUT_MS, () => {
    const run = python([`${V1}/check-fakes.py`])
    const out = lastJsonLine(run)
    const receipt = JSON.parse(readFileSync(join(work, 'r53-f1-cw', 'native', 'results.json'), 'utf8'))
    return {
      results: new Map((receipt.controls as string[]).map(c => [c, run.code === 0])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(out.passed).toBe(receipt.controls.length)
        expect(out.native_launch).toBe('CONNECTED_FAKE_ONLY')
        expect(receipt.kind).toBe('OWN_CONNECTED_FAKES_NOT_ADMISSION')
        expect(receipt.actual_host_Source_network_calls).toBe(0)
      },
    }
  }),
  'v1-check-adapter': cases(CHECK_TIMEOUT_MS, () => {
    const run = bun([join(work, V1, 'check-adapter.ts')])
    const out = lastJsonLine(run)
    const receipt = JSON.parse(readFileSync(join(work, 'r53-cw-receipts', 'native', 'adapter.json'), 'utf8'))
    return {
      results: new Map((receipt.controls as string[]).map(c => [c, run.code === 0])),
      overall: () => {
        expect(run.code).toBe(0)
        expect(out.passed).toBe(receipt.controls.length)
        expect(receipt.kind).toBe('OWN_CONNECTED_FAKES_NOT_ADMISSION')
        expect(receipt.actual_Source_imports_host_calls).toBe(0)
      },
    }
  }),
}

test('every check-map runner has a handler and every handler is mapped', () => {
  expect(Object.keys(HANDLERS).sort()).toEqual(Object.keys(MAP.runners).sort())
})

test('the check map is complete: counts equal ID populations, IDs are unique and the registry totals hold', () => {
  expect(Object.keys(MAP.counts).sort()).toEqual(Object.keys(MAP.runners).sort())
  const names = new Set<string>()
  let legacy = 0
  let retained = 0
  for (const [runnerId, runner] of Object.entries(MAP.runners)) {
    expect(`${runnerId}:${runner.ids.length}`).toBe(`${runnerId}:${MAP.counts[runnerId]}`)
    expect(`${runnerId}:${new Set(runner.ids).size}`).toBe(`${runnerId}:${runner.ids.length}`)
    for (const id of runner.ids) names.add(`${runnerId} ${id}`)
    if (runnerId in RETAINED_V1) retained += runner.ids.length
    else legacy += runner.ids.length
  }
  for (const [runnerId, count] of Object.entries(RETAINED_V1)) expect(MAP.counts[runnerId]).toBe(count)
  expect([legacy, retained, names.size]).toEqual([LEGACY_TOTAL, 60, LEGACY_TOTAL + 60])
  expect(MAP.registry).toMatchObject({ legacy_total: LEGACY_TOTAL, retained_v1_total: 60, total: LEGACY_TOTAL + 60,
    retained_v1_runners: Object.keys(RETAINED_V1).sort() })
})

for (const [runnerId, handler] of Object.entries(HANDLERS)) {
  describe(runnerId, () => {
    if (handler.overall) test(`${runnerId} run`, () => handler.overall!(), handler.timeoutMs + TEST_MARGIN_MS)
    for (const id of MAP.runners[runnerId]?.ids ?? []) {
      test(`${runnerId} ${id}`, () => handler.check(id), handler.timeoutMs + TEST_MARGIN_MS)
    }
  })
}

test('the observer successor is mapped apart from the legacy runners and its pins hold', () => {
  const successor = MAP.successor
  expect(successor.packet).toBe(OBSERVER)
  expect(successor.runner).toBe(OBSERVER_ROOT_BOUND)
  expect(OBSERVER_ROOT_BOUND in MAP.runners).toBe(false)
  expect(successor.templates).toEqual(OBSERVER_TEMPLATES.map(name => `${OBSERVER}/${name}`))
  expect(successor.old_to_new).toEqual(['check-fakes.py', 'mi-qualify.py'].map((name, i) => ({
    runner: ['test2-observer-fakes', 'test2-observer-static'][i], old: `${successor.origin}/${name}`, new: `${OBSERVER}/${name}`,
  })))
  const ids = successor.controls.map(c => c.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(MAP.registry.successor_controls).toBe(ids.length)
  for (const id of ids) expect(MAP.runners['test2-observer-fakes']!.ids).not.toContain(id)
  const rows = sumsRows(readFileSync(join(SOURCE, OBSERVER, 'SHA256SUMS'), 'utf8'))
  const manifest = JSON.parse(readFileSync(join(SOURCE, OBSERVER, 'manifest.json'), 'utf8'))
  expect(manifest).toMatchObject({ version: 3, origin: successor.origin, effect: 'DATA_ONLY_NOT_ADMISSION' })
  expect(rows.map(([name]) => name).sort()).toEqual([...Object.keys(manifest.files), 'manifest.json'].sort())
  for (const [name, pin] of rows) expect(`${name}:${sha256(readFileSync(join(SOURCE, OBSERVER, name)))}`).toBe(`${name}:${pin}`)
  // The pins bind the unrendered templates: each names mi-qualify.py only by the placeholder member.
  for (const name of OBSERVER_TEMPLATES) {
    const argv = JSON.parse(readFileSync(join(SOURCE, OBSERVER, name), 'utf8')) as string[]
    expect(argv.filter(a => a === successor.placeholder_member)).toHaveLength(1)
    expect(argv.filter(a => a !== successor.placeholder_member && /[/{}]/.test(a))).toEqual([])
  }
})

describe(OBSERVER_ROOT_BOUND, () => {
  test(`${OBSERVER_ROOT_BOUND} run`, () => {
    const { run, receipt } = observerFakes()
    expect(run.code).toBe(0)
    expect(receipt.root_bound_controls).toEqual(MAP.successor.controls.map(c => c.id))
    const root = realpathSync(join(work, OBSERVER))
    expect(Object.keys(receipt.rendered_argv).sort()).toEqual(OBSERVER_TEMPLATES)
    for (const name of OBSERVER_TEMPLATES) {
      const rendered = receipt.rendered_argv[name] as { root: string; argv: string[]; argv_sha256: string }
      const template = JSON.parse(readFileSync(join(SOURCE, OBSERVER, name), 'utf8')) as string[]
      expect(rendered.root).toBe(root)
      expect(rendered.argv).toEqual(template.map(a => a === MAP.successor.placeholder_member ? join(root, 'mi-qualify.py') : a))
      expect(rendered.argv_sha256).toBe(sha256(JSON.stringify(rendered.argv)))
    }
  }, CHECK_TIMEOUT_MS + TEST_MARGIN_MS)
  for (const { id } of MAP.successor.controls) {
    test(`${OBSERVER_ROOT_BOUND} ${id}`, () => {
      const { run, receipt } = observerFakes()
      const ok = run.code === 0 && (receipt.root_bound_controls as string[]).includes(id)
      expect(ok ? 'ok' : `${id}: ${run.code === 0 ? 'missing from the run' : 'failed'}`).toBe('ok')
    }, CHECK_TIMEOUT_MS + TEST_MARGIN_MS)
  }
})
