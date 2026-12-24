/**
 * Structural checks of the interactive install-cscb skill, using the shipped
 * Markdown itself. Preserve diagnostic-only authority, all eight unreachable
 * handlers, verbatim note relay and refusal, exact client pins, coupled
 * installation/rollback and pointers without repeated runbook steps.
 *
 * Note discriminators and destinations come from src/ad-version-gate.ts.
 * In-memory mutations prove that swapped destinations, label-only or unknown
 * note classification, commands and duplicated steps fail these checks.
 * The shared shipped-description audit lives in shipped-docs.test.ts.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, test } from 'bun:test'

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import type { UnreachableReason } from 'agent-director'
import * as semver from 'semver'

import { INSTALL_CHECK_NOTE_LABEL } from '../scripts/install-check.ts'
import {
  AGENT_DELIVERY_FLOOR_VERSION,
  CODEX_BOTS_FLOOR_VERSION,
  AGENT_DELIVERY_REQUIRED_PHRASE,
  AGENT_DELIVERY_RUNBOOK_DOC,
  AGENT_DELIVERY_RUNBOOK_SECTION_TITLE,
  buildAgentDeliveryHostNote,
  buildInstallCheckPhase1Note,
  CLIENT_DEV_SENTINEL_VERSION,
  INSTALL_CHECK_PHASE1_NOTE_PHRASE,
  PHASE1_FLOOR_VERSION,
  PHASE1_RUNBOOK_DOC,
  PHASE1_RUNBOOK_SECTION_TITLE,
  PUBLISHING_HOST_BLOCK_HEADING,
} from '../src/ad-version-gate.ts'
import { CLIENT_PACKAGE_REMEDY } from '../src/install-check.ts'
import {
  AD_SYSTEM_INSTALL_NOT_FOUND,
  AD_SYSTEM_INSTALL_TOO_OLD,
  AD_SYSTEM_INSTALL_UNREACHABLE,
  AD_VERSION_FLOOR_UNREADABLE,
} from '../src/install-check-labels.ts'
import { AD_FIXTURE_NEWER_VERSION, AD_FIXTURE_OTHER_VERSION, INSTALL_PAIR_AD_VERSION, OLD_AD_VERSION, PHASE1_RC_VERSION, PRE_AGENT_DELIVERY_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { CI_AD_CLIENT_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { UNREACHABLE_REASONS } from './test-helpers/install-check-fixtures.ts'
import { classHeading, flat, headings, headingSlug, requiredSection, splitFences } from './test-helpers/markdown.ts'
import { ROLLBACK_RUNBOOK_SECTION_TITLE, stepHeadingPrefix, stepNumberOf } from './test-helpers/runbooks.ts'
import { type ForbiddenForm, UPGRADE_FORMS } from './test-helpers/upgrade-forms.ts'

const SKILLS_DIR = resolve(import.meta.dirname, '..', 'skills')
const SKILL_PATH = resolve(SKILLS_DIR, 'install-cscb', 'SKILL.md')
const skillContent = readFileSync(SKILL_PATH, 'utf-8')

/** The repo's `package.json`: its scripts and its runtime dependencies. */
const PACKAGE_JSON = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf-8')) as {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
}

const FRONTMATTER_FIELDS = [
  'name:',
  'description:',
  'version:',
  'license:',
  'user-invocable: true',
  'argument-hint:',
  'allowed-tools:',
]

describe('install-cscb skill: file existence + frontmatter', () => {
  test('SKILL.md exists and is non-empty', () => {
    expect(skillContent.length).toBeGreaterThan(0)
  })

  test('opens with a frontmatter block', () => {
    expect(skillContent.startsWith('---\n')).toBe(true)
  })

  for (const field of FRONTMATTER_FIELDS) {
    test(`frontmatter contains '${field}'`, () => {
      // Restrict the search to the frontmatter block (between the first
      // pair of `---` lines) so body text never satisfies a field check.
      const fmEnd = skillContent.indexOf('\n---\n', 4)
      expect(fmEnd).toBeGreaterThan(0)
      const frontmatter = skillContent.slice(0, fmEnd)
      expect(frontmatter).toContain(field)
    })
  }

  test('allowed-tools contains Bash and Read', () => {
    const fmEnd = skillContent.indexOf('\n---\n', 4)
    const frontmatter = skillContent.slice(0, fmEnd)
    expect(frontmatter).toMatch(/allowed-tools:\s*\[[^\]]*Bash[^\]]*\]/)
    expect(frontmatter).toMatch(/allowed-tools:\s*\[[^\]]*Read[^\]]*\]/)
  })
})

describe('install-cscb skill: eight named reason branches present', () => {
  for (const reason of UNREACHABLE_REASONS) {
    test(`reason label '${reason}' appears in the body`, () => {
      expect(skillContent).toContain(reason)
    })
  }
})

describe('install-cscb skill: failure-class handlers', () => {
  // What each handler says is checked per branch below.
  test.each([AD_SYSTEM_INSTALL_NOT_FOUND, AD_SYSTEM_INSTALL_TOO_OLD, AD_SYSTEM_INSTALL_UNREACHABLE, AD_VERSION_FLOOR_UNREADABLE])(
    '%s is named',
    (label) => {
      expect(skillContent).toContain(label)
    },
  )
})

describe('install-cscb skill: no default-only fallthrough', () => {
  test("body contains no 'default:' switch-style fallthrough", () => {
    // The skill is markdown, not code — a literal `default:` fallthrough
    // would indicate the author wrote a switch-style block. Numbered
    // branches per reason are the required form.
    expect(skillContent).not.toMatch(/^\s*default:\s*$/m)
  })

  test('each reason has its own paragraph/section (numbered list)', () => {
    // Cheap heuristic: count appearances of each reason in the body. A
    // legitimate exhaustive switch produces at least one prominent
    // mention per reason. We just sanity-check ≥ 1 here; the per-reason
    // toContain tests above are the load-bearing assertion.
    for (const reason of UNREACHABLE_REASONS) {
      const occurrences = (skillContent.match(new RegExp(reason, 'g')) || []).length
      expect(occurrences).toBeGreaterThan(0)
    }
  })
})

