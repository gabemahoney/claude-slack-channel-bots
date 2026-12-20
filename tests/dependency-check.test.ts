import { expectRejection, expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { PRE_CODEX_BOTS_AD_VERSION, CODEX_BOTS_RC_VERSION } from './test-helpers/agent-director-versions.ts'
import { AD_BELOW_CODEX_BOTS_FLOOR } from '../src/install-check-labels.ts'
import { REFUSAL_KIND_BELOW_CODEX_BOTS_FLOOR } from '../src/agent-director-startup.ts'
import { buildBelowCodexBotsFloorMessage } from '../src/ad-version-gate.ts'
/**
 * dependency-check.test.ts — startup-gate sub-case matrix.
 *
 * Exercises src/agent-director-startup.ts via the dep-injection seam — never
 * touches the real Bun FFI or the real ~/.config/agent-director/state.db, and never
 * calls the production `createClient`. Covers:
 *
 *   1. ErrBunVersionTooOld at Client construction (Bun-version gate).
 *   2. ErrSystemInstallNotFound / ErrSystemInstallTooOld /
 *      ErrSystemInstallUnreachable from `Client.create` (the client's
 *      system-install discovery errors).
 *   3. Non-typed construct-step throws surface verbatim.
 * 4. CSCB's Phase 1 floor on the client's `binaryVersion`, the refusal kind every failure carries, and the
 *      floor-exempt `skipPhase1Floor` option.
 * 4a. The floor and too-old refusal messages: the runbook
 *      section title, no upgrade instruction, the install-skill block only on
 *      the too-old message.
 * 4b. The remedies (the -gate, and
 * design notes): the three API-surface probes carry the client-package
 *      remedy (`CLIENT_PACKAGE_REMEDY`) naming the runbook section; the
 *      catalog clause names `ErrUnknownErrorName` and misclassification, not
 *      the base `AgentDirectorError`; not found names the runbook section
 *      (whose step 1 checks the workers' agent-director version), never the
 *      publishing-host block; unreachable the runbook section and the
 *      install-cscb skill;
 *      `ad-same-user` the runbook section, the file's owner and the ruling's
 *      "never remove or recreate the file". One sweep over every message the
 *      gate builds: no `UPGRADE_FORMS` row (its re-install row included) and
 *      no `INSTALL_OR_REMOVAL_FORMS` row, once the two allowed spans
 *      (`ALLOWED_SPANS`) are removed.
 *   5. API-surface probes (getPermission / error catalog / decide argv).
 * 5a. The error-catalogue check: the pure
 *      `checkErrorCatalog` over dist text built in the test from
 *      `REQUIRED_ERR_NAMES`, never the installed client's dist, and a
 *      probe built from it through the gate and its wrapper.
 *   6. Same-user mismatch on ~/.config/agent-director/state.db.
 *   7. Happy path: gate passes silently and installs the Client into the
 *      module-level singleton via setClient(...).
 *   8. `runAgentDirectorStartupGate`: one record call and one exit per
 *      refusal, none on a pass.
 * 9. The call timeout: `runStartupGate`'s
 *      `callTimeoutMs` option reaches the client's options (absent without
 *      it), and the server's persona client (`buildPersonaClient`, exiting
 *      form `buildPersonaClientOrExit`) is built with the value, passes the
 *      floor, replaces the gate's client and closes it once.
 *
 * Every agent-director version comes from
 * tests/test-helpers/agent-director-versions.ts (or `STALE_VERSION` from
 * install-check-fixtures.ts); labels and kinds come from `src/`.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test'

import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  runStartupGate,
  runAgentDirectorStartupGate,
  CSCB_BUN_MINIMUM,
  CSCB_BUN_VERSION_TOO_OLD,
  cscbBunTooOldMessage,
  isSupportedBunVersion,
  buildPersonaClient,
  buildPersonaClientOrExit,
  createDeliveryClientFactory,
  checkErrorCatalog,
  DEFAULT_STATE_DB_PATH,
  REFUSAL_KIND_BELOW_PHASE1_FLOOR,
  REFUSAL_KIND_BELOW_AGENT_DELIVERY_FLOOR,
  REFUSAL_KIND_CLIENT_TOO_OLD,
  REFUSAL_KIND_OTHER,
  REQUIRED_ERR_NAMES,
} from '../src/agent-director-startup.ts'
import type { StartupGateDeps } from '../src/agent-director-startup.ts'
import {
  AgentDirectorError,
  ERR_TMUX_KILL_FAILED_NAME,
  ERR_TMUX_SESSION_CONFLICT_NAME,
  ERR_TMUX_UNRESPONSIVE_NAME,
  ErrUnknownErrorName,
  PHASE1_ONLY_ERR_NAMES,
} from '../src/agent-director-errors.ts'
import { DEFAULT_STORE_PATH, getClient, resetClientForTests } from '../src/agent-director-client.ts'
import {
  DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
} from '../src/config.ts'
import {
  AD_BELOW_PHASE1_FLOOR,
  AD_BELOW_AGENT_DELIVERY_FLOOR,
  AD_SHIM_CATALOG_INCOMPLETE,
  AD_SYSTEM_INSTALL_NOT_FOUND,
  AD_SYSTEM_INSTALL_TOO_OLD,
  AD_SYSTEM_INSTALL_UNREACHABLE,
  CLIENT_PACKAGE_REMEDY,
  PUBLISHING_HOST_BLOCK_POINTER,
  RUNBOOK_SECTION_POINTER,
} from '../src/install-check.ts'
import { buildBelowAgentDeliveryFloorMessage, PHASE1_FLOOR_VERSION, PHASE1_RUNBOOK_SECTION_TITLE, PUBLISHING_HOST_BLOCK_HEADING, RUNTIME_RECHECK_PHRASE } from '../src/ad-version-gate.ts'
import { renderInstallSkillInstructions } from '../src/install-skill-pointer.ts'
import { recordStartupError } from '../src/startup-errors.ts'
import { cannedVersion, errBunVersionTooOld, errSystemInstallNotFound, errSystemInstallTooOld, errSystemInstallUnreachable, makeCloseCountingStubClient, makePassingGateDeps, makeStubClient, makeStubCreateClient, type CloseCountingStubClient, type StubClient, type StubClientOptions, type StubCreateClientOptions } from './test-helpers/agent-director-stub.ts'
import {
  CLIENT_MIN_VERSION,
  DEV_PLACEHOLDER_VERSION,
  DEV_UNPARSEABLE_VERSION,
  OLD_AD_VERSION,
  PHASE1_RC_VERSION,
  CODEX_BOTS_VERSION,
  CODEX_BOTS_LATER_PATCH,
  PRE_AGENT_DELIVERY_AD_VERSION,
} from './test-helpers/agent-director-versions.ts'
import { STALE_VERSION, UNREACHABLE_REASONS } from './test-helpers/install-check-fixtures.ts'
import { flat } from './test-helpers/markdown.ts'
import { withoutAgentDeliveryRunbookSpan } from './test-helpers/ad-version-entries.ts'
import { INSTALL_OR_REMOVAL_FORMS, UPGRADE_FORMS } from './test-helpers/upgrade-forms.ts'

// ---------------------------------------------------------------------------
// Helpers for sub-cases
// ---------------------------------------------------------------------------

describe('CSCB supported Bun versions', () => {
  test.each([
    ['1.3.12', false], ['1.3.14', false], ['1.4.0', false],
    ['1.4.1', true], ['1.4.4', true], ['1.5.0', true], ['2.0.0', true],
    ['1.04.1', false], ['01.4.1', false], ['1.4.01', false],
    ['1.4.1+.', false], ['1.4.1+a..b', false], ['1.4.1+ ', false],
    ['1.4.4+abc.1', true],
    ['', false], ['not-a-version', false], ['1.4', false],
  ] as const)('%j supported=%s', (version, supported) => {
    expect(isSupportedBunVersion(version)).toBe(supported)
  })

  test('CSCB diagnostic is distinct from AD and names the running version and required floor on one line', () => {
    expect(CSCB_BUN_VERSION_TOO_OLD).toBe('cscb-bun-version-too-old')
    const message = cscbBunTooOldMessage('1.3.12')
    expect(message).toContain('1.3.12')
    expect(message).toContain(`>=${CSCB_BUN_MINIMUM}`)
    expect(message).not.toMatch(/[\r\n]/)
  })
})

/**
 * Build the dep-injection points that every sub-case needs to override:
 *   - `createClient` (async factory — throws for construct-step failures,
 *     resolves with a stub Client for everything past step 2)
 *   - `statSync` (rarely reached, default → ENOENT)
 *   - `geteuid` (UID source for the same-user check)
 *   - `recordStartupError` capture (never invoked by runStartupGate in
 *     non-exit mode, but the production wrapper would call it on failure;
 *     leave a no-op stub here)
 */
function defaultStat(): { uid: number } {
  // Default path: ENOENT — same-user check passes silently.
  const err: NodeJS.ErrnoException = new Error('ENOENT')
  err.code = 'ENOENT'
  throw err
}

const noopRecord = () => { /* swallow */ }
const noopExit = (_code: number) => { throw new Error('exit should not be reached in non-failing runStartupGate path') }

/**
 * The three API-surface probes (Step 3.5) run after the version gate. For any
 * test that flows past the version step (same-user, happy-path, and the new
 * probe sub-cases below), inject these passing-by-default overrides — the
 * production defaults read live node_modules and would otherwise short-circuit
 * the gate before the same-user / happy-path branches under test.
 */
const passingProbes = {
  probeGetPermission: () => true,
  probeErrorCatalog: () => ({ ok: true as const }),
  probeDecideArgv: async () => ({ ok: true as const }),
}

/** The re-install row of `UPGRADE_FORMS`. */
const REINSTALL_ROW = (() => {
  const row = UPGRADE_FORMS.find(([label]) => /re-install/i.test(label))
  if (row === undefined) throw new Error('UPGRADE_FORMS has no re-install row')
  return row
})()

/** The `ad-same-user` remedy's one removal wording, as the ruling words it ("never remove or recreate it"). */
const SAME_USER_NEVER_REMOVE = 'never remove or recreate the file'

/**
 * The spans the sweep removes before it scans a message: each names a
 * forbidden word for a reason the rows cannot tell.
 */
const ALLOWED_SPANS: ReadonlyArray<[reason: string, span: RegExp]> = [
  // CSCB's "Upgrade Bun (https://bun.sh) and retry." and the client's "upgrade Bun to continue".
  ['ad-bun-version-too-old upgrades the Bun runtime, not agent-director', /\bupgrade Bun\b/gi],
  ['the ad-same-user ruling forbids removal in these words', new RegExp(SAME_USER_NEVER_REMOVE, 'g')],
]

/** The release after the floor's minor, built from the floor constant. */
const LATER_RELEASE = (() => {
  const [major, minor] = CODEX_BOTS_VERSION.split('.').map(Number)
  return `${major}.${minor + 1}.0`
})()

/** A client factory resolving with a default stub reporting `binaryVersion`. */
function clientAt(binaryVersion: string): StartupGateDeps['createClient'] {
  return makeStubCreateClient({ client: makeStubClient({ binaryVersion }) })
}

/** The options each create call was given, as `makeStubCreateClient` records them. */
type RecordedClientOptions = NonNullable<StubCreateClientOptions['calls']>

/** The call timeouts the cases pass: the setting's bounds and its default. */
const CALL_TIMEOUTS_MS = [
  MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
]

/**
 * A recorded client's options without `callTimeoutMs`, with the logger
 * reduced to its method names (each build makes a new filtered logger).
 */
function optionsBesideCallTimeout(opts: RecordedClientOptions[number]): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...opts }
  delete rest.callTimeoutMs
  rest.logger = opts.logger === undefined ? undefined : Object.keys(opts.logger).sort()
  return rest
}

