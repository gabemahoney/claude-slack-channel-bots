/**
 * postinstall.test.ts — Tests for runPostinstall and the
 * agent-director probe.
 *
 * Isolation: every runPostinstall call goes through
 * `postinstall()`, which refuses options without `homeDir`, and every sandbox
 * from `makeSandbox()` puts the home (so the skills link target
 * every profile's user skills folder), the state dir and the MCP config path under one
 * `mkdtempSync` root, removed in afterEach. No call falls back to the OS home.
 * Cases that leave `stateDir` unset control SLACK_STATE_DIR in-process and
 * restore it (and the working directory) in afterEach. The default state
 * directory (`<home>/.config/claude-slack-channel-bots`) is chosen from the case's own `env`
 * option, never from the run's environment, so it lies under the case's home.
 *
 * Skill links: the default package root is this checkout, which
 * postinstall's detection never links from, so the link cases force linking
 * with `linkSkills: true` (`makeSandbox().opts`). The detection cases leave
 * `linkSkills` unset and pass `packageDir` (a package copy under the sandbox
 * root) and `env` explicitly; the one that reads process.env sets CI and
 * restores it in afterEach. Exception: the cases about the default package
 * root (the homeDir case and the run-from-this-checkout regression case)
 * pass neither, so the run judges this checkout; the detection rejects a
 * checkout for its .git entry or for lying outside node_modules before it
 * reads CI, so the host's CI does not change their result.
 *
 * The agent-director probe is driven in process with an
 * injected install check (`deps.runInstallCheck`) answering canned results
 * from `tests/test-helpers/install-check-fixtures.ts`, so no case runs the
 * real install check, resolves the host binary, builds a client or opens an
 * agent-director store. Every probe case checks that the probe adds no
 * install, upgrade or `bun add` advice of its own; a failure warning
 * carries the install check's message, which is excluded from that scan.
 *
 * SPDX-License-Identifier: MIT
 */

import { expectResolution } from './test-helpers/promise-assertions.ts'
import { describe, test, expect, afterEach, beforeEach, spyOn } from 'bun:test'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join, relative } from 'path'
import { fileURLToPath } from 'url'
import {
  runAgentDirectorPostinstallProbe,
  runPostinstall,
  type PostinstallInstallCheck,
  type PostinstallOptions,
} from '../src/postinstall.ts'
import { MCP_SERVER_NAME, loadPersonaConfig } from '../src/config.ts'
import { AGENT_PROFILES, CLAUDE_PROFILE, CODEX_PROFILE } from '../src/agent-profiles.ts'
import {
  INSTALL_CHECK_PHASE1_NOTE_PHRASE,
  PHASE1_RUNBOOK_SECTION_TITLE,
  buildInstallCheckPhase1Note,
  buildAgentDeliveryHostNote,
} from '../src/ad-version-gate.ts'
import {
  AD_SYSTEM_INSTALL_NOT_FOUND,
  AD_SYSTEM_INSTALL_TOO_OLD,
  AD_SYSTEM_INSTALL_UNREACHABLE,
  AD_VERSION_FLOOR_UNREADABLE,
} from '../src/install-check-labels.ts'
import type { InstallCheckResult } from '../src/install-check.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import {
  DEV_PLACEHOLDER_VERSION,
  OLD_AD_VERSION,
  CODEX_BOTS_VERSION,
  PRE_AGENT_DELIVERY_AD_VERSION,
} from './test-helpers/agent-director-versions.ts'
import { cannedFailureResult, cannedSuccessResult } from './test-helpers/install-check-fixtures.ts'
import { UPGRADE_FORMS } from './test-helpers/upgrade-forms.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The package's own skills directory, which postinstall links from. */
const PACKAGE_SKILLS = fileURLToPath(new URL('../skills', import.meta.url))
/** This checkout's root: postinstall's default package root. */
const PACKAGE_ROOT = dirname(PACKAGE_SKILLS)
const DEBUG_SKILL = 'debug-slack-channel-bots'
const SETUP_SKILL = 'setup-slack-channel-bots'
const LINKED_SKILLS = [SETUP_SKILL, DEBUG_SKILL]
const USER_SKILLS_SUBDIRS = [...new Set(Object.values(AGENT_PROFILES).map(profile => profile.userSkillsSubdir))]
const SKILL_CASES = USER_SKILLS_SUBDIRS.flatMap(subdir => LINKED_SKILLS.map(skill => [subdir, skill] as const))
const RETIRED_SKILL = 'claude-slack-channels-config'
/** Where postinstall's link for the retired skill pointed (the directory is gone). */
const RETIRED_PACKAGE_PATH = join(PACKAGE_SKILLS, RETIRED_SKILL)

const isRoot = process.getuid?.() === 0

let tempDirs: string[] = []
let savedStateDirEnv: string | undefined
let savedCiEnv: string | undefined
let savedCwd: string

beforeEach(() => {
  savedStateDirEnv = process.env.SLACK_STATE_DIR
  savedCiEnv = process.env.CI
  savedCwd = process.cwd()
})

afterEach(() => {
  process.chdir(savedCwd)
  if (savedStateDirEnv === undefined) delete process.env.SLACK_STATE_DIR
  else process.env.SLACK_STATE_DIR = savedStateDirEnv
  if (savedCiEnv === undefined) delete process.env.CI
  else process.env.CI = savedCiEnv
  for (const d of tempDirs) {
    try { rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  tempDirs = []
})

/** Create a fresh temp dir, removed in afterEach. */
function makeTempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'postinstall-test-'))
  tempDirs.push(d)
  return d
}

/** One temp root holding the home, state dir and MCP config path of a run. */
interface Sandbox {
  root: string
  home: string
  /** The historical cleanup location; ordinary links cover all skillsDirs. */
  skillsDir: string
  skillsDirs: string[]
  stateDir: string
  mcpConfigPath: string
  /** The home, state dir and MCP path only: the skill-link detection decides. */
  paths: PostinstallOptions
  /** `paths` plus `linkSkills: true`, so the skills link from this checkout. */
  opts: PostinstallOptions
}

function makeSandbox(): Sandbox {
  const root = makeTempDir()
  const home = join(root, 'home')
  const stateDir = join(root, 'state')
  const mcpConfigPath = join(root, 'mcp', 'slack-mcp.json')
  const paths: PostinstallOptions = { homeDir: home, stateDir, mcpConfigPath }
  return {
    root,
    home,
    skillsDir: join(home, CLAUDE_PROFILE.userSkillsSubdir),
    skillsDirs: USER_SKILLS_SUBDIRS.map(subdir => join(home, subdir)),
    stateDir,
    mcpConfigPath,
    paths,
    opts: { ...paths, linkSkills: true },
  }
}

/** A path segment list for an installed copy, as `bun add -g` lays one out. */
const INSTALLED_COPY = ['global', 'node_modules', 'claude-slack-channel-bots']

/** A scratch package holding both shipped skills; returns its root. */
function makePackageCopy(s: Sandbox, segments: string[]): string {
  const root = join(s.root, ...segments)
  for (const skill of LINKED_SKILLS) {
    mkdirSync(join(root, 'skills', skill), { recursive: true })
    writeFileSync(join(root, 'skills', skill, 'SKILL.md'), `installed ${skill}\n`)
  }
  return root
}