const SKILL_FILE = 'skills/install-cscb/SKILL.md'

/**
 * The raw body of the `##` section of `text` (the skill by default) whose
 * title holds `title` as whole words (after any "Step 5 — " label). Throws
 * naming the file and heading when there is none.
 */
function rawSection(title: string, text: string = skillContent): string {
  return requiredSection(text, new RegExp(`^## (?:.*\\W)?${title}(?:\\W.*)?$`), SKILL_FILE)
}

/** `rawSection` with whitespace collapsed, so a phrase wrapped across lines still matches. */
function section(title: string, text: string = skillContent): string {
  return flat(rawSection(title, text))
}

describe('install-cscb skill: persona pointer', () => {
  test('the "Next steps" section names personas and their cscb_<key> instances', () => {
    const next = section('Next steps')
    expect(next).toContain('persona')
    expect(next).toContain('`cscb_<key>`')
  })

  test.each(['setup-slack-channel-bots', 'debug-slack-channel-bots'])(
    '"Next steps" points to the %s skill, which ships in skills/',
    (skill) => {
      expect(section('Next steps')).toContain(skill)
      expect(existsSync(resolve(SKILLS_DIR, skill, 'SKILL.md'))).toBe(true)
    },
  )

  test('the Notes say the skill never touches the persona configuration', () => {
    expect(section('Notes')).toMatch(/\b(?:does not|doesn't|never) touch(?:es)?\b[^.]*\bpersona configuration\b/i)
  })

  test('the skill no longer calls CSCB configuration routes or routing', () => {
    expect(skillContent).not.toMatch(/\brout(?:e|es|ing)\b/i)
  })

  test('a missing section fails naming the file and the heading', () => {
    expect(() => section('No such section')).toThrow(`${SKILL_FILE} has no heading matching`)
    expect(() => section('No such section')).toThrow('No such section')
  })
})

/** The raw body of the `###` branch for a class label in `text` (the skill by default); throws naming the file and heading when there is none. */
function classBranch(label: string, text: string = skillContent): string {
  return requiredSection(text, classHeading(label), SKILL_FILE)
}

/**
 * The install skill's own forbidden forms (C8): an offer to run
 * an upgrade or install command, beyond the shared upgrade forms. Each with a
 * synthetic string it must match; checked over the branch's text with
 * whitespace collapsed.
 */
const RUN_OFFER_FORMS: ForbiddenForm[] = [
  ['command run through Bash', /\b(?:via|through|using|with|in)\s+Bash\b/i, 'run the command via Bash and continue'],
  ['Yes/No offer to run', /\*\*(?:Yes|No)\*\*/, '- **Yes** — run it'],
  ['backticked binary-path command line', /`<binary_path>\s+[^\s`][^`]*`/, 'run `<binary_path> version`'],
  ['`<command>` placeholder', /`<command>`/, 'Run it? `<command>`'],
  ['return to Step 1', /\breturn to Step 1\b/i, 'Return to Step 1.'],
]

/** Every form the too-old branch must not carry: the shared upgrade forms and the skill's own. */
const FORBIDDEN_TOO_OLD_FORMS: ForbiddenForm[] = [...UPGRADE_FORMS, ...RUN_OFFER_FORMS]

/** The exact maintained pointer, not permission to offer an upgrade command. */
const CURRENT_RUNBOOK_LINK = `[${AGENT_DELIVERY_RUNBOOK_SECTION_TITLE}](../../${AGENT_DELIVERY_RUNBOOK_DOC}#${headingSlug(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE)})`

/** Remove only the current runbook's exact title/link before command audits. */
function withoutCurrentPointer(text: string): string {
  return text.split(CURRENT_RUNBOOK_LINK).join('').split(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE).join('')
}

describe(`install-cscb skill: the ${AD_SYSTEM_INSTALL_TOO_OLD} branch names the runbook and runs nothing`, () => {
  const branch = () => flat(classBranch(AD_SYSTEM_INSTALL_TOO_OLD))

  test('the branch names the current joint-install runbook section and its doc by title', () => {
    expect(branch()).toContain(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE)
    expect(branch()).toContain(AGENT_DELIVERY_RUNBOOK_DOC)
  })

  test.each(FORBIDDEN_TOO_OLD_FORMS)('the branch carries no %s', (_label, pattern) => {
    expect(withoutCurrentPointer(branch())).not.toMatch(pattern)
  })

  // The shared upgrade forms are self-checked in shipped-docs.test.ts; these
  // cover the skill's own rows.
  test.each(RUN_OFFER_FORMS)('self-check: the %s pattern matches its synthetic string', (_label, pattern, sample) => {
    expect(flat(sample)).toMatch(pattern)
  })

  test('self-check: no pattern matches the runbook pointer itself', () => {
    const pointer = flat(`install agent-director by following the ${AGENT_DELIVERY_RUNBOOK_DOC} section "${AGENT_DELIVERY_RUNBOOK_SECTION_TITLE}". Offer no command and run nothing.`)
    expect(FORBIDDEN_TOO_OLD_FORMS.filter(([, pattern]) => pattern.test(withoutCurrentPointer(pointer))).map(([label]) => label)).toEqual([])
  })

  test('the branch holds no fenced code block', () => {
    expect(splitFences(classBranch(AD_SYSTEM_INSTALL_TOO_OLD)).blocks).toEqual([])
  })

  test(`the branch is not "the same flow as" the ${AD_SYSTEM_INSTALL_NOT_FOUND} branch`, () => {
    expect(branch()).not.toMatch(/\bsame\s+flow\b/i)
    expect(branch()).not.toContain(AD_SYSTEM_INSTALL_NOT_FOUND)
  })

  test('Step 4 says the too-old class ends the skill instead of looping', () => {
    const step4 = section('Loop or exit')
    expect(step4).toContain(AD_SYSTEM_INSTALL_TOO_OLD)
    expect(step4).toMatch(/\bend the skill\b/i)
  })

  test('the frontmatter promises no upgrade and names no upgrade or install command', () => {
    const frontmatter = skillContent.slice(0, skillContent.indexOf('\n---\n', 4))
    for (const [, pattern] of UPGRADE_FORMS) expect(frontmatter).not.toMatch(pattern)
  })

  test('a missing class heading fails naming the file and the heading', () => {
    expect(() => classBranch('no-such-class')).toThrow(`${SKILL_FILE} has no heading matching`)
  })
})

/**
 * client-package check: the first clause of `CLIENT_PACKAGE_REMEDY`
 * (src/install-check.ts), before its pointer to the runbook section, which
 * the skill words as the docs/migration.md section.
 */
const CLIENT_PACKAGE_CHECK = (() => {
  const end = CLIENT_PACKAGE_REMEDY.indexOf(';')
  if (end <= 0) throw new Error(`CLIENT_PACKAGE_REMEDY has no clause before ";": ${CLIENT_PACKAGE_REMEDY}`)
  return CLIENT_PACKAGE_REMEDY.slice(0, end)
})()

/**
 * The skill's own forbidden forms in a branch beyond the shared upgrade forms
 * (the -gate design note): a re-install of anything, even
 * one that names no agent-director ("then reinstall."), and the removal or
 * re-creation of a file ("removal of the bad entry"). Each with a synthetic
 * string it must match; checked with whitespace collapsed.
 */
const BRANCH_FORMS: ForbiddenForm[] = [
  ['re-install of anything', /\bre-?install\w*/i, 'then re-installation via the AD install command. Re-run Step 1.'],
  ['file removal or re-creation', /\b(?:remov\w*|delet\w*|recreat\w*|rm)\b/i, 'Recommend inspection and removal of the bad entry.'],
]

/**
 * The read-only probe the unreachable reasons name as what failed
 * ("`agent-director version` did not return"), removed exactly before the
 * upgrade forms apply, as ruling C-1's spans are in shipped-docs.test.ts; any
 * other backticked agent-director command line still fails.
 */
const PROBE_COMMAND_SPAN = '`agent-director version`'

/** The one unreachable reason whose branch may run a command, `chmod +x`, and loop back to Step 1. */
const CHMOD_REASON: UnreachableReason = 'not-executable'

/** The one fenced command `CHMOD_REASON`'s branch may hold. */
const CHMOD_COMMAND = 'chmod +x <binary_path>'

/** A loop back to Step 1, which only `CHMOD_REASON` may take (Step 4). */
const RERUN_STEP_1 = /\bre-?run Step 1\b/i

/** `raw` with each line's blockquote marker dropped, so a fence or a phrase inside a quote is read like any other. */
function unquoted(raw: string): string {
  return raw.replace(/^(\s*)>[ \t]?/gm, '$1')
}

/** The labels of `forms` matching the flattened `text`. */
function formsIn(text: string, forms: readonly ForbiddenForm[]): string[] {
  return forms.filter(([, pattern]) => pattern.test(text)).map(([label]) => label)
}

/** Each of `required` the flattened `text` lacks, as a problem. */
function lacks(text: string, required: readonly string[]): string[] {
  return required.filter((item) => !text.includes(item)).map((item) => `lacks ${item}`)
}

/**
 * The numbered branch for `reason` in the `ad-system-install-unreachable`
 * section of `text`, raw, up to the next numbered branch. Throws naming the
 * reason when no branch opens with it.
 */
function reasonBranch(reason: string, text: string = skillContent): string {
  const lines = classBranch(AD_SYSTEM_INSTALL_UNREACHABLE, text).split('\n')
  const start = lines.findIndex((line) => /^\d+\. \*\*`([^`]+)`\*\*/.exec(line)?.[1] === reason)
  if (start < 0) throw new Error(`${SKILL_FILE}: no numbered branch for reason \`${reason}\` under ${AD_SYSTEM_INSTALL_UNREACHABLE}`)
  const next = lines.findIndex((line, i) => i > start && /^\d+\. /.test(line))
  return lines.slice(start, next < 0 ? undefined : next).join('\n')
}