// ---------------------------------------------------------------------------
// construct-step failure modes
// ---------------------------------------------------------------------------

describe('Client constructor failure modes', () => {
  test('ErrBunVersionTooOld → ok=false, classLabel=ad-bun-version-too-old', async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errBunVersionTooOld('0.9.0', '1.0.21') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('construct')
      expect(outcome.classLabel).toBe('ad-bun-version-too-old')
      expect(outcome.message).toContain('Bun >= 1.0.21')
      // ad-bun-version-too-old does NOT append the manual-skill-install block.
      expect(outcome.message).not.toContain('skills/install-cscb/SKILL.md')
    }
  })

  test('non-typed throw surfaces verbatim → classLabel=ad-client-construct', async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: new Error('some unexpected boom') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('construct')
      expect(outcome.classLabel).toBe('ad-client-construct')
      expect(outcome.message).toContain('some unexpected boom')
    }
  })
})

// ---------------------------------------------------------------------------
// same-user check
// ---------------------------------------------------------------------------

describe('same-user check', () => {
  test('UID mismatch → ok=false, classLabel=ad-same-user', async () => {
    const stub = makeStubClient()
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      ...passingProbes,
      statSync: (_p) => ({ uid: 7777 }),
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('same-user')
      expect(outcome.classLabel).toBe('ad-same-user')
      expect(outcome.message).toContain('UID 7777')
      expect(outcome.message).toContain('UID 1000')
      expect(outcome.message).toContain(DEFAULT_STATE_DB_PATH)
      // same-user mismatch does NOT append the manual-skill-install block.
      expect(outcome.message).not.toContain('skills/install-cscb/SKILL.md')
    }
  })

  test('UID mismatch: run the server as the file\'s owner, never remove or recreate it, see the runbook section (-gate ruling)', async () => {
    const outcome = await runStartupGate(makePassingGateDeps({ statSync: () => ({ uid: 7777 }) }))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe('ad-same-user')
      expect(outcome.message).toContain(`the user that owns ${DEFAULT_STATE_DB_PATH}`)
      expect(outcome.message).toContain(SAME_USER_NEVER_REMOVE)
      expect(outcome.message).toContain(RUNBOOK_SECTION_POINTER)
      expect(outcome.message).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
      expect(outcome.message).not.toMatch(REINSTALL_ROW[1])
      expect(outcome.message).not.toMatch(/mismatched file/)
    }
  })

  test('ENOENT on state.db → silent pass (first-run case)', async () => {
    const stub = makeStubClient()
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      ...passingProbes,
      statSync: defaultStat, // throws ENOENT
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(true)
  })

  test('non-ENOENT stat error → ok=false, classLabel=ad-same-user-stat', async () => {
    const stub = makeStubClient()
    const eacces = (): { uid: number } => {
      const err: NodeJS.ErrnoException = new Error('EACCES')
      err.code = 'EACCES'
      throw err
    }
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      ...passingProbes,
      statSync: eacces,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe('ad-same-user-stat')
      expect(outcome.message).toContain('EACCES')
      // same-user-stat does NOT append the manual-skill-install block.
      expect(outcome.message).not.toContain('skills/install-cscb/SKILL.md')
    }
  })

  test('geteuid undefined → defensive warning + pass (no exit)', async () => {
    const stub = makeStubClient()
    const warnings: { classLabel: string; message: string }[] = []
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      ...passingProbes,
      statSync: (_p) => ({ uid: 7777 }),
      geteuid: () => undefined,
      recordStartupError: (classLabel: string, message: string) => {
        warnings.push({ classLabel, message })
      },
      exit: noopExit,
    })
    expect(outcome.ok).toBe(true)
    expect(warnings.find((w) => w.classLabel === 'ad-same-user-unenforced')).toBeDefined()
  })
})

// ---------------------------------------------------------------------------
// happy path
// ---------------------------------------------------------------------------

