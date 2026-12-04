import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLAUDE_PROFILE, CODEX_PROFILE } from '../src/agent-profiles.ts'
import { checkPersonaConfigDir } from '../src/persona-bringup.ts'
import { formatPersonaDiagnostic, PERSONA_CONFIG_DIR_UNRESOLVABLE } from '../src/persona-diagnostics.ts'
import { resolvePersonaAgentFolder } from '../src/persona-identity.ts'
import { makeMultiPersonaConfig, type PersonaSpec } from './test-helpers/persona-config.ts'
import { assertNoLeak, LEAK_SENTINEL } from './test-helpers/credentials.ts'

let root: string
let home: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'persona-agent-folder-')))
  home = join(root, 'home')
  fs.mkdirSync(home)
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const profiles = [CLAUDE_PROFILE, CODEX_PROFILE] as const
function bot(profile: typeof profiles[number], folder?: string) {
  const spec: PersonaSpec = profile.agent === CODEX_PROFILE.agent
    ? { agent: profile.agent, codex_home: folder }
    : { agent: profile.agent, claude_config_dir: folder }
  return makeMultiPersonaConfig([{ name: 'Ops Bot', ...spec }], root).personas[0]!
}
const errno = (code: string) => Object.assign(new Error(LEAK_SENTINEL), { code })

describe.each([...profiles])('$agent Agent Folder', profile => {
  test.each(['default', 'absolute', 'tilde', 'normalized'] as const)('%s selection is lexical under the injected home and creates nothing', kind => {
    const folder = kind === 'default' ? undefined : kind === 'absolute' ? join(home, 'account') : kind === 'tilde' ? '~' : '~/unused/../account/'
    const expected = kind === 'default' ? join(home, profile.agentFolder.defaultSubdir) : kind === 'tilde' ? home : join(home, 'account')
    const persona = bot(profile, folder)
    const before = fs.readdirSync(root, { recursive: true })
    const savedCodexHome = process.env.CODEX_HOME
    const noRealpath = () => { throw new Error('lexical selection performed I/O') }
    const realpath = spyOn(fs, 'realpathSync').mockImplementation(Object.assign(noRealpath, { native: noRealpath }))
    const lstat = spyOn(fs, 'lstatSync').mockImplementation(() => { throw new Error('lexical selection performed I/O') })
    try {
      // The preload's CLAUDE_CONFIG_DIR fence must stay untouched.
      if (profile === CODEX_PROFILE) process.env.CODEX_HOME = join(root, 'ambient-account-must-not-win')
      expect(resolvePersonaAgentFolder(persona, home)).toBe(expected)
      expect(realpath).toHaveBeenCalledTimes(0)
      expect(lstat).toHaveBeenCalledTimes(0)
    } finally {
      realpath.mockRestore()
      lstat.mockRestore()
      if (profile === CODEX_PROFILE) {
        if (savedCodexHome === undefined) delete process.env.CODEX_HOME
        else process.env.CODEX_HOME = savedCodexHome
      }
    }
    expect(fs.readdirSync(root, { recursive: true })).toEqual(before)
  })

  test.each(['default', 'alias', 'missing-descendant'] as const)('strict %s returns the real path without creating folders', kind => {
    const real = join(home, profile.agentFolder.defaultSubdir)
    fs.mkdirSync(real)
    const alias = join(root, 'alias')
    fs.symlinkSync(real, alias)
    const folder = kind === 'default' ? undefined : kind === 'alias' ? alias : join(alias, 'not-created', 'child')
    const expected = kind === 'missing-descendant' ? join(real, 'not-created', 'child') : real
    const before = fs.readdirSync(root, { recursive: true })
    const lines: string[] = []
    expect(checkPersonaConfigDir(bot(profile, folder), { home, log: line => lines.push(line) })).toEqual({ ok: true, realPath: expected })
    expect(lines).toEqual([])
    expect(fs.readdirSync(root, { recursive: true })).toEqual(before)
  })

  test.each(['EACCES', 'EIO', 'unsafe-code', 'dangling'] as const)('%s fails closed with a safe problem and optional single diagnostic', kind => {
    const folder = join(root, 'account')
    const persona = bot(profile, folder)
    const lines: string[] = []
    const options = { home, fs: {
      realpath: (path: string) => {
        if (kind === 'dangling' && path === root) return root
        throw errno(kind === 'dangling' ? 'ENOENT' : kind === 'unsafe-code' ? LEAK_SENTINEL : kind)
      },
      lstat: () => ({ isSymbolicLink: () => true }),
    } }
    const result = checkPersonaConfigDir(persona, { ...options, log: line => lines.push(line) })
    if (result.ok) throw new Error('strict failure returned a lexical fallback')
    const reason = kind === 'dangling' ? 'ENOENT: a symlink on its path points to nothing' : kind === 'unsafe-code' ? 'unknown' : kind
    const problem = `${profile.agentFolder.settingKey} cannot be resolved to a real path (${reason})`
    const cause = `${problem}; its Slack connection is closed and its launch waits until it resolves`
    expect(result).toEqual({ ok: false, class: PERSONA_CONFIG_DIR_UNRESOLVABLE, path: folder, problem, cause,
      line: formatPersonaDiagnostic({ ...persona, class: PERSONA_CONFIG_DIR_UNRESOLVABLE, path: folder, cause }) })
    expect(lines).toEqual([result.line])
    expect(checkPersonaConfigDir(persona, options)).toEqual(result)
    expect(lines).toHaveLength(1)
    expect(fs.existsSync(folder)).toBe(false)
    assertNoLeak({ result, lines })
  })
})

test('effective inherited Claude folder selects Claude only; Codex keeps its own default', () => {
  const config = makeMultiPersonaConfig([{ name: 'claude_bot' }, { name: 'codex_bot', agent: CODEX_PROFILE.agent }], root,
    { claude_config_dir: join(home, 'claude-shared') })
  expect(config.personas.map(p => resolvePersonaAgentFolder(p, home))).toEqual([join(home, 'claude-shared'), join(home, '.codex')])
  expect(config.personas[1]!.claude_config_dir).toBeUndefined()
  expect(fs.readdirSync(home)).toEqual([])
})
