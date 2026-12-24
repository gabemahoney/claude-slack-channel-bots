/**
 * agent-director-versions.ts — the shared agent-director versions tests check
 * against CSCB's Phase 1 and Agent Delivery floors, and the minimum Claude Code version
 * CSCB supports with agent-director.
 *
 * Tests import fixed/floor versions from here and moving CI versions from
 * ci-agent-director-versions.ts, or from
 * `src/`, never as a literal, so a change to the floor constant
 * (in `src/ad-version-gate.ts`) moves its behavioral fixtures with it.
 * Modern passing fixtures use CODEX_BOTS_VERSION and its derived later
 * versions; PHASE1_RC_VERSION guards the older floor only. CI/release
 * identities remain independent of both serving floors.
 *
 * Against the floor:
 *   - passes: `PHASE1_RC_VERSION` (the version the Phase 1 release
 *     candidate reports, built from the floor; a pre-release suffix is
 *     ignored, so it counts as the floor);
 *   - refused: `OLD_AD_VERSION` (the release before Phase 1, which the released client
 *     rejects first; resolved old fixtures are defensive injections), `DEV_PLACEHOLDER_VERSION` (the client's development
 *     sentinel, which the client ranks above every version) and
 *     `DEV_UNPARSEABLE_VERSION` (not strict SemVer, so it fails closed).
 *
 * `CLIENT_MIN_VERSION` is the installed client's own minimum, read once from
 * its `dist/version-floor.json` through the package's subpath export
 * (`FLOOR_SUBPATH`, the file `src/install-check.ts` reads), never written
 * here.
 * `BELOW_CLIENT_MIN_VERSION` is the plain release one step below it, which the
 * client refuses as too old; it is checked against the minimum when this
 * module loads.
 *
 * `MIN_CLAUDE_CODE_VERSION` is CSCB's supported minimum with agent-director
 * 0.12.0, and the version the fleet runs. This helper is its one definition: no `src/` module defines or
 * reads a Claude Code version, and every test that needs it (a fixture's
 * recorded version, the runbook and supported-minimum docs)
 * imports it from here. `tests/ad-version-gate.test.ts` checks that no other
 * `tests/` TypeScript file, and no `src/` TypeScript file, writes its value
 * in code (comments stripped), except the three measured audit constants in
 * `tests/fixtures/claude-covered-versions.ts`, whose complete code is pinned.
 *
 * Starts no process and holds no value import of `Client` or
 * `resolveSystemBinary` (host-safety audit). It imports only
 * `src/ad-version-gate.ts` and the client's sentinel, so the agent-director
 * stub can import it without a cycle.
 *
 * SPDX-License-Identifier: MIT
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { DEV_SENTINEL_VERSION } from 'agent-director'

import { AGENT_DELIVERY_INSTALL_PAIR_VERSION, AGENT_DELIVERY_FLOOR_VERSION, CODEX_BOTS_FLOOR_VERSION, compareAdVersions, PHASE1_FLOOR_VERSION } from '../../src/ad-version-gate.ts'

/** The floor RC passes CSCB's numeric comparison; the released native client rejects it first. */
export const PHASE1_RC_VERSION = `${PHASE1_FLOOR_VERSION}-rc.1`

/** Agent Delivery threshold fixtures; deliberately independent of the highest serving floor. */
export const AGENT_DELIVERY_VERSION = AGENT_DELIVERY_FLOOR_VERSION
export const AGENT_DELIVERY_RC_VERSION = `${AGENT_DELIVERY_FLOOR_VERSION}-rc.1`
const DELIVERY_CORE = AGENT_DELIVERY_FLOOR_VERSION.split('.').map(Number) as [number, number, number]
export const AGENT_DELIVERY_LATER_PATCH = `${DELIVERY_CORE[0]}.${DELIVERY_CORE[1]}.${DELIVERY_CORE[2] + 1}`
export const AGENT_DELIVERY_LATER_MINOR = `${DELIVERY_CORE[0]}.${DELIVERY_CORE[1] + 1}.0`

/** Last published release before Codex Bots; independent of future CI pin updates. */
export const PRE_CODEX_BOTS_AD_VERSION = '0.19.1'

/** Modern serving defaults; CI and historical identities below remain independent. */
export const CODEX_BOTS_VERSION = CODEX_BOTS_FLOOR_VERSION
export const CODEX_BOTS_RC_VERSION = `${CODEX_BOTS_FLOOR_VERSION}-rc.1`
const CODEX_CORE = CODEX_BOTS_FLOOR_VERSION.split('.').map(Number) as [number, number, number]
export const CODEX_BOTS_LATER_PATCH = `${CODEX_CORE[0]}.${CODEX_CORE[1]}.${CODEX_CORE[2] + 1}`
export const CODEX_BOTS_LATER_MINOR = `${CODEX_CORE[0]}.${CODEX_CORE[1] + 1}.0`

/** The last agent-director release before Phase 1; the released client rejects it before CSCB's floor. */
export const OLD_AD_VERSION = '0.10.0'