describe('happy path', () => {
  test('valid binary + ENOENT state.db → ok=true', async () => {
    const stub = makeStubClient()
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      ...passingProbes,
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.adVersion).toBe(CODEX_BOTS_VERSION)
    }
  })

  test('UID match on state.db → ok=true', async () => {
    const stub = makeStubClient()
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      ...passingProbes,
      statSync: (_p) => ({ uid: 1000 }),
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// API surface probes
// ---------------------------------------------------------------------------
//
// `Client.create()` confirms the AD binary meets its declared
// `min_binary_version`, but the shipped TS shim has historically lagged
// the binary — dropping methods
// (getPermission), dropping CLI flags (--request-token in buildDecide), and
// missing err_names from the catalog. Each silently breaks CSCB at click-
// handling time. The probes run 1 → 2 → 3 and short-circuit on first failure.
//
// All sub-cases below flow past the construct step, so each runStartupGate
// call must inject a successful createClient (via makeStubCreateClient)
// plus override the specific probe(s) under test. Same-user deps default to
// a passing config (geteuid=1000, statSync=ENOENT).

describe('API surface probes', () => {
  /** Stage the deps shared by every probe sub-case. The caller overrides the
   *  probe under test plus any additional knobs. */
  function probeRunDeps(stub: ReturnType<typeof makeStubClient>) {
    return {
      createClient: makeStubCreateClient({ client: stub }),
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    }
  }

  // -------------------------------------------------------------------------
  // Probe 1 — getPermission missing on the Client
  // -------------------------------------------------------------------------

  test('probeGetPermission returns false → ad-shim-missing-get-permission', async () => {
    const stub = makeStubClient()
    const outcome = await runStartupGate({
      ...probeRunDeps(stub),
      probeGetPermission: () => false,
      probeErrorCatalog: () => ({ ok: true }),
      probeDecideArgv: async () => ({ ok: true }),
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('api-surface')
      expect(outcome.classLabel).toBe('ad-shim-missing-get-permission')
      expect(outcome.message).toContain('getPermission')
      // The client-package remedy: check the package, see the runbook section.
      expect(outcome.message).toContain(CLIENT_PACKAGE_REMEDY)
      expect(outcome.message).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
      // ad-shim-* branches do NOT append the manual-skill-install block.
      expect(outcome.message).not.toContain('skills/install-cscb/SKILL.md')
    }
  })

  // -------------------------------------------------------------------------
  // Probe 2 — error catalog is missing required err_names (one missing name
  // through the pure check: the describe below)
  // -------------------------------------------------------------------------

  test('probeErrorCatalog reports every required name missing → message lists each', async () => {
    const stub = makeStubClient()
    const allMissing = [...REQUIRED_ERR_NAMES]
    const outcome = await runStartupGate({
      ...probeRunDeps(stub),
      probeGetPermission: () => true,
      probeErrorCatalog: () => ({ ok: false, missing: allMissing }),
      probeDecideArgv: async () => ({ ok: true }),
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SHIM_CATALOG_INCOMPLETE)
      for (const name of allMissing) {
        expect(outcome.message).toContain(name)
      }
    }
  })

  test('probeErrorCatalog fails → the names would arrive as ErrUnknownErrorName and be misclassified, not the base error; the client-package remedy ()', async () => {
    const outcome = await runStartupGate(makePassingGateDeps({ probeErrorCatalog: () => ({ ok: false, missing: [ERR_TMUX_KILL_FAILED_NAME] }) }))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('api-surface')
      expect(outcome.classLabel).toBe(AD_SHIM_CATALOG_INCOMPLETE)
      expect(outcome.message).toContain(ERR_TMUX_KILL_FAILED_NAME)
      expect(outcome.message).toContain(`arrive as ${ErrUnknownErrorName.name}`)
      expect(outcome.message).toContain('misclassified')
      expect(outcome.message).not.toMatch(new RegExp(`\\b${AgentDirectorError.name}\\b`))
      expect(outcome.message).toContain(CLIENT_PACKAGE_REMEDY)
      expect(outcome.message).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
    }
  })

  // -------------------------------------------------------------------------
  // Probe 3 — buildDecide drops --request-token
  // -------------------------------------------------------------------------

  test('probeDecideArgv reports drop → ad-shim-decide-drops-token', async () => {
    const stub = makeStubClient()
    const detail = "dist (node_modules/agent-director/dist/index.js) does not include the literal '--request-token'"
    const outcome = await runStartupGate({
      ...probeRunDeps(stub),
      probeGetPermission: () => true,
      probeErrorCatalog: () => ({ ok: true }),
      probeDecideArgv: async () => ({ ok: false, detail }),
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('api-surface')
      expect(outcome.classLabel).toBe('ad-shim-decide-drops-token')
      expect(outcome.message).toContain('--request-token')
      expect(outcome.message).toContain(detail)
      // The client-package remedy: check the package, see the runbook section.
      expect(outcome.message).toContain(CLIENT_PACKAGE_REMEDY)
      expect(outcome.message).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
      // ad-shim-* branches do NOT append the manual-skill-install block.
      expect(outcome.message).not.toContain('skills/install-cscb/SKILL.md')
    }
  })

  // -------------------------------------------------------------------------
  // Short-circuit ordering: probes run 1 → 2 → 3, stop at first failure
  // -------------------------------------------------------------------------

  test('probe-1 failure short-circuits before probes 2 and 3', async () => {
    const stub = makeStubClient()
    const calls: string[] = []
    const outcome = await runStartupGate({
      ...probeRunDeps(stub),
      probeGetPermission: () => {
        calls.push('p1')
        return false
      },
      probeErrorCatalog: () => {
        calls.push('p2')
        return { ok: true }
      },
      probeDecideArgv: async () => {
        calls.push('p3')
        return { ok: true }
      },
    })
    expect(outcome.ok).toBe(false)
    expect(calls).toEqual(['p1'])
  })

  test('probe-2 failure short-circuits before probe 3', async () => {
    const stub = makeStubClient()
    const calls: string[] = []
    const outcome = await runStartupGate({
      ...probeRunDeps(stub),
      probeGetPermission: () => {
        calls.push('p1')
        return true
      },
      probeErrorCatalog: () => {
        calls.push('p2')
        return { ok: false, missing: ['ErrInvalidFlags'] }
      },
      probeDecideArgv: async () => {
        calls.push('p3')
        return { ok: true }
      },
    })
    expect(outcome.ok).toBe(false)
    expect(calls).toEqual(['p1', 'p2'])
  })

  // -------------------------------------------------------------------------
  // Client cleanup: closeClient must be called exactly once on probe failure
  // -------------------------------------------------------------------------

  test('probe-1 failure closes client exactly once', async () => {
    const stub = makeStubClient()
    let closeCount = 0
    await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      closeClient: () => {
        closeCount += 1
      },
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
      probeGetPermission: () => false,
      probeErrorCatalog: () => ({ ok: true }),
      probeDecideArgv: async () => ({ ok: true }),
    })
    expect(closeCount).toBe(1)
  })

  test('probe-2 failure closes client exactly once', async () => {
    const stub = makeStubClient()
    let closeCount = 0
    await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      closeClient: () => {
        closeCount += 1
      },
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
      probeGetPermission: () => true,
      probeErrorCatalog: () => ({ ok: false, missing: ['ErrInvalidFlags'] }),
      probeDecideArgv: async () => ({ ok: true }),
    })
    expect(closeCount).toBe(1)
  })

  test('probe-3 failure closes client exactly once', async () => {
    const stub = makeStubClient()
    let closeCount = 0
    await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      closeClient: () => {
        closeCount += 1
      },
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
      probeGetPermission: () => true,
      probeErrorCatalog: () => ({ ok: true }),
      probeDecideArgv: async () => ({ ok: false, detail: 'flag missing' }),
    })
    expect(closeCount).toBe(1)
  })

  // -------------------------------------------------------------------------
  // Happy path: all three probes pass → flow continues to same-user step
  // -------------------------------------------------------------------------

  test('all three probes pass + ENOENT state.db → ok=true', async () => {
    const stub = makeStubClient()
    const outcome = await runStartupGate({
      ...probeRunDeps(stub),
      probeGetPermission: () => true,
      probeErrorCatalog: () => ({ ok: true }),
      probeDecideArgv: async () => ({ ok: true }),
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.adVersion).toBe(CODEX_BOTS_VERSION)
    }
  })

  // -------------------------------------------------------------------------
  // Production-default integration probe — regression lock for
  // -------------------------------------------------------------------------
  //
  // This test calls runStartupGate WITHOUT overriding probeDecideArgv, so the
  // production default reads node_modules/agent-director/dist/index.js and
  // greps for the literal '--request-token'. With the stale shipped shim
  // (0.6.0) buildDecide() drops the flag, so the grep misses and the gate
  // rejects. The skip-gate below mirrors the production probe exactly — read
  // the resolved dist file and look for the same literal. When the upstream
  // ships the fix, the literal appears, `shimDecideDropsToken()` returns
  // false, and the test self-disables. Using the same indicator as the
  // assertion (not a `Client.prototype` shape check) keeps the canary and the
  // assertion guaranteed to agree: any future release that fixes
  // `getPermission` but still drops `--request-token` will keep this test
  // active, preserving the regression-pin for the exact was filed
  // for.
  //
  // FAILS-BEFORE-FIX / PASSES-AFTER-FIX: this is the test that locks in the
  // regression. Removing it would silently re-allow CSCB to boot against a
  // stale shim.

  function shimDecideDropsToken(): boolean {
    try {
      const distPath = fileURLToPath(import.meta.resolve('agent-director'))
      const src = fs.readFileSync(distPath, 'utf-8')
      return !src.includes('--request-token')
    } catch {
      // If the dist file can't be resolved or read, we can't prove the shim
      // is stale — fail closed by skipping rather than asserting against a
      // missing file (would surface as a misleading test failure).
      return false
    }
  }

  test.skipIf(!shimDecideDropsToken())(
    'production-default probeDecideArgv rejects stale shipped shim (FAILS-BEFORE-FIX)',
    async () => {
      const stub = makeStubClient()
      const outcome = await runStartupGate({
        createClient: makeStubCreateClient({ client: stub }),
        statSync: defaultStat,
        geteuid: () => 1000,
        recordStartupError: noopRecord,
        exit: noopExit,
        // Bypass probes 1 + 2 so this test isolates the dist-file grep
        // against the real installed package. probeDecideArgv is the
        // PRODUCTION DEFAULT — no override.
        probeGetPermission: () => true,
        probeErrorCatalog: () => ({ ok: true }),
      })
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) {
        expect(outcome.phase).toBe('api-surface')
        expect(outcome.classLabel).toBe('ad-shim-decide-drops-token')
        expect(outcome.message).toContain('--request-token')
      }
    },
  )
})

// ---------------------------------------------------------------------------
// the error-catalogue check over supplied dist text
// ---------------------------------------------------------------------------
//
// The dist text is built here in the shape the shipped client has: a
// metadata array naming every error, then one class declaration per error.
// No case reads the installed client's dist or calls the production probe.
// The three Phase-1-only names are written out once, as the contract's
// requirement; every other value comes from `src/`.

/** The Phase-1-only names requires, as the contract writes them. */
const PHASE1_ONLY_CLASS_NAMES = ['ErrTmuxKillFailed', 'ErrTmuxUnresponsive', 'ErrTmuxSessionConflict']

/** The Phase-1-only names as `src/` exports them. */
const PHASE1_ONLY_NAMES = [ERR_TMUX_KILL_FAILED_NAME, ERR_TMUX_UNRESPONSIVE_NAME, ERR_TMUX_SESSION_CONFLICT_NAME]

/**
 * Dist text declaring a class for every required name except `undeclared`.
 * With `metadata`, a metadata entry names every required name, declared or
 * not.
 */
function distText(undeclared: readonly string[] = [], { metadata = false } = {}): string {
  const entries = metadata ? REQUIRED_ERR_NAMES.map((name) => `  { name: "${name}", exitCode: 1 },`) : []
  const classes = REQUIRED_ERR_NAMES
    .filter((name) => !undeclared.includes(name))
    .map((name) => `class ${name} extends AgentDirectorError {\n}`)
  return ['const ERROR_CATALOG = [', ...entries, '];', ...classes].join('\n')
}