/** runPostinstall(opts) with its console.log lines captured; refuses options with no temp home. */
function postinstall(opts: PostinstallOptions): string[] {
  if (opts.homeDir === undefined) {
    throw new Error('postinstall test: pass homeDir, or the run would use the real home')
  }
  const lines: string[] = []
  const spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  try {
    runPostinstall(opts)
  } finally {
    spy.mockRestore()
  }
  return lines
}

/** Read and parse a JSON file from disk. */
function readJson(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, 'utf-8'))
}

/** Every path under `dir`, relative to it, sorted; symlinks are listed, not followed. */
function listTree(dir: string): string[] {
  const out: string[] = []
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(dir, rel))) {
      const r = join(rel, name)
      out.push(r)
      const st = lstatSync(join(dir, r))
      if (st.isDirectory() && !st.isSymbolicLink()) walk(r)
    }
  }
  walk('')
  return out.sort()
}

/** True when anything, a dangling symlink included, sits at `path`. */
function entryExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

/** Assert `path` is a symlink whose text is exactly `target`. */
function expectLink(path: string, target: string): void {
  expect(lstatSync(path).isSymbolicLink()).toBe(true)
  expect(readlinkSync(path)).toBe(target)
}

// ---------------------------------------------------------------------------
// Directory creation
// ---------------------------------------------------------------------------