/** An unreachable reason's problems in `text`: see the header. `[]` when the branch holds. */
function reasonBranchProblems(reason: UnreachableReason, text: string = skillContent): string[] {
  const raw = reasonBranch(reason, text)
  const branch = flat(raw)
  const scanned = branch.split(PROBE_COMMAND_SPAN).join('')
  const blocks = splitFences(raw).blocks.map((block) => block.body.trim())
  return [
    ...lacks(branch, [AGENT_DELIVERY_RUNBOOK_SECTION_TITLE, AGENT_DELIVERY_RUNBOOK_DOC]),
    ...formsIn(withoutCurrentPointer(scanned), [...UPGRADE_FORMS, ...BRANCH_FORMS]),
    ...(reason === CHMOD_REASON
      ? blocks.filter((body) => body !== CHMOD_COMMAND).map((body) => `a fenced block other than ${CHMOD_COMMAND}: ${body}`)
      : [...blocks.map((body) => `a fenced block: ${body}`), ...(RERUN_STEP_1.test(branch) ? ['loops back to Step 1'] : [])]),
  ]
}

/** What the not-found and floor-unreadable branches must name besides the runbook doc and section title. */
const POINTER_BRANCHES: readonly [label: string, required: readonly string[]][] = [
  [AD_SYSTEM_INSTALL_NOT_FOUND, [`"${PUBLISHING_HOST_BLOCK_HEADING}"`]],
  [AD_VERSION_FLOOR_UNREADABLE, [CLIENT_PACKAGE_CHECK]],
]

/**
 * A pointer branch's problems in `text`: what it lacks, any upgrade form,
 * offer to run a command or branch form, and any fenced block (quoted ones
 * included). `[]` when the branch holds.
 */