/** Released pre-Agent-Delivery binary for historical floor/capability controls, independent of CI pins. */
export const PRE_AGENT_DELIVERY_AD_VERSION = '0.18.8'

/** Frozen historical 0.18.8 runtime for Tests 20, 40 and 75 (PM-OM-1).
 * Measurements: docker/Dockerfile.test.base:207–211 before the Published-client
 * gate moved the CI pins. Each is one literal export, so fmk-texts.ts's
 * `preAgentDeliveryRelease` printer can read it without executing source.
 * Never derive these from the moving CI_AD_* release identity. */
export const PRE_AGENT_DELIVERY_AD_COMMIT = 'f2c9ce525e3c37e41e4884818354ffe8e793c8fb'
export const PRE_AGENT_DELIVERY_AD_BINARY_SHA256 = '39a2ee907d5561b7a16764a7a919f6cf381596f21741e3505565cb7866085e82'
export const PRE_AGENT_DELIVERY_AD_ADMIN_SHA256 = '7c6a27da2eb513361616d3a98f9e563360305a24f3f11f20face8e36a9d3730c'
export const PRE_AGENT_DELIVERY_AD_INSTALLER_SHA256 = '696dde6e05f421c9bb4d2b0450944de588d5397522737d35762c519318903eec'
export const HISTORICAL_AGENT_DELIVERY_AD_RELEASE = Object.freeze({
  version: PRE_AGENT_DELIVERY_AD_VERSION,
  commit: PRE_AGENT_DELIVERY_AD_COMMIT,
  binary_sha256: PRE_AGENT_DELIVERY_AD_BINARY_SHA256,
  admin_sha256: PRE_AGENT_DELIVERY_AD_ADMIN_SHA256,
  installer_sha256: PRE_AGENT_DELIVERY_AD_INSTALLER_SHA256,
})

/** Frozen npm `dist.integrity` of the historical agent-director@0.18.8 client
 * package. Test 75 pins the installed and registry client to it; the registry
 * publishes no gitHead for agent-director, so source provenance stays with the
 * frozen commit's installer and artifact digests. Never derive from CI_AD_*. */
export const PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY = 'sha512-2oby1UXq3EXPIGVnjhBESFXuHFM4gLpiKbLQR/Q2k+vg3Wd7b60gh7MZaQQId6JLasrpR2l9+oFHKEt3tybs4A=='

/** Conditional covered pause and busy-send client fixture. */
export const COVERED_AD_VERSION = '0.19.0'
export const COVERED_AD_RC_VERSION = `${COVERED_AD_VERSION}-rc.1`
/** The agent-director release the install guides install with this CSCB release:
 * the bundled client's own published release. The guides keep the Agent
 * Delivery floor (`AGENT_DELIVERY_FLOOR_VERSION`) as the minimum, and the
 * startup refusal still names that floor in its install instruction. */
export const INSTALL_PAIR_AD_VERSION = AGENT_DELIVERY_INSTALL_PAIR_VERSION
/** Previous released pair used by the rollback runbook, independent of the current pin. */
export const ROLLBACK_INSTALL_PAIR_AD_VERSION = '0.21.1'
/** Unequal released identities for latest-check and exact-pin rejection controls. */
export const AD_FIXTURE_OTHER_VERSION = '0.18.7'
export const AD_FIXTURE_NEWER_VERSION = '0.22.1'
/** Inert CLI probe identity for the busy-send candidate decoder controls. */
export const BUSY_SEND_AD_CANDIDATE_VERSION = '0.19.0-rc.kii.e2'

/** Synthetic published-rc identity with multi-digit parts and rc number, for
 * version-form controls and gate harness runs; no real release, independent of every pin and floor. */
export const SYNTHETIC_AD_RC_VERSION = '10.20.30-rc.11'
/** The plain release of SYNTHETIC_AD_RC_VERSION. */
export const SYNTHETIC_AD_VERSION = SYNTHETIC_AD_RC_VERSION.replace(/-.*$/, '')

/** Immutable public-byte controls in tests/fixtures/ad-latest; independent of CI pin moves. */
export const HISTORICAL_AD_LATEST_RELEASE = Object.freeze({
  version: '0.22.0-rc.3', clientVersion: '0.22.0-rc.3', commit: 'e420dd8ecb0ec605f7347c6febb22245048a4345',
  binarySha256: 'bc837ded62f093cfcf21a9f70e047def43760004a478af876d1bf177df782cac',
  adminSha256: '9ca81342698d51253977682b6d8fda124025f37a3307d3c0129eace6cd4d84db',
  installerSha256: '1c07ff25ffaaf78c5196cc7e79dfe8543ed382e51d4b1d4d5db915f19bcf2423',
  clientTarballSha256: '9e56a35a6f610697899e53d697616510ce32e36ddaaa74d743a2ad5345d36b3b',
  clientIntegrity: 'sha512-H+C3k91mhGca15VyFOUlobZKGFp90GbCLAO7uzNTUzF04/AY72ewzRW/t81EbYispR6YDnFG6/2FIMh981Oivg==',
})