describe('directory creation', () => {
  test('creates STATE_DIR when it does not exist', () => {
    const s = makeSandbox()
    const stateDir = join(s.root, 'nested', 'state')

    postinstall({ ...s.opts, stateDir })

    expect(statSync(stateDir).isDirectory()).toBe(true)
  })

  test('creates MCP config parent directory when it does not exist', () => {
    const s = makeSandbox()
    const mcpConfigPath = join(s.root, 'deep', 'nested', 'slack-mcp.json')

    postinstall({ ...s.opts, mcpConfigPath })

    expect(statSync(join(s.root, 'deep', 'nested')).isDirectory()).toBe(true)
  })

  test('does not throw when STATE_DIR already exists', () => {
    const s = makeSandbox()
    mkdirSync(s.stateDir, { recursive: true })

    expect(() => postinstall(s.opts)).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// config.json
// ---------------------------------------------------------------------------

describe('config.json — creation', () => {
  test('a fresh install writes config.json as {"personas": []}, which loads through the persona loader with zero personas', () => {
    const s = makeSandbox()
    const loaderHome = makeTempDir()

    postinstall(s.opts)

    const configPath = join(s.stateDir, 'config.json')
    expect(readJson(configPath)).toEqual({ personas: [] })
    // Explicit path and injected temp home: nothing resolves under the real home.
    const cfg = loadPersonaConfig(configPath, loaderHome)
    expect(cfg.personas).toEqual([])
    expect(Object.hasOwn(cfg, 'routes')).toBe(false)
  })
})

describe('config.json — skip if exists', () => {
  test('does not overwrite config.json when it already exists', () => {
    const s = makeSandbox()
    const configPath = join(s.stateDir, 'config.json')

    // First run creates it
    postinstall(s.opts)
    const originalContent = readFileSync(configPath, 'utf-8')

    // Manually modify the file
    const edited = {
      personas: [
        {
          name: 'edited',
          credentials_file: join(s.root, 'credentials.json'),
          working_directory: s.root,
          channels: [{ id: 'C0TEST1', delivery: 'all' }],
          permission_prompts: 'C0TEST1',
        },
      ],
    }
    writeFileSync(configPath, JSON.stringify(edited, null, 2) + '\n')
    const modifiedContent = readFileSync(configPath, 'utf-8')

    // Second run — should not overwrite
    postinstall(s.opts)
    const afterSecondRun = readFileSync(configPath, 'utf-8')

    expect(afterSecondRun).toBe(modifiedContent)
    expect(afterSecondRun).not.toBe(originalContent)
  })
})

// ---------------------------------------------------------------------------
// routing.json → config.json migration
// ---------------------------------------------------------------------------

describe('migration: routing.json → config.json', () => {
  test('renames routing.json to config.json when routing.json exists and config.json does not', () => {
    const s = makeSandbox()
    mkdirSync(s.stateDir, { recursive: true })
    const legacyPath = join(s.stateDir, 'routing.json')
    const configPath = join(s.stateDir, 'config.json')

    // Seed a legacy routing.json
    const legacyContent = JSON.stringify({ routes: { C_OLD: { cwd: '/tmp/old' } } }, null, 2) + '\n'
    writeFileSync(legacyPath, legacyContent)

    postinstall(s.opts)

    // routing.json should be gone and config.json should exist with same content
    expect(existsSync(legacyPath)).toBe(false)
    expect(readFileSync(configPath, 'utf-8')).toBe(legacyContent)
  })

  test('does not overwrite config.json when both routing.json and config.json exist', () => {
    const s = makeSandbox()
    mkdirSync(s.stateDir, { recursive: true })
    const legacyPath = join(s.stateDir, 'routing.json')
    const configPath = join(s.stateDir, 'config.json')

    // Seed both files with distinct content
    const legacyContent = JSON.stringify({ routes: { C_OLD: { cwd: '/tmp/old' } } }, null, 2) + '\n'
    const existingContent = JSON.stringify({ routes: { C_NEW: { cwd: '/tmp/new' } } }, null, 2) + '\n'
    writeFileSync(legacyPath, legacyContent)
    writeFileSync(configPath, existingContent)

    postinstall(s.opts)

    // config.json is unchanged and routing.json is left in place
    expect(readFileSync(configPath, 'utf-8')).toBe(existingContent)
    expect(existsSync(legacyPath)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// access.json — retired
// ---------------------------------------------------------------------------

describe('access.json — retired', () => {
  test('a fresh run creates no access.json: config.json is the only file in the state dir', () => {
    const s = makeSandbox()

    postinstall(s.opts)

    expect(existsSync(join(s.stateDir, 'access.json'))).toBe(false)
    expect(readdirSync(s.stateDir)).toEqual(['config.json'])
  })

  test.each([
    ['a pre-persona access object', Buffer.from(JSON.stringify({ dmPolicy: 'allowlist', allowFrom: ['U123'], channels: {}, pending: {} }, null, 2) + '\n')],
    ['bytes that are not JSON', Buffer.from([0x7b, 0xff, 0xfe, 0x00, 0x0a])],
    ['an empty file', Buffer.alloc(0)],
  ])('a pre-existing access.json (%s) is left in place byte-for-byte, mode included', (_label, bytes) => {
    const s = makeSandbox()
    mkdirSync(s.stateDir, { recursive: true })
    const accessPath = join(s.stateDir, 'access.json')
    writeFileSync(accessPath, bytes, { mode: 0o640 })
    const before = statSync(accessPath)

    const lines = postinstall(s.opts)

    expect(readFileSync(accessPath).equals(bytes)).toBe(true)
    const after = statSync(accessPath)
    expect(after.mode).toBe(before.mode)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(lines.some((l) => l.includes('access.json'))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// slack-mcp.json
// ---------------------------------------------------------------------------

describe('slack-mcp.json — creation', () => {
  test('creates slack-mcp.json at the given path with an http router entry for localhost 3100', () => {
    const s = makeSandbox()

    postinstall(s.opts)

    expect(readJson(s.mcpConfigPath)).toEqual({
      mcpServers: {
        [MCP_SERVER_NAME]: { type: 'http', url: 'http://127.0.0.1:3100/mcp' },
      },
    })
  })
})

describe('slack-mcp.json — skip if exists', () => {
  test('does not overwrite slack-mcp.json when it already exists', () => {
    const s = makeSandbox()

    // First run creates it
    postinstall(s.opts)

    // Manually modify the file
    const customContent = JSON.stringify({ mcpServers: { custom: { type: 'stdio', command: 'foo' } } }, null, 2) + '\n'
    writeFileSync(s.mcpConfigPath, customContent)

    // Second run — should not overwrite
    postinstall(s.opts)

    expect(readFileSync(s.mcpConfigPath, 'utf-8')).toBe(customContent)
  })
})

// ---------------------------------------------------------------------------
// homeDir: the base of every default
// ---------------------------------------------------------------------------

describe('homeDir — the base of every default', () => {
  test.each([
    ['unset', undefined],
    ['empty (counts as unset)', ''],
  ])('with only homeDir and SLACK_STATE_DIR %s, a fresh run writes exactly the state and MCP config under that home, and no skills directory: the default package root is this checkout', (_label, envValue) => {
    const s = makeSandbox()

    postinstall({ homeDir: s.home, env: envValue === undefined ? {} : { SLACK_STATE_DIR: envValue } })

    // the default state directory is outside ~/.claude.
    expect(listTree(s.root)).toEqual([
      'home',
      join('home', '.claude'),
      join('home', '.claude', 'slack-mcp.json'),
      join('home', '.config'),
      join('home', '.config', 'claude-slack-channel-bots'),
      join('home', '.config', 'claude-slack-channel-bots', 'config.json'),
    ])
    expect(readJson(join(s.home, '.config', 'claude-slack-channel-bots', 'config.json'))).toEqual({ personas: [] })
    expect(readJson(join(s.home, '.claude', 'slack-mcp.json'))).toHaveProperty(['mcpServers', MCP_SERVER_NAME])
  })
})

// ---------------------------------------------------------------------------
// The default state directory, and the window before the server moves the old one
// ---------------------------------------------------------------------------

describe('default state directory', () => {
  /** A real config.json, so a skeleton overwriting it, or sitting beside the wrong one, shows. */
  const REAL_CONFIG = '{"personas":[{"name":"keep"}]}\n'

  /** A sandbox, plus its old and new state directories and the options of a run with SLACK_STATE_DIR and XDG_CONFIG_HOME unset. */
  function makeDefaultSandbox(): { s: Sandbox; legacyDir: string; newDir: string; run: PostinstallOptions } {
    const s = makeSandbox()
    return { s, legacyDir: join(s.home, '.claude', 'channels', 'slack'), newDir: join(s.home, '.config', 'claude-slack-channel-bots'), run: { homeDir: s.home, env: {} } }
  }

  test('an absolute XDG_CONFIG_HOME moves the default to $XDG_CONFIG_HOME/claude-slack-channel-bots', () => {
    const { s } = makeDefaultSandbox()

    postinstall({ homeDir: s.home, env: { XDG_CONFIG_HOME: join(s.root, 'xdg') } })

    expect(readJson(join(s.root, 'xdg', 'claude-slack-channel-bots', 'config.json'))).toEqual({ personas: [] })
    expect(existsSync(join(s.home, '.config'))).toBe(false)
  })

  test('the old directory holds a config.json and the new one none: the old one is the state directory, no skeleton is written into the new folder', () => {
    const { s, legacyDir, newDir, run } = makeDefaultSandbox()
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'config.json'), REAL_CONFIG)

    const lines = postinstall(run)

    expect(lines).toContain(`skipped: ${join(legacyDir, 'config.json')}`)
    expect(readFileSync(join(legacyDir, 'config.json'), 'utf-8')).toBe(REAL_CONFIG)
    expect(readdirSync(legacyDir)).toEqual(['config.json'])
    expect(existsSync(newDir)).toBe(false)
  })

  test('the old directory holds only a server.pid (a running old server) and the new one no config: the old directory is used, the new folder is not made', () => {
    const { s, legacyDir, newDir, run } = makeDefaultSandbox()
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'server.pid'), '12345\n')

    postinstall(run)

    expect(readJson(join(legacyDir, 'config.json'))).toEqual({ personas: [] })
    expect(existsSync(newDir)).toBe(false)
  })

  test('the new directory holds a config.json: it is used and the old directory is left as it was', () => {
    const { s, legacyDir, newDir, run } = makeDefaultSandbox()
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'config.json'), '{"personas":[]}\n')
    mkdirSync(newDir, { recursive: true })
    writeFileSync(join(newDir, 'config.json'), REAL_CONFIG)

    const lines = postinstall(run)

    expect(lines).toContain(`skipped: ${join(newDir, 'config.json')}`)
    expect(readFileSync(join(newDir, 'config.json'), 'utf-8')).toBe(REAL_CONFIG)
    expect(readFileSync(join(legacyDir, 'config.json'), 'utf-8')).toBe('{"personas":[]}\n')
  })

  test('the old directory is a symbolic link to the new one (already moved): the new directory is used', () => {
    const { s, legacyDir, newDir, run } = makeDefaultSandbox()
    mkdirSync(newDir, { recursive: true })
    writeFileSync(join(newDir, 'config.json'), REAL_CONFIG)
    mkdirSync(dirname(legacyDir), { recursive: true })
    symlinkSync(newDir, legacyDir)

    const lines = postinstall(run)

    expect(lines).toContain(`skipped: ${join(newDir, 'config.json')}`)
    expect(readFileSync(join(newDir, 'config.json'), 'utf-8')).toBe(REAL_CONFIG)
    expect(lstatSync(legacyDir).isSymbolicLink()).toBe(true)
  })

  // the default folder is named after the package; 0.14.0 and 0.15.0 used ~/.config/cscb.
  test('a 0.15.0 host (a real ~/.config/cscb holding the configuration, the old directory a link to it): ~/.config/cscb is the state directory, the new folder is not made', () => {
    const { s, legacyDir, newDir, run } = makeDefaultSandbox()
    const legacyXdgDir = join(s.home, '.config', 'cscb')
    mkdirSync(legacyXdgDir, { recursive: true })
    writeFileSync(join(legacyXdgDir, 'config.json'), REAL_CONFIG)
    writeFileSync(join(legacyXdgDir, 'crontab'), '0 9 * * * prompts/a.md planner\n')
    mkdirSync(dirname(legacyDir), { recursive: true })
    symlinkSync(legacyXdgDir, legacyDir)

    const lines = postinstall(run)

    expect(lines).toContain(`skipped: ${join(legacyXdgDir, 'config.json')}`)
    expect(readFileSync(join(legacyXdgDir, 'config.json'), 'utf-8')).toBe(REAL_CONFIG)
    expect(readdirSync(legacyXdgDir).sort()).toEqual(['config.json', 'crontab'])
    expect(existsSync(newDir)).toBe(false)
    expect(lstatSync(legacyDir).isSymbolicLink()).toBe(true)
  })

  test('a 0.14.0 host (the configuration in the old directory, ~/.config/cscb holding only the crontab and prompts): the old directory is used, neither ~/.config/cscb nor the new folder gets a config.json', () => {
    const { s, legacyDir, newDir, run } = makeDefaultSandbox()
    const legacyXdgDir = join(s.home, '.config', 'cscb')
    mkdirSync(join(legacyXdgDir, 'prompts'), { recursive: true })
    writeFileSync(join(legacyXdgDir, 'crontab'), '0 9 * * * prompts/a.md planner\n')
    writeFileSync(join(legacyXdgDir, 'prompts', 'a.md'), 'do it\n')
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'config.json'), REAL_CONFIG)
    symlinkSync(join(legacyXdgDir, 'crontab'), join(legacyDir, 'crontab'))
    symlinkSync(join(legacyXdgDir, 'prompts'), join(legacyDir, 'prompts'))

    const lines = postinstall(run)

    expect(lines).toContain(`skipped: ${join(legacyDir, 'config.json')}`)
    expect(readFileSync(join(legacyDir, 'config.json'), 'utf-8')).toBe(REAL_CONFIG)
    expect(readdirSync(legacyXdgDir).sort()).toEqual(['crontab', 'prompts'])
    expect(existsSync(newDir)).toBe(false)
  })

  test('an old directory holding no config and no pid file is not used: the skeleton goes to the new directory', () => {
    const { s, legacyDir, newDir, run } = makeDefaultSandbox()
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'server.log'), 'a line\n')

    postinstall(run)

    expect(readJson(join(newDir, 'config.json'))).toEqual({ personas: [] })
    expect(readdirSync(legacyDir)).toEqual(['server.log'])
  })
})

// ---------------------------------------------------------------------------
// SLACK_STATE_DIR override
// ---------------------------------------------------------------------------

describe('SLACK_STATE_DIR env override', () => {
  test('without a stateDir option, the config.json skeleton goes to SLACK_STATE_DIR and nothing to the home state dir', () => {
    const s = makeSandbox()
    const envStateDir = join(s.root, 'env-state')
    process.env.SLACK_STATE_DIR = envStateDir

    postinstall({ homeDir: s.home, mcpConfigPath: s.mcpConfigPath })

    expect(readdirSync(envStateDir)).toEqual(['config.json'])
    expect(readJson(join(envStateDir, 'config.json'))).toEqual({ personas: [] })
    expect(existsSync(join(s.home, '.claude', 'channels'))).toBe(false)
    expect(existsSync(join(s.home, '.config'))).toBe(false)
  })

  test('a relative SLACK_STATE_DIR resolves against the working directory, as the server resolves it', () => {
    const s = makeSandbox()
    const cwd = join(s.root, 'cwd')
    mkdirSync(cwd)
    process.chdir(cwd)
    process.env.SLACK_STATE_DIR = join('rel', 'state')

    postinstall({ homeDir: s.home, mcpConfigPath: s.mcpConfigPath })

    expect(readJson(join(cwd, 'rel', 'state', 'config.json'))).toEqual({ personas: [] })
    expect(existsSync(join(s.home, '.claude', 'channels'))).toBe(false)
  })

  test('stateDir option takes precedence over SLACK_STATE_DIR env var', () => {
    const s = makeSandbox()
    const envStateDir = join(s.root, 'env-state')
    process.env.SLACK_STATE_DIR = envStateDir

    postinstall(s.opts)

    expect(existsSync(join(s.stateDir, 'config.json'))).toBe(true)
    expect(existsSync(envStateDir)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Skill links: both skills across all profile destinations
// ---------------------------------------------------------------------------

describe('skill links — setup and debugging in every profile destination', () => {
  test('a fresh installed copy links both skills in registry order and creates no retired entry', () => {
    const s = makeSandbox()
    const installed = makePackageCopy(s, INSTALLED_COPY)
    const env = Object.fromEntries(Object.values(AGENT_PROFILES).map(profile =>
      [profile.agentFolder.environmentKey, join(s.root, 'bot-folders', profile.agent)]))

    const lines = postinstall({ ...s.paths, packageDir: installed, env })

    for (const skillsDir of s.skillsDirs) {
      expect(readdirSync(skillsDir).sort()).toEqual([...LINKED_SKILLS].sort())
      for (const skill of LINKED_SKILLS) {
        const dest = join(skillsDir, skill)
        expectLink(dest, join(installed, 'skills', skill))
        expect(readFileSync(join(dest, 'SKILL.md'), 'utf-8')).toBe(`installed ${skill}\n`)
      }
    }
    expect(lines.filter(line => line.startsWith('linked:'))).toEqual(SKILL_CASES.map(([subdir, skill]) =>
      `linked: ${join(s.home, subdir, skill)} -> ${join(installed, 'skills', skill)}`))
    for (const botFolder of Object.values(env)) expect(entryExists(botFolder)).toBe(false)
  })

  test('a second run keeps the link as it is, logs it as already linked and fails nothing', () => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, INSTALLED_COPY)
    const opts = { ...s.paths, packageDir, env: {} }
    postinstall(opts)
    const before = SKILL_CASES.map(([subdir, skill]) => lstatSync(join(s.home, subdir, skill)))

    let lines: string[] = []
    expect(() => { lines = postinstall(opts) }).not.toThrow()

    SKILL_CASES.forEach(([subdir, skill], index) => {
      const dest = join(s.home, subdir, skill)
      expectLink(dest, join(packageDir, 'skills', skill))
      expect(lstatSync(dest).ino).toBe(before[index]!.ino)
      expect(lstatSync(dest).mtimeMs).toBe(before[index]!.mtimeMs)
      expect(lines).toContain(`skipped: ${dest} (already linked)`)
    })
    for (const skillsDir of s.skillsDirs) expect(readdirSync(skillsDir).sort()).toEqual([...LINKED_SKILLS].sort())
    expect(lines.filter((l) => l.startsWith('linked:') || l.startsWith('warning:'))).toEqual([])
  })

  test.each(SKILL_CASES)('%s/%s: matching absolute and relative links keep their identity', (subdir, skill) => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, INSTALLED_COPY)
    // Separate homes keep each matching-link form independent, including its first run.
    for (const relativeLink of [false, true]) {
      const home = join(s.root, relativeLink ? 'relative-home' : 'absolute-home')
      const targetDir = join(home, subdir)
      const target = join(targetDir, skill)
      mkdirSync(targetDir, { recursive: true })
      const source = join(packageDir, 'skills', skill)
      const linkText = relativeLink ? relative(targetDir, source) : source
      symlinkSync(linkText, target)
      const before = lstatSync(target)

      const lines = postinstall({ ...s.paths, homeDir: home, packageDir, env: {} })

      expectLink(target, linkText)
      expect(lstatSync(target).ino).toBe(before.ino)
      expect(lstatSync(target).mtimeMs).toBe(before.mtimeMs)
      expect(lines).toContain(`skipped: ${target} (already linked)`)
    }
  })

  test.each(SKILL_CASES)('%s/%s: dangling and unrelated links are replaced with this installed copy', (subdir, skill) => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, INSTALLED_COPY)
    const foreign = join(s.root, 'elsewhere')
    mkdirSync(foreign)
    writeFileSync(join(foreign, 'notes'), 'foreign contents\n')
    for (const target of [join(s.root, 'removed-worktree', 'skills', skill), foreign]) {
      const home = join(s.root, target === foreign ? 'foreign-home' : 'dangling-home')
      const skillsDir = join(home, subdir)
      const dest = join(skillsDir, skill)
      mkdirSync(skillsDir, { recursive: true })
      symlinkSync(target, dest)

      const lines = postinstall({ ...s.paths, homeDir: home, packageDir, env: {} })

      expectLink(dest, join(packageDir, 'skills', skill))
      expect(lines).toContain(`linked: ${dest} -> ${join(packageDir, 'skills', skill)}`)
    }
    expect(readdirSync(foreign)).toEqual(['notes'])
    expect(readFileSync(join(foreign, 'notes'), 'utf-8')).toBe('foreign contents\n')
  })

  const REAL_ENTRIES = [
    ['a real directory', {
      make: (dest: string) => {
        mkdirSync(dest, { recursive: true })
        writeFileSync(join(dest, 'SKILL.md'), 'operator notes\n')
      },
      check: (dest: string) => {
        expect(lstatSync(dest).isDirectory()).toBe(true)
        expect(readdirSync(dest)).toEqual(['SKILL.md'])
        expect(readFileSync(join(dest, 'SKILL.md'), 'utf-8')).toBe('operator notes\n')
      },
    }],
    ['a regular file', {
      make: (dest: string) => {
        mkdirSync(join(dest, '..'), { recursive: true })
        writeFileSync(dest, 'operator file\n')
      },
      check: (dest: string) => {
        expect(lstatSync(dest).isFile()).toBe(true)
        expect(readFileSync(dest, 'utf-8')).toBe('operator file\n')
      },
    }],
  ] as const
  test.each(SKILL_CASES)('%s/%s: real files and directories are retained while every other pair links', (subdir, skill) => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, INSTALLED_COPY)
    for (const [label, entry] of REAL_ENTRIES) {
      const home = join(s.root, label)
      const dest = join(home, subdir, skill)
      entry.make(dest)
      const before = lstatSync(dest)

      const lines = postinstall({ ...s.paths, homeDir: home, packageDir, env: {} })

      entry.check(dest)
      expect(lstatSync(dest).ino).toBe(before.ino)
      expect(lstatSync(dest).mtimeMs).toBe(before.mtimeMs)
      expect(lines.filter(l => l.includes('not a link;'))).toEqual([
        `skipped: ${dest} (not a link; left in place — remove it to let postinstall link the skill)`,
      ])
      const otherPairs = SKILL_CASES.filter(([otherSubdir, otherSkill]) => otherSubdir !== subdir || otherSkill !== skill)
      for (const [otherSubdir, otherSkill] of otherPairs) {
        expectLink(join(home, otherSubdir, otherSkill), join(packageDir, 'skills', otherSkill))
      }
      expect(lines.filter(l => l.startsWith('linked:'))).toEqual(otherPairs.map(([otherSubdir, otherSkill]) =>
        `linked: ${join(home, otherSubdir, otherSkill)} -> ${join(packageDir, 'skills', otherSkill)}`))
      expect(lines.filter(l => l.startsWith('warning:'))).toEqual([])
      expect(existsSync(s.mcpConfigPath)).toBe(true)
    }
  })

  test('profiles sharing a user skills folder manage it once, including reason-bearing skips', () => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, INSTALLED_COPY)
    const original = Object.getOwnPropertyDescriptor(CODEX_PROFILE, 'userSkillsSubdir')!
    try {
      Object.defineProperty(CODEX_PROFILE, 'userSkillsSubdir', { ...original, value: CLAUDE_PROFILE.userSkillsSubdir })
      const targets = [...new Set(Object.values(AGENT_PROFILES).map(profile => join(s.home, profile.userSkillsSubdir)))]
      const first = postinstall({ ...s.paths, packageDir, env: {} })
      expect(first.filter(line => line.startsWith('linked:'))).toEqual(targets.flatMap(target => LINKED_SKILLS.map(skill =>
        `linked: ${join(target, skill)} -> ${join(packageDir, 'skills', skill)}`)))
      expect(first.filter(line => line.startsWith(`linked: ${s.skillsDir}/`))).toHaveLength(LINKED_SKILLS.length)
      expect(first.filter(line => line.includes('already linked'))).toEqual([])
      const second = postinstall({ ...s.paths, packageDir, env: {} })
      expect(second.filter(line => line.includes('already linked'))).toEqual(targets.flatMap(target => LINKED_SKILLS.map(skill =>
        `skipped: ${join(target, skill)} (already linked)`)))
      const ci = postinstall({ ...s.paths, packageDir, env: { CI: 'true' } })
      expect(ci.filter(line => line.includes('skill links left alone:'))).toEqual(targets.map(target =>
        `skipped: ${target} (skill links left alone: CI is set)`))
      for (const target of targets) {
        for (const skill of LINKED_SKILLS) expectLink(join(target, skill), join(packageDir, 'skills', skill))
      }
      expect(entryExists(join(s.home, original.value))).toBe(false)
    } finally {
      Object.defineProperty(CODEX_PROFILE, 'userSkillsSubdir', original)
    }
  })
})

