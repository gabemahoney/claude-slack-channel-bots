import { expect } from 'bun:test'
import type { PersonaConfigInput } from '../../src/config.ts'
import { assertNoLeak } from './credentials.ts'
import type { ReloadHarness, ReloadRun } from './reload-harness.ts'

async function detectReload(h: ReloadHarness, run: ReloadRun, config: PersonaConfigInput): Promise<void> {
  h.writeConfig(config)
  const cp = run.checkpoint()
  await run.ticks.tick()
  expect(h.pendingExists()).toBe(true)
  expect(run.since(cp).lifecycle).toEqual([])
}

/** Real detection with the pending bytes leak-checked before confirmation. */
export async function previewReload(h: ReloadHarness, run: ReloadRun, config: PersonaConfigInput): Promise<string[]> {
  await detectReload(h, run, config)
  assertNoLeak(run.captured())
  return h.pendingLines()!
}

/** The operator's confirmation gesture; return its apply so callers may hold a step. */
export async function confirmReload(h: ReloadHarness, run: ReloadRun, config: PersonaConfigInput): Promise<{ applying: Promise<void> }> {
  // The caller owns leak checking: token-shaped persona-name cases mask only
  // that name/key before checking, as in reload-apply.test.ts.
  await detectReload(h, run, config)
  h.confirm()
  return { applying: run.ticks.tick() }
}