describe('checkErrorCatalog over supplied dist text', () => {
  test('the required names include the contract\'s three Phase-1-only names, as src/ exports them', () => {
    expect(PHASE1_ONLY_NAMES).toEqual(PHASE1_ONLY_CLASS_NAMES)
    expect<readonly string[]>(PHASE1_ONLY_ERR_NAMES).toEqual(PHASE1_ONLY_CLASS_NAMES)
    expect(REQUIRED_ERR_NAMES).toEqual(expect.arrayContaining(PHASE1_ONLY_CLASS_NAMES))
  })

  test.each([false, true])('every required name declared (metadata entries: %p) → ok', (metadata) => {
    expect(checkErrorCatalog(distText([], { metadata }))).toEqual({ ok: true })
  })

  test.each([...REQUIRED_ERR_NAMES])('%s left out → not ok, missing exactly it', (name) => {
    expect(checkErrorCatalog(distText([name]))).toEqual({ ok: false, missing: [name] })
  })

  test.each(PHASE1_ONLY_NAMES)('%s named only in a metadata entry → counts as missing', (name) => {
    const text = distText([name], { metadata: true })
    expect(text).toContain(name)
    expect(checkErrorCatalog(text)).toEqual({ ok: false, missing: [name] })
  })

  test('all three Phase-1-only names left out → all three listed', () => {
    expect(checkErrorCatalog(distText(PHASE1_ONLY_NAMES, { metadata: true }))).toEqual({
      ok: false,
      missing: PHASE1_ONLY_NAMES,
    })
  })

  test('a probe built from the check over text lacking a Phase-1-only name fails the gate at api-surface', async () => {
    const outcome = await runStartupGate(makePassingGateDeps({
      probeErrorCatalog: () => checkErrorCatalog(distText([ERR_TMUX_SESSION_CONFLICT_NAME], { metadata: true })),
    }))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('api-surface')
      expect(outcome.classLabel).toBe(AD_SHIM_CATALOG_INCOMPLETE)
      expect(outcome.refusalKind).toBe(REFUSAL_KIND_OTHER)
      expect(outcome.message).toContain(ERR_TMUX_SESSION_CONFLICT_NAME)
      expect(outcome.message).toContain(CLIENT_PACKAGE_REMEDY)
      // ad-shim-* branches do NOT append the manual-skill-install block.
      expect(outcome.message).not.toContain(renderInstallSkillInstructions())
    }
  })
})

// ---------------------------------------------------------------------------
// system-install discovery typed-error branches
// ---------------------------------------------------------------------------
//
// `Client.create()` (production) / `makeStubCreateClient(...)` (tests) is the
// async factory that surfaces the client's three system-install typed
// errors: ErrSystemInstallNotFound (no binary on PATH or in standard install
// path), ErrSystemInstallTooOld (detected binary below the client's minimum), and
// ErrSystemInstallUnreachable (binary exists but cannot be invoked
// successfully — eight reason values). Each must surface as its own
// classLabel on the construct phase so the startup-errors.log entry tells the
// operator exactly which install action to take.

describe('system-install typed-error branches', () => {
  test(`ErrSystemInstallNotFound → ${AD_SYSTEM_INSTALL_NOT_FOUND}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallNotFound() }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('construct')
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_NOT_FOUND)
      expect(outcome.message).toContain('agent-director')
      // The runbook section, whose step 1 checks agent-director's version as
      // the workers' user in the bot server's launcher environment; not the
      // publishing-host block, and no install advice (final-review fix #4).
      expect(outcome.message).toContain(RUNBOOK_SECTION_POINTER)
      expect(outcome.message).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
      expect(outcome.message).toContain('step 1')
      expect(outcome.message).toContain("workers' user")
      expect(outcome.message).not.toContain(PUBLISHING_HOST_BLOCK_POINTER)
      expect(outcome.message).not.toContain(PUBLISHING_HOST_BLOCK_HEADING)
      const rest = withoutAllowedSpans(outcome.message)
      expect([...UPGRADE_FORMS, ...INSTALL_OR_REMOVAL_FORMS].filter(([, pattern]) => pattern.test(rest)).map(([label]) => label)).toEqual([])
      // appends the manual-skill-install instructions block.
      expect(outcome.message).toContain('skills/install-cscb/SKILL.md')
    }
  })

  // ErrSystemInstallTooOld's label, phase and message are covered in the
  // floor matrix and the refusal-message cases below.

  // ErrSystemInstallUnreachable: one test per reason value. The 8 reasons are
  // the full closed-with-escape-design enum from AD's UnreachableReason type;
  // each is a distinct failure signature that translates directly into the
  // operator-facing remediation step.

  test(`ErrSystemInstallUnreachable reason='not-executable' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('not-executable') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('not-executable')
      // The remedy: the install-cscb skill and the runbook section, no re-install (-gate note).
      expect(outcome.message).toContain('Diagnose with the install-cscb skill')
      expect(outcome.message).toContain(RUNBOOK_SECTION_POINTER)
      expect(outcome.message).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
      expect(outcome.message).not.toMatch(REINSTALL_ROW[1])
      // appends the manual-skill-install instructions block.
      expect(outcome.message).toContain('skills/install-cscb/SKILL.md')
    }
  })

  test(`ErrSystemInstallUnreachable reason='not-a-regular-file' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('not-a-regular-file') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('not-a-regular-file')
    }
  })

  test(`ErrSystemInstallUnreachable reason='probe-timeout' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('probe-timeout') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('probe-timeout')
    }
  })

  test(`ErrSystemInstallUnreachable reason='probe-nonzero-exit' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('probe-nonzero-exit') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('probe-nonzero-exit')
    }
  })

  test(`ErrSystemInstallUnreachable reason='probe-killed-by-signal' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('probe-killed-by-signal') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('probe-killed-by-signal')
    }
  })

  test(`ErrSystemInstallUnreachable reason='unparseable-version' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('unparseable-version') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('unparseable-version')
    }
  })

  test(`ErrSystemInstallUnreachable reason='spawn-failed' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('spawn-failed') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('spawn-failed')
    }
  })

  test(`ErrSystemInstallUnreachable reason='other' → ${AD_SYSTEM_INSTALL_UNREACHABLE}`, async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallUnreachable('other') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_UNREACHABLE)
      expect(outcome.message).toContain('other')
    }
  })
})

// ---------------------------------------------------------------------------
// async createClient injection seam
// ---------------------------------------------------------------------------
//
// The startup gate calls `await d.createClient(opts)` exactly once and (on
// success) installs the resolved Client into the agent-director-client
// singleton via `setClient(client)`. These tests pin three contracts: the
// factory is awaited exactly once, the resulting Client is installed into the
// module-level singleton (identity-equal to `getClient()`), and the success
// arm's `outcome.adVersion` is sourced directly from `client.binaryVersion`.
// The final test pins the catch-all path for an unknown (non-typed) error.

describe('async createClient injection', () => {
  beforeEach(() => {
    // Each test installs (or fails to install) its own Client into the
    // module-level singleton; reset between tests so identity-equality
    // assertions cannot leak across test boundaries.
    resetClientForTests()
  })

  test('createClient is awaited exactly once on success', async () => {
    const stub = makeStubClient()
    const calls: object[] = []
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub, calls }),
      ...passingProbes,
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(true)
    expect(calls.length).toBe(1)
  })

  test('stub Client is installed into singleton post-createClient', async () => {
    // Tag the stub with a sentinel field so we can prove identity-equality
    // against whatever getClient() returns post-gate. The structural-typed
    // StubClient permits extra fields at the use site.
    const stub = makeStubClient()
    const taggedStub = stub as typeof stub & { __sentinel: 'unique' }
    taggedStub.__sentinel = 'unique'
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: taggedStub }),
      ...passingProbes,
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(true)
    // getClient() returns the installed singleton (typed Client); the cast is
    // safe because the gate hands the same object reference to setClient(...).
    expect(getClient() as unknown).toBe(taggedStub)
  })

  test('success-arm adVersion sourced from client.binaryVersion', async () => {
    // A later release than the floor's candidate, so the pass-through value
    // differs from the stub's default.
    const stub = makeStubClient({ binaryVersion: LATER_RELEASE })
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ client: stub }),
      ...passingProbes,
      statSync: defaultStat,
      geteuid: () => 1000,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.adVersion).toBe(LATER_RELEASE)
    }
  })

  test('unknown (non-typed) error type → classLabel=ad-client-construct', async () => {
    const outcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: new Error('boom') }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('construct')
      expect(outcome.classLabel).toBe('ad-client-construct')
      expect(outcome.message).toContain('boom')
    }
  })

  // the CLI's client carries the call timeout through
  // the gate's option; the server's gate passes none (the client's default).
  test.each(CALL_TIMEOUTS_MS)('callTimeoutMs %d reaches the one create call; without it the options have no callTimeoutMs key and are otherwise the same', async (ms) => {
    const withCalls: RecordedClientOptions = []
    const withoutCalls: RecordedClientOptions = []
    const withOutcome = await runStartupGate(
      makePassingGateDeps({ createClient: makeStubCreateClient({ calls: withCalls }) }),
      { callTimeoutMs: ms },
    )
    const withoutOutcome = await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ calls: withoutCalls }) }))
    expect(withOutcome.ok).toBe(true)
    expect(withoutOutcome.ok).toBe(true)
    expect(withCalls.length).toBe(1)
    expect(withoutCalls.length).toBe(1)
    expect(withCalls[0]!.callTimeoutMs).toBe(ms)
    expect(Object.hasOwn(withoutCalls[0]!, 'callTimeoutMs')).toBe(false)
    expect(optionsBesideCallTimeout(withCalls[0]!)).toEqual(optionsBesideCallTimeout(withoutCalls[0]!))
    expect(withoutCalls[0]!.storePath).toBe(DEFAULT_STORE_PATH)
    expect(withoutCalls[0]!.logger).toBeDefined()
  })
})

// ---------------------------------------------------------------------------
// component non-TTY behavior is identical to TTY behavior
// ---------------------------------------------------------------------------
//
// The gate does NOT branch on `process.stdin.isTTY` (there is no readline
// anywhere in the startup path). This test pins that invariant: forcing
// isTTY=false and running a known-failing scenario yields the exact same
// outcome.message and outcome.classLabel as the interactive (default) case.
// Any future change that adds a TTY-conditional branch (e.g. interactive
// prompts) would fail this test and force an explicit design decision.