describe('skill links — the retired claude-slack-channels-config link', () => {
  test.each([false, true])('cleanup stays historical for absolute/relative links (relative=%j), existing and dangling', (relativeLink) => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, INSTALLED_COPY)
    const retiredSource = join(packageDir, 'skills', RETIRED_SKILL)
    for (const existing of [false, true]) {
      if (existing) mkdirSync(retiredSource)
      const home = join(s.root, existing ? 'existing-home' : 'dangling-home')
      const entries = USER_SKILLS_SUBDIRS.map(subdir => {
        const skillsDir = join(home, subdir)
        mkdirSync(skillsDir, { recursive: true })
        const dest = join(skillsDir, RETIRED_SKILL)
        const text = relativeLink ? relative(skillsDir, retiredSource) : retiredSource
        symlinkSync(text, dest)
        return { subdir, dest, text, before: lstatSync(dest) }
      })

      const lines = postinstall({ ...s.paths, homeDir: home, packageDir, env: {} })

      for (const { subdir, dest, text, before } of entries) {
        if (subdir === CLAUDE_PROFILE.userSkillsSubdir) expect(entryExists(dest)).toBe(false)
        else {
          expectLink(dest, text)
          expect(lstatSync(dest).ino).toBe(before.ino)
          expect(lstatSync(dest).mtimeMs).toBe(before.mtimeMs)
        }
      }
      expect(lines.filter(line => line.startsWith('removed:'))).toEqual([
        `removed: ${join(home, CLAUDE_PROFILE.userSkillsSubdir, RETIRED_SKILL)} (retired skill link)`,
      ])
      for (const [subdir, skill] of SKILL_CASES) expectLink(join(home, subdir, skill), join(packageDir, 'skills', skill))
    }
  })

  test.each([
    ['an absolute link to the package\'s retired skill path (dangling)', (_s: Sandbox) => RETIRED_PACKAGE_PATH],
    ['a relative link that resolves, from the link\'s own directory, to the package\'s retired skill path', (s: Sandbox) => relative(s.skillsDir, RETIRED_PACKAGE_PATH)],
  ])('%s, which postinstall created, is removed and both skills linked everywhere', (_label, makeTarget) => {
    const s = makeSandbox()
    mkdirSync(s.skillsDir, { recursive: true })
    const retired = join(s.skillsDir, RETIRED_SKILL)
    symlinkSync(makeTarget(s), retired)

    const lines = postinstall(s.opts)

    expect(entryExists(retired)).toBe(false)
    for (const skillsDir of s.skillsDirs) {
      expect(readdirSync(skillsDir).sort()).toEqual([...LINKED_SKILLS].sort())
      for (const skill of LINKED_SKILLS) expectLink(join(skillsDir, skill), join(PACKAGE_SKILLS, skill))
    }
    expect(lines).toContain(`removed: ${retired} (retired skill link)`)
  })

  /** An entry at the retired name that postinstall did not create, and how to check it is untouched. */
  interface OperatorEntry {
    make: (s: Sandbox, retired: string) => void
    check: (s: Sandbox, retired: string) => void
  }

  const OPERATOR_ENTRIES: Array<[string, OperatorEntry]> = [
    ['an operator-owned real directory', {
      make: (_s, retired) => {
        mkdirSync(retired)
        writeFileSync(join(retired, 'SKILL.md'), 'operator skill\n')
      },
      check: (_s, retired) => {
        expect(lstatSync(retired).isDirectory()).toBe(true)
        expect(readdirSync(retired)).toEqual(['SKILL.md'])
        expect(readFileSync(join(retired, 'SKILL.md'), 'utf-8')).toBe('operator skill\n')
      },
    }],
    ['a regular file', {
      make: (_s, retired) => writeFileSync(retired, 'operator file\n'),
      check: (_s, retired) => {
        expect(lstatSync(retired).isFile()).toBe(true)
        expect(readFileSync(retired, 'utf-8')).toBe('operator file\n')
      },
    }],
    ['a link to an unrelated temp directory outside the package', {
      make: (s, retired) => {
        mkdirSync(join(s.root, 'operator-skill'))
        symlinkSync(join(s.root, 'operator-skill'), retired)
      },
      check: (s, retired) => expectLink(retired, join(s.root, 'operator-skill')),
    }],
    ['a relative link that names the package path only when resolved against the working directory', {
      make: (s, retired) => {
        // Keep cwd under this sandbox: a long ../ prefix from an unrelated
        // checkout can otherwise reach / from both bases and name the same path.
        const cwd = join(s.root, 'cwd')
        mkdirSync(cwd)
        process.chdir(cwd)
        symlinkSync(relative(cwd, RETIRED_PACKAGE_PATH), retired)
      },
      check: (_s, retired) => expectLink(retired, relative(process.cwd(), RETIRED_PACKAGE_PATH)),
    }],
    ['a link to another skill of this package', {
      make: (_s, retired) => symlinkSync(join(PACKAGE_SKILLS, DEBUG_SKILL), retired),
      check: (_s, retired) => expectLink(retired, join(PACKAGE_SKILLS, DEBUG_SKILL)),
    }],
  ]

  test.each(OPERATOR_ENTRIES)('%s at that name is left untouched and logged as skipped; the debug skill is still linked', (_label, entry) => {
    const s = makeSandbox()
    mkdirSync(s.skillsDir, { recursive: true })
    const retired = join(s.skillsDir, RETIRED_SKILL)
    entry.make(s, retired)

    const lines = postinstall(s.opts)

    entry.check(s, retired)
    expectLink(join(s.skillsDir, DEBUG_SKILL), join(PACKAGE_SKILLS, DEBUG_SKILL))
    expect(lines).toContain(`skipped: ${retired} (not created by postinstall; left in place)`)
    expect(lines.some((l) => l.startsWith('removed:'))).toBe(false)
  })

  test.skipIf(isRoot)('a retired link in a read-only skills dir is kept with warnings naming each error\'s code and message, and no throw (skipped as root: permission bits do not bind root)', () => {
    const s = makeSandbox()
    mkdirSync(s.skillsDir, { recursive: true })
    const retired = join(s.skillsDir, RETIRED_SKILL)
    symlinkSync(RETIRED_PACKAGE_PATH, retired)
    chmodSync(s.skillsDir, 0o555)

    let lines: string[] = []
    try {
      expect(() => { lines = postinstall(s.opts) }).not.toThrow()
    } finally {
      chmodSync(s.skillsDir, 0o755)
    }

    expectLink(retired, RETIRED_PACKAGE_PATH)
    const warnings = lines.filter((l) => l.startsWith('warning:'))
    expect(warnings).toHaveLength(LINKED_SKILLS.length + 1)
    LINKED_SKILLS.forEach((skill, index) => expect(warnings[index]).toStartWith(`warning: could not symlink ${skill}: `))
    expect(warnings[LINKED_SKILLS.length]).toStartWith(`warning: could not remove ${RETIRED_SKILL} link: `)
    for (const skillsDir of s.skillsDirs.filter(dir => dir !== s.skillsDir)) {
      for (const skill of LINKED_SKILLS) expectLink(join(skillsDir, skill), join(PACKAGE_SKILLS, skill))
    }
    // Each names the error by its described form: type, code and its message
    // (through `redactSlackLogText`), then frames.
    for (const w of warnings) expect(w).toMatch(/: \w*Error code=(E[A-Z]+) message="\1: [^"]*"/)
    expect(existsSync(s.mcpConfigPath)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Skill links: managed only for an installed copy of the package
// ---------------------------------------------------------------------------

describe('skill links — managed only for an installed copy', () => {
  /** One reason-bearing line per distinct profile target, in registry order. */
  const skipLines = (s: Sandbox, reason: string): string[] =>
    s.skillsDirs.map(dir => `skipped: ${dir} (skill links left alone: ${reason})`)

  /** Lines that report a link made or removed, or a failure to. */
  const linkActivity = (lines: string[]): string[] =>
    lines.filter((l) => l.startsWith('linked:') || l.startsWith('removed:') || l.startsWith('warning:'))

  test('a run from this checkout keeps existing skill and retired links, with a reason per target', () => {
    const s = makeSandbox()
    const installed = makePackageCopy(s, INSTALLED_COPY)
    const entries = s.skillsDirs.flatMap(skillsDir => {
      mkdirSync(skillsDir, { recursive: true })
      return [...LINKED_SKILLS, RETIRED_SKILL].map(skill => {
        const dest = join(skillsDir, skill)
        // The retired path would be removable if this checkout managed links.
        const target = skill === RETIRED_SKILL ? RETIRED_PACKAGE_PATH : join(installed, 'skills', skill)
        symlinkSync(target, dest)
        return { dest, target, before: lstatSync(dest) }
      })
    })
    const treeBefore = listTree(s.root)

    const lines = postinstall(s.paths)

    for (const { dest, target, before } of entries) {
      expectLink(dest, target)
      expect(lstatSync(dest).ino).toBe(before.ino)
      expect(lstatSync(dest).mtimeMs).toBe(before.mtimeMs)
    }
    for (const skillsDir of s.skillsDirs) {
      expect(readdirSync(skillsDir).sort()).toEqual([...LINKED_SKILLS, RETIRED_SKILL].sort())
    }
    // Skeletons are new; skill entries and package contents retain their tree.
    expect(listTree(s.root).filter(path => treeBefore.includes(path))).toEqual(treeBefore)
    const skipped = lines.filter((l) => l.startsWith('skipped:'))
    expect(skipped).toHaveLength(s.skillsDirs.length)
    // A clone or worktree has a .git entry; a tree without one still lies outside node_modules.
    expect([
      skipLines(s, `${PACKAGE_ROOT} is a git checkout, not an installed package`),
      skipLines(s, `${PACKAGE_ROOT} is not inside a node_modules directory`),
    ]).toContainEqual(skipped)
    expect(linkActivity(lines)).toEqual([])
    expect(readJson(join(s.stateDir, 'config.json'))).toEqual({ personas: [] })
    expect(existsSync(s.mcpConfigPath)).toBe(true)
  })

  test('an installed copy (inside node_modules, no .git, CI unset) links its own skill, replacing a dangling link into a removed worktree', () => {
    const s = makeSandbox()
    const installed = makePackageCopy(s, INSTALLED_COPY)
    mkdirSync(s.skillsDir, { recursive: true })
    const dest = join(s.skillsDir, DEBUG_SKILL)
    symlinkSync(join(s.root, 'b_xyz', 'skills', DEBUG_SKILL), dest)

    const lines = postinstall({ ...s.paths, packageDir: installed, env: {} })

    const src = join(installed, 'skills', DEBUG_SKILL)
    expectLink(dest, src)
    expect(statSync(join(dest, 'SKILL.md')).isFile()).toBe(true)
    expect(lines).toContain(`linked: ${dest} -> ${src}`)
    expect(lines.filter((l) => l.startsWith('skipped:'))).toEqual([])
  })

  test.each(['', '0', 'false', ' False '])('an installed copy with CI=%j (not a CI run) links its skill', (ci) => {
    const s = makeSandbox()
    const installed = makePackageCopy(s, INSTALLED_COPY)

    postinstall({ ...s.paths, packageDir: installed, env: { CI: ci } })

    for (const [subdir, skill] of SKILL_CASES) {
      expectLink(join(s.home, subdir, skill), join(installed, 'skills', skill))
    }
  })

  test('linkSkills true explicitly overrides checkout, path and CI gates', () => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, ['checkout'])
    writeFileSync(join(packageDir, '.git'), 'gitdir: scratch-worktree\n')

    const lines = postinstall({ ...s.opts, packageDir, env: { CI: 'true' } })

    for (const [subdir, skill] of SKILL_CASES) expectLink(join(s.home, subdir, skill), join(packageDir, 'skills', skill))
    expect(lines.filter(line => line.startsWith('skipped:'))).toEqual([])
    expect(lines.filter(line => line.startsWith('linked:'))).toHaveLength(SKILL_CASES.length)
  })

  test.each<[string, (s: Sandbox) => PostinstallOptions & { reason: string }]>([
    ['a .git directory at the root, even inside node_modules (a clone)', (s) => {
      const packageDir = makePackageCopy(s, INSTALLED_COPY)
      mkdirSync(join(packageDir, '.git'))
      return { packageDir, reason: `${packageDir} is a git checkout, not an installed package` }
    }],
    ['a .git file at the root, even inside node_modules (a git worktree)', (s) => {
      const packageDir = makePackageCopy(s, INSTALLED_COPY)
      writeFileSync(join(packageDir, '.git'), `gitdir: ${join(s.root, 'repo', '.git', 'worktrees', 'b_xyz')}\n`)
      return { packageDir, reason: `${packageDir} is a git checkout, not an installed package` }
    }],
    ['a root outside any node_modules directory', (s) => {
      const packageDir = makePackageCopy(s, ['checkout'])
      return { packageDir, reason: `${packageDir} is not inside a node_modules directory` }
    }],
    ['a root under a directory whose name only contains node_modules', (s) => {
      const packageDir = makePackageCopy(s, ['not_node_modules', 'claude-slack-channel-bots'])
      return { packageDir, reason: `${packageDir} is not inside a node_modules directory` }
    }],
    ['an installed copy with CI=true', (s) => ({ packageDir: makePackageCopy(s, INSTALLED_COPY), env: { CI: 'true' }, reason: 'CI is set' })],
    ['an installed copy with CI=1', (s) => ({ packageDir: makePackageCopy(s, INSTALLED_COPY), env: { CI: '1' }, reason: 'CI is set' })],
    ['an installed copy with the linkSkills option false', (s) => ({ packageDir: makePackageCopy(s, INSTALLED_COPY), linkSkills: false, reason: 'the linkSkills option is false' })],
  ])('%s: no skills directory is created, each target logs the reason, and skeletons are still written', (_label, make) => {
    const s = makeSandbox()
    const { reason, ...opts } = make(s)

    const lines = postinstall({ ...s.paths, env: {}, ...opts })

    for (const skillsDir of s.skillsDirs) expect(entryExists(skillsDir)).toBe(false)
    expect(lines.filter((l) => l.startsWith('skipped:'))).toEqual(skipLines(s, reason))
    expect(linkActivity(lines)).toEqual([])
    expect(readJson(join(s.stateDir, 'config.json'))).toEqual({ personas: [] })
    expect(existsSync(s.mcpConfigPath)).toBe(true)

    // Every gate must also leave pre-existing links (dangling included), real
    // entries and removable retired links alone in all destinations.
    const entries: Array<[string, string | undefined, number, number]> = []
    for (const [index, skillsDir] of s.skillsDirs.entries()) {
      mkdirSync(skillsDir, { recursive: true })
      for (const [skillIndex, skill] of LINKED_SKILLS.entries()) {
        const dest = join(skillsDir, skill)
        const target = join(s.root, 'removed-worktree', skill)
        if (index % 2 === skillIndex) symlinkSync(target, dest)
        else writeFileSync(dest, 'operator entry\n')
        const st = lstatSync(dest)
        entries.push([dest, st.isSymbolicLink() ? target : undefined, st.ino, st.mtimeMs])
      }
      const retired = join(skillsDir, RETIRED_SKILL)
      const target = join(opts.packageDir!, 'skills', RETIRED_SKILL)
      symlinkSync(target, retired)
      const st = lstatSync(retired)
      entries.push([retired, target, st.ino, st.mtimeMs])
    }
    const treeBefore = listTree(s.root)
    const rerun = postinstall({ ...s.paths, env: {}, ...opts })
    expect(listTree(s.root)).toEqual(treeBefore)
    for (const [dest, target, ino, mtimeMs] of entries) {
      if (target === undefined) expect(readFileSync(dest, 'utf-8')).toBe('operator entry\n')
      else expectLink(dest, target)
      expect(lstatSync(dest).ino).toBe(ino)
      expect(lstatSync(dest).mtimeMs).toBe(mtimeMs)
    }
    expect(rerun.filter(line => line.includes('skill links left alone:'))).toEqual(skipLines(s, reason))
    expect(linkActivity(rerun)).toEqual([])
  })

  test('without an env option, the CI check reads process.env', () => {
    const s = makeSandbox()
    const packageDir = makePackageCopy(s, INSTALLED_COPY)
    process.env.CI = 'true'

    const lines = postinstall({ ...s.paths, packageDir })

    for (const skillsDir of s.skillsDirs) expect(entryExists(skillsDir)).toBe(false)
    expect(lines.filter((l) => l.startsWith('skipped:'))).toEqual(skipLines(s, 'CI is set'))
  })
})

// ---------------------------------------------------------------------------
// Running twice
// ---------------------------------------------------------------------------

describe('running twice', () => {
  test('a second run changes nothing: same config.json, slack-mcp.json and skill links, and no access.json', () => {
    const s = makeSandbox()
    postinstall(s.opts)
    const configBefore = readFileSync(join(s.stateDir, 'config.json'), 'utf-8')
    const mcpBefore = readFileSync(s.mcpConfigPath, 'utf-8')
    const treeBefore = listTree(s.root)

    postinstall(s.opts)

    expect(listTree(s.root)).toEqual(treeBefore)
    expect(readFileSync(join(s.stateDir, 'config.json'), 'utf-8')).toBe(configBefore)
    expect(readFileSync(s.mcpConfigPath, 'utf-8')).toBe(mcpBefore)
    expect(readdirSync(s.stateDir)).toEqual(['config.json'])
    for (const [subdir, skill] of SKILL_CASES) expectLink(join(s.home, subdir, skill), join(PACKAGE_SKILLS, skill))
  })
})

// ---------------------------------------------------------------------------
// the agent-director probe over an injected install check
// ---------------------------------------------------------------------------

describe('runAgentDirectorPostinstallProbe', () => {
  let warnLines: string[]
  let logLines: string[]
  let warnSpy: ReturnType<typeof spyOn>
  let logSpy: ReturnType<typeof spyOn>
  /** How many times the injected install check ran in the current test. */
  let checkCalls: number

  beforeEach(() => {
    warnLines = []
    logLines = []
    checkCalls = 0
    warnSpy = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnLines.push(args.map(String).join(' '))
    })
    logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logLines.push(args.map(String).join(' '))
    })
  })

  afterEach(() => {
    warnSpy.mockRestore()
    logSpy.mockRestore()
  })

  /** An injected install check that counts its calls and answers `result`. */
  function checkReturning(result: InstallCheckResult): PostinstallInstallCheck {
    return async () => {
      checkCalls++
      return result
    }
  }

  /**
   * The probe's own text in every captured line carries no install, upgrade
   * or `bun add` advice. `checkMessage`, when given, is the install
   * check's message a failure warning carries; it must appear in a captured
   * line and is removed before the scan, so only the probe's own text is
   * checked.
   */
  function expectNoUpgradeAdvice(checkMessage?: string): void {
    const lines = [...logLines, ...warnLines]
    expect(lines.length).toBeGreaterThan(0)
    if (checkMessage !== undefined) {
      expect(lines.some((line) => line.includes(checkMessage))).toBe(true)
    }
    for (const line of lines) {
      const own = checkMessage === undefined ? line : line.split(checkMessage).join(' ')
      const flat = own.replace(/\s+/g, ' ')
      for (const [label, pattern] of UPGRADE_FORMS) {
        expect({ line, form: label, matched: pattern.test(flat) }).toEqual({ line, form: label, matched: false })
      }
    }
  }

  test('a success at or above both floors: resolves to undefined, runs the check once and logs the OK line only', async () => {
    const result = cannedSuccessResult()
    expect(result.note).toBeUndefined()

    expect(await expectResolution(runAgentDirectorPostinstallProbe({ runInstallCheck: checkReturning(result) }))).toBeUndefined()

    expect(checkCalls).toBe(1)
    expect(logLines).toEqual([`postinstall: agent-director ${CODEX_BOTS_VERSION} OK`])
    expect(warnLines).toEqual([])
    expectNoUpgradeAdvice()
  })

  test('ordinary pre-Agent-Delivery success forwards the exact joint-install note once and remains nonfatal', async () => {
    const result = cannedSuccessResult({ binaryVersion: PRE_AGENT_DELIVERY_AD_VERSION })
    const note = buildAgentDeliveryHostNote({ foundVersion: PRE_AGENT_DELIVERY_AD_VERSION, binaryPath: result.binaryPath })
    expect(result.note).toBe(note)
    expect(await expectResolution(runAgentDirectorPostinstallProbe({ runInstallCheck: checkReturning(result) }))).toBeUndefined()
    expect(checkCalls).toBe(1)
    expect(logLines).toEqual([`postinstall: agent-director ${PRE_AGENT_DELIVERY_AD_VERSION} OK`, `postinstall: note: ${note}`])
    expect(warnLines).toEqual([])
    expectNoUpgradeAdvice(note)
  })

  test.each([
    ['the last pre-Phase-1 release', OLD_AD_VERSION],
    ['the dev placeholder', DEV_PLACEHOLDER_VERSION],
  ] as const)('a success below the Phase 1 floor (%s): logs the OK line, then the note naming the runbook section', async (_label, version) => {
    const result = cannedSuccessResult({ binaryVersion: version })
    expect(result.note).toBe(buildInstallCheckPhase1Note(version))

    expect(await expectResolution(runAgentDirectorPostinstallProbe({ runInstallCheck: checkReturning(result) }))).toBeUndefined()

    expect(checkCalls).toBe(1)
    expect(logLines).toEqual([
      `postinstall: agent-director ${version} OK`,
      `postinstall: note: ${buildInstallCheckPhase1Note(version)}`,
    ])
    expect(logLines[1]).toContain(INSTALL_CHECK_PHASE1_NOTE_PHRASE)
    expect(logLines[1]).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
    expect(warnLines).toEqual([])
    expectNoUpgradeAdvice()
  })

  test.each([
    AD_SYSTEM_INSTALL_NOT_FOUND,
    AD_SYSTEM_INSTALL_TOO_OLD,
    AD_SYSTEM_INSTALL_UNREACHABLE,
    AD_VERSION_FLOOR_UNREADABLE,
  ] as const)('a failure (%s): resolves to undefined with exactly one warning naming the class label and carrying the check message', async (label) => {
    const result = cannedFailureResult(label)

    expect(await expectResolution(runAgentDirectorPostinstallProbe({ runInstallCheck: checkReturning(result) }))).toBeUndefined()

    expect(checkCalls).toBe(1)
    expect(logLines).toEqual([])
    expect(warnLines).toHaveLength(1)
    expect(warnLines[0]).toStartWith(`postinstall warning: agent-director install check failed (${label}): `)
    expect(warnLines[0]).toContain(result.message)
    expect(warnLines[0]).toContain('`bun run install-check`')
    expectNoUpgradeAdvice(result.message)
  })

  test('the too-old failure warning names the switch-over runbook section', async () => {
    const result = cannedFailureResult(AD_SYSTEM_INSTALL_TOO_OLD)

    await runAgentDirectorPostinstallProbe({ runInstallCheck: checkReturning(result) })

    expect(warnLines).toHaveLength(1)
    expect(warnLines[0]).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
    expectNoUpgradeAdvice(result.message)
  })

  /** Injected checks that fail to produce a result, each throwing the value it is given. */
  const THROWING_CHECKS: readonly [label: string, make: (thrown: unknown) => PostinstallInstallCheck, thrown: unknown][] = [
    ['rejects with an Error', (thrown) => async () => { checkCalls++; throw thrown }, new Error('probe stub: check failed')],
    ['throws synchronously', (thrown) => () => { checkCalls++; throw thrown }, new Error('probe stub: sync throw')],
    ['rejects with a non-Error value', (thrown) => async () => { checkCalls++; throw thrown }, 'probe stub: bare string'],
  ]

  test.each(THROWING_CHECKS)('a check that %s: resolves to undefined with exactly one warning describing the thrown value', async (_label, make, thrown) => {
    expect(await expectResolution(runAgentDirectorPostinstallProbe({ runInstallCheck: make(thrown) }))).toBeUndefined()

    expect(checkCalls).toBe(1)
    expect(logLines).toEqual([])
    expect(warnLines).toEqual([
      `postinstall warning: the agent-director install check could not run (${describeThrownValue(thrown)}); ` +
        'run `bun run install-check` for the full diagnosis.',
    ])
    expectNoUpgradeAdvice()
  })
})
