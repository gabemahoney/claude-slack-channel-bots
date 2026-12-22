/**
 * Check the error classes that `src/agent-director-errors.ts` re-exports
 * against the installed agent-director client.
 *
 * Each row checks that the client's class extends `AgentDirectorError`
 * and that CSCB re-exports that exact class. The table covers
 * `ErrResumeFromMismatch`, `ErrSendKeysWhileRelayed` and the seven Phase 1
 * re-exports (`ErrTmuxKillFailed`, `ErrTmuxUnresponsive`, `ErrTmuxSessionConflict`,
 * `ErrTmuxSendKeys`, `ErrTmuxCaptureFailed`, `ErrTmuxSessionCreate` and
 * `ErrUnknownErrorName`).
 *
 * `tests/integration/fixtures/phase1-client-check.ts` checks the seven Phase 1
 * identities and the classification of client-built errors in the cscb-ci
 * image. `tests/phase1-client-check.test.ts` tests its pure checker.
 * `tests/fmk-source-audit.test.ts` requires plain named re-exports for the
 * three Phase-1-only classes and rejects other reads or CSCB substitutes.
 *
 * Never reads `Client` or `resolveSystemBinary`.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, test, expect } from 'bun:test'

import * as agentDirector from 'agent-director'

import {
  ErrRowChanged,
  ErrTemplateUnreadable,
  ErrSendKeysWhileRelayed,
  ErrResumeFromMismatch,
  ErrTmuxCaptureFailed,
  ErrTmuxKillFailed,
  ErrTmuxSendKeys,
  ErrTmuxSessionConflict,
  ErrTmuxSessionCreate,
  ErrTmuxUnresponsive,
  ErrUnknownErrorName,
} from '../src/agent-director-errors.ts'

describe('each class src/agent-director-errors.ts re-exports is the pinned client\'s own', () => {
  test.each([
    ['ErrResumeFromMismatch', ErrResumeFromMismatch, agentDirector.ErrResumeFromMismatch],
    ['ErrTmuxKillFailed', ErrTmuxKillFailed, agentDirector.ErrTmuxKillFailed],
    ['ErrTmuxUnresponsive', ErrTmuxUnresponsive, agentDirector.ErrTmuxUnresponsive],
    ['ErrTmuxSessionConflict', ErrTmuxSessionConflict, agentDirector.ErrTmuxSessionConflict],
    ['ErrTmuxSendKeys', ErrTmuxSendKeys, agentDirector.ErrTmuxSendKeys],
    ['ErrTmuxCaptureFailed', ErrTmuxCaptureFailed, agentDirector.ErrTmuxCaptureFailed],
    ['ErrTmuxSessionCreate', ErrTmuxSessionCreate, agentDirector.ErrTmuxSessionCreate],
    ['ErrUnknownErrorName', ErrUnknownErrorName, agentDirector.ErrUnknownErrorName],
    ['ErrRowChanged', ErrRowChanged, agentDirector.ErrRowChanged],
    ['ErrTemplateUnreadable', ErrTemplateUnreadable, agentDirector.ErrTemplateUnreadable],
    ['ErrSendKeysWhileRelayed', ErrSendKeysWhileRelayed, agentDirector.ErrSendKeysWhileRelayed],
  ])('%s is the client\'s own class', (_name, exported, own) => {
    // The client declares the class, so a row cannot pass on two absent values.
    expect(typeof own === 'function' && own.prototype instanceof agentDirector.AgentDirectorError).toBe(true)
    expect(exported).toBe(own)
  })
})