/** Immutable rc.6 public bytes; independent of later CI pin moves. */
export const AD_LATEST_RC6_RELEASE = Object.freeze({
  version: '0.22.0-rc.6', clientVersion: '0.22.0-rc.6', commit: 'fa63abacab4a0d7b3c09e594be8af35154b22d0a',
  binarySha256: '81bb2246c81a871d018e71e40b7c1ad18acd6142d7765cfae585dd8f14677ed7',
  adminSha256: 'fec9b59f391c72ba31a9a47f9b9edda2b0673384dc9f8fc63b064de3859ef5eb',
  installerSha256: '1c07ff25ffaaf78c5196cc7e79dfe8543ed382e51d4b1d4d5db915f19bcf2423',
  clientTarballSha256: 'cabb6c759d997bfbfec5a6a6a3f137a64371aa28e33869a0a49bdab8d8ebc04d',
  clientIntegrity: 'sha512-7w00SGvMSuPxetFzrkfuF6ngyujaZpqxuZOh8uPCRxA/9g10K9HZCltTs+5Bzw0F6prWXFJGKRTdu4D8U+guHQ==',
})

/** Last release with displayed values in state and aged permission prompts. */
export const LEGACY_DISPLAYED_STATE_AD_VERSION = '0.17.0'
export const LEGACY_DISPLAYED_STATE_AD_COMMIT = '3ece400076aba2e6e675d51fc0533b8430bb8f2f'

/** The client's development sentinel (`0.0.0-dev`); CSCB's floor refuses it. */
export const DEV_PLACEHOLDER_VERSION: string = DEV_SENTINEL_VERSION

/** An injected non-SemVer value; native resolution reports unreachable, CSCB fails closed. */
export const DEV_UNPARSEABLE_VERSION = 'dev'

/**
 * CSCB's supported minimum with agent-director 0.12.0, verified by its
 * install, spawn, reuse and resume checks, and the version the fleet runs
 * Exec-form hooks
 * (`command` with `args`) need Claude Code 2.1.139 or later. The one place
 * the supported minimum is defined; fixed historical audit measurements
 * live separately in `tests/fixtures/claude-covered-versions.ts`.
 */
export const MIN_CLAUDE_CODE_VERSION = '2.1.280'

/** The independent /ci-live target, not the supported minimum. */
export const LIVE_CLAUDE_CODE_VERSION = '2.1.296'

/** The frozen 0.11.0 runbooks' Claude Code version, independent of today's supported floor. */
export const HISTORICAL_PHASE1_CLAUDE_CODE_VERSION = '2.1.280'

/** The installed client's floor file, as its package exports it. */
export const FLOOR_SUBPATH = 'agent-director/dist/version-floor.json'

function readClientMinVersion(): string {
  let path: string
  try {
    path = fileURLToPath(import.meta.resolve(FLOOR_SUBPATH))
  } catch (err) {
    throw new Error(`agent-director-versions: cannot resolve '${FLOOR_SUBPATH}' from the installed client: ${(err as Error).message}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'))
  } catch (err) {
    throw new Error(`agent-director-versions: cannot read '${FLOOR_SUBPATH}' at ${path}: ${(err as Error).message}`)
  }
  const min = (parsed as { min_binary_version?: unknown } | null)?.min_binary_version
  if (typeof min !== 'string' || min.length === 0) {
    throw new Error(`agent-director-versions: '${FLOOR_SUBPATH}' at ${path} holds no string 'min_binary_version'`)
  }
  return min
}

/** The installed client's `min_binary_version`, from its `dist/version-floor.json`. */
export const CLIENT_MIN_VERSION: string = readClientMinVersion()

/** The part a lower part takes when the part above it steps down: high enough to sit above any real release. */
const HIGH_PART = 999

/**
 * The plain release one step below `version`'s core: one patch below, else
 * the previous minor's (major's) {@link HIGH_PART} release.
 */
function releaseOneStepBelow(version: string): string {
  const core = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (core === null) throw new Error(`agent-director-versions: ${JSON.stringify(version)} has no major.minor.patch core`)
  const [major, minor, patch] = [Number(core[1]), Number(core[2]), Number(core[3])]
  if (patch > 0) return `${major}.${minor}.${patch - 1}`
  if (minor > 0) return `${major}.${minor - 1}.${HIGH_PART}`
  return `${major - 1}.${HIGH_PART}.${HIGH_PART}`
}

/** A plain release one step below the installed client's minimum: the client refuses it as too old. */
export const BELOW_CLIENT_MIN_VERSION: string = releaseOneStepBelow(CLIENT_MIN_VERSION)

// BELOW_CLIENT_MIN_VERSION must sit below the client's minimum in the client's
// own order; fail loudly at load otherwise.
if (compareAdVersions(BELOW_CLIENT_MIN_VERSION, CLIENT_MIN_VERSION) !== -1) {
  throw new Error(`agent-director-versions: BELOW_CLIENT_MIN_VERSION ${BELOW_CLIENT_MIN_VERSION} is not below the client minimum ${CLIENT_MIN_VERSION}`)
}
