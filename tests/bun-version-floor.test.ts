import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CSCB_BUN_MINIMUM } from '../src/agent-director-startup.ts'
import { TEST_BUN_MINIMUM } from './test-helpers/host-safe-env.ts'
import { requiredSection } from './test-helpers/markdown.ts'

test('CSCB runtime, test preload, manifest and README prerequisite agree on the supported Bun floor', () => {
  const root = join(import.meta.dir, '..')
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  expect(CSCB_BUN_MINIMUM).toBe('1.4.1')
  expect(TEST_BUN_MINIMUM).toBe(CSCB_BUN_MINIMUM)
  expect(manifest.engines.bun).toBe(`>=${CSCB_BUN_MINIMUM}`)
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const prerequisites = requiredSection(readme, '## Prerequisites', 'README.md')
  // Accept prose or a link around Bun and whitespace/code spans around >=.
  const floor = CSCB_BUN_MINIMUM.replaceAll('.', '\\.')
  expect(prerequisites).toMatch(new RegExp(`Bun[^\\n]*?(?:>=|≥)\\s*\x60?${floor}\\b`, 'i'))
})