function pointerBranchProblems(label: string, required: readonly string[], text: string = skillContent): string[] {
  const raw = unquoted(classBranch(label, text))
  const branch = flat(raw)
  return [
    ...lacks(branch, [AGENT_DELIVERY_RUNBOOK_SECTION_TITLE, AGENT_DELIVERY_RUNBOOK_DOC, ...required]),
    ...formsIn(withoutCurrentPointer(branch), [...FORBIDDEN_TOO_OLD_FORMS, ...BRANCH_FORMS]),
    ...splitFences(raw).blocks.map((block) => `a fenced block: ${block.body.trim()}`),
  ]
}

describe(`install-cscb skill: the ${AD_SYSTEM_INSTALL_NOT_FOUND} and ${AD_VERSION_FLOOR_UNREADABLE} branches point to the runbook and run nothing (gate)`, () => {
  test.each(POINTER_BRANCHES)('the %s branch names the runbook section and %p, and holds no command, upgrade, re-install or removal', (label, required) => {
    expect(pointerBranchProblems(label, required)).toEqual([])
  })

  test.each([
    [AD_SYSTEM_INSTALL_NOT_FOUND, 'the installer offer back', (text: string) =>
      text.replace(/(### `ad-system-install-not-found`[^\n]*\n)/, '$1\nThe current installer is `install.sh`; offer it:\n\n> Run it? `<command>`\n>\n> - **Yes** — run the command via Bash and continue.\n')],
    [AD_SYSTEM_INSTALL_NOT_FOUND, 'a fenced install command', (text: string) =>
      text.replace(/(### `ad-system-install-not-found`[^\n]*\n)/, '$1\nRun:\n\n```sh\n<the published one-liner>\n```\n')],
    [AD_VERSION_FLOOR_UNREADABLE, "the old `bun add agent-director@latest`, quoted", (text: string) =>
      text.replace(/(### `ad-version-floor-unreadable`[^\n]*\n)/, '$1\n> Reinstall it from npm in the project root:\n>\n> ```sh\n> bun add agent-director@latest\n> ```\n')],
    [AD_VERSION_FLOOR_UNREADABLE, 'a re-install with no command', (text: string) =>
      text.replace(CLIENT_PACKAGE_CHECK, 'Reinstall agent-director from npm and retry')],
  ] as const)('self-check: the %s branch fails with %s', (label, _how, edit) => {
    const edited = edit(skillContent)
    expect(edited).not.toBe(skillContent)
    const required = POINTER_BRANCHES.find(([l]) => l === label)![1]
    expect(pointerBranchProblems(label, required, edited)).not.toEqual([])
  })
})

describe(`install-cscb skill: each ${AD_SYSTEM_INSTALL_UNREACHABLE} reason points to the runbook and names no install, re-install or removal (gate)`, () => {
  test.each(UNREACHABLE_REASONS.map((reason) => [reason] as const))('reason %s', (reason) => {
    expect(reasonBranchProblems(reason)).toEqual([])
  })

  test(`only ${CHMOD_REASON} holds a command, ${CHMOD_COMMAND}`, () => {
    expect(splitFences(reasonBranch(CHMOD_REASON)).blocks.map((block) => block.body.trim())).toEqual([CHMOD_COMMAND])
  })

  /** `text` with `insert` put right after the lead of `reason`'s branch. */
  const insertInto = (reason: string, insert: string) => (text: string) => text.replace(`**\`${reason}\`** — `, `**\`${reason}\`** — ${insert} `)

  test.each([
    ['not-a-regular-file', 'removal of the bad entry, then re-installation', insertInto('not-a-regular-file', 'Recommend removal of the bad entry, then re-installation via the AD install command.')],
    ['probe-nonzero-exit', 'a bare "then reinstall"', insertInto('probe-nonzero-exit', 'Then reinstall.')],
    ['unparseable-version', 'an upgrade', insertInto('unparseable-version', 'Recommend upgrading to a release AD version.')],
    ['spawn-failed', 'a loop back to Step 1', insertInto('spawn-failed', 'Re-run Step 1.')],
    ['other', 'another backticked agent-director command', insertInto('other', 'Run `agent-director doctor --fix`.')],
    ['probe-timeout', 'a fenced command', insertInto('probe-timeout', '\n   ```sh\n   <binary_path> version\n   ```\n')],
    [CHMOD_REASON, 'a fenced command other than chmod', insertInto(CHMOD_REASON, '\n   ```sh\n   rm <binary_path>\n   ```\n')],
  ] as const)('self-check: reason %s fails with %s', (reason, _how, edit) => {
    const edited = edit(skillContent)
    expect(edited).not.toBe(skillContent)
    expect(reasonBranchProblems(reason as UnreachableReason, edited)).not.toEqual([])
  })

  test.each(BRANCH_FORMS)('self-check: the %s pattern matches its synthetic string', (_label, pattern, sample) => {
    expect(flat(sample)).toMatch(pattern)
  })

  test('self-check: a missing reason fails naming it', () => {
    expect(() => reasonBranch('no-such-reason')).toThrow('no numbered branch for reason `no-such-reason`')
  })
})

/** `value` with every RegExp metacharacter escaped, so a pattern built around it matches it literally. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The skill as prose: blockquote markers dropped and whitespace collapsed, so a phrase in a quote or across a wrap matches. */
const skillProse = flat(unquoted(skillContent))

/**
 * Every `agent-director@<spec>` in `text`, as its spec: everything after the
 * `@` up to whitespace, a backtick, a quote, a bracket, `,` or `;`, less a
 * trailing `.` or `:` that ends the sentence. An `@` with nothing after it
 * gives the empty spec.
 */
function clientPins(text: string): string[] {
  return [...text.matchAll(/\bagent-director@([^\s`'"()[\],;]*)/g)].map((m) => m[1].replace(/[.:]+$/, ''))
}

/**
 * An npm dist-tag: `@latest` anywhere, or a package spec whose part after `@`
 * is a letter-led tag, not a version; a `.` may end the sentence after it. An
 * e-mail address's domain, a dot inside it, is not a tag.
 */
const DIST_TAG = /@latest\b|[\w-]@[A-Za-z][\w-]*(?![\w-]|\.\w)/gi

/** The label of the shared upgrade-forms row for a package-manager install command. */
const PACKAGE_MANAGER_LABEL = 'package-manager install'

/**
 * The shared upgrade-forms row for a package-manager install command, taken by
 * its label. The one row read over the whole skill (R7: the skill runs no
 * client install); the others would hit Step 5's read-only
 * `agent-director list` command.
 */
const PACKAGE_MANAGER_FORM: ForbiddenForm = (() => {
  const row = UPGRADE_FORMS.find(([label]) => label === PACKAGE_MANAGER_LABEL)
  if (!row) throw new Error(`UPGRADE_FORMS has no row labelled "${PACKAGE_MANAGER_LABEL}"`)
  return row
})()

/** Each `##` section the self-check puts a client install into: [section title, its heading line]. */
const CLIENT_INSTALL_SECTIONS: [title: string, heading: string][] = [
  [`This release and agent-director ${INSTALL_PAIR_AD_VERSION}`, `## This release and agent-director ${INSTALL_PAIR_AD_VERSION}\n`],
  ['Next steps', '## Step 5 — Next steps\n'],
  ['Notes', '## Notes\n'],
]

describe('install-cscb skill: the pinned agent-director client (hatch notes , )', () => {
  test('removing the pin: the skill names the client as agent-director@<version> at least once', () => {
    expect(clientPins(skillContent).length).toBeGreaterThan(0)
  })

  test('every agent-director@<spec> in the skill equals the approved client pin', () => {
    expect(clientPins(skillContent).filter((spec) => spec !== CI_AD_CLIENT_VERSION)).toEqual([])
  })

  test('the approved client pin is an exact stable release at or above the host floor', () => {
    const parsed = semver.parse(CI_AD_CLIENT_VERSION)
    expect(parsed).not.toBeNull()
    expect(parsed!.version).toBe(CI_AD_CLIENT_VERSION)
    expect(CI_AD_CLIENT_VERSION).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
    expect(parsed!.prerelease).toEqual([])
    expect(parsed!.build).toEqual([])
    expect(semver.gte(CI_AD_CLIENT_VERSION, PHASE1_FLOOR_VERSION)).toBe(true)
    expect(semver.gte(CI_AD_CLIENT_VERSION, AGENT_DELIVERY_FLOOR_VERSION)).toBe(true)
    expect(semver.gte(CI_AD_CLIENT_VERSION, CODEX_BOTS_FLOOR_VERSION)).toBe(true)
  })

  test("a pin other than package.json's: every agent-director@<spec> in the skill is package.json's dependencies['agent-director']", () => {
    const pkgSpec = PACKAGE_JSON.dependencies?.['agent-director']
    expect(pkgSpec).toBeDefined()
    expect(clientPins(skillContent).filter((spec) => spec !== pkgSpec)).toEqual([])
  })

  test('no @latest and no other dist-tag anywhere in the skill', () => {
    expect(skillContent.match(DIST_TAG) ?? []).toEqual([])
  })

  test(`a client install put back: no ${PACKAGE_MANAGER_LABEL} command anywhere in the skill`, () => {
    expect(skillProse).not.toMatch(PACKAGE_MANAGER_FORM[1])
  })

  test.each(CLIENT_INSTALL_SECTIONS)('self-check: `bun add agent-director@<floor>` put into the "%s" section fails', (title, heading) => {
    const command = `\`bun add agent-director@${PHASE1_FLOOR_VERSION}\``
    const edited = skillContent.replace(heading, `${heading}\nInstall the client with ${command}.\n`)
    expect(edited).not.toBe(skillContent)
    expect(rawSection(title, edited)).toContain(command)
    expect(flat(unquoted(edited))).toMatch(PACKAGE_MANAGER_FORM[1])
  })

  test.each([
    ['@latest', 'latest'],
    ['a caret range of the client', `^${CI_AD_CLIENT_VERSION}`],
    ["the client's release candidate", `${CI_AD_CLIENT_VERSION}-rc.1`],
    ['the client with build metadata', `${CI_AD_CLIENT_VERSION}+build.1`],
    ['the host floor', PHASE1_FLOOR_VERSION],
    ['an older client release above the floor', AD_FIXTURE_OTHER_VERSION],
    ['the previous approved client release', CODEX_BOTS_FLOOR_VERSION],
    ['a newer client release', AD_FIXTURE_NEWER_VERSION],
    ['the release before Phase 1', OLD_AD_VERSION],
    ['an empty spec', ''],
  ])('self-check: %s is extracted and is not the pin', (_how, spec) => {
    const pins = clientPins(`The client is \`agent-director@${spec}\`; run nothing for agent-director@${spec}.`)
    expect(pins).toEqual([spec, spec])
    expect(pins.filter((pin) => pin !== CI_AD_CLIENT_VERSION)).toEqual([spec, spec])
  })

  test('self-check: the approved client itself is extracted and passes', () => {
    expect(clientPins(`The client is \`agent-director@${CI_AD_CLIENT_VERSION}\`, as agent-director@${CI_AD_CLIENT_VERSION}.`)).toEqual([CI_AD_CLIENT_VERSION, CI_AD_CLIENT_VERSION])
  })

  test.each(['bun add agent-director@latest', 'pin @latest', 'npx claude-slack-channel-bots@next', 'agent-director@beta.'])(
    'self-check: the dist-tag pattern matches %p',
    (sample) => {
      expect(sample.match(DIST_TAG) ?? []).not.toEqual([])
    },
  )

  test.each([`agent-director@${PHASE1_FLOOR_VERSION}`, `agent-director@${PHASE1_RC_VERSION}`, 'mail someone@example.test.'])(
    'self-check: the dist-tag pattern does not match %p',
    (sample) => {
      expect(sample.match(DIST_TAG) ?? []).toEqual([])
    },
  )
})

/** The title of the skill's Step 1, which runs the install check. */
const STEP1_TITLE = 'Run the shared check'

/** `package.json`'s script names whose command runs the install check's script. */
const INSTALL_CHECK_SCRIPTS: string[] = Object.entries(PACKAGE_JSON.scripts ?? {})
  .filter(([, command]) => command.split(/\s+/).includes('scripts/install-check.ts'))
  .map(([name]) => name)

/** The install check's note label as a code span, as the skill names it. */
const NOTE_LABEL_SPAN = `\`${INSTALL_CHECK_NOTE_LABEL}\``

/** Step 1's top-level bullets in `text`, raw, each up to the next. */
function step1Bullets(text: string = skillContent): string[] {
  return rawSection(STEP1_TITLE, text)
    .split(/\n(?=- )/)
    .filter((chunk) => chunk.startsWith('- '))
}

/** Step 1's bullets for a pass with a note line: the bold lead names the label and does not say "no" note. */
function noteBullets(text: string = skillContent): string[] {
  return step1Bullets(text).filter((bullet) => {
    const lead = /^- \*\*(.*?)\*\*/.exec(bullet)?.[1] ?? ''
    return lead.includes(NOTE_LABEL_SPAN) && !/\b(?:no|without)\b/i.test(lead)
  })
}

/** The one Step 1 bullet in `text` (the skill by default) for a pass with a note line, flattened; throws naming the count otherwise. */
function noteBullet(text: string = skillContent): string {
  const found = noteBullets(text)
  if (found.length !== 1) throw new Error(`${SKILL_FILE}: Step 1 has ${found.length} bullets for a pass with a ${NOTE_LABEL_SPAN} line, expected 1`)
  return flat(unquoted(found[0]))
}

/** Read one named case inside the note bullet, excluding the shared ending. */
function noteCase(label: string, text: string = skillContent): string {
  const chunks = noteBullets(text)[0]?.split(/\n(?=  (?:\d+\. \*\*|Neither note))/) ?? []
  const found = chunks.filter((chunk) => new RegExp(`^  \\d+\\. \\*\\*${escapeRegExp(label)} note:`).test(chunk))
  if (found.length !== 1) throw new Error(`${SKILL_FILE}: expected one ${label} note case, found ${found.length}`)
  return flat(found[0])
}

const NOTE_CASES = [
  {
    label: 'Phase 1',
    phrase: INSTALL_CHECK_PHASE1_NOTE_PHRASE,
    version: CLIENT_DEV_SENTINEL_VERSION,
    destination: `Its printed destination is "${PHASE1_RUNBOOK_SECTION_TITLE}"`,
    sourceNote: buildInstallCheckPhase1Note(CLIENT_DEV_SENTINEL_VERSION),
  },
  {
    label: 'Agent Delivery',
    phrase: AGENT_DELIVERY_REQUIRED_PHRASE,
    version: PRE_AGENT_DELIVERY_AD_VERSION,
    destination: `Its destination is ${CURRENT_RUNBOOK_LINK}`,
    sourceNote: buildAgentDeliveryHostNote({ foundVersion: PRE_AGENT_DELIVERY_AD_VERSION, binaryPath: '/example/agent-director' }),
  },
]

/** Each case must carry its own discriminator, sample version and destination. */
function noteCaseProblems(label: string, text: string = skillContent): string[] {
  const row = NOTE_CASES.find((row) => row.label === label)!
  const branch = noteCase(label, text)
  return lacks(branch, [row.phrase, row.version, row.destination, CURRENT_RUNBOOK_LINK])
}

const NOTE_HANDLING_CLAUSES: [label: string, pattern: RegExp, unsafeReplacement?: string][] = [
  ['literal relay', new RegExp(`relay the note to the user exactly as printed after the ${escapeRegExp(NOTE_LABEL_SPAN)} label`)],
  ['text-based classification', /Identify it by its actual distinguishing text/],
  ['refusal', /Neither note admits server start/],
  ['no command or action', /Offer no command and run nothing for either/],
  ['loop termination', /end the loop and go to Step 5/],
  ['unknown remains visible', /For unknown note text, keep it visible for diagnosis/],
  ['unknown is not classified', /classify neither known branch and do not claim server readiness/, 'classify unknown text as Agent Delivery and claim server readiness'],
  ['unknown runs nothing and ends', /run nothing and end/],
  ['exit and label alone are insufficient', new RegExp(`Exit 0 or ${escapeRegExp(NOTE_LABEL_SPAN)} alone never selects a note's meaning`), `Exit 0 or ${NOTE_LABEL_SPAN} alone selects the Phase 1 branch`],
]

describe('install-cscb skill: distinguish the two source notes', () => {
  test.each(NOTE_CASES)('$label: discriminator, sample version and destination are scoped to this case', ({ label, phrase, sourceNote }) => {
    expect(sourceNote).toContain(phrase)
    expect(noteCaseProblems(label)).toEqual([])
  })

  test.each(NOTE_CASES)('$label: removing its discriminator fails even while the other note is intact', ({ label, phrase }) => {
    const edited = skillContent.replace(phrase, INSTALL_CHECK_NOTE_LABEL)
    expect(edited).not.toBe(skillContent)
    expect(noteCaseProblems(label, edited)).toContain(`lacks ${phrase}`)
  })

  test.each(NOTE_CASES)('$label: substituting the other source discriminator fails', ({ label, phrase }) => {
    const other = NOTE_CASES.find((row) => row.label !== label)!
    const edited = skillContent.replace(phrase, other.phrase)
    expect(edited).not.toBe(skillContent)
    expect(noteCaseProblems(label, edited)).toContain(`lacks ${phrase}`)
  })

  test.each(NOTE_CASES)('$label: routing it to the other note destination fails', ({ label, destination }) => {
    const other = NOTE_CASES.find((row) => row.label !== label)!
    const edited = skillContent.replace(destination, other.destination)
    expect(edited).not.toBe(skillContent)
    expect(noteCaseProblems(label, edited)).toContain(`lacks ${destination}`)
  })

  test('the development placeholder and historical ordinary release cannot trade branches', () => {
    const edited = skillContent.replace(`\`${CLIENT_DEV_SENTINEL_VERSION}\``, '`exchanged-version`')
      .replace(`Ordinary ${PRE_AGENT_DELIVERY_AD_VERSION}`, `Ordinary ${CLIENT_DEV_SENTINEL_VERSION}`)
      .replace('`exchanged-version`', `\`${PRE_AGENT_DELIVERY_AD_VERSION}\``)
    expect(edited).not.toBe(skillContent)
    for (const { label } of NOTE_CASES) expect(noteCaseProblems(label, edited)).not.toEqual([])
  })

  test('historical ordinary release is Agent Delivery, not Phase 1; older ordinary releases fail', () => {
    expect(noteCase('Agent Delivery')).toContain(`Ordinary ${PRE_AGENT_DELIVERY_AD_VERSION} takes this branch, not the Phase 1 branch`)
    expect(noteCase('Phase 1')).toContain('ordinary releases below the client\'s minimum fail instead')
    expect(noteCase('Phase 1')).toContain('retained pointer leads onward to the current')
  })

  test.each(NOTE_HANDLING_CLAUSES)('shared handling: %s (with mutation sensitivity)', (_label, pattern, replacement = 'omitted handling rule') => {
    expect(noteBullet()).toMatch(pattern)
    // Flatten this bullet before mutation so clauses wrapped in Markdown match.
    const edited = skillContent.replace(noteBullets()[0], `${noteBullet().replace(pattern, replacement)}\n\n`)
    expect(edited).not.toBe(skillContent)
    expect(noteBullet(edited)).not.toMatch(pattern)
  })

  test.each(UPGRADE_FORMS)('the current pointer cannot hide %s in a note', (_label, pattern, sample) => {
    expect(withoutCurrentPointer(`${noteBullet()} ${sample}`)).toMatch(pattern)
  })
})

/** A sentence saying agent-director is ready. */
const READY = /\bagent-director\b[^.]*\bis\s+(?:now\s+)?ready\b/i

/** A pass with no note line, named by the label. */
const NO_NOTE = new RegExp(`\\b(?:no|without an?)\\s+${escapeRegExp(NOTE_LABEL_SPAN)}`, 'i')

/** The sentences of the flattened `text` that say agent-director is ready without limiting it to a pass with no note line. */
function unqualifiedReady(text: string): string[] {
  return text.split(/(?<=\.)\s+/).filter((sentence) => READY.test(sentence) && !NO_NOTE.test(sentence))
}

describe("install-cscb skill: the install check and its note (hatch note )", () => {
  test('Step 1 runs the package.json script that runs scripts/install-check.ts, in its one fenced block', () => {
    expect(INSTALL_CHECK_SCRIPTS).toHaveLength(1)
    expect(splitFences(rawSection(STEP1_TITLE)).blocks.map((block) => block.body.trim())).toEqual([`bun run ${INSTALL_CHECK_SCRIPTS[0]}`])
  })

  test(`dropping the note relay: Step 1 has one bullet for a pass with a ${NOTE_LABEL_SPAN} line`, () => {
    expect(noteBullets()).toHaveLength(1)
  })

  test('dropping the note relay: the note bullet says to relay the note as printed', () => {
    expect(noteBullet()).toMatch(/\brelay\b[^.]*\bnote\b[^.]*\bas printed\b/i)
  })

  test('neither known note admits server start', () => {
    expect(noteBullet()).toMatch(/\bNeither note admits server start\b/)
  })

  test('the note bullet offers no command and runs nothing', () => {
    expect(noteBullet()).toMatch(/\boffer no command and run nothing\b/i)
  })

  test.each(FORBIDDEN_TOO_OLD_FORMS)('the note bullet carries no %s', (_label, pattern) => {
    expect(withoutCurrentPointer(noteBullet())).not.toMatch(pattern)
  })

  test(`Step 4 ends the loop on a pass with a ${NOTE_LABEL_SPAN} line`, () => {
    const step4 = section('Loop or exit')
    expect(step4).toContain(NOTE_LABEL_SPAN)
    expect(step4).toMatch(/\bends the loop\b/i)
    expect(step4).toContain('Phase 1 versus Agent Delivery distinction')
    expect(step4).toContain('relay the note as printed and its applicable pointer')
    expect(step4).toContain('does not admit server start')
    expect(step4).toContain('run nothing for it')
    expect(step4).toContain('Leave unknown note text visible without guessing')
  })

  test(`"Next steps" says agent-director is ready only for a pass with no ${NOTE_LABEL_SPAN} line`, () => {
    const next = section('Next steps')
    expect(next).toMatch(new RegExp(`On a pass with no ${escapeRegExp(NOTE_LABEL_SPAN)} line, the binary meets the host version checks`))
    expect(next).toContain('This does not prove covered-delivery support')
    expect(unqualifiedReady(next)).toEqual([])
  })

  test(`"Next steps" says agent-director is not ready on a pass with a ${NOTE_LABEL_SPAN} line`, () => {
    const withNote = section('Next steps').split(`On a pass with no ${NOTE_LABEL_SPAN} line`)[0]
    expect(withNote).toContain(`On a pass whose output carries a ${NOTE_LABEL_SPAN} line`)
    expect(withNote).toContain('Neither permits server start')
    expect(withNote).toContain('Phase 1 retains its historical pointer leading onward to the current procedure; Agent Delivery points directly to that procedure')
    expect(withNote).toContain('Unknown text requires diagnosis, not a readiness claim')
    expect(withNote).toContain('End here with no action for the note')
  })

  test('self-check: an unqualified "ready" fails and a qualified one passes', () => {
    expect(unqualifiedReady('Once the check passes, agent-director is ready to run the personas.')).not.toEqual([])
    expect(unqualifiedReady(`On a pass with no ${NOTE_LABEL_SPAN} line, agent-director is ready to run the personas.`)).toEqual([])
  })

  test('self-check: a Step 1 with no note bullet fails naming the count', () => {
    const edited = skillContent.replace(`with a ${NOTE_LABEL_SPAN} line**`, 'whatever it prints**')
    expect(edited).not.toBe(skillContent)
    expect(noteBullets(edited)).toEqual([])
    expect(() => noteBullet(edited)).toThrow(`${SKILL_FILE}: Step 1 has 0 bullets for a pass with a ${NOTE_LABEL_SPAN} line, expected 1`)
  })
})

/** coupling statement, as the clauses' self-checks read it. */
const COUPLING_STATEMENT =
  `This CSCB release and agent-director ${INSTALL_PAIR_AD_VERSION} are installed, and rolled back, together. ` +
  'Every agent on the host, with every long-running agent-director process, is stopped before either binary change and started again after it.'

/** Each clause of the coupling statement: its label, its pattern over the skill's prose, and the statement with that clause dropped. */
const COUPLING_CLAUSES: [label: string, pattern: RegExp, without: string][] = [
  [
    'installed together',
    new RegExp(`\\bthis (?:CSCB )?release and agent-director ${escapeRegExp(INSTALL_PAIR_AD_VERSION)} are installed\\b[^.]*\\btogether\\b`, 'i'),
    COUPLING_STATEMENT.replace('installed, and rolled back,', 'rolled back'),
  ],
  [
    'rolled back together',
    new RegExp(`\\bthis (?:CSCB )?release and agent-director ${escapeRegExp(INSTALL_PAIR_AD_VERSION)} are\\b[^.]*\\brolled back\\b[^.]*\\btogether\\b`, 'i'),
    COUPLING_STATEMENT.replace('installed, and rolled back,', 'installed'),
  ],
  [
    'every agent on the host and every long-running agent-director process stopped before either binary change',
    /\bevery agent on the host\b[^.]*\bevery long-running agent-director process\b[^.]*\bstopped before either binary change\b/i,
    COUPLING_STATEMENT.replace(', with every long-running agent-director process,', ''),
  ],
  [
    'started again after it',
    /\bevery agent on the host\b[^.]*\bstarted again after (?:it|either binary change)\b/i,
    COUPLING_STATEMENT.replace(' and started again after it', ''),
  ],
]

describe('install-cscb skill: the coupled install and rollback (HO C15)', () => {
  test.each(COUPLING_CLAUSES)('the skill states the clause: %s', (_label, pattern) => {
    expect(skillProse).toMatch(pattern)
  })

  test.each(COUPLING_CLAUSES)('self-check: the clause "%s" matches the statement and fails with it dropped, the others still matching', (label, pattern, without) => {
    expect(without).not.toBe(COUPLING_STATEMENT)
    expect(COUPLING_STATEMENT).toMatch(pattern)
    expect(COUPLING_CLAUSES.filter(([, p]) => !p.test(without)).map(([l]) => l)).toEqual([label])
  })
})

const RUNBOOK_TEXT = readFileSync(resolve(import.meta.dirname, '..', PHASE1_RUNBOOK_DOC), 'utf-8')

/** Historical runbooks and the current procedures: all remain protected against copied steps. */
const RUNBOOKS: [which: string, title: string][] = [
  ['switch-over', PHASE1_RUNBOOK_SECTION_TITLE],
  ['rollback', ROLLBACK_RUNBOOK_SECTION_TITLE],
  ['current joint install', AGENT_DELIVERY_RUNBOOK_SECTION_TITLE],
  ['current downgrade', 'Downgrading to an earlier release'],
]

/** Heading-step titles and bold numbered-step leads in a protected procedure. */
function runbookStepTitles(title: string): string[] {
  const raw = requiredSection(RUNBOOK_TEXT, `### ${title}`, PHASE1_RUNBOOK_DOC)
  const headingSteps = headings(raw).flatMap((h) => {
    const n = stepNumberOf(h.title)
    return n === undefined ? [] : [h.title.slice(stepHeadingPrefix(n).length)]
  })
  const listSteps = [...splitFences(raw).prose.matchAll(/^\d+\. \*\*([^*\n]+)\*\*/gm)].map((m) => m[1])
  return [...headingSteps, ...listSteps]
}

/** Each runbook step title `text` repeats (case-insensitive, over its prose), as `"<section>": <step title>`. */
function repeatedSteps(text: string): string[] {
  const prose = flat(unquoted(text)).toLowerCase()
  return RUNBOOKS.flatMap(([, title]) => runbookStepTitles(title).filter((step) => prose.includes(step.toLowerCase())).map((step) => `"${title}": ${step}`))
}

describe('install-cscb skill: the runbooks by title, their steps not repeated (hatch note )', () => {
  test.each(RUNBOOKS.slice(2))('the skill links the %s procedure by title', (_which, title) => {
    expect(skillProse).toContain(`[${title}](../../${AGENT_DELIVERY_RUNBOOK_DOC}#${headingSlug(title)})`)
  })

  test('the retained Phase 1 title is contextual and leads onward to the current procedure', () => {
    const release = section(`This release and agent-director ${INSTALL_PAIR_AD_VERSION}`)
    expect(release).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
    expect(release).toContain('historical or preparation pointers leading to the current procedure')
    expect(release).toContain('does not install the current pair')
    expect(release).toContain(CURRENT_RUNBOOK_LINK)
  })

  test.each(RUNBOOKS)('sanity: the %s runbook section yields at least one step', (_which, title) => {
    expect(runbookStepTitles(title).length).toBeGreaterThan(0)
  })

  test('copying a runbook step: no protected procedure step title appears in the skill', () => {
    expect(repeatedSteps(skillContent)).toEqual([])
  })

  test('the skill has no heading in the runbook step form', () => {
    expect(headings(skillContent).filter((h) => stepNumberOf(h.title) !== undefined).map((h) => h.text)).toEqual([])
  })

  test.each(RUNBOOKS)('self-check: a %s step title copied into the skill fails naming it', (_which, title) => {
    const step = runbookStepTitles(title).at(-1)!
    const edited = skillContent.replace('\n## Notes\n', `\n## Notes\n\n- ${step}.\n`)
    expect(edited).not.toBe(skillContent)
    expect(repeatedSteps(edited)).toContain(`"${title}": ${step}`)
  })
})