describe('/ section non-TTY behavior identical to TTY', () => {
  test('failure outcome identical with process.stdin.isTTY=false', async () => {
    // Interactive (TTY=true) reference run.
    const interactiveOutcome = await runStartupGate({
      createClient: makeStubCreateClient({ error: errSystemInstallNotFound() }),
      statSync: defaultStat,
      recordStartupError: noopRecord,
      exit: noopExit,
    })

    // Force non-TTY for the second run.
    const originalIsTTY = process.stdin.isTTY
    try {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: false,
        configurable: true,
        writable: true,
      })
      const nonTtyOutcome = await runStartupGate({
        createClient: makeStubCreateClient({ error: errSystemInstallNotFound() }),
        statSync: defaultStat,
        recordStartupError: noopRecord,
        exit: noopExit,
      })

      expect(nonTtyOutcome.ok).toBe(false)
      expect(interactiveOutcome.ok).toBe(false)
      if (!nonTtyOutcome.ok && !interactiveOutcome.ok) {
        expect(nonTtyOutcome.classLabel).toBe(interactiveOutcome.classLabel)
        expect(nonTtyOutcome.message).toBe(interactiveOutcome.message)
      }
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: originalIsTTY,
        configurable: true,
        writable: true,
      })
    }
  })
})

// ---------------------------------------------------------------------------
// CSCB's Phase 1 floor in runStartupGate
// ---------------------------------------------------------------------------
//
// The floor runs after construction, on the client's `binaryVersion`, and
// before the client is installed as the singleton. The client's own too-old
// refusal and its unparseable-version refusal stay construction failures with
// their own labels and kinds.

describe('Phase 1 floor in runStartupGate', () => {
  beforeEach(() => {
    resetClientForTests()
  })

  test.each([
    {
      name: 'DEFENSIVE injected old client passes construction, fails the floor',
      createClient: clientAt(OLD_AD_VERSION),
      phase: 'version',
      classLabel: AD_BELOW_PHASE1_FLOOR,
      refusalKind: REFUSAL_KIND_BELOW_PHASE1_FLOOR,
      named: [OLD_AD_VERSION, PHASE1_FLOOR_VERSION],
    },
    {
      name: 'DEV_PLACEHOLDER_VERSION is refused by CSCB\'s own comparison',
      createClient: clientAt(DEV_PLACEHOLDER_VERSION),
      phase: 'version',
      classLabel: AD_BELOW_PHASE1_FLOOR,
      refusalKind: REFUSAL_KIND_BELOW_PHASE1_FLOOR,
      named: [DEV_PLACEHOLDER_VERSION, PHASE1_FLOOR_VERSION],
    },
    {
      name: 'native old release refusal before CSCB floor',
      createClient: makeStubCreateClient({ error: errSystemInstallTooOld(OLD_AD_VERSION, CLIENT_MIN_VERSION) }),
      phase: 'construct',
      classLabel: AD_SYSTEM_INSTALL_TOO_OLD,
      refusalKind: REFUSAL_KIND_CLIENT_TOO_OLD,
      named: [OLD_AD_VERSION, CLIENT_MIN_VERSION, PHASE1_FLOOR_VERSION],
    },
    {
      name: 'the client\'s unparseable-version refusal (DEV_UNPARSEABLE_VERSION)',
      createClient: makeStubCreateClient({
        error: errSystemInstallUnreachable('unparseable-version', DEV_UNPARSEABLE_VERSION),
      }),
      phase: 'construct',
      classLabel: AD_SYSTEM_INSTALL_UNREACHABLE,
      refusalKind: REFUSAL_KIND_OTHER,
      named: ['unparseable-version'],
    },
  ])('$name → label and refusal kind', async ({ createClient, phase, classLabel, refusalKind, named }) => {
    const outcome = await runStartupGate(makePassingGateDeps({ createClient }))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe(phase)
      expect(outcome.classLabel).toBe(classLabel)
      expect(outcome.refusalKind).toBe(refusalKind)
      for (const text of named) {
        expect(outcome.message).toContain(text)
      }
    }
  })

  test('Codex Bots floor passes CSCB comparison and adVersion equals it', async () => {
    const outcome = await runStartupGate(makePassingGateDeps({ createClient: clientAt(CODEX_BOTS_VERSION) }))
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.adVersion).toBe(CODEX_BOTS_VERSION)
    }
  })

  test('floor refusal: no probe, no stat, closeClient once, no singleton installed', async () => {
    const stub = makeStubClient({ binaryVersion: DEV_PLACEHOLDER_VERSION })
    const calls: string[] = []
    const closed: unknown[] = []
    const outcome = await runStartupGate(makePassingGateDeps({
      createClient: makeStubCreateClient({ client: stub }),
      closeClient: (client) => { closed.push(client) },
      probeGetPermission: () => { calls.push('p1'); return true },
      probeErrorCatalog: () => { calls.push('p2'); return { ok: true } },
      probeDecideArgv: async () => { calls.push('p3'); return { ok: true } },
      statSync: () => { calls.push('stat'); return defaultStat() },
    }))
    expect(outcome.ok).toBe(false)
    expect(calls).toEqual([])
    expect(closed).toEqual([stub])
    expect(() => getClient()).toThrow()
  })

  test('the floor reads binaryVersion, never version()', async () => {
    const versionCalls: NonNullable<StubClientOptions['versionCalls']> = []
    const stub = makeStubClient({
      binaryVersion: DEV_PLACEHOLDER_VERSION,
      versionResult: cannedVersion(PHASE1_RC_VERSION),
      versionCalls,
    })
    const outcome = await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ client: stub }) }))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.refusalKind).toBe(REFUSAL_KIND_BELOW_PHASE1_FLOOR)
    }
    expect(versionCalls).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// the two version refusal messages
// ---------------------------------------------------------------------------
//
// Both name the switch-over runbook section by its title and carry none of
// the shared upgrade forms (tests/test-helpers/upgrade-forms.ts): no
// instruction to upgrade agent-director and no upgrade or install command.
// Both name the Phase 1 floor; the too-old message also names the client's
// required version. The too-old message keeps the install-skill block; the
// floor message has none. Each binary path is a non-default value, so the message shows it is
// passed through. The startup gate's message is the startup form: it never
// carries the runtime re-check phrase. `outcome.message` is
// the text runAgentDirectorStartupGate records unchanged.

describe('version refusal messages', () => {
  beforeEach(() => {
    resetClientForTests()
  })

  const binaryPath = join(tmpdir(), 'cscb-dependency-check', 'agent-director')
  const floorStub = makeStubClient({ binaryVersion: DEV_PLACEHOLDER_VERSION, binaryPath })
  const tooOld = errSystemInstallTooOld(STALE_VERSION, CLIENT_MIN_VERSION, binaryPath)

  test.each([
    {
      name: AD_BELOW_PHASE1_FLOOR,
      createClient: makeStubCreateClient({ client: floorStub }),
      named: [floorStub.binaryVersion, PHASE1_FLOOR_VERSION, floorStub.binaryPath],
      carriesSkillBlock: false,
    },
    {
      name: AD_SYSTEM_INSTALL_TOO_OLD,
      createClient: makeStubCreateClient({ error: tooOld }),
      named: [tooOld.actualVersion, tooOld.requiredVersion, PHASE1_FLOOR_VERSION, tooOld.binaryPath],
      carriesSkillBlock: true,
    },
  ])('$name names the runbook section, the versions (incl. the Phase 1 floor) and the path, and no upgrade form or runtime re-check phrase', async ({ name, createClient, named, carriesSkillBlock }) => {
    const outcome = await runStartupGate(makePassingGateDeps({ createClient }))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(name)
      expect(outcome.message).toContain(PHASE1_RUNBOOK_SECTION_TITLE)
      for (const [, pattern] of UPGRADE_FORMS) expect(flat(outcome.message)).not.toMatch(pattern)
      for (const text of named) {
        expect(outcome.message).toContain(text)
      }
      if (carriesSkillBlock) {
        expect(outcome.message).toContain(renderInstallSkillInstructions())
      } else {
        expect(outcome.message).not.toContain(renderInstallSkillInstructions())
      }
      expect(outcome.message).not.toContain(RUNTIME_RECHECK_PHRASE)
    }
  })
})

// ---------------------------------------------------------------------------
// every other failure carries refusal kind `other`
// ---------------------------------------------------------------------------

/** A stat failing with EACCES: the same-user check cannot read the file. */
const eacces = (): { uid: number } => {
  const err: NodeJS.ErrnoException = new Error('EACCES')
  err.code = 'EACCES'
  throw err
}

/** Every failure branch but the two version refusals: its class label and the seams that reach it. */
const OTHER_FAILURE_BRANCHES: ReadonlyArray<[classLabel: string, overrides: Partial<StartupGateDeps>]> = [
  ['ad-bun-version-too-old', { createClient: makeStubCreateClient({ error: errBunVersionTooOld() }) }],
  [AD_SYSTEM_INSTALL_NOT_FOUND, { createClient: makeStubCreateClient({ error: errSystemInstallNotFound() }) }],
  [AD_SYSTEM_INSTALL_UNREACHABLE, { createClient: makeStubCreateClient({ error: errSystemInstallUnreachable() }) }],
  ['ad-client-construct', { createClient: makeStubCreateClient({ error: new Error('boom') }) }],
  ['ad-shim-missing-get-permission', { probeGetPermission: () => false }],
  [AD_SHIM_CATALOG_INCOMPLETE, { probeErrorCatalog: () => ({ ok: false, missing: ['ErrInvalidFlags'] }) }],
  ['ad-shim-decide-drops-token', { probeDecideArgv: async () => ({ ok: false, detail: 'flag missing' }) }],
  ['ad-same-user', { statSync: () => ({ uid: 7777 }) }],
  ['ad-same-user-stat', { statSync: eacces }],
]

describe('refusal kind of every other failure branch', () => {
  beforeEach(() => {
    resetClientForTests()
  })

  test.each(OTHER_FAILURE_BRANCHES)('%s → refusal kind other', async (classLabel, overrides) => {
    const outcome = await runStartupGate(makePassingGateDeps(overrides))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(classLabel)
      expect(outcome.refusalKind).toBe(REFUSAL_KIND_OTHER)
    }
  })
})

