/**
 * b.41e (DR3): docs/registry-install-runbook.md said "Published npm `0.8.2`
 * (`latest`)" long after later releases shipped. Operator docs may name the
 * registry's `latest` version only as package.json's version, which is the
 * last release prepare cut, so such a claim can't drift from the package.
 *
 * Reads repo files only: no network, no child processes. CHANGELOG.md is
 * history and is not scanned.
 */
import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const REPO_ROOT = resolve(import.meta.dir, '..')
const PACKAGE_VERSION: string = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version

const VERSION = String.raw`v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)`
/** "`0.8.2` (`latest`)", "0.8.2 (latest)", "npm latest is 0.8.2", "registry's `latest` is `0.8.2`", "latest: 0.8.2". */
const LATEST_CLAIMS: readonly RegExp[] = [
  new RegExp(String.raw`\`?${VERSION}\`?\s*\(\s*\`?latest\`?\s*\)`, 'g'),
  new RegExp(String.raw`\`?latest\`?(?:\s+(?:tag|release|version))?\s*(?:is|=|:|points at|->)\s*\`?${VERSION}`, 'gi'),
]

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : markdownFiles(path)
    return name.endsWith('.md') ? [path] : []
  })
}

const SCANNED = [
  join(REPO_ROOT, 'README.md'),
  join(REPO_ROOT, 'CONTRIBUTING.md'),
  ...markdownFiles(join(REPO_ROOT, 'docs')),
  ...markdownFiles(join(REPO_ROOT, 'skills')),
  ...markdownFiles(join(REPO_ROOT, '.claude', 'skills')),
].filter((path) => existsSync(path))

function latestClaims(text: string): string[] {
  return LATEST_CLAIMS.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]))
}

describe('operator docs name the npm latest release only as package.json version (b.41e DR3)', () => {
  test('the claim matcher catches the stale runbook wording', () => {
    expect(latestClaims('absent from disk. Published npm `0.8.2` (`latest`) has no cron code')).toEqual(['0.8.2'])
    expect(latestClaims('npm latest is 0.8.2')).toEqual(['0.8.2'])
    expect(latestClaims('no version here; `latest` is a dist-tag')).toEqual([])
  })

  test('docs/registry-install-runbook.md names no stale latest version', () => {
    const runbook = readFileSync(join(REPO_ROOT, 'docs/registry-install-runbook.md'), 'utf8')
    expect(runbook).not.toContain('0.8.2')
    expect(latestClaims(runbook)).toEqual([])
  })

  test('every latest-version claim equals package.json version', () => {
    expect(SCANNED.length).toBeGreaterThan(3)
    const wrong = SCANNED.flatMap((path) =>
      latestClaims(readFileSync(path, 'utf8'))
        .filter((version) => version !== PACKAGE_VERSION)
        .map((version) => `${relative(REPO_ROOT, path)}: ${version} (package.json: ${PACKAGE_VERSION})`),
    )
    expect(wrong).toEqual([])
  })
})
