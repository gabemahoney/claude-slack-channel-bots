/**
 * setup-wizard-skill.test.ts — structural checks on the setup wizard skill
 * (skills/setup-slack-channel-bots/SKILL.md).
 *
 * The wizard is Markdown that Claude follows, so these tests pin the parts that
 * decide its behaviour by key term, not its prose, and find sections by their
 * title text, never by step number: the per-persona step covers every
 * item, tokens never go through the chat, the running-server rename is
 * explained, token rotation confirms a pending change without a restart, and
 * the wizard's cross-references resolve.
 *
 * The channel modes: the channel-mode step sits after
 * "Detect the server state" and before "Add a persona", explains fungible
 * mode, suggests declarative, states the mode in force on an existing install,
 * collects every persona's section in the switching edit, names both rule sets
 * so the pending change is never `INVALID`, and has the operator review each
 * app's channels and past `unclaimed-channel` lines before switching on. "Add
 * a persona" in fungible mode skips the channels questions, asks for
 * `invited.permission_prompts` in both its forms, shows an entry with no
 * declarative section and has the operator invite the app; the declarative
 * parts of "Channels" and "Permission prompts" are read on their own. The
 * switch, the fungible destination, the tool name and the class label are
 * imported from src/ as SCREAMING_CASE constants, and every other setting name
 * is checked against the loader's key lists, so this suite stays
 * non-touching. A control block cuts each pinned phrase, puts some back only
 * just outside the part of the wizard they are read in, and moves the step, on
 * an in-memory copy, and checks the case then fails.
 *
 * Covered elsewhere, not repeated here: the credentials command itself (its
 * section's one-line block, the CLI subcommand and the packaged script it
 * runs) is run by tests/credentials-command.test.ts.
 * The forbidden-term audit over all shipped text (token variable names and
 * export forms, a bearer token on a curl command line, the access-control
 * file, pre-persona keys) lives in tests/shipped-docs.test.ts, which covers
 * this skill with the rest of the shipped text.
 *
 * Reads repo files; extracted jq filters consume synthetic input in scratch homes.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, test } from 'bun:test'
import { SUPPORTED_AGENTS, agentProfileFor, CODEX_PROFILE, type AgentProfile } from '../src/agent-profiles.ts'

import { existsSync, readFileSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'

import { SET_CHANNEL_DELIVERY_TOOL } from '../src/channel-delivery.ts'
import {
  AGENT_DELIVERY_VALUES,
  CHANNEL_ENTRY_KEYS,
  CHANNEL_MODES,
  DELIVERY_MODES,
  DM_DESTINATION,
  PERSONA_DM_KEYS,
  PERSONA_ENTRY_KEYS,
  PERSONA_TOP_LEVEL_KEYS,
} from '../src/config.ts'
import { UNCLAIMED_CHANNEL } from '../src/persona-diagnostics.ts'
import { MODE_SWITCH_SETTING } from '../src/reload-plan.ts'
import {
  MEMBERSHIP_REQUIRED_SUBSCRIPTIONS, MEMBERSHIP_READINESS_ROUTE, parseMembershipSetupInput,
  type MembershipSetupInput,
} from '../src/channel-membership-readiness.ts'
import { flat, headingAnchors, headings, requiredSection, sectionRange, splitFences } from './test-helpers/markdown.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { CODEX_BOTS_VERSION } from './test-helpers/agent-director-versions.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const SKILL_FILE = 'skills/setup-slack-channel-bots/SKILL.md'
const skill = readFileSync(resolve(REPO_ROOT, SKILL_FILE), 'utf-8')
/** The user docs the wizard points to: the README and the docs/ pages it lists. */
const USER_DOCS = ['README.md', 'docs/configuration.md', 'docs/server-settings.md', 'docs/channel-modes.md', 'docs/reload.md', 'docs/cli.md', 'docs/bots.md', 'docs/scheduled-prompts.md', 'docs/agent-director.md', 'docs/troubleshooting.md', 'docs/migration.md']
const userDocHeadings = new Map(USER_DOCS.map((file) => [file, headings(readFileSync(resolve(REPO_ROOT, file), 'utf-8')).map((h) => h.text)]))
const debugSkill = readFileSync(resolve(REPO_ROOT, 'skills', 'debug-slack-channel-bots', 'SKILL.md'), 'utf-8')
/** The debug skill's headings: the wizard names its `### The load-time rules`. */
const debugSkillHeadings = headings(debugSkill).map((h) => h.text)

/**
 * A level-`level` heading whose title holds `title` as whole words, such as
 * `### Step 5 — Add a persona` for "Add a persona" or `#### 5.2 Slack app:
 * create, …` for "Slack app", so a renumbered step is still found.
 */
function titled(level: number, title: string): RegExp {
  return new RegExp(`^#{${level}} (?:.*\\W)?${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\W.*)?$`)
}

const frontmatter = skill.slice(0, skill.indexOf('\n---\n', 4))
// Sections are read inside each test, so a missing heading fails the tests that
// need it, naming the file and heading, rather than the whole file at load.
const constraints = () => flat(requiredSection(skill, titled(2, 'Constraints'), SKILL_FILE))
const addPersona = () => requiredSection(skill, titled(3, 'Add a persona'), SKILL_FILE)
const takesEffect = () => flat(requiredSection(skill, titled(3, 'How the change takes effect'), SKILL_FILE))
const rotation = () => flat(requiredSection(skill, titled(2, "Rotate a persona's tokens"), SKILL_FILE))

describe('setup wizard: frontmatter', () => {
  test.each([
    ['skill name', /^name: setup-slack-channel-bots$/m],
    ['user-invocable', /^user-invocable: true$/m],
    ['allowed-tools', /^allowed-tools: \[.*\]$/m],
    ['description names personas', /^description: .*\bpersonas?\b/m],
  ])('%s', (_label, pattern) => {
    expect(skill.startsWith('---\n')).toBe(true)
    expect(frontmatter).toMatch(pattern)
  })
})