// ---------------------------------------------------------------------------
// no message advises upgrading, re-installing or
// installing agent-director, or removing a file (-gate and design notes)
// ---------------------------------------------------------------------------

/** `text` with each `ALLOWED_SPANS` span removed, whitespace collapsed. */
function withoutAllowedSpans(text: string): string {
  return ALLOWED_SPANS.reduce((rest, [, span]) => rest.replace(span, ''), flat(text))
}

describe('every message the gate builds names no upgrade, re-install, install or removal', () => {
  beforeEach(() => {
    resetClientForTests()
  })

  /** Every failure branch, the two version refusals and every unreachable reason included. */
  const SWEEP: ReadonlyArray<[name: string, overrides: Partial<StartupGateDeps>]> = [
    ...OTHER_FAILURE_BRANCHES,
    [AD_BELOW_PHASE1_FLOOR, { createClient: clientAt(DEV_PLACEHOLDER_VERSION) }],
    [AD_BELOW_AGENT_DELIVERY_FLOOR, { createClient: clientAt(PRE_AGENT_DELIVERY_AD_VERSION) }],
    [AD_SYSTEM_INSTALL_TOO_OLD, { createClient: makeStubCreateClient({ error: errSystemInstallTooOld(STALE_VERSION, CLIENT_MIN_VERSION) }) }],
    ...UNREACHABLE_REASONS.map((reason): [string, Partial<StartupGateDeps>] => [
      `${AD_SYSTEM_INSTALL_UNREACHABLE} ${reason}`,
      { createClient: makeStubCreateClient({ error: errSystemInstallUnreachable(reason) }) },
    ]),
  ]

  test.each(SWEEP)('%s: no UPGRADE_FORMS or INSTALL_OR_REMOVAL_FORMS row, once the allowed spans are removed', async (_name, overrides) => {
    const outcome = await runStartupGate(makePassingGateDeps(overrides))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      const stripped = withoutAllowedSpans(outcome.message)
      const text = outcome.classLabel === AD_BELOW_AGENT_DELIVERY_FLOOR ? withoutAgentDeliveryRunbookSpan(stripped) : stripped
      const hits = [...UPGRADE_FORMS, ...INSTALL_OR_REMOVAL_FORMS].filter(([, pattern]) => pattern.test(text)).map(([label]) => label)
      expect(hits).toEqual([])
      expect(text).not.toContain('@latest')
    }
  })

  test('the same-user-unenforced warning names no forbidden form', async () => {
    const warnings: string[] = []
    const outcome = await runStartupGate(
      makePassingGateDeps({ geteuid: () => undefined, recordStartupError: (_label: string, message: string) => { warnings.push(message) } }),
    )
    expect(outcome.ok).toBe(true)
    expect(warnings).toHaveLength(1)
    const text = withoutAllowedSpans(warnings[0]!)
    expect([...UPGRADE_FORMS, ...INSTALL_OR_REMOVAL_FORMS].filter(([, pattern]) => pattern.test(text)).map(([label]) => label)).toEqual([])
  })

  test.each(ALLOWED_SPANS)('each allowed span is in the message it allows (%s), so none is stale', async (_reason, span) => {
    const texts: string[] = []
    for (const [, overrides] of OTHER_FAILURE_BRANCHES) {
      const outcome = await runStartupGate(makePassingGateDeps(overrides))
      if (!outcome.ok) texts.push(flat(outcome.message))
    }
    expect(texts.filter((text) => new RegExp(span.source, span.flags.replace('g', '')).test(text))).toHaveLength(1)
  })

  test.each([
    ['the old unreachable remedy', 'Diagnose with the install-cscb skill or re-install agent-director.'],
    ['the old same-user remedy', 'Re-install agent-director as the correct user or remove the mismatched file.'],
    ['the old shim remedy', "Run: reinstall a matching 'agent-director' version (confirm the resolved package ships getPermission)."],
    ['the old not-found remedy', 'Install agent-director (system-wide) and retry.'],
    ['a removal next to the allowed span', `${SAME_USER_NEVER_REMOVE}; else delete it.`],
  ])('self-check: the sweep flags %s', (_name, text) => {
    const rest = withoutAllowedSpans(text)
    expect([...UPGRADE_FORMS, ...INSTALL_OR_REMOVAL_FORMS].some(([, pattern]) => pattern.test(rest))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// the floor-exempt option
// ---------------------------------------------------------------------------

describe('skipPhase1Floor option', () => {
  beforeEach(() => {
    resetClientForTests()
  })

  test.each([DEV_PLACEHOLDER_VERSION, PRE_AGENT_DELIVERY_AD_VERSION])('with the option set, %s passes', async (version) => {
    const outcome = await runStartupGate(makePassingGateDeps({ createClient: clientAt(version) }), { skipPhase1Floor: true })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.adVersion).toBe(version)
    }
  })

  test('with the option set, the client\'s too-old refusal still fails with client-too-old', async () => {
    const outcome = await runStartupGate(
      makePassingGateDeps({ createClient: makeStubCreateClient({ error: errSystemInstallTooOld(STALE_VERSION, CLIENT_MIN_VERSION) }) }),
      { skipPhase1Floor: true },
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe(AD_SYSTEM_INSTALL_TOO_OLD)
      expect(outcome.refusalKind).toBe(REFUSAL_KIND_CLIENT_TOO_OLD)
    }
  })

  test('with the option set, a probe failure still fails', async () => {
    const outcome = await runStartupGate(
      makePassingGateDeps({ createClient: clientAt(DEV_PLACEHOLDER_VERSION), probeGetPermission: () => false }),
      { skipPhase1Floor: true },
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.classLabel).toBe('ad-shim-missing-get-permission')
      expect(outcome.refusalKind).toBe(REFUSAL_KIND_OTHER)
    }
  })

  test.each([
    ['no options', undefined],
    ['empty options', {}],
    ['skipPhase1Floor false', { skipPhase1Floor: false }],
  ])('without the option (%s) the floor applies', async (_label, options) => {
    const outcome = await runStartupGate(makePassingGateDeps({ createClient: clientAt(DEV_PLACEHOLDER_VERSION) }), options)
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.refusalKind).toBe(REFUSAL_KIND_BELOW_PHASE1_FLOOR)
    }
  })
})

// ---------------------------------------------------------------------------
// runAgentDirectorStartupGate records and exits
// ---------------------------------------------------------------------------
//
// The wrapper always runs the floor. The exit hook throws to stop control,
// as production's `process.exit` does.

describe('runAgentDirectorStartupGate', () => {
  class ExitCalled extends Error {
    constructor(readonly code: number) {
      super(`exit(${code})`)
    }
  }

  let records: { classLabel: string; message: string }[]
  let exits: number[]
  let tempDirs: string[]

  beforeEach(() => {
    resetClientForTests()
    records = []
    exits = []
    tempDirs = []
  })

  afterEach(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  })

  const capture: Pick<StartupGateDeps, 'recordStartupError' | 'exit'> = {
    recordStartupError: (classLabel: string, message: string) => { records.push({ classLabel, message }) },
    exit: (code: number) => {
      exits.push(code)
      throw new ExitCalled(code)
    },
  }

  test.each(['1.3.12', '1.4.0'])('CSCB Bun %s refuses before constructing an AD client', async bunVersion => {
    let constructions = 0
    expect(await expectRejection(runAgentDirectorStartupGate(makePassingGateDeps({
      bunVersion,
      createClient: async () => { constructions++; return makeStubClient({ binaryVersion: CODEX_BOTS_VERSION }) },
      ...capture,
    })))).toBeInstanceOf(ExitCalled)
    expect(constructions).toBe(0)
    expect(exits).toEqual([1])
    expect(records).toEqual([{ classLabel: CSCB_BUN_VERSION_TOO_OLD, message: cscbBunTooOldMessage(bunVersion) }])
  })

  test.each(['1.4.1', '1.4.4'])('CSCB Bun %s preserves the passing AD startup gate', async bunVersion => {
    let constructions = 0
    const client = makeStubClient({ binaryVersion: CODEX_BOTS_VERSION })
    const result = await runAgentDirectorStartupGate(makePassingGateDeps({
      bunVersion, createClient: async () => { constructions++; return client }, ...capture,
    }))
    expect(result).toEqual({ client, adVersion: CODEX_BOTS_VERSION })
    expect(constructions).toBe(1)
    expect(records).toEqual([])
    expect(exits).toEqual([])
  })

  test('DEV_PLACEHOLDER_VERSION → one record naming the floor label and both versions, one non-zero exit', async () => {
    expect(await expectRejection(runAgentDirectorStartupGate(makePassingGateDeps({ createClient: clientAt(DEV_PLACEHOLDER_VERSION), ...capture })))).toBeInstanceOf(ExitCalled)
    expect(records.length).toBe(1)
    expect(records[0]!.classLabel).toBe(AD_BELOW_PHASE1_FLOOR)
    expect(records[0]!.message).toContain(DEV_PLACEHOLDER_VERSION)
    expect(records[0]!.message).toContain(PHASE1_FLOOR_VERSION)
    expect(exits.length).toBe(1)
    expect(exits[0]).not.toBe(0)
  })

  test('client too old → one record with the too-old label', async () => {
    expect(await expectRejection(runAgentDirectorStartupGate(makePassingGateDeps({
        createClient: makeStubCreateClient({ error: errSystemInstallTooOld(STALE_VERSION, CLIENT_MIN_VERSION) }),
        ...capture,
      })))).toBeInstanceOf(ExitCalled)
    expect(records.map((r) => r.classLabel)).toEqual([AD_SYSTEM_INSTALL_TOO_OLD])
    expect(exits.length).toBe(1)
  })

  test.each([...REQUIRED_ERR_NAMES])('dist text lacking %s → one catalogue record naming it, one non-zero exit', async (name) => {
    expect(await expectRejection(runAgentDirectorStartupGate(makePassingGateDeps({
        probeErrorCatalog: () => checkErrorCatalog(distText([name], { metadata: true })),
        ...capture,
      })))).toBeInstanceOf(ExitCalled)
    expect(records.map((r) => r.classLabel)).toEqual([AD_SHIM_CATALOG_INCOMPLETE])
    expect(records[0]!.message).toContain(name)
    expect(exits.length).toBe(1)
    expect(exits[0]).not.toBe(0)
  })

  test('Codex Bots floor → no record, no exit', async () => {
    const result = await runAgentDirectorStartupGate(makePassingGateDeps({ createClient: clientAt(CODEX_BOTS_VERSION), ...capture }))
    expect(result.adVersion).toBe(CODEX_BOTS_VERSION)
    expect(records).toEqual([])
    expect(exits).toEqual([])
  })

  test('real recordStartupError writes one startup-errors.log entry with the floor label and both versions', async () => {
    const logDir = fs.mkdtempSync(join(tmpdir(), 'cscb-dependency-check-'))
    tempDirs.push(logDir)
    expect(await expectRejection(runAgentDirectorStartupGate(makePassingGateDeps({
        createClient: clientAt(DEV_PLACEHOLDER_VERSION),
        recordStartupError: (classLabel, message) => recordStartupError(classLabel, message, undefined, { logDir }),
        exit: capture.exit,
      })))).toBeInstanceOf(ExitCalled)
    const lines = fs.readFileSync(join(logDir, 'startup-errors.log'), 'utf-8').split('\n').filter((l) => l.length > 0)
    expect(lines.length).toBe(1)
    expect(lines[0]).toContain(`[${AD_BELOW_PHASE1_FLOOR}]`)
    expect(lines[0]).toContain(DEV_PLACEHOLDER_VERSION)
    expect(lines[0]).toContain(PHASE1_FLOOR_VERSION)
  })
})

// ---------------------------------------------------------------------------
// the server's persona client
// ---------------------------------------------------------------------------
//
// The server's gate builds its client before the configuration is read, so
// it has the client's default call timeout. Once the start has resolved its
// configuration, `buildPersonaClient` builds a second client with the
// configured value through the gate's own construction and Phase 1 floor
// (no API-surface probe, no same-user stat), installs it as the singleton and
// closes the gate's client once. Each case first runs the real gate over a
// close-counting stub, then the builder over a different stub, so a closed
// client is never reinstalled.

describe('buildPersonaClient and buildPersonaClientOrExit', () => {
  class ExitCalled extends Error {
    constructor(readonly code: number) {
      super(`exit(${code})`)
    }
  }

  let gate: CloseCountingStubClient
  let gateCalls: RecordedClientOptions
  let steps: string[]
  let closedBySeam: unknown[]
  let records: { classLabel: string; message: string }[]
  let exits: number[]

  beforeEach(async () => {
    resetClientForTests()
    gate = makeCloseCountingStubClient()
    gateCalls = []
    steps = []
    closedBySeam = []
    records = []
    exits = []
    const outcome = await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ client: gate.client, calls: gateCalls }) }))
    expect(outcome.ok).toBe(true)
    expect(getClient() as unknown).toBe(gate.client)
  })

  afterEach(() => {
    resetClientForTests()
  })

  /**
   * The builder's deps: `createClient` plus recording seams. The probes and
   * the stat are not the builder's seams; they are passed anyway (as a
   * non-literal, so the type allows it) so a builder that reached them
   * would record the step.
   */
  function personaDeps(createClient: StartupGateDeps['createClient']): Partial<StartupGateDeps> {
    const deps: Partial<StartupGateDeps> = {
      createClient,
      closeClient: (client) => { closedBySeam.push(client) },
      probeGetPermission: () => { steps.push('probe-get-permission'); return true },
      probeErrorCatalog: () => { steps.push('probe-error-catalog'); return { ok: true } },
      probeDecideArgv: async () => { steps.push('probe-decide-argv'); return { ok: true } },
      statSync: (path) => { steps.push(`stat ${path}`); return defaultStat() },
      geteuid: () => { steps.push('geteuid'); return 1000 },
      recordStartupError: (classLabel: string, message: string) => { records.push({ classLabel, message }) },
      exit: (code: number) => {
        exits.push(code)
        throw new ExitCalled(code)
      },
    }
    return deps
  }

  test.each(CALL_TIMEOUTS_MS)('callTimeoutMs %d: built with it, installed, the gate\'s client closed once, no probe and no stat', async (ms) => {
    const persona = makeCloseCountingStubClient({ binaryVersion: LATER_RELEASE })
    const calls: RecordedClientOptions = []
    const outcome = await buildPersonaClient(ms, personaDeps(makeStubCreateClient({ client: persona.client, calls })))
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.client).toBe(persona.client)
      expect(outcome.adVersion).toBe(LATER_RELEASE)
    }
    expect(calls.length).toBe(1)
    expect(calls[0]!.callTimeoutMs).toBe(ms)
    expect(optionsBesideCallTimeout(calls[0]!)).toEqual(optionsBesideCallTimeout(gateCalls[0]!))
    expect(getClient() as unknown).toBe(persona.client)
    expect(gate.closes()).toBe(1)
    expect(persona.closes()).toBe(0)
    expect(closedBySeam).toEqual([])
    expect(steps).toEqual([])
  })

  test.each([
    { name: 'DEFENSIVE injected old client', version: OLD_AD_VERSION },
    { name: 'DEV_PLACEHOLDER_VERSION', version: DEV_PLACEHOLDER_VERSION },
  ])('$name: the gate\'s floor refusal; the built client closed once, nothing installed, the gate\'s client kept open', async ({ version }) => {
    const persona = makeCloseCountingStubClient({ binaryVersion: version })
    const outcome = await buildPersonaClient(
      DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
      personaDeps(makeStubCreateClient({ client: persona.client })),
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('version')
      expect(outcome.classLabel).toBe(AD_BELOW_PHASE1_FLOOR)
      expect(outcome.refusalKind).toBe(REFUSAL_KIND_BELOW_PHASE1_FLOOR)
    }
    expect(closedBySeam).toEqual([persona.client])
    expect(getClient() as unknown).toBe(gate.client)
    expect(gate.closes()).toBe(0)
    expect(outcome).toEqual(await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ client: persona.client }) })))
    expect(steps).toEqual([])
  })

  test.each([
    { classLabel: 'ad-bun-version-too-old', refusalKind: REFUSAL_KIND_OTHER, error: errBunVersionTooOld() },
    { classLabel: AD_SYSTEM_INSTALL_NOT_FOUND, refusalKind: REFUSAL_KIND_OTHER, error: errSystemInstallNotFound() },
    { classLabel: AD_SYSTEM_INSTALL_TOO_OLD, refusalKind: REFUSAL_KIND_CLIENT_TOO_OLD, error: errSystemInstallTooOld(STALE_VERSION, CLIENT_MIN_VERSION) },
    { classLabel: AD_SYSTEM_INSTALL_UNREACHABLE, refusalKind: REFUSAL_KIND_OTHER, error: errSystemInstallUnreachable() },
    { classLabel: 'ad-client-construct', refusalKind: REFUSAL_KIND_OTHER, error: new Error('boom') },
  ])('construct error $classLabel: the gate\'s outcome; nothing built, nothing installed, the gate\'s client kept open', async ({ classLabel, refusalKind, error }) => {
    const outcome = await buildPersonaClient(
      DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
      personaDeps(makeStubCreateClient({ error })),
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.phase).toBe('construct')
      expect(outcome.classLabel).toBe(classLabel)
      expect(outcome.refusalKind).toBe(refusalKind)
    }
    expect(outcome).toEqual(await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ error }) })))
    expect(getClient() as unknown).toBe(gate.client)
    expect(gate.closes()).toBe(0)
    expect(closedBySeam).toEqual([])
    expect(steps).toEqual([])
  })

  test('OrExit, below the floor: one record with the floor label and version, one non-zero exit, the gate\'s client kept', async () => {
    const persona = makeCloseCountingStubClient({ binaryVersion: DEV_PLACEHOLDER_VERSION })
    expect(await expectRejection(buildPersonaClientOrExit(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, personaDeps(makeStubCreateClient({ client: persona.client }))))).toBeInstanceOf(ExitCalled)
    expect(records.map((r) => r.classLabel)).toEqual([AD_BELOW_PHASE1_FLOOR])
    expect(records[0]!.message).toContain(DEV_PLACEHOLDER_VERSION)
    expect(records[0]!.message).toContain(PHASE1_FLOOR_VERSION)
    expect(exits.length).toBe(1)
    expect(exits[0]).not.toBe(0)
    expect(getClient() as unknown).toBe(gate.client)
    expect(gate.closes()).toBe(0)
  })

  test('OrExit, construct error: one record with the gate\'s label, one non-zero exit', async () => {
    expect(await expectRejection(buildPersonaClientOrExit(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, personaDeps(makeStubCreateClient({ error: errSystemInstallNotFound() }))))).toBeInstanceOf(ExitCalled)
    expect(records.map((r) => r.classLabel)).toEqual([AD_SYSTEM_INSTALL_NOT_FOUND])
    expect(exits.length).toBe(1)
    expect(exits[0]).not.toBe(0)
  })

  test('OrExit, a pass: no record, no exit; the persona client installed with the call timeout and returned', async () => {
    const persona = makeCloseCountingStubClient()
    const calls: RecordedClientOptions = []
    const result = await buildPersonaClientOrExit(
      MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
      personaDeps(makeStubCreateClient({ client: persona.client, calls })),
    )
    expect(result.client).toBe(persona.client)
    expect(result.adVersion).toBe(CODEX_BOTS_VERSION)
    expect(calls.map((c) => c.callTimeoutMs)).toEqual([MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS])
    expect(getClient() as unknown).toBe(persona.client)
    expect(gate.closes()).toBe(1)
    expect(records).toEqual([])
    expect(exits).toEqual([])
  })
})