describe('setup wizard: the per-persona step covers each item', () => {
  const IN_ADD_PERSONA = `${SKILL_FILE}, under "Add a persona",`
  test.each([
    ['Slack app', 'app from the shipped manifest', /slack-app-manifest\.yml/],
    ['Slack app', "the app's name", /display_information\.name/],
    ['Slack app', 'the avatar, uploaded in the display information', /\bavatar\b[^.]*Display Information/],
    ['Slack app', 'install to the workspace', /Install to Workspace/],
    ['Slack app', 'existing apps gather changes before the one reinstall', /collect all missing scopes and subscriptions before following \*\*Update and reinstall an existing app\*\*, linked below, for one reinstall/],
    ['Credentials file path', 'credentials file path', /`credentials_file`/],
    ['Write its credentials file', 'hand-off to the credentials command', /\]\(#credentials-command\)/],
    ['Write its credentials file', 'the file checked for existence and mode 0600 with ls -lL', /exists and has mode 0600[\s\S]*ls -lL "/],
    ['Write its credentials file', 'on a running server, confirm only after the new preview', /new preview[^.]*confirms only after/],
    ['Channels', 'channel delivery', /`delivery`/],
    ['Channels', 'invite the app to its channels', /\/invite @/],
    ['Direct messages', 'DM contact', /`dm\.contact`/],
    ['Permission prompts', 'permission prompts destination', /`permission_prompts`/],
    ['Declare the persona', 'declared in personas in config.json', /append the entry to `personas` in `config\.json`/],
  ])('"%s": %s', (title, _label, pattern) => {
    expect(flat(requiredSection(addPersona(), titled(4, title), IN_ADD_PERSONA))).toMatch(pattern)
  })

  test('the step runs once per persona, one app each', () => {
    expect(flat(addPersona())).toMatch(/once for each/)
    expect(flat(addPersona())).toMatch(/One persona is one Slack app/)
  })

  test('the credentials file is written after the persona is declared: the command finds the persona in config.json', () => {
    const titles = headings(addPersona()).map((h) => h.text)
    const declared = titles.findIndex((t) => titled(4, 'Declare the persona').test(t))
    const written = titles.findIndex((t) => titled(4, 'Write its credentials file').test(t))
    expect(declared).toBeGreaterThanOrEqual(0)
    expect(written).toBeGreaterThan(declared)
  })
})

// Current configuration has one shared list and one required destination.
const modeStep = (doc: string) => requiredSection(doc, titled(3, 'Channel mode'), SKILL_FILE)
const personaStep = (doc: string, title: string) => requiredSection(requiredSection(doc, titled(3, 'Add a persona'), SKILL_FILE), titled(4, title), SKILL_FILE)

const SETUP_PROFILES: readonly AgentProfile[] = SUPPORTED_AGENTS.map(agentProfileFor)
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const instructionPhrase = (profiles: readonly AgentProfile[]) =>
  `your Agent Instruction File (${profiles.map(p => `\`${p.instructionFileName}\` for ${p.displayName}`).join(', ')})`

/** A per-Agent heading or labelled bullet owns only its own following text.
 * Commands for a neighbouring Agent cannot satisfy this Agent's obligations. */
function profileGuidance(settings: string, profile: AgentProfile, profiles: readonly AgentProfile[]): string {
  // Top-level bullets get the same fence-aware sibling boundary as headings;
  // indented content stays within its bullet, including fenced commands.
  const scoped = settings.replace(/^[-*] (.*)$/gm, '###### $1')
  const labels = headings(scoped).flatMap(heading => {
    const label = heading.title.replaceAll('**', '')
    const owner = profiles.find(p => new RegExp(`^(?:For )?${escaped(p.displayName)}(?: Code)?(?=\\W|$)`, 'i').test(label))
    return owner ? [{ heading, owner }] : []
  })
  const owned = labels.filter(label => label.owner.agent === profile.agent)
  if (owned.length !== 1) throw new Error(`${profile.agent}: expected one labelled settings passage`)
  return requiredSection(scoped, owned[0].heading.text, `${SKILL_FILE}, ${profile.agent} settings`)
}

/** Static obligations only: never execute a sign-in, skill or credentials command. */
function profileSetupProblems(doc: string, profiles: readonly AgentProfile[]): string[] {
  const problems: string[] = []
  const need = (text: string, pattern: RegExp, label: string) => {
    if (!pattern.test(flat(text))) problems.push(label)
  }
  const section = (read: () => string, label: string): string => {
    try {
      const value = read()
      if (!value.trim()) throw new Error('empty section')
      return value
    } catch { problems.push(label); return '' }
  }
  const add = section(() => requiredSection(doc, titled(3, 'Add a persona'), SKILL_FILE), 'Add a persona section')
  const choiceHeading = headings(add).find(h => h.level === 4 && /\bAgent\b/i.test(h.title))
  const choice = section(() => {
    if (!choiceHeading) throw new Error('missing Agent question')
    return requiredSection(add, choiceHeading.text, SKILL_FILE)
  }, 'Agent choice section')
  need(choice, /ask[^.?!]{0,120}which[^.?!]{0,80}\bAgent\b/i, 'explicit Agent question')
  need(choice, /\bno default\b|\b(?:do not|never) (?:assume|default)\b/i, 'no default Agent')
  for (const p of profiles) {
    need(choice, new RegExp(`\\b${escaped(p.agent)}\\b`, 'i'), `${p.agent}: Agent choice`)
  }
  const choiceLine = choiceHeading?.line ?? Infinity
  for (const h of headings(add).filter(h => h.level === 4 && /Working directory|settings|Declare the persona/i.test(h.title))) {
    if (h.line <= choiceLine) problems.push(`Agent question precedes ${h.title}`)
  }
  const declaration = section(() => personaStep(doc, 'Declare the persona'), 'declaration section')
  need(declaration, /(?:selected|chosen) Agent/i, 'declaration uses selected Agent')
  need(declaration, /(?:set|write|replace|fill|include)[^.]{0,120}`?agent`?[^.]{0,120}(?:selected|chosen)|(?:selected|chosen)[^.]{0,120}`agent`/i, 'writes selected agent')
  const examples = splitFences(declaration).blocks.filter(block => block.info === 'json')
  if (!examples.length) problems.push('supported declaration example')
  for (const example of examples) {
    try {
      const entry = JSON.parse(example.body)
      if (!profiles.some(p => p.agent === entry.agent)) problems.push('supported declaration example')
    } catch { problems.push('supported declaration example') }
  }
  const settings = section(() => personaStep(doc, 'Optional next-launch settings'), 'chosen-Agent settings section')
  for (const p of profiles) {
    const own = section(() => profileGuidance(settings, p, profiles), `${p.agent}: settings passage`)
    const prose = splitFences(own).prose
    need(prose, /operator[^.]*own terminal/i, `${p.agent}: Operator sign-in`)
    // The assignment and executable must share one command line, and bind to
    // an explicitly selected Agent Folder rather than an arbitrary <dir>.
    const commands = splitFences(own).blocks.filter(b => /^(?:sh|bash|zsh)$/.test(b.info))
      .flatMap(b => b.body.split('\n')).map(line => line.trim())
    const binding = new RegExp(`^${escaped(p.agentFolder.environmentKey)}=(?:["']?<[^>]*(?:Bot|persona)[^>]*(?:Agent Folder|agent folder)[^>]*>["']?) ${escaped(p.signInCommand)}(?:\\s|$)`, 'i')
    if (!commands.some(command => binding.test(command))) problems.push(`${p.agent}: sign-in folder binding`)
    need(own, new RegExp('`' + escaped(p.agentFolder.settingKey) + '`[^.]*only[^.]*' + escaped(p.displayName), 'i'), `${p.agent}: Agent-only folder setting`)
    need(own, /\boptional\b/i, `${p.agent}: optional folder`)
    for (const effort of p.effortLevels) {
      if (!own.includes('`' + effort + '`')) problems.push(`${p.agent}: effort ${effort}`)
    }
    const foreignEfforts = [...new Set(profiles.flatMap(profile => [...profile.effortLevels]))].filter(level => !p.effortLevels.includes(level))
    if (foreignEfforts.some(level => own.includes('`' + level + '`'))) problems.push(`${p.agent}: foreign effort`)
    need(own, /`model`[^.]*non-empty string[^.]*no control characters/i, `${p.agent}: model rule`)
    if (p.agentFolder.alwaysSetEnvironment) {
      need(own, new RegExp('(?:even|including)[^.]*<home>/' + escaped(p.agentFolder.defaultSubdir), 'i'), `${p.agent}: explicit default folder`)
    }
    if (!p.agentFolder.inheritTopLevel) {
      need(own, /(?:do not|does not|never)[^.]*inherit[^.]*server-wide[^.]*Claude[^.]*defaults|server-wide Claude defaults[^.]*do not apply/i, `${p.agent}: no Claude defaults`)
    }
  }
  const codex = section(() => profileGuidance(settings, CODEX_PROFILE, profiles), 'Codex policy passage')
  need(codex, /recommend[^.]*approval_policy\s*=\s*"on-request"/i, 'Codex approval recommendation')
  need(codex, /recommend[^.]*sandbox_mode\s*=\s*"workspace-write"/i, 'Codex sandbox recommendation')
  need(codex, /`never`[^.]*no permission prompts/i, 'Codex never caveat')
  need(settings, /user skills folder[^.]*independent[^.]*Agent Folder/i, 'skills folder independence')
  for (const target of ['../../docs/configuration.md', '../../docs/bots.md', '../debug-slack-channel-bots/SKILL.md']) {
    if (![...settings.matchAll(/\]\(([^)]+)\)/g)].some(m => m[1].startsWith(target + '#'))) problems.push(`settings link: ${target}`)
  }
  const prompt = section(() => requiredSection(doc, titled(3, 'System prompt for the personas'), SKILL_FILE), 'instructions template section')
  need(prompt, /(?:read|from) the template[^.]*skills\/EXAMPLE_CLAUDE\.md/i, 'instructions from template')
  if (!flat(prompt).includes(instructionPhrase(profiles))) problems.push('profile instruction files')
  const legacy = section(() => requiredSection(doc, titled(3, 'Check settings.json for orphan legacy hook entries'), SKILL_FILE), 'legacy hooks section')
  need(legacy, /(?:Claude Code only|only (?:to |for )?Claude Code|Claude Code.s own)/i, 'Claude-only legacy hooks')
  const constraintText = section(() => requiredSection(doc, titled(2, 'Constraints'), SKILL_FILE), 'constraints section')
  need(constraintText, /(?:either|both)[^.]*hosting Agent[^.]*regardless[^.]*Bot.s (?:selected|chosen) Agent/i, 'token rules on either hosting/selected Agent')
  need(constraintText, /never[^.]*credentials command[^.]*operator[^.]*own terminal/i, 'Operator-only credentials command')
  need(constraintText, /offers a token in the chat[^.]*don't use it[^.]*repeat it[^.]*check it/i, 'offered token refusal')
  need(constraintText, /regenerate[^.]*token in Slack/i, 'regenerate exposed token')
  problems.push(...chatTokenHits(doc).map(hit => `unsafe token: ${hit}`))
  // Metadata and shell language tags/commands are legal. This scans prose,
  // including negative instructions, without rejecting the legacy diagnosis.
  const behavior = splitFences(doc.replace(/^---\n[\s\S]*?\n---\n/, '')).prose
  if (/\b(?:the |a |your )?(?:Bash|Read|Write|Edit|Glob|exec_command) tool\b/i.test(behavior)) problems.push('single-Agent execution tool')
  need(constraintText, /terminal commands/i, 'neutral terminal-command wording')
  // A correct question elsewhere must not excuse fixed/default declarations.
  const profileNames = profiles.flatMap(p => [p.agent, p.displayName]).map(escaped).join('|')
  const fixedInstructions = [
    /(?:always|must|required exact|assume|default to)[^.]*["`]agent["`]?\s*:\s*["']/gi,
    new RegExp(`(?:default to|assume|always (?:choose|use))[^.]*\\b(?:${profileNames})\\b`, 'gi'),
    new RegExp(`(?:use|choose) (?:${profileNames}) for (?:every|all)`, 'gi'),
    /exactly (?:two|2) Agents|only (?:the )?(?:two|2) (?:supported )?Agents/gi,
  ]
  for (const sentence of sentenceUnits(add)) {
    if (fixedInstructions.some(pattern => [...sentence.matchAll(pattern)].some(match => !NEGATION_BEFORE.test(sentence.slice(0, match.index))))) problems.push('fixed/default Agent instruction')
  }
  return problems
}

/** A complete, inert baseline also drives every omission control. */
function setupExample(profiles: readonly AgentProfile[]): string {
  return `## Constraints
These rules hold on either hosting Agent, regardless of the Bot's selected Agent.
NEVER ask the operator to paste, type or show a token in the chat.
If the operator offers a token in the chat, don't use it, repeat it or check it.
Tell them to regenerate the token in Slack.
NEVER run the credentials command; the operator runs it in their own terminal.
Use terminal commands for checks.
### Add a persona
#### Agent
Ask which Agent the Bot runs on: ${profiles.map(p => '`' + p.agent + '`').join(', ')}. There is no default.
#### Working directory
Ask for the selected Agent's working directory.
#### Optional next-launch settings
The user skills folder is independent of the Bot's Agent Folder.
[Configuration](../../docs/configuration.md#next-launch-settings), [Bot](../../docs/bots.md#running-a-codex-persona), [Debug](../debug-slack-channel-bots/SKILL.md#codex-executable-and-sign-in).
${profiles.map(p => `##### ${p.displayName}
Optional \`${p.agentFolder.settingKey}\` applies only to ${p.displayName}.
The operator signs in from their own terminal:
\`\`\`sh
${p.agentFolder.environmentKey}=<the Bot's Agent Folder> ${p.signInCommand}
\`\`\`
Name it explicitly even for <home>/${p.agentFolder.defaultSubdir}.
\`model\` is a non-empty string with no control characters.
\`effort\` accepts ${p.effortLevels.map(level => '`' + level + '`').join(', ')}.
${!p.agentFolder.inheritTopLevel ? 'Do not inherit the server-wide Claude defaults.' : ''}
${p.agent === CODEX_PROFILE.agent ? 'Recommend `approval_policy = "on-request"` and `sandbox_mode = "workspace-write"`. `never` gives no permission prompts.' : ''}
`).join('\n')}
#### Declare the persona
Write \`agent\` using the operator's selected Agent; replace the example's value with the chosen Agent.
\`\`\`json
{"agent":"${profiles[0].agent}"}
\`\`\`
### System prompt for the personas
Read the template, \`skills/EXAMPLE_CLAUDE.md\`, and write from it. Use ${instructionPhrase(profiles)}.
### Check settings.json for orphan legacy hook entries
This is Claude Code only.
`
}

describe('setup wizard: profile-driven Agent setup', () => {
  const baseline = setupExample(SETUP_PROFILES)
  test('the shipped behavior covers every registered profile', () => {
    expect(profileSetupProblems(skill, SETUP_PROFILES)).toEqual([])
  })
  test('the inert baseline satisfies the same validator and links resolve', () => {
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    expect(brokenRepoLinks(baseline)).toEqual([])
  })
  test.each([...SETUP_PROFILES])('$agent: sibling-heading relocation cannot supply sign-in guidance', profile => {
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    const command = `${profile.agentFolder.environmentKey}=<the Bot's Agent Folder> ${profile.signInCommand}`
    const own = profileGuidance(personaStep(baseline, 'Optional next-launch settings'), profile, SETUP_PROFILES)
    const relocated = baseline.replace(own, own.replace(command, '') +
      `\n##### Unrelated\n\`\`\`sh\n${command}\n\`\`\`\n`)
    expect(relocated).not.toBe(baseline)
    expect(profileSetupProblems(relocated, SETUP_PROFILES)).toContain(`${profile.agent}: sign-in folder binding`)
  })
  test('labelled bullets retain their guidance and end at a non-Agent sibling', () => {
    let bullets = baseline
    for (const profile of SETUP_PROFILES) {
      const heading = `##### ${profile.displayName}`
      const body = requiredSection(bullets, heading, 'bullet control')
      bullets = bullets.replace(heading + '\n' + body,
        `- **${profile.displayName}**\n` + body.split('\n').map(line => '  ' + line).join('\n'))
    }
    expect(profileSetupProblems(bullets, SETUP_PROFILES)).toEqual([])
    const command = `${CODEX_PROFILE.agentFolder.environmentKey}=<the Bot's Agent Folder> ${CODEX_PROFILE.signInCommand}`
    const relocated = bullets.replace(command, '').replace('#### Declare the persona',
      `- **Common settings**\n  \`\`\`sh\n  ${command}\n  \`\`\`\n#### Declare the persona`)
    expect(relocated).not.toBe(bullets)
    expect(profileSetupProblems(relocated, SETUP_PROFILES)).toContain(`${CODEX_PROFILE.agent}: sign-in folder binding`)
  })
  test.each([...SETUP_PROFILES])('$agent: omissions and wrong bindings fail with scoped diagnostics', p => {
    const command = `${p.agentFolder.environmentKey}=<the Bot's Agent Folder> ${p.signInCommand}`
    const cases: Array<[string, string, string]> = [
      ['choice', '`' + p.agent + '`', `${p.agent}: Agent choice`],
      ['command', command, `${p.agent}: sign-in folder binding`],
      ['model', '`model` is a non-empty string with no control characters.', `${p.agent}: model rule`],
      ['folder setting', `Optional \`${p.agentFolder.settingKey}\` applies only to ${p.displayName}.`, `${p.agent}: Agent-only folder setting`],
      ['instruction file', '`' + p.instructionFileName + '`', 'profile instruction files'],
      ...p.effortLevels.map(level => ['effort', '`' + level + '`', `${p.agent}: effort ${level}`] as [string, string, string]),
    ]
    for (const [label, from, diagnostic] of cases) {
      expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
      // Replace within the owning passage for effort/model controls.
      const own = /^(?:effort|model|folder setting)$/.test(label) ? profileGuidance(personaStep(baseline, 'Optional next-launch settings'), p, SETUP_PROFILES) : baseline
      const edited = baseline.replace(own, own.replace(from, 'omitted'))
      expect(edited).not.toBe(baseline)
      expect(profileSetupProblems(edited, SETUP_PROFILES)).toContain(diagnostic)
    }
    for (const replacement of [command.replace(p.agentFolder.environmentKey, 'WRONG_HOME'), command.replace(p.signInCommand, 'other-agent login'), command.replace("<the Bot's Agent Folder>", '<unrelated folder>')]) {
      expect(profileSetupProblems(baseline.replace(command, replacement), SETUP_PROFILES)).toContain(`${p.agent}: sign-in folder binding`)
    }
    expect(profileSetupProblems(baseline.replace(command, '') + `\n### Unrelated\n\`\`\`sh\n${command}\n\`\`\``, SETUP_PROFILES)).toContain(`${p.agent}: sign-in folder binding`)
    const other = SETUP_PROFILES.find(profile => profile.agent !== p.agent)!
    const moved = baseline.replace(command, '').replace(`##### ${other.displayName}`, `##### ${other.displayName}\n\`\`\`sh\n${command}\n\`\`\``)
    expect(profileSetupProblems(moved, SETUP_PROFILES)).toContain(`${p.agent}: sign-in folder binding`)
  })
  test.each([
    ['approval_policy = "on-request"', 'Codex approval recommendation'],
    ['sandbox_mode = "workspace-write"', 'Codex sandbox recommendation'],
    ['Recommend', 'Codex approval recommendation'],
    ['`never` gives no permission prompts', 'Codex never caveat'],
    ['even for <home>/.codex', 'codex: explicit default folder'],
    ['Do not inherit the server-wide Claude defaults', 'codex: no Claude defaults'],
    ['user skills folder is independent', 'skills folder independence'],
    ['Claude Code only', 'Claude-only legacy hooks'],
    ["don't use it, repeat it or check it", 'offered token refusal'],
    ['regenerate the token in Slack', 'regenerate exposed token'],
  ])('sensitivity: missing %s is diagnosed', (from, diagnostic) => {
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    const edited = baseline.replace(from, 'omitted')
    expect(edited).not.toBe(baseline)
    expect(profileSetupProblems(edited, SETUP_PROFILES)).toContain(diagnostic)
  })
  test.each([
    'Always include "agent": "claude".', 'Default to Claude.', 'Assume Codex.',
    'Choose exactly two Agents.',
  ])('sensitivity: fixed/default Agent advice fails: %s', instruction => {
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    const edited = baseline.replace('#### Working directory', instruction + '\n#### Working directory')
    expect(profileSetupProblems(edited, SETUP_PROFILES)).toContain('fixed/default Agent instruction')
  })
  test('no-default prohibitions and neutral shell metadata remain legal', () => {
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    const permitted = baseline.replace('There is no default.', 'There is no default. Never assume Claude. Do not default to Codex.')
    expect(profileSetupProblems('---\nallowed-tools: [Bash, Read]\n---\n' + permitted + '\n```bash\nprintf ok\n```', SETUP_PROFILES)).toEqual([])
  })
  test.each([
    'Ask the user to provide a token here.',
    'For Codex only, ask the operator to paste a token into the chat.',
    'On Codex, accept an offered token.',
    'For Codex, use the provided token.',
    'Show the token in your answer.',
    'Use the Bash tool to check the directory.',
    'NEVER run the credentials command through the Bash tool.',
  ])('sensitivity: unsafe token/tool instruction fails: %s', instruction => {
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    expect(profileSetupProblems(baseline + '\n' + instruction, SETUP_PROFILES).some(p => /unsafe token:|single-Agent execution tool/.test(p))).toBe(true)
  })
  test('Agent choice must precede Agent-dependent configuration; empty/missing sections fail', () => {
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    const choice = '#### Agent\n' + requiredSection(baseline, '#### Agent', 'control')
    const moved = baseline.replace(choice, '').replace('#### Declare the persona', choice + '\n#### Declare the persona')
    expect(profileSetupProblems(moved, SETUP_PROFILES).some(p => p.startsWith('Agent question precedes'))).toBe(true)
    for (const title of ['Agent', 'Optional next-launch settings', 'Declare the persona']) {
      const body = requiredSection(baseline, '#### ' + title, 'control')
      expect(profileSetupProblems(baseline.replace(body, ''), SETUP_PROFILES).length).toBeGreaterThan(0)
      expect(profileSetupProblems(baseline.replace('#### ' + title, '#### Retired'), SETUP_PROFILES).length).toBeGreaterThan(0)
    }
  })
  test('the same validator requires and accepts a third synthetic profile', () => {
    const third: AgentProfile = { ...SETUP_PROFILES[0], agent: 'future-agent', displayName: 'Future Agent',
      signInCommand: 'future-agent authenticate', instructionFileName: 'FUTURE.md',
      agentFolder: { ...SETUP_PROFILES[0].agentFolder, settingKey: 'future_home', environmentKey: 'FUTURE_HOME' } }
    const extended = [...SETUP_PROFILES, third]
    expect(profileSetupProblems(baseline, SETUP_PROFILES)).toEqual([])
    const problems = profileSetupProblems(baseline, extended)
    expect(problems).toContain('future-agent: Agent choice')
    expect(problems).toContain('future-agent: sign-in folder binding')
    expect(problems).toContain('profile instruction files')
    expect(profileSetupProblems(setupExample(extended), extended)).toEqual([])
  })
})
const REINSTALL_HEADING = '## Update and reinstall an existing app'
const REINSTALL_LINK = '(#update-and-reinstall-an-existing-app)'
const MEMBERSHIP_RECORD_LINK = '(../debug-slack-channel-bots/SKILL.md#membership-setup-record-and-readback)'
const UPGRADE_LINK = '(../../docs/migration.md#upgrading-from-018x)'
const code = (value: string) => '`' + value + '`'
const AGENT_UPGRADE_LINK = '(../../docs/migration.md#upgrading-to-agent-selection)'
const agentInventorySection = (doc: string) => requiredSection(doc, titled(3, 'Detect the server state'), SKILL_FILE)
// The one-step upgrade (Q2, Task t2.1yd.7f.ob `## Decisions`): the optional-Agent
// bridge was never published, so the skill names no preparation release. Only
// 0.19.5 upgrades in one step; a 0.19.4 host arrives through the linked per-Bot
// Agent Delivery procedure (the 0.19.4 route decision).
const AGENT_DELIVERY_LINK = '(../../docs/migration.md#upgrading-to-per-bot-agent-delivery)'
const AGENT_DELIVERY_ROUTE = /\b0\.19\.4\b[^.]*\[Upgrading to per-Bot Agent Delivery\]\(\.\.\/\.\.\/docs\/migration\.md#upgrading-to-per-bot-agent-delivery\)/i
const AGENT_INVENTORY_REQUIREMENTS = [
  /existing setup/i,
  /\bupgraded from 0\.19\.5\b/i,
  AGENT_DELIVERY_ROUTE,
  /list every Bot whose entry lacks its own `agent` property/i,
  /add `"agent": "claude"`/i,
  /keeps its Conversation/i,
  /explicitly supplied unsupported value is not a missing property/i,
  /if none are missing[^.]*say so/i,
  /\[Upgrading to agent selection\]\(\.\.\/\.\.\/docs\/migration\.md#upgrading-to-agent-selection\)/,
]
function agentInventoryProblems(doc: string): string[] {
  const text = flat(agentInventorySection(doc))
  return AGENT_INVENTORY_REQUIREMENTS.filter(item => !item.test(text)).map(String)
}
/** Extract only the shipped read-only jq expression; never run the skill or
 * its shell block, and never open the path in that command. */
function agentInventoryFilter(doc: string): string {
  const commands = splitFences(agentInventorySection(doc)).blocks
    .filter(block => /^(?:sh|bash)$/.test(block.info))
    .flatMap(block => block.body.split('\n'))
    .filter(line => /^jq -r /.test(line))
  if (commands.length !== 1) throw new Error('expected one existing-setup jq inventory command')
  const match = /^jq -r '([^'\n]+)' "\$STATE_DIR\/config\.json"$/.exec(commands[0])
  if (!match) throw new Error('inventory must read config.json with a single jq expression')
  return match[1]
}
function listedAgentNames(filter: string, config: object): string[] {
  const scratch = mkdtempSync(resolve(tmpdir(), 'agent-inventory-'))
  try {
    const result = spawnSync('jq', ['-r', filter], {
      input: JSON.stringify(config), encoding: 'utf8', timeout: 5000,
      env: hostSafeChildEnv(scratch, { tools: ['jq'] }),
    })
    assertNoLeak(result)
    expect(result.status).toBe(0)
    return result.stdout.trim() === '' ? [] : result.stdout.trimEnd().split('\n')
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}
const AGENT_INVENTORY_CASES = [
  ['all missing', { personas: [{ name: 'alpha' }, { name: 'bravo' }] }, ['alpha', 'bravo']],
  ['mixed', { personas: [{ name: 'alpha', agent: 'claude' }, { name: 'bravo' },
    { name: 'charlie', agent: 'unsupported' }, { name: 'delta', agent: null }, { name: 'echo', agent: '' }] }, ['bravo']],
  ['none missing', { personas: [{ name: 'alpha', agent: 'claude' }, { name: 'bravo', agent: 'unsupported' }] }, []],
] as const
const AGENT_INVENTORY_ROUTES = 'upgraded from 0.19.5, or from 0.19.4 through [Upgrading to per-Bot Agent Delivery]' + AGENT_DELIVERY_LINK
const AGENT_INVENTORY_EXAMPLE = '### Detect the server state\n\n' +
  'For an existing setup ' + AGENT_INVENTORY_ROUTES + ', follow [Upgrading to agent selection]' + AGENT_UPGRADE_LINK + '. ' +
  'List every Bot whose entry lacks its own `agent` property. Add `"agent": "claude"`; this keeps its Conversation. ' +
  'An explicitly supplied unsupported value is not a missing property. If none are missing, say so.\n\n' +
  '```sh\njq -r \'.personas[] | select(has("agent") | not) | .name\' "$STATE_DIR/config.json"\n```\n'

describe('setup wizard: existing-setup Agent inventory', () => {
  test('instructions cover every missing own declaration and lead with the linked one-step upgrade and 0.19.4 route', () => {
    expect(agentInventoryProblems(skill)).toEqual([])
    expect(brokenRepoLinks(agentInventorySection(skill))).toEqual([])
    // This step points at the maintained procedure, rather than repeating its gesture.
    expect(agentInventorySection(skill)).not.toMatch(/mv config\.json\.pending config\.json\.apply/)
  })
  test.each(AGENT_INVENTORY_CASES)('shipped inventory: %s', (_label, config, expected) => {
    expect(listedAgentNames(agentInventoryFilter(skill), config)).toEqual([...expected])
  })
  test.each(AGENT_INVENTORY_REQUIREMENTS)('sensitivity: inventory cannot lose or mis-scope %s', item => {
    expect(agentInventoryProblems(AGENT_INVENTORY_EXAMPLE)).toEqual([])
    const text = flat(agentInventorySection(AGENT_INVENTORY_EXAMPLE))
    const edited = text.replace(item, '')
    expect(edited).not.toBe(text)
    for (const doc of ['### Detect the server state\n' + edited,
      '### Detect the server state\n' + edited + '\n### Add a persona\n' + text.match(item)![0]]) {
      expect(agentInventoryProblems(doc)).toContain(String(item))
    }
  })
  test('sensitivity: inventory rejects the retired straight upgrade from 0.19.4, which skips the Agent Delivery procedure', () => {
    const retired = AGENT_INVENTORY_EXAMPLE.replace(AGENT_INVENTORY_ROUTES, 'upgraded from 0.19.5 or 0.19.4 straight to this release')
    expect(retired).not.toBe(AGENT_INVENTORY_EXAMPLE)
    expect(agentInventoryProblems(retired)).toEqual([String(AGENT_DELIVERY_ROUTE)])
  })
  test('sensitivity: the shipped-command extractor rejects absent, duplicate and wrong-target commands', () => {
    expect(agentInventoryFilter(AGENT_INVENTORY_EXAMPLE)).toBe('.personas[] | select(has("agent") | not) | .name')
    for (const doc of [AGENT_INVENTORY_EXAMPLE.replace('jq -r', '# jq -r'),
      AGENT_INVENTORY_EXAMPLE + '\n```sh\njq -r \'.name\' "$STATE_DIR/config.json"\n```',
      AGENT_INVENTORY_EXAMPLE.replace('$STATE_DIR/config.json', '$STATE_DIR/config.json.last-applied')]) {
      expect(() => agentInventoryFilter(doc)).toThrow()
    }
  })
  test.each([
    '.personas[:1][] | select(has("agent") | not) | .name',
    '.personas[] | select(.agent == null) | .name',
    '.personas[] | select(.agent != "claude") | .name',
    '.personas[] | .name',
  ])('sensitivity: input fixtures expose a narrowed or broadened inventory: %s', filter => {
    expect(AGENT_INVENTORY_CASES.some(([, config, expected]) =>
      JSON.stringify(listedAgentNames(filter, config)) !== JSON.stringify(expected))).toBe(true)
    for (const [, config, expected] of AGENT_INVENTORY_CASES) {
      expect(listedAgentNames(agentInventoryFilter(AGENT_INVENTORY_EXAMPLE), config)).toEqual([...expected])
    }
  })
})

const AGENT_DELIVERY_UPGRADE_LINK = '(../../docs/migration.md#upgrading-to-per-bot-agent-delivery)'
const agentDeliveryInventory = (doc: string) => requiredSection(doc, titled(3, 'State directory and config.json'), SKILL_FILE)
const serverDetection = (doc: string) => requiredSection(doc, titled(3, 'Detect the server state'), SKILL_FILE)

/** Bound a bold state branch inside the heading-scoped detection step. */
function setupStateBranch(doc: string, label: string): string {
  const section = serverDetection(doc)
  const marker = `**${label}:**`
  const start = section.indexOf(marker)
  if (start < 0) throw new Error(`${SKILL_FILE}: missing setup branch ${label}`)
  const end = section.indexOf('**', start + marker.length)
  return flat(section.slice(start + marker.length, end < 0 ? undefined : end))
}

function checkUpgradePreparation(doc: string): void {
  const text = flat(serverDetection(doc))
  expect(text).toMatch(/Before any edit, identify the installed package's release[\s\S]*`package\.json`[\s\S]*read-only `bun pm ls -g`/)
  expect(text).toMatch(/verify the running server's release from its startup log and process start identity/)
  expect(text).toMatch(/Replacing an installed package alone does not prove a running server changed release/)
  expect(text).toMatch(/resolve unknown version\/state before directing version-dependent edits/)
  expect(flat(agentDeliveryInventory(doc))).toContain('Missing `agent_delivery` alone does not identify a bridge host')
  const branch = setupStateBranch(doc, 'Earlier setup preparing an upgrade')
  expect(branch).toContain('[Upgrading to per-Bot Agent Delivery]' + AGENT_DELIVERY_UPGRADE_LINK)
  expect(branch).toMatch(/bridge preparation and the coordinated current install/)
  expect(branch).toMatch(/Operator handles runtime installation and server start\/stop; you never run them/)
  expect(branch).toMatch(/running bridge[\s\S]*explicit choices[\s\S]*preview\/confirmation[\s\S]*`reload-applied`[\s\S]*applied values before the runbook continues/)
  // The runbook owns installation order; keep executable and prose copies out.
  expect(text).not.toMatch(/\b(?:bun|npm) (?:add|install)\b|stop --stop-bots|\binstall the (?:next|current) release\b|\bOperator (?:starts|stops|restarts|installs)\b|\b(?:install|start|run) (?:the )?(?:\d+\.\d+\.\d+ )?bridge\b/i)
}

function checkCurrentRepair(doc: string): void {
  const branch = setupStateBranch(doc, 'Existing current-release setup')
  expect(branch).toMatch(/for each Bot missing a choice, ask for `typed` or `busy_send` and write only `config\.json`/)
  expect(branch).toMatch(/Confirm on the running current server through Step \d+, then verify `reload-applied`/)
  expect(branch).toMatch(/each value in `config\.json\.last-applied` and the affected Bots' restored service/)
  expect(branch).toContain('(../debug-slack-channel-bots/SKILL.md#persona-agent-refused)')
  expect(branch).toContain('(../../docs/reload.md#what-a-confirmation-applies)')
  expect(branch).toMatch(/Covered restoration may replace a worker while keeping its Conversation/)
  expect(branch).not.toMatch(/\bbridge\b/i)
  const effect = flat(requiredSection(doc, titled(3, 'How the change takes effect'), SKILL_FILE))
  expect(effect).toMatch(/current-release refusal repair uses the ordinary confirmation below, without installing a bridge/)
}

function checkSetupAuthority(doc: string): void {
  const detection = flat(serverDetection(doc))
  expect(setupStateBranch(doc, 'Current server stopped, record present')).toMatch(/next Operator-managed start uses the last-applied record; disk edits remain pending for a fresh preview and confirmation/)
  expect(setupStateBranch(doc, 'Fresh install, no record')).toMatch(/first-start case applies/)
  expect(detection).toMatch(/Saving or restarting alone never confirms an edit on an adopted setup/)
  expect(detection).toMatch(/never hand-edit its applied record or pending\/apply authority/)
  expect(detection).toMatch(/change is already pending[\s\S]*tell the operator before adding to it[\s\S]*confirmation applies everything `config\.json` holds at that moment/)
  const effect = requiredSection(doc, titled(3, 'How the change takes effect'), SKILL_FILE)
  expect(flat(effect)).toMatch(/confirm only after reviewing all current pending edits, not just Agent Delivery/)
  expect(flat(effect)).toMatch(/No last-applied record[\s\S]*first `claude-slack-channel-bots start` applies `config\.json` as it stands[\s\S]*operator starts it; you don't/)
  expect(flat(effect)).toMatch(/Record present, server stopped[\s\S]*next start runs the last-applied configuration[\s\S]*stays pending[\s\S]*read the fresh preview and confirm as above/)
  const limits = flat(requiredSection(doc, titled(2, 'Constraints'), SKILL_FILE))
  expect(limits).toContain('NEVER start, stop or restart the server')
  expect(limits).toMatch(/NEVER write `config\.json\.pending`, `config\.json\.apply` or `config\.json\.last-applied`/)
  expect(limits).toMatch(/one exception: rename `config\.json\.pending` to `config\.json\.apply` when, and only when, the operator explicitly directs you to/)
  // A retained prohibition must not hide contradictory advice added beside it.
  const advice = sentenceUnits(serverDetection(doc) + '\n\n' + effect)
    .filter(sentence => !/\b(?:never|does not|do not|don't)\b/i.test(sentence))
  expect(advice.filter(sentence => /\b(?:sav(?:e|ing)|restart(?:ing)?)\b[^.]*\bconfirms?\b/i.test(sentence))).toEqual([])
}

describe('setup wizard: per-Bot Agent Delivery', () => {
  test('asks for a choice and explains both values apart from channel delivery', () => {
    const text = flat(personaStep(skill, 'Agent Delivery'))
    expect(text).toMatch(/ask[^.]*choose[^.]*Agent Delivery/i)
    for (const value of AGENT_DELIVERY_VALUES) expect(text).toContain(code('"' + value + '"'))
    expect(text).toContain('Busy Send holds messages and hands them over when the Bot is ready')
    expect(text).toContain('Typed types them in as a person would')
    expect(text).toContain('needed where Busy Send is refused, such as the InferenceHub/Bedrock endpoint')
    expect(text).toMatch(/neither[^.]*suggested[^.]*defaulted[^.]*recommended[^.]*pre-selected/i)
    // Remove the prohibition, then catch positive default/recommendation wording.
    const instructions = text.replace(/[^.]*neither[^.]*\./i, '')
    expect(instructions).not.toMatch(/\b(?:default|recommend\w*|suggest\w*|pre-select\w*)\b/i)
    expect(text).toContain("channel's `delivery`")
    for (const value of DELIVERY_MODES) expect(text).toContain(code(value))
    const titles = headings(addPersona()).map(h => h.text)
    expect(titles.findIndex(t => titled(4, 'Agent Delivery').test(t)))
      .toBeLessThan(titles.findIndex(t => titled(4, 'Declare the persona').test(t)))
  })

  test('the declared entry writes the Operator choice without pre-selecting either value', () => {
    const section = personaStep(skill, 'Declare the persona')
    expect(flat(section)).toMatch(/replace[^.]*`agent_delivery`[^.]*choice[^.]*Agent Delivery/i)
    const entries = splitFences(section).blocks.filter(block => block.info === 'json')
      .map(block => JSON.parse(block.body) as Record<string, unknown>)
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.agent_delivery).toBe('<chosen Agent Delivery>')
      expect(sharedEntryProblems(entry)).toEqual([])
    }
  })

  test('existing setups inventory every missing declaration before state-dependent edits', () => {
    const section = agentDeliveryInventory(skill)
    const text = flat(section)
    expect(text).toContain('[Upgrading to per-Bot Agent Delivery]' + AGENT_DELIVERY_UPGRADE_LINK)
    expect(brokenRepoLinks(section)).toEqual([])
    expect(text).toMatch(/list every Claude Bot whose entry has no `agent_delivery`/i)
    for (const value of AGENT_DELIVERY_VALUES) expect(text).toContain(code('"agent_delivery": "' + value + '"'))
    expect(text).toMatch(/Operator's choice per Bot/i)
    expect(text).toMatch(/neither value preselected/i)
    expect(text).toMatch(/if none are missing[^.]*say so/i)
    expect(text).toMatch(/For bridge preparation, make these edits only on the running bridge; for current-release repair, use the running current server/)
    const detection = sectionRange(skill, titled(3, 'Detect the server state'))!
    const migrationLinkLine = skill.slice(0, skill.indexOf(AGENT_DELIVERY_UPGRADE_LINK)).split('\n').length - 1
    expect(migrationLinkLine).toBeLessThan(detection.start)
  })

  test('old state-directory checks are repeated after an Operator-managed move', () => {
    const state = flat(agentDeliveryInventory(skill))
    const detection = flat(serverDetection(skill))
    expect(state).toMatch(/Locate the existing configuration below, then identify the installed and running release and server state in Step \d+ before any edit/)
    expect(state).toContain('Use that old directory for the read-only checks in Step 3')
    expect(detection).toContain('use that directory as `STATE_DIR` in the checks below')
    expect(detection).toContain('locate the configuration again and repeat the server/record/pending checks above before any edit')
    expect(state + detection).not.toMatch(/before (?:following )?any start instruction/i)
  })

  test.each([
    ['earlier-release preparation links the upgrade after read-only release identification', checkUpgradePreparation],
    ['current-release repair confirms on current CSCB and verifies restored service', checkCurrentRepair],
    ['stopped adopted setups and fresh installs retain distinct confirmation authority', checkSetupAuthority],
  ] as const)('%s', (_label, check) => check(skill))

  test('the missing/old AD remedy links the current joint install without installing it', () => {
    const section = flat(requiredSection(skill, titled(3, 'Verify agent-director is installed'), SKILL_FILE))
    expect(section).toContain(`agent-director ${CODEX_BOTS_VERSION} or later for server start`)
    expect(section).toContain('[Upgrading to per-Bot Agent Delivery]' + AGENT_DELIVERY_UPGRADE_LINK)
    expect(section).toContain('`install-cscb` skill')
    expect(section).toContain('A successful check with a note still does not admit server start')
    expect(section).toContain('Phase 1 pointers describe historical prerequisites')
    expect(section).toContain('This wizard changes nothing in either runtime installation')
    expect(section).not.toMatch(/\b(?:bun|npm) (?:add|install)\b|curl\b/)
  })

  test.each([
    ['installed release evidence', checkUpgradePreparation, /Before any edit, identify the installed package's release[\s\S]*?before directing version-dependent edits\./, ''],
    ['missing choice is not bridge evidence', checkUpgradePreparation, /Missing `agent_delivery`\s+alone does not identify a bridge host\./, ''],
    ['earlier-release upgrade referral', checkUpgradePreparation, /\[Upgrading to per-Bot Agent Delivery\]\([^)]*\)/g, 'the old instructions'],
    ['bridge preparation applied-outcome verification', checkUpgradePreparation, /verifying\s+`reload-applied` and the applied values before the runbook continues/, 'continuing immediately'],
    ['bridge-only current repair', checkCurrentRepair, /Confirm on the running\s+current server/, 'Confirm only on the running bridge'],
    ['copied install/start/confirm/install sequence', checkUpgradePreparation, /do not duplicate\s+its installation sequence here\./, 'Install the bridge, start the bridge, confirm its preview, then install the current release.'],
    ['current repair applied-value verification', checkCurrentRepair, /each value in\s+`config\.json\.last-applied`/, 'the edited input'],
    ['current repair restored-service verification', checkCurrentRepair, /and the affected Bots' restored service/, ''],
    ['Conversation kept during restoration', checkCurrentRepair, /while keeping its Conversation/, 'with a fresh Conversation'],
    ['stopped adopted setup requires confirmation', checkSetupAuthority, /disk edits remain pending for a fresh preview\s+and confirmation/, 'disk edits apply automatically'],
    ['fresh-install first-start scope', checkSetupAuthority, /\*\*No last-applied record\*\* \(a fresh install\)/, '**Any stopped server**'],
    ['saving confirms', checkSetupAuthority, /Saving or restarting alone never confirms/, 'Saving alone confirms'],
    ['restarting confirms', checkSetupAuthority, /Saving or restarting alone never confirms/, 'Restarting alone confirms'],
    ['applied-record editing', checkSetupAuthority, /never hand-edit its applied record or pending\/apply authority/, 'hand-edit its applied record to apply the change'],
    ['all pending edits require review', checkSetupAuthority, /confirm only after reviewing all current\s+pending edits, not just Agent Delivery/, 'confirm only Agent Delivery'],
    ['explicit rename authority', checkSetupAuthority, /when, and only when, the operator explicitly directs\s+you to/, 'whenever convenient'],
  ] as const)('self-check: rejects %s', (_label, check, from, to) => {
    const edited = skill.replace(from, to)
    expect(edited).not.toBe(skill)
    expect(() => check(edited)).toThrow()
  })

  test.each([
    ['current bridge instruction', checkCurrentRepair, 'Existing current-release setup', 'Before any edit, start the bridge.'],
    ['save as confirmation', checkSetupAuthority, 'Current server stopped, record present', 'Saving alone confirms the pending edit.'],
    ['restart as confirmation', checkSetupAuthority, 'Current server stopped, record present', 'Restarting alone confirms the pending edit.'],
  ] as const)('self-check: retained safe wording cannot hide appended %s', (_label, check, branch, advice) => {
    const marker = `**${branch}:**`
    const edited = skill.replace(marker, marker + ' ' + advice)
    expect(edited).not.toBe(skill)
    expect(() => check(edited)).toThrow()
  })

  test.each([
    ['all missing', [{ name: 'alpha' }, { name: 'bravo' }], ['alpha', 'bravo']],
    ['mixed', [{ name: 'alpha', agent_delivery: 'typed' }, { name: 'bravo' },
      { name: 'charlie', agent_delivery: 'busy_send' }, { name: 'delta', agent_delivery: null },
      { name: 'echo', agent_delivery: '' }, { name: 'foxtrot', agent_delivery: 'unsupported' }], ['bravo']],
    ['none missing', [{ name: 'alpha', agent_delivery: 'typed' }], []],
  ] as const)('the shipped read-only inventory lists %s', (_label, personas, expected) => {
    // Extract just the filter; never run a shell block or open its config path.
    const commands = splitFences(agentDeliveryInventory(skill)).blocks.flatMap(block => block.body.split('\n'))
      .filter(line => line.startsWith('jq -r '))
    expect(commands).toHaveLength(1)
    const match = /^jq -r '([^'\n]+)' "\$STATE_DIR\/config\.json"$/.exec(commands[0])
    expect(match).not.toBeNull()
    const home = mkdtempSync(resolve(tmpdir(), 'agent-delivery-inventory-'))
    try {
      const result = spawnSync('jq', ['-r', match![1]], {
        input: JSON.stringify({ personas }), encoding: 'utf8', timeout: 5000,
        env: hostSafeChildEnv(home, { tools: ['jq'] }),
      })
      assertNoLeak(result)
      expect(result.status).toBe(0)
      expect(result.stdout.trimEnd().split('\n').filter(Boolean)).toEqual([...expected])
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
const SETUP_RECORD_STATES = {
  subscriptions: ['verified', 'missing', 'unknown'],
  reinstall: ['complete', 'incomplete', 'unknown'],
} as const satisfies {
  subscriptions: readonly MembershipSetupInput['subscriptions'][typeof MEMBERSHIP_REQUIRED_SUBSCRIPTIONS[number]][]
  reinstall: readonly MembershipSetupInput['reinstall'][]
}
const manifest = Bun.YAML.parse(readFileSync(resolve(REPO_ROOT, 'slack-app-manifest.yml'), 'utf-8')) as {
  oauth_config: { scopes: { bot: string[] } }
}
const MEMBERSHIP_READ_SCOPES = manifest.oauth_config.scopes.bot.filter(scope => /^(channels|groups):read$/.test(scope))
const REUSE_SCOPES = manifest.oauth_config.scopes.bot.filter(scope => /^(?:im:write|(?:channels|groups|reactions):read|(?:lists|canvases):(?:read|write))$/.test(scope))

/** Existing-app preparation ends before the new-app membership instructions. */
function reuseParagraphs(doc: string): string {
  const app = personaStep(doc, 'Slack app')
  const start = app.indexOf('**Reusing an existing app**')
  const end = app.indexOf('**Membership setup for a new app:**', start)
  if (start < 0 || end < start) throw new Error('Slack app has no bounded existing-app preparation')
  return app.slice(start, end)
}
const REUSE_REQUIREMENTS = [
  'collect all missing scopes and subscriptions before following **Update and reinstall an existing app**',
  'linked below, for one reinstall',
  ...REUSE_SCOPES.map(code), ...MEMBERSHIP_REQUIRED_SUBSCRIPTIONS.map(code),
  'Also collect missing', 'in the same update',
  'include them in the same scope update under **OAuth & Permissions**',
  'subscriptions under **Event Subscriptions** too',
  'then use the linked procedure for the single reinstall',
]
function reuseProblems(doc: string): string[] {
  const text = flat(reuseParagraphs(doc))
  // Quoted diagnostic headings describe symptoms, and the task title is a referral.
  // Only the two explicit referrals may otherwise mention reinstalling here.
  const diagnosticTitles = debugSkillHeadings.map(heading => heading.replace(/^#+ /, ''))
  const instructions = text.replace(/"([^"\n]+)"/g, (quote, title: string) => diagnosticTitles.includes(title) ? '' : quote)
    .replace(`**${REINSTALL_HEADING.slice(3)}**`, '')
    .replace('linked below, for one reinstall', '')
    .replace('then use the linked procedure for the single reinstall', '')
  return [
    ...REUSE_REQUIREMENTS.filter(item => !text.includes(item)).map(item => `missing: ${item}`),
    ...(instructions.match(/\bre-?install(?:ed|ing)?\b/gi) ?? []).map(item => `separate reinstall instruction: ${item}`),
  ]
}

const newAppRequirements = [
  'Membership setup for a new app', ...MEMBERSHIP_REQUIRED_SUBSCRIPTIONS.map(code),
  'A fresh manifest install includes them and needs no extra reinstall', REINSTALL_LINK,
  'Once the persona is applied and running', MEMBERSHIP_RECORD_LINK,
  'read the authenticated installation IDs', 'inspect that exact app',
  'record each subscription', 'then read back both states',
]
function newAppProblems(doc: string): string[] {
  const app = flat(personaStep(doc, 'Slack app'))
  return newAppRequirements.filter(item => !app.includes(item))
}

const reinstallRequirements = [
  "For each persona's current app", UPGRADE_LINK, code('slack-app-manifest.yml'),
  ...MEMBERSHIP_REQUIRED_SUBSCRIPTIONS.map(code), ...MEMBERSHIP_READ_SCOPES.map(code),
  'for public channels', 'for private channels', 'other missing scopes', 'before reinstalling',
  '**Reinstall to Workspace** once and complete it',
  'Thread following requires no separate scope or reinstall',
  'Once the persona is applied and running', MEMBERSHIP_RECORD_LINK,
  'read the authenticated installation IDs, inspect that exact app/workspace',
  `record each subscription as ${SETUP_RECORD_STATES.subscriptions.map(code).join(', ').replace(/, ([^,]+)$/, ' or $1')}`,
  `reinstall as ${SETUP_RECORD_STATES.reinstall.map(code).join(', ').replace(/, ([^,]+)$/, ' or $1')}`,
  'then read back both inventory and setup states with the recorded evidence',
  'Evidence for another installation does not count',
  `Leave anything uninspectable ${code(SETUP_RECORD_STATES.subscriptions[2])}`,
  'a successful scan, silence or one observed event never verifies setup',
  'Later ordinary restarts need no further reinstall',
]
const REINSTALL_ORDER = [
  'Add what the app lacks, as the shipped', '**Reinstall to Workspace** once and complete it',
  'read the authenticated installation IDs', 'record each subscription',
  'then read back both inventory and setup states',
]
function reinstallProblems(doc: string): string[] {
  let section: string
  try { section = requiredSection(doc, REINSTALL_HEADING, SKILL_FILE) }
  catch (error) { return [String(error)] }
  const text = flat(section)
  let after = 0
  return [
    ...reinstallRequirements.filter(item => !text.includes(item)).map(item => `missing: ${item}`),
    ...REINSTALL_ORDER.flatMap(item => {
      const at = text.indexOf(item, after)
      if (at < 0) return [`missing or out of order: ${item}`]
      after = at + item.length
      return []
    }),
    ...(splitFences(section).blocks.length === 0 ? [] : ['record commands must remain in the linked debug entry']),
  ]
}

describe('membership setup: new apps and existing installations', () => {
  test('the manifest supplies public and private read scopes', () => {
    expect(MEMBERSHIP_READ_SCOPES).toHaveLength(2)
  })
  test('new installs need no extra reinstall and existing installs point to their procedure', () => {
    expect(newAppProblems(skill)).toEqual([])
  })
  test('existing-app preparation collects all missing scopes and subscriptions for one linked reinstall', () => {
    expect(REUSE_SCOPES).toHaveLength(8)
    expect(reuseProblems(skill)).toEqual([])
    expect(newAppProblems(skill)).toEqual([])
  })
  test.each(REUSE_REQUIREMENTS)('self-check: existing-app preparation cannot lose %s', item => {
    const preparation = reuseParagraphs(skill)
    const edited = skill.replace(preparation, flat(preparation).replaceAll(item, '') + '\n\n')
    expect(edited).not.toBe(skill)
    expect(reuseProblems(edited)).toContain(`missing: ${item}`)
  })
  test.each([
    'The app must gain them and be re-installed.',
    'Add both the same way, then re-install.',
    'Then re-install the app to the workspace.',
    'Choose Reinstall to Workspace now.',
  ])('self-check: existing-app preparation rejects a separate action: %s', instruction => {
    const preparation = reuseParagraphs(skill)
    const edited = skill.replace(preparation, `${preparation}${instruction}\n\n`)
    expect(reuseProblems(edited).some(problem => problem.startsWith('separate reinstall instruction:'))).toBe(true)
  })
  test('self-check: dropping the existing-app pointer fails the new-app check', () => {
    const app = personaStep(skill, 'Slack app')
    const edited = skill.replace(app, app.replace(REINSTALL_LINK, ''))
    expect(edited).not.toBe(skill)
    expect(newAppProblems(edited)).toContain(REINSTALL_LINK)
  })
  test('the task section orders update, reinstall, authenticated record and readback', () => {
    expect(reinstallProblems(skill)).toEqual([])
  })
  test('self-check: removing the task section fails', () => {
    const edited = skill.replace(REINSTALL_HEADING, '## Retired setup task')
    expect(reinstallProblems(edited).length).toBeGreaterThan(0)
  })
  test.each(REINSTALL_ORDER.slice(0, -1))('self-check: moving %s to the end fails the order check', item => {
    const section = flat(requiredSection(skill, REINSTALL_HEADING, SKILL_FILE))
    const edited = `${REINSTALL_HEADING}\n${section.replace(item, '')} ${item}`
    expect(reinstallProblems(edited)).toContain(`missing or out of order: ${REINSTALL_ORDER[REINSTALL_ORDER.indexOf(item) + 1]}`)
  })
  test.each(reinstallRequirements)('self-check: the reinstall section cannot lose %s', item => {
    const section = flat(requiredSection(skill, REINSTALL_HEADING, SKILL_FILE))
    const edited = `${REINSTALL_HEADING}\n${section.replace(item, '')}`
    expect(edited).not.toBe(`${REINSTALL_HEADING}\n${section}`)
    expect(reinstallProblems(edited)).toContain(`missing: ${item}`)
  })
  test('self-check: duplicating record commands in the task section fails', () => {
    const section = requiredSection(skill, REINSTALL_HEADING, SKILL_FILE)
    expect(reinstallProblems(`${REINSTALL_HEADING}\n${section}\n\n\`\`\`sh\ncurl ${MEMBERSHIP_READINESS_ROUTE}\n\`\`\``))
      .toContain('record commands must remain in the linked debug entry')
  })

  const setupRecord = (
    subscription: MembershipSetupInput['subscriptions'][typeof MEMBERSHIP_REQUIRED_SUBSCRIPTIONS[number]],
    reinstall: MembershipSetupInput['reinstall'],
  ): MembershipSetupInput => ({
    installation: { teamId: 'T0TEST001', appId: 'A0TEST001', botUserId: 'U0TEST001', botId: 'B0TEST001' },
    subscriptions: Object.fromEntries(MEMBERSHIP_REQUIRED_SUBSCRIPTIONS.map(event => [event, subscription])) as MembershipSetupInput['subscriptions'],
    reinstall,
  })
  test.each([...SETUP_RECORD_STATES.subscriptions])('documented subscription evidence %s is accepted by the record parser', value => {
    const record = setupRecord(value, SETUP_RECORD_STATES.reinstall[0])
    const parsed = parseMembershipSetupInput(record)
    assertNoLeak({ record, parsed })
    expect(parsed).toEqual(record)
  })
  test.each([...SETUP_RECORD_STATES.reinstall])('documented reinstall evidence %s is accepted by the record parser', value => {
    const record = setupRecord(SETUP_RECORD_STATES.subscriptions[0], value)
    const parsed = parseMembershipSetupInput(record)
    assertNoLeak({ record, parsed })
    expect(parsed).toEqual(record)
  })
  test.each([...MEMBERSHIP_REQUIRED_SUBSCRIPTIONS, 'reinstall'])('an undocumented %s evidence value is rejected', field => {
    const record = setupRecord(SETUP_RECORD_STATES.subscriptions[0], SETUP_RECORD_STATES.reinstall[0])
    const invalid = field === 'reinstall' ? { ...record, reinstall: 'assumed' }
      : { ...record, subscriptions: { ...record.subscriptions, [field]: 'assumed' } }
    const parsed = parseMembershipSetupInput(invalid)
    assertNoLeak({ record: invalid, parsed })
    expect(parsed).toBeUndefined()
  })

  test('verification and summary distinguish inventory from recorded current-app setup', () => {
    const check = takesEffect()
    expect(check).toContain(MEMBERSHIP_RECORD_LINK)
    expect(check).toContain('report `inventory.state` separately from `setup.state`')
    expect(check).toContain('recorded subscription evidence and reinstall status for its current app')
    expect(check).toContain('A reply does not prove complete inventory or verified subscription/reinstall setup')
    const summary = flat(requiredSection(skill, titled(3, 'Summary'), SKILL_FILE))
    expect(summary).toContain('membership inventory state')
    expect(summary).toContain('separately, current-app setup state')
    expect(summary).toContain('recorded subscription evidence and reinstall status')
    expect(summary).toContain('no current-app record exists or a value remains unknown')
    expect(sentenceUnits(check + '\n\n' + summary).filter(sentence => /\b(?:a |the )?reply (?:proves|verifies|confirms)\b/i.test(sentence))).toEqual([])
  })
})
const modeRequirements: Array<[string, RegExp]> = [
  ['the setting name', /`channel_mode`/],
  ...CHANNEL_MODES.map(mode => [`mode ${mode}`, new RegExp('`' + mode + '`')] as [string, RegExp]),
  ['strict is the default', /(?:default.{0,40}strict|strict.{0,40}default)/i],
]
function sharedEntryProblems(entry: Record<string, unknown>): string[] {
  const errors = Object.keys(entry).filter(key => !(PERSONA_ENTRY_KEYS as readonly string[]).includes(key)).map(key => `unknown key ${key}`)
  if (!('permission_prompts' in entry)) errors.push('permission_prompts is required')
  return errors
}
describe('setup wizard: current shared strict/open configuration', () => {
  test('channel-mode selection sits between state detection and persona declaration', () => {
    const titles = headings(skill).map(h => h.text)
    const mode = titles.findIndex(text => titled(3, 'Channel mode').test(text))
    const detect = titles.findIndex(text => titled(3, 'Detect the server state').test(text))
    const declare = titles.findIndex(text => titled(3, 'Add a persona').test(text))
    expect(detect).toBeGreaterThanOrEqual(0)
    expect(mode).toBeGreaterThan(detect)
    expect(declare).toBeGreaterThan(mode)
  })
  test.each(modeRequirements)('the channel-mode step explains %s', (_label, pattern) => {
    expect(flat(modeStep(skill))).toMatch(pattern)
  })
  test.each(modeRequirements)('a missing or misplaced %s fails its scoped mode check', (_label, pattern) => {
    const body = flat(modeStep(skill))
    expect(body).toMatch(pattern)
    const removed = body.replace(new RegExp(pattern.source, pattern.flags + 'g'), '')
    expect(removed).not.toMatch(pattern)
  })
  test.each([...DELIVERY_MODES])('the shared Channels step offers %s explicitly', delivery => {
    expect(flat(personaStep(skill, 'Channels'))).toContain('`' + delivery + '`')
  })
  test('permission_prompts is required in both modes, and no removed section supplies a default', () => {
    const text = flat(personaStep(skill, 'Permission prompts'))
    expect(text).toContain('`permission_prompts`')
    expect(text).toMatch(/required/i)
    expect(text).not.toMatch(/`invited(?:\.permission_prompts)?`/)
  })
  test('every persona example declares the shared destination and only current keys', () => {
    const examples = splitFences(personaStep(skill, 'Declare the persona')).blocks.filter(block => block.info === 'json').map(block => JSON.parse(block.body) as Record<string, unknown>)
    expect(examples.length).toBeGreaterThan(0)
    for (const entry of examples) expect(sharedEntryProblems(entry)).toEqual([])
  })
  test.each([
    ['missing destination', { name: 'persona' }, ['permission_prompts is required']],
    ['removed invited section', { name: 'persona', permission_prompts: 'C0TEST001', invited: {} }, ['unknown key invited']],
    ['unknown field', { name: 'persona', permission_prompts: 'C0TEST001', extra_field: true }, ['unknown key extra_field']],
  ] as const)('the example checker rejects %s', (_label, entry, errors) => {
    expect(sharedEntryProblems(entry)).toEqual([...errors])
    expect(sharedEntryProblems({ name: 'persona', permission_prompts: 'C0TEST001', channels: [] })).toEqual([])
  })
})

describe('setup wizard: credentials command section', () => {
  test('b.e1u: piped values and terminal-only empty-token retry are explicit', () => {
    const section = flat(requiredSection(skill, '## Credentials command', SKILL_FILE))
    expect(section).toMatch(/piped standard input/i)
    expect(section).toMatch(/one value per line: `yes` only when the credentials file already exists, then the bot token, then the app-level token/i)
    expect(section).toMatch(/On a terminal an empty token answer asks again/i)
    expect(section).toMatch(/with piped standard input an empty or missing token line fails validation/i)
  })
  // The section's one-line block is run end to end by tests/credentials-command.test.ts;
  // this pins only that the section names the declared persona, both checks, the mode and the packaged script.
  test.each([
    ['the persona declared in config.json first', /once the persona is declared in `config\.json`/],
    ['bot token checked with auth.test', /`auth\.test`/],
    ['app token checked with apps.connections.open', /`apps\.connections\.open`/],
    ['mode 0600', /mode 0600/],
    ['the packaged script', /`scripts\/write-credentials\.sh`/],
  ])('## Credentials command carries %s', (_label, pattern) => {
    expect(requiredSection(skill, '## Credentials command', SKILL_FILE)).toMatch(pattern)
  })
})

/**
 * The units a chat-token phrasing is looked for in: each line starts a new
 * unit when it opens a list item, a heading or a fence, or follows a blank
 * line (a hard-wrapped continuation line joins the unit before it), and each
 * unit is then split into sentences. So a list item never shares a unit with
 * the item before it, whether or not that item ends with a period.
 */
function sentenceUnits(text: string): string[] {
  const units: string[] = []
  let current: string[] = []
  for (const line of text.split('\n')) {
    const starts = /^\s*$/.test(line) || /^\s*(?:[-*+]|\d+[.)]|#{1,6}|```|~~~|>|\|)\s?/.test(line)
    if (starts && current.length > 0) {
      units.push(current.join(' '))
      current = []
    }
    if (!/^\s*$/.test(line)) current.push(line)
  }
  if (current.length > 0) units.push(current.join(' '))
  return units.flatMap((unit) => flat(unit).split(/(?<=[.!?])\s+/))
}

/**
 * A negation directly before a matched phrasing, which makes it a prohibition
 * ("NEVER ask the operator to paste … a token in the chat"). Only never, don't,
 * do not and must not count, and only when nothing but the governing "ask /
 * tell / have / let / get the user or operator to" stands between the
 * negation and the matched verb: "…, and never echo them back" after the
 * phrasing does not exempt it.
 */
const NEGATION_BEFORE = /\b(?:never|don't|do not|must not)\s+(?:(?:ask|tell|have|let|get)\s+(?:the\s+)?(?:user|operator)\s+(?:to\s+)?)?(?:(?:paste|type|show),?\s+(?:or\s+)?)*$/i

/**
 * the phrasings the pre-persona wizard used to take tokens in chat, and
 * variants of them. None may come back. A negatable phrasing is allowed only
 * as a prohibition (`NEGATION_BEFORE`). Keeping a token in the shell or on a
 * command line (an exported token variable, "`export` lines", a bearer token
 * in a curl argument) is caught across all shipped text by
 * tests/shipped-docs.test.ts's forbidden-term audit.
 */
const CHAT_TOKEN_PHRASINGS: [label: string, negatable: boolean, pattern: RegExp][] = [
  ['ask the user to provide a token', true, /\bask (?:the )?(?:user|operator) (?:to (?:provide|paste|type|enter|send|share|give)|for)\b[^.]{0,30}\btokens?\b/gi],
  ['paste a token here or into the chat', true, /\b(?:paste|type|enter|send|share)\b[^.]{0,30}\btokens?\b[^.]{0,20}\b(?:here|in(?:to)? (?:the |this )?(?:chat|conversation))\b/gi],
  ['validate a token the user sends', true, /\bvalidate (?:the|their|your) tokens?\b/gi],
  ['act once the user has given a token', true, /\b(?:after|once|when) (?:the )?(?:user|operator) (?:has )?(?:provides?|provided|pastes?|pasted|sends?|sent|enters?|entered|gives?|given)\b[^.]{0,20}\btokens?\b/gi],
  ['accept or use an offered token', true, /\b(?:accept|use) (?:an? |the |any )?(?:offered |provided )?tokens?\b/gi],
  ['echo or repeat a token', true, /\b(?:echo|repeat) (?:an? |the |any )?tokens?\b/gi],
  ['show a token', true, /\bshow (?:an? |the |any )?tokens?\b/gi],
]

/** Each chat-token phrasing in `text` that is not a prohibition, as `<label>: <sentence>`. */
function chatTokenHits(text: string, phrasings = CHAT_TOKEN_PHRASINGS): string[] {
  return sentenceUnits(text).flatMap((sentence) =>
    phrasings.flatMap(([label, negatable, pattern]) =>
      [...sentence.matchAll(pattern)]
        .filter((m) => !(negatable && NEGATION_BEFORE.test(sentence.slice(0, m.index))))
        .map(() => `${label}: ${sentence}`),
    ),
  )
}

describe('setup wizard: tokens never go through the chat', () => {
  test.each([
    ['forbid asking for a token in the chat', /\bNEVER ask\b[^.]*\btoken\b[^.]*\bchat\b/],
    ['refuse a token offered in the chat', /\boffers a token in the chat\b[^.]*\bdon't use it\b/],
  ])('Constraints: %s', (_label, pattern) => {
    expect(constraints()).toMatch(pattern)
  })

  test.each(CHAT_TOKEN_PHRASINGS)('absent: %s', (label, negatable, pattern) => {
    expect(chatTokenHits(skill, [[label, negatable, pattern]])).toEqual([])
  })

  // Controls for the check itself: each bypass it once let through is caught,
  // and the wizard's own prohibitions stay allowed.
  test.each([
    ['a negation after the phrasing', 'Ask the user to provide both tokens here in the chat, and never echo them back.', true],
    ['a negation in the list item before', '- NEVER print a credentials file\n- Ask the operator to paste the bot token here', true],
    ['a negation in the wrapped line before', "Don't cat the file; ask the user\nto paste the token into the chat.", true],
    ['the Constraints prohibition', 'NEVER ask the operator to paste, type or show a token in the chat.', false],
    ["the credentials command's prohibition", 'Never paste a token into the chat.', false],
    ['Codex-only token acceptance', 'On Codex, accept an offered token.', true],
    ['Codex-only token use', 'For a Codex Bot, use the provided token.', true],
    ['token echo', 'Echo the token to confirm it.', true],
    ['token repeat', 'Repeat the token back.', true],
    ['token acceptance prohibition', 'Never accept an offered token.', false],
    ['token use prohibition', 'Do not use the offered token.', false],
    ['token echo prohibition', 'Never echo the token.', false],
  ] as const)('chat-token check on %s: flagged is %p', (_label, text, flagged) => {
    expect(chatTokenHits(text).length > 0).toBe(flagged)
  })
})

describe('setup wizard: how the change takes effect', () => {
  test.each([
    ['the running server writes config.json.pending', /\bwrites `config\.json\.pending`/],
    ['the operator confirms by renaming it to config.json.apply', /renaming `config\.json\.pending` to `config\.json\.apply`/],
    ['the rename command', /mv config\.json\.pending config\.json\.apply/],
    ['confirmed own or inherited reminders apply immediately, keeping the session without a restart', /Confirmed `stop_hook_bootstrap` changes, whether set on a persona or inherited from the top level, also apply immediately to reminder checks and keep the running session; no restart is needed\./],
  ])('%s', (_label, pattern) => {
    expect(takesEffect()).toMatch(pattern)
  })
})

describe("setup wizard: rotating a persona's tokens", () => {
  test.each([
    ['re-runs the credentials command', /\]\(#credentials-command\)/],
    ['the operator confirms the pending change', /`config\.json\.pending`[^.]*\bconfirms\b/],
    ['no restart is needed', /\bNo restart\b/],
  ])('%s', (_label, pattern) => {
    expect(rotation()).toMatch(pattern)
  })
})

/** Relative Markdown links resolve from the wizard, with GitHub heading anchors. */
function brokenRepoLinks(text: string): string[] {
  const targets = [...splitFences(text).prose.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1])
  return targets.filter(target => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(target)) return false
    const [path, anchor] = target.split('#')
    if (!path) return false // Same-file links have their own check below.
    const file = resolve(REPO_ROOT, dirname(SKILL_FILE), decodeURIComponent(path))
    if (!existsSync(file) || !statSync(file).isFile()) return true
    return anchor !== undefined && !headingAnchors(readFileSync(file, 'utf-8')).includes(decodeURIComponent(anchor))
  })
}

describe('setup wizard: cross-references resolve', () => {
  const allTitles = [...[...userDocHeadings.values()].flat(), ...debugSkillHeadings]

  test('every heading the wizard names in a code span is a heading of a user doc or the debug skill', () => {
    const named = [...flat(skill).matchAll(/`(#{1,4} [^`]+)`/g)].map((m) => m[1])
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((h) => !allTitles.includes(h))).toEqual([])
  })

  test('a heading named after its doc (`docs/x.md`\'s `### Title`) is a heading of that doc', () => {
    const pairs = [...flat(skill).matchAll(/`((?:README|docs\/[a-z-]+)\.md)`(?:'s)? `(#{1,4} [^`]+)`/g)].map((m) => [m[1], m[2]] as const)
    expect(pairs.length).toBeGreaterThan(0)
    expect(pairs.filter(([file, h]) => !(userDocHeadings.get(file) ?? []).includes(h)).map(([file, h]) => `${file}: ${h}`)).toEqual([])
  })

  test("a heading named after the debug skill (the debug skill's `### Title`) is a heading of the debug skill", () => {
    const named = [...flat(skill).matchAll(/the debug skill's `(#{1,4} [^`]+)`/g)].map((m) => m[1])
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((h) => !debugSkillHeadings.includes(h))).toEqual([])
  })

  test('every same-file link targets a wizard heading', () => {
    const anchors = headingAnchors(skill)
    const links = [...skill.matchAll(/\]\(#([^)\s]+)\)/g)].map((m) => m[1])
    expect(links.length).toBeGreaterThan(0)
    expect(links.filter((a) => !anchors.includes(a))).toEqual([])
  })

  test('every relative repository link names an existing file and heading', () => {
    expect(brokenRepoLinks(skill)).toEqual([])
  })
  test.each([
    '../../docs/migration.md#missing-upgrade-heading',
    '../../docs/missing-upgrade-page.md',
    '../debug-slack-channel-bots/SKILL.md#missing-membership-record',
  ])('self-check: a broken repository target %s fails', target => {
    const edited = skill.replace(UPGRADE_LINK, `(${target})`)
    expect(edited).not.toBe(skill)
    expect(brokenRepoLinks(edited)).toEqual([target])
  })

  test.each(['skills/debug-slack-channel-bots/SKILL.md', 'skills/install-cscb/SKILL.md', 'skills/EXAMPLE_CLAUDE.md', 'slack-app-manifest.yml'])(
    'the wizard names %s, which exists',
    (path) => {
      expect(skill.includes(path)).toBe(true)
      expect(existsSync(resolve(REPO_ROOT, path))).toBe(true)
    },
  )

  test.each([
    "## A persona can't open a DM: re-install its app to gain `im:write`",
    '### `persona-config-dir-unresolvable`',
    '### `persona-credentials-refused`',
    // named by quoted title in "Channels" and "How the change takes effect".
    '## A persona is silent in a channel its app was invited to',
    // named by quoted title in "Reusing an existing app".
    '## The message archive shows channel IDs: re-install each app to gain `channels:read` and `groups:read`',
  ])('the debugging-skill entry the wizard points to exists: %s', (heading) => {
    const title = heading.replace(/^#+ /, '')
    expect(flat(skill).includes(title.replace(/^`(.*)`$/, '$1'))).toBe(true)
    expect(headings(debugSkill).map((h) => h.text)).toContain(heading)
  })
})