// / D8: engines own independent clients and never replace the
// recovery singleton. Pending construction is also owned by shutdown.
describe('delivery client factory', () => {
  afterEach(() => resetClientForTests())

  test('lazily caches per persona with the configured timeout and filtered logger, independently of the singleton', async () => {
    const gate = makeCloseCountingStubClient()
    const gateCalls: RecordedClientOptions = []
    await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ client: gate.client, calls: gateCalls }) }))
    const clients = [makeCloseCountingStubClient(), makeCloseCountingStubClient()]
    const calls: RecordedClientOptions = []
    const closed: unknown[] = []
    const factory = createDeliveryClientFactory(MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS, {
      createClient: async options => { calls.push(options); return clients[calls.length - 1]!.client },
      closeClient: client => { closed.push(client) },
    })
    expect(calls).toEqual([])
    const a = factory.clientFor('A')
    expect(factory.clientFor('A')).toBe(a)
    const [first, second] = await Promise.all([a, factory.clientFor('B')])
    expect(first as unknown).toBe(clients[0]!.client)
    expect(second as unknown).toBe(clients[1]!.client)
    expect(first).not.toBe(second)
    expect(calls.map(call => call.callTimeoutMs)).toEqual([MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS, MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS])
    expect(calls.map(optionsBesideCallTimeout)).toEqual([optionsBesideCallTimeout(gateCalls[0]!), optionsBesideCallTimeout(gateCalls[0]!)])
    expect(calls.every(call => call.logger !== undefined)).toBe(true)
    expect(getClient() as unknown).toBe(gate.client)
    expect(gate.closes()).toBe(0)
    await factory.close()
    await factory.close()
    expect(closed).toEqual(clients.map(client => client.client))
    await expectRejectionToThrow(factory.clientFor('C'), 'Delivery clients are closed')
  })

  test('a failed construction is retried for that persona without changing another persona', async () => {
    const good = makeCloseCountingStubClient()
    let attempts = 0
    const factory = createDeliveryClientFactory(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, {
      createClient: async () => { if (++attempts === 1) throw errSystemInstallNotFound(); return good.client },
      closeClient: () => {},
    })
    await expectRejectionToThrow(factory.clientFor('A'))
    expect(await factory.clientFor('B') as unknown).toBe(good.client)
    expect(await factory.clientFor('B') as unknown).toBe(good.client)
    expect(attempts).toBe(2)
    expect(await factory.clientFor('A') as unknown).toBe(good.client)
    expect(attempts).toBe(3)
    await factory.close()
  })

  test('shutdown awaits construction, closes its result once, and rejects the pending request', async () => {
    const stub = makeCloseCountingStubClient()
    let resolve!: (client: unknown) => void
    const closed: unknown[] = []
    const factory = createDeliveryClientFactory(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, {
      createClient: () => new Promise(done => { resolve = done }),
      closeClient: client => { closed.push(client) },
    })
    const request = factory.clientFor('A')
    const refused = request.then(() => undefined, error => error)
    const closing = factory.close()
    expect(closed).toEqual([])
    resolve(stub.client)
    await closing
    expect(await refused).toEqual(new Error('Delivery clients are closed'))
    expect(closed).toEqual([stub.client])
  })
})

describe('passing versions at startup and serving client construction', () => {
  afterEach(() => resetClientForTests())

  test.each([CODEX_BOTS_VERSION, CODEX_BOTS_RC_VERSION, CODEX_BOTS_LATER_PATCH])('%s: startup probes and serving replacement pass all serving floors', async version => {
    const gate = makeCloseCountingStubClient({ binaryVersion: version })
    const probes: string[] = []
    const result = await runStartupGate(makePassingGateDeps({
      createClient: makeStubCreateClient({ client: gate.client }),
      probeGetPermission: () => { probes.push('api'); return true },
      statSync: () => { probes.push('store'); return defaultStat() },
    }))
    expect(result).toEqual({ ok: true, client: gate.client, adVersion: version })
    expect(probes).toEqual(['api', 'store'])
    const serving = makeCloseCountingStubClient({ binaryVersion: version })
    expect(await buildPersonaClientOrExit(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, {
      createClient: makeStubCreateClient({ client: serving.client }),
    })).toEqual({ client: serving.client, adVersion: version })
    expect(getClient() as unknown).toBe(serving.client)
    expect(gate.closes()).toBe(1)
    expect(serving.closes()).toBe(0)
  })
})

describe.each([
  ['Agent Delivery', PRE_AGENT_DELIVERY_AD_VERSION, AD_BELOW_AGENT_DELIVERY_FLOOR, REFUSAL_KIND_BELOW_AGENT_DELIVERY_FLOOR, buildBelowAgentDeliveryFloorMessage],
  ['Codex Bots', PRE_CODEX_BOTS_AD_VERSION, AD_BELOW_CODEX_BOTS_FLOOR, REFUSAL_KIND_BELOW_CODEX_BOTS_FLOOR, buildBelowCodexBotsFloorMessage],
] as const)('%s floor at startup and serving client construction', (_label, refusedVersion, classLabel, refusalKind, messageFor) => {
  afterEach(() => resetClientForTests())

  test.each(['startup', 'persona', 'persona-or-exit'] as const)('%s: ordinary below-floor candidate closes once, prior stays installed, no API/store/Bot work follows', async site => {
    const prior = makeCloseCountingStubClient()
    await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ client: prior.client }) }))
    const rejected = makeCloseCountingStubClient({ binaryVersion: refusedVersion })
    const calls: string[] = [], records: Array<[string, string]> = [], exits: number[] = []
    const deps = makePassingGateDeps({
      createClient: makeStubCreateClient({ client: rejected.client }),
      closeClient: client => { expect(client).toBe(rejected.client); rejected.client.close() },
      probeGetPermission: () => { calls.push('api'); return true },
      probeErrorCatalog: () => { calls.push('catalog'); return { ok: true } },
      probeDecideArgv: async () => { calls.push('argv'); return { ok: true } },
      statSync: () => { calls.push('store'); return defaultStat() },
      recordStartupError: (label, message) => { records.push([label, message]) },
      exit: code => { exits.push(code); throw new Error('floor-exit') },
    })
    const message = messageFor({ foundVersion: refusedVersion, binaryPath: rejected.client.binaryPath })
    if (site === 'persona-or-exit') {
      await expectRejectionToThrow(buildPersonaClientOrExit(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, deps), 'floor-exit')
      expect(records).toEqual([[classLabel, message]])
      expect(exits).toEqual([1])
    } else {
      const result = site === 'startup' ? await runStartupGate(deps) : await buildPersonaClient(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, deps)
      expect(result).toEqual({ ok: false, phase: 'version', classLabel: classLabel, refusalKind: refusalKind, message })
      expect(records).toEqual([])
      expect(exits).toEqual([])
    }
    expect(calls).toEqual([])
    expect(getClient() as unknown).toBe(prior.client)
    expect([rejected.closes(), prior.closes()]).toEqual([1, 0])
  })

  test('floor exemption still enforces ownership on an ordinary below-floor client', async () => {
    const result = await runStartupGate(makePassingGateDeps({
      createClient: clientAt(refusedVersion), statSync: () => ({ uid: 2000 }), geteuid: () => 1000,
    }), { skipPhase1Floor: true })
    expect(result.ok).toBe(false)
    if (!result.ok) expect([result.classLabel, result.refusalKind]).toEqual(['ad-same-user', REFUSAL_KIND_OTHER])
  })

  test('lazy client constructed after a successful peer is floor-checked; refused key retries without replacing or closing peers', async () => {
    const prior = makeCloseCountingStubClient()
    await runStartupGate(makePassingGateDeps({ createClient: makeStubCreateClient({ client: prior.client }) }))
    const first = makeCloseCountingStubClient({ binaryVersion: CODEX_BOTS_VERSION })
    const rejected = makeCloseCountingStubClient({ binaryVersion: refusedVersion })
    const retried = makeCloseCountingStubClient({ binaryVersion: CODEX_BOTS_LATER_PATCH })
    const clients = [first, rejected, retried], calls: RecordedClientOptions = []
    const factory = createDeliveryClientFactory(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, {
      createClient: async opts => { calls.push(opts); return clients[calls.length - 1]!.client },
      closeClient: client => { (client as StubClient).close() },
    })
    try {
      expect(await factory.clientFor('A') as unknown).toBe(first.client)
      await expectRejectionToThrow(factory.clientFor('B'), messageFor({ foundVersion: refusedVersion, binaryPath: rejected.client.binaryPath }))
      expect(await factory.clientFor('A') as unknown).toBe(first.client)
      expect([first.closes(), rejected.closes(), prior.closes()]).toEqual([0, 1, 0])
      expect(await factory.clientFor('B') as unknown).toBe(retried.client)
      expect(calls.map(c => c.callTimeoutMs)).toEqual(Array(3).fill(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS))
      expect(getClient() as unknown).toBe(prior.client)
    } finally { await factory.close() }
    expect(clients.map(c => c.closes())).toEqual([1, 1, 1])
    expect(prior.closes()).toBe(0)
  })
})
